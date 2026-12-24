import { buildPlayerAiQuickActionIconSvg } from "@biliscript/reader/ui/icons";
import { bindPanelPreloadOnButton } from "../ui/panel-preload.js";
import {
  findActivePlayerHost,
  getActivePlayerSiteCapabilities,
  isYoutubeActiveSite,
  releasePlayerAiStyles,
  retainPlayerAiStyles
} from "../ui/player-host-probe.js";
import { consumeRuntimeLastError, sendRuntimeMessage } from "../shared/messaging.js";
import {
  initSidePanelPageState,
  isBrowserSidePanelModeEnabled
} from "../shared/side-panel-page-state.js";
import { isExtensionContextInvalidated } from "../shared/runtime-capabilities.js";
import type { SidePanelIntent } from "../shared/side-panel-protocol.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { DEFAULT_SETTINGS, type PlayerAiActionMode } from "@biliscript/core/settings/defaults";
import {
  normalizePlayerAiActionMode,
  normalizePlayerAiQuickPrompt
} from "@biliscript/core/settings/validators";
import { getSettings } from "../core/runtime.js";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { exitPlayerFullscreenIfNeeded } from "../bilibili/fullscreen.js";
import { isReaderDetached } from "@biliscript/reader/shared/active-host";
import { state } from "@biliscript/reader/state/page-state";
import { playerAiState } from "./player-ai-state.js";
import { logInfoAlways } from "@biliscript/core/shared/logging";
import { observePlayerControls } from "../bilibili/player-control-mount.js";
import { PLAYER_SUBTITLE_CONTROL_ROOTS_SELECTOR } from "../bilibili/host-adapter.js";
import { isYoutubeBroadcastRestricted, isYoutubeShortsPage } from "../youtube/broadcast-phase.js";
import { YOUTUBE_PLAYER_SELECTORS, isYoutubeWatchDocument } from "../youtube/host-adapter.js";
import { createDisposableContext, type DisposableContext } from "../shared/disposable-context.js";

const STYLE_OWNER = "player-ai";

const PLAYER_AI_FRAME_RETRY_BUDGET = 20;
let playerAiQuickActionRetryCount = 0;
let playerAiQuickActionFrameRetriesLeft = PLAYER_AI_FRAME_RETRY_BUDGET;

const MODULE_BOOT_AT = Date.now();
let mountTimingLogged = false;
let ownedPlayerAiButton: HTMLButtonElement | null = null;

let playerAiObserverScope: DisposableContext | null = null;
let playerAiLayoutScope: DisposableContext | null = null;
interface CursorSync {
  host: HTMLElement;
  wrap: HTMLElement;
  scope: DisposableContext;
}
let playerAiQuickActionCursorSync: CursorSync | null = null;

let playerAiQuickActionMountedWrap: HTMLElement | null = null;
let playerAiQuickActionMountedHost: HTMLElement | null = null;

let playerAiSubtitleControlCalibrated = false;

const PLAYER_AI_HIT_SIZE_PX = 36;
const PLAYER_AI_ICON_SIZE_PX = 24;
const PLAYER_AI_BASE_COLOR = "rgba(var(--biliscript-primitive-color-white-rgb, 255, 255, 255), 0.92)";
const SIDE_PANEL_CLICK_DEBOUNCE_MS = 300;

let cachedPlayerAiActionMode: PlayerAiActionMode = DEFAULT_SETTINGS.playerAiActionMode;
let cachedPlayerAiQuickPrompt: string = DEFAULT_SETTINGS.playerAiQuickPrompt;
let playerAiActionPrefUnwatch: (() => void) | null = null;
let sidePanelClickSuppressedUntil = 0;

function readCachedPlayerAiActionConfig(): { mode: PlayerAiActionMode; prompt: string } {
  const mode = normalizePlayerAiActionMode(
    state.settings?.playerAiActionMode ?? cachedPlayerAiActionMode
  );
  const prompt = normalizePlayerAiQuickPrompt(
    state.settings?.playerAiQuickPrompt ?? cachedPlayerAiQuickPrompt
  );
  return { mode, prompt };
}

function initPlayerAiActionConfigCache(): void {
  if (state.settings?.playerAiActionMode !== undefined) {
    cachedPlayerAiActionMode = normalizePlayerAiActionMode(state.settings.playerAiActionMode);
  }
  if (state.settings?.playerAiQuickPrompt !== undefined) {
    cachedPlayerAiQuickPrompt = normalizePlayerAiQuickPrompt(state.settings.playerAiQuickPrompt);
  }
  if (!playerAiActionPrefUnwatch) {
    playerAiActionPrefUnwatch = watchStorageKeys(
      (changes) => {
        if (changes.playerAiActionMode) {
          const nextMode = normalizePlayerAiActionMode(
            changes.playerAiActionMode.newValue === undefined
              ? DEFAULT_SETTINGS.playerAiActionMode
              : changes.playerAiActionMode.newValue
          );
          cachedPlayerAiActionMode = nextMode;
          state.patchSettings({ playerAiActionMode: nextMode });
        }
        if (changes.playerAiQuickPrompt) {
          const nextPrompt = normalizePlayerAiQuickPrompt(
            changes.playerAiQuickPrompt.newValue === undefined
              ? DEFAULT_SETTINGS.playerAiQuickPrompt
              : changes.playerAiQuickPrompt.newValue
          );
          cachedPlayerAiQuickPrompt = nextPrompt;
          state.patchSettings({ playerAiQuickPrompt: nextPrompt });
        }
      },
      { sync: ["playerAiActionMode", "playerAiQuickPrompt"] }
    );
  }
  void Promise.resolve(
    chrome.storage?.sync?.get?.(["playerAiActionMode", "playerAiQuickPrompt"])
  )
    .then((data) => {
      if (!data || typeof data !== "object") {
        return;
      }
      if (Object.prototype.hasOwnProperty.call(data, "playerAiActionMode")) {
        cachedPlayerAiActionMode = normalizePlayerAiActionMode(data.playerAiActionMode);
        state.patchSettings({ playerAiActionMode: cachedPlayerAiActionMode });
      }
      if (Object.prototype.hasOwnProperty.call(data, "playerAiQuickPrompt")) {
        cachedPlayerAiQuickPrompt = normalizePlayerAiQuickPrompt(data.playerAiQuickPrompt);
        state.patchSettings({ playerAiQuickPrompt: cachedPlayerAiQuickPrompt });
      }
    })
    .catch(() => {});
}

function disposePlayerAiActionConfigCache(): void {
  playerAiActionPrefUnwatch?.();
  playerAiActionPrefUnwatch = null;
}

function buildSidePanelQuickActionIntent(): SidePanelIntent {
  const { mode, prompt } = readCachedPlayerAiActionConfig();
  if (mode === "overview") {
    return {
      action: "overview",
      readerUrl: location.href,
      manual: true
    };
  }
  if (mode === "note") {
    return {
      action: "quick-action",
      readerUrl: location.href,
      chat: { mode: "note", turnKind: "video-note" }
    };
  }
  return {
    action: "quick-action",
    readerUrl: location.href,
    chat: { mode, prompt, turnKind: "player-ai" }
  };
}

function isPlayerAiQuickActionMountedStable(): boolean {
  const wrap = playerAiQuickActionMountedWrap;
  const host = playerAiQuickActionMountedHost;
  const button = wrap?.firstElementChild;
  if (!(wrap instanceof HTMLElement) || !(host instanceof HTMLElement) || !(button instanceof HTMLButtonElement)) {
    return false;
  }
  return wrap.isConnected && host.isConnected && wrap.parentElement === host && findActivePlayerHost() === host;
}

function isPlayerAiQuickActionVisualsCurrent(button: HTMLElement): boolean {
  const wrap = button.parentElement;
  if (button.style.getPropertyValue("--biliscript-player-ai-action-icon-size") !== `${PLAYER_AI_ICON_SIZE_PX}px`) {
    return false;
  }
  if (!(wrap instanceof HTMLElement)) {
    return true;
  }
  return (
    wrap.style.getPropertyValue("--biliscript-player-ai-action-hit-size") === `${PLAYER_AI_HIT_SIZE_PX}px` &&
    wrap.style.getPropertyValue("--biliscript-player-ai-action-color") === PLAYER_AI_BASE_COLOR
  );
}

function tryRefreshPlayerAiQuickActionVisuals(): boolean {
  if (!isPlayerAiQuickActionMountedStable()) {
    return false;
  }
  const button = playerAiQuickActionMountedWrap?.firstElementChild;
  if (button instanceof HTMLButtonElement && !isPlayerAiQuickActionVisualsCurrent(button)) {
    syncPlayerAiQuickActionVisuals(button);
  }
  return true;
}

function clearPlayerAiQuickActionMountRecord(): void {
  playerAiQuickActionMountedWrap = null;
  playerAiQuickActionMountedHost = null;
}

export function resetPlayerAiQuickActionRetryCount(): void {
  playerAiQuickActionRetryCount = 0;
  playerAiQuickActionFrameRetriesLeft = PLAYER_AI_FRAME_RETRY_BUDGET;
}

export function startPlayerAiQuickAction(): void {
  initSidePanelPageState();
  initPlayerAiActionConfigCache();
  retainPlayerAiStyles(STYLE_OWNER);
  bindPlayerAiQuickActionLayoutEvents();
  startPlayerAiQuickActionObserver();
  schedulePlayerAiQuickActionSync(0);
}

function disposePlayerAiIfContextInvalidated(): boolean {
  if (!isExtensionContextInvalidated()) {
    return false;
  }
  disposePlayerAiActionConfigCache();
  sidePanelClickSuppressedUntil = 0;
  if (playerAiObserverScope) {
    playerAiObserverScope.dispose();
    playerAiObserverScope = null;
  }
  playerAiState.setObserver(null);
  unbindPlayerAiQuickActionLayoutEvents();
  unbindPlayerAiQuickActionCursorSync();
  cancelPlayerAiQuickActionSync();
  resetPlayerAiQuickActionRetryCount();
  if (playerAiState.playerAiQuickActionCursorHideTimer) {
    window.clearTimeout(playerAiState.playerAiQuickActionCursorHideTimer);
    playerAiState.setCursorHideTimer(0);
  }
  if (playerAiQuickActionMountedWrap?.isConnected) {
    playerAiQuickActionMountedWrap.remove();
  }
  if (ownedPlayerAiButton?.isConnected) {
    ownedPlayerAiButton.remove();
  }
  ownedPlayerAiButton = null;
  clearPlayerAiQuickActionMountRecord();
  playerAiSubtitleControlCalibrated = false;
  return true;
}

export function stopPlayerAiQuickAction(): void {
  disposePlayerAiActionConfigCache();
  sidePanelClickSuppressedUntil = 0;
  if (playerAiObserverScope) {
    playerAiObserverScope.dispose();
    playerAiObserverScope = null;
  }
  playerAiState.setObserver(null);
  unbindPlayerAiQuickActionLayoutEvents();
  unbindPlayerAiQuickActionCursorSync();
  cancelPlayerAiQuickActionSync();
  resetPlayerAiQuickActionRetryCount();
  removePlayerAiQuickActionButton();
  releasePlayerAiStyles(STYLE_OWNER);
  playerAiSubtitleControlCalibrated = false;
}

export function startPlayerAiQuickActionObserver(): void {
  if (playerAiObserverScope || playerAiState.playerAiQuickActionObserver || !document.body) {
    return;
  }
  if (isYoutubeActiveSite() && isYoutubeShortsPage(location.href)) {
    return;
  }

  const sync = (records: MutationRecord[] = []) => {
    if (disposePlayerAiIfContextInvalidated()) {
      return;
    }
    if (!records.some((record) => record.type === "childList") && tryRefreshPlayerAiQuickActionVisuals()) {
      return;
    }
    schedulePlayerAiQuickActionSync(0);
  };

  const scope = createDisposableContext();
  playerAiObserverScope = scope;
  observePlayerControls({
    youtubeSelectors: isYoutubeActiveSite() ? YOUTUBE_PLAYER_SELECTORS : undefined,
    floatingAction: "ai-quick-action",
    signal: scope.signal,
    onMutations: sync,
    onObserverChange: (observer) => {
      playerAiState.setObserver(observer);
    }
  });
}

export function bindPlayerAiQuickActionLayoutEvents(): void {
  if (playerAiState.playerAiQuickActionLayoutBound) {
    return;
  }
  const scope = createDisposableContext();
  playerAiLayoutScope = scope;
  const schedule = () => {
    if (disposePlayerAiIfContextInvalidated()) {
      return;
    }
    schedulePlayerAiQuickActionSync(80);
  };
  scope.addListener(window, "resize", schedule, { passive: true });
  scope.addListener(window, "scroll", schedule, { passive: true });
  scope.addListener(window, "pageshow", schedule, { passive: true });
  scope.addListener(document, "fullscreenchange", schedule);
  scope.addListener(document, "webkitfullscreenchange", schedule);
  scope.addListener(window.visualViewport, "resize", schedule, { passive: true });
  playerAiState.setLayoutBound(true);
}

function unbindPlayerAiQuickActionLayoutEvents(): void {
  if (!playerAiLayoutScope && !playerAiState.playerAiQuickActionLayoutBound) {
    return;
  }
  playerAiLayoutScope?.dispose();
  playerAiLayoutScope = null;
  playerAiState.setLayoutBound(false);
}

export function schedulePlayerAiQuickActionSync(delayMs = 120): void {
  cancelPlayerAiQuickActionSync();
  if (delayMs === 0) {
    const rafId = window.requestAnimationFrame(() => {
      playerAiState.setSyncTimer(0);
      syncPlayerAiQuickActionButton();
    });
    playerAiState.setSyncTimer(-rafId);
    return;
  }
  playerAiState.setSyncTimer(window.setTimeout(() => {
    playerAiState.setSyncTimer(0);
    syncPlayerAiQuickActionButton();
  }, delayMs));
}

function cancelPlayerAiQuickActionSync(): void {
  const handle = playerAiState.playerAiQuickActionSyncTimer;
  if (!handle) {
    return;
  }
  if (handle < 0) {
    window.cancelAnimationFrame(-handle);
  } else {
    window.clearTimeout(handle);
  }
  playerAiState.setSyncTimer(0);
}

function schedulePlayerAiQuickActionRetry(): void {
  if (playerAiQuickActionFrameRetriesLeft > 0) {
    playerAiQuickActionFrameRetriesLeft -= 1;
    schedulePlayerAiQuickActionSync(0);
    return;
  }
  const delay = Math.min(100 * (playerAiQuickActionRetryCount + 1), 1000);
  playerAiQuickActionRetryCount += 1;
  schedulePlayerAiQuickActionSync(delay);
}

function mountPlayerAiQuickActionButtonToHost(playerHost: HTMLElement): void {
  retainPlayerAiStyles(STYLE_OWNER);
  const existing = document.getElementById("biliscript-player-ai-quick-action");
  const existingWrap = existing?.closest(".biliscript-player-ai-wrap");
  const isOwnedExisting = existing instanceof HTMLButtonElement && existing === ownedPlayerAiButton;
  if (existing && !isOwnedExisting) {
    existingWrap?.remove();
    existing.remove();
  }

  let button: HTMLButtonElement | null = isOwnedExisting ? existing : null;
  let wrap = isOwnedExisting && existingWrap instanceof HTMLElement ? existingWrap : null;
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.className = "biliscript-player-ai-wrap";
    wrap.setAttribute("data-biliscript-extension-node", "ai-quick-action");
  }
  if (!button) {
    button = document.createElement("button");
    button.id = "biliscript-player-ai-quick-action";
    button.type = "button";
    button.className = "biliscript-player-ai-quick-action";
    button.title = "用 AI 分析这期视频";
    button.setAttribute("aria-label", "用 AI 分析这期视频");
    button.innerHTML = buildPlayerAiQuickActionIconSvg();
    button.addEventListener("click", handlePlayerAiQuickActionClick, true);
    button.addEventListener("dblclick", stopPlayerAiButtonPropagation, true);
    ownedPlayerAiButton = button;
  }

  if (button.parentElement !== wrap) {
    wrap.replaceChildren(button);
  }
  if (wrap.parentElement !== playerHost) {
    playerHost.appendChild(wrap);
  }
  bindPanelPreloadOnButton(button);
  bindPlayerAiQuickActionCursorSync(wrap);
  syncPlayerAiQuickActionVisuals(button);

  playerAiQuickActionMountedWrap = wrap;
  playerAiQuickActionMountedHost = playerHost;
  playerAiQuickActionRetryCount = 0;
  playerAiQuickActionFrameRetriesLeft = PLAYER_AI_FRAME_RETRY_BUDGET;
  if (!mountTimingLogged) {
    mountTimingLogged = true;
    logInfoAlways(
      `[BILISCRIPT] player-ai: AI 键已挂载，装载→挂载耗时 ${Date.now() - MODULE_BOOT_AT}ms`
    );
  }
}

function syncPlayerAiQuickActionButton(): void {
  if (disposePlayerAiIfContextInvalidated()) {
    return;
  }
  const youtubeSite = isYoutubeActiveSite();
  const siteAllowed =
    getActivePlayerSiteCapabilities().supportsPlayerQuickAiButton &&
    (!youtubeSite ||
      (isYoutubeWatchDocument() &&
        !isYoutubeShortsPage(location.href) &&
        !isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)));
  const enabled =
    siteAllowed &&
    Boolean(state.settings?.enablePlayerAiQuickAction) &&
    Date.now() >= playerAiState.playerAiQuickActionSuppressedUntil;
  if (!enabled) {
    removePlayerAiQuickActionButton();
    resetPlayerAiQuickActionRetryCount();
    return;
  }

  const shouldCalibrate =
    !playerAiSubtitleControlCalibrated && !youtubeSite && Boolean(findPlayerSubtitleControlNode());
  if (!shouldCalibrate && isPlayerAiQuickActionMountedStable()) {
    tryRefreshPlayerAiQuickActionVisuals();
    playerAiQuickActionRetryCount = 0;
    playerAiQuickActionFrameRetriesLeft = PLAYER_AI_FRAME_RETRY_BUDGET;
    return;
  }

  const host = findActivePlayerHost();
  if (!host) {
    const existing = document.getElementById("biliscript-player-ai-quick-action");
    const existingWrap = existing?.closest(".biliscript-player-ai-wrap");
    existingWrap?.remove();
    existing?.remove();
    clearPlayerAiQuickActionMountRecord();
    schedulePlayerAiQuickActionRetry();
    return;
  }

  if (shouldCalibrate) {
    playerAiSubtitleControlCalibrated = true;
    clearPlayerAiQuickActionMountRecord();
  }
  mountPlayerAiQuickActionButtonToHost(host);
}

export function removePlayerAiQuickActionButton(): void {
  ownedPlayerAiButton = null;
  clearPlayerAiQuickActionMountRecord();
  if (playerAiState.playerAiQuickActionCursorHideTimer) {
    window.clearTimeout(playerAiState.playerAiQuickActionCursorHideTimer);
    playerAiState.setCursorHideTimer(0);
  }
  document.getElementById("biliscript-player-ai-quick-action")?.closest(".biliscript-player-ai-wrap")?.remove();
}

function bindPlayerAiQuickActionCursorSync(wrap: HTMLElement): void {
  if (!(wrap instanceof HTMLElement)) {
    return;
  }
  const host = wrap.parentElement instanceof HTMLElement ? wrap.parentElement : null;
  if (!host) {
    return;
  }
  if (
    playerAiQuickActionCursorSync &&
    playerAiQuickActionCursorSync.host === host &&
    playerAiQuickActionCursorSync.wrap === wrap
  ) {
    return;
  }
  unbindPlayerAiQuickActionCursorSync();
  const hideForIdle = () => {
    playerAiState.setCursorHideTimer(0);
    wrap.classList.remove("is-active");
  };
  const showForCursorActivity = () => {
    if (!wrap.isConnected) {
      wrap.classList.remove("is-active");
      return;
    }
    wrap.classList.add("is-active");
    if (playerAiState.playerAiQuickActionCursorHideTimer) {
      window.clearTimeout(playerAiState.playerAiQuickActionCursorHideTimer);
    }
    playerAiState.setCursorHideTimer(window.setTimeout(hideForIdle, 1900));
  };
  const hideImmediately = () => {
    if (playerAiState.playerAiQuickActionCursorHideTimer) {
      window.clearTimeout(playerAiState.playerAiQuickActionCursorHideTimer);
      playerAiState.setCursorHideTimer(0);
    }
    wrap.classList.remove("is-active");
  };
  const scope = createDisposableContext();
  scope.addListener(host, "mousemove", showForCursorActivity, { passive: true });
  scope.addListener(host, "mouseenter", showForCursorActivity, { passive: true });
  scope.addListener(host, "pointerdown", showForCursorActivity, { passive: true });
  scope.addListener(host, "touchstart", showForCursorActivity, { passive: true });
  scope.addListener(host, "mouseleave", hideImmediately, { passive: true });
  scope.addListener(wrap, "focusin", showForCursorActivity, { passive: true });
  scope.addListener(wrap, "focusout", hideImmediately, { passive: true });
  playerAiQuickActionCursorSync = { host, wrap, scope };
}

function unbindPlayerAiQuickActionCursorSync(): void {
  if (!playerAiQuickActionCursorSync) {
    return;
  }
  playerAiQuickActionCursorSync.scope.dispose();
  if (playerAiState.playerAiQuickActionCursorHideTimer) {
    window.clearTimeout(playerAiState.playerAiQuickActionCursorHideTimer);
    playerAiState.setCursorHideTimer(0);
  }
  playerAiQuickActionCursorSync = null;
}

function findPlayerSubtitleControlNode(): Element | null {
  const controlRoots = Array.from(
    document.querySelectorAll(PLAYER_SUBTITLE_CONTROL_ROOTS_SELECTOR)
  );

  for (const root of controlRoots) {
    const candidates = Array.from(
      root.querySelectorAll(
        "[aria-label*='字幕'], [title*='字幕'], [data-text*='字幕'], [class*='subtitle'], [class*='caption'], button, [role='button']"
      )
    );
    const matched = candidates.find((node) => isPlayerSubtitleControlNode(node));
    if (matched) {
      return matched;
    }
  }

  return null;
}

function isPlayerSubtitleControlNode(node: unknown): boolean {
  if (!(node instanceof Element)) {
    return false;
  }
  if (node.closest("[data-biliscript-extension-node]")) {
    return false;
  }
  const text = [
    node.getAttribute("aria-label"),
    node.getAttribute("title"),
    node.getAttribute("data-text"),
    node.textContent,
    typeof node.className === "string" ? node.className : ""
  ]
    .filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
    .join(" ");
  return /字幕|subtitle/i.test(text);
}

function stopPlayerAiButtonPropagation(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

function syncPlayerAiQuickActionVisuals(button: HTMLElement): void {
  if (!(button instanceof HTMLElement)) {
    return;
  }
  const wrap = button.parentElement instanceof HTMLElement ? button.parentElement : null;
  [wrap, button].filter((node): node is HTMLElement => Boolean(node)).forEach((node) => {
    node.style.setProperty("--biliscript-player-ai-action-hit-size", `${PLAYER_AI_HIT_SIZE_PX}px`);
    node.style.setProperty("--biliscript-player-ai-action-color", PLAYER_AI_BASE_COLOR);
    node.style.setProperty("--biliscript-player-ai-action-hover-color", PLAYER_AI_BASE_COLOR);
  });
  button.style.setProperty("--biliscript-player-ai-action-icon-size", `${PLAYER_AI_ICON_SIZE_PX}px`);
}

function showPlayerAiErrorNotice(wrap: HTMLElement | null | undefined, message: string): void {
  if (!wrap?.isConnected) return;
  const existing = wrap.querySelector<HTMLElement>(".biliscript-player-ai-error-notice");
  const notice = existing ?? document.createElement("div");
  notice.className = "biliscript-player-ai-error-notice";
  notice.setAttribute("role", "alert");
  notice.textContent = message;
  notice.style.cssText =
    "position:absolute;right:calc(100% + 8px);top:50%;transform:translateY(-50%);" +
    "max-width:220px;padding:6px 10px;border-radius:8px;font-size:12px;line-height:1.4;" +
    "background:rgba(28,28,30,0.92);color:#fff;white-space:normal;pointer-events:none;z-index:20;";
  if (!existing) {
    wrap.appendChild(notice);
  }
  const prevTimer = Number(notice.dataset.hideTimer || 0);
  if (prevTimer) window.clearTimeout(prevTimer);
  const timer = window.setTimeout(() => {
    notice.remove();
  }, 3500);
  notice.dataset.hideTimer = String(timer);
}

function finishPlayerAiButtonState(
  button: HTMLButtonElement | null,
  buttonWrap: HTMLElement | null | undefined,
  buttonHost: HTMLElement | null | undefined,
  error?: unknown
): void {
  if (error !== undefined) {
    const message = `AI 快捷操作失败：${getErrorMessage(error)}`;
    if (button && buttonWrap && !button.isConnected && buttonHost?.isConnected) {
      buttonHost.appendChild(buttonWrap);
    }
    if (button?.isConnected) {
      button.classList.add("is-error");
      button.title = message;
      button.setAttribute("aria-label", message);
      buttonWrap?.classList.add("is-active");
      showPlayerAiErrorNotice(buttonWrap, message);
    }
  } else if (button) {
    button.classList.remove("is-error");
    button.title = "用 AI 分析这期视频";
    button.setAttribute("aria-label", "用 AI 分析这期视频");
    buttonWrap?.querySelector(".biliscript-player-ai-error-notice")?.remove();
  }
  playerAiState.setSubmitting(false);
  if (button) {
    button.disabled = false;
    button.removeAttribute("aria-busy");
  }
}

async function runLegacyPlayerAiQuickActionClick(
  button: HTMLButtonElement | null,
  buttonWrap: HTMLElement | null | undefined,
  buttonHost: HTMLElement | null | undefined
): Promise<void> {
  try {
    state.setSettings(await getSettings());
    if (!state.settings?.enablePlayerAiQuickAction) {
      throw new Error("AI 按钮未开启");
    }
    if (!isReaderDetached()) {
      await exitPlayerFullscreenIfNeeded();
    }
    const resp = await sendRuntimeMessage({ type: "player-ai-quick-action" });
    if (!resp?.ok) {
      throw new Error(resp?.error || "打开 AI 对话失败");
    }
    finishPlayerAiButtonState(button, buttonWrap, buttonHost);
  } catch (error) {
    finishPlayerAiButtonState(button, buttonWrap, buttonHost, error);
  }
}

function handlePlayerAiQuickActionClick(event: MouseEvent): void {
  event.preventDefault();
  event.stopPropagation();
  const now = Date.now();
  if (
    playerAiState.playerAiQuickActionSubmitting ||
    now < playerAiState.playerAiQuickActionSuppressedUntil ||
    now < sidePanelClickSuppressedUntil
  ) {
    return;
  }

  playerAiState.setSubmitting(true);
  const button = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null;
  const buttonWrap = button?.parentElement;
  const buttonHost = buttonWrap?.parentElement;
  if (button) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
  }

  if (isBrowserSidePanelModeEnabled()) {
    sidePanelClickSuppressedUntil = now + SIDE_PANEL_CLICK_DEBOUNCE_MS;
    const intent = buildSidePanelQuickActionIntent();
    try {
      chrome.runtime.sendMessage(
        {
          type: "side-panel-open-request",
          intent
        },
        (rawResp: unknown) => {
          const runtimeError = consumeRuntimeLastError();
          let ok = false;
          let respError: unknown;
          if (rawResp && typeof rawResp === "object" && !Array.isArray(rawResp)) {
            ok = Reflect.get(rawResp, "ok") === true;
            respError = Reflect.get(rawResp, "error");
          }
          if (runtimeError || !ok) {
            finishPlayerAiButtonState(
              button,
              buttonWrap,
              buttonHost,
              new Error(runtimeError || (typeof respError === "string" && respError) || "打开侧边栏失败")
            );
            return;
          }
          finishPlayerAiButtonState(button, buttonWrap, buttonHost);
        }
      );
      if (!isReaderDetached()) {
        void exitPlayerFullscreenIfNeeded().catch(() => {});
      }
    } catch (error) {
      finishPlayerAiButtonState(button, buttonWrap, buttonHost, error);
    }
    return;
  }

  void runLegacyPlayerAiQuickActionClick(button, buttonWrap, buttonHost);
}
