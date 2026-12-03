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
import { requestDaemon } from "./client.mjs";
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
  executeBridgeTool,
  executeMcpToolCall,
  isPlainObject,
  MCP_TOOLS,
  McpParamError,
  resolveBridgeToolName,
  validateBridgeToolArgs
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

const CLI_USAGE = "用法：node biliscript.mjs <pair [--force] [--port <n>]|status [--wait] [--port <n>]|tabs [--port <n>]|mcp [--port <n>]>；collections [--source <watchlater|folders|folder|all>] [--folder <id|title|url>] [--keyword <text>] [--order <mtime|pubtime|view>] [--page <n>] [--page-size <n>] [--include-invalid] [--port <n>]；open [--video <ID/URL>|--bvid <ID/URL>|<ID/URL>] [--page <n>] [--time <sec|mm:ss>] [--background|--active <true|false>] [--port <n>]；fetch [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--from <sec> --to <sec>] [--out <dir>] [--port <n>]；subtitles [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--from <sec> --to <sec>] [--out <dir>] [--port <n>]；transcribe [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--from <sec> --to <sec>] [--force] [--out <dir>] [--port <n>]；comments [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--port <n>]；frame [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--times <t1,t2,...>|--time <t>] [--span <sec>] [--detail <low|high>] [--out <dir>] [--port <n>]";

const CLI_PARAM_FLAG_LABELS = {
  video: "--video/--bvid",
  tabId: "--tab",
  from: "--from",
  to: "--to",
  force: "--force",
  times: "--times",
  time: "--time",
  spanSeconds: "--span",
  detail: "--detail",
  source: "--source",
  folder: "--folder",
  keyword: "--keyword",
  order: "--order",
  page: "--page",
  pageSize: "--page-size",
  includeInvalid: "--include-invalid",
  active: "--active",
  wait: "--wait"
};

const CLI_PARAM_FLAG_PATTERN = new RegExp(
  `(?<![-\\w])(${Object.keys(CLI_PARAM_FLAG_LABELS).join("|")})\\b`,
  "g"
);

function formatCliParamError(message) {
  return String(message || "").replace(CLI_PARAM_FLAG_PATTERN, (key) => CLI_PARAM_FLAG_LABELS[key] || key);
}

function parsePortValue(value) {
  if (typeof value !== "string" || !/^\d+$/.test(value)) return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return port;
}

function consumePortFlag(args, index, currentPort) {
  if (currentPort !== undefined) {
    return { error: "--port 不能重复指定" };
  }
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    return { error: "--port 必须是 1 到 65535 之间的正整数" };
  }
  const port = parsePortValue(value);
  if (port === null) {
    return { error: "--port 必须是 1 到 65535 之间的正整数" };
  }
  return { port, nextIndex: index + 1 };
}

function parseCliNumber(value) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? Number(trimmed) : Number.NaN;
}

function readFlagValue(args, index) {
  const value = args[index + 1];
  if (!value || value.startsWith("--")) return null;
  return value;
}

function tokenizeCliCommand(command, args) {
  const rawArgs = {};
  let port;
  let out;

  if (command === "pair") {
    let force = false;
    for (let index = 1; index < args.length; index += 1) {
      const flag = args[index];
      if (flag === "--force") {
        if (force) return null;
        force = true;
      } else if (flag === "--port") {
        const parsedPort = consumePortFlag(args, index, port);
        if (parsedPort.error) return { error: parsedPort.error };
        port = parsedPort.port;
        index = parsedPort.nextIndex;
      } else {
        return null;
      }
    }
    if (force) rawArgs.force = true;
    return { rawArgs, port };
  }

  if (command === "tabs") {
    for (let index = 1; index < args.length; index += 1) {
      if (args[index] === "--port") {
        const parsedPort = consumePortFlag(args, index, port);
        if (parsedPort.error) return { error: parsedPort.error };
        port = parsedPort.port;
        index = parsedPort.nextIndex;
      } else {
        return null;
      }
    }
    return { rawArgs, port };
  }

  if (command === "status") {
    let wait = false;
    for (let index = 1; index < args.length; index += 1) {
      const flag = args[index];
      if (flag === "--wait") {
        if (wait) return null;
        wait = true;
        rawArgs.wait = true;
      } else if (flag === "--port") {
        const parsedPort = consumePortFlag(args, index, port);
        if (parsedPort.error) return { error: parsedPort.error };
        port = parsedPort.port;
        index = parsedPort.nextIndex;
      } else {
        return null;
      }
    }
    return { rawArgs, port };
  }

  if (command === "collections") {
    for (let index = 1; index < args.length; index += 1) {
      const flag = args[index];
      if (flag === "--include-invalid") {
        rawArgs.includeInvalid = true;
        continue;
      }
      if (flag === "--port") {
        const parsedPort = consumePortFlag(args, index, port);
        if (parsedPort.error) return { error: parsedPort.error };
        port = parsedPort.port;
        index = parsedPort.nextIndex;
        continue;
      }
      const value = readFlagValue(args, index);
      if (value === null) return null;
      index += 1;
      if (flag === "--source") rawArgs.source = value;
      else if (flag === "--folder") rawArgs.folder = value;
      else if (flag === "--keyword") rawArgs.keyword = value;
      else if (flag === "--order") rawArgs.order = value;
      else if (flag === "--page") rawArgs.page = parseCliNumber(value);
      else if (flag === "--page-size" || flag === "--pageSize") rawArgs.pageSize = parseCliNumber(value);
      else return null;
    }
    return { rawArgs, port };
  }

  if (command === "open") {
    let hasActiveFlag = false;
    for (let index = 1; index < args.length; index += 1) {
      const token = args[index];
      if (!token.startsWith("--")) {
        if (rawArgs.video !== undefined) {
          return { error: "open 只能指定一个目标视频" };
        }
        rawArgs.video = token;
        continue;
      }
      if (token === "--background") {
        if (hasActiveFlag) {
          return { error: "--background 与 --active 不能重复或同时指定" };
        }
        rawArgs.active = false;
        hasActiveFlag = true;
        continue;
      }
      if (token === "--port") {
        const parsedPort = consumePortFlag(args, index, port);
        if (parsedPort.error) return { error: parsedPort.error };
        port = parsedPort.port;
        index = parsedPort.nextIndex;
        continue;
      }
      const value = readFlagValue(args, index);
      if (value === null) return null;
      index += 1;
      if (token === "--video" || token === "--bvid") {
        if (rawArgs.video !== undefined) {
          return { error: "open 只能指定一个目标视频" };
        }
        rawArgs.video = value;
      } else if (token === "--page") {
        rawArgs.page = parseCliNumber(value);
      } else if (token === "--time") {
        rawArgs.time = value;
      } else if (token === "--active") {
        if (hasActiveFlag) {
          return { error: "--background 与 --active 不能重复或同时指定" };
        }
        if (value === "true") rawArgs.active = true;
        else if (value === "false") rawArgs.active = false;
        else return { error: "--active 必须是 true 或 false" };
        hasActiveFlag = true;
      } else {
        return null;
      }
    }
    return { rawArgs, port };
  }

  const hasSubtitles = command === "subtitles" || command === "fetch" || command === "transcribe";
  const timeValues = [];
  const timesValues = [];
  let hasTime = false;
  let hasTimes = false;
  let hasForce = false;

  for (let index = 1; index < args.length; index += 1) {
    const flag = args[index];
    if (command === "transcribe" && flag === "--force") {
      if (hasForce) return null;
      hasForce = true;
      rawArgs.force = true;
      continue;
    }
    if (flag === "--port") {
      const parsedPort = consumePortFlag(args, index, port);
      if (parsedPort.error) return { error: parsedPort.error };
      port = parsedPort.port;
      index = parsedPort.nextIndex;
      continue;
    }
    const value = readFlagValue(args, index);
    if (value === null) return null;
    index += 1;
    if (flag === "--tab") {
      rawArgs.tabId = parseCliNumber(value);
    } else if (flag === "--bvid" || flag === "--video") {
      rawArgs.video = value;
    } else if (hasSubtitles && (flag === "--from" || flag === "--to")) {
      rawArgs[flag.slice(2)] = parseCliNumber(value);
    } else if (command === "frame" && flag === "--time") {
      hasTime = true;
      timeValues.push(value);
    } else if (command === "frame" && flag === "--times") {
      hasTimes = true;
      timesValues.push(...value.split(","));
    } else if (command === "frame" && flag === "--span") {
      rawArgs.spanSeconds = parseCliNumber(value);
    } else if (command === "frame" && flag === "--detail") {
      rawArgs.detail = value;
    } else if ((command === "frame" || hasSubtitles) && flag === "--out") {
      out = value;
    } else {
      return null;
    }
  }

  if (command === "frame") {
    if (hasTimes && hasTime) {
      rawArgs.times = timesValues;
      rawArgs.time = timeValues[0];
    } else if (hasTimes) {
      rawArgs.times = timesValues;
    } else if (hasTime) {
      if (timeValues.length === 1) rawArgs.time = timeValues[0];
      else rawArgs.times = timeValues;
    }
  }

  return { rawArgs, port, out };
}

function parseCliCommand(args) {
  const command = args[0];
  const toolName = resolveBridgeToolName(command);
  if (command !== "pair" && !toolName) return null;

  const tokenized = tokenizeCliCommand(command, args);
  if (!tokenized) return null;
  if (tokenized.error) return { command, error: tokenized.error };

  const { rawArgs, port, out } = tokenized;
  if (command === "pair") {
    const options = rawArgs.force ? { force: true } : undefined;
    return {
      command,
      options,
      port,
      publicResult: {
        command,
        ...(options ? { options } : {}),
        ...(port !== undefined ? { port } : {})
      }
    };
  }

  let validated;
  try {
    validated = validateBridgeToolArgs(toolName, rawArgs, {
      maxFrames: MAX_CLI_FRAMES,
      surfaceLabel: "CLI"
    });
  } catch (error) {
    if (error instanceof McpParamError) {
      return { command, error: formatCliParamError(error.message) };
    }
    throw error;
  }

  let publicResult;
  if (command === "tabs") {
    publicResult = { command, ...(port !== undefined ? { port } : {}) };
  } else if (command === "status") {
    publicResult = {
      command,
      ...(validated.daemonOptions ? { options: validated.daemonOptions } : {}),
      ...(port !== undefined ? { port } : {})
    };
  } else if (command === "frame") {
    publicResult = {
      command,
      options: validated.daemonOptions || {},
      frameRequest: {
        target: validated.target,
        requestedTimes: validated.requestedTimes,
        spanSeconds: validated.spanSeconds,
        detail: validated.detail
      },
      ...(out ? { out } : {}),
      ...(port !== undefined ? { port } : {})
    };
  } else {
    publicResult = {
      command,
      options: validated.options,
      ...(out ? { out } : {}),
      ...(port !== undefined ? { port } : {})
    };
  }

  return {
    command,
    toolName,
    rawArgs,
    port,
    out,
    publicResult
  };
}

export function parseCliArgs(args) {
  const parsed = parseCliCommand(args);
  if (!parsed) return null;
  if (parsed.error) return { command: parsed.command, error: parsed.error };
  return parsed.publicResult;
}

function parseMcpArgs(args) {
  if (args[0] !== "mcp") return null;
  let port;
  for (let index = 1; index < args.length; index += 1) {
    if (args[index] === "--port") {
      const parsedPort = consumePortFlag(args, index, port);
      if (parsedPort.error) return { error: parsedPort.error };
      port = parsedPort.port;
      index = parsedPort.nextIndex;
    } else {
      return null;
    }
  }
  return { port: port ?? configuredPort() };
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
    if (!parsedMcp || parsedMcp.error) {
      console.error(JSON.stringify({ ok: false, error: parsedMcp?.error || "用法：node biliscript.mjs mcp [--port <n>]" }));
      process.exitCode = 1;
      return;
    }
    await startMcpServer({ port: parsedMcp.port });
    return;
  }
  const parsed = parseCliCommand(args);
  if (!parsed || parsed.error) {
    console.log(JSON.stringify({
      ok: false,
      ...(parsed?.command ? { command: parsed.command } : {}),
      error: parsed?.error || CLI_USAGE
    }));
    process.exitCode = 1;
    return;
  }
  const runOpts = parsed.port !== undefined ? { port: parsed.port } : undefined;
  const transport = (command, options) => runCommand(command, options, runOpts);
  try {
    const output = parsed.command === "pair"
      ? await transport("pair", parsed.options)
      : await executeBridgeTool(parsed.toolName, parsed.rawArgs, transport, {
          maxFrames: MAX_CLI_FRAMES,
          surfaceLabel: "CLI",
          subtitleDelivery: "spillover",
          frameDelivery: "files",
          out: parsed.out
        });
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
