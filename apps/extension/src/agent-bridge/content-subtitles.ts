import { state } from "@biliscript/reader/state/page-state";
import { getAsrFailureNotice } from "@biliscript/core/settings/asr-failure-notice";
import {
  buildCanonicalVideoUrl,
  extractBvid,
  extractPageIndex,
  parseBiliUrlTarget
} from "../bilibili/video-id-shared.js";
import {
  decodeBiliEpisodeStorageKey,
  detectActiveSite,
  encodeBiliEpisodeStorageKey,
  extractYoutubeVideoId,
  type SiteId
} from "@biliscript/reader/shared/site";
import {
  YOUTUBE_BROADCAST_RESTRICTED_MESSAGE,
  isYoutubeBroadcastRestricted
} from "../youtube/broadcast-phase.js";
import {
  findSelectedSubtitleTrack,
  resolveEvidenceSubtitleSource
} from "@biliscript/core/shared/provenance";
import {
  normalizeHotCommentsStatus,
  normalizeVideoTags,
  normalizeVideoTagsStatus
} from "@biliscript/core/shared/video-dto";
import {
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  isSameVideoRef,
  toLegacyVideoStoragePair,
  type VideoRef
} from "@biliscript/core/shared/video-ref";
import { loadAsrSubtitle } from "../asr/asr-trigger.js";
import { kickSubtitleFetch } from "../subtitle/kick-subtitle-fetch.js";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { normalizeHotComments } from "@biliscript/core/bilibili/bili-api-shared";
import { fetchYoutubeHotCommentsResult, fetchYoutubeVideoBundle } from "../youtube/gateway.js";
import type {
  AgentBridgeContentCommentsResult,
  AgentBridgeContentSubtitlesResult,
  AgentBridgeRemoteTarget,
  AgentBridgeSubtitleItem,
  AgentBridgeVideo
} from "./protocol.js";
import { createBridgeError } from "./error-meta.js";

function resolveActiveSite(): SiteId {
  return state.clip.site === "youtube" || detectActiveSite() === "youtube" ? "youtube" : "bilibili";
}

function parseCurrentClipVideoRef(): VideoRef | null {
  return fromLegacyVideoStoragePair({
    site: state.clip.site,
    bvid: state.clip.bvid,
    cid: state.clip.cid
  });
}

function isCurrentBiliClip(currentBvid: string): boolean {
  if (!currentBvid) {
    return false;
  }
  const pageTarget = parseBiliUrlTarget(location.href);
  if (!pageTarget) {
    return currentBvid === extractBvid(location.href) && state.clip.pageIndex === extractPageIndex(location.href);
  }
  switch (pageTarget.kind) {
    case "ugc":
      return currentBvid === pageTarget.bvid && state.clip.pageIndex === extractPageIndex(location.href);
    case "ugc-av":
      return (
        (state.clip.aid === pageTarget.aid || currentBvid === `av${pageTarget.aid}`) &&
        state.clip.pageIndex === extractPageIndex(location.href)
      );
    case "bangumi":
    case "cheese": {
      const decoded = decodeBiliEpisodeStorageKey(currentBvid);
      const effectiveKind = decoded?.kind ?? state.clip.contentKind;
      if (effectiveKind !== pageTarget.kind) {
        return false;
      }
      if (pageTarget.targetType === "ep") {
        const expectedKey = encodeBiliEpisodeStorageKey(pageTarget.kind, pageTarget.id);
        return state.clip.epId === pageTarget.id || (Boolean(expectedKey) && currentBvid === expectedKey);
      }
      if (state.clip.seasonId) {
        return state.clip.seasonId === pageTarget.id;
      }
      return Boolean(state.clip.epId || decoded?.epId);
    }
    default: {
      const _exhaustive: never = pageTarget;
      return _exhaustive;
    }
  }
}

function isCurrentClip(): boolean {
  const activeSite = resolveActiveSite();
  const ref = parseCurrentClipVideoRef();
  if (ref) {
    switch (ref.site) {
      case "youtube": {
        if (activeSite !== "youtube") {
          return false;
        }
        const pageRef = createYoutubeVideoRef(extractYoutubeVideoId(location.href));
        return pageRef !== null && isSameVideoRef(ref, pageRef);
      }
      case "bilibili":
        return activeSite === "bilibili" && isCurrentBiliClip(ref.bvid);
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  switch (activeSite) {
    case "youtube":
      return false;
    case "bilibili":
      return state.clip.site === "bilibili" && isCurrentBiliClip(state.clip.bvid);
    default: {
      const _exhaustive: never = activeSite;
      return _exhaustive;
    }
  }
}

function assertBridgeTarget(target: AgentBridgeRemoteTarget): void {
  const ref = parseCurrentClipVideoRef();
  const pair = ref && toLegacyVideoStoragePair(ref);
  const pageIndex = target.site === "youtube" ? 1 : state.clip.pageIndex;
  if (!isCurrentClip() || ref?.site !== target.site || pair?.bvid !== target.bvid ||
      pair.cid !== target.cid || pageIndex !== target.pageIndex) {
    throw createBridgeError("标签页视频或分 P 已变化，请重新指定视频。", "INVALID_URL");
  }
}

export async function withBridgeTarget<T>(
  target: AgentBridgeRemoteTarget | undefined,
  read: () => Promise<T>
): Promise<T> {
  if (!target) return read();
  assertBridgeTarget(target);
  try {
    return await read();
  } finally {
    assertBridgeTarget(target);
  }
}

function buildBiliExtraVideoFields(bvid: string): Pick<AgentBridgeVideo, "url" | "contentKind" | "epId" | "seasonId" | "isPreview"> {
  const decoded = decodeBiliEpisodeStorageKey(bvid);
  const contentKind = decoded?.kind ?? state.clip.contentKind;
  const epId = state.clip.epId || decoded?.epId || "";
  const seasonId = state.clip.seasonId || "";
  const url = buildCanonicalVideoUrl(bvid, contentKind === "ugc" ? state.clip.pageIndex : 1, "bilibili");
  return {
    ...(url ? { url } : {}),
    ...(contentKind !== "ugc" ? { contentKind } : {}),
    ...(epId ? { epId } : {}),
    ...(seasonId ? { seasonId } : {}),
    ...(state.clip.isPreview ? { isPreview: true } : {})
  };
}

function buildClipVideoSnapshot(): AgentBridgeVideo {
  const ref = parseCurrentClipVideoRef();
  const duration = Number(state.clip.videoDuration);
  const safeDuration = Number.isFinite(duration) && duration >= 0 ? duration : 0;
  const biliTags = normalizeVideoTags(state.clip.tags);
  const biliTagsStatus = normalizeVideoTagsStatus(state.clip.tagsStatus, "bilibili", biliTags);
  if (ref) {
    const pair = toLegacyVideoStoragePair(ref);
    switch (ref.site) {
      case "youtube":
        return {
          site: "youtube",
          bvid: pair.bvid,
          aid: "",
          cid: pair.cid,
          title: state.clip.title,
          author: state.clip.author,
          description: state.clip.description,
          uploadDate: state.clip.uploadDate,
          duration: safeDuration,
          page: 1,
          pageCount: 1,
          tags: [],
          tagsStatus: "unsupported"
        };
      case "bilibili":
        return {
          site: "bilibili",
          bvid: pair.bvid,
          aid: state.clip.aid,
          cid: pair.cid,
          ...buildBiliExtraVideoFields(pair.bvid),
          title: state.clip.title,
          author: state.clip.author,
          description: state.clip.description,
          uploadDate: state.clip.uploadDate,
          duration: safeDuration,
          page: state.clip.pageIndex,
          pageCount: state.clip.pageCount,
          tags: biliTags,
          tagsStatus: biliTagsStatus
        };
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  const site = state.clip.site;
  switch (site) {
    case "youtube":
      return {
        site: "youtube",
        bvid: state.clip.bvid,
        aid: "",
        cid: state.clip.cid,
        title: state.clip.title,
        author: state.clip.author,
        description: state.clip.description,
        uploadDate: state.clip.uploadDate,
        duration: safeDuration,
        page: 1,
        pageCount: 1,
        tags: [],
        tagsStatus: "unsupported"
      };
    case "bilibili":
      return {
        site: "bilibili",
        bvid: state.clip.bvid,
        aid: state.clip.aid,
        cid: state.clip.cid,
        ...buildBiliExtraVideoFields(state.clip.bvid),
        title: state.clip.title,
        author: state.clip.author,
        description: state.clip.description,
        uploadDate: state.clip.uploadDate,
        duration: safeDuration,
        page: state.clip.pageIndex,
        pageCount: state.clip.pageCount,
        tags: biliTags,
        tagsStatus: biliTagsStatus
      };
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

function readReadySubtitles(): AgentBridgeContentSubtitlesResult | null {
  const aiBody =
    state.clip.aiSubtitleBody.length > 0 ? state.clip.aiSubtitleBody : state.clip.subtitleBody;
  if (!isCurrentClip() || !aiBody.length) return null;
  const items: AgentBridgeSubtitleItem[] = normalizeSubtitleItems(aiBody).map((item) => ({
    from: Number(item.from) || 0,
    to: Number(item.to) || Number(item.from) || 0,
    content: String(item.content || "").trim()
  }));
  if (!items.length) return null;
  const video = buildClipVideoSnapshot();
  const ref = parseCurrentClipVideoRef();
  const site: SiteId = ref ? ref.site : state.clip.site;
  let pageIndex: number;
  let sourceSite: "youtube" | "bilibili";
  switch (site) {
    case "youtube":
      pageIndex = 1;
      sourceSite = "youtube";
      break;
    case "bilibili":
      pageIndex = state.clip.pageIndex;
      sourceSite = "bilibili";
      break;
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
  const selectedTrack = findSelectedSubtitleTrack(state.clip.subtitles, {
    id: state.clip.selectedSubtitleId,
    url: state.clip.selectedSubtitleUrl
  });
  const subtitleSource = resolveEvidenceSubtitleSource({
    track: selectedTrack,
    trackId: state.clip.selectedSubtitleId,
    trackUrl: state.clip.selectedSubtitleUrl,
    language: state.clip.selectedSubtitleLang,
    site,
    hasSubtitles: items.length > 0
  });
  return {
    site,
    bvid: video.bvid,
    cid: video.cid,
    pageIndex,
    video,
    chapters: state.clip.chapters.map((chapter) => ({
      title: String(chapter.title || ""),
      from: Number(chapter.from) || 0,
      to: Number(chapter.to) || 0,
      source: sourceSite
    })),
    subtitle: {
      source: state.clip.selectedSubtitleId === "asr" ? "asr" : sourceSite,
      trackId: state.clip.selectedSubtitleId,
      language: state.clip.selectedSubtitleLang || "unknown",
      items
    },
    subtitleSource
  };
}

function noSubtitleError(): Error {
  if (
    resolveActiveSite() === "youtube" &&
    isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)
  ) {
    return createBridgeError(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE, "INTERNAL_ERROR");
  }
  const notice = getAsrFailureNotice(state.clip.noSubtitleReason);
  const message = [
    "当前视频无可用字幕。",
    notice.cause,
    notice.remedyText,
    state.clip.noSubtitleDetail
  ].filter(Boolean).join(" ");
  return createBridgeError(message, "NO_SUBTITLE", {
    ...(state.clip.noSubtitleReason ? { reason: state.clip.noSubtitleReason } : {})
  });
}

export const WAIT_FOR_SUBTITLES_TIMEOUT_MS = 30_000;

async function waitForSubtitles(
  timeoutMs = WAIT_FOR_SUBTITLES_TIMEOUT_MS, remote?: AgentBridgeRemoteTarget
): Promise<AgentBridgeContentSubtitlesResult> {
  const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
  while (true) {
    if (remote) assertBridgeTarget(remote);
    const ready = readReadySubtitles();
    if (ready) return ready;
    if (!isCurrentClip() || state.clip.subtitleFetchState === "error" || state.clip.subtitleFetchState === "empty") {
      throw noSubtitleError();
    }
    if (Date.now() >= deadline) {
      throw createBridgeError("等待字幕抓取超时，请稍后重试。", "TIMEOUT");
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

export function getAgentBridgeSubtitles(
  options: { timeoutMs?: number; remote?: AgentBridgeRemoteTarget } = {}
): Promise<AgentBridgeContentSubtitlesResult> {
  return withBridgeTarget(options.remote, () => readBridgeSubtitles(options.timeoutMs, options.remote));
}

async function readBridgeSubtitles(
  timeoutMs: number | undefined, remote?: AgentBridgeRemoteTarget
): Promise<AgentBridgeContentSubtitlesResult> {
  if (
    resolveActiveSite() === "youtube" &&
    isCurrentClip() &&
    isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)
  ) {
    throw new Error(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
  }
  const ready = readReadySubtitles();
  if (ready) return ready;

  if (!isCurrentClip() || state.clip.subtitleFetchState !== "loading") {
    if (remote && !remote.allowTranscribe) {
      throw createBridgeError("当前页面没有已就绪的字幕，远程只读请求不会启动自动转写。", "NO_SUBTITLE");
    }
    const started = await kickSubtitleFetch((chain) => {
      if (remote) assertBridgeTarget(remote);
      return chain.refreshClip();
    }, { awaitVideoMetadata: true });
    if (!started) throw new Error("字幕抓取模块加载失败，请刷新视频标签页后重试");
    const completed = readReadySubtitles();
    if (completed) return completed;
    throw noSubtitleError();
  }
  return waitForSubtitles(timeoutMs, remote);
}

export async function transcribeAgentBridgeSubtitles(
  options: { force?: boolean } = {}
): Promise<AgentBridgeContentSubtitlesResult> {
  if (
    resolveActiveSite() === "youtube" &&
    isCurrentClip() &&
    isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)
  ) {
    throw new Error(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
  }
  if (!isCurrentClip()) {
    const started = await kickSubtitleFetch((chain) => chain.refreshClip(), {
      awaitVideoMetadata: true
    });
    if (!started) throw new Error("字幕抓取模块加载失败，请刷新视频标签页后重试");
  }
  if (
    resolveActiveSite() === "youtube" &&
    isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)
  ) {
    throw new Error(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
  }
  await loadAsrSubtitle({
    runId: state.clip.fetchRunId,
    allowTranscribe: true,
    ...(options.force ? { force: true } : {})
  });
  if (state.clip.asrPartial) {
    throw createBridgeError("部分音频分片转写失败，请在视频页核对已有进度。", "INTERNAL_ERROR");
  }
  const completed = readReadySubtitles();
  if (completed) return completed;
  throw noSubtitleError();
}

export async function getAgentBridgeComments(limit = 20): Promise<AgentBridgeContentCommentsResult> {
  const site = resolveActiveSite();
  switch (site) {
    case "bilibili": {
      const comments = normalizeHotComments(state.clip.hotComments, state.clip.hotComments.length);
      const commentsStatus = normalizeHotCommentsStatus(
        state.clip.hotCommentsStatus,
        comments,
        state.clip.hotCommentsNotice
      );
      return {
        site: "bilibili",
        video: buildClipVideoSnapshot(),
        comments,
        commentsStatus,
        ...(commentsStatus === "fetch_failed" && state.clip.hotCommentsNotice
          ? { commentsError: state.clip.hotCommentsNotice }
          : {})
      };
    }
    case "youtube": {
      const ytRef =
        createYoutubeVideoRef(extractYoutubeVideoId(location.href)) ??
        fromLegacyVideoStoragePair({ site: "youtube", bvid: state.clip.bvid });
      if (!ytRef || ytRef.site !== "youtube") {
        throw createBridgeError("当前标签页不是有效的 YouTube 视频页", "INVALID_URL");
      }
      const videoId = ytRef.videoId;

      let video: AgentBridgeVideo;
      let snapshot = null;
      if (isCurrentClip() && isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)) {
        throw new Error(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
      }
      if (isCurrentClip() && state.clip.title) {
        video = buildClipVideoSnapshot();
      } else {
        const bundle = await fetchYoutubeVideoBundle(videoId);
        if (isYoutubeBroadcastRestricted(bundle.meta.broadcastPhase)) {
          throw new Error(YOUTUBE_BROADCAST_RESTRICTED_MESSAGE);
        }
        snapshot = bundle.meta;
        const resolvedRef = createYoutubeVideoRef(bundle.meta.videoId) ?? ytRef;
        const pair = toLegacyVideoStoragePair(resolvedRef);
        video = {
          site: "youtube",
          bvid: pair.bvid,
          aid: "",
          cid: pair.cid,
          title: bundle.meta.title || document.title.replace(/\s*-\s*YouTube$/i, "").trim(),
          author: bundle.meta.author || "",
          description: bundle.meta.description || "",
          uploadDate: bundle.meta.publishDate || "",
          duration: Number.isFinite(bundle.meta.duration) && bundle.meta.duration >= 0 ? bundle.meta.duration : 0,
          page: 1,
          pageCount: 1,
          tags: [],
          tagsStatus: "unsupported"
        };
      }

      if (isCurrentClip() && state.clip.hotComments.length > 0) {
        const comments = normalizeHotComments(state.clip.hotComments, limit);
        return {
          site: "youtube",
          video,
          comments,
          commentsStatus: comments.length > 0 ? "present" : "empty"
        };
      }

      const outcome = await fetchYoutubeHotCommentsResult(limit, { videoId, snapshot });
      const comments = normalizeHotComments(outcome.comments, limit);
      return {
        site: "youtube",
        video,
        comments,
        commentsStatus: normalizeHotCommentsStatus(outcome.status, comments, outcome.error),
        ...(outcome.error ? { commentsError: outcome.error } : {})
      };
    }
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}
