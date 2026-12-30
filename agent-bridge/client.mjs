import { randomBytes } from "node:crypto";
import { configuredGraceMs, configuredPort, ensureToken } from "./auth.mjs";
import { CLI_PROTOCOL_PREFIX, DEFAULT_FRAME_TIMEOUT_MS } from "./constants.mjs";
import { createDaemon } from "./daemon.mjs";
import { attachBridgeErrorMeta, BRIDGE_ERROR_CODES } from "./error-envelope.mjs";
import { selectClosestFrame, validateFrameData } from "./formatting.mjs";
import { connectWebSocket } from "./ws.mjs";

export async function requestDaemon(
  command,
  { port = configuredPort(), timeoutMs = 8000, options = undefined, signal = undefined } = {}
) {
  const token = ensureToken(port);
  const peer = await connectWebSocket({
    port,
    protocol: `${CLI_PROTOCOL_PREFIX}${token}`,
    timeoutMs: timeoutMs > 0 ? Math.min(timeoutMs, 2000) : 2000,
    signal
  });
  return new Promise((resolve, reject) => {
    let settled = false;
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
      reject(signal.reason instanceof Error ? signal.reason : new Error("请求已取消"));
    };
    const timer = timeoutMs > 0 ? setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      peer.close();
      reject(attachBridgeErrorMeta(new Error("等待本地 Bridge 响应超时"), {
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
        resolve(message.result);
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
      reject(attachBridgeErrorMeta(new Error("本地 Bridge 连接已断开"), {
        error_code: BRIDGE_ERROR_CODES.INTERNAL_ERROR,
        retryable: true
      }));
    };
    peer.sendJSON({ type: "request", id, command, ...(options ? { options } : {}) });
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
  frameTimeoutMs = DEFAULT_FRAME_TIMEOUT_MS,
  resolveAgentToken,
  onHandshakeFailure
} = {}) {
  let embedded = null;
  let mode = "idle";
  let closed = false;
  let startingPromise = null;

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

  const execute = async (command, options, signal) => {
    if (closed) throw new Error("Bridge 客户端已关闭");
    if (mode === "idle") {
      await tryBindEmbedded();
    }
    if (embedded) {
      return embedded.executeLocal(command, options, { signal });
    }
    try {
      return await requestDaemon(command, {
        port,
        options,
        timeoutMs: externalCommandTimeout(command, options),
        signal
      });
    } catch (error) {
      if (closed || error?.remote || signal?.aborted) throw error;
      const claimed = await tryBindEmbedded();
      if (claimed && embedded) {
        return embedded.executeLocal(command, options, { signal });
      }
      return requestDaemon(command, {
        port,
        options,
        timeoutMs: externalCommandTimeout(command, options),
        signal
      });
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
