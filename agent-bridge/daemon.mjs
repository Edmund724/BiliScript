import { createHash, randomBytes } from "node:crypto";
import http from "node:http";
import {
  computeAgentClientProof,
  computeAgentServerAck,
  configuredGraceMs,
  configuredPort,
  ensureAgentToken,
  ensureToken,
  tokensEqual
} from "./auth.mjs";
import {
  ALLOWED_BRIDGE_COMMANDS,
  DEFAULT_EXTENSION_GRACE_MS,
  DEFAULT_FRAME_TIMEOUT_MS,
  DEFAULT_IDLE_MS,
  EXTENSION_HANDSHAKE_TIMEOUT_MS,
  EXTENSION_OFFLINE_ERROR,
  HOST
} from "./constants.mjs";
import { selectRole, WebSocketPeer } from "./ws.mjs";

const YOUTUBE_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

function daemonStatus(command, extensionOnline) {
  return {
    ok: true,
    command,
    bridgeOnline: true,
    extensionOnline: Boolean(extensionOnline),
    daemonPid: process.pid
  };
}

function extractTargetBvid(value) {
  const input = String(value || "").trim();
  if (!input) return "";
  if (/^BV[0-9A-Za-z]+$/.test(input)) return input;
  const pathMatch = input.match(/\/video\/(BV[0-9A-Za-z]+)/);
  if (pathMatch?.[1]) return pathMatch[1];
  if (YOUTUBE_VIDEO_ID_RE.test(input)) return input;
  try {
    const parsed = new URL(input);
    const queryBvid = String(parsed.searchParams.get("bvid") || "").trim();
    if (/^BV[0-9A-Za-z]+$/.test(queryBvid)) return queryBvid;
    const host = parsed.hostname.toLowerCase();
    if (host === "youtu.be") {
      const id = parsed.pathname.replace(/^\/+/, "").split("/")[0] || "";
      if (YOUTUBE_VIDEO_ID_RE.test(id)) return id;
    } else if (host === "youtube.com" || host.endsWith(".youtube.com")) {
      if (parsed.pathname.replace(/\/+$/, "") === "/watch") {
        const ytId = String(parsed.searchParams.get("v") || "").trim();
        if (YOUTUBE_VIDEO_ID_RE.test(ytId)) return ytId;
      }
    }
  } catch {
  }
  return "";
}

function isNoActiveVideoTabError(error) {
  const message = String(error?.message || "");
  return message.includes("当前活动标签页不是 B 站视频页") || message.includes("当前活动标签页不是支持的视频页");
}

function createRemoteError(message, { extensionOnline } = {}) {
  const error = new Error(message);
  error.remote = true;
  if (extensionOnline === false) error.extensionOnline = false;
  return error;
}

export async function createDaemon({
  port = configuredPort(),
  token = ensureToken(port),
  agentToken,
  resolveAgentToken,
  frameTimeoutMs = DEFAULT_FRAME_TIMEOUT_MS,
  extensionGraceMs = configuredGraceMs(),
  idleMs,
  exitOnIdle = true,
  onHandshakeFailure
} = {}) {
  const resolvedIdleMs = idleMs !== undefined
    ? Number(idleMs)
    : Number(process.env.BILISCRIPT_BRIDGE_IDLE_MS || DEFAULT_IDLE_MS);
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
  const extensions = new Set();
  const tabRoutes = new Map();
  const disconnectedTabIds = new Set();
  let nextAliasTabId = 100000;
  let hasSeenExtension = false;
  let graceExpired = graceMs === 0;
  let graceTimer = null;
  let lastActivity = Date.now();
  let sequence = 0;
  let activeRequests = 0;
  let lastHandshakeFailure = null;
  let closingPromise = null;
  const clients = new Set();
  const waitingRequests = [];
  const server = http.createServer((_request, response) => {
    response.writeHead(426, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify({ ok: false, error: "WebSocket upgrade required" }));
  });

  const respondToCli = (client, id, payload) => {
    if (!clients.has(client)) return;
    client.sendJSON({ type: "response", id, ...payload });
  };

  const removeWaitingFor = (client) => {
    for (let index = waitingRequests.length - 1; index >= 0; index -= 1) {
      if (waitingRequests[index].client === client) waitingRequests.splice(index, 1);
    }
  };

  const requestTimeoutMs = (command) =>
    command === "status" ? 1500 : command === "tabs" ? 6000 : command === "frame" ? frameTimeoutMs : 0;

  const resolveStatusPayload = async () => {
    const base = daemonStatus("status", extensions.size > 0);
    const firstSession = extensions.values().next().value;
    if (!firstSession) return base;
    try {
      const extStatus = await sendExtensionRequest(firstSession, "status", undefined);
      if (extStatus && typeof extStatus === "object" && extStatus.asr && typeof extStatus.asr === "object") {
        return { ...base, asr: extStatus.asr };
      }
    } catch {
    }
    return base;
  };

  const sendExtensionRequest = (session, command, options) => {
    if (!extensions.has(session)) {
      const error = new Error("扩展连接已断开");
      error.extensionDisconnected = true;
      return Promise.reject(error);
    }
    return new Promise((resolve, reject) => {
      const requestId = `${process.pid}-${++sequence}-${randomBytes(6).toString("hex")}`;
      const timeoutMs = requestTimeoutMs(command);
      const timer = timeoutMs > 0 ? setTimeout(() => {
        session.pending.delete(requestId);
        reject(new Error(
          command === "tabs"
            ? "等待扩展标签页快照超时"
            : command === "frame"
              ? `视频截帧超时（${frameTimeoutMs} 毫秒）`
              : "等待扩展响应超时"
        ));
      }, timeoutMs) : null;
      session.pending.set(requestId, { resolve, reject, timer });
      session.peer.sendJSON({ type: "request", id: requestId, command, ...(options ? { options } : {}) });
    });
  };

  const aggregateTabsWithSessions = async () => {
    const activeSessions = Array.from(extensions);
    if (activeSessions.length === 0) {
      const error = new Error(EXTENSION_OFFLINE_ERROR);
      error.extensionOnline = false;
      throw error;
    }
    const settled = await Promise.allSettled(
      activeSessions.map(async (session) => ({
        session,
        result: await sendExtensionRequest(session, "tabs")
      }))
    );
    const fulfilled = settled
      .filter((entry) => entry.status === "fulfilled" && extensions.has(entry.value.session))
      .map((entry) => entry.value);
    if (fulfilled.length === 0) {
      const rejected = settled.find((entry) => entry.status === "rejected");
      throw rejected ? rejected.reason : new Error(EXTENSION_OFFLINE_ERROR);
    }

    const entries = [];
    for (const { session, result } of fulfilled) {
      const rawTabs = Array.isArray(result?.tabs) ? result.tabs : [];
      const liveRawIds = new Set();
      for (const tab of rawTabs) {
        const rawTabId = Number(tab?.tabId);
        if (Number.isInteger(rawTabId) && rawTabId > 0) liveRawIds.add(rawTabId);
        entries.push({ session, tab, rawTabId });
      }
      for (const [rawId, publicId] of session.rawToPublic) {
        if (!liveRawIds.has(rawId)) {
          session.rawToPublic.delete(rawId);
          if (tabRoutes.get(publicId)?.session === session) tabRoutes.delete(publicId);
        }
      }
    }

    const deferred = [];
    for (const entry of entries) {
      if (!Number.isInteger(entry.rawTabId) || entry.rawTabId <= 0) continue;
      const existingPublicId = entry.session.rawToPublic.get(entry.rawTabId);
      if (!existingPublicId) continue;
      const currentOwner = tabRoutes.get(existingPublicId);
      if (currentOwner && currentOwner.session !== entry.session) {
        entry.session.rawToPublic.delete(entry.rawTabId);
        continue;
      }
      tabRoutes.set(existingPublicId, { session: entry.session, rawTabId: entry.rawTabId });
      disconnectedTabIds.delete(existingPublicId);
    }

    for (const entry of entries) {
      if (!Number.isInteger(entry.rawTabId) || entry.rawTabId <= 0) continue;
      if (entry.session.rawToPublic.has(entry.rawTabId)) continue;
      if (!tabRoutes.has(entry.rawTabId)) {
        entry.session.rawToPublic.set(entry.rawTabId, entry.rawTabId);
        tabRoutes.set(entry.rawTabId, { session: entry.session, rawTabId: entry.rawTabId });
        disconnectedTabIds.delete(entry.rawTabId);
      } else {
        deferred.push(entry);
      }
    }

    for (const entry of deferred) {
      if (entry.session.rawToPublic.has(entry.rawTabId)) continue;
      while (tabRoutes.has(nextAliasTabId) || disconnectedTabIds.has(nextAliasTabId)) {
        nextAliasTabId += 1;
      }
      const publicTabId = nextAliasTabId++;
      entry.session.rawToPublic.set(entry.rawTabId, publicTabId);
      tabRoutes.set(publicTabId, { session: entry.session, rawTabId: entry.rawTabId });
      disconnectedTabIds.delete(publicTabId);
    }

    const tabs = [];
    const bySession = new Map();
    for (const entry of entries) {
      const publicTabId = entry.session.rawToPublic.get(entry.rawTabId);
      const snapshot = publicTabId ? { ...entry.tab, tabId: publicTabId } : { ...entry.tab };
      tabs.push(snapshot);
      let list = bySession.get(entry.session);
      if (!list) {
        list = [];
        bySession.set(entry.session, list);
      }
      list.push(snapshot);
    }
    return { tabs, bySession };
  };

  const executeCommand = async (command, options) => {
    if (command === "tabs") {
      const { tabs } = await aggregateTabsWithSessions();
      return { tabs };
    }

    if (options?.tabId !== undefined) {
      const requestedTabId = Number(options.tabId);
      let route = tabRoutes.get(requestedTabId);
      if (!route) {
        if (disconnectedTabIds.has(requestedTabId)) {
          throw new Error("目标标签页所在扩展实例已断开连接");
        }
        if (extensions.size === 1) {
          const [onlySession] = extensions;
          return sendExtensionRequest(onlySession, command, options);
        }
        await aggregateTabsWithSessions();
        route = tabRoutes.get(requestedTabId);
        if (!route) {
          throw new Error(`未找到标签页 ${requestedTabId}，请先运行 tabs 查看当前在线标签页`);
        }
      }
      if (!extensions.has(route.session)) {
        throw new Error("目标标签页所在扩展实例已断开连接");
      }
      return sendExtensionRequest(route.session, command, { ...options, tabId: route.rawTabId });
    }

    if (extensions.size === 1) {
      const [onlySession] = extensions;
      return sendExtensionRequest(onlySession, command, options);
    }

    const { bySession } = await aggregateTabsWithSessions();
    const onlineSessions = Array.from(extensions);
    const targetBvid = extractTargetBvid(options?.bvid);

    if (targetBvid) {
      const matchingActive = [];
      const matchingOther = [];
      const nonMatching = [];
      for (const session of onlineSessions) {
        const sessionTabs = bySession.get(session) || [];
        const matchingTabs = sessionTabs.filter((tab) => tab?.bvid === targetBvid);
        if (matchingTabs.some((tab) => tab?.active === true)) {
          matchingActive.push(session);
        } else if (matchingTabs.length > 0) {
          matchingOther.push(session);
        } else {
          nonMatching.push(session);
        }
      }
      const candidates = [...matchingActive, ...matchingOther, ...nonMatching];
      let lastError = null;
      for (const session of candidates) {
        if (!extensions.has(session)) continue;
        try {
          return await sendExtensionRequest(session, command, options);
        } catch (error) {
          lastError = error;
          if (!error.extensionDisconnected) throw error;
        }
      }
      throw lastError || new Error(EXTENSION_OFFLINE_ERROR);
    }

    const withActiveTab = [];
    const withAnyTab = [];
    const withoutTabs = [];
    for (const session of onlineSessions) {
      const sessionTabs = bySession.get(session) || [];
      if (sessionTabs.some((tab) => tab?.active === true)) {
        withActiveTab.push(session);
      } else if (sessionTabs.length > 0) {
        withAnyTab.push(session);
      } else {
        withoutTabs.push(session);
      }
    }
    const candidates = [...withActiveTab, ...withAnyTab, ...withoutTabs];
    let lastError = null;
    for (const session of candidates) {
      if (!extensions.has(session)) continue;
      try {
        return await sendExtensionRequest(session, command, options);
      } catch (error) {
        lastError = error;
        if (!error.extensionDisconnected && !isNoActiveVideoTabError(error)) throw error;
      }
    }
    throw lastError || new Error(EXTENSION_OFFLINE_ERROR);
  };

  const dispatchWithResponder = (respond, command, options) => {
    if (command === "status") {
      void resolveStatusPayload().then((result) => {
        respond({ ok: true, result });
      });
      return;
    }
    activeRequests += 1;
    void executeCommand(command, options)
      .then((result) => {
        lastActivity = Date.now();
        respond({
          ok: true,
          result: { ...daemonStatus(command, extensions.size > 0), ...result }
        });
      })
      .catch((error) => {
        lastActivity = Date.now();
        const extensionOnline = error?.extensionOnline !== false && extensions.size > 0;
        respond({
          ok: false,
          error: String(error?.message || "扩展执行桥接命令失败"),
          ...(extensionOnline ? {} : { extensionOnline: false })
        });
      })
      .finally(() => {
        activeRequests = Math.max(0, activeRequests - 1);
      });
  };

  const dispatchToExtension = (client, clientRequestId, command, options) => {
    dispatchWithResponder((payload) => respondToCli(client, clientRequestId, payload), command, options);
  };

  const flushWaitingRequests = () => {
    if (extensions.size === 0 || waitingRequests.length === 0) return;
    const queued = waitingRequests.splice(0, waitingRequests.length);
    lastActivity = Date.now();
    for (const item of queued) {
      if (item.local) {
        if (item.aborted) continue;
        item.onDispatched?.();
        dispatchWithResponder(item.respond, item.command, item.options);
      } else if (clients.has(item.client)) {
        dispatchToExtension(item.client, item.clientRequestId, item.command, item.options);
      }
    }
  };

  const failWaitingRequests = (message = EXTENSION_OFFLINE_ERROR) => {
    graceExpired = true;
    graceTimer = null;
    if (waitingRequests.length === 0) return;
    lastActivity = Date.now();
    const queued = waitingRequests.splice(0, waitingRequests.length);
    for (const item of queued) {
      if (item.local) {
        if (item.aborted) continue;
        item.onDispatched?.();
        item.respond({ ok: false, error: message, extensionOnline: false });
      } else {
        respondToCli(item.client, item.clientRequestId, {
          ok: false,
          error: message,
          extensionOnline: false
        });
      }
    }
  };

  const executeLocal = (command, options, { signal } = {}) => {
    lastActivity = Date.now();
    if (signal?.aborted) {
      return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error("请求已取消"));
    }
    if (command === "status" && !options?.wait) {
      return resolveStatusPayload();
    }
    if (!ALLOWED_BRIDGE_COMMANDS.includes(command)) {
      return Promise.reject(createRemoteError("未知命令"));
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      let waitingEntry = null;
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
          reject(createRemoteError(String(payload.error || "桥接命令执行失败"), {
            extensionOnline: payload.extensionOnline
          }));
        }
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        if (waitingEntry) {
          waitingEntry.aborted = true;
          const idx = waitingRequests.indexOf(waitingEntry);
          if (idx >= 0) waitingRequests.splice(idx, 1);
        }
        reject(signal.reason instanceof Error ? signal.reason : new Error("请求已取消"));
      };
      if (signal) {
        signal.addEventListener("abort", onAbort, { once: true });
      }
      if (extensions.size === 0) {
        const remainingGraceMs = hasSeenExtension || graceExpired ? 0 : graceDeadline - Date.now();
        if (remainingGraceMs > 0) {
          waitingEntry = {
            local: true,
            aborted: false,
            command,
            options,
            respond: finish,
            onDispatched: () => {
              waitingEntry = null;
            }
          };
          waitingRequests.push(waitingEntry);
          if (!graceTimer) {
            graceTimer = setTimeout(() => failWaitingRequests(EXTENSION_OFFLINE_ERROR), remainingGraceMs);
          }
          server.emit("waiting-for-extension", command);
          return;
        }
        graceExpired = true;
        finish({ ok: false, error: EXTENSION_OFFLINE_ERROR, extensionOnline: false });
        return;
      }
      dispatchWithResponder(finish, command, options);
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
        peer,
        authenticated: false,
        authenticating: false,
        closed: false,
        rawToPublic: new Map(),
        pending: new Map()
      };
      const handshakeTimer = setTimeout(() => {
        if (!session.authenticated) {
          lastHandshakeFailure = { reason: "timeout", at: Date.now() };
          onHandshakeFailure?.(lastHandshakeFailure);
          peer.close();
        }
      }, EXTENSION_HANDSHAKE_TIMEOUT_MS);
      handshakeTimer.unref?.();

      const verifyHello = async (message) => {
        try {
          const currentAgentToken = String((await effectiveResolveAgentToken()) || "").trim();
          if (session.closed) return;
          if (!currentAgentToken) {
            lastHandshakeFailure = { reason: "missing-token", at: Date.now() };
            onHandshakeFailure?.(lastHandshakeFailure);
            clearTimeout(handshakeTimer);
            peer.close();
            return;
          }
          const expectedProof = computeAgentClientProof(currentAgentToken, message.nonce);
          if (!tokensEqual(message.clientProof.toLowerCase(), expectedProof)) {
            lastHandshakeFailure = { reason: "token-mismatch", at: Date.now() };
            onHandshakeFailure?.(lastHandshakeFailure);
            clearTimeout(handshakeTimer);
            peer.close();
            return;
          }
          clearTimeout(handshakeTimer);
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
            hmac: computeAgentServerAck(currentAgentToken, message.nonce)
          });
          extensions.add(session);
          flushWaitingRequests();
        } catch {
          lastHandshakeFailure = { reason: "token-resolve-error", at: Date.now() };
          onHandshakeFailure?.(lastHandshakeFailure);
          clearTimeout(handshakeTimer);
          peer.close();
        }
      };

      peer.onMessage = (message) => {
        if (!session.authenticated) {
          if (session.authenticating) return;
          if (
            message?.type !== "hello" ||
            message.role !== "extension" ||
            typeof message.nonce !== "string" ||
            message.nonce.length < 16 ||
            typeof message.clientProof !== "string"
          ) {
            lastHandshakeFailure = { reason: "invalid-hello", at: Date.now() };
            onHandshakeFailure?.(lastHandshakeFailure);
            clearTimeout(handshakeTimer);
            peer.close();
            return;
          }
          session.authenticating = true;
          void verifyHello(message);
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
          pending.reject(new Error(String(message.error || "扩展执行桥接命令失败")));
        }
      };
      peer.onClose = () => {
        session.closed = true;
        clearTimeout(handshakeTimer);
        if (!extensions.has(session)) return;
        extensions.delete(session);
        for (const [publicTabId, entry] of tabRoutes) {
          if (entry.session !== session) continue;
          tabRoutes.delete(publicTabId);
          disconnectedTabIds.add(publicTabId);
        }
        for (const [requestId, pending] of session.pending) {
          if (pending.timer) clearTimeout(pending.timer);
          session.pending.delete(requestId);
          const error = new Error("扩展连接已断开");
          error.extensionDisconnected = true;
          pending.reject(error);
        }
        server.emit("extension-disconnected", { remaining: extensions.size });
      };
      if (peer.buffer.length) queueMicrotask(() => peer.consume(Buffer.alloc(0)));
      return;
    }

    clients.add(peer);
    peer.onClose = () => {
      clients.delete(peer);
      removeWaitingFor(peer);
    };
    peer.onMessage = (message) => {
      lastActivity = Date.now();
      if (message?.type !== "request" || typeof message.id !== "string") return;
      const command = String(message.command || "");
      if (command === "status" && !message.options?.wait) {
        void resolveStatusPayload().then((result) => {
          respondToCli(peer, message.id, { ok: true, result });
        });
        return;
      }
      if (!ALLOWED_BRIDGE_COMMANDS.includes(command)) {
        respondToCli(peer, message.id, { ok: false, error: "未知命令" });
        return;
      }
      if (extensions.size === 0) {
        const remainingGraceMs = hasSeenExtension || graceExpired ? 0 : graceDeadline - Date.now();
        if (remainingGraceMs > 0) {
          waitingRequests.push({
            local: false,
            client: peer,
            clientRequestId: message.id,
            command,
            options: message.options
          });
          if (!graceTimer) {
            graceTimer = setTimeout(() => failWaitingRequests(EXTENSION_OFFLINE_ERROR), remainingGraceMs);
          }
          server.emit("waiting-for-extension", command);
          return;
        }
        graceExpired = true;
        respondToCli(peer, message.id, {
          ok: false,
          error: EXTENSION_OFFLINE_ERROR,
          extensionOnline: false
        });
        return;
      }
      dispatchToExtension(peer, message.id, command, message.options);
    };
    if (peer.buffer.length) queueMicrotask(() => peer.consume(Buffer.alloc(0)));
  });

  const heartbeat = setInterval(() => {
    for (const session of extensions) session.peer.ping();
  }, 20000);
  heartbeat.unref();

  let idleTimer = null;
  if (exitOnIdle && Number.isFinite(resolvedIdleMs) && resolvedIdleMs > 0) {
    const idleCheckMs = Math.max(50, Math.min(1000, Math.floor(resolvedIdleMs / 2)));
    idleTimer = setInterval(() => {
      if (activeRequests > 0 || waitingRequests.length > 0 || Date.now() - lastActivity < resolvedIdleMs) return;
      clearInterval(heartbeat);
      clearInterval(idleTimer);
      if (graceTimer) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      for (const client of clients) client.close();
      for (const session of extensions) session.peer.close();
      server.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 500).unref();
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
    for (const session of extensions) {
      for (const [requestId, pending] of session.pending) {
        if (pending.timer) clearTimeout(pending.timer);
        session.pending.delete(requestId);
        pending.reject(new Error("本地 Bridge 已关闭"));
      }
      session.pending.clear();
    }
  };

  server.on("close", cleanupTimersAndPending);

  const close = () => {
    if (closingPromise) return closingPromise;
    closingPromise = new Promise((resolve) => {
      cleanupTimersAndPending();
      for (const client of clients) client.close();
      for (const session of extensions) session.peer.close();
      if (!server.listening) {
        resolve();
        return;
      }
      server.close(() => resolve());
    });
    return closingPromise;
  };

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, resolve);
  });

  return {
    server,
    executeLocal,
    getDiagnostics: () => ({
      extensionCount: extensions.size,
      lastHandshakeFailure
    }),
    close
  };
}

export async function startDaemon(options = {}) {
  const handle = await createDaemon({ ...options, exitOnIdle: true });
  return handle.server;
}
