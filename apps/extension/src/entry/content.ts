import { state, clipState, getReaderShellState, transitionReaderShell } from "@biliscript/reader/state/page-state";
import { BILISCRIPT_VERSION, DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import {
  detectActiveSite,
  getSiteCapabilities,
  parseYoutubeRouteSurface
} from "@biliscript/reader/shared/site";

import {
  isReaderMode,
  isSupportedVideoPage,
  isAutoOpenEligible,
  isLiveRoomPage,
  isFestivalPage,
  computeCurrentClipSignature
} from "../bilibili/video-id-shared.js";
import { getSettings } from "../core/runtime.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { logInfo, logWarn } from "@biliscript/core/shared/logging";

import { loadPlayerAi, isPlayerAiLoaded } from "../ai/lazy-player-ai.js";

import { loadScriptButton } from "../ui/lazy-script-button.js";
import { loadLiveRoom } from "../live/lazy-live-room.js";
import { loadPlaybackRate, isPlaybackRateLoaded } from "../bilibili/lazy-playback-rate.js";

import { ensureUiReady } from "../ui/lazy-ui.js";
import {
  installReaderDebugHelpers,
  bindSettingsWatcher
} from "../reader/init-essentials.js";
import {
  clearReaderModePageState,
  bindNormalPageStateGuard,
  consumeReaderReloadRestoreState
} from "../reader/page-guard.js";
import { isAutoOpenSuppressedForUrl } from "../reader/auto-open-suppression.js";
import {
  hydrateReaderStateFromSettings,
  applyReadingViewPresentation,
  applyPrePaintReaderTheme
} from "../reader/lazy-reader-presentation.js";
import { ensureReaderDomain } from "../reader/lazy-reader.js";

import { registerContentCapabilities } from "../reader/event-bus.js";

import { bindRuntimeEvents, bindUrlChangeHandler, startSubtitlePrefetch } from "./message-handler.js";
import {
  bindWatchLaterRemoveWatcher,
  syncWatchLaterRemoveForCurrentRoute
} from "./watchlater-route-sync.js";
import { ensureSummarizeChain } from "../subtitle/lazy.js";
import { ensureReaderStyles, removeReaderStyles, setBiliPageMarginStyles } from "../shared/style-injector.js";
import { registerDebugLogGate } from "../shared/debug-log-gate.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { supportsBrowserSidePanel } from "../shared/runtime-capabilities.js";
import {
  initSidePanelPageState,
  isBrowserSidePanelModeEnabled,
  syncSidePanelModePreference
} from "../shared/side-panel-page-state.js";

let quickActionStartupDecided = false;

function isFirefoxExtensionRuntime(): boolean {
  try {
    const url = typeof chrome !== "undefined" ? chrome.runtime?.getURL?.("") : "";
    return typeof url === "string" && url.startsWith("moz-extension://");
  } catch {
    return false;
  }
}

function isSupportedUrl(): boolean {
  if (isReaderMode()) return true;
  return isSupportedVideoPage();
}

function init(): void {
  if (globalThis.__BILISCRIPT_CONTENT_SCRIPT_LOADED__) {
    return;
  }
  globalThis.__BILISCRIPT_CONTENT_SCRIPT_LOADED__ = BILISCRIPT_VERSION;
  registerDebugLogGate();
  logInfo(`[BILISCRIPT] content script loaded, version=${BILISCRIPT_VERSION}`);
  const activeSite = detectActiveSite();
  clipState.setSite(activeSite);
  const siteCaps = getSiteCapabilities(activeSite);
  if (isLiveRoomPage()) {
    if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
      return;
    } else {
      if (isFirefoxExtensionRuntime() || !siteCaps.supportsLiveCompanion) {
        return;
      }
      loadLiveRoom()
        .then((domain) => domain.startLiveRoomCompanion())
        .catch((error) => {
          logWarn("[BILISCRIPT] live room companion load failed", error);
        });
      return;
    }
  }
  if (!isSupportedUrl() && !isFestivalPage()) {
    return;
  }
  clipState.setCurrentUrl(location.href);
  clipState.setCurrentClipSignature(computeCurrentClipSignature());

  installReaderDebugHelpers();

  const markReaderModeAttrs = (): void => {
    document.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    document.body.setAttribute("data-biliscript-reader-mode", "1");
  };
  const rollbackEntering = (): void => {
    if (getReaderShellState() === "entering") {
      transitionReaderShell("closed");
      clearReaderModePageState();
    }
  };
  const shouldEnterReaderMode = isReaderMode() || consumeReaderReloadRestoreState(location.href);
  if (shouldEnterReaderMode) {
    transitionReaderShell("entering");
    void Promise.all([ensureReaderStyles(), applyPrePaintReaderTheme()])
      .then(() => {
        if (getReaderShellState() !== "closed" && !isBrowserSidePanelModeEnabled()) {
          markReaderModeAttrs();
        } else if (isBrowserSidePanelModeEnabled()) {
          removeReaderStyles();
        }
      })
      .catch(() => {});
  } else {
    removeReaderStyles();
    clearReaderModePageState();
  }

  bindRuntimeEvents();
  if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
    initSidePanelPageState();
  }
  bindSettingsWatcher();
  registerContentCapabilities({
    async saveSettings(patch) {
      const result = await sendRuntimeMessage({ type: "save-settings", settings: patch });
      if (!result?.ok) throw new Error(result?.error || "阅读设置保存失败，请重试。");
    }
  });
  bindNormalPageStateGuard();
  bindUrlChangeHandler();
  const isYoutubeLiveRoute = activeSite === "youtube" && parseYoutubeRouteSurface(location.href)?.surface === "live";
  if (isSupportedVideoPage() && !isYoutubeLiveRoute) {
    startSubtitlePrefetch();
  }
  if (siteCaps.supportsPlayerQuickAiButton) {
    playerAiFeature.bindWatcher();
  }
  if (siteCaps.supportsExtraPlaybackRates) {
    playbackRateFeature.bindWatcher();
  }
  if (siteCaps.supportsWatchLaterRemoveButton) {
    bindWatchLaterRemoveWatcher();
  }
  if (siteCaps.supportsPageMarginReduction) {
    watchStorageKeys((changes) => {
      const enabled = changes.reduceBiliPageMargins?.newValue === true;
      state.patchSettings({ reduceBiliPageMargins: enabled });
      setBiliPageMarginStyles(enabled);
    }, { sync: ["reduceBiliPageMargins"] });
  }
  loadScriptButton().catch((error) => {
    logWarn("[BILISCRIPT] script-button module load failed", error);
  });
  if (siteCaps.supportsPlayerQuickAiButton) {
    (async () => {
      try {
        const data = await chrome.storage.sync.get("enablePlayerAiQuickAction");
        quickActionStartupDecided = true;
        const raw = data?.enablePlayerAiQuickAction;
        const enabled = raw === undefined ? DEFAULT_SETTINGS.enablePlayerAiQuickAction : Boolean(raw);
        state.patchSettings({
          enablePlayerAiQuickAction: enabled
        });
        if (
          enabled &&
          getSiteCapabilities(state.clip.site).supportsPlayerQuickAiButton &&
          !isYoutubeLiveRoute
        ) {
          playerAiFeature.start();
        }
      } catch {
      }
    })();
  } else {
    quickActionStartupDecided = true;
  }
  (async () => {
    try {
      const settings = await getSettings();
      state.setSettings(settings);
      const sidePanelModeActive =
        !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
        supportsBrowserSidePanel() &&
        Boolean(settings.readerSplitLayout);
      if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
        syncSidePanelModePreference(sidePanelModeActive);
      }
      const currentCaps = getSiteCapabilities(state.clip.site);
      if (currentCaps.supportsPageMarginReduction && settings.reduceBiliPageMargins) {
        setBiliPageMarginStyles(true);
      }
      if (currentCaps.supportsExtraPlaybackRates && settings.enableExtraPlaybackRates) {
        playbackRateFeature.start();
      }
      if (currentCaps.supportsWatchLaterRemoveButton) {
        void syncWatchLaterRemoveForCurrentRoute();
      }
      if (currentCaps.supportsPlayerQuickAiButton && !quickActionStartupDecided) {
        if (settings.enablePlayerAiQuickAction) {
          playerAiFeature.start();
        } else {
          playerAiFeature.stop();
        }
      }
      if (sidePanelModeActive) {
        rollbackEntering();
        removeReaderStyles();
        clearReaderModePageState();
      }
      let isAutoOpen = Boolean(
        !sidePanelModeActive &&
          settings.autoOpenReader &&
          isAutoOpenEligible(location.href) &&
          !isAutoOpenSuppressedForUrl(location.href)
      );
      if (activeSite === "youtube" && (isYoutubeLiveRoute || isAutoOpen)) {
        if (await (await ensureSummarizeChain()).handleYoutubeLiveRoute?.("startup")) {
          isAutoOpen = false;
          playerAiFeature.stop();
        } else if (isYoutubeLiveRoute) {
          if (currentCaps.supportsPlayerQuickAiButton && settings.enablePlayerAiQuickAction) playerAiFeature.start();
          if ((sidePanelModeActive || !shouldEnterReaderMode) && !isAutoOpen) startSubtitlePrefetch();
        }
      }
      if (!sidePanelModeActive && (shouldEnterReaderMode || isAutoOpen)) {
        if (getReaderShellState() === "closed") {
          transitionReaderShell("entering");
        }
        await Promise.all([ensureReaderStyles(), applyPrePaintReaderTheme(settings)]);
        markReaderModeAttrs();
        try {
          await ensureUiReady({ forceRecreate: true });
          await hydrateReaderStateFromSettings(settings);
          await applyReadingViewPresentation();
          const reader = await ensureReaderDomain();
          await reader.enterReaderMode();
        } catch (error) {
          rollbackEntering();
          logWarn("[BILISCRIPT] reader mode direct entry failed", error);
        }
      }
    } catch (error) {
      rollbackEntering();
      logWarn("[BILISCRIPT] settings hydration failed", error);
    }
  })();
}

function createLazyToggleFeature<T>(
  settingKey: "enableExtraPlaybackRates" | "enablePlayerAiQuickAction",
  capability: "supportsExtraPlaybackRates" | "supportsPlayerQuickAiButton",
  label: string,
  load: () => Promise<T>,
  isLoaded: () => boolean,
  onStart: (mod: T) => void,
  onStop: (mod: T) => void
) {
  let watcherBound = false;
  const start = async (): Promise<void> => {
    if (!getSiteCapabilities(state.clip.site)[capability]) return;
    try {
      onStart(await load());
    } catch (error) {
      logWarn(`[BILISCRIPT] ${label} load failed`, error);
    }
  };
  const stop = async (): Promise<void> => {
    if (!isLoaded()) return;
    try {
      onStop(await load());
    } catch (error) {
      logWarn(`[BILISCRIPT] ${label} stop failed`, error);
    }
  };
  const bindWatcher = (): void => {
    if (watcherBound) return;
    watcherBound = true;
    watchStorageKeys(
      (changes) => {
        const change = changes[settingKey];
        if (!change) return;
        const enabled =
          change.newValue === undefined
            ? Boolean(DEFAULT_SETTINGS[settingKey])
            : Boolean(change.newValue);
        state.patchSettings({ [settingKey]: enabled });
        if (enabled && getSiteCapabilities(state.clip.site)[capability]) {
          void start();
        } else {
          void stop();
        }
      },
      { sync: [settingKey] }
    );
  };
  return { start, stop, bindWatcher };
}

const playbackRateFeature = createLazyToggleFeature(
  "enableExtraPlaybackRates",
  "supportsExtraPlaybackRates",
  "playback-rate",
  loadPlaybackRate,
  isPlaybackRateLoaded,
  (mod) => mod.startPlaybackRateButtons(),
  (mod) => mod.stopPlaybackRateButtons()
);

const playerAiFeature = createLazyToggleFeature(
  "enablePlayerAiQuickAction",
  "supportsPlayerQuickAiButton",
  "player-ai",
  loadPlayerAi,
  isPlayerAiLoaded,
  (mod) => mod.startPlayerAiQuickAction(),
  (mod) => mod.stopPlayerAiQuickAction()
);

init();
