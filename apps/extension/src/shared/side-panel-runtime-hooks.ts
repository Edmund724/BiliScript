import type { CapturedVideoFrame } from "@biliscript/core/ai/types";
import type { PlayerAdvanceResult } from "./player-bridge.js";
import { state } from "@biliscript/reader/state/page-state";
import type {
  SidePanelBridgeCaptureScreenshotResponse,
  SidePanelBridgeCaptureVideoFramesMessage,
  SidePanelBridgeCommentsResult,
  SidePanelBridgeResolveAudioSourceMessage,
  SidePanelBridgeSubtitlesResult,
  SidePanelBridgeSyncPlayerSubtitlesMessage,
  SidePanelLiveAction,
  SidePanelLiveStatusSnapshot,
  SidePanelPlaybackState,
  SidePanelPlayerCommand,
  SidePanelResolvedAudioSource
} from "./side-panel-protocol.js";

export interface SidePanelBridgeRuntime {
  readonly tabId: number;
  getVideoUrl(): string;
  getPlaybackState(): SidePanelPlaybackState;
  subscribePlayback(listener: (playback: SidePanelPlaybackState) => void): () => void;
  sendPlayerCommand(payload: SidePanelPlayerCommand): Promise<SidePanelPlaybackState | null>;
  canAdvanceToNextVideo(): Promise<boolean>;
  advanceToNextVideo(): Promise<PlayerAdvanceResult>;
  navigateVideoTab(url: string): Promise<boolean>;
  setAutoAsrSuppressed(suppressed: boolean): Promise<void>;
  fetchSubtitles(options?: {
    retryAsrId?: string;
    forceRefresh?: boolean;
    manualAsr?: boolean;
    onDemandAsr?: boolean;
    requestId?: string;
    signal?: AbortSignal;
  }): Promise<SidePanelBridgeSubtitlesResult | null>;
  cancelAsr(requestId: string): Promise<boolean>;
  fetchComments(limit?: number): Promise<SidePanelBridgeCommentsResult | null>;
  syncPlayerSubtitles(
    payload: Omit<SidePanelBridgeSyncPlayerSubtitlesMessage, "type">
  ): Promise<void>;
  resolveAudioSource(
    payload: Omit<SidePanelBridgeResolveAudioSourceMessage, "type">
  ): Promise<SidePanelResolvedAudioSource | null>;
  captureScreenshot(options: {
    theme: "light" | "dark";
    palette: "flyme" | "editorial";
  }): Promise<SidePanelBridgeCaptureScreenshotResponse>;
  cancelScreenshot(): Promise<void>;
  captureVideoFrames(
    payload: Omit<SidePanelBridgeCaptureVideoFramesMessage, "type">,
    signal?: AbortSignal
  ): Promise<CapturedVideoFrame | CapturedVideoFrame[]>;
  getLiveStatus(): SidePanelLiveStatusSnapshot;
  subscribeLiveStatus(listener: (status: SidePanelLiveStatusSnapshot) => void): () => void;
  sendLiveAction(payload: SidePanelLiveAction): Promise<SidePanelLiveStatusSnapshot | null>;
}

const SIDE_PANEL_BRIDGE_SLOT_KEY = "__BILISCRIPT_SIDE_PANEL_BRIDGE__";

declare global {
  var __BILISCRIPT_SIDE_PANEL_BRIDGE__: SidePanelBridgeRuntime | null | undefined;
}

export function registerSidePanelBridgeRuntime(
  runtime: SidePanelBridgeRuntime | null
): () => void {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return () => {};
  }
  globalThis[SIDE_PANEL_BRIDGE_SLOT_KEY] = runtime;
  return () => {
    if (globalThis[SIDE_PANEL_BRIDGE_SLOT_KEY] === runtime) {
      globalThis[SIDE_PANEL_BRIDGE_SLOT_KEY] = null;
    }
  };
}

export function getSidePanelBridgeRuntime(): SidePanelBridgeRuntime | null {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return null;
  }
  return globalThis[SIDE_PANEL_BRIDGE_SLOT_KEY] ?? null;
}

export function resolveActiveVideoUrl(): string {
  if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
    const bridge = getSidePanelBridgeRuntime();
    if (bridge) {
      return String(bridge.getVideoUrl() || state.clip.currentUrl || "").trim();
    }
  }
  if (typeof location !== "undefined" && location.href) {
    return location.href;
  }
  return String(state.clip.currentUrl || "").trim();
}
