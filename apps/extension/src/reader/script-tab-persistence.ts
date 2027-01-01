import { logWarn } from "@biliscript/core/shared/logging";
import { DEFAULT_READER_SCRIPT_TAB, type ReaderScriptTab } from "@biliscript/reader/state/tab-state";

export const READER_ACTIVE_TAB_KEY = "readerActiveScriptTab";

const READER_SCRIPT_TABS: readonly ReaderScriptTab[] = ["subtitle", "overview", "chat"];

export function isReaderScriptTab(value: unknown): value is ReaderScriptTab {
  return typeof value === "string" && READER_SCRIPT_TABS.some((tab) => tab === value);
}

export function normalizeReaderScriptTab(value: unknown): ReaderScriptTab {
  return isReaderScriptTab(value) ? value : DEFAULT_READER_SCRIPT_TAB;
}

function storageLocal(): chrome.storage.StorageArea | undefined {
  try {
    return globalThis.chrome?.storage?.local;
  } catch {
    return undefined;
  }
}

export async function loadReaderScriptTab(): Promise<ReaderScriptTab> {
  const area = storageLocal();
  if (!area) {
    return DEFAULT_READER_SCRIPT_TAB;
  }
  try {
    const stored: unknown = await area.get(READER_ACTIVE_TAB_KEY);
    const raw =
      typeof stored === "object" && stored !== null && READER_ACTIVE_TAB_KEY in stored
        ? stored[READER_ACTIVE_TAB_KEY]
        : undefined;
    return normalizeReaderScriptTab(raw);
  } catch (error) {
    logWarn("[BILISCRIPT] reader active tab load failed", error);
    return DEFAULT_READER_SCRIPT_TAB;
  }
}

export function saveReaderScriptTab(tab: ReaderScriptTab): void {
  const area = storageLocal();
  if (!area) {
    return;
  }
  try {
    void Promise.resolve(area.set({ [READER_ACTIVE_TAB_KEY]: tab })).catch((error) => {
      logWarn("[BILISCRIPT] reader active tab save failed", error);
    });
  } catch (error) {
    logWarn("[BILISCRIPT] reader active tab save failed", error);
  }
}
