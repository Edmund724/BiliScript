import { buildPlayerLiveQuickActionIconSvg } from "@biliscript/reader/ui/icons";
import {
  findActivePlayerHost,
  getActivePlayerSiteCapabilities,
  isYoutubeActiveSite,
  releasePlayerAiStyles,
  retainPlayerAiStyles
} from "./player-host-probe.js";
import {
  createThrottledLiveToggleHandler,
  mountControlBarLiveToggle,
  syncPlayerLiveToggleButton
} from "../live/player-live-toggle.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { state } from "@biliscript/reader/core/state";
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import { supportsLiveCompanion } from "../shared/runtime-capabilities.js";
import { watchLiveCredentialReady } from "../shared/live-credential-ready.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import {
  DEFAULT_PLAYER_CONTAINER_SELECTOR,
  applyControlBarPlacement,
  isControlBarItemMounted,
  observePlayerContainer,
  resolveControlBarPlacement
} from "../bilibili/player-control-mount.js";
import { isYoutubeBroadcastRestricted, isYoutubeShortsPage } from "../youtube/broadcast-phase.js";
import { YOUTUBE_PLAYER_SELECTORS, isYoutubeWatchDocument } from "../youtube/host-adapter.js";
import { createDisposableContext, type DisposableContext } from "@biliscript/core/shared/typed-event-bus";

const STYLE_OWNER = "player-control-bar";
const CONTROL_BAR_FRAME_RETRY_BUDGET = 20;
const FULLSCREEN_RESYNC_DELAY_MS = 300;

type LiveCompanionSessionModule = typeof import("../live/live-companion-session.js");
let liveCompanionSessionLoader: ReturnType<typeof createLazyLoader<LiveCompanionSessionModule>> | null = null;
function getLiveCompanionSessionLoader() {
  if (!liveCompanionSessionLoader) {
    liveCompanionSessionLoader = createLazyLoader(() => import("../live/live-companion-session.js"));
  }
  return liveCompanionSessionLoader;
}

const playerInterpretLoader = createLazyLoader(() => import("../live/player-interpret.js"));
type PlayerInterpretModule = Awaited<ReturnType<typeof playerInterpretLoader.load>>;
let loadedPlayerInterpret: PlayerInterpretModule | null = null;

async function loadPlayerInterpret(): Promise<PlayerInterpretModule> {
  const mod = await playerInterpretLoader.load();
  loadedPlayerInterpret = mod;
  return mod;
}

export function shouldSyncPlayerInterpretOnMount(button: HTMLButtonElement): boolean {
  if (playerInterpretLoader.isLoaded()) {
    return true;
  }
  if (
    button.classList.contains("is-active") ||
    button.classList.contains("is-connecting") ||
    document.getElementById("biliscript-interpret-menu") !== null
  ) {
    return true;
  }
  const hasSettledSubtitles =
    state.clip.subtitleFetchState === "ready" || state.clip.subtitleFetchState === "empty";
  const hasConfiguredInterpretMode = Boolean(
    state.settings?.liveInterpretDisplayMode && state.settings.liveInterpretDisplayMode !== "auto"
  );
  return hasSettledSubtitles && hasConfiguredInterpretMode;
}

function syncPlayerInterpretQuickActionLazy(): void {
  if (loadedPlayerInterpret) {
    loadedPlayerInterpret.syncPlayerInterpretQuickAction();
    return;
  }
  void loadPlayerInterpret()
    .then((mod) => {
      mod.syncPlayerInterpretQuickAction();
    })
    .catch(() => {});
}

function closePlayerInterpretMenuLazy(): void {
  if (!playerInterpretLoader.isLoaded()) {
    return;
  }
  if (loadedPlayerInterpret) {
    loadedPlayerInterpret.closePlayerInterpretMenu();
    return;
  }
  void loadPlayerInterpret()
    .then((mod) => {
      mod.closePlayerInterpretMenu();
    })
    .catch(() => {});
}

function stopPlayerInterpretSessionLazy(): void {
  if (!playerInterpretLoader.isLoaded()) {
    return;
  }
  if (loadedPlayerInterpret) {
    void loadedPlayerInterpret.stopPlayerInterpretSession().catch(() => {});
    return;
  }
  void loadPlayerInterpret()
    .then((mod) => mod.stopPlayerInterpretSession())
    .catch(() => {});
}

let liveQuickActionTargetButton: HTMLButtonElement | null = null;
let liveQuickActionToggleHandler: ReturnType<typeof createThrottledLiveToggleHandler> | null = null;
let liveCredentialReady = false;
let unwatchLiveCredentialReady: (() => void) | null = null;

let controlBarRuntimeScope: DisposableContext | null = null;
let controlBarSyncHandle = 0;
let controlBarRetryCount = 0;
let controlBarFrameRetriesLeft = CONTROL_BAR_FRAME_RETRY_BUDGET;
let fullscreenResyncTimer = 0;

let featureInitialized = false;
let initGeneration = 0;
let storageUnwatch: (() => void) | null = null;

function isPlayerLiveQuickActionEnabled(): boolean {
  return state.settings?.enablePlayerLiveQuickAction !== false;
}

function isEnhancedPlayerSubtitlesEnabled(): boolean {
  return state.settings?.enableEnhancedPlayerSubtitles !== false;
}

function isStandaloneInterpretSite(): boolean {
  const siteCaps = getActivePlayerSiteCapabilities();
  return siteCaps.supportsPlayerInterpretOverlay && !siteCaps.supportsEnhancedPlayerSubtitles;
}

function canMountPlayerLiveQuickAction(): boolean {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return false;
  }
  return (
    isPlayerLiveQuickActionEnabled() &&
    liveCredentialReady &&
    supportsLiveCompanion() &&
    getActivePlayerSiteCapabilities().supportsLiveCompanion
  );
}

function canMountPlayerInterpretQuickAction(): boolean {
  if (!isStandaloneInterpretSite() || !isEnhancedPlayerSubtitlesEnabled()) {
    return false;
  }
  if (isYoutubeActiveSite()) {
    return (
      isYoutubeWatchDocument() &&
      !isYoutubeShortsPage(location.href) &&
      !isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)
    );
  }
  return true;
}

function ensureLiveCredentialWatcher(): void {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return;
  }
  if (
    unwatchLiveCredentialReady !== null ||
    !supportsLiveCompanion() ||
    !getActivePlayerSiteCapabilities().supportsLiveCompanion
  ) {
    return;
  }
  unwatchLiveCredentialReady = watchLiveCredentialReady((ready) => {
    const changed = liveCredentialReady !== ready;
    liveCredentialReady = ready;
    if (!changed) {
      return;
    }
    if (ready && isPlayerLiveQuickActionEnabled() && !controlBarRuntimeScope) {
      startControlBarRuntime();
    }
    schedulePlayerControlBarSync(0);
  });
}

function getLiveQuickActionToggleHandler() {
  if (!liveQuickActionToggleHandler) {
    liveQuickActionToggleHandler = createThrottledLiveToggleHandler(async () => {
      if (!supportsLiveCompanion()) {
        return;
      }
      const liveButton = liveQuickActionTargetButton;
      let session: LiveCompanionSessionModule | null = null;
      try {
        session = await getLiveCompanionSessionLoader().load();
        const isCurrentlyActive = Boolean(
          liveButton?.classList.contains("is-active") ||
            document.body.hasAttribute("data-biliscript-live-active") ||
            session.isLiveCompanionActive() ||
            session.getLiveController()?.getState() === "connected" ||
            session.getLiveController()?.getState() === "connecting"
        );

        if (isCurrentlyActive) {
          session.stopLiveCompanion();
        } else {
          await session.startLiveCompanion();
        }
      } catch {
        const errorMessage = "实时伴看启动失败，请重试";
        try {
          const targetSession = session ?? (await getLiveCompanionSessionLoader().load());
          const overlay = targetSession.ensureFullscreenOverlay();
          overlay.show({ forceExpand: true });
          overlay.syncState("failure", false, errorMessage, "unknown");
        } catch {}
      }
    });
  }
  return liveQuickActionToggleHandler;
}

function resolvePlayerInterpretQuickActionPlacement(playerHost: HTMLElement) {
  if (!isYoutubeActiveSite()) {
    return resolveControlBarPlacement({ host: playerHost });
  }
  const rightControls = playerHost.querySelector<HTMLElement>(".ytp-right-controls");
  if (!rightControls) {
    return null;
  }
  const anchorBtn = rightControls.querySelector<HTMLElement>(
    ".ytp-subtitles-button, .ytp-settings-button"
  );
  if (anchorBtn?.parentElement === rightControls) {
    return {
      kind: "before" as const,
      parent: rightControls,
      reference: anchorBtn
    };
  }
  return {
    kind: "prepend" as const,
    parent: rightControls
  };
}

function isPlayerLiveQuickActionMountedStable(playerHost: HTMLElement): boolean {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return true;
  }
  const liveWrap = document.getElementById("biliscript-player-live-quick-action-wrap");
  const liveButton = document.getElementById("biliscript-player-live-quick-action");
  if (!canMountPlayerLiveQuickAction()) {
    return !liveWrap && !liveButton;
  }
  const placement = resolveControlBarPlacement({ host: playerHost });
  if (!placement) {
    return !liveWrap && !liveButton;
  }
  if (!liveWrap || !liveButton || !liveWrap.isConnected || !liveWrap.contains(liveButton)) {
    return false;
  }
  return isControlBarItemMounted(liveWrap, placement);
}

function isPlayerInterpretQuickActionMountedStable(playerHost: HTMLElement): boolean {
  const interpretWrap = document.getElementById("biliscript-player-interpret-quick-action-wrap");
  const interpretButton = document.getElementById("biliscript-player-interpret-quick-action");
  if (!canMountPlayerInterpretQuickAction()) {
    return !interpretWrap && !interpretButton;
  }
  const placement = resolvePlayerInterpretQuickActionPlacement(playerHost);
  if (!placement) {
    return !interpretWrap && !interpretButton;
  }
  if (
    !interpretWrap ||
    !interpretButton ||
    !interpretWrap.isConnected ||
    !interpretWrap.contains(interpretButton)
  ) {
    return false;
  }
  return isControlBarItemMounted(interpretWrap, placement);
}

function removePlayerLiveQuickActionDom(): void {
  document.getElementById("biliscript-player-live-quick-action-wrap")?.remove();
  document.getElementById("biliscript-player-live-quick-action")?.remove();
}

function removePlayerInterpretQuickActionDom(options: { stopSession?: boolean } = {}): void {
  if (options.stopSession) {
    stopPlayerInterpretSessionLazy();
  } else if (isStandaloneInterpretSite()) {
    closePlayerInterpretMenuLazy();
  }
  document.getElementById("biliscript-player-interpret-quick-action-wrap")?.remove();
  document.getElementById("biliscript-player-interpret-quick-action")?.remove();
}

function mountPlayerLiveQuickAction(playerHost: HTMLElement): void {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    removePlayerLiveQuickActionDom();
    return;
  }
  if (!canMountPlayerLiveQuickAction() || !resolveControlBarPlacement({ host: playerHost })) {
    removePlayerLiveQuickActionDom();
    return;
  }
  const existingLive = document.getElementById("biliscript-player-live-quick-action");
  let liveButton: HTMLButtonElement | null = existingLive instanceof HTMLButtonElement ? existingLive : null;
  const existingWrap = document.getElementById("biliscript-player-live-quick-action-wrap");
  let liveWrap = existingWrap instanceof HTMLElement ? existingWrap : null;
  const isActive = Boolean(
    document.body.hasAttribute("data-biliscript-live-active") ||
      existingLive?.classList.contains("is-active") ||
      existingWrap?.classList.contains("is-active")
  );

  if (!liveWrap) {
    liveWrap = document.createElement("div");
    liveWrap.id = "biliscript-player-live-quick-action-wrap";
    liveWrap.className = "bpx-player-ctrl-btn biliscript-player-live-quick-action-wrap";
    liveWrap.setAttribute("data-biliscript-extension-node", "live-quick-action");
  }

  let iconWrap = liveWrap.querySelector(".bpx-player-ctrl-btn-icon");
  if (!iconWrap) {
    iconWrap = document.createElement("div");
    iconWrap.className = "bpx-player-ctrl-btn-icon";
    liveWrap.appendChild(iconWrap);
  }

  if (!liveButton) {
    liveButton = document.createElement("button");
    liveButton.id = "biliscript-player-live-quick-action";
    liveButton.type = "button";
    liveButton.className = "biliscript-player-live-quick-action";
    liveButton.innerHTML = buildPlayerLiveQuickActionIconSvg();
    liveButton.addEventListener("click", handlePlayerLiveQuickActionClick, true);
  }

  syncPlayerLiveToggleButton({ button: liveButton, wrap: liveWrap, active: isActive });

  if (liveButton.parentElement !== iconWrap) {
    iconWrap.replaceChildren(liveButton);
  }

  mountControlBarLiveToggle(liveWrap, playerHost);
}

function mountPlayerInterpretQuickAction(playerHost: HTMLElement): void {
  if (!canMountPlayerInterpretQuickAction()) {
    removePlayerInterpretQuickActionDom({
      stopSession: isStandaloneInterpretSite() && !isEnhancedPlayerSubtitlesEnabled()
    });
    return;
  }
  const placement = resolvePlayerInterpretQuickActionPlacement(playerHost);
  if (!placement) {
    removePlayerInterpretQuickActionDom();
    return;
  }

  const existing = document.getElementById("biliscript-player-interpret-quick-action");
  let button = existing instanceof HTMLButtonElement ? existing : null;
  const existingWrap = document.getElementById("biliscript-player-interpret-quick-action-wrap");
  let wrap = existingWrap instanceof HTMLElement ? existingWrap : null;

  const youtubeSite = isYoutubeActiveSite();
  const wrapClassName = youtubeSite
    ? "biliscript-player-interpret-quick-action-wrap biliscript-player-interpret-quick-action-wrap--youtube"
    : "bpx-player-ctrl-btn bpx-player-ctrl-subtitle biliscript-player-interpret-quick-action-wrap";
  const buttonClassName = youtubeSite
    ? "ytp-button biliscript-player-interpret-quick-action biliscript-player-interpret-quick-action--youtube"
    : "bpx-player-ctrl-subtitle-result biliscript-player-interpret-quick-action";

  if (!wrap) {
    wrap = document.createElement("div");
    wrap.id = "biliscript-player-interpret-quick-action-wrap";
    wrap.className = wrapClassName;
    wrap.setAttribute("data-biliscript-extension-node", "interpret-quick-action");
  } else if (wrap.className !== wrapClassName) {
    wrap.className = wrapClassName;
  }
  if (!button) {
    button = document.createElement("button");
    button.id = "biliscript-player-interpret-quick-action";
    button.type = "button";
    button.className = buttonClassName;
    button.textContent = "字幕";
    button.title = "字幕";
    button.setAttribute("aria-label", "字幕");
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-pressed", "false");
    button.setAttribute("aria-disabled", "false");
    button.addEventListener("click", handlePlayerInterpretQuickActionClick, true);
  }
  if (button.parentElement !== wrap) {
    wrap.replaceChildren(button);
  }

  applyControlBarPlacement(wrap, placement);
  if (shouldSyncPlayerInterpretOnMount(button)) {
    syncPlayerInterpretQuickActionLazy();
  }
}

function resetControlBarRetryCount(): void {
  controlBarRetryCount = 0;
  controlBarFrameRetriesLeft = CONTROL_BAR_FRAME_RETRY_BUDGET;
}

function cancelPlayerControlBarSync(): void {
  if (!controlBarSyncHandle) {
    return;
  }
  if (controlBarSyncHandle < 0) {
    window.cancelAnimationFrame(-controlBarSyncHandle);
  } else {
    window.clearTimeout(controlBarSyncHandle);
  }
  controlBarSyncHandle = 0;
}

function scheduleControlBarRetry(): void {
  if (controlBarFrameRetriesLeft > 0) {
    controlBarFrameRetriesLeft -= 1;
    schedulePlayerControlBarSync(0);
    return;
  }
  const delay = Math.min(100 * (controlBarRetryCount + 1), 1000);
  controlBarRetryCount += 1;
  schedulePlayerControlBarSync(delay);
}

function syncPlayerControlBar(): void {
  const isFirefox = typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox";
  const wantsLive = !isFirefox && canMountPlayerLiveQuickAction();
  const wantsInterpret = canMountPlayerInterpretQuickAction();
  if (!wantsLive && !wantsInterpret) {
    if (!isFirefox) {
      removePlayerLiveQuickActionDom();
    }
    removePlayerInterpretQuickActionDom({
      stopSession: isStandaloneInterpretSite() && !isEnhancedPlayerSubtitlesEnabled()
    });
    resetControlBarRetryCount();
    releasePlayerAiStyles(STYLE_OWNER);
    return;
  }

  retainPlayerAiStyles(STYLE_OWNER);

  const host = findActivePlayerHost();
  if (!host) {
    if (!isFirefox) {
      removePlayerLiveQuickActionDom();
    }
    removePlayerInterpretQuickActionDom();
    scheduleControlBarRetry();
    return;
  }

  if (
    (isFirefox || isPlayerLiveQuickActionMountedStable(host)) &&
    isPlayerInterpretQuickActionMountedStable(host)
  ) {
    resetControlBarRetryCount();
    return;
  }

  if (!isFirefox) {
    mountPlayerLiveQuickAction(host);
  }
  mountPlayerInterpretQuickAction(host);
  resetControlBarRetryCount();
}

export function schedulePlayerControlBarSync(delayMs = 120): void {
  if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
    ensureLiveCredentialWatcher();
  }
  if (delayMs === 0 && controlBarSyncHandle < 0) {
    return;
  }
  cancelPlayerControlBarSync();
  if (delayMs === 0) {
    let ranSync = false;
    const rafId = window.requestAnimationFrame(() => {
      ranSync = true;
      controlBarSyncHandle = 0;
      syncPlayerControlBar();
    });
    if (!ranSync) {
      controlBarSyncHandle = -rafId;
    }
    return;
  }
  controlBarSyncHandle = window.setTimeout(() => {
    controlBarSyncHandle = 0;
    syncPlayerControlBar();
  }, delayMs);
}

function handleFullscreenChange(): void {
  if (!controlBarRuntimeScope || controlBarRuntimeScope.isDisposed()) {
    return;
  }
  schedulePlayerControlBarSync(0);
  if (fullscreenResyncTimer) {
    controlBarRuntimeScope.clearTimeout(fullscreenResyncTimer);
    fullscreenResyncTimer = 0;
  }
  fullscreenResyncTimer = controlBarRuntimeScope.setTimeout(() => {
    fullscreenResyncTimer = 0;
    schedulePlayerControlBarSync(0);
  }, FULLSCREEN_RESYNC_DELAY_MS);
}

function startControlBarRuntime(): void {
  if (controlBarRuntimeScope || !document.body) {
    return;
  }
  const scope = createDisposableContext();
  controlBarRuntimeScope = scope;

  scope.addListener(document, "fullscreenchange", handleFullscreenChange);
  scope.addListener(document, "webkitfullscreenchange", handleFullscreenChange);
  contentEventBus.on("host:url-change", () => schedulePlayerControlBarSync(0), { signal: scope.signal });
  contentEventBus.on("clip:switch-start", () => schedulePlayerControlBarSync(0), { signal: scope.signal });

  observePlayerContainer({
    containerSelector: isYoutubeActiveSite()
      ? YOUTUBE_PLAYER_SELECTORS
      : DEFAULT_PLAYER_CONTAINER_SELECTOR,
    containerObserveOptions: {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class"]
    },
    signal: scope.signal,
    onMutations: () => {
      schedulePlayerControlBarSync(0);
    }
  });
}

function stopControlBarRuntime(): void {
  fullscreenResyncTimer = 0;
  if (controlBarRuntimeScope) {
    controlBarRuntimeScope.dispose();
    controlBarRuntimeScope = null;
  }
}

export function startPlayerControlBar(): void {
  if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
    ensureLiveCredentialWatcher();
  }
  startControlBarRuntime();
  schedulePlayerControlBarSync(0);
}

export function stopPlayerControlBar(options: { stopInterpretSession?: boolean } = {}): void {
  stopControlBarRuntime();
  cancelPlayerControlBarSync();
  resetControlBarRetryCount();
  removePlayerInterpretQuickActionDom({ stopSession: Boolean(options.stopInterpretSession) });
  releasePlayerAiStyles(STYLE_OWNER);
  if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
    removePlayerLiveQuickActionDom();
    unwatchLiveCredentialReady?.();
    unwatchLiveCredentialReady = null;
    liveCredentialReady = false;
    liveQuickActionToggleHandler?.reset();
    liveQuickActionTargetButton = null;
  }
}

function syncRuntimeAfterSettingsChange(options: { fromInit?: boolean } = {}): void {
  const isFirefox = typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox";
  const siteCaps = getActivePlayerSiteCapabilities();
  const wantsLiveWatch =
    !isFirefox &&
    supportsLiveCompanion() &&
    siteCaps.supportsLiveCompanion &&
    isPlayerLiveQuickActionEnabled();
  const wantsInterpret = isStandaloneInterpretSite() && isEnhancedPlayerSubtitlesEnabled();

  if (!isFirefox && wantsLiveWatch) {
    ensureLiveCredentialWatcher();
  }
  if ((wantsLiveWatch && liveCredentialReady) || wantsInterpret) {
    startControlBarRuntime();
    schedulePlayerControlBarSync(0);
    return;
  }
  if (options.fromInit && controlBarRuntimeScope === null) {
    return;
  }
  stopControlBarRuntime();
  cancelPlayerControlBarSync();
  resetControlBarRetryCount();
  if (!isFirefox) {
    removePlayerLiveQuickActionDom();
  }
  removePlayerInterpretQuickActionDom({
    stopSession: isStandaloneInterpretSite() && !isEnhancedPlayerSubtitlesEnabled()
  });
  releasePlayerAiStyles(STYLE_OWNER);
}

export function initPlayerControlBar(): void {
  if (featureInitialized) {
    return;
  }
  const siteCaps = getActivePlayerSiteCapabilities();
  const canUseLive =
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    supportsLiveCompanion() &&
    siteCaps.supportsLiveCompanion;
  const canUseInterpret = isStandaloneInterpretSite();
  if (!canUseLive && !canUseInterpret) {
    return;
  }

  featureInitialized = true;
  const generation = ++initGeneration;

  storageUnwatch = watchStorageKeys(
    (changes) => {
      let touched = false;
      if (changes.enablePlayerLiveQuickAction) {
        const raw = changes.enablePlayerLiveQuickAction.newValue;
        const enabled =
          raw === undefined ? DEFAULT_SETTINGS.enablePlayerLiveQuickAction : Boolean(raw);
        state.patchSettings({ enablePlayerLiveQuickAction: enabled });
        touched = true;
      }
      if (changes.enableEnhancedPlayerSubtitles) {
        const raw = changes.enableEnhancedPlayerSubtitles.newValue;
        const enabled =
          raw === undefined ? DEFAULT_SETTINGS.enableEnhancedPlayerSubtitles : Boolean(raw);
        state.patchSettings({ enableEnhancedPlayerSubtitles: enabled });
        touched = true;
      }
      if (!touched) {
        return;
      }
      initGeneration += 1;
      syncRuntimeAfterSettingsChange();
    },
    { sync: ["enablePlayerLiveQuickAction", "enableEnhancedPlayerSubtitles"] }
  );

  void (async () => {
    try {
      const data = await chrome.storage?.sync?.get?.([
        "enablePlayerLiveQuickAction",
        "enableEnhancedPlayerSubtitles"
      ]);
      if (generation !== initGeneration) {
        return;
      }
      const rawLive = data?.enablePlayerLiveQuickAction;
      const liveEnabled =
        rawLive === undefined ? DEFAULT_SETTINGS.enablePlayerLiveQuickAction : Boolean(rawLive);
      const rawSubtitles = data?.enableEnhancedPlayerSubtitles;
      const subtitlesEnabled =
        rawSubtitles === undefined
          ? DEFAULT_SETTINGS.enableEnhancedPlayerSubtitles
          : Boolean(rawSubtitles);
      state.patchSettings({
        enablePlayerLiveQuickAction: liveEnabled,
        enableEnhancedPlayerSubtitles: subtitlesEnabled
      });
      syncRuntimeAfterSettingsChange({ fromInit: true });
    } catch {
      if (generation !== initGeneration) {
        return;
      }
      syncRuntimeAfterSettingsChange({ fromInit: true });
    }
  })();
}

export function disposePlayerControlBar(): void {
  initGeneration += 1;
  stopPlayerControlBar({ stopInterpretSession: true });
  storageUnwatch?.();
  storageUnwatch = null;
  featureInitialized = false;
}

async function handlePlayerInterpretQuickActionClick(event: MouseEvent): Promise<void> {
  event.preventDefault();
  event.stopPropagation();
  if (!canMountPlayerInterpretQuickAction()) {
    return;
  }
  const button = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null;
  if (!button || button.disabled) return;
  const wrap = button.parentElement;
  if (!(wrap instanceof HTMLElement)) return;
  const interpret = await loadPlayerInterpret();
  await interpret.togglePlayerInterpretMenu(wrap);
}

async function handlePlayerLiveQuickActionClick(event: MouseEvent): Promise<void> {
  event.preventDefault();
  event.stopPropagation();
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return;
  }
  if (!canMountPlayerLiveQuickAction()) {
    return;
  }
  liveQuickActionTargetButton =
    event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null;
  await getLiveQuickActionToggleHandler().handleClick();
}
