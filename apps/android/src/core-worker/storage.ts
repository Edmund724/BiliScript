import {
  type CacheEntryMetadata,
  type CacheEvictionReport,
  type CacheWriteOptions,
  type StorageChangeListener,
  type StoragePort,
  type StorageScope
} from "@biliscript/core/ports/storage";
import {
  CACHE_FAMILIES,
  estimateCacheEntryBytes,
  normalizeCacheBudgetBytes,
  normalizeClipKey,
  parseBvidFromCacheKey,
  planCacheEviction,
  queryCacheEntriesReadOnly
} from "@biliscript/core/settings/cache-lru";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { normalizeVideoCacheMaxMb, videoCacheMaxMbToBytes } from "@biliscript/core/settings/validators";
import { isBiliStorageId } from "@biliscript/core/shared/brand";
import { fromLegacyVideoStoragePair, toLegacyVideoStoragePair } from "@biliscript/core/shared/video-ref";
import { buildBilingualVideoKey } from "@biliscript/core/subtitle/bilingual-policy";
import { parseSubtitleCacheKeyRef, SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";

export const ANDROID_CONFIG_STORAGE_KEY = "androidConfig";
const cacheFamilies = [...CACHE_FAMILIES].sort((a, b) => b.length - a.length);

declare const __bsStorage: {
  lockCache(): void;
  unlockCache(): void;
  acquireClip(clipKey: string): void;
  releaseClip(clipKey: string): void;
  activeClips(): string;
  read(scope: StorageScope, key: string): string | null;
  write(scope: StorageScope, rows: string, evicted: string): string | null;
  remove(scope: StorageScope, keys: string): string | null;
  keys(scope: StorageScope): string;
  metadata(): string;
  touch(key: string, nowMs: number): void;
  totalBytes(): number;
};

function withCacheLock<T>(commit: () => T): T {
  __bsStorage.lockCache();
  try {
    return commit();
  } finally {
    __bsStorage.unlockCache();
  }
}

function getActiveClipKeys(): ReadonlySet<string> {
  return new Set<string>(JSON.parse(__bsStorage.activeClips()));
}

function serialize(value: unknown): string {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError("存储值无法序列化，请传入 JSON 数据。");
  return json;
}

function read(scope: StorageScope, key: string): unknown {
  const json = __bsStorage.read(scope, key);
  return json == null ? undefined : JSON.parse(json);
}

function removeRows(scope: StorageScope, keys: readonly string[]) {
  const error = __bsStorage.remove(scope, serialize(keys));
  if (error) throw new Error(error);
}

function metadata(): CacheEntryMetadata[] {
  return JSON.parse(__bsStorage.metadata());
}

function timestamp(nowMs?: number): number {
  return nowMs !== undefined && Number.isFinite(nowMs) ? Math.max(0, Math.floor(nowMs)) : Date.now();
}

function inferClipKey(key: string, family: string): string {
  const fallback = parseBvidFromCacheKey(key, family).trim() || key;
  if (!cacheFamilies.includes(family)) return fallback;
  const [bvid, cid] = key.slice(family.length).split("_", 2);
  const ref = family === SUBTITLE_CACHE_KEY_PREFIX
    ? parseSubtitleCacheKeyRef(key)
    : fromLegacyVideoStoragePair({ bvid, cid });
  if (!ref) return fallback;
  const pair = toLegacyVideoStoragePair(ref);
  return buildBilingualVideoKey(ref.site, pair.bvid, pair.cid);
}

function cacheEntry(
  key: string,
  value: unknown,
  previous?: CacheEntryMetadata,
  options?: CacheWriteOptions
): CacheEntryMetadata {
  const family = options?.family.trim() ?? previous?.family ??
    cacheFamilies.find((prefix) => key.startsWith(prefix)) ?? "default";
  const clipKey = options
    ? normalizeClipKey(options.clipKey)
    : previous?.clipKey || inferClipKey(key, family);
  const now = timestamp(options?.nowMs);
  const bytes = options?.bytes !== undefined && Number.isFinite(options.bytes)
    ? normalizeCacheBudgetBytes(options.bytes)
    : estimateCacheEntryBytes(value);
  return { key, family, clipKey, bytes, updatedAtMs: now, lastUsedAtMs: now };
}

export function createStoragePort(): StoragePort {
  const listeners = new Set<StorageChangeListener>();

  function notify(scope: StorageScope, changedKeys: readonly string[]): void {
    if (changedKeys.length === 0) return;
    for (const listener of [...listeners]) listener({ scope, changedKeys });
  }

  function configuredCacheMaxBytes(): number {
    const stored = read("local", ANDROID_CONFIG_STORAGE_KEY);
    if (!stored || typeof stored !== "object" || !("settings" in stored)) {
      return videoCacheMaxMbToBytes(DEFAULT_SETTINGS.videoCacheMaxMb);
    }
    const rawSettings = stored.settings;
    const rawMb = rawSettings && typeof rawSettings === "object" && "videoCacheMaxMb" in rawSettings
      ? rawSettings.videoCacheMaxMb
      : undefined;
    return videoCacheMaxMbToBytes(normalizeVideoCacheMaxMb(rawMb));
  }

  function plan(entries: CacheEntryMetadata[], maxBytes = configuredCacheMaxBytes()) {
    const protectedClipKeys = getActiveClipKeys();
    const active = [...protectedClipKeys];
    const candidates = entries.map((entry) => {
      if (!active.length || !isBiliStorageId(entry.clipKey)) return entry;
      const prefix = buildBilingualVideoKey("bilibili", entry.clipKey, "");
      const clipKey = active.find((key) => key.startsWith(prefix));
      return clipKey ? { ...entry, clipKey } : entry;
    });
    return planCacheEviction(candidates, { maxBytes, protectedClipKeys });
  }

  function evict(maxBytes?: number): CacheEvictionReport {
    const report = withCacheLock(() => {
      const { evictedKeys, freedBytes, remainingBytes, protectedClipKeys } = plan(metadata(), maxBytes);
      if (evictedKeys.length) removeRows("cache", evictedKeys);
      return { evictedKeys, freedBytes, remainingBytes, protectedClipKeys };
    });
    notify("cache", report.evictedKeys);
    return report;
  }

  function trim(): void {
    const maxBytes = configuredCacheMaxBytes();
    if (__bsStorage.totalBytes() > maxBytes) evict(maxBytes);
  }

  function commit(scope: StorageScope, entries: Record<string, unknown>, options?: CacheWriteOptions) {
    const keys = Object.keys(entries);
    if (!keys.length) return [];
    const index = new Map(scope === "cache" ? metadata().map((item) => [item.key, item]) : []);
    const rows = keys.map((key) => {
      const value = entries[key];
      const json = serialize(value);
      if (scope !== "cache") return { key, json };
      if (!key.trim()) throw new TypeError("缓存键不能为空");
      const entry = cacheEntry(key, value, index.get(key), options);
      index.set(key, entry);
      return { ...entry, json };
    });
    const evicted = scope === "cache" ? plan([...index.values()]).evictedKeys : [];
    const discarded = new Set(evicted);
    const error = __bsStorage.write(scope, serialize(rows.filter(({ key }) => !discarded.has(key))), serialize(evicted));
    if (error) throw new Error(error);
    return [...new Set([...keys, ...evicted])];
  }

  function write(scope: StorageScope, entries: Record<string, unknown>, options?: CacheWriteOptions): void {
    const changed = scope === "cache"
      ? withCacheLock(() => commit(scope, entries, options))
      : commit(scope, entries);
    notify(scope, changed);
  }

  trim();
  return {
    async get(scope, key) {
      return read(scope, key);
    },
    async getMany(scope, keys) {
      const result: Record<string, unknown> = Object.create(null);
      for (const key of keys) {
        const value = read(scope, key);
        if (value !== undefined) result[key] = value;
      }
      return result;
    },
    async set(scope, key, value) {
      write(scope, { [key]: value });
    },
    async setMany(scope, entries) {
      write(scope, entries);
    },
    async remove(scope, keys) {
      const list = typeof keys === "string" ? [keys] : keys;
      if (!list.length) return;
      const remove = () => removeRows(scope, list);
      if (scope === "cache") withCacheLock(remove);
      else remove();
      notify(scope, list);
    },
    async listKeys(scope, prefix = "") {
      const keys: string[] = JSON.parse(__bsStorage.keys(scope));
      return keys.filter((key) => key.startsWith(prefix));
    },
    writeCacheEntry(key, value, options) {
      return Promise.resolve().then(() => write("cache", { [key.trim()]: value }, options));
    },
    async touchCacheEntry(key, nowMs) {
      withCacheLock(() => __bsStorage.touch(key, timestamp(nowMs)));
    },
    async listCacheEntries(family) {
      return queryCacheEntriesReadOnly(metadata(), { family: family ?? "" });
    },
    async getCacheTotalBytes() {
      return __bsStorage.totalBytes();
    },
    acquireActiveClipLock(rawKey) {
      const clipKey = normalizeClipKey(rawKey);
      let held = Boolean(clipKey);
      if (held) __bsStorage.acquireClip(clipKey);
      return {
        clipKey,
        release() {
          if (!held) return;
          held = false;
          __bsStorage.releaseClip(clipKey);
          trim();
        }
      };
    },
    getActiveClipKeys,
    async evictCacheToBudget(maxBytes) {
      return evict(maxBytes);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}
