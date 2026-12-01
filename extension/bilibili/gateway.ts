import { getErrorMessage } from "../shared/error-helpers.js";
import { state, clipState } from "../core/state.js";
import { getRuntimeVideoElement } from "./video-probe.js";
import { contentFetchJson } from "./content-transport.js";
import type { JsonTransport } from "./gateway-core.js";
import type { HotComment, HotCommentsResult, HotCommentsStatus } from "./bili-api-shared.js";
import { fetchHotCommentsJson, fetchHotCommentsResultJson } from "./hot-comments.js";
import { fetchSubtitleBodyJson } from "./video-api.js";
export { fetchHotCommentsJson, fetchHotCommentsResultJson } from "./hot-comments.js";
export type { HotComment, HotCommentsResult, HotCommentsStatus } from "./bili-api-shared.js";
export {
  fetchVideoMeta,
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

export async function fetchHotComments(count = 20): Promise<HotComment[]> {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (!safeCount) {
    return [];
  }

  const aid = getCurrentAid();
  if (!aid) {
    return [];
  }

  return fetchHotCommentsJson(contentFetchJson, aid, safeCount);
}

export async function fetchHotCommentsResult(count = 20): Promise<HotCommentsResult> {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (!safeCount) {
    return { comments: [], status: "empty" };
  }
  const aid = getCurrentAid();
  if (!aid) {
    return { comments: [], status: "fetch_failed", error: "无法获取视频 aid" };
  }
  return fetchHotCommentsResultJson(contentFetchJson, aid, safeCount);
}

export interface HotCommentsWithLedgerDeps {
  clipState?: {
    setHotComments(comments: HotComment[]): void;
    setHotCommentsStatus?(status: HotCommentsStatus): void;
  };
  getCurrentAid?: () => number;
  fetchHotComments?: (count: number) => Promise<HotComment[]>;
  limit?: number;
}

export interface HotCommentsWithLedgerOutcome {
  comments: HotComment[];
  status: HotCommentsStatus;
  note?: string;
}

export async function fetchHotCommentsWithLedger(
  deps: HotCommentsWithLedgerDeps = {}
): Promise<HotCommentsWithLedgerOutcome> {
  const ledger = deps.clipState || clipState;
  const aidOf = deps.getCurrentAid || getCurrentAid;
  const fetchComments = deps.fetchHotComments || fetchHotComments;
  const limit = deps.limit ?? 20;
  try {
    if (!aidOf()) {
      ledger.setHotComments([]);
      ledger.setHotCommentsStatus?.("fetch_failed");
      return { comments: [], status: "fetch_failed", note: "无法获取视频 aid" };
    }
    const comments = await fetchComments(limit);
    const status: HotCommentsStatus = comments.length > 0 ? "present" : "empty";
    ledger.setHotComments(comments);
    ledger.setHotCommentsStatus?.(status);
    return { comments, status };
  } catch (error) {
    ledger.setHotComments([]);
    ledger.setHotCommentsStatus?.("fetch_failed");
    return { comments: [], status: "fetch_failed", note: getErrorMessage(error) };
  }
}
