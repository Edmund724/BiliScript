import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import {
  agentTokenPath,
  configuredPort,
  redactSecretText,
  tokenPath
} from "./auth.mjs";
import {
  checkDaemonVersionCompatibility,
  isPortConflictError,
  isVerifiedBiliScriptStatus,
  requestDaemon
} from "./client.mjs";
import {
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_VERSION,
  HOST
} from "./constants.mjs";
import {
  createMcpConfigStore,
  extractRawSecretsFromServers
} from "./mcp-config.mjs";
import { createMcpHub } from "./mcp-hub.mjs";

const DOCTOR_GROUPS = [
  "连接与进程",
  "鉴权与扩展",
  "能力与外部服务"
];

const DEFAULT_HEALTH_TIMEOUT_MS = 1000;
const DEFAULT_STATUS_TIMEOUT_MS = 2000;
const DEFAULT_MCP_TIMEOUT_MS = 5000;
const WS_TOKEN_RE = /^[a-f0-9]{64}$/;

const BEARER_RE = /\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi;
const AUTH_HEADER_RE = /\b(Authorization\s*:\s*)(?:Bearer\s+|Basic\s+)?[^\s,;'"}\]]+/gi;
const BILI_COOKIE_RE = /\b((?:SESSDATA|bili_jct|DedeUserID__ckMd5|ac_time_value)=)[^;\s&"']+/gi;
const API_KEY_RE = /\b(?:sk-[A-Za-z0-9_-]{12,}|gsk_[A-Za-z0-9_-]{12,}|AIza[A-Za-z0-9_-]{20,})\b/g;
const KV_SECRET_RE = /\b((?:api[_-]?key|agent[_-]?token|pairing[_-]?token|access[_-]?token|auth[_-]?token|ws[_-]?token|client[_-]?secret|secret|cookie|password|passwd|pwd)\s*[:=]\s*["']?)(?!\[redacted\])[^\s"',}\]]+/gi;
const SENSITIVE_DETAIL_KEY_RE = /(?:api[_-]?key|token|secret|cookie|password|passwd|pwd|auth(?:orization)?|bearer|headers|env|credential|session|signature)/i;

function isConnectionRefusedError(error) {
  if (error?.code === "ECONNREFUSED") return true;
  if (Array.isArray(error?.errors) && error.errors.length > 0) {
    return error.errors.every((item) => item?.code === "ECONNREFUSED");
  }
  return false;
}

function isAuthFailureError(error) {
  if (error?.error_code === "AUTH_REQUIRED") return true;
  const text = String(error?.message || "");
  return /握手|令牌|token|未授权|鉴权|pairing|配对|401|403/i.test(text);
}

function sanitizeDoctorText(text, secrets = []) {
  let out = redactSecretText(String(text ?? ""), secrets);
  out = out
    .replace(AUTH_HEADER_RE, "$1[redacted]")
    .replace(BEARER_RE, "$1[redacted]")
    .replace(BILI_COOKIE_RE, "$1[redacted]")
    .replace(API_KEY_RE, "[redacted]")
    .replace(KV_SECRET_RE, "$1[redacted]");
  return out;
}

function sanitizeDoctorDetails(value, secrets = []) {
  if (value === null || value === undefined) return undefined;
  if (typeof value === "string") return sanitizeDoctorText(value, secrets);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDoctorDetails(item, secrets));
  }
  if (typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (SENSITIVE_DETAIL_KEY_RE.test(key)) continue;
      const sanitized = sanitizeDoctorDetails(item, secrets);
      if (sanitized !== undefined) {
        out[key] = sanitized;
      }
    }
    return out;
  }
  return undefined;
}

function pushSecret(secrets, raw) {
  if (typeof raw !== "string") return;
  const trimmed = raw.trim();
  if (trimmed.length >= 8) {
    secrets.push(trimmed);
  }
}

function safeReadTokenFile(filePath) {
  if (!existsSync(filePath)) {
    return { exists: false, readable: false, raw: "", error: null };
  }
  try {
    const raw = readFileSync(filePath, "utf8");
    return { exists: true, readable: true, raw, error: null };
  } catch (error) {
    return { exists: true, readable: false, raw: "", error };
  }
}

function defaultProbeHealth(port, timeoutMs = DEFAULT_HEALTH_TIMEOUT_MS, signal) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const req = http.request(
      { host: HOST, port, path: "/health", method: "GET", timeout: Math.max(100, timeoutMs) },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size <= 4096) chunks.push(chunk);
        });
        res.on("end", () => {
          if (res.statusCode === 426) {
            finish({ kind: "legacy" });
            return;
          }
          const raw = Buffer.concat(chunks).toString("utf8");
          let body = null;
          try {
            body = JSON.parse(raw);
          } catch {
            body = null;
          }
          if (
            res.statusCode === 200 &&
            body &&
            typeof body === "object" &&
            body.ok === true &&
            body.service === "biliscript-agent-bridge"
          ) {
            finish({ kind: "health", body });
            return;
          }
          finish({ kind: "conflict", statusCode: res.statusCode || 0 });
        });
        res.on("error", () => finish({ kind: "unknown" }));
      }
    );
    const onAbort = () => {
      req.destroy();
      finish({ kind: "aborted" });
    };
    if (signal) {
      if (signal.aborted) {
        req.destroy();
        finish({ kind: "aborted" });
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    req.on("timeout", () => {
      req.destroy();
      finish({ kind: "unknown" });
    });
    req.on("error", (error) => {
      if (isConnectionRefusedError(error)) {
        finish({ kind: "none" });
        return;
      }
      finish({ kind: "unknown" });
    });
    req.end();
  });
}

function makeCheck({ id, group, label, status, summary, repairHint, details }, secrets) {
  const safeSummary = sanitizeDoctorText(summary, secrets);
  const safeHint = repairHint ? sanitizeDoctorText(repairHint, secrets) : undefined;
  const safeDetails = details !== undefined ? sanitizeDoctorDetails(details, secrets) : undefined;
  return {
    id,
    group,
    label,
    status,
    summary: safeSummary,
    ...(safeHint ? { repairHint: safeHint } : {}),
    ...(safeDetails !== undefined ? { details: safeDetails } : {})
  };
}

function evaluateAgentToken(customAgentTokenPath, secrets) {
  const envRaw = process.env.BILISCRIPT_AGENT_TOKEN;
  if (typeof envRaw === "string" && envRaw.trim().length > 0) {
    pushSecret(secrets, envRaw);
    return {
      source: "env",
      present: true,
      valid: true,
      error: null
    };
  }
  const filePath = agentTokenPath(customAgentTokenPath);
  const file = safeReadTokenFile(filePath);
  if (!file.exists) {
    return {
      source: "missing",
      path: filePath,
      present: false,
      valid: false,
      error: null
    };
  }
  if (!file.readable) {
    return {
      source: "file",
      path: filePath,
      present: true,
      valid: false,
      error: String(file.error?.message || "不可读")
    };
  }
  const trimmed = file.raw.trim();
  if (!trimmed) {
    return {
      source: "file",
      path: filePath,
      present: true,
      valid: false,
      error: "文件为空"
    };
  }
  pushSecret(secrets, trimmed);
  return {
    source: "file",
    path: filePath,
    present: true,
    valid: true,
    error: null
  };
}

function evaluateWsToken(wsTokenFilePath, secrets) {
  const file = safeReadTokenFile(wsTokenFilePath);
  if (!file.exists) {
    return {
      path: wsTokenFilePath,
      present: false,
      valid: false,
      error: null
    };
  }
  if (!file.readable) {
    return {
      path: wsTokenFilePath,
      present: true,
      valid: false,
      error: String(file.error?.message || "不可读")
    };
  }
  const trimmed = file.raw.trim();
  pushSecret(secrets, trimmed);
  if (!WS_TOKEN_RE.test(trimmed)) {
    return {
      path: wsTokenFilePath,
      present: true,
      valid: false,
      error: "格式无效"
    };
  }
  return {
    path: wsTokenFilePath,
    present: true,
    valid: true,
    error: null
  };
}

function formatVersionLabel(compat) {
  if (compat.daemonVersion && compat.daemonProtocol !== null) {
    return `v${compat.daemonVersion}（协议 v${compat.daemonProtocol}）`;
  }
  if (compat.daemonVersion) {
    return `v${compat.daemonVersion}`;
  }
  if (compat.daemonProtocol !== null) {
    return `协议 v${compat.daemonProtocol}`;
  }
  return "未知版本";
}

function buildAsrCheck(statusPayload, secrets) {
  const online = statusPayload?.extensionOnline === true;
  const asr = statusPayload?.asr;
  if (!online || !asr || typeof asr !== "object") {
    return makeCheck({
      id: "asr",
      group: "能力与外部服务",
      label: "语音识别 (ASR)",
      status: "skip",
      summary: online ? "扩展未返回语音识别诊断" : "扩展未在线，未获取语音识别诊断",
      repairHint: online
        ? "请确认浏览器扩展已更新至最新版本后重新运行 doctor。"
        : "连接浏览器扩展后重新运行 doctor 以查看脱敏 ASR 配置诊断。"
    }, secrets);
  }

  const configured = asr.configured === true;
  const ready = asr.ready === true;
  const autoFallback = asr.autoFallback === true;
  const providerCount = typeof asr.providerCount === "number" ? asr.providerCount : 0;
  const providerName = typeof asr.providerName === "string" && asr.providerName.trim()
    ? asr.providerName.trim()
    : undefined;
  const providerType = typeof asr.providerType === "string" && asr.providerType.trim()
    ? asr.providerType.trim()
    : undefined;
  const model = typeof asr.model === "string" && asr.model.trim()
    ? asr.model.trim()
    : undefined;
  const hasApiKey = asr.hasApiKey === true;
  const hostPermissionGranted = typeof asr.hostPermissionGranted === "boolean"
    ? asr.hostPermissionGranted
    : undefined;
  const issue = typeof asr.issue === "string" && asr.issue.trim() ? asr.issue.trim() : undefined;
  const hint = typeof asr.hint === "string" && asr.hint.trim() ? asr.hint.trim() : undefined;
  const providerLabel = providerName || providerType || "当前平台";

  const details = {
    configured,
    ready,
    autoFallback,
    providerCount,
    ...(providerName ? { providerName } : {}),
    ...(providerType ? { providerType } : {}),
    ...(model ? { model } : {}),
    hasApiKey,
    ...(hostPermissionGranted !== undefined ? { hostPermissionGranted } : {}),
    ...(issue ? { issue } : {})
  };

  if (!configured || issue === "no-provider") {
    return makeCheck({
      id: "asr",
      group: "能力与外部服务",
      label: "语音识别 (ASR)",
      status: "warn",
      summary: "未配置语音识别平台",
      repairHint: hint || "请在扩展「设置 → 语音识别」添加并启用语音识别平台后点击「测试」保存。",
      details
    }, secrets);
  }
  if (issue === "missing-key") {
    return makeCheck({
      id: "asr",
      group: "能力与外部服务",
      label: "语音识别 (ASR)",
      status: "warn",
      summary: `已选「${providerLabel}」，但未保存 API Key`,
      repairHint: hint || "请在扩展「设置 → 语音识别」填写 API Key 并点击「测试」保存。",
      details
    }, secrets);
  }
  if (issue === "permission-denied") {
    return makeCheck({
      id: "asr",
      group: "能力与外部服务",
      label: "语音识别 (ASR)",
      status: "warn",
      summary: `「${providerLabel}」域名访问权限未授予`,
      repairHint: hint || "请在扩展「设置 → 语音识别」点击「测试」或「保存」以授予域名访问权限。",
      details
    }, secrets);
  }
  if (issue === "auto-fallback-disabled") {
    return makeCheck({
      id: "asr",
      group: "能力与外部服务",
      label: "语音识别 (ASR)",
      status: "ok",
      summary: `已就绪（${providerLabel}，仅按需转写）`,
      repairHint: hint || "未开启「无字幕自动语音转写」，可按需调用 transcribe。",
      details
    }, secrets);
  }
  if (ready) {
    return makeCheck({
      id: "asr",
      group: "能力与外部服务",
      label: "语音识别 (ASR)",
      status: "ok",
      summary: `已就绪（${providerLabel}${autoFallback ? "，已开启自动转写" : ""}）`,
      details
    }, secrets);
  }
  return makeCheck({
    id: "asr",
    group: "能力与外部服务",
    label: "语音识别 (ASR)",
    status: "warn",
    summary: `语音识别平台「${providerLabel}」尚未就绪`,
    repairHint: hint || "请在扩展「设置 → 语音识别」检查配置并点击「测试」。",
    details
  }, secrets);
}

function collectRawSecretsFromFile(filePath, secrets) {
  if (!existsSync(filePath)) return;
  try {
    const parsed = JSON.parse(readFileSync(filePath, "utf8"));
    const servers = parsed?.mcpServers || parsed;
    if (!servers || typeof servers !== "object") return;
    for (const secret of extractRawSecretsFromServers(servers)) {
      pushSecret(secrets, secret);
    }
  } catch {
    return;
  }
}

async function buildMcpCheck({ mcpConfigPath, mcpHub, mcpTimeoutMs, fetchImpl, killGraceMs, signal }, secrets) {
  let rawConfig;
  const store = createMcpConfigStore({ configPath: mcpConfigPath });
  collectRawSecretsFromFile(store.getPath(), secrets);
  try {
    rawConfig = store.loadRaw();
  } catch (error) {
    return makeCheck({
      id: "mcp",
      group: "能力与外部服务",
      label: "外部 MCP 服务",
      status: "error",
      summary: `外部 MCP 配置文件解析失败：${error?.message || String(error)}`,
      repairHint: `请检查并修复配置文件语法：${store.getPath()}`,
      details: { configPath: store.getPath() }
    }, secrets);
  }

  for (const secret of extractRawSecretsFromServers(rawConfig.servers)) {
    pushSecret(secrets, secret);
  }

  const names = Object.keys(rawConfig.servers);
  if (names.length === 0) {
    return makeCheck({
      id: "mcp",
      group: "能力与外部服务",
      label: "外部 MCP 服务",
      status: "skip",
      summary: "未配置外部 MCP 服务",
      details: {
        configExists: rawConfig.exists,
        configuredCount: 0
      }
    }, secrets);
  }

  const enabledCount = names.filter((name) => rawConfig.servers[name]?.enabled !== false).length;
  const disabledCount = names.length - enabledCount;
  if (enabledCount === 0) {
    return makeCheck({
      id: "mcp",
      group: "能力与外部服务",
      label: "外部 MCP 服务",
      status: "skip",
      summary: `所有 ${disabledCount} 个外部 MCP 服务均已停用`,
      details: {
        configuredCount: names.length,
        enabledCount: 0,
        disabledCount
      }
    }, secrets);
  }

  const ownHub = !mcpHub;
  const hub = mcpHub || createMcpHub({
    configPath: mcpConfigPath,
    fetchImpl,
    killGraceMs
  });

  try {
    const health = await hub.checkHealth({ timeoutMs: mcpTimeoutMs }, { signal });
    const servers = Array.isArray(health?.servers) ? health.servers : [];
    const safeServers = servers.map((item) => ({
      name: String(item?.name || ""),
      transport: String(item?.transport || ""),
      enabled: item?.enabled !== false,
      healthy: item?.healthy === true,
      status: String(item?.status || "unknown"),
      toolCount: typeof item?.toolCount === "number" ? item.toolCount : 0,
      ...(typeof item?.latencyMs === "number" ? { latencyMs: item.latencyMs } : {}),
      ...(item?.error ? { error: sanitizeDoctorText(item.error, secrets) } : {})
    }));
    const healthyCount = safeServers.filter((item) => item.enabled && item.healthy).length;
    const failedNames = safeServers.filter((item) => item.enabled && !item.healthy).map((item) => item.name);
    const disabledSuffix = disabledCount > 0 ? `（${disabledCount} 个已停用）` : "";

    if (failedNames.length === 0) {
      return makeCheck({
        id: "mcp",
        group: "能力与外部服务",
        label: "外部 MCP 服务",
        status: "ok",
        summary: `${healthyCount}/${enabledCount} 个已启用服务可达${disabledSuffix}`,
        details: {
          configuredCount: names.length,
          enabledCount,
          healthyCount,
          disabledCount,
          servers: safeServers
        }
      }, secrets);
    }
    return makeCheck({
      id: "mcp",
      group: "能力与外部服务",
      label: "外部 MCP 服务",
      status: "warn",
      summary: `${healthyCount}/${enabledCount} 个已启用服务可达，${failedNames.length} 个不可达（${failedNames.join("、")}）${disabledSuffix}`,
      repairHint: "请检查不可达 MCP 服务的命令路径、服务地址、网络及凭据配置，或暂时停用对应服务。",
      details: {
        configuredCount: names.length,
        enabledCount,
        healthyCount,
        disabledCount,
        servers: safeServers
      }
    }, secrets);
  } catch (error) {
    return makeCheck({
      id: "mcp",
      group: "能力与外部服务",
      label: "外部 MCP 服务",
      status: "warn",
      summary: `外部 MCP 健康检查失败：${error?.message || String(error)}`,
      repairHint: "请检查外部 MCP 服务配置与运行环境后重试。",
      details: {
        configuredCount: names.length,
        enabledCount,
        disabledCount
      }
    }, secrets);
  } finally {
    if (ownHub) {
      try {
        await hub.closeAll();
      } catch {
      }
    }
  }
}

export async function runDoctor({
  port = configuredPort(),
  agentTokenPath: customAgentTokenPath,
  mcpConfigPath,
  mcpHub,
  fetchImpl,
  killGraceMs,
  healthTimeoutMs = DEFAULT_HEALTH_TIMEOUT_MS,
  statusTimeoutMs = DEFAULT_STATUS_TIMEOUT_MS,
  mcpTimeoutMs = DEFAULT_MCP_TIMEOUT_MS,
  expectedVersion = BRIDGE_VERSION,
  expectedProtocolVersion = BRIDGE_PROTOCOL_VERSION,
  probeHealth = defaultProbeHealth,
  requestStatus = (targetPort, timeoutMs, signal) => requestDaemon("status", { port: targetPort, timeoutMs, signal }),
  extraSecrets = [],
  signal
} = {}) {
  const secrets = [];
  for (const secret of extraSecrets) {
    pushSecret(secrets, secret);
  }

  const agentTokenInfo = evaluateAgentToken(customAgentTokenPath, secrets);
  const wsTokenInfo = evaluateWsToken(tokenPath(port), secrets);

  const health = await probeHealth(port, healthTimeoutMs, signal);

  let portState = "free";
  let statusPayload = null;
  let statusAuthError = null;
  let statusError = null;

  if (health?.kind === "none") {
    portState = "free";
  } else if (health?.kind === "conflict") {
    portState = "conflict";
  } else if (health?.kind === "health") {
    portState = "bridge";
  } else if (health?.kind === "legacy") {
    portState = "legacy";
  } else {
    portState = "unknown";
  }

  if ((portState === "bridge" || portState === "legacy") && (!wsTokenInfo.present || wsTokenInfo.valid)) {
    try {
      const result = await requestStatus(port, statusTimeoutMs, signal);
      if (isVerifiedBiliScriptStatus(result)) {
        statusPayload = result;
        portState = "bridge";
      } else {
        portState = "conflict";
        statusError = new Error("响应不符合 BiliScript Bridge status 协议");
      }
    } catch (error) {
      if (isPortConflictError(error)) {
        portState = "conflict";
        statusError = error;
      } else if (isAuthFailureError(error)) {
        statusAuthError = error;
      } else if (isConnectionRefusedError(error)) {
        portState = "free";
      } else {
        statusError = error;
      }
    }
  }

  const portCheck = (() => {
    if (portState === "free") {
      return makeCheck({
        id: "port",
        group: "连接与进程",
        label: "端口状态",
        status: "ok",
        summary: `端口 ${port} 空闲（Daemon 未运行）`,
        details: { port, state: "free" }
      }, secrets);
    }
    if (portState === "bridge" || portState === "legacy") {
      return makeCheck({
        id: "port",
        group: "连接与进程",
        label: "端口状态",
        status: portState === "legacy" ? "warn" : "ok",
        summary: portState === "legacy"
          ? `端口 ${port} 被旧版 BiliScript Bridge 占用`
          : `端口 ${port} 已由 BiliScript Bridge 监听`,
        ...(portState === "legacy"
          ? { repairHint: "运行新版 CLI 或重启客户端以自动替换为当前版本。" }
          : {}),
        details: { port, state: portState }
      }, secrets);
    }
    if (portState === "conflict") {
      const detailText = statusError?.message
        ? `：${statusError.message}`
        : health?.statusCode
          ? `（HTTP ${health.statusCode}）`
          : "";
      return makeCheck({
        id: "port",
        group: "连接与进程",
        label: "端口状态",
        status: "error",
        summary: `端口 ${port} 已被其他程序占用（非 BiliScript Bridge）${detailText}`,
        repairHint: `请通过 --port 或 BILISCRIPT_BRIDGE_PORT 更换端口，或先手动停止占用端口 ${port} 的进程后重试。`,
        details: { port, state: "conflict" }
      }, secrets);
    }
    return makeCheck({
      id: "port",
      group: "连接与进程",
      label: "端口状态",
      status: "warn",
      summary: `端口 ${port} 探测超时或状态未知`,
      repairHint: `请检查本机防火墙、代理设置或占用端口 ${port} 的进程状态后重试。`,
      details: { port, state: "unknown" }
    }, secrets);
  })();

  const daemonCheck = (() => {
    if (portState === "free") {
      return makeCheck({
        id: "daemon",
        group: "连接与进程",
        label: "Daemon 与版本",
        status: "warn",
        summary: "Bridge Daemon 未运行",
        repairHint: "运行任意 CLI 命令（如 biliscript status）或启动 MCP / DSH 插件即可自动拉起 Daemon。",
        details: {
          running: false,
          expectedVersion,
          expectedProtocolVersion
        }
      }, secrets);
    }
    if (portState === "conflict") {
      return makeCheck({
        id: "daemon",
        group: "连接与进程",
        label: "Daemon 与版本",
        status: "skip",
        summary: "因端口冲突未执行版本检查",
        details: {
          running: false,
          expectedVersion,
          expectedProtocolVersion
        }
      }, secrets);
    }
    const versionSource = statusPayload || (health?.kind === "health" ? health.body : null);
    if (!versionSource) {
      return makeCheck({
        id: "daemon",
        group: "连接与进程",
        label: "Daemon 与版本",
        status: portState === "legacy" ? "error" : "warn",
        summary: portState === "legacy"
          ? "检测到旧版 Daemon，未能获取版本与状态"
          : `未能获取 Daemon 状态${statusError?.message ? `：${statusError.message}` : ""}`,
        repairHint: statusAuthError
          ? "本地桥接凭据与运行中的 Daemon 不匹配，请删除本地 token 文件或重新配对后重试。"
          : `请重启占用端口 ${port} 的 BiliScript Bridge 进程后重试。`,
        details: {
          running: true,
          expectedVersion,
          expectedProtocolVersion
        }
      }, secrets);
    }
    const compat = checkDaemonVersionCompatibility(versionSource, {
      expectedVersion,
      expectedProtocolVersion
    });
    const details = {
      running: true,
      compatible: compat.compatible,
      reason: compat.reason,
      daemonVersion: compat.daemonVersion,
      daemonProtocol: compat.daemonProtocol,
      expectedVersion,
      expectedProtocolVersion,
      ...(compat.daemonPid ? { daemonPid: compat.daemonPid } : {})
    };
    if (compat.compatible) {
      return makeCheck({
        id: "daemon",
        group: "连接与进程",
        label: "Daemon 与版本",
        status: "ok",
        summary: `运行中，${formatVersionLabel(compat)}`,
        details
      }, secrets);
    }
    if (compat.outdated) {
      return makeCheck({
        id: "daemon",
        group: "连接与进程",
        label: "Daemon 与版本",
        status: "error",
        summary: `版本过低：运行中 ${formatVersionLabel(compat)}，需要 v${expectedVersion}（协议 v${expectedProtocolVersion}）`,
        repairHint: "运行新版 CLI 命令（如 biliscript status）或完全重启客户端以自动替换旧版 Daemon。",
        details
      }, secrets);
    }
    return makeCheck({
      id: "daemon",
      group: "连接与进程",
      label: "Daemon 与版本",
      status: "error",
      summary: `协议版本不兼容：运行中 ${formatVersionLabel(compat)}，高于当前客户端（协议 v${expectedProtocolVersion}）`,
      repairHint: "请升级本地 CLI / DSH 插件，或通过 --port 更换端口后重试。",
      details
    }, secrets);
  })();

  const pairingCheck = (() => {
    const details = {
      agentTokenSource: agentTokenInfo.source,
      agentTokenPresent: agentTokenInfo.present,
      agentTokenValid: agentTokenInfo.valid,
      wsTokenPresent: wsTokenInfo.present,
      wsTokenValid: wsTokenInfo.valid
    };
    if (agentTokenInfo.present && !agentTokenInfo.valid) {
      return makeCheck({
        id: "pairing",
        group: "鉴权与扩展",
        label: "配对凭据",
        status: "error",
        summary: `Agent 握手令牌文件无效（${agentTokenInfo.error}）`,
        repairHint: `请删除 ${agentTokenInfo.path} 后运行 biliscript pair 重新生成并完成 4 位配对码配对。`,
        details
      }, secrets);
    }
    if (wsTokenInfo.present && !wsTokenInfo.valid) {
      return makeCheck({
        id: "pairing",
        group: "鉴权与扩展",
        label: "配对凭据",
        status: "error",
        summary: `本地桥接 WS 凭据文件无效（${wsTokenInfo.error}）`,
        repairHint: `请删除 ${wsTokenInfo.path} 后重试（将自动重新生成有效凭据）。`,
        details
      }, secrets);
    }
    if (statusAuthError) {
      return makeCheck({
        id: "pairing",
        group: "鉴权与扩展",
        label: "配对凭据",
        status: "error",
        summary: `Daemon 鉴权失败：${statusAuthError.message}`,
        repairHint: "请删除过期的本地桥接凭据文件或运行 biliscript pair 获取 4 位配对码重新配对。",
        details
      }, secrets);
    }
    if (portState === "bridge" && !wsTokenInfo.present) {
      return makeCheck({
        id: "pairing",
        group: "鉴权与扩展",
        label: "配对凭据",
        status: "error",
        summary: "Daemon 正在运行，但缺少本地桥接 WS 凭据文件",
        repairHint: `请确认未修改 BILISCRIPT_BRIDGE_TOKEN_PATH，或停止旧 Daemon 后重试。`,
        details
      }, secrets);
    }
    if (!agentTokenInfo.present) {
      return makeCheck({
        id: "pairing",
        group: "鉴权与扩展",
        label: "配对凭据",
        status: "warn",
        summary: "尚未初始化 Agent 配对凭据",
        repairHint: "首次使用请运行 biliscript pair 生成凭据与 4 位配对码，并在浏览器扩展「设置 → 外部连接」输入配对码。",
        details
      }, secrets);
    }
    const sourceLabel = agentTokenInfo.source === "env" ? "环境变量" : "本地文件";
    if (statusPayload && statusPayload.extensionOnline !== true) {
      return makeCheck({
        id: "pairing",
        group: "鉴权与扩展",
        label: "配对凭据",
        status: "ok",
        summary: `Agent 凭据已就绪（来源：${sourceLabel}，已脱敏）；扩展尚未连入`,
        repairHint: "若浏览器扩展尚未配对或提示配对失败，请运行 biliscript pair 获取 4 位配对码。",
        details
      }, secrets);
    }
    return makeCheck({
      id: "pairing",
      group: "鉴权与扩展",
      label: "配对凭据",
      status: "ok",
      summary: `Agent 凭据已就绪（来源：${sourceLabel}，已脱敏）${wsTokenInfo.present ? "，WS 凭据格式有效" : ""}`,
      details
    }, secrets);
  })();

  const extensionCheck = (() => {
    if (!statusPayload) {
      return makeCheck({
        id: "extension",
        group: "鉴权与扩展",
        label: "扩展连接",
        status: "skip",
        summary: portState === "free"
          ? "Daemon 未运行，无法检测扩展连接状态"
          : "未获取扩展连接状态",
        repairHint: "请先确保 Daemon 正常启动，再在浏览器扩展「设置 → 外部连接」开启连接。"
      }, secrets);
    }
    if (statusPayload.extensionOnline === true) {
      const hasAccount = statusPayload.biliAccount && typeof statusPayload.biliAccount === "object";
      const biliLoggedIn = hasAccount ? statusPayload.biliAccount.isLogin === true : undefined;
      const accountSummary = biliLoggedIn === true
        ? "（B 站已登录）"
        : biliLoggedIn === false
          ? "（B 站未登录）"
          : "";
      return makeCheck({
        id: "extension",
        group: "鉴权与扩展",
        label: "扩展连接",
        status: "ok",
        summary: `扩展已连接${accountSummary}`,
        details: {
          extensionOnline: true,
          ...(biliLoggedIn !== undefined ? { biliLoggedIn } : {})
        }
      }, secrets);
    }
    return makeCheck({
      id: "extension",
      group: "鉴权与扩展",
      label: "扩展连接",
      status: "warn",
      summary: "扩展未连接",
      repairHint: "请打开浏览器并在 BiliScript「设置 → 外部连接」开启连接；首次连接请运行 biliscript pair 获取 4 位配对码。",
      details: { extensionOnline: false }
    }, secrets);
  })();

  const asrCheck = buildAsrCheck(statusPayload, secrets);
  const mcpCheck = await buildMcpCheck(
    { mcpConfigPath, mcpHub, mcpTimeoutMs, fetchImpl, killGraceMs, signal },
    secrets
  );

  const checks = [portCheck, daemonCheck, pairingCheck, extensionCheck, asrCheck, mcpCheck];
  const summary = { ok: 0, warn: 0, error: 0, skip: 0 };
  for (const check of checks) {
    if (check.status === "ok" || check.status === "warn" || check.status === "error" || check.status === "skip") {
      summary[check.status] += 1;
    }
  }

  return {
    ok: summary.error === 0,
    command: "doctor",
    port,
    bridgeVersion: expectedVersion,
    protocolVersion: expectedProtocolVersion,
    hasWarnings: summary.warn > 0,
    summary,
    checks
  };
}

const STATUS_BADGE = {
  ok: "[OK]",
  warn: "[WARN]",
  error: "[ERR]",
  skip: "[SKIP]"
};

export function formatDoctorReport(report, extraSecrets = []) {
  const secrets = Array.isArray(extraSecrets) ? extraSecrets : [];
  const lines = [
    `BiliScript Bridge 诊断报告（端口 ${report.port}，v${report.bridgeVersion} / 协议 v${report.protocolVersion}）`
  ];
  const checks = Array.isArray(report?.checks) ? report.checks : [];
  for (const group of DOCTOR_GROUPS) {
    const groupChecks = checks.filter((item) => item.group === group);
    if (groupChecks.length === 0) continue;
    lines.push("");
    lines.push(group);
    for (const check of groupChecks) {
      const badge = STATUS_BADGE[check.status] || "[INFO]";
      lines.push(`  ${badge} ${check.label}：${sanitizeDoctorText(check.summary, secrets)}`);
      if (check.repairHint) {
        lines.push(`    -> 建议：${sanitizeDoctorText(check.repairHint, secrets)}`);
      }
    }
  }
  const s = report?.summary || { ok: 0, warn: 0, error: 0, skip: 0 };
  lines.push("");
  lines.push(`汇总：${s.ok} 正常，${s.warn} 警告，${s.error} 错误，${s.skip} 跳过`);
  return lines.join("\n");
}
