import { decodeBiliEpisodeStorageKey } from "@biliscript/reader/shared/site";
import { state } from "@biliscript/reader/state/page-state";
import { getRuntimeVideoElement } from "./video-probe.js";
import { contentFetchJson } from "./content-transport.js";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import type { HotComment, HotCommentsResult } from "@biliscript/core/bilibili/bili-api-shared";
import {
  CHEESE_REPLY_TYPE,
  DEFAULT_REPLY_TYPE,
  fetchHotCommentsJson,
  fetchHotCommentsResultJson
} from "@biliscript/core/bilibili/hot-comments";
import { fetchSubtitleBodyJson } from "@biliscript/core/bilibili/video-api";
export {
  CHEESE_REPLY_TYPE,
  DEFAULT_REPLY_TYPE,
  fetchHotCommentsJson,
  fetchHotCommentsResultJson
} from "@biliscript/core/bilibili/hot-comments";
export type { FetchHotCommentsOptions } from "@biliscript/core/bilibili/hot-comments";
export type { HotComment, HotCommentsResult, HotCommentsStatus } from "@biliscript/core/bilibili/bili-api-shared";
export {
  fetchBiliTargetMeta,
  fetchBiliTargetUnit,
  fetchVideoMeta,
  fetchVideoMetaByAid,
  fetchVideoTags,
  fetchSubtitleBundle,
  fetchSubtitleBodyJson,
  formatBiliSubtitleAccessBlockerMessage,
  resolveBiliTargetUnit,
  resolveVideoPageFromMeta,
  VIDEO_TAGS_TIMEOUT_MS
} from "@biliscript/core/bilibili/video-api";
export type {
  VideoPage,
  VideoPageQuery,
  VideoMetaLike,
  ResolvedVideoPage,
  ResolvedBiliTargetUnit,
  FetchBiliTargetUnitOptions,
  VideoMeta,
  VideoTagsResult,
  FetchVideoMetaOptions,
  FetchSubtitleBundleParams,
  VideoTagsStatus,
  SubtitleTrackOrigin,
  SubtitleTrack,
  Chapter
} from "@biliscript/core/bilibili/video-api";

declare global {
  interface Window {
    __INITIAL_STATE__?: { aid?: unknown };
  }
}

export { bgFetchJson, isBiliUrl } from "./bg-transport.js";
export { contentFetchJson } from "./content-transport.js";
export type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";

export function getCurrentAid(): number {
  let aid = Number(state.clip.aid) || 0;
  if (!aid && typeof window !== "undefined") {
    try {
      aid = Number(window.__INITIAL_STATE__?.aid) || 0;
    } catch {}
  }
  return aid;
}

export function readRuntimeVideoDuration(): number {
  const video = getRuntimeVideoElement();
  const duration = Number(video?.duration);
  if (Number.isFinite(duration) && duration > 0) {
    return duration;
  }
  return 0;
}

export async function fetchSubtitleBody<T = unknown>(url: string): Promise<{ body: T[] }> {
  const body = await fetchSubtitleBodyJson<T>(contentFetchJson, url);
  return { body };
}

export function resolveCurrentHotCommentTarget(): { oid: number; replyType: number } {
  if (state.clip.contentKind === "cheese") {
    const epId =
      Number(state.clip.epId) || Number(decodeBiliEpisodeStorageKey(state.clip.bvid)?.epId) || 0;
    return { oid: epId, replyType: CHEESE_REPLY_TYPE };
  }
  return { oid: getCurrentAid(), replyType: DEFAULT_REPLY_TYPE };
}

function buildHotCommentOpts(
  replyType: number,
  options: { includeHighLikedReplies?: boolean; authorMid?: string | number } = {}
) {
  const authorMid = options.authorMid ?? (state.clip.authorMid || undefined);
  return {
    replyType,
    ...(options.includeHighLikedReplies ? { includeHighLikedReplies: true } : {}),
    ...(authorMid !== undefined ? { authorMid } : {})
  };
}

export async function fetchHotComments(
  count = 20,
  options: { includeHighLikedReplies?: boolean; authorMid?: string | number } = {}
): Promise<HotComment[]> {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  const target = resolveCurrentHotCommentTarget();
  if (!safeCount || !target.oid) {
    return [];
  }
  return fetchHotCommentsJson(contentFetchJson, target.oid, safeCount, buildHotCommentOpts(target.replyType, options));
}

export async function fetchHotCommentsResult(
  count = 20,
  options: { includeHighLikedReplies?: boolean; authorMid?: string | number } = {}
): Promise<HotCommentsResult> {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (!safeCount) {
    return { comments: [], status: "empty" };
  }
  const target = resolveCurrentHotCommentTarget();
  if (!target.oid) {
    return {
      comments: [],
      status: "fetch_failed",
      error: target.replyType === CHEESE_REPLY_TYPE ? "无法获取课程 epId" : "无法获取视频 aid"
    };
  }
  return fetchHotCommentsResultJson(contentFetchJson, target.oid, safeCount, buildHotCommentOpts(target.replyType, options));
}
