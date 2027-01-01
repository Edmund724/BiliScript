import { logWarn } from "@biliscript/core/shared/logging";
import { consumeRuntimeLastError, safePostMessage } from "../shared/messaging.js";
import {
  SIDE_PANEL_PORT_NAME,
  SIDE_PANEL_RECONNECT,
  type SidePanelIntent,
  type SidePanelPortClientMessage,
  type SidePanelPortHostMessage,
  type SidePanelReconnectedEvent,
  type SidePanelTabBridgeEvent,
  type SidePanelTabUpdatedEvent
} from "../shared/side-panel-protocol.js";

const RECONNECT_INITIAL_DELAY_MS = 100;
const RECONNECT_BACKOFF_DELAYS_MS = [250, 500, 1000, 2000, 5000] as const;
const HEALTHY_CONNECTION_MS = 5000;

export type SidePanelIntentListener = (intent: SidePanelIntent) => void;
export type SidePanelTabUpdatedListener = (event: SidePanelTabUpdatedEvent | SidePanelReconnectedEvent) => void;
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
  win?: Pick<Window, "close" | "location"> &
    Partial<Pick<Window, "addEventListener" | "removeEventListener">>;
  connectPort?: (name: string) => chrome.runtime.Port;
  notifyTabClosed?: (tabId: number) => void;
  getCurrentWindow?: () => Promise<chrome.windows.Window | undefined>;
  queryActiveTab?: (windowId?: number) => Promise<chrome.tabs.Tab | undefined>;
}

declare global {
  interface Window {
    __BILISCRIPT_SIDE_PANEL_HOST__?: SidePanelHostHandle;
  }
}

function defaultNotifyTabClosed(tabId: number): void {
  if (typeof chrome === "undefined" || typeof chrome.tabs?.sendMessage !== "function") {
    return;
  }
  try {
    chrome.tabs.sendMessage(
      tabId,
      { type: "side-panel-state-changed", open: false },
      () => {
        consumeRuntimeLastError();
      }
    );
  } catch {
  }
}

function isDocumentHidden(doc: Document | undefined): boolean {
  return doc?.visibilityState === "hidden";
}

function isRuntimeInvalidated(usesDefaultConnect: boolean): boolean {
  return (
    usesDefaultConnect &&
    typeof chrome !== "undefined" &&
    Boolean(chrome.runtime) &&
    !chrome.runtime.id
  );
}

function isHostMessage(value: unknown): value is SidePanelPortHostMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const type = Reflect.get(value, "type");
  return (
    type === "side-panel-close" ||
    type === "side-panel-intent" ||
    type === "side-panel-reconnected" ||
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
  const notifyTabClosed = options.notifyTabClosed ?? defaultNotifyTabClosed;
  const usesDefaultConnect = options.connectPort === undefined;

  let port: chrome.runtime.Port | null = null;
  let connectedAt = 0;
  let rapidDisconnectCount = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  function clearReconnectTimer(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect(delayMs: number): void {
    if (disposed || port !== null || reconnectTimer !== null) {
      return;
    }
    if (isDocumentHidden(targetDoc)) {
      return;
    }
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (disposed || port !== null) {
        return;
      }
      if (isDocumentHidden(targetDoc)) {
        return;
      }
      connect(true);
    }, delayMs);
  }

  function handleReconnectFailure(): void {
    if (disposed || isRuntimeInvalidated(usesDefaultConnect)) {
      return;
    }
    rapidDisconnectCount += 1;
    const delay = RECONNECT_BACKOFF_DELAYS_MS[rapidDisconnectCount - 1];
    if (delay === undefined) {
      return;
    }
    scheduleReconnect(delay);
  }

  function connect(isReconnect: boolean): void {
    if (disposed || tabId <= 0 || typeof connectPort !== "function") {
      return;
    }
    if (isRuntimeInvalidated(usesDefaultConnect)) {
      return;
    }
    clearReconnectTimer();

    let currentPort: chrome.runtime.Port;
    if (isReconnect) {
      try {
        currentPort = connectPort(SIDE_PANEL_PORT_NAME);
      } catch {
        handleReconnectFailure();
        return;
      }
    } else {
      currentPort = connectPort(SIDE_PANEL_PORT_NAME);
    }

    port = currentPort;
    connectedAt = Date.now();

    const onPortMessage = (rawMessage: unknown) => {
      if (disposed || port !== currentPort || !isHostMessage(rawMessage)) {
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

      if (rawMessage.type === "side-panel-tab-updated" || rawMessage.type === "side-panel-reconnected") {
        if (rawMessage.tabId !== tabId) {
          return;
        }
        if (rawMessage.type === "side-panel-tab-updated") currentUrl = rawMessage.url;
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

    const onPortDisconnect = () => {
      consumeRuntimeLastError();
      if (disposed || port !== currentPort) {
        return;
      }
      port = null;
      const aliveMs = Date.now() - connectedAt;
      if (aliveMs >= HEALTHY_CONNECTION_MS) {
        rapidDisconnectCount = 0;
        scheduleReconnect(RECONNECT_INITIAL_DELAY_MS);
        return;
      }
      handleReconnectFailure();
    };

    currentPort.onMessage.addListener(onPortMessage);
    currentPort.onDisconnect?.addListener?.(onPortDisconnect);

    const sendClient = (message: SidePanelPortClientMessage) => {
      if (port === currentPort) {
        safePostMessage(currentPort, message);
      }
    };

    sendClient({
      type: "side-panel-hello",
      tabId,
      ...(isReconnect ? { reconnect: true } : {}),
      ...(windowId !== undefined ? { windowId } : {})
    });

    if (!isReconnect && root) {
      root.dataset.sidePanelState = "ready";
    }

    sendClient({
      type: "side-panel-ready",
      tabId,
      ...(windowId !== undefined ? { windowId } : {})
    });
  }

  const tryResumeDisconnectedPort = () => {
    if (disposed || isDocumentHidden(targetDoc)) {
      return;
    }
    if (port === null && reconnectTimer === null) {
      rapidDisconnectCount = 0;
      connect(true);
    }
  };

  const runtimeMessages = globalThis.chrome?.runtime?.onMessage;
  function onBackgroundStarted(message: unknown, sender: chrome.runtime.MessageSender): void {
    if (disposed || sender.id !== chrome.runtime.id || sender.tab) return;
    if (!message || typeof message !== "object" || Reflect.get(message, "type") !== SIDE_PANEL_RECONNECT) return;
    const previous = port;
    port = null;
    previous?.disconnect();
    tryResumeDisconnectedPort();
  }

  const onPageShow = (event: Event) => {
    if ("persisted" in event && event.persisted) {
      tryResumeDisconnectedPort();
    }
  };

  if (tabId > 0 && targetDoc && typeof targetDoc.addEventListener === "function") {
    targetDoc.addEventListener("visibilitychange", tryResumeDisconnectedPort);
  }
  if (tabId > 0 && targetWin && typeof targetWin.addEventListener === "function") {
    targetWin.addEventListener("focus", tryResumeDisconnectedPort);
    targetWin.addEventListener("pageshow", onPageShow);
  }

  if (tabId > 0 && typeof connectPort === "function") {
    connect(false);
    runtimeMessages?.addListener(onBackgroundStarted);
  }

  function dispose(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    clearReconnectTimer();
    runtimeMessages?.removeListener(onBackgroundStarted);
    if (targetDoc && typeof targetDoc.removeEventListener === "function") {
      targetDoc.removeEventListener("visibilitychange", tryResumeDisconnectedPort);
    }
    if (targetWin && typeof targetWin.removeEventListener === "function") {
      targetWin.removeEventListener("focus", tryResumeDisconnectedPort);
      targetWin.removeEventListener("pageshow", onPageShow);
    }
    intentListeners.clear();
    tabUpdatedListeners.clear();
    tabEventListeners.clear();
    closeListeners.clear();
    bufferedIntents.length = 0;
    const activePort = port;
    port = null;
    if (tabId > 0) {
      try {
        notifyTabClosed(tabId);
      } catch {
      }
    }
    try {
      activePort?.disconnect();
    } catch {
    }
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
