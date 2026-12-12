import { beforeEach, describe, expect, it } from "vitest";
import { resetModuleState } from "../setup.js";
import { buildTavilySearchRequest } from "../../apps/extension/src/search/adapters/tavily.js";
import { parseExaSearchResponse } from "../../apps/extension/src/search/adapters/exa.js";

beforeEach(() => {
  resetModuleState();
});

const INPUT = { baseUrl: "https://api.tavily.com", apiKey: "key-1", query: "B站 UP 主", count: 5 };

describe("Tavily 适配器", () => {
  it("baseUrl 尾斜杠去重", () => {
    expect(buildTavilySearchRequest({ ...INPUT, baseUrl: "https://api.tavily.com/" }).url).toBe("https://api.tavily.com/search");
  });
});

describe("Exa 适配器", () => {
  it("results[].summary 映射为 snippet", () => {
    const out = parseExaSearchResponse({
      results: [{ title: "E1", url: "https://e", summary: "概要" }]
    });
    expect(out.results).toEqual([{ title: "E1", url: "https://e", snippet: "概要" }]);
  });
});
