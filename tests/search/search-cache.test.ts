import { createMemoryStorageArea } from "../helpers/memory-storage-area.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SEARCH_CACHE_KEY,
  SEARCH_CACHE_MAX_ENTRIES,
  SEARCH_CACHE_TTL_MS,
  clearSearchCache,
  getSearchCacheEntry,
  normalizeSearchCacheQuery,
  putSearchCacheEntry,
  searchCacheKey
} from "../../apps/extension/src/search/search-cache.js";

const RESULT = { title: "t", url: "https://example.com", snippet: "s" };

let localFixture: Record<string, unknown>;

function asKeys(keys: unknown): string[] {
  return (Array.isArray(keys) ? keys : keys && typeof keys === "object" ? Object.keys(keys) : [keys]) as string[];
}

function readFixture(fixture: Record<string, unknown>, keys: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of asKeys(keys)) {
    if (key in fixture) out[key] = fixture[key];
  }
  return out;
}

function stubLocalStorage(
  overrides: Partial<Record<"get" | "set" | "remove", ReturnType<typeof vi.fn>>> = {}
): void {
  localFixture = {};
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: vi.fn(async (keys: unknown) => readFixture(localFixture, keys)),
        set: vi.fn(async (items: Record<string, unknown>) => {
          Object.assign(localFixture, items);
        }),
        remove: vi.fn(async (keys: unknown) => {
          for (const key of asKeys(keys)) delete localFixture[key];
        }),
        ...overrides
      }
    }
  });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("search-cache 键与归一（§5 / §10 第 37 行）", () => {
  it("键 = 64 位十六进制（两个不同盐的 32 位 lane），只含 [0-9a-f]，不落查询明文", () => {
    const query = "BiliBili 免 Key 搜索";
    const key = searchCacheKey(query);

    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(key).not.toContain("bilibili");
    expect(key).not.toContain("免");
    expect(searchCacheKey("abc")).not.toBe(searchCacheKey("abd"));
  });

  it("归一 = trim + 连续空白折叠单空格 + toLowerCase；同键跨大小写/空白不敏感", () => {
    expect(normalizeSearchCacheQuery("  BiliBili\t AI \n 搜索 ")).toBe("bilibili ai 搜索");
    expect(searchCacheKey("  BiliBili   AI ")).toBe(searchCacheKey("bilibili ai"));
    expect(searchCacheKey("bilibili ai")).not.toBe(searchCacheKey("bilibili  ai 搜索"));
  });
});

describe("search-cache 叶：读写 / TTL / 上限（§5 / §10 第 38 行）", () => {
  it("并发写入保留两条会话结果，清空等待在途写入", async () => {
    const local = createMemoryStorageArea();
    const session = createMemoryStorageArea();
    vi.stubGlobal("chrome", { storage: { local, session } });
    const value = { results: [RESULT], platform: "Tavily" };
    await Promise.all([putSearchCacheEntry("a", value), putSearchCacheEntry("b", value)]);
    expect(await getSearchCacheEntry("a")).toMatchObject(value);
    expect(await getSearchCacheEntry("b")).toMatchObject(value);
    await Promise.all([putSearchCacheEntry("c", value), clearSearchCache()]);
    expect(await getSearchCacheEntry("c")).toBeNull();
    expect(local.set).not.toHaveBeenCalled();
  });

  it("put → get 回原值（results / platform / ts），单键存整张映射、键名哈希", async () => {
    stubLocalStorage();
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    await putSearchCacheEntry("bilibili ai", { results: [RESULT], platform: "Firecrawl" });
    const entry = await getSearchCacheEntry("  BiliBili   AI ");

    expect(entry).toEqual({ results: [RESULT], platform: "Firecrawl", ts: 1_000_000 });
    const stored = localFixture[SEARCH_CACHE_KEY] as Record<string, unknown>;
    expect(Object.keys(stored)).toEqual([searchCacheKey("bilibili ai")]);
    expect(Object.keys(stored)[0]).toMatch(/^[0-9a-f]{16}$/);
  });

  it("跨引擎同 query 同一条：键不含引擎 / 条数 / 链位次（后写覆盖先写）", async () => {
    stubLocalStorage();

    await putSearchCacheEntry("q", { results: [], platform: "Firecrawl" });
    await putSearchCacheEntry("q", { results: [RESULT], platform: "Tavily" });

    const stored = localFixture[SEARCH_CACHE_KEY] as Record<string, unknown>;
    expect(Object.keys(stored)).toHaveLength(1);
    await expect(getSearchCacheEntry("q")).resolves.toMatchObject({ results: [RESULT], platform: "Tavily" });
  });

  it("TTL 固定 300s：299999ms 命中、满 300s 未命中", async () => {
    stubLocalStorage();
    expect(SEARCH_CACHE_TTL_MS).toBe(300000);
    vi.useFakeTimers();
    vi.setSystemTime(0);

    await putSearchCacheEntry("q", { results: [RESULT], platform: "Firecrawl" });

    vi.setSystemTime(SEARCH_CACHE_TTL_MS - 1);
    await expect(getSearchCacheEntry("q")).resolves.toMatchObject({ platform: "Firecrawl" });
    vi.setSystemTime(SEARCH_CACHE_TTL_MS);
    await expect(getSearchCacheEntry("q")).resolves.toBeNull();
  });

  it("过期条目在写路径清掉（内存内过期清理）", async () => {
    stubLocalStorage();
    vi.useFakeTimers();
    vi.setSystemTime(0);
    await putSearchCacheEntry("old", { results: [], platform: "Firecrawl" });

    vi.setSystemTime(SEARCH_CACHE_TTL_MS + 1);
    await putSearchCacheEntry("new", { results: [], platform: "Tavily" });

    const stored = localFixture[SEARCH_CACHE_KEY] as Record<string, unknown>;
    expect(Object.keys(stored)).toEqual([searchCacheKey("new")]);
  });

  it("上限 50 条：按 ts 淘汰最旧（第 51 条写入挤出最老一条）", async () => {
    stubLocalStorage();
    expect(SEARCH_CACHE_MAX_ENTRIES).toBe(50);
    vi.useFakeTimers();
    vi.setSystemTime(0);

    for (let index = 0; index <= SEARCH_CACHE_MAX_ENTRIES; index += 1) {
      vi.setSystemTime(index);
      await putSearchCacheEntry(`q${index}`, { results: [], platform: "Tavily" });
    }

    const stored = localFixture[SEARCH_CACHE_KEY] as Record<string, unknown>;
    expect(Object.keys(stored)).toHaveLength(SEARCH_CACHE_MAX_ENTRIES);
    await expect(getSearchCacheEntry("q0")).resolves.toBeNull();
    await expect(getSearchCacheEntry("q1")).resolves.toMatchObject({ platform: "Tavily" });
    await expect(getSearchCacheEntry(`q${SEARCH_CACHE_MAX_ENTRIES}`)).resolves.toMatchObject({ platform: "Tavily" });
  });
});

describe("search-cache 叶容错与 clear（§5：缓存绝不影响回答）", () => {
  it("读失败 → 按未命中（不抛）", async () => {
    stubLocalStorage({ get: vi.fn(async () => { throw new Error("storage read failed"); }) });

    await expect(getSearchCacheEntry("q")).resolves.toBeNull();
  });

  it("写失败 → 静默 no-op（不抛）", async () => {
    stubLocalStorage({ set: vi.fn(async () => { throw new Error("QUOTA_BYTES_PER_ITEM"); }) });

    await expect(putSearchCacheEntry("q", { results: [RESULT], platform: "Firecrawl" })).resolves.toBeUndefined();
  });

  it("存储值畸形（非对象 / 条目形状不对 / results 元素畸形）→ 按未命中", async () => {
    stubLocalStorage();

    localFixture[SEARCH_CACHE_KEY] = "junk";
    await expect(getSearchCacheEntry("q")).resolves.toBeNull();
    localFixture[SEARCH_CACHE_KEY] = { [searchCacheKey("q")]: { results: "no", platform: 1, ts: "x" } };
    await expect(getSearchCacheEntry("q")).resolves.toBeNull();
    localFixture[SEARCH_CACHE_KEY] = {
      [searchCacheKey("q")]: { results: [null, { title: 1, url: "https://a.com" }], platform: "Tavily", ts: Date.now() }
    };
    await expect(getSearchCacheEntry("q")).resolves.toBeNull();
  });

  it("clearSearchCache 清空整键（撤回入口已接线，见 entry/background.ts 两处）", async () => {
    stubLocalStorage();
    await putSearchCacheEntry("q", { results: [RESULT], platform: "Firecrawl" });

    await clearSearchCache();

    await expect(getSearchCacheEntry("q")).resolves.toBeNull();
    expect(localFixture[SEARCH_CACHE_KEY]).toBeUndefined();
  });
});
