import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { isSupportedPage } from "../bilibili/video-id-shared.js";
import { safePostMessage } from "../shared/messaging.js";
import { GENERAL_PANEL_PATH, GENERAL_TAB_PATH } from "../shared/general-panel.js";
import { DEFAULT_SETTINGS, type GeneralChatMode } from "@biliscript/core/settings/defaults";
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
  closeOnGesture?(): Promise<void>;
  setPanelBehavior?(behavior: chrome.sidePanel.PanelBehavior): Promise<void>;
  open(options: chrome.sidePanel.OpenOptions): Promise<void>;
}

export interface SidePanelTabRef {
  id?: number;
  windowId?: number;
  url?: string;
  pendingUrl?: string;
  status?: string;
}

export function resolveSidePanelTabUrl(
  tab: SidePanelTabRef | undefined,
  changeInfoUrl?: string
): string {
  const url = changeInfoUrl || tab?.url || "";
  if (url && url !== "about:blank") {
    return url;
  }
  return tab?.pendingUrl || url;
}

export interface SidePanelSettingsSnapshot {
  generalChatMode?: GeneralChatMode;
  readerSplitLayout?: boolean;
}

export interface SidePanelControllerDeps {
  getSidePanel: () => SidePanelApiAdapter | undefined;
  readSettings: () => Promise<SidePanelSettingsSnapshot | null>;
  queryAllTabs: () => Promise<SidePanelTabRef[]>;
  queryGeneralPanelTabs?: () => Promise<number[]>;
  notifyTabStateChanged: (tabId: number, open: boolean) => Promise<void | SidePanelMigrationSnapshot>;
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
type PendingPanelRequest = { mode: "open" | "toggle"; intent: SidePanelIntent };

export interface SidePanelController {
  initialize(): Promise<void>;
  isModeEnabled(): boolean;
  isPanelOpen(tabId: number): boolean;
  setModeEnabled(enabled: boolean): void;
  reconcileAllTabs(): Promise<void>;
  handleTabCreated(tab: SidePanelTabRef): void;
  handleTabUpdated(
    tabId: number,
    changeInfo: { status?: string; url?: string },
    tab: SidePanelTabRef
  ): void;
  handleTabRemoved(tabId: number): void;
  handlePanelClosed(info: { tabId?: number; windowId?: number; path?: string }): void;
  setGeneralChatMode(mode: GeneralChatMode): void;
  isGeneralChatEnabled(): boolean;
  openGeneral(
    tabId: number,
    windowId: number,
    fromPage: boolean,
    options?: { provisional?: boolean }
  ): Promise<void>;
  closeOnGesture(): boolean;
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
  Record<string, { commandKind: "toggle" | "overview" }>
> = {
  "toggle-reader": { commandKind: "toggle" },
  "generate-overview": { commandKind: "overview" }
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
  if (!isPositiveTabId(tabId)) return false;
  if (type === "side-panel-ready") return true;
  return type === "side-panel-hello" && (!("reconnect" in value) || value.reconnect === true);
}

export function getBrowserSidePanel(): SidePanelApiAdapter | undefined {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return {
      async setOptions({ tabId, enabled, path }) {
        if (tabId === undefined) {
          await browser.sidebarAction.setPanel({ panel: enabled ? `/${path}` : `/${SIDE_PANEL_PAGE_PATH}?general=inactive` });
          return;
        }
        const panel = path === SIDE_PANEL_PAGE_PATH ? `/${path}?tabId=${tabId}` : `/${path}`;
        await browser.sidebarAction.setPanel({
          tabId, panel: enabled && path !== GENERAL_PANEL_PATH ? panel : null
        });
      },
      open: () => browser.sidebarAction.open(),
      closeOnGesture: () => browser.sidebarAction.close()
    };
  }
  return chrome.sidePanel;
}

export function createSidePanelController(deps: SidePanelControllerDeps): SidePanelController {
  const warn = deps.logWarn ?? logWarn;

  let sidePanelModeEnabled = false;
  let modeInitialized = false;
  let modeMutationSeq = 0;
  let modeReadyPromise: Promise<void> | null = null;
  let initPromise: Promise<void> | null = null;

  const openPanelPorts = new Map<number, chrome.runtime.Port>();
  const openPanelWindowIds = new Map<number, number>();
  const pendingIntents = new Map<number, PendingPanelRequest>();
  const enabledTabs = new Set<number>();
  const generalTabs = new Set<number>();
  const provisionalGeneralTabs = new Set<number>();
  let generalChatMode = DEFAULT_SETTINGS.generalChatMode;
  let generalModeRevision = 0;
  const disabledVideoTabs = new Set<number>();

  function getApi(): SidePanelApiAdapter | undefined {
    try {
      const api = deps.getSidePanel();
      if (
        api &&
        typeof api.setOptions === "function" &&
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
    const port = openPanelPorts.get(tabId);
    const restore = open && port && pendingIntents.get(tabId)?.intent.action === "open";
    void deps.notifyTabStateChanged(tabId, open).then((migration) => {
      if (restore && migration && openPanelPorts.get(tabId) === port) {
        deliverIntentToOpenPort(tabId, { action: "hydrate-migration", migration });
      }
    }).catch(() => {});
  }

  async function configureGeneralPanel(api: SidePanelApiAdapter): Promise<void> {
    await api.setOptions({ path: GENERAL_PANEL_PATH, enabled: generalChatMode === "window" }).catch(error => {
      warn("[BILISCRIPT] sidePanel global setOptions failed", error);
    });
    const openTabs = await deps.queryGeneralPanelTabs?.().catch(() => []);
    for (const tabId of openTabs ?? []) {
      if (enabledTabs.has(tabId)) continue;
      if (generalChatMode === "tab") generalTabs.add(tabId);
      else if (!generalTabs.has(tabId)) await disableGeneralTab(api, tabId);
    }
  }

  function disableGeneralTab(api: SidePanelApiAdapter, tabId: number): Promise<void> {
    disabledVideoTabs.add(tabId);
    return api.setOptions({ tabId, enabled: false }).catch(error => {
      warn("[BILISCRIPT] sidePanel disable general chat failed", { tabId, error });
    });
  }

  function setGeneralChatMode(mode: GeneralChatMode): void {
    generalModeRevision += 1;
    if (generalChatMode === mode) return;
    generalChatMode = mode;
    const api = getApi();
    if (!api) return;
    for (const tabId of generalTabs) void disableGeneralTab(api, tabId);
    generalTabs.clear();
    provisionalGeneralTabs.clear();
    void configureGeneralPanel(api).then(reconcileAllTabs);
  }

  async function openGeneral(
    tabId: number,
    windowId: number,
    fromPage: boolean,
    options?: { provisional?: boolean }
  ): Promise<void> {
    if (!modeInitialized && modeReadyPromise) await modeReadyPromise;
    if (generalChatMode === "off") throw new Error("通用对话已关闭，请在「外观与阅读」中开启。");
    const api = getApi();
    if (!api) throw new Error("浏览器不支持原生侧栏，请使用支持侧栏的桌面浏览器。");
    const firefox = typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox";
    if (firefox && fromPage && !(await browser.sidebarAction.isOpen({ windowId }))) {
      throw new Error("Firefox 不允许网页直接打开侧栏，请右键点击 BiliScript 工具栏图标，选择「打开通用对话」。");
    }
    const scoped = generalChatMode === "tab";
    const hasOverride = enabledTabs.has(tabId) || openPanelPorts.has(tabId) || disabledVideoTabs.has(tabId);
    const path = scoped ? GENERAL_TAB_PATH + tabId : GENERAL_PANEL_PATH;
    if (scoped || hasOverride || firefox) {
      generalTabs.add(tabId);
      if (options?.provisional) provisionalGeneralTabs.add(tabId);
      else provisionalGeneralTabs.delete(tabId);
    } else {
      provisionalGeneralTabs.delete(tabId);
    }
    enabledTabs.delete(tabId);
    pendingIntents.delete(tabId);
    const release = scoped || hasOverride || firefox
      ? api.setOptions({ tabId, enabled: true, path })
      : undefined;
    try {
      const target = scoped && !firefox ? { tabId } : { windowId };
      await Promise.all([release, firefox && fromPage ? undefined : api.open(target)]);
      disabledVideoTabs.delete(tabId);
    } catch (error) {
      generalTabs.delete(tabId);
      provisionalGeneralTabs.delete(tabId);
      throw error;
    }
    void deps.clearUnsupportedPageFeedback?.(tabId).catch(() => {});
  }

  function applyTabEnabled(api: SidePanelApiAdapter, tabId: number): Promise<void> {
    if (provisionalGeneralTabs.delete(tabId)) {
      generalTabs.delete(tabId);
    } else if (generalTabs.has(tabId)) {
      return Promise.resolve();
    }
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
    const video = enabledTabs.delete(tabId);
    pendingIntents.delete(tabId);
    const port = openPanelPorts.get(tabId);
    if (port) {
      postHostMessage(port, { type: "side-panel-close", reason });
    }
    if (!api || (!video && !port)) {
      return Promise.resolve();
    }
    disabledVideoTabs.add(tabId);
    return Promise.resolve(api.setOptions({ tabId, enabled: false })).catch((error) => {
      warn("[BILISCRIPT] sidePanel setOptions(enabled:false) failed", { tabId, error });
    });
  }

  function openPanelSync(
    api: SidePanelApiAdapter,
    tabId: number,
    request: PendingPanelRequest
  ): Promise<void> {
    generalTabs.delete(tabId);
    provisionalGeneralTabs.delete(tabId);
    pendingIntents.set(tabId, request);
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
      if (pendingIntents.get(tabId) === request) {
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
    const intent = pendingIntents.get(tabId)?.intent;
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
      if (sidePanelModeEnabled && isSupportedPage(resolveSidePanelTabUrl(tab))) {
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
    const generalRevision = generalModeRevision;
    const seqBeforeRead = modeMutationSeq;
    const readSettingsTask = (async () => {
      try {
        const settings = await deps.readSettings();
        if (generalModeRevision === generalRevision) {
          generalChatMode = settings?.generalChatMode ?? DEFAULT_SETTINGS.generalChatMode;
        }
        if (settings) {
          if (modeMutationSeq === seqBeforeRead) {
            sidePanelModeEnabled = settings.readerSplitLayout === true;
          }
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
            Promise.resolve(api.setPanelBehavior?.({ openPanelOnActionClick: false })).catch((error) => {
              warn("[BILISCRIPT] sidePanel setPanelBehavior failed", error);
            }),
            readSettingsTask.then(() => configureGeneralPanel(api))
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

  function handleTabCreated(tab: SidePanelTabRef): void {
    const tabId = tab.id;
    if (!isPositiveTabId(tabId) || !sidePanelModeEnabled) {
      return;
    }
    const api = getApi();
    if (!api) {
      return;
    }
    if (isSupportedPage(resolveSidePanelTabUrl(tab))) {
      void applyTabEnabled(api, tabId);
    }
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

    const candidateUrl = resolveSidePanelTabUrl(tab, changeInfo.url);
    if (!sidePanelModeEnabled) {
      if (modeInitialized && (enabledTabs.has(tabId) || openPanelPorts.has(tabId))) {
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

    if (candidateUrl && candidateUrl !== "about:blank") {
      provisionalGeneralTabs.delete(tabId);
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
    disabledVideoTabs.delete(tabId);
    generalTabs.delete(tabId);
    provisionalGeneralTabs.delete(tabId);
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
    const existingPort = openPanelPorts.get(tabId);
    openPanelPorts.delete(tabId);
    openPanelWindowIds.delete(tabId);
    pendingIntents.delete(tabId);
    if (existingPort) {
      try {
        existingPort.disconnect?.();
      } catch {
      }
    }
    sendTabStateNotification(tabId, false);
  }

  function closeOnGesture(): boolean {
    const api = getApi();
    if (!api?.closeOnGesture) {
      return false;
    }
    void api.closeOnGesture().catch((error) => warn("[BILISCRIPT] sidebarAction.close failed", error));
    return true;
  }

  function closeFromBrowserAction(api: SidePanelApiAdapter, port: chrome.runtime.Port): void {
    if (api.closeOnGesture) {
      void api.closeOnGesture().catch((error) => warn("[BILISCRIPT] sidebarAction.close failed", error));
      return;
    }
    postHostMessage(port, { type: "side-panel-close", reason: "toggle" });
  }

  function toggleFromBrowser(
    api: SidePanelApiAdapter,
    tabId: number,
    tabUrl: string | undefined,
    source: "action click" | "toggle command"
  ): void {
    const openPort = openPanelPorts.get(tabId);
    if (openPort) {
      closeFromBrowserAction(api, openPort);
    } else {
      void openPanelSync(api, tabId, {
        mode: "toggle",
        intent: { action: "open", ...(tabUrl ? { readerUrl: tabUrl } : {}) }
      }).catch((error) => {
        warn(`[BILISCRIPT] sidePanel.open failed on ${source}`, error);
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
    const tabUrl = resolveSidePanelTabUrl(tab);
    if (!isPositiveTabId(tabId) || !isSupportedPage(tabUrl)) {
      return false;
    }
    const pendingMode = !modeInitialized ? (modeReadyPromise ?? initPromise) : null;
    if (pendingMode) {
      void pendingMode.then(() => {
        if (sidePanelModeEnabled) {
          toggleFromBrowser(api, tabId, tabUrl || undefined, "action click");
        } else {
          void Promise.resolve(deps.fallbackActionClick?.(tab)).catch(() => {});
        }
      });
      return true;
    }
    if (!sidePanelModeEnabled) {
      return false;
    }
    toggleFromBrowser(api, tabId, tabUrl || undefined, "action click");
    return true;
  }

  function evaluateAndExecuteCommand(
    api: SidePanelApiAdapter,
    spec: { commandKind: "toggle" | "overview" },
    tabId: number,
    tabUrl: string | undefined
  ): SidePanelCommandResult {
    if (!sidePanelModeEnabled) {
      return "fallback";
    }

    if (spec.commandKind === "toggle") {
      toggleFromBrowser(api, tabId, tabUrl, "toggle command");
      return "handled";
    }

    const overviewIntent: SidePanelIntent = {
      action: "overview",
      manual: true,
      ...(tabUrl ? { readerUrl: tabUrl } : {})
    };
    if (!deliverIntentToOpenPort(tabId, overviewIntent)) {
      void openPanelSync(api, tabId, { mode: "open", intent: overviewIntent }).catch((error) => {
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
    if (!commandTab || !isPositiveTabId(tabId)) {
      return "fallback";
    }
    const tabUrl = resolveSidePanelTabUrl(commandTab);
    if (!isSupportedPage(tabUrl)) {
      if (spec.commandKind === "toggle") {
        const openPort = openPanelPorts.get(tabId);
        if (openPort) {
          closeFromBrowserAction(api, openPort);
          return "handled";
        }
      }
      return "fallback";
    }
    const pendingMode = !modeInitialized ? (modeReadyPromise ?? initPromise) : null;
    if (pendingMode) {
      void pendingMode.then(() => {
        const result = evaluateAndExecuteCommand(api, spec, tabId, tabUrl || undefined);
        if (result === "fallback") {
          void Promise.resolve(deps.fallbackCommand?.(command, commandTab)).catch(() => {});
        }
      });
      return "handled";
    }
    return evaluateAndExecuteCommand(api, spec, tabId, tabUrl || undefined);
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
    void openPanelSync(api, tabId, { mode: "open", intent }).then(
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
    void openPanelSync(api, tabId, { mode: "toggle", intent }).then(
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
          if (rawMessage.reconnect && pendingIntents.get(nextTabId)?.mode === "toggle") {
            pendingIntents.delete(nextTabId);
            postHostMessage(port, { type: "side-panel-close", reason: "toggle" });
            return;
          }
          sendTabStateNotification(nextTabId, true);
          if (rawMessage.reconnect) {
            postHostMessage(port, { type: "side-panel-reconnected", tabId: nextTabId });
          }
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
    reconcileAllTabs,
    handleTabCreated,
    handleTabUpdated,
    handleTabRemoved,
    handlePanelClosed,
    setGeneralChatMode,
    isGeneralChatEnabled: () => generalChatMode !== "off",
    openGeneral,
    closeOnGesture,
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
