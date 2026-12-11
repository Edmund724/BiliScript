// BILISCRIPT_DUAL_INSTANCE_STATEFUL
import { ids } from "../shared/dom-ids.js";

export { ids };

import { state } from "../core/state.js";

export function isReaderViewOpen() {
  return state.reader.readingViewOpen;
}

export type ReaderScriptTab = "subtitle" | "overview" | "chat";

let readingActiveScriptTab: ReaderScriptTab = "subtitle";

export function setReaderActiveScriptTab(tab: ReaderScriptTab) {
  readingActiveScriptTab = tab;
}

export function getReaderActiveScriptTab(): ReaderScriptTab {
  return readingActiveScriptTab;
}

export function isReadingSubtitleBodyVisible(): boolean {
  return (
    state.reader.readingViewOpen &&
    readingActiveScriptTab === "subtitle" &&
    !state.reader.readingSettingsExpanded
  );
}

export function isReadingOverviewBodyVisible(): boolean {
  return (
    state.reader.readingViewOpen &&
    readingActiveScriptTab === "overview" &&
    !state.reader.readingSettingsExpanded
  );
}

import { getReaderShellState, uiState } from "../core/state.js";
import {
  computeCurrentClipSignature,
  isReaderMode,
  isSupportedVideoPage,
  supportsReaderModeUrlSync
} from "../bilibili/video-id-shared.js";
import { READER_GUARD_CLEAR_ATTRS, READER_GUARD_FILTER } from "./presentation-fields.js";

const RELOAD_RESTORE_KEY = "biliscript:reload-open";
const RELOAD_NAVIGATE_WINDOW_MS = 15_000;

export function persistReaderReloadRestoreState(
  shouldRestore: boolean,
  url: string = location.href
): void {
  try {
    if (!shouldRestore || !isSupportedVideoPage(url) || supportsReaderModeUrlSync(url)) {
      sessionStorage.removeItem(RELOAD_RESTORE_KEY);
      return;
    }
    const p = new URL(url).pathname.replace(/\/+$/, "") || "/";
    sessionStorage.setItem(
      RELOAD_RESTORE_KEY,
      `${p}\n${computeCurrentClipSignature(url)}\n${Date.now()}`
    );
  } catch {
  }
}

export function consumeReaderReloadRestoreState(url: string = location.href): boolean {
  try {
    const raw = sessionStorage.getItem(RELOAD_RESTORE_KEY);
    if (!raw) return false;
    const [p, sig, t] = raw.split("\n");
    const nav = (
      performance.getEntriesByType?.("navigation")?.[0] as PerformanceNavigationTiming | undefined
    )?.type;
    const dt = t !== undefined ? Date.now() - +t : Number.NaN;
    const hit =
      isSupportedVideoPage(url) &&
      !supportsReaderModeUrlSync(url) &&
      p === (new URL(url).pathname.replace(/\/+$/, "") || "/") &&
      (nav === "reload" ||
        (nav === "navigate" &&
          !document.referrer &&
          sig === computeCurrentClipSignature(url) &&
          dt >= 0 &&
          dt <= RELOAD_NAVIGATE_WINDOW_MS));
    if (!hit) sessionStorage.removeItem(RELOAD_RESTORE_KEY);
    return hit;
  } catch {
    return false;
  }
}

export function clearReaderModePageState() {
  for (const attr of READER_GUARD_CLEAR_ATTRS.html) {
    document.documentElement.removeAttribute(attr);
  }
  for (const attr of READER_GUARD_CLEAR_ATTRS.body) {
    document.body.removeAttribute(attr);
  }
}

function shouldForceNormalPageState(url = location.href) {
  return (
    !isSupportedVideoPage(url) ||
    (!isReaderMode(url) && !state.reader.readingViewOpen && getReaderShellState() !== "entering")
  );
}

export function enforceNormalPageStateIfNeeded(url = location.href) {
  if (!shouldForceNormalPageState(url)) {
    return;
  }
  clearReaderModePageState();
}

export function bindNormalPageStateGuard() {
  if (state.ui.normalPageStateGuardBound) {
    return;
  }
  uiState.setNormalPageStateGuardBound(true);

  const observer = new MutationObserver(() => {
    enforceNormalPageStateIfNeeded();
  });
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: READER_GUARD_FILTER.html
  });
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: READER_GUARD_FILTER.body
  });
  enforceNormalPageStateIfNeeded();
}
