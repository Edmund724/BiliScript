import { describe, expect, it, vi } from "vitest";
import {
  CacheWriteError,
  DEFAULT_CACHE_LRU_MAX_BYTES,
  computeCacheTotalBytes,
  createActiveClipEvictionLockRegistry,
  createCacheLruStore,
  createInMemoryCacheLruBackingStore,
  estimateCacheEntryBytes,
  isClipEvictionProtected,
  listStorageKeysByPrefixFromPort,
  planCacheEviction,
  queryCacheEntriesReadOnly,
  withActiveClipEvictionLock,
  type CacheEntryMetadata,
  type CacheLruBackingRecord,
  type CacheLruBackingStore
} from "@biliscript/core/settings/cache-lru";
import type { StoragePort, StorageScope } from "@biliscript/core/ports/storage";

function makeEntry(overrides: Partial<CacheEntryMetadata> & Pick<CacheEntryMetadata, "key" | "clipKey">): CacheEntryMetadata {
  return {
    family: "biliscript_subtitle_cache_",
    bytes: 100,
    updatedAtMs: 1000,
    lastUsedAtMs: 1000,
    ...overrides
  };
}

describe("cache-lru core: active clip eviction lock and pure LRU planning", () => {
  it("supports re-entrant ref-counted leases with idempotent release", () => {
    const registry = createActiveClipEvictionLockRegistry();
    const first = registry.acquire("bilibili|BV1a|1");
    const second = registry.acquire("bilibili|BV1a|1");

    expect(registry.isProtected("bilibili|BV1a|1")).toBe(true);
    expect(registry.getLeaseCount("bilibili|BV1a|1")).toBe(2);
    expect(isClipEvictionProtected(registry.getActiveClipKeys(), "bilibili|BV1a|1")).toBe(true);

    first.release();
    first.release();
    expect(registry.isProtected("bilibili|BV1a|1")).toBe(true);
    expect(registry.getLeaseCount("bilibili|BV1a|1")).toBe(1);

    second.release();
    expect(registry.isProtected("bilibili|BV1a|1")).toBe(false);
    expect(registry.getLeaseCount("bilibili|BV1a|1")).toBe(0);
    expect(registry.getActiveClipKeys().size).toBe(0);
  });

  it("releases active clip lock in finally even when guarded task throws", async () => {
    const store = createCacheLruStore();
    await expect(
      withActiveClipEvictionLock(store, "youtube|abc123|yt", async () => {
        expect(store.getActiveClipKeys().has("youtube|abc123|yt")).toBe(true);
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");

    expect(store.getActiveClipKeys().has("youtube|abc123|yt")).toBe(false);
  });

  it("evicts oldest non-protected entries first while preserving active locked clip entries", () => {
    const entries: CacheEntryMetadata[] = [
      makeEntry({ key: "k-active-old", clipKey: "clip-active", bytes: 400, lastUsedAtMs: 100 }),
      makeEntry({ key: "k-other-1", clipKey: "clip-1", bytes: 300, lastUsedAtMs: 200 }),
      makeEntry({ key: "k-other-2", clipKey: "clip-2", bytes: 300, lastUsedAtMs: 300 }),
      makeEntry({ key: "k-other-3", clipKey: "clip-3", bytes: 200, lastUsedAtMs: 400 })
    ];

    const plan = planCacheEviction(entries, {
      maxBytes: 600,
      protectedClipKeys: new Set(["clip-active"])
    });

    expect(plan.evictedKeys).toEqual(["k-other-1", "k-other-2"]);
    expect(plan.skippedProtectedEntries.map((entry) => entry.key)).toEqual(["k-active-old"]);
    expect(plan.freedBytes).toBe(600);
    expect(plan.remainingBytes).toBe(600);
    expect(plan.overBudgetWithProtectedOnly).toBe(false);
    expect(plan.protectedClipKeys).toEqual(["clip-active"]);
  });

  it("marks overBudgetWithProtectedOnly when only protected entries keep cache above budget", () => {
    const entries: CacheEntryMetadata[] = [
      makeEntry({ key: "k-active-a", clipKey: "clip-active", bytes: 500, lastUsedAtMs: 10 }),
      makeEntry({ key: "k-active-b", clipKey: "clip-active", bytes: 400, lastUsedAtMs: 20 }),
      makeEntry({ key: "k-free", clipKey: "clip-free", bytes: 200, lastUsedAtMs: 30 })
    ];

    const plan = planCacheEviction(entries, {
      maxBytes: 600,
      protectedClipKeys: new Set(["clip-active"])
    });

    expect(plan.evictedKeys).toEqual(["k-free"]);
    expect(plan.remainingBytes).toBe(900);
    expect(plan.overBudgetWithProtectedOnly).toBe(true);
  });

  it("read-only queries and metadata inspection never mutate lastUsedAtMs", async () => {
    let clock = 1000;
    const store = createCacheLruStore(createInMemoryCacheLruBackingStore(), {
      defaultMaxBytes: 1000,
      autoEvictOnWrite: false,
      now: () => clock
    });

    await store.writeCacheEntry("sub:1", { text: "alpha" }, {
      family: "biliscript_subtitle_cache_",
      clipKey: "clip-1",
      bytes: 200,
      nowMs: 1000
    });
    await store.writeCacheEntry("sum:1", { summary: "beta" }, {
      family: "biliscript_lvs_summary_",
      clipKey: "clip-2",
      bytes: 300,
      nowMs: 2000
    });

    clock = 99999;

    const allListed = await store.listCacheEntries();
    const subListed = await store.listCacheEntries("biliscript_subtitle_cache_");
    const meta1 = await store.getCacheEntryMetadata("sub:1");
    const rawVal = await store.readCacheEntryReadOnly("sub:1");
    const totalBytes = await store.getCacheTotalBytes();
    const subBytes = await store.getCacheTotalBytes("biliscript_subtitle_cache_");

    expect(rawVal).toEqual({ text: "alpha" });
    expect(totalBytes).toBe(500);
    expect(subBytes).toBe(200);
    expect(allListed.map((e) => ({ key: e.key, lastUsedAtMs: e.lastUsedAtMs }))).toEqual([
      { key: "sum:1", lastUsedAtMs: 2000 },
      { key: "sub:1", lastUsedAtMs: 1000 }
    ]);
    expect(subListed).toHaveLength(1);
    expect(meta1?.lastUsedAtMs).toBe(1000);

    const touched = await store.touchCacheEntry("sub:1", 5000);
    expect(touched).toBe(true);
    const meta1AfterTouch = await store.getCacheEntryMetadata("sub:1");
    expect(meta1AfterTouch?.lastUsedAtMs).toBe(5000);

    const report = await store.evictCacheToBudget(250);
    expect(report.evictedKeys).toEqual(["sum:1"]);
    expect(await store.readCacheEntryReadOnly("sub:1")).toEqual({ text: "alpha" });
    expect(await store.readCacheEntryReadOnly("sum:1")).toBeUndefined();
  });

  it("evicts previously locked clip once its active lease is released", async () => {
    const store = createCacheLruStore(createInMemoryCacheLruBackingStore(), {
      defaultMaxBytes: 500,
      autoEvictOnWrite: true
    });

    const lease = store.acquireActiveClipLock("clip-playing");
    await store.writeCacheEntry("playing:sub", "a", {
      family: "biliscript_subtitle_cache_",
      clipKey: "clip-playing",
      bytes: 300,
      nowMs: 100
    });
    await store.writeCacheEntry("idle:sub", "b", {
      family: "biliscript_subtitle_cache_",
      clipKey: "clip-idle",
      bytes: 300,
      nowMs: 200
    });

    expect(await store.readCacheEntryReadOnly("playing:sub")).toBe("a");
    expect(await store.readCacheEntryReadOnly("idle:sub")).toBeUndefined();

    lease.release();
    const afterRelease = await store.evictCacheToBudget(200);
    expect(afterRelease.evictedKeys).toEqual(["playing:sub"]);
    expect(await store.getCacheTotalBytes()).toBe(0);
  });

  it("protects early chunks of an active transcribing clip while streaming writes exceed budget", async () => {
    const store = createCacheLruStore(createInMemoryCacheLruBackingStore(), {
      defaultMaxBytes: 500,
      autoEvictOnWrite: true
    });

    await store.writeCacheEntry("other:seg0", "idle-0", {
      family: "biliscript_lvs_raw_",
      clipKey: "bilibili|BV1idle|1",
      bytes: 200,
      nowMs: 100
    });

    const lease = store.acquireActiveClipLock("bilibili|BV1long|1");
    await store.writeCacheEntry("long:seg0", "part-0", {
      family: "biliscript_lvs_raw_",
      clipKey: "bilibili|BV1long|1",
      bytes: 220,
      nowMs: 200
    });
    await store.writeCacheEntry("long:seg1", "part-1", {
      family: "biliscript_lvs_raw_",
      clipKey: "bilibili|BV1long|1",
      bytes: 220,
      nowMs: 300
    });
    await store.writeCacheEntry("long:seg2", "part-2", {
      family: "biliscript_lvs_raw_",
      clipKey: "bilibili|BV1long|1",
      bytes: 220,
      nowMs: 400
    });

    expect(await store.readCacheEntryReadOnly("other:seg0")).toBeUndefined();
    expect(await store.readCacheEntryReadOnly("long:seg0")).toBe("part-0");
    expect(await store.readCacheEntryReadOnly("long:seg1")).toBe("part-1");
    expect(await store.readCacheEntryReadOnly("long:seg2")).toBe("part-2");
    expect(await store.getCacheTotalBytes()).toBe(660);

    lease.release();
    const report = await store.evictCacheToBudget(500);
    expect(report.evictedKeys).toEqual(["long:seg0"]);
    expect(await store.readCacheEntryReadOnly("long:seg0")).toBeUndefined();
    expect(await store.readCacheEntryReadOnly("long:seg1")).toBe("part-1");
    expect(await store.readCacheEntryReadOnly("long:seg2")).toBe("part-2");
  });

  it("wraps backing store write failure in CacheWriteError and supports pure helpers", async () => {
    const failingStore = createCacheLruStore({
      async getRecord() {
        return undefined;
      },
      async putRecord() {
        throw new Error("disk full");
      },
      async deleteRecords() {},
      async listMetadata() {
        return [];
      }
    });

    await expect(
      failingStore.writeCacheEntry("k1", { a: 1 }, { family: "f", clipKey: "c", bytes: 10 })
    ).rejects.toBeInstanceOf(CacheWriteError);

    expect(DEFAULT_CACHE_LRU_MAX_BYTES).toBe(100 * 1024 * 1024);
    expect(estimateCacheEntryBytes("中文")).toBe(6);
    expect(estimateCacheEntryBytes(new Uint8Array(12))).toBe(12);
    expect(
      computeCacheTotalBytes(
        [
          makeEntry({ key: "a", clipKey: "c1", family: "f1", bytes: 10 }),
          makeEntry({ key: "b", clipKey: "c2", family: "f2", bytes: 25 })
        ],
        "f2"
      )
    ).toBe(25);
    expect(
      queryCacheEntriesReadOnly(
        [
          makeEntry({ key: "a", clipKey: "c1", family: "f1", lastUsedAtMs: 10 }),
          makeEntry({ key: "b", clipKey: "c2", family: "f1", lastUsedAtMs: 30 })
        ],
        { clipKey: "c1" }
      ).map((entry) => entry.key)
    ).toEqual(["a"]);
  });

  it("lists keys by prefix from StoragePort", async () => {
    const port: Pick<StoragePort, "listKeys"> = {
      async listKeys(_scope: StorageScope, _prefix?: string) {
        return ["biliscript_lvs_raw_1", "biliscript_lvs_summary_1", "other_key"];
      }
    };

    const filtered = await listStorageKeysByPrefixFromPort(port, "biliscript_lvs_raw_");
    expect(filtered).toEqual(["biliscript_lvs_raw_1"]);
  });

  it("uses getMetadata and updateMetadata on touchCacheEntry without rewriting record via putRecord", async () => {
    const records = new Map<string, CacheLruBackingRecord>();
    const getRecord = vi.fn(async (key: string) => records.get(key));
    const putRecord = vi.fn(async (key: string, record: CacheLruBackingRecord) => {
      records.set(key, record);
    });
    const getMetadata = vi.fn(async (key: string) => records.get(key)?.metadata);
    const updateMetadata = vi.fn(async (key: string, metadata: CacheEntryMetadata) => {
      const existing = records.get(key);
      if (existing) {
        records.set(key, { value: existing.value, metadata });
      }
    });
    const backing: CacheLruBackingStore = {
      getRecord,
      putRecord,
      getMetadata,
      updateMetadata,
      async deleteRecords(keys) {
        for (const key of keys) {
          records.delete(key);
        }
      },
      async listMetadata() {
        return [...records.values()].map((entry) => entry.metadata);
      }
    };

    const store = createCacheLruStore(backing, { autoEvictOnWrite: false });
    await store.writeCacheEntry(
      "sub:large",
      { payload: "huge-blob" },
      { family: "biliscript_subtitle_cache_", clipKey: "clip-1", bytes: 4096, nowMs: 1000 }
    );

    putRecord.mockClear();
    getRecord.mockClear();

    const metaBefore = await store.getCacheEntryMetadata("sub:large");
    expect(metaBefore?.lastUsedAtMs).toBe(1000);
    expect(getMetadata).toHaveBeenCalledWith("sub:large");
    expect(getRecord).not.toHaveBeenCalled();

    const touched = await store.touchCacheEntry("sub:large", 8000);
    expect(touched).toBe(true);
    expect(updateMetadata).toHaveBeenCalledTimes(1);
    expect(updateMetadata).toHaveBeenCalledWith(
      "sub:large",
      expect.objectContaining({ key: "sub:large", lastUsedAtMs: 8000 })
    );
    expect(putRecord).not.toHaveBeenCalled();
    expect(getRecord).not.toHaveBeenCalled();
    expect(await store.readCacheEntryReadOnly("sub:large")).toEqual({ payload: "huge-blob" });
  });
});
