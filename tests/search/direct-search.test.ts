import { afterEach, expect, it, vi } from "vitest";
import { createResolveSearchProviderHandler } from "../../apps/extension/src/search/resolve-search-provider-handler.js";
import { EXTENSION_HTTP_SEARCH_PRESETS, normalizeExtensionSearchProvider } from "../../apps/extension/src/search/search-presets.js";
import { resolveWebSearchRuntime } from "../../apps/extension/src/search/search-runtime.js";
import { testSearchConnection } from "../../apps/extension/src/search/provider-test.js";
import type { ProviderHttpMessage } from "../../apps/extension/src/shared/messaging-protocol.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";

afterEach(() => vi.unstubAllGlobals());

const page = { title: "文档", url: "https://example.org/doc" };
const query = "中文 & MDN+";
const result = (payload: unknown) => ({ ok: true, status: 200, body: JSON.stringify(payload) });

function installSearch(order: string[], options: { activeId?: string; allowPaid?: boolean; key?: string; keys?: Record<string, string> } = {}) {
  const providers = order.map(id => {
    const preset = EXTENSION_HTTP_SEARCH_PRESETS.find(item => item.id === id)!;
    return normalizeExtensionSearchProvider({
      ...preset, id, presetId: id, baseUrl: preset.baseUrl || "https://example.org/prefix/search/"
    })!;
  });
  const handler = createResolveSearchProviderHandler({
    getSettings: async () => ({
      enableAgentBridge: false, activeSearchProviderId: options.activeId ?? "",
      allowPaidSearchProviders: options.allowPaid === true, webSearchMaxToolCalls: 1
    }),
    getSearchStore: async () => ({ providers, keys: { volcengine: options.key ?? "", ...options.keys } }),
    getOrder: async () => order,
    getHealth: async () => ({})
  });
  const http = vi.fn<(message: ProviderHttpMessage) => unknown>();
  installMinimalChromeHost({ replyStyle: "both", storage: true, replies: {
    "resolve-search-provider": () => new Promise(reply => handler({}, {}, reply)),
    "search-health": { ok: true },
    "search-cache": { ok: true, hit: false },
    "provider-http": http
  } });
  return { http, providers };
}

it("未开启 Bridge 和付费回退时跳过豆包，排序的免 Key 搜索可在一次额度内依次回退", async () => {
  const { http } = installSearch(["volcengine", "you", "contextdev", "keenable"], { key: crypto.randomUUID() });
  http.mockReturnValueOnce({ ok: true, status: 429, body: "" })
    .mockReturnValueOnce({ ok: true, status: 429, body: "" })
    .mockReturnValueOnce(result({ results: [{ ...page, snippet: "结果" }] }));
  const { runtime } = await resolveWebSearchRuntime();
  expect(runtime?.maxToolCalls).toBe(1);
  await expect(runtime!.executeSearch(query)).resolves.toEqual({
    platform: "Keenable", downgradedFrom: "You.com", results: [{ ...page, snippet: "结果" }]
  });
  const [you, context, keenable] = http.mock.calls.map(([msg]) => msg);
  expect(you.url).toBe("https://api.you.com/v1/agents/search?" + new URLSearchParams({ query, count: "5" }));
  expect(context.url).toBe("https://api.context.dev/v1/search");
  expect(JSON.parse(String(context.body))).toEqual({ query, limit: 5 });
  expect(keenable.url).toBe("https://api.keenable.ai/v1/search/public");
  expect(keenable.headers).toMatchObject({ "x-keenable-title": "BiliScript" });
  expect(JSON.parse(String(keenable.body))).toMatchObject({ query, max_results: 5 });
  expect(keenable.headers?.["x-api-key"]).toBeUndefined();
  expect(http.mock.calls.map(([msg]) => msg.headers?.authorization)).toEqual([undefined, undefined, undefined]);
});

it("Keenable 填写 Key 后改走带 Key 搜索接口", async () => {
  const key = crypto.randomUUID();
  const { http } = installSearch(["keenable"], { keys: { keenable: key } });
  http.mockReturnValueOnce(result({ results: [{ ...page, snippet: "结果" }] }));
  const { runtime } = await resolveWebSearchRuntime();
  await expect(runtime!.executeSearch(query)).resolves.toEqual({
    platform: "Keenable", results: [{ ...page, snippet: "结果" }]
  });
  const [keenable] = http.mock.calls.map(([msg]) => msg);
  expect(keenable.url).toBe("https://api.keenable.ai/v1/search");
  expect(keenable.headers).toMatchObject({ "x-keenable-title": "BiliScript", "x-api-key": key });
  expect(JSON.parse(String(keenable.body))).toMatchObject({ query, max_results: 5 });
});

it("豆包额度错误即使在 HTTP 200 中也应触发回退，返回 Context.dev 摘要", async () => {
  const key = crypto.randomUUID();
  const { http } = installSearch(["volcengine", "contextdev"], { allowPaid: true, key });
  http.mockReturnValueOnce(result({ ResponseMetadata: { Error: { CodeN: 10406 } } }))
    .mockReturnValueOnce(result({ results: [{ ...page, description: "说明" }] }));
  const { runtime } = await resolveWebSearchRuntime();
  await expect(runtime!.executeSearch(query)).resolves.toMatchObject({
    platform: "Context.dev", results: [{ ...page, snippet: "说明" }],
    paidFallback: { platform: "豆包搜索", reason: "balance", fallbackTo: "Context.dev" }
  });
  const [paid, free] = http.mock.calls.map(([msg]) => msg);
  expect(paid.url).toBe("https://open.feedcoopapi.com/search_api/web_search");
  expect(paid.headers?.authorization).toBe("Bearer " + key);
  expect(free.headers?.authorization).toBeUndefined();
  expect(JSON.parse(String(paid.body))).toEqual({ Query: query, Count: 5, SearchType: "web", Filter: { NeedUrl: true } });
});

it("单选豆包使用该平台自己的 Key，读取网页摘要并跳过无链接卡片", async () => {
  const { http } = installSearch(["you", "volcengine"], { activeId: "volcengine", key: crypto.randomUUID() });
  http.mockReturnValueOnce(result({ Result: { WebResults: [
    { Title: "卡片" }, { Title: page.title, Url: page.url, Summary: "摘要", Snippet: "短句" }
  ] } }));
  const { runtime } = await resolveWebSearchRuntime();
  await expect(runtime!.executeSearch(query)).resolves.toEqual({
    platform: "豆包搜索", paid: true, results: [{ ...page, snippet: "摘要" }]
  });
  expect(http).toHaveBeenCalledOnce();
});

it("未配置豆包 Key 时即使允许付费也只请求 You.com，合并网页和新闻并去重", async () => {
  const { http } = installSearch(["volcengine", "you"], { allowPaid: true });
  http.mockReturnValueOnce(result({ results: {
    web: [{ ...page, snippets: ["段落", "二"] }],
    news: [page, { title: "新闻", url: "https://example.org/news", description: "正文" }]
  } }));
  const { runtime } = await resolveWebSearchRuntime();
  await expect(runtime!.executeSearch(query)).resolves.toEqual({
    platform: "You.com",
    results: [{ ...page, snippet: "段落 二" }, { title: "新闻", url: "https://example.org/news", snippet: "正文" }]
  });
  expect(http).toHaveBeenCalledOnce();
});

it("SearXNG 保留部署子路径，最多展示五条，禁用 JSON 时提示检查实例", async () => {
  const { http, providers } = installSearch(["searxng"]);
  const results = Array.from({ length: 8 }, (_, i) => ({ ...page, url: page.url + i, content: "摘要" }));
  http.mockReturnValueOnce(result({ results })).mockReturnValueOnce({ ok: true, status: 403, body: "" });
  const { runtime } = await resolveWebSearchRuntime();
  const response = await runtime!.executeSearch(query);
  expect(response.results).toHaveLength(5);
  expect(response.results[0].snippet).toBe("摘要");
  const url = new URL(String(http.mock.calls[0][0].url));
  expect(url.pathname).toBe("/prefix/search");
  expect(Object.fromEntries(url.searchParams)).toEqual({ q: query, format: "json" });
  await expect(testSearchConnection(providers[0])).resolves.toMatchObject({ ok: false, error: expect.stringContaining("JSON") });
});
