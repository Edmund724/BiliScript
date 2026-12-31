import type { SiteId } from "@biliscript/reader/shared/site";
import type {
  AgentBridgeChapter,
  AgentBridgePage,
  AgentBridgeSubtitle,
  AgentBridgeVideo
} from "./protocol.js";

export const MCP_SECRET_MASK = "••••••••";

export const AGENT_BRIDGE_HOST_COMMANDS = [
  "host.capabilities",
  "mcp.config.get",
  "mcp.config.import",
  "mcp.server.upsert",
  "mcp.server.delete",
  "mcp.server.toggle",
  "mcp.server.health",
  "mcp.tools.list",
  "mcp.tools.call",
  "web.fetch",
  "bili.publicJson",
  "video.publicSubtitles"
] as const;

export type AgentBridgeHostCommand = (typeof AGENT_BRIDGE_HOST_COMMANDS)[number];

export function isAgentBridgeHostCommand(value: unknown): value is AgentBridgeHostCommand {
  return typeof value === "string" && (AGENT_BRIDGE_HOST_COMMANDS as readonly string[]).includes(value);
}

export interface AgentBridgeWireHostRequest {
  type: "host-request";
  id: string;
  command: AgentBridgeHostCommand;
  options?: unknown;
}

export interface AgentBridgeWireHostCancel {
  type: "host-cancel";
  id: string;
}

export type AgentBridgeWireHostResponse =
  | { type: "host-response"; id: string; ok: true; result: unknown }
  | { type: "host-response"; id: string; ok: false; error: string; code?: string; aborted?: boolean };

export interface AgentBridgeHostCallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  requestId?: string;
}

export interface HostCapabilitiesResult {
  version: number;
  capabilities: string[];
  commands: AgentBridgeHostCommand[];
  mcpConfigPath: string;
}

export interface McpServerStdioInput {
  type?: "stdio";
  transport?: "stdio";
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  enabled?: boolean;
  disabled?: boolean;
}

export interface McpServerHttpInput {
  type?: "http" | "streamable-http" | "sse";
  transport?: "http" | "streamable-http" | "sse";
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  enabled?: boolean;
  disabled?: boolean;
}

export type McpServerConfigInput = McpServerStdioInput | McpServerHttpInput;

export interface RedactedMcpServerStdioConfig {
  name: string;
  transport: "stdio";
  enabled: boolean;
  command: string;
  args: string[];
  cwd?: string;
  env?: Record<string, string>;
  timeoutMs?: number;
  maskedEnvKeys: string[];
  maskedHeaderKeys: string[];
}

export interface RedactedMcpServerHttpConfig {
  name: string;
  transport: "http" | "sse";
  enabled: boolean;
  url: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maskedEnvKeys: string[];
  maskedHeaderKeys: string[];
}

export type RedactedMcpServerConfig = RedactedMcpServerStdioConfig | RedactedMcpServerHttpConfig;

export interface McpServerRuntimeStatus {
  name: string;
  transport: string;
  enabled: boolean;
  status: "connected" | "connecting" | "idle" | "disabled" | "disconnected" | "error";
  toolCount: number;
  serverInfo?: Record<string, unknown>;
  error?: string;
  lastCheckedAt?: number;
}

export interface McpConfigSnapshot {
  path: string;
  exists: boolean;
  secretMask: string;
  servers: RedactedMcpServerConfig[];
  mcpServers: Record<string, Record<string, unknown>>;
  statuses: McpServerRuntimeStatus[];
}

export interface McpConfigImportInput {
  rawJson?: string;
  mcpServers?: Record<string, McpServerConfigInput>;
  config?: Record<string, unknown>;
  mode?: "merge" | "replace";
}

export interface McpServerUpsertInput {
  name: string;
  config: McpServerConfigInput;
  previousName?: string;
}

export interface McpServerUpsertResult extends McpConfigSnapshot {
  server: RedactedMcpServerConfig;
}

export interface McpServerDeleteInput {
  name: string;
}

export interface McpServerDeleteResult extends McpConfigSnapshot {
  deleted: boolean;
  name: string;
}

export interface McpServerToggleInput {
  name: string;
  enabled: boolean;
}

export interface McpServerToggleResult extends McpConfigSnapshot {
  server: RedactedMcpServerConfig;
}

export interface McpServerHealthInput {
  name?: string;
  timeoutMs?: number;
}

export interface McpServerHealthEntry {
  name: string;
  transport: string;
  enabled: boolean;
  healthy: boolean;
  status: "connected" | "disabled" | "error";
  toolCount: number;
  latencyMs?: number;
  serverInfo?: Record<string, unknown>;
  error?: string;
}

export interface McpServerHealthResult {
  servers: McpServerHealthEntry[];
}

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
  title?: string;
}

export interface AggregatedMcpTool {
  serverName: string;
  namespace?: string;
  toolName: string;
  qualifiedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
}

export interface McpToolsListInput {
  serverNames?: string[];
  timeoutMs?: number;
}

export interface McpToolsListServerSummary {
  name: string;
  transport: string;
  status: "connected" | "error";
  toolCount: number;
  serverInfo?: Record<string, unknown>;
  error?: string;
}

export interface McpToolsListResult {
  tools: AggregatedMcpTool[];
  servers: McpToolsListServerSummary[];
}

export interface McpToolCallInput {
  serverName?: string;
  toolName?: string;
  qualifiedName?: string;
  arguments?: Record<string, unknown>;
  timeoutMs?: number;
}

export interface McpToolCallContentPart {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  [key: string]: unknown;
}

export interface McpToolCallResult {
  serverName: string;
  toolName: string;
  qualifiedName: string;
  content: McpToolCallContentPart[];
  structuredContent?: unknown;
  isError: boolean;
  durationMs: number;
}

export interface HostWebFetchInput {
  url: string;
  maxChars?: number;
  offset?: number;
  timeoutMs?: number;
}

export interface HostWebFetchResult {
  url: string;
  requestedUrl: string;
  status: number;
  contentType: string;
  title: string;
  text: string;
  totalChars: number;
  offset: number;
  returnedChars: number;
  truncated: boolean;
  nextOffset: number | null;
}

export interface HostPublicSubtitlesInput {
  url?: string;
  videoId?: string;
  bvid?: string;
  language?: string;
  timeoutMs?: number;
}

export interface HostPublicSubtitleTrackSummary {
  trackId: string;
  language: string;
  name: string;
  isAuto: boolean;
}

export interface HostPublicSubtitlesResult {
  site: SiteId;
  video: AgentBridgeVideo;
  pages: AgentBridgePage[];
  chapters: AgentBridgeChapter[];
  subtitle: AgentBridgeSubtitle;
  availableTracks: HostPublicSubtitleTrackSummary[];
  reason?: string;
}

export interface AgentBridgeHostCommandMap {
  "host.capabilities": { request: undefined; response: HostCapabilitiesResult };
  "mcp.config.get": { request: undefined; response: McpConfigSnapshot };
  "mcp.config.import": { request: McpConfigImportInput; response: McpConfigSnapshot };
  "mcp.server.upsert": { request: McpServerUpsertInput; response: McpServerUpsertResult };
  "mcp.server.delete": { request: McpServerDeleteInput; response: McpServerDeleteResult };
  "mcp.server.toggle": { request: McpServerToggleInput; response: McpServerToggleResult };
  "mcp.server.health": { request: McpServerHealthInput | undefined; response: McpServerHealthResult };
  "mcp.tools.list": { request: McpToolsListInput | undefined; response: McpToolsListResult };
  "mcp.tools.call": { request: McpToolCallInput; response: McpToolCallResult };
  "web.fetch": { request: HostWebFetchInput; response: HostWebFetchResult };
  "bili.publicJson": { request: { url: string; timeoutMs?: number; trackPath?: string }; response: unknown };
  "video.publicSubtitles": { request: HostPublicSubtitlesInput; response: HostPublicSubtitlesResult };
}

export type AgentBridgeHostRequestOf<C extends AgentBridgeHostCommand> = AgentBridgeHostCommandMap[C]["request"];
export type AgentBridgeHostResponseOf<C extends AgentBridgeHostCommand> = AgentBridgeHostCommandMap[C]["response"];
