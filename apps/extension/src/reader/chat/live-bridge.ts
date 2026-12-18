import {
  ensureLiveController,
  getLiveController,
  isLiveCompanionActive,
  openLiveCompanionSettings,
  restoreLiveCompanionOverlay,
  retryLiveCompanion,
  setLiveSessionHooks,
  startLiveCompanion,
  stopLiveCompanion
} from "../../live/live-companion-session.js";
import { supportsLiveCompanion } from "../../shared/runtime-capabilities.js";
import {
  getSidePanelBridgeRuntime,
  type SidePanelBridgeRuntime
} from "../../shared/side-panel-runtime-hooks.js";
import type { TimestampNavDeps } from "@biliscript/reader/ui/timestamp-nav";
import { createChatLiveStatus } from "./live-status.js";
import type { ReaderChatComposerLiveProps } from "@biliscript/reader/views/chat-tab-composer";
import { requestUiCommand } from "../event-bus.js";

export interface CreateChatLiveBridgeDeps {
  liveStatusRoot: HTMLElement | null;
  getTimestampNavDeps: () => TimestampNavDeps;
  showNotice: (message: string, autoHideMs?: number) => void;
  stopSpeech: () => void;
  isTurnActive: () => boolean;
  stopActiveStream: () => void;
  updateSendBtnState: () => void;
  hideHistoryPopover: () => void;
  hideMoreMenu: () => void;
  getSidePanelBridge?: () => Pick<
    SidePanelBridgeRuntime,
    "getLiveStatus" | "subscribeLiveStatus" | "sendLiveAction"
  > | null;
}

export interface ChatLiveBridge {
  openChatSettings: (target?: "asr" | "appearance" | "agent") => void;
  getComposerLiveProps: () => ReaderChatComposerLiveProps;
  isActive: () => boolean;
  refreshTarget: () => Promise<void>;
  bindHooksIfSupported: () => void;
  initEvents: () => void;
  closeSession: () => void;
}

export function createChatLiveBridge(deps: CreateChatLiveBridgeDeps): ChatLiveBridge {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return {
      openChatSettings: (target?: "asr" | "appearance" | "agent") => {
        deps.stopSpeech();
        deps.hideHistoryPopover();
        deps.hideMoreMenu();
        if (target) {
          requestUiCommand("open-settings", { target });
        } else {
          requestUiCommand("open-settings");
        }
      },
      getComposerLiveProps: () => ({}),
      isActive: () => false,
      refreshTarget: () => Promise.resolve(),
      bindHooksIfSupported: () => {},
      initEvents: () => {},
      closeSession: () => {
        if (deps.liveStatusRoot) {
          deps.liveStatusRoot.hidden = true;
        }
      }
    };
  } else {
    const resolveBridge = () =>
      (deps.getSidePanelBridge ?? getSidePanelBridgeRuntime)();
    let unsubscribeRemoteStatus: (() => void) | null = null;

    function prepareForLiveStart(): void {
      deps.stopSpeech();
      if (deps.isTurnActive()) {
        deps.stopActiveStream();
      }
    }

    const liveStatus = createChatLiveStatus({
      root: deps.liveStatusRoot,
      getState: () => {
        const bridge = resolveBridge();
        if (bridge) {
          return bridge.getLiveStatus().state;
        }
        return getLiveController()?.getState() ?? "idle";
      },
      isReconnecting: () => {
        const bridge = resolveBridge();
        if (bridge) {
          return bridge.getLiveStatus().reconnecting;
        }
        return getLiveController()?.isReconnecting?.() ?? false;
      },
      getLastError: () => {
        const bridge = resolveBridge();
        if (bridge) {
          return bridge.getLiveStatus().error;
        }
        return getLiveController()?.getLastError();
      },
      getLastFailureKind: () => {
        const bridge = resolveBridge();
        if (bridge) {
          return bridge.getLiveStatus().failureKind;
        }
        return getLiveController()?.getLastFailureKind();
      },
      getTimestampNavDeps: deps.getTimestampNavDeps,
      getTextToolRecords: () => {
        const bridge = resolveBridge();
        if (bridge) {
          return bridge.getLiveStatus().textToolRecords;
        }
        return getLiveController()?.getTextToolRecords?.() ?? [];
      },
      subscribeTextToolRecords: (listener) => {
        const bridge = resolveBridge();
        if (bridge) {
          return bridge.subscribeLiveStatus(() => listener());
        }
        return getLiveController()?.subscribeTextToolRecords?.(listener) ?? (() => {});
      },
      onRetryTextToolRecord: (callId) => {
        const bridge = resolveBridge();
        if (bridge) {
          void bridge.sendLiveAction({ action: "retry-text-tool-record", callId });
          return;
        }
        getLiveController()?.retryTextToolRecord?.(callId);
      },
      onContinueTextToolRecord: (callId) => {
        const bridge = resolveBridge();
        if (bridge) {
          void bridge.sendLiveAction({ action: "dismiss-text-tool-record", callId });
          return;
        }
        getLiveController()?.dismissTextToolRecord?.(callId);
      },
      onRetry: () => {
        const bridge = resolveBridge();
        if (bridge) {
          prepareForLiveStart();
          void bridge.sendLiveAction({ action: "retry" });
          return;
        }
        void retryLiveCompanion();
      },
      onStop: () => {
        const bridge = resolveBridge();
        if (bridge) {
          void bridge.sendLiveAction({ action: "stop" });
          return;
        }
        stopLiveCompanion();
      },
      onRestore: () => {
        const bridge = resolveBridge();
        if (bridge) {
          void bridge.sendLiveAction({ action: "restore-overlay" });
          return;
        }
        restoreLiveCompanionOverlay();
      },
      onOpenSettings: (target) => {
        deps.stopSpeech();
        deps.hideHistoryPopover();
        deps.hideMoreMenu();
        if (resolveBridge()) {
          requestUiCommand("open-settings", { target });
          return;
        }
        void openLiveCompanionSettings(target);
      }
    });

    function openChatSettings(target?: "asr" | "appearance" | "agent"): void {
      deps.stopSpeech();
      deps.hideHistoryPopover();
      deps.hideMoreMenu();
      if (target) {
        requestUiCommand("open-settings", { target });
      } else {
        requestUiCommand("open-settings");
      }
    }

    function bindLiveConsumerHooks(): void {
      const bridge = resolveBridge();
      if (bridge) {
        unsubscribeRemoteStatus?.();
        unsubscribeRemoteStatus = bridge.subscribeLiveStatus((status) => {
          liveStatus.sync(status.state, status.error, status.failureKind);
          deps.updateSendBtnState();
        });
        liveStatus.setOpen(true);
        deps.updateSendBtnState();
        void bridge.sendLiveAction({ action: "get-status" });
        return;
      }
      setLiveSessionHooks({
        showNotice: (message, autoHideMs) => deps.showNotice(message, autoHideMs || 4000),
        onBeforeStart: prepareForLiveStart,
        onStateChange: (liveState, error, failureKind) => {
          liveStatus.sync(liveState, error, failureKind);
          deps.updateSendBtnState();
        },
        onReconnecting: () => {
          liveStatus.sync();
          deps.updateSendBtnState();
        }
      });
      liveStatus.setOpen(true);
      deps.updateSendBtnState();
    }

    function getComposerLiveProps(): ReaderChatComposerLiveProps {
      if (!supportsLiveCompanion()) {
        return {};
      }
      return {
        getLiveState: () => {
          const bridge = resolveBridge();
          if (bridge) {
            return bridge.getLiveStatus().state;
          }
          return getLiveController()?.getState() ?? "idle";
        },
        onStartLive: () => {
          const bridge = resolveBridge();
          if (bridge) {
            prepareForLiveStart();
            void bridge.sendLiveAction({ action: "start" });
            return;
          }
          void startLiveCompanion();
        }
      };
    }

    function isActive(): boolean {
      if (!supportsLiveCompanion()) {
        return false;
      }
      const bridge = resolveBridge();
      if (bridge) {
        const liveState = bridge.getLiveStatus().state;
        return liveState === "connecting" || liveState === "connected";
      }
      return isLiveCompanionActive();
    }

    function refreshTarget(): Promise<void> {
      if (!supportsLiveCompanion()) {
        return Promise.resolve();
      }
      const bridge = resolveBridge();
      if (bridge) {
        return bridge.sendLiveAction({ action: "refresh-target" }).then(() => undefined);
      }
      return getLiveController()?.refreshTarget() ?? Promise.resolve();
    }

    function bindHooksIfSupported(): void {
      if (supportsLiveCompanion()) {
        bindLiveConsumerHooks();
      }
    }

    function initEvents(): void {
      if (supportsLiveCompanion()) {
        if (!resolveBridge()) {
          ensureLiveController();
        }
        bindLiveConsumerHooks();
      }
    }

    function closeSession(): void {
      unsubscribeRemoteStatus?.();
      unsubscribeRemoteStatus = null;
      liveStatus.setOpen(false);
      if (!resolveBridge()) {
        setLiveSessionHooks(null);
      }
    }

    return {
      openChatSettings,
      getComposerLiveProps,
      isActive,
      refreshTarget,
      bindHooksIfSupported,
      initEvents,
      closeSession
    };
  }
}
