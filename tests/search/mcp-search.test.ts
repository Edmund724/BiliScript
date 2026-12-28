import { afterEach, describe, expect, it, vi } from "vitest";
import { explainSelection } from "@biliscript/core/ai/explain";
import type { SearchProvider } from "@biliscript/core/search/search-provider-normalize";
import type { AggregatedMcpTool } from "../../apps/extension/src/agent-bridge/host-protocol.js";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import type {
  AgentBridgeHostRequestMessage,
  SearchCacheMessage,
  SearchHealthMessage
} from "../../apps/extension/src/shared/messaging-protocol.js";
import { testSearchConnection } from "../../apps/extension/src/search/provider-test.js";
import { createResolveSearchProviderHandler } from "../../apps/extension/src/search/resolve-search-provider-handler.js";
import { createSearchCacheHandler } from "../../apps/extension/src/search/search-cache-handler.js";
import { resolveWebSearchRuntime } from "../../apps/extension/src/search/search-runtime.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";

const magpie: SearchProvider = {
  id: "local", name: "Magpie", presetId: "mcp", type: "mcp", baseUrl: "",
  mcpServerName: "magpie", mcpToolName: "web_search", enabled: true
};
const other: SearchProvider = { ...magpie, id: "second", name: "另一家", mcpServerName: "second" };
const tavily: SearchProvider = {
  id: "tavily", name: "Tavily", presetId: "tavily", type: "tavily",
  baseUrl: "https://api.tavily.com", enabled: true
};
const tool: AggregatedMcpTool = {
  serverName: "magpie",
  toolName: "web_search",
  qualifiedName: "mcp__magpie__web_search",
  description: "搜索",
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: "object",
    properties: { query: { type: "string" }, count: { type: "integer" } },
    required: ["query"]
  }
};
const deepseek = { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", apiKey: "fixture" };
const magpieText = "1. 软件发布 — https://example.com/news\n更新说明\n\n2. 发行版 — https://example.com/app\n说明";

function installSearch(options: {
  tools?: AggregatedMcpTool[];
  enabled?: boolean;
  selected?: string;
  order?: string[];
  response?: unknown;
  coolDown?: string;
} = {}) {
  const settings = {
    enableAgentBridge: options.enabled ?? true,
    webSearchMaxToolCalls: 1,
    activeSearchProviderId: options.selected ?? ""
  };
  const resolve = createResolveSearchProviderHandler({
    getSettings: async () => settings,
    getSearchStore: async () => ({ providers: [magpie, other, tavily], keys: {} }),
    getOrder: async () => options.order,
    getHealth: async () => options.coolDown ? {
      [options.coolDown]: { attempts: [], cooldownLevel: 1, consecutiveFailures: 0, cooldownUntil: 2000 }
    } : {},
    now: () => 1000
  });
  const cache = createSearchCacheHandler();
  const http = vi.fn(() => ({ ok: true, status: 429, body: "" }));
  const health: SearchHealthMessage[] = [];
  const requests: AgentBridgeHostRequestMessage[] = [];
  const host = installMinimalChromeHost({
    storage: true,
    replyStyle: "both",
    replies: {
      "resolve-search-provider": () => new Promise((reply) => resolve({}, {}, reply)),
      "search-cache": (msg: SearchCacheMessage) => new Promise((reply) => cache(msg, {}, reply)),
      "search-health": (msg: SearchHealthMessage) => { health.push(msg); return { ok: true }; },
      "provider-http": http,
      "agent-bridge-host-request": (msg: AgentBridgeHostRequestMessage) => {
        requests.push(msg);
        const result = msg.command === "mcp.tools.list"
          ? { tools: options.tools ?? [tool, { ...tool, serverName: "second" }], servers: [] }
          : options.response ?? { isError: false, content: [{ type: "text", text: magpieText }] };
        return { ok: true, result };
      }
    }
  });
  return { settings, requests, health, http, storage: host.storage };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("通过 Bridge 联网搜索", () => {
  it("第三方平台限流后按排序选择另一个 MCP，回传 Magpie 文本中的来源和摘要", async () => {
    const host = installSearch({ order: ["tavily", "second", "local"] });
    const { runtime } = await resolveWebSearchRuntime();
    expect(runtime?.mcpBindings).toEqual([
      { serverName: "second", toolName: "web_search" },
      { serverName: "magpie", toolName: "web_search" }
    ]);
    await expect(runtime!.executeSearch("发布日期")).resolves.toEqual({
      platform: "另一家",
      downgradedFrom: "Tavily",
      results: [
        { title: "软件发布", url: "https://example.com/news", snippet: "更新说明" },
        { title: "发行版", url: "https://example.com/app", snippet: "说明" }
      ]
    });
    expect(host.requests).toMatchObject([
      { command: "mcp.tools.list", options: { serverNames: ["second"] } },
      { command: "mcp.tools.call", options: {
        serverName: "second", toolName: "web_search", arguments: { query: "发布日期", count: 5 }
      } }
    ]);
    expect(host.health).toMatchObject([{ presetId: "tavily", ok: false }, { presetId: "mcp:second", ok: true }]);
  });

  it("同一搜索词不串用其他 MCP 的缓存，单个 MCP 冷却不影响其他服务", async () => {
    const host = installSearch({ coolDown: "mcp:local", order: ["local", "second", "tavily"] });
    const first = await resolveWebSearchRuntime();
    await expect(first.runtime!.executeSearch("发布日期")).resolves.toMatchObject({ platform: "另一家" });
    await vi.waitFor(() => expect(host.storage?.set).toHaveBeenCalled());
    host.settings.activeSearchProviderId = "local";
    const second = await resolveWebSearchRuntime();
    await expect(second.runtime!.executeSearch("发布日期")).resolves.toMatchObject({ platform: "Magpie" });
    expect(host.requests).toHaveLength(4);
  });

  it("MCP 服务停用时继续回退，下一家只声明 query 就只发送查询", async () => {
    const host = installSearch({
      order: ["second", "local", "tavily"],
      tools: [{ ...tool, inputSchema: { properties: { query: { type: "string" } } } }],
      response: { content: [{ type: "text", text: "[发布说明](https://example.com/news) — 更新" }] }
    });
    const { runtime } = await resolveWebSearchRuntime();
    await expect(runtime!.executeSearch("日期")).resolves.toMatchObject({
      platform: "Magpie",
      downgradedFrom: "另一家",
      results: [{ url: "https://example.com/news", title: "发布说明", snippet: "更新" }]
    });
    expect(host.requests[2].options).toEqual({ serverName: "magpie", toolName: "web_search", arguments: { query: "日期" } });
    expect(host.http).not.toHaveBeenCalled();
  });

  it("单选 MCP 时保持单轮上限，DeepSeek 官方端点只调用普通模型接口", async () => {
    const host = installSearch({ selected: "local" });
    const { runtime } = await resolveWebSearchRuntime({ provider: deepseek });
    const ask = (id: string) => Response.json({ choices: [{
      message: { role: "assistant", tool_calls: [{
        id, type: "function", function: { name: "web_search", arguments: JSON.stringify({ query: id }) }
      }] },
      finish_reason: "tool_calls"
    }] });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(ask("搜索甲"))
      .mockResolvedValueOnce(ask("搜索乙"))
      .mockResolvedValueOnce(Response.json({ choices: [{
        message: { role: "assistant", content: "解释" }, finish_reason: "stop"
      }] }));
    await expect(explainSelection({
      provider: deepseek, selection: "术语", line: "术语", from: 0, webSearch: runtime!,
      http: createBrowserHttpStreamPort({ fetchImpl })
    })).resolves.toBe("解释");
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body)).tools).toMatchObject([
      { type: "function", function: { name: "web_search" } }
    ]);
    expect(fetchImpl.mock.calls[2][1]?.body).toContain("搜索次数已达上限（1 次）");
    expect(host.requests).toHaveLength(2);
    expect(host.http).not.toHaveBeenCalled();
  });

  it("Bridge 关闭时单选不泄露给官方搜索或其他平台", async () => {
    const host = installSearch({ selected: "local", enabled: false });
    const resolved = await resolveWebSearchRuntime({ provider: deepseek });
    expect(resolved.runtime).toBeUndefined();
    expect(resolved.notice).toContain("Bridge");
    expect(host.requests).toEqual([]);
    expect(host.http).not.toHaveBeenCalled();
  });

  it.each([
    { annotations: { readOnlyHint: false } },
    { annotations: { readOnlyHint: true, destructiveHint: true } },
    { inputSchema: { ...tool.inputSchema, required: ["query", "path"] } },
    { inputSchema: { properties: { query: { type: "integer" } } } },
    { serverName: "other" }
  ])("执行前复核工具特征，不能调用不满足绑定条件的工具 %j", async (override) => {
    const host = installSearch({ selected: "local", tools: [{ ...tool, ...override }] });
    const { runtime } = await resolveWebSearchRuntime();
    await expect(runtime!.executeSearch("术语")).rejects.toThrow("只读工具");
    expect(host.requests.map((request) => request.command)).toEqual(["mcp.tools.list"]);
  });

  it("连接测试解析结构化结果，过滤无效链接、重复来源和过长摘要", async () => {
    installSearch({
      response: {
        content: [{ type: "text", text: "[软件发布](https://example.com/news)" }],
        structuredContent: { results: [
          { link: "https://example.com/news", title: "软件发布", description: "字".repeat(600) },
          { url: "javascript:void(0)" },
          { url: "http://localhost/private" }
        ] }
      }
    });
    await expect(testSearchConnection(magpie)).resolves.toEqual({ ok: true, message: "连接成功 · 1 条结果" });
    const { runtime } = await resolveWebSearchRuntime();
    await expect(runtime!.executeSearch("术语")).resolves.toMatchObject({
      results: [{ title: "软件发布", url: "https://example.com/news", snippet: "字".repeat(500) }]
    });
  });

  it("MCP 工具返回失败不会把错误正文里的链接当作搜索结果", async () => {
    installSearch({ response: { isError: true, content: [{ type: "text", text: magpieText }] } });
    await expect(testSearchConnection(magpie)).resolves.toMatchObject({ ok: false, error: "MCP 搜索失败，请检查服务状态和搜索额度" });
  });
});
