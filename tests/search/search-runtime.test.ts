import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveWebSearchRuntime,
  SEARCH_COOLDOWN_NOTICE,
  SEARCH_NOT_CONFIGURED_NOTICE
} from "../../apps/extension/src/search/search-runtime.js";
import type {
  ResolveSearchProviderResponse,
  SearchCacheMessage,
  SearchCacheResponse,
  SearchChainCandidate,
  SearchHealthMessage
} from "../../apps/extension/src/shared/messaging-protocol.js";

const CHAIN_OK = {
  ok: true,
  chain: [
    {
      provider: { id: "p1", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com" },
      apiKey: "tvly-k"
    }
  ],
  maxToolCalls: 3
} satisfies ResolveSearchProviderResponse;

const FIRECRAWL_CANDIDATE: SearchChainCandidate = {
  provider: {
    id: "search_firecrawl",
    presetId: "firecrawl",
    name: "Firecrawl",
    type: "firecrawl",
    baseUrl: "https://api.firecrawl.dev"
  },
  apiKey: ""
};

function stubRuntime(
  resp: ResolveSearchProviderResponse,
  httpPayloads: Array<Record<string, unknown>> = [
    { ok: true, status: 200, body: JSON.stringify({ results: [{ title: "t", url: "u", content: "c" }] }) }
  ],
  cacheGet: SearchCacheResponse = { ok: true, hit: false }
) {
  let httpCall = 0;
  const reply = (msg: { type?: string; op?: string }) => {
    if (msg?.type === "resolve-search-provider") {
      return resp;
    }
    if (msg?.type === "search-cache") {
      return msg.op === "get" ? cacheGet : { ok: true };
    }
    if (msg?.type === "search-health") {
      return { ok: true };
    }
    const payload = httpPayloads[Math.min(httpCall, httpPayloads.length - 1)];
    httpCall += 1;
    return payload;
  };
  return {
    lastError: null,
    sendMessage: vi.fn((msg, callback) => {
      const payload = reply(msg);
      if (typeof callback === "function") {
        callback(payload);
        return undefined;
      }
      return Promise.resolve(payload);
    })
  };
}

function sentHttpMessage(index: number) {
  const httpMessages = vi
    .mocked(globalThis.chrome.runtime.sendMessage)
    .mock.calls.map((call) => call[0] as { type?: string; url?: string; headers: Record<string, string> })
    .filter((message) => message?.type === "provider-http");
  return httpMessages[index];
}

function sentTypes(): Array<string | undefined> {
  return vi.mocked(globalThis.chrome.runtime.sendMessage).mock.calls.map(
    (call) => (call[0] as { type?: string })?.type
  );
}

function cacheMessages(): SearchCacheMessage[] {
  return vi.mocked(globalThis.chrome.runtime.sendMessage).mock.calls
    .map((call) => call[0] as SearchCacheMessage)
    .filter((message) => message?.type === "search-cache");
}

function healthMessages(): SearchHealthMessage[] {
  return vi.mocked(globalThis.chrome.runtime.sendMessage).mock.calls
    .map((call) => call[0] as SearchHealthMessage)
    .filter((message) => message?.type === "search-health");
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("resolveWebSearchRuntime 联网搜索运行时解析", () => {
  it("成功组装：maxToolCalls 透传，executeSearch 经 provider-http 真跑并归一", async () => {
    vi.stubGlobal("chrome", { runtime: stubRuntime(CHAIN_OK) });
    const runtime = ((await resolveWebSearchRuntime()).runtime)!;
    expect(runtime.maxToolCalls).toBe(3);
    const outcome = await runtime.executeSearch("bilibili ai");
    expect(outcome.platform).toBe("Tavily");
    expect(outcome.results[0]).toEqual({ title: "t", url: "u", snippet: "c" });
    const httpMsg = sentHttpMessage(0);
    expect(httpMsg.type).toBe("provider-http");
    expect(httpMsg.url).toBe("https://api.tavily.com/search");
    expect(httpMsg.headers.authorization).toBe("Bearer tvly-k");
  });

  it("abort signal 透传 executeSearch（调用方停止可中断在途搜索）", async () => {
    vi.stubGlobal("chrome", { runtime: stubRuntime(CHAIN_OK) });
    const controller = new AbortController();
    const runtime = ((await resolveWebSearchRuntime(controller.signal)).runtime)!;
    const { providerFetchViaBackground } = await import("../../apps/extension/src/core/provider-http.js");
    controller.abort();
    await expect(runtime.executeSearch("q")).rejects.toMatchObject({ name: "AbortError" });
    expect(typeof providerFetchViaBackground).toBe("function");
  });

  it("chain 缺省 / 空（未配置搜索平台）→ runtime 缺省 + 未配置文案（notice 单源）", async () => {
    for (const resp of [{ ok: true }, { ok: true, chain: [] }]) {
      vi.stubGlobal("chrome", { runtime: stubRuntime(resp as ResolveSearchProviderResponse) });
      await expect(resolveWebSearchRuntime()).resolves.toEqual({ notice: SEARCH_NOT_CONFIGURED_NOTICE });
    }
  });

  it("chain 空且 chainEmptyReason:'cooldown' → runtime 缺省 + 冷却专属文案（不误报未配置）", async () => {
    vi.stubGlobal("chrome", { runtime: stubRuntime({ ok: true, chainEmptyReason: "cooldown" }) });

    const resolution = await resolveWebSearchRuntime();

    expect(resolution.runtime).toBeUndefined();
    expect(resolution.notice).toBe(SEARCH_COOLDOWN_NOTICE);
    expect(resolution.notice).not.toContain("未配置");
  });

  it("chain 非空（脏 chainEmptyReason）→ 照常组装运行时、无 notice", async () => {
    vi.stubGlobal("chrome", {
      runtime: stubRuntime({ ...CHAIN_OK, chainEmptyReason: "cooldown" })
    });

    const resolution = await resolveWebSearchRuntime();

    expect(resolution.runtime?.maxToolCalls).toBe(3);
    expect(resolution.notice).toBeUndefined();
  });

  it("chain 有候选且 apiKey:''（keyless）→ 组装成功，出向请求头不含鉴权头", async () => {
    vi.stubGlobal("chrome", {
      runtime: stubRuntime({ ok: true, chain: [FIRECRAWL_CANDIDATE], maxToolCalls: 4 })
    });
    const runtime = ((await resolveWebSearchRuntime()).runtime)!;
    expect(runtime.maxToolCalls).toBe(4);

    const outcome = await runtime.executeSearch("q");
    expect(outcome.platform).toBe("Firecrawl");

    const httpMsg = sentHttpMessage(0);
    expect(httpMsg.type).toBe("provider-http");
    expect(httpMsg.url).toBe("https://api.firecrawl.dev/v2/search");
    const headerNames = Object.keys(httpMsg.headers).map((name) => name.toLowerCase());
    expect(headerNames).not.toContain("authorization");
  });

  it("首候选失败 → 静默回退第二候选，platform 取实际成功家", async () => {
    vi.stubGlobal("chrome", {
      runtime: stubRuntime(
        {
          ok: true,
          chain: [
            FIRECRAWL_CANDIDATE,
            {
              provider: { id: "p1", presetId: "tavily", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com" },
              apiKey: "tvly-k"
            }
          ],
          maxToolCalls: 2
        },
        [
          { ok: true, status: 503, body: "" },
          { ok: true, status: 200, body: JSON.stringify({ results: [{ title: "t2", url: "u2", content: "c2" }] }) }
        ]
      )
    });
    const runtime = ((await resolveWebSearchRuntime()).runtime)!;

    const outcome = await runtime.executeSearch("q");

    expect(outcome.platform).toBe("Tavily");
    expect(outcome.results[0]).toEqual({ title: "t2", url: "u2", snippet: "c2" });
    expect(outcome.downgradedFrom).toBe("Firecrawl");
    expect([sentHttpMessage(0).url, sentHttpMessage(1).url]).toEqual([
      "https://api.firecrawl.dev/v2/search",
      "https://api.tavily.com/search"
    ]);
    expect(healthMessages().map(({ presetId, ok }) => ({ presetId, ok }))).toEqual([
      { presetId: "firecrawl", ok: false },
      { presetId: "tavily", ok: true }
    ]);
    expect(healthMessages().every((message) => typeof message.latencyMs === "number" && message.latencyMs >= 0)).toBe(
      true
    );
  });

  it("请求参数被拒后换引擎，不记为平台故障", async () => {
    vi.stubGlobal("chrome", {
      runtime: stubRuntime(
        { ok: true, chain: [FIRECRAWL_CANDIDATE, ...CHAIN_OK.chain] },
        [
          { ok: true, status: 400, body: "" },
          { ok: true, status: 200, body: JSON.stringify({ results: [{ title: "t", url: "u", content: "c" }] }) }
        ]
      )
    });
    const runtime = (await resolveWebSearchRuntime()).runtime!;
    await expect(runtime.executeSearch("q")).resolves.toMatchObject({ platform: "Tavily" });
    expect(healthMessages()).toMatchObject([{ presetId: "tavily", ok: true }]);
  });

  it("后台转发的 Retry-After 参与搜索限流冷却", async () => {
    vi.stubGlobal("chrome", {
      runtime: stubRuntime(CHAIN_OK, [{ ok: true, status: 429, retryAfter: "17", body: "" }])
    });
    const runtime = (await resolveWebSearchRuntime()).runtime!;
    await expect(runtime.executeSearch("q")).rejects.toMatchObject({ searchFailureClass: "quota" });
    expect(healthMessages()).toMatchObject([
      { presetId: "tavily", ok: false, failure: "rate-limit", retryAfterMs: 17_000 }
    ]);
  });

  it("全部候选失败（其余类）→ 抛末条既有文案的链错误（§10 第 44 行）", async () => {
    vi.stubGlobal("chrome", {
      runtime: stubRuntime(
        { ok: true, chain: [FIRECRAWL_CANDIDATE, { ...FIRECRAWL_CANDIDATE, provider: { ...FIRECRAWL_CANDIDATE.provider, id: "p2" } }] },
        [
          { ok: true, status: 503, body: "" },
          { ok: true, status: 500, body: "" }
        ]
      )
    });
    const runtime = ((await resolveWebSearchRuntime()).runtime)!;

    await expect(runtime.executeSearch("q")).rejects.toMatchObject({
      message: "HTTP 500",
      failures: ["other", "other"]
    });
    expect(healthMessages().map(({ presetId, ok }) => ({ presetId, ok }))).toEqual([
      { presetId: "firecrawl", ok: false },
      { presetId: "firecrawl", ok: false }
    ]);
  });

  it("全部候选失败（额度类在列）→ 抛 §6.4 额度文案（§10 第 44 行）", async () => {
    vi.stubGlobal("chrome", {
      runtime: stubRuntime(
        { ok: true, chain: [FIRECRAWL_CANDIDATE, { ...FIRECRAWL_CANDIDATE, provider: { ...FIRECRAWL_CANDIDATE.provider, id: "p2" } }] },
        [
          { ok: true, status: 503, body: "" },
          { ok: true, status: 429, body: "" }
        ]
      )
    });
    const runtime = ((await resolveWebSearchRuntime()).runtime)!;

    await expect(runtime.executeSearch("q")).rejects.toMatchObject({
      message: "搜索额度已用尽：可稍后再试，或在设置中为搜索平台配置 API Key 提升额度",
      failures: ["other", "quota"],
      searchFailureClass: "quota"
    });
  });

  it("缓存命中：直回缓存值，链与 provider-http 零调用（§10 第 33 行）", async () => {
    const entry = {
      results: [{ title: "cached", url: "https://cached.example", snippet: "cs" }],
      platform: "Firecrawl"
    };
    vi.stubGlobal("chrome", {
      runtime: stubRuntime(CHAIN_OK, [], { ok: true, hit: true, entry })
    });
    const runtime = ((await resolveWebSearchRuntime()).runtime)!;

    const outcome = await runtime.executeSearch("bilibili ai");

    expect(outcome).toEqual({ results: entry.results, platform: "Firecrawl" });
    expect(sentTypes()).toEqual(["resolve-search-provider", "search-cache"]);
    expect(cacheMessages().map((message) => message.op)).toEqual(["get"]);
    expect(healthMessages()).toEqual([]);
  });

  it("缓存未命中：跑链成功后 put（query / results / platform，§5）", async () => {
    vi.stubGlobal("chrome", { runtime: stubRuntime(CHAIN_OK) });
    const runtime = ((await resolveWebSearchRuntime()).runtime)!;

    const outcome = await runtime.executeSearch("bilibili ai");

    expect(outcome.platform).toBe("Tavily");
    await vi.waitFor(() => expect(cacheMessages().map((message) => message.op)).toEqual(["get", "put"]));
    expect(cacheMessages()[1]).toMatchObject({
      type: "search-cache",
      op: "put",
      query: "bilibili ai",
      results: outcome.results,
      platform: "Tavily"
    });
  });

  it.each([
    ["HTTP 503", { ok: true, status: 503, body: "" }],
    ["HTTP 429", { ok: true, status: 429, body: "" }],
    ["HTTP 402", { ok: true, status: 402, body: "" }],
    ["HTTP 401", { ok: true, status: 401, body: "" }],
    ["非 JSON 正文", { ok: true, status: 200, body: "not-json" }],
    ["网络失败", { ok: false, error: "Failed to fetch" }]
  ])("链失败（%s）一律不写缓存（§10 第 34 行）", async (_label, payload) => {
    vi.stubGlobal("chrome", {
      runtime: stubRuntime({ ok: true, chain: [FIRECRAWL_CANDIDATE] }, [payload])
    });
    const runtime = ((await resolveWebSearchRuntime()).runtime)!;

    await expect(runtime.executeSearch("q")).rejects.toBeTruthy();

    expect(cacheMessages().map((message) => message.op)).toEqual(["get"]);
  });

  it("用户中止 → 不写缓存（§10 第 34 行）", async () => {
    vi.stubGlobal("chrome", { runtime: stubRuntime({ ok: true, chain: [FIRECRAWL_CANDIDATE] }) });
    const controller = new AbortController();
    const runtime = ((await resolveWebSearchRuntime(controller.signal)).runtime)!;
    controller.abort();

    await expect(runtime.executeSearch("q")).rejects.toMatchObject({ name: "AbortError" });

    expect(cacheMessages().map((message) => message.op)).toEqual(["get"]);
    expect(sentHttpMessage(0)).toBeUndefined();
    expect(healthMessages()).toEqual([]);
  });

  it("消息失败 / 无接收方（SW 冷启动竞态）→ runtime 缺省 + 未配置文案，不抛", async () => {
    vi.stubGlobal("chrome", { runtime: { sendMessage: vi.fn(async () => { throw new Error("Could not establish connection"); }) } });
    await expect(resolveWebSearchRuntime()).resolves.toEqual({ notice: SEARCH_NOT_CONFIGURED_NOTICE });
  });

  it("maxToolCalls 缺省 / 非法回落 5", async () => {
    vi.stubGlobal("chrome", {
      runtime: stubRuntime({ ...CHAIN_OK, maxToolCalls: 0 })
    });
    await expect(resolveWebSearchRuntime()).resolves.toMatchObject({ runtime: { maxToolCalls: 5 } });
    const { maxToolCalls: _omitted, ...chainWithoutMaxToolCalls } = CHAIN_OK;
    vi.stubGlobal("chrome", {
      runtime: stubRuntime(chainWithoutMaxToolCalls)
    });
    await expect(resolveWebSearchRuntime()).resolves.toMatchObject({ runtime: { maxToolCalls: 5 } });
  });

  it("缓存读异常 / 非法回包 / 写失败均静默按未命中容错，不阻断搜索链", async () => {
    const badCacheReplies: unknown[] = [
      undefined,
      { ok: false, error: "boom" },
      { ok: true, hit: true, entry: { results: "junk", platform: "x" } },
      { ok: true, hit: true }
    ];
    for (const badReply of badCacheReplies) {
      vi.stubGlobal("chrome", {
        runtime: stubRuntime(
          CHAIN_OK,
          [{ ok: true, status: 200, body: JSON.stringify({ results: [{ title: "t", url: "u", content: "c" }] }) }],
          badReply as SearchCacheResponse
        )
      });
      const runtime = ((await resolveWebSearchRuntime()).runtime)!;
      const outcome = await runtime.executeSearch("q");
      expect(outcome.platform).toBe("Tavily");
    }

    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        sendMessage: vi.fn((msg: { type?: string; op?: string }, callback?: (resp: unknown) => void) => {
          if (msg?.type === "resolve-search-provider") {
            return Promise.resolve(CHAIN_OK);
          }
          if (msg?.type === "search-cache") {
            if (msg.op === "get") {
              throw new Error("Could not establish connection");
            }
            return Promise.reject(new Error("no receiver"));
          }
          if (msg?.type === "search-health") {
            return Promise.resolve({ ok: true });
          }
          const payload = { ok: true, status: 200, body: JSON.stringify({ results: [{ title: "t", url: "u", content: "c" }] }) };
          if (typeof callback === "function") {
            callback(payload);
            return undefined;
          }
          return Promise.resolve(payload);
        })
      }
    });
    const runtime = ((await resolveWebSearchRuntime()).runtime)!;
    const outcome = await runtime.executeSearch("q");
    expect(outcome.platform).toBe("Tavily");
  });

  it("缓存读 1000ms 无回包 → 软超时按未命中继续跑搜索链，不挂住回答", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        sendMessage: vi.fn((msg: { type?: string; op?: string }, callback?: (resp: unknown) => void) => {
          if (msg?.type === "resolve-search-provider") {
            return Promise.resolve(CHAIN_OK);
          }
          if (msg?.type === "search-cache" && msg.op === "get") {
            return new Promise(() => {});
          }
          if (msg?.type === "search-cache" || msg?.type === "search-health") {
            return Promise.resolve({ ok: true });
          }
          const payload = { ok: true, status: 200, body: JSON.stringify({ results: [{ title: "t", url: "u", content: "c" }] }) };
          if (typeof callback === "function") {
            callback(payload);
            return undefined;
          }
          return Promise.resolve(payload);
        })
      }
    });

    const runtime = ((await resolveWebSearchRuntime()).runtime)!;
    const pending = runtime.executeSearch("q");
    await vi.advanceTimersByTimeAsync(1000);
    const outcome = await pending;
    expect(outcome.platform).toBe("Tavily");
    expect(outcome.results[0]).toEqual({ title: "t", url: "u", snippet: "c" });
  });

  it("传入支持原生搜索的 provider 且第三方链为空/冷却/失败 → 直接返回 nativeOnly 运行时并携带对应 fallbackNotice", async () => {
    const geminiProvider = {
      protocol: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
      apiKey: "gm-key"
    };

    vi.stubGlobal("chrome", { runtime: stubRuntime({ ok: true, chain: [], maxToolCalls: 2 }) });
    const unconfigured = await resolveWebSearchRuntime({ provider: geminiProvider });
    expect(unconfigured.notice).toBeUndefined();
    expect(unconfigured.runtime?.nativeOnly).toBe(true);
    expect(unconfigured.runtime?.maxToolCalls).toBe(2);
    expect(unconfigured.runtime?.fallbackNotice).toBe(SEARCH_NOT_CONFIGURED_NOTICE);
    await expect(unconfigured.runtime!.executeSearch("q")).rejects.toThrow(SEARCH_NOT_CONFIGURED_NOTICE);

    vi.stubGlobal("chrome", { runtime: stubRuntime({ ok: true, chainEmptyReason: "cooldown", maxToolCalls: 8 }) });
    const cooldown = await resolveWebSearchRuntime({ provider: geminiProvider });
    expect(cooldown.runtime?.nativeOnly).toBe(true);
    expect(cooldown.runtime?.maxToolCalls).toBe(8);
    expect(cooldown.runtime?.fallbackNotice).toBe(SEARCH_COOLDOWN_NOTICE);

    vi.stubGlobal("chrome", {
      runtime: { sendMessage: vi.fn(async () => { throw new Error("SW unavailable"); }) }
    });
    const ipcFailed = await resolveWebSearchRuntime({ provider: geminiProvider });
    expect(ipcFailed.runtime?.nativeOnly).toBe(true);
    expect(ipcFailed.runtime?.fallbackNotice).toBe(SEARCH_NOT_CONFIGURED_NOTICE);

    vi.stubGlobal("chrome", { runtime: stubRuntime({ ok: true, chain: [] }) });
    const unsupported = await resolveWebSearchRuntime({
      provider: { protocol: "openai", baseUrl: "https://proxy.example.com/v1", model: "gpt-4o", apiKey: "k" }
    });
    expect(unsupported).toEqual({ notice: SEARCH_NOT_CONFIGURED_NOTICE });

    vi.stubGlobal("chrome", { runtime: stubRuntime(CHAIN_OK) });
    const withThirdParty = await resolveWebSearchRuntime({ provider: geminiProvider });
    expect(withThirdParty.runtime?.nativeOnly).toBeUndefined();
    expect(withThirdParty.runtime?.maxToolCalls).toBe(3);
  });
});

