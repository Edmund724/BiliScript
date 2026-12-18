import { computeCurrentClipSignature } from "../bilibili/video-id-shared.js";
import { state } from "@biliscript/reader/state/page-state";
import { activeById, getOpenerDocument, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { contentEventBus } from "../shared/content-event-bus.js";
import { createDisposableContext, type DisposableContext } from "../shared/disposable-context.js";
import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import { getSidePanelBridgeRuntime, resolveActiveVideoUrl } from "../shared/side-panel-runtime-hooks.js";
import { showSubtitleNotice } from "./subtitle/notice.js";
import { createPlayerLoopBar, type PlayerLoopBarHandle } from "./player-loop-bar.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import {
  computeSubtitleLoopRange,
  resolveSubtitleIndexForTime,
  SUBTITLE_MIN_AB_LOOP_SPAN_SECONDS
} from "./subtitle/loop.js";
import { syncReadingViewPlayback } from "./sync.js";
import {
  createVideoPlayerController,
  registerActiveVideoPlayerController,
  type DesktopVideoPlayerController,
  type VideoRangeStopReason
} from "./video-player-controller.js";
import type { VideoPlayerControlResult } from "@biliscript/core/shared/video-player-control";

function resolvePlayerVideo(): HTMLVideoElement | null {
  const openerDoc = getOpenerDocument();
  return state.clip.site === "youtube"
    ? getSiteRuntimeVideoElement(openerDoc)
    : getSiteRuntimeVideoElement(openerDoc) || state.reader.readingVideoEl;
}

function resolveCurrentClipKey(): string {
  if (getSidePanelBridgeRuntime()) {
    return state.clip.currentClipSignature || computeCurrentClipSignature(resolveActiveVideoUrl());
  }
  return computeCurrentClipSignature();
}

let sharedController: DesktopVideoPlayerController | null = null;
let sharedLoopBar: PlayerLoopBarHandle | null = null;
let sharedLoopBarHost: HTMLElement | null = null;
let sessionScope: DisposableContext | null = null;

function getOrCreateController(): DesktopVideoPlayerController {
  if (!sharedController) {
    sharedController = createVideoPlayerController({
      getVideo: resolvePlayerVideo,
      getBridge: getSidePanelBridgeRuntime,
      getDurationFallback: () => state.clip.videoDuration,
      getSite: () => state.clip.site,
      getVideoKey: resolveCurrentClipKey,
      onAfterSeek: (seconds: number) => {
        syncReadingViewPlayback(true, seconds);
      }
    });
  }
  return sharedController;
}

function syncSharedLoopBar(): void {
  const controller = getOrCreateController();
  const rangeState = controller.getRangeState();
  const scriptPanel = activeById(ids.readingScriptPanel);
  const tabBodySubtitle = activeById(ids.readingTabBodySubtitle);

  if (!scriptPanel) {
    sharedLoopBar?.hide();
    return;
  }
  if (!sharedLoopBar || sharedLoopBarHost !== scriptPanel) {
    sharedLoopBar?.dispose();
    sharedLoopBarHost = scriptPanel;
    sharedLoopBar = createPlayerLoopBar({
      host: scriptPanel,
      before: tabBodySubtitle,
      onExit: () => {
        getOrCreateController().stopRangeSession("user-exit");
      }
    });
  }
  sharedLoopBar.sync(rangeState);
}

export function ensureReaderPlayerSession(): {
  controller: DesktopVideoPlayerController;
  syncLoopBar: () => void;
} {
  const controller = getOrCreateController();
  if (!sessionScope || sessionScope.isDisposed()) {
    const scope = createDisposableContext();
    sessionScope = scope;

    scope.track(registerActiveVideoPlayerController(controller));
    scope.track(controller.subscribeRangeState(() => {
      syncSharedLoopBar();
    }));

    let clipSignature = resolveCurrentClipKey();
    scope.track(contentEventBus.on("host:url-change", () => {
      const nextSignature = resolveCurrentClipKey();
      if (nextSignature === clipSignature) {
        return;
      }
      clipSignature = nextSignature;
      controller.handleVideoContextChanged(nextSignature);
    }));

    scope.track(onActiveHostChange(() => {
      syncSharedLoopBar();
    }));
  }

  syncSharedLoopBar();
  return {
    controller,
    syncLoopBar: syncSharedLoopBar
  };
}

export function disposeReaderPlayerSession(reason: VideoRangeStopReason = "panel-close"): void {
  sharedController?.dispose(reason);
  sharedLoopBar?.dispose();
  sharedLoopBar = null;
  sharedLoopBarHost = null;
  sessionScope?.dispose();
  sessionScope = null;
}

export async function startSubtitleRangeLoop(
  startIndex: number,
  endIndex: number
): Promise<VideoPlayerControlResult | null> {
  const body = Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
  const duration = getOrCreateController().getPlaybackSnapshot()?.duration;
  const computed = computeSubtitleLoopRange(body, startIndex, endIndex, duration);
  if (!computed) {
    showSubtitleNotice("未能解析所选字幕的时间区间。");
    return null;
  }

  const { controller } = ensureReaderPlayerSession();
  const result = await controller.startAbLoop({
    from: computed.from,
    to: computed.to,
    label: computed.label,
    minSpanSeconds: SUBTITLE_MIN_AB_LOOP_SPAN_SECONDS
  });
  if (!result.ok) {
    showSubtitleNotice(result.error);
  }
  return result;
}

export interface ToggleSubtitleLoopResult {
  status: "started" | "stopped" | "no-subtitle" | "no-video" | "no-match" | "error";
  message: string;
}

export async function toggleCurrentSubtitleLoop(): Promise<ToggleSubtitleLoopResult> {
  const { controller } = ensureReaderPlayerSession();
  const rangeState = controller.getRangeState();
  if (rangeState.mode !== "idle") {
    controller.stopRangeSession("user-exit");
    return { status: "stopped", message: "已退出复读" };
  }

  const body = Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
  if (body.length === 0) {
    const message = "当前视频暂无可用字幕，无法开启单句复读。";
    showSubtitleNotice(message);
    return { status: "no-subtitle", message };
  }

  const playback = controller.getPlaybackSnapshot();
  if (!playback) {
    const message = "当前视频播放器尚未就绪，请等待视频加载完成后再试。";
    showSubtitleNotice(message);
    return { status: "no-video", message };
  }

  const index = resolveSubtitleIndexForTime(body, playback.currentTime);
  if (index < 0) {
    const message = "当前播放位置暂无可复读的字幕句。";
    showSubtitleNotice(message);
    return { status: "no-match", message };
  }

  const result = await startSubtitleRangeLoop(index, index);
  if (!result) {
    return { status: "error", message: "未能解析当前字幕的时间区间。" };
  }
  if (!result.ok) {
    return { status: "error", message: result.error };
  }
  return { status: "started", message: result.message };
}
