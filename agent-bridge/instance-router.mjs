import { resolveBiliShareLink } from "./host-fetch.mjs";
import { EXTENSION_OFFLINE_ERROR } from "./constants.mjs";
import { attachBridgeErrorMeta, BRIDGE_ERROR_CODES } from "./error-envelope.mjs";
import { detectBridgeTargetSite, extractBridgeTargetId } from "./target-input.mjs";
import { probeRemoteInstances, resolveRemoteInstance } from "./remote-binding.mjs";

function createOfflineError() {
  return attachBridgeErrorMeta(new Error(EXTENSION_OFFLINE_ERROR), {
    error_code: BRIDGE_ERROR_CODES.AUTH_REQUIRED,
    retryable: false,
    extensionOnline: false
  });
}

export function extractTargetBvid(value) {
  return extractBridgeTargetId(value);
}

export function detectTargetSite(value) {
  return detectBridgeTargetSite(value);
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

function tabMatchesTargetId(tab, targetId) {
  if (!tab || !targetId) return false;
  if (tab.bvid === targetId) return true;
  const epKey = targetId.match(/^(pgc|cheese)~([1-9]\d*)$/);
  if (epKey?.[1] && epKey[2]) {
    const expectedKind = epKey[1] === "pgc" ? "bangumi" : "cheese";
    return tab.contentKind === expectedKind && String(tab.epId || "") === epKey[2];
  }
  const ssKey = targetId.match(/^(bangumi|cheese):ss([1-9]\d*)$/);
  if (ssKey?.[1] && ssKey[2]) {
    return tab.contentKind === ssKey[1] && String(tab.seasonId || "") === ssKey[2];
  }
  return false;
}

function partitionByVideoMatch(onlineSessions, bySession, targetId) {
  const matchingActive = [];
  const matchingOther = [];
  const nonMatching = [];
  for (const session of onlineSessions) {
    const sessionTabs = bySession.get(session) || [];
    const matchingTabs = targetId ? sessionTabs.filter((tab) => tabMatchesTargetId(tab, targetId)) : [];
    if (matchingTabs.some((tab) => tab?.active === true)) {
      matchingActive.push(session);
    } else if (matchingTabs.length > 0) {
      matchingOther.push(session);
    } else {
      nonMatching.push(session);
    }
  }
  return { matchingActive, matchingOther, nonMatching };
}

export function createExtensionRouter({ sendRequest }) {
  const sessions = new Set();
  const sessionRawToPublic = new Map();
  const tabRoutes = new Map();
  const disconnectedTabIds = new Set();
  let nextAliasTabId = 100000;

  const getRawToPublic = (session) => {
    let map = sessionRawToPublic.get(session);
    if (!map) {
      map = new Map();
      sessionRawToPublic.set(session, map);
    }
    return map;
  };

  const addSession = (session) => {
    sessions.add(session);
    getRawToPublic(session);
  };

  const removeSession = (session) => {
    if (!sessions.has(session)) return false;
    sessions.delete(session);
    sessionRawToPublic.delete(session);
    for (const [publicTabId, entry] of tabRoutes) {
      if (entry.session !== session) continue;
      tabRoutes.delete(publicTabId);
      disconnectedTabIds.add(publicTabId);
    }
    return true;
  };

  const hasSession = (session) => sessions.has(session);

  const sessionCount = () => sessions.size;

  const probeExtensionAccounts = async (onlineSessions) => {
    const settled = await Promise.allSettled(
      onlineSessions.map(async (session) => {
        const result = await sendRequest(session, "status", undefined);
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
      .filter((entry) => entry.status === "fulfilled" && sessions.has(entry.value.session))
      .map((entry) => entry.value);
  };

  const resolveStatus = async () => {
    const onlineSessions = Array.from(sessions);
    if (onlineSessions.length === 0) {
      return { extensionOnline: false };
    }
    const status = { extensionOnline: true };
    try {
      const extStatus = await sendRequest(onlineSessions[0], "status", undefined);
      if (extStatus && typeof extStatus === "object") {
        if (extStatus.asr && typeof extStatus.asr === "object") status.asr = extStatus.asr;
        if (extStatus.biliAccount && typeof extStatus.biliAccount === "object") status.biliAccount = extStatus.biliAccount;
      }
    } catch {
    }
    return status;
  };

  const aggregateTabsWithSessions = async () => {
    const activeSessions = Array.from(sessions);
    if (activeSessions.length === 0) {
      throw createOfflineError();
    }
    const settled = await Promise.allSettled(
      activeSessions.map(async (session) => ({
        session,
        result: await sendRequest(session, "tabs")
      }))
    );
    const fulfilled = settled
      .filter((entry) => entry.status === "fulfilled" && sessions.has(entry.value.session))
      .map((entry) => entry.value);
    if (fulfilled.length === 0) {
      const rejected = settled.find((entry) => entry.status === "rejected");
      throw rejected ? rejected.reason : createOfflineError();
    }

    return mapSessionTabs(fulfilled);
  };

  const mapSessionTabs = (fulfilled) => {
    const entries = [];
    for (const { session, result } of fulfilled) {
      const rawTabs = Array.isArray(result?.tabs) ? result.tabs : [];
      const liveRawIds = new Set();
      for (const tab of rawTabs) {
        const rawTabId = Number(tab?.tabId);
        if (Number.isInteger(rawTabId) && rawTabId > 0) liveRawIds.add(rawTabId);
        entries.push({ session, tab, rawTabId });
      }
      const rawToPublic = getRawToPublic(session);
      for (const [rawId, publicId] of rawToPublic) {
        if (!liveRawIds.has(rawId)) {
          rawToPublic.delete(rawId);
          if (tabRoutes.get(publicId)?.session === session) tabRoutes.delete(publicId);
        }
      }
    }

    const deferred = [];
    for (const entry of entries) {
      if (!Number.isInteger(entry.rawTabId) || entry.rawTabId <= 0) continue;
      const rawToPublic = getRawToPublic(entry.session);
      const existingPublicId = rawToPublic.get(entry.rawTabId);
      if (!existingPublicId) continue;
      const currentOwner = tabRoutes.get(existingPublicId);
      if (currentOwner && currentOwner.session !== entry.session) {
        rawToPublic.delete(entry.rawTabId);
        continue;
      }
      tabRoutes.set(existingPublicId, { session: entry.session, rawTabId: entry.rawTabId });
      disconnectedTabIds.delete(existingPublicId);
    }

    for (const entry of entries) {
      if (!Number.isInteger(entry.rawTabId) || entry.rawTabId <= 0) continue;
      const rawToPublic = getRawToPublic(entry.session);
      if (rawToPublic.has(entry.rawTabId)) continue;
      if (!tabRoutes.has(entry.rawTabId)) {
        rawToPublic.set(entry.rawTabId, entry.rawTabId);
        tabRoutes.set(entry.rawTabId, { session: entry.session, rawTabId: entry.rawTabId });
        disconnectedTabIds.delete(entry.rawTabId);
      } else {
        deferred.push(entry);
      }
    }

    for (const entry of deferred) {
      const rawToPublic = getRawToPublic(entry.session);
      if (rawToPublic.has(entry.rawTabId)) continue;
      while (tabRoutes.has(nextAliasTabId) || disconnectedTabIds.has(nextAliasTabId)) {
        nextAliasTabId += 1;
      }
      const publicTabId = nextAliasTabId++;
      rawToPublic.set(entry.rawTabId, publicTabId);
      tabRoutes.set(publicTabId, { session: entry.session, rawTabId: entry.rawTabId });
      disconnectedTabIds.delete(publicTabId);
    }

    const tabs = [];
    const bySession = new Map();
    for (const entry of entries) {
      const rawToPublic = getRawToPublic(entry.session);
      const publicTabId = rawToPublic.get(entry.rawTabId);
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

  const resolveBoundSession = (binding, youtube) => resolveRemoteInstance(sessions, sendRequest, binding, youtube);

  const executeBound = async (session, binding, command, options) => {
    const listTabs = async () => {
      const result = await sendRequest(session, "bound-request", { binding, command: "tabs", options: {} });
      if (!sessions.has(session)) throw createOfflineError();
      const { tabs } = mapSessionTabs([{ session, result }]);
      return { tabs };
    };
    if (command === "tabs") return listTabs();
    if (options?.tabId !== undefined) {
      const { tabId } = options;
      if (!tabRoutes.has(tabId) && !disconnectedTabIds.has(tabId)) await listTabs();
      const route = tabRoutes.get(tabId);
      if (route?.session !== session) {
        throw attachBridgeErrorMeta(new Error("未找到标签页，请重新调用 biliscript_tabs 获取当前可用的标签页。"), {
          error_code: BRIDGE_ERROR_CODES.INVALID_URL, retryable: false
        });
      }
      options = { ...options, tabId: route.rawTabId };
    }
    return sendRequest(session, "bound-request", { binding, command, options });
  };

  const dispatchWithFailover = async (
    candidates,
    command,
    options,
    { retryNoActiveVideoTab = false } = {}
  ) => {
    let lastError = null;
    for (const session of candidates) {
      if (!sessions.has(session)) continue;
      try {
        return await sendRequest(session, command, options);
      } catch (error) {
        lastError = error;
        const retryable = Boolean(error?.extensionDisconnected) ||
          (retryNoActiveVideoTab && isNoActiveVideoTabError(error));
        if (!retryable) throw error;
      }
    }
    throw lastError || createOfflineError();
  };

  const executeCommand = async (command, options) => {
    if (command === "remote-instances") {
      const probes = await probeRemoteInstances(sessions, sendRequest, false);
      return { instances: probes.map(({ identity }) => identity), ...(probes.length !== sessions.size && { incomplete: true }) };
    }
    if (command === "tabs") {
      const { tabs } = await aggregateTabsWithSessions();
      return { tabs };
    }

    if (command !== "open" && command !== "collections" && options?.tabId !== undefined) {
      const requestedTabId = Number(options.tabId);
      let route = tabRoutes.get(requestedTabId);
      if (!route) {
        if (disconnectedTabIds.has(requestedTabId)) {
          throw attachBridgeErrorMeta(new Error("目标标签页所在扩展实例已断开连接"), {
            error_code: BRIDGE_ERROR_CODES.AUTH_REQUIRED,
            retryable: false
          });
        }
        if (sessions.size === 1) {
          const [onlySession] = sessions;
          return sendRequest(onlySession, command, options);
        }
        await aggregateTabsWithSessions();
        route = tabRoutes.get(requestedTabId);
        if (!route) {
          throw attachBridgeErrorMeta(
            new Error(`未找到标签页 ${requestedTabId}，请先运行 tabs 查看当前在线标签页`),
            { error_code: BRIDGE_ERROR_CODES.INVALID_URL, retryable: false }
          );
        }
      }
      if (!sessions.has(route.session)) {
        throw attachBridgeErrorMeta(new Error("目标标签页所在扩展实例已断开连接"), {
          error_code: BRIDGE_ERROR_CODES.AUTH_REQUIRED,
          retryable: false
        });
      }
      return sendRequest(route.session, command, { ...options, tabId: route.rawTabId });
    }

    const onlineSessions = Array.from(sessions);
    if (onlineSessions.length === 0) {
      throw createOfflineError();
    }
    if (command === "fetch" && options?.bvid) {
      options = { ...options, bvid: await resolveBiliShareLink(options.bvid) };
    }
    if (onlineSessions.length === 1) {
      return sendRequest(onlineSessions[0], command, options);
    }

    if (command === "open") {
      const { bySession } = await aggregateTabsWithSessions();
      const targetVideo = options?.video ?? options?.bvid;
      const targetId = extractTargetBvid(targetVideo);
      const { matchingActive, matchingOther, nonMatching: remaining } = partitionByVideoMatch(
        onlineSessions,
        bySession,
        targetId
      );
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
      return dispatchWithFailover(
        [...matchingActive, ...matchingOther, ...orderedRemaining],
        command,
        options
      );
    }

    if (command === "collections") {
      const probed = await probeExtensionAccounts(onlineSessions);
      const loggedIn = probed.filter((entry) => entry.biliAccount.isLogin).map((entry) => entry.session);
      const candidates =
        loggedIn.length > 0
          ? loggedIn
          : isPublicFavlistUrl(options?.folder)
            ? onlineSessions
            : [];
      if (candidates.length === 0) {
        throw attachBridgeErrorMeta(
          new Error("已连接浏览器扩展，但所有在线浏览器实例均未登录 B 站，请在任一已连接浏览器中登录 B 站后重试。"),
          { error_code: BRIDGE_ERROR_CODES.AUTH_REQUIRED, retryable: false }
        );
      }
      return dispatchWithFailover(candidates, command, options);
    }

    const { bySession } = await aggregateTabsWithSessions();
    const currentSessions = Array.from(sessions);
    const rawTarget = options?.bvid;
    const targetBvid = extractTargetBvid(rawTarget);
    const targetSite = command === "parts" || command === "search-parts" ? "bilibili" : detectTargetSite(rawTarget);

    if (targetBvid || targetSite === "bilibili") {
      const { matchingActive, matchingOther, nonMatching } = partitionByVideoMatch(
        currentSessions,
        bySession,
        targetBvid
      );
      let orderedNonMatching = nonMatching;
      if (
        matchingActive.length === 0 &&
        matchingOther.length === 0 &&
        targetSite === "bilibili" &&
        nonMatching.length > 1
      ) {
        const probed = await probeExtensionAccounts(nonMatching);
        const loggedInSet = new Set(
          probed.filter((entry) => entry.biliAccount.isLogin).map((entry) => entry.session)
        );
        orderedNonMatching = [
          ...nonMatching.filter((session) => loggedInSet.has(session)),
          ...nonMatching.filter((session) => !loggedInSet.has(session))
        ];
      }
      return dispatchWithFailover(
        [...matchingActive, ...matchingOther, ...orderedNonMatching],
        command,
        options
      );
    }

    const withActiveTab = [];
    const withAnyTab = [];
    const withoutTabs = [];
    for (const session of currentSessions) {
      const sessionTabs = bySession.get(session) || [];
      if (sessionTabs.some((tab) => tab?.active === true)) {
        withActiveTab.push(session);
      } else if (sessionTabs.length > 0) {
        withAnyTab.push(session);
      } else {
        withoutTabs.push(session);
      }
    }
    return dispatchWithFailover(
      [...withActiveTab, ...withAnyTab, ...withoutTabs],
      command,
      options,
      { retryNoActiveVideoTab: true }
    );
  };

  return {
    addSession,
    removeSession,
    hasSession,
    sessionCount,
    resolveStatus,
    resolveBoundSession,
    executeBound,
    executeCommand
  };
}
