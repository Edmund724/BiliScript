import { isBlockedExternalHostname } from "../../shared/external-host.js";
import { isNonNullObject, isRecord } from "../../shared/record.js";
import { SEARCH_RESULT_COUNT, truncateSnippet, type NormalizedSearchResult, type ParsedSearchResponse } from "./types.js";

export type PickedSearchRow = {
  title?: unknown;
  url?: unknown;
  snippet?: unknown;
};

export function parseWebResults(rows: unknown, pickRow: (row: Record<string, unknown>) => PickedSearchRow): ParsedSearchResponse {
  if (!Array.isArray(rows)) throw new Error("搜索平台未返回结果列表");
  const results: NormalizedSearchResult[] = [];
  const seen = new Set<string>();
  for (const item of rows) {
    if (!isRecord(item)) continue;
    const { url, title, snippet } = pickRow(item);
    if (typeof url !== "string" || !/^https?:\/\//i.test(url.trim())) continue;
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      continue;
    }
    if (parsed.username || parsed.password || isBlockedExternalHostname(parsed.hostname) || seen.has(parsed.href)) continue;
    seen.add(parsed.href);
    results.push({
      url: url.trim(),
      title: (typeof title === "string" && title.trim()) || parsed.hostname,
      snippet: truncateSnippet(typeof snippet === "string" ? snippet : "")
    });
    if (results.length === SEARCH_RESULT_COUNT) break;
  }
  return { results };
}

export function mapSearchResultRows(
  rows: unknown[],
  pickRow: (row: Record<string, unknown>) => PickedSearchRow
): NormalizedSearchResult[] {
  return rows.map((item) => {
    const row = isNonNullObject(item) ? item : {};
    const picked = pickRow(row);
    return {
      title: String(picked.title || ""),
      url: String(picked.url || ""),
      snippet: truncateSnippet(picked.snippet)
    };
  });
}
