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
  queryCacheEntriesReadOnly
} from "@biliscript/core/settings/cache-lru";
import { CHAT_HISTORY_MAX_COUNT_OPTIONS, DEFAULT_SETTINGS, VIDEO_CACHE_MAX_MB_OPTIONS } from "@biliscript/core/settings/defaults";
import { fromLegacyVideoStoragePair, toLegacyVideoStoragePair } from "@biliscript/core/shared/video-ref";
import { buildBilingualVideoKey } from "@biliscript/core/subtitle/bilingual-policy";
import { parseSubtitleCacheKeyRef, SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";

export const ANDROID_CONFIG_STORAGE_KEY = "androidConfig";
const cacheFamilies = [...CACHE_FAMILIES].sort((a, b) => b.length - a.length);

type PendingKind = "chat" | "translation" | "transfer";

declare const __bsStorage: {
  pending(kind: PendingKind, key: string): string | null;
  stage(kind: PendingKind, key: string, data: string): void;
  finish(kind: PendingKind, key: string): void;
  configure(defaultMb: number, choices: string, historyLimits: string): void;
  saveConversation(key: string, data: string): string | null;
  evict(maxBytes: number | null): string;
  acquireClip(clipKey: string): void;
  releaseClip(clipKey: string): void;
  activeClips(): string;
  read(scope: StorageScope, key: string): string | null;
  write(scope: StorageScope, rows: string): string | null;
  remove(scope: StorageScope, keys: string): string | null;
  keys(scope: StorageScope): string;
  metadata(family: string): string;
  touch(key: string, nowMs: number): void;
  totalBytes(): number;
};

export function pendingTask<T>(kind: PendingKind, key: string): T | undefined {
  const data = __bsStorage.pending(kind, key);
  return data == null ? undefined : JSON.parse(data);
}

export function stageTask(kind: PendingKind, key: string, data: unknown): void {
  __bsStorage.stage(kind, key, serialize(data));
}

export function finishTask(kind: PendingKind, key: string): void {
  __bsStorage.finish(kind, key);
}

export function openWorkerStorage(): StoragePort {
  __bsStorage.configure(DEFAULT_SETTINGS.videoCacheMaxMb, serialize(VIDEO_CACHE_MAX_MB_OPTIONS), serialize(CHAT_HISTORY_MAX_COUNT_OPTIONS));
  return createStoragePort();
}

export function persistConversation(key: string, value: unknown): string[] {
  return changes(__bsStorage.saveConversation(key, serialize(value)));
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

function changes(result: string | null): string[] {
  if (!result) return [];
  if (!result.startsWith("[")) throw new Error(result);
  return JSON.parse(result);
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
  options?: CacheWriteOptions
): CacheEntryMetadata {
  const family = options?.family.trim() ??
    cacheFamilies.find((prefix) => key.startsWith(prefix)) ?? "default";
  const clipKey = options
    ? normalizeClipKey(options.clipKey)
    : inferClipKey(key, family);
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

  function write(scope: StorageScope, entries: Record<string, unknown>, options?: CacheWriteOptions) {
    const keys = Object.keys(entries);
    if (!keys.length) return;
    const rows = keys.map((key) => {
      const value = entries[key];
      const json = serialize(value);
      if (scope !== "cache") return { key, json };
      if (!key.trim()) throw new TypeError("缓存键不能为空");
      return { ...cacheEntry(key, value, options), json };
    });
    const removed = changes(__bsStorage.write(scope, serialize(rows)));
    notify(scope, [...new Set([...keys, ...removed])]);
  }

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
      changes(__bsStorage.remove(scope, serialize(list)));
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
      __bsStorage.touch(key, timestamp(nowMs));
    },
    async listCacheEntries(family) {
      return queryCacheEntriesReadOnly(JSON.parse(__bsStorage.metadata(family?.trim() || "")), { family: family ?? "" });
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
        }
      };
    },
    getActiveClipKeys,
    async evictCacheToBudget(maxBytes) {
      const report: CacheEvictionReport = JSON.parse(__bsStorage.evict(
        maxBytes === undefined ? null : normalizeCacheBudgetBytes(maxBytes)
      ));
      notify("cache", report.evictedKeys);
      return report;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }
  };
}
