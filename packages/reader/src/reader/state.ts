import { ids } from "../shared/dom-ids.js";

export { ids };

import { state } from "../core/state.js";

export { isReaderViewOpen } from "../core/state.js";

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
