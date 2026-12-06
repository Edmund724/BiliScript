import { buildAiContextRef } from "../ai/conversation.js";
import type { AiContext } from "../ai/types.js";
import { extractVideoId } from "../bilibili/video-id-shared.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId } from "../shared/site.js";
import {
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  isSameVideoRef
} from "../shared/video-ref.js";
import {
  normalizeHotCommentsStatus,
  type HotCommentsResult
} from "../shared/video-dto.js";
import {
  createReaderContextPayload,
  computeContextStateSignature
} from "./context-payload.js";
import { DEFAULT_SETTINGS, type Settings } from "./defaults.js";
import type { ClipState, HotComment } from "./state.js";

export type ContextFetchPayload = AiContext | { unchanged: true };

export type ContextFetchOutcome =
  | { kind: "no-tab" }
  | { kind: "payload"; tabUrl: string; payload: ContextFetchPayload }
  | { kind: "error"; tabUrl?: string; error: unknown };

export interface ContextFetchOptions {
  forceRefresh: boolean;
  ifSignature: string;
}

export type ContextFetch = (opts: ContextFetchOptions) => Promise<ContextFetchOutcome>;

export type ContextFetchHotCommentsResult = HotComment[] | HotCommentsResult;

export interface InProcessContextFetchDeps {
  clip?: () => Partial<ClipState>;
  settings?: () => Partial<Settings>;
  url?: () => string;
  fetchHotComments?: () => Promise<ContextFetchHotCommentsResult>;
  verifyPageIdentity?: boolean;
}

function normalizeFetchedHotComments(
  raw: ContextFetchHotCommentsResult
): HotCommentsResult {
  if (Array.isArray(raw)) {
    return {
      comments: raw,
      status: raw.length > 0 ? "present" : "empty"
    };
  }
  const comments = Array.isArray(raw?.comments) ? raw.comments : [];
  const status = normalizeHotCommentsStatus(raw?.status, comments, raw?.error);
  return {
    comments,
    status,
    ...(typeof raw?.error === "string" && raw.error.trim() ? { error: raw.error.trim() } : {}),
    ...(raw?.disabled === true ? { disabled: true } : {})
  };
}

function doesClipMatchPageUrl(clip: Partial<ClipState>, url: string): boolean {
  const pageSite = detectSiteFromUrl(url);
  const pageVideoId = extractVideoId(url);
  if (!pageVideoId) {
    return true;
  }
  if (normalizeSiteId(clip?.site) !== pageSite) {
    return false;
  }
  const clipBvid = String(clip?.bvid || "").trim();
  if (!clipBvid) {
    return true;
  }
  switch (pageSite) {
    case "youtube": {
      const pageRef = createYoutubeVideoRef(pageVideoId);
      const clipRef = fromLegacyVideoStoragePair({ site: "youtube", bvid: clipBvid, cid: clip?.cid });
      if (pageRef && clipRef) {
        return isSameVideoRef(pageRef, clipRef);
      }
      return clipBvid === pageVideoId;
    }
    case "bilibili":
      return clipBvid === pageVideoId;
    default: {
      const _exhaustive: never = pageSite;
      return _exhaustive;
    }
  }
}

export function createInProcessContextFetch(deps: InProcessContextFetchDeps = {}): ContextFetch {
  const getClip = deps.clip || (() => ({}));
  const getSettings = deps.settings || (() => DEFAULT_SETTINGS);
  const getUrl = deps.url || (() => (typeof location !== "undefined" ? location.href : ""));
  const customFetchHotComments = deps.fetchHotComments;
  const verifyPageIdentity = deps.verifyPageIdentity !== false;

  return async function fetchContext({ forceRefresh, ifSignature }: ContextFetchOptions): Promise<ContextFetchOutcome> {
    const tabUrl = getUrl();
    const clip = getClip();
    const payload = createReaderContextPayload({
      clip: verifyPageIdentity && !doesClipMatchPageUrl(clip, tabUrl) ? {} : clip,
      settings: getSettings(),
      url: tabUrl
    });
    const signature = computeContextStateSignature(payload);
    if (!forceRefresh && ifSignature && ifSignature === signature) {
      return { kind: "payload", tabUrl, payload: { unchanged: true } };
    }
    const includeComments = payload.summaryIncludeComments === true;
    const hotCommentsOutcome: HotCommentsResult = !includeComments
      ? { comments: [], status: "empty" }
      : customFetchHotComments
        ? getSiteCapabilities(payload.site).supportsHotComments
          ? normalizeFetchedHotComments(await customFetchHotComments())
          : { comments: [], status: "empty" }
        : await (await import("../subtitle/fetcher.js")).fetchSiteHotCommentsWithLedger({
            site: payload.site,
            videoId: payload.bvid,
            includeHighLikedReplies: true,
            includeComments: true
          });
    return {
      kind: "payload",
      tabUrl,
      payload: {
        ...payload,
        url: tabUrl,
        hotComments: hotCommentsOutcome.comments,
        hotCommentsStatus: hotCommentsOutcome.status,
        hotCommentsError: hotCommentsOutcome.error || "",
        hotCommentsDisabled: hotCommentsOutcome.disabled === true,
        isVideoContext: true,
        signature
      }
    };
  };
}

function doesContextRefMatchCurrentClip(
  contextRef: unknown,
  clip: Partial<ClipState> | null | undefined
): boolean {
  const ref = buildAiContextRef(contextRef);
  const refVideo = fromLegacyVideoStoragePair({
    site: normalizeSiteId(ref.site),
    bvid: ref.bvid,
    cid: ref.cid
  });
  const clipVideo = fromLegacyVideoStoragePair({
    site: normalizeSiteId(clip?.site),
    bvid: clip?.bvid,
    cid: clip?.cid
  });
  if (refVideo && clipVideo) {
    if (!isSameVideoRef(refVideo, clipVideo)) {
      return false;
    }
  } else {
    if (normalizeSiteId(ref.site) !== normalizeSiteId(clip?.site)) {
      return false;
    }
    const refBvid = String(ref.bvid || "").trim();
    const refCid = String(ref.cid || "").trim();
    const clipBvid = String(clip?.bvid || "").trim();
    const clipCid = String(clip?.cid || "").trim();
    if (!refBvid || !refCid || refBvid !== clipBvid || refCid !== clipCid) {
      return false;
    }
  }
  const trackFields = [ref.selectedSubtitleId, ref.selectedSubtitleUrl, ref.subtitleLang].map((item) =>
    String(item || "").trim()
  );
  const clipTrackFields = [
    clip?.selectedSubtitleId,
    clip?.selectedSubtitleUrl,
    clip?.selectedSubtitleLang
  ].map((item) => String(item || "").trim());
  if (trackFields.some((item, index) => !item || item !== clipTrackFields[index])) {
    return false;
  }
  return Array.isArray(clip?.subtitleBody) && clip.subtitleBody.length > 0;
}

export interface InProcessPinnedContextResolverDeps {
  clip?: () => Partial<ClipState>;
  settings?: () => Partial<Settings>;
  url?: () => string;
  fetchHotComments?: () => Promise<ContextFetchHotCommentsResult>;
  resolveNetwork: (contextRef: unknown) => Promise<AiContext>;
}

export function createInProcessPinnedContextResolver(
  deps: InProcessPinnedContextResolverDeps
): (contextRef: unknown) => Promise<AiContext> {
  const fetchContext = createInProcessContextFetch({
    ...(deps.clip !== undefined ? { clip: deps.clip } : {}),
    ...(deps.settings !== undefined ? { settings: deps.settings } : {}),
    ...(deps.url !== undefined ? { url: deps.url } : {}),
    ...(deps.fetchHotComments !== undefined ? { fetchHotComments: deps.fetchHotComments } : {}),
    verifyPageIdentity: false
  });
  const getClip = deps.clip || (() => ({}));
  const resolveNetwork = deps.resolveNetwork;

  return async function resolveAiConversationContext(contextRef: unknown): Promise<AiContext> {
    if (doesContextRefMatchCurrentClip(contextRef, getClip())) {
      const outcome = await fetchContext({ forceRefresh: true, ifSignature: "" });
      if (outcome.kind === "payload" && !("unchanged" in outcome.payload)) {
        return outcome.payload;
      }
    }
    return resolveNetwork(contextRef);
  };
}
