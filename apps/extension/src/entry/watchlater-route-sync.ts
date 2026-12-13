import { logWarn } from "@biliscript/core/shared/logging";
import { state } from "@biliscript/reader/core/state";
import { getSiteCapabilities } from "@biliscript/reader/shared/site";
import { isWatchLaterRemoveLoaded, loadWatchLaterRemove } from "../bilibili/lazy-watchlater-remove.js";
import { isWatchlaterPage } from "../bilibili/video-id-shared.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";

export const WATCHLATER_REMOVE_SETTING_KEY = "enableWatchLaterRemoveButton" as const;

let watcherBound = false;

export function isWatchLaterRemoveEnabledInSettings(settings: unknown): boolean {
  if (!settings || typeof settings !== "object") {
    return false;
  }
  return Reflect.get(settings, WATCHLATER_REMOVE_SETTING_KEY) === true;
}

export function patchWatchLaterRemoveSetting(enabled: boolean): void {
  const patch: Record<string, unknown> = { [WATCHLATER_REMOVE_SETTING_KEY]: enabled };
  state.patchSettings(patch);
}

async function hydrateWatchLaterRemoveSettingIfMissing(): Promise<void> {
  if (state.settings && Reflect.get(state.settings, WATCHLATER_REMOVE_SETTING_KEY) !== undefined) {
    return;
  }
  const syncStorage = typeof chrome !== "undefined" ? chrome.storage?.sync : undefined;
  if (!syncStorage?.get) {
    return;
  }
  try {
    const data = await syncStorage.get(WATCHLATER_REMOVE_SETTING_KEY);
    if (data && Reflect.get(data, WATCHLATER_REMOVE_SETTING_KEY) !== undefined) {
      patchWatchLaterRemoveSetting(Boolean(Reflect.get(data, WATCHLATER_REMOVE_SETTING_KEY)));
    }
  } catch {
  }
}

export async function syncWatchLaterRemoveForCurrentRoute(): Promise<void> {
  const onWatchLaterPage =
    getSiteCapabilities(state.clip.site).supportsWatchLaterRemoveButton &&
    isWatchlaterPage(location.href);
  if (onWatchLaterPage) {
    await hydrateWatchLaterRemoveSettingIfMissing();
    if (
      getSiteCapabilities(state.clip.site).supportsWatchLaterRemoveButton &&
      isWatchLaterRemoveEnabledInSettings(state.settings) &&
      isWatchlaterPage(location.href)
    ) {
      try {
        const mod = await loadWatchLaterRemove();
        mod.startWatchLaterRemoveButton();
      } catch (error) {
        logWarn("[BILISCRIPT] watchlater-remove load failed", error);
      }
      return;
    }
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
      const enabled = change.newValue === undefined ? false : Boolean(change.newValue);
      patchWatchLaterRemoveSetting(enabled);
      void syncWatchLaterRemoveForCurrentRoute();
    },
    { sync: [WATCHLATER_REMOVE_SETTING_KEY] }
  );
}
