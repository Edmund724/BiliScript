import { listenGeneralPanel } from "../shared/general-panel-client.js";
import { GENERAL_PANEL_CLOSE, GENERAL_PANEL_PORT } from "../shared/general-panel.js";
import { GENERAL_SESSIONS, resolveGeneralSession, setGeneralPages } from "./registry.js";
import type { GeneralChatView } from "./panel-link.js";
import type { GeneralPage } from "./pages.js";

export async function startGeneralPanel(root: HTMLElement): Promise<void> {
  const win = await chrome.windows.getCurrent();
  const windowId = win.id ?? 0;
  const boundTabId = Number(new URLSearchParams(location.search).get("tabId"));
  if (!windowId || win.incognito) {
    root.textContent = "通用对话仅支持普通窗口，请切换到普通窗口后重试。";
    return;
  }
  let view: GeneralChatView | undefined;
  let tabId = 0;
  let connection: chrome.runtime.Port | undefined;
  let current = "";
  let pages: GeneralPage[] = [];
  let seq = 0;
  const selections = new Map<string, string[]>();
  const showError = () => {
    root.textContent = "无法加载对话，请关闭侧栏后重新打开。";
  };
  function trackView() {
    if (!tabId || !chrome.runtime.id) return;
    if (!connection) {
      connection = chrome.runtime.connect({ name: GENERAL_PANEL_PORT });
      connection.onMessage.addListener((message: unknown) => {
        if (message && typeof message === "object" && Reflect.get(message, "type") === GENERAL_PANEL_CLOSE) {
          window.close();
        }
      });
      connection.onDisconnect.addListener(() => {
        void chrome.runtime.lastError;
        connection = undefined;
      });
    }
    connection.postMessage({ windowId, tabId });
  }
  function flush() {
    if (!view) return;
    for (const text of selections.get(current) ?? []) view.quote(text);
    selections.delete(current);
  }
  let pending = false;
  async function show(target: number, selection?: string, openId?: string, passive = false) {
    const request = ++seq;
    if (tabId !== target || !connection) {
      tabId = target;
      trackView();
    }
    pending = true;
    const fresh = openId === "";
    const session = await resolveGeneralSession(target, windowId, fresh ? crypto.randomUUID() : openId, passive);
    if (seq === request) pending = false;
    if (!session) {
      if (seq !== request) return;
      current = "";
      view = undefined;
      delete window.biliscriptGeneralPanel;
      const button = document.createElement("button");
      button.className = "general-chat-start";
      button.textContent = "在此标签页开始对话";
      button.onclick = () => void show(target).catch(showError);
      root.replaceChildren(button);
      return;
    }
    const id = session.id;
    if (selection) selections.set(id, [...(selections.get(id) ?? []), selection]);
    if (seq !== request) return;
    if (current === id) {
      if (JSON.stringify(pages) !== JSON.stringify(session.pages)) {
        pages = session.pages;
        view?.setPages(pages);
      }
      view?.refreshArticle(target);
      flush();
      return;
    }
    view = undefined;
    current = id;
    pages = session.pages;
    window.biliscriptGeneralPanel = {
      id, windowId, currentTab: () => tabId,
      connect(next) {
        if (current !== id) return;
        view = next;
        next.setPages(pages);
        flush();
      },
      pagesChanged(next) {
        if (current !== id) return;
        pages = next;
        void setGeneralPages(id, next).catch(showError);
      },
      open(nextId) {
        if (current !== id) return;
        void show(tabId, undefined, nextId ?? "").catch(showError);
      }
    };
    const url = new URL(chrome.runtime.getURL("side-panel.html"));
    url.searchParams.set("general", "chat");
    url.searchParams.set("sid", id);
    if (openId) url.searchParams.set("history", "1");
    if (session.created && !selection && !openId) url.searchParams.set("share", String(target));
    const frame = document.createElement("iframe");
    frame.className = "general-chat-frame";
    frame.title = "通用对话";
    frame.src = url.href;
    root.replaceChildren(frame);
  }
  const activate = (info: {tabId: number; windowId: number}) => {
    if (boundTabId) return;
    if (info.windowId === windowId && info.tabId !== tabId) void show(info.tabId, undefined, undefined, true).catch(showError);
  };
  const refresh = (changes: Record<string, chrome.storage.StorageChange>, area: chrome.storage.AreaName) => {
    const change = changes[GENERAL_SESSIONS];
    if (pending || area !== "session" || !change || !tabId) return;
    const hasCurrent = (sessions: unknown) =>
      Array.isArray(sessions) && sessions.some(session => session?.id === current);
    if (hasCurrent(change.oldValue) && !hasCurrent(change.newValue)) {
      window.biliscriptGeneralPanel?.open();
      return;
    }
    void show(tabId, undefined, undefined, true).catch(showError);
  };
  const dispose = listenGeneralPanel(windowId, intent => {
    void show(boundTabId || intent.tabId, intent.selectionText, intent.conversationId).catch(showError);
  });
  const onRuntimeCloseMessage = (
    message: unknown,
    sender: chrome.runtime.MessageSender
  ): void => {
    if (sender.id && chrome.runtime.id && sender.id !== chrome.runtime.id) return;
    if (!message || typeof message !== "object") return;
    if (Reflect.get(message, "type") !== GENERAL_PANEL_CLOSE) return;
    const targetWindowId = Reflect.get(message, "windowId");
    if (typeof targetWindowId === "number" && targetWindowId !== windowId) return;
    window.close();
  };
  chrome.runtime.onMessage.addListener(onRuntimeCloseMessage);
  chrome.tabs.onActivated.addListener(activate);
  window.addEventListener("focus", trackView);
  chrome.storage.onChanged.addListener(refresh);
  window.addEventListener("pagehide", () => {
    dispose();
    chrome.runtime.onMessage.removeListener(onRuntimeCloseMessage);
    window.removeEventListener("focus", trackView);
    chrome.tabs.onActivated.removeListener(activate);
    chrome.storage.onChanged.removeListener(refresh);
  }, { once: true });
}
