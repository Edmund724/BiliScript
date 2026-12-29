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
  DEFAULT_EXTENSION_GRACE_MS,
  DEFAULT_FRAME_TIMEOUT_MS,
  DEFAULT_IDLE_MS,
  EXTENSION_HANDSHAKE_TIMEOUT_MS,
  EXTENSION_OFFLINE_ERROR,
  HOST,
  PAIRING_MAX_ATTEMPTS,
  PAIRING_STEP_TIMEOUT_MS,
  PAIRING_WINDOW_TTL_MS
} from "./constants.mjs";
import {
  attachBridgeErrorMeta,
  BRIDGE_ERROR_CODES,
  buildBridgeErrorEnvelope
} from "./error-envelope.mjs";
import {
  createHostCommandRouter,
  HOST_BRIDGE_CAPABILITIES
} from "./host-router.mjs";
import { createExtensionRouter } from "./instance-router.mjs";
import { selectRole, WebSocketPeer } from "./ws.mjs";

function daemonStatus(command, extensionOnline) {
  return {
    ok: true,
    command,
    bridgeOnline: true,
    extensionOnline: Boolean(extensionOnline),
    daemonPid: process.pid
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
  onHandshakeFailure,
  mcpConfigPath,
  mcpHub,
  hostFetchImpl,
  hostDnsLookup,
  hostRawRequest,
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
  const clients = new Set();
  const waitingRequests = [];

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
      pairingCode: record.code,
      formattedCode: formatPairingCode(record.code),
      expiresAt: record.expiresAt,
      ttlMs,
      attemptsLeft: record.attemptsLeft
    };
  };
  const server = http.createServer((_request, response) => {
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
    return new Promise((resolve, reject) => {
      const requestId = `${process.pid}-${++sequence}-${randomBytes(6).toString("hex")}`;
      const timeoutMs = requestTimeoutMs(command);
      const timer = timeoutMs > 0 ? setTimeout(() => {
        session.pending.delete(requestId);
        reject(attachBridgeErrorMeta(new Error(
          command === "tabs"
            ? "等待扩展标签页快照超时"
            : command === "frame"
              ? `视频截帧超时（${frameTimeoutMs} 毫秒）`
              : "等待扩展响应超时"
        ), {
          error_code: BRIDGE_ERROR_CODES.TIMEOUT,
          retryable: true
        }));
      }, timeoutMs) : null;
      session.pending.set(requestId, { resolve, reject, timer });
      session.peer.sendJSON({ type: "request", id: requestId, command, ...(options ? { options } : {}) });
    });
  };

  const router = createExtensionRouter({ sendRequest: sendExtensionRequest });

  const resolveStatusPayload = async () => {
    const routerStatus = await router.resolveStatus();
    return {
      ...daemonStatus("status", routerStatus.extensionOnline),
      ...routerStatus
    };
  };

  const dispatchWithResponder = (respond, command, options) => {
    if (command === "status") {
      void resolveStatusPayload().then((result) => {
        respond({ ok: true, result });
      });
      return;
    }
    activeRequests += 1;
    void router.executeCommand(command, options)
      .then((result) => {
        lastActivity = Date.now();
        respond({
          ok: true,
          result: { ...daemonStatus(command, router.sessionCount() > 0), ...result }
        });
      })
      .catch((error) => {
        lastActivity = Date.now();
        const extensionOnline = error?.extensionOnline !== false && router.sessionCount() > 0;
        respond(buildBridgeErrorEnvelope(error, {
          fallbackMessage: "扩展执行桥接命令失败",
          extensionOnline: extensionOnline ? undefined : false,
          extra: extensionOnline ? undefined : { extensionOnline: false }
        }));
      })
      .finally(() => {
        activeRequests = Math.max(0, activeRequests - 1);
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

  const failWaitingRequests = (message = EXTENSION_OFFLINE_ERROR) => {
    graceExpired = true;
    graceTimer = null;
    if (waitingRequests.length === 0) return;
    lastActivity = Date.now();
    const isOffline = message === EXTENSION_OFFLINE_ERROR;
    const envelope = buildBridgeErrorEnvelope(message, {
      defaultCode: isOffline ? BRIDGE_ERROR_CODES.AUTH_REQUIRED : BRIDGE_ERROR_CODES.INTERNAL_ERROR,
      extensionOnline: isOffline ? false : undefined,
      extra: isOffline ? { extensionOnline: false } : undefined
    });
    const queued = waitingRequests.splice(0, waitingRequests.length);
    for (const item of queued) {
      if (!item.isAlive()) continue;
      item.onDispatched?.();
      item.respond(envelope);
    }
  };

  const submitBridgeRequest = ({
    command,
    options,
    respond,
    isAlive = () => true,
    onDispatched
  }) => {
    lastActivity = Date.now();
    if (command === "pair") {
      respond({ ok: true, result: startPairing({ force: options?.force === true }) });
      return null;
    }
    if (command === "status" && !options?.wait) {
      void resolveStatusPayload().then((result) => {
        if (isAlive()) respond({ ok: true, result });
      });
      return null;
    }
    if (!ALLOWED_BRIDGE_COMMANDS.includes(command)) {
      respond(buildBridgeErrorEnvelope("未知命令", { defaultCode: BRIDGE_ERROR_CODES.INVALID_URL }));
      return null;
    }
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
      respond(buildBridgeErrorEnvelope(EXTENSION_OFFLINE_ERROR, {
        extensionOnline: false,
        extra: { extensionOnline: false }
      }));
      return null;
    }
    dispatchWithResponder(respond, command, options);
    return null;
  };

  const executeLocal = (command, options, { signal } = {}) => {
    if (signal?.aborted) {
      lastActivity = Date.now();
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("请求已取消"));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      let cancelWaiting = null;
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
        reject(signal.reason instanceof Error ? signal.reason : new Error("请求已取消"));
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
            capabilities: HOST_BRIDGE_CAPABILITIES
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
      let cancel = null;
      cancel = submitBridgeRequest({
        command: String(message.command || ""),
        options: message.options,
        respond: (payload) => respondToCli(peer, requestId, payload),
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
        activeRequests > 0 ||
        waitingRequests.length > 0 ||
        hostRouter.getActiveCount() > 0 ||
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
        pending.reject(new Error("本地 Bridge 已关闭"));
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
      for (const client of clients) client.close();
      for (const session of extensionSessions) session.peer.close();
      await hostRouter.close();
      if (!server.listening) {
        return;
      }
      await new Promise((resolve) => server.close(() => resolve()));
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
