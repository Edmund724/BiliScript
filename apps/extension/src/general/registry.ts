import { GENERAL_MAIN_STREAM_ID, isGeneralMainStreamId } from "@biliscript/core/ai/conversation-types";
import { matchesPage, SHARING_KEY, type GeneralPage } from "./page-source.js";

export const GENERAL_SESSIONS = "generalChatSessions";

interface GeneralSession {
  id: string;
  windowId: number;
  activeSegmentId: string;
  isParallelWindow: boolean;
  pages: GeneralPage[];
}

function access<T>(change: (sessions: GeneralSession[]) => T): Promise<T> {
  const store = chrome.storage.session;
  if (!store) return Promise.reject(new Error("浏览器会话存储不可用，请重新打开侧栏。"));
  return navigator.locks.request(GENERAL_SESSIONS, async () => {
    const before = (await store.get(GENERAL_SESSIONS))[GENERAL_SESSIONS];
    const sessions: GeneralSession[] = Array.isArray(before)
      ? before.filter((item): item is GeneralSession => Boolean(item && typeof item === "object" && typeof item.windowId === "number"))
      : [];
    const snapshot = JSON.stringify(sessions);
    const result = change(sessions);
    if (snapshot !== JSON.stringify(sessions)) {
      await store.set({ [GENERAL_SESSIONS]: sessions });
    }
    return result;
  });
}

export function resolveGeneralSession(_tabId: number, windowId: number, openId?: string) {
  return access((sessions) => {
    const requestedId = openId && openId.trim() ? openId.trim() : GENERAL_MAIN_STREAM_ID;
    const isMain = isGeneralMainStreamId(requestedId);
    let session = sessions.find((s) => s.windowId === windowId);

    if (session && session.id === requestedId) {
      return {
        id: session.id,
        pages: session.pages,
        activeSegmentId: session.activeSegmentId,
        isParallelWindow: session.isParallelWindow,
        created: false
      };
    }

    const otherMainOpen = isMain && sessions.some((s) => s.windowId !== windowId && isGeneralMainStreamId(s.id));
    const activeSegmentId = isMain && otherMainOpen ? `seg_${crypto.randomUUID().slice(0, 12)}` : "";
    const previousPages = session?.pages ?? [];
    if (session) {
      session.id = requestedId;
      session.activeSegmentId = activeSegmentId;
      session.isParallelWindow = otherMainOpen;
      session.pages = isMain ? previousPages : [];
    } else {
      session = {
        id: requestedId,
        windowId,
        activeSegmentId,
        isParallelWindow: otherMainOpen,
        pages: []
      };
      sessions.push(session);
    }

    return {
      id: session.id,
      pages: session.pages,
      activeSegmentId: session.activeSegmentId,
      isParallelWindow: session.isParallelWindow,
      created: true
    };
  });
}

export function setGeneralWindowSegment(
  windowId: number,
  activeSegmentId: string,
  isParallelWindow = false
): Promise<void> {
  return access((sessions) => {
    const session = sessions.find((s) => s.windowId === windowId);
    if (session) {
      session.activeSegmentId = activeSegmentId;
      session.isParallelWindow = isParallelWindow;
    }
  });
}

export function setGeneralPages(windowId: number, pages: GeneralPage[]): Promise<void> {
  return access((sessions) => {
    const session = sessions.find((s) => s.windowId === windowId);
    if (session) session.pages = pages;
  });
}

export function removeGeneralTab(tabId: number): Promise<void> {
  if (!chrome.storage.session) return Promise.resolve();
  return access((sessions) => {
    for (const session of sessions) {
      const page = session.pages.find((p) => p.tabId === tabId);
      if (page) page.paused = "closed";
    }
  });
}

export function updateGeneralTab(tab: chrome.tabs.Tab): Promise<void> {
  if (!chrome.storage.session) return Promise.resolve();
  return access((sessions) => {
    for (const session of sessions) {
      const page = session.pages.find((p) => p.tabId === tab.id && !p.paused);
      if (!page) continue;
      if (!matchesPage(page, tab, undefined)) page.paused = "changed";
    }
  });
}

export async function revokeGeneralSharing(): Promise<void> {
  await chrome.storage.local.set({ [SHARING_KEY]: "manual" });
  await access((sessions) => {
    for (const session of sessions) session.pages = [];
  });
}

export function closeGeneralWindow(windowId: number): Promise<void> {
  if (!chrome.storage.session) return Promise.resolve();
  return access((sessions) => {
    for (let i = sessions.length - 1; i >= 0; i -= 1) {
      if (sessions[i]?.windowId === windowId) sessions.splice(i, 1);
    }
  });
}

export function forgetGeneralSessions(ids?: readonly string[]): void {
  if (!globalThis.chrome?.storage?.session) return;
  const channel = new BroadcastChannel("biliscript-general-close");
  if (ids) {
    for (const sessionId of ids) channel.postMessage({ deleted: true, sessionId });
  } else {
    channel.postMessage({ deleted: true });
  }
  channel.close();
  void access((sessions) => {
    const keep = ids ? sessions.filter((s) => !ids.includes(s.id)) : [];
    sessions.splice(0, sessions.length, ...keep);
  });
}
