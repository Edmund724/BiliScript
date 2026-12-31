declare module "*/agent-bridge/mcp-rpc.mjs" {
  import type { executeMcpToolCall } from "*/agent-bridge/tool-schema.mjs";

  export function createRemoteMcpHandler(options: {
    executeDaemon: Parameters<typeof executeMcpToolCall>[2];
    allowPrivate?: boolean;
    allowTranscribe?: boolean;
  }): (text: string) => ReturnType<typeof handleMcpJsonRpc>;
}
