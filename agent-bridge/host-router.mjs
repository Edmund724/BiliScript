import { fetchBridgeBiliJson, fetchExternalWebPage, fetchPublicVideoSubtitles } from "./host-fetch.mjs";
import { createMcpHub } from "./mcp-hub.mjs";

export const HOST_BRIDGE_PROTOCOL_VERSION = 1;

export const ALLOWED_HOST_COMMANDS = [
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
];

export const HOST_BRIDGE_CAPABILITIES = [
  "host-rpc-v1",
  "mcp-hub",
  "web-fetch",
  "bili-public-json",
  "public-subtitles"
];

export function createHostCommandRouter({
  mcpConfigPath,
  mcpHub,
  fetchImpl,
  dnsLookup,
  rawRequest,
  killGraceMs,
  serverIdleMs
} = {}) {
  const hub = mcpHub || createMcpHub({
    configPath: mcpConfigPath,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(killGraceMs !== undefined ? { killGraceMs } : {}),
    ...(serverIdleMs !== undefined ? { serverIdleMs } : {})
  });
  const inFlight = new Map();

  const requestKey = (ownerKey, requestId) => `${ownerKey}:${requestId}`;

  const execute = async (command, options = {}, {
    ownerKey = "local", requestId = "", signal: externalSignal, danmakuLimit
  } = {}) => {
    const cmd = String(command || "").trim();
    if (!ALLOWED_HOST_COMMANDS.includes(cmd)) {
      const error = new Error(`不支持的宿主机桥接命令: ${cmd}`);
      error.code = "UNSUPPORTED_HOST_COMMAND";
      throw error;
    }

    const controller = new AbortController();
    const onExternalAbort = () => {
      controller.abort(externalSignal.reason);
    };
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener("abort", onExternalAbort, { once: true });
      }
    }

    const key = requestId ? requestKey(ownerKey, requestId) : "";
    if (key) {
      inFlight.set(key, { ownerKey, controller });
    }

    const execContext = { signal: controller.signal };
    const fetchDeps = {
      signal: controller.signal,
      ...(dnsLookup ? { dnsLookup } : {}),
      ...(rawRequest ? { rawRequest } : {})
    };

    try {
      switch (cmd) {
        case "host.capabilities":
          return {
            version: HOST_BRIDGE_PROTOCOL_VERSION,
            capabilities: HOST_BRIDGE_CAPABILITIES.slice(),
            commands: ALLOWED_HOST_COMMANDS.slice(),
            mcpConfigPath: hub.getPath()
          };
        case "mcp.config.get":
          return hub.getConfig();
        case "mcp.config.import":
          return await hub.importConfig(options || {});
        case "mcp.server.upsert":
          return await hub.upsertServer(options || {});
        case "mcp.server.delete":
          return await hub.deleteServer(options || {});
        case "mcp.server.toggle":
          return await hub.toggleServer(options || {});
        case "mcp.server.health":
          return await hub.checkHealth(options || {}, execContext);
        case "mcp.tools.list":
          return await hub.listTools(options || {}, execContext);
        case "mcp.tools.call":
          return await hub.callTool(options || {}, execContext);
        case "web.fetch":
          return await fetchExternalWebPage(options || {}, fetchDeps);
        case "bili.publicJson":
          return await fetchBridgeBiliJson(options || {}, fetchDeps);
        case "video.publicSubtitles":
          return await fetchPublicVideoSubtitles(options || {}, { ...fetchDeps, danmakuLimit });
        default:
          throw new Error(`不支持的宿主机桥接命令: ${cmd}`);
      }
    } finally {
      if (key) {
        inFlight.delete(key);
      }
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    }
  };

  const cancel = (ownerKey, requestId) => {
    const entry = inFlight.get(requestKey(ownerKey, requestId));
    if (!entry) return false;
    entry.controller.abort(new Error("请求已取消"));
    return true;
  };

  const cancelOwner = (ownerKey) => {
    for (const [key, entry] of inFlight) {
      if (entry.ownerKey !== ownerKey) continue;
      inFlight.delete(key);
      entry.controller.abort(new Error("扩展连接已断开，宿主机请求已取消"));
    }
  };

  const close = async () => {
    for (const [key, entry] of inFlight) {
      inFlight.delete(key);
      entry.controller.abort(new Error("本地 Bridge 已关闭"));
    }
    await hub.closeAll();
  };

  return {
    hub,
    execute,
    cancel,
    cancelOwner,
    close,
    getActiveCount: () => inFlight.size + hub.getActiveCallCount()
  };
}
