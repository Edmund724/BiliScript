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
  createHostCommandRouter,
  HOST_BRIDGE_CAPABILITIES
} from "./host-router.mjs";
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
      const shortsMatch = parsed.pathname.match(/^\/shorts\/([^/?#]+)(?:\/|$)/);
      if (shortsMatch?.[1] && YOUTUBE_VIDEO_ID_RE.test(shortsMatch[1])) {
        return shortsMatch[1];
      }
    }
  } catch {
  }
  return "";
}

function detectTargetSite(value) {
  const input = String(value || "").trim();
  if (!input) return "";
  if (/^BV[0-9A-Za-z]+$/.test(input) || /^av[1-9]\d*$/i.test(input)) return "bilibili";
  if (YOUTUBE_VIDEO_ID_RE.test(input)) return "youtube";
  try {
    const parsed = new URL(input);
    const host = parsed.hostname.toLowerCase();
    if (host === "bilibili.com" || host.endsWith(".bilibili.com")) return "bilibili";
    if (host === "youtu.be" || host === "youtube.com" || host.endsWith(".youtube.com")) return "youtube";
  } catch {
  }
  return "";
}

function isNoActiveVideoTabError(error) {
  const message = String(error?.message || "");
  return message.includes("当前活动标签页不是 B 站视频页") || message.includes("当前活动标签页不是支持的视频页");
}

function isPublicFavlistUrl(rawFolder) {
  const trimmed = String(rawFolder || "").trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.toLowerCase() !== "space.bilibili.com") return false;
    if (!/^\/(?:(\d+)\/)?favlist\/?$/i.test(parsed.pathname)) return false;
    const id = String(
      parsed.searchParams.get("season_id") ||
        parsed.searchParams.get("fid") ||
        parsed.searchParams.get("media_id") ||
        ""
    ).trim();
    return /^\d+$/.test(id);
  } catch {
    return false;
  }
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
      extensionOnline: extensions.size > 0,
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

  const removeWaitingFor = (client) => {
    for (let index = waitingRequests.length - 1; index >= 0; index -= 1) {
      if (waitingRequests[index].client === client) waitingRequests.splice(index, 1);
    }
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

  const probeExtensionAccounts = async (onlineSessions) => {
    const settled = await Promise.allSettled(
      onlineSessions.map(async (session) => {
        const result = await sendExtensionRequest(session, "status", undefined);
        const bili = result && typeof result === "object" ? result.biliAccount : undefined;
        const isLogin = bili?.isLogin === true && Number.isFinite(Number(bili?.mid)) && Number(bili.mid) > 0;
        return {
          session,
          biliAccount: isLogin
            ? { isLogin: true, mid: Math.floor(Number(bili.mid)), uname: String(bili.uname || "").trim() }
            : { isLogin: false }
        };
      })
    );
    return settled
      .filter((entry) => entry.status === "fulfilled" && extensions.has(entry.value.session))
      .map((entry) => entry.value);
  };

  const resolveStatusPayload = async () => {
    const base = daemonStatus("status", extensions.size > 0);
    const onlineSessions = Array.from(extensions);
    if (onlineSessions.length === 0) return base;
    try {
      const extStatus = await sendExtensionRequest(onlineSessions[0], "status", undefined);
      if (extStatus && typeof extStatus === "object") {
        const extra = {};
        if (extStatus.asr && typeof extStatus.asr === "object") extra.asr = extStatus.asr;
        if (extStatus.biliAccount && typeof extStatus.biliAccount === "object") extra.biliAccount = extStatus.biliAccount;
        if (Object.keys(extra).length > 0) return { ...base, ...extra };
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

    if (command === "open") {
      const onlineSessions = Array.from(extensions);
      if (onlineSessions.length === 0) {
        const error = new Error(EXTENSION_OFFLINE_ERROR);
        error.extensionOnline = false;
        throw error;
      }
      if (onlineSessions.length === 1) {
        return sendExtensionRequest(onlineSessions[0], command, options);
      }
      const { bySession } = await aggregateTabsWithSessions();
      const targetVideo = options?.video ?? options?.bvid;
      const targetId = extractTargetBvid(targetVideo);
      const matchingActive = [];
      const matchingOther = [];
      const remaining = [];
      for (const session of onlineSessions) {
        const sessionTabs = bySession.get(session) || [];
        const matchingTabs = targetId ? sessionTabs.filter((tab) => tab?.bvid === targetId) : [];
        if (matchingTabs.some((tab) => tab?.active === true)) {
          matchingActive.push(session);
        } else if (matchingTabs.length > 0) {
          matchingOther.push(session);
        } else {
          remaining.push(session);
        }
      }
      const orderedRemaining = [];
      if (remaining.length > 0) {
        const targetSite = detectTargetSite(targetVideo);
        const loggedInSet = new Set();
        if (targetSite === "bilibili") {
          const probed = await probeExtensionAccounts(remaining);
          for (const entry of probed) {
            if (entry.biliAccount.isLogin) loggedInSet.add(entry.session);
          }
        }
        const rankSession = (session) => {
          const sessionTabs = bySession.get(session) || [];
          const hasActive = sessionTabs.some((tab) => tab?.active === true);
          const hasAny = sessionTabs.length > 0;
          const isLoggedIn = loggedInSet.has(session);
          if (targetSite === "bilibili") {
            if (isLoggedIn && hasActive) return 0;
            if (isLoggedIn) return 1;
            if (hasActive) return 2;
            if (hasAny) return 3;
            return 4;
          }
          if (hasActive) return 0;
          if (hasAny) return 1;
          return 2;
        };
        orderedRemaining.push(...[...remaining].sort((a, b) => rankSession(a) - rankSession(b)));
      }
      const candidates = [...matchingActive, ...matchingOther, ...orderedRemaining];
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

    if (command === "collections") {
      const onlineSessions = Array.from(extensions);
      if (onlineSessions.length === 0) {
        const error = new Error(EXTENSION_OFFLINE_ERROR);
        error.extensionOnline = false;
        throw error;
      }
      if (onlineSessions.length === 1) {
        return sendExtensionRequest(onlineSessions[0], command, options);
      }
      const probed = await probeExtensionAccounts(onlineSessions);
      const loggedIn = probed.filter((entry) => entry.biliAccount.isLogin).map((entry) => entry.session);
      const candidates =
        loggedIn.length > 0
          ? loggedIn
          : isPublicFavlistUrl(options?.folder)
            ? onlineSessions
            : [];
      if (candidates.length === 0) {
        throw new Error("已连接浏览器扩展，但所有在线浏览器实例均未登录 B 站，请在任一已连接浏览器中登录 B 站后重试。");
      }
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
    if (command === "pair") {
      return Promise.resolve(startPairing({ force: options?.force === true }));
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
        id: `${process.pid}-ext-${++sequence}`,
        peer,
        authenticated: false,
        authenticating: false,
        pairing: null,
        closed: false,
        rawToPublic: new Map(),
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
          extensions.add(session);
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
          pending.reject(new Error(String(message.error || "扩展执行桥接命令失败")));
        }
      };
      peer.onClose = () => {
        session.closed = true;
        session.pairing = null;
        clearHandshakeTimer();
        hostRouter.cancelOwner(session.id);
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
      if (command === "pair") {
        respondToCli(peer, message.id, {
          ok: true,
          result: startPairing({ force: message.options?.force === true })
        });
        return;
      }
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
    for (const session of extensions) {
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
      for (const session of extensions) session.peer.close();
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
      extensionCount: extensions.size,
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
