import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  agentTokenPath,
  computeAgentClientProof,
  computeAgentServerAck,
  computePairingClientProof,
  computePairingServerProof,
  configuredPort,
  createPairingKeyPair,
  decryptPairedAgentToken,
  derivePairingKeys,
  encryptPairedAgentToken,
  ensureAgentToken,
  ensureToken,
  formatPairingCode,
  normalizePairingCode
} from "./auth.mjs";
import { executeFrameRequest, requestDaemon } from "./client.mjs";
import {
  DEFAULT_FRAME_TIMEOUT_MS,
  FRAME_DEDUPE_TOLERANCE_SECONDS,
  MAX_CLI_FRAMES,
  MAX_FRAME_SPAN_SECONDS,
  MAX_MCP_FRAMES,
  MCP_SUBTITLE_BUCKET_SECONDS,
  MCP_SUBTITLE_INLINE_MAX_BYTES,
  MCP_SUBTITLE_PREVIEW_MAX_BYTES,
  MCP_SUBTITLE_PREVIEW_SECONDS,
  MCP_SUBTITLE_RANGE_MAX_BYTES,
  SUBTITLE_INLINE_MAX_BYTES,
  SUPPORTED_MCP_PROTOCOL_VERSIONS
} from "./constants.mjs";
import { createDaemon, startDaemon } from "./daemon.mjs";
import {
  DEFAULT_WEB_FETCH_MAX_CHARS,
  DEFAULT_WEB_FETCH_TIMEOUT_MS,
  extractReadableHtml,
  fetchExternalWebPage,
  fetchPublicVideoSubtitles,
  isBlockedHostname,
  isBlockedIpAddress,
  MAX_WEB_FETCH_CHARS,
  validateAndResolvePublicUrl
} from "./host-fetch.mjs";
import {
  ALLOWED_HOST_COMMANDS,
  createHostCommandRouter,
  HOST_BRIDGE_CAPABILITIES,
  HOST_BRIDGE_PROTOCOL_VERSION
} from "./host-router.mjs";
import { createHttpMcpClient } from "./mcp-client-http.mjs";
import { createStdioMcpClient } from "./mcp-client-stdio.mjs";
import {
  createMcpConfigStore,
  MCP_SECRET_MASK,
  mcpServersConfigPath
} from "./mcp-config.mjs";
import {
  buildQualifiedMcpToolName,
  createMcpHub,
  normalizeToolAnnotations
} from "./mcp-hub.mjs";
import {
  applySubtitleSpillover,
  expandFrameTargets,
  formatBridgeCommentsPayload,
  formatBridgeProvenancePayload,
  formatMcpFrameContent,
  formatMcpSubtitlePayload,
  formatSubtitleClock,
  formatUntrustedCommunityContext,
  normalizeBridgeFrameProvenance,
  normalizeBridgeProvenance,
  parseTimestampSeconds,
  writeFrameFiles
} from "./formatting.mjs";
import {
  buildDshToolSpecs,
  executeMcpToolCall,
  isPlainObject,
  MCP_TOOLS,
  McpParamError
} from "./tool-schema.mjs";
import { connectWebSocket } from "./ws.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);

export {
  SUBTITLE_INLINE_MAX_BYTES,
  MCP_SUBTITLE_INLINE_MAX_BYTES,
  MCP_SUBTITLE_RANGE_MAX_BYTES,
  MCP_SUBTITLE_PREVIEW_SECONDS,
  MCP_SUBTITLE_PREVIEW_MAX_BYTES,
  MCP_SUBTITLE_BUCKET_SECONDS,
  MAX_MCP_FRAMES,
  MAX_CLI_FRAMES,
  MAX_FRAME_SPAN_SECONDS,
  FRAME_DEDUPE_TOLERANCE_SECONDS,
  DEFAULT_FRAME_TIMEOUT_MS,
  agentTokenPath,
  computeAgentClientProof,
  computeAgentServerAck,
  computePairingClientProof,
  computePairingServerProof,
  createPairingKeyPair,
  decryptPairedAgentToken,
  derivePairingKeys,
  encryptPairedAgentToken,
  ensureAgentToken,
  formatPairingCode,
  normalizePairingCode,
  connectWebSocket,
  requestDaemon,
  createDaemon,
  startDaemon,
  createHostCommandRouter,
  createMcpConfigStore,
  createMcpHub,
  createStdioMcpClient,
  createHttpMcpClient,
  buildQualifiedMcpToolName,
  normalizeToolAnnotations,
  mcpServersConfigPath,
  MCP_SECRET_MASK,
  ALLOWED_HOST_COMMANDS,
  HOST_BRIDGE_CAPABILITIES,
  HOST_BRIDGE_PROTOCOL_VERSION,
  DEFAULT_WEB_FETCH_TIMEOUT_MS,
  DEFAULT_WEB_FETCH_MAX_CHARS,
  MAX_WEB_FETCH_CHARS,
  isBlockedIpAddress,
  isBlockedHostname,
  validateAndResolvePublicUrl,
  extractReadableHtml,
  fetchExternalWebPage,
  fetchPublicVideoSubtitles,
  writeFrameFiles,
  formatSubtitleClock,
  parseTimestampSeconds,
  expandFrameTargets,
  formatBridgeCommentsPayload,
  formatBridgeProvenancePayload,
  formatUntrustedCommunityContext,
  normalizeBridgeFrameProvenance,
  normalizeBridgeProvenance,
  formatMcpSubtitlePayload,
  formatMcpFrameContent,
  MCP_TOOLS,
  buildDshToolSpecs,
  executeMcpToolCall,
  applySubtitleSpillover
};

function commandTimeout(command, options, { initialProbe = false } = {}) {
  if (command === "pair" || (command === "status" && !options?.wait)) return initialProbe ? 1000 : 8000;
  return 0;
}

async function waitForDaemon(command, port, options) {
  let lastError;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      return await requestDaemon(command, { port, options, timeoutMs: commandTimeout(command, options) });
    } catch (error) {
      if (error.remote) throw error;
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw lastError || new Error("本地 Bridge 启动失败");
}

async function runCommand(command, options, { port = configuredPort() } = {}) {
  ensureToken(port);
  try {
    return await requestDaemon(command, {
      port,
      options,
      timeoutMs: commandTimeout(command, options, { initialProbe: true })
    });
  } catch (error) {
    if (error.remote) throw error;
    const child = spawn(process.execPath, [SCRIPT_PATH, "--daemon"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, BILISCRIPT_BRIDGE_PORT: String(port) }
    });
    child.unref();
    return waitForDaemon(command, port, options);
  }
}

export function startMcpServer({
  input = process.stdin,
  output = process.stdout,
  port = configuredPort(),
  executeDaemon = (command, options) => runCommand(command, options, { port })
} = {}) {
  const writeMessage = (payload) => {
    if (output.destroyed || output.writableEnded) return;
    output.write(`${JSON.stringify(payload)}\n`);
  };

  const handleRequest = async (message) => {
    const hasId = Object.prototype.hasOwnProperty.call(message, "id") && message.id !== undefined;
    if (message.jsonrpc !== "2.0" || typeof message.method !== "string" || !message.method) {
      if (hasId) {
        writeMessage({ jsonrpc: "2.0", id: message.id, error: { code: -32600, message: "Invalid Request" } });
      } else {
        writeMessage({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
      }
      return;
    }

    if (!hasId) {
      return;
    }

    const { id, method, params } = message;
    try {
      if (method === "initialize") {
        if (params !== undefined && !isPlainObject(params)) {
          throw new McpParamError("initialize 参数必须是对象");
        }
        const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : "";
        const protocolVersion = SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : SUPPORTED_MCP_PROTOCOL_VERSIONS[0];
        writeMessage({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion,
            capabilities: { tools: {} },
            serverInfo: { name: "biliscript", version: "1.0.0" },
            instructions: "使用 BiliScript 读取本机浏览器已连接扩展中的 B 站与 YouTube 视频元信息、章节、字幕、热评和视频画面。建议顺序：1) 未知目标时先调用 biliscript_tabs；2) 用 biliscript_fetch 一次性获取元信息、章节、热评与字幕（超 24 KiB 自动返回目录与开头 180 秒预览，再按需调用 biliscript_subtitles(from, to) 分段精读，单区间超 48 KiB 按 nextFrom 续读；若无可用字幕且需按需调用扩展 ASR 模型转写，调用 biliscript_transcribe；仅需补拉热评时调用 biliscript_comments）；3) 需核验画面时调用 biliscript_frame，默认 spanSeconds=0 每点截 1 帧，单次最多 6 帧。"
          }
        });
        return;
      }

      if (method === "ping") {
        writeMessage({ jsonrpc: "2.0", id, result: {} });
        return;
      }

      if (method === "tools/list") {
        writeMessage({ jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } });
        return;
      }

      if (method === "tools/call") {
        if (!isPlainObject(params) || typeof params.name !== "string" || !params.name) {
          throw new McpParamError("tools/call 必须提供字符串类型的 name");
        }
        const result = await executeMcpToolCall(params.name, params.arguments, executeDaemon);
        writeMessage({ jsonrpc: "2.0", id, result });
        return;
      }

      writeMessage({
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` }
      });
    } catch (error) {
      const code = error instanceof McpParamError ? error.code : -32603;
      writeMessage({
        jsonrpc: "2.0",
        id,
        error: { code, message: String(error?.message || "Internal error") }
      });
    }
  };

  return new Promise((resolve) => {
    let buffer = "";
    let inputEnded = false;
    let resolved = false;
    const inFlight = new Set();

    const maybeFinish = () => {
      if (!resolved && inputEnded && inFlight.size === 0) {
        resolved = true;
        resolve();
      }
    };

    const dispatchLine = (rawLine) => {
      const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
      if (!line.trim()) return;
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        writeMessage({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
        return;
      }
      if (!isPlainObject(parsed)) {
        writeMessage({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
        return;
      }
      const task = handleRequest(parsed).finally(() => {
        inFlight.delete(task);
        maybeFinish();
      });
      inFlight.add(task);
    };

    const onData = (chunk) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      while (true) {
        const newlineIndex = buffer.indexOf("\n");
        if (newlineIndex < 0) break;
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        dispatchLine(line);
      }
    };

    const onEnd = () => {
      if (buffer.trim()) {
        const remaining = buffer;
        buffer = "";
        dispatchLine(remaining);
      }
      inputEnded = true;
      maybeFinish();
    };

    if (typeof input.setEncoding === "function") input.setEncoding("utf8");
    input.on("data", onData);
    input.once("end", onEnd);
    input.once("close", onEnd);
  });
}

function parsePortValue(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

export function parseCliArgs(args) {
  const command = args[0];
  if (!["pair", "status", "tabs", "fetch", "subtitles", "transcribe", "comments", "frame", "collections", "open"].includes(command)) return null;
  if (command === "pair") {
    let force = false;
    let port;
    for (let index = 1; index < args.length; index += 1) {
      const flag = args[index];
      if (flag === "--force") {
        if (force) return null;
        force = true;
      } else if (flag === "--port") {
        const value = args[index + 1];
        if (!value || value.startsWith("--") || port !== undefined) {
          return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
        }
        const parsedPort = parsePortValue(value);
        if (parsedPort === null) {
          return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
        }
        port = parsedPort;
        index += 1;
      } else {
        return null;
      }
    }
    return {
      command,
      ...(force ? { options: { force: true } } : {}),
      ...(port !== undefined ? { port } : {})
    };
  }
  if (command === "tabs") {
    if (args.length === 1) return { command };
    if (args.length === 3 && args[1] === "--port") {
      const port = parsePortValue(args[2]);
      if (port === null) return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
      return { command, port };
    }
    return null;
  }
  if (command === "status") {
    let wait = false;
    let port;
    for (let index = 1; index < args.length; index += 1) {
      const flag = args[index];
      if (flag === "--wait") {
        if (wait) return null;
        wait = true;
      } else if (flag === "--port") {
        const value = args[index + 1];
        if (!value || value.startsWith("--") || port !== undefined) {
          return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
        }
        const parsedPort = parsePortValue(value);
        if (parsedPort === null) {
          return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
        }
        port = parsedPort;
        index += 1;
      } else {
        return null;
      }
    }
    return {
      command,
      ...(wait ? { options: { wait: true } } : {}),
      ...(port !== undefined ? { port } : {})
    };
  }
  if (command === "collections") {
    const options = {};
    let port;
    for (let index = 1; index < args.length; index += 1) {
      const flag = args[index];
      if (flag === "--include-invalid") {
        options.includeInvalid = true;
        continue;
      }
      const value = args[index + 1];
      if (!value || value.startsWith("--")) {
        if (flag === "--port") {
          return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
        }
        return null;
      }
      index += 1;
      if (flag === "--port") {
        if (port !== undefined) return { command, error: "--port 不能重复指定" };
        const parsedPort = parsePortValue(value);
        if (parsedPort === null) return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
        port = parsedPort;
      } else if (flag === "--source") {
        if (!["watchlater", "folders", "folder", "all"].includes(value)) {
          return { command, error: '--source 必须是 watchlater、folders、folder 或 all' };
        }
        options.source = value;
      } else if (flag === "--folder") {
        options.folder = value;
      } else if (flag === "--keyword") {
        options.keyword = value;
      } else if (flag === "--order") {
        if (!["mtime", "pubtime", "view"].includes(value)) {
          return { command, error: '--order 必须是 mtime、pubtime 或 view' };
        }
        options.order = value;
      } else if (flag === "--page") {
        const page = Number(value);
        if (!Number.isInteger(page) || page < 1) return { command, error: "--page 必须是大于等于 1 的整数" };
        options.page = page;
      } else if (flag === "--page-size" || flag === "--pageSize") {
        const pageSize = Number(value);
        if (!Number.isInteger(pageSize) || pageSize < 1) return { command, error: "--page-size 必须是正整数" };
        options.pageSize = Math.min(50, pageSize);
      } else {
        return null;
      }
    }
    return {
      command,
      options,
      ...(port !== undefined ? { port } : {})
    };
  }
  if (command === "open") {
    const options = {};
    let port;
    let hasActiveFlag = false;
    for (let index = 1; index < args.length; index += 1) {
      const token = args[index];
      if (!token.startsWith("--")) {
        if (options.video !== undefined) {
          return { command, error: "open 只能指定一个目标视频" };
        }
        options.video = token;
        continue;
      }
      if (token === "--background") {
        if (hasActiveFlag) {
          return { command, error: "--background 与 --active 不能重复或同时指定" };
        }
        options.active = false;
        hasActiveFlag = true;
        continue;
      }
      const value = args[index + 1];
      if (!value || value.startsWith("--")) {
        if (token === "--port") {
          return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
        }
        return null;
      }
      index += 1;
      if (token === "--port") {
        if (port !== undefined) return { command, error: "--port 不能重复指定" };
        const parsedPort = parsePortValue(value);
        if (parsedPort === null) return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
        port = parsedPort;
      } else if (token === "--video" || token === "--bvid") {
        if (options.video !== undefined) {
          return { command, error: "open 只能指定一个目标视频" };
        }
        options.video = value;
      } else if (token === "--page") {
        const page = Number(value);
        if (!Number.isInteger(page) || page < 1) {
          return { command, error: "--page 必须是大于等于 1 的整数" };
        }
        options.page = page;
      } else if (token === "--time") {
        const parsedTime = parseTimestampSeconds(value);
        if (parsedTime === null) {
          return { command, error: "--time 必须是非负秒数或 mm:ss / hh:mm:ss 格式" };
        }
        options.time = parsedTime;
      } else if (token === "--active") {
        if (hasActiveFlag) {
          return { command, error: "--background 与 --active 不能重复或同时指定" };
        }
        if (value === "true") {
          options.active = true;
        } else if (value === "false") {
          options.active = false;
        } else {
          return { command, error: "--active 必须是 true 或 false" };
        }
        hasActiveFlag = true;
      } else {
        return null;
      }
    }
    if (typeof options.video !== "string" || !options.video.trim()) {
      return { command, error: "open 命令必须指定目标视频（--video <ID/URL>、--bvid <ID/URL> 或位置参数）" };
    }
    options.video = options.video.trim();
    return {
      command,
      options,
      ...(port !== undefined ? { port } : {})
    };
  }
  const options = {};
  const target = {};
  const requestedTimes = [];
  let hasTime = false;
  let hasTimes = false;
  let spanSeconds = 0;
  let hasSpan = false;
  let detail = "low";
  let hasDetail = false;
  let out;
  let port;
  const hasSubtitles = command === "subtitles" || command === "fetch" || command === "transcribe";
  let hasForce = false;
  for (let index = 1; index < args.length; index += 1) {
    const flag = args[index];
    if (command === "transcribe" && flag === "--force") {
      if (hasForce) return null;
      hasForce = true;
      options.force = true;
      continue;
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      if (flag === "--port") {
        return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
      }
      return null;
    }
    index += 1;
    if (flag === "--port") {
      if (port !== undefined) {
        return { command, error: "--port 不能重复指定" };
      }
      const parsedPort = parsePortValue(value);
      if (parsedPort === null) {
        return { command, error: "--port 必须是 1 到 65535 之间的正整数" };
      }
      port = parsedPort;
    } else if (flag === "--tab") {
      options.tabId = Number(value);
      if (!Number.isInteger(options.tabId) || options.tabId <= 0) return null;
      target.tabId = options.tabId;
    } else if (flag === "--bvid" || flag === "--video") {
      options.bvid = value;
      target.bvid = value;
    } else if (hasSubtitles && (flag === "--from" || flag === "--to")) {
      const number = Number(value);
      if (!Number.isFinite(number) || number < 0) return null;
      options[flag.slice(2)] = number;
    } else if (command === "frame" && flag === "--time") {
      const parsedTime = parseTimestampSeconds(value);
      if (parsedTime === null) {
        return { command, error: `--time 参数无效：${value}（支持非负秒数或 mm:ss / hh:mm:ss）` };
      }
      hasTime = true;
      requestedTimes.push(parsedTime);
    } else if (command === "frame" && flag === "--times") {
      const parts = value.split(",");
      for (const part of parts) {
        const parsedTime = parseTimestampSeconds(part);
        if (parsedTime === null) {
          return { command, error: `--times 参数无效：${value}（请使用逗号分隔的非负秒数或 mm:ss / hh:mm:ss）` };
        }
        requestedTimes.push(parsedTime);
      }
      hasTimes = true;
    } else if (command === "frame" && flag === "--span") {
      const trimmedSpan = value.trim();
      const parsedSpan = trimmedSpan ? Number(trimmedSpan) : Number.NaN;
      if (!Number.isFinite(parsedSpan) || parsedSpan < 0 || parsedSpan > MAX_FRAME_SPAN_SECONDS) {
        return { command, error: `--span 必须是 0 到 ${MAX_FRAME_SPAN_SECONDS} 之间的有限数字` };
      }
      spanSeconds = parsedSpan;
      hasSpan = true;
    } else if (command === "frame" && flag === "--detail") {
      if (value !== "low" && value !== "high") {
        return { command, error: `--detail 必须是 low 或 high（收到：${value}）` };
      }
      detail = value;
      hasDetail = true;
    } else if ((command === "frame" || hasSubtitles) && flag === "--out") {
      out = value;
    } else {
      return null;
    }
  }
  if (options.bvid !== undefined && options.tabId !== undefined) {
    return { command, error: "--tab 与 --bvid/--video 不能同时传入" };
  }
  if (options.from !== undefined && options.to !== undefined && options.to < options.from) return null;
  if (command === "frame") {
    if (hasTimes && hasTime) {
      return { command, error: "--times 与 --time 不能同时传入" };
    }
    if (hasSpan && requestedTimes.length === 0) {
      return { command, error: "指定 --span 时必须同时提供 --times 或 --time" };
    }
    if (requestedTimes.length > 0) {
      const expanded = expandFrameTargets(requestedTimes, { spanSeconds });
      if (expanded.length > MAX_CLI_FRAMES) {
        return {
          command,
          error: `单次 CLI 截帧上限为 ${MAX_CLI_FRAMES} 帧，当前参数展开去重后为 ${expanded.length} 帧，请减少时间点或减小 --span`
        };
      }
      options.times = requestedTimes;
      options.targetTime = requestedTimes[0];
      options.spanSeconds = spanSeconds;
    }
    if (hasDetail) {
      options.detail = detail;
    }
    return {
      command,
      options,
      frameRequest: {
        target,
        requestedTimes: requestedTimes.length > 0 ? requestedTimes : undefined,
        spanSeconds,
        detail
      },
      ...(out ? { out } : {}),
      ...(port !== undefined ? { port } : {})
    };
  }
  return { command, options, ...(out ? { out } : {}), ...(port !== undefined ? { port } : {}) };
}

function parseMcpArgs(args) {
  if (args[0] !== "mcp") return null;
  if (args.length === 1) return { port: configuredPort() };
  if (args.length === 3 && args[1] === "--port") {
    const port = parsePortValue(args[2]);
    if (port === null) return null;
    return { port };
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--daemon") {
    try {
      const handle = await createDaemon({ exitOnIdle: true });
      const shutdown = () => {
        void handle.close().finally(() => process.exit(0));
        setTimeout(() => process.exit(0), 2500).unref();
      };
      process.once("SIGTERM", shutdown);
      process.once("SIGINT", shutdown);
    } catch (error) {
      if (error.code !== "EADDRINUSE") {
        console.error(JSON.stringify({ ok: false, error: error.message }));
        process.exitCode = 1;
      }
    }
    return;
  }
  if (args[0] === "mcp") {
    let parsedMcp;
    try {
      parsedMcp = parseMcpArgs(args);
    } catch (error) {
      console.error(JSON.stringify({ ok: false, error: error.message }));
      process.exitCode = 1;
      return;
    }
    if (!parsedMcp) {
      console.error(JSON.stringify({ ok: false, error: "用法：node biliscript.mjs mcp [--port <n>]" }));
      process.exitCode = 1;
      return;
    }
    await startMcpServer({ port: parsedMcp.port });
    return;
  }
  const parsed = parseCliArgs(args);
  if (!parsed || parsed.error) {
    console.log(JSON.stringify({
      ok: false,
      ...(parsed?.command ? { command: parsed.command } : {}),
      error: parsed?.error || "用法：node biliscript.mjs <pair [--force] [--port <n>]|status [--wait] [--port <n>]|tabs [--port <n>]|mcp [--port <n>]>；open [--video <ID/URL>|--bvid <ID/URL>|<ID/URL>] [--page <n>] [--time <sec|mm:ss>] [--background|--active <true|false>] [--port <n>]；fetch [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--from <sec> --to <sec>] [--out <dir>] [--port <n>]；subtitles [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--from <sec> --to <sec>] [--out <dir>] [--port <n>]；comments [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--port <n>]；frame [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--times <t1,t2,...>|--time <t>] [--span <sec>] [--detail <low|high>] [--out <dir>] [--port <n>]"
    }));
    process.exitCode = 1;
    return;
  }
  const runOpts = parsed.port !== undefined ? { port: parsed.port } : undefined;
  try {
    let output;
    if (parsed.command === "frame") {
      const result = await executeFrameRequest(
        (command, options) => runCommand(command, options, runOpts),
        {
          target: parsed.frameRequest.target,
          daemonOptions: parsed.options,
          requestedTimes: parsed.frameRequest.requestedTimes,
          spanSeconds: parsed.frameRequest.spanSeconds,
          maxFrames: MAX_CLI_FRAMES
        }
      );
      try {
        output = writeFrameFiles(result, parsed.out, {
          requestedTimes: parsed.frameRequest.requestedTimes,
          spanSeconds: parsed.frameRequest.spanSeconds,
          maxFrames: MAX_CLI_FRAMES,
          detail: parsed.frameRequest.detail
        });
      } catch (error) {
        error.remote = true;
        throw error;
      }
    } else {
      const result = await runCommand(parsed.command, parsed.options, runOpts);
      output = result;
      if (
        parsed.command === "fetch" ||
        parsed.command === "subtitles" ||
        parsed.command === "transcribe" ||
        parsed.command === "comments"
      ) {
        output = formatBridgeProvenancePayload(output, { command: parsed.command });
      }
      if (parsed.command === "subtitles" || parsed.command === "fetch" || parsed.command === "transcribe") {
        try {
          output = applySubtitleSpillover(output, parsed.out);
        } catch (error) {
          error.remote = true;
          throw error;
        }
      }
      if (parsed.command === "fetch" || parsed.command === "comments") {
        output = formatBridgeCommentsPayload(output);
      }
    }
    console.log(JSON.stringify(output));
  } catch (error) {
    console.log(JSON.stringify({
      ok: false,
      command: parsed.command,
      bridgeOnline: error.remote === true,
      ...(error.remote === true && error.extensionOnline !== false ? {} : { extensionOnline: false }),
      error: error.message
    }));
    process.exitCode = 1;
  }
}

const invokedAsScript = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedAsScript) void main();
