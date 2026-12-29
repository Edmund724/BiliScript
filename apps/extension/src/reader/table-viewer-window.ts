import type { ReaderTableDisplay } from "@biliscript/core/settings/defaults";
import { logWarn } from "@biliscript/core/shared/logging";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import {
  selectSidePanelTableViewerPlan,
  type MarkdownTableWindowOpenerRequest,
  type SidePanelTableViewerPageMetrics,
  type TableViewerAppearanceSnapshot
} from "@biliscript/reader/ui/table-viewer-opener";
import { state } from "@biliscript/reader/state/page-state";
import { generalPanel } from "../general/panel-link.js";
import {
  PAGE_TABLE_VIEWER_GLOBAL_KEY,
  PAGE_TABLE_VIEWER_SCRIPT_PATH,
  TABLE_VIEWER_CHANNEL_NAME,
  TABLE_VIEWER_HTML_PATH,
  parsePageTableViewerModeMessage,
  parseTableViewerMessage,
  type PageTableViewerOpenPayload,
  type TableViewerChannelMessage
} from "../shared/table-viewer-protocol.js";

const POPUP_INITIAL_WIDTH = 1200;
const POPUP_INITIAL_HEIGHT = 800;

const PAGE_VIEWER_CSS_PATHS = [
  "entry/styles/tokens-primitive.css",
  "entry/styles/reader-gate.css",
  "entry/styles/github-markdown.css",
  "entry/styles/github-markdown-theme.css",
  "entry/styles/reader-chat.css"
] as const;

interface ProbedPageState extends SidePanelTableViewerPageMetrics {
  readonly tabId: number;
  readonly installed: boolean;
}

export interface SidePanelTableViewerDeps {
  getPanelWidth(): number;
  probeTargetPage(): Promise<ProbedPageState | null>;
  openInPage(
    page: ProbedPageState,
    request: MarkdownTableWindowOpenerRequest,
    appearance: TableViewerAppearanceSnapshot,
    onModeChange: (mode: ReaderTableDisplay) => void
  ): Promise<boolean>;
  openStandaloneWindow(
    request: MarkdownTableWindowOpenerRequest,
    appearance: TableViewerAppearanceSnapshot,
    onModeChange: (mode: ReaderTableDisplay) => void
  ): Promise<boolean>;
}

let channel: BroadcastChannel | null = null;
let trackedWindowId: number | null = null;
let creatingPromise: Promise<boolean> | null = null;
let latestHtml = "";
let latestMode: ReaderTableDisplay = "auto";
let latestAppearance: TableViewerAppearanceSnapshot | null = null;
let latestModeCallback: ((mode: ReaderTableDisplay) => void) | null = null;
let listeningWindowRemoved = false;
let listeningPageModeMessage = false;
let activePageTabId: number | null = null;
let pageCssPromise: Promise<readonly string[] | null> | null = null;
const cssSentTabs = new Set<number>();

const ownerToken = createOwnerToken();

function createOwnerToken(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function resolveAppearance(request: MarkdownTableWindowOpenerRequest): TableViewerAppearanceSnapshot {
  if (request.appearance) {
    return request.appearance;
  }
  const docEl = typeof document !== "undefined" ? document.documentElement : null;
  const view = typeof document !== "undefined" ? document.getElementById("biliscript-reading-view") : null;
  const rawTheme = view?.getAttribute("data-theme") ?? docEl?.getAttribute("data-theme");
  const theme: "light" | "dark" =
    rawTheme === "dark" || rawTheme === "light"
      ? rawTheme
      : typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches
        ? "dark"
        : "light";
  const rawPalette = view?.getAttribute("data-palette") ?? docEl?.getAttribute("data-palette");
  const palette: "flyme" | "editorial" =
    rawPalette === "editorial" || state.settings?.readerPalette === "editorial" ? "editorial" : "flyme";
  const fontSizeScale =
    typeof state.settings?.readerFontSizeScale === "number" ? state.settings.readerFontSizeScale : 100;
  const reduceTransparency = Boolean(state.settings?.reduceTransparency);
  return { theme, palette, fontSizeScale, reduceTransparency };
}

function postMessage(message: TableViewerChannelMessage): void {
  channel?.postMessage(message);
}

function postRender(): void {
  if (!channel || !latestHtml) {
    return;
  }
  postMessage({
    type: "render",
    owner: ownerToken,
    html: latestHtml,
    mode: latestMode,
    fontSizeScale:
      latestAppearance?.fontSizeScale ??
      (typeof state.settings?.readerFontSizeScale === "number" ? state.settings.readerFontSizeScale : 100),
    reduceTransparency: latestAppearance?.reduceTransparency ?? Boolean(state.settings?.reduceTransparency)
  });
}

function onChannelMessage(event: MessageEvent): void {
  const message = parseTableViewerMessage(event.data);
  if (!message || message.owner !== ownerToken) {
    return;
  }
  if (message.type === "ready") {
    postRender();
    return;
  }
  if (message.type === "mode") {
    latestMode = message.mode;
    latestModeCallback?.(message.mode);
  }
}

function onWindowRemoved(windowId: number): void {
  if (trackedWindowId !== windowId) {
    return;
  }
  trackedWindowId = null;
}

function ensurePageModeListener(): void {
  if (listeningPageModeMessage || typeof chrome === "undefined" || !chrome.runtime?.onMessage) {
    return;
  }
  chrome.runtime.onMessage.addListener((rawMessage, sender) => {
    const message = parsePageTableViewerModeMessage(rawMessage);
    if (!message || message.owner !== ownerToken) {
      return;
    }
    if (activePageTabId === null || sender.tab?.id !== activePageTabId) {
      return;
    }
    latestMode = message.mode;
    latestModeCallback?.(message.mode);
  });
  listeningPageModeMessage = true;
}

function ensureStandaloneInfrastructure(): boolean {
  if (typeof chrome === "undefined" || !chrome.windows || typeof chrome.windows.create !== "function") {
    return false;
  }
  if (typeof BroadcastChannel === "undefined") {
    return false;
  }
  if (!channel) {
    channel = new BroadcastChannel(TABLE_VIEWER_CHANNEL_NAME);
    channel.addEventListener("message", onChannelMessage);
  }
  if (!listeningWindowRemoved) {
    chrome.windows.onRemoved.addListener(onWindowRemoved);
    listeningWindowRemoved = true;
  }
  return true;
}

async function createViewerWindow(): Promise<boolean> {
  try {
    const params = new URLSearchParams({
      owner: ownerToken,
      closeSvg: renderUiIcon("close")
    });
    const url = `${chrome.runtime.getURL(TABLE_VIEWER_HTML_PATH)}?${params.toString()}`;
    const created = await chrome.windows.create({
      url,
      type: "popup",
      width: POPUP_INITIAL_WIDTH,
      height: POPUP_INITIAL_HEIGHT,
      focused: true
    });
    if (typeof created.id !== "number") {
      return false;
    }
    trackedWindowId = created.id;
    postRender();
    return true;
  } catch (error) {
    logWarn("[BILISCRIPT] failed to create table viewer window", error);
    return false;
  }
}

async function openStandaloneTableViewerWindow(
  request: MarkdownTableWindowOpenerRequest,
  appearance: TableViewerAppearanceSnapshot,
  onViewerModeChange: (mode: ReaderTableDisplay) => void
): Promise<boolean> {
  if (!ensureStandaloneInfrastructure()) {
    return false;
  }
  latestHtml = request.tableHtml;
  latestMode = request.mode;
  latestAppearance = appearance;
  latestModeCallback = onViewerModeChange;

  if (trackedWindowId !== null) {
    try {
      await chrome.windows.get(trackedWindowId);
      postRender();
      await chrome.windows.update(trackedWindowId, { focused: true });
      return true;
    } catch {
      trackedWindowId = null;
    }
  }

  if (creatingPromise) {
    return creatingPromise;
  }
  creatingPromise = createViewerWindow().finally(() => {
    creatingPromise = null;
  });
  return creatingPromise;
}

function isInjectablePageUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol === "file:") {
    return true;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  if (
    parsed.hostname === "chromewebstore.google.com" ||
    (parsed.hostname === "chrome.google.com" && parsed.pathname.startsWith("/webstore")) ||
    parsed.hostname === "addons.mozilla.org" ||
    parsed.hostname === "microsoftedge.microsoft.com"
  ) {
    return false;
  }
  return true;
}

async function resolveTargetTab(): Promise<chrome.tabs.Tab | null> {
  if (typeof chrome === "undefined" || !chrome.tabs) {
    return null;
  }
  const boundTabId =
    (typeof window !== "undefined" ? window.__BILISCRIPT_SIDE_PANEL_HOST__?.tabId : undefined) ||
    generalPanel()?.currentTab() ||
    0;
  if (boundTabId > 0 && typeof chrome.tabs.get === "function") {
    const tab = await chrome.tabs.get(boundTabId).catch(() => null);
    if (tab && tab.id === boundTabId) {
      return tab;
    }
  }
  if (typeof chrome.tabs.query === "function") {
    const tabs = await chrome.tabs
      .query({ currentWindow: true, active: true, windowType: "normal" })
      .catch(() => []);
    return tabs[0] ?? null;
  }
  return null;
}

async function probeTargetPage(): Promise<ProbedPageState | null> {
  if (typeof chrome === "undefined" || !chrome.scripting?.executeScript) {
    return null;
  }
  const tab = await resolveTargetTab();
  if (!tab?.id || tab.active === false || tab.discarded || tab.pendingUrl || tab.status === "loading") {
    return null;
  }
  if (!isInjectablePageUrl(tab.url)) {
    return null;
  }
  if (tab.url?.startsWith("file:") && typeof chrome.extension?.isAllowedFileSchemeAccess === "function") {
    const allowed = await chrome.extension.isAllowedFileSchemeAccess().catch(() => false);
    if (!allowed) {
      return null;
    }
  }
  try {
    const [probe] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: (globalKey: string) => ({
        width: window.innerWidth,
        visible: document.visibilityState !== "hidden" && !document.hidden,
        installed: Boolean(Reflect.get(globalThis, globalKey)),
        isHtml: Boolean(
          document.documentElement &&
          document.body &&
          document.contentType !== "application/pdf"
        )
      }),
      args: [PAGE_TABLE_VIEWER_GLOBAL_KEY]
    });
    const result: unknown = probe?.result;
    if (!result || typeof result !== "object") {
      return null;
    }
    const rawWidth: unknown = Reflect.get(result, "width");
    const width = typeof rawWidth === "number" && Number.isFinite(rawWidth) ? rawWidth : 0;
    const canMount = Boolean(Reflect.get(result, "visible")) && Boolean(Reflect.get(result, "isHtml")) && width > 0;
    return {
      tabId: tab.id,
      width,
      canMount,
      installed: Boolean(Reflect.get(result, "installed"))
    };
  } catch {
    return null;
  }
}

async function loadPageViewerCssTexts(): Promise<readonly string[] | null> {
  if (typeof chrome === "undefined" || typeof chrome.runtime?.getURL !== "function" || typeof fetch !== "function") {
    return null;
  }
  if (!pageCssPromise) {
    pageCssPromise = Promise.all(
      PAGE_VIEWER_CSS_PATHS.map(async (relPath) => {
        const response = await fetch(chrome.runtime.getURL(relPath));
        if (!response.ok) {
          throw new Error(`Failed to load ${relPath}: ${response.status}`);
        }
        return response.text();
      })
    ).catch((error) => {
      logWarn("[BILISCRIPT] failed to load table viewer styles for page overlay", error);
      pageCssPromise = null;
      return null;
    });
  }
  return pageCssPromise;
}

async function openInTargetPage(
  page: ProbedPageState,
  request: MarkdownTableWindowOpenerRequest,
  appearance: TableViewerAppearanceSnapshot,
  onViewerModeChange: (mode: ReaderTableDisplay) => void
): Promise<boolean> {
  if (typeof chrome === "undefined" || !chrome.scripting?.executeScript) {
    return false;
  }
  try {
    const needInstall = !page.installed;
    if (needInstall) {
      cssSentTabs.delete(page.tabId);
      await chrome.scripting.executeScript({
        target: { tabId: page.tabId },
        files: [PAGE_TABLE_VIEWER_SCRIPT_PATH]
      });
    }
    const needCss = needInstall || !cssSentTabs.has(page.tabId);
    const cssTexts = needCss ? await loadPageViewerCssTexts() : [];
    if (needCss && (!cssTexts || cssTexts.length === 0)) {
      return false;
    }

    ensurePageModeListener();
    latestHtml = request.tableHtml;
    latestMode = request.mode;
    latestAppearance = appearance;
    latestModeCallback = onViewerModeChange;
    activePageTabId = page.tabId;

    const payload: PageTableViewerOpenPayload = {
      owner: ownerToken,
      html: request.tableHtml,
      mode: request.mode,
      theme: appearance.theme,
      palette: appearance.palette,
      fontSizeScale: appearance.fontSizeScale,
      reduceTransparency: appearance.reduceTransparency,
      cssTexts: cssTexts ?? []
    };

    const [opened] = await chrome.scripting.executeScript({
      target: { tabId: page.tabId },
      func: (globalKey: string, openPayload: PageTableViewerOpenPayload) => {
        const controller = Reflect.get(globalThis, globalKey);
        if (!controller || typeof controller !== "object") {
          return false;
        }
        const openFn = Reflect.get(controller, "open");
        return typeof openFn === "function" ? Boolean(openFn.call(controller, openPayload)) : false;
      },
      args: [PAGE_TABLE_VIEWER_GLOBAL_KEY, payload]
    });
    if (opened?.result === true) {
      cssSentTabs.add(page.tabId);
      return true;
    }
    return false;
  } catch (error) {
    logWarn("[BILISCRIPT] failed to open table viewer overlay on page", error);
    return false;
  }
}

const defaultDeps: SidePanelTableViewerDeps = {
  getPanelWidth: () => (typeof window !== "undefined" ? window.innerWidth : 0),
  probeTargetPage,
  openInPage: openInTargetPage,
  openStandaloneWindow: openStandaloneTableViewerWindow
};

export async function openSidePanelTableViewerWithDeps(
  request: MarkdownTableWindowOpenerRequest,
  onViewerModeChange: (mode: ReaderTableDisplay) => void,
  deps: SidePanelTableViewerDeps = defaultDeps
): Promise<boolean> {
  const appearance = resolveAppearance(request);
  const panelWidth = deps.getPanelWidth();
  const page = await deps.probeTargetPage();
  const plan = selectSidePanelTableViewerPlan({ panelWidth, page });

  for (const target of plan) {
    if (target === "inline") {
      return false;
    }
    if (target === "page" && page) {
      if (await deps.openInPage(page, request, appearance, onViewerModeChange)) {
        return true;
      }
      continue;
    }
    if (target === "window") {
      if (await deps.openStandaloneWindow(request, appearance, onViewerModeChange)) {
        return true;
      }
    }
  }
  return false;
}

export async function openSidePanelTableViewer(
  request: MarkdownTableWindowOpenerRequest,
  onViewerModeChange: (mode: ReaderTableDisplay) => void
): Promise<boolean> {
  return openSidePanelTableViewerWithDeps(request, onViewerModeChange, defaultDeps);
}
