import {
  isBangumiPlayPage,
  isCheesePlayPage,
  isReaderMode,
  isSupportedVideoPage,
  supportsReaderModeUrlSync
} from "../bilibili/video-id-shared.js";
import { buildReaderModeUrl } from "../bilibili/reader-url.js";
import { consumeRuntimeLastError, dispatchContentScriptMessage } from "../shared/messaging.js";
import { formatReaderOpenFailureMessage } from "@biliscript/core/shared/content-error-sentinels";
import {
  initSidePanelPageState,
  isBrowserSidePanelModeEnabled,
  isSidePanelOpenForTab
} from "../shared/side-panel-page-state.js";
import { isExtensionContextInvalidated, isFirefoxRuntime } from "../shared/runtime-capabilities.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { normalizeShowVideoPageReaderButton } from "@biliscript/core/settings/validators";
import { state, isReaderViewOpen } from "@biliscript/reader/state/page-state";
import {
  getShortcutBinding,
  isDefaultChromeCommandCombo,
  isEditableKeyboardTarget,
  isShortcutRecordingActive,
  matchShortcutEvent
} from "../shared/shortcuts.js";
import { isReaderShellIntact } from "../reader/shell-intact.js";
import { bindPanelPreloadOnButton } from "./panel-preload.js";
import { withReader } from "./reader-gate.js";
import {
  BILI_HOST_SELECTORS,
  TOOLBAR_HOST_SELECTOR,
  querySelectorFallback
} from "../bilibili/host-selectors.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { isReaderDetached, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { SELF_HEAL_INTERVAL_MS } from "@biliscript/core/shared/self-heal";
import { logInfoAlways } from "@biliscript/core/shared/logging";
import {
  cleanYoutubeWatchUrl,
  detectActiveSite,
  getSiteCapabilities,
  isYoutubeWatchPage
} from "@biliscript/reader/shared/site";
import { isYoutubeBroadcastRestricted, isYoutubeShortsPage } from "../youtube/broadcast-phase.js";
import {
  disposeEnhancedSubtitleControl,
  initEnhancedSubtitleControl
} from "../bilibili/enhanced-subtitle-control.js";
import {
  disposePlayerControlBar,
  initPlayerControlBar
} from "./player-control-bar.js";
import {
  detectBilibiliHostTheme,
  detectSystemTheme,
  watchExternalThemeChanges
} from "../shared/host-theme.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";

const SCRIPT_BUTTON_ID = "biliscript-script-button";

const REINJECT_INTERVAL_MS = SELF_HEAL_INTERVAL_MS;
const PAUSED_INTERVAL_MS = 2000;

const BUTTON_BASE_STYLE =
  "display:inline-flex;align-items:center;justify-content:center;gap:var(--bs-gap-detail, 4px);box-sizing:border-box;" +
  "height:34px;padding:0 var(--biliscript-space-xl, 20px);border:none;border-radius:8px;cursor:pointer;" +
  "font-size:14px;font-weight:500;line-height:20px;color:#fff;white-space:nowrap;";

const YOUTUBE_BUTTON_BASE_STYLE =
  "display:inline-flex;align-items:center;justify-content:center;gap:var(--bs-gap-detail, 4px);box-sizing:border-box;" +
  "height:36px;padding:0 var(--biliscript-space-lg, 16px);border-radius:18px;cursor:pointer;flex-shrink:0;" +
  "font-size:14px;font-weight:500;line-height:36px;white-space:nowrap;";

const YOUTUBE_SHORTS_BUTTON_BASE_STYLE =
  "display:flex;flex-direction:column;align-items:center;justify-content:center;box-sizing:border-box;" +
  "width:48px;height:48px;padding:0;border-radius:50%;cursor:pointer;flex-shrink:0;" +
  "font-size:12px;font-weight:600;line-height:1.2;white-space:nowrap;margin:8px auto 0;";

type YoutubeHostAdapterModule = typeof import("../youtube/host-adapter.js");
let youtubeHostAdapter: YoutubeHostAdapterModule | null = null;
let youtubeHostAdapterLoading: Promise<void> | null = null;
let youtubeThemeUnwatch: (() => void) | null = null;

function isYoutubeSiteActive(): boolean {
  return detectActiveSite() === "youtube";
}

function resolveActionReaderUrl(): string {
  if (isYoutubeSiteActive()) {
    return cleanYoutubeWatchUrl(location.href) || location.href;
  }
  if (!supportsReaderModeUrlSync(location.href)) {
    return location.href;
  }
  return buildReaderModeUrl(location.href);
}

function ensureYoutubeHostAdapter(): YoutubeHostAdapterModule | null {
  if (youtubeHostAdapter) {
    return youtubeHostAdapter;
  }
  if (!youtubeHostAdapterLoading) {
    youtubeHostAdapterLoading = import("../youtube/host-adapter.js")
      .then((mod) => {
        if (disposeIfContextInvalidated()) {
          return;
        }
        youtubeHostAdapter = mod;
        syncScriptButton();
      })
      .catch(() => {})
      .finally(() => {
        youtubeHostAdapterLoading = null;
      });
  }
  return null;
}

function unwatchYoutubeTheme(): void {
  if (youtubeThemeUnwatch) {
    youtubeThemeUnwatch();
    youtubeThemeUnwatch = null;
  }
}

function ensureYoutubeThemeWatcher(): void {
  if (youtubeThemeUnwatch) {
    return;
  }
  youtubeThemeUnwatch = watchExternalThemeChanges(() => {
    if (disposeIfContextInvalidated()) {
      return;
    }
    const existing = document.getElementById(SCRIPT_BUTTON_ID);
    if (existing?.isConnected && existing === ownedButton && isYoutubeSiteActive()) {
      styleYoutubeScriptButton(existing);
    }
  }, { doc: document });
}

function isSupportedActiveSitePage(): boolean {
  if (isYoutubeSiteActive()) {
    return isYoutubeWatchPage(location.href);
  }
  return isSupportedVideoPage();
}

let videoPageReaderButtonPrefReady = false;
let showVideoPageReaderButton = DEFAULT_SETTINGS.showVideoPageReaderButton;

function shouldMountVideoPageReaderButton(): boolean {
  return videoPageReaderButtonPrefReady && showVideoPageReaderButton;
}

function applyVideoPageReaderButtonPreference(enabled: boolean): void {
  showVideoPageReaderButton = enabled;
  videoPageReaderButtonPrefReady = true;
  state.patchSettings({ showVideoPageReaderButton: enabled });
  syncScriptButton();
}

async function hydrateVideoPagePreferences(): Promise<void> {
  let enabled = DEFAULT_SETTINGS.showVideoPageReaderButton;
  try {
    const data = await chrome.storage?.sync?.get?.(["showVideoPageReaderButton"]);
    if (data && Object.prototype.hasOwnProperty.call(data, "showVideoPageReaderButton")) {
      enabled = normalizeShowVideoPageReaderButton(data.showVideoPageReaderButton);
    }
  } catch {
    enabled = DEFAULT_SETTINGS.showVideoPageReaderButton;
  }
  if (disposeIfContextInvalidated()) {
    return;
  }
  if (!videoPageReaderButtonPrefReady) {
    applyVideoPageReaderButtonPreference(enabled);
    return;
  }
  syncScriptButton();
}

function watchVideoPagePreferences(): () => void {
  return watchStorageKeys(
    (changes) => {
      if (disposeIfContextInvalidated()) {
        return;
      }
      const change = changes.showVideoPageReaderButton;
      if (!change) {
        return;
      }
      const enabled =
        change.newValue === undefined
          ? DEFAULT_SETTINGS.showVideoPageReaderButton
          : normalizeShowVideoPageReaderButton(change.newValue);
      applyVideoPageReaderButtonPreference(enabled);
    },
    { sync: ["showVideoPageReaderButton"] }
  );
}

const MODULE_BOOT_AT = Date.now();
let mountTimingLogged = false;
let disposed = false;
let ownedButton: HTMLButtonElement | null = null;
let unwatchButtonPref: (() => void) | null = null;
let pageEntryKeydownHandler: ((event: KeyboardEvent) => void) | null = null;
const moduleCleanupCallbacks: Array<() => void> = [];

function disposeIfContextInvalidated(): boolean {
  if (disposed) {
    return true;
  }
  if (!isExtensionContextInvalidated()) {
    return false;
  }
  disposeScriptButton();
  return true;
}

export function disposeScriptButton(): void {
  disposed = true;
  if (tickTimer) {
    window.clearInterval(tickTimer);
    tickTimer = 0;
    tickIntervalMs = 0;
  }
  unwatchYoutubeTheme();
  unbindToolbarObserver();
  unwatchButtonPref?.();
  unwatchButtonPref = null;
  for (const unsub of moduleCleanupCallbacks.splice(0, moduleCleanupCallbacks.length)) {
    unsub();
  }
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", onDocumentVisibilityChange);
    if (pageEntryKeydownHandler) {
      document.removeEventListener("keydown", pageEntryKeydownHandler);
      pageEntryKeydownHandler = null;
    }
  }
  anchorPhase = "init";
  anchorGraceBeats = 0;
  anchorGraceWaitLogged = false;
  anchorSeat = null;
  if (ownedButton?.isConnected) {
    ownedButton.remove();
  }
  ownedButton = null;
}

function onDocumentVisibilityChange(): void {
  if (disposeIfContextInvalidated()) {
    return;
  }
  if (!document.hidden) {
    setTickInterval(REINJECT_INTERVAL_MS);
    syncScriptButton();
  }
}

document.addEventListener("visibilitychange", onDocumentVisibilityChange);
moduleCleanupCallbacks.push(
  contentEventBus.on("reader:closed", () => {
    if (disposeIfContextInvalidated()) {
      return;
    }
    setTickInterval(REINJECT_INTERVAL_MS);
    syncScriptButton();
  }),
  contentEventBus.on("side-panel:state-changed", () => {
    if (disposeIfContextInvalidated()) {
      return;
    }
    setTickInterval(REINJECT_INTERVAL_MS);
    syncScriptButton();
  }),
  contentEventBus.on("host:url-change", () => {
    if (disposeIfContextInvalidated()) {
      return;
    }
    unbindToolbarObserver();
    setTickInterval(REINJECT_INTERVAL_MS);
    syncScriptButton();
  }),
  onActiveHostChange(() => {
    if (disposeIfContextInvalidated()) {
      return;
    }
    setTickInterval(REINJECT_INTERVAL_MS);
    syncScriptButton();
  })
);

let tickTimer = 0;
let tickIntervalMs = 0;

function setTickInterval(ms: number): void {
  if (tickTimer && tickIntervalMs === ms) {
    return;
  }
  if (tickTimer) {
    window.clearInterval(tickTimer);
  }
  tickTimer = window.setInterval(syncScriptButton, ms);
  tickIntervalMs = ms;
}

const RESTORE_CONFIRM_TICKS = 3;
const RESTORE_RETRY_BACKOFF_MS = 4000;
let brokenTicks = 0;
let lastRestoreAt = 0;

function syncScriptButton(): void {
  if (disposeIfContextInvalidated()) {
    return;
  }
  if (!isSupportedActiveSitePage()) {
    brokenTicks = 0;
    anchorPhase = "init";
    anchorGraceBeats = 0;
    setTickInterval(REINJECT_INTERVAL_MS);
    disposeEnhancedSubtitleControl();
    disposePlayerControlBar();
    removeScriptButton();
    return;
  }
  if (getSiteCapabilities(detectActiveSite()).supportsEnhancedPlayerSubtitles) {
    initEnhancedSubtitleControl();
  }
  initPlayerControlBar();
  if (!isYoutubeSiteActive()) {
    unwatchYoutubeTheme();
  }
  if (isSidePanelOpenForTab() && !isFirefoxRuntime()) {
    brokenTicks = 0;
    setTickInterval(PAUSED_INTERVAL_MS);
    removeScriptButton();
    return;
  }
  const viewOpen = isReaderViewOpen();
  const readerUrlMode =
    !isBrowserSidePanelModeEnabled() &&
    !isYoutubeSiteActive() &&
    supportsReaderModeUrlSync() &&
    isReaderMode();
  if (viewOpen && isReaderShellIntact()) {
    brokenTicks = 0;
    setTickInterval(PAUSED_INTERVAL_MS);
    if (isReaderDetached() && shouldMountVideoPageReaderButton()) {
      injectScriptButton();
    } else {
      removeScriptButton();
    }
    return;
  }
  if (viewOpen || readerUrlMode) {
    setTickInterval(REINJECT_INTERVAL_MS);
    if (++brokenTicks >= RESTORE_CONFIRM_TICKS) {
      const now = Date.now();
      if (now - lastRestoreAt >= RESTORE_RETRY_BACKOFF_MS) {
        brokenTicks = 0;
        lastRestoreAt = now;
        dispatchContentScriptMessage(
          { type: "reader-restore", readerUrl: resolveActionReaderUrl() },
          () => {}
        );
      }
    }
    return;
  }
  brokenTicks = 0;
  setTickInterval(REINJECT_INTERVAL_MS);
  if (shouldMountVideoPageReaderButton()) {
    injectScriptButton();
  } else {
    removeScriptButton();
  }
}

type AnchorPhase = "init" | "anchor" | "grace" | "fallback";
let anchorPhase: AnchorPhase = "init";
let anchorGraceBeats = 0;
let anchorGraceWaitLogged = false;
const ANCHOR_GRACE_BEATS = 2;

function logAnchor(message: string): void {
  logInfoAlways(`[BILISCRIPT] script-button: ${message}`);
}

function logMountTiming(target: string): void {
  if (mountTimingLogged) {
    return;
  }
  mountTimingLogged = true;
  logAnchor(`按钮已挂载（${target}），装载→挂载耗时 ${Date.now() - MODULE_BOOT_AT}ms`);
}

let anchorSeat: HTMLElement | null = null;

function isOwnedConnectedButton(node: HTMLElement | null): node is HTMLButtonElement {
  return node instanceof HTMLButtonElement && node === ownedButton && node.isConnected;
}

function acquireScriptButton(existing: HTMLElement | null): HTMLButtonElement {
  if (isOwnedConnectedButton(existing)) {
    return existing;
  }
  if (existing?.isConnected) {
    existing.remove();
  }
  return createScriptButton();
}

export function injectScriptButton(): void {
  if (disposeIfContextInvalidated()) {
    return;
  }
  if (!shouldMountVideoPageReaderButton()) {
    removeScriptButton();
    return;
  }
  if (isYoutubeSiteActive()) {
    injectYoutubeScriptButton();
    return;
  }
  const existing = document.getElementById(SCRIPT_BUTTON_ID);
  if (isOwnedConnectedButton(existing) && anchorSeat && existing.nextElementSibling === anchorSeat && isToolbarObserverActive()) {
    anchorPhase = "anchor";
    anchorGraceBeats = 0;
    anchorGraceWaitLogged = false;
    return;
  }
  const hostPresent = document.querySelector(TOOLBAR_HOST_SELECTOR) !== null;
  if (!hostPresent) {
    waitForToolbarHost();
  } else if (!isToolbarObserverActive()) {
    bindToolbarObserver();
  }
  const complaint = hostPresent ? findComplaintNode() : null;

  if (complaint && complaint.parentElement) {
    if (anchorPhase !== "anchor") {
      logAnchor(
        anchorPhase === "fallback"
          ? "锚点①恢复，升回「稿件举报」左侧"
          : "锚点①命中"
      );
    }
    anchorPhase = "anchor";
    anchorGraceBeats = 0;
    anchorGraceWaitLogged = false;
    if (isOwnedConnectedButton(existing) && existing.nextElementSibling === complaint) {
      anchorSeat = complaint;
      return;
    }
    const button = acquireScriptButton(existing);
    styleScriptButton(button, { position: "before-complaint" });
    complaint.parentElement.insertBefore(button, complaint);
    anchorSeat = complaint;
    bindPanelPreloadOnButton(button);
    logMountTiming("锚点①「稿件举报」左侧");
    return;
  }

  if (anchorPhase === "anchor") {
    anchorPhase = "grace";
    anchorGraceBeats = ANCHOR_GRACE_BEATS;
    anchorGraceWaitLogged = false;
    logAnchor("锚点①失配（「稿件举报」节点消失），进入宽限等待重渲染恢复");
  }
  if (anchorPhase === "grace") {
    if (anchorGraceBeats > 0) {
      anchorGraceBeats -= 1;
      if (isOwnedConnectedButton(existing)) {
        return;
      }
      if (!anchorGraceWaitLogged) {
        anchorGraceWaitLogged = true;
        logAnchor("宽限期内暂不注入（等锚点①恢复，避免闪漂）");
      }
      return;
    }
    anchorPhase = "fallback";
    anchorGraceWaitLogged = false;
    logAnchor("宽限耗尽，锚点①未恢复");
  }

  anchorSeat = null;
  const toolbarLeft = hostPresent ? findToolbarLeftWithoutRight() : null;
  if (toolbarLeft && toolbarLeft.parentElement) {
    anchorPhase = "fallback";
    if (isOwnedConnectedButton(existing) && existing.previousElementSibling === toolbarLeft) {
      return;
    }
    const button = acquireScriptButton(existing);
    styleScriptButton(button, { position: "toolbar-end" });
    toolbarLeft.parentElement.insertBefore(button, toolbarLeft.nextSibling);
    bindPanelPreloadOnButton(button);
    logMountTiming("工具栏右侧槽位（无「稿件举报」时）");
    return;
  }

  const directToolbarHost = hostPresent ? findDirectToolbarHost() : null;
  if (directToolbarHost) {
    anchorPhase = "fallback";
    if (isOwnedConnectedButton(existing) && existing.parentElement === directToolbarHost) {
      return;
    }
    const button = acquireScriptButton(existing);
    styleScriptButton(button, { position: "toolbar-end" });
    directToolbarHost.appendChild(button);
    bindPanelPreloadOnButton(button);
    logMountTiming("番剧/课堂工具栏宿主");
    return;
  }

  if (existing?.isConnected) {
    existing.remove();
  }
  if (existing === ownedButton) {
    ownedButton = null;
  }
}

function createScriptButton(): HTMLButtonElement {
  const button = document.createElement("button");
  button.id = SCRIPT_BUTTON_ID;
  button.type = "button";
  button.textContent = "文摘";
  button.title = "阅读这期视频的字幕与文摘";
  button.setAttribute("aria-label", "阅读这期视频的字幕与文摘");
  button.setAttribute("data-biliscript-extension-node", "script-button");
  button.addEventListener("click", handleScriptButtonClick);
  ownedButton = button;
  return button;
}

export function removeScriptButton(): void {
  unwatchYoutubeTheme();
  unbindToolbarObserver();
  anchorPhase = "init";
  anchorGraceBeats = 0;
  anchorGraceWaitLogged = false;
  anchorSeat = null;
  ownedButton = null;
  document.getElementById(SCRIPT_BUTTON_ID)?.remove();
}

let toolbarObserver: MutationObserver | null = null;
let toolbarObserverTargets: Element[] = [];
let toolbarFrame = 0;
let toolbarWaitFrames = 0;
const TOOLBAR_WAIT_FRAMES = 8;

function onToolbarMutation(): void {
  if (typeof document === "undefined" || disposeIfContextInvalidated()) return;
  if (ownedButton?.isConnected && anchorSeat && ownedButton.nextElementSibling === anchorSeat) return;
  syncScriptButton();
}

function waitForToolbarHost(): void {
  if (toolbarObserver) unbindToolbarObserver();
  if (toolbarWaitFrames >= TOOLBAR_WAIT_FRAMES || toolbarFrame) return;
  toolbarWaitFrames += 1;
  toolbarFrame = window.requestAnimationFrame(() => {
    toolbarFrame = 0;
    if (isYoutubeSiteActive() || document.querySelector(TOOLBAR_HOST_SELECTOR)) {
      syncScriptButton();
    } else {
      waitForToolbarHost();
    }
  });
}

function bindYoutubeObserver(host: HTMLElement | null): void {
  if (typeof MutationObserver === "undefined") {
    return;
  }
  if (!host) {
    waitForToolbarHost();
    return;
  }
  if (toolbarObserverTargets[0] === host && isToolbarObserverActive()) return;
  unbindToolbarObserver();
  toolbarObserver = new MutationObserver(onToolbarMutation);
  toolbarObserverTargets = [host];
  if (isYoutubeShortsPage(location.href)) {
    toolbarObserver.observe(host, { childList: true });
    return;
  }
  toolbarObserver.observe(host, { childList: true, subtree: true });
  if (host.parentElement) {
    toolbarObserver.observe(host.parentElement, { childList: true });
    toolbarObserverTargets.push(host.parentElement);
  }
  const flexy = youtubeHostAdapter?.getYoutubeWatchFlexy(document);
  if (flexy && flexy !== host && flexy !== host.parentElement) {
    toolbarObserver.observe(flexy, { childList: true });
    toolbarObserverTargets.push(flexy);
  }
}

function injectYoutubeScriptButton(): void {
  anchorSeat = null;
  if (
    !isYoutubeWatchPage(location.href) ||
    isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)
  ) {
    removeScriptButton();
    return;
  }
  ensureYoutubeThemeWatcher();
  const adapter = ensureYoutubeHostAdapter();
  if (!adapter) {
    return;
  }
  const host = adapter.findYoutubeActionHost(document);
  bindYoutubeObserver(host);
  const existing = document.getElementById(SCRIPT_BUTTON_ID);
  if (!host) {
    if (existing?.isConnected) {
      existing.remove();
    }
    return;
  }
  if (isOwnedConnectedButton(existing) && existing.parentElement === host) {
    styleYoutubeScriptButton(existing);
    return;
  }
  const button = acquireScriptButton(existing);
  styleYoutubeScriptButton(button);
  host.appendChild(button);
  bindPanelPreloadOnButton(button);
  logMountTiming(isYoutubeShortsPage(location.href) ? "YouTube Shorts #actions" : "YouTube #actions");
}

function bindToolbarObserver(): void {
  if (typeof MutationObserver === "undefined") {
    return;
  }
  unbindToolbarObserver();
  toolbarObserver = new MutationObserver(onToolbarMutation);
  const hosts = document.querySelectorAll(TOOLBAR_HOST_SELECTOR);
  for (const host of hosts) {
    toolbarObserver.observe(host, { childList: true, subtree: true });
    toolbarObserverTargets.push(host);
  }
}

function isToolbarObserverActive(): boolean {
  return toolbarObserverTargets.length > 0 && toolbarObserverTargets.every((target) => target.isConnected);
}

function unbindToolbarObserver(): void {
  if (toolbarFrame) window.cancelAnimationFrame(toolbarFrame);
  toolbarFrame = 0;
  toolbarWaitFrames = 0;
  toolbarObserver?.disconnect();
  toolbarObserver = null;
  toolbarObserverTargets = [];
}

const COMPLAINT_CLASS_SIGNAL = /complaint/i;
const COMPLAINT_TEXT_SIGNAL = /稿件举报|投诉/;

function findComplaintNode(): HTMLElement | null {
  let best: HTMLElement | null = null;
  let bestScore = 0;
  const consider = (node: Element, requireBoth = false): void => {
    if (bestScore >= 2 || !(node instanceof HTMLElement) || !node.parentElement) {
      return;
    }
    const classHit = COMPLAINT_CLASS_SIGNAL.test(
      typeof node.className === "string" ? node.className : ""
    );
    const attrText = [
      node.getAttribute("aria-label"),
      node.getAttribute("title"),
      node.getAttribute("data-text")
    ]
      .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
      .join(" ");
    const textHit =
      COMPLAINT_TEXT_SIGNAL.test(attrText) ||
      ((classHit || node.firstElementChild === null) &&
        COMPLAINT_TEXT_SIGNAL.test(node.textContent ?? ""));
    if ((!classHit && !textHit) || (requireBoth && !(classHit && textHit))) {
      return;
    }
    const score = (classHit ? 1 : 0) + (textHit ? 1 : 0);
    if (score > bestScore) {
      best = node;
      bestScore = score;
    }
  };
  for (const host of document.querySelectorAll(TOOLBAR_HOST_SELECTOR)) {
    host.querySelectorAll("*").forEach((node) => consider(node));
  }
  if (bestScore < 2) {
    document.querySelectorAll("[class*='complaint']").forEach((node) => consider(node, true));
  }
  return best;
}

function findToolbarLeftWithoutRight(): HTMLElement | null {
  for (const host of document.querySelectorAll(TOOLBAR_HOST_SELECTOR)) {
    if (host.querySelector(".video-toolbar-right, .video-toolbar-content_right")) {
      continue;
    }
    const left = host.querySelector(".video-toolbar-left, .video-toolbar-content_left");
    if (left instanceof HTMLElement && left.parentElement) {
      return left;
    }
  }
  return null;
}

function findDirectToolbarHost(): HTMLElement | null {
  const ogvHost = querySelectorFallback<HTMLElement>(
    BILI_HOST_SELECTORS.ogvToolbarHosts,
    document,
    (el) => !el.querySelector(".video-toolbar-right, .video-toolbar-content_right")
  );
  if (ogvHost) {
    return ogvHost;
  }
  if (!isBangumiPlayPage() && !isCheesePlayPage()) {
    return null;
  }
  return querySelectorFallback<HTMLElement>(BILI_HOST_SELECTORS.toolbarHosts, document);
}

function styleYoutubeScriptButton(button: HTMLElement): void {
  const hostTheme = detectBilibiliHostTheme(document) ?? detectSystemTheme();
  const surface = isYoutubeShortsPage(location.href) ? "shorts" : "watch";
  if (
    button.dataset.biliscriptSite === "youtube" &&
    button.dataset.biliscriptHostTheme === hostTheme &&
    button.dataset.biliscriptSurface === surface
  ) {
    return;
  }
  const isDark = hostTheme === "dark";
  const background = isDark ? "rgba(255, 255, 255, 0.1)" : "rgba(0, 0, 0, 0.05)";
  const color = isDark ? "#f1f1f1" : "#0f0f0f";
  const border = isDark
    ? "1px solid rgba(255, 255, 255, 0.14)"
    : "1px solid rgba(0, 0, 0, 0.08)";
  button.dataset.biliscriptSite = "youtube";
  button.dataset.biliscriptHostTheme = hostTheme;
  button.dataset.biliscriptSurface = surface;
  button.style.cssText =
    surface === "shorts"
      ? `${YOUTUBE_SHORTS_BUTTON_BASE_STYLE}background:${background};color:${color};border:${border};`
      : `${YOUTUBE_BUTTON_BASE_STYLE}background:${background};color:${color};border:${border};margin-left:8px;`;
}

function styleScriptButton(
  button: HTMLElement,
  { position }: { position: "before-complaint" | "toolbar-end" }
): void {
  delete button.dataset.biliscriptSite;
  delete button.dataset.biliscriptHostTheme;
  button.style.cssText =
    position === "toolbar-end"
      ? `${BUTTON_BASE_STYLE}background:#fb7299;margin-left:auto;`
      : `${BUTTON_BASE_STYLE}background:#fb7299;margin-right:16px;`;
}

function handleScriptButtonClick(event: MouseEvent): void {
  event.preventDefault();
  event.stopPropagation();
  const button = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null;
  if (button?.getAttribute("aria-busy") === "true") {
    return;
  }
  const origLabel = button && button.dataset.biliscriptOriginalLabel
    ? button.dataset.biliscriptOriginalLabel
    : (button && button.textContent !== "文摘打开失败" ? (button.textContent || "文摘") : "文摘");
  const origTitle = button?.dataset.biliscriptOriginalTitle ?? (button?.getAttribute("aria-label") || "");
  if (button && button.textContent !== "文摘打开失败") {
    button.dataset.biliscriptOriginalLabel = origLabel;
    if (origTitle && origTitle !== button.title && !button.title.startsWith("文摘面板打开失败")) {
      button.dataset.biliscriptOriginalTitle = button.title;
    } else if (!button.dataset.biliscriptOriginalTitle && !origTitle.startsWith("文摘面板打开失败")) {
      button.dataset.biliscriptOriginalTitle = origTitle;
    }
  }

  const releaseBusy = () => {
    if (!button?.isConnected) return;
    button.disabled = false;
    button.removeAttribute("aria-busy");
  };
  const restoreReady = () => {
    releaseBusy();
    if (!button?.isConnected) return;
    if (button.textContent === "文摘打开失败") {
      button.textContent = button.dataset.biliscriptOriginalLabel || "文摘";
    }
    const savedTitle = button.dataset.biliscriptOriginalTitle || "";
    if (savedTitle) {
      button.title = savedTitle;
      button.setAttribute("aria-label", savedTitle);
    } else if (button.title.startsWith("文摘面板打开失败")) {
      button.removeAttribute("title");
      button.removeAttribute("aria-label");
    }
  };
  const showFailure = (error?: unknown) => {
    releaseBusy();
    if (!button?.isConnected) return;
    const message = formatReaderOpenFailureMessage(error);
    button.textContent = "文摘打开失败";
    button.title = message;
    button.setAttribute("aria-label", message);
  };

  if (button) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
  }
  if (isBrowserSidePanelModeEnabled()) {
    try {
      chrome.runtime.sendMessage(
        {
          type: "side-panel-open-request",
          intent: { action: "open", readerUrl: location.href }
        },
        (rawResponse: unknown) => {
          const runtimeError = consumeRuntimeLastError();
          let ok = false;
          let respError: unknown;
          if (rawResponse && typeof rawResponse === "object" && !Array.isArray(rawResponse)) {
            ok = Reflect.get(rawResponse, "ok") === true;
            respError = Reflect.get(rawResponse, "error");
          }
          if (runtimeError || !ok) {
            showFailure(runtimeError || respError);
            return;
          }
          restoreReady();
        }
      );
    } catch (error) {
      showFailure(error instanceof Error ? error.message : String(error));
    }
    return;
  }
  if (
    !isReaderDetached() &&
    (isReaderViewOpen() || (!isYoutubeSiteActive() && supportsReaderModeUrlSync() && isReaderMode()))
  ) {
    releaseBusy();
    return;
  }
  const dispatched = dispatchContentScriptMessage(
    { type: "reader-enter", readerUrl: resolveActionReaderUrl() },
    (response) => {
      if (!response?.ok) {
        showFailure(response?.error);
        return;
      }
      restoreReady();
    }
  );
  if (!dispatched) {
    showFailure();
  }
}

let pageEntryShortcutsBound = false;

function bindPageEntryShortcuts(): void {
  if (pageEntryShortcutsBound) {
    return;
  }
  pageEntryShortcutsBound = true;
  pageEntryKeydownHandler = (event: KeyboardEvent) => {
    if (disposeIfContextInvalidated()) {
      return;
    }
    if (event.defaultPrevented || isShortcutRecordingActive() || isEditableKeyboardTarget(event.target)) {
      return;
    }
    if (!isSupportedVideoPage() && !isReaderViewOpen()) {
      return;
    }
    const browserCommands = isFirefoxRuntime() && state.settings.readerSplitLayout;
    const toggleCombo = getShortcutBinding(state.settings, "toggleReader");
    if (toggleCombo && matchShortcutEvent(event, toggleCombo)) {
      if (browserCommands && isDefaultChromeCommandCombo("toggleReader", toggleCombo)) return;
      event.preventDefault();
      event.stopPropagation();
      if (isBrowserSidePanelModeEnabled()) {
        try {
          chrome.runtime.sendMessage(
            {
              type: "side-panel-toggle-request",
              intent: { action: "open", readerUrl: location.href }
            },
            () => {
              consumeRuntimeLastError();
            }
          );
        } catch {
        }
        return;
      }
      dispatchContentScriptMessage(
        { type: "reader-toggle", readerUrl: resolveActionReaderUrl() },
        () => {}
      );
      return;
    }
    const overviewCombo = getShortcutBinding(state.settings, "generateOverview");
    if (overviewCombo && matchShortcutEvent(event, overviewCombo)) {
      if (browserCommands && isDefaultChromeCommandCombo("generateOverview", overviewCombo)) return;
      event.preventDefault();
      event.stopPropagation();
      if (isBrowserSidePanelModeEnabled()) {
        try {
          chrome.runtime.sendMessage(
            {
              type: "side-panel-open-request",
              intent: { action: "overview", readerUrl: location.href, manual: true }
            },
            () => {
              consumeRuntimeLastError();
            }
          );
        } catch {
        }
        return;
      }
      dispatchContentScriptMessage(
        { type: "reader-enter", readerUrl: resolveActionReaderUrl(), overview: { manual: true } },
        () => {}
      );
      return;
    }
    if (isBrowserSidePanelModeEnabled() && isSidePanelOpenForTab()) {
      const loopCombo = getShortcutBinding(state.settings, "toggleSubtitleLoop");
      if (loopCombo && matchShortcutEvent(event, loopCombo)) {
        event.preventDefault();
        event.stopPropagation();
        try {
          chrome.runtime.sendMessage(
            {
              type: "side-panel-tab-event",
              event: { kind: "shortcut-action", action: "toggleSubtitleLoop" }
            },
            () => {
              consumeRuntimeLastError();
            }
          );
        } catch {
        }
        return;
      }
    }
    if (isReaderViewOpen() && !state.reader.readingSettingsExpanded) {
      const loopCombo = getShortcutBinding(state.settings, "toggleSubtitleLoop");
      if (loopCombo && matchShortcutEvent(event, loopCombo)) {
        event.preventDefault();
        event.stopPropagation();
        withReader("toggle subtitle loop shortcut", (reader) => reader.toggleCurrentSubtitleLoop());
      }
    }
  };
  document.addEventListener("keydown", pageEntryKeydownHandler);
}

initSidePanelPageState();
bindPageEntryShortcuts();
unwatchButtonPref = watchVideoPagePreferences();
syncScriptButton();
setTickInterval(REINJECT_INTERVAL_MS);
void hydrateVideoPagePreferences();
