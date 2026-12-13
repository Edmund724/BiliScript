import { buildAiContextRef } from "@biliscript/core/ai/conversation";
import type { AiContext } from "@biliscript/core/ai/types";
import { extractVideoId } from "../bilibili/video-id-shared.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId } from "@biliscript/reader/shared/site";
import {
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  isSameVideoRef
} from "@biliscript/core/shared/video-ref";
import {
  normalizeHotCommentsStatus,
  type DanmakuDigest,
  type DanmakuResult,
  type DanmakuStatus,
  type HotCommentsResult
} from "@biliscript/core/shared/video-dto";
import {
  createReaderContextPayload,
  computeContextStateSignature
} from "@biliscript/core/settings/context-payload";
import { DEFAULT_SETTINGS, type Settings } from "@biliscript/core/settings/defaults";
import type { ClipState, HotComment } from "@biliscript/reader/core/state";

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
export type ContextFetchDanmakuResult = DanmakuDigest | null | DanmakuResult;

export interface InProcessContextFetchDeps {
  clip?: () => Partial<ClipState>;
  settings?: () => Partial<Settings>;
  url?: () => string;
  fetchHotComments?: () => Promise<ContextFetchHotCommentsResult>;
  fetchDanmaku?: () => Promise<ContextFetchDanmakuResult>;
  verifyPageIdentity?: boolean;
}

function normalizeFetchedDanmaku(raw: ContextFetchDanmakuResult): DanmakuResult {
  if (!raw) {
    return { digest: null, status: "empty" };
  }
  if ("upItems" in raw && "featuredItems" in raw) {
    const hasItems = raw.upItems.length > 0 || raw.featuredItems.length > 0;
    return {
      digest: hasItems ? raw : null,
      status: hasItems ? "present" : "empty"
    };
  }
  const digest = raw.digest ?? null;
  const hasItems = Boolean(digest && (digest.upItems.length > 0 || digest.featuredItems.length > 0));
  const error = typeof raw.error === "string" && raw.error.trim() ? raw.error.trim() : undefined;
  const status: DanmakuStatus =
    raw.status === "fetch_failed" || error ? "fetch_failed" : hasItems ? "present" : "empty";
  return {
    digest: status === "present" ? digest : null,
    status,
    ...(error ? { error } : {})
  };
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
  const customFetchDanmaku = deps.fetchDanmaku;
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
    const includeDanmaku = payload.summaryIncludeDanmaku === true;
    let hotCommentsOutcome: HotCommentsResult = { comments: [], status: "empty" };
    let danmakuOutcome: DanmakuResult = { digest: null, status: "empty" };
    if (includeComments || includeDanmaku) {
      if (!customFetchHotComments && !customFetchDanmaku) {
        const { ensureSiteCommunitySignals } = await import("../subtitle/fetcher.js");
        const signals = await ensureSiteCommunitySignals({
          site: payload.site,
          videoId: payload.bvid,
          cid: payload.cid,
          durationSeconds: payload.videoDuration,
          ...(payload.authorMid ? { authorMid: payload.authorMid } : {}),
          includeComments,
          includeDanmaku,
          includeHighLikedReplies: true
        });
        hotCommentsOutcome = signals.hotComments;
        danmakuOutcome = signals.danmaku;
      } else {
        const caps = getSiteCapabilities(payload.site);
        const needGatewayComments =
          includeComments && !customFetchHotComments && caps.supportsHotComments;
        const needGatewayDanmaku =
          includeDanmaku && !customFetchDanmaku && caps.supportsDanmaku;
        const gateway =
          needGatewayComments || needGatewayDanmaku
            ? await import("../subtitle/fetcher.js")
            : null;
        [hotCommentsOutcome, danmakuOutcome] = await Promise.all([
          !includeComments || !caps.supportsHotComments
            ? Promise.resolve<HotCommentsResult>({ comments: [], status: "empty" })
            : customFetchHotComments
              ? Promise.resolve(customFetchHotComments()).then(normalizeFetchedHotComments)
              : gateway
                ? gateway.fetchSiteHotCommentsWithLedger({
                    site: payload.site,
                    videoId: payload.bvid,
                    includeHighLikedReplies: true,
                    includeComments: true
                  })
                : Promise.resolve<HotCommentsResult>({ comments: [], status: "empty" }),
          !includeDanmaku || !caps.supportsDanmaku
            ? Promise.resolve<DanmakuResult>({ digest: null, status: "empty" })
            : customFetchDanmaku
              ? Promise.resolve(customFetchDanmaku()).then(normalizeFetchedDanmaku)
              : gateway
                ? gateway.fetchSiteDanmakuWithLedger({
                    site: payload.site,
                    cid: payload.cid,
                    durationSeconds: payload.videoDuration,
                    authorMid: payload.authorMid
                  })
                : Promise.resolve<DanmakuResult>({ digest: null, status: "empty" })
        ]);
      }
    }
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
        danmakuDigest: danmakuOutcome.digest,
        danmakuStatus: danmakuOutcome.status,
        danmakuError: danmakuOutcome.error || "",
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
  fetchDanmaku?: () => Promise<ContextFetchDanmakuResult>;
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
    ...(deps.fetchDanmaku !== undefined ? { fetchDanmaku: deps.fetchDanmaku } : {}),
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

export async function ensureContextCommunitySignals(options: {
  site: ReturnType<typeof normalizeSiteId>;
  videoId?: string;
  cid?: string;
  durationSeconds?: number;
  authorMid?: string;
  limit?: number;
  includeComments: boolean;
  includeDanmaku: boolean;
  refresh?: boolean;
  notifyPresenter?: boolean;
  activeClip?: Partial<ClipState>;
}): Promise<{ hotComments: HotCommentsResult; danmaku: DanmakuResult }> {
  const {
    createEphemeralCommunityLedger,
    doesCommunityTargetMatchClip,
    ensureSiteCommunitySignals
  } = await import("../subtitle/fetcher.js");
  const { activeClip, ...requestOptions } = options;
  const matchesActiveClip =
    activeClip && typeof doesCommunityTargetMatchClip === "function"
      ? doesCommunityTargetMatchClip(requestOptions, activeClip)
      : true;
  if (!matchesActiveClip) {
    return ensureSiteCommunitySignals(
      {
        ...requestOptions,
        refresh: true,
        notifyPresenter: false,
        includeHighLikedReplies: true
      },
      { clipState: createEphemeralCommunityLedger() }
    );
  }
  return ensureSiteCommunitySignals({
    ...requestOptions,
    includeHighLikedReplies: true
  });
}
