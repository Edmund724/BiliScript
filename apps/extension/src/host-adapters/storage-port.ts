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

const EXTENSION_HOST_STORAGE_DB_NAME = "biliscript_host_storage";
const EXTENSION_HOST_STORAGE_DB_VERSION = 1;
const IDB_STORE_CACHE = "cache";
const IDB_STORE_USER_ASSET = "user-asset";

type HostIdbStoreName = typeof IDB_STORE_CACHE | typeof IDB_STORE_USER_ASSET;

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

function resolveGlobalIndexedDb(): IDBFactory | null {
  if (typeof globalThis.indexedDB === "undefined" || globalThis.indexedDB === null) {
    return null;
  }
  if (typeof globalThis.indexedDB.open !== "function") {
    return null;
  }
  return globalThis.indexedDB;
}

function openHostStorageDatabase(factory: IDBFactory, dbName: string): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = factory.open(dbName, EXTENSION_HOST_STORAGE_DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IDB_STORE_CACHE)) {
        db.createObjectStore(IDB_STORE_CACHE);
      }
      if (!db.objectStoreNames.contains(IDB_STORE_USER_ASSET)) {
        db.createObjectStore(IDB_STORE_USER_ASSET);
      }
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB 打开失败"));
    };
    request.onblocked = () => {
      reject(new Error("IndexedDB 被阻塞"));
    };
  });
}

function awaitIdbRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB 请求失败"));
    };
  });
}

function awaitIdbTransaction(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => {
      resolve();
    };
    tx.onerror = () => {
      reject(tx.error ?? new Error("IndexedDB 事务失败"));
    };
    tx.onabort = () => {
      reject(tx.error ?? new Error("IndexedDB 事务已中止"));
    };
  });
}

function createIndexedDbStorageArea(
  getDb: () => Promise<IDBDatabase>,
  storeName: HostIdbStoreName
): ExtensionStorageAreaLike {
  return {
    async get(
      keys?: string | string[] | Record<string, unknown> | null
    ): Promise<Record<string, unknown>> {
      const db = await getDb();
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);

      if (keys === null || keys === undefined) {
        const allKeysPromise = awaitIdbRequest(store.getAllKeys());
        const allValuesPromise = awaitIdbRequest<unknown[]>(store.getAll());
        const [rawKeys, rawValues] = await Promise.all([allKeysPromise, allValuesPromise]);
        const out: Record<string, unknown> = {};
        for (let i = 0; i < rawKeys.length; i += 1) {
          const rawKey = rawKeys[i];
          if (typeof rawKey === "string") {
            out[rawKey] = rawValues[i];
          }
        }
        return out;
      }

      const wantKeys =
        typeof keys === "string"
          ? [keys]
          : Array.isArray(keys)
            ? keys
            : Object.keys(keys);
      const defaults = isPlainRecord(keys) ? keys : undefined;
      if (wantKeys.length === 0) {
        return {};
      }
      const requests = wantKeys.map((key) => ({
        key,
        valuePromise: awaitIdbRequest<unknown>(store.get(key)),
        existsPromise: awaitIdbRequest(store.getKey(key))
      }));
      const out: Record<string, unknown> = {};
      for (const req of requests) {
        const [value, foundKey] = await Promise.all([req.valuePromise, req.existsPromise]);
        if (foundKey !== undefined) {
          out[req.key] = value;
        } else if (defaults && Object.prototype.hasOwnProperty.call(defaults, req.key)) {
          out[req.key] = defaults[req.key];
        }
      }
      return out;
    },
    async getKeys(): Promise<string[]> {
      const db = await getDb();
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const rawKeys = await awaitIdbRequest(store.getAllKeys());
      return rawKeys.filter((key): key is string => typeof key === "string");
    },
    async set(items: Record<string, unknown>): Promise<void> {
      const pairs = Object.entries(items ?? {});
      if (pairs.length === 0) {
        return;
      }
      const db = await getDb();
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      const txDone = awaitIdbTransaction(tx);
      for (const [key, value] of pairs) {
        store.put(value, key);
      }
      await txDone;
    },
    async remove(keys: string | string[]): Promise<void> {
      const keyList = typeof keys === "string" ? [keys] : keys;
      if (keyList.length === 0) {
        return;
      }
      const db = await getDb();
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      const txDone = awaitIdbTransaction(tx);
      for (const key of keyList) {
        store.delete(key);
      }
      await txDone;
    }
  };
}

export function createExtensionStoragePort(
  options: ExtensionStoragePortOptions = {}
): StoragePort {
  const cacheDataPrefix = options.cacheDataPrefix ?? EXTENSION_CACHE_DATA_PREFIX;
  const cacheMetaPrefix = options.cacheMetaPrefix ?? EXTENSION_CACHE_META_PREFIX;
  const userAssetPrefix = options.userAssetPrefix ?? EXTENSION_USER_ASSET_PREFIX;

  const isSharedWithLocal = (area: ExtensionStorageAreaLike | undefined): boolean => {
    if (!area) {
      return false;
    }
    const local = options.localArea ?? globalThis.chrome?.storage?.local;
    return local !== undefined && area === local;
  };

  const sharesCacheWithLocal = isSharedWithLocal(options.cacheArea);
  const sharesUserAssetWithLocal = isSharedWithLocal(options.userAssetArea);

  const isReservedLocalKey = (key: string): boolean =>
    (sharesCacheWithLocal &&
      (key.startsWith(cacheDataPrefix) || key.startsWith(cacheMetaPrefix))) ||
    (sharesUserAssetWithLocal && key.startsWith(userAssetPrefix));

  const changeListeners = new Set<StorageChangeListener>();
  const emitDirectScopeChange = (
    scope: "cache" | "user-asset",
    changedKeys: readonly string[]
  ): void => {
    if (changedKeys.length === 0 || changeListeners.size === 0) {
      return;
    }
    const event: StorageChangeEvent = {
      scope,
      changedKeys: [...changedKeys]
    };
    for (const listener of [...changeListeners]) {
      listener(event);
    }
  };

  let hostDbPromise: Promise<IDBDatabase> | null = null;
  let lazyIdbCacheArea: ExtensionStorageAreaLike | null = null;
  let lazyIdbUserAssetArea: ExtensionStorageAreaLike | null = null;

  const getHostDb = (): Promise<IDBDatabase> => {
    const factory = resolveGlobalIndexedDb();
    if (!factory) {
      return Promise.reject(new Error("扩展源 IndexedDB 不可用"));
    }
    if (!hostDbPromise) {
      hostDbPromise = openHostStorageDatabase(factory, EXTENSION_HOST_STORAGE_DB_NAME).then(
        (db) => {
          db.onversionchange = () => {
            db.close();
            hostDbPromise = null;
          };
          db.onclose = () => {
            hostDbPromise = null;
          };
          return db;
        },
        (error: unknown) => {
          hostDbPromise = null;
          throw error;
        }
      );
    }
    return hostDbPromise;
  };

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

  const requireCacheArea = (): ExtensionStorageAreaLike => {
    if (options.cacheArea) {
      return options.cacheArea;
    }
    if (!resolveGlobalIndexedDb()) {
      throw new Error(
        "cache 作用域需要扩展源 IndexedDB 或显式注入 cacheArea，禁止回落至 chrome.storage.local"
      );
    }
    if (!lazyIdbCacheArea) {
      lazyIdbCacheArea = createIndexedDbStorageArea(getHostDb, IDB_STORE_CACHE);
    }
    return lazyIdbCacheArea;
  };

  const requireUserAssetArea = (): ExtensionStorageAreaLike => {
    if (options.userAssetArea) {
      return options.userAssetArea;
    }
    if (!resolveGlobalIndexedDb()) {
      throw new Error(
        "user-asset 作用域需要扩展源 IndexedDB 或显式注入 userAssetArea，禁止回落至 chrome.storage.local"
      );
    }
    if (!lazyIdbUserAssetArea) {
      lazyIdbUserAssetArea = createIndexedDbStorageArea(getHostDb, IDB_STORE_USER_ASSET);
    }
    return lazyIdbUserAssetArea;
  };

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
    async getMetadata(key: string): Promise<CacheEntryMetadata | undefined> {
      const area = requireCacheArea();
      const metaKey = `${cacheMetaPrefix}${key}`;
      const raw = (await area.get([metaKey])) ?? {};
      const meta = raw[metaKey];
      return isCacheEntryMetadata(meta) ? meta : undefined;
    },
    async putRecord(key: string, record: CacheLruBackingRecord): Promise<void> {
      const area = requireCacheArea();
      await area.set({
        [`${cacheDataPrefix}${key}`]: record.value,
        [`${cacheMetaPrefix}${key}`]: record.metadata
      });
      if (!sharesCacheWithLocal) {
        emitDirectScopeChange("cache", [key]);
      }
    },
    async updateMetadata(key: string, metadata: CacheEntryMetadata): Promise<void> {
      const area = requireCacheArea();
      await area.set({
        [`${cacheMetaPrefix}${key}`]: metadata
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
      if (!sharesCacheWithLocal) {
        emitDirectScopeChange("cache", keys);
      }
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
  ): Promise<unknown> {
    const raw = (await area.get([physicalKey])) ?? {};
    if (!Object.prototype.hasOwnProperty.call(raw, physicalKey)) {
      return undefined;
    }
    return raw[physicalKey];
  }

  async function get(scope: StorageScope, key: string): Promise<unknown> {
    switch (scope) {
      case "sync":
        return readSingleKey(requireSyncArea(), key);
      case "local":
        if (isReservedLocalKey(key)) {
          return undefined;
        }
        return readSingleKey(requireLocalArea(), key);
      case "cache":
        return readSingleKey(requireCacheArea(), `${cacheDataPrefix}${key}`);
      case "user-asset":
        return readSingleKey(requireUserAssetArea(), `${userAssetPrefix}${key}`);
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
        if (!sharesUserAssetWithLocal) {
          emitDirectScopeChange("user-asset", [key]);
        }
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
        const changedKeys: string[] = [];
        for (const [key, value] of pairs) {
          payload[`${userAssetPrefix}${key}`] = value;
          changedKeys.push(key);
        }
        await requireUserAssetArea().set(payload);
        if (!sharesUserAssetWithLocal) {
          emitDirectScopeChange("user-asset", changedKeys);
        }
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
        if (!sharesUserAssetWithLocal) {
          emitDirectScopeChange("user-asset", keyList);
        }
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
    requireCacheArea();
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
    changeListeners.add(listener);
    const emitter = options.onChanged ?? globalThis.chrome?.storage?.onChanged;
    const hasEmitter = Boolean(emitter && typeof emitter.addListener === "function");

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
      if (!sharesCacheWithLocal && !sharesUserAssetWithLocal) {
        listener({ scope: "local", changedKeys: rawKeys });
        return;
      }
      const localKeys: string[] = [];
      const cacheKeys: string[] = [];
      const userAssetKeys: string[] = [];
      for (const rawKey of rawKeys) {
        if (sharesCacheWithLocal && rawKey.startsWith(cacheDataPrefix)) {
          cacheKeys.push(rawKey.slice(cacheDataPrefix.length));
        } else if (sharesCacheWithLocal && rawKey.startsWith(cacheMetaPrefix)) {
          continue;
        } else if (sharesUserAssetWithLocal && rawKey.startsWith(userAssetPrefix)) {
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

    if (hasEmitter && emitter) {
      emitter.addListener(handleChanged);
    }
    let active = true;
    return () => {
      if (!active) {
        return;
      }
      active = false;
      changeListeners.delete(listener);
      if (hasEmitter && emitter) {
        emitter.removeListener(handleChanged);
      }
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
