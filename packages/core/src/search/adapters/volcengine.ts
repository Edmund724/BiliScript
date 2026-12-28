import { isRecord } from "../../shared/record.js";
import { parseWebResults } from "./rows.js";
import type { SearchAdapter } from "./types.js";

export const volcengineAdapter: SearchAdapter = {
  type: "volcengine",
  name: "豆包搜索",
  build({ baseUrl, apiKey, query, count }) {
    if (!apiKey?.trim()) throw new Error("请填写火山引擎豆包搜索 API Key");
    return {
      url: `${baseUrl.replace(/\/+$/, "")}/search_api/web_search`,
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey.trim()}` },
      body: JSON.stringify({
        Query: Array.from(query).slice(0, 100).join(""),
        SearchType: "web",
        Count: count,
        Filter: { NeedUrl: true }
      })
    };
  },
  parse(payload) {
    const data = isRecord(payload) ? payload : {};
    const error = isRecord(data.ResponseMetadata) && data.ResponseMetadata.Error;
    if (isRecord(error)) {
      const providerCode = Number(error.CodeN) || Number(error.Code);
      const status = providerCode === 700429 ? 429
        : [10406, 10407, 10408, 10410, 10412].includes(providerCode) ? 402
        : [10401, 10403, 10409, 700901].includes(providerCode) ? 403 : 502;
      throw Object.assign(new Error("豆包搜索请求失败"), { status, providerCode });
    }
    return parseWebResults(isRecord(data.Result) && data.Result.WebResults, row => ({
      title: row.Title, url: row.Url, snippet: row.Summary || row.Snippet
    }));
  }
};
