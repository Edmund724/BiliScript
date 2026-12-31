import { randomBytes } from "node:crypto";
import http from "node:http";
import net from "node:net";
import { configuredGraceMs, configuredPort, ensureToken } from "./auth.mjs";
import {
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_VERSION,
  CLI_PROTOCOL_PREFIX,
  DEFAULT_FRAME_TIMEOUT_MS,
  DEFAULT_SHUTDOWN_GRACE_MS,
  HOST
} from "./constants.mjs";
import { createDaemon } from "./daemon.mjs";
import { mayStartTranscription, needsReadOnlySubtitles, unknownTranscriptionError, usesTranscriptionTask } from "./asr-dispatch.mjs";
import { attachBridgeErrorMeta, BRIDGE_ERROR_CODES } from "./error-envelope.mjs";
import { selectClosestFrame, validateFrameData } from "./formatting.mjs";
import { connectWebSocket } from "./ws.mjs";

const BRIDGE_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseBridgeVersion(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = BRIDGE_SEMVER_RE.exec(trimmed);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) {
    return null;
  }
  return { major, minor, patch, raw: trimmed };
}

export function compareBridgeVersions(left, right) {
  const a = parseBridgeVersion(left);
  const b = parseBridgeVersion(right);
  if (!a || !b) return null;
  if (a.major !== b.major) return a.major < b.major ? -1 : 1;
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1;
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1;
  return 0;
}

export function isVerifiedBiliScriptStatus(status) {
  return Boolean(
    status &&
    typeof status === "object" &&
    status.bridgeOnline === true &&
    status.command === "status"
  );
}

export function checkDaemonVersionCompatibility(
  status,
  { expectedVersion = BRIDGE_VERSION, expectedProtocolVersion = BRIDGE_PROTOCOL_VERSION } = {}
) {
  const daemonVersion = typeof status?.bridgeVersion === "string" && status.bridgeVersion.trim()
    ? status.bridgeVersion.trim()
    : null;
  const daemonProtocol = typeof status?.protocolVersion === "number" && Number.isInteger(status.protocolVersion)
    ? status.protocolVersion
    : null;
  const daemonPid = typeof status?.daemonPid === "number" && Number.isInteger(status.daemonPid) && status.daemonPid > 0
    ? status.daemonPid
    : null;

  if (daemonProtocol === null) {
    return { compatible: false, outdated: true, reason: "missing-protocol-version", daemonVersion, daemonProtocol, daemonPid };
  }
  if (daemonProtocol < expectedProtocolVersion) {
    return { compatible: false, outdated: true, reason: "protocol-outdated", daemonVersion, daemonProtocol, daemonPid };
  }
  if (daemonProtocol > expectedProtocolVersion) {
    return { compatible: false, outdated: false, reason: "protocol-newer", daemonVersion, daemonProtocol, daemonPid };
  }
  if (!daemonVersion) {
    return { compatible: false, outdated: true, reason: "missing-bridge-version", daemonVersion, daemonProtocol, daemonPid };
  }
  const cmp = compareBridgeVersions(daemonVersion, expectedVersion);
  if (cmp === null) {
    return { compatible: false, outdated: true, reason: "invalid-bridge-version", daemonVersion, daemonProtocol, daemonPid };
  }
  if (cmp < 0) {
    return { compatible: false, outdated: true, reason: "version-outdated", daemonVersion, daemonProtocol, daemonPid };
  }
  return { compatible: true, outdated: false, reason: "ok", daemonVersion, daemonProtocol, daemonPid };
}

export function isConnectionRefusedError(error) {
  if (error?.code === "ECONNREFUSED") return true;
  if (Array.isArray(error?.errors) && error.errors.length > 0) {
    return error.errors.every((item) => item?.code === "ECONNREFUSED");
  }
  return false;
}

function isDisconnectDuringShutdownError(error) {
  if (error?.code === "ECONNRESET" || error?.code === "EPIPE") return true;
  return /已断开|已关闭|socket hang up|unexpected end/i.test(String(error?.message || ""));
}

export function isPortConflictError(error) {
  if (error?.portConflict === true) return true;
  const message = String(error?.message || "");
  return /拒绝连接|握手校验失败|握手响应过大/.test(message);
}

export function createPortConflictError(port, detail = "") {
  const message = detail
    ? `端口 ${port} 已被其他程序占用（非 BiliScript Bridge 服务：${detail}），未发送关闭指令`
    : `端口 ${port} 已被其他程序占用（非 BiliScript Bridge 服务），未发送关闭指令`;
  const error = attachBridgeErrorMeta(new Error(message), {
    error_code: BRIDGE_ERROR_CODES.INTERNAL_ERROR,
    retryable: false,
    repair_hint: `请通过 --port 或 BILISCRIPT_BRIDGE_PORT 更换端口，或先手动停止占用端口 ${port} 的进程后重试。`,
    remote: true
  });
  error.portConflict = true;
  error.port = port;
  error.reason = "port-conflict";
  return error;
}

function createVersionMismatchError(message, { reason, compat, port, repairHint }) {
  const error = attachBridgeErrorMeta(new Error(message), {
    error_code: BRIDGE_ERROR_CODES.INTERNAL_ERROR,
    retryable: false,
    repair_hint: repairHint,
    remote: true
  });
  error.versionMismatch = true;
  error.reason = reason;
  error.port = port;
  if (compat) {
    error.daemonVersion = compat.daemonVersion;
    error.daemonProtocol = compat.daemonProtocol;
    error.daemonPid = compat.daemonPid;
  }
  return error;
}

function isLegacyShutdownUnsupportedError(error) {
  if (error?.remote !== true) return false;
  if (error?.error_code === BRIDGE_ERROR_CODES.INVALID_URL) return true;
  return /未知命令|unknown command/i.test(String(error?.message || ""));
}

function probePortOpen(port, timeoutMs = 200) {
  return new Promise((resolve) => {
    const socket = net.connect(port, HOST);
    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(open);
    };
    const timer = setTimeout(() => finish(true), timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("error", (error) => finish(!isConnectionRefusedError(error)));
  });
}

export async function waitForPortReleased(port, { timeoutMs = 3000, intervalMs = 40, signal } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) return false;
    const open = await probePortOpen(port, Math.min(200, Math.max(50, deadline - Date.now())));
    if (!open) return true;
    const waitMs = Math.max(1, Math.min(intervalMs, deadline - Date.now()));
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
  return !(await probePortOpen(port, 100));
}

export async function restartOutdatedDaemon({
  port = configuredPort(),
  status,
  compat,
  graceMs = DEFAULT_SHUTDOWN_GRACE_MS,
  signal
} = {}) {
  if (!isVerifiedBiliScriptStatus(status)) {
    throw createPortConflictError(port, "未通过 BiliScript status 协议校验");
  }
  const resolvedGraceMs = Number.isFinite(graceMs) && graceMs >= 0 ? graceMs : DEFAULT_SHUTDOWN_GRACE_MS;
  const oldLabel = compat?.daemonVersion ? `v${compat.daemonVersion}` : "未知旧版本";
  let usedLegacyPidStop = false;
  try {
    await requestDaemon("shutdown", {
      port,
      options: { graceMs: resolvedGraceMs },
      timeoutMs: Math.max(1500, resolvedGraceMs + 1500),
      signal
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (isConnectionRefusedError(error)) {
      return { stopped: true, method: "already-stopped" };
    }
    if (isPortConflictError(error)) {
      throw createPortConflictError(port, error.message);
    }
    if (isLegacyShutdownUnsupportedError(error)) {
      const pid = compat?.daemonPid;
      if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 1 || pid === process.pid || pid === process.ppid) {
        throw createVersionMismatchError(
          `检测到旧版 Bridge Daemon（${oldLabel}，端口 ${port}）不支持平滑关闭且无法安全停止进程`,
          {
            reason: "legacy-shutdown-unsupported",
            compat,
            port,
            repairHint: `请手动停止占用端口 ${port} 的旧版 BiliScript Bridge 进程${pid ? `（PID ${pid}）` : ""}或重启客户端后重试。`
          }
        );
      }
      try {
        process.kill(pid, "SIGTERM");
        usedLegacyPidStop = true;
      } catch (killError) {
        if (killError?.code !== "ESRCH") {
          throw createVersionMismatchError(
            `检测到旧版 Bridge Daemon（${oldLabel}，PID ${pid}，端口 ${port}）不支持平滑关闭，且自动停止失败：${String(killError?.message || killError)}`,
            {
              reason: "legacy-stop-failed",
              compat,
              port,
              repairHint: `请手动停止进程 PID ${pid} 或重启客户端后重试。`
            }
          );
        }
      }
    } else if (!isDisconnectDuringShutdownError(error)) {
      throw error;
    }
  }
  const released = await waitForPortReleased(port, {
    timeoutMs: Math.max(2000, resolvedGraceMs + 2000),
    signal
  });
  if (!released) {
    throw createVersionMismatchError(
      `旧版 Bridge Daemon（${oldLabel}，端口 ${port}）未能在规定时间内释放端口`,
      {
        reason: "shutdown-timeout",
        compat,
        port,
        repairHint: `请手动停止占用端口 ${port} 的旧版 BiliScript Bridge 进程${compat?.daemonPid ? `（PID ${compat.daemonPid}）` : ""}后重试。`
      }
    );
  }
  return { stopped: true, method: usedLegacyPidStop ? "legacy-sigterm" : "graceful-shutdown" };
}

export function probeDaemonHealth(port, timeoutMs = 600, signal) {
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

export async function ensureCompatibleDaemon({
  port = configuredPort(),
  probeTimeoutMs = 1000,
  graceMs = DEFAULT_SHUTDOWN_GRACE_MS,
  expectedVersion = BRIDGE_VERSION,
  expectedProtocolVersion = BRIDGE_PROTOCOL_VERSION,
  signal
} = {}) {
  const health = await probeDaemonHealth(port, Math.min(probeTimeoutMs, 600), signal);
  if (health.kind === "aborted") {
    throw signal?.reason || new Error("操作已取消");
  }
  if (health.kind === "none") {
    return { action: "spawn" };
  }
  if (health.kind === "conflict") {
    throw createPortConflictError(port, `HTTP 状态码 ${health.statusCode}`);
  }
  if (health.kind === "health") {
    const compat = checkDaemonVersionCompatibility(health.body, { expectedVersion, expectedProtocolVersion });
    if (compat.compatible) {
      return { action: "compatible", compat };
    }
    if (!compat.outdated) {
      throw createVersionMismatchError(
        `运行中的 Bridge Daemon 协议版本（v${compat.daemonProtocol}）高于当前客户端（v${expectedProtocolVersion}），拒绝降级替换`,
        {
          reason: compat.reason,
          compat,
          port,
          repairHint: `当前端口 ${port} 上运行的是更新版本的 BiliScript Bridge（v${compat.daemonVersion || "unknown"}），请升级本地 CLI / DSH 插件或更换端口后重试。`
        }
      );
    }
  }
  let status;
  try {
    status = await requestDaemon("status", {
      port,
      timeoutMs: probeTimeoutMs,
      signal
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    if (isConnectionRefusedError(error)) {
      return { action: "spawn" };
    }
    if (isPortConflictError(error)) {
      throw createPortConflictError(port, error.message);
    }
    if (error?.remote) throw error;
    return { action: "spawn" };
  }
  if (!isVerifiedBiliScriptStatus(status)) {
    throw createPortConflictError(port, "响应不符合 BiliScript Bridge status 协议");
  }
  const compat = checkDaemonVersionCompatibility(status, { expectedVersion, expectedProtocolVersion });
  if (compat.compatible) {
    return { action: "compatible", status, compat };
  }
  if (!compat.outdated) {
    throw createVersionMismatchError(
      `运行中的 Bridge Daemon 协议版本（v${compat.daemonProtocol}）高于当前客户端（v${expectedProtocolVersion}），拒绝降级替换`,
      {
        reason: compat.reason,
        compat,
        port,
        repairHint: `当前端口 ${port} 上运行的是更新版本的 BiliScript Bridge（v${compat.daemonVersion || "unknown"}），请升级本地 CLI / DSH 插件或更换端口后重试。`
      }
    );
  }
  const stopResult = await restartOutdatedDaemon({ port, status, compat, graceMs, signal });
  return { action: "spawn", replaced: true, previousCompat: compat, stopResult };
}

export function canRetryDaemonConnection(error) {
  return !error?.remote && !error?.portConflict && !error?.versionMismatch &&
    error?.error_code !== BRIDGE_ERROR_CODES.EXECUTION_UNKNOWN;
}

export async function requestDaemon(
  command,
  { port = configuredPort(), timeoutMs = 8000, options = undefined, signal = undefined, includeAsrGuard = false } = {}
) {
  const token = ensureToken(port);
  const peer = await connectWebSocket({
    port,
    protocol: `${CLI_PROTOCOL_PREFIX}${token}`,
    timeoutMs: timeoutMs > 0 ? Math.min(timeoutMs, 2000) : 2000,
    signal
  });
  const mayTranscribe = mayStartTranscription(command, options);
  if ((command === "remote-bound" || command === "remote-instances") && !peer.remoteBinding) {
    peer.close();
    throw createVersionMismatchError("本机 Daemon 不支持远程实例和账号绑定，请求未发送。", {
      reason: "missing-remote-binding", port,
      repairHint: "请等待现有任务结束，再更新并重启本机 Daemon 和扩展。"
    });
  }
  if (!peer.readOnlySubtitles && needsReadOnlySubtitles(command, options)) {
    peer.close();
    throw createVersionMismatchError("本机 Daemon 未声明只读字幕能力，为避免自动转写，未发送读取请求。", {
      reason: "missing-read-only-subtitles", port,
      repairHint: "请等待现有任务结束，再更新并重启本机 Daemon 和扩展。"
    });
  }
  if (usesTranscriptionTask(command, options) && !peer.asrTasks) {
    peer.close();
    throw createVersionMismatchError("本机 Daemon 不支持异步转写，请求未发送。", {
      reason: "missing-asr-tasks", port,
      repairHint: "请先等待现有任务结束，再更新并重启本机 Daemon 和扩展。"
    });
  }
  if (mayTranscribe && !peer.asrGuard) {
    peer.close();
    throw createVersionMismatchError("本机 Daemon 未启用转写防重派保护，请求未发送。", {
      reason: "missing-asr-guard", port,
      repairHint: "请先等待现有任务结束，再更新并重启本机 Daemon 和扩展。"
    });
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let sent = false;
    const id = randomBytes(12).toString("hex");
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      peer.close();
      if (sent && mayTranscribe) reject(unknownTranscriptionError());
      else reject(signal.reason instanceof Error ? signal.reason : new Error("请求已取消"));
    };
    const timer = timeoutMs > 0 ? setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      peer.close();
      reject(mayTranscribe ? unknownTranscriptionError() : attachBridgeErrorMeta(new Error("等待本地 Bridge 响应超时"), {
        error_code: BRIDGE_ERROR_CODES.TIMEOUT,
        retryable: true
      }));
    }, timeoutMs) : null;
    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    peer.onMessage = (message) => {
      if (message?.type !== "response" || message.id !== id) return;
      if (settled) return;
      settled = true;
      cleanup();
      peer.close();
      if (message.ok) {
        resolve(includeAsrGuard && command === "status"
          ? {
              ...message.result, asrGuard: peer.asrGuard, asrTasks: peer.asrTasks,
              remoteBinding: peer.remoteBinding, readOnlySubtitles: peer.readOnlySubtitles
            }
          : message.result);
      } else {
        reject(attachBridgeErrorMeta(new Error(String(message.error || "桥接命令执行失败")), {
          ...message,
          remote: true
        }));
      }
    };
    peer.onClose = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(mayTranscribe ? unknownTranscriptionError() : attachBridgeErrorMeta(new Error("本地 Bridge 连接已断开"), {
        error_code: BRIDGE_ERROR_CODES.INTERNAL_ERROR,
        retryable: true
      }));
    };
    peer.sendJSON({ type: "request", id, command, ...(options ? { options } : {}) });
    sent = true;
  });
}

function isLegacyMultiPointResponse(frames, requestedTimes, spanSeconds) {
  if (!Array.isArray(requestedTimes) || requestedTimes.length <= 1) return false;
  if (frames.some((frame) => typeof frame?.anchorTime === "number" && Number.isFinite(frame.anchorTime))) {
    return false;
  }
  const targetTolerance = Math.max(spanSeconds, 0.5);
  const currentTolerance = Math.max(spanSeconds + 0.5, 2.5);
  const hasUncoveredPoint = requestedTimes.slice(1).some((target) => !frames.some((frame) => (
    Math.abs(Number(frame?.targetTime) - target) <= targetTolerance
    || Math.abs(Number(frame?.currentTime) - target) <= currentTolerance
  )));
  if (hasUncoveredPoint) return true;
  if (spanSeconds === 0 && frames.length > requestedTimes.length) {
    const first = requestedTimes[0];
    if (frames.every((frame) => Math.abs(Number(frame?.targetTime) - first) <= 2.5)) {
      return true;
    }
  }
  return false;
}

export async function executeFrameRequest(
  executeDaemon,
  { target = {}, daemonOptions, requestedTimes, spanSeconds = 0, maxFrames }
) {
  let result = await executeDaemon("frame", daemonOptions);
  const isSheetMode =
    daemonOptions?.mode === "storyboard" ||
    daemonOptions?.mode === "slides" ||
    daemonOptions?.mode === "peaks";
  if (
    !isSheetMode
    && !result?.contactSheet
    && requestedTimes
    && requestedTimes.length > 1
    && isLegacyMultiPointResponse(Array.isArray(result?.frames) ? result.frames : [], requestedTimes, spanSeconds)
  ) {
    let firstValidated;
    try {
      firstValidated = (Array.isArray(result?.frames) ? result.frames : []).map((frame, index) => validateFrameData(frame, index));
    } catch (error) {
      error.remote = true;
      throw error;
    }
    const collected = [];
    if (firstValidated.length > 0) {
      if (spanSeconds === 0) {
        collected.push(selectClosestFrame(firstValidated, requestedTimes[0]));
      } else {
        collected.push(...firstValidated.map((frame) => ({ ...frame, anchorTime: requestedTimes[0] })));
      }
    }
    for (const targetTime of requestedTimes.slice(1)) {
      if (collected.length >= maxFrames) break;
      const pointResult = await executeDaemon("frame", {
        ...target,
        times: [targetTime],
        targetTime,
        spanSeconds,
        ...(daemonOptions?.detail !== undefined ? { detail: daemonOptions.detail } : {})
      });
      let pointFrames;
      try {
        pointFrames = (Array.isArray(pointResult?.frames) ? pointResult.frames : []).map((frame, index) => validateFrameData(frame, index));
      } catch (error) {
        error.remote = true;
        throw error;
      }
      if (pointFrames.length === 0) continue;
      if (spanSeconds === 0) {
        collected.push(selectClosestFrame(pointFrames, targetTime));
      } else {
        collected.push(...pointFrames.map((frame) => ({ ...frame, anchorTime: targetTime })));
      }
    }
    result = { ...result, frames: collected.slice(0, maxFrames) };
  }
  return result;
}

function externalCommandTimeout(command, options) {
  if (command === "pair" || (command === "status" && !options?.wait)) return 2500;
  return 0;
}

export function createAdaptiveBridgeClient({
  port = configuredPort(),
  graceMs = configuredGraceMs(),
  shutdownGraceMs = DEFAULT_SHUTDOWN_GRACE_MS,
  frameTimeoutMs = DEFAULT_FRAME_TIMEOUT_MS,
  resolveAgentToken,
  onHandshakeFailure
} = {}) {
  let embedded = null;
  let mode = "idle";
  let closed = false;
  let startingPromise = null;
  let verifiedExternal = false;

  const tryBindEmbedded = async () => {
    if (closed) return false;
    if (embedded) return true;
    if (startingPromise) return startingPromise;
    startingPromise = (async () => {
      try {
        const handle = await createDaemon({
          port,
          extensionGraceMs: graceMs,
          frameTimeoutMs,
          idleMs: 0,
          exitOnIdle: false,
          resolveAgentToken,
          onHandshakeFailure
        });
        if (closed) {
          await handle.close();
          return false;
        }
        embedded = handle;
        mode = "embedded";
        return true;
      } catch (error) {
        if (error?.code === "EADDRINUSE") {
          mode = "external";
          return false;
        }
        throw error;
      } finally {
        startingPromise = null;
      }
    })();
    return startingPromise;
  };

  const start = async () => {
    if (closed) throw new Error("Bridge 客户端已关闭");
    await tryBindEmbedded();
    return mode;
  };

  const executeExternal = async (command, options, signal) => {
    if (!verifiedExternal) {
      const ensured = await ensureCompatibleDaemon({ port, graceMs: shutdownGraceMs, signal });
      if (ensured.action === "spawn") {
        const claimed = await tryBindEmbedded();
        if (claimed && embedded) {
          return embedded.executeLocal(command, options, { signal });
        }
        const rechecked = await ensureCompatibleDaemon({ port, graceMs: shutdownGraceMs, signal });
        if (rechecked.action === "compatible") {
          verifiedExternal = true;
          if (command === "status" && !options?.wait && rechecked.status) {
            return rechecked.status;
          }
        }
      } else {
        verifiedExternal = true;
        if (command === "status" && !options?.wait && ensured.status) {
          return ensured.status;
        }
      }
    }
    return requestDaemon(command, {
      port,
      options,
      timeoutMs: externalCommandTimeout(command, options),
      signal
    });
  };

  const execute = async (command, options, signal) => {
    if (closed) throw new Error("Bridge 客户端已关闭");
    if (mode === "idle") {
      await tryBindEmbedded();
    }
    if (embedded) {
      return embedded.executeLocal(command, options, { signal });
    }
    try {
      return await executeExternal(command, options, signal);
    } catch (error) {
      if (closed || !canRetryDaemonConnection(error) || signal?.aborted) {
        throw error;
      }
      verifiedExternal = false;
      const claimed = await tryBindEmbedded();
      if (claimed && embedded) {
        return embedded.executeLocal(command, options, { signal });
      }
      return executeExternal(command, options, signal);
    }
  };

  const getDiagnostics = () => ({
    mode: closed ? "closed" : mode,
    port,
    ...(embedded ? embedded.getDiagnostics() : { extensionCount: null, lastHandshakeFailure: null })
  });

  const close = async () => {
    closed = true;
    mode = "closed";
    if (startingPromise) {
      try {
        await startingPromise;
      } catch {
      }
    }
    if (embedded) {
      const handle = embedded;
      embedded = null;
      await handle.close();
    }
  };

  return {
    start,
    execute,
    getDiagnostics,
    close
  };
}
