import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { logWarn } from "@biliscript/core/shared/logging";
import { state } from "@biliscript/reader/core/state";
import { getSiteCapabilities } from "@biliscript/reader/shared/site";
import { isWatchLaterRemoveLoaded, loadWatchLaterRemove } from "../bilibili/lazy-watchlater-remove.js";
import { isWatchlaterPage } from "../bilibili/video-id-shared.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";

export const WATCHLATER_REMOVE_SETTING_KEY = "enableWatchLaterRemoveButton" as const;

let watcherBound = false;

export async function syncWatchLaterRemoveForCurrentRoute(): Promise<void> {
  const allowed =
    getSiteCapabilities(state.clip.site).supportsWatchLaterRemoveButton &&
    Boolean(state.settings?.enableWatchLaterRemoveButton) &&
    isWatchlaterPage(location.href);
  if (allowed) {
    try {
      const mod = await loadWatchLaterRemove();
      mod.startWatchLaterRemoveButton();
    } catch (error) {
      logWarn("[BILISCRIPT] watchlater-remove load failed", error);
    }
    return;
  }
  if (!isWatchLaterRemoveLoaded()) {
    return;
  }
  try {
    const mod = await loadWatchLaterRemove();
    mod.stopWatchLaterRemoveButton();
  } catch (error) {
    logWarn("[BILISCRIPT] watchlater-remove stop failed", error);
  }
}

export function bindWatchLaterRemoveWatcher(): void {
  if (watcherBound) {
    return;
  }
  watcherBound = true;
  watchStorageKeys(
    (changes) => {
      const change = changes[WATCHLATER_REMOVE_SETTING_KEY];
      if (!change) {
        return;
      }
      const enabled =
        change.newValue === undefined
          ? DEFAULT_SETTINGS.enableWatchLaterRemoveButton
          : Boolean(change.newValue);
      state.patchSettings({ enableWatchLaterRemoveButton: enabled });
      void syncWatchLaterRemoveForCurrentRoute();
    },
    { sync: [WATCHLATER_REMOVE_SETTING_KEY] }
  );
}
