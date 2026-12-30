import { streamResponse } from "../helpers/http-stream.js";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PROTOCOL_ADAPTERS, resolveAdapter } from "@biliscript/core/ai/protocol-adapter";
import { AI_PROTOCOLS, isAiProtocol } from "@biliscript/core/ai/protocol-vocab";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolveAdapter（协议解析单点）", () => {
  it("缺字段 / 未知值 / 非字符串 → openai 兜底（存量记录零变化）", () => {
    for (const value of [undefined, null, "", "unknown-proto", "responses", "OPENAI", 42, {}, true]) {
      expect(resolveAdapter(value), String(value)).toBe(PROTOCOL_ADAPTERS.openai);
    }
  });

  it("gemini 协议解析为 geminiAdapter", () => {
    expect(resolveAdapter("gemini")).toBe(PROTOCOL_ADAPTERS.gemini);
  });

  it("原型链键名（toString / constructor / valueOf / hasOwnProperty / __proto__）不被误判且兜底 openai", () => {
    for (const proto of AI_PROTOCOLS) {
      expect(isAiProtocol(proto), proto).toBe(true);
    }
    for (const value of ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"]) {
      expect(isAiProtocol(value), value).toBe(false);
      expect(resolveAdapter(value), value).toBe(PROTOCOL_ADAPTERS.openai);
    }
  });
});

describe("listModels（模型列表拉取归 adapter）", () => {
  function modelsJsonResponse(status: number, body: unknown) {
    return {
      ok: status >= 200 && status < 300,
      status,
      text: vi.fn(async () => (typeof body === "string" ? body : JSON.stringify(body))),
      json: vi.fn(async () => body)
    } as unknown as Response;
  }

  it("openai：GET {baseUrl}/v1/models + Bearer；baseUrl trim / 去尾斜杠 / 削 /v1 尾", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => modelsJsonResponse(200, { data: [{ id: "gpt-4o" }, { id: "gpt-4o-mini" }, {}] }));

    const resp = await PROTOCOL_ADAPTERS.openai.listModels({
      baseUrl: "https://api.openai.com/v1/",
      apiKey: "sk-1",
      http: createBrowserHttpStreamPort({ fetchImpl: fetchMock })
    });

    expect(resp).toEqual({ ok: true, models: ["gpt-4o", "gpt-4o-mini"] });
    const [url, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string>; method?: string }];
    expect(url).toBe("https://api.openai.com/v1/models");
    expect(init.headers.Authorization).toBe("Bearer sk-1");
    expect(init.method).toBe("GET");
  });

  it("openai：缺 key 裸 GET 不发 Authorization；HTTP 错误回 `HTTP <status>: <body 截断>`", async () => {
    const okFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => modelsJsonResponse(200, { data: [{ id: "m1" }] }));
    const noKeyResp = await PROTOCOL_ADAPTERS.openai.listModels({
      baseUrl: "https://api.example.com",
      http: createBrowserHttpStreamPort({ fetchImpl: okFetch })
    });
    expect(noKeyResp).toEqual({ ok: true, models: ["m1"] });
    expect((okFetch.mock.calls[0][1] as unknown as { headers: Record<string, string> }).headers.Authorization).toBeUndefined();

    const errFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => modelsJsonResponse(401, "unauthorized"));
    const errResp = await PROTOCOL_ADAPTERS.openai.listModels({
      baseUrl: "https://api.example.com",
      apiKey: "sk-1",
      http: createBrowserHttpStreamPort({ fetchImpl: errFetch })
    });
    expect(errResp).toEqual({ ok: false, error: "HTTP 401: unauthorized" });
  });

  it("anthropic：复用 OpenAI 兼容形状（Messages 通道无 models.list 端点）", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => modelsJsonResponse(200, { data: [{ id: "deepseek-chat" }] }));

    const resp = await PROTOCOL_ADAPTERS.anthropic.listModels({
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-ant",
      http: createBrowserHttpStreamPort({ fetchImpl: fetchMock })
    });

    expect(resp).toEqual({ ok: true, models: ["deepseek-chat"] });
    const [url, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string> }];
    expect(url).toBe("https://api.deepseek.com/v1/models");
    expect(init.headers.Authorization).toBe("Bearer sk-ant");
  });

  it("openai：listModels 解析 reasoning_levels / supported_reasoning_levels，空数组或缺失不返回字段", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      modelsJsonResponse(200, {
        data: [
          { id: "deepseek/deepseek-flash", reasoning_levels: ["none", "low", "high", "max", "unknown"] },
          { id: "group/coder", supported_reasoning_levels: [{ effort: "low" }, { effort: "high" }] },
          { id: "silent-model", reasoning_levels: [] }
        ]
      })
    );
    const resp = await PROTOCOL_ADAPTERS.openai.listModels({
      baseUrl: "http://127.0.0.1:3425/v1",
      http: createBrowserHttpStreamPort({ fetchImpl: fetchMock })
    });
    expect(resp).toEqual({
      ok: true,
      models: ["deepseek/deepseek-flash", "group/coder", "silent-model"],
      modelThinkingLevels: {
        "deepseek/deepseek-flash": ["off", "low", "high", "max"],
        "group/coder": ["low", "high"]
      }
    });
  });
  it("分发表键与词表叶完全一致（单源）", () => {
    expect(Object.keys(PROTOCOL_ADAPTERS).sort()).toEqual([...AI_PROTOCOLS].sort());
  });

  it("openai：listModels 与 parseResponse 遇 null/非对象元素安全跳过不抛 TypeError", async () => {
    const nullBodyFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => modelsJsonResponse(200, null));
    await expect(
      PROTOCOL_ADAPTERS.openai.listModels({ baseUrl: "https://api.example.com", http: createBrowserHttpStreamPort({ fetchImpl: nullBodyFetch }) })
    ).resolves.toEqual({ ok: true, models: [] });

    const mixedFetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      modelsJsonResponse(200, { data: [null, "bad", { id: "gpt-4o" }, { id: {} }] })
    );
    await expect(
      PROTOCOL_ADAPTERS.openai.listModels({ baseUrl: "https://api.example.com", http: createBrowserHttpStreamPort({ fetchImpl: mixedFetch }) })
    ).resolves.toEqual({ ok: true, models: ["gpt-4o"] });

    expect(PROTOCOL_ADAPTERS.openai.parseResponse(null)).toEqual({ content: "", toolCalls: [], finishReason: null });
    expect(
      PROTOCOL_ADAPTERS.openai.parseResponse({
        choices: [
          {
            message: {
              content: "ok",
              tool_calls: [null, "bad", { id: "tc_1", function: { name: "web_search", arguments: '{"query":"q"}' } }]
            },
            finish_reason: "tool_calls"
          }
        ]
      })
    ).toEqual({
      content: "ok",
      toolCalls: [
        { id: "tc_1", type: "function", function: { name: "web_search", arguments: '{"query":"q"}' } }
      ],
      finishReason: "tool_calls"
    });
  });
});

describe("drainStream 流读取器中止与错误清理", () => {
  const encoder = new TextEncoder();

  function makeControllableStreamResponse(firstChunk?: string) {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        if (firstChunk !== undefined) controller.enqueue(encoder.encode(firstChunk));
      },
      cancel
    });
    return { response: streamResponse(new Response(body)), cancel, body };
  }

  it.each(AI_PROTOCOLS)("%s：signal 在 read 挂起期间中止 → 立即 cancel reader、释放锁并抛 aborted 错误", async (protocol) => {
    const adapter = PROTOCOL_ADAPTERS[protocol];
    const { response, cancel, body } = makeControllableStreamResponse();
    const controller = new AbortController();

    const draining = adapter.drainStream(await response, { signal: controller.signal });
    expect(body.locked).toBe(true);

    controller.abort();

    await expect(draining).rejects.toMatchObject({ aborted: true });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });

  it.each([
    ["openai", 'data: {"error":{"message":"upstream boom"}}\n\n'],
    ["gemini", 'data: {"error":{"message":"upstream boom"}}\n\n'],
    ["anthropic", 'data: {"type":"error","error":{"type":"overloaded_error","message":"upstream boom"}}\n\n']
  ] as const)("%s：SSE 中途抛出 error 事件 → 立刻 cancel reader 并释放锁", async (protocol, errorChunk) => {
    const adapter = PROTOCOL_ADAPTERS[protocol];
    const { response, cancel, body } = makeControllableStreamResponse(errorChunk);

    await expect(adapter.drainStream(await response, {})).rejects.toThrow("upstream boom");
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(body.locked).toBe(false);
  });
});
