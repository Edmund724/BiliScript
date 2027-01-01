import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import { listenGeneralPanel } from "../shared/general-panel-client.js";
import { TAKE_COLLECTION_INTENT, isCollectionIntent, type CollectionIntent } from "../shared/collection-actions.js";
import { GENERAL_PANEL_CLOSE, GENERAL_PANEL_PORT, type GeneralChatTarget } from "../shared/general-panel.js";
import {
  GENERAL_SESSIONS,
  resolveGeneralSession,
  setGeneralPages,
  setGeneralWindowSegment
} from "./registry.js";
import type { GeneralChatView, GeneralPanelLink } from "./panel-link.js";
import type { GeneralPage } from "./pages.js";

interface WorkspaceChatHost {
  mode: "workbench" | "side-panel";
  tabId?: number;
  followActiveTab: boolean;
  historyChanged: GeneralPanelLink["historyChanged"];
  setView(view: GeneralChatView | undefined): void;
  showChat(): void;
  openSidebar(): void;
  isNarrow(): boolean;
  onFrame?(frame: HTMLIFrameElement): void;
  followPage?(tabId: number): void;
}

export async function startGeneralPanel(root: HTMLElement, host?: WorkspaceChatHost): Promise<void> {
  const win = await chrome.windows.getCurrent();
  const windowId = win.id ?? 0;
  const params = new URLSearchParams(location.search);
  const isWorkbenchTab = host?.mode === "workbench";
  const followActiveTab = host?.followActiveTab ?? true;
  const collection = !isWorkbenchTab && params.has("collection");
  const popup = !isWorkbenchTab && params.has("popup");
  let boundTabId = host?.tabId ?? Number(params.get("tabId"));
  if (!windowId || win.incognito) {
    root.textContent = "通用对话仅支持普通窗口，请切换到普通窗口后重试。";
    return;
  }
  let collectionIntent: CollectionIntent | undefined;
  if (collection) {
    const intent = await chrome.runtime.sendMessage({ type: TAKE_COLLECTION_INTENT }).catch(() => null);
    const [tab] = await chrome.tabs.query({ windowId, active: true });
    if (!isCollectionIntent(intent) || !tab?.id) {
      root.textContent = "本次收藏夹选择已失效，请回到 B 站收藏夹重新点击文摘。";
      return;
    }
    collectionIntent = intent;
    boundTabId = tab.id;
  }
  if (popup) {
    const [tab] = await chrome.tabs.query({ windowId, active: true });
    if (!tab?.id) throw new Error("找不到通用对话窗口");
    boundTabId = tab.id;
  }
  let view: GeneralChatView | undefined;
  let tabId = 0;
  let connection: chrome.runtime.Port | undefined;
  let current = "";
  let pages: GeneralPage[] = [];
  let activeSegmentId = "";
  let isParallelWindow = false;
  let displayedSegment: string | null = null;
  let seq = 0;
  let requestedChat: GeneralChatTarget | undefined;
  const selections = new Map<string, string[]>();
  const showError = () => {
    root.textContent = "无法加载对话，请关闭侧栏后重新打开。";
  };
  function trackView() {
    if (!tabId || !chrome.runtime.id) return;
    host?.followPage?.(tabId);
    if (!connection) {
      connection = chrome.runtime.connect({ name: GENERAL_PANEL_PORT });
      connection.onMessage.addListener((message: unknown) => {
        if (!isWorkbenchTab && message && typeof message === "object" && Reflect.get(message, "type") === GENERAL_PANEL_CLOSE) {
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
    if (requestedChat) {
      const target = requestedChat;
      requestedChat = undefined;
      host?.showChat();
      if ("segmentId" in target) view.selectSegment(target.segmentId);
      else if ("mainChat" in target) view.followLatest();
      else view.newSegment();
    }
    for (const text of selections.get(current) ?? []) view.quote(text);
    selections.delete(current);
    if (collectionIntent) {
      const intent = collectionIntent;
      collectionIntent = undefined;
      view.openCollection(intent);
    }
  }
  let pending = false;
  async function show(target: number, selection?: string) {
    const request = ++seq;
    if (tabId !== target || !connection) {
      tabId = target;
      trackView();
    }
    pending = true;
    const session = await resolveGeneralSession(target, windowId, GENERAL_MAIN_STREAM_ID);
    if (seq === request) pending = false;
    const id = session.id;
    if (selection) selections.set(id, [...(selections.get(id) ?? []), selection]);
    if (seq !== request) return;
    if (current === id) {
      if (followActiveTab && JSON.stringify(pages) !== JSON.stringify(session.pages)) {
        pages = session.pages;
        view?.setPages(pages);
      }
      if (followActiveTab) view?.onActiveTabChanged(target);
      flush();
      return;
    }
    view = undefined;
    host?.setView(undefined);
    current = id;
    pages = followActiveTab ? session.pages : [];
    const requested = popup ? params.get("segment") : null;
    activeSegmentId = requested || session.activeSegmentId;
    isParallelWindow = !requested && session.isParallelWindow;
    window.biliscriptGeneralPanel = {
      collection,
      workbench: isWorkbenchTab,
      followActiveTab,
      id,
      windowId,
      get activeSegmentId() {
        return activeSegmentId;
      },
      get isParallelWindow() {
        return isParallelWindow;
      },
      currentTab: () => tabId,
      ...(host ? { openSidebar: host.openSidebar, isNarrow: host.isNarrow } : {}),
      connect(next) {
        if (current !== id) return;
        view = next;
        host?.setView(next);
        next.setPages(pages);
        flush();
      },
      pagesChanged(next) {
        if (current !== id) return;
        pages = next;
        if (followActiveTab) void setGeneralPages(windowId, next).catch(showError);
      },
      segmentChanged(nextSegmentId, parallel = false) {
        if (current !== id) return;
        activeSegmentId = nextSegmentId;
        isParallelWindow = parallel;
        void setGeneralWindowSegment(windowId, nextSegmentId, parallel).catch(() => {});
      },
      historyChanged(cards, selected) {
        if (current !== id) return;
        displayedSegment = selected;
        host?.historyChanged(cards, selected);
      },
      ...(!popup && !collection ? {
        async openWindow() {
          const url = new URL(chrome.runtime.getURL("side-panel.html"));
          url.searchParams.set("general", "1");
          url.searchParams.set("popup", "1");
          if (displayedSegment) url.searchParams.set("segment", displayedSegment);
          await chrome.windows.create({ url: url.href, type: "popup", width: 1024, height: 760 });
        }
      } : {}),
      open(conversationId) {
        if (current !== id) return;
        if (conversationId && window.biliscriptPageReader) {
          window.biliscriptPageReader.open({ conversationId });
          return;
        }
        void show(tabId).catch(showError);
      }
    };
    const url = new URL(chrome.runtime.getURL("side-panel.html"));
    url.searchParams.set("general", "chat");
    url.searchParams.set("sid", id);
    url.searchParams.set("workbench", "1");
    if (session.created && !collection && !popup && !selection && followActiveTab) url.searchParams.set("share", String(target));
    const frame = document.createElement("iframe");
    frame.className = "general-chat-frame";
    frame.title = "通用对话";
    frame.src = url.href;
    root.replaceChildren(frame);
    host?.onFrame?.(frame);
  }
  const activate = (info: { tabId: number; windowId: number }) => {
    if (boundTabId) return;
    if (info.windowId !== windowId || info.tabId === tabId) return;
    view?.cancelDictation();
    tabId = info.tabId;
    trackView();
    if (current) {
      view?.onActiveTabChanged(info.tabId);
    } else {
      void show(info.tabId).catch(showError);
    }
  };
  const refresh = (changes: Record<string, chrome.storage.StorageChange>, area: chrome.storage.AreaName) => {
    const change = changes[GENERAL_SESSIONS];
    if (pending || area !== "session" || !change || !tabId) return;
    const findMine = (sessions: unknown) =>
      Array.isArray(sessions) ? sessions.find((s) => s?.windowId === windowId) : undefined;
    const before = findMine(change.oldValue);
    const after = findMine(change.newValue);
    if (before && !after) {
      current = "";
      void show(tabId).catch(showError);
    }
  };
  const dispose = collection || popup || isWorkbenchTab ? undefined : listenGeneralPanel(windowId, (intent) => {
    if (intent.explicit && boundTabId && intent.tabId !== boundTabId) return;
    requestedChat = intent.target;
    void show(boundTabId || intent.tabId, intent.selectionText).catch(showError);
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
  if (!isWorkbenchTab) chrome.runtime.onMessage.addListener(onRuntimeCloseMessage);
  chrome.tabs.onActivated.addListener(activate);
  window.addEventListener("focus", trackView);
  chrome.storage.onChanged.addListener(refresh);
  window.addEventListener(
    "pagehide",
    () => {
      dispose?.();
      chrome.runtime.onMessage.removeListener(onRuntimeCloseMessage);
      window.removeEventListener("focus", trackView);
      chrome.tabs.onActivated.removeListener(activate);
      chrome.storage.onChanged.removeListener(refresh);
    },
    { once: true }
  );
  if (collection || popup || isWorkbenchTab) await show(boundTabId);
}
