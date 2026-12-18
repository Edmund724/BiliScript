import type { LiveChatState } from "../../live/live-chat-controller.js";
import type { LiveFailureKind } from "../../live/live-session-tracker.js";
import {
  resolveLiveFailureActions,
  type LiveSettingsTarget
} from "../../live/live-failure-actions.js";
import type { LiveTextToolRecord } from "../../live/live-text-tool-records.js";
import type { TimestampNavDeps } from "@biliscript/reader/ui/timestamp-nav";
import { createChatLiveTextRecords } from "./live-text-records.js";

export interface ChatLiveStatusDeps {
  root: HTMLElement | null;
  getState: () => LiveChatState;
  isReconnecting: () => boolean;
  getLastError?: () => string | undefined;
  getLastFailureKind?: () => LiveFailureKind | undefined;
  getTimestampNavDeps?: () => TimestampNavDeps;
  getTextToolRecords?: () => LiveTextToolRecord[];
  subscribeTextToolRecords?: (listener: () => void) => () => void;
  onRetry: () => void;
  onStop: () => void;
  onRestore: () => void;
  onOpenSettings: (target: LiveSettingsTarget) => void;
  onRetryTextToolRecord?: (callId: string) => void;
  onContinueTextToolRecord?: (callId: string) => void;
}

export interface ChatLiveStatus {
  setOpen(open: boolean): void;
  sync(state?: LiveChatState, error?: string, failureKind?: LiveFailureKind): void;
}

type LiveStatusAction = "cancel" | "restore" | "retry" | "settings" | "stop";
type LiveStatusViewState = LiveChatState | "reconnecting";

const LIVE_STATUS_ACTIONS: Record<LiveStatusAction, true> = {
  cancel: true,
  restore: true,
  retry: true,
  settings: true,
  stop: true
};

function isLiveStatusAction(value: string | undefined): value is LiveStatusAction {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(LIVE_STATUS_ACTIONS, value);
}

const ACTIONS: Record<LiveStatusViewState, readonly LiveStatusAction[]> = {
  idle: [],
  connecting: ["cancel"],
  connected: ["restore", "stop"],
  reconnecting: ["restore", "cancel"],
  failure: ["retry", "settings", "stop"]
};

export function createChatLiveStatus(deps: ChatLiveStatusDeps): ChatLiveStatus {
  const root = deps.root;
  const text = root?.querySelector<HTMLElement>(".chat-live-status-text") ?? null;
  const buttons = new Map<LiveStatusAction, HTMLButtonElement>();
  let open = false;
  let currentState: LiveChatState = "idle";
  let currentError: string | undefined;
  let currentFailureKind: LiveFailureKind | undefined;
  const textRecords = createChatLiveTextRecords({
    root: root?.querySelector<HTMLElement>(".chat-live-tool-records") ?? null,
    getRecords: deps.getTextToolRecords ?? (() => []),
    subscribe: deps.subscribeTextToolRecords ?? (() => () => {}),
    canRetry: () => currentState === "connected" && !deps.isReconnecting(),
    ...(deps.getTimestampNavDeps !== undefined ? { getTimestampNavDeps: deps.getTimestampNavDeps } : {}),
    onRetry: (callId) => deps.onRetryTextToolRecord?.(callId),
    onContinue: (callId) => deps.onContinueTextToolRecord?.(callId)
  });

  root?.querySelectorAll<HTMLButtonElement>("[data-live-status-action]").forEach((button) => {
    const action = button.dataset.liveStatusAction;
    if (!isLiveStatusAction(action)) return;
    buttons.set(action, button);
    button.addEventListener("click", () => {
      switch (action) {
        case "retry":
          deps.onRetry();
          break;
        case "stop":
        case "cancel":
          deps.onStop();
          break;
        case "restore":
          deps.onRestore();
          break;
        case "settings":
          deps.onOpenSettings(resolveLiveFailureActions(currentFailureKind, currentError).settingsTarget);
          break;
        default: {
          const _exhaustive: never = action;
          void _exhaustive;
        }
      }
    });
  });

  function render(reconnecting: boolean): void {
    if (!root || !text) return;
    const viewState = currentState === "connecting" && reconnecting ? "reconnecting" : currentState;
    root.dataset.state = viewState;
    const isIdle = viewState === "idle";
    root.hidden = !open || isIdle;
    if (!open) return;

    if (isIdle) {
      text.textContent = "";
    } else if (viewState === "connecting") {
      text.textContent = "正在连接伴看…";
    } else if (viewState === "connected") {
      text.textContent = "伴看已连接";
    } else if (viewState === "reconnecting") {
      text.textContent = "伴看连接中断，正在重连…";
    } else {
      text.textContent = currentError?.trim() ? `伴看连接失败：${currentError}` : "伴看连接失败";
    }

    const failureActions = viewState === "failure"
      ? resolveLiveFailureActions(currentFailureKind, currentError)
      : null;
    const visibleActions = (ACTIONS[viewState] ?? []).filter((action) => {
      if (!failureActions) {
        return true;
      }
      if (action === "retry") {
        return failureActions.showRetry;
      }
      if (action === "settings") {
        return failureActions.showSettings;
      }
      return true;
    });
    buttons.forEach((button, action) => {
      const hidden = !visibleActions.includes(action);
      button.hidden = hidden;
      if (!hidden && action === "settings" && failureActions?.settingsLabel) {
        button.textContent = failureActions.settingsLabel;
      }
    });
  }

  function sync(state = deps.getState(), error?: string, failureKind?: LiveFailureKind): void {
    currentState = state;
    if (state === "failure") {
      if (error !== undefined || failureKind !== undefined) {
        currentError = error;
        currentFailureKind = failureKind;
      } else {
        currentError = deps.getLastError?.();
        currentFailureKind = deps.getLastFailureKind?.();
      }
    } else {
      currentError = undefined;
      currentFailureKind = undefined;
    }
    render(state === "connecting" && deps.isReconnecting());
    textRecords.sync();
  }

  function setOpen(nextOpen: boolean): void {
    open = nextOpen;
    textRecords.setOpen(open);
    if (!open) {
      if (root) root.hidden = true;
    } else {
      sync();
    }
  }

  return { setOpen, sync };
}
