export { resegmentCurrentSubtitles } from "./commit.js";
import { setStatus } from "../core/ui-status.js";
import { trackDiagnostic } from "../shared/diagnostics.js";
import {
  state,
  isReaderViewOpen,
  clipState,
  triggerSubtitleSessionBoundary
} from "@biliscript/reader/state/page-state";
import type { SubtitleBodyItem } from "@biliscript/reader/state/page-state";
import { parseBvid } from "@biliscript/core/shared/brand";
import {
  computeCurrentClipSignature,
  isPlaylistPage,
  parseBiliUrlTarget,
  readDomActiveEpisodeHint
} from "../bilibili/video-id-shared.js";
import {
  detectActiveSite,
  extractYoutubeVideoId,
  getSiteCapabilities,
  isYoutubeAutoOpenEligible,
  type SiteId
} from "@biliscript/reader/shared/site";
import {
  YOUTUBE_BROADCAST_RESTRICTED_MESSAGE,
  isYoutubeBroadcastRestricted,
  isYoutubeLivePage,
  resolveYoutubeBroadcastPhase
} from "../youtube/broadcast-phase.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import {
  createBiliVideoRef,
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  isSameVideoRef,
  toLegacyVideoStoragePair,
  type VideoRef
} from "@biliscript/core/shared/video-ref";
import { getSettings } from "../core/runtime.js";
import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import { ensureReaderShell } from "../reader/lazy-shell.js";
import { isPlayerAiLoaded, loadPlayerAi } from "../ai/lazy-player-ai.js";
import {
  ensureRunActive,
  isStaleRunError,
  makeStaleRunError,
  getErrorMessage,
  toReadableText,
  retryAsync
} from "@biliscript/core/shared/error-helpers";
import { logInfo, logWarn, shouldDebugLog } from "@biliscript/core/shared/logging";
import { isAutoOpenSuppressedForUrl } from "../reader/auto-open-suppression.js";
import { readVideoTitle, readVideoAuthor, readUploadDate, readVideoDescription, invalidateDerived } from "./core.js";
import { resolveClipChapters } from "@biliscript/core/subtitle/chapters";
import {
  createAsrPseudoTrack,
  findTrackByRef,
  isAsrSubtitleTrack,
  isLoadableNativeTrack,
  normalizeSubtitleTracks,
  pickPreferredSubtitle,
  resolveAsrTrackLan,
  resolveTrackTarget,
  sortSubtitleBodyByFrom
} from "@biliscript/core/subtitle/selection";
import {
  clearSubtitleCacheByKey,
  findCachedAsrSubtitleTrack,
  flushSubtitleCache,
  getSubtitlePageCacheRecord,
  type SubtitlePageRecord
} from "./cache.js";
import { isLocalSubtitleOrigin } from "@biliscript/core/subtitle/source-key";
import { cachedLocalTracks, loadLocalTrack } from "../ocr/tracks.js";
import { supportsLocalSubtitleStorage } from "../ocr/protocol.js";
import { validateSubtitleByDuration } from "@biliscript/core/subtitle/duration-validation";
import { buildAsrSubtitleLabel } from "@biliscript/core/subtitle/labels";
import { buildSubtitleCandidates } from "@biliscript/core/subtitle/signature";
import { normalizeSubtitleUrlForCache } from "@biliscript/core/bilibili/native-payload";
import { resolvePageContext } from "../reader/page-context.js";
import {
  isAutoAsrOnOpenSuppressed,
  notifyReaderPresenter,
  subscribeSubtitleRefresh
} from "../reader/event-bus.js";
import { acceptSubtitle, acceptSecondarySubtitle, commitNoSubtitle, configureCommitUi } from "./commit.js";
import {
  fetchBiliTargetMeta as gatewayFetchBiliTargetMeta,
  fetchVideoMeta as gatewayFetchVideoMeta,
  fetchSubtitleBundle as gatewayFetchSubtitleBundle,
  readRuntimeVideoDuration,
  resolveBiliTargetUnit,
  contentFetchJson
} from "../bilibili/gateway.js";
import type { ResolvedBiliTargetUnit, SubtitleTrack, VideoMeta } from "../bilibili/gateway.js";
import { normalizeVideoTags, normalizeVideoTagsStatus } from "@biliscript/core/shared/video-dto";
import {
  resolveBiliSubtitleAccessBlocker,
  type BiliSubtitleAccessBlocker
} from "@biliscript/core/bilibili/video-api";
import { loadTrackBody, type SubtitleBodyHooks } from "./body.js";
import { slot } from "./slot.js";
import { clearTurnCapturedFrameCache } from "@biliscript/reader/notes/turn-frame-cache";

export function initSummarizeChain(): void {
  subscribeSubtitleRefresh(refreshClip);
}

configureCommitUi({
  setStatus
});

const YOUTUBE_CAPTIONS_UNAVAILABLE_CODE = "YOUTUBE_CAPTIONS_UNAVAILABLE";

function getErrorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function isYoutubeCaptionsUnavailableError(error: unknown): boolean {
  return getErrorCode(error) === YOUTUBE_CAPTIONS_UNAVAILABLE_CODE;
}

export async function tryLoadSubtitleCandidates(
  candidates: SubtitleTrack[],
  runId: number,
  forceRefresh: boolean,
  onRetry?: (error: unknown) => void
): Promise<SubtitleTrack> {
  let lastError: unknown = null;
  for (const item of candidates || []) {
    if (lastError) onRetry?.(lastError);
    try {
      logInfo("[BILISCRIPT] try subtitle track", {
        id: item.id,
        lan: item.lan,
        lanDoc: item.lanDoc,
        source: item.source
      });
      const target = resolveTrackTarget(item);
      await loadSubtitle({
        url: target.url,
        lang: target.lang,
        runId,
        subtitleId: target.id,
        forceRefresh
      });
      return item;
    } catch (error) {
      lastError = error;
      const reasonCode = toReadableText(getErrorCode(error), "");
      const reasonMessage = getErrorMessage(error, "unknown");
      const meta = {
        id: item.id,
        lan: item.lan,
        lanDoc: item.lanDoc,
        reason: reasonCode || reasonMessage
      };
      if (reasonCode === "SUBTITLE_DURATION_MISMATCH") {
        logInfo(`[BILISCRIPT] subtitle track skipped ${JSON.stringify(meta)}`);
      } else {
        logWarn(`[BILISCRIPT] subtitle track rejected ${JSON.stringify(meta)}`);
      }
      ensureRunActive(runId, state.clip.fetchRunId);
      if (isYoutubeCaptionsUnavailableError(error)) {
        throw error;
      }
      continue;
    }
  }

  if (lastError) {
    throw lastError;
  }
  throw new Error("这个视频暂时没有可用字幕。");
}

function readClipVideoRef(input: {
  site?: SiteId;
  bvid?: string;
  cid?: string;
}): VideoRef | null {
  return fromLegacyVideoStoragePair({
    bvid: input.bvid,
    cid: input.cid,
    ...(input.site !== undefined ? { site: input.site } : {})
  });
}

function resolveNoAsrSubtitleReason(site: SiteId): "youtube-no-subtitles" | null {
  switch (site) {
    case "youtube":
      return "youtube-no-subtitles";
    case "bilibili":
      return null;
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

export async function probeYoutubeBroadcastRestricted(
  url: string = typeof location !== "undefined" ? location.href : ""
): Promise<boolean> {
  const targetId = extractYoutubeVideoId(url);
  if (!targetId) {
    return false;
  }
  try {
    const resp = await sendRuntimeMessage({ type: "youtube-page-snapshot" });
    if (resp?.ok && resp.snapshot) {
      const snapId = String(resp.snapshot.videoId || "").trim();
      if (!snapId || snapId === targetId) {
        const phase = resolveYoutubeBroadcastPhase(resp.snapshot);
        clipState.setYoutubeBroadcastPhase(phase);
        clipState.setYoutubeIsLiveNow(phase === "live-now");
        return isYoutubeBroadcastRestricted(phase);
      }
    }
  } catch {
  }
  return isYoutubeLivePage(url);
}

export async function handleYoutubeLiveRoute(
  mode: "startup" | "nav" = "nav"
): Promise<boolean> {
  const url = typeof location !== "undefined" ? location.href : "";
  const expectedSig = state.clip.currentClipSignature;
  const restricted = await probeYoutubeBroadcastRestricted(url);
  if (restricted) {
    void import("../ui/script-button.js").then((m) => m.removeScriptButton()).catch(() => {});
    void import("../ui/player-control-bar.js").then((m) => m.schedulePlayerControlBarSync(0)).catch(() => {});
    if (isPlayerAiLoaded()) {
      void loadPlayerAi().then((m) => m.schedulePlayerAiQuickActionSync(0)).catch(() => {});
    }
    return true;
  }
  void import("../ui/player-control-bar.js").then((m) => m.schedulePlayerControlBarSync(0)).catch(() => {});
  if (mode === "startup" || state.clip.currentClipSignature !== expectedSig) {
    return false;
  }
  if (
    !isReaderViewOpen() &&
    state.settings?.autoOpenReader &&
    isYoutubeAutoOpenEligible(url) &&
    !isAutoOpenSuppressedForUrl(url)
  ) {
    await (await ensureReaderShell()).enterReaderShellOnUrlNavigation({ readerUrl: url });
    return false;
  }
  void refreshClip();
  return false;
}

export function resetClipState({ keepFetchState = false }: { keepFetchState?: boolean } = {}): void {
  if (!keepFetchState && (state.clip.bvid || state.clip.cid)) {
    const clipRef = readClipVideoRef(state.clip);
    if (clipRef) {
      const pair = toLegacyVideoStoragePair(clipRef);
      void flushSubtitleCache({
        bvid: pair.bvid,
        cid: pair.cid,
        site: clipRef.site
      });
    } else {
      void flushSubtitleCache({
        ...(state.clip.bvid ? { bvid: state.clip.bvid } : {}),
        ...(state.clip.cid ? { cid: state.clip.cid } : {}),
        site: state.clip.site
      });
    }
  }
  const activeSite = detectActiveSite();
  clipState.setSite(activeSite);
  clipState.setBvid("");
  clipState.setAid("");
  clipState.setCid("");
  clipState.setContentKind("ugc");
  clipState.setEpId("");
  clipState.setSeasonId("");
  clipState.setIsPreview(false);
  clipState.setCidSource("");
  clipState.setPageIndex(1);
  clipState.setPageCount(0);
  clipState.setPageTitle("");
  clipState.setVideoDuration(0);
  clipState.setDescription("");
  clipState.setTitle("");
  clipState.setAuthor("");
  clipState.setAuthorMid("");
  clipState.setUploadDate("");
  clipState.setTags([]);
  clipState.setTagsStatus(activeSite === "youtube" ? "unsupported" : "empty");
  if (!keepFetchState) {
    clipState.setYoutubeIsLiveNow(false);
    clipState.setYoutubeBroadcastPhase("vod");
    clipState.setYoutubeIsPrivate(false);
    clipState.setYoutubeIsUnlisted(false);
    clipState.setYoutubePlayabilityStatus("");
    clipState.setYoutubePlayabilityReason("");
  }
  clipState.setSubtitles([]);
  slot.clearAllForVideoSwitch({ keepFetchState });
  clipState.setChapters([]);
  clipState.setHotComments([]);
  clipState.setHotCommentsStatus("empty");
  clipState.setHotCommentsNotice("");
  clipState.setDanmakuDigest(null);
  clipState.setDanmakuStatus("empty");
  clipState.setDanmakuNotice("");
  invalidateDerived();
  clearTurnCapturedFrameCache();
  clipState.setCurrentClipSignature(computeCurrentClipSignature());
  notifyReaderPresenter({ kind: "reset" });
  state.reader.setActiveSubtitleIndex(-1);
  state.reader.setActiveChapterIndex(-1);
  state.reader.readingVideoEl = null;

  if (isReaderViewOpen()) {
    notifyReaderPresenter({ kind: "rerender" });
  }
}

async function resolveRetainedAsrTrack({
  runId,
  sameClip,
  prevAsrTrack,
  cachedPage,
  accessBlocker
}: {
  runId: number;
  sameClip: boolean;
  prevAsrTrack: SubtitleTrack | null;
  cachedPage: SubtitlePageRecord | null | undefined;
  accessBlocker: BiliSubtitleAccessBlocker | null;
}): Promise<SubtitleTrack | null> {
  if (accessBlocker) {
    return null;
  }
  if (sameClip && prevAsrTrack) {
    const prevLan = resolveAsrTrackLan({
      configuredLanguage: state.settings?.asrLanguage,
      trackLan: prevAsrTrack.lan,
      items: state.clip.subtitleBody
    });
    return createAsrPseudoTrack(
      String(prevAsrTrack.lanDoc || prevAsrTrack.lan || buildAsrSubtitleLabel(state.settings?.asrLanguage)),
      prevLan
    );
  }
  const cachedAsr = await findCachedAsrSubtitleTrack({
    bvid: state.clip.bvid,
    cid: state.clip.cid,
    ...(cachedPage !== undefined ? { cachedPage } : {})
  });
  ensureRunActive(runId, state.clip.fetchRunId);
  if (!cachedAsr) {
    return null;
  }
  const durationCheck = validateSubtitleByDuration(cachedAsr.body, state.clip.videoDuration);
  if (!durationCheck.ok) {
    logWarn("[BILISCRIPT] cached asr subtitle duration mismatch during clip refresh, clearing cache", {
      cacheKey: cachedAsr.cacheKey,
      reason: durationCheck.reason
    });
    await clearSubtitleCacheByKey(cachedAsr.cacheKey);
    ensureRunActive(runId, state.clip.fetchRunId);
    return null;
  }
  const cachedLan = resolveAsrTrackLan({
    configuredLanguage: cachedAsr.lang || state.settings?.asrLanguage,
    items: cachedAsr.body
  });
  return createAsrPseudoTrack(
    buildAsrSubtitleLabel(cachedAsr.lang || state.settings?.asrLanguage),
    cachedLan
  );
}

async function loadNativeCandidatesWithRetry({
  candidates,
  preferred,
  runId,
  onRetry,
  forceRefresh
}: {
  onRetry: (error: unknown) => void;
  candidates: SubtitleTrack[];
  preferred: SubtitleTrack;
  runId: number;
  forceRefresh: boolean;
}): Promise<SubtitleTrack | null> {
  try {
    return await tryLoadSubtitleCandidates(candidates, runId, forceRefresh, onRetry);
  } catch (error) {
    if (isYoutubeCaptionsUnavailableError(error)) {
      throw error;
    }
    const message = getErrorMessage(error, "");
    if (!message.includes("HTTP") && getErrorCode(error) !== "SUBTITLE_DURATION_MISMATCH") {
      throw error;
    }
    onRetry(error);
    return retryWithFreshBundle({ retryReason: error, preferred, runId, forceRefresh, onRetry });
  }
}

async function loadRetainedAsrTrack({
  runId,
  track,
  forceRefresh,
  fallbackBody,
  hasOtherTracks,
  manualAsr = false,
  signal
}: {
  runId: number;
  track: SubtitleTrack;
  forceRefresh: boolean;
  fallbackBody: SubtitleBodyItem[] | null;
  hasOtherTracks: boolean;
  manualAsr?: boolean;
  signal?: AbortSignal;
}): Promise<boolean> {
  if (signal?.aborted) {
    throw makeStaleRunError();
  }
  const { loadActiveAsrFallback } = await import("../asr/active-fallback.js");
  const asrFallback = await loadActiveAsrFallback();
  const result = await asrFallback.loadAsrTrack({
    runId,
    sourceLabel: track.lanDoc || track.lan || "",
    allowTranscribe: false,
    ...(!forceRefresh && fallbackBody ? { fallbackBody } : {}),
    ...(signal ? { signal } : {})
  });
  ensureRunActive(runId, state.clip.fetchRunId);
  if (signal?.aborted) {
    throw makeStaleRunError();
  }
  if (result === "done") {
    return true;
  }
  if (hasOtherTracks) {
    return false;
  }
  await finishNoSubtitle(runId, null, manualAsr, signal);
  return false;
}

async function loadClipMetadata<T>(
  request: Promise<T>,
  runId: number,
  signal?: AbortSignal
): Promise<T> {
  const [settings, metadata] = await Promise.allSettled([getSettings(), request]);
  ensureRunActive(runId, state.clip.fetchRunId);
  if (signal?.aborted) throw makeStaleRunError();
  if (settings.status === "rejected") throw settings.reason;
  state.setSettings(settings.value);
  if (metadata.status === "rejected") throw metadata.reason;
  return metadata.value;
}

async function refreshYoutubeClip({
  runId,
  diagnostic,
  prevRef,
  prevBvid,
  prevCid,
  forceRefresh,
  manualAsr = false,
  signal
}: {
  diagnostic: ReturnType<typeof trackDiagnostic>;
  runId: number;
  prevRef: VideoRef | null;
  prevBvid: string;
  prevCid: string;
  forceRefresh: boolean;
  manualAsr?: boolean;
  signal?: AbortSignal;
}): Promise<void> {
  if (signal?.aborted) {
    throw makeStaleRunError();
  }
  const videoRef = createYoutubeVideoRef(extractYoutubeVideoId(location.href));
  if (!videoRef) {
    throw new Error("当前页面不是标准 YouTube 视频地址，无法抓取字幕。");
  }
  const legacyPair = toLegacyVideoStoragePair(videoRef);
  clipState.setSite(videoRef.site);
  clipState.setBvid(legacyPair.bvid);
  clipState.setAid("");

  const youtubeGateway = await import("../youtube/gateway.js");
  const ytBundle = await loadClipMetadata(
    youtubeGateway.fetchYoutubeVideoBundle(videoRef.videoId),
    runId,
    signal
  );

  clipState.setYoutubeIsLiveNow(Boolean(ytBundle.meta.isLiveNow));
  clipState.setYoutubeBroadcastPhase(ytBundle.meta.broadcastPhase);
  clipState.setYoutubeIsPrivate(Boolean(ytBundle.meta.isPrivate));
  clipState.setYoutubeIsUnlisted(Boolean(ytBundle.meta.isUnlisted));
  clipState.setYoutubePlayabilityStatus(String(ytBundle.meta.playabilityStatus || ""));
  clipState.setYoutubePlayabilityReason(String(ytBundle.meta.playabilityReason || ""));

  if (isYoutubeBroadcastRestricted(ytBundle.meta.broadcastPhase)) {
    throw new youtubeGateway.YoutubeSubtitleError(
      YOUTUBE_BROADCAST_RESTRICTED_MESSAGE,
      youtubeGateway.YOUTUBE_LIVE_UNSUPPORTED_ERROR_CODE
    );
  }

  const switchedClip = prevRef
    ? !isSameVideoRef(prevRef, videoRef)
    : Boolean(prevBvid && prevCid && (prevBvid !== legacyPair.bvid || prevCid !== legacyPair.cid));
  if (switchedClip) {
    await triggerSubtitleSessionBoundary("clip-switch");
    ensureRunActive(runId, state.clip.fetchRunId);
  }

  clipState.setCid(legacyPair.cid);
  clipState.setCidSource("youtube-unit");
  clipState.setPageIndex(1);
  clipState.setPageCount(1);
  clipState.setPageTitle("");
  clipState.setTitle(ytBundle.meta.title || readVideoTitle());
  clipState.setAuthor(ytBundle.meta.author || readVideoAuthor());
  clipState.setAuthorMid("");
  clipState.setUploadDate(ytBundle.meta.publishDate || readUploadDate());
  clipState.setDescription(ytBundle.meta.description || readVideoDescription());
  clipState.setTags([]);
  clipState.setTagsStatus("unsupported");
  clipState.setCurrentClipSignature(computeCurrentClipSignature());

  const snapshotDuration = Number(ytBundle.meta.duration || 0);
  const runtimeDuration = Number(getSiteRuntimeVideoElement()?.duration);
  clipState.setVideoDuration(
    snapshotDuration > 0
      ? snapshotDuration
      : Number.isFinite(runtimeDuration) && runtimeDuration > 0
        ? runtimeDuration
        : 0
  );
  if (!(state.clip.videoDuration > 0)) {
    throw new Error("无法获取当前视频时长，已停止抓取以避免串到错误字幕。");
  }

  const cachedPage = supportsLocalSubtitleStorage(clipState)
    ? await getSubtitlePageCacheRecord(clipState.bvid, clipState.cid, "youtube").catch((error) => {
        logWarn("[BILISCRIPT] 读取本机字幕缓存失败", error);
        return null;
      })
    : null;
  const nativeTracks = normalizeSubtitleTracks(ytBundle.tracks);
  const localTracks = cachedLocalTracks(cachedPage ?? null);
  const primaryTracks = [...nativeTracks, ...localTracks];
  clipState.setSubtitles(primaryTracks);
  applyClipChapters(ytBundle.chapters);

  if (isReaderViewOpen()) {
    notifyReaderPresenter({ kind: "rerender" });
  }

  setStatus("正在获取可用字幕...");

  if (primaryTracks.length === 0) {
    await finishNoSubtitle(runId, null, manualAsr, signal);
    return;
  }

  const preferred = await selectSubtitleTrack(runId, null, manualAsr, signal, cachedPage?.preferredTrackId);
  if (!preferred) {
    return;
  }
  if (isLocalSubtitleOrigin(preferred.origin)) {
    await loadLocalTrack(preferred, runId);
    return;
  }

  const nativeCandidates = buildSubtitleCandidates(
    state.clip.subtitles.filter(isLoadableNativeTrack),
    preferred
  );
  if (nativeCandidates.length === 0) {
    const fallback = localTracks[0];
    if (fallback) {
      await loadLocalTrack(fallback, runId);
      return;
    }
    await finishNoSubtitle(runId, null, manualAsr, signal);
    return;
  }

  diagnostic.setStage("body");
  try {
    const selected = await tryLoadSubtitleCandidates(nativeCandidates, runId, forceRefresh, diagnostic.onRetry);
    ensureRunActive(runId, state.clip.fetchRunId);
    if (selected) {
      logInfo("[BILISCRIPT] selected subtitle track", {
        id: selected.id,
        lan: selected.lan,
        lanDoc: selected.lanDoc
      });
    }
  } catch (error) {
    if (signal?.aborted || isStaleRunError(error)) {
      throw error;
    }
    const fallback = localTracks[0];
    if (fallback) {
      diagnostic.onRetry(error);
      await loadLocalTrack(fallback, runId);
      return;
    }
    const code = getErrorCode(error);
    if (
      code === youtubeGateway.YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE ||
      code === "SUBTITLE_DURATION_MISMATCH" ||
      getErrorMessage(error, "").includes("字幕文件为空")
    ) {
      diagnostic.finish("failed", error);
      clipState.setNoSubtitleDetail("");
      await commitNoSubtitle({ noSubtitleReason: "youtube-captions-unavailable", runId });
      return;
    }
    throw error;
  }
}

export async function refreshClip(options?: {
  forceRefresh?: boolean;
  manualAsr?: boolean;
  signal?: AbortSignal;
}): Promise<void> {
  const signal = options?.signal;
  if (signal?.aborted) {
    return;
  }
  const diagnostic = trackDiagnostic("subtitle", "metadata");
  const runId = state.clip.fetchRunId + 1;
  clipState.setFetchRunId(runId);
  const prevFetchState = state.clip.subtitleFetchState;
  const prevRef = readClipVideoRef(state.clip);
  const prevBvid = state.clip.bvid;
  const prevCid = state.clip.cid;
  const activeSite = detectActiveSite();
  clipState.setSite(activeSite);
  const prevSubtitles = state.clip.subtitles || [];
  const prevAsrTrack = prevSubtitles.find((track) => isAsrSubtitleTrack(track)) ?? null;
  const prevSelectedTrack =
    findTrackByRef(prevSubtitles, {
      id: state.clip.selectedSubtitleId,
      url: state.clip.selectedSubtitleUrl
    }) ?? {
      id: state.clip.selectedSubtitleId,
      lan: state.clip.selectedSubtitleLang,
      subtitleUrl: state.clip.selectedSubtitleUrl
    };
  const prevSelectedWasAsr = isAsrSubtitleTrack(prevSelectedTrack);
  const prevAsrSourceBody =
    state.clip.rawSubtitleBody.length > 0 ? state.clip.rawSubtitleBody : state.clip.subtitleBody;
  const prevAsrBody: SubtitleBodyItem[] | null =
    prevSelectedWasAsr && prevAsrSourceBody.length > 0
      ? prevAsrSourceBody.map((item) => ({ ...item }))
      : null;

  try {
    setStatus("正在抓取视频信息...");
    clipState.setSubtitleFetchState("loading");
    if (isReaderViewOpen()) {
      notifyReaderPresenter({ kind: "rerender" });
    }
    const forceRefresh = options?.forceRefresh === true;
    const manualAsr = options?.manualAsr === true;
    switch (activeSite) {
      case "youtube":
        await refreshYoutubeClip({
          runId,
          diagnostic,
          prevRef,
          prevBvid,
          prevCid,
          forceRefresh,
          manualAsr,
          ...(signal ? { signal } : {})
        });
        return;
      case "bilibili":
        break;
      default: {
        const _exhaustive: never = activeSite;
        return _exhaustive;
      }
    }

    const unit = await resolveClipMeta(runId, prevRef, diagnostic.onRetry, signal);
    if (signal?.aborted) {
      throw makeStaleRunError();
    }

    if (isReaderViewOpen()) {
      notifyReaderPresenter({ kind: "rerender" });
    }

    setStatus("正在获取可用字幕...");
    diagnostic.setStage("tracks");
    const subtitleBundle = await retryAsync(
      () => gatewayFetchSubtitleBundle(contentFetchJson, unit.subtitleBundleParams, diagnostic.onRetry),
      3,
      500,
      diagnostic.onRetry
    );
    ensureRunActive(runId, state.clip.fetchRunId);
    if (signal?.aborted) {
      throw makeStaleRunError();
    }

    const accessBlocker = resolveBiliSubtitleAccessBlocker(unit.meta, subtitleBundle);
    const currentRef = readClipVideoRef(state.clip);
    const sameClip =
      prevRef && currentRef
        ? isSameVideoRef(prevRef, currentRef)
        : Boolean(prevBvid && prevCid && prevBvid === state.clip.bvid && prevCid === state.clip.cid);
    const nativeTracks = normalizeSubtitleTracks(subtitleBundle.tracks);
    const cachedPage = supportsLocalSubtitleStorage(clipState)
      ? await getSubtitlePageCacheRecord(clipState.bvid, clipState.cid, clipState.site).catch((error) => {
          logWarn("[BILISCRIPT] 读取本机字幕缓存失败", error);
          return null;
        })
      : undefined;
    ensureRunActive(runId, state.clip.fetchRunId);
    const localTracks = cachedLocalTracks(cachedPage ?? null);
    const retainedAsrTrack = getSiteCapabilities(activeSite).supportsAsr
      ? await resolveRetainedAsrTrack({
          runId,
          sameClip,
          prevAsrTrack,
          cachedPage,
          accessBlocker
        })
      : null;
    if (signal?.aborted) {
      throw makeStaleRunError();
    }
    const primaryTracks = [...nativeTracks, ...localTracks];
    clipState.setSubtitles(retainedAsrTrack ? [...primaryTracks, retainedAsrTrack] : primaryTracks);
    applyClipChapters(subtitleBundle.chapters);
    if (isReaderViewOpen()) {
      notifyReaderPresenter({ kind: "rerender" });
    }
    if (shouldDebugLog()) {
      logInfo(
        "[BILISCRIPT] chapters",
        state.clip.chapters.map((item) => ({
          from: item.from,
          to: item.to,
          title: item.title
        }))
      );
      logInfo(
        "[BILISCRIPT] subtitle tracks",
        state.clip.subtitles.map((item) => ({
          id: item.id,
          lan: item.lan,
          lanDoc: item.lanDoc,
          source: item.source
        }))
      );
    }

    let preferred = await selectSubtitleTrack(runId, accessBlocker, manualAsr, signal, cachedPage?.preferredTrackId);
    if (!preferred) {
      return;
    }

    if (isAsrSubtitleTrack(preferred)) {
      const asrLoaded = await loadRetainedAsrTrack({
        runId,
        track: preferred,
        forceRefresh,
        fallbackBody: !forceRefresh && sameClip ? prevAsrBody : null,
        hasOtherTracks: primaryTracks.length > 0,
        manualAsr,
        ...(signal ? { signal } : {})
      });
      if (asrLoaded || !primaryTracks[0]) return;
      clipState.setSubtitles(primaryTracks);
      preferred = primaryTracks[0];
    }
    if (isLocalSubtitleOrigin(preferred.origin)) {
      await loadLocalTrack(preferred, runId);
      return;
    }

    const nativeCandidates = buildSubtitleCandidates(
      state.clip.subtitles.filter(isLoadableNativeTrack),
      preferred
    );
    diagnostic.setStage("body");
    const selected = await loadNativeCandidatesWithRetry({
      candidates: nativeCandidates,
      onRetry: diagnostic.onRetry,
      preferred,
      runId,
      forceRefresh
    }).catch(async (error: unknown) => {
      const fallback = localTracks[0];
      if (!fallback || signal?.aborted || isStaleRunError(error)) throw error;
      diagnostic.onRetry(error);
      await loadLocalTrack(fallback, runId);
      return fallback;
    });
    ensureRunActive(runId, state.clip.fetchRunId);
    if (selected) {
      logInfo("[BILISCRIPT] selected subtitle track", {
        id: selected.id,
        lan: selected.lan,
        lanDoc: selected.lanDoc
      });
    }
  } catch (error) {
    if (
      signal?.aborted &&
      isStaleRunError(error) &&
      state.clip.fetchRunId === runId &&
      state.clip.subtitleFetchState === "loading"
    ) {
      const currentRef = readClipVideoRef(state.clip);
      const sameClip =
        prevRef && currentRef
          ? isSameVideoRef(prevRef, currentRef)
          : prevBvid === state.clip.bvid && prevCid === state.clip.cid;
      const restoredState =
        sameClip && prevFetchState !== "loading"
          ? prevFetchState
          : state.clip.subtitleBody.length > 0
            ? "ready"
            : state.clip.noSubtitleReason
              ? "empty"
              : "idle";
      clipState.setSubtitleFetchState(restoredState);
      if (isReaderViewOpen()) {
        notifyReaderPresenter({ kind: "rerender" });
      }
      return;
    }
    if (runId === state.clip.fetchRunId && !signal?.aborted && getErrorCode(error) !== "YOUTUBE_LIVE_UNSUPPORTED") {
      diagnostic.finish("failed", error);
    }
    await handleClipFetchError(error, runId);
  } finally {
    if (runId === state.clip.fetchRunId && !signal?.aborted && state.clip.subtitleFetchState === "ready") {
      diagnostic.finish("done");
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function normalizePositiveDigits(value: unknown): string {
  const digits = String(value ?? "").trim();
  return /^[1-9]\d*$/.test(digits) ? digits : "";
}

function extractEpisodeHintFromObject(source: unknown): { epId?: string; cid?: string } {
  const root = asRecord(source);
  if (!root) {
    return {};
  }
  const epInfo =
    asRecord(root.epInfo) ??
    asRecord(root.initEpInfo) ??
    asRecord(asRecord(root.mediaInfo)?.epInfo) ??
    root;
  const epId = normalizePositiveDigits(epInfo.id ?? epInfo.ep_id ?? epInfo.epId ?? root.epId ?? root.ep_id);
  const cid = normalizePositiveDigits(epInfo.cid ?? root.cid);
  return {
    ...(epId ? { epId } : {}),
    ...(cid ? { cid } : {})
  };
}

function readActiveEpisodeHintFromHost(): { activeEpId?: string; activeCid?: string } {
  const domHint = readDomActiveEpisodeHint(location.href);
  let epId = domHint?.epId || "";
  let cid = domHint?.cid || "";
  if ((!epId || !cid) && typeof document !== "undefined") {
    try {
      const nextEl = document.getElementById("__NEXT_DATA__");
      const raw = nextEl?.textContent?.trim();
      if (raw) {
        const parsed = asRecord(JSON.parse(raw));
        const pageProps = asRecord(asRecord(parsed?.props)?.pageProps);
        const direct = extractEpisodeHintFromObject(pageProps);
        epId = epId || direct.epId || "";
        cid = cid || direct.cid || "";
        const queries = asRecord(pageProps?.dehydratedState)?.queries;
        if ((!epId || !cid) && Array.isArray(queries)) {
          for (const item of queries) {
            const data = asRecord(asRecord(item)?.state)?.data;
            const hint = extractEpisodeHintFromObject(data);
            epId = epId || hint.epId || "";
            cid = cid || hint.cid || "";
            if (epId && cid) {
              break;
            }
          }
        }
      }
    } catch {
    }
  }
  return {
    ...(epId ? { activeEpId: epId } : {}),
    ...(cid ? { activeCid: cid } : {})
  };
}

async function resolveClipMeta(
  runId: number,
  prevRef: VideoRef | null,
  onRetry: (error: unknown) => void,
  signal?: AbortSignal
): Promise<ResolvedBiliTargetUnit> {
  const prevBvid = state.clip.bvid;
  const prevCid = state.clip.cid;
  const target = parseBiliUrlTarget(location.href);
  if (!target) {
    if (isPlaylistPage(location.href)) {
      throw new Error("当前播单页面缺少具体视频标识（bvid/oid），请先选择具体视频后再抓取字幕。");
    }
    throw new Error("当前页面不是支持的 B 站视频地址，无法抓取字幕。");
  }

  let request: Promise<VideoMeta>;
  switch (target.kind) {
    case "ugc": {
      clipState.setBvid(target.bvid);
      clipState.setContentKind("ugc");
      clipState.setEpId("");
      clipState.setSeasonId("");
      clipState.setIsPreview(false);
      request = retryAsync(() => gatewayFetchVideoMeta(contentFetchJson, target.bvid), 2, 250, onRetry);
      break;
    }
    case "ugc-av": {
      clipState.setContentKind("ugc");
      clipState.setEpId("");
      clipState.setSeasonId("");
      clipState.setIsPreview(false);
      request = retryAsync(() => gatewayFetchBiliTargetMeta(contentFetchJson, target), 2, 250, onRetry);
      break;
    }
    case "bangumi":
    case "cheese": {
      const hint = target.targetType === "ss" ? readActiveEpisodeHintFromHost() : {};
      request = retryAsync(
        () => gatewayFetchBiliTargetMeta(contentFetchJson, target, hint),
        2,
        250,
        onRetry
      );
      break;
    }
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
  const meta = await loadClipMetadata(request, runId, signal);

  const pageContext = resolvePageContext(location.href, meta);
  const unit = resolveBiliTargetUnit(target, meta, {
    ...(pageContext.cid ? { cid: pageContext.cid } : {}),
    pageIndex: pageContext.pageIndex
  });
  if (!unit.storageBvid) {
    throw new Error(
      target.kind === "ugc-av"
        ? "无法从 av 号解析出有效的 BV 视频标识。"
        : "无法解析当前剧集或课时的唯一标识。"
    );
  }
  clipState.setBvid(unit.storageBvid);
  clipState.setContentKind(unit.contentKind);
  clipState.setEpId(unit.epId);
  clipState.setSeasonId(unit.seasonId);
  clipState.setIsPreview(unit.isPreview);

  logInfo("[BILISCRIPT] raw meta data", {
    meta,
    defaultCid: meta.defaultCid,
    pagesCount: (meta.pages || []).length
  });

  clipState.setAid(unit.aid);
  clipState.setTitle(meta.title || readVideoTitle());
  clipState.setAuthor(meta.author || readVideoAuthor());
  clipState.setAuthorMid(meta.authorMid || "");
  clipState.setUploadDate(meta.uploadDate || readUploadDate());
  clipState.setDescription(meta.description || readVideoDescription());
  const normalizedTags = normalizeVideoTags(meta.tags);
  clipState.setTags(normalizedTags);
  clipState.setTagsStatus(normalizeVideoTagsStatus(meta.tagsStatus, "bilibili", normalizedTags));
  clipState.setPageCount(unit.pageCount);

  const resolvedPageIndex = pageContext.pageIndex;
  const nextCid = String(pageContext.cid || unit.cid || "");
  clipState.setCurrentClipSignature(
    target.kind === "bangumi" || target.kind === "cheese"
      ? computeCurrentClipSignature(location.href, {
          kind: unit.contentKind,
          epId: unit.epId,
          cid: nextCid
        })
      : computeCurrentClipSignature()
  );
  const nextRef = createBiliVideoRef({ bvid: unit.storageBvid, cid: nextCid });
  const switchedClip =
    prevRef && nextRef
      ? !isSameVideoRef(prevRef, nextRef)
      : Boolean(prevBvid && prevCid && (prevBvid !== unit.storageBvid || prevCid !== nextCid));
  if (switchedClip) {
    await triggerSubtitleSessionBoundary("clip-switch");
    ensureRunActive(runId, state.clip.fetchRunId);
  }
  clipState.setPageIndex(resolvedPageIndex);
  clipState.setPageTitle(pageContext.pageTitle);
  clipState.setCid(nextCid);
  clipState.setCidSource(pageContext.cidSource);
  clipState.setVideoDuration(Number(pageContext.duration || 0));
  if (!(state.clip.videoDuration > 0)) {
    clipState.setVideoDuration(readRuntimeVideoDuration());
  }
  if (!(state.clip.videoDuration > 0)) {
    throw new Error("无法获取当前视频时长，已停止抓取以避免串到错误字幕。");
  }

  logInfo("[BILISCRIPT] resolved video ids", {
    url: location.href,
    aid: state.clip.aid,
    bvid: state.clip.bvid,
    cid: state.clip.cid,
    contentKind: state.clip.contentKind,
    epId: state.clip.epId,
    seasonId: state.clip.seasonId,
    isPreview: state.clip.isPreview,
    cidSource: state.clip.cidSource,
    pageIndex: resolvedPageIndex,
    videoDuration: state.clip.videoDuration
  });
  return unit;
}

async function selectSubtitleTrack(
  runId: number,
  accessBlocker: BiliSubtitleAccessBlocker | null = null,
  manualAsr = false,
  signal?: AbortSignal,
  preferredTrackId?: string
): Promise<SubtitleTrack | null> {
  if (state.clip.subtitles.length === 0) {
    await finishNoSubtitle(runId, accessBlocker, manualAsr, signal);
    return null;
  }

  const preferred = pickPreferredSubtitle(state.clip.subtitles, preferredTrackId ? { previousId: preferredTrackId } : {
    previousId: state.clip.selectedSubtitleId,
    previousUrl: state.clip.selectedSubtitleUrl,
    previousLang: state.clip.selectedSubtitleLang
  });

  if (!preferred) {
    await finishNoSubtitle(runId, accessBlocker, manualAsr, signal);
    return null;
  }
  return preferred;
}

async function handleClipFetchError(error: unknown, runId: number): Promise<void> {
  if (isStaleRunError(error)) {
    return;
  }
  if (getSiteCapabilities(state.clip.site).supportsAsr) {
    const asrFallbackInstance = await loadAsrFallbackOrNull();
    if (asrFallbackInstance?.hasActiveAsrTranscribe({ bvid: state.clip.bvid, cid: state.clip.cid })) {
      setStatus(`抓取失败：${getErrorMessage(error)}，继续等待音频转写…`);
      await asrFallbackInstance.awaitActiveAsrTranscribe({ runId, bvid: state.clip.bvid, cid: state.clip.cid });
      return;
    }
  }
  const errorCode = getErrorCode(error);
  resetClipState({ keepFetchState: true });
  clipState.setSubtitleFetchState("error");
  if (isReaderViewOpen()) {
    notifyReaderPresenter({ kind: "rerender" });
  }
  if (errorCode === "YOUTUBE_LIVE_UNSUPPORTED") {
    const liveMsg = (error instanceof Error && error.message) || YOUTUBE_BROADCAST_RESTRICTED_MESSAGE;
    setStatus(liveMsg);
    if (isReaderViewOpen()) {
      notifyReaderPresenter({ kind: "notice", text: liveMsg });
    }
    return;
  }
  if (errorCode === "SUBTITLE_DURATION_MISMATCH") {
    setStatus("抓取失败：未找到与当前视频时长匹配的字幕轨，可能该视频无可用字幕。");
    return;
  }
  setStatus(`抓取失败：${getErrorMessage(error)}`);
}

async function finishNoSubtitle(
  runId: number,
  accessBlocker: BiliSubtitleAccessBlocker | null = null,
  manualAsr = false,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    throw makeStaleRunError();
  }
  if (accessBlocker) {
    clipState.setSubtitles([]);
    clipState.setNoSubtitleDetail("");
    await commitNoSubtitle({ noSubtitleReason: accessBlocker, runId });
    return;
  }
  if (!getSiteCapabilities(state.clip.site).supportsAsr) {
    clipState.setSubtitles([]);
    clipState.setNoSubtitleDetail("");
    await commitNoSubtitle({
      noSubtitleReason: resolveNoAsrSubtitleReason(state.clip.site),
      runId
    });
    return;
  }
  if (!manualAsr && isAutoAsrOnOpenSuppressed()) {
    clipState.setSubtitles([]);
    clipState.setNoSubtitleDetail("");
    await commitNoSubtitle({ runId });
    return;
  }
  const { loadActiveAsrFallback } = await import("../asr/active-fallback.js");
  if (signal?.aborted) {
    throw makeStaleRunError();
  }
  const asrResult = await (await loadActiveAsrFallback()).maybeRunAsrFallback({
    runId,
    ...(manualAsr ? { manual: true } : {}),
    ...(signal ? { signal } : {})
  });
  if (asrResult === "done") {
    return;
  }
  clipState.setSubtitles([]);
  await commitNoSubtitle({ runId });
}

async function retryWithFreshBundle({
  retryReason,
  onRetry,
  preferred,
  runId,
  forceRefresh
}: {
  retryReason: unknown;
  onRetry: (error: unknown) => void;
  preferred: SubtitleTrack;
  runId: number;
  forceRefresh: boolean;
}): Promise<SubtitleTrack> {
  const subtitleRequestBvid = parseBvid(state.clip.bvid) ?? "";
  const bundle = await retryAsync(
    () =>
      gatewayFetchSubtitleBundle(contentFetchJson, {
        bvid: subtitleRequestBvid,
        cid: state.clip.cid,
        aid: state.clip.aid,
        ...(state.clip.epId ? { epId: state.clip.epId } : {})
      }, onRetry),
    2,
    500,
    onRetry
  );
  ensureRunActive(runId, state.clip.fetchRunId);
  const localTracks = state.clip.subtitles.filter((track) => isAsrSubtitleTrack(track) || isLocalSubtitleOrigin(track.origin));
  const freshNative = normalizeSubtitleTracks(bundle.tracks);
  clipState.setSubtitles([...freshNative, ...localTracks]);
  applyClipChapters(bundle.chapters);
  const retryPreferred = pickPreferredSubtitle(freshNative, {
    previousId: preferred.id,
    previousUrl: preferred.subtitleUrl,
    previousLang: preferred.lanDoc || preferred.lan || ""
  });
  if (!retryPreferred) {
    throw retryReason;
  }
  const retryCandidates = buildSubtitleCandidates(freshNative, retryPreferred);
  return tryLoadSubtitleCandidates(retryCandidates, runId, forceRefresh, onRetry);
}

function applyClipChapters(nativeChapters: unknown[] | null | undefined): void {
  clipState.setChapters(
    resolveClipChapters({
      nativeChapters: nativeChapters ?? null,
      description: state.clip.description,
      duration: state.clip.videoDuration,
      pageCount: state.clip.pageCount,
      pageIndex: state.clip.pageIndex,
      site: state.clip.site
    })
  );
}

const CACHE_SAVE_FAILED_MESSAGE =
  "字幕已加载，但本地缓存写入失败（已自动清理旧缓存仍失败），重启浏览器后需重新抓取。";

function notifyCacheSaveFailed(): void {
  logWarn(`[BILISCRIPT] ${CACHE_SAVE_FAILED_MESSAGE}`);
}

export interface LoadSubtitleArgs {
  url: string;
  lang: string;
  runId?: number;
  subtitleId?: string;
  forceRefresh?: boolean;
  preferTimedtextPot?: boolean;
}

function readClipTrackSource() {
  const { site, bvid } = state.clip;
  const videoRef = readClipVideoRef(state.clip);
  const source = { site, bvid, ...(videoRef ? { videoRef } : {}) };
  const effectiveSite = videoRef?.site ?? site;
  switch (effectiveSite) {
    case "bilibili":
      return { ...source, youtubeVideoId: null };
    case "youtube":
      return { ...source, youtubeVideoId: videoRef?.site === "youtube" ? videoRef.videoId : bvid };
    default: {
      const _exhaustive: never = effectiveSite;
      return _exhaustive;
    }
  }
}

function loadClipTrackBody(
  { youtubeVideoId, ...source }: ReturnType<typeof readClipTrackSource>,
  { url, lang, runId, subtitleId, forceRefresh, preferTimedtextPot }: LoadSubtitleArgs & { runId: number },
  hooks: SubtitleBodyHooks<SubtitleBodyItem>
): Promise<SubtitleBodyItem[]> {
  const fetchBody =
    youtubeVideoId === null
      ? undefined
      : async () =>
          (await import("../youtube/gateway.js")).fetchYoutubeSubtitleBody({
            videoId: youtubeVideoId,
            trackUrl: url,
            lang,
            ...(preferTimedtextPot ? { preferTimedtextPot: true } : {})
          });
  return loadTrackBody<SubtitleBodyItem>(
    {
      ...source,
      cid: state.clip.cid,
      videoDuration: state.clip.videoDuration,
      url,
      lang,
      ...(subtitleId !== undefined ? { subtitleId } : {}),
      ...(forceRefresh !== undefined ? { forceRefresh } : {}),
      ...(state.clip.isPreview ? { isPreview: true } : {}),
      transport: contentFetchJson,
      ...(fetchBody ? { fetchBody } : {}),
      checkActive: () => ensureRunActive(runId, state.clip.fetchRunId),
      onCacheSaveFailed: notifyCacheSaveFailed
    },
    hooks
  );
}

export async function isYoutubeCoarseTranscriptLoaded(videoId: string, url: string): Promise<boolean> {
  const site = state.clip.site;
  switch (site) {
    case "bilibili":
      return false;
    case "youtube": {
      const { isYoutubeCoarseTranscriptLoaded: checkCoarse } = await import("../youtube/gateway.js");
      return checkCoarse(videoId, url);
    }
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

export async function loadSubtitle({
  url,
  lang,
  runId = state.clip.fetchRunId,
  subtitleId = "",
  forceRefresh = false,
  preferTimedtextPot = false
}: LoadSubtitleArgs): Promise<void> {
  if (!url) {
    throw new Error("字幕 URL 为空。");
  }
  const nextId = subtitleId ? String(subtitleId) : "";
  const prevId = String(state.clip.selectedSubtitleId || "");
  const prevUrl = String(state.clip.selectedSubtitleUrl || "");
  const isDifferentTrack =
    state.clip.subtitleFetchState === "ready" &&
    Boolean(state.clip.bvid && state.clip.cid) &&
    ((Boolean(nextId && prevId) && nextId !== prevId) ||
      normalizeSubtitleUrlForCache(url) !== normalizeSubtitleUrlForCache(prevUrl));
  if (isDifferentTrack) {
    await triggerSubtitleSessionBoundary("source-track-switch");
    if (runId !== undefined) {
      ensureRunActive(runId, state.clip.fetchRunId);
    }
  }
  const source = readClipTrackSource();
  const effectiveForceRefresh =
    forceRefresh ||
    (source.youtubeVideoId !== null &&
      preferTimedtextPot &&
      (await isYoutubeCoarseTranscriptLoaded(source.youtubeVideoId, url)));
  await loadClipTrackBody(
    source,
    { url, lang, runId, subtitleId, forceRefresh: effectiveForceRefresh, preferTimedtextPot },
    {
      onBody: (body) =>
        acceptSubtitle({
          body,
          selectedSubtitleId: nextId || state.clip.selectedSubtitleId,
          selectedSubtitleUrl: url,
          selectedSubtitleLang: lang,
          runId
        })
    }
  );
}

const SECONDARY_TRACK_LOG = {
  cacheHit: "[BILISCRIPT] using cached secondary subtitle",
  cacheMismatch: "[BILISCRIPT] cached secondary subtitle duration mismatch, clearing cache"
};

export async function fetchSubtitleTrackBody(args: LoadSubtitleArgs): Promise<SubtitleBodyItem[]> {
  const runId = args.runId ?? state.clip.fetchRunId;
  if (!args.url) {
    throw new Error("字幕 URL 为空。");
  }
  if (runId !== undefined) {
    ensureRunActive(runId, state.clip.fetchRunId);
  }
  const body = await loadClipTrackBody(readClipTrackSource(), { ...args, runId }, {
    log: SECONDARY_TRACK_LOG
  });
  const sortedBody = sortSubtitleBodyByFrom(body);
  return Array.isArray(sortedBody) ? sortedBody : [];
}

export async function loadSecondarySubtitle(args: LoadSubtitleArgs): Promise<void> {
  const { url, runId = state.clip.fetchRunId, subtitleId = "" } = args;
  if (!url) {
    throw new Error("字幕 URL 为空。");
  }
  if (runId !== undefined) {
    ensureRunActive(runId, state.clip.fetchRunId);
  }
  slot.markSecondaryLoading({ id: subtitleId ? String(subtitleId) : "", url });
  if (isReaderViewOpen()) {
    notifyReaderPresenter({ kind: "rerender" });
  }

  try {
    await loadClipTrackBody(readClipTrackSource(), { ...args, runId, subtitleId }, {
      log: SECONDARY_TRACK_LOG,
      onBody: (body) =>
        acceptSecondarySubtitle({
          body,
          subtitleId: subtitleId ? String(subtitleId) : "",
          subtitleUrl: url,
          runId
        })
    });
  } catch (error) {
    if (!isStaleRunError(error)) {
      slot.markSecondaryError();
      if (isReaderViewOpen()) {
        notifyReaderPresenter({ kind: "rerender" });
      }
    }
    throw error;
  }
}

async function loadAsrFallbackOrNull() {
  try {
    const { loadActiveAsrFallback } = await import("../asr/active-fallback.js");
    return await loadActiveAsrFallback();
  } catch (asrLoadError) {
    logWarn("[BILISCRIPT] asr fallback module load failed; treat as no active transcribe", asrLoadError);
    return null;
  }
}

export { refreshHotComments } from "./core.js";
export {
  createEphemeralCommunityLedger,
  doesCommunityTargetMatchClip,
  ensureSiteCommunitySignals,
  fetchSiteDanmakuWithLedger,
  fetchSiteHotCommentsWithLedger
} from "./site-content-gateway.js";
