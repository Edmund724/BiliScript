import type { AgentBridgeHostClient } from "../agent-bridge/host-client.js";
import type {
  AggregatedMcpTool,
  McpToolCallContentPart,
  McpToolCallResult,
  McpToolsListServerSummary
} from "../agent-bridge/host-protocol.js";
import { normalizeMcpServerNameList, type ChatMcpSelection } from "../chat/mcp-prefs.js";
import { isAbortedMarkerError, isAbortNamedError, readErrorMessage } from "@biliscript/core/shared/error-helpers";
import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import type { ToolStatusPayload } from "./tool-loop.js";
import {
  formatToolArgsPreview,
  type ToolApprovalPromptSpec,
  type ToolDescriptor,
  type ToolExecutionContext,
  type ToolExecutionOutcome
} from "@biliscript/core/ai/tool-registry";

export const MCP_DIRECT_TOOL_LIMIT = 12;
export const MCP_LIST_TOOLS_NAME = "mcp_list_tools" as const;
export const MCP_CALL_TOOL_NAME = "mcp_call_tool" as const;
export const MCP_TOOL_RESULT_MAX_CHARS = 16_000;
export const MCP_DEFAULT_LIST_LIMIT = 24;
export const MCP_MAX_SNAPSHOTS = 32;

const MAX_FUNCTION_NAME_LENGTH = 64;
const DEFAULT_TOOL_QUERY_PREVIEW_MAX_CHARS = 96;
const APPROVAL_ARGS_PREVIEW_MAX_CHARS = 360;

export type McpMountMode = "none" | "direct" | "gateway";

export interface ConversationMcpSnapshot {
  readonly conversationId: string;
  readonly selectionKey: string;
  readonly mode: McpMountMode;
  readonly allowedServers: readonly string[] | null;
  readonly tools: readonly AggregatedMcpTool[];
  readonly descriptors: readonly ToolDescriptor<ToolStatusPayload>[];
  readonly servers: readonly McpToolsListServerSummary[];
}

export interface ResolveMcpToolsInput {
  searchBindings?: readonly Pick<AggregatedMcpTool, "serverName" | "toolName">[];
  conversationId?: string;
  selection?: ChatMcpSelection | null;
  bridgeEnabled?: boolean;
  signal?: AbortSignal;
  onNotice?: (text: string) => void;
}

export interface ResolveMcpToolsResult {
  mode: McpMountMode;
  fromCache: boolean;
  toolCount: number;
  descriptors: readonly ToolDescriptor<ToolStatusPayload>[];
}

export interface McpToolsGatewayManager {
  resolveTools(input: ResolveMcpToolsInput): Promise<ResolveMcpToolsResult>;
  getSnapshot(conversationId: string): ConversationMcpSnapshot | undefined;
  invalidateConversation(conversationId: string): void;
  clear(): void;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function sanitizeFunctionNameToken(raw: string): string {
  const cleaned = String(raw || "")
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return cleaned || "tool";
}

export function resolveDirectMcpFunctionName(
  tool: Pick<AggregatedMcpTool, "serverName" | "toolName" | "qualifiedName">,
  usedNames: Set<string>
): string {
  const rawCandidate = String(tool.qualifiedName || "").trim();
  const baseSource = rawCandidate
    ? rawCandidate.replace(/[^A-Za-z0-9_-]+/g, "_")
    : `mcp__${sanitizeFunctionNameToken(tool.serverName)}__${sanitizeFunctionNameToken(tool.toolName)}`;
  const prefixed = baseSource.startsWith("mcp__") ? baseSource : `mcp__${baseSource}`;
  const digest = fnv1aHex(`${tool.serverName}\0${tool.toolName}\0${tool.qualifiedName}`);
  let candidate =
    prefixed.length <= MAX_FUNCTION_NAME_LENGTH
      ? prefixed
      : `${prefixed.slice(0, MAX_FUNCTION_NAME_LENGTH - 9)}_${digest}`;
  let suffix = 2;
  while (usedNames.has(candidate)) {
    const tail = `_${digest.slice(0, 6)}_${suffix}`;
    candidate = `${prefixed.slice(0, Math.max(5, MAX_FUNCTION_NAME_LENGTH - tail.length))}${tail}`;
    suffix += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

export function buildMcpApprovalKey(serverName: string, toolName: string): string {
  return `mcp:${String(serverName || "").trim()}:${String(toolName || "").trim()}`;
}

export function isMcpToolReadOnly(tool: Pick<AggregatedMcpTool, "annotations"> | null | undefined): boolean {
  return tool?.annotations?.readOnlyHint === true;
}

function cloneJsonSchemaValue(value: unknown, depth: number): unknown {
  if (depth > 16 || value === null || value === undefined) {
    return undefined;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .map((item) => cloneJsonSchemaValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (!isPlainRecord(value)) {
    return undefined;
  }
  const out: Record<string, unknown> = {};
  const keys = Object.keys(value).sort((a, b) => a.localeCompare(b));
  for (const key of keys) {
    if (key === "$schema" || key === "$id") {
      continue;
    }
    const cloned = cloneJsonSchemaValue(value[key], depth + 1);
    if (cloned !== undefined) {
      out[key] = cloned;
    }
  }
  return out;
}

export function sanitizeMcpInputSchema(raw: unknown): Record<string, unknown> {
  const cloned = cloneJsonSchemaValue(raw, 0);
  if (!isPlainRecord(cloned)) {
    return { type: "object", properties: {} };
  }
  const normalized: Record<string, unknown> = { ...cloned };
  if (normalized.type !== "object") {
    normalized.type = "object";
  }
  if (!isPlainRecord(normalized.properties)) {
    normalized.properties = {};
  }
  if (Array.isArray(normalized.required)) {
    const req = normalized.required
      .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
      .sort((a, b) => a.localeCompare(b));
    if (req.length > 0) {
      normalized.required = req;
    } else {
      delete normalized.required;
    }
  }
  return normalized;
}

function sortAggregatedToolsDeterministically(tools: readonly AggregatedMcpTool[]): AggregatedMcpTool[] {
  return [...tools]
    .filter((tool) => Boolean(tool && tool.serverName && tool.toolName))
    .sort((a, b) => {
      const serverDiff = a.serverName.localeCompare(b.serverName);
      if (serverDiff !== 0) return serverDiff;
      const toolDiff = a.toolName.localeCompare(b.toolName);
      if (toolDiff !== 0) return toolDiff;
      return a.qualifiedName.localeCompare(b.qualifiedName);
    })
    .map((tool) => ({
      serverName: tool.serverName,
      ...(typeof tool.namespace === "string" && tool.namespace.trim()
        ? { namespace: tool.namespace.trim() }
        : {}),
      toolName: tool.toolName,
      qualifiedName: tool.qualifiedName,
      description: String(tool.description || ""),
      inputSchema: sanitizeMcpInputSchema(tool.inputSchema),
      annotations: {
        readOnlyHint: tool.annotations?.readOnlyHint === true,
        ...(typeof tool.annotations?.destructiveHint === "boolean"
          ? { destructiveHint: tool.annotations.destructiveHint }
          : {}),
        ...(typeof tool.annotations?.idempotentHint === "boolean"
          ? { idempotentHint: tool.annotations.idempotentHint }
          : {}),
        ...(typeof tool.annotations?.openWorldHint === "boolean"
          ? { openWorldHint: tool.annotations.openWorldHint }
          : {}),
        ...(typeof tool.annotations?.title === "string" && tool.annotations.title.trim()
          ? { title: tool.annotations.title.trim() }
          : {})
      }
    }));
}

export function buildMcpSelectionKey(selection: ChatMcpSelection): string {
  const normalizedServers =
    selection.serverNames === undefined ? null : normalizeMcpServerNameList(selection.serverNames);
  const revision =
    typeof selection.revision === "number" && Number.isFinite(selection.revision) && selection.revision >= 0
      ? Math.floor(selection.revision)
      : 0;
  return JSON.stringify({
    enabled: selection.enabled === true,
    serverNames: normalizedServers,
    revision
  });
}

function summarizeArgsInline(args: Record<string, unknown> | null, fallback = ""): string {
  if (!args) {
    return fallback;
  }
  const entries = Object.entries(args);
  if (entries.length === 0) {
    return fallback;
  }
  const parts: string[] = [];
  for (const [key, value] of entries.slice(0, 3)) {
    const rendered =
      typeof value === "string"
        ? value.length > 36
          ? `${value.slice(0, 35)}…`
          : value
        : JSON.stringify(value);
    parts.push(`${key}=${rendered}`);
  }
  const joined = parts.join(", ");
  if (joined.length <= DEFAULT_TOOL_QUERY_PREVIEW_MAX_CHARS) {
    return joined;
  }
  return `${joined.slice(0, DEFAULT_TOOL_QUERY_PREVIEW_MAX_CHARS - 1)}…`;
}

function formatArgsPreviewFromObject(
  args: Record<string, unknown> | null,
  rawFallback: string
): string {
  if (args) {
    if (Object.keys(args).length === 0) {
      return "";
    }
    return formatToolArgsPreview(JSON.stringify(args), APPROVAL_ARGS_PREVIEW_MAX_CHARS);
  }
  return formatToolArgsPreview(rawFallback, APPROVAL_ARGS_PREVIEW_MAX_CHARS);
}

function buildMcpApprovalPrompt(input: {
  serverName: string;
  toolName: string;
  description?: string;
  destructiveHint?: boolean;
  args: Record<string, unknown> | null;
  rawFallback: string;
}): ToolApprovalPromptSpec {
  const targetLabel = `${input.serverName} / ${input.toolName}`;
  const argsPreview = formatArgsPreviewFromObject(input.args, input.rawFallback);
  const cleanDesc = String(input.description || "").trim();
  const detail =
    input.destructiveHint === true
      ? `目标服务：${input.serverName} · 工具：${input.toolName}（标注为高风险操作，可能修改或删除宿主机/外部数据）`
      : `目标服务：${input.serverName} · 工具：${input.toolName}（未声明只读，可能产生外部副作用）`;
  return {
    toolName: `${input.serverName}/${input.toolName}`,
    approvalKey: buildMcpApprovalKey(input.serverName, input.toolName),
    title: `外部 MCP：${targetLabel}`,
    summary: cleanDesc || `允许通过外部 MCP 服务「${input.serverName}」执行工具「${input.toolName}」`,
    detail,
    riskLevel: input.destructiveHint === true ? "high" : "medium",
    ...(argsPreview ? { argsPreview } : {})
  };
}

function serializeContentPart(part: McpToolCallContentPart): string {
  if (part.type === "text" && typeof part.text === "string") {
    return part.text;
  }
  if (part.type === "image") {
    const mime = typeof part.mimeType === "string" && part.mimeType ? part.mimeType : "image";
    const size = typeof part.data === "string" ? part.data.length : 0;
    return `[图片内容 ${mime}${size > 0 ? `, base64 ${size} 字符` : ""}]`;
  }
  if (part.type === "resource" && isPlainRecord(part.resource)) {
    const uri = typeof part.resource.uri === "string" ? part.resource.uri : "";
    const text = typeof part.resource.text === "string" ? part.resource.text : "";
    if (uri && text) {
      return `[资源 ${uri}]\n${text}`;
    }
    if (text) {
      return text;
    }
    if (uri) {
      return `[资源 ${uri}]`;
    }
  }
  try {
    return JSON.stringify(part);
  } catch {
    return String(part.type || "unknown");
  }
}

export function serializeMcpToolCallResult(result: McpToolCallResult): string {
  const sections: string[] = [];
  if (Array.isArray(result.content)) {
    for (const part of result.content) {
      if (!part || typeof part !== "object") {
        continue;
      }
      const text = serializeContentPart(part).trim();
      if (text) {
        sections.push(text);
      }
    }
  }
  if (result.structuredContent !== undefined) {
    try {
      const json = JSON.stringify(result.structuredContent, null, 2);
      if (json && !sections.includes(json)) {
        sections.push(json);
      }
    } catch {
    }
  }
  let body = sections.join("\n\n").trim();
  if (!body) {
    body = result.isError ? "工具执行返回空错误结果。" : "工具执行成功（无文本输出）。";
  }
  if (result.isError) {
    body = `外部 MCP 工具「${result.serverName}/${result.toolName}」返回错误：\n${body}`;
  }
  if (body.length > MCP_TOOL_RESULT_MAX_CHARS) {
    const originalLen = body.length;
    body = `${body.slice(0, MCP_TOOL_RESULT_MAX_CHARS)}\n[结果已截断，原文共 ${originalLen} 字符]`;
  }
  return body;
}

async function executeMcpToolCall(input: {
  hostClient: AgentBridgeHostClient;
  serverName: string;
  toolName: string;
  qualifiedName?: string;
  args: Record<string, unknown>;
  ctx: ToolExecutionContext<ToolStatusPayload>;
}): Promise<ToolExecutionOutcome> {
  const { hostClient, serverName, toolName, qualifiedName, args, ctx } = input;
  const label = `MCP · ${serverName}/${toolName}`;
  const query = summarizeArgsInline(args, toolName);
  const statusToolName = qualifiedName || `${serverName}/${toolName}`;
  ctx.emitStatus({
    tool: "custom_tool",
    toolName: statusToolName,
    label,
    query,
    callId: ctx.call.id,
    status: "searching"
  });
  try {
    const result = await hostClient.callMcpTool(
      {
        serverName,
        toolName,
        ...(qualifiedName ? { qualifiedName } : {}),
        arguments: args
      },
      ctx.signal ? { signal: ctx.signal } : undefined
    );
    ctx.emitStatus({
      tool: "custom_tool",
      toolName: statusToolName,
      label,
      query,
      callId: ctx.call.id,
      status: "done",
      meta: result.isError ? "工具返回错误" : `${Math.max(0, Math.round(result.durationMs || 0))}ms`
    });
    return {
      content: serializeMcpToolCallResult(result)
    };
  } catch (error) {
    if (isAbortedMarkerError(error) || isAbortNamedError(error) || ctx.signal?.aborted) {
      ctx.emitStatus({
        tool: "custom_tool",
        toolName: statusToolName,
        label,
        query,
        callId: ctx.call.id,
        status: "cancelled"
      });
      throw error;
    }
    const reason = readErrorMessage(error, "外部 MCP 工具调用失败");
    ctx.emitStatus({
      tool: "custom_tool",
      toolName: statusToolName,
      label,
      query,
      callId: ctx.call.id,
      status: "failed"
    });
    ctx.emitNotice(`外部 MCP「${serverName}/${toolName}」执行失败：${reason}`);
    return {
      content: `外部 MCP 工具「${serverName}/${toolName}」执行失败：${reason}`
    };
  }
}

function buildDirectDescriptors(
  tools: readonly AggregatedMcpTool[],
  hostClient: AgentBridgeHostClient
): ToolDescriptor<ToolStatusPayload>[] {
  const usedNames = new Set<string>();
  return tools.map((tool) => {
    const functionName = resolveDirectMcpFunctionName(tool, usedNames);
    const readOnlyTag = isMcpToolReadOnly(tool) ? "[只读]" : "[需审批]";
    const desc = tool.description.trim();
    const definition: ChatToolDefinition = {
      type: "function",
      function: {
        name: functionName,
        description: `[外部 MCP: ${tool.serverName}/${tool.toolName}] ${readOnlyTag}${desc ? ` ${desc}` : ""}`,
        parameters: sanitizeMcpInputSchema(tool.inputSchema)
      }
    };
    return {
      name: functionName,
      namespace: tool.namespace ?? tool.serverName,
      definition,
      unavailableActionLabel: "调用外部 MCP 工具",
      resolveApproval({ rawArguments, parsedArgs }) {
        if (isMcpToolReadOnly(tool)) {
          return null;
        }
        return buildMcpApprovalPrompt({
          serverName: tool.serverName,
          toolName: tool.toolName,
          description: tool.description,
          ...(tool.annotations?.destructiveHint !== undefined
            ? { destructiveHint: tool.annotations.destructiveHint }
            : {}),
          args: parsedArgs,
          rawFallback: rawArguments
        });
      },
      async execute(ctx) {
        if (ctx.rawArguments.trim() && !ctx.parsedArgs) {
          return {
            content: `工具「${tool.serverName}/${tool.toolName}」参数必须是合法 JSON 对象。`
          };
        }
        return executeMcpToolCall({
          hostClient,
          serverName: tool.serverName,
          toolName: tool.toolName,
          qualifiedName: tool.qualifiedName,
          args: ctx.parsedArgs ?? {},
          ctx
        });
      }
    };
  });
}

interface ParsedGatewayCallTarget {
  serverName: string;
  toolName: string;
  qualifiedName: string;
  args: Record<string, unknown>;
  matchedTool: AggregatedMcpTool | null;
  argsInvalid: boolean;
}

function parseGatewayCallTarget(
  parsedArgs: Record<string, unknown> | null,
  byQualified: ReadonlyMap<string, AggregatedMcpTool>,
  byServerTool: ReadonlyMap<string, AggregatedMcpTool>,
  byToolNameUnique: ReadonlyMap<string, AggregatedMcpTool>
): ParsedGatewayCallTarget {
  if (!parsedArgs) {
    return {
      serverName: "",
      toolName: "",
      qualifiedName: "",
      args: {},
      matchedTool: null,
      argsInvalid: true
    };
  }
  let serverName = typeof parsedArgs.serverName === "string" ? parsedArgs.serverName.trim() : "";
  let toolName = typeof parsedArgs.toolName === "string" ? parsedArgs.toolName.trim() : "";
  const qualifiedName = typeof parsedArgs.qualifiedName === "string" ? parsedArgs.qualifiedName.trim() : "";

  let matchedTool: AggregatedMcpTool | null = null;
  if (qualifiedName) {
    matchedTool = byQualified.get(qualifiedName) ?? null;
  }
  if (!matchedTool && serverName && toolName) {
    matchedTool = byServerTool.get(`${serverName}\0${toolName}`) ?? null;
  }
  if (!matchedTool && !serverName && toolName) {
    matchedTool = byToolNameUnique.get(toolName) ?? null;
  }
  if (matchedTool) {
    serverName = matchedTool.serverName;
    toolName = matchedTool.toolName;
  }

  const rawNested = parsedArgs.arguments !== undefined ? parsedArgs.arguments : parsedArgs.args;
  let args: Record<string, unknown> = {};
  let argsInvalid = false;
  if (rawNested !== undefined && rawNested !== null) {
    if (isPlainRecord(rawNested)) {
      args = rawNested;
    } else if (typeof rawNested === "string" && rawNested.trim()) {
      try {
        const parsedNested: unknown = JSON.parse(rawNested);
        if (isPlainRecord(parsedNested)) {
          args = parsedNested;
        } else {
          argsInvalid = true;
        }
      } catch {
        argsInvalid = true;
      }
    } else {
      argsInvalid = true;
    }
  }

  return {
    serverName,
    toolName,
    qualifiedName: matchedTool?.qualifiedName ?? qualifiedName,
    args,
    matchedTool,
    argsInvalid
  };
}

function buildGatewayDescriptors(
  tools: readonly AggregatedMcpTool[],
  allowedServers: readonly string[] | null,
  hostClient: AgentBridgeHostClient
): ToolDescriptor<ToolStatusPayload>[] {
  const byQualified = new Map<string, AggregatedMcpTool>();
  const byServerTool = new Map<string, AggregatedMcpTool>();
  const toolNameCounts = new Map<string, number>();
  const serverNamesSet = new Set<string>();

  for (const tool of tools) {
    byQualified.set(tool.qualifiedName, tool);
    byServerTool.set(`${tool.serverName}\0${tool.toolName}`, tool);
    toolNameCounts.set(tool.toolName, (toolNameCounts.get(tool.toolName) ?? 0) + 1);
    serverNamesSet.add(tool.serverName);
  }
  const byToolNameUnique = new Map<string, AggregatedMcpTool>();
  for (const tool of tools) {
    if (toolNameCounts.get(tool.toolName) === 1) {
      byToolNameUnique.set(tool.toolName, tool);
    }
  }

  const serverListSummary = Array.from(serverNamesSet).sort((a, b) => a.localeCompare(b)).join(", ");
  const allowedServerSet = allowedServers ? new Set(allowedServers) : serverNamesSet;

  const listToolsDefinition: ChatToolDefinition = {
    type: "function",
    function: {
      name: MCP_LIST_TOOLS_NAME,
      description: `检索已挂载外部 MCP 服务的可用工具摘要与入参 Schema（当前共 ${tools.length} 个工具，服务：${serverListSummary}）。调用 mcp_call_tool 前请先用本工具按关键词或服务名查找目标工具，并传入 toolName/qualifiedName 获取完整入参定义。`,
      parameters: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description: "可选搜索关键词，匹配服务名、工具名或功能描述"
          },
          serverName: {
            type: "string",
            description: "可选外部 MCP 服务名筛选"
          },
          toolName: {
            type: "string",
            description: "可选精确工具名；提供时返回该工具的完整入参 inputSchema"
          },
          qualifiedName: {
            type: "string",
            description: "可选完整限定名（如 mcp__server__tool）；提供时返回该工具的完整入参 inputSchema"
          },
          includeSchema: {
            type: "boolean",
            description: "是否附带匹配工具的完整 inputSchema（默认仅在精确查单工具时附带）"
          },
          limit: {
            type: "number",
            description: `返回条数上限（默认 ${MCP_DEFAULT_LIST_LIMIT}，最大 50）`
          }
        }
      }
    }
  };

  const callToolDefinition: ChatToolDefinition = {
    type: "function",
    function: {
      name: MCP_CALL_TOOL_NAME,
      description: `调用外部 MCP 服务的指定工具（已挂载服务：${serverListSummary}）。须先通过 mcp_list_tools 确认服务名、工具名及入参 Schema；未声明只读的工具将弹出用户审批确认。`,
      parameters: {
        type: "object",
        properties: {
          serverName: {
            type: "string",
            description: "目标外部 MCP 服务名"
          },
          toolName: {
            type: "string",
            description: "目标外部 MCP 工具名"
          },
          qualifiedName: {
            type: "string",
            description: "可选工具完整限定名（可替代 serverName + toolName）"
          },
          arguments: {
            type: "object",
            description: "传给目标 MCP 工具的参数对象"
          }
        },
        required: ["serverName", "toolName"]
      }
    }
  };

  const listToolsDescriptor: ToolDescriptor<ToolStatusPayload> = {
    name: MCP_LIST_TOOLS_NAME,
    definition: listToolsDefinition,
    unavailableActionLabel: "检索外部 MCP 工具",
    execute(ctx) {
      const parsed = ctx.parsedArgs ?? {};
      const query = typeof parsed.query === "string" ? parsed.query.trim() : "";
      const serverFilter = typeof parsed.serverName === "string" ? parsed.serverName.trim() : "";
      const exactToolName = typeof parsed.toolName === "string" ? parsed.toolName.trim() : "";
      const exactQualified = typeof parsed.qualifiedName === "string" ? parsed.qualifiedName.trim() : "";
      const rawLimit = Number(parsed.limit);
      const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(50, Math.floor(rawLimit)) : MCP_DEFAULT_LIST_LIMIT;
      const statusQuery = exactQualified || exactToolName || query || serverFilter || "全部工具";

      ctx.emitStatus({
        tool: "custom_tool",
        toolName: MCP_LIST_TOOLS_NAME,
        label: "MCP 工具检索",
        query: statusQuery,
        callId: ctx.call.id,
        status: "searching"
      });

      let matched = tools.slice();
      if (exactQualified) {
        matched = matched.filter((item) => item.qualifiedName === exactQualified);
      }
      if (serverFilter) {
        const lowerServer = serverFilter.toLowerCase();
        matched = matched.filter((item) => item.serverName.toLowerCase() === lowerServer);
      }
      if (exactToolName) {
        matched = matched.filter((item) => item.toolName === exactToolName);
      }
      if (query) {
        const terms = query
          .toLowerCase()
          .split(/\s+/)
          .filter(Boolean);
        matched = matched.filter((item) => {
          const haystack = `${item.serverName} ${item.toolName} ${item.qualifiedName} ${item.description}`.toLowerCase();
          return terms.every((term) => haystack.includes(term));
        });
      }

      const includeSchema =
        parsed.includeSchema === true ||
        Boolean(exactQualified) ||
        Boolean(exactToolName) ||
        matched.length <= 3;

      const sliced = matched.slice(0, limit);
      const payload = {
        totalTools: tools.length,
        matchedCount: matched.length,
        returnedCount: sliced.length,
        servers: Array.from(serverNamesSet).sort((a, b) => a.localeCompare(b)),
        tools: sliced.map((item) => ({
          serverName: item.serverName,
          toolName: item.toolName,
          qualifiedName: item.qualifiedName,
          description: item.description,
          readOnlyHint: isMcpToolReadOnly(item),
          ...(item.annotations.destructiveHint === true ? { destructiveHint: true } : {}),
          ...(includeSchema ? { inputSchema: item.inputSchema } : {})
        }))
      };

      ctx.emitStatus({
        tool: "custom_tool",
        toolName: MCP_LIST_TOOLS_NAME,
        label: "MCP 工具检索",
        query: statusQuery,
        callId: ctx.call.id,
        status: "done",
        resultCount: matched.length,
        meta: `命中 ${matched.length} 个`
      });

      return {
        content: JSON.stringify(payload, null, 2).slice(0, MCP_TOOL_RESULT_MAX_CHARS)
      };
    }
  };

  const callToolDescriptor: ToolDescriptor<ToolStatusPayload> = {
    name: MCP_CALL_TOOL_NAME,
    definition: callToolDefinition,
    unavailableActionLabel: "调用外部 MCP 工具",
    resolveApproval({ rawArguments, parsedArgs }) {
      const target = parseGatewayCallTarget(parsedArgs, byQualified, byServerTool, byToolNameUnique);
      if (target.argsInvalid || !target.serverName || !target.toolName) {
        return null;
      }
      if (!allowedServerSet.has(target.serverName) || !target.matchedTool) {
        return null;
      }
      if (target.matchedTool && isMcpToolReadOnly(target.matchedTool)) {
        return null;
      }
      return buildMcpApprovalPrompt({
        serverName: target.serverName,
        toolName: target.toolName,
        ...(target.matchedTool?.description ? { description: target.matchedTool.description } : {}),
        ...(target.matchedTool?.annotations?.destructiveHint !== undefined
          ? { destructiveHint: target.matchedTool.annotations.destructiveHint }
          : {}),
        args: target.args,
        rawFallback: rawArguments
      });
    },
    async execute(ctx) {
      const target = parseGatewayCallTarget(ctx.parsedArgs, byQualified, byServerTool, byToolNameUnique);
      if (target.argsInvalid) {
        return {
          content: "mcp_call_tool 的 arguments 必须是合法 JSON 对象，请检查参数格式后重试。"
        };
      }
      if (!target.serverName || !target.toolName) {
        return {
          content: "mcp_call_tool 缺少有效的 serverName 或 toolName（请先用 mcp_list_tools 查询）。"
        };
      }
      if (!allowedServerSet.has(target.serverName)) {
        return {
          content: `外部 MCP 服务「${target.serverName}」未在当前对话中启用，已拒绝调用。`
        };
      }
      if (!target.matchedTool) return { content: "该工具未挂载，请用 mcp_list_tools 查看可用工具。" };
      return executeMcpToolCall({
        hostClient,
        serverName: target.serverName,
        toolName: target.toolName,
        ...(target.qualifiedName ? { qualifiedName: target.qualifiedName } : {}),
        args: target.args,
        ctx
      });
    }
  };

  return [listToolsDescriptor, callToolDescriptor];
}

export function createMcpToolsGatewayManager(options: {
  hostClient: AgentBridgeHostClient;
  maxSnapshots?: number;
}): McpToolsGatewayManager {
  const { hostClient } = options;
  const maxSnapshots = Math.max(1, options.maxSnapshots ?? MCP_MAX_SNAPSHOTS);
  const snapshots = new Map<string, ConversationMcpSnapshot>();

  function setSnapshot(conversationId: string, snapshot: ConversationMcpSnapshot): void {
    if (!conversationId) {
      return;
    }
    if (snapshots.has(conversationId)) {
      snapshots.delete(conversationId);
    }
    snapshots.set(conversationId, snapshot);
    while (snapshots.size > maxSnapshots) {
      const oldestKey = snapshots.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      snapshots.delete(oldestKey);
    }
  }

  return {
    async resolveTools(input: ResolveMcpToolsInput): Promise<ResolveMcpToolsResult> {
      const conversationId = String(input.conversationId || "").trim();
      if (input.bridgeEnabled === false) {
        snapshots.clear();
        return { mode: "none", fromCache: false, toolCount: 0, descriptors: [] };
      }
      const selection = input.selection;
      if (!selection || !selection.enabled) {
        if (conversationId) {
          snapshots.delete(conversationId);
        }
        return { mode: "none", fromCache: false, toolCount: 0, descriptors: [] };
      }

      const normalizedServers =
        selection.serverNames === undefined ? null : normalizeMcpServerNameList(selection.serverNames);
      if (normalizedServers !== null && normalizedServers.length === 0) {
        if (conversationId) {
          snapshots.delete(conversationId);
        }
        return { mode: "none", fromCache: false, toolCount: 0, descriptors: [] };
      }

      const searchBindings = input.searchBindings ?? [];
      const selectionKey = JSON.stringify([buildMcpSelectionKey(selection), searchBindings]);
      if (conversationId) {
        const cached = snapshots.get(conversationId);
        if (cached && cached.selectionKey === selectionKey) {
          snapshots.delete(conversationId);
          snapshots.set(conversationId, cached);
          return {
            mode: cached.mode,
            fromCache: true,
            toolCount: cached.tools.length,
            descriptors: cached.descriptors
          };
        }
      }

      let listResult;
      try {
        listResult = await hostClient.listMcpTools(
          normalizedServers !== null ? { serverNames: normalizedServers } : undefined,
          input.signal ? { signal: input.signal } : undefined
        );
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || input.signal?.aborted) {
          throw error;
        }
        if (conversationId) {
          snapshots.delete(conversationId);
        }
        const reason = readErrorMessage(error, "本地 Agent 未连接");
        input.onNotice?.(`外部 MCP 不可用（${reason}），已按内置工具继续对话`);
        return { mode: "none", fromCache: false, toolCount: 0, descriptors: [] };
      }

      const sortedTools = sortAggregatedToolsDeterministically(listResult.tools ?? []).filter(tool =>
        !searchBindings.some(binding => binding.serverName === tool.serverName && binding.toolName === tool.toolName)
      );
      const servers = Array.isArray(listResult.servers) ? listResult.servers : [];
      const failedServers = servers.filter((srv) => srv.status === "error");
      if (failedServers.length > 0 && sortedTools.length === 0) {
        input.onNotice?.(
          `外部 MCP 服务连接失败（${failedServers.map((s) => s.name).join("、")}），本轮未挂载外部工具`
        );
      }

      let mode: McpMountMode = "none";
      let descriptors: readonly ToolDescriptor<ToolStatusPayload>[] = [];
      if (sortedTools.length > 0 && sortedTools.length <= MCP_DIRECT_TOOL_LIMIT) {
        mode = "direct";
        descriptors = buildDirectDescriptors(sortedTools, hostClient);
      } else if (sortedTools.length > MCP_DIRECT_TOOL_LIMIT) {
        mode = "gateway";
        descriptors = buildGatewayDescriptors(sortedTools, normalizedServers, hostClient);
      }

      const snapshot: ConversationMcpSnapshot = {
        conversationId,
        selectionKey,
        mode,
        allowedServers: normalizedServers,
        tools: sortedTools,
        descriptors,
        servers
      };
      if (conversationId && sortedTools.length > 0) {
        setSnapshot(conversationId, snapshot);
      } else if (conversationId) {
        snapshots.delete(conversationId);
      }

      return {
        mode,
        fromCache: false,
        toolCount: sortedTools.length,
        descriptors
      };
    },
    getSnapshot(conversationId: string): ConversationMcpSnapshot | undefined {
      return snapshots.get(String(conversationId || "").trim());
    },
    invalidateConversation(conversationId: string): void {
      snapshots.delete(String(conversationId || "").trim());
    },
    clear(): void {
      snapshots.clear();
    }
  };
}
