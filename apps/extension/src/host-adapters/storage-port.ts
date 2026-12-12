import {
  DEFAULT_CACHE_LRU_MAX_BYTES,
  type ActiveClipEvictionLease,
  type CacheEntryMetadata,
  type CacheEvictionReport,
  type CacheWriteOptions,
  type StorageChangeEvent,
  type StorageChangeListener,
  type StoragePort,
  type StorageScope
} from "@biliscript/core/ports/storage";
import {
  CACHE_FAMILIES,
  createCacheLruStore,
  parseBvidFromCacheKey,
  type ActiveClipEvictionLockRegistry,
  type CacheLruBackingRecord,
  type CacheLruBackingStore
} from "@biliscript/core/settings/cache-lru";

export const EXTENSION_CACHE_DATA_PREFIX = "biliscript:host:cache:data:" as const;
export const EXTENSION_CACHE_META_PREFIX = "biliscript:host:cache:meta:" as const;
export const EXTENSION_USER_ASSET_PREFIX = "biliscript:host:user-asset:" as const;

export interface ExtensionStorageAreaLike {
  get(keys?: string | string[] | Record<string, unknown> | null): Promise<Record<string, unknown>>;
  getKeys?(): Promise<string[]>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}

export interface ExtensionStorageOnChangedLike {
  addListener(
    listener: (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: chrome.storage.AreaName
    ) => void
  ): void;
  removeListener(
    listener: (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: chrome.storage.AreaName
    ) => void
  ): void;
}

export interface ExtensionStoragePortOptions {
  readonly syncArea?: ExtensionStorageAreaLike;
  readonly localArea?: ExtensionStorageAreaLike;
  readonly cacheArea?: ExtensionStorageAreaLike;
  readonly userAssetArea?: ExtensionStorageAreaLike;
  readonly onChanged?: ExtensionStorageOnChangedLike;
  readonly cacheMaxBytes?: number;
  readonly autoEvictOnWrite?: boolean;
  readonly now?: () => number;
  readonly lockRegistry?: ActiveClipEvictionLockRegistry;
  readonly cacheDataPrefix?: string;
  readonly cacheMetaPrefix?: string;
  readonly userAssetPrefix?: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCacheEntryMetadata(value: unknown): value is CacheEntryMetadata {
  return (
    isPlainRecord(value) &&
    typeof value.key === "string" &&
    typeof value.family === "string" &&
    typeof value.clipKey === "string" &&
    typeof value.bytes === "number" &&
    Number.isFinite(value.bytes) &&
    typeof value.updatedAtMs === "number" &&
    Number.isFinite(value.updatedAtMs) &&
    typeof value.lastUsedAtMs === "number" &&
    Number.isFinite(value.lastUsedAtMs)
  );
}

async function listAllAreaKeys(area: ExtensionStorageAreaLike): Promise<string[]> {
  if (typeof area.getKeys === "function") {
    const rawKeys = await area.getKeys();
    return Array.isArray(rawKeys)
      ? rawKeys.filter((key): key is string => typeof key === "string")
      : [];
  }
  const snapshot = (await area.get(null)) ?? {};
  return Object.keys(snapshot);
}

function normalizeKeyList(keys: string | readonly string[]): string[] {
  return typeof keys === "string" ? [keys] : [...keys];
}

function inferCacheFamilyAndClipKey(key: string): { family: string; clipKey: string } {
  const matchedFamily = CACHE_FAMILIES.find((family) => key.startsWith(family));
  if (matchedFamily) {
    const bvid = parseBvidFromCacheKey(key, matchedFamily).trim();
    return {
      family: matchedFamily,
      clipKey: bvid || key
    };
  }
  return {
    family: "default",
    clipKey: parseBvidFromCacheKey(key).trim() || key
  };
}

export function createExtensionStoragePort(
  options: ExtensionStoragePortOptions = {}
): StoragePort {
  const cacheDataPrefix = options.cacheDataPrefix ?? EXTENSION_CACHE_DATA_PREFIX;
  const cacheMetaPrefix = options.cacheMetaPrefix ?? EXTENSION_CACHE_META_PREFIX;
  const userAssetPrefix = options.userAssetPrefix ?? EXTENSION_USER_ASSET_PREFIX;

  const isReservedLocalKey = (key: string): boolean =>
    key.startsWith(cacheDataPrefix) ||
    key.startsWith(cacheMetaPrefix) ||
    key.startsWith(userAssetPrefix);

  const requireSyncArea = (): ExtensionStorageAreaLike => {
    const area = options.syncArea ?? globalThis.chrome?.storage?.sync;
    if (!area) {
      throw new Error("chrome.storage.sync 不可用");
    }
    return area;
  };

  const requireLocalArea = (): ExtensionStorageAreaLike => {
    const area = options.localArea ?? globalThis.chrome?.storage?.local;
    if (!area) {
      throw new Error("chrome.storage.local 不可用");
    }
    return area;
  };

  const requireCacheArea = (): ExtensionStorageAreaLike => options.cacheArea ?? requireLocalArea();

  const requireUserAssetArea = (): ExtensionStorageAreaLike =>
    options.userAssetArea ?? requireLocalArea();

  const cacheBacking: CacheLruBackingStore = {
    async getRecord(key: string): Promise<CacheLruBackingRecord | undefined> {
      const area = requireCacheArea();
      const dataKey = `${cacheDataPrefix}${key}`;
      const metaKey = `${cacheMetaPrefix}${key}`;
      const raw = (await area.get([dataKey, metaKey])) ?? {};
      if (!Object.prototype.hasOwnProperty.call(raw, dataKey)) {
        return undefined;
      }
      const meta = raw[metaKey];
      if (!isCacheEntryMetadata(meta)) {
        return undefined;
      }
      return {
        value: raw[dataKey],
        metadata: meta
      };
    },
    async putRecord(key: string, record: CacheLruBackingRecord): Promise<void> {
      const area = requireCacheArea();
      await area.set({
        [`${cacheDataPrefix}${key}`]: record.value,
        [`${cacheMetaPrefix}${key}`]: record.metadata
      });
    },
    async deleteRecords(keys: readonly string[]): Promise<void> {
      if (keys.length === 0) {
        return;
      }
      const area = requireCacheArea();
      const physicalKeys: string[] = [];
      for (const key of keys) {
        physicalKeys.push(`${cacheDataPrefix}${key}`, `${cacheMetaPrefix}${key}`);
      }
      await area.remove(physicalKeys);
    },
    async listMetadata(): Promise<readonly CacheEntryMetadata[]> {
      const area = requireCacheArea();
      const allKeys = await listAllAreaKeys(area);
      const metaKeys = allKeys.filter((key) => key.startsWith(cacheMetaPrefix));
      if (metaKeys.length === 0) {
        return [];
      }
      const raw = (await area.get(metaKeys)) ?? {};
      const entries: CacheEntryMetadata[] = [];
      for (const metaKey of metaKeys) {
        const candidate = raw[metaKey];
        if (isCacheEntryMetadata(candidate)) {
          entries.push(candidate);
        }
      }
      return entries;
    }
  };

  const cacheStore = createCacheLruStore(cacheBacking, {
    defaultMaxBytes: options.cacheMaxBytes ?? DEFAULT_CACHE_LRU_MAX_BYTES,
    ...(options.autoEvictOnWrite !== undefined
      ? { autoEvictOnWrite: options.autoEvictOnWrite }
      : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(options.lockRegistry !== undefined ? { lockRegistry: options.lockRegistry } : {})
  });

  async function readSingleKey(
    area: ExtensionStorageAreaLike,
    physicalKey: string
  ): Promise<{ found: true; record: object } | { found: false }> {
    const raw = (await area.get([physicalKey])) ?? {};
    if (!Object.prototype.hasOwnProperty.call(raw, physicalKey)) {
      return { found: false };
    }
    return { found: true, record: raw };
  }

  async function get<T = unknown>(scope: StorageScope, key: string): Promise<T | undefined> {
    switch (scope) {
      case "sync": {
        const res = await readSingleKey(requireSyncArea(), key);
        return res.found ? Reflect.get(res.record, key) : undefined;
      }
      case "local": {
        if (isReservedLocalKey(key)) {
          return undefined;
        }
        const res = await readSingleKey(requireLocalArea(), key);
        return res.found ? Reflect.get(res.record, key) : undefined;
      }
      case "cache": {
        const physicalKey = `${cacheDataPrefix}${key}`;
        const res = await readSingleKey(requireCacheArea(), physicalKey);
        return res.found ? Reflect.get(res.record, physicalKey) : undefined;
      }
      case "user-asset": {
        const physicalKey = `${userAssetPrefix}${key}`;
        const res = await readSingleKey(requireUserAssetArea(), physicalKey);
        return res.found ? Reflect.get(res.record, physicalKey) : undefined;
      }
      default: {
        const _exhaustive: never = scope;
        return _exhaustive;
      }
    }
  }

  async function getMany(
    scope: StorageScope,
    keys: readonly string[]
  ): Promise<Readonly<Record<string, unknown>>> {
    if (keys.length === 0) {
      return {};
    }
    switch (scope) {
      case "sync": {
        const area = requireSyncArea();
        const raw = (await area.get([...keys])) ?? {};
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (Object.prototype.hasOwnProperty.call(raw, key)) {
            out[key] = raw[key];
          }
        }
        return out;
      }
      case "local": {
        const safeKeys = keys.filter((key) => !isReservedLocalKey(key));
        if (safeKeys.length === 0) {
          return {};
        }
        const area = requireLocalArea();
        const raw = (await area.get(safeKeys)) ?? {};
        const out: Record<string, unknown> = {};
        for (const key of safeKeys) {
          if (Object.prototype.hasOwnProperty.call(raw, key)) {
            out[key] = raw[key];
          }
        }
        return out;
      }
      case "cache": {
        const area = requireCacheArea();
        const physicalKeys = keys.map((key) => `${cacheDataPrefix}${key}`);
        const raw = (await area.get(physicalKeys)) ?? {};
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          const physicalKey = `${cacheDataPrefix}${key}`;
          if (Object.prototype.hasOwnProperty.call(raw, physicalKey)) {
            out[key] = raw[physicalKey];
          }
        }
        return out;
      }
      case "user-asset": {
        const area = requireUserAssetArea();
        const physicalKeys = keys.map((key) => `${userAssetPrefix}${key}`);
        const raw = (await area.get(physicalKeys)) ?? {};
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          const physicalKey = `${userAssetPrefix}${key}`;
          if (Object.prototype.hasOwnProperty.call(raw, physicalKey)) {
            out[key] = raw[physicalKey];
          }
        }
        return out;
      }
      default: {
        const _exhaustive: never = scope;
        return _exhaustive;
      }
    }
  }

  async function writeCacheViaDefaultMetadata(key: string, value: unknown): Promise<void> {
    const existing = await cacheStore.getCacheEntryMetadata(key);
    const inferred = inferCacheFamilyAndClipKey(key);
    await cacheStore.writeCacheEntry(key, value, {
      family: existing?.family || inferred.family,
      clipKey: existing?.clipKey || inferred.clipKey
    });
  }

  async function set(scope: StorageScope, key: string, value: unknown): Promise<void> {
    switch (scope) {
      case "sync":
        await requireSyncArea().set({ [key]: value });
        return;
      case "local":
        if (isReservedLocalKey(key)) {
          throw new Error(`local 作用域禁止写入保留内部键：${key}`);
        }
        await requireLocalArea().set({ [key]: value });
        return;
      case "cache":
        await writeCacheViaDefaultMetadata(key, value);
        return;
      case "user-asset":
        await requireUserAssetArea().set({ [`${userAssetPrefix}${key}`]: value });
        return;
      default: {
        const _exhaustive: never = scope;
        return _exhaustive;
      }
    }
  }

  async function setMany(
    scope: StorageScope,
    entries: Readonly<Record<string, unknown>>
  ): Promise<void> {
    const pairs = Object.entries(entries);
    if (pairs.length === 0) {
      return;
    }
    switch (scope) {
      case "sync":
        await requireSyncArea().set({ ...entries });
        return;
      case "local": {
        const payload: Record<string, unknown> = {};
        for (const [key, value] of pairs) {
          if (isReservedLocalKey(key)) {
            throw new Error(`local 作用域禁止写入保留内部键：${key}`);
          }
          payload[key] = value;
        }
        await requireLocalArea().set(payload);
        return;
      }
      case "cache":
        for (const [key, value] of pairs) {
          await writeCacheViaDefaultMetadata(key, value);
        }
        return;
      case "user-asset": {
        const payload: Record<string, unknown> = {};
        for (const [key, value] of pairs) {
          payload[`${userAssetPrefix}${key}`] = value;
        }
        await requireUserAssetArea().set(payload);
        return;
      }
      default: {
        const _exhaustive: never = scope;
        return _exhaustive;
      }
    }
  }

  async function remove(scope: StorageScope, keys: string | readonly string[]): Promise<void> {
    const keyList = normalizeKeyList(keys);
    if (keyList.length === 0) {
      return;
    }
    switch (scope) {
      case "sync":
        await requireSyncArea().remove(keyList);
        return;
      case "local": {
        const safeKeys = keyList.filter((key) => !isReservedLocalKey(key));
        if (safeKeys.length > 0) {
          await requireLocalArea().remove(safeKeys);
        }
        return;
      }
      case "cache":
        await cacheStore.removeCacheEntries(keyList);
        return;
      case "user-asset":
        await requireUserAssetArea().remove(keyList.map((key) => `${userAssetPrefix}${key}`));
        return;
      default: {
        const _exhaustive: never = scope;
        return _exhaustive;
      }
    }
  }

  async function listKeys(scope: StorageScope, prefix?: string): Promise<readonly string[]> {
    const normalizedPrefix = typeof prefix === "string" ? prefix : "";
    const applyPrefix = (keys: string[]): string[] =>
      normalizedPrefix ? keys.filter((key) => key.startsWith(normalizedPrefix)) : keys;

    switch (scope) {
      case "sync": {
        const keys = await listAllAreaKeys(requireSyncArea());
        return applyPrefix(keys).sort();
      }
      case "local": {
        const keys = (await listAllAreaKeys(requireLocalArea())).filter(
          (key) => !isReservedLocalKey(key)
        );
        return applyPrefix(keys).sort();
      }
      case "cache": {
        const keys = (await listAllAreaKeys(requireCacheArea()))
          .filter((key) => key.startsWith(cacheDataPrefix))
          .map((key) => key.slice(cacheDataPrefix.length));
        return applyPrefix(keys).sort();
      }
      case "user-asset": {
        const keys = (await listAllAreaKeys(requireUserAssetArea()))
          .filter((key) => key.startsWith(userAssetPrefix))
          .map((key) => key.slice(userAssetPrefix.length));
        return applyPrefix(keys).sort();
      }
      default: {
        const _exhaustive: never = scope;
        return _exhaustive;
      }
    }
  }

  async function writeCacheEntry(
    key: string,
    value: unknown,
    writeOptions: CacheWriteOptions
  ): Promise<void> {
    await cacheStore.writeCacheEntry(key, value, writeOptions);
  }

  async function touchCacheEntry(key: string, nowMs?: number): Promise<void> {
    await cacheStore.touchCacheEntry(key, nowMs);
  }

  function listCacheEntries(family?: string): Promise<readonly CacheEntryMetadata[]> {
    return cacheStore.listCacheEntries(family);
  }

  function getCacheTotalBytes(): Promise<number> {
    return cacheStore.getCacheTotalBytes();
  }

  function acquireActiveClipLock(clipKey: string): ActiveClipEvictionLease {
    return cacheStore.acquireActiveClipLock(clipKey);
  }

  function getActiveClipKeys(): ReadonlySet<string> {
    return cacheStore.getActiveClipKeys();
  }

  function evictCacheToBudget(maxBytes?: number): Promise<CacheEvictionReport> {
    return cacheStore.evictCacheToBudget(maxBytes);
  }

  function subscribe(listener: StorageChangeListener): () => void {
    const emitter = options.onChanged ?? globalThis.chrome?.storage?.onChanged;
    if (!emitter || typeof emitter.addListener !== "function") {
      return () => {};
    }

    const handleChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: chrome.storage.AreaName
    ): void => {
      const rawKeys = Object.keys(changes ?? {});
      if (rawKeys.length === 0) {
        return;
      }
      if (areaName === "sync") {
        const event: StorageChangeEvent = {
          scope: "sync",
          changedKeys: rawKeys
        };
        listener(event);
        return;
      }
      if (areaName !== "local") {
        return;
      }
      const localKeys: string[] = [];
      const cacheKeys: string[] = [];
      const userAssetKeys: string[] = [];
      for (const rawKey of rawKeys) {
        if (rawKey.startsWith(cacheDataPrefix)) {
          cacheKeys.push(rawKey.slice(cacheDataPrefix.length));
        } else if (rawKey.startsWith(cacheMetaPrefix)) {
          continue;
        } else if (rawKey.startsWith(userAssetPrefix)) {
          userAssetKeys.push(rawKey.slice(userAssetPrefix.length));
        } else {
          localKeys.push(rawKey);
        }
      }
      if (localKeys.length > 0) {
        listener({ scope: "local", changedKeys: localKeys });
      }
      if (cacheKeys.length > 0) {
        listener({ scope: "cache", changedKeys: cacheKeys });
      }
      if (userAssetKeys.length > 0) {
        listener({ scope: "user-asset", changedKeys: userAssetKeys });
      }
    };

    emitter.addListener(handleChanged);
    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      emitter.removeListener(handleChanged);
    };
  }

  return {
    get,
    getMany,
    set,
    setMany,
    remove,
    listKeys,
    writeCacheEntry,
    touchCacheEntry,
    listCacheEntries,
    getCacheTotalBytes,
    acquireActiveClipLock,
    getActiveClipKeys,
    evictCacheToBudget,
    subscribe
  };
}
