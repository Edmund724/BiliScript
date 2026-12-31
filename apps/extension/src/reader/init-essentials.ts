import { isReaderViewOpen, state, uiState } from "@biliscript/reader/state/page-state";
import { getSettings } from "../core/runtime.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { loadPlayerAi, isPlayerAiLoaded } from "../ai/lazy-player-ai.js";
import {
  applyReadingViewPresentation,
  hydrateReaderStateFromSettings
} from "./lazy-reader-presentation.js";
import { ensureReaderDomain } from "./lazy-reader.js";
import { READER_SETTINGS_WATCH_KEYS } from "./presentation-fields.js";
import { ensureSummarizeChain } from "../subtitle/lazy.js";

export function syncPlayerAiQuickAction(
  delayMs?: number,
  options?: { resetRetry?: boolean }
): void {
  if (!isPlayerAiLoaded()) {
    return;
  }
  void (async () => {
    try {
      const playerAi = await loadPlayerAi();
      if (options?.resetRetry) {
        playerAi.resetPlayerAiQuickActionRetryCount();
      }
      playerAi.schedulePlayerAiQuickActionSync(delayMs);
    } catch (error) {
      logWarn("[BILISCRIPT] player-ai sync via lazy loader failed", error);
    }
  })();
}

export function installReaderDebugHelpers() {
  const snapshotReader = async (label = "manual") => {
    try {
      const reader = await ensureReaderDomain();
      return reader.createReaderDebugSnapshot(label);
    } catch (error) {
      logWarn("[BILISCRIPT] reader debug snapshot failed (reader domain load failed)", error);
      return null;
    }
  };
  globalThis.__BILISCRIPT_READER_DEBUG_SNAPSHOT__ = snapshotReader;
  globalThis.__BILISCRIPT_DEBUG__ = {
    ...(globalThis.__BILISCRIPT_DEBUG__ || {}),
    snapshotReader
  };
  globalThis.__BILISCRIPT_FORCE_SYNC_PLAYER_AI__ = () => {
    syncPlayerAiQuickAction(0, { resetRetry: true });
  };
}

export function bindSettingsWatcher() {
  if (state.ui.settingsWatcherBound || !chrome.storage?.onChanged) {
    return;
  }
  uiState.setSettingsWatcherBound(true);

  watchStorageKeys(async (changes) => {
    try {
      const next = await getSettings();
      state.setSettings(next);
      if (Object.prototype.hasOwnProperty.call(changes, "subtitleSegmentationStrategy")) {
        void ensureSummarizeChain()
          .then((chain) => chain.resegmentCurrentSubtitles?.())
          .catch((error) => {
            logWarn("[BILISCRIPT] failed to resegment subtitles after strategy change", error);
          });
      }
      if (isReaderViewOpen()) {
        const layoutChanged =
          Object.prototype.hasOwnProperty.call(changes, "customPanelWidthEnabled") ||
          Object.prototype.hasOwnProperty.call(changes, "customPanelWidth");
        const overviewChanged = Object.hasOwn(changes, "asrAutoFallback") || Object.hasOwn(changes, "ocrEnabled") ||
          Object.hasOwn(changes, "overviewDanmakuHotspots");
        void (async () => {
          try {
            await hydrateReaderStateFromSettings(next);
            await applyReadingViewPresentation();
            if (layoutChanged || overviewChanged) {
              const reader = await ensureReaderDomain();
              if (layoutChanged) {
                reader.relayoutScriptHost();
              }
              if (overviewChanged) {
                reader.renderReadingOverview();
              }
            }
          } catch (error) {
            logWarn("[BILISCRIPT] failed to apply reader presentation after storage change", error);
          }
        })();
      }
      syncPlayerAiQuickAction();
    } catch (error) {
      logWarn("[BILISCRIPT] failed to refresh settings after storage change", error);
    }
  }, { sync: READER_SETTINGS_WATCH_KEYS, local: READER_SETTINGS_WATCH_KEYS });
}
