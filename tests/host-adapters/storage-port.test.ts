import { describe, expect, it, vi } from "vitest";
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

describe("host-adapters/storage-port", () => {
  it("严格隔离 sync、local、cache、user-asset 四类作用域且互不串键", async () => {
    const syncMap = new Map<string, unknown>();
    const localMap = new Map<string, unknown>();
    const syncArea = createMemoryStorageArea(syncMap);
    const localArea = createMemoryStorageArea(localMap);
    const port = createExtensionStoragePort({ syncArea, localArea });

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

    expect(await port.get("local", `${EXTENSION_CACHE_DATA_PREFIX}shared-key`)).toBeUndefined();
    expect(await port.get("local", `${EXTENSION_USER_ASSET_PREFIX}shared-key`)).toBeUndefined();
    await expect(
      port.set("local", `${EXTENSION_CACHE_META_PREFIX}forbidden`, 1)
    ).rejects.toThrow("保留内部键");

    await port.remove("cache", "shared-key");
    expect(await port.get("cache", "shared-key")).toBeUndefined();
    expect(await port.listCacheEntries()).toEqual([]);
    expect(await port.get("local", "shared-key")).toEqual({ from: "local" });
    expect(await port.get("user-asset", "shared-key")).toEqual({ from: "user-asset" });
    expect(await port.get("sync", "shared-key")).toEqual({ from: "sync" });
  });

  it("只读查询严禁写入存储或隐式刷新 lastUsedAtMs，仅写入与 touchCacheEntry 更新访问时间", async () => {
    let clock = 1000;
    const localArea = createMemoryStorageArea();
    const port = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea,
      cacheMaxBytes: 10_000,
      autoEvictOnWrite: false,
      now: () => clock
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

    localArea.set.mockClear();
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

    expect(localArea.set).not.toHaveBeenCalled();
    expect(filteredBeforeTouch.map((item) => ({ key: item.key, lastUsedAtMs: item.lastUsedAtMs }))).toEqual([
      { key: "sub:1", lastUsedAtMs: 1000 }
    ]);
    expect(listedBeforeTouch.map((item) => ({ key: item.key, lastUsedAtMs: item.lastUsedAtMs }))).toEqual([
      { key: "sum:2", lastUsedAtMs: 2000 },
      { key: "sub:1", lastUsedAtMs: 1000 }
    ]);

    await port.touchCacheEntry("sub:1", 5000);
    expect(localArea.set).toHaveBeenCalledTimes(1);

    const listedAfterTouch = await port.listCacheEntries();
    expect(listedAfterTouch.map((item) => ({ key: item.key, lastUsedAtMs: item.lastUsedAtMs }))).toEqual([
      { key: "sub:1", lastUsedAtMs: 5000 },
      { key: "sum:2", lastUsedAtMs: 2000 }
    ]);

    const eviction = await port.evictCacheToBudget(250);
    expect(eviction.evictedKeys).toEqual(["sum:2"]);
    expect(await port.get("cache", "sub:1")).toEqual({ lines: ["alpha"] });
    expect(await port.get("cache", "sum:2")).toBeUndefined();
  });

  it("活跃 clipKey 免淘汰保护锁支持重入计数且在释放前保护在途视频缓存", async () => {
    const port = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea: createMemoryStorageArea(),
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
      localArea: createMemoryStorageArea()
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

  it("subscribe 按四类作用域分派变更事件并支持幂等退订", () => {
    const { emitter, emit } = createOnChangedEmitter();
    const port = createExtensionStoragePort({
      syncArea: createMemoryStorageArea(),
      localArea: createMemoryStorageArea(),
      onChanged: emitter
    });

    const events: StorageChangeEvent[] = [];
    const listener = vi.fn((event: StorageChangeEvent) => {
      events.push(event);
    });
    const unsubscribe = port.subscribe?.(listener);

    emit({ theme: { oldValue: "light", newValue: "dark" } }, "sync");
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
      { scope: "sync", changedKeys: ["theme"] },
      { scope: "local", changedKeys: ["apiKey"] },
      { scope: "cache", changedKeys: ["sub:1"] },
      { scope: "user-asset", changedKeys: ["note:1"] }
    ]);

    unsubscribe?.();
    unsubscribe?.();
    emit({ afterUnsubscribe: { newValue: true } }, "sync");
    expect(listener).toHaveBeenCalledTimes(4);
  });
});
