import { SIDE_PANEL_PAGE_PATH } from "./side-panel-protocol.js";

export const GENERAL_PANEL_PATH = `${SIDE_PANEL_PAGE_PATH}?general=1`;
export const GENERAL_TAB_PATH = `${GENERAL_PANEL_PATH}&tabId=`;
export const OPEN_GENERAL_CHAT = "open-general-chat";
export const OPEN_WORKBENCH = "open-workbench";
export const WORKBENCH_PATH = "workbench.html";
export const TAKE_GENERAL_INTENT = "take-general-intent";
export const GENERAL_INTENT_READY = "general-intent-ready";
export const GENERAL_PANEL_PORT = "general-panel";
export const GENERAL_PANEL_CLOSE = "general-panel-close";

export interface GeneralPanelIntent {
  tabId: number;
  explicit: boolean;
  selectionText?: string;
  conversationId?: string;
}
