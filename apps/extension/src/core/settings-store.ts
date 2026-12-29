import {
  DEFAULT_SETTINGS,
  type KnownSettings,
  type Settings
} from "@biliscript/core/settings/defaults";
import {
  mergeSettingsWithDefaults,
  normalizeSettingsPatch
} from "@biliscript/core/settings/schema";
import { withTimeout } from "@biliscript/core/shared/error-helpers";
import { supportsBrowserSidePanel } from "../shared/runtime-capabilities.js";

export const SYNC_SETTINGS_READ_DEFAULTS: Readonly<Record<string, unknown>> = Object.freeze({
  ...DEFAULT_SETTINGS,
  noteIncludeDateInFilename: null,
  readerBilingualTargetLang: null,
  overviewAiQuotes: null
});

export function getMergedSettings(timeoutMs = 5000): Promise<Settings> {
  return readMergedSettings(timeoutMs).catch(() => mergeSettingsWithDefaults({}));
}

export async function readMergedSettings(timeoutMs: number): Promise<Settings> {
  const syncSettings = await withTimeout(
    chrome.storage.sync.get(SYNC_SETTINGS_READ_DEFAULTS),
    timeoutMs,
    new Error("storage timeout")
  );

  return mergeSettingsWithDefaults(syncSettings);
}

export function stripUnsupportedRuntimeSettingsPatch<T extends Partial<KnownSettings>>(
  patch: T
): Omit<T, "readerSplitLayout" | "biliSidePanelReduceMargins" | "generalChatMode"> | T {
  const supported = { ...patch };
  if (!supportsBrowserSidePanel()) {
    delete supported.readerSplitLayout;
    delete supported.biliSidePanelReduceMargins;
    delete supported.generalChatMode;
  }
  return supported;
}

export async function saveSettings(settings: unknown): Promise<void> {
  const patch = stripUnsupportedRuntimeSettingsPatch(normalizeSettingsPatch(settings));
  if (Object.keys(patch).length === 0) {
    return;
  }
  await chrome.storage.sync.set(patch);
}
