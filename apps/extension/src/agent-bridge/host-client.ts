import type {
  AgentBridgeHostCallOptions,
  AgentBridgeHostCommand,
  AgentBridgeHostRequestOf,
  AgentBridgeHostResponseOf,
  HostCapabilitiesResult,
  HostPublicSubtitlesInput,
  HostPublicSubtitlesResult,
  HostWebFetchInput,
  HostWebFetchResult,
  McpConfigImportInput,
  McpConfigSnapshot,
  McpServerDeleteResult,
  McpServerHealthInput,
  McpServerHealthResult,
  McpServerToggleResult,
  McpServerUpsertInput,
  McpServerUpsertResult,
  McpToolCallInput,
  McpToolCallResult,
  McpToolsListInput,
  McpToolsListResult
} from "./host-protocol.js";

export interface AgentBridgeHostInvoker {
  invokeHost<C extends AgentBridgeHostCommand>(
    command: C,
    options?: AgentBridgeHostRequestOf<C>,
    callOptions?: AgentBridgeHostCallOptions
  ): Promise<AgentBridgeHostResponseOf<C>>;
}

export interface AgentBridgeHostClient {
  getCapabilities(callOptions?: AgentBridgeHostCallOptions): Promise<HostCapabilitiesResult>;
  getMcpConfig(callOptions?: AgentBridgeHostCallOptions): Promise<McpConfigSnapshot>;
  importMcpConfig(input: McpConfigImportInput, callOptions?: AgentBridgeHostCallOptions): Promise<McpConfigSnapshot>;
  upsertMcpServer(input: McpServerUpsertInput, callOptions?: AgentBridgeHostCallOptions): Promise<McpServerUpsertResult>;
  deleteMcpServer(name: string, callOptions?: AgentBridgeHostCallOptions): Promise<McpServerDeleteResult>;
  toggleMcpServer(name: string, enabled: boolean, callOptions?: AgentBridgeHostCallOptions): Promise<McpServerToggleResult>;
  checkMcpHealth(input?: McpServerHealthInput, callOptions?: AgentBridgeHostCallOptions): Promise<McpServerHealthResult>;
  listMcpTools(input?: McpToolsListInput, callOptions?: AgentBridgeHostCallOptions): Promise<McpToolsListResult>;
  callMcpTool(input: McpToolCallInput, callOptions?: AgentBridgeHostCallOptions): Promise<McpToolCallResult>;
  fetchExternalWebPage(input: HostWebFetchInput, callOptions?: AgentBridgeHostCallOptions): Promise<HostWebFetchResult>;
  fetchPublicVideoSubtitles(
    input: HostPublicSubtitlesInput,
    callOptions?: AgentBridgeHostCallOptions
  ): Promise<HostPublicSubtitlesResult>;
}

export function createAgentBridgeHostClient(invoker: AgentBridgeHostInvoker): AgentBridgeHostClient {
  return {
    getCapabilities: (callOptions) => invoker.invokeHost("host.capabilities", undefined, callOptions),
    getMcpConfig: (callOptions) => invoker.invokeHost("mcp.config.get", undefined, callOptions),
    importMcpConfig: (input, callOptions) => invoker.invokeHost("mcp.config.import", input, callOptions),
    upsertMcpServer: (input, callOptions) => invoker.invokeHost("mcp.server.upsert", input, callOptions),
    deleteMcpServer: (name, callOptions) => invoker.invokeHost("mcp.server.delete", { name }, callOptions),
    toggleMcpServer: (name, enabled, callOptions) =>
      invoker.invokeHost("mcp.server.toggle", { name, enabled }, callOptions),
    checkMcpHealth: (input, callOptions) => invoker.invokeHost("mcp.server.health", input, callOptions),
    listMcpTools: (input, callOptions) => invoker.invokeHost("mcp.tools.list", input, callOptions),
    callMcpTool: (input, callOptions) => invoker.invokeHost("mcp.tools.call", input, callOptions),
    fetchExternalWebPage: (input, callOptions) => invoker.invokeHost("web.fetch", input, callOptions),
    fetchPublicVideoSubtitles: (input, callOptions) =>
      invoker.invokeHost("video.publicSubtitles", input, callOptions)
  };
}

let runtimeRequestCounter = 0;

function nextRuntimeRequestId(): string {
  runtimeRequestCounter += 1;
  return `host-rpc-${Date.now()}-${runtimeRequestCounter}`;
}

export type RuntimeMessageSender = (message: unknown) => Promise<unknown>;

function isRuntimeHostResponse(
  value: unknown
): value is { ok: true; result: unknown } | { ok: false; error?: string; code?: string; aborted?: boolean } {
  return typeof value === "object" && value !== null && "ok" in value && typeof (value as Record<string, unknown>).ok === "boolean";
}

export function createRuntimeAgentBridgeInvoker(
  sendMessage: RuntimeMessageSender = (message) => chrome.runtime.sendMessage(message)
): AgentBridgeHostInvoker {
  return {
    async invokeHost<C extends AgentBridgeHostCommand>(
      command: C,
      options?: AgentBridgeHostRequestOf<C>,
      callOptions?: AgentBridgeHostCallOptions
    ): Promise<AgentBridgeHostResponseOf<C>> {
      const signal = callOptions?.signal;
      if (signal?.aborted) {
        const reason = signal.reason;
        throw reason instanceof Error ? reason : new Error("请求已取消");
      }
      const requestId = callOptions?.requestId || nextRuntimeRequestId();
      const onAbort = () => {
        void sendMessage({ type: "agent-bridge-host-cancel", requestId }).catch(() => {});
      };
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        const raw = await sendMessage({
          type: "agent-bridge-host-request",
          command,
          ...(options !== undefined ? { options } : {}),
          ...(callOptions?.timeoutMs !== undefined ? { timeoutMs: callOptions.timeoutMs } : {}),
          requestId
        });
        if (!isRuntimeHostResponse(raw)) {
          throw new Error("宿主机桥接响应格式无效");
        }
        if (!raw.ok) {
          const error = new Error(raw.error || "宿主机桥接调用失败") as Error & { code?: string; aborted?: boolean };
          if (raw.code) error.code = raw.code;
          if (raw.aborted) error.aborted = true;
          throw error;
        }
        return raw.result as AgentBridgeHostResponseOf<C>;
      } finally {
        if (signal) {
          signal.removeEventListener("abort", onAbort);
        }
      }
    }
  };
}

export function createRuntimeAgentBridgeHostClient(sendMessage?: RuntimeMessageSender): AgentBridgeHostClient {
  return createAgentBridgeHostClient(createRuntimeAgentBridgeInvoker(sendMessage));
}
