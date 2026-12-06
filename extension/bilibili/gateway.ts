import { getErrorMessage } from "../shared/error-helpers.js";
import { decodeBiliEpisodeStorageKey } from "../shared/site.js";
import { state, clipState } from "../core/state.js";
import { getRuntimeVideoElement } from "./video-probe.js";
import { contentFetchJson } from "./content-transport.js";
import type { JsonTransport } from "./gateway-core.js";
import { isHotCommentsDisabledError, type HotComment, type HotCommentsResult, type HotCommentsStatus } from "./bili-api-shared.js";
import {
  CHEESE_REPLY_TYPE,
  DEFAULT_REPLY_TYPE,
  fetchHotCommentsJson,
  fetchHotCommentsResultJson
} from "./hot-comments.js";
import { fetchSubtitleBodyJson } from "./video-api.js";
export {
  CHEESE_REPLY_TYPE,
  DEFAULT_REPLY_TYPE,
  fetchHotCommentsJson,
  fetchHotCommentsResultJson
} from "./hot-comments.js";
export type { FetchHotCommentsOptions } from "./hot-comments.js";
export type { HotComment, HotCommentsResult, HotCommentsStatus } from "./bili-api-shared.js";
export {
  fetchBiliTargetMeta,
  fetchVideoMeta,
  fetchVideoMetaByAid,
  fetchVideoTags,
  fetchSubtitleBundle,
  fetchSubtitleBodyJson,
  resolveVideoPageFromMeta,
  VIDEO_TAGS_TIMEOUT_MS
} from "./video-api.js";
export type {
  VideoPage,
  VideoPageQuery,
  VideoMetaLike,
  ResolvedVideoPage,
  VideoMeta,
  VideoTagsResult,
  FetchVideoMetaOptions,
  FetchSubtitleBundleParams,
  VideoTagsStatus,
  SubtitleTrackOrigin,
  SubtitleTrack,
  Chapter
} from "./video-api.js";

declare global {
  interface Window {
    __INITIAL_STATE__?: { aid?: unknown };
  }
}

export { bgFetchJson, isBiliUrl } from "./gateway-core.js";
export { contentFetchJson } from "./content-transport.js";
export type { JsonTransport } from "./gateway-core.js";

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

export interface HotCommentsWithLedgerDeps {
  clipState?: {
    setHotComments(comments: HotComment[]): void;
    setHotCommentsStatus?(status: HotCommentsStatus): void;
  };
  getCurrentAid?: () => number;
  fetchHotComments?: (count: number) => Promise<HotComment[]>;
  limit?: number;
  includeHighLikedReplies?: boolean;
}

export interface HotCommentsWithLedgerOutcome {
  comments: HotComment[];
  status: HotCommentsStatus;
  note?: string;
  disabled?: boolean;
}

export async function fetchHotCommentsWithLedger(
  deps: HotCommentsWithLedgerDeps = {}
): Promise<HotCommentsWithLedgerOutcome> {
  const ledger = deps.clipState || clipState;
  const target = deps.getCurrentAid
    ? { oid: deps.getCurrentAid(), replyType: DEFAULT_REPLY_TYPE }
    : resolveCurrentHotCommentTarget();
  const fetchComments =
    deps.fetchHotComments ||
    ((count: number) =>
      fetchHotComments(count, {
        ...(deps.includeHighLikedReplies ? { includeHighLikedReplies: true } : {})
      }));
  const limit = deps.limit ?? 20;
  try {
    if (!target.oid) {
      const missingNote =
        target.replyType === CHEESE_REPLY_TYPE ? "无法获取课程 epId" : "无法获取视频 aid";
      ledger.setHotComments([]);
      ledger.setHotCommentsStatus?.("fetch_failed");
      return { comments: [], status: "fetch_failed", note: missingNote };
    }
    const comments = await fetchComments(limit);
    const status: HotCommentsStatus = comments.length > 0 ? "present" : "empty";
    ledger.setHotComments(comments);
    ledger.setHotCommentsStatus?.(status);
    return { comments, status };
  } catch (error) {
    if (isHotCommentsDisabledError(error)) {
      ledger.setHotComments([]);
      ledger.setHotCommentsStatus?.("empty");
      return { comments: [], status: "empty", disabled: true };
    }
    ledger.setHotComments([]);
    ledger.setHotCommentsStatus?.("fetch_failed");
    return { comments: [], status: "fetch_failed", note: getErrorMessage(error) };
  }
}
