import { isRecord } from "../../shared/record.js";
import { parseWebResults } from "./rows.js";
import { SEARCH_SNIPPET_MAX_LENGTH, type SearchAdapter } from "./types.js";

function resultsOf(payload: unknown): unknown {
  return isRecord(payload) ? payload.results : undefined;
}

export const youAdapter: SearchAdapter = {
  type: "you",
  name: "You.com",
  build({ baseUrl, query, count }) {
    const params = new URLSearchParams({ query, count: String(count) });
    return {
      url: `${baseUrl.replace(/\/+$/, "")}/v1/agents/search?${params}`,
      method: "GET",
      headers: { Accept: "application/json" }
    };
  },
  parse(payload) {
    const hits = resultsOf(payload);
    if (!isRecord(hits) || (!Array.isArray(hits.web) && !Array.isArray(hits.news))) {
      throw new Error("You.com 未返回搜索结果");
    }
    const rows = [...(Array.isArray(hits.web) ? hits.web : []), ...(Array.isArray(hits.news) ? hits.news : [])];
    return parseWebResults(rows, row => ({
      title: row.title,
      url: row.url,
      snippet: (Array.isArray(row.snippets) && row.snippets.filter(s => typeof s === "string").join(" ")) || row.description
    }));
  }
};

export const contextDevAdapter: SearchAdapter = {
  type: "contextdev",
  name: "Context.dev",
  build({ baseUrl, query, count }) {
    return {
      url: `${baseUrl.replace(/\/+$/, "")}/v1/search`,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: Array.from(query).slice(0, 500).join(""), limit: count })
    };
  },
  parse: payload => parseWebResults(resultsOf(payload), row => ({
    title: row.title, url: row.url, snippet: row.description
  }))
};

export const keenableAdapter: SearchAdapter = {
  type: "keenable",
  name: "Keenable",
  build({ baseUrl, apiKey, query, count }) {
    const key = String(apiKey || "").trim();
    return {
      url: `${baseUrl.replace(/\/+$/, "")}/v1/search${key ? "" : "/public"}`,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Keenable-Title": "BiliScript",
        ...(key ? { "X-API-Key": key } : {})
      },
      body: JSON.stringify({ query, max_results: count, snippet_max_length: SEARCH_SNIPPET_MAX_LENGTH })
    };
  },
  parse: payload => parseWebResults(resultsOf(payload), row => row)
};

export const searxngAdapter: SearchAdapter = {
  type: "searxng",
  name: "SearXNG",
  build({ baseUrl, query }) {
    const url = new URL(baseUrl);
    const path = url.pathname.replace(/\/+$/, "");
    url.pathname = path.endsWith("/search") ? path : `${path}/search`;
    url.searchParams.set("q", query);
    url.searchParams.set("format", "json");
    return { url: url.href, method: "GET", headers: { Accept: "application/json" } };
  },
  parse: payload => parseWebResults(resultsOf(payload), row => ({
    title: row.title, url: row.url, snippet: row.content
  }))
};
