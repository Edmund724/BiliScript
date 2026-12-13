import type { PlayerAiActionMode } from "@biliscript/core/settings/defaults";

export const SIDE_PANEL_PORT_NAME = "biliscript-side-panel" as const;
export const SIDE_PANEL_PAGE_PATH = "side-panel.html" as const;

export type SidePanelChatIntentPayload = {
  prompt?: string;
  mode?: PlayerAiActionMode;
  turnKind?: "player-ai" | "video-note";
};

export type SidePanelIntent =
  | {
      action: "open";
      readerUrl?: string;
    }
  | {
      action: "overview";
      readerUrl?: string;
      manual?: boolean;
    }
  | {
      action: "quick-action";
      readerUrl?: string;
      chat?: SidePanelChatIntentPayload;
    }
  | {
      action: "open-settings";
      section?: string;
    }
  | {
      action: "focus";
    }
  | {
      action: "hydrate-migration";
      readerUrl?: string;
    };

export type SidePanelCloseReason =
  | "toggle"
  | "mode-disabled"
  | "unsupported-navigation"
  | "tab-removed";

export type SidePanelHelloMessage = {
  type: "side-panel-hello";
  tabId: number;
  windowId?: number;
};

export type SidePanelReadyMessage = {
  type: "side-panel-ready";
  tabId: number;
  windowId?: number;
};

export type SidePanelPortClientMessage =
  | SidePanelHelloMessage
  | SidePanelReadyMessage;

export type SidePanelCloseCommand = {
  type: "side-panel-close";
  reason?: SidePanelCloseReason;
};

export type SidePanelIntentCommand = {
  type: "side-panel-intent";
  tabId: number;
  intent: SidePanelIntent;
};

export type SidePanelTabUpdatedEvent = {
  type: "side-panel-tab-updated";
  tabId: number;
  url: string;
  status?: string;
};

export type SidePanelPortHostMessage =
  | SidePanelCloseCommand
  | SidePanelIntentCommand
  | SidePanelTabUpdatedEvent;

export type SidePanelStateChangedMessage = {
  type: "side-panel-state-changed";
  open: boolean;
};

export type SidePanelStateChangedResponse =
  | { ok: true }
  | { ok: false; error?: string };

export type SidePanelOpenRequestMessage = {
  type: "side-panel-open-request";
  intent?: SidePanelIntent;
};

export type SidePanelOpenRequestResponse =
  | { ok: true; alreadyOpen: boolean }
  | { ok: false; error?: string };

export type SidePanelQueryStateMessage = {
  type: "side-panel-query-state";
};

export type SidePanelQueryStateResponse =
  | { ok: true; enabled: boolean; open: boolean }
  | { ok: false; error?: string };

const SIDE_PANEL_INTENT_ACTIONS: ReadonlySet<string> = new Set<SidePanelIntent["action"]>([
  "open",
  "overview",
  "quick-action",
  "open-settings",
  "focus",
  "hydrate-migration"
]);

export function isValidSidePanelIntent(value: unknown): value is SidePanelIntent {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("action" in value)) {
    return false;
  }
  const action = Reflect.get(value, "action");
  return typeof action === "string" && SIDE_PANEL_INTENT_ACTIONS.has(action);
}
