import { logWarn } from "@biliscript/core/shared/logging";
import { safePostMessage } from "../shared/messaging.js";
import {
  SIDE_PANEL_PORT_NAME,
  type SidePanelIntent,
  type SidePanelPortClientMessage,
  type SidePanelPortHostMessage,
  type SidePanelTabBridgeEvent,
  type SidePanelTabUpdatedEvent
} from "../shared/side-panel-protocol.js";

export type SidePanelIntentListener = (intent: SidePanelIntent) => void;
export type SidePanelTabUpdatedListener = (event: SidePanelTabUpdatedEvent) => void;
export type SidePanelTabEventListener = (event: SidePanelTabBridgeEvent) => void;
export type SidePanelCloseListener = (reason?: string) => void;

export interface SidePanelHostHandle {
  readonly root: HTMLElement | null;
  readonly tabId: number;
  readonly windowId: number | undefined;
  getCurrentUrl(): string;
  onIntent(listener: SidePanelIntentListener): () => void;
  onTabUpdated(listener: SidePanelTabUpdatedListener): () => void;
  onTabEvent(listener: SidePanelTabEventListener): () => void;
  onClose(listener: SidePanelCloseListener): () => void;
  dispose(): void;
}

export interface MountSidePanelHostOptions {
  doc?: Document;
  win?: Pick<Window, "close" | "location">;
  connectPort?: (name: string) => chrome.runtime.Port;
  getCurrentWindow?: () => Promise<chrome.windows.Window | undefined>;
  queryActiveTab?: (windowId?: number) => Promise<chrome.tabs.Tab | undefined>;
}

declare global {
  interface Window {
    __BILISCRIPT_SIDE_PANEL_HOST__?: SidePanelHostHandle;
  }
}

function isHostMessage(value: unknown): value is SidePanelPortHostMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const type = Reflect.get(value, "type");
  return (
    type === "side-panel-close" ||
    type === "side-panel-intent" ||
    type === "side-panel-tab-updated" ||
    type === "side-panel-tab-event"
  );
}

function parseTabIdFromSearch(search: string): number {
  try {
    const raw = new URLSearchParams(search).get("tabId");
    const parsed = raw ? Number(raw) : 0;
    return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

async function resolveBoundTabContext(options: MountSidePanelHostOptions): Promise<{
  tabId: number;
  windowId?: number;
  url: string;
}> {
  let windowId: number | undefined;
  const getCurrentWindow =
    options.getCurrentWindow ??
    (typeof chrome !== "undefined" && typeof chrome.windows?.getCurrent === "function"
      ? () => chrome.windows.getCurrent()
      : undefined);

  if (getCurrentWindow) {
    try {
      const currentWindow = await getCurrentWindow();
      if (typeof currentWindow?.id === "number" && currentWindow.id > 0) {
        windowId = currentWindow.id;
      }
    } catch (error) {
      logWarn("[BILISCRIPT] side-panel windows.getCurrent failed", error);
    }
  }

  const queryActiveTab =
    options.queryActiveTab ??
    (async (winId?: number) => {
      if (typeof chrome === "undefined" || typeof chrome.tabs?.query !== "function") {
        return undefined;
      }
      const tabs = await chrome.tabs.query(
        winId !== undefined ? { active: true, windowId: winId } : { active: true, currentWindow: true }
      );
      return tabs[0];
    });

  let activeTab: chrome.tabs.Tab | undefined;
  try {
    activeTab = await queryActiveTab(windowId);
  } catch (error) {
    logWarn("[BILISCRIPT] side-panel tabs.query failed", error);
  }

  const searchTabId = parseTabIdFromSearch(options.win?.location?.search ?? "");
  const tabId =
    typeof activeTab?.id === "number" && activeTab.id > 0 ? activeTab.id : searchTabId;
  const resolvedWindowId =
    windowId ??
    (typeof activeTab?.windowId === "number" && activeTab.windowId > 0
      ? activeTab.windowId
      : undefined);

  return {
    tabId,
    ...(resolvedWindowId !== undefined ? { windowId: resolvedWindowId } : {}),
    url: activeTab?.url ?? ""
  };
}

export async function mountSidePanelHost(
  options: MountSidePanelHostOptions = {}
): Promise<SidePanelHostHandle> {
  const targetDoc = options.doc ?? (typeof document !== "undefined" ? document : undefined);
  const targetWin = options.win ?? (typeof window !== "undefined" ? window : undefined);
  const root = targetDoc?.getElementById("biliscriptSidePanelRoot") ?? null;

  const { tabId, windowId, url } = await resolveBoundTabContext(options);
  let currentUrl = url;
  let disposed = false;

  const intentListeners = new Set<SidePanelIntentListener>();
  const tabUpdatedListeners = new Set<SidePanelTabUpdatedListener>();
  const tabEventListeners = new Set<SidePanelTabEventListener>();
  const closeListeners = new Set<SidePanelCloseListener>();
  const bufferedIntents: SidePanelIntent[] = [];

  if (root) {
    root.dataset.sidePanelState = tabId > 0 ? "handshaking" : "unbound";
    if (tabId > 0) {
      root.dataset.tabId = String(tabId);
    }
    if (windowId !== undefined) {
      root.dataset.windowId = String(windowId);
    }
  }

  const connectPort =
    options.connectPort ??
    ((name: string) => chrome.runtime.connect({ name }));

  let port: chrome.runtime.Port | null = null;
  if (tabId > 0 && typeof connectPort === "function") {
    port = connectPort(SIDE_PANEL_PORT_NAME);

    const onPortMessage = (rawMessage: unknown) => {
      if (disposed || !isHostMessage(rawMessage)) {
        return;
      }

      if (rawMessage.type === "side-panel-close") {
        for (const listener of [...closeListeners]) {
          listener(rawMessage.reason);
        }
        dispose();
        targetWin?.close();
        return;
      }

      if (rawMessage.type === "side-panel-intent") {
        if (rawMessage.tabId !== tabId) {
          return;
        }
        if (root) {
          root.dataset.lastIntent = rawMessage.intent.action;
        }
        if (intentListeners.size === 0) {
          bufferedIntents.push(rawMessage.intent);
          return;
        }
        for (const listener of [...intentListeners]) {
          listener(rawMessage.intent);
        }
        return;
      }

      if (rawMessage.type === "side-panel-tab-updated") {
        if (rawMessage.tabId !== tabId) {
          return;
        }
        currentUrl = rawMessage.url;
        for (const listener of [...tabUpdatedListeners]) {
          listener(rawMessage);
        }
        return;
      }

      if (rawMessage.type === "side-panel-tab-event") {
        if (rawMessage.tabId !== tabId) {
          return;
        }
        for (const listener of [...tabEventListeners]) {
          listener(rawMessage.event);
        }
      }
    };

    port.onMessage.addListener(onPortMessage);

    const sendClient = (message: SidePanelPortClientMessage) => {
      if (port) {
        safePostMessage(port, message);
      }
    };

    sendClient({
      type: "side-panel-hello",
      tabId,
      ...(windowId !== undefined ? { windowId } : {})
    });

    if (root) {
      root.dataset.sidePanelState = "ready";
    }

    sendClient({
      type: "side-panel-ready",
      tabId,
      ...(windowId !== undefined ? { windowId } : {})
    });
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    intentListeners.clear();
    tabUpdatedListeners.clear();
    tabEventListeners.clear();
    closeListeners.clear();
    bufferedIntents.length = 0;
    try {
      port?.disconnect();
    } catch {
    }
    port = null;
  }

  const handle: SidePanelHostHandle = {
    root,
    tabId,
    windowId,
    getCurrentUrl: () => currentUrl,
    onIntent(listener) {
      intentListeners.add(listener);
      if (bufferedIntents.length > 0) {
        const queued = bufferedIntents.splice(0, bufferedIntents.length);
        for (const intent of queued) {
          listener(intent);
        }
      }
      return () => {
        intentListeners.delete(listener);
      };
    },
    onTabUpdated(listener) {
      tabUpdatedListeners.add(listener);
      return () => {
        tabUpdatedListeners.delete(listener);
      };
    },
    onTabEvent(listener) {
      tabEventListeners.add(listener);
      return () => {
        tabEventListeners.delete(listener);
      };
    },
    onClose(listener) {
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    dispose
  };

  if (typeof window !== "undefined" && targetWin === window) {
    window.__BILISCRIPT_SIDE_PANEL_HOST__ = handle;
  }

  return handle;
}
