import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import {
  computeAgentClientProof,
  computeAgentServerAck,
  computePairingClientProof,
  computePairingServerProof,
  configuredGraceMs,
  configuredPort,
  createPairingKeyPair,
  derivePairingKeys,
  encryptPairedAgentToken,
  ensureAgentToken,
  ensureToken,
  formatPairingCode,
  generatePairingCode,
  isValidEcdhPublicKeyHex,
  tokensEqual
} from "./auth.mjs";
import {
  ALLOWED_BRIDGE_COMMANDS,
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_VERSION,
  DEFAULT_EXTENSION_GRACE_MS,
  DEFAULT_FRAME_TIMEOUT_MS,
  DEFAULT_IDLE_MS,
  DEFAULT_SHUTDOWN_GRACE_MS,
  EXTENSION_HANDSHAKE_TIMEOUT_MS,
  EXTENSION_OFFLINE_ERROR,
  HOST,
  PAIRING_MAX_ATTEMPTS,
  PAIRING_STEP_TIMEOUT_MS,
  PAIRING_WINDOW_TTL_MS,
  REMOTE_VIDEO_COMMANDS
} from "./constants.mjs";
import {
  attachBridgeErrorMeta,
  BRIDGE_ERROR_CODES,
  buildBridgeErrorEnvelope,
  buildOfflineExtensionErrorMessage,
  buildOfflineExtensionHint
} from "./error-envelope.mjs";
import {
  createHostCommandRouter,
  HOST_BRIDGE_CAPABILITIES
} from "./host-router.mjs";
import { createExtensionRouter } from "./instance-router.mjs";
import { mayStartTranscription, needsReadOnlySubtitles, resolveBridgeAction, unknownTranscriptionError, usesTranscriptionTask } from "./asr-dispatch.mjs";
import { isExplicitYouTubeVideo } from "./remote-binding.mjs";
import { createTranscriptionTasks, onTaskProgress } from "./transcription-tasks.mjs";
import { classifyBridgeTarget } from "./target-input.mjs";
import { isLoopback, selectRole, WebSocketPeer } from "./ws.mjs";

const WEB_SECURITY_ERROR_RE = /安全策略拦截|URL 格式无效|仅允许抓取公网|内嵌凭据|URL 缺少主机名|不支持抓取非文本|重定向次数/;
const BOUND_COMMANDS = new Set(["remote-video", "tabs", "collections", "parts", "search-parts", "task-status"]);

function isRemoteVideoRequest(options) {
  return REMOTE_VIDEO_COMMANDS.has(options?.command) &&
    typeof options.remote?.allowPrivate === "boolean" && typeof options.remote.allowTranscribe === "boolean";
}

function resolveOfflineTarget(command, options) {
  if (command !== "fetch" && command !== "subtitles") return null;
  if (options?.tabId !== undefined) return null;
  const raw = typeof options?.bvid === "string" ? options.bvid.trim() : "";
  if (!raw) return null;
  const kind = classifyBridgeTarget(raw);
  if (kind === "bili-video" || kind === "youtube-video" || kind === "bili-short-link") {
    return { mode: "video", target: raw, kind };
  }
  if (kind === "web-url") {
    return command === "fetch"
      ? { mode: "web", target: raw, kind }
      : { mode: "invalid-web-for-subtitles", target: raw, kind };
  }
  if (kind === "bili-auth-video") {
    return { mode: "blocked", reasonKey: "bili-auth-video" };
  }
  if (kind === "bili-article") {
    return { mode: "blocked", reasonKey: "bili-article" };
  }
  return null;
}

function buildOfflineUnavailableEnvelope(command, reasonKey) {
  if (command === "status") {
    return buildBridgeErrorEnvelope(EXTENSION_OFFLINE_ERROR, {
      extensionOnline: false,
      extra: { extensionOnline: false, requiresExtension: true }
    });
  }
  const effectiveKey = reasonKey || (command === "fetch" || command === "subtitles" ? "active-tab" : command);
  return buildBridgeErrorEnvelope(buildOfflineExtensionErrorMessage(effectiveKey), {
    defaultCode: BRIDGE_ERROR_CODES.AUTH_REQUIRED,
    extensionOnline: false,
    repairHint: buildOfflineExtensionHint(effectiveKey),
    extra: { extensionOnline: false, requiresExtension: true }
  });
}

function daemonStatus(command, extensionOnline) {
  return {
    ok: true,
    command,
    bridgeOnline: true,
    extensionOnline: Boolean(extensionOnline),
    daemonPid: process.pid,
    bridgeVersion: BRIDGE_VERSION,
    protocolVersion: BRIDGE_PROTOCOL_VERSION
  };
}

function createRemoteError(message, meta = {}) {
  return attachBridgeErrorMeta(new Error(message), {
    ...meta,
    remote: true
  });
}

export async function createDaemon({
  port = configuredPort(),
  token = ensureToken(port),
  agentToken,
  resolveAgentToken,
  frameTimeoutMs = DEFAULT_FRAME_TIMEOUT_MS,
  extensionGraceMs = configuredGraceMs(),
  pairingTtlMs = PAIRING_WINDOW_TTL_MS,
  idleMs,
  exitOnIdle = true,
  shutdownGraceMs = DEFAULT_SHUTDOWN_GRACE_MS,
  onShutdown,
  onHandshakeFailure,
  mcpConfigPath,
  mcpHub,
  hostFetchImpl,
  hostDnsLookup,
  hostRawRequest,
  danmakuLimit = 80,
  mcpKillGraceMs,
  mcpServerIdleMs
} = {}) {
  const hostRouter = createHostCommandRouter({
    mcpConfigPath,
    mcpHub,
    fetchImpl: hostFetchImpl,
    dnsLookup: hostDnsLookup,
    rawRequest: hostRawRequest,
    killGraceMs: mcpKillGraceMs,
    serverIdleMs: mcpServerIdleMs
  });
  const resolvedIdleMs = idleMs !== undefined
    ? Number(idleMs)
    : Number(process.env.BILISCRIPT_BRIDGE_IDLE_MS || DEFAULT_IDLE_MS);
  const resolvedPairingTtlMs = Number.isFinite(pairingTtlMs) && pairingTtlMs > 0
    ? pairingTtlMs
    : PAIRING_WINDOW_TTL_MS;
  const effectiveResolveAgentToken = typeof resolveAgentToken === "function"
    ? resolveAgentToken
    : () => (agentToken !== undefined ? agentToken : ensureAgentToken());
  if (typeof resolveAgentToken !== "function" && agentToken === undefined) {
    ensureAgentToken();
  }
  const graceMs = Number.isFinite(extensionGraceMs) && extensionGraceMs >= 0
    ? extensionGraceMs
    : DEFAULT_EXTENSION_GRACE_MS;
  const graceDeadline = Date.now() + graceMs;
  const extensionSessions = new Set();
  let hasSeenExtension = false;
  let graceExpired = graceMs === 0;
  let graceTimer = null;
  let lastActivity = Date.now();
  let sequence = 0;
  let activeRequests = 0;
  let lastHandshakeFailure = null;
  let activePairing = null;
  let closingPromise = null;
  let shuttingDown = false;
  let shutdownPromise = null;
  const clients = new Set();
  const waitingRequests = [];

  const inFlightCount = () => activeRequests + waitingRequests.length + hostRouter.getActiveCount();

  const resolveShutdownGraceMs = (raw) => {
    const fallback = Number.isFinite(shutdownGraceMs) && shutdownGraceMs >= 0
      ? shutdownGraceMs
      : DEFAULT_SHUTDOWN_GRACE_MS;
    if (raw === undefined || raw === null) return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return fallback;
    return Math.min(Math.floor(parsed), 30000);
  };

  const getActivePairing = () => {
    if (!activePairing) return null;
    if (Date.now() >= activePairing.expiresAt || activePairing.attemptsLeft <= 0) {
      activePairing = null;
      return null;
    }
    return activePairing;
  };

  const startPairing = ({ force = false } = {}) => {
    lastActivity = Date.now();
    const existing = getActivePairing();
    const record = !force && existing
      ? existing
      : (activePairing = {
          code: generatePairingCode(),
          expiresAt: Date.now() + resolvedPairingTtlMs,
          attemptsLeft: PAIRING_MAX_ATTEMPTS
        });
    const ttlMs = Math.max(0, record.expiresAt - Date.now());
    return {
      ok: true,
      command: "pair",
      bridgeOnline: true,
      extensionOnline: router.sessionCount() > 0,
      daemonPid: process.pid,
      bridgeVersion: BRIDGE_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION,
      pairingCode: record.code,
      formattedCode: formatPairingCode(record.code),
      expiresAt: record.expiresAt,
      ttlMs,
      attemptsLeft: record.attemptsLeft
    };
  };
  const server = http.createServer((request, response) => {
    if (
      request.method === "GET" &&
      (request.url === "/health" || request.url?.startsWith("/health?")) &&
      isLoopback(request.socket)
    ) {
      response.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({
        ok: true,
        service: "biliscript-agent-bridge",
        bridgeVersion: BRIDGE_VERSION,
        protocolVersion: BRIDGE_PROTOCOL_VERSION
      }));
      return;
    }
    response.writeHead(426, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ ok: false, error: "WebSocket upgrade required" }));
  });

  const respondToCli = (client, id, payload) => {
    if (!clients.has(client)) return;
    client.sendJSON({ type: "response", id, ...payload });
  };

  const requestTimeoutMs = (command) =>
    command === "status"
      ? 1500
      : command === "tabs"
        ? 6000
        : command === "open"
          ? 15000
          : command === "collections"
            ? 20000
            : command === "frame"
              ? frameTimeoutMs
              : 0;

  const sendExtensionRequest = (session, command, options) => {
    if (!router.hasSession(session)) {
      const error = attachBridgeErrorMeta(new Error("扩展连接已断开"), {
        error_code: BRIDGE_ERROR_CODES.AUTH_REQUIRED,
        retryable: false
      });
      error.extensionDisconnected = true;
      return Promise.reject(error);
    }
    if (!session.readOnlySubtitles && needsReadOnlySubtitles(command, options)) {
      return Promise.reject(attachBridgeErrorMeta(new Error("扩展未声明只读字幕能力，为避免自动转写，未发送读取请求。"), {
        error_code: BRIDGE_ERROR_CODES.INTERNAL_ERROR,
        retryable: false,
        repair_hint: "请更新 BiliScript 扩展，刷新已打开的视频页并重新连接本机 Bridge。"
      }));
    }
    return new Promise((resolve, reject) => {
      const requestId = `${process.pid}-${++sequence}-${randomBytes(6).toString("hex")}`;
      const resolved = resolveBridgeAction(command, options);
      const timeoutMs = command === "remote-identity" ? 3000 : requestTimeoutMs(resolved.action);
      const timer = timeoutMs > 0 ? setTimeout(() => {
        session.pending.delete(requestId);
        reject(attachBridgeErrorMeta(new Error(
          resolved.action === "tabs"
            ? "等待扩展标签页快照超时"
            : resolved.action === "frame"
              ? `视频截帧超时（${frameTimeoutMs} 毫秒）`
              : "等待扩展响应超时"
        ), {
          error_code: BRIDGE_ERROR_CODES.TIMEOUT,
          retryable: true
        }));
      }, timeoutMs) : null;
      session.pending.set(requestId, {
        resolve, reject, timer, mayTranscribe: mayStartTranscription(command, options),
        onProgress: resolved.options?.[onTaskProgress]
      });
      const request = options?.remote && REMOTE_VIDEO_COMMANDS.has(command)
        ? { command: "remote-video", options: { ...options, command } }
        : { command, ...(options ? { options } : {}) };
      session.peer.sendJSON({ type: "request", id: requestId, ...request });
    });
  };

  const router = createExtensionRouter({ sendRequest: sendExtensionRequest });

  const resolveStatusPayload = async () => {
    const routerStatus = await router.resolveStatus();
    return {
      ...daemonStatus("status", routerStatus.extensionOnline),
      ...routerStatus,
      ...(shuttingDown ? { shuttingDown: true } : {})
    };
  };

  const trackDispatch = async (respond, execute) => {
    activeRequests += 1;
    try {
      await execute();
    } catch (error) {
      const extensionOnline = error?.extensionOnline !== false && router.sessionCount() > 0;
      respond(buildBridgeErrorEnvelope(error, {
        fallbackMessage: "扩展执行桥接命令失败",
        extensionOnline: extensionOnline ? undefined : false,
        extra: extensionOnline ? undefined : { extensionOnline: false }
      }));
    } finally {
      lastActivity = Date.now();
      activeRequests -= 1;
    }
  };

  const dispatchWithResponder = (respond, command, options) => {
    if (command === "status") {
      void resolveStatusPayload().then((result) => {
        respond({ ok: true, result });
      });
      return;
    }
    void trackDispatch(respond, async () => {
      const result = await router.executeCommand(command, options);
      respond({
        ok: true,
        result: { ...daemonStatus(command, router.sessionCount() > 0), ...result }
      });
    });
  };

  const flushWaitingRequests = () => {
    if (router.sessionCount() === 0 || waitingRequests.length === 0) return;
    const queued = waitingRequests.splice(0, waitingRequests.length);
    lastActivity = Date.now();
    for (const item of queued) {
      if (!item.isAlive()) continue;
      item.onDispatched?.();
      dispatchWithResponder(item.respond, item.command, item.options);
    }
  };

  const executeLocalPublicFetch = (respond, command, options, targetInfo, isAlive = () => true) => {
    const finish = (payload) => {
      if (isAlive()) respond(payload);
    };
    if (targetInfo.mode === "web") {
      if (options?.from !== undefined || options?.to !== undefined) {
        finish(buildBridgeErrorEnvelope("读取公开网页时请只传链接，去掉视频时间范围。", {
          defaultCode: BRIDGE_ERROR_CODES.INVALID_URL
        }));
        return;
      }
      activeRequests += 1;
      void hostRouter.execute("web.fetch", { url: targetInfo.target })
        .then((page) => {
          lastActivity = Date.now();
          finish({
            ok: true,
            result: {
              ...daemonStatus("fetch", router.sessionCount() > 0),
              fallback: "local-public",
              untrusted_content: true,
              webPage: {
                url: page.url,
                title: page.title,
                contentType: page.contentType,
                content: page.text,
                totalChars: page.totalChars,
                returnedChars: page.returnedChars,
                truncated: page.truncated,
                ...(page.nextOffset !== null ? { nextOffset: page.nextOffset } : {})
              }
            }
          });
        })
        .catch((error) => {
          lastActivity = Date.now();
          const message = String(error?.message || "抓取公开网页失败");
          const isInvalid = WEB_SECURITY_ERROR_RE.test(message);
          finish(buildBridgeErrorEnvelope(error, {
            fallbackMessage: "抓取公开网页失败",
            defaultCode: isInvalid ? BRIDGE_ERROR_CODES.INVALID_URL : BRIDGE_ERROR_CODES.INTERNAL_ERROR,
            extra: {
              fallback: "local-public",
              ...(router.sessionCount() > 0 ? {} : { extensionOnline: false })
            }
          }));
        })
        .finally(() => {
          activeRequests = Math.max(0, activeRequests - 1);
        });
      return;
    }

    activeRequests += 1;
    void hostRouter.execute("video.publicSubtitles", {
      url: targetInfo.target, requireExactTarget: Boolean(options?.remote)
    }, {
      danmakuLimit: command === "fetch" ? danmakuLimit : undefined
    })
      .then((raw) => {
        lastActivity = Date.now();
        const items = Array.isArray(raw?.subtitle?.items) ? raw.subtitle.items : [];
        if (items.length === 0) {
          if (command === "subtitles") {
            const noSubError = attachBridgeErrorMeta(
              new Error(buildOfflineExtensionErrorMessage("no-public-subtitles")),
              {
                error_code: BRIDGE_ERROR_CODES.NO_SUBTITLE,
                retryable: false,
                extensionOnline: false,
                requiresExtension: true,
                fallback: "local-public",
                subtitleStatus: "missing",
                video: raw.video,
                untrusted_content: true
              }
            );
            finish(buildBridgeErrorEnvelope(noSubError, {
              repairHint: buildOfflineExtensionHint("no-public-subtitles"),
              extra: {
                extensionOnline: false,
                requiresExtension: true,
                fallback: "local-public",
                subtitleStatus: "missing",
                site: raw.site,
                bvid: raw.video?.bvid,
                cid: raw.video?.cid,
                video: raw.video,
                untrusted_content: true
              }
            }));
            return;
          }
          finish({
            ok: true,
            result: {
              ...daemonStatus("fetch", false),
              fallback: "local-public",
              extensionOnline: false,
              requiresExtension: true,
              untrusted_content: true,
              subtitleStatus: "missing",
              repair_hint: buildOfflineExtensionHint("no-public-subtitles"),
              site: raw.site,
              bvid: raw.video?.bvid,
              cid: raw.video?.cid,
              video: raw.video,
              ...(raw.pages?.length > 1 ? { pages: raw.pages } : {}),
              ...(raw.chapters?.length ? { chapters: raw.chapters } : {}),
              subtitle: {
                source: "none",
                trackId: "",
                language: "",
                status: "missing",
                items: []
              },
              ...(raw.availableTracks?.length ? { availableTracks: raw.availableTracks } : {}),
              commentsStatus: "disabled",
              ...(raw.danmaku ? { danmaku: raw.danmaku } : {})
            }
          });
          return;
        }
        finish({
          ok: true,
          result: {
            ...daemonStatus(command, false),
            fallback: "local-public",
            extensionOnline: false,
            untrusted_content: true,
            site: raw.site,
            bvid: raw.video?.bvid,
            cid: raw.video?.cid,
            video: raw.video,
            ...(raw.pages?.length > 1 ? { pages: raw.pages } : {}),
            ...(raw.chapters?.length ? { chapters: raw.chapters } : {}),
            subtitle: raw.subtitle,
            ...(raw.availableTracks?.length ? { availableTracks: raw.availableTracks } : {}),
            ...(command === "fetch" ? { commentsStatus: "disabled" } : {}),
            ...(raw.danmaku ? { danmaku: raw.danmaku } : {})
          }
        });
      })
      .catch((error) => {
        lastActivity = Date.now();
        const needsExt = error?.requiresExtension === true;
        const reasonKey = error?.reason === "bili-article"
          ? "bili-article"
          : error?.reason === "bili-auth-video"
            ? "bili-auth-video"
            : needsExt
              ? "auth-required"
              : undefined;
        finish(buildBridgeErrorEnvelope(error, {
          fallbackMessage: "离线读取公开视频字幕失败",
          extensionOnline: needsExt ? false : undefined,
          ...(reasonKey ? { repairHint: buildOfflineExtensionHint(reasonKey) } : {}),
          extra: {
            extensionOnline: false,
            fallback: "local-public",
            ...(needsExt ? { requiresExtension: true } : {})
          }
        }));
      })
      .finally(() => {
        activeRequests = Math.max(0, activeRequests - 1);
      });
  };

  const handleOfflineRequest = (command, options, respond, isAlive = () => true) => {
    const resolved = resolveOfflineTarget(command, options);
    if (resolved?.mode === "video" || resolved?.mode === "web") {
      executeLocalPublicFetch(respond, command, options, resolved, isAlive);
      return;
    }
    if (resolved?.mode === "invalid-web-for-subtitles") {
      if (isAlive()) {
        respond(buildBridgeErrorEnvelope("读取公开网页正文请使用 biliscript_fetch（CLI: fetch），subtitles 仅支持视频目标。", {
          defaultCode: BRIDGE_ERROR_CODES.INVALID_URL
        }));
      }
      return;
    }
    if (isAlive()) {
      respond(buildOfflineUnavailableEnvelope(command, resolved?.mode === "blocked" ? resolved.reasonKey : undefined));
    }
  };

  const failWaitingRequests = (message = EXTENSION_OFFLINE_ERROR) => {
    graceExpired = true;
    graceTimer = null;
    if (waitingRequests.length === 0) return;
    lastActivity = Date.now();
    const isOffline = message === EXTENSION_OFFLINE_ERROR;
    const queued = waitingRequests.splice(0, waitingRequests.length);
    if (isOffline) {
      for (const item of queued) {
        if (!item.isAlive()) continue;
        item.onDispatched?.();
        handleOfflineRequest(item.command, item.options, item.respond, item.isAlive);
      }
      return;
    }
    const envelope = buildBridgeErrorEnvelope(message, {
      defaultCode: BRIDGE_ERROR_CODES.INTERNAL_ERROR
    });
    for (const item of queued) {
      if (!item.isAlive()) continue;
      item.onDispatched?.();
      item.respond(envelope);
    }
  };

  const beginShutdown = (rawGraceMs) => {
    if (shutdownPromise) return shutdownPromise;
    shuttingDown = true;
    const drainGraceMs = resolveShutdownGraceMs(rawGraceMs);
    shutdownPromise = (async () => {
      const deadline = Date.now() + drainGraceMs;
      while (inFlightCount() > 0 && Date.now() < deadline) {
        const remainingMs = Math.max(1, Math.min(25, deadline - Date.now()));
        await new Promise((resolve) => setTimeout(resolve, remainingMs));
      }
      const remainingRequests = inFlightCount();
      const drained = remainingRequests === 0;
      const result = {
        ...daemonStatus("shutdown", router.sessionCount() > 0),
        shuttingDown: true,
        drained,
        remainingRequests
      };
      setTimeout(() => {
        server.emit("shutdown", { drained, remainingRequests });
        void close().finally(() => {
          onShutdown?.({ drained, remainingRequests });
        });
      }, 25);
      return result;
    })();
    return shutdownPromise;
  };

  const tasks = createTranscriptionTasks((options, respond) =>
    queueOrDispatch("transcribe", options, respond, () => true)
  );

  const dispatchBound = async (request, respond, isAlive, onDispatched) => {
    const { command, options } = request ?? {};
    const binding = { instanceId: request?.binding?.instanceId, mid: request?.binding?.mid };
    if (!BOUND_COMMANDS.has(command) || (command === "remote-video" && !isRemoteVideoRequest(options))) {
      respond(buildBridgeErrorEnvelope("远程绑定请求缺少有效的命令或权限。", { defaultCode: BRIDGE_ERROR_CODES.INVALID_URL }));
      return;
    }
    const verify = youtube => router.resolveBoundSession(binding, youtube);
    if (command === "task-status") {
      respond(await tasks.status(options, binding, verify));
      return;
    }
    const youtube = isExplicitYouTubeVideo(command, options);
    const session = await verify(youtube);
    if (!isAlive()) return;
    onDispatched?.();
    const execute = target => router.executeBound(session, binding, command, target);
    if (usesTranscriptionTask(command, options)) {
      const reply = payload => {
        if (!options.wait_seconds || payload.result?.status !== "running") return respond(payload);
        void trackDispatch(respond, async () => {
          const current = await verify(youtube).catch(() => null);
          if (current !== session) throw unknownTranscriptionError();
          respond(payload);
        });
      };
      tasks.start(options, reply, {
        binding, youtube,
        dispatch: (target, reply) => trackDispatch(reply, async () => reply({ ok: true, result: await execute(target) }))
      });
      return;
    }
    respond({ ok: true, result: await execute(options) });
  };

  const submitBridgeRequest = ({
    command,
    options,
    respond,
    isAlive = () => true,
    onDispatched
  }) => {
    lastActivity = Date.now();
    if (command === "shutdown") {
      const alreadyShuttingDown = shuttingDown;
      void beginShutdown(options?.graceMs).then((result) => {
        if (isAlive()) {
          respond({
            ok: true,
            result: alreadyShuttingDown ? { ...result, alreadyShuttingDown: true } : result
          });
        }
      });
      return null;
    }
    if (command === "status" && !options?.wait) {
      void resolveStatusPayload().then((result) => {
        if (isAlive()) respond({ ok: true, result });
      });
      return null;
    }
    if (shuttingDown) {
      respond(buildBridgeErrorEnvelope("本地 Bridge 正在平滑重启，请稍后重试", {
        defaultCode: BRIDGE_ERROR_CODES.INTERNAL_ERROR,
        retryable: true
      }));
      return null;
    }
    if (command === "pair") {
      respond({ ok: true, result: startPairing({ force: options?.force === true }) });
      return null;
    }
    if (command === "remote-instances") {
      void trackDispatch(respond, async () => respond({ ok: true, result: await router.executeCommand(command) }));
      return null;
    }
    if (command === "remote-bound") {
      void trackDispatch(respond, () => dispatchBound(options, respond, isAlive, onDispatched));
      return null;
    }
    if (command === "remote-video") {
      if (!isRemoteVideoRequest(options)) {
        respond(buildBridgeErrorEnvelope("远程视频请求缺少有效的命令或权限。", { defaultCode: BRIDGE_ERROR_CODES.INVALID_URL }));
        return null;
      }
      command = options.command;
    }
    if (command === "task-status") {
      void trackDispatch(respond, async () => respond(await tasks.status(options)));
      return null;
    }
    if (usesTranscriptionTask(command, options)) {
      onDispatched?.();
      tasks.start(options, respond);
      return null;
    }
    if (!ALLOWED_BRIDGE_COMMANDS.includes(command)) {
      respond(buildBridgeErrorEnvelope("未知命令", { defaultCode: BRIDGE_ERROR_CODES.INVALID_URL }));
      return null;
    }
    return queueOrDispatch(command, options, respond, isAlive, onDispatched);
  };

  function queueOrDispatch(command, options, respond, isAlive, onDispatched) {
    if (router.sessionCount() === 0) {
      const remainingGraceMs = hasSeenExtension || graceExpired ? 0 : graceDeadline - Date.now();
      if (remainingGraceMs > 0) {
        const entry = {
          command,
          options,
          respond,
          isAlive,
          onDispatched
        };
        waitingRequests.push(entry);
        if (!graceTimer) {
          graceTimer = setTimeout(() => failWaitingRequests(EXTENSION_OFFLINE_ERROR), remainingGraceMs);
        }
        server.emit("waiting-for-extension", command);
        return () => {
          const idx = waitingRequests.indexOf(entry);
          if (idx >= 0) waitingRequests.splice(idx, 1);
        };
      }
      graceExpired = true;
      handleOfflineRequest(command, options, respond, isAlive);
      return null;
    }
    const onlineTarget = resolveOfflineTarget(command, options);
    if (onlineTarget?.mode === "web") {
      executeLocalPublicFetch(respond, command, options, onlineTarget, isAlive);
      return null;
    }
    onDispatched?.();
    dispatchWithResponder(respond, command, options);
    return null;
  }

  const executeLocal = (command, options, { signal } = {}) => {
    if (signal?.aborted) {
      lastActivity = Date.now();
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("请求已取消"));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      let cancelWaiting = null;
      let dispatched = false;
      const cleanupAbort = () => {
        if (signal) signal.removeEventListener("abort", onAbort);
      };
      const finish = (payload) => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        if (payload.ok) {
          resolve(payload.result);
        } else {
          reject(createRemoteError(String(payload.error || "桥接命令执行失败"), payload));
        }
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        cancelWaiting?.();
        cancelWaiting = null;
        if (dispatched && mayStartTranscription(command, options)) reject(unknownTranscriptionError());
        else reject(signal.reason instanceof Error ? signal.reason : new Error("请求已取消"));
      };
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      cancelWaiting = submitBridgeRequest({
        command,
        options,
        respond: finish,
        isAlive: () => !settled,
        onDispatched: () => {
          dispatched = true;
          cancelWaiting = null;
        }
      });
    });
  };

  server.on("upgrade", (request, socket, head) => {
    const role = selectRole(request, socket, token);
    if (!role) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    const key = request.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write([
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      `Sec-WebSocket-Protocol: ${role.protocol}`,
      ...(role.role === "cli" ? [
        "X-BiliScript-Asr-Guard: 1", "X-BiliScript-Asr-Tasks: 1", "X-BiliScript-Remote-Binding: 1",
        "X-BiliScript-Read-Only-Subtitles: 1"
      ] : []),
      "\r\n"
    ].join("\r\n"));
    const peer = new WebSocketPeer(socket, { initialData: head });

    if (role.role === "extension") {
      const session = {
        id: `${process.pid}-ext-${++sequence}`,
        peer,
        authenticated: false,
        authenticating: false,
        pairing: null,
        closed: false,
        pending: new Map()
      };
      let handshakeTimer = null;
      const resetHandshakeTimer = (timeoutMs) => {
        if (handshakeTimer) clearTimeout(handshakeTimer);
        handshakeTimer = setTimeout(() => {
          if (!session.authenticated) {
            lastHandshakeFailure = { reason: "timeout", at: Date.now() };
            onHandshakeFailure?.(lastHandshakeFailure);
            peer.close();
          }
        }, timeoutMs);
        handshakeTimer.unref?.();
      };
      const clearHandshakeTimer = () => {
        if (handshakeTimer) {
          clearTimeout(handshakeTimer);
          handshakeTimer = null;
        }
      };
      resetHandshakeTimer(EXTENSION_HANDSHAKE_TIMEOUT_MS);

      const failAuthAndClose = (reason, { sendAuthRequired = false } = {}) => {
        lastHandshakeFailure = { reason, at: Date.now() };
        onHandshakeFailure?.(lastHandshakeFailure);
        clearHandshakeTimer();
        if (sendAuthRequired) {
          peer.sendJSON({
            type: "auth-required",
            reason,
            pairingWindowOpen: Boolean(getActivePairing())
          });
        }
        peer.close();
      };

      const failPairingAndClose = (reason, attemptsLeft = 0) => {
        session.pairing = null;
        clearHandshakeTimer();
        peer.sendJSON({
          type: "pair-error",
          reason,
          attemptsLeft
        });
        peer.close();
      };

      const verifyHello = async (message) => {
        try {
          const currentAgentToken = String((await effectiveResolveAgentToken()) || "").trim();
          if (session.closed) return;
          if (!currentAgentToken) {
            failAuthAndClose("missing-token");
            return;
          }
          const expectedProof = computeAgentClientProof(currentAgentToken, message.nonce);
          if (!tokensEqual(message.clientProof.toLowerCase(), expectedProof)) {
            failAuthAndClose("token-mismatch", { sendAuthRequired: true });
            return;
          }
          clearHandshakeTimer();
          session.authenticated = true;
          session.readOnlySubtitles = Array.isArray(message.capabilities) && message.capabilities.includes("read-only-subtitles");
          lastHandshakeFailure = null;
          hasSeenExtension = true;
          graceExpired = true;
          if (graceTimer) {
            clearTimeout(graceTimer);
            graceTimer = null;
          }
          peer.sendJSON({
            type: "hello-ack",
            nonce: message.nonce,
            hmac: computeAgentServerAck(currentAgentToken, message.nonce),
            capabilities: HOST_BRIDGE_CAPABILITIES,
            bridgeVersion: BRIDGE_VERSION,
            protocolVersion: BRIDGE_PROTOCOL_VERSION
          });
          extensionSessions.add(session);
          router.addSession(session);
          flushWaitingRequests();
        } catch {
          failAuthAndClose("token-resolve-error");
        }
      };

      const handlePairStart = (message) => {
        const hadExpired = Boolean(activePairing && Date.now() >= activePairing.expiresAt);
        const currentPairing = getActivePairing();
        if (!currentPairing) {
          failPairingAndClose(hadExpired ? "expired" : "no-active-pairing", 0);
          return;
        }
        if (
          message.role !== "extension" ||
          !isValidEcdhPublicKeyHex(message.clientPub) ||
          typeof message.clientNonce !== "string" ||
          message.clientNonce.length < 16 ||
          message.clientNonce.length > 128
        ) {
          failPairingAndClose("invalid-request", currentPairing.attemptsLeft);
          return;
        }
        let serverKeyPair;
        let sharedSecret;
        try {
          serverKeyPair = createPairingKeyPair();
          sharedSecret = serverKeyPair.ecdh.computeSecret(Buffer.from(message.clientPub, "hex"));
        } catch {
          failPairingAndClose("invalid-request", currentPairing.attemptsLeft);
          return;
        }
        const serverNonce = randomBytes(32).toString("hex");
        session.pairing = {
          pairRef: currentPairing,
          clientNonce: message.clientNonce,
          serverNonce,
          sharedSecret,
          verifying: false
        };
        resetHandshakeTimer(PAIRING_STEP_TIMEOUT_MS);
        peer.sendJSON({
          type: "pair-challenge",
          serverPub: serverKeyPair.publicKeyHex,
          serverNonce
        });
      };

      const handlePairVerify = async (message) => {
        const state = session.pairing;
        if (!state || state.verifying) return;
        state.verifying = true;
        const currentPairing = getActivePairing();
        if (!currentPairing || currentPairing !== state.pairRef) {
          failPairingAndClose("expired", 0);
          return;
        }
        if (typeof message.clientProof !== "string" || !/^[a-f0-9]{64}$/i.test(message.clientProof)) {
          currentPairing.attemptsLeft -= 1;
          const remaining = Math.max(0, currentPairing.attemptsLeft);
          if (remaining === 0) activePairing = null;
          failPairingAndClose("invalid-code", remaining);
          return;
        }
        const { macKey, encKey } = derivePairingKeys(
          state.sharedSecret,
          state.clientNonce,
          state.serverNonce,
          currentPairing.code
        );
        const expectedProof = computePairingClientProof(macKey, state.clientNonce, state.serverNonce);
        if (!tokensEqual(message.clientProof.toLowerCase(), expectedProof)) {
          currentPairing.attemptsLeft -= 1;
          const remaining = Math.max(0, currentPairing.attemptsLeft);
          if (remaining === 0) activePairing = null;
          failPairingAndClose("invalid-code", remaining);
          return;
        }
        try {
          const currentAgentToken = String((await effectiveResolveAgentToken()) || "").trim();
          if (session.closed) return;
          if (!currentAgentToken) {
            failPairingAndClose("token-resolve-error", 0);
            return;
          }
          if (activePairing === currentPairing) {
            activePairing = null;
          }
          session.pairing = null;
          clearHandshakeTimer();
          lastHandshakeFailure = null;
          const { iv, ciphertext } = encryptPairedAgentToken(
            encKey,
            currentAgentToken,
            state.clientNonce,
            state.serverNonce
          );
          const serverProof = computePairingServerProof(macKey, state.clientNonce, state.serverNonce);
          peer.sendJSON({
            type: "pair-complete",
            serverProof,
            iv,
            ciphertext
          });
          peer.close();
        } catch {
          failPairingAndClose("token-resolve-error", 0);
        }
      };

      peer.onMessage = (message) => {
        if (!session.authenticated) {
          if (session.authenticating) return;
          if (message?.type === "pair-probe" && message.role === "extension") {
            failAuthAndClose("unpaired", { sendAuthRequired: true });
            return;
          }
          if (message?.type === "pair-start") {
            if (session.pairing) return;
            handlePairStart(message);
            return;
          }
          if (message?.type === "pair-verify") {
            if (!session.pairing) {
              failPairingAndClose("invalid-request", 0);
              return;
            }
            void handlePairVerify(message);
            return;
          }
          if (
            session.pairing ||
            message?.type !== "hello" ||
            message.role !== "extension" ||
            typeof message.nonce !== "string" ||
            message.nonce.length < 16 ||
            typeof message.clientProof !== "string"
          ) {
            failAuthAndClose("invalid-hello");
            return;
          }
          session.authenticating = true;
          void verifyHello(message);
          return;
        }
        if (message?.type === "host-cancel" && typeof message.id === "string") {
          lastActivity = Date.now();
          hostRouter.cancel(session.id, message.id);
          return;
        }
        if (message?.type === "host-request" && typeof message.id === "string" && typeof message.command === "string") {
          lastActivity = Date.now();
          activeRequests += 1;
          void hostRouter
            .execute(message.command, message.options, {
              ownerKey: session.id,
              requestId: message.id
            })
            .then((result) => {
              lastActivity = Date.now();
              if (!session.closed) {
                peer.sendJSON({
                  type: "host-response",
                  id: message.id,
                  ok: true,
                  result
                });
              }
            })
            .catch((error) => {
              lastActivity = Date.now();
              if (!session.closed) {
                peer.sendJSON({
                  type: "host-response",
                  id: message.id,
                  ok: false,
                  error: String(error?.message || "宿主机桥接命令执行失败"),
                  ...(error?.code ? { code: String(error.code) } : {}),
                  ...(error?.aborted ? { aborted: true } : {})
                });
              }
            })
            .finally(() => {
              activeRequests = Math.max(0, activeRequests - 1);
            });
          return;
        }
        if (message?.type === "progress") {
          session.pending.get(message.id)?.onProgress?.(message.progress);
          return;
        }
        if (message?.type !== "response" || typeof message.id !== "string") return;
        const pending = session.pending.get(message.id);
        if (!pending) return;
        if (pending.timer) clearTimeout(pending.timer);
        session.pending.delete(message.id);
        lastActivity = Date.now();
        if (message.ok) {
          pending.resolve(message.result || {});
        } else {
          pending.reject(attachBridgeErrorMeta(
            new Error(String(message.error || "扩展执行桥接命令失败")),
            message
          ));
        }
      };
      peer.onClose = () => {
        session.closed = true;
        session.pairing = null;
        clearHandshakeTimer();
        hostRouter.cancelOwner(session.id);
        extensionSessions.delete(session);
        if (!router.removeSession(session)) return;
        for (const [requestId, pending] of session.pending) {
          if (pending.timer) clearTimeout(pending.timer);
          session.pending.delete(requestId);
          if (pending.mayTranscribe) {
            pending.reject(unknownTranscriptionError());
            continue;
          }
          const error = attachBridgeErrorMeta(new Error("扩展连接已断开"), {
            error_code: BRIDGE_ERROR_CODES.AUTH_REQUIRED,
            retryable: false
          });
          error.extensionDisconnected = true;
          pending.reject(error);
        }
        server.emit("extension-disconnected", { remaining: router.sessionCount() });
      };
      if (peer.buffer.length) queueMicrotask(() => peer.consume(Buffer.alloc(0)));
      return;
    }

    const waitingCancels = new Set();
    const pendingIds = new Set();
    clients.add(peer);
    peer.onClose = () => {
      clients.delete(peer);
      for (const cancel of waitingCancels) cancel();
      waitingCancels.clear();
    };
    peer.onMessage = (message) => {
      lastActivity = Date.now();
      if (message?.type !== "request" || typeof message.id !== "string") return;
      const requestId = message.id;
      if (pendingIds.has(requestId)) return;
      pendingIds.add(requestId);
      let cancel = null;
      cancel = submitBridgeRequest({
        command: String(message.command || ""),
        options: message.options,
        respond: (payload) => {
          pendingIds.delete(requestId);
          respondToCli(peer, requestId, payload);
        },
        isAlive: () => clients.has(peer),
        onDispatched: () => {
          if (cancel) waitingCancels.delete(cancel);
        }
      });
      if (cancel) waitingCancels.add(cancel);
    };
    if (peer.buffer.length) queueMicrotask(() => peer.consume(Buffer.alloc(0)));
  });

  const heartbeat = setInterval(() => {
    for (const session of extensionSessions) session.peer.ping();
  }, 20000);
  heartbeat.unref();

  let idleTimer = null;
  let idleShuttingDown = false;
  if (exitOnIdle && Number.isFinite(resolvedIdleMs) && resolvedIdleMs > 0) {
    const idleCheckMs = Math.max(50, Math.min(1000, Math.floor(resolvedIdleMs / 2)));
    idleTimer = setInterval(() => {
      if (
        idleShuttingDown ||
        shuttingDown ||
        inFlightCount() > 0 ||
        tasks.hasResults() ||
        Date.now() - lastActivity < resolvedIdleMs
      ) {
        return;
      }
      idleShuttingDown = true;
      clearInterval(heartbeat);
      clearInterval(idleTimer);
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      void close().finally(() => process.exit(0));
      setTimeout(() => process.exit(0), 2500).unref();
    }, idleCheckMs);
    idleTimer.unref();
  }

  const cleanupTimersAndPending = () => {
    tasks.clear();
    clearInterval(heartbeat);
    if (idleTimer) clearInterval(idleTimer);
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    failWaitingRequests("本地 Bridge 已关闭");
    for (const session of extensionSessions) {
      hostRouter.cancelOwner(session.id);
      for (const [requestId, pending] of session.pending) {
        if (pending.timer) clearTimeout(pending.timer);
        session.pending.delete(requestId);
        pending.reject(pending.mayTranscribe ? unknownTranscriptionError() : new Error("本地 Bridge 已关闭"));
      }
      session.pending.clear();
    }
    void hostRouter.close();
  };

  server.on("close", cleanupTimersAndPending);

  const close = () => {
    if (closingPromise) return closingPromise;
    closingPromise = (async () => {
      cleanupTimersAndPending();
      const sockets = [];
      for (const client of clients) {
        sockets.push(client.socket);
        client.close();
      }
      for (const session of extensionSessions) {
        sockets.push(session.peer.socket);
        session.peer.close();
      }
      await hostRouter.close();
      if (!server.listening) {
        for (const socket of sockets) {
          if (!socket.destroyed) socket.destroy();
        }
        return;
      }
      server.closeIdleConnections?.();
      const forceCloseTimer = setTimeout(() => {
        for (const socket of sockets) {
          if (!socket.destroyed) socket.destroy();
        }
        server.closeAllConnections?.();
      }, 120);
      forceCloseTimer.unref?.();
      await new Promise((resolve) => server.close(() => {
        clearTimeout(forceCloseTimer);
        resolve();
      }));
    })();
    return closingPromise;
  };

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, resolve);
  });

  return {
    server,
    executeLocal,
    executeHost: (command, options, callOptions) => {
      lastActivity = Date.now();
      return hostRouter.execute(command, options, callOptions);
    },
    hostRouter,
    startPairing,
    getDiagnostics: () => ({
      extensionCount: router.sessionCount(),
      lastHandshakeFailure,
      pairingWindowOpen: Boolean(getActivePairing()),
      mcpActiveServers: hostRouter.hub.getActiveServerNames()
    }),
    close
  };
}

export async function startDaemon(options = {}) {
  const handle = await createDaemon({ ...options, exitOnIdle: true });
  return handle.server;
}
