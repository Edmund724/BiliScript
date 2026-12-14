import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { DEFAULT_SHORTCUTS } from "@biliscript/core/shared/shortcut-defaults";
import { isSupportedPage } from "../bilibili/video-id-shared.js";
import { safePostMessage } from "../shared/messaging.js";
import type {
  BackgroundMessage,
  BackgroundResponseOf,
  MessageReplyDecision,
  MessageSender
} from "../shared/messaging-protocol.js";
import {
  SIDE_PANEL_PAGE_PATH,
  SIDE_PANEL_PORT_NAME,
  type SidePanelCloseReason,
  type SidePanelIntent,
  type SidePanelMigrationSnapshot,
  type SidePanelPortClientMessage,
  type SidePanelPortHostMessage
} from "../shared/side-panel-protocol.js";

export interface SidePanelApiAdapter {
  setOptions(options: chrome.sidePanel.PanelOptions): Promise<void>;
  getOptions?(options: chrome.sidePanel.GetPanelOptions): Promise<chrome.sidePanel.PanelOptions>;
  setPanelBehavior(behavior: chrome.sidePanel.PanelBehavior): Promise<void>;
  open(options: chrome.sidePanel.OpenOptions): Promise<void>;
}

export interface SidePanelTabRef {
  id?: number;
  windowId?: number;
  url?: string;
  status?: string;
}

export interface SidePanelSettingsSnapshot {
  readerSplitLayout?: boolean;
  shortcuts?: Partial<Record<"toggleReader" | "generateOverview", string>>;
}

export interface SidePanelControllerDeps {
  getSidePanel: () => SidePanelApiAdapter | undefined;
  readSettings: () => Promise<SidePanelSettingsSnapshot | null>;
  queryAllTabs: () => Promise<SidePanelTabRef[]>;
  notifyTabStateChanged: (tabId: number, open: boolean) => Promise<void>;
  persistSidePanelMode?: (enabled: boolean) => Promise<void>;
  restoreOverlayInTab?: (tabId: number, migration?: SidePanelMigrationSnapshot) => Promise<void>;
  clearUnsupportedPageFeedback?: (tabId: number) => Promise<void>;
  fallbackActionClick?: (tab: SidePanelTabRef) => Promise<void> | void;
  fallbackCommand?: (command: string, commandTab?: SidePanelTabRef) => Promise<void> | void;
  logWarn?: (message: string, detail?: unknown) => void;
}

export type SidePanelCommandResult = "handled" | "ignored" | "fallback";

type OpenRequestMessage = Extract<BackgroundMessage, { type: "side-panel-open-request" }>;
type OpenRequestReply = (response: BackgroundResponseOf<"side-panel-open-request">) => void;
type ToggleRequestMessage = Extract<BackgroundMessage, { type: "side-panel-toggle-request" }>;
type ToggleRequestReply = (response: BackgroundResponseOf<"side-panel-toggle-request">) => void;
type MigrateToOverlayMessage = Extract<BackgroundMessage, { type: "side-panel-migrate-to-overlay" }>;
type MigrateToOverlayReply = (response: BackgroundResponseOf<"side-panel-migrate-to-overlay">) => void;
type QueryStateMessage = Extract<BackgroundMessage, { type: "side-panel-query-state" }>;
type QueryStateReply = (response: BackgroundResponseOf<"side-panel-query-state">) => void;
type TabEventMessage = Extract<BackgroundMessage, { type: "side-panel-tab-event" }>;
type TabEventReply = (response: BackgroundResponseOf<"side-panel-tab-event">) => void;

export interface SidePanelController {
  initialize(): Promise<void>;
  isModeEnabled(): boolean;
  isPanelOpen(tabId: number): boolean;
  setModeEnabled(enabled: boolean): void;
  updateShortcutOverrides(
    shortcuts: Partial<Record<"toggleReader" | "generateOverview", string>> | undefined
  ): void;
  reconcileAllTabs(): Promise<void>;
  handleTabUpdated(
    tabId: number,
    changeInfo: { status?: string; url?: string },
    tab: SidePanelTabRef
  ): void;
  handleTabRemoved(tabId: number): void;
  handlePanelClosed(info: { tabId?: number; windowId?: number; path?: string }): void;
  handleActionClick(tab: SidePanelTabRef): boolean;
  handleCommand(command: string, commandTab?: SidePanelTabRef): SidePanelCommandResult;
  handleOpenRequest(
    message: OpenRequestMessage,
    sender: MessageSender,
    sendResponse: OpenRequestReply
  ): MessageReplyDecision;
  handleToggleRequest(
    message: ToggleRequestMessage,
    sender: MessageSender,
    sendResponse: ToggleRequestReply
  ): MessageReplyDecision;
  handleMigrateToOverlay(
    message: MigrateToOverlayMessage,
    sender: MessageSender,
    sendResponse: MigrateToOverlayReply
  ): MessageReplyDecision;
  handleQueryState(
    message: QueryStateMessage,
    sender: MessageSender,
    sendResponse: QueryStateReply
  ): MessageReplyDecision;
  handleTabEvent(
    message: TabEventMessage,
    sender: MessageSender,
    sendResponse: TabEventReply
  ): void;
  attachPort(port: chrome.runtime.Port): boolean;
}

const COMMAND_ACTION_MAP: Readonly<
  Record<string, { commandKind: "toggle" | "overview"; actionKey: "toggleReader" | "generateOverview" }>
> = {
  "toggle-reader": { commandKind: "toggle", actionKey: "toggleReader" },
  "generate-overview": { commandKind: "overview", actionKey: "generateOverview" }
};

function isPositiveTabId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isSidePanelPageUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "chrome-extension:" && parsed.protocol !== "moz-extension:") {
      return false;
    }
    const expectedPath = `/${SIDE_PANEL_PAGE_PATH.replace(/^\/+/, "")}`;
    return parsed.pathname === expectedPath;
  } catch {
    return false;
  }
}

function isAllowedSidePanelMigrationSender(sender: MessageSender): boolean {
  if (sender.tab !== undefined) {
    return false;
  }
  const runtimeId = typeof chrome !== "undefined" ? chrome.runtime?.id : undefined;
  if (sender.id !== undefined && runtimeId && sender.id !== runtimeId) {
    return false;
  }
  if (sender.url !== undefined && !isSidePanelPageUrl(sender.url)) {
    return false;
  }
  return true;
}

function isSidePanelClientMessage(value: unknown): value is SidePanelPortClientMessage {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const type = Reflect.get(value, "type");
  const tabId = Reflect.get(value, "tabId");
  return (
    (type === "side-panel-hello" || type === "side-panel-ready") &&
    isPositiveTabId(tabId)
  );
}

export function createNoopSidePanelController(): SidePanelController {
  return {
    async initialize() {},
    isModeEnabled: () => false,
    isPanelOpen: () => false,
    setModeEnabled() {},
    updateShortcutOverrides() {},
    async reconcileAllTabs() {},
    handleTabUpdated() {},
    handleTabRemoved() {},
    handlePanelClosed() {},
    handleActionClick: () => false,
    handleCommand: () => "fallback",
    handleOpenRequest(_message, _sender, sendResponse) {
      sendResponse({ ok: false, error: "当前浏览器不支持原生侧边栏。" });
      return "answered";
    },
    handleToggleRequest(_message, _sender, sendResponse) {
      sendResponse({ ok: false, error: "当前浏览器不支持原生侧边栏。" });
      return "answered";
    },
    handleMigrateToOverlay(_message, _sender, sendResponse) {
      sendResponse({ ok: false, error: "当前浏览器不支持原生侧边栏。" });
      return "answered";
    },
    handleQueryState(_message, _sender, sendResponse) {
      sendResponse({ ok: true, enabled: false, open: false });
      return "answered";
    },
    handleTabEvent(_message, _sender, sendResponse) {
      sendResponse({ ok: true, delivered: false });
    },
    attachPort: () => false
  };
}

export function createSidePanelController(deps: SidePanelControllerDeps): SidePanelController {
  const warn = deps.logWarn ?? logWarn;

  let sidePanelModeEnabled = false;
  let modeInitialized = false;
  let modeMutationSeq = 0;
  let modeReadyPromise: Promise<void> | null = null;
  let initPromise: Promise<void> | null = null;
  let shortcutOverrides: Partial<Record<"toggleReader" | "generateOverview", string>> = {};

  const openPanelPorts = new Map<number, chrome.runtime.Port>();
  const openPanelWindowIds = new Map<number, number>();
  const pendingIntents = new Map<number, SidePanelIntent>();
  const enabledTabs = new Set<number>();

  function getApi(): SidePanelApiAdapter | undefined {
    try {
      const api = deps.getSidePanel();
      if (
        api &&
        typeof api.setOptions === "function" &&
        typeof api.setPanelBehavior === "function" &&
        typeof api.open === "function"
      ) {
        return api;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  function postHostMessage(port: chrome.runtime.Port, message: SidePanelPortHostMessage): void {
    safePostMessage(port, message);
  }

  function sendTabStateNotification(tabId: number, open: boolean): void {
    void deps.notifyTabStateChanged(tabId, open).catch(() => {});
  }

  function applyGlobalDisabled(api: SidePanelApiAdapter): Promise<void> {
    return Promise.resolve(api.setOptions({ enabled: false })).catch((error) => {
      warn("[BILISCRIPT] sidePanel global setOptions(enabled:false) failed", error);
    });
  }

  function applyTabEnabled(api: SidePanelApiAdapter, tabId: number): Promise<void> {
    enabledTabs.add(tabId);
    return Promise.resolve(
      api.setOptions({
        tabId,
        path: SIDE_PANEL_PAGE_PATH,
        enabled: true
      })
    ).catch((error) => {
      warn("[BILISCRIPT] sidePanel setOptions(enabled:true) failed", { tabId, error });
    });
  }

  function applyTabDisabled(
    api: SidePanelApiAdapter | undefined,
    tabId: number,
    reason: SidePanelCloseReason
  ): Promise<void> {
    enabledTabs.delete(tabId);
    pendingIntents.delete(tabId);
    const port = openPanelPorts.get(tabId);
    if (port) {
      postHostMessage(port, { type: "side-panel-close", reason });
    }
    if (!api) {
      return Promise.resolve();
    }
    return Promise.resolve(api.setOptions({ tabId, enabled: false })).catch((error) => {
      warn("[BILISCRIPT] sidePanel setOptions(enabled:false) failed", { tabId, error });
    });
  }

  function openPanelSync(
    api: SidePanelApiAdapter,
    tabId: number,
    intent: SidePanelIntent
  ): Promise<void> {
    pendingIntents.set(tabId, intent);
    enabledTabs.add(tabId);
    void Promise.resolve(
      api.setOptions({
        tabId,
        path: SIDE_PANEL_PAGE_PATH,
        enabled: true
      })
    ).catch((error) => {
      warn("[BILISCRIPT] sidePanel sync setOptions failed", { tabId, error });
    });

    let openPromise: Promise<void>;
    try {
      openPromise = Promise.resolve(api.open({ tabId }));
    } catch (error) {
      openPromise = Promise.reject(error);
    }
    return openPromise.catch((error) => {
      if (pendingIntents.get(tabId) === intent) {
        pendingIntents.delete(tabId);
      }
      warn("[BILISCRIPT] sidePanel.open failed", { tabId, error });
      throw error;
    });
  }

  function deliverIntentToOpenPort(tabId: number, intent: SidePanelIntent): boolean {
    const port = openPanelPorts.get(tabId);
    if (!port) {
      return false;
    }
    pendingIntents.delete(tabId);
    postHostMessage(port, { type: "side-panel-intent", tabId, intent });
    return true;
  }

  function flushPendingIntent(tabId: number, port: chrome.runtime.Port): void {
    const intent = pendingIntents.get(tabId);
    if (!intent) {
      return;
    }
    pendingIntents.delete(tabId);
    postHostMessage(port, { type: "side-panel-intent", tabId, intent });
  }

  async function reconcileAllTabs(): Promise<void> {
    const api = getApi();
    if (!api) {
      return;
    }
    let tabs: SidePanelTabRef[] = [];
    try {
      tabs = await deps.queryAllTabs();
    } catch (error) {
      warn("[BILISCRIPT] sidePanel queryAllTabs failed", error);
    }

    const tasks: Array<Promise<void>> = [];
    const seenTabIds = new Set<number>();

    for (const tab of tabs) {
      if (!isPositiveTabId(tab.id)) {
        continue;
      }
      seenTabIds.add(tab.id);
      if (sidePanelModeEnabled && isSupportedPage(tab.url)) {
        tasks.push(applyTabEnabled(api, tab.id));
      } else {
        tasks.push(
          applyTabDisabled(
            api,
            tab.id,
            sidePanelModeEnabled ? "unsupported-navigation" : "mode-disabled"
          )
        );
      }
    }

    for (const tabId of new Set([...enabledTabs, ...openPanelPorts.keys()])) {
      if (seenTabIds.has(tabId)) {
        continue;
      }
      tasks.push(
        applyTabDisabled(
          api,
          tabId,
          sidePanelModeEnabled ? "unsupported-navigation" : "mode-disabled"
        )
      );
    }

    await Promise.allSettled(tasks);
  }

  async function initialize(): Promise<void> {
    const api = getApi();
    const seqBeforeRead = modeMutationSeq;
    const readSettingsTask = (async () => {
      try {
        const settings = await deps.readSettings();
        if (settings) {
          if (modeMutationSeq === seqBeforeRead) {
            sidePanelModeEnabled = settings.readerSplitLayout === true;
          }
          shortcutOverrides = settings.shortcuts ? { ...settings.shortcuts } : {};
        }
      } catch (error) {
        warn("[BILISCRIPT] sidePanel readSettings failed", error);
      } finally {
        modeInitialized = true;
      }
    })();
    modeReadyPromise = readSettingsTask;

    const run = (async () => {
      const setupTask = api
        ? Promise.allSettled([
            Promise.resolve(api.setPanelBehavior({ openPanelOnActionClick: false })).catch((error) => {
              warn("[BILISCRIPT] sidePanel setPanelBehavior failed", error);
            }),
            applyGlobalDisabled(api)
          ])
        : Promise.resolve();
      await Promise.all([setupTask, readSettingsTask]);
      if (api) {
        await reconcileAllTabs();
      }
    })();

    initPromise = run;
    await run;
  }

  function setModeEnabled(enabled: boolean): void {
    const next = Boolean(enabled);
    const changed = next !== sidePanelModeEnabled;
    sidePanelModeEnabled = next;
    modeInitialized = true;
    modeMutationSeq += 1;

    const api = getApi();
    if (!api) {
      return;
    }
    if (!next) {
      void applyGlobalDisabled(api);
      for (const [tabId, port] of openPanelPorts.entries()) {
        postHostMessage(port, { type: "side-panel-close", reason: "mode-disabled" });
        pendingIntents.delete(tabId);
      }
      void reconcileAllTabs();
      return;
    }
    if (changed) {
      void reconcileAllTabs();
    }
  }

  function updateShortcutOverrides(
    shortcuts: Partial<Record<"toggleReader" | "generateOverview", string>> | undefined
  ): void {
    shortcutOverrides = shortcuts ? { ...shortcuts } : {};
  }

  function handleTabUpdated(
    tabId: number,
    changeInfo: { status?: string; url?: string },
    tab: SidePanelTabRef
  ): void {
    if (!isPositiveTabId(tabId)) {
      return;
    }
    if (changeInfo.url === undefined && changeInfo.status === undefined) {
      return;
    }
    const api = getApi();
    if (!api) {
      return;
    }

    const candidateUrl = changeInfo.url ?? tab.url ?? "";
    if (!sidePanelModeEnabled) {
      if (enabledTabs.has(tabId) || openPanelPorts.has(tabId)) {
        void applyTabDisabled(api, tabId, "mode-disabled");
      }
      return;
    }

    if (isSupportedPage(candidateUrl)) {
      void applyTabEnabled(api, tabId);
      const port = openPanelPorts.get(tabId);
      if (port && (changeInfo.url !== undefined || changeInfo.status === "complete")) {
        postHostMessage(port, {
          type: "side-panel-tab-updated",
          tabId,
          url: candidateUrl,
          ...(changeInfo.status !== undefined ? { status: changeInfo.status } : {})
        });
      }
      return;
    }

    if (candidateUrl || changeInfo.url !== undefined) {
      void applyTabDisabled(api, tabId, "unsupported-navigation");
    }
  }

  function handleTabRemoved(tabId: number): void {
    if (!isPositiveTabId(tabId)) {
      return;
    }
    enabledTabs.delete(tabId);
    pendingIntents.delete(tabId);
    openPanelWindowIds.delete(tabId);
    const port = openPanelPorts.get(tabId);
    if (port) {
      openPanelPorts.delete(tabId);
      postHostMessage(port, { type: "side-panel-close", reason: "tab-removed" });
    }
  }

  function handlePanelClosed(info: { tabId?: number; windowId?: number; path?: string }): void {
    const tabId = info?.tabId;
    if (!isPositiveTabId(tabId)) {
      return;
    }
    openPanelPorts.delete(tabId);
    openPanelWindowIds.delete(tabId);
    pendingIntents.delete(tabId);
    sendTabStateNotification(tabId, false);
  }

  function executeActionClick(api: SidePanelApiAdapter, tabId: number, tabUrl: string | undefined): void {
    const openPort = openPanelPorts.get(tabId);
    if (openPort) {
      postHostMessage(openPort, { type: "side-panel-close", reason: "toggle" });
    } else {
      void openPanelSync(api, tabId, {
        action: "open",
        ...(tabUrl ? { readerUrl: tabUrl } : {})
      }).catch((error) => {
        warn("[BILISCRIPT] sidePanel.open failed on action click", error);
      });
    }
    void deps.clearUnsupportedPageFeedback?.(tabId).catch(() => {});
  }

  function handleActionClick(tab: SidePanelTabRef): boolean {
    const api = getApi();
    if (!api) {
      return false;
    }
    const tabId = tab.id;
    if (!isPositiveTabId(tabId) || !isSupportedPage(tab.url)) {
      return false;
    }
    const pendingMode = !modeInitialized ? (modeReadyPromise ?? initPromise) : null;
    if (pendingMode) {
      void pendingMode.then(() => {
        if (sidePanelModeEnabled) {
          executeActionClick(api, tabId, tab.url);
        } else {
          void Promise.resolve(deps.fallbackActionClick?.(tab)).catch(() => {});
        }
      });
      return true;
    }
    if (!sidePanelModeEnabled) {
      return false;
    }
    executeActionClick(api, tabId, tab.url);
    return true;
  }

  function evaluateAndExecuteCommand(
    api: SidePanelApiAdapter,
    spec: { commandKind: "toggle" | "overview"; actionKey: "toggleReader" | "generateOverview" },
    tabId: number,
    tabUrl: string | undefined
  ): SidePanelCommandResult {
    if (!sidePanelModeEnabled) {
      return "fallback";
    }
    const configured = shortcutOverrides[spec.actionKey];
    if (configured === "") {
      return "ignored";
    }
    if (configured && configured !== DEFAULT_SHORTCUTS[spec.actionKey]) {
      return "fallback";
    }

    if (spec.commandKind === "toggle") {
      const openPort = openPanelPorts.get(tabId);
      if (openPort) {
        postHostMessage(openPort, { type: "side-panel-close", reason: "toggle" });
      } else {
        void openPanelSync(api, tabId, {
          action: "open",
          ...(tabUrl ? { readerUrl: tabUrl } : {})
        }).catch((error) => {
          warn("[BILISCRIPT] sidePanel.open failed on toggle command", error);
        });
      }
      void deps.clearUnsupportedPageFeedback?.(tabId).catch(() => {});
      return "handled";
    }

    const overviewIntent: SidePanelIntent = {
      action: "overview",
      manual: true,
      ...(tabUrl ? { readerUrl: tabUrl } : {})
    };
    if (!deliverIntentToOpenPort(tabId, overviewIntent)) {
      void openPanelSync(api, tabId, overviewIntent).catch((error) => {
        warn("[BILISCRIPT] sidePanel.open failed on overview command", error);
      });
    }
    void deps.clearUnsupportedPageFeedback?.(tabId).catch(() => {});
    return "handled";
  }

  function handleCommand(command: string, commandTab?: SidePanelTabRef): SidePanelCommandResult {
    const spec = COMMAND_ACTION_MAP[command];
    if (!spec) {
      return "fallback";
    }
    const api = getApi();
    if (!api) {
      return "fallback";
    }
    const tabId = commandTab?.id;
    if (!commandTab || !isPositiveTabId(tabId) || !isSupportedPage(commandTab.url)) {
      return "fallback";
    }
    const pendingMode = !modeInitialized ? (modeReadyPromise ?? initPromise) : null;
    if (pendingMode) {
      void pendingMode.then(() => {
        const result = evaluateAndExecuteCommand(api, spec, tabId, commandTab.url);
        if (result === "fallback") {
          void Promise.resolve(deps.fallbackCommand?.(command, commandTab)).catch(() => {});
        }
      });
      return "handled";
    }
    return evaluateAndExecuteCommand(api, spec, tabId, commandTab.url);
  }

  function scheduleColdStartReconcile(api: SidePanelApiAdapter, tabId: number): void {
    const pending = modeReadyPromise ?? initPromise ?? initialize();
    void pending.then(() => {
      if (!sidePanelModeEnabled) {
        void applyTabDisabled(api, tabId, "mode-disabled");
      }
    });
  }

  function resolveSenderTabAction(
    sender: MessageSender,
    requireMode: boolean,
    sendError: (error: string) => void
  ): {
    tabId: number;
    tabUrl: string | undefined;
    api: SidePanelApiAdapter;
    optimisticColdStart: boolean;
  } | null {
    const tabId = sender.tab?.id;
    if (!isPositiveTabId(tabId)) {
      sendError("找不到当前标签页。");
      return null;
    }
    const api = getApi();
    if (!api) {
      sendError("当前浏览器不支持原生侧边栏。");
      return null;
    }
    const tabUrl = sender.tab?.url;
    if (tabUrl !== undefined && !isSupportedPage(tabUrl)) {
      sendError("当前网页不是受支持的视频页。");
      return null;
    }
    const optimisticColdStart = Boolean(
      requireMode && !modeInitialized && !sidePanelModeEnabled && tabUrl !== undefined && isSupportedPage(tabUrl)
    );
    if (requireMode && !sidePanelModeEnabled && !optimisticColdStart) {
      sendError("浏览器侧边栏模式未开启。");
      return null;
    }
    return { tabId, tabUrl, api, optimisticColdStart };
  }

  function handleOpenRequest(
    message: OpenRequestMessage,
    sender: MessageSender,
    sendResponse: OpenRequestReply
  ): MessageReplyDecision {
    const enableMode = message.enableSidePanelMode === true;
    const ctx = resolveSenderTabAction(sender, !enableMode, (error) =>
      sendResponse({ ok: false, error })
    );
    if (!ctx) return "answered";
    const { tabId, tabUrl, api, optimisticColdStart } = ctx;
    const enabledByRequest = enableMode && !sidePanelModeEnabled;
    if (enableMode) {
      sidePanelModeEnabled = true;
      modeInitialized = true;
      modeMutationSeq += 1;
    }
    const intent: SidePanelIntent = message.intent ?? {
      action: "open",
      ...(tabUrl ? { readerUrl: tabUrl } : {})
    };
    const commitEnabledMode = () => {
      if (!enableMode) return;
      void deps.persistSidePanelMode?.(true).catch(() => {});
      void reconcileAllTabs();
    };
    if (deliverIntentToOpenPort(tabId, intent)) {
      commitEnabledMode();
      if (optimisticColdStart) {
        scheduleColdStartReconcile(api, tabId);
      }
      sendResponse({ ok: true, alreadyOpen: true });
      return "answered";
    }
    void openPanelSync(api, tabId, intent).then(
      () => {
        commitEnabledMode();
        if (optimisticColdStart) {
          scheduleColdStartReconcile(api, tabId);
        }
        sendResponse({ ok: true, alreadyOpen: false });
      },
      (error) => {
        if (enabledByRequest) {
          sidePanelModeEnabled = false;
          modeMutationSeq += 1;
          void applyTabDisabled(api, tabId, "mode-disabled");
        }
        sendResponse({ ok: false, error: getErrorMessage(error) || "打开侧边栏失败。" });
      }
    );
    return "hold";
  }

  function handleToggleRequest(
    message: ToggleRequestMessage,
    sender: MessageSender,
    sendResponse: ToggleRequestReply
  ): MessageReplyDecision {
    const ctx = resolveSenderTabAction(sender, true, (error) =>
      sendResponse({ ok: false, error })
    );
    if (!ctx) return "answered";
    const { tabId, tabUrl, api, optimisticColdStart } = ctx;
    const openPort = openPanelPorts.get(tabId);
    if (openPort) {
      postHostMessage(openPort, { type: "side-panel-close", reason: "toggle" });
      if (optimisticColdStart) {
        scheduleColdStartReconcile(api, tabId);
      }
      sendResponse({ ok: true, open: false });
      return "answered";
    }
    const intent: SidePanelIntent = message.intent ?? {
      action: "open",
      ...(tabUrl ? { readerUrl: tabUrl } : {})
    };
    void openPanelSync(api, tabId, intent).then(
      () => {
        if (optimisticColdStart) {
          scheduleColdStartReconcile(api, tabId);
        }
        sendResponse({ ok: true, open: true });
      },
      (error) => sendResponse({ ok: false, error: getErrorMessage(error) || "打开侧边栏失败。" })
    );
    return "hold";
  }

  function handleMigrateToOverlay(
    message: MigrateToOverlayMessage,
    sender: MessageSender,
    sendResponse: MigrateToOverlayReply
  ): MessageReplyDecision {
    if (!isAllowedSidePanelMigrationSender(sender)) {
      sendResponse({ ok: false, error: "仅允许原生侧边栏发起反向迁移请求。" });
      return "answered";
    }
    const tabId = message.tabId;
    if (!isPositiveTabId(tabId)) {
      sendResponse({ ok: false, error: "找不到当前标签页。" });
      return "answered";
    }
    const api = getApi();
    sidePanelModeEnabled = false;
    modeInitialized = true;
    modeMutationSeq += 1;

    const targetWindowId = isPositiveTabId(message.windowId)
      ? message.windowId
      : openPanelWindowIds.get(tabId);
    const tabsToDisable = new Set<number>([tabId]);
    for (const [openTabId] of openPanelPorts.entries()) {
      const openWinId = openPanelWindowIds.get(openTabId);
      if (targetWindowId === undefined || openWinId === undefined || openWinId === targetWindowId) {
        tabsToDisable.add(openTabId);
      }
    }
    if (api) {
      void applyGlobalDisabled(api);
    }
    for (const id of tabsToDisable) {
      void applyTabDisabled(api, id, "mode-disabled");
    }
    void deps.persistSidePanelMode?.(false).catch((error) => {
      warn("[BILISCRIPT] sidePanel persistSidePanelMode(false) failed", error);
    });
    if (api) {
      void reconcileAllTabs();
    }

    if (!deps.restoreOverlayInTab) {
      sendResponse({ ok: true });
      return "answered";
    }
    void deps.restoreOverlayInTab(tabId, message.migration).then(
      () => sendResponse({ ok: true }),
      (error) => sendResponse({ ok: false, error: getErrorMessage(error) || "切换页内覆盖模式失败。" })
    );
    return "hold";
  }

  function handleQueryState(
    _message: QueryStateMessage,
    sender: MessageSender,
    sendResponse: QueryStateReply
  ): MessageReplyDecision {
    const tabId = isPositiveTabId(sender.tab?.id) ? sender.tab.id : 0;
    const replyCurrent = () => {
      sendResponse({
        ok: true,
        enabled: sidePanelModeEnabled && Boolean(getApi()),
        open: Boolean(tabId && openPanelPorts.has(tabId))
      });
    };

    const pendingMode = !modeInitialized ? (modeReadyPromise ?? initPromise) : null;
    if (pendingMode) {
      void pendingMode.then(replyCurrent, replyCurrent);
      return "hold";
    }
    replyCurrent();
    return "answered";
  }

  function handleTabEvent(
    message: TabEventMessage,
    sender: MessageSender,
    sendResponse: TabEventReply
  ): void {
    const tabId = sender.tab?.id;
    if (!isPositiveTabId(tabId)) {
      sendResponse({ ok: false, error: "找不到当前标签页。" });
      return;
    }
    const port = openPanelPorts.get(tabId);
    if (!port) {
      sendResponse({ ok: true, delivered: false });
      return;
    }
    postHostMessage(port, {
      type: "side-panel-tab-event",
      tabId,
      event: message.event
    });
    sendResponse({ ok: true, delivered: true });
  }

  function attachPort(port: chrome.runtime.Port): boolean {
    if (port.name !== SIDE_PANEL_PORT_NAME) {
      return false;
    }

    let boundTabId: number | null = null;

    port.onMessage.addListener((rawMessage) => {
      if (!isSidePanelClientMessage(rawMessage)) {
        return;
      }
      const nextTabId = rawMessage.tabId;

      if (rawMessage.type === "side-panel-hello") {
        if (boundTabId !== null && boundTabId !== nextTabId) {
          if (openPanelPorts.get(boundTabId) === port) {
            openPanelPorts.delete(boundTabId);
            openPanelWindowIds.delete(boundTabId);
            sendTabStateNotification(boundTabId, false);
          }
        }
        boundTabId = nextTabId;
        openPanelPorts.set(nextTabId, port);
        if (isPositiveTabId(rawMessage.windowId)) {
          openPanelWindowIds.set(nextTabId, rawMessage.windowId);
        }

        const finalizeHello = () => {
          if (openPanelPorts.get(nextTabId) !== port) {
            return;
          }
          if (!sidePanelModeEnabled) {
            postHostMessage(port, { type: "side-panel-close", reason: "mode-disabled" });
            return;
          }
          sendTabStateNotification(nextTabId, true);
          flushPendingIntent(nextTabId, port);
        };

        const pendingMode = !modeInitialized ? (modeReadyPromise ?? initPromise) : null;
        if (pendingMode) {
          void pendingMode.then(finalizeHello, finalizeHello);
          return;
        }
        finalizeHello();
        return;
      }

      if (rawMessage.type === "side-panel-ready" && openPanelPorts.get(nextTabId) === port) {
        if (isPositiveTabId(rawMessage.windowId)) {
          openPanelWindowIds.set(nextTabId, rawMessage.windowId);
        }
        if (modeInitialized && sidePanelModeEnabled) {
          flushPendingIntent(nextTabId, port);
        }
      }
    });

    port.onDisconnect.addListener(() => {
      if (boundTabId === null) {
        return;
      }
      if (openPanelPorts.get(boundTabId) === port) {
        openPanelPorts.delete(boundTabId);
        openPanelWindowIds.delete(boundTabId);
        sendTabStateNotification(boundTabId, false);
      }
      boundTabId = null;
    });

    return true;
  }

  return {
    initialize,
    isModeEnabled: () => sidePanelModeEnabled,
    isPanelOpen: (tabId: number) => openPanelPorts.has(tabId),
    setModeEnabled,
    updateShortcutOverrides,
    reconcileAllTabs,
    handleTabUpdated,
    handleTabRemoved,
    handlePanelClosed,
    handleActionClick,
    handleCommand,
    handleOpenRequest,
    handleToggleRequest,
    handleMigrateToOverlay,
    handleQueryState,
    handleTabEvent,
    attachPort
  };
}
