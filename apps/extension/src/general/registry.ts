import { pageFromTab, SHARING_KEY, type GeneralPage } from "./page-source.js";

export const GENERAL_SESSIONS = "generalChatSessions";

interface GeneralSession {
  id: string;
  windows: number[];
  owners: number[];
  pages: GeneralPage[];
}

function access<T>(change: (sessions: GeneralSession[]) => T): Promise<T> {
  const store = chrome.storage.session;
  if (!store) return Promise.reject(new Error("浏览器会话存储不可用，请重新打开侧栏。"));
  return navigator.locks.request(GENERAL_SESSIONS, async () => {
    const before = (await store.get(GENERAL_SESSIONS))[GENERAL_SESSIONS];
    const sessions: GeneralSession[] = Array.isArray(before) ? before : [];
    const snapshot = JSON.stringify(sessions);
    const result = change(sessions);
    if (snapshot !== JSON.stringify(sessions)) {
      await store.set({ [GENERAL_SESSIONS]: sessions });
    }
    return result;
  });
}

export function resolveGeneralSession(tabId: number, windowId: number, openId?: string, passive = false) {
  return access((sessions) => {
    const owner = sessions.find(s => s.owners.includes(tabId));
    let session = openId
      ? sessions.find(s => s.id === openId)
      : owner ?? sessions.find(s => s.pages.some(p => !p.paused && p.tabId === tabId));
    const created = !session;
    if (!session) {
      if (passive) return null;
      session = { id: openId || crypto.randomUUID(), windows: [], owners: [], pages: [] };
      sessions.push(session);
    }
    if (openId && owner && owner !== session) {
      owner.owners = owner.owners.filter(id => id !== tabId);
    }
    if ((created || openId) && !session.owners.includes(tabId)) session.owners.push(tabId);
    if (!session.windows.includes(windowId)) session.windows.push(windowId);
    return { id: session.id, pages: session.pages, created };
  });
}

export function setGeneralPages(id: string, pages: GeneralPage[]): Promise<void> {
  return access(sessions => {
    const session = sessions.find(s => s.id === id);
    if (session) session.pages = pages;
  });
}

export function removeGeneralTab(tabId: number): Promise<void> {
  if (!chrome.storage.session) return Promise.resolve();
  return access(sessions => {
    for (const session of sessions) {
      session.owners = session.owners.filter(id => id !== tabId);
      const page = session.pages.find(p => p.tabId === tabId);
      if (page) page.paused = "closed";
    }
  });
}

export function updateGeneralTab(tab: chrome.tabs.Tab): Promise<void> {
  if (!chrome.storage.session) return Promise.resolve();
  return access(sessions => {
    for (const session of sessions) {
      const page = session.pages.find(p => p.tabId === tab.id && !p.paused);
      if (!page) continue;
      const next = pageFromTab(tab);
      if (!next || page.origin !== next.origin || page.origin === "file:") page.paused = "changed";
    }
  });
}

export async function revokeGeneralSharing(): Promise<void> {
  await chrome.storage.local.set({ [SHARING_KEY]: "manual" });
  await access(sessions => {
    for (const session of sessions) session.pages = [];
  });
}

export function closeGeneralWindow(windowId: number): Promise<void> {
  if (!chrome.storage.session) return Promise.resolve();
  return access(sessions => {
    for (const session of sessions) session.windows = session.windows.filter(id => id !== windowId);
    for (let i = sessions.length - 1; i >= 0; i--) {
      if (!sessions[i]?.windows.length) sessions.splice(i, 1);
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
  void access(sessions => {
    const keep = ids ? sessions.filter(s => !ids.includes(s.id)) : [];
    sessions.splice(0, sessions.length, ...keep);
  });
}
