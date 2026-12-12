import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { normalizeSearchProvider } from "../../apps/extension/src/search/search-provider-normalize.js";

beforeEach(() => {
  resetModuleState();
});

describe("normalizeSearchProvider", () => {
  it("合法条目全字段归一：baseUrl 去尾斜杠、enabled 缺省 true", () => {
    expect(
      normalizeSearchProvider({
        id: "search_1",
        presetId: "tavily",
        name: "Tavily",
        type: "tavily",
        baseUrl: "https://api.tavily.com/",
        enabled: false
      })
    ).toEqual({
      id: "search_1",
      presetId: "tavily",
      name: "Tavily",
      type: "tavily",
      baseUrl: "https://api.tavily.com",
      enabled: false
    });
  });

  it("enabled 缺省为 true，name 缺省回落「自定义」", () => {
    const out = normalizeSearchProvider({ id: "search_2", type: "exa", baseUrl: "https://api.exa.ai" });
    expect(out?.enabled).toBe(true);
    expect(out?.name).toBe("自定义");
    expect(out?.presetId).toBe("custom");
  });

  it("未知 type 与已淘汰四源（parallel / doubao / deepseek / anysearch）静默过滤返回 null", () => {
    expect(normalizeSearchProvider({ id: "x", type: "serpapi", baseUrl: "https://x" })).toBeNull();
    expect(normalizeSearchProvider({ id: "x", type: "", baseUrl: "https://x" })).toBeNull();
    for (const retired of ["parallel", "doubao", "deepseek", "anysearch"]) {
      expect(
        normalizeSearchProvider({
          id: `search_${retired}`,
          presetId: retired,
          type: retired,
          baseUrl: `https://api.${retired}.example`
        })
      ).toBeNull();
    }
  });

  it("缺 id / 非对象输入返回 null", () => {
    expect(normalizeSearchProvider({ type: "tavily" })).toBeNull();
    expect(normalizeSearchProvider(null)).toBeNull();
    expect(normalizeSearchProvider("tavily")).toBeNull();
  });
});
