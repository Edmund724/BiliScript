declare module "*/agent-bridge/mcp-http-config.mjs" {
  export function prepareHttpConfig(options: { publicUrl?: string; rotateSecret?: boolean }): {
    file: string;
    data: {
      client_id: string;
      client_secret: string;
      signing_secret: string;
      approval_code: string;
      static_bearer: string;
      public_url?: string;
    };
    changed: boolean;
  };
}

declare module "*/agent-bridge/mcp-http.mjs" {
  import type { Server } from "node:http";
  import type { executeMcpToolCall } from "*/agent-bridge/tool-schema.mjs";
  export function startMcpHttpServer(options: {
    port: number;
    file: string;
    publicUrl?: string;
    trustProxy?: boolean;
    allowPrivate?: boolean;
    allowTranscribe?: boolean;
    allowStaticBearer?: boolean;
    bindInstance?: string;
    bindMid?: number;
    redirectUris?: string[];
    executeDaemon: Parameters<typeof executeMcpToolCall>[2];
  }): Promise<Server>;
}

declare module "node:fs" {
  export function lstatSync(path: string): { mode: number };
}
