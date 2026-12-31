declare module "*/agent-bridge/constants.mjs" {
  export const BRIDGE_VERSION: string;
  export const BRIDGE_PROTOCOL_VERSION: number;
}

declare module "*/agent-bridge/auth.mjs" {
  export function ensureToken(port: number): string;
}

declare module "*/agent-bridge/ws.mjs" {
  import type { IncomingMessage } from "node:http";
  import type { Socket } from "node:net";
  import type { BridgeWebSocketPeer } from "*/agent-bridge/cli-entry.mjs";
  export { connectWebSocket } from "*/agent-bridge/cli-entry.mjs";

  export function selectRole(
    request: IncomingMessage, socket: Socket, token: string
  ): { role: "cli" | "extension"; protocol: string } | null;
  export const WebSocketPeer: {
    new(socket: Socket, options?: { masked?: boolean; initialData?: Uint8Array }): BridgeWebSocketPeer;
  };
}

declare module "*/agent-bridge/client.mjs" {
  interface VersionOptions {
    expectedVersion?: string;
    expectedProtocolVersion?: number;
  }
  interface DaemonCompatibility {
    compatible: boolean;
    outdated: boolean;
    reason: string;
    daemonVersion: string | null;
    daemonProtocol: number | null;
    daemonPid: number | null;
  }
  export function parseBridgeVersion(raw: unknown): {
    major: number; minor: number; patch: number; raw: string;
  } | null;
  export function compareBridgeVersions(left: unknown, right: unknown): -1 | 0 | 1 | null;
  export function checkDaemonVersionCompatibility(status: unknown, options?: VersionOptions): DaemonCompatibility;
  export function probeDaemonHealth(port: number, timeoutMs?: number, signal?: AbortSignal): Promise<
    | { kind: "health"; body: Record<string, unknown> }
    | { kind: "conflict"; statusCode: number }
    | { kind: "legacy" | "none" | "unknown" | "aborted" }
  >;
  export function ensureCompatibleDaemon(options?: VersionOptions & {
    port?: number;
    probeTimeoutMs?: number;
    graceMs?: number;
    signal?: AbortSignal;
  }): Promise<
    | { action: "compatible"; compat: DaemonCompatibility; status?: Record<string, unknown> }
    | { action: "spawn" }
    | { action: "spawn"; replaced: true; previousCompat: DaemonCompatibility; stopResult: { stopped: true; method: string } }
  >;
  export function createAdaptiveBridgeClient(options?: {
    port?: number;
    graceMs?: number;
    shutdownGraceMs?: number;
    frameTimeoutMs?: number;
    resolveAgentToken?: () => string;
    onHandshakeFailure?: (failure: { reason: string; at: number }) => void;
  }): {
    start(): Promise<"embedded" | "external" | "closed">;
    execute(command: string, options?: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
    getDiagnostics(): { port: number; mode: "idle" | "embedded" | "external" | "closed" };
    close(): Promise<void>;
  };
}

declare module "*/agent-bridge/doctor.mjs" {
  import type { createMcpHub } from "*/agent-bridge/mcp-hub.mjs";
  import type { probeDaemonHealth } from "*/agent-bridge/client.mjs";
  type CheckStatus = "ok" | "warn" | "error" | "skip";
  interface DoctorReport {
    ok: boolean;
    command: "doctor";
    port: number;
    bridgeVersion: string;
    protocolVersion: number;
    hasWarnings: boolean;
    summary: Record<CheckStatus, number>;
    checks: Array<{
      id: string;
      group: string;
      label: string;
      status: CheckStatus;
      summary: string;
      repairHint?: string;
      details?: unknown;
    }>;
  }
  export function runDoctor(options?: {
    port?: number;
    mcpHttp?: boolean;
    mcpHttpPort?: number;
    agentTokenPath?: string;
    mcpConfigPath?: string;
    mcpHub?: Pick<ReturnType<typeof createMcpHub>, "checkHealth" | "closeAll">;
    fetchImpl?: typeof fetch;
    killGraceMs?: number;
    healthTimeoutMs?: number;
    statusTimeoutMs?: number;
    mcpTimeoutMs?: number;
    expectedVersion?: string;
    expectedProtocolVersion?: number;
    probeHealth?: typeof probeDaemonHealth;
    requestStatus?: (port: number, timeoutMs: number, signal?: AbortSignal) => Promise<Record<string, unknown>>;
    extraSecrets?: string[];
    signal?: AbortSignal;
  }): Promise<DoctorReport>;
  export function formatDoctorReport(report: DoctorReport, extraSecrets?: string[]): string;
}

declare module "*/agent-bridge/setup-configs.mjs" {
  type ToolEntry = import("../../apps/extension/src/ui/agent-bridge-install-dialog.js").AgentBridgeToolSetupEntry;
  type Platform = import("../../apps/extension/src/ui/agent-bridge-install-dialog.js").HostPlatform;
  export const AI_TOOL_IDS: readonly ToolEntry["id"][];
  export function buildToolSetupConfigs(options?: { port?: number; platform?: Platform }): {
    ok: true;
    command: "setup";
    port: number;
    platform: Platform;
    packageName: "biliscript";
    installScriptCommand: string;
    doctorCommand: string;
    tools: ToolEntry[];
  };
  export function formatToolSetupText(
    result: ReturnType<typeof buildToolSetupConfigs>, options?: { toolId?: ToolEntry["id"] }
  ): string;
}

declare module "*/agent-bridge/mcp-hub.mjs" {
  export { createMcpHub } from "*/agent-bridge/cli-entry.mjs";
}

declare module "*/agent-bridge/mcp-rpc.mjs" {
  import type { executeMcpToolCall } from "*/agent-bridge/tool-schema.mjs";
  export function handleMcpJsonRpc(
    message: unknown,
    executeDaemon: Parameters<typeof executeMcpToolCall>[2]
  ): Promise<{
    jsonrpc: "2.0";
    id: unknown;
    result?: unknown;
    error?: { code: number; message: string; data?: unknown };
  } | null>;
}

declare module "*/agent-bridge/formatting.mjs" {
  export {
    applySubtitleSpillover, formatMcpSubtitlePayload, isSubtitleContinuationRequest, prepareCliSubtitlePayload
  } from "*/agent-bridge/cli-entry.mjs";
}

declare module "*/agent-bridge/tool-schema.mjs" {
  export { buildDshToolSpecs, executeBridgeTool, executeMcpToolCall, MCP_TOOLS } from "*/agent-bridge/cli-entry.mjs";
  export class McpParamError extends Error {
    constructor(message: string);
    code: -32602;
    error_code: "INVALID_URL";
    retryable: false;
  }
}
