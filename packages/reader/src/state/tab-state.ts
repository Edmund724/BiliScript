import { state } from "./page-state.js";

export type ReaderScriptTab = "subtitle" | "overview" | "chat";

export const DEFAULT_READER_SCRIPT_TAB: ReaderScriptTab = "chat";

let readingActiveScriptTab: ReaderScriptTab = DEFAULT_READER_SCRIPT_TAB;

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
