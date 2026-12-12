import { describe, expect, it } from "vitest";
import { mapSearchResultRows } from "../../apps/extension/src/search/adapters/rows.js";
import { SEARCH_SNIPPET_MAX_LENGTH } from "../../apps/extension/src/search/adapters/types.js";

const pickContent = (row: Record<string, unknown>) => ({
  title: row.title,
  url: row.url,
  snippet: row.content
});

describe("mapSearchResultRows", () => {
  it("坏行（null / 字符串 / 数字）不抛，按空行归一出空字符串", () => {
    const rows = mapSearchResultRows([null, "nope", 42, { title: "T", url: "https://a", content: "摘要" }], pickContent);
    expect(rows).toEqual([
      { title: "", url: "", snippet: "" },
      { title: "", url: "", snippet: "" },
      { title: "", url: "", snippet: "" },
      { title: "T", url: "https://a", snippet: "摘要" }
    ]);
  });

  it("缺字段 / 非字符串值按 String(row.x || \"\") 归一", () => {
    const rows = mapSearchResultRows(
      [{ title: 0, url: "https://a", content: null }, { content: "只有 snippet" }],
      pickContent
    );
    expect(rows).toEqual([
      { title: "", url: "https://a", snippet: "" },
      { title: "", url: "", snippet: "只有 snippet" }
    ]);
  });

  it("snippet 解析期截断 500 字符（SEARCH_SNIPPET_MAX_LENGTH）", () => {
    const rows = mapSearchResultRows([{ title: "T", url: "https://a", content: "x".repeat(600) }], pickContent);
    expect(rows[0].snippet).toHaveLength(SEARCH_SNIPPET_MAX_LENGTH);
  });
});
