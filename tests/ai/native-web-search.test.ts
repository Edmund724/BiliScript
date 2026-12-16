import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  canAttemptNativeWebSearch,
  DEEPSEEK_NATIVE_SEARCH_URL,
  executeDeepSeekNativeSearch,
  isOfficialDeepSeekEndpoint,
  isOfficialNativeSearchEndpoint,
  resolveNativeWebSearchPlan,
  supportsOpenAiChatWebSearch
} from "@biliscript/core/ai/native-web-search";
import { runToolLoop, type ToolStatusPayload } from "../../apps/extension/src/ai/tool-loop.js";
import { openaiAdapter } from "@biliscript/core/ai/adapters/openai";
import { anthropicAdapter } from "@biliscript/core/ai/adapters/anthropic";
import { geminiAdapter } from "@biliscript/core/ai/adapters/gemini";

type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

function mockFetch(impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<unknown>) {
  return vi.fn<FetchImpl>(impl as FetchImpl);
}

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(chunk));
        }
        controller.close();
      }
    }),
    { status: 200 }
  );
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("官方端点严格守卫与能力判断", () => {
  it("仅匹配四家官方 https/443 主机名，拒绝中转站、子域、http 与非 443 端口", () => {
    expect(isOfficialNativeSearchEndpoint("openai", "https://api.openai.com/v1")).toBe(true);
    expect(isOfficialNativeSearchEndpoint("anthropic", "https://api.anthropic.com")).toBe(true);
    expect(isOfficialNativeSearchEndpoint("gemini", "https://generativelanguage.googleapis.com")).toBe(true);
    expect(isOfficialDeepSeekEndpoint("https://api.deepseek.com/v1")).toBe(true);
    expect(isOfficialDeepSeekEndpoint("https://api.deepseek.com/anthropic")).toBe(true);

    for (const bad of [
      "http://api.openai.com/v1",
      "https://api.openai.com:8443/v1",
      "https://api.openai.com.evil.com/v1",
      "https://openrouter.ai/api/v1",
      "https://dashscope.aliyuncs.com/compatible-mode/v1",
      "https://open.bigmodel.cn/api/paas/v4",
      "http://localhost:11434/v1",
      "https://deepseek-proxy.example.com/v1"
    ]) {
      expect(isOfficialNativeSearchEndpoint("openai", bad)).toBe(false);
      expect(isOfficialNativeSearchEndpoint("anthropic", bad)).toBe(false);
      expect(isOfficialNativeSearchEndpoint("gemini", bad)).toBe(false);
      expect(isOfficialDeepSeekEndpoint(bad)).toBe(false);
    }
  });

  it("OpenAI Chat Completions 仅对 search 专用模型启用 web_search_options，普通 gpt-4o/gpt-5 直走第三方", () => {
    expect(supportsOpenAiChatWebSearch("gpt-4o-search-preview")).toBe(true);
    expect(supportsOpenAiChatWebSearch("gpt-4o-mini-search-preview")).toBe(true);
    expect(supportsOpenAiChatWebSearch("gpt-5-search-api")).toBe(true);
    expect(supportsOpenAiChatWebSearch("gpt-4o")).toBe(false);
    expect(supportsOpenAiChatWebSearch("gpt-5")).toBe(false);
    expect(supportsOpenAiChatWebSearch("o3")).toBe(false);

    expect(
      resolveNativeWebSearchPlan({
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o"
      })
    ).toEqual({ mode: "third-party" });

    expect(
      resolveNativeWebSearchPlan({
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        model: "gpt-4o-search-preview"
      })
    ).toEqual({ mode: "native", config: { provider: "openai" } });
  });

  it("Gemini 2.5 有其他自定义工具且有第三方回退时避开组合冲突；Gemini 3+ 允许共存", () => {
    expect(
      resolveNativeWebSearchPlan({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        model: "gemini-2.5-flash",
        hasOtherClientTools: false
      })
    ).toEqual({ mode: "native", config: { provider: "gemini" } });

    expect(
      resolveNativeWebSearchPlan({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        model: "gemini-2.5-flash",
        hasOtherClientTools: true,
        hasThirdPartyFallback: true
      })
    ).toEqual({ mode: "third-party" });

    expect(
      resolveNativeWebSearchPlan({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        model: "gemini-2.5-flash",
        hasOtherClientTools: true,
        hasThirdPartyFallback: false
      })
    ).toEqual({ mode: "native", config: { provider: "gemini" }, omitOtherClientTools: true });

    expect(
      resolveNativeWebSearchPlan({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com",
        model: "gemini-3-flash-preview",
        hasOtherClientTools: true,
        hasThirdPartyFallback: true
      })
    ).toEqual({ mode: "native", config: { provider: "gemini" } });
  });

  it("canAttemptNativeWebSearch 覆盖四家官方平台并排除中转站", () => {
    expect(canAttemptNativeWebSearch({ protocol: "anthropic", baseUrl: "https://api.anthropic.com", model: "claude-sonnet-4-5" })).toBe(true);
    expect(canAttemptNativeWebSearch({ protocol: "gemini", baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-2.5-flash" })).toBe(true);
    expect(canAttemptNativeWebSearch({ protocol: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o-search-preview" })).toBe(true);
    expect(canAttemptNativeWebSearch({ protocol: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4o" })).toBe(false);
    expect(canAttemptNativeSearchWithDeepSeek()).toBe(true);
    expect(canAttemptNativeWebSearch({ protocol: "openai", baseUrl: "https://proxy.example.com/v1", model: "gpt-4o-search-preview" })).toBe(false);
  });
});

function canAttemptNativeSearchWithDeepSeek(): boolean {
  return (
    canAttemptNativeWebSearch({ protocol: "openai", baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", apiKey: "sk-ds" }) &&
    canAttemptNativeWebSearch({ protocol: "anthropic", baseUrl: "https://api.deepseek.com/anthropic", model: "deepseek-chat", apiKey: "sk-ds" })
  );
}

describe("Anthropic 官方原生联网搜索与 400 自动回退", () => {
  it("注入 web_search_20250305（不与本地 web_search 重名），解析 SSE 引用且不泄漏为本地 toolCalls", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const statuses: ToolStatusPayload[] = [];
    const fetchImpl = mockFetch(async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string));
      return sseResponse([
        `data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "server_tool_use", id: "srv_1", name: "web_search", input: {} } })}\n\n`,
        `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"B站 2026"}' } })}\n\n`,
        `data: ${JSON.stringify({ type: "content_block_start", index: 1, content_block: { type: "web_search_tool_result", tool_use_id: "srv_1", content: [{ type: "web_search_result", title: "新闻 A", url: "https://news.example/a" }] } })}\n\n`,
        `data: ${JSON.stringify({ type: "content_block_start", index: 2, content_block: { type: "text", text: "" } })}\n\n`,
        `data: ${JSON.stringify({ type: "content_block_delta", index: 2, delta: { type: "text_delta", text: "根据搜索结果..." } })}\n\n`,
        `data: ${JSON.stringify({ type: "content_block_delta", index: 2, delta: { type: "citations_delta", citation: { type: "web_search_result_location", title: "新闻 A", url: "https://news.example/a", cited_text: "摘录片段" } } })}\n\n`,
        `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 12 } })}\n\n`
      ]);
    });
    const executeSearch = vi.fn();

    await runToolLoop({
      requestProfile: {
        provider: {
          protocol: "anthropic",
          baseUrl: "https://api.anthropic.com",
          model: "claude-sonnet-4-5",
          apiKey: "sk-ant"
        },
        stream: true,
        retryDelayMs: 0,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "查最新消息" }],
      maxToolCalls: 4,
      executeSearch,
      fetchHotComments: async () => [],
      onToolStatus: (p) => statuses.push(p)
    });

    expect(executeSearch).not.toHaveBeenCalled();
    expect(bodies).toHaveLength(1);
    const tools = bodies[0].tools as Array<{ type?: string; name: string; max_uses?: number }>;
    expect(tools[0]).toEqual({ type: "web_search_20250305", name: "web_search", max_uses: 4 });
    expect(tools.filter((t) => t.name === "web_search")).toHaveLength(1);
    expect(tools.some((t) => t.name === "fetch_hot_comments")).toBe(true);
    expect(statuses).toEqual([
      { status: "searching", tool: "web_search", query: "B站 2026", callId: "native_search_1" },
      {
        status: "done",
        tool: "web_search",
        query: "B站 2026",
        callId: "native_search_1",
        resultCount: 1,
        platform: "Anthropic 原生搜索",
        sources: [{ title: "新闻 A", url: "https://news.example/a", snippet: "摘录片段" }]
      }
    ]);
  });

  it("Anthropic 原生搜索返回 400 时自动静默回退到第三方 web_search function tool", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const notices: string[] = [];
    const fetchImpl = mockFetch(async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string));
      if (bodies.length === 1) {
        return jsonResponse({ error: { type: "invalid_request_error", message: "web_search_20250305 unsupported" } }, 400);
      }
      if (bodies.length === 2) {
        return sseResponse([
          `data: ${JSON.stringify({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "tu_1", name: "web_search" } })}\n\n`,
          `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: '{"query":"回退测试"}' } })}\n\n`,
          `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "tool_use" } })}\n\n`
        ]);
      }
      return sseResponse([
        `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "完成" } })}\n\n`,
        `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" } })}\n\n`
      ]);
    });
    const executeSearch = vi.fn(async (query: string) => ({
      results: [{ title: "Tavily结果", url: "https://t.example", snippet: query }],
      platform: "Tavily"
    }));

    await runToolLoop({
      requestProfile: {
        provider: {
          protocol: "anthropic",
          baseUrl: "https://api.anthropic.com",
          model: "claude-sonnet-4-5",
          apiKey: "sk-ant"
        },
        stream: true,
        retryDelayMs: 0,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "查一下" }],
      maxToolCalls: 5,
      executeSearch,
      onNotice: (t) => notices.push(t)
    });

    expect(bodies).toHaveLength(3);
    expect((bodies[0].tools as Array<{ type?: string }>)[0].type).toBe("web_search_20250305");
    expect((bodies[1].tools as Array<{ name: string; input_schema?: unknown }>)[0]).toMatchObject({
      name: "web_search",
      input_schema: expect.any(Object)
    });
    expect(executeSearch).toHaveBeenCalledWith("回退测试");
    expect(notices).toEqual([]);
  });

  it("非流式 parseResponse 解析 server_tool_use / web_search_tool_result / citations", () => {
    const parsed = anthropicAdapter.parseResponse({
      stop_reason: "end_turn",
      content: [
        { type: "server_tool_use", id: "s1", name: "web_search", input: { query: "q1" } },
        {
          type: "web_search_tool_result",
          tool_use_id: "s1",
          content: [{ type: "web_search_result", title: "T1", url: "https://a.example" }]
        },
        {
          type: "text",
          text: "答复",
          citations: [{ type: "web_search_result_location", title: "T1", url: "https://a.example", cited_text: "引文" }]
        }
      ]
    });
    expect(parsed.toolCalls).toEqual([]);
    expect(parsed.content).toBe("答复");
    expect(parsed.nativeSearch).toEqual({
      platform: "Anthropic 原生搜索",
      query: "q1",
      sources: [{ title: "T1", url: "https://a.example", snippet: "引文" }]
    });
  });
});

describe("Gemini 官方 Google Search Grounding 与 400 自动回退", () => {
  it("无其他函数工具时注入 google_search 并解析 groundingMetadata.groundingChunks 为引用来源", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const statuses: ToolStatusPayload[] = [];
    const fetchImpl = mockFetch(async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string));
      return sseResponse([
        `data: ${JSON.stringify({
          candidates: [
            {
              content: { parts: [{ text: "Gemini 回答" }] },
              finishReason: "STOP",
              groundingMetadata: {
                webSearchQueries: ["Gemini Grounding 测试"],
                groundingChunks: [
                  { web: { uri: "https://example.org/g1", title: "Example Org" } }
                ],
                groundingSupports: [
                  { segment: { text: "支撑摘录" }, groundingChunkIndices: [0] }
                ]
              }
            }
          ]
        })}\n\n`
      ]);
    });
    const executeSearch = vi.fn();

    await runToolLoop({
      requestProfile: {
        provider: {
          protocol: "gemini",
          baseUrl: "https://generativelanguage.googleapis.com",
          model: "gemini-2.5-flash",
          apiKey: "gm-key"
        },
        stream: true,
        retryDelayMs: 0,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "搜索一下" }],
      maxToolCalls: 5,
      executeSearch,
      onToolStatus: (p) => statuses.push(p)
    });

    expect(executeSearch).not.toHaveBeenCalled();
    expect(bodies).toHaveLength(1);
    expect(bodies[0].tools).toEqual([{ google_search: {} }]);
    expect(bodies[0].toolConfig).toBeUndefined();
    expect(statuses).toEqual([
      { status: "searching", tool: "web_search", query: "Gemini Grounding 测试", callId: "native_search_1" },
      {
        status: "done",
        tool: "web_search",
        query: "Gemini Grounding 测试",
        callId: "native_search_1",
        resultCount: 1,
        platform: "Google Search",
        sources: [{ title: "Example Org", url: "https://example.org/g1", snippet: "支撑摘录" }]
      }
    ]);
  });

  it("非流式 parseResponse 同步解析 groundingMetadata.groundingChunks", () => {
    const parsed = geminiAdapter.parseResponse({
      candidates: [
        {
          content: { parts: [{ text: "OK" }] },
          finishReason: "STOP",
          groundingMetadata: {
            webSearchQueries: ["q-nonstream"],
            groundingChunks: [{ web: { uri: "https://g.example/2", title: "G2" } }]
          }
        }
      ]
    });
    expect(parsed.nativeSearch).toEqual({
      platform: "Google Search",
      query: "q-nonstream",
      sources: [{ title: "G2", url: "https://g.example/2", snippet: "" }]
    });
  });

  it("Gemini 3 组合 google_search + functionDeclarations 遭遇 400 时静默回退第三方 web_search", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = mockFetch(async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string));
      if (bodies.length === 1) {
        return jsonResponse({ error: { status: "INVALID_ARGUMENT", message: "Tool use with function calling is unsupported" } }, 400);
      }
      return sseResponse([
        `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "已回退完成" }] }, finishReason: "STOP" }] })}\n\n`
      ]);
    });

    await runToolLoop({
      requestProfile: {
        provider: {
          protocol: "gemini",
          baseUrl: "https://generativelanguage.googleapis.com",
          model: "gemini-3-flash-preview",
          apiKey: "gm-key"
        },
        stream: true,
        retryDelayMs: 0,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "看看评论并搜一下" }],
      maxToolCalls: 3,
      executeSearch: async () => ({ results: [], platform: "Tavily" }),
      fetchHotComments: async () => []
    });

    expect(bodies).toHaveLength(2);
    expect(bodies[0].tools).toEqual([
      { google_search: {} },
      { functionDeclarations: [expect.objectContaining({ name: "fetch_hot_comments" })] }
    ]);
    expect(bodies[1].tools).toEqual([
      {
        functionDeclarations: [
          expect.objectContaining({ name: "web_search" }),
          expect.objectContaining({ name: "fetch_hot_comments" })
        ]
      }
    ]);
  });
});

describe("OpenAI 官方原生联网搜索与 400 自动回退", () => {
  it("search 专用模型注入 web_search_options 并解析 url_citation；400 时静默回退第三方链", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl = mockFetch(async (_url, init) => {
      bodies.push(JSON.parse(init!.body as string));
      if (bodies.length === 1) {
        return jsonResponse({ error: { message: "web_search_options unsupported" } }, 400);
      }
      return sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "回退回答" }, finish_reason: "stop" }] })}\n\n`
      ]);
    });

    await runToolLoop({
      requestProfile: {
        provider: {
          protocol: "openai",
          baseUrl: "https://api.openai.com/v1",
          model: "gpt-4o-search-preview",
          apiKey: "sk-openai"
        },
        stream: true,
        retryDelayMs: 0,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "查天气" }],
      maxToolCalls: 3,
      executeSearch: async () => ({ results: [], platform: "Tavily" })
    });

    expect(bodies).toHaveLength(2);
    expect(bodies[0].web_search_options).toEqual({});
    expect(bodies[0].tools).toBeUndefined();
    expect(bodies[1].web_search_options).toBeUndefined();
    expect((bodies[1].tools as Array<{ function: { name: string } }>)[0].function.name).toBe("web_search");

    const parsed = openaiAdapter.parseResponse({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: "结果",
            annotations: [
              { type: "url_citation", url_citation: { url: "https://openai.example/1", title: "OpenAI Cite" } }
            ]
          }
        }
      ]
    });
    expect(parsed.nativeSearch).toEqual({
      platform: "OpenAI 原生搜索",
      query: "",
      sources: [{ title: "OpenAI Cite", url: "https://openai.example/1", snippet: "" }]
    });
  });
});

describe("DeepSeek 官方端点原生搜索优先 + 两级自动回退", () => {
  it("OpenAI 协议官方 api.deepseek.com：先发 deepseek_web_search → 400 回退官方 /v1/tools/search 复用当前 Key", async () => {
    const requests: Array<{ url: string; body: Record<string, unknown>; auth?: string }> = [];
    const statuses: ToolStatusPayload[] = [];
    const thirdPartySearch = vi.fn();

    const fetchImpl = mockFetch(async (input, init) => {
      const url = String(input);
      const body = JSON.parse(init!.body as string);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      requests.push({ url, body, auth: headers.Authorization });

      if (url === DEEPSEEK_NATIVE_SEARCH_URL) {
        return jsonResponse({
          results: [{ title: "DS新闻", url: "https://ds.example/1", summary: "官方摘要" }]
        });
      }
      const chatCalls = requests.filter((r) => r.url !== DEEPSEEK_NATIVE_SEARCH_URL).length;
      if (chatCalls === 1) {
        return jsonResponse({ error: { message: "deepseek_web_search is not supported on deepseek-chat" } }, 400);
      }
      if (chatCalls === 2) {
        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_ds", type: "function", function: { name: "web_search", arguments: '{"query":"DeepSeek 2026"}' } }] } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`
        ]);
      }
      return sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "已使用官方搜索完成" }, finish_reason: "stop" }] })}\n\n`
      ]);
    });

    await runToolLoop({
      requestProfile: {
        provider: {
          protocol: "openai",
          baseUrl: "https://api.deepseek.com/v1",
          model: "deepseek-chat",
          apiKey: "sk-deepseek-own"
        },
        stream: true,
        retryDelayMs: 0,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "DeepSeek 最新动态" }],
      maxToolCalls: 3,
      executeSearch: thirdPartySearch,
      onToolStatus: (p) => statuses.push(p)
    });

    expect(thirdPartySearch).not.toHaveBeenCalled();
    expect(requests[0].body.tools).toEqual([{ type: "deepseek_web_search", name: "deepseek_web_search" }]);
    expect((requests[1].body.tools as Array<{ function: { name: string } }>)[0].function.name).toBe("web_search");
    const searchReq = requests.find((r) => r.url === DEEPSEEK_NATIVE_SEARCH_URL)!;
    expect(searchReq).toBeTruthy();
    expect(searchReq.auth).toBe("Bearer sk-deepseek-own");
    expect(searchReq.body).toEqual({ query: "DeepSeek 2026", count: 5, need_content: false });
    expect(statuses).toContainEqual({
      status: "done",
      query: "DeepSeek 2026",
      callId: "call_ds",
      resultCount: 1,
      platform: "DeepSeek 原生搜索",
      sources: [{ title: "DS新闻", url: "https://ds.example/1", snippet: "官方摘要" }]
    });
  });

  it("官方 /v1/tools/search 返回 402 时无缝回退到精简第三方搜索链（Tavily → Exa → Firecrawl）", async () => {
    const thirdPartySearch = vi.fn(async (query: string) => ({
      results: [{ title: "Tavily兜底", url: "https://tavily.example/1", snippet: query }],
      platform: "Tavily"
    }));
    const statuses: ToolStatusPayload[] = [];
    let chatRound = 0;

    const fetchImpl = mockFetch(async (input) => {
      const url = String(input);
      if (url === DEEPSEEK_NATIVE_SEARCH_URL) {
        return jsonResponse({ error: { message: "insufficient balance" } }, 402);
      }
      chatRound += 1;
      if (chatRound === 1) {
        return jsonResponse({ error: { message: "unsupported" } }, 400);
      }
      if (chatRound === 2) {
        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_fb", type: "function", function: { name: "web_search", arguments: '{"query":"余额不足回退"}' } }] } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`
        ]);
      }
      return sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Tavily 兜底成功" }, finish_reason: "stop" }] })}\n\n`
      ]);
    });

    await runToolLoop({
      requestProfile: {
        provider: {
          protocol: "openai",
          baseUrl: "https://api.deepseek.com/v1",
          model: "deepseek-chat",
          apiKey: "sk-deepseek-own"
        },
        stream: true,
        retryDelayMs: 0,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "测试三层回退" }],
      maxToolCalls: 3,
      executeSearch: thirdPartySearch,
      onToolStatus: (p) => statuses.push(p)
    });

    expect(thirdPartySearch).toHaveBeenCalledWith("余额不足回退");
    expect(statuses).toContainEqual({
      status: "done",
      query: "余额不足回退",
      callId: "call_fb",
      resultCount: 1,
      platform: "Tavily",
      sources: [{ title: "Tavily兜底", url: "https://tavily.example/1", snippet: "余额不足回退" }]
    });
  });

  it("非官方 DeepSeek 中转站严禁发 deepseek_web_search 或调用 api.deepseek.com/v1/tools/search", async () => {
    const urls: string[] = [];
    const bodies: Array<Record<string, unknown>> = [];
    const thirdPartySearch = vi.fn(async () => ({
      results: [{ title: "T", url: "https://t.example", snippet: "s" }],
      platform: "Tavily"
    }));
    const fetchImpl = mockFetch(async (input, init) => {
      urls.push(String(input));
      bodies.push(JSON.parse(init!.body as string));
      if (bodies.length === 1) {
        return sseResponse([
          `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", type: "function", function: { name: "web_search", arguments: '{"query":"relay"}' } }] } }] })}\n\n`,
          `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "tool_calls" }] })}\n\n`
        ]);
      }
      return sseResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: "ok" }, finish_reason: "stop" }] })}\n\n`
      ]);
    });

    await runToolLoop({
      requestProfile: {
        provider: {
          protocol: "openai",
          presetId: "deepseek",
          baseUrl: "https://relay.example.com/v1",
          model: "deepseek-chat",
          apiKey: "sk-relay"
        },
        stream: true,
        retryDelayMs: 0,
        http: createBrowserHttpStreamPort({ fetchImpl })
      },
      messages: [{ role: "user", content: "测试中转" }],
      maxToolCalls: 3,
      executeSearch: thirdPartySearch
    });

    expect(urls.every((u) => u.startsWith("https://relay.example.com/"))).toBe(true);
    expect(urls).not.toContain(DEEPSEEK_NATIVE_SEARCH_URL);
    expect((bodies[0].tools as Array<{ type?: string; function?: { name: string } }>)[0]).toMatchObject({
      type: "function",
      function: { name: "web_search" }
    });
    expect(thirdPartySearch).toHaveBeenCalledWith("relay");
  });

  it("executeDeepSeekNativeSearch 支持 summary / snippet 回退字段", async () => {
    const outcome = await executeDeepSeekNativeSearch({
      apiKey: "sk-ds",
      query: "测试",
      http: createBrowserHttpStreamPort({ fetchImpl: mockFetch(async () =>
        jsonResponse({
          results: [
            { title: "A", url: "https://a.example", summary: "摘要A" },
            { title: "B", url: "https://b.example", snippet: "片段B" }
          ]
        })
      ) })
    });
    expect(outcome).toEqual({
      platform: "DeepSeek 原生搜索",
      results: [
        { title: "A", url: "https://a.example", snippet: "摘要A" },
        { title: "B", url: "https://b.example", snippet: "片段B" }
      ]
    });
  });
});
