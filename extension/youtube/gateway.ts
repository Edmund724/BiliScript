import { clipState } from "../core/state.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import { extractYoutubeVideoId } from "../shared/site.js";
import { isYoutubeShortsPage } from "./broadcast-phase.js";
import type {
  Chapter,
  HotComment,
  HotCommentsResult,
  HotCommentsStatus,
  SubtitleBodyItem,
  SubtitleTrack
} from "../shared/video-dto.js";
import {
  fetchYoutubeCommentsContinuationFromNext,
  fetchYoutubeHotCommentsFromNext
} from "./hot-comments.js";
import {
  captureYoutubeTimedtextPot,
  readYoutubePageSnapshot,
  type ReadYoutubePageSnapshotOptions,
  type YoutubeVideoMetaSnapshot
} from "./main-world-bridge.js";
import {
  YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE,
  YOUTUBE_LIVE_UNSUPPORTED_ERROR_CODE,
  YOUTUBE_NO_SUBTITLES_ERROR_CODE,
  YoutubeSubtitleError,
  fetchYoutubeSubtitleTrackBody,
  extractYoutubeTlangFromUrl,
  hasMatchingYoutubeObservedPot,
  mapYoutubeCaptionTracks,
  normalizeYoutubeTimedtextUrl,
  type YoutubeSubtitleSnapshotInput
} from "./subtitle-fetcher.js";
import {
  clearYoutubeTranslationLanguagesForTests,
  getYoutubeTranslationLanguages,
  setYoutubeTranslationLanguages
} from "../subtitle/youtube-tlang.js";

export {
  YOUTUBE_CAPTIONS_UNAVAILABLE_ERROR_CODE,
  YOUTUBE_LIVE_UNSUPPORTED_ERROR_CODE,
  YOUTUBE_NO_SUBTITLES_ERROR_CODE,
  YoutubeSubtitleError,
  getYoutubeTranslationLanguages
};

export interface YoutubeVideoBundle {
  meta: YoutubeVideoMetaSnapshot;
  tracks: SubtitleTrack[];
  chapters: Chapter[];
}

const snapshotCacheByVideoId = new Map<string, YoutubeVideoMetaSnapshot>();
const coarseTranscriptTrackKeys = new Set<string>();

function buildCoarseTrackKey(videoId: string, trackUrl: string): string {
  const vid = String(videoId || "").trim();
  const normalized = normalizeYoutubeTimedtextUrl(trackUrl);
  if (!vid || !normalized) return "";
  try {
    const parsed = new URL(normalized);
    const lang = (parsed.searchParams.get("lang") || "").trim().toLowerCase();
    const kind = (parsed.searchParams.get("kind") || "").trim().toLowerCase();
    const tlang = (parsed.searchParams.get("tlang") || "").trim().toLowerCase();
    return `${vid}|${lang}|${kind}|${tlang}`;
  } catch {
    return `${vid}|${normalized}`;
  }
}

export function isYoutubeCoarseTranscriptLoaded(videoId: string, trackUrl: string): boolean {
  const key = buildCoarseTrackKey(videoId, trackUrl);
  return key ? coarseTranscriptTrackKeys.has(key) : false;
}

export function clearYoutubeGatewayCacheForTests(): void {
  snapshotCacheByVideoId.clear();
  coarseTranscriptTrackKeys.clear();
  clearYoutubeTranslationLanguagesForTests();
}

export function getCachedYoutubeSnapshot(videoId: string): YoutubeVideoMetaSnapshot | null {
  const key = String(videoId || "").trim();
  return key ? (snapshotCacheByVideoId.get(key) ?? null) : null;
}

export async function fetchYoutubeVideoBundle(
  expectedVideoId?: string,
  options: ReadYoutubePageSnapshotOptions = {}
): Promise<YoutubeVideoBundle> {
  const resolvedExpectedVideoId = expectedVideoId || options.expectedVideoId;
  const snapshot = await readYoutubePageSnapshot({
    ...options,
    ...(resolvedExpectedVideoId !== undefined ? { expectedVideoId: resolvedExpectedVideoId } : {})
  });
  if (snapshot.videoId) {
    snapshotCacheByVideoId.set(snapshot.videoId, snapshot);
    setYoutubeTranslationLanguages(snapshot.videoId, snapshot.translationLanguages);
  }
  const tracks = mapYoutubeCaptionTracks(snapshot.captionTracks);
  return {
    meta: snapshot,
    tracks,
    chapters: snapshot.chapters
  };
}

function extractVideoIdFromTimedtextUrl(trackUrl: string): string {
  const normalized = normalizeYoutubeTimedtextUrl(trackUrl);
  if (!normalized) {
    return "";
  }
  try {
    return (new URL(normalized).searchParams.get("v") || "").trim();
  } catch {
    return "";
  }
}

const BCP47_LANG_CODE_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

function extractKindFromTimedtextUrl(trackUrl: string): string {
  const normalized = normalizeYoutubeTimedtextUrl(trackUrl);
  if (!normalized) return "";
  try {
    return (new URL(normalized).searchParams.get("kind") || "").trim();
  } catch {
    return "";
  }
}

function resolveYoutubeLanguageCode(trackUrl: string, rawLang: string): string {
  const normalized = normalizeYoutubeTimedtextUrl(trackUrl);
  if (normalized) {
    try {
      const fromUrl = (new URL(normalized).searchParams.get("lang") || "").trim();
      if (BCP47_LANG_CODE_RE.test(fromUrl)) {
        return fromUrl;
      }
    } catch {
    }
  }
  const cleanLang = String(rawLang || "").trim();
  return BCP47_LANG_CODE_RE.test(cleanLang) ? cleanLang : "";
}

export async function fetchYoutubeSubtitleBody({
  videoId = "",
  trackUrl,
  lang = "",
  snapshot,
  preferTimedtextPot = false
}: {
  videoId?: string;
  trackUrl: string;
  lang?: string;
  snapshot?: YoutubeSubtitleSnapshotInput | null;
  preferTimedtextPot?: boolean;
}): Promise<SubtitleBodyItem[]> {
  const cleanVideoId = String(videoId || "").trim() || extractVideoIdFromTimedtextUrl(trackUrl);
  const trackKind = extractKindFromTimedtextUrl(trackUrl);
  const languageCode = resolveYoutubeLanguageCode(trackUrl, lang);
  let resolvedSnapshot: YoutubeSubtitleSnapshotInput | null = snapshot ?? null;
  let usedCachedWithPot = false;

  if (!resolvedSnapshot) {
    const cachedSnapshot = getCachedYoutubeSnapshot(cleanVideoId);
    const cachedHasPot = Boolean(
      cachedSnapshot &&
        hasMatchingYoutubeObservedPot(
          cachedSnapshot.observedTimedtextUrls,
          cleanVideoId || cachedSnapshot.videoId,
          languageCode,
          trackKind
        )
    );
    if (cachedSnapshot && cachedHasPot) {
      resolvedSnapshot = cachedSnapshot;
      usedCachedWithPot = true;
    } else if (cleanVideoId) {
      try {
        const fresh = await readYoutubePageSnapshot({ expectedVideoId: cleanVideoId });
        if (fresh.videoId) {
          snapshotCacheByVideoId.set(fresh.videoId, fresh);
          setYoutubeTranslationLanguages(fresh.videoId, fresh.translationLanguages);
        }
        resolvedSnapshot = fresh;
      } catch {
        resolvedSnapshot = cachedSnapshot;
      }
    } else {
      resolvedSnapshot = cachedSnapshot;
    }
  }

  const effectiveVideoId = cleanVideoId || resolvedSnapshot?.videoId || "";
  const capturePot =
    !snapshot && effectiveVideoId
      ? () =>
          captureYoutubeTimedtextPot({
            expectedVideoId: effectiveVideoId,
            languageCode,
            kind: trackKind
          })
      : undefined;

  try {
    const result = await fetchYoutubeSubtitleTrackBody({
      trackUrl,
      videoId: effectiveVideoId,
      languageCode,
      snapshot: resolvedSnapshot,
      preferTimedtextPot: preferTimedtextPot || Boolean(extractYoutubeTlangFromUrl(trackUrl)),
      ...(capturePot !== undefined ? { capturePot } : {})
    });
    if (result.capturedTimedtextUrls && result.capturedTimedtextUrls.length > 0 && effectiveVideoId) {
      const cached = snapshotCacheByVideoId.get(effectiveVideoId);
      if (cached) {
        const merged = Array.from(
          new Set([...cached.observedTimedtextUrls, ...result.capturedTimedtextUrls])
        );
        snapshotCacheByVideoId.set(effectiveVideoId, { ...cached, observedTimedtextUrls: merged });
      }
    }
    const coarseKey = buildCoarseTrackKey(effectiveVideoId, trackUrl);
    if (coarseKey) {
      if (result.tier === "get_panel") {
        coarseTranscriptTrackKeys.add(coarseKey);
      } else {
        coarseTranscriptTrackKeys.delete(coarseKey);
      }
    }
    return result.items;
  } catch (error) {
    if (!snapshot && usedCachedWithPot && cleanVideoId) {
      snapshotCacheByVideoId.delete(cleanVideoId);
    }
    throw error;
  }
}

export async function fetchYoutubeHotCommentsResult(
  count = 20,
  options: { videoId?: string; snapshot?: YoutubeVideoMetaSnapshot | null } = {}
): Promise<HotCommentsResult> {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (!safeCount) {
    return { comments: [], status: "empty" };
  }

  const cleanVideoId = String(options.videoId || "").trim() || extractYoutubeVideoId();
  let resolvedSnapshot: YoutubeVideoMetaSnapshot | null = options.snapshot ?? null;
  let snapshotError: string | undefined;
  if (!resolvedSnapshot) {
    const cached = getCachedYoutubeSnapshot(cleanVideoId);
    if (cached && (cached.commentsContinuation || cached.commentsDisabled)) {
      resolvedSnapshot = cached;
    } else if (cleanVideoId) {
      try {
        const fresh = await readYoutubePageSnapshot({ expectedVideoId: cleanVideoId });
        if (fresh.videoId) {
          snapshotCacheByVideoId.set(fresh.videoId, fresh);
          setYoutubeTranslationLanguages(fresh.videoId, fresh.translationLanguages);
        }
        resolvedSnapshot = fresh;
      } catch (error) {
        snapshotError = getErrorMessage(error);
        resolvedSnapshot = cached;
      }
    } else {
      resolvedSnapshot = cached;
    }
  }

  if (!resolvedSnapshot) {
    return snapshotError
      ? { comments: [], status: "fetch_failed", error: snapshotError }
      : { comments: [], status: "empty" };
  }

  if (resolvedSnapshot.commentsDisabled) {
    return { comments: [], status: "empty", disabled: true };
  }

  if (!resolvedSnapshot.innertubeContext) {
    return { comments: [], status: "empty" };
  }

  let continuation = resolvedSnapshot.commentsContinuation;
  if (!continuation && isYoutubeShortsPage(typeof location !== "undefined" ? location.href : "")) {
    const targetVideoId = cleanVideoId || resolvedSnapshot.videoId;
    if (!targetVideoId) {
      return { comments: [], status: "empty" };
    }
    try {
      const resolved = await fetchYoutubeCommentsContinuationFromNext({
        innertubeContext: resolvedSnapshot.innertubeContext,
        innertubeApiKey: resolvedSnapshot.innertubeApiKey,
        videoId: targetVideoId
      });
      if (resolved.disabled) {
        return { comments: [], status: "empty", disabled: true };
      }
      if (!resolved.continuation) {
        return { comments: [], status: "empty" };
      }
      continuation = resolved.continuation;
      const cached = snapshotCacheByVideoId.get(targetVideoId);
      if (cached) {
        snapshotCacheByVideoId.set(targetVideoId, {
          ...cached,
          commentsContinuation: continuation,
          commentsDisabled: false
        });
      }
    } catch (error) {
      return {
        comments: [],
        status: "fetch_failed",
        error: getErrorMessage(error)
      };
    }
  }

  try {
    const comments = await fetchYoutubeHotCommentsFromNext({
      innertubeContext: resolvedSnapshot.innertubeContext,
      innertubeApiKey: resolvedSnapshot.innertubeApiKey,
      commentsContinuation: continuation,
      limit: safeCount
    });
    return {
      comments,
      status: comments.length > 0 ? "present" : "empty"
    };
  } catch (error) {
    return {
      comments: [],
      status: "fetch_failed",
      error: getErrorMessage(error)
    };
  }
}

export async function fetchYoutubeHotComments(
  count = 20,
  options: { videoId?: string; snapshot?: YoutubeVideoMetaSnapshot | null } = {}
): Promise<HotComment[]> {
  const outcome = await fetchYoutubeHotCommentsResult(count, options);
  if (outcome.status === "fetch_failed" && outcome.error) {
    throw new Error(outcome.error);
  }
  return outcome.comments;
}

export async function fetchYoutubeHotCommentsWithLedger(
  videoId = ""
): Promise<{ comments: HotComment[]; status: HotCommentsStatus; note?: string }> {
  const outcome = await fetchYoutubeHotCommentsResult(20, { videoId });
  clipState.setHotComments(outcome.comments);
  clipState.setHotCommentsStatus(outcome.status);
  return {
    comments: outcome.comments,
    status: outcome.status,
    ...(outcome.error ? { note: outcome.error } : {})
  };
}
