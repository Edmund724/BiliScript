import { mapSearchResultRows } from "./rows.js";
import {
  type BuildSearchRequestInput,
  type BuiltSearchRequest,
  type ParsedSearchResponse,
  type SearchAdapter
} from "./types.js";

export function buildFirecrawlSearchRequest({
  baseUrl,
  apiKey,
  query,
  count
}: BuildSearchRequestInput): BuiltSearchRequest {
  const key = String(apiKey || "").trim();
  return {
    url: `${baseUrl.replace(/\/+$/, "")}/v2/search`,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(key ? { Authorization: `Bearer ${key}` } : {})
    },
    body: JSON.stringify({
      query,
      limit: count
    })
  };
}

export function parseFirecrawlSearchResponse(payload: unknown): ParsedSearchResponse {
  const data =
    typeof payload === "object" && payload !== null && "data" in payload ? payload.data : undefined;
  const results =
    typeof data === "object" && data !== null && "web" in data && Array.isArray(data.web)
      ? data.web
      : [];
  return {
    results: mapSearchResultRows(results, (row) => ({ title: row.title, url: row.url, snippet: row.description }))
  };
}

export const firecrawlAdapter: SearchAdapter = {
  type: "firecrawl",
  name: "Firecrawl",
  build: buildFirecrawlSearchRequest,
  parse: parseFirecrawlSearchResponse
};
