import { SIDE_PANEL_PAGE_PATH } from "./side-panel-protocol.js";

export const GENERAL_PANEL_PATH = `${SIDE_PANEL_PAGE_PATH}?general=1`;
export const GENERAL_TAB_PATH = `${GENERAL_PANEL_PATH}&tabId=`;
export const CHAT_WINDOW = "chat-window";
export const OPEN_GENERAL_CHAT = "open-general-chat";
export const OPEN_WORKBENCH = "open-workbench";
export const WORKBENCH_PATH = "workbench.html";
export const TAKE_GENERAL_INTENT = "take-general-intent";
export const GENERAL_INTENT_READY = "general-intent-ready";
export const GENERAL_PANEL_PORT = "general-panel";
export const GENERAL_PANEL_CLOSE = "general-panel-close";

export type GeneralChatTarget = { segmentId: string } | { newChat: true } | { mainChat: true };
export type WorkbenchPage = "library" | "tasks";

export function parseWorkbenchPage(value: unknown): WorkbenchPage | undefined {
  return value === "library" || value === "tasks" ? value : undefined;
}

export function parseGeneralChatTarget(value: unknown): GeneralChatTarget | undefined {
  if (!value || typeof value !== "object") return undefined;
  if ("segmentId" in value && typeof value.segmentId === "string" && value.segmentId.trim()) {
    return { segmentId: value.segmentId.trim() };
  }
  if ("newChat" in value && value.newChat === true) return { newChat: true };
  return "mainChat" in value && value.mainChat === true ? { mainChat: true } : undefined;
}

export interface GeneralPanelIntent {
  tabId: number;
  explicit: boolean;
  selectionText?: string;
  conversationId?: string;
  target?: GeneralChatTarget;
}
