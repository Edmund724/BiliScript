import type { CapturedVideoFrame } from "@biliscript/core/ai/types";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import {
  normalizeHotCommentsStatus,
  type HotComment
} from "@biliscript/core/shared/video-dto";
import { validatePlaybackRateForSite } from "@biliscript/core/shared/video-player-control";
import { createDisposableContext, type DisposableContext } from "@biliscript/core/shared/typed-event-bus";
import { clipState, state } from "@biliscript/reader/core/state";
import {
  detectActiveSite,
  extractYoutubeVideoId,
  getSiteCapabilities,
  type BiliContentKind,
  type SiteId
} from "@biliscript/reader/shared/site";
import {
  buildPlayurlUrlForTarget,
  evaluatePlayurlAccess,
  type PlayurlTarget
} from "../asr/audio-source.js";
import { contentFetchJson } from "../bilibili/content-transport.js";
import { fetchHotCommentsResult } from "../bilibili/gateway.js";
import {
  computeCurrentClipSignature,
  extractAid,
  extractBvid,
  extractPageIndex
} from "../bilibili/video-id-shared.js";
import {
  captureHistoricalVideoFrame,
  type HistoricalFrameRequestSpec,
  type HistoricalVideoFrameInput,
  type HistoricalVideoFrameOptions,
  type HistoricalVideoFrameSnapshot
} from "../chat/historical-video-frame.js";
import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import {
  getLiveController,
  getLiveOverlayBinding,
  restoreLiveCompanionOverlay,
  retryLiveCompanion,
  startLiveCompanion,
  subscribeLiveSessionStatus
} from "../live/live-companion-session.js";
import {
  capturePageVideoFrame,
  type PageVideoFrameSnapshot
} from "../live/page-video-frame-capture.js";
import { openScreenshotOverlay } from "../screenshot/overlay.js";
import type {
  ScreenshotOverlayHandle,
  ScreenshotOverlayOptions,
  ScreenshotOverlayResult
} from "../screenshot/types.js";
import { contentEventBus, getCurrentClipScope } from "../shared/content-event-bus.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import type { CaptureVisibleTabResponse } from "../shared/messaging-protocol.js";
import { isSidePanelOpenForTab } from "../shared/side-panel-page-state.js";
import type {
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
  SidePanelBridgeSetAutoAsrSuppressedMessage,
  SidePanelBridgeSetAutoAsrSuppressedResponse,
  SidePanelBridgeSubtitlesResult,
  SidePanelBridgeSyncPlayerSubtitlesMessage,
  SidePanelLiveStatusSnapshot,
  SidePanelLoopRange,
  SidePanelPlaybackState,
  SidePanelResolvedAudioSource,
  SidePanelTabBridgeEvent,
  SidePanelTabVideoContext,
  SidePanelVideoPageItem
} from "../shared/side-panel-protocol.js";
import { ensureScreenshotOverlayStyles } from "../shared/style-injector.js";
import { kickSubtitleFetch } from "../subtitle/kick-subtitle-fetch.js";
import { readSitePageMetadata } from "../subtitle/site-page-metadata.js";
import { slot } from "../subtitle/slot.js";
import { isYoutubeBroadcastRestricted } from "../youtube/broadcast-phase.js";
import { advanceToNextVideo, canAdvanceToNextVideo } from "./player-next-video.js";
import { notifyReaderPresenter, setAutoAsrOnOpenSuppressed } from "./reader-bus.js";

const PLAYBACK_UPDATE_THROTTLE_MS = 200;
const LOOP_END_EPSILON_SEC = 0.05;

let activeLoopRange: SidePanelLoopRange | null = null;
let loopBoundVideo: HTMLVideoElement | null = null;
let loopScope: DisposableContext | null = null;

let bridgeOpenScope: DisposableContext | null = null;
let observedVideo: HTMLVideoElement | null = null;
let observedVideoScope: DisposableContext | null = null;
let unsubscribeLiveStatus: (() => void) | null = null;
let activeScreenshotCancel: (() => void) | null = null;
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
  return {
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

export async function handleSidePanelBridgeFetchSubtitles(
  message: SidePanelBridgeFetchSubtitlesMessage
): Promise<{ ok: true; result: SidePanelBridgeSubtitlesResult }> {
  const forceRefresh = message.forceRefresh === true;
  const manualAsr = message.manualAsr === true;
  const onDemandAsr = message.onDemandAsr === true;
  if (
    !forceRefresh &&
    !manualAsr &&
    !onDemandAsr &&
    clipState.subtitleFetchState === "ready" &&
    clipState.subtitleBody.length > 0
  ) {
    return { ok: true, result: buildSubtitlesSnapshot() };
  }
  await kickSubtitleFetch(
    async (chain) => {
      if (onDemandAsr && !manualAsr) {
        const needsMetadata =
          forceRefresh ||
          !clipState.bvid ||
          !clipState.cid ||
          clipState.subtitleFetchState === "idle";
        if (needsMetadata) {
          await chain.refreshClip({ ...(forceRefresh ? { forceRefresh: true } : {}) });
        }
        if (clipState.subtitleBody.length === 0) {
          await chain.runOnDemandAsr?.({ signal: getCurrentClipScope().signal });
        }
        return;
      }
      await chain.refreshClip({
        ...(forceRefresh ? { forceRefresh: true } : {}),
        ...(manualAsr ? { manualAsr: true } : {})
      });
    },
    {
      awaitVideoMetadata: true,
      signal: getCurrentClipScope().signal
    }
  );
  return { ok: true, result: buildSubtitlesSnapshot() };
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
    const ytGateway = await import("../youtube/gateway.js");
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

function sendTabEvent(event: SidePanelTabBridgeEvent): void {
  if (!isSidePanelOpenForTab()) {
    return;
  }
  void sendRuntimeMessage({
    type: "side-panel-tab-event",
    event
  }).catch(() => {});
}

function clearPendingPlaybackTimer(): void {
  if (pendingPlaybackTimer) {
    window.clearTimeout(pendingPlaybackTimer);
    pendingPlaybackTimer = 0;
  }
}

function pushPlaybackUpdate(immediate: boolean): void {
  if (!bridgeOpenScope || bridgeOpenScope.isDisposed() || !isSidePanelOpenForTab()) {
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
      if (!bridgeOpenScope || bridgeOpenScope.isDisposed() || !isSidePanelOpenForTab()) {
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
  if (!bridgeOpenScope || bridgeOpenScope.isDisposed() || !isSidePanelOpenForTab()) {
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
  if (!bridgeOpenScope || bridgeOpenScope.isDisposed() || !isSidePanelOpenForTab()) {
    return;
  }
  sendTabEvent({
    kind: "live-status-changed",
    status: readSidePanelLiveStatusSnapshot()
  });
}

export function syncSidePanelTabBridgeOpenState(open: boolean): void {
  if (!open) {
    setAutoAsrOnOpenSuppressed(false);
    cancelActiveSidePanelScreenshot();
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
  const initialUrl = typeof location !== "undefined" ? location.href : "";
  const initialKey = clipState.currentClipSignature || computeCurrentClipSignature(initialUrl);
  lastPushedClipIdentity = `${initialUrl}|${initialKey}`;

  contentEventBus.on(
    "clip:switch-start",
    (event) => {
      cancelActiveSidePanelScreenshot();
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
  if (payload.command === "canAdvanceToNextVideo") {
    const doc = typeof document !== "undefined" ? document : null;
    return {
      ok: true,
      playback: readSidePanelPlaybackState(video),
      canAdvance: canAdvanceToNextVideo(doc, resolveActiveSite())
    };
  }
  if (payload.command === "advanceToNextVideo") {
    const doc = typeof document !== "undefined" ? document : null;
    const advanceResult = advanceToNextVideo(doc, resolveActiveSite());
    return {
      ok: true,
      playback: readSidePanelPlaybackState(video),
      advanceResult
    };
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

export function handleSidePanelBridgeSetAutoAsrSuppressed(
  message: SidePanelBridgeSetAutoAsrSuppressedMessage
): SidePanelBridgeSetAutoAsrSuppressedResponse {
  const suppressed = Boolean(message.suppressed);
  setAutoAsrOnOpenSuppressed(suppressed);
  return { ok: true, suppressed };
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
    const ytAudio = await import("../youtube/audio-source.js");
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

function defaultLoadScreenshotImage(dataUrl: string, doc: Document): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = doc.createElement("img");
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("截图画面加载失败，请重试"));
    img.src = dataUrl;
  });
}

async function defaultCaptureVisibleTabForSidePanel(options: {
  activateTab: boolean;
}): Promise<CaptureVisibleTabResponse> {
  const response = await sendRuntimeMessage({
    type: "capture-visible-tab",
    activateTab: options.activateTab
  });
  if (!response) {
    return { ok: false, error: "截图请求未收到响应，请重试" };
  }
  return response;
}

async function blobToDataUrl(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const mime = String(blob.type || "image/png").trim() || "image/png";
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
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

  const targetDoc = deps.doc ?? document;
  const targetWin = deps.win ?? window;
  const video = (deps.getVideo ?? getActiveVideoElement)();
  const ensureStylesFn = deps.ensureStyles ?? ensureScreenshotOverlayStyles;
  const captureVisibleTabFn = deps.captureVisibleTab ?? defaultCaptureVisibleTabForSidePanel;
  const loadImageFn = deps.loadImage ?? defaultLoadScreenshotImage;
  const openOverlayFn = deps.openOverlay ?? openScreenshotOverlay;
  const wasPlaying = Boolean(video && !video.paused);

  let cancelled = false;
  let overlayHandle: ScreenshotOverlayHandle | null = null;
  const cancelSession = () => {
    if (cancelled) {
      return;
    }
    cancelled = true;
    overlayHandle?.cancel("user");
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

  if (wasPlaying && video) {
    try {
      video.pause();
    } catch {
    }
  }

  try {
    await ensureStylesFn();
    if (cancelled) {
      return { ok: true, result: { kind: "cancel", reason: "user" } };
    }

    const captureResp = await captureVisibleTabFn({ activateTab: false });
    if (cancelled) {
      return { ok: true, result: { kind: "cancel", reason: "user" } };
    }
    if (!captureResp.ok) {
      return { ok: false, error: captureResp.error || "截图失败，请稍后重试" };
    }

    const image = await loadImageFn(captureResp.dataUrl, targetDoc);
    if (cancelled) {
      return { ok: true, result: { kind: "cancel", reason: "user" } };
    }

    const overlayResult = await openOverlayFn({
      doc: targetDoc,
      win: targetWin,
      image,
      theme: message.theme === "dark" ? "dark" : "light",
      palette: message.palette === "editorial" ? "editorial" : "flyme",
      onMount: (handle) => {
        overlayHandle = handle;
        if (cancelled) {
          handle.cancel("user");
        }
      }
    });
    if (cancelled) {
      return { ok: true, result: { kind: "cancel", reason: "user" } };
    }

    if (overlayResult.kind === "cancel") {
      return { ok: true, result: overlayResult };
    }

    const mimeType = String(overlayResult.blob.type || "image/png").trim() || "image/png";
    const dataUrl = await blobToDataUrl(overlayResult.blob);
    const width = Math.max(1, Math.round(overlayResult.width ?? overlayResult.rect.width));
    const height = Math.max(1, Math.round(overlayResult.height ?? overlayResult.rect.height));
    return {
      ok: true,
      result: {
        kind: "confirm",
        dataUrl,
        mimeType,
        width,
        height
      }
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error ?? "");
    return { ok: false, error: detail.trim() || "截图失败，请稍后重试" };
  } finally {
    guardScope.dispose();
    overlayHandle = null;
    if (activeScreenshotCancel === cancelSession) {
      activeScreenshotCancel = null;
    }
    if (wasPlaying && video) {
      try {
        await Promise.resolve(video.play?.()).catch(() => {});
      } catch {
      }
    }
  }
}

export interface SidePanelBridgeVideoFrameDeps {
  captureCurrent?: typeof capturePageVideoFrame;
  captureHistorical?: (
    input: HistoricalVideoFrameInput,
    options?: HistoricalVideoFrameOptions
  ) => Promise<HistoricalVideoFrameSnapshot[]>;
}

function toCapturedVideoFrame(
  frame: PageVideoFrameSnapshot | HistoricalVideoFrameSnapshot
): CapturedVideoFrame {
  return {
    image: { mime: "image/jpeg", data: bytesToBase64(frame.jpegBytes) },
    currentTime: frame.currentTime,
    ...("targetTime" in frame && frame.targetTime !== undefined ? { targetTime: frame.targetTime } : {}),
    ...("anchorTime" in frame && frame.anchorTime !== undefined ? { anchorTime: frame.anchorTime } : {}),
    detail: frame.detail,
    sourceResolution: frame.sourceResolution,
    outputResolution: frame.outputResolution,
    ...(frame.qualityWarning !== undefined ? { qualityWarning: frame.qualityWarning } : {})
  };
}

export async function handleSidePanelBridgeCaptureVideoFrames(
  message: SidePanelBridgeCaptureVideoFramesMessage,
  deps: SidePanelBridgeVideoFrameDeps = {}
): Promise<SidePanelBridgeCaptureVideoFramesResponse> {
  const request = message.request;
  if (request === undefined || (typeof request === "object" && !("times" in request))) {
    const detail = typeof request === "object" ? request.detail : undefined;
    const captureCurrentFn = deps.captureCurrent ?? capturePageVideoFrame;
    const frame = await captureCurrentFn({
      getVideo: getActiveVideoElement,
      ...(detail !== undefined ? { detail } : {})
    });
    return {
      ok: true,
      frame: toCapturedVideoFrame(frame)
    };
  }

  const site = message.site ?? resolveActiveSite();
  if (!getSiteCapabilities(site).supportsHistoricalFrameCapture) {
    return { ok: false, error: `当前站点不支持历史时间点截帧: ${site}` };
  }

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
  const spec: HistoricalFrameRequestSpec =
    typeof request === "number" ? { times: [request], spanSeconds: 0 } : request;
  const captureHistoricalFn = deps.captureHistorical ?? captureHistoricalVideoFrame;
  const frames = await captureHistoricalFn(
    {
      site,
      bvid,
      cid,
      ...(contentKind !== "ugc" ? { contentKind } : {}),
      ...(aid ? { aid } : {}),
      ...(epId ? { epId } : {}),
      times: spec.times,
      ...(spec.spanSeconds !== undefined ? { spanSeconds: spec.spanSeconds } : {}),
      ...(spec.maxFrames !== undefined ? { maxFrames: spec.maxFrames } : {}),
      ...(spec.detail !== undefined ? { detail: spec.detail } : {})
    },
    { signal: getCurrentClipScope().signal }
  );
  return {
    ok: true,
    frames: frames.map(toCapturedVideoFrame)
  };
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
