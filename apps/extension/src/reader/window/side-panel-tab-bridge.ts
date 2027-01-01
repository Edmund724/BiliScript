import {
  normalizeHotCommentsStatus,
  type HotComment
} from "@biliscript/core/shared/video-dto";
import { validatePlaybackRateForSite } from "@biliscript/core/shared/video-player-control";
import { createDisposableContext, type DisposableContext } from "../../shared/disposable-context.js";
import { clipState, state } from "@biliscript/reader/state/page-state";
import {
  detectActiveSite,
  extractYoutubeVideoId,
  type BiliContentKind,
  type SiteId
} from "@biliscript/reader/shared/site";
import { loadAsrSubtitle, runOnDemandAsr } from "../../asr/asr-trigger.js";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import {
  buildPlayurlUrlForTarget,
  evaluatePlayurlAccess,
  type PlayurlTarget
} from "../../asr/audio-source.js";
import { contentFetchJson } from "../../bilibili/content-transport.js";
import { fetchHotCommentsResult } from "../../bilibili/gateway.js";
import {
  computeCurrentClipSignature,
  extractAid,
  extractBvid,
  extractPageIndex
} from "../../bilibili/video-id-shared.js";
import {
  UnsupportedHistoricalFrameCaptureError,
  captureLocalClipVideoFrames,
  type LocalClipVideoFrameCaptureDeps
} from "../../chat/clip-video-frame-capture.js";
import { getSiteRuntimeVideoElement } from "../../core/site-video-probe.js";
import {
  getLiveController,
  getLiveOverlayBinding,
  restoreLiveCompanionOverlay,
  retryLiveCompanion,
  startLiveCompanion,
  subscribeLiveSessionStatus
} from "../../live/live-companion-session.js";
import {
  formatScreenshotSessionError,
  runPageScreenshotOverlayCapture,
  screenshotOverlayConfirmToPayload
} from "../../screenshot/capture-session.js";
import type {
  ScreenshotOverlayOptions,
  ScreenshotOverlayResult
} from "../../screenshot/types.js";
import { contentEventBus, getCurrentClipScope } from "../../shared/content-event-bus.js";
import { safePostMessage, sendRuntimeMessage } from "../../shared/messaging.js";
import type { CaptureVisibleTabResponse, ContentScriptMessage, ResponseOf, SidePanelBridgeContentMessage } from "../../shared/messaging-protocol.js";
import {
  isSidePanelOpenForTab,
  scheduleSidePanelStateReconcile
} from "../../shared/side-panel-page-state.js";
import type {
  SidePanelBridgeCancelAsrMessage,
  SidePanelBridgeCancelAsrResponse,
  SidePanelBridgeCancelScreenshotResponse,
  SidePanelBridgeCaptureScreenshotMessage,
  SidePanelBridgeCaptureScreenshotResponse,
  SidePanelBridgeCaptureVideoFramesMessage,
  SidePanelBridgeCaptureVideoFramesResponse,
  SidePanelBridgeCommentsResult,
  SidePanelBridgeFetchCommentsMessage,
  SidePanelBridgeFetchSubtitlesMessage,
  SidePanelBridgeLiveActionMessage,
  SidePanelBridgeLiveActionResponse,
  SidePanelBridgePlayerCommandMessage,
  SidePanelBridgePlayerCommandResponse,
  SidePanelBridgeResolveAudioSourceMessage,
  SidePanelBridgeSubtitlesResult,
  SidePanelBridgeSyncPlayerSubtitlesMessage,
  SidePanelLiveStatusSnapshot,
  SidePanelLoopRange,
  SidePanelPlaybackState,
  SidePanelResolvedAudioSource,
  SidePanelTabBridgeEvent,
  SidePanelHelloMessage,
  SidePanelTabVideoContext,
  SidePanelVideoPageItem
} from "../../shared/side-panel-protocol.js";
import { kickSubtitleFetch } from "../../subtitle/kick-subtitle-fetch.js";
import { readSitePageMetadata } from "../../subtitle/site-page-metadata.js";
import { slot } from "../../subtitle/slot.js";
import { isYoutubeBroadcastRestricted } from "../../youtube/broadcast-phase.js";
import { notifyReaderPresenter } from "../event-bus.js";
import { bindSidePanelMicrophone } from "./dictation-bridge.js";
import { bindBiliSidePanelLayout } from "../../bilibili/side-panel-layout.js";

const PLAYBACK_UPDATE_THROTTLE_MS = 200;
const LOOP_END_EPSILON_SEC = 0.05;
const MAX_PRE_CANCELLED_ASR_REQUESTS = 64;

let activeLoopRange: SidePanelLoopRange | null = null;
let loopBoundVideo: HTMLVideoElement | null = null;
let loopScope: DisposableContext | null = null;

let bridgeOpenScope: DisposableContext | null = null;
let observedVideo: HTMLVideoElement | null = null;
let observedVideoScope: DisposableContext | null = null;
let unsubscribeLiveStatus: (() => void) | null = null;
let activeScreenshotCancel: (() => void) | null = null;
const activeBridgeAsrRequests = new Map<string, AbortController>();
const preCancelledAsrRequestIds = new Set<string>();
let anonBridgeAsrSeq = 0;
let lastPlaybackPushAt = 0;
let pendingPlaybackTimer = 0;
let lastPushedClipIdentity = "";

function finiteNonNegative(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

function resolveActiveSite(): SiteId {
  return clipState.site === "youtube" || detectActiveSite() === "youtube" ? "youtube" : "bilibili";
}

function getActiveVideoElement(): HTMLVideoElement | null {
  const fromReader = state.reader.readingVideoEl;
  if (fromReader?.isConnected) {
    return fromReader;
  }
  const fromSite = getSiteRuntimeVideoElement();
  if (fromSite?.isConnected) {
    return fromSite;
  }
  return typeof document !== "undefined" ? document.querySelector<HTMLVideoElement>("video") : null;
}

function cloneLoopRange(range: SidePanelLoopRange | null): SidePanelLoopRange | null {
  return range ? { start: range.start, end: range.end } : null;
}

export function readSidePanelPlaybackState(
  video: HTMLVideoElement | null = getActiveVideoElement()
): SidePanelPlaybackState {
  const videoDuration = finiteNonNegative(video?.duration, 0);
  const clipDuration = finiteNonNegative(clipState.videoDuration, 0);
  const rate = Number(video?.playbackRate);
  return {
    currentTime: finiteNonNegative(video?.currentTime, 0),
    duration: videoDuration > 0 ? videoDuration : clipDuration,
    paused: video ? Boolean(video.paused) : true,
    playbackRate: Number.isFinite(rate) && rate > 0 ? rate : 1,
    loopRange: cloneLoopRange(activeLoopRange)
  };
}

function readBiliInitialPages(): SidePanelVideoPageItem[] | undefined {
  if (typeof window === "undefined") {
    return undefined;
  }
  try {
    const initialState: unknown = window.__INITIAL_STATE__;
    if (!initialState || typeof initialState !== "object" || Array.isArray(initialState)) {
      return undefined;
    }
    const videoData: unknown = Reflect.get(initialState, "videoData");
    if (!videoData || typeof videoData !== "object" || Array.isArray(videoData)) {
      return undefined;
    }
    const rawPages: unknown = Reflect.get(videoData, "pages");
    if (!Array.isArray(rawPages) || rawPages.length === 0) {
      return undefined;
    }
    const items: SidePanelVideoPageItem[] = [];
    for (let i = 0; i < rawPages.length; i += 1) {
      const entry: unknown = rawPages[i];
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        continue;
      }
      const pageNum = Number(Reflect.get(entry, "page")) || i + 1;
      const cid = String(Reflect.get(entry, "cid") ?? "").trim();
      const part = String(Reflect.get(entry, "part") ?? "").trim();
      const duration = finiteNonNegative(Reflect.get(entry, "duration"), 0);
      const rawBvid: unknown = Reflect.get(entry, "bvid");
      items.push({
        page: pageNum,
        cid,
        part,
        ...(duration > 0 ? { duration } : {}),
        ...(typeof rawBvid === "string" && rawBvid.trim() ? { bvid: rawBvid.trim() } : {})
      });
    }
    return items.length > 0 ? items : undefined;
  } catch {
    return undefined;
  }
}

export function collectSidePanelTabContext(): SidePanelTabVideoContext {
  const url = typeof location !== "undefined" ? location.href : clipState.currentUrl;
  const site = resolveActiveSite();
  const metadata = typeof document !== "undefined" ? readSitePageMetadata(site, document) : null;
  const video = getActiveVideoElement();
  const playback = readSidePanelPlaybackState(video);
  const clipKey = clipState.currentClipSignature || computeCurrentClipSignature(url);
  const title =
    clipState.title ||
    metadata?.title ||
    (typeof document !== "undefined" ? document.title : "");
  const author = clipState.author || metadata?.author || "";

  if (site === "youtube") {
    const youtubeVideoId = extractYoutubeVideoId(url) || clipState.bvid || "";
    const restricted = isYoutubeBroadcastRestricted(clipState.youtubeBroadcastPhase);
    return {
      url,
      site: "youtube",
      clipKey,
      title,
      ...(author ? { author } : {}),
      ...(clipState.description ? { description: clipState.description } : {}),
      ...(clipState.uploadDate ? { uploadDate: clipState.uploadDate } : {}),
      duration: playback.duration,
      ...(youtubeVideoId ? { bvid: youtubeVideoId, youtubeVideoId } : {}),
      ...(clipState.cid ? { cid: clipState.cid } : {}),
      ...(restricted ? { youtubePlaybackRestricted: true } : {}),
      playback,
      subtitleFetchState: clipState.subtitleFetchState,
      subtitlesReady: clipState.subtitleFetchState === "ready" && clipState.subtitleBody.length > 0
    };
  }

  const pages = readBiliInitialPages();
  const bvid = clipState.bvid || extractBvid(url) || "";
  const aid = clipState.aid || extractAid(url) || "";
  const cid = clipState.cid || "";
  const pageIndex = clipState.pageIndex || extractPageIndex(url) || 1;
  const totalPages = clipState.pageCount || pages?.length || 1;

  return {
    url,
    site: "bilibili",
    clipKey,
    title,
    ...(author ? { author } : {}),
    ...(clipState.description ? { description: clipState.description } : {}),
    ...(clipState.uploadDate ? { uploadDate: clipState.uploadDate } : {}),
    duration: playback.duration,
    ...(bvid ? { bvid } : {}),
    ...(aid ? { aid } : {}),
    ...(cid ? { cid } : {}),
    ...(clipState.contentKind !== "ugc" ? { contentKind: clipState.contentKind } : {}),
    ...(clipState.epId ? { epId: clipState.epId } : {}),
    ...(clipState.seasonId ? { seasonId: clipState.seasonId } : {}),
    pageIndex,
    totalPages,
    ...(pages ? { pages } : {}),
    playback,
    subtitleFetchState: clipState.subtitleFetchState,
    subtitlesReady: clipState.subtitleFetchState === "ready" && clipState.subtitleBody.length > 0
  };
}

function buildSubtitlesSnapshot(): SidePanelBridgeSubtitlesResult {
  const partial = clipState.asrPartial;
  return {
    ...(partial ? { asrPartial: {
      message: partial.message,
      failedChunks: partial.failedChunks,
      ...(partial.retryId ? { retryId: partial.retryId } : {})
    } } : {}),
    context: collectSidePanelTabContext(),
    subtitleFetchState: clipState.subtitleFetchState,
    subtitles: [...clipState.subtitles],
    selectedSubtitleId: clipState.selectedSubtitleId,
    selectedSubtitleUrl: clipState.selectedSubtitleUrl,
    selectedSubtitleLang: clipState.selectedSubtitleLang,
    subtitleTrackIsManual: clipState.subtitleTrackIsManual,
    subtitleBody: [...clipState.subtitleBody],
    rawSubtitleBody: [...clipState.rawSubtitleBody],
    aiSubtitleBody: [...clipState.aiSubtitleBody],
    secondarySubtitle: {
      id: clipState.secondarySubtitle.id,
      url: clipState.secondarySubtitle.url,
      body: [...clipState.secondarySubtitle.body],
      state: clipState.secondarySubtitle.state
    },
    chapters: [...clipState.chapters],
    ...(clipState.noSubtitleReason ? { noSubtitleReason: clipState.noSubtitleReason } : {}),
    ...(clipState.noSubtitleDetail ? { noSubtitleDetail: clipState.noSubtitleDetail } : {})
  };
}

function rememberPreCancelledAsrRequest(requestId: string): void {
  if (preCancelledAsrRequestIds.has(requestId)) {
    return;
  }
  if (preCancelledAsrRequestIds.size >= MAX_PRE_CANCELLED_ASR_REQUESTS) {
    const oldest = preCancelledAsrRequestIds.values().next().value;
    if (oldest !== undefined) {
      preCancelledAsrRequestIds.delete(oldest);
    }
  }
  preCancelledAsrRequestIds.add(requestId);
}

export function cancelBridgeAsrRequest(requestId: string): boolean {
  const normalizedId = String(requestId || "").trim();
  if (!normalizedId) {
    return false;
  }
  const controller = activeBridgeAsrRequests.get(normalizedId);
  if (!controller) {
    rememberPreCancelledAsrRequest(normalizedId);
    return false;
  }
  activeBridgeAsrRequests.delete(normalizedId);
  controller.abort();
  return true;
}

export function cancelAllActiveSidePanelAsrRequests(): number {
  let cancelledCount = 0;
  for (const [key, controller] of [...activeBridgeAsrRequests.entries()]) {
    activeBridgeAsrRequests.delete(key);
    if (!controller.signal.aborted) {
      controller.abort();
      cancelledCount += 1;
    }
  }
  return cancelledCount;
}

export function handleSidePanelBridgeCancelAsr(
  message: SidePanelBridgeCancelAsrMessage
): SidePanelBridgeCancelAsrResponse {
  return { ok: true, cancelled: cancelBridgeAsrRequest(message.requestId) };
}

export async function handleSidePanelBridgeFetchSubtitles(
  message: SidePanelBridgeFetchSubtitlesMessage
): Promise<{ ok: true; result: SidePanelBridgeSubtitlesResult }> {
  const forceRefresh = message.forceRefresh === true;
  const manualAsr = message.manualAsr === true;
  const onDemandAsr = message.onDemandAsr === true;
  const requestId = typeof message.requestId === "string" ? message.requestId.trim() : "";

  if (
    !forceRefresh &&
    message.retryAsrId === undefined &&
    message.resumeAsrId === undefined &&
    !manualAsr &&
    !onDemandAsr &&
    clipState.subtitleFetchState === "ready" &&
    clipState.subtitleBody.length > 0
  ) {
    return { ok: true, result: buildSubtitlesSnapshot() };
  }

  if (requestId && preCancelledAsrRequestIds.delete(requestId)) {
    return { ok: true, result: buildSubtitlesSnapshot() };
  }

  const clipSignal = getCurrentClipScope().signal;
  const requestAbortController = new AbortController();
  const onClipAbort = (): void => {
    requestAbortController.abort();
  };
  if (clipSignal.aborted) {
    requestAbortController.abort();
  } else {
    clipSignal.addEventListener("abort", onClipAbort, { once: true });
  }

  const tracksAsrRequest = manualAsr || onDemandAsr || message.retryAsrId !== undefined || message.resumeAsrId !== undefined;
  const trackingKey =
    tracksAsrRequest || requestId ? requestId || `__anon_asr_${++anonBridgeAsrSeq}` : "";
  if (trackingKey) {
    activeBridgeAsrRequests.set(trackingKey, requestAbortController);
  }

  try {
    if (requestAbortController.signal.aborted) {
      return { ok: true, result: buildSubtitlesSnapshot() };
    }
    if (message.retryAsrId !== undefined || message.resumeAsrId !== undefined) {
      try {
        await loadAsrSubtitle({
          ...(message.resumeAsrId !== undefined ? { resumeId: message.resumeAsrId } : {}),
          ...(message.retryAsrId !== undefined ? { retryId: message.retryAsrId } : {}),
          signal: requestAbortController.signal
        });
        return { ok: true, result: buildSubtitlesSnapshot() };
      } catch (error) {
        return { ok: true, result: { ...buildSubtitlesSnapshot(), retryAsrError: getErrorMessage(error) } };
      }
    }
    await kickSubtitleFetch(
      async (chain) => {
        if (requestAbortController.signal.aborted) {
          return;
        }
        if (onDemandAsr && !manualAsr) {
          const needsMetadata =
            forceRefresh ||
            !clipState.bvid ||
            !clipState.cid ||
            clipState.subtitleFetchState === "idle";
          if (needsMetadata) {
            await chain.refreshClip({
              ...(forceRefresh ? { forceRefresh: true } : {}),
              signal: requestAbortController.signal
            });
          }
          if (requestAbortController.signal.aborted) {
            return;
          }
          if (clipState.subtitleBody.length === 0) {
            await runOnDemandAsr({ signal: requestAbortController.signal });
          }
          return;
        }
        await chain.refreshClip({
          ...(forceRefresh ? { forceRefresh: true } : {}),
          ...(manualAsr ? { manualAsr: true } : {}),
          ...(tracksAsrRequest ? { signal: requestAbortController.signal } : {})
        });
      },
      {
        awaitVideoMetadata: true,
        signal: requestAbortController.signal
      }
    );
    return { ok: true, result: buildSubtitlesSnapshot() };
  } finally {
    clipSignal.removeEventListener("abort", onClipAbort);
    if (trackingKey && activeBridgeAsrRequests.get(trackingKey) === requestAbortController) {
      activeBridgeAsrRequests.delete(trackingKey);
    }
  }
}

export async function handleSidePanelBridgeFetchComments(
  message: SidePanelBridgeFetchCommentsMessage
): Promise<{ ok: true; result: SidePanelBridgeCommentsResult }> {
  const limit = Math.max(1, Math.min(50, Math.floor(Number(message.limit) || 20)));
  const site = resolveActiveSite();

  if (clipState.hotComments.length > 0) {
    const comments: HotComment[] = clipState.hotComments.slice(0, limit);
    const status = normalizeHotCommentsStatus(
      clipState.hotCommentsStatus,
      comments,
      clipState.hotCommentsNotice
    );
    return {
      ok: true,
      result: {
        site,
        comments,
        status,
        ...(clipState.hotCommentsNotice ? { notice: clipState.hotCommentsNotice } : {})
      }
    };
  }

  if (site === "youtube") {
    const videoId = extractYoutubeVideoId(location.href) || clipState.bvid || "";
    if (!videoId) {
      return {
        ok: true,
        result: { site: "youtube", comments: [], status: "fetch_failed", notice: "无法识别 YouTube 视频 ID" }
      };
    }
    const ytGateway = await import("../../youtube/gateway.js");
    const outcome = await ytGateway.fetchYoutubeHotCommentsResult(limit, { videoId });
    const status = normalizeHotCommentsStatus(outcome.status, outcome.comments, outcome.error);
    return {
      ok: true,
      result: {
        site: "youtube",
        comments: outcome.comments,
        status,
        ...(outcome.error ? { notice: outcome.error } : {})
      }
    };
  }

  const outcome = await fetchHotCommentsResult(limit, {
    includeHighLikedReplies: true,
    ...(clipState.authorMid ? { authorMid: clipState.authorMid } : {})
  });
  const status = normalizeHotCommentsStatus(outcome.status, outcome.comments, outcome.error);
  return {
    ok: true,
    result: {
      site: "bilibili",
      comments: outcome.comments,
      status,
      ...(outcome.error ? { notice: outcome.error } : {})
    }
  };
}

function unbindLoopListener(): void {
  if (loopScope) {
    loopScope.dispose();
    loopScope = null;
  }
  loopBoundVideo = null;
}

function clearLoopRangeState(): void {
  activeLoopRange = null;
  unbindLoopListener();
}

function handleLoopTimeUpdate(video: HTMLVideoElement): void {
  if (!activeLoopRange) {
    return;
  }
  if (video.currentTime >= activeLoopRange.end - LOOP_END_EPSILON_SEC) {
    video.currentTime = activeLoopRange.start;
  }
}

function bindLoopListener(video: HTMLVideoElement): void {
  if (loopBoundVideo === video && loopScope && !loopScope.isDisposed()) {
    return;
  }
  unbindLoopListener();
  const scope = createDisposableContext();
  scope.addListener(video, "timeupdate", () => handleLoopTimeUpdate(video));
  loopScope = scope;
  loopBoundVideo = video;
}

const pageReaders = new Map<chrome.runtime.Port, number>();

export function connectPageReader(port: chrome.runtime.Port, hello: SidePanelHelloMessage, signal: AbortSignal): void {
  pageReaders.set(port, hello.tabId);
  signal.addEventListener("abort", () => {
    pageReaders.delete(port);
    syncSidePanelTabBridgeOpenState(isSidePanelOpenForTab());
  }, { once: true });
  syncSidePanelTabBridgeOpenState(isSidePanelOpenForTab());
  if (hello.reconnect) safePostMessage(port, { type: "side-panel-reconnected", tabId: hello.tabId });
}

function sendTabEvent(event: SidePanelTabBridgeEvent): void {
  for (const [port, tabId] of pageReaders) {
    safePostMessage(port, { type: "side-panel-tab-event", tabId, event });
  }
  if (!isSidePanelOpenForTab()) {
    return;
  }
  void sendRuntimeMessage({
    type: "side-panel-tab-event",
    event
  })
    .then((resp) => {
      if (resp?.ok && resp.delivered === false && isSidePanelOpenForTab()) {
        scheduleSidePanelStateReconcile();
      }
    })
    .catch(() => {});
}

function clearPendingPlaybackTimer(): void {
  if (pendingPlaybackTimer) {
    window.clearTimeout(pendingPlaybackTimer);
    pendingPlaybackTimer = 0;
  }
}

function pushPlaybackUpdate(immediate: boolean): void {
  if (!bridgeOpenScope || bridgeOpenScope.isDisposed()) {
    clearPendingPlaybackTimer();
    return;
  }
  const now = Date.now();
  const elapsed = now - lastPlaybackPushAt;
  if (immediate || elapsed >= PLAYBACK_UPDATE_THROTTLE_MS) {
    clearPendingPlaybackTimer();
    lastPlaybackPushAt = now;
    sendTabEvent({
      kind: "playback-update",
      playback: readSidePanelPlaybackState()
    });
    return;
  }
  if (!pendingPlaybackTimer) {
    pendingPlaybackTimer = window.setTimeout(() => {
      pendingPlaybackTimer = 0;
      if (!bridgeOpenScope || bridgeOpenScope.isDisposed()) {
        return;
      }
      lastPlaybackPushAt = Date.now();
      sendTabEvent({
        kind: "playback-update",
        playback: readSidePanelPlaybackState()
      });
    }, PLAYBACK_UPDATE_THROTTLE_MS - elapsed);
  }
}

function unbindObservedVideo(): void {
  if (observedVideoScope) {
    observedVideoScope.dispose();
    observedVideoScope = null;
  }
  observedVideo = null;
}

function bindObservedVideo(): void {
  if (!bridgeOpenScope || bridgeOpenScope.isDisposed()) {
    unbindObservedVideo();
    return;
  }
  const video = getActiveVideoElement();
  if (!video) {
    unbindObservedVideo();
    return;
  }
  if (observedVideo === video && observedVideoScope && !observedVideoScope.isDisposed()) {
    return;
  }
  unbindObservedVideo();
  const scope = createDisposableContext();
  scope.addListener(video, "timeupdate", () => pushPlaybackUpdate(false));
  scope.addListener(video, "play", () => pushPlaybackUpdate(true));
  scope.addListener(video, "pause", () => pushPlaybackUpdate(true));
  scope.addListener(video, "ratechange", () => pushPlaybackUpdate(true));
  scope.addListener(video, "durationchange", () => pushPlaybackUpdate(true));
  scope.addListener(video, "seeked", () => pushPlaybackUpdate(true));
  scope.addListener(video, "ended", () => pushPlaybackUpdate(true));
  observedVideo = video;
  observedVideoScope = scope;
}

function pushClipChangedIfNeeded(url: string, clipKey?: string): void {
  if (!bridgeOpenScope || bridgeOpenScope.isDisposed()) {
    return;
  }
  const resolvedUrl = String(url || location.href || "").trim();
  if (!resolvedUrl) {
    return;
  }
  const resolvedKey = String(clipKey || computeCurrentClipSignature(resolvedUrl) || "").trim();
  const identity = `${resolvedUrl}|${resolvedKey}`;
  if (identity === lastPushedClipIdentity) {
    return;
  }
  lastPushedClipIdentity = identity;
  cancelActiveSidePanelScreenshot();
  cancelAllActiveSidePanelAsrRequests();
  clearLoopRangeState();
  bindObservedVideo();
  sendTabEvent({
    kind: "clip-changed",
    url: resolvedUrl,
    ...(resolvedKey ? { clipKey: resolvedKey } : {})
  });
}

export function readSidePanelLiveStatusSnapshot(): SidePanelLiveStatusSnapshot {
  const controller = getLiveController();
  if (!controller) {
    return {
      state: "idle",
      reconnecting: false,
      muted: false,
      outputMuted: false,
      textToolRecords: []
    };
  }
  const error = controller.getLastError();
  const failureKind = controller.getLastFailureKind();
  return {
    state: controller.getState(),
    reconnecting: Boolean(controller.isReconnecting?.()),
    muted: Boolean(controller.isMuted()),
    outputMuted: Boolean(controller.isOutputMuted()),
    ...(error !== undefined ? { error } : {}),
    ...(failureKind !== undefined ? { failureKind } : {}),
    textToolRecords: (controller.getTextToolRecords?.() ?? []).map((record) => ({ ...record }))
  };
}

function pushLiveStatusUpdate(): void {
  if (!bridgeOpenScope || bridgeOpenScope.isDisposed()) {
    return;
  }
  sendTabEvent({
    kind: "live-status-changed",
    status: readSidePanelLiveStatusSnapshot()
  });
}

let layoutScope: DisposableContext | null = null;

export function syncSidePanelTabBridgeOpenState(open: boolean): void {
  if (!open) {
    layoutScope?.dispose();
    layoutScope = null;
  } else if (!layoutScope && resolveActiveSite() === "bilibili") {
    layoutScope = createDisposableContext();
    bindBiliSidePanelLayout(layoutScope);
  }
  if (!open && !pageReaders.size) {
    cancelActiveSidePanelScreenshot();
    cancelAllActiveSidePanelAsrRequests();
    preCancelledAsrRequestIds.clear();
    clearPendingPlaybackTimer();
    clearLoopRangeState();
    unbindObservedVideo();
    unsubscribeLiveStatus?.();
    unsubscribeLiveStatus = null;
    if (bridgeOpenScope) {
      bridgeOpenScope.dispose();
      bridgeOpenScope = null;
    }
    lastPushedClipIdentity = "";
    lastPlaybackPushAt = 0;
    return;
  }

  if (bridgeOpenScope && !bridgeOpenScope.isDisposed()) {
    bindObservedVideo();
    return;
  }

  const scope = createDisposableContext();
  bridgeOpenScope = scope;
  bindSidePanelMicrophone(scope.signal, () => pageReaders.size > 0);
  const initialUrl = typeof location !== "undefined" ? location.href : "";
  const initialKey = clipState.currentClipSignature || computeCurrentClipSignature(initialUrl);
  lastPushedClipIdentity = `${initialUrl}|${initialKey}`;

  contentEventBus.on(
    "clip:switch-start",
    (event) => {
      cancelActiveSidePanelScreenshot();
      cancelAllActiveSidePanelAsrRequests();
      pushClipChangedIfNeeded(event.url, event.signature);
    },
    { signal: scope.signal }
  );
  contentEventBus.on(
    "host:url-change",
    (event) => {
      pushClipChangedIfNeeded(event.url);
    },
    { signal: scope.signal }
  );
  contentEventBus.on(
    "clip:switch-settled",
    () => {
      bindObservedVideo();
      pushPlaybackUpdate(true);
    },
    { signal: scope.signal }
  );

  unsubscribeLiveStatus?.();
  unsubscribeLiveStatus = subscribeLiveSessionStatus(() => {
    pushLiveStatusUpdate();
  });

  bindObservedVideo();
  if (observedVideo) {
    pushPlaybackUpdate(true);
  }
  if (getLiveController()) {
    pushLiveStatusUpdate();
  }
}

export async function handleSidePanelBridgePlayerCommand(
  message: SidePanelBridgePlayerCommandMessage
): Promise<SidePanelBridgePlayerCommandResponse> {
  const payload = message.payload;
  const video = getActiveVideoElement();

  if (payload.command === "getPlaybackState") {
    return { ok: true, playback: readSidePanelPlaybackState(video) };
  }

  if (!video) {
    return { ok: false, error: "当前页面未找到视频播放器。" };
  }

  switch (payload.command) {
    case "seek": {
      const rawTime = Number(payload.time);
      if (!Number.isFinite(rawTime) || rawTime < 0) {
        return { ok: false, error: "无效的跳转时间。" };
      }
      const duration = finiteNonNegative(video.duration, 0);
      const targetTime = duration > 0 ? Math.min(rawTime, duration) : rawTime;
      video.currentTime = targetTime;
      if (payload.autoPlay === true) {
        await Promise.resolve(video.play?.()).catch(() => {});
      }
      break;
    }
    case "play": {
      await Promise.resolve(video.play?.()).catch(() => {});
      break;
    }
    case "pause": {
      video.pause?.();
      break;
    }
    case "togglePlay": {
      if (video.paused) {
        await Promise.resolve(video.play?.()).catch(() => {});
      } else {
        video.pause?.();
      }
      break;
    }
    case "setPlaybackRate": {
      const validated = validatePlaybackRateForSite(Number(payload.rate), resolveActiveSite());
      video.playbackRate = validated;
      break;
    }
    case "setLoopRange": {
      if (payload.range === null) {
        clearLoopRangeState();
      } else {
        const start = Number(payload.range.start);
        const end = Number(payload.range.end);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) {
          return { ok: false, error: "无效的单句循环区间。" };
        }
        activeLoopRange = { start, end };
        bindLoopListener(video);
      }
      break;
    }
    default: {
      const _exhaustive: never = payload;
      return { ok: false, error: `不支持的播放器命令：${String(_exhaustive)}` };
    }
  }

  const playback = readSidePanelPlaybackState(video);
  if (bridgeOpenScope && !bridgeOpenScope.isDisposed()) {
    bindObservedVideo();
    pushPlaybackUpdate(true);
  }
  return { ok: true, playback };
}

export function handleSidePanelBridgeSyncPlayerSubtitles(
  message: SidePanelBridgeSyncPlayerSubtitlesMessage
): { ok: true } {
  if (message.primary) {
    slot.install(
      {
        id: message.primary.id,
        url: message.primary.url,
        lang: message.primary.lang
      },
      message.primary.body,
      {
        rawBody: message.primary.body,
        aiBody: message.primary.body
      }
    );
    notifyReaderPresenter({ kind: "subtitle-ready" });
  }

  if (message.secondary === null) {
    slot.clearSecondary();
    notifyReaderPresenter({ kind: "secondary-subtitle-ready" });
  } else if (message.secondary) {
    slot.installSecondary(
      {
        id: message.secondary.id,
        url: message.secondary.url
      },
      message.secondary.body
    );
    notifyReaderPresenter({ kind: "secondary-subtitle-ready" });
  }

  return { ok: true };
}

export async function handleSidePanelBridgeResolveAudioSource(
  message: SidePanelBridgeResolveAudioSourceMessage
): Promise<{ ok: true; source: SidePanelResolvedAudioSource } | { ok: false; error: string }> {
  const site = resolveActiveSite();

  if (site === "youtube") {
    const videoId =
      String(message.bvid || "").trim() ||
      extractYoutubeVideoId(location.href) ||
      clipState.bvid ||
      "";
    if (!videoId) {
      return { ok: false, error: "无法识别 YouTube 视频 ID。" };
    }
    const ytAudio = await import("../../youtube/audio-source.js");
    const probed = await ytAudio.probeYoutubeAudioTrack(videoId);
    return {
      ok: true,
      source: {
        site: "youtube",
        status: "sabr-page-bound",
        videoId,
        audioTrackId: probed?.audioTrackId ?? "",
        itag: probed?.itag ?? 0,
        hasSniffedTemplate: Boolean(probed?.hasSniffedTemplate),
        isLive: Boolean(probed?.isLive),
        isAdPlaying: Boolean(probed?.isAdPlaying)
      }
    };
  }

  const cid = String(message.cid ?? clipState.cid ?? "").trim();
  const bvid = String(message.bvid ?? clipState.bvid ?? extractBvid(location.href) ?? "").trim();
  const aid = String(message.aid ?? clipState.aid ?? extractAid(location.href) ?? "").trim();
  const epId = String(message.epId ?? clipState.epId ?? "").trim();
  const contentKind: BiliContentKind = message.contentKind ?? clipState.contentKind;
  if (!cid) {
    return { ok: false, error: "当前视频缺少 cid，无法解析音轨。" };
  }

  const target: PlayurlTarget = {
    cid,
    contentKind,
    ...(bvid ? { bvid } : {}),
    ...(aid ? { aid } : {}),
    ...(epId ? { epId } : {}),
    ...(message.expectedDurationSec !== undefined
      ? { expectedDurationSec: message.expectedDurationSec }
      : clipState.videoDuration > 0
        ? { expectedDurationSec: clipState.videoDuration }
        : {}),
    ...(message.isPreviewHint !== undefined
      ? { isPreviewHint: message.isPreviewHint }
      : clipState.isPreview
        ? { isPreviewHint: true }
        : {})
  };

  const payload: unknown = await contentFetchJson(buildPlayurlUrlForTarget(target));
  const decision = evaluatePlayurlAccess(payload, target);
  if (decision.status === "restricted") {
    return {
      ok: true,
      source: {
        site: "bilibili",
        status: "restricted",
        reason: decision.reason,
        message: decision.message
      }
    };
  }
  return {
    ok: true,
    source: {
      site: "bilibili",
      status: "full",
      ...(decision.audioSource.url ? { url: decision.audioSource.url } : {}),
      backupUrls: [...decision.audioSource.backupUrls],
      audioUrls: [...decision.audioUrls]
    }
  };
}

export interface SidePanelBridgeScreenshotDeps {
  doc?: Document;
  win?: Window;
  getVideo?: () => HTMLVideoElement | null;
  ensureStyles?: () => Promise<void>;
  captureVisibleTab?: (options: { activateTab: boolean }) => Promise<CaptureVisibleTabResponse>;
  loadImage?: (dataUrl: string, doc: Document) => Promise<HTMLImageElement>;
  openOverlay?: (options: ScreenshotOverlayOptions) => Promise<ScreenshotOverlayResult>;
}

export function cancelActiveSidePanelScreenshot(): boolean {
  const cancel = activeScreenshotCancel;
  if (!cancel) {
    return false;
  }
  activeScreenshotCancel = null;
  cancel();
  return true;
}

export function handleSidePanelBridgeCancelScreenshot(): SidePanelBridgeCancelScreenshotResponse {
  return { ok: true, cancelled: cancelActiveSidePanelScreenshot() };
}

export async function handleSidePanelBridgeCaptureScreenshot(
  message: SidePanelBridgeCaptureScreenshotMessage,
  deps: SidePanelBridgeScreenshotDeps = {}
): Promise<SidePanelBridgeCaptureScreenshotResponse> {
  cancelActiveSidePanelScreenshot();

  const abortController = new AbortController();
  const cancelSession = () => {
    abortController.abort();
  };
  activeScreenshotCancel = cancelSession;
  const guardScope = createDisposableContext();
  contentEventBus.on("clip:switch-start", cancelSession, { signal: guardScope.signal });
  contentEventBus.on(
    "side-panel:state-changed",
    (event) => {
      if (!event.open) {
        cancelSession();
      }
    },
    { signal: guardScope.signal }
  );

  try {
    const outcome = await runPageScreenshotOverlayCapture({
      doc: deps.doc ?? document,
      win: deps.win ?? window,
      theme: message.theme === "dark" ? "dark" : "light",
      palette: message.palette === "editorial" ? "editorial" : "flyme",
      activateTab: false,
      signal: abortController.signal,
      getVideo: () => (deps.getVideo ?? getActiveVideoElement)(),
      ...(deps.ensureStyles !== undefined ? { ensureStyles: deps.ensureStyles } : {}),
      ...(deps.captureVisibleTab !== undefined ? { captureVisibleTab: deps.captureVisibleTab } : {}),
      ...(deps.loadImage !== undefined ? { loadImage: deps.loadImage } : {}),
      ...(deps.openOverlay !== undefined ? { openOverlay: deps.openOverlay } : {})
    });
    if (!outcome.ok) {
      return { ok: false, error: outcome.error };
    }
    if (outcome.result.kind === "cancel") {
      return { ok: true, result: outcome.result };
    }
    const payload = await screenshotOverlayConfirmToPayload(outcome.result);
    if (abortController.signal.aborted) {
      return { ok: true, result: { kind: "cancel", reason: "user" } };
    }
    return { ok: true, result: payload };
  } catch (error) {
    return { ok: false, error: formatScreenshotSessionError(error) };
  } finally {
    guardScope.dispose();
    if (activeScreenshotCancel === cancelSession) {
      activeScreenshotCancel = null;
    }
  }
}

export type SidePanelBridgeVideoFrameDeps = Pick<
  LocalClipVideoFrameCaptureDeps,
  "captureCurrent" | "captureHistorical"
>;

export async function handleSidePanelBridgeCaptureVideoFrames(
  message: SidePanelBridgeCaptureVideoFramesMessage,
  deps: SidePanelBridgeVideoFrameDeps = {}
): Promise<SidePanelBridgeCaptureVideoFramesResponse> {
  const site = message.site ?? resolveActiveSite();
  const url = typeof location !== "undefined" ? location.href : clipState.currentUrl;
  const bvid =
    String(message.bvid ?? "").trim() ||
    clipState.bvid ||
    (site === "youtube" ? extractYoutubeVideoId(url) : extractBvid(url)) ||
    "";
  const cid = String(message.cid ?? clipState.cid ?? "").trim();
  const contentKind: BiliContentKind = message.contentKind ?? clipState.contentKind;
  const aid = String(message.aid ?? clipState.aid ?? extractAid(url) ?? "").trim();
  const epId = String(message.epId ?? clipState.epId ?? "").trim();

  try {
    const captured = await captureLocalClipVideoFrames({
      target: {
        site,
        bvid,
        cid,
        ...(contentKind !== "ugc" ? { contentKind } : {}),
        ...(aid ? { aid } : {}),
        ...(epId ? { epId } : {})
      },
      ...(message.request !== undefined ? { request: message.request } : {}),
      signal: getCurrentClipScope().signal,
      deps: {
        getVideo: getActiveVideoElement,
        ...(deps.captureCurrent !== undefined ? { captureCurrent: deps.captureCurrent } : {}),
        ...(deps.captureHistorical !== undefined ? { captureHistorical: deps.captureHistorical } : {})
      }
    });
    return Array.isArray(captured)
      ? { ok: true, frames: captured }
      : { ok: true, frame: captured };
  } catch (error) {
    if (error instanceof UnsupportedHistoricalFrameCaptureError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

export async function handleSidePanelBridgeLiveAction(
  message: SidePanelBridgeLiveActionMessage
): Promise<SidePanelBridgeLiveActionResponse> {
  const payload = message.payload;
  switch (payload.action) {
    case "get-status":
      return { ok: true, status: readSidePanelLiveStatusSnapshot() };
    case "start":
      await startLiveCompanion();
      break;
    case "stop":
      await getLiveOverlayBinding().stop();
      break;
    case "retry":
      await retryLiveCompanion();
      break;
    case "restore-overlay":
      restoreLiveCompanionOverlay();
      break;
    case "refresh-target":
      await getLiveController()?.refreshTarget();
      break;
    case "toggle-mute":
      getLiveController()?.toggleMute();
      break;
    case "set-muted":
      getLiveController()?.setMuted(Boolean(payload.muted));
      break;
    case "toggle-output-mute":
      getLiveController()?.toggleOutputMute();
      break;
    case "set-output-muted":
      getLiveController()?.setOutputMuted(Boolean(payload.muted));
      break;
    case "interrupt":
      getLiveController()?.interrupt();
      break;
    case "retry-text-tool-record":
      getLiveController()?.retryTextToolRecord(payload.callId);
      break;
    case "dismiss-text-tool-record":
      getLiveController()?.dismissTextToolRecord(payload.callId);
      break;
    default: {
      const _exhaustive: never = payload;
      return { ok: false, error: `不支持的伴看动作：${String(_exhaustive)}` };
    }
  }

  const status = readSidePanelLiveStatusSnapshot();
  pushLiveStatusUpdate();
  return { ok: true, status };
}

type BridgeMessage<K extends SidePanelBridgeContentMessage["type"]> = Extract<ContentScriptMessage, { type: K }>;
type BridgeHandlers = {
  [K in SidePanelBridgeContentMessage["type"]]: (message: BridgeMessage<K>) =>
    ResponseOf<BridgeMessage<K>> | Promise<ResponseOf<BridgeMessage<K>>>;
};

export const sidePanelBridgeHandlers: BridgeHandlers = {
  "side-panel-bridge-get-context": () => ({ ok: true, context: collectSidePanelTabContext() }),
  "side-panel-bridge-fetch-subtitles": handleSidePanelBridgeFetchSubtitles,
  "side-panel-bridge-cancel-asr": handleSidePanelBridgeCancelAsr,
  "side-panel-bridge-fetch-comments": handleSidePanelBridgeFetchComments,
  "side-panel-bridge-player-command": handleSidePanelBridgePlayerCommand,
  "side-panel-bridge-sync-player-subtitles": handleSidePanelBridgeSyncPlayerSubtitles,
  "side-panel-bridge-resolve-audio-source": handleSidePanelBridgeResolveAudioSource,
  "side-panel-bridge-capture-screenshot": handleSidePanelBridgeCaptureScreenshot,
  "side-panel-bridge-cancel-screenshot": handleSidePanelBridgeCancelScreenshot,
  "side-panel-bridge-capture-video-frames": handleSidePanelBridgeCaptureVideoFrames,
  "side-panel-bridge-live-action": handleSidePanelBridgeLiveAction
};
