import { afterEach, describe, expect, it, vi } from "vitest";
import type { HttpStreamPort, HttpStreamRequest, HttpStreamResponse } from "@biliscript/core/ports/http-stream";
import { executeWebSearch, SEARCH_RESULT_COUNT } from "@biliscript/core/search/search-executor";

afterEach(() => {
  vi.restoreAllMocks();
});

function makeHttp(payload: unknown, ok = true, status = 200): {
  http: HttpStreamPort;
  requestMock: ReturnType<typeof vi.fn<(req: HttpStreamRequest) => Promise<HttpStreamResponse>>>;
} {
  const requestMock = vi.fn<(req: HttpStreamRequest) => Promise<HttpStreamResponse>>(async (req) => ({
    ok,
    status,
    url: req.url,
    headers: {},
    stream: {
      async *[Symbol.asyncIterator]() {}
    },
    text: async () => JSON.stringify(payload),
    json: async () => payload,
    bytes: async () => new Uint8Array(),
    cancel: async () => {}
  }));
  return {
    http: { supportsStreaming: true, request: requestMock },
    requestMock
  };
}

describe("executeWebSearch 适配器分派", () => {
  it("Tavily：POST /search，Bearer 鉴权，body query/max_results=5", async () => {
    const { http, requestMock } = makeHttp({ results: [{ title: "t", url: "u", content: "c" }] });
    const outcome = await executeWebSearch(
      { type: "tavily", baseUrl: "https://api.tavily.com", apiKey: "tvly-k" },
      "bilibili ai",
      { http }
    );
    const req = requestMock.mock.calls[0]?.[0];
    expect(req?.url).toBe("https://api.tavily.com/search");
    expect(req?.method).toBe("POST");
    expect(req?.headers?.Authorization).toBe("Bearer tvly-k");
    expect(JSON.parse(String(req?.body))).toEqual({
      query: "bilibili ai",
      max_results: SEARCH_RESULT_COUNT,
      include_raw_content: false
    });
    expect(outcome).toMatchObject({ platform: "Tavily" });
    expect(outcome.results[0]).toEqual({ title: "t", url: "u", snippet: "c" });
  });

  it("Exa：POST /search，x-api-key 鉴权，body numResults + contents.summary", async () => {
    const { http, requestMock } = makeHttp({ results: [{ title: "t", url: "u", summary: "s" }] });
    const outcome = await executeWebSearch(
      { type: "exa", baseUrl: "https://api.exa.ai", apiKey: "exa-k" },
      "q",
      { http }
    );
    const req = requestMock.mock.calls[0]?.[0];
    expect(req?.url).toBe("https://api.exa.ai/search");
    expect(req?.headers?.["x-api-key"]).toBe("exa-k");
    expect(JSON.parse(String(req?.body))).toEqual({
      query: "q",
      numResults: SEARCH_RESULT_COUNT,
      contents: { summary: true }
    });
    expect(outcome.platform).toBe("Exa");
  });

  it("Firecrawl：apiKey 为空 → 完全无鉴权头，提供 apiKey → 携带 Authorization Bearer 鉴权头", async () => {
    const { http, requestMock } = makeHttp({
      success: true,
      data: { web: [{ title: "f", url: "u", description: "d" }] }
    });
    const outcome = await executeWebSearch(
      { type: "firecrawl", baseUrl: "https://api.firecrawl.dev", apiKey: "" },
      "bilibili ai",
      { http }
    );
    const req = requestMock.mock.calls[0]?.[0];
    expect(req?.url).toBe("https://api.firecrawl.dev/v2/search");
    expect(Object.keys(req?.headers ?? {}).map((key) => key.toLowerCase())).not.toContain("authorization");
    expect(Object.keys(req?.headers ?? {}).map((key) => key.toLowerCase())).not.toContain("x-api-key");
    expect(JSON.parse(String(req?.body))).toEqual({ query: "bilibili ai", limit: SEARCH_RESULT_COUNT });
    expect(outcome).toMatchObject({ platform: "Firecrawl" });
    expect(outcome.results[0]).toEqual({ title: "f", url: "u", snippet: "d" });

    const authed = makeHttp({
      success: true,
      data: { web: [{ title: "f2", url: "u2", description: "d2" }] }
    });
    const authedOutcome = await executeWebSearch(
      { type: "firecrawl", baseUrl: "https://api.firecrawl.dev", apiKey: "fc-secret-key" },
      "bilibili ai",
      { http: authed.http }
    );
    expect(authed.requestMock.mock.calls[0]?.[0]?.headers?.Authorization).toBe("Bearer fc-secret-key");
    expect(authedOutcome).toMatchObject({ platform: "Firecrawl" });
  });

  it("Tavily：apiKey 为空 → 换成 x-tavily-access-mode: keyless 头，URL 与 body 不变", async () => {
    const { http, requestMock } = makeHttp({ results: [{ title: "t", url: "u", content: "c" }] });
    const outcome = await executeWebSearch(
      { type: "tavily", baseUrl: "https://api.tavily.com", apiKey: "" },
      "bilibili ai",
      { http }
    );
    const req = requestMock.mock.calls[0]?.[0];
    expect(req?.url).toBe("https://api.tavily.com/search");
    expect(req?.headers?.["x-tavily-access-mode"]).toBe("keyless");
    expect(req?.headers?.Authorization).toBeUndefined();
    expect(JSON.parse(String(req?.body))).toEqual({
      query: "bilibili ai",
      max_results: SEARCH_RESULT_COUNT,
      include_raw_content: false
    });
    expect(outcome.results[0]).toEqual({ title: "t", url: "u", snippet: "c" });
  });

  it("!response.ok：抛出的 Error 带 status 属性", async () => {
    const { http } = makeHttp({}, false, 429);
    let caught: unknown;
    try {
      await executeWebSearch(
        { type: "tavily", baseUrl: "https://api.tavily.com", apiKey: "k" },
        "q",
        { http }
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ status: 429, message: "HTTP 429" });
  });

  it("响应体非 JSON：抛「搜索响应解析失败」", async () => {
    const http: HttpStreamPort = {
      supportsStreaming: true,
      request: vi.fn(async (req: HttpStreamRequest): Promise<HttpStreamResponse> => ({
        ok: true,
        status: 200,
        url: req.url,
        headers: {},
        stream: {
          async *[Symbol.asyncIterator]() {}
        },
        text: async () => "not json",
        json: async () => {
          throw new Error("bad json");
        },
        bytes: async () => new Uint8Array(),
        cancel: async () => {}
      }))
    };
    await expect(
      executeWebSearch(
        { type: "tavily", baseUrl: "https://api.tavily.com", apiKey: "k" },
        "q",
        { http }
      )
    ).rejects.toThrow("搜索响应解析失败");
  });

  it("按需权限未授权：发起网络请求前拦截并抛出 permissionDenied 清晰提示", async () => {
    const { http, requestMock } = makeHttp({ results: [] });
    await expect(
      executeWebSearch(
        { type: "tavily", baseUrl: "https://api.tavily.com", apiKey: "" },
        "q",
        { http, checkPermission: async () => false }
      )
    ).rejects.toMatchObject({
      permissionDenied: true,
      origin: "https://api.tavily.com/*"
    });
    expect(requestMock).not.toHaveBeenCalled();
  });
});
