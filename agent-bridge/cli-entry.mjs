import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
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
import {
  canRetryDaemonConnection,
  checkDaemonVersionCompatibility,
  compareBridgeVersions,
  createPortConflictError,
  ensureCompatibleDaemon,
  isPortConflictError,
  parseBridgeVersion,
  requestDaemon,
  restartOutdatedDaemon,
  waitForPortReleased
} from "./client.mjs";
import {
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_VERSION,
  DEFAULT_MCP_HTTP_PORT,
  DEFAULT_PORT,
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
  SUBTITLE_INLINE_MAX_BYTES
} from "./constants.mjs";
import { formatDoctorReport, runDoctor } from "./doctor.mjs";
import { AI_TOOL_IDS, buildToolSetupConfigs, formatToolSetupText } from "./setup-configs.mjs";
import { createDaemon, startDaemon } from "./daemon.mjs";
import {
  BRIDGE_ERROR_CODES,
  buildBridgeErrorEnvelope,
  classifyBridgeError
} from "./error-envelope.mjs";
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
  applyUntrustedContentMarker,
  compactBridgePayload,
  expandFrameTargets,
  formatBridgeCommentsPayload,
  formatBridgeProvenancePayload,
  formatMcpFrameContent,
  formatMcpSubtitlePayload,
  formatSubtitleClock,
  formatUntrustedCommunityContext,
  isCollectionsContinuationRequest,
  isSubtitleContinuationRequest,
  isUntrustedContentCommand,
  normalizeBridgeFrameProvenance,
  normalizeBridgeProvenance,
  parseTimestampSeconds,
  prepareCliSubtitlePayload,
  projectBridgeCollectionsEnvelope,
  projectBridgeSubtitleEnvelope,
  UNTRUSTED_CONTENT_COMMANDS,
  writeFrameFiles
} from "./formatting.mjs";
import {
  buildDshToolSpecs,
  executeBridgeTool,
  executeMcpToolCall,
  MCP_TOOLS,
  McpParamError,
  resolveBridgeToolName,
  validateBridgeToolArgs
} from "./tool-schema.mjs";
import { handleMcpJsonRpcText, MCP_SERVER_INSTRUCTIONS } from "./mcp-rpc.mjs";
import { startMcpHttpServer } from "./mcp-http.mjs";
import { prepareHttpConfig, publicOrigin } from "./mcp-http-config.mjs";
import { validRedirectUri } from "./oauth.mjs";
import { isInstanceId } from "./remote-binding.mjs";
import { connectWebSocket } from "./ws.mjs";

const SCRIPT_PATH = fileURLToPath(import.meta.url);

export {
  BRIDGE_VERSION,
  BRIDGE_PROTOCOL_VERSION,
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
  parseBridgeVersion,
  compareBridgeVersions,
  checkDaemonVersionCompatibility,
  ensureCompatibleDaemon,
  restartOutdatedDaemon,
  waitForPortReleased,
  isPortConflictError,
  createPortConflictError,
  runDoctor,
  formatDoctorReport,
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
  prepareCliSubtitlePayload,
  formatMcpFrameContent,
  compactBridgePayload,
  isSubtitleContinuationRequest,
  isCollectionsContinuationRequest,
  projectBridgeSubtitleEnvelope,
  projectBridgeCollectionsEnvelope,
  UNTRUSTED_CONTENT_COMMANDS,
  isUntrustedContentCommand,
  applyUntrustedContentMarker,
  MCP_TOOLS,
  buildDshToolSpecs,
  executeBridgeTool,
  executeMcpToolCall,
  MCP_SERVER_INSTRUCTIONS,
  applySubtitleSpillover,
  BRIDGE_ERROR_CODES,
  classifyBridgeError,
  buildBridgeErrorEnvelope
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
      if (!canRetryDaemonConnection(error)) throw error;
      if (isPortConflictError(error)) throw createPortConflictError(port, error.message);
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  throw lastError || new Error("本地 Bridge 启动失败");
}

function spawnDaemonProcess(port) {
  const child = spawn(process.execPath, [SCRIPT_PATH, "--daemon"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, BILISCRIPT_BRIDGE_PORT: String(port) }
  });
  child.unref();
}

async function runCommand(command, options, { port = configuredPort() } = {}) {
  ensureToken(port);
  const ensured = await ensureCompatibleDaemon({
    port,
    probeTimeoutMs: commandTimeout("status", undefined, { initialProbe: true })
  });
  if (ensured.action === "compatible") {
    if (command === "status" && !options?.wait && ensured.status) {
      return ensured.status;
    }
    try {
      return await requestDaemon(command, {
        port,
        options,
        timeoutMs: commandTimeout(command, options)
      });
    } catch (error) {
      if (!canRetryDaemonConnection(error)) throw error;
      if (isPortConflictError(error)) throw createPortConflictError(port, error.message);
    }
  }
  spawnDaemonProcess(port);
  return waitForDaemon(command, port, options);
}

export async function startMcpServer({
  input = process.stdin,
  output = process.stdout,
  port = configuredPort(),
  executeDaemon = (command, options) => runCommand(command, options, { port })
} = {}) {
  const writeMessage = (payload) => {
    if (payload === null || output.destroyed || output.writableEnded) return;
    output.write(`${JSON.stringify(payload)}\n`);
  };

  const inFlight = new Set();
  const lines = createInterface({ input, terminal: false, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    const task = handleMcpJsonRpcText(line, executeDaemon)
      .then(writeMessage)
      .finally(() => inFlight.delete(task));
    inFlight.add(task);
  });
  await new Promise((resolve, reject) => {
    lines.once("close", resolve);
    lines.once("error", reject);
    input.once("close", () => lines.close());
  });
  await Promise.all(inFlight);
}

const DOCTOR_USAGE = "用法：node biliscript.mjs doctor [--json] [--port <n>] [--mcp-http [--mcp-http-port <n>]]";
const CLI_USAGE = "用法：node biliscript.mjs <version|--version|setup [--tool <id>] [--port <n>] [--json]|doctor [--json] [--port <n>] [--mcp-http [--mcp-http-port <n>]]|pair [--force] [--port <n>]|status [--wait] [--port <n>]|tabs [--port <n>]|mcp [--port <n>]|mcp-http [--port <n>] [--public-url <https://host>]>；parts | search-parts --keyword <text> [--title-keyword <text>] [--video <BV/URL>|--mid <uid> --list-id <id>] [--scope <video|season|series>] [--page <n>] [--port <n>]；collections [--source <watchlater|folders|folder|all>] [--folder <id|title|url>] [--keyword <text>] [--order <mtime|pubtime|view>] [--page <n>] [--page-size <n>] [--include-invalid] [--port <n>]；open [--video <ID/URL>|--bvid <ID/URL>|<ID/URL>] [--page <n>] [--time <sec|mm:ss>] [--background|--active <true|false>] [--port <n>]；fetch [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--index|--segment <n>|--from <sec> --to <sec>] [--out <dir>] [--port <n>]；subtitles [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--index|--segment <n>|--from <sec> --to <sec>] [--out <dir>] [--port <n>]；transcribe [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--from <sec> --to <sec>] [--force] [--background|--wait-seconds <sec>] [--out <dir>] [--port <n>]；task-status --task-id <id> [--index|--segment <n>|--from <sec> --to <sec>] [--out <dir>] [--port <n>]；comments [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--port <n>]；frame [--tab <id>|--bvid <ID/URL>|--video <ID/URL>] [--times <t1,t2,...>|--time <t>] [--span <sec>] [--detail <low|high>] [--out <dir>] [--port <n>]";

const CLI_PARAM_FLAG_LABELS = {
  video: "--video/--bvid",
  tabId: "--tab",
  from: "--from",
  to: "--to",
  segment: "--segment",
  force: "--force",
  background: "--background",
  wait_seconds: "--wait-seconds",
  taskId: "--task-id",
  times: "--times",
  time: "--time",
  spanSeconds: "--span",
  detail: "--detail",
  source: "--source",
  folder: "--folder",
  keyword: "--keyword",
  titleKeyword: "--title-keyword",
  scope: "--scope",
  mid: "--mid",
  listId: "--list-id",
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

const targetFlags = ["tab", "bvid", "video"];
const partFlags = ["bvid", "video", "scope", "mid", "list-id", "page"];
const subtitleFlags = [...targetFlags, "from", "to", "index", "segment", "out"];
const transcribeFlags = [...targetFlags, "from", "to", "out", "force", "background", "wait-seconds"];
const commandFlags = {
  doctor: ["json", "mcp-http", "mcp-http-port"],
  setup: ["tool", "json"],
  pair: ["force"],
  tabs: [],
  mcp: [],
  "mcp-http": ["public-url", "trust-proxy", "rotate-secret", "allow-static-bearer", "allow-redirect-uri",
    "allow-transcribe", "allow-private", "bind-instance", "bind-mid", "list-instances"],
  status: ["wait"],
  parts: partFlags,
  "search-parts": [...partFlags, "keyword", "title-keyword"],
  collections: ["include-invalid", "source", "folder", "keyword", "order", "page", "page-size", "pageSize"],
  open: ["background", "video", "bvid", "page", "time", "active"],
  comments: targetFlags,
  fetch: subtitleFlags,
  subtitles: subtitleFlags,
  transcribe: transcribeFlags,
  "task-status": ["task-id", "from", "to", "index", "segment", "out"],
  frame: [...targetFlags, "time", "times", "span", "detail", "out"]
};
const booleanFlags = new Set([
  "force", "wait", "include-invalid", "background", "index", "json", "mcp-http",
  "trust-proxy", "rotate-secret", "allow-static-bearer", "allow-transcribe", "allow-private", "list-instances"
]);
const numericFlags = new Set(["tab", "page", "pageSize", "page-size", "from", "to", "span", "segment", "wait-seconds"]);
const argKeys = {
  "bind-instance": "bindInstance", "bind-mid": "bindMid", "list-instances": "listInstances",
  "task-id": "taskId", "wait-seconds": "wait_seconds",
  tab: "tabId", bvid: "video", "page-size": "pageSize", span: "spanSeconds",
  "title-keyword": "titleKeyword", "list-id": "listId",
  "mcp-http": "mcpHttp", "mcp-http-port": "mcpHttpPort",
  "public-url": "publicUrl", "trust-proxy": "trustProxy", "rotate-secret": "rotateSecret",
  "allow-static-bearer": "allowStaticBearer", "allow-transcribe": "allowTranscribe", "allow-private": "allowPrivate"
};

function tokenizeCliCommand(command, args) {
  const options = Object.fromEntries(["port", ...commandFlags[command]].map((name) =>
    [name, { type: booleanFlags.has(name) ? "boolean" : "string" }]
  ));
  const { tokens } = parseArgs({ args: args.slice(1), options, strict: false, tokens: true, allowPositionals: true });
  const rawArgs = {};
  const times = [];
  let port;
  let out;
  for (const [index, token] of tokens.entries()) {
    const raw = args[token.index + 1];
    if (token.kind === "positional" || !raw.startsWith("--")) {
      if (command !== "open") return null;
      if (tokens[index - 1]?.index === token.index) continue;
      if (rawArgs.video !== undefined) return { error: "open 只能指定一个目标视频" };
      rawArgs.video = raw;
      continue;
    }
    if (token.kind !== "option" || token.inlineValue || !Object.hasOwn(options, token.name)) return null;
    const { name, value } = token;
    if (name === "port") {
      if (port !== undefined) return { error: "--port 不能重复指定" };
      port = parsePortValue(value);
      if (port === null) return { error: "--port 必须是 1 到 65535 之间的正整数" };
      continue;
    }
    if (options[name].type === "string" && (!value || value.startsWith("--"))) return null;
    const key = argKeys[name] ?? name;
    if (command === "mcp-http" || command === "doctor") {
      if (name === "allow-redirect-uri") {
        if (!validRedirectUri(value)) return { error: "--allow-redirect-uri 需要完整的 HTTPS 回调地址，只有本机调试允许 HTTP" };
        (rawArgs.redirectUris ??= []).push(value);
      } else {
        if (rawArgs[key] !== undefined) return { error: "--" + name + " 不能重复指定" };
        rawArgs[key] = value ?? true;
      }
    } else if (name === "force" || name === "wait" || name === "json" || (command === "transcribe" && name === "background")) {
      if (rawArgs[name]) return null;
      rawArgs[name] = true;
    } else if (name === "index") {
      if (rawArgs.mode !== undefined) return null;
      rawArgs.mode = "index";
    } else if (name === "include-invalid") {
      rawArgs.includeInvalid = true;
    } else if (name === "active" || name === "background") {
      if (rawArgs.active !== undefined) return { error: "--background 与 --active 不能重复或同时指定" };
      if (name === "active" && value !== "true" && value !== "false") return { error: "--active 必须是 true 或 false" };
      rawArgs.active = value === "true";
    } else if (command === "open" && key === "video" && rawArgs.video !== undefined) {
      return { error: "open 只能指定一个目标视频" };
    } else if (name === "out") {
      out = value;
    } else if (command === "frame" && name === "time") {
      times.push(value);
    } else if (name === "times") {
      (rawArgs.times ??= []).push(...value.split(","));
    } else {
      rawArgs[key] = numericFlags.has(name) ? (value.trim() ? Number(value) : Number.NaN) : value;
    }
  }
  if (times.length > 1 && !rawArgs.times) rawArgs.times = times;
  else if (times.length) rawArgs.time = times[0];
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
  if (args[0] === "mcp-http") return parseMcpHttpArgs(args);
  if (args[0] === "doctor") return parseDoctorArgs(args);
  const parsed = parseCliCommand(args);
  if (!parsed) return null;
  if (parsed.error) return { command: parsed.command, error: parsed.error };
  return parsed.publicResult;
}

function parseMcpArgs(args) {
  const parsed = tokenizeCliCommand("mcp", args);
  if (!parsed || parsed.error) return parsed;
  return { port: parsed.port ?? configuredPort() };
}

function resolveMcpHttpPort(explicitPort, daemonPort) {
  const port = explicitPort ?? parsePortValue(process.env.BILISCRIPT_MCP_HTTP_PORT ?? String(DEFAULT_MCP_HTTP_PORT));
  if (!port) return { error: "BILISCRIPT_MCP_HTTP_PORT 必须是 1 到 65535 之间的正整数" };
  if (port === DEFAULT_PORT || port === daemonPort) return { error: "MCP HTTP 必须使用独立端口，不能占用 Bridge 端口" };
  return { port };
}

function parseDoctorArgs(args) {
  const command = "doctor";
  const parsed = tokenizeCliCommand(command, args);
  if (!parsed || parsed.error) return { command, error: parsed?.error || DOCTOR_USAGE };
  const port = parsed.port ?? configuredPort();
  const { json, mcpHttp, mcpHttpPort } = parsed.rawArgs;
  if (mcpHttpPort !== undefined && !mcpHttp) return { command, error: "--mcp-http-port 需要同时指定 --mcp-http" };
  if (!mcpHttp) return { command, port, json };
  const explicitPort = mcpHttpPort === undefined ? undefined : parsePortValue(mcpHttpPort);
  if (explicitPort === null) return { command, error: "--mcp-http-port 必须是 1 到 65535 之间的正整数" };
  const http = resolveMcpHttpPort(explicitPort, port);
  if (http.error) return { command, error: http.error };
  return { command, port, json, mcpHttp, mcpHttpPort: http.port };
}

function parseMcpHttpArgs(args) {
  const command = "mcp-http";
  const parsed = tokenizeCliCommand(command, args);
  if (!parsed || parsed.error) return { command, error: parsed?.error ||
    "用法：biliscript mcp-http [--list-instances] [--bind-instance <id>] [--bind-mid <UID>] [--port <n>] [--public-url <https://host>] [--trust-proxy] [--allow-redirect-uri <uri>] [--allow-static-bearer] [--allow-transcribe] [--allow-private] [--rotate-secret]" };
  const options = parsed.rawArgs;
  if (options.listInstances) {
    if (parsed.port !== undefined || Object.keys(options).length !== 1) {
      return { command, error: "--list-instances 请单独使用。通过 BILISCRIPT_BRIDGE_PORT 指定 Daemon 端口。" };
    }
    return { command, options };
  }
  if (options.bindInstance !== undefined && !isInstanceId(options.bindInstance)) {
    return { command, error: "--bind-instance 需要 --list-instances 返回的完整实例 ID。" };
  }
  if (options.bindMid !== undefined) {
    if (!/^(0|[1-9]\d*)$/.test(options.bindMid) || !Number.isSafeInteger(Number(options.bindMid))) {
      return { command, error: "--bind-mid 需要 B 站数字 UID，未登录请填 0。" };
    }
    options.bindMid = Number(options.bindMid);
  }
  if (options.allowStaticBearer && (!options.bindInstance || options.bindMid === undefined)) {
    return { command, error: "--allow-static-bearer 必须同时指定 --bind-instance 和 --bind-mid。" };
  }
  const { port, error } = resolveMcpHttpPort(parsed.port, configuredPort());
  if (error) return { command, error };
  if (options.publicUrl !== undefined) {
    options.publicUrl = publicOrigin(options.publicUrl);
    if (!options.publicUrl) return { command, error: "--public-url 需要 HTTPS 根地址，不能包含凭据、路径、查询或片段" };
  }
  return { command, port, options };
}

async function runMcpHttp(args) {
  const { port, options, error } = parseMcpHttpArgs(args);
  if (error) {
    console.error(error);
    process.exitCode = 1;
    return;
  }
  if (options.listInstances) {
    try {
      const { instances, incomplete } = await runCommand("remote-instances");
      console.log(JSON.stringify({ instances, incomplete }));
      if (incomplete) console.error("部分扩展未响应，请更新并重新连接全部扩展后再授权。");
    } catch {
      console.error("无法列出浏览器实例，请核对 Daemon 端口并更新和重启 Daemon 与扩展。");
      process.exitCode = 1;
    }
    return;
  }
  let config;
  if (options.rotateSecret) config = prepareHttpConfig(options);
  else {
    await startMcpHttpServer({
      ...options, port,
      initializeConfig() {
        config = prepareHttpConfig(options);
        return config;
      },
      executeDaemon: runCommand
    });
  }
  const { file, data, changed } = config;
  const url = data.public_url ?? "http://127.0.0.1:" + port;
  const action = options.rotateSecret ? "MCP HTTP 凭据已轮换" : "MCP HTTP 已启动";
  process.stderr.write(action + " · " + url + "/mcp\n凭据文件 " + file + "\n");
  if (changed && process.stderr.isTTY) {
    process.stderr.write("Client ID  " + data.client_id + "\nClient Secret  " + data.client_secret + "\n本机确认码  " + data.approval_code + "\n");
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === "--version" || args[0] === "version") {
    console.log(JSON.stringify({
      ok: true,
      command: "version",
      bridgeVersion: BRIDGE_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION
    }));
    return;
  }
  if (args[0] === "--daemon") {
    try {
      const handle = await createDaemon({
        exitOnIdle: true,
        onShutdown: () => {
          process.exit(0);
        }
      });
      const shutdown = () => {
        void handle.close().finally(() => process.exit(0));
        setTimeout(() => process.exit(0), 2500).unref();
      };
      process.once("SIGTERM", shutdown);
      process.once("SIGINT", shutdown);
    } catch (error) {
      if (error.code !== "EADDRINUSE") {
        console.error(JSON.stringify(buildBridgeErrorEnvelope(error, {
          fallbackMessage: "本地 Bridge 启动失败"
        })));
        process.exitCode = 1;
      }
    }
    return;
  }
  if (args[0] === "mcp-http") {
    try {
      await runMcpHttp(args);
    } catch (error) {
      console.error(error.code === "MCP_HTTP_CONFIG_BUSY" ? "MCP HTTP 凭据正在更新，请稍后重试。若进程异常退出，请确认没有写入进程后再清理 mcp-http.json.lock 目录。" :
        error.code === "EADDRINUSE" ? "MCP HTTP 端口已占用，请通过 --port 指定其他端口。" :
        "无法启动 MCP HTTP。请检查端口、参数及 mcp-http.json 的格式和文件权限。");
      process.exitCode = 1;
    }
    return;
  }
  if (args[0] === "setup") {
    let parsedSetup;
    try {
      parsedSetup = tokenizeCliCommand("setup", args);
    } catch (error) {
      console.error(JSON.stringify(buildBridgeErrorEnvelope(error, {
        defaultCode: BRIDGE_ERROR_CODES.INVALID_URL
      })));
      process.exitCode = 1;
      return;
    }
    if (!parsedSetup || parsedSetup.error) {
      console.error(JSON.stringify(buildBridgeErrorEnvelope(
        parsedSetup?.error || `用法：biliscript setup [--tool <${AI_TOOL_IDS.join("|")}>] [--port <n>] [--json]`,
        { defaultCode: BRIDGE_ERROR_CODES.INVALID_URL }
      )));
      process.exitCode = 1;
      return;
    }
    const toolId = parsedSetup.rawArgs.tool;
    if (toolId !== undefined && !AI_TOOL_IDS.includes(toolId)) {
      console.error(JSON.stringify(buildBridgeErrorEnvelope(
        `不支持的工具标识：${toolId}（可选：${AI_TOOL_IDS.join(", ")}）`,
        { defaultCode: BRIDGE_ERROR_CODES.INVALID_URL }
      )));
      process.exitCode = 1;
      return;
    }
    const port = parsedSetup.port ?? configuredPort();
    const result = buildToolSetupConfigs({ port });
    if (parsedSetup.rawArgs.json) {
      const payload = toolId
        ? { ...result, tools: result.tools.filter((item) => item.id === toolId) }
        : result;
      console.log(JSON.stringify(payload));
    } else {
      console.log(formatToolSetupText(result, { toolId }));
    }
    return;
  }
  if (args[0] === "doctor") {
    let parsedDoctor;
    try {
      parsedDoctor = parseDoctorArgs(args);
    } catch (error) {
      console.error(JSON.stringify(buildBridgeErrorEnvelope(error, {
        defaultCode: BRIDGE_ERROR_CODES.INVALID_URL
      })));
      process.exitCode = 1;
      return;
    }
    if (parsedDoctor.error) {
      console.error(JSON.stringify(buildBridgeErrorEnvelope(
        parsedDoctor.error,
        { defaultCode: BRIDGE_ERROR_CODES.INVALID_URL, repairHint: DOCTOR_USAGE }
      )));
      process.exitCode = 1;
      return;
    }
    try {
      const { port, mcpHttp, mcpHttpPort } = parsedDoctor;
      const report = await runDoctor({ port, mcpHttp, mcpHttpPort });
      if (parsedDoctor.json) {
        console.log(JSON.stringify(report));
      } else {
        console.log(formatDoctorReport(report));
      }
      if (!report.ok) {
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(JSON.stringify(buildBridgeErrorEnvelope(error, {
        extra: { command: "doctor" }
      })));
      process.exitCode = 1;
    }
    return;
  }
  if (args[0] === "mcp") {
    let parsedMcp;
    try {
      parsedMcp = parseMcpArgs(args);
    } catch (error) {
      console.error(JSON.stringify(buildBridgeErrorEnvelope(error, {
        defaultCode: BRIDGE_ERROR_CODES.INVALID_URL
      })));
      process.exitCode = 1;
      return;
    }
    if (!parsedMcp || parsedMcp.error) {
      console.error(JSON.stringify(buildBridgeErrorEnvelope(
        parsedMcp?.error || "用法：node biliscript.mjs mcp [--port <n>]",
        { defaultCode: BRIDGE_ERROR_CODES.INVALID_URL }
      )));
      process.exitCode = 1;
      return;
    }
    await startMcpServer({ port: parsedMcp.port });
    return;
  }
  const parsed = parseCliCommand(args);
  if (!parsed || parsed.error) {
    console.log(JSON.stringify(buildBridgeErrorEnvelope(parsed?.error || CLI_USAGE, {
      defaultCode: BRIDGE_ERROR_CODES.INVALID_URL,
      extra: parsed?.command ? { command: parsed.command } : undefined
    })));
    process.exitCode = 1;
    return;
  }
  const runOpts = parsed.port !== undefined ? { port: parsed.port } : undefined;
  const transport = (command, options) => runCommand(command, options, runOpts);
  try {
    const output = parsed.command === "pair"
      ? compactBridgePayload(await transport("pair", parsed.options))
      : await executeBridgeTool(parsed.toolName, parsed.rawArgs, transport, {
          maxFrames: MAX_CLI_FRAMES,
          surfaceLabel: "CLI",
          subtitleDelivery: "spillover",
          frameDelivery: "files",
          out: parsed.out
        });
    console.log(JSON.stringify(output));
    if (output?.taskId && output.status === "failed") process.exitCode = 1;
  } catch (error) {
    const extensionOnline = error?.remote === true && error?.extensionOnline !== false;
    console.log(JSON.stringify(buildBridgeErrorEnvelope(error, {
      extra: {
        command: parsed.command,
        bridgeOnline: error?.remote === true,
        ...(extensionOnline ? {} : { extensionOnline: false }),
        ...(error?.requiresExtension === true ? { requiresExtension: true } : {}),
        ...(typeof error?.fallback === "string" && error.fallback ? { fallback: error.fallback } : {}),
        ...(typeof error?.subtitleStatus === "string" && error.subtitleStatus ? { subtitleStatus: error.subtitleStatus } : {}),
        ...(error?.video && typeof error.video === "object" && !Array.isArray(error.video) ? { video: error.video } : {}),
        ...(error?.untrusted_content === true ? { untrusted_content: true } : {})
      }
    })));
    process.exitCode = 1;
  }
}

const invokedAsScript = process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedAsScript) void main();
