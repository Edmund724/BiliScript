import type { ChatToolDefinition } from "./protocol-adapter.js";

export const MCP_TOOL_PREFIX = "mcp__" as const;
export const MCP_TOOL_SEARCH_NAME = "mcp_tool_search" as const;
export const MCP_DISCLOSURE_THRESHOLD = 16;
export const MCP_TOOL_SEARCH_MAX_SELECT = 16;
export const MCP_TOOL_SEARCH_MAX_BYTES = 32 * 1024;
const MCP_SUMMARY_DESCRIPTION_MAX_BYTES = 160;
const MCP_OVERSIZED_DESCRIPTION_MAX_BYTES = 200;

const utf8Encoder = new TextEncoder();

export interface McpNamespaceSummary {
  readonly namespace: string;
  readonly count: number;
}

export interface McpToolMetadata {
  readonly name: string;
  readonly namespace: string;
  readonly description: string;
  readonly definition: ChatToolDefinition;
}

export interface ParsedMcpToolSearchArgs {
  readonly namespace?: string;
  readonly query?: string;
  readonly select?: readonly string[];
  readonly selectTruncated: boolean;
  readonly selectOriginalCount: number;
}

export interface McpToolSearchMatchEntry {
  readonly name: string;
  readonly namespace: string;
  readonly description: string;
  readonly schemaBytes: number;
  readonly status: "summary" | "disclosed" | "oversized";
  readonly parameters?: Record<string, unknown>;
  readonly notice?: string;
}

export interface McpToolSearchResponse {
  readonly mode: "summary" | "search" | "select";
  readonly totalMcpTools: number;
  readonly totalNamespaces: number;
  readonly namespaces: readonly McpNamespaceSummary[];
  readonly matchedCount: number;
  readonly disclosed: readonly string[];
  readonly alreadyDisclosed?: readonly string[];
  readonly oversized?: readonly string[];
  readonly unknown?: readonly string[];
  readonly tools: readonly McpToolSearchMatchEntry[];
  readonly byteLength: number;
  readonly maxBytes: number;
  readonly budgetTruncated: boolean;
  readonly truncatedCount: number;
  readonly selectTruncated?: boolean;
  readonly notice?: string;
}

export interface McpToolSearchOutcome {
  readonly content: string;
  readonly response: McpToolSearchResponse;
  readonly newlyDisclosed: readonly string[];
}

export interface ExecuteMcpToolSearchInput {
  readonly tools: readonly McpToolMetadata[];
  readonly args: Record<string, unknown> | null;
  readonly disclosedNames?: ReadonlySet<string>;
  readonly maxSelect?: number;
  readonly maxBytes?: number;
}

export function isMcpToolName(name: string): boolean {
  return typeof name === "string" && name.startsWith(MCP_TOOL_PREFIX) && name.length > MCP_TOOL_PREFIX.length;
}

export function resolveMcpToolNamespace(name: string, explicitNamespace?: string): string {
  const trimmedExplicit = typeof explicitNamespace === "string" ? explicitNamespace.trim() : "";
  if (trimmedExplicit) {
    return trimmedExplicit;
  }
  if (isMcpToolName(name)) {
    const rest = name.slice(MCP_TOOL_PREFIX.length);
    const separatorIdx = rest.indexOf("__");
    const candidate = (separatorIdx >= 0 ? rest.slice(0, separatorIdx) : rest).trim();
    if (candidate) {
      return candidate;
    }
  }
  return "default";
}

export function shouldUseMcpProgressiveDisclosure(
  mcpToolCount: number,
  threshold = MCP_DISCLOSURE_THRESHOLD
): boolean {
  return mcpToolCount > threshold;
}

export function computeUtf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

function truncateUtf8Text(text: string, maxBytes: number): string {
  const normalized = String(text || "").trim();
  if (!normalized || maxBytes <= 0) {
    return "";
  }
  if (computeUtf8ByteLength(normalized) <= maxBytes) {
    return normalized;
  }
  const ellipsis = "…";
  const ellipsisBytes = computeUtf8ByteLength(ellipsis);
  const limit = Math.max(0, maxBytes - ellipsisBytes);
  let bytes = 0;
  let result = "";
  for (const ch of normalized) {
    const chBytes = computeUtf8ByteLength(ch);
    if (bytes + chBytes > limit) {
      break;
    }
    result += ch;
    bytes += chBytes;
  }
  return result ? `${result}${ellipsis}` : "";
}

export function summarizeMcpNamespaces(
  tools: readonly { readonly name: string; readonly namespace?: string }[]
): McpNamespaceSummary[] {
  const counts = new Map<string, number>();
  for (const tool of tools) {
    const ns = resolveMcpToolNamespace(tool.name, tool.namespace);
    counts.set(ns, (counts.get(ns) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([namespace, count]) => ({ namespace, count }));
}

export function formatMcpNamespaceOverview(namespaces: readonly McpNamespaceSummary[]): string {
  return namespaces.map((item) => `${item.namespace} (${item.count})`).join(", ");
}

export function buildMcpToolSearchDefinition(
  namespaces: readonly McpNamespaceSummary[],
  totalMcpTools: number,
  maxSelect = MCP_TOOL_SEARCH_MAX_SELECT,
  maxBytes = MCP_TOOL_SEARCH_MAX_BYTES
): ChatToolDefinition {
  const namespaceOverview = formatMcpNamespaceOverview(namespaces);
  const maxKb = Math.round(maxBytes / 1024);
  return {
    type: "function",
    function: {
      name: MCP_TOOL_SEARCH_NAME,
      description: [
        `按需检索并披露外部 MCP 工具 Schema（当前共 ${totalMcpTools} 个工具，可用 namespace：${namespaceOverview}）。`,
        `命中的工具（未超单工具预算）会在下一跳加入可调用工具表，调用仍需遵循现有审批策略。`,
        `单次返回上限 ${maxKb} KB；select 单次最多 ${maxSelect} 个完整工具名。空参数仅返回 namespace 汇总与工具摘要。`
      ].join(""),
      parameters: {
        type: "object",
        properties: {
          namespace: {
            type: "string",
            description: "按 MCP Server 名称精确或前缀匹配过滤工具"
          },
          query: {
            type: "string",
            description: "按关键词匹配工具名、namespace 或 description"
          },
          select: {
            type: "array",
            items: { type: "string" },
            maxItems: maxSelect,
            description: `按完整工具名（mcp__<server>__<tool>）直接拉取 Schema，单次上限 ${maxSelect} 个`
          }
        }
      }
    }
  };
}

export function parseMcpToolSearchArgs(
  parsedArgs: Record<string, unknown> | null,
  maxSelect = MCP_TOOL_SEARCH_MAX_SELECT
): ParsedMcpToolSearchArgs {
  if (!parsedArgs) {
    return { selectTruncated: false, selectOriginalCount: 0 };
  }
  const namespace =
    typeof parsedArgs.namespace === "string" && parsedArgs.namespace.trim()
      ? parsedArgs.namespace.trim()
      : undefined;
  const query =
    typeof parsedArgs.query === "string" && parsedArgs.query.trim()
      ? parsedArgs.query.trim()
      : undefined;

  let select: string[] | undefined;
  let selectTruncated = false;
  let selectOriginalCount = 0;
  if (Array.isArray(parsedArgs.select)) {
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of parsedArgs.select) {
      if (typeof item !== "string") {
        continue;
      }
      const trimmed = item.trim();
      if (!trimmed || seen.has(trimmed)) {
        continue;
      }
      seen.add(trimmed);
      deduped.push(trimmed);
    }
    if (deduped.length > 0) {
      selectOriginalCount = deduped.length;
      if (deduped.length > maxSelect) {
        select = deduped.slice(0, maxSelect);
        selectTruncated = true;
      } else {
        select = deduped;
      }
    }
  }

  return {
    ...(namespace !== undefined ? { namespace } : {}),
    ...(query !== undefined ? { query } : {}),
    ...(select !== undefined ? { select } : {}),
    selectTruncated,
    selectOriginalCount
  };
}

function getToolSchemaBytes(tool: McpToolMetadata): number {
  return computeUtf8ByteLength(JSON.stringify(tool.definition.function.parameters ?? {}));
}

function buildDisclosedEntry(tool: McpToolMetadata, schemaBytes: number): McpToolSearchMatchEntry {
  return {
    name: tool.name,
    namespace: tool.namespace,
    description: tool.description,
    schemaBytes,
    status: "disclosed",
    parameters: tool.definition.function.parameters
  };
}

function buildOversizedEntry(
  tool: McpToolMetadata,
  schemaBytes: number,
  maxBytes: number
): McpToolSearchMatchEntry {
  const maxKb = Math.round(maxBytes / 1024);
  return {
    name: tool.name,
    namespace: tool.namespace,
    description: truncateUtf8Text(tool.description, MCP_OVERSIZED_DESCRIPTION_MAX_BYTES),
    schemaBytes,
    status: "oversized",
    notice: `工具 Schema 超出 ${maxKb} KB 预算上限（约 ${schemaBytes} B），未披露且未加入可调用工具集`
  };
}

function buildSummaryEntry(tool: McpToolMetadata, schemaBytes: number): McpToolSearchMatchEntry {
  return {
    name: tool.name,
    namespace: tool.namespace,
    description: truncateUtf8Text(tool.description, MCP_SUMMARY_DESCRIPTION_MAX_BYTES),
    schemaBytes,
    status: "summary"
  };
}

function matchesNamespaceFilter(toolNamespace: string, filter: string): number {
  const nsLower = toolNamespace.toLowerCase();
  const filterLower = filter.toLowerCase();
  if (nsLower === filterLower) {
    return 0;
  }
  if (nsLower.startsWith(filterLower)) {
    return 1;
  }
  return -1;
}

function matchesQueryFilter(tool: McpToolMetadata, terms: readonly string[]): boolean {
  if (terms.length === 0) {
    return true;
  }
  const haystack = `${tool.name} ${tool.namespace} ${tool.description}`.toLowerCase();
  return terms.every((term) => haystack.includes(term));
}

function serializeWithFinalByteLength(draft: McpToolSearchResponse): {
  content: string;
  response: McpToolSearchResponse;
} {
  let byteLength = computeUtf8ByteLength(JSON.stringify({ ...draft, byteLength: draft.maxBytes }));
  let response: McpToolSearchResponse = { ...draft, byteLength };
  let content = JSON.stringify(response);
  for (let step = 0; step < 3; step += 1) {
    const actualByteLength = computeUtf8ByteLength(content);
    if (actualByteLength === byteLength) {
      break;
    }
    byteLength = actualByteLength;
    response = { ...draft, byteLength };
    content = JSON.stringify(response);
  }
  return { content, response };
}

function fitsWithinBudget(draft: McpToolSearchResponse, maxBytes: number): boolean {
  const provisional = JSON.stringify({ ...draft, byteLength: maxBytes });
  return computeUtf8ByteLength(provisional) <= maxBytes;
}

function buildNoticeText(parts: readonly string[]): string | undefined {
  const filtered = parts.map((item) => item.trim()).filter(Boolean);
  return filtered.length > 0 ? filtered.join("；") : undefined;
}

export function isMcpToolOversized(
  tool: McpToolMetadata,
  maxBytes = MCP_TOOL_SEARCH_MAX_BYTES
): boolean {
  const schemaBytes = getToolSchemaBytes(tool);
  const entry = buildDisclosedEntry(tool, schemaBytes);
  const probe: McpToolSearchResponse = {
    mode: "select",
    totalMcpTools: 1,
    totalNamespaces: 1,
    namespaces: [{ namespace: tool.namespace, count: 1 }],
    matchedCount: 1,
    disclosed: [tool.name],
    tools: [entry],
    byteLength: maxBytes,
    maxBytes,
    budgetTruncated: false,
    truncatedCount: 0
  };
  return !fitsWithinBudget(probe, maxBytes);
}

export function formatUndisclosedMcpToolMessage(toolName: string): string {
  return `外部 MCP 工具「${toolName}」尚未披露，请先调用 ${MCP_TOOL_SEARCH_NAME} 检索并加载其 Schema 后再调用。`;
}

function buildSafeFallbackResponse(
  base: {
    mode: "summary" | "search" | "select";
    totalMcpTools: number;
    totalNamespaces: number;
    maxBytes: number;
    matchedCount: number;
    truncatedCount: number;
    unknown?: readonly string[];
    oversized?: readonly string[];
    selectTruncated?: boolean;
    noticeParts: readonly string[];
  }
): McpToolSearchOutcome {
  const maxKb = Math.round(base.maxBytes / 1024);
  const fallbackNotice =
    buildNoticeText([
      ...base.noticeParts,
      `响应受 ${maxKb} KB 预算限制已精简，请指定更窄的 namespace、query 或 select`
    ]) ?? `响应受 ${maxKb} KB 预算限制已精简`;
  const summaryOnlyNotice =
    buildNoticeText([
      base.selectTruncated
        ? `select 超出单次上限，已截断处理`
        : "",
      base.unknown?.length ? `存在 ${base.unknown.length} 个未找到的外部 MCP 工具（名称过长已省略）` : "",
      base.oversized?.length ? `存在 ${base.oversized.length} 个 oversized 工具（名称过长已省略）` : "",
      `响应受 ${maxKb} KB 预算限制已精简，请指定更窄的 namespace、query 或 select`
    ]) ?? `响应受 ${maxKb} KB 预算限制已精简`;
  const minimalWithLists: McpToolSearchResponse = {
    mode: base.mode,
    totalMcpTools: base.totalMcpTools,
    totalNamespaces: base.totalNamespaces,
    namespaces: [],
    matchedCount: base.matchedCount,
    disclosed: [],
    ...(base.oversized?.length ? { oversized: base.oversized } : {}),
    ...(base.unknown?.length ? { unknown: base.unknown } : {}),
    tools: [],
    byteLength: base.maxBytes,
    maxBytes: base.maxBytes,
    budgetTruncated: true,
    truncatedCount: base.truncatedCount,
    ...(base.selectTruncated ? { selectTruncated: true } : {}),
    notice: truncateUtf8Text(fallbackNotice, Math.max(0, base.maxBytes - 256))
  };
  const chosen = fitsWithinBudget(minimalWithLists, base.maxBytes)
    ? minimalWithLists
    : {
        mode: base.mode,
        totalMcpTools: base.totalMcpTools,
        totalNamespaces: base.totalNamespaces,
        namespaces: [],
        matchedCount: base.matchedCount,
        disclosed: [],
        tools: [],
        byteLength: base.maxBytes,
        maxBytes: base.maxBytes,
        budgetTruncated: true,
        truncatedCount: base.truncatedCount,
        ...(base.selectTruncated ? { selectTruncated: true } : {}),
        notice: truncateUtf8Text(summaryOnlyNotice, Math.max(0, base.maxBytes - 256))
      };
  const { content, response } = serializeWithFinalByteLength(chosen);
  return { content, response, newlyDisclosed: [] };
}

export function executeMcpToolSearch(input: ExecuteMcpToolSearchInput): McpToolSearchOutcome {
  const maxSelect = Math.max(1, Math.floor(input.maxSelect ?? MCP_TOOL_SEARCH_MAX_SELECT));
  const maxBytes = Math.max(512, Math.floor(input.maxBytes ?? MCP_TOOL_SEARCH_MAX_BYTES));
  const disclosedSet = input.disclosedNames ?? new Set<string>();
  const allTools = input.tools;
  const namespaces = summarizeMcpNamespaces(allTools);
  const byName = new Map<string, McpToolMetadata>();
  for (const tool of allTools) {
    byName.set(tool.name, tool);
  }

  const parsed = parseMcpToolSearchArgs(input.args, maxSelect);
  const terms = parsed.query ? parsed.query.toLowerCase().split(/\s+/).filter(Boolean) : [];
  const hasSelect = Boolean(parsed.select?.length);
  const hasNamespace = Boolean(parsed.namespace);
  const hasQuery = terms.length > 0;
  const mode: "summary" | "search" | "select" = hasSelect
    ? "select"
    : hasNamespace || hasQuery
      ? "search"
      : "summary";

  const unknown: string[] = [];
  let candidates: McpToolMetadata[] = [];

  if (mode === "select" && parsed.select) {
    for (const requestedName of parsed.select) {
      const tool = byName.get(requestedName);
      if (!tool) {
        unknown.push(requestedName);
        continue;
      }
      if (parsed.namespace && matchesNamespaceFilter(tool.namespace, parsed.namespace) < 0) {
        continue;
      }
      if (!matchesQueryFilter(tool, terms)) {
        continue;
      }
      candidates.push(tool);
    }
  } else if (mode === "search") {
    const scored: Array<{ tool: McpToolMetadata; nsRank: number }> = [];
    for (const tool of allTools) {
      const nsRank = parsed.namespace ? matchesNamespaceFilter(tool.namespace, parsed.namespace) : 0;
      if (nsRank < 0) {
        continue;
      }
      if (!matchesQueryFilter(tool, terms)) {
        continue;
      }
      scored.push({ tool, nsRank });
    }
    scored.sort((a, b) => {
      if (a.nsRank !== b.nsRank) {
        return a.nsRank - b.nsRank;
      }
      return a.tool.name.localeCompare(b.tool.name);
    });
    candidates = scored.map((item) => item.tool);
  } else {
    candidates = [...allTools].sort((a, b) => a.name.localeCompare(b.name));
  }

  const baseNotices: string[] = [];
  if (parsed.selectTruncated) {
    baseNotices.push(
      `select 超出单次上限 ${maxSelect} 个（共收到 ${parsed.selectOriginalCount} 个），仅处理前 ${maxSelect} 个`
    );
  }
  if (unknown.length > 0) {
    baseNotices.push(`未找到以下外部 MCP 工具：${unknown.join(", ")}`);
  }
  if (mode === "summary") {
    baseNotices.push(`当前为汇总模式，未自动披露任何工具；请传入 namespace、query 或 select 加载完整 Schema`);
  } else if (candidates.length === 0 && unknown.length === 0) {
    baseNotices.push("未匹配到符合条件的外部 MCP 工具");
  }

  const selectedEntries: McpToolSearchMatchEntry[] = [];
  const disclosed: string[] = [];
  const alreadyDisclosed: string[] = [];
  const newlyDisclosed: string[] = [];
  const oversized: string[] = [];
  let budgetTruncated = false;
  let truncatedCount = 0;

  const maxKb = Math.round(maxBytes / 1024);

  const buildDraft = (
    nextEntries: readonly McpToolSearchMatchEntry[],
    nextDisclosed: readonly string[],
    nextAlreadyDisclosed: readonly string[],
    nextOversized: readonly string[],
    nextBudgetTruncated: boolean,
    nextTruncatedCount: number
  ): McpToolSearchResponse => {
    const noticeParts = [...baseNotices];
    if (nextOversized.length > 0) {
      noticeParts.push(
        `以下工具 Schema 超出 ${maxKb} KB 预算并标记为 oversized：${nextOversized.join(", ")}`
      );
    }
    if (nextBudgetTruncated) {
      noticeParts.push(
        `已达 ${maxKb} KB 返回预算上限，其余 ${nextTruncatedCount} 个工具未展开，请缩小查询范围或使用 select 分批拉取`
      );
    }
    const notice = buildNoticeText(noticeParts);
    return {
      mode,
      totalMcpTools: allTools.length,
      totalNamespaces: namespaces.length,
      namespaces,
      matchedCount: candidates.length,
      disclosed: nextDisclosed,
      ...(nextAlreadyDisclosed.length > 0 ? { alreadyDisclosed: nextAlreadyDisclosed } : {}),
      ...(nextOversized.length > 0 ? { oversized: nextOversized } : {}),
      ...(unknown.length > 0 ? { unknown } : {}),
      tools: nextEntries,
      byteLength: maxBytes,
      maxBytes,
      budgetTruncated: nextBudgetTruncated,
      truncatedCount: nextTruncatedCount,
      ...(parsed.selectTruncated ? { selectTruncated: true } : {}),
      ...(notice !== undefined ? { notice } : {})
    };
  };

  for (let i = 0; i < candidates.length; i += 1) {
    const tool = candidates[i];
    if (!tool) {
      continue;
    }
    const schemaBytes = getToolSchemaBytes(tool);
    if (mode === "summary") {
      const entry = buildSummaryEntry(tool, schemaBytes);
      const nextEntries = [...selectedEntries, entry];
      const remaining = candidates.length - (i + 1);
      const probe = buildDraft(nextEntries, disclosed, alreadyDisclosed, oversized, remaining > 0, remaining);
      if (!fitsWithinBudget(probe, maxBytes)) {
        budgetTruncated = true;
        truncatedCount = candidates.length - i;
        break;
      }
      selectedEntries.push(entry);
      continue;
    }

    const toolOversized = isMcpToolOversized(tool, maxBytes);

    if (toolOversized) {
      const stub = buildOversizedEntry(tool, schemaBytes, maxBytes);
      const nextEntries = [...selectedEntries, stub];
      const nextOversized = [...oversized, tool.name];
      const remaining = candidates.length - (i + 1);
      const probe = buildDraft(nextEntries, disclosed, alreadyDisclosed, nextOversized, remaining > 0, remaining);
      if (!fitsWithinBudget(probe, maxBytes)) {
        budgetTruncated = true;
        truncatedCount = candidates.length - i;
        break;
      }
      selectedEntries.push(stub);
      oversized.push(tool.name);
      continue;
    }

    const fullEntry = buildDisclosedEntry(tool, schemaBytes);
    const nextEntries = [...selectedEntries, fullEntry];
    const nextDisclosed = [...disclosed, tool.name];
    const isAlready = disclosedSet.has(tool.name);
    const nextAlreadyDisclosed = isAlready ? [...alreadyDisclosed, tool.name] : alreadyDisclosed;
    const remaining = candidates.length - (i + 1);
    const probe = buildDraft(
      nextEntries,
      nextDisclosed,
      nextAlreadyDisclosed,
      oversized,
      remaining > 0,
      remaining
    );
    if (!fitsWithinBudget(probe, maxBytes)) {
      budgetTruncated = true;
      truncatedCount = candidates.length - i;
      break;
    }
    selectedEntries.push(fullEntry);
    disclosed.push(tool.name);
    if (isAlready) {
      alreadyDisclosed.push(tool.name);
    } else {
      newlyDisclosed.push(tool.name);
    }
  }

  const finalDraft = buildDraft(
    selectedEntries,
    disclosed,
    alreadyDisclosed,
    oversized,
    budgetTruncated,
    truncatedCount
  );

  if (!fitsWithinBudget(finalDraft, maxBytes)) {
    return buildSafeFallbackResponse({
      mode,
      totalMcpTools: allTools.length,
      totalNamespaces: namespaces.length,
      maxBytes,
      matchedCount: candidates.length,
      truncatedCount: Math.max(truncatedCount, candidates.length - disclosed.length - oversized.length),
      ...(unknown.length > 0 ? { unknown } : {}),
      ...(oversized.length > 0 ? { oversized } : {}),
      ...(parsed.selectTruncated ? { selectTruncated: true } : {}),
      noticeParts: baseNotices
    });
  }

  const { content, response } = serializeWithFinalByteLength(finalDraft);
  return { content, response, newlyDisclosed };
}
