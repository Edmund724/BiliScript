import { afterEach, describe, expect, it, vi } from "vitest";
import { createTurnCompletion } from "../../apps/extension/src/ai/rate-limit-fallback.js";
import { readAiFallbackState, recordAiFallbackHealth, resetChangedAiCooldowns } from "../../apps/extension/src/core/ai-fallback-health.js";
import { saveAiFallbackPrefs } from "../../apps/extension/src/core/ai-fallback-prefs.js";
import { explainSelection } from "../../apps/extension/src/ai/explain.js";
import { runLadderChat } from "../../apps/extension/src/ai/ladder.js";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import type { ChatPortMessage } from "../../apps/extension/src/chat/protocol.js";
import type { AiProvider } from "@biliscript/core/ai/types";

const primary = { id: "main", baseUrl: "https://first.example/v1", model: "main-model" };
const spare = { id: "spare", baseUrl: "https://second.example/v1", name: "备用", model: "second-model" };
const last = { id: "last", baseUrl: "https://last.example/v1", model: "last-model" };
const target = (item: typeof primary) => ({ providerId: item.id, model: item.model, baseUrl: item.baseUrl });
const limited = () => new Response(null, { status: 429 });
const answer = () => Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "完成" } }] });
const ask = { selection: "联网", line: "如何联网", from: 0 };
const streamAnswer = () => new Response('data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
const searchRequest = () => Response.json({ choices: [{ finish_reason: "tool_calls", message: {
  role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function",
    function: { name: "web_search", arguments: JSON.stringify({ query: "查询" }) } }]
} }] });

function settings(enabled: boolean, providers: AiProvider[] = [spare, last]) {
  return installMinimalChromeHost({ replies: {
    "get-ai-fallback-prefs": { ok: true, prefs: { enabled, targets: [primary, spare, last].map(target) } },
    "resolve-ai-provider": ({ providerId }: { providerId: string }) => ({
      ok: true, provider: providers.find(item => item.id === providerId), apiKey: ""
    })
  } });
}

const fetchQueue = () => vi.fn<typeof fetch>();
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function expandedSettings() {
  installMinimalChromeHost({ storage: true, replies: {
    "get-ai-fallback-prefs": readAiFallbackState,
    "ai-fallback-health": recordAiFallbackHealth,
    "resolve-ai-provider": () => ({ ok: true, provider: spare, apiKey: "" })
  } });
  await saveAiFallbackPrefs({ enabled: true, expanded: true, targets: [target(spare)] });
}

function requestWith(fetchImpl: typeof fetch, signal?: AbortSignal) {
  return createTurnCompletion(primary, undefined)({
    provider: primary, messages: [], retryDelayMs: 0, retries: 3,
    ...(signal ? { signal } : {}), http: createBrowserHttpStreamPort({ fetchImpl })
  });
}

const urls = (fetchImpl: ReturnType<typeof fetchQueue>) => fetchImpl.mock.calls.map(([url]) => new URL(String(url)).origin);

const stall: typeof fetch = (_url, init) => new Promise((_resolve, reject) => {
  init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
});

function streamedRequest() {
  const encoder = new TextEncoder();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const fetchImpl = fetchQueue().mockImplementationOnce(async (_url, init) => {
    init!.signal!.addEventListener("abort", () => stream.error(init!.signal!.reason), { once: true });
    return new Response(body);
  }).mockResolvedValueOnce(streamAnswer());
  const pending = createTurnCompletion(primary, undefined)({
    provider: primary, messages: [], stream: true, retryDelayMs: 0, http: createBrowserHttpStreamPort({ fetchImpl })
  });
  return { fetchImpl, pending, send: (line: string) => stream.enqueue(encoder.encode(line + "\n\n")), end: () => stream.close() };
}

describe("自动切换与跨轮冷却", () => {
  it("429 按 Retry-After 冷却，在恢复时间前跳过首选，到期恢复", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    const fetchImpl = fetchQueue().mockResolvedValueOnce(new Response(null, { status: 429, headers: { "Retry-After": "8" } }))
      .mockImplementation(async () => answer());
    await requestWith(fetchImpl);
    await vi.advanceTimersByTimeAsync(7999);
    await requestWith(fetchImpl);
    await vi.advanceTimersByTimeAsync(1);
    await requestWith(fetchImpl);
    expect(urls(fetchImpl)).toEqual(["https://first.example", "https://second.example", "https://second.example", "https://first.example"]);
    expect((await readAiFallbackState()).cooldowns).toEqual({});
  });

  it("首次失败等 1 秒，第二次等 3 秒，第三次立即换模型", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    const fetchImpl = fetchQueue().mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response(null, { status: 408 }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(streamAnswer());
    const retries: string[] = [];
    const pending = createTurnCompletion(primary, undefined)({
      provider: primary, messages: [], stream: true, http: createBrowserHttpStreamPort({ fetchImpl }),
      onRetry: ({ attempt, maxRetries }) => retries.push(`${attempt}/${maxRetries}`)
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchImpl).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(urls(fetchImpl)).toEqual(Array(2).fill("https://first.example"));
    await vi.advanceTimersByTimeAsync(2999);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(urls(fetchImpl)).toEqual([...Array(3).fill("https://first.example"), "https://second.example"]);
    await expect(pending).resolves.toMatchObject({ done: true });
    expect(retries).toEqual(["1/2", "2/2"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("重试中的请求只用剩余首响时间，备用模型另计 15 秒", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    const fetchImpl = fetchQueue().mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockImplementationOnce(stall).mockImplementationOnce(stall);
    const pending = createTurnCompletion(primary, undefined)({
      provider: primary, messages: [], stream: true, http: createBrowserHttpStreamPort({ fetchImpl })
    });
    const settled = expect(pending).rejects.toThrow("首响超时");
    await vi.advanceTimersByTimeAsync(14_999);
    expect(urls(fetchImpl)).toEqual(Array(2).fill("https://first.example"));
    await vi.advanceTimersByTimeAsync(1);
    expect(urls(fetchImpl)).toEqual(["https://first.example", "https://first.example", "https://second.example"]);
    expect(fetchImpl.mock.calls[1]![1]!.signal!.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(fetchImpl.mock.calls[2]![1]!.signal!.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await settled;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("退避等待也计入 15 秒，到期后不再请求首选", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    let respond!: (response: Response) => void;
    const failed = new Promise<Response>(resolve => { respond = resolve; });
    const fetchImpl = fetchQueue().mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockReturnValueOnce(failed).mockResolvedValueOnce(answer());
    const pending = createTurnCompletion(primary, undefined)({
      provider: primary, messages: [], http: createBrowserHttpStreamPort({ fetchImpl })
    });
    await vi.advanceTimersByTimeAsync(14_000);
    respond(new Response(null, { status: 504 }));
    await vi.advanceTimersByTimeAsync(999);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(urls(fetchImpl)).toEqual(["https://first.example", "https://first.example", "https://second.example"]);
    await expect(pending).resolves.toBe("完成");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("退避期间用户取消，不重试、不转发、不记冷却", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    const controller = new AbortController();
    const fetchImpl = fetchQueue().mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const pending = createTurnCompletion(primary, undefined)({
      provider: primary, messages: [], signal: controller.signal, http: createBrowserHttpStreamPort({ fetchImpl })
    });
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ aborted: true });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    expect((await readAiFallbackState()).cooldowns).toEqual({});
  });

  it("超时和连接中断合计三次立即换模型，密钥更新后恢复首选", async () => {
    await expandedSettings();
    const fetchImpl = fetchQueue().mockResolvedValueOnce(new Response(null, { status: 504 }))
      .mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(new Response(null, { status: 504 }))
      .mockImplementation(async () => answer());
    await requestWith(fetchImpl);
    await requestWith(fetchImpl);
    await resetChangedAiCooldowns({ aiProviderKeys: { newValue: { main: "updated" } } });
    await requestWith(fetchImpl);
    expect(urls(fetchImpl)).toEqual([...Array(3).fill("https://first.example"), "https://second.example", "https://second.example", "https://first.example"]);
  });

  it("15 秒无首响直接切换，下一轮仍试首选，连续第二次才冷却 1 分钟", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    const fetchImpl = fetchQueue().mockImplementationOnce(stall).mockResolvedValueOnce(answer())
      .mockImplementationOnce(stall).mockImplementation(async () => answer());
    const first = requestWith(fetchImpl);
    await vi.advanceTimersByTimeAsync(14_999);
    expect(fetchImpl).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(urls(fetchImpl)).toEqual(["https://first.example", "https://second.example"]);
    await expect(first).resolves.toBe("完成");
    const second = requestWith(fetchImpl);
    await vi.advanceTimersByTimeAsync(15_000);
    await expect(second).resolves.toBe("完成");
    await vi.advanceTimersByTimeAsync(59_999);
    await requestWith(fetchImpl);
    await vi.advanceTimersByTimeAsync(1);
    await requestWith(fetchImpl);
    expect(urls(fetchImpl)).toEqual([
      "https://first.example", "https://second.example", "https://first.example",
      "https://second.example", "https://second.example", "https://first.example"
    ]);
    expect((await readAiFallbackState()).cooldowns).toEqual({});
    expect(vi.getTimerCount()).toBe(0);
  });

  it("成功答复打断连续首响超时", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    const fetchImpl = fetchQueue().mockImplementationOnce(stall).mockResolvedValueOnce(answer())
      .mockResolvedValueOnce(answer()).mockImplementationOnce(stall).mockImplementation(async () => answer());
    const first = requestWith(fetchImpl);
    await vi.advanceTimersByTimeAsync(15_000);
    await first;
    await requestWith(fetchImpl);
    const third = requestWith(fetchImpl);
    await vi.advanceTimersByTimeAsync(15_000);
    await third;
    await requestWith(fetchImpl);
    expect(urls(fetchImpl)).toEqual([
      "https://first.example", "https://second.example", "https://first.example",
      "https://first.example", "https://second.example", "https://first.example"
    ]);
  });

  it("仅收到响应头、心跳和空白内容仍在第 15 秒切换", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    const { fetchImpl, pending, send } = streamedRequest();
    await vi.advanceTimersByTimeAsync(12_000);
    send(": ping");
    send('data: {"choices":[{"delta":{"content":" "}}]}');
    await vi.advanceTimersByTimeAsync(3_000);
    expect(urls(fetchImpl)).toEqual(["https://first.example", "https://second.example"]);
    await expect(pending).resolves.toMatchObject({ done: true });
  });

  it("思考输出将空闲等待延至 45 秒，正文开始后不再因首响切换", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    const { fetchImpl, pending, send, end } = streamedRequest();
    await vi.advanceTimersByTimeAsync(14_000);
    send('data: {"choices":[{"delta":{"reasoning_content":"分析中"}}]}');
    await vi.advanceTimersByTimeAsync(44_999);
    send('data: {"choices":[{"delta":{"content":"正文"}}]}');
    await vi.advanceTimersByTimeAsync(50_000);
    end();
    await expect(pending).resolves.toMatchObject({ done: true });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("收到思考后静默满 45 秒先重试原模型", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    const { fetchImpl, pending, send } = streamedRequest();
    await vi.advanceTimersByTimeAsync(1_000);
    send('data: {"choices":[{"delta":{"reasoning_content":"分析中"}}]}');
    await vi.advanceTimersByTimeAsync(44_999);
    expect(fetchImpl).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(urls(fetchImpl)).toEqual(["https://first.example", "https://first.example"]);
    await expect(pending).resolves.toMatchObject({ done: true });
    expect((await readAiFallbackState()).cooldowns).toEqual({});
  });

  it("工具调用首个片段算首响，参数尚未收完时不切换", async () => {
    vi.useFakeTimers();
    await expandedSettings();
    const { fetchImpl, pending, send, end } = streamedRequest();
    await vi.advanceTimersByTimeAsync(10_000);
    send('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call","function":{"name":"lookup"}}]}}]}');
    await vi.advanceTimersByTimeAsync(20_000);
    send('data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{}"}}]},"finish_reason":"tool_calls"}]}');
    end();
    await expect(pending).resolves.toMatchObject({ toolCalls: [{ function: { name: "lookup", arguments: "{}" } }] });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("503 中断连续超时计数，保留原模型重试", async () => {
    await expandedSettings();
    const fetchImpl = fetchQueue().mockResolvedValueOnce(new Response(null, { status: 408 }))
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 504 })).mockResolvedValueOnce(answer());
    await expect(requestWith(fetchImpl)).resolves.toBe("完成");
    expect(new Set(urls(fetchImpl))).toEqual(new Set(["https://first.example"]));
  });

  it("已收到正文再断连或遇到 429 时不切换", async () => {
    await expandedSettings();
    const partial = new Response('data: {"choices":[{"delta":{"content":"开头"}}]}\n\ndata: {"error":{"message":"connection reset"}}\n\n');
    const fetchImpl = fetchQueue().mockResolvedValueOnce(partial).mockResolvedValueOnce(limited())
      .mockResolvedValueOnce(streamAnswer());
    const events: string[] = [];
    await expect(createTurnCompletion(primary, undefined)({
      provider: primary, messages: [], stream: true, retries: 1, retryDelayMs: 0,
      onEvent: event => events.push(event.type), http: createBrowserHttpStreamPort({ fetchImpl })
    })).rejects.toMatchObject({ status: 429 });
    expect(events).toContain("token");
    expect(urls(fetchImpl)).toEqual(Array(2).fill("https://first.example"));
    expect((await readAiFallbackState()).cooldowns).toEqual({});
  });

  it("未升级的 429 授权不转发断连请求", async () => {
    settings(true);
    const fetchImpl = fetchQueue().mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce(answer());
    await requestWith(fetchImpl);
    expect(urls(fetchImpl)).toEqual(Array(3).fill("https://first.example"));
  });

  it("取消优先于第二次失败，不冷却也不切换", async () => {
    await expandedSettings();
    const controller = new AbortController();
    const fetchImpl = fetchQueue().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockImplementationOnce(async () => {
      controller.abort();
      throw new TypeError("Failed to fetch");
    });
    await expect(requestWith(fetchImpl, controller.signal)).rejects.toMatchObject({ aborted: true });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect((await readAiFallbackState()).cooldowns).toEqual({});
  });
});

describe("按轮次切换备用模型", () => {
  it("关闭时沿用原模型重试，不读取备用平台凭据", async () => {
    const host = settings(false);
    const fetchImpl = fetchQueue().mockResolvedValueOnce(limited()).mockResolvedValueOnce(answer());
    const complete = createTurnCompletion(primary, undefined);
    await expect(complete({
      provider: primary, messages: [], retries: 1, retryDelayMs: 0, http: createBrowserHttpStreamPort({ fetchImpl })
    })).resolves.toBe("完成");
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual(Array(2).fill(primary.baseUrl + "/chat/completions"));
    expect(host.sendMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: "resolve-ai-provider" }));
  });

  it("对话首个 429 就换模型，按勾选顺序尝试，每轮重新从首选开始", async () => {
    settings(true);
    const fetchImpl = fetchQueue().mockResolvedValueOnce(limited()).mockResolvedValueOnce(limited())
      .mockResolvedValueOnce(streamAnswer()).mockResolvedValueOnce(streamAnswer());
    const events: ChatPortMessage[] = [];
    const run = () => runLadderChat({
      msg: { userPrompt: "你好", turnKind: "user", context: { isVideoContext: false } },
      provider: primary, port: { postMessage: message => events.push(message) }, signal: null
    }, { askCostGuard: async () => true, http: createBrowserHttpStreamPort({ fetchImpl }) });
    await run();
    await run();
    expect(fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).model))
      .toEqual([primary.model, spare.model, last.model, primary.model]);
    expect(events).toContainEqual(expect.objectContaining({ type: "notice", data: expect.stringContaining("备用 / second-model") }));
    expect(events.filter(event => event.type === "done")).toHaveLength(2);
  });

  it("划词解释由原生搜索切到工具搜索，续答保留结果且不再调用同一工具", async () => {
    settings(true);
    const fetchImpl = fetchQueue().mockResolvedValueOnce(limited()).mockResolvedValueOnce(searchRequest())
      .mockResolvedValueOnce(limited()).mockResolvedValueOnce(answer());
    const executeSearch = vi.fn(async () => ({
      platform: "MCP", results: [{ title: "结果", url: "https://result.example/page", snippet: "来源" }]
    }));
    const text = await explainSelection({ ...ask, provider: { ...primary, baseUrl: "https://api.anthropic.com", protocol: "anthropic" },
      http: createBrowserHttpStreamPort({ fetchImpl }), webSearch: { executeSearch, maxToolCalls: 1 }
    });
    const requests = fetchImpl.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
    expect(text).toBe("完成");
    expect(requests[1].tools[0].function.name).toBe("web_search");
    expect(requests.map(request => request.model)).toEqual([primary.model, spare.model, spare.model, last.model]);
    expect(requests[3].messages).toContainEqual(expect.objectContaining({ role: "tool", content: expect.stringContaining("https://result.example/page") }));
    expect(executeSearch).toHaveBeenCalledExactlyOnceWith("查询");
  });

  it("地址被改过的备用平台跳过，剩余平台都限流时结束", async () => {
    settings(true, [{ ...spare, baseUrl: "https://changed.example" }, last]);
    const fetchImpl = fetchQueue().mockImplementation(async () => limited());
    await expect(explainSelection({ ...ask, provider: primary, http: createBrowserHttpStreamPort({ fetchImpl }) }))
      .rejects.toMatchObject({ status: 429 });
    expect(fetchImpl.mock.calls.map(([url]) => url)).toEqual([primary.baseUrl + "/chat/completions", last.baseUrl + "/chat/completions"]);
  });

  it("非 429 的 HTTP 错误不发往备用平台", async () => {
    settings(true);
    const fetchImpl = fetchQueue().mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(explainSelection({ ...ask, provider: primary, http: createBrowserHttpStreamPort({ fetchImpl }) }))
      .rejects.toMatchObject({ status: 401 });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });
});
