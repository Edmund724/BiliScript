import { SEARCH_CACHE_KEY } from "../search/search-cache.js";
import { LIVE_VOICE_FALLBACK_NOTICE_STORAGE } from "../live/live-voice-fallback-handler.js";

export async function clearLegacySessionData(): Promise<void> {
  if (!chrome.storage.session) return;
  await chrome.storage.local.remove([SEARCH_CACHE_KEY, LIVE_VOICE_FALLBACK_NOTICE_STORAGE]).catch(() => {});
}

export const ONBOARDING_PAGE_PATH = "onboarding.html" as const;

export interface OpenOnboardingPageDeps {
  getURL: (path: string) => string;
  createTab: (createProperties: { url: string }) => Promise<unknown>;
  logWarn?: (message: string, error?: unknown) => void;
}

export async function openOnboardingPage({
  getURL,
  createTab,
  logWarn
}: OpenOnboardingPageDeps): Promise<boolean> {
  try {
    const url = getURL(ONBOARDING_PAGE_PATH);
    await createTab({ url });
    return true;
  } catch (error) {
    logWarn?.("[BILISCRIPT] failed to open onboarding page", error);
    return false;
  }
}

export interface OnInstalledDetailsLike {
  reason?: string;
}

export interface OnInstalledTabRef {
  id?: number;
  url?: string;
  status?: string;
  discarded?: boolean;
}

export interface ReinjectOpenSupportedTabsDeps {
  queryTabs: () => Promise<OnInstalledTabRef[]>;
  isSupportedPage: (url: string | undefined) => boolean;
  probeContentScriptVersion: (tabId: number) => Promise<string>;
  injectReaderContent: (tabId: number) => Promise<void>;
  expectedVersion: string;
  isBenignTabError?: (error: unknown) => boolean;
  logWarn?: (message: string, error?: unknown) => void;
}

export async function reinjectOpenSupportedTabs(
  deps: ReinjectOpenSupportedTabsDeps
): Promise<{ inspected: number; injected: number }> {
  let tabs: OnInstalledTabRef[] = [];
  try {
    tabs = await deps.queryTabs();
  } catch (error) {
    deps.logWarn?.("[BILISCRIPT] onInstalled queryTabs failed", error);
    return { inspected: 0, injected: 0 };
  }

  const eligibleTabIds: number[] = [];
  for (const tab of tabs) {
    if (
      typeof tab.id !== "number" ||
      !Number.isInteger(tab.id) ||
      tab.id <= 0 ||
      tab.discarded === true ||
      tab.status === "loading" ||
      !deps.isSupportedPage(tab.url)
    ) {
      continue;
    }
    eligibleTabIds.push(tab.id);
  }

  let injected = 0;
  await Promise.allSettled(
    eligibleTabIds.map(async (tabId) => {
      try {
        const loadedVersion = await deps.probeContentScriptVersion(tabId);
        if (loadedVersion !== deps.expectedVersion) {
          await deps.injectReaderContent(tabId);
          injected += 1;
        }
      } catch (error) {
        if (!deps.isBenignTabError?.(error)) {
          deps.logWarn?.("[BILISCRIPT] onInstalled reader content reinjection failed", {
            tabId,
            error
          });
        }
      }
    })
  );

  return { inspected: eligibleTabIds.length, injected };
}

export interface RunOnInstalledDeps extends OpenOnboardingPageDeps {
  installReason: string;
  reapSessionRules: () => Promise<void>;
  initializeSettingsStorage: () => Promise<void>;
  autoActivateSearchPresets: () => Promise<void>;
  migrateLegacyStorage?: () => Promise<unknown>;
}

export async function runOnInstalled(
  details: OnInstalledDetailsLike | undefined,
  deps: RunOnInstalledDeps
): Promise<{ openedOnboarding: boolean }> {
  try {
    await deps.reapSessionRules();
  } catch (error) {
    deps.logWarn?.("[BILISCRIPT] asr session rule reap on install/update failed", error);
  }
  try {
    await deps.initializeSettingsStorage();
  } catch (error) {
    deps.logWarn?.("[BILISCRIPT] settings storage init on install/update failed", error);
  }
  try {
    await deps.autoActivateSearchPresets();
  } catch (error) {
    deps.logWarn?.("[BILISCRIPT] search presets auto activation on install/update failed", error);
  }
  if (deps.migrateLegacyStorage) {
    try {
      await deps.migrateLegacyStorage();
    } catch (error) {
      deps.logWarn?.("[BILISCRIPT] legacy storage to IndexedDB migration on install/update failed", error);
    }
  }

  if (details?.reason !== deps.installReason) {
    return { openedOnboarding: false };
  }
  const openedOnboarding = await openOnboardingPage(deps);
  return { openedOnboarding };
}
