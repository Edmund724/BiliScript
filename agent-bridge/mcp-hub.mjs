import { createHash } from "node:crypto";
import { redactSecretText } from "./auth.mjs";
import { createHttpMcpClient } from "./mcp-client-http.mjs";
import { createStdioMcpClient } from "./mcp-client-stdio.mjs";
import {
  createMcpConfigStore,
  extractRawSecretsFromServers
} from "./mcp-config.mjs";

const DEFAULT_SERVER_IDLE_MS = 3 * 60 * 1000;
const DEFAULT_CALL_TIMEOUT_MS = 60000;
const MAX_CALL_TIMEOUT_MS = 300000;

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function hashConfigEntry(entry) {
  return createHash("sha256").update(JSON.stringify(entry)).digest("hex");
}

function sanitizeIdentifierToken(raw) {
  const token = String(raw || "")
    .replace(/[^A-Za-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return token || "item";
}

export function buildQualifiedMcpToolName(serverName, toolName, usedNames = new Set()) {
  const safeServer = sanitizeIdentifierToken(serverName);
  const safeTool = sanitizeIdentifierToken(toolName);
  const base = `mcp__${safeServer}__${safeTool}`;
  if (!usedNames.has(base)) {
    usedNames.add(base);
    return base;
  }
  const digest = createHash("sha256").update(`${serverName}\0${toolName}`).digest("hex").slice(0, 6);
  let candidate = `${base}_${digest}`;
  let suffix = 2;
  while (usedNames.has(candidate)) {
    candidate = `${base}_${digest}_${suffix}`;
    suffix += 1;
  }
  usedNames.add(candidate);
  return candidate;
}

export function normalizeToolAnnotations(raw) {
  const source = isPlainObject(raw) ? raw : {};
  const annotations = {
    readOnlyHint: source.readOnlyHint === true
  };
  if (typeof source.destructiveHint === "boolean") {
    annotations.destructiveHint = source.destructiveHint;
  }
  if (typeof source.idempotentHint === "boolean") {
    annotations.idempotentHint = source.idempotentHint;
  }
  if (typeof source.openWorldHint === "boolean") {
    annotations.openWorldHint = source.openWorldHint;
  }
  if (typeof source.title === "string" && source.title.trim()) {
    annotations.title = source.title.trim();
  }
  return annotations;
}

function normalizeInputSchema(raw) {
  if (isPlainObject(raw)) {
    return raw;
  }
  return { type: "object", properties: {} };
}

function clampTimeoutMs(raw, fallback = DEFAULT_CALL_TIMEOUT_MS) {
  if (raw === undefined || raw === null) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 500) return fallback;
  return Math.min(MAX_CALL_TIMEOUT_MS, Math.floor(value));
}

export function createMcpHub({
  configPath,
  fetchImpl = globalThis.fetch,
  killGraceMs,
  serverIdleMs = DEFAULT_SERVER_IDLE_MS
} = {}) {
  const store = createMcpConfigStore({ configPath });
  const runtimes = new Map();
  let qualifiedIndex = new Map();
  let activeCalls = 0;

  const sanitizeErrorMessage = (error, rawServers) => {
    const message = String(error?.message || error || "外部 MCP 调用失败");
    const secrets = extractRawSecretsFromServers(rawServers);
    return secrets.length > 0 ? redactSecretText(message, secrets) : message;
  };

  const clearIdleTimer = (runtime) => {
    if (runtime.idleTimer) {
      clearTimeout(runtime.idleTimer);
      runtime.idleTimer = null;
    }
  };

  const touchRuntime = (name, runtime) => {
    runtime.lastUsedAt = Date.now();
    clearIdleTimer(runtime);
    if (!Number.isFinite(serverIdleMs) || serverIdleMs <= 0) return;
    runtime.idleTimer = setTimeout(() => {
      if (runtime.inFlight > 0) return;
      void disconnectServer(name);
    }, serverIdleMs);
    runtime.idleTimer.unref?.();
  };

  const disconnectServer = async (name) => {
    const runtime = runtimes.get(name);
    if (!runtime) return;
    runtimes.delete(name);
    clearIdleTimer(runtime);
    try {
      await runtime.client.close();
    } catch {
    }
  };

  const reconcileRuntimes = async (rawServers, changedNames = []) => {
    const toClose = new Set(changedNames);
    for (const [name, runtime] of runtimes) {
      const nextEntry = rawServers[name];
      if (!nextEntry || nextEntry.enabled === false) {
        toClose.add(name);
      } else if (hashConfigEntry(nextEntry) !== runtime.configHash) {
        toClose.add(name);
      }
    }
    await Promise.all(Array.from(toClose, (name) => disconnectServer(name)));
  };

  const ensureClient = async (name, entry, { timeoutMs, signal } = {}) => {
    const configHash = hashConfigEntry(entry);
    let runtime = runtimes.get(name);
    if (runtime && runtime.configHash !== configHash) {
      await disconnectServer(name);
      runtime = null;
    }
    if (!runtime) {
      const client = entry.transport === "stdio"
        ? createStdioMcpClient(entry, {
            ...(killGraceMs !== undefined ? { killGraceMs } : {}),
            onClose: () => {
              const current = runtimes.get(name);
              if (current?.client === client) {
                clearIdleTimer(current);
                current.status = "disconnected";
                runtimes.delete(name);
              }
            }
          })
        : createHttpMcpClient(entry, {
            fetchImpl,
            onClose: () => {
              const current = runtimes.get(name);
              if (current?.client === client) {
                clearIdleTimer(current);
                current.status = "disconnected";
                runtimes.delete(name);
              }
            }
          });
      runtime = {
        client,
        configHash,
        status: "connecting",
        serverInfo: null,
        toolCount: 0,
        lastError: null,
        lastCheckedAt: null,
        lastUsedAt: Date.now(),
        inFlight: 0,
        idleTimer: null
      };
      runtimes.set(name, runtime);
    }
    const info = await runtime.client.connect({ timeoutMs, signal });
    runtime.status = "connected";
    runtime.serverInfo = info?.serverInfo ?? runtime.client.getServerInfo?.() ?? null;
    runtime.lastError = null;
    touchRuntime(name, runtime);
    return runtime;
  };

  const buildRuntimeSummary = (name, entry) => {
    if (entry.enabled === false) {
      return {
        name,
        transport: entry.transport,
        enabled: false,
        status: "disabled",
        toolCount: 0
      };
    }
    const runtime = runtimes.get(name);
    if (!runtime) {
      return {
        name,
        transport: entry.transport,
        enabled: true,
        status: "idle",
        toolCount: 0
      };
    }
    return {
      name,
      transport: runtime.client.transport || entry.transport,
      enabled: true,
      status: runtime.client.isConnected() ? "connected" : runtime.status,
      toolCount: runtime.toolCount,
      ...(runtime.serverInfo ? { serverInfo: runtime.serverInfo } : {}),
      ...(runtime.lastError ? { error: runtime.lastError } : {}),
      ...(runtime.lastCheckedAt ? { lastCheckedAt: runtime.lastCheckedAt } : {})
    };
  };

  const getConfig = () => {
    const raw = store.loadRaw();
    const snapshot = store.getRedactedConfig();
    return {
      ...snapshot,
      statuses: Object.entries(raw.servers).map(([name, entry]) => buildRuntimeSummary(name, entry))
    };
  };

  const importConfig = async (options = {}) => {
    const payload = options.rawJson !== undefined
      ? options.rawJson
      : options.mcpServers !== undefined
        ? { mcpServers: options.mcpServers }
        : options.config;
    const mode = options.mode === "replace" ? "replace" : "merge";
    const result = store.importConfig(payload, { mode });
    await reconcileRuntimes(result.rawServers, result.changedNames);
    return {
      ...result.snapshot,
      statuses: Object.entries(result.rawServers).map(([name, entry]) => buildRuntimeSummary(name, entry))
    };
  };

  const upsertServer = async (options = {}) => {
    const result = store.upsertServer(options);
    await reconcileRuntimes(result.rawServers, result.changedNames);
    return {
      server: result.server,
      ...result.snapshot,
      statuses: Object.entries(result.rawServers).map(([name, entry]) => buildRuntimeSummary(name, entry))
    };
  };

  const deleteServer = async (options = {}) => {
    const result = store.deleteServer(options.name);
    await disconnectServer(result.name);
    return {
      deleted: result.deleted,
      name: result.name,
      ...result.snapshot,
      statuses: Object.entries(result.rawServers).map(([name, entry]) => buildRuntimeSummary(name, entry))
    };
  };

  const toggleServer = async (options = {}) => {
    const result = store.toggleServer(options.name, options.enabled);
    if (!options.enabled) {
      await disconnectServer(result.server.name);
    }
    return {
      server: result.server,
      ...result.snapshot,
      statuses: Object.entries(result.rawServers).map(([name, entry]) => buildRuntimeSummary(name, entry))
    };
  };

  const checkHealth = async (options = {}, { signal } = {}) => {
    const { servers: rawServers } = store.loadRaw();
    const targetName = typeof options.name === "string" && options.name.trim() ? options.name.trim() : "";
    const names = targetName ? [targetName] : Object.keys(rawServers);
    if (targetName && !Object.prototype.hasOwnProperty.call(rawServers, targetName)) {
      throw new Error(`未找到 MCP 服务: ${targetName}`);
    }
    const timeoutMs = clampTimeoutMs(options.timeoutMs, 15000);
    const results = await Promise.all(
      names.map(async (name) => {
        const entry = rawServers[name];
        if (entry.enabled === false) {
          await disconnectServer(name);
          return {
            name,
            transport: entry.transport,
            enabled: false,
            healthy: false,
            status: "disabled",
            toolCount: 0
          };
        }
        const startedAt = Date.now();
        activeCalls += 1;
        try {
          const runtime = await ensureClient(name, entry, { timeoutMs, signal });
          runtime.inFlight += 1;
          try {
            await runtime.client.ping({ timeoutMs, signal });
            const tools = await runtime.client.listTools({ timeoutMs, signal });
            runtime.toolCount = tools.length;
            runtime.lastCheckedAt = Date.now();
            runtime.lastError = null;
            touchRuntime(name, runtime);
            return {
              name,
              transport: runtime.client.transport || entry.transport,
              enabled: true,
              healthy: true,
              status: "connected",
              toolCount: tools.length,
              latencyMs: Date.now() - startedAt,
              ...(runtime.serverInfo ? { serverInfo: runtime.serverInfo } : {})
            };
          } finally {
            runtime.inFlight = Math.max(0, runtime.inFlight - 1);
          }
        } catch (error) {
          const safeError = sanitizeErrorMessage(error, rawServers);
          const existing = runtimes.get(name);
          if (existing) {
            existing.status = "error";
            existing.lastError = safeError;
            existing.lastCheckedAt = Date.now();
          }
          return {
            name,
            transport: entry.transport,
            enabled: true,
            healthy: false,
            status: "error",
            toolCount: 0,
            latencyMs: Date.now() - startedAt,
            error: safeError
          };
        } finally {
          activeCalls = Math.max(0, activeCalls - 1);
        }
      })
    );
    return { servers: results };
  };

  const listTools = async (options = {}, { signal } = {}) => {
    const { servers: rawServers } = store.loadRaw();
    await reconcileRuntimes(rawServers);
    const filterServers = Array.isArray(options.serverNames) && options.serverNames.length > 0
      ? new Set(options.serverNames.map((item) => String(item).trim()).filter(Boolean))
      : null;
    const timeoutMs = clampTimeoutMs(options.timeoutMs, 15000);
    const enabledEntries = Object.entries(rawServers).filter(
      ([name, entry]) => entry.enabled !== false && (!filterServers || filterServers.has(name))
    );

    const perServerResults = await Promise.all(
      enabledEntries.map(async ([name, entry]) => {
        activeCalls += 1;
        try {
          const runtime = await ensureClient(name, entry, { timeoutMs, signal });
          runtime.inFlight += 1;
          try {
            const tools = await runtime.client.listTools({ timeoutMs, signal });
            runtime.toolCount = tools.length;
            runtime.lastCheckedAt = Date.now();
            runtime.lastError = null;
            touchRuntime(name, runtime);
            return {
              name,
              transport: runtime.client.transport || entry.transport,
              status: "connected",
              tools,
              ...(runtime.serverInfo ? { serverInfo: runtime.serverInfo } : {})
            };
          } finally {
            runtime.inFlight = Math.max(0, runtime.inFlight - 1);
          }
        } catch (error) {
          const safeError = sanitizeErrorMessage(error, rawServers);
          const existing = runtimes.get(name);
          if (existing) {
            existing.status = "error";
            existing.lastError = safeError;
            existing.lastCheckedAt = Date.now();
          }
          return {
            name,
            transport: entry.transport,
            status: "error",
            tools: [],
            error: safeError
          };
        } finally {
          activeCalls = Math.max(0, activeCalls - 1);
        }
      })
    );

    const usedNames = new Set();
    const aggregated = [];
    const nextIndex = new Map();
    const serverStatuses = [];

    for (const entry of perServerResults) {
      serverStatuses.push({
        name: entry.name,
        transport: entry.transport,
        status: entry.status,
        toolCount: entry.tools.length,
        ...(entry.serverInfo ? { serverInfo: entry.serverInfo } : {}),
        ...(entry.error ? { error: entry.error } : {})
      });
      for (const rawTool of entry.tools) {
        if (!isPlainObject(rawTool) || typeof rawTool.name !== "string" || !rawTool.name.trim()) {
          continue;
        }
        const toolName = rawTool.name.trim();
        const qualifiedName = buildQualifiedMcpToolName(entry.name, toolName, usedNames);
        const normalized = {
          serverName: entry.name,
          toolName,
          qualifiedName,
          description: typeof rawTool.description === "string" ? rawTool.description : "",
          inputSchema: normalizeInputSchema(rawTool.inputSchema),
          annotations: normalizeToolAnnotations(rawTool.annotations)
        };
        aggregated.push(normalized);
        nextIndex.set(qualifiedName, { serverName: entry.name, toolName });
      }
    }

    if (!filterServers) {
      qualifiedIndex = nextIndex;
    } else {
      for (const [key, value] of nextIndex) {
        qualifiedIndex.set(key, value);
      }
    }

    return {
      tools: aggregated,
      servers: serverStatuses
    };
  };

  const callTool = async (options = {}, { signal } = {}) => {
    const { servers: rawServers } = store.loadRaw();
    let serverName = typeof options.serverName === "string" ? options.serverName.trim() : "";
    let toolName = typeof options.toolName === "string" ? options.toolName.trim() : "";
    const qualifiedName = typeof options.qualifiedName === "string" ? options.qualifiedName.trim() : "";

    if ((!serverName || !toolName) && qualifiedName) {
      let resolved = qualifiedIndex.get(qualifiedName);
      if (!resolved) {
        await listTools({}, { signal });
        resolved = qualifiedIndex.get(qualifiedName);
      }
      if (resolved) {
        serverName = resolved.serverName;
        toolName = resolved.toolName;
      }
    }

    if (!serverName || !toolName) {
      throw new Error("请提供有效的 serverName 与 toolName（或已发现的 qualifiedName）");
    }

    const entry = rawServers[serverName];
    if (!entry) {
      throw new Error(`未找到 MCP 服务: ${serverName}`);
    }
    if (entry.enabled === false) {
      throw new Error(`MCP 服务 ${serverName} 当前已停用`);
    }

    const timeoutMs = clampTimeoutMs(options.timeoutMs, entry.timeoutMs ?? DEFAULT_CALL_TIMEOUT_MS);
    const args = isPlainObject(options.arguments) ? options.arguments : {};
    const startedAt = Date.now();

    activeCalls += 1;
    let runtime = null;
    try {
      runtime = await ensureClient(serverName, entry, { timeoutMs, signal });
      runtime.inFlight += 1;
      const result = await runtime.client.callTool(toolName, args, { timeoutMs, signal });
      touchRuntime(serverName, runtime);
      const content = Array.isArray(result?.content) ? result.content : [];
      return {
        serverName,
        toolName,
        qualifiedName: qualifiedName || buildQualifiedMcpToolName(serverName, toolName, new Set()),
        content,
        ...(result && Object.prototype.hasOwnProperty.call(result, "structuredContent")
          ? { structuredContent: result.structuredContent }
          : {}),
        isError: result?.isError === true,
        durationMs: Date.now() - startedAt
      };
    } catch (error) {
      if (error?.aborted) {
        throw error;
      }
      throw new Error(sanitizeErrorMessage(error, rawServers));
    } finally {
      if (runtime) {
        runtime.inFlight = Math.max(0, runtime.inFlight - 1);
      }
      activeCalls = Math.max(0, activeCalls - 1);
    }
  };

  const closeAll = async () => {
    const names = Array.from(runtimes.keys());
    await Promise.all(names.map((name) => disconnectServer(name)));
    qualifiedIndex.clear();
  };

  return {
    getPath: store.getPath,
    getConfig,
    importConfig,
    upsertServer,
    deleteServer,
    toggleServer,
    checkHealth,
    listTools,
    callTool,
    closeAll,
    getActiveCallCount: () => activeCalls,
    getActiveServerNames: () => Array.from(runtimes.keys()),
    getServerPid: (name) => runtimes.get(name)?.client.getPid?.() ?? null
  };
}
