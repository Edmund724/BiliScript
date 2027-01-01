import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

const mocks = vi.hoisted(() => ({
  executeWebSearch: vi.fn(),
  resolveDraftApiKey: vi.fn()
}));

vi.mock("@biliscript/core/search/search-executor", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@biliscript/core/search/search-executor")>();
  return {
    ...actual,
    executeWebSearch: mocks.executeWebSearch
  };
});

vi.mock("../../apps/extension/src/search/search-provider-store.js", () => ({
  searchProviderStore: {
    resolveDraftApiKey: mocks.resolveDraftApiKey
  }
}));

async function loadModule() {
  return import("../../apps/extension/src/search/provider-test.js");
}

beforeEach(() => {
  resetModuleState();
  mocks.executeWebSearch.mockReset();
  mocks.resolveDraftApiKey.mockReset().mockResolvedValue("");
});

describe("testSearchConnection", () => {
  it("空 baseUrl 直接拦截，不查 Key、不发搜索", async () => {
    const { testSearchConnection } = await loadModule();
    await expect(testSearchConnection({ presetId: "tavily", type: "tavily", baseUrl: "   " })).resolves.toEqual({
      ok: false,
      error: "请填写 API 地址"
    });
    expect(mocks.resolveDraftApiKey).not.toHaveBeenCalled();
    expect(mocks.executeWebSearch).not.toHaveBeenCalled();
  });

  it("Key 必填预设未填且无已存 Key 时返回「请先填写 API Key」", async () => {
    const { testSearchConnection } = await loadModule();
    mocks.resolveDraftApiKey.mockResolvedValueOnce("");
    await expect(
      testSearchConnection({
        id: "search_exa",
        presetId: "exa",
        type: "exa",
        baseUrl: "https://api.exa.ai",
        apiKey: "",
        requiresKey: true
      })
    ).resolves.toEqual({
      ok: false,
      error: "请先填写 API Key"
    });
    expect(mocks.resolveDraftApiKey).toHaveBeenCalledWith("", "search_exa");
    expect(mocks.executeWebSearch).not.toHaveBeenCalled();
  });

  it("非 DeepSeek 平台经 resolveDraftApiKey 取草稿或已存 Key 并发起单引擎常量测试", async () => {
    const { SEARCH_TEST_QUERY, testSearchConnection } = await loadModule();
    mocks.resolveDraftApiKey.mockResolvedValueOnce("sk-resolved");
    mocks.executeWebSearch.mockResolvedValueOnce({
      results: [
        { title: "1", url: "https://a.example.com", snippet: "a" },
        { title: "2", url: "https://b.example.com", snippet: "b" }
      ],
      platform: "Exa"
    });

    await expect(
      testSearchConnection({
        id: "search_exa",
        presetId: "exa",
        type: "exa",
        baseUrl: "https://api.exa.ai",
        apiKey: "",
        requiresKey: true
      })
    ).resolves.toEqual({
      ok: true,
      message: "连接成功 · 2 条结果"
    });
    expect(SEARCH_TEST_QUERY).toBe("联网搜索测试");
    expect(mocks.executeWebSearch).toHaveBeenCalledWith(
      { type: "exa", baseUrl: "https://api.exa.ai", apiKey: "sk-resolved" },
      "联网搜索测试",
      expect.objectContaining({ http: expect.objectContaining({ request: expect.any(Function) }) })
    );
  });

  it("Firecrawl 支持免 Key 测试，提供 Key 后发起带 Key 测试", async () => {
    const { testSearchConnection } = await loadModule();
    mocks.resolveDraftApiKey.mockResolvedValueOnce("");
    mocks.executeWebSearch.mockResolvedValueOnce({
      results: [{ title: "0", url: "https://fc.example.com/keyless", snippet: "ok" }],
      platform: "Firecrawl"
    });
    await expect(
      testSearchConnection({
        id: "search_firecrawl",
        presetId: "firecrawl",
        type: "firecrawl",
        baseUrl: "https://api.firecrawl.dev",
        apiKey: ""
      })
    ).resolves.toEqual({
      ok: true,
      message: "连接成功 · 1 条结果"
    });
    expect(mocks.executeWebSearch).toHaveBeenCalledWith(
      { type: "firecrawl", baseUrl: "https://api.firecrawl.dev", apiKey: "" },
      "联网搜索测试",
      expect.objectContaining({ http: expect.objectContaining({ request: expect.any(Function) }) })
    );

    mocks.resolveDraftApiKey.mockResolvedValueOnce("fc-test-key");
    mocks.executeWebSearch.mockResolvedValueOnce({
      results: [{ title: "1", url: "https://fc.example.com", snippet: "ok" }],
      platform: "Firecrawl"
    });
    await expect(
      testSearchConnection({
        id: "search_firecrawl",
        presetId: "firecrawl",
        type: "firecrawl",
        baseUrl: "https://api.firecrawl.dev",
        apiKey: "fc-test-key"
      })
    ).resolves.toEqual({
      ok: true,
      message: "连接成功 · 1 条结果"
    });
    expect(mocks.executeWebSearch).toHaveBeenCalledWith(
      { type: "firecrawl", baseUrl: "https://api.firecrawl.dev", apiKey: "fc-test-key" },
      "联网搜索测试",
      expect.objectContaining({ http: expect.objectContaining({ request: expect.any(Function) }) })
    );
  });

  it("映射 0 结果 / quota / auth / 其余失败五态", async () => {
    const { testSearchConnection } = await loadModule();

    mocks.executeWebSearch.mockResolvedValueOnce({ results: [], platform: "Tavily" });
    await expect(
      testSearchConnection({ presetId: "tavily", type: "tavily", baseUrl: "https://api.tavily.com" })
    ).resolves.toEqual({ ok: false, error: "未返回结果" });

    mocks.executeWebSearch.mockRejectedValueOnce(Object.assign(new Error("HTTP 429"), { status: 429 }));
    await expect(
      testSearchConnection({ presetId: "tavily", type: "tavily", baseUrl: "https://api.tavily.com" })
    ).resolves.toEqual({ ok: false, error: "免 Key 搜索已限流或额度用尽，请稍后重试或换用其他平台" });

    mocks.executeWebSearch.mockRejectedValueOnce(Object.assign(new Error("HTTP 401"), { status: 401 }));
    await expect(
      testSearchConnection({ presetId: "tavily", type: "tavily", baseUrl: "https://api.tavily.com" })
    ).resolves.toEqual({ ok: false, error: "该平台拒绝了免 Key 搜索，请检查服务地址或更换平台" });

    mocks.executeWebSearch.mockRejectedValueOnce(new Error("network timeout"));
    await expect(
      testSearchConnection({ presetId: "tavily", type: "tavily", baseUrl: "https://api.tavily.com" })
    ).resolves.toEqual({ ok: false, error: "暂时无法连接搜索平台，请检查网络和接口地址后重试" });
  });
});
