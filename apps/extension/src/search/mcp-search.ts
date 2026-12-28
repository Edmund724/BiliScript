import { truncateSnippet, type NormalizedSearchResult } from "@biliscript/core/search/adapters/types";
import { SEARCH_RESULT_COUNT } from "@biliscript/core/search/search-executor";
import type { SearchProvider } from "@biliscript/core/search/search-provider-normalize";
import { isBlockedExternalHostname } from "@biliscript/core/shared/external-host";
import { isRecord } from "@biliscript/core/shared/record";
import { createRuntimeAgentBridgeHostClient } from "../agent-bridge/host-client.js";
import type { AggregatedMcpTool, McpToolCallResult } from "../agent-bridge/host-protocol.js";

export function isMcpSearchTool(tool: AggregatedMcpTool): boolean {
  if (tool.annotations?.readOnlyHint !== true || tool.annotations.destructiveHint === true) return false;
  const { properties, required } = tool.inputSchema;
  return isRecord(properties) && isRecord(properties.query) && properties.query.type === "string" &&
    (required === undefined || (Array.isArray(required) && required.every((key) => key === "query")));
}

function searchRows(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];
  const data = isRecord(payload.data) ? payload.data : payload;
  const rows = data.results ?? data.items ?? data.web ?? data.data;
  return Array.isArray(rows) ? rows : [data];
}

function textRows(text: string): unknown[] {
  if (/^\s*[\[{]/.test(text)) {
    try {
      return searchRows(JSON.parse(text));
    } catch {}
  }
  const rows = [];
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const match = /https?:\/\/[^\s<>"\]]+/i.exec(line);
    if (!match) continue;
    const url = match[0].replace(/[),.;，。；]+$/, "");
    const before = line.slice(0, match.index).trim();
    const after = line.slice(match.index + match[0].length).replace(/^[\s\-—:：]+/, "");
    const title = before.replace(/^(?:[-*]|\d+[.)])?\s*\[?/, "").replace(/(?:\]\(|[—:-])$/, "").trim();
    const next = lines[index + 1]?.trim() ?? "";
    const snippet = after || (/https?:\/\//i.test(next) ? "" : next);
    rows.push({ url, title, snippet });
  }
  return rows;
}

function parseMcpSearchResults(result: McpToolCallResult): NormalizedSearchResult[] {
  const results = new Map<string, NormalizedSearchResult>();
  const append = (rows: unknown[]) => {
    for (const row of rows) {
      if (results.size >= SEARCH_RESULT_COUNT) break;
      if (!isRecord(row)) continue;
      const rawUrl = row.url ?? row.link;
      if (typeof rawUrl !== "string" || !/^https?:\/\//i.test(rawUrl.trim())) continue;
      let url: URL;
      try {
        url = new URL(rawUrl);
      } catch {
        continue;
      }
      if (url.username || url.password || isBlockedExternalHostname(url.hostname) || results.has(url.href)) continue;
      const title = row.title ?? row.name;
      const snippet = row.snippet ?? row.description ?? row.summary ?? row.content ?? row.text;
      results.set(url.href, {
        url: rawUrl.trim(),
        title: (typeof title === "string" && title.trim()) || url.hostname,
        snippet: truncateSnippet(typeof snippet === "string" ? snippet : "")
      });
    }
  };
  append(searchRows(result.structuredContent));
  for (const part of result.content) {
    if (results.size >= SEARCH_RESULT_COUNT) break;
    if (part.type === "text" && part.text) append(textRows(part.text));
  }
  return [...results.values()];
}

export async function executeMcpSearch(
  binding: Pick<SearchProvider, "mcpServerName" | "mcpToolName">,
  query: string,
  signal?: AbortSignal | null
): Promise<NormalizedSearchResult[]> {
  const { mcpServerName: serverName, mcpToolName: toolName } = binding;
  if (!serverName || !toolName) throw new Error("请选择 MCP 服务和搜索工具");
  const client = createRuntimeAgentBridgeHostClient();
  const options = signal ? { signal } : {};
  const list = await client.listMcpTools({ serverNames: [serverName] }, options);
  const tool = list.tools.find((item) => item.serverName === serverName && item.toolName === toolName);
  if (!tool || !isMcpSearchTool(tool)) {
    throw new Error("MCP 搜索工具不可用，请检查服务是否已启用并重新选择支持 query 的只读工具");
  }
  const { properties } = tool.inputSchema;
  const acceptsCount = isRecord(properties) && isRecord(properties.count) && properties.count.type === "integer";
  const result = await client.callMcpTool({
    serverName,
    toolName,
    arguments: acceptsCount ? { query, count: SEARCH_RESULT_COUNT } : { query }
  }, options);
  if (result.isError) throw new Error("MCP 搜索失败，请检查服务状态和搜索额度");
  const results = parseMcpSearchResults(result);
  if (!results.length) throw new Error("MCP 未返回有效的网页链接，请检查所选搜索工具");
  return results;
}
