import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_CACHE_LRU_MAX_BYTES } from "@biliscript/core/ports/storage";
import type { StorageChangeEvent } from "@biliscript/core/ports/storage";
import {
  createExtensionStoragePort,
  EXTENSION_CACHE_DATA_PREFIX,
  EXTENSION_CACHE_META_PREFIX,
  EXTENSION_USER_ASSET_PREFIX,
  type ExtensionStorageOnChangedLike
} from "../../apps/extension/src/host-adapters/storage-port.js";
import { createMemoryStorageArea } from "../helpers/memory-storage-area.js";

function createOnChangedEmitter(): {
  emitter: ExtensionStorageOnChangedLike;
  emit: (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: chrome.storage.AreaName
  ) => void;
} {
  const listeners = new Set<
    (changes: Record<string, chrome.storage.StorageChange>, areaName: chrome.storage.AreaName) => void
  >();
  return {
    emitter: {
      addListener(listener) {
        listeners.add(listener);
      },
      removeListener(listener) {
        listeners.delete(listener);
      }
    },
    emit(changes, areaName) {
      for (const listener of [...listeners]) {
        listener(changes, areaName);
      }
    }
  };
}

function createOutOfLineFakeIdbFactory(): {
  factory: IDBFactory;
  stores: Map<string, Map<string, unknown>>;
} {
  const stores = new Map<string, Map<string, unknown>>();
  const makeDomStringList = (): DOMStringList => {
    const names = [...stores.keys()];
    return Object.assign(names, {
      contains: (name: string) => stores.has(name),
      item: (index: number) => names[index] ?? null
    }) as unknown as DOMStringList;
  };

  const makeRequest = <T>(exec: () => T): IDBRequest<T> => {
    const req: Record<string, unknown> = {
      result: undefined,
      error: null,
      onsuccess: null,
      onerror: null
    };
    queueMicrotask(() => {
      try {
        req.result = exec();
        (req.onsuccess as ((ev: Event) => void) | null)?.({} as Event);
      } catch (err) {
        req.error = err;
        (req.onerror as ((ev: Event) => void) | null)?.({} as Event);
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const db = {
    get objectStoreNames() {
      return makeDomStringList();
    },
    onversionchange: null,
    onclose: null,
    close() {},
    createObjectStore(name: string) {
      if (!stores.has(name)) {
        stores.set(name, new Map());
      }
      return {} as IDBObjectStore;
    },
    transaction(storeName: string) {
      const backing = stores.get(storeName);
      if (!backing) {
        throw new Error(`Missing objectStore ${storeName}`);
      }
      let oncomplete: ((ev: Event) => void) | null = null;
      const scheduleComplete = (): void => {
        queueMicrotask(() => {
          queueMicrotask(() => {
            oncomplete?.({} as Event);
          });
        });
      };
      const storeApi = {
        get(key: IDBValidKey) {
          return makeRequest(() => backing.get(String(key)));
        },
        getKey(key: IDBValidKey) {
          return makeRequest(() => (backing.has(String(key)) ? String(key) : undefined));
        },
        getAllKeys() {
          return makeRequest(() => [...backing.keys()]);
        },
        getAll() {
          return makeRequest(() => [...backing.values()]);
        },
        put(value: unknown, key: IDBValidKey) {
          return makeRequest(() => {
            backing.set(String(key), value);
            return String(key);
          });
        },
        delete(key: IDBValidKey) {
          return makeRequest(() => {
            backing.delete(String(key));
            return undefined;
          });
        }
      } as unknown as IDBObjectStore;

      const tx = {
        get oncomplete() {
          return oncomplete;
        },
        set oncomplete(cb: ((ev: Event) => void) | null) {
          oncomplete = cb;
          scheduleComplete();
        },
        onerror: null,
        onabort: null,
        error: null,
        objectStore(name: string) {
          if (name !== storeName) {
            throw new Error(`Unexpected store ${name}`);
          }
          return storeApi;
        }
      };
      return tx as unknown as IDBTransaction;
    }
  } as unknown as IDBDatabase;

  const factory = {
    open() {
      const openReq: Record<string, unknown> = {
        result: db,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null
      };
      queueMicrotask(() => {
        (openReq.onupgradeneeded as ((ev: Event) => void) | null)?.({} as Event);
        (openReq.onsuccess as ((ev: Event) => void) | null)?.({} as Event);
      });
      return openReq as unknown as IDBOpenDBRequest;
    }
  } as unknown as IDBFactory;

  return { factory, stores };
}

describe("host-adapters/storage-port", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("严格隔离 sync、local、cache、user-asset 四类作用域且互不串键", async () => {
    const syncMap = new Map<string, unknown>();
    const localMap = new Map<string, unknown>();
    const cacheMap = new Map<string, unknown>();
    const userAssetMap = new Map<string, unknown>();
    const syncArea = createMemoryStorageArea(syncMap);
    const localArea = createMemoryStorageArea(localMap);
    const cacheArea = createMemoryStorageArea(cacheMap);
    const userAssetArea = createMemoryStorageArea(userAssetMap);
    const port = createExtensionStoragePort({ syncArea, localArea, cacheArea, userAssetArea });

    await port.set("sync", "shared-key", { from: "sync" });
    await port.set("local", "shared-key", { from: "local" });
    await port.writeCacheEntry(
      "shared-key",
      { from: "cache" },
      { family: "biliscript_subtitle_cache_", clipKey: "bilibili|BV1a|1", bytes: 64, nowMs: 1000 }
    );
    await port.set("user-asset", "shared-key", { from: "user-asset" });

    expect(await port.get("sync", "shared-key")).toEqual({ from: "sync" });
    expect(await port.get("local", "shared-key")).toEqual({ from: "local" });
    expect(await port.get("cache", "shared-key")).toEqual({ from: "cache" });
    expect(await port.get("user-asset", "shared-key")).toEqual({ from: "user-asset" });

    expect(await port.listKeys("sync")).toEqual(["shared-key"]);
    expect(await port.listKeys("local")).toEqual(["shared-key"]);
    expect(await port.listKeys("cache")).toEqual(["shared-key"]);
    expect(await port.listKeys("user-asset")).toEqual(["shared-key"]);

    expect(localMap.has(`${EXTENSION_CACHE_DATA_PREFIX}shared-key`)).toBe(false);
    expect(localMap.has(`${EXTENSION_CACHE_META_PREFIX}shared-key`)).toBe(false);
    expect(localMap.has(`${EXTENSION_USER_ASSET_PREFIX}shared-key`)).toBe(false);

    await port.remove("cache", "shared-key");
    expect(await port.get("cache", "shared-key")).toBeUndefined();
    expect(await port.listCacheEntries()).toEqual([]);
    expect(await port.get("local", "shared-key")).toEqual({ from: "local" });
    expect(await port.get("user-asset", "shared-key")).toEqual({ from: "user-asset" });
    expect(await port.get("sync", "shared-key")).toEqual({ from: "sync" });
  });

  it("未注入 cacheArea/userAssetArea 且无 indexedDB 时显式报错，绝不回落写入 localArea", async () => {
    const localMap = new Map<string, unknown>();
    const localArea = createMemoryStorageArea(localMap);
    const port = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea
    });

    await expect(port.get("cache", "sub:1")).rejects.toThrow("禁止回落至 chrome.storage.local");
    await expect(
      port.writeCacheEntry("sub:1", { lines: ["a"] }, { family: "f", clipKey: "c", bytes: 10 })
    ).rejects.toThrow("禁止回落至 chrome.storage.local");
    await expect(port.get("user-asset", "note:1")).rejects.toThrow(
      "禁止回落至 chrome.storage.local"
    );
    await expect(port.set("user-asset", "note:1", { text: "keep" })).rejects.toThrow(
      "禁止回落至 chrome.storage.local"
    );

    expect(localArea.set).not.toHaveBeenCalled();
    expect(localMap.size).toBe(0);
  });

  it("未注入 cacheArea/userAssetArea 但存在 indexedDB 时按独立 objectStore 物理隔离且不写入 localArea", async () => {
    const fakeIdb = createOutOfLineFakeIdbFactory();
    vi.stubGlobal("indexedDB", fakeIdb.factory);
    const localMap = new Map<string, unknown>();
    const localArea = createMemoryStorageArea(localMap);
    const port = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea,
      autoEvictOnWrite: false
    });

    await port.writeCacheEntry(
      "sub:idb",
      { lines: ["idb"] },
      { family: "biliscript_subtitle_cache_", clipKey: "clip-idb", bytes: 48, nowMs: 1000 }
    );
    await port.set("user-asset", "note:idb", { text: "keep" });

    expect(await port.get("cache", "sub:idb")).toEqual({ lines: ["idb"] });
    expect(await port.get("user-asset", "note:idb")).toEqual({ text: "keep" });
    expect(await port.listKeys("cache")).toEqual(["sub:idb"]);
    expect(await port.listKeys("user-asset")).toEqual(["note:idb"]);

    await port.touchCacheEntry("sub:idb", 3000);
    expect((await port.listCacheEntries())[0]?.lastUsedAtMs).toBe(3000);

    expect([...fakeIdb.stores.keys()].sort()).toEqual(["cache", "user-asset"]);
    expect(fakeIdb.stores.get("cache")?.has(`${EXTENSION_CACHE_DATA_PREFIX}sub:idb`)).toBe(true);
    expect(fakeIdb.stores.get("user-asset")?.has(`${EXTENSION_USER_ASSET_PREFIX}note:idb`)).toBe(true);
    expect(localArea.set).not.toHaveBeenCalled();
    expect(localMap.size).toBe(0);

    await port.remove("cache", "sub:idb");
    await port.remove("user-asset", "note:idb");
    expect(await port.get("cache", "sub:idb")).toBeUndefined();
    expect(await port.get("user-asset", "note:idb")).toBeUndefined();
  });

  it("只读查询严禁写入存储或隐式刷新 lastUsedAtMs，touchCacheEntry 仅更新元数据键且零触发 cache 变更事件", async () => {
    let clock = 1000;
    const { emitter } = createOnChangedEmitter();
    const cacheMap = new Map<string, unknown>();
    const cacheArea = createMemoryStorageArea(cacheMap);
    const port = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea: createMemoryStorageArea(),
      cacheArea,
      userAssetArea: createMemoryStorageArea(),
      onChanged: emitter,
      cacheMaxBytes: 10_000,
      autoEvictOnWrite: false,
      now: () => clock
    });

    const events: StorageChangeEvent[] = [];
    const unsubscribe = port.subscribe?.((event) => {
      events.push(event);
    });

    await port.writeCacheEntry(
      "sub:1",
      { lines: ["alpha"] },
      { family: "biliscript_subtitle_cache_", clipKey: "clip-1", bytes: 200, nowMs: 1000 }
    );
    await port.writeCacheEntry(
      "sum:2",
      { summary: "beta" },
      { family: "biliscript_lvs_summary_", clipKey: "clip-2", bytes: 300, nowMs: 2000 }
    );

    expect(events).toEqual([
      { scope: "cache", changedKeys: ["sub:1"] },
      { scope: "cache", changedKeys: ["sum:2"] }
    ]);

    events.length = 0;
    cacheArea.set.mockClear();
    clock = 99_999;

    expect(await port.get("cache", "sub:1")).toEqual({ lines: ["alpha"] });
    expect(await port.getMany("cache", ["sub:1", "sum:2", "missing"])).toEqual({
      "sub:1": { lines: ["alpha"] },
      "sum:2": { summary: "beta" }
    });
    expect(await port.listKeys("cache", "sub:")).toEqual(["sub:1"]);
    expect(await port.getCacheTotalBytes()).toBe(500);
    const listedBeforeTouch = await port.listCacheEntries();
    const filteredBeforeTouch = await port.listCacheEntries("biliscript_subtitle_cache_");

    expect(cacheArea.set).not.toHaveBeenCalled();
    expect(filteredBeforeTouch.map((item) => ({ key: item.key, lastUsedAtMs: item.lastUsedAtMs }))).toEqual([
      { key: "sub:1", lastUsedAtMs: 1000 }
    ]);
    expect(listedBeforeTouch.map((item) => ({ key: item.key, lastUsedAtMs: item.lastUsedAtMs }))).toEqual([
      { key: "sum:2", lastUsedAtMs: 2000 },
      { key: "sub:1", lastUsedAtMs: 1000 }
    ]);

    await port.touchCacheEntry("sub:1", 5000);
    expect(cacheArea.set).toHaveBeenCalledTimes(1);
    const writtenPayload = cacheArea.set.mock.calls[0]?.[0] ?? {};
    expect(Object.keys(writtenPayload)).toEqual([`${EXTENSION_CACHE_META_PREFIX}sub:1`]);
    expect(Object.prototype.hasOwnProperty.call(writtenPayload, `${EXTENSION_CACHE_DATA_PREFIX}sub:1`)).toBe(false);
    expect(events).toEqual([]);

    const listedAfterTouch = await port.listCacheEntries();
    expect(listedAfterTouch.map((item) => ({ key: item.key, lastUsedAtMs: item.lastUsedAtMs }))).toEqual([
      { key: "sub:1", lastUsedAtMs: 5000 },
      { key: "sum:2", lastUsedAtMs: 2000 }
    ]);

    const eviction = await port.evictCacheToBudget(250);
    expect(eviction.evictedKeys).toEqual(["sum:2"]);
    expect(await port.get("cache", "sub:1")).toEqual({ lines: ["alpha"] });
    expect(await port.get("cache", "sum:2")).toBeUndefined();
    expect(events).toEqual([{ scope: "cache", changedKeys: ["sum:2"] }]);

    unsubscribe?.();
  });

  it("活跃 clipKey 免淘汰保护锁支持重入计数且在释放前保护在途视频缓存", async () => {
    const port = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea: createMemoryStorageArea(),
      cacheArea: createMemoryStorageArea(),
      userAssetArea: createMemoryStorageArea(),
      cacheMaxBytes: 500,
      autoEvictOnWrite: true
    });

    const lease1 = port.acquireActiveClipLock("bilibili|BV1active|1");
    const lease2 = port.acquireActiveClipLock("bilibili|BV1active|1");
    expect(port.getActiveClipKeys().has("bilibili|BV1active|1")).toBe(true);

    await port.writeCacheEntry(
      "active:sub",
      "active-data",
      { family: "biliscript_subtitle_cache_", clipKey: "bilibili|BV1active|1", bytes: 350, nowMs: 100 }
    );
    await port.writeCacheEntry(
      "idle:sub",
      "idle-data",
      { family: "biliscript_subtitle_cache_", clipKey: "bilibili|BV1idle|2", bytes: 300, nowMs: 200 }
    );

    expect(await port.get("cache", "active:sub")).toBe("active-data");
    expect(await port.get("cache", "idle:sub")).toBeUndefined();

    lease1.release();
    lease1.release();
    expect(port.getActiveClipKeys().has("bilibili|BV1active|1")).toBe(true);

    const reportWhileLocked = await port.evictCacheToBudget(100);
    expect(reportWhileLocked.evictedKeys).toEqual([]);
    expect(reportWhileLocked.protectedClipKeys).toEqual(["bilibili|BV1active|1"]);
    expect(await port.get("cache", "active:sub")).toBe("active-data");

    lease2.release();
    expect(port.getActiveClipKeys().size).toBe(0);

    const reportAfterRelease = await port.evictCacheToBudget(100);
    expect(reportAfterRelease.evictedKeys).toEqual(["active:sub"]);
    expect(await port.get("cache", "active:sub")).toBeUndefined();
    expect(await port.getCacheTotalBytes()).toBe(0);
  });

  it("user-asset 永不参与缓存自动淘汰，且默认缓存预算为 100 MB", async () => {
    const port = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea: createMemoryStorageArea(),
      cacheArea: createMemoryStorageArea(),
      userAssetArea: createMemoryStorageArea()
    });

    await port.setMany("user-asset", {
      "session:1": { title: "重要对话", messages: ["hello"] },
      "highlight:BV1a": [{ text: "划词高亮" }]
    });
    await port.writeCacheEntry(
      "cache:large",
      "payload",
      {
        family: "biliscript_lvs_raw_",
        clipKey: "bilibili|BV1big|1",
        bytes: DEFAULT_CACHE_LRU_MAX_BYTES - 10,
        nowMs: 1000
      }
    );
    expect(await port.getCacheTotalBytes()).toBe(DEFAULT_CACHE_LRU_MAX_BYTES - 10);

    await port.writeCacheEntry(
      "cache:overflow",
      "payload-2",
      {
        family: "biliscript_lvs_raw_",
        clipKey: "bilibili|BV1big|2",
        bytes: 100,
        nowMs: 2000
      }
    );

    expect(await port.get("cache", "cache:large")).toBeUndefined();
    expect(await port.get("cache", "cache:overflow")).toBe("payload-2");

    const zeroBudgetReport = await port.evictCacheToBudget(0);
    expect(zeroBudgetReport.evictedKeys).toEqual(["cache:overflow"]);
    expect(await port.getCacheTotalBytes()).toBe(0);

    expect(await port.getMany("user-asset", ["session:1", "highlight:BV1a"])).toEqual({
      "session:1": { title: "重要对话", messages: ["hello"] },
      "highlight:BV1a": [{ text: "划词高亮" }]
    });
    expect(await port.listKeys("user-asset")).toEqual(["highlight:BV1a", "session:1"]);
  });

  it("subscribe 按四类作用域分派变更事件并支持幂等退订", async () => {
    const { emitter, emit } = createOnChangedEmitter();
    const port = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea: createMemoryStorageArea(),
      cacheArea: createMemoryStorageArea(),
      userAssetArea: createMemoryStorageArea(),
      onChanged: emitter
    });

    const events: StorageChangeEvent[] = [];
    const listener = vi.fn((event: StorageChangeEvent) => {
      events.push(event);
    });
    const unsubscribe = port.subscribe?.(listener);

    emit({ theme: { oldValue: "light", newValue: "dark" } }, "sync");
    emit({ apiKey: { newValue: "secret" } }, "local");
    await port.writeCacheEntry("sub:1", "v1", {
      family: "biliscript_subtitle_cache_",
      clipKey: "bilibili|BV1a|1",
      bytes: 10,
      nowMs: 100
    });
    await port.touchCacheEntry("sub:1", 200);
    await port.set("user-asset", "note:1", "keep");

    expect(events).toEqual([
      { scope: "sync", changedKeys: ["theme"] },
      { scope: "local", changedKeys: ["apiKey"] },
      { scope: "cache", changedKeys: ["sub:1"] },
      { scope: "user-asset", changedKeys: ["note:1"] }
    ]);

    unsubscribe?.();
    unsubscribe?.();
    emit({ afterUnsubscribe: { newValue: true } }, "sync");
    await port.set("user-asset", "note:2", "after-unsub");
    expect(listener).toHaveBeenCalledTimes(4);
  });

  it("显式共享 localArea 注入时仍屏蔽保留内部键并在 onChanged 中忽略 cacheMetaPrefix", async () => {
    const { emitter, emit } = createOnChangedEmitter();
    const localArea = createMemoryStorageArea();
    const port = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea,
      cacheArea: localArea,
      userAssetArea: localArea,
      onChanged: emitter
    });

    await expect(
      port.set("local", `${EXTENSION_CACHE_META_PREFIX}forbidden`, 1)
    ).rejects.toThrow("保留内部键");
    expect(await port.get("local", `${EXTENSION_CACHE_DATA_PREFIX}sub:1`)).toBeUndefined();

    const events: StorageChangeEvent[] = [];
    const unsubscribe = port.subscribe?.((event) => {
      events.push(event);
    });

    emit(
      {
        apiKey: { newValue: "secret" },
        [`${EXTENSION_CACHE_DATA_PREFIX}sub:1`]: { newValue: "v1" },
        [`${EXTENSION_CACHE_META_PREFIX}sub:1`]: { newValue: { lastUsedAtMs: 1 } },
        [`${EXTENSION_USER_ASSET_PREFIX}note:1`]: { newValue: "keep" }
      },
      "local"
    );

    expect(events).toEqual([
      { scope: "local", changedKeys: ["apiKey"] },
      { scope: "cache", changedKeys: ["sub:1"] },
      { scope: "user-asset", changedKeys: ["note:1"] }
    ]);
    unsubscribe?.();
  });
});
