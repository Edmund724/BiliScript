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
} from "../live/live-companion-session.js";
import { supportsLiveCompanion } from "../shared/runtime-capabilities.js";
import type { TimestampNavDeps } from "@biliscript/reader/ui/timestamp-nav";
import { createChatLiveStatus } from "./chat-live-status.js";
import type { ReaderChatComposerLiveProps } from "@biliscript/reader/reader/chat-tab-composer";
import { requestUiCommand } from "./reader-bus.js";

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
    const liveStatus = createChatLiveStatus({
      root: deps.liveStatusRoot,
      getState: () => getLiveController()?.getState() ?? "idle",
      isReconnecting: () => getLiveController()?.isReconnecting?.() ?? false,
      getLastError: () => getLiveController()?.getLastError(),
      getLastFailureKind: () => getLiveController()?.getLastFailureKind(),
      getTimestampNavDeps: deps.getTimestampNavDeps,
      getTextToolRecords: () => getLiveController()?.getTextToolRecords?.() ?? [],
      subscribeTextToolRecords: (listener) => getLiveController()?.subscribeTextToolRecords?.(listener) ?? (() => {}),
      onRetryTextToolRecord: (callId) => {
        getLiveController()?.retryTextToolRecord?.(callId);
      },
      onContinueTextToolRecord: (callId) => {
        getLiveController()?.dismissTextToolRecord?.(callId);
      },
      onRetry: () => {
        void retryLiveCompanion();
      },
      onStop: stopLiveCompanion,
      onRestore: restoreLiveCompanionOverlay,
      onOpenSettings: (target) => {
        deps.hideHistoryPopover();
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
      setLiveSessionHooks({
        showNotice: (message, autoHideMs) => deps.showNotice(message, autoHideMs || 4000),
        onBeforeStart: () => {
          deps.stopSpeech();
          if (deps.isTurnActive()) {
            deps.stopActiveStream();
          }
        },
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
        getLiveState: () => getLiveController()?.getState() ?? "idle",
        onStartLive: () => {
          void startLiveCompanion();
        }
      };
    }

    function isActive(): boolean {
      return supportsLiveCompanion() && isLiveCompanionActive();
    }

    function refreshTarget(): Promise<void> {
      if (!supportsLiveCompanion()) {
        return Promise.resolve();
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
        ensureLiveController();
        bindLiveConsumerHooks();
      }
    }

    function closeSession(): void {
      liveStatus.setOpen(false);
      setLiveSessionHooks(null);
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
