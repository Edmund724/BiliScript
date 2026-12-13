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
import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import { contentEventBus, getCurrentClipScope } from "../shared/content-event-bus.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { isSidePanelOpenForTab } from "../shared/side-panel-page-state.js";
import type {
  SidePanelBridgeCommentsResult,
  SidePanelBridgeFetchCommentsMessage,
  SidePanelBridgeFetchSubtitlesMessage,
  SidePanelBridgePlayerCommandMessage,
  SidePanelBridgeResolveAudioSourceMessage,
  SidePanelBridgeSubtitlesResult,
  SidePanelBridgeSyncPlayerSubtitlesMessage,
  SidePanelLoopRange,
  SidePanelPlaybackState,
  SidePanelResolvedAudioSource,
  SidePanelTabBridgeEvent,
  SidePanelTabVideoContext,
  SidePanelVideoPageItem
} from "../shared/side-panel-protocol.js";
import { kickSubtitleFetch } from "../subtitle/kick-subtitle-fetch.js";
import { readSitePageMetadata } from "../subtitle/site-page-metadata.js";
import { slot } from "../subtitle/slot.js";
import { isYoutubeBroadcastRestricted } from "../youtube/broadcast-phase.js";
import { notifyReaderPresenter } from "./reader-bus.js";

const PLAYBACK_UPDATE_THROTTLE_MS = 200;
const LOOP_END_EPSILON_SEC = 0.05;

let activeLoopRange: SidePanelLoopRange | null = null;
let loopBoundVideo: HTMLVideoElement | null = null;
let loopScope: DisposableContext | null = null;

let bridgeOpenScope: DisposableContext | null = null;
let observedVideo: HTMLVideoElement | null = null;
let observedVideoScope: DisposableContext | null = null;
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
  if (
    !forceRefresh &&
    !manualAsr &&
    clipState.subtitleFetchState === "ready" &&
    clipState.subtitleBody.length > 0
  ) {
    return { ok: true, result: buildSubtitlesSnapshot() };
  }
  await kickSubtitleFetch(
    (chain) =>
      chain.refreshClip({
        ...(forceRefresh ? { forceRefresh: true } : {}),
        ...(manualAsr ? { manualAsr: true } : {})
      }),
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
  clearLoopRangeState();
  bindObservedVideo();
  sendTabEvent({
    kind: "clip-changed",
    url: resolvedUrl,
    ...(resolvedKey ? { clipKey: resolvedKey } : {})
  });
}

export function syncSidePanelTabBridgeOpenState(open: boolean): void {
  if (!open) {
    clearPendingPlaybackTimer();
    clearLoopRangeState();
    unbindObservedVideo();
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

  bindObservedVideo();
  if (observedVideo) {
    pushPlaybackUpdate(true);
  }
}

export async function handleSidePanelBridgePlayerCommand(
  message: SidePanelBridgePlayerCommandMessage
): Promise<{ ok: true; playback: SidePanelPlaybackState } | { ok: false; error: string }> {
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
