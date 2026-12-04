import { computeCurrentClipSignature } from "../bilibili/video-id-shared.js";
import { state } from "../core/state.js";
import { activeById, getOpenerDocument, onActiveHostChange } from "../shared/active-host.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { createDisposableContext, type DisposableContext } from "../shared/typed-event-bus.js";
import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import { showSubtitleNotice } from "./subtitle-notice.js";
import { createPlayerLoopBar, type PlayerLoopBarHandle } from "./player-loop-bar.js";
import { ids } from "./state.js";
import {
  computeSubtitleLoopRange,
  SUBTITLE_MIN_AB_LOOP_SPAN_SECONDS
} from "./subtitle-loop.js";
import { syncReadingViewPlayback } from "./sync.js";
import {
  createVideoPlayerController,
  registerActiveVideoPlayerController,
  type VideoPlayerController,
  type VideoRangeStopReason
} from "./video-player-controller.js";
import type { VideoPlayerControlResult } from "../shared/video-player-control.js";

function resolvePlayerVideo(): HTMLVideoElement | null {
  const openerDoc = getOpenerDocument();
  return state.clip.site === "youtube"
    ? getSiteRuntimeVideoElement(openerDoc)
    : getSiteRuntimeVideoElement(openerDoc) || state.reader.readingVideoEl;
}

let sharedController: VideoPlayerController | null = null;
let sharedLoopBar: PlayerLoopBarHandle | null = null;
let sharedLoopBarHost: HTMLElement | null = null;
let sessionScope: DisposableContext | null = null;

function getOrCreateController(): VideoPlayerController {
  if (!sharedController) {
    sharedController = createVideoPlayerController({
      getVideo: resolvePlayerVideo,
      getSite: () => state.clip.site,
      getVideoKey: () => computeCurrentClipSignature(),
      onAfterSeek: (seconds) => {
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
        controller.stopRangeSession("user-exit");
      }
    });
  }
  sharedLoopBar.sync(rangeState);
}

export function ensureReaderPlayerSession(): {
  controller: VideoPlayerController;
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

    let clipSignature = computeCurrentClipSignature();
    scope.track(contentEventBus.on("host:url-change", () => {
      const nextSignature = computeCurrentClipSignature();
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
  sharedLoopBar?.hide();
}

export async function startSubtitleRangeLoop(
  startIndex: number,
  endIndex: number
): Promise<VideoPlayerControlResult | null> {
  const body = Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
  const video = resolvePlayerVideo();
  const duration =
    video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined;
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
