import { beforeEach, describe, expect, it } from "vitest";
import { resetModuleState } from "../setup.js";
import { buildTavilySearchRequest, parseTavilySearchResponse } from "../../extension/search/adapters/tavily.js";
import { buildExaSearchRequest, parseExaSearchResponse } from "../../extension/search/adapters/exa.js";
import { buildFirecrawlSearchRequest, parseFirecrawlSearchResponse } from "../../extension/search/adapters/firecrawl.js";

beforeEach(() => {
  resetModuleState();
});

const INPUT = { baseUrl: "https://api.tavily.com", apiKey: "key-1", query: "B站 UP 主", count: 5 };

function authHeaderNames(headers: Record<string, string>): string[] {
  return Object.keys(headers)
    .map((key) => key.toLowerCase())
    .filter((key) => key === "authorization" || key.includes("api-key") || key.includes("token") || key.includes("access-mode"));
}

describe("Tavily 适配器", () => {
  it("POST /search + Bearer 头，body 含 query/max_results/include_raw_content=false", () => {
    const req = buildTavilySearchRequest(INPUT);
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://api.tavily.com/search");
    expect(req.headers.Authorization).toBe("Bearer key-1");
    expect(JSON.parse(req.body!)).toEqual({ query: "B站 UP 主", max_results: 5, include_raw_content: false });
  });

  it("无 Key：发 x-tavily-access-mode: keyless 且不发 Authorization", () => {
    const req = buildTavilySearchRequest({ ...INPUT, apiKey: "" });
    expect(req.headers["x-tavily-access-mode"]).toBe("keyless");
    expect(req.headers.Authorization).toBeUndefined();
    expect(req.url).toBe("https://api.tavily.com/search");
    expect(JSON.parse(req.body!)).toEqual({ query: "B站 UP 主", max_results: 5, include_raw_content: false });
  });

  it("有 Key：Authorization: Bearer，不发 keyless 头", () => {
    const req = buildTavilySearchRequest(INPUT);
    expect(req.headers.Authorization).toBe("Bearer key-1");
    expect(req.headers["x-tavily-access-mode"]).toBeUndefined();
  });

  it("baseUrl 尾斜杠去重", () => {
    expect(buildTavilySearchRequest({ ...INPUT, baseUrl: "https://api.tavily.com/" }).url).toBe("https://api.tavily.com/search");
  });

  it("results[].content 映射为 snippet", () => {
    const out = parseTavilySearchResponse({
      results: [{ title: "T1", url: "https://a", content: "摘要" }]
    });
    expect(out.results).toEqual([{ title: "T1", url: "https://a", snippet: "摘要" }]);
  });
});

describe("Exa 适配器", () => {
  it("POST /search + x-api-key 头，body 含 numResults 与 contents.summary=true", () => {
    const req = buildExaSearchRequest({ ...INPUT, baseUrl: "https://api.exa.ai" });
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://api.exa.ai/search");
    expect(req.headers["x-api-key"]).toBe("key-1");
    expect(JSON.parse(req.body!)).toEqual({ query: "B站 UP 主", numResults: 5, contents: { summary: true } });
  });

  it("results[].summary 映射为 snippet", () => {
    const out = parseExaSearchResponse({
      results: [{ title: "E1", url: "https://e", summary: "概要" }]
    });
    expect(out.results).toEqual([{ title: "E1", url: "https://e", snippet: "概要" }]);
  });
});

describe("Firecrawl 适配器", () => {
  it("POST /v2/search，完全无鉴权头，body 含 query/limit", () => {
    const req = buildFirecrawlSearchRequest({ ...INPUT, baseUrl: "https://api.firecrawl.dev" });
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://api.firecrawl.dev/v2/search");
    expect(authHeaderNames(req.headers)).toEqual([]);
    expect(JSON.parse(req.body!)).toEqual({ query: "B站 UP 主", limit: 5 });
  });

  it("data.web[].description 映射为 snippet", () => {
    const out = parseFirecrawlSearchResponse({
      success: true,
      data: {
        web: [
          { title: "F1", url: "https://f", description: "描述" },
          { title: "F2", url: "https://g", description: "第二段" }
        ]
      }
    });
    expect(out.results).toEqual([
      { title: "F1", url: "https://f", snippet: "描述" },
      { title: "F2", url: "https://g", snippet: "第二段" }
    ]);
  });
});
