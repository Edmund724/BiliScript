import { exitPlayerFullscreenIfNeeded } from "../bilibili/fullscreen.js";
import { ensureReaderShell } from "../reader/lazy-shell.js";
import { isDictationRecording } from "../reader/chat/dictation-capture.js";
import {
  cancelReaderOverviewSource,
  ensureReaderOverviewSource,
  getReaderOverviewSource,
  subscribeReaderOverviewSource
} from "../reader/overview/live-source.js";
import {
  requestUiCommand,
  setLiveCompanionStopHandler,
  subscribeReaderPresenter
} from "../reader/event-bus.js";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import { isNativeSidePanelHost } from "../shared/runtime-capabilities.js";
import { isBrowserSidePanelModeEnabled } from "../shared/side-panel-page-state.js";
import type { FullscreenLiveOverlay, LiveSettingsTarget } from "./fullscreen-live-overlay.js";
import type { LiveChatController } from "./live-chat-controller.js";
import {
  createLiveOverlayBinding,
  type LiveOverlayBinding,
  type LiveOverlayConsumerHooks
} from "./live-overlay-binding.js";
import { persistLiveTextToolRecord } from "./live-text-tool-records.js";
import { createLiveToolsBridge } from "./live-tools-bridge.js";
import {
  disposePlayerToast,
  findVideoPlayerHost,
  setPlayerNoticeConsumer,
  showPlayerToast
} from "./player-notice.js";

export type LiveSessionConsumerHooks = LiveOverlayConsumerHooks;

let sessionHooks: LiveSessionConsumerHooks | null = null;
let pageHideBound = false;

function createVideoLiveControllerDeps() {
  const notifyConsumer = (message: string, autoHideMs?: number) => {
    sessionHooks?.showNotice?.(message, autoHideMs);
  };
  const liveToolsBridge = createLiveToolsBridge({
    showNotice: notifyConsumer,
    getVideoBaseVolume: () => liveOverlayBinding.getController()?.getVideoBaseVolume() ?? null,
    setVideoBaseVolume: (volume) => liveOverlayBinding.getController()?.setVideoBaseVolume(volume) ?? null,
    isSharingVideoAudio: () => liveOverlayBinding.getController()?.isSharingVideoAudio() ?? false,
    getOverview: () => getReaderOverviewSource(),
    ensureOverview: (options) => ensureReaderOverviewSource(options)
  });
  return {
    showNotice: notifyConsumer,
    getVideoContext: liveToolsBridge.getVideoContext,
    executeTool: liveToolsBridge.executeTool,
    persistTextToolRecord: (record: Parameters<typeof persistLiveTextToolRecord>[0]) =>
      persistLiveTextToolRecord(record),
    subscribeVideoContextChanges: (listener: () => void) => {
      const unsubscribePresenter = subscribeReaderPresenter((event) => {
        if (
          event.kind === "reset" ||
          event.kind === "rerender" ||
          event.kind === "subtitle-ready"
        ) {
          listener();
        }
      });
      const unsubscribeOverview = subscribeReaderOverviewSource(listener);
      return () => {
        unsubscribePresenter();
        unsubscribeOverview();
      };
    }
  };
}

const liveOverlayBinding = createLiveOverlayBinding({
  getPlayerHost: findVideoPlayerHost,
  canStart: () => {
    if (!isDictationRecording()) return true;
    showPlayerToast("正在语音输入，请先结束录音再开启伴看");
    return false;
  },
  onOpenLiveSettings: (target) => {
    void openLiveCompanionSettings(target);
  },
  onStopTakeover: () => {
    showPlayerToast("伴看已切换到另一个标签页");
  },
  createControllerDeps: createVideoLiveControllerDeps
});

function onWindowPageHide(): void {
  disposeLiveCompanionSession();
}

function bindSessionPageLifecycle(): void {
  setLiveCompanionStopHandler((reason) => {
    stopLiveCompanion(reason);
  });
  if (!pageHideBound && typeof window !== "undefined") {
    window.addEventListener("pagehide", onWindowPageHide);
    pageHideBound = true;
  }
}

export function setLiveSessionHooks(hooks: LiveSessionConsumerHooks | null): void {
  sessionHooks = hooks;
  liveOverlayBinding.setConsumerHooks(hooks);
  setPlayerNoticeConsumer(hooks?.showNotice ?? null);
  bindSessionPageLifecycle();
}

export function subscribeLiveSessionStatus(listener: () => void): () => void {
  return liveOverlayBinding.subscribeStatus(listener);
}

export async function openLiveCompanionSettings(target: LiveSettingsTarget): Promise<void> {
  if (isNativeSidePanelHost()) {
    requestUiCommand("open-settings", { target });
    return;
  }
  if (isBrowserSidePanelModeEnabled()) {
    try {
      chrome.runtime.sendMessage(
        {
          type: "side-panel-open-request",
          intent: { action: "open-settings", section: target }
        },
        () => {
          consumeRuntimeLastError();
        }
      );
    } catch {
    }
    await exitPlayerFullscreenIfNeeded();
    return;
  }
  await exitPlayerFullscreenIfNeeded();
  const shell = await ensureReaderShell();
  await shell.enterReaderShell({ readerUrl: "", intent: "open", settingsTarget: target });
}

export function ensureLiveController(): LiveChatController {
  bindSessionPageLifecycle();
  return liveOverlayBinding.ensureController();
}

export function getLiveController(): LiveChatController | null {
  return liveOverlayBinding.getController();
}

export function getLiveOverlayBinding(): LiveOverlayBinding {
  return liveOverlayBinding;
}

export function getFullscreenLiveOverlay(): FullscreenLiveOverlay | null {
  return liveOverlayBinding.getOverlay();
}

export function ensureFullscreenOverlay(): FullscreenLiveOverlay {
  bindSessionPageLifecycle();
  liveOverlayBinding.ensureController();
  return liveOverlayBinding.ensureOverlay();
}

export function isLiveCompanionActive(): boolean {
  return liveOverlayBinding.isActive();
}

export async function startLiveCompanion(): Promise<boolean> {
  bindSessionPageLifecycle();
  return liveOverlayBinding.start();
}

export async function retryLiveCompanion(): Promise<boolean> {
  bindSessionPageLifecycle();
  return liveOverlayBinding.retry();
}

export function restoreLiveCompanionOverlay(): void {
  liveOverlayBinding.restoreOverlay();
}

export function stopLiveCompanion(reason?: "takeover"): void {
  void liveOverlayBinding.stop(reason);
}

export function disposeLiveCompanionSession(): void {
  if (pageHideBound && typeof window !== "undefined") {
    window.removeEventListener("pagehide", onWindowPageHide);
    pageHideBound = false;
  }
  setLiveCompanionStopHandler(null);
  sessionHooks = null;
  setPlayerNoticeConsumer(null);
  cancelReaderOverviewSource();
  liveOverlayBinding.dispose();
  disposePlayerToast();
}
