import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeHost, type ChromeHost } from "../helpers/chrome-host.js";
import {
  CACHE_FAMILIES,
  CacheWriteError,
  LRU_INDEX_ENTRY_PREFIX,
  LRU_MANIFEST_STORAGE_KEY,
  buildLruIndexEntryKey,
  listStorageKeysByPrefix,
  parseBvidFromCacheKey
} from "../../apps/extension/src/core/cache-lru.js";

let storage: ChromeHost;

beforeEach(() => {
  storage = installChromeHost();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("cache-lru 键工具与错误类型", () => {
  it("buildLruIndexEntryKey 按共享前缀拼接索引键", () => {
    const key = buildLruIndexEntryKey({
      family: "biliscript_lvs_raw_",
      bvid: "BV1a",
      cacheKey: "biliscript_lvs_raw_BV1a_1_a_1"
    });
    expect(key).toBe(`${LRU_INDEX_ENTRY_PREFIX}biliscript_lvs_raw_:BV1a:biliscript_lvs_raw_BV1a_1_a_1`);
    expect(LRU_MANIFEST_STORAGE_KEY).toBe("biliscript_cache_lru_index");
    expect(CACHE_FAMILIES).toContain("biliscript_subtitle_cache_");
  });

  it("parseBvidFromCacheKey 剥离 family 前缀并截断到首个下划线", () => {
    expect(parseBvidFromCacheKey("biliscript_lvs_raw_BV1xx2_9_id_sub-1_3", "biliscript_lvs_raw_")).toBe("BV1xx2");
    expect(parseBvidFromCacheKey("biliscript_subtitle_cache_BV1a_7_url_a.b.com_p_1", "biliscript_subtitle_cache_")).toBe("BV1a");
    expect(parseBvidFromCacheKey("no_prefix_BV1c_1_x")).toBe("no");
    expect(parseBvidFromCacheKey("BV1plain")).toBe("BV1plain");
    expect(parseBvidFromCacheKey(null)).toBe("");
  });

  it("CacheWriteError 保留错误名与可选 cause", () => {
    const rootCause = new Error("quota");
    const errWithCause = new CacheWriteError("写入失败", rootCause);
    expect(errWithCause).toBeInstanceOf(Error);
    expect(errWithCause.name).toBe("CacheWriteError");
    expect(errWithCause.cause).toBe(rootCause);

    const errPlain = new CacheWriteError("普通失败");
    expect(errPlain.cause).toBeUndefined();
  });
});

describe("listStorageKeysByPrefix：优先 getKeys，旧环境回退 get(null)", () => {
  it("支持 getKeys() 时按前缀过滤键且不触发全库 get(null)", async () => {
    await storage.local.set({
      biliscript_lvs_raw_BV1a_1: { v: 1 },
      biliscript_lvs_raw_BV1b_1: { v: 2 },
      biliscript_lvs_summary_BV1a_1: { v: 3 }
    });

    const rawKeys = await listStorageKeysByPrefix("biliscript_lvs_raw_");
    expect(rawKeys.sort()).toEqual(["biliscript_lvs_raw_BV1a_1", "biliscript_lvs_raw_BV1b_1"]);
    expect(storage.local.getKeys).toHaveBeenCalledTimes(1);
    expect(storage.local.get).not.toHaveBeenCalled();

    const allKeys = await listStorageKeysByPrefix("");
    expect(allKeys.sort()).toEqual([
      "biliscript_lvs_raw_BV1a_1",
      "biliscript_lvs_raw_BV1b_1",
      "biliscript_lvs_summary_BV1a_1"
    ]);
  });

  it("缺少 getKeys() 时回退 get(null) 列出匹配前缀的键", async () => {
    await storage.local.set({
      biliscript_subtitle_cache_BV1a_1: { v: 1 },
      biliscript_lvs_summary_BV1a_1: { v: 2 }
    });
    const localWithoutGetKeys = storage.local as unknown as { getKeys?: unknown };
    delete localWithoutGetKeys.getKeys;

    const matched = await listStorageKeysByPrefix("biliscript_subtitle_cache_");
    expect(matched).toEqual(["biliscript_subtitle_cache_BV1a_1"]);
    expect(storage.local.get).toHaveBeenCalledWith(null);
  });

  it("chrome.storage.local 不可用时抛出明确错误", async () => {
    vi.stubGlobal("chrome", {});
    await expect(listStorageKeysByPrefix("biliscript_")).rejects.toThrow("chrome.storage.local 不可用");
  });
});
