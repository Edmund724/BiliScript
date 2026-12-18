import {
  fetchBiliDanmakuResult,
  type FetchBiliDanmakuOptions
} from "@biliscript/core/bilibili/danmaku";
import { fetchDanmakuSegmentBytes } from "../bilibili/bg-transport.js";
import {
  contentFetchJson,
  DEFAULT_REPLY_TYPE,
  fetchHotCommentsResult,
  fetchHotCommentsResultJson,
  fetchVideoMeta,
  type HotComment,
  type HotCommentsResult,
  type HotCommentsStatus
} from "../bilibili/gateway.js";
import { state, clipState } from "@biliscript/reader/state/page-state";
import { notifyReaderPresenter } from "../reader/event-bus.js";
import { getSidePanelBridgeRuntime } from "../shared/side-panel-runtime-hooks.js";
import {
  formatDanmakuIssueNotice,
  formatHotCommentsIssueNotice
} from "@biliscript/core/shared/community-notice";
import {
  compactDanmakuDigest,
  isReusableDanmakuDigest,
  DANMAKU_DIGEST_CACHE_PREFIX
} from "@biliscript/core/shared/danmaku-digest";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { getSiteCapabilities, normalizeSiteId, type SiteId } from "@biliscript/reader/shared/site";
import {
  normalizeHotCommentsStatus,
  type DanmakuDigest,
  type DanmakuResult,
  type DanmakuStatus
} from "@biliscript/core/shared/video-dto";
import { resolveVideoStorageIdentity } from "./idb-leaf.js";
import { resolveActiveSubtitleStore } from "./store-client.js";
export { readSitePageMetadata, type SitePageMetadata } from "./site-page-metadata.js";

export interface SiteHotCommentsLedgerOptions {
  site: SiteId;
  videoId?: string;
  authorMid?: string;
  limit?: number;
  refresh?: boolean;
  notifyPresenter?: boolean;
  includeHighLikedReplies?: boolean;
  includeComments?: boolean;
}

export interface SiteHotCommentsLedgerPort {
  readonly hotComments: HotComment[];
  readonly hotCommentsStatus: HotCommentsStatus;
  readonly hotCommentsNotice: string;
  setHotComments(comments: HotComment[]): void;
  setHotCommentsStatus(status: HotCommentsStatus): void;
  setHotCommentsNotice(notice: string): void;
}

export interface SiteHotCommentsLedgerDeps {
  clipState?: SiteHotCommentsLedgerPort;
  fetchBiliHotComments?: (
    limit: number,
    options?: { includeHighLikedReplies?: boolean; authorMid?: string | number }
  ) => Promise<HotCommentsResult>;
  fetchYoutubeHotComments?: (
    limit: number,
    options: { videoId?: string }
  ) => Promise<HotCommentsResult>;
  notifyPresenter?: () => void;
}

export interface SiteDanmakuLedgerOptions {
  site: SiteId;
  videoId?: string;
  cid?: string;
  durationSeconds?: number;
  authorMid?: string;
  refresh?: boolean;
  includeDanmaku?: boolean;
  notifyPresenter?: boolean;
}

export interface SiteDanmakuLedgerPort {
  readonly danmakuDigest: DanmakuDigest | null;
  readonly danmakuStatus: DanmakuStatus;
  readonly danmakuNotice: string;
  setDanmakuDigest(digest: DanmakuDigest | null): void;
  setDanmakuStatus(status: DanmakuStatus): void;
  setDanmakuNotice(notice: string): void;
}

export interface DanmakuCacheTarget {
  site: SiteId;
  videoId?: string;
  cid?: string;
}

export interface SiteDanmakuLedgerDeps {
  clipState?: SiteDanmakuLedgerPort;
  fetchDanmaku?: (options: FetchBiliDanmakuOptions) => Promise<DanmakuResult>;
  loadCachedDanmaku?: (target: DanmakuCacheTarget) => Promise<DanmakuDigest | null>;
  saveCachedDanmaku?: (target: DanmakuCacheTarget, digest: DanmakuDigest) => Promise<void>;
  notifyPresenter?: () => void;
}

export interface SiteCommunityLedgerPort
  extends SiteHotCommentsLedgerPort,
    SiteDanmakuLedgerPort {}

export interface EnsureSiteCommunitySignalsOptions {
  site: SiteId;
  videoId?: string;
  cid?: string;
  durationSeconds?: number;
  authorMid?: string;
  limit?: number;
  includeComments: boolean;
  includeDanmaku: boolean;
  includeHighLikedReplies?: boolean;
  refresh?: boolean;
  notifyPresenter?: boolean;
}

export interface EnsureSiteCommunitySignalsDeps {
  clipState?: SiteCommunityLedgerPort;
  fetchBiliHotComments?: SiteHotCommentsLedgerDeps["fetchBiliHotComments"];
  fetchYoutubeHotComments?: SiteHotCommentsLedgerDeps["fetchYoutubeHotComments"];
  fetchDanmaku?: SiteDanmakuLedgerDeps["fetchDanmaku"];
  loadCachedDanmaku?: SiteDanmakuLedgerDeps["loadCachedDanmaku"];
  saveCachedDanmaku?: SiteDanmakuLedgerDeps["saveCachedDanmaku"];
  notifyPresenter?: () => void;
}

export interface SiteCommunitySignalsResult {
  hotComments: HotCommentsResult;
  danmaku: DanmakuResult;
}

export function createEphemeralCommunityLedger(): SiteCommunityLedgerPort {
  let hotComments: HotComment[] = [];
  let hotCommentsStatus: HotCommentsStatus = "empty";
  let hotCommentsNotice = "";
  let danmakuDigest: DanmakuDigest | null = null;
  let danmakuStatus: DanmakuStatus = "empty";
  let danmakuNotice = "";
  return {
    get hotComments() {
      return hotComments;
    },
    get hotCommentsStatus() {
      return hotCommentsStatus;
    },
    get hotCommentsNotice() {
      return hotCommentsNotice;
    },
    setHotComments(comments: HotComment[]) {
      hotComments = comments;
    },
    setHotCommentsStatus(status: HotCommentsStatus) {
      hotCommentsStatus = status;
    },
    setHotCommentsNotice(notice: string) {
      hotCommentsNotice = notice;
    },
    get danmakuDigest() {
      return danmakuDigest;
    },
    get danmakuStatus() {
      return danmakuStatus;
    },
    get danmakuNotice() {
      return danmakuNotice;
    },
    setDanmakuDigest(digest: DanmakuDigest | null) {
      danmakuDigest = digest;
    },
    setDanmakuStatus(status: DanmakuStatus) {
      danmakuStatus = status;
    },
    setDanmakuNotice(notice: string) {
      danmakuNotice = notice;
    }
  };
}

export function doesCommunityTargetMatchClip(
  target: { site: SiteId; videoId?: string; cid?: string },
  activeClip: { site?: SiteId; bvid?: string; cid?: string; aid?: string }
): boolean {
  const targetSite = normalizeSiteId(target.site);
  const activeSite = normalizeSiteId(activeClip.site);
  if (targetSite !== activeSite) {
    return false;
  }
  const reqVideoId = String(target.videoId || "").trim();
  const reqCid = String(target.cid || "").trim();
  const activeBvid = String(activeClip.bvid || "").trim();
  const activeCid = String(activeClip.cid || "").trim();
  const activeAid = String(activeClip.aid || "").trim();
  if (reqVideoId) {
    const matchesBvid = Boolean(activeBvid) && reqVideoId === activeBvid;
    const matchesAid = Boolean(activeAid) && reqVideoId === activeAid;
    if (!matchesBvid && !matchesAid) {
      return false;
    }
  }
  if (reqCid && (!activeCid || reqCid !== activeCid)) {
    return false;
  }
  return true;
}

function resolveDanmakuArtifactTarget(
  target: DanmakuCacheTarget
): { key: string; bvid: string; cid: string } | null {
  if (normalizeSiteId(target.site) !== "bilibili") {
    return null;
  }
  const rawVideoId = String(target.videoId ?? "").trim();
  const rawCid = String(target.cid ?? "").trim();
  if (!rawVideoId || !rawCid || !/^\d+$/.test(rawCid) || rawCid === "0") {
    return null;
  }
  const identity = resolveVideoStorageIdentity(rawVideoId, rawCid, "bilibili");
  if (!identity.bvid || !identity.cid) {
    return null;
  }
  return {
    key: `${DANMAKU_DIGEST_CACHE_PREFIX}${identity.bvid}_${identity.cid}`,
    bvid: identity.bvid,
    cid: identity.cid
  };
}

export async function loadCachedSiteDanmakuDigest(
  target: DanmakuCacheTarget
): Promise<DanmakuDigest | null> {
  const resolved = resolveDanmakuArtifactTarget(target);
  if (!resolved) {
    return null;
  }
  try {
    const artifact = await resolveActiveSubtitleStore().getAiArtifact<DanmakuDigest>(resolved.key);
    return compactDanmakuDigest(artifact?.payload);
  } catch {
    return null;
  }
}

export async function saveCachedSiteDanmakuDigest(
  target: DanmakuCacheTarget,
  digest: DanmakuDigest
): Promise<void> {
  const resolved = resolveDanmakuArtifactTarget(target);
  if (!resolved) {
    return;
  }
  const compact = compactDanmakuDigest(digest);
  if (!compact) {
    return;
  }
  try {
    await resolveActiveSubtitleStore().putAiArtifact({
      key: resolved.key,
      family: DANMAKU_DIGEST_CACHE_PREFIX,
      bvid: resolved.bvid,
      cid: resolved.cid,
      payload: compact
    });
  } catch {}
}

function normalizeDanmakuOutcome(raw: DanmakuResult): DanmakuResult {
  const digest = raw.digest ?? null;
  const hasItems = Boolean(
    digest && (digest.upItems.length > 0 || digest.featuredItems.length > 0)
  );
  const error =
    typeof raw.error === "string" && raw.error.trim() ? raw.error.trim() : undefined;
  const status: DanmakuStatus =
    raw.status === "fetch_failed" || error
      ? "fetch_failed"
      : hasItems
        ? "present"
        : "empty";
  return {
    digest: status === "present" ? digest : null,
    status,
    ...(error ? { error } : {})
  };
}

export async function fetchSiteHotCommentsWithLedger(
  options: SiteHotCommentsLedgerOptions,
  deps: SiteHotCommentsLedgerDeps = {}
): Promise<HotCommentsResult> {
  const site = normalizeSiteId(options.site);
  const limit = options.limit ?? 20;
  const targetMatchesGlobalClip = doesCommunityTargetMatchClip(
    {
      site,
      ...(options.videoId !== undefined ? { videoId: options.videoId } : {})
    },
    state.clip
  );
  const isolatedDefaultLedger = !deps.clipState && !targetMatchesGlobalClip;
  const refresh = isolatedDefaultLedger ? true : options.refresh !== false;
  const notifyPresenter = isolatedDefaultLedger ? false : options.notifyPresenter === true;
  const ledger: SiteHotCommentsLedgerPort = deps.clipState
    ? deps.clipState
    : isolatedDefaultLedger
      ? createEphemeralCommunityLedger()
      : clipState;
  const triggerRerender =
    deps.notifyPresenter ?? (() => notifyReaderPresenter({ kind: "rerender" }));

  if (!getSiteCapabilities(site).supportsHotComments) {
    if (
      ledger.hotComments.length > 0 ||
      ledger.hotCommentsNotice ||
      ledger.hotCommentsStatus !== "empty"
    ) {
      ledger.setHotComments([]);
      ledger.setHotCommentsStatus("empty");
      ledger.setHotCommentsNotice("");
      if (notifyPresenter) {
        triggerRerender();
      }
    }
    return { comments: [], status: "empty" };
  }

  if (!refresh && Array.isArray(ledger.hotComments) && ledger.hotComments.length > 0) {
    return {
      comments: ledger.hotComments,
      status: normalizeHotCommentsStatus(ledger.hotCommentsStatus, ledger.hotComments)
    };
  }

  let comments: HotComment[] = [];
  let status: HotCommentsStatus = "empty";
  let error: string | undefined;
  let disabled = false;

  try {
    let outcome: HotCommentsResult;
    const sidePanelBridge = targetMatchesGlobalClip ? getSidePanelBridgeRuntime() : null;
    if (sidePanelBridge && !deps.fetchBiliHotComments && !deps.fetchYoutubeHotComments) {
      const bridged = await sidePanelBridge.fetchComments(limit);
      outcome = bridged
        ? {
            comments: bridged.comments,
            status: bridged.status,
            ...(bridged.notice ? { error: bridged.notice } : {})
          }
        : { comments: [], status: "fetch_failed", error: "侧边栏热评桥接不可用" };
    } else switch (site) {
      case "youtube": {
        const fetchYoutube =
          deps.fetchYoutubeHotComments ??
          (async (count, opts) =>
            (await import("../youtube/gateway.js")).fetchYoutubeHotCommentsResult(count, opts));
        outcome = await fetchYoutube(limit, {
          ...(options.videoId ? { videoId: options.videoId } : {})
        });
        break;
      }
      case "bilibili": {
        const biliOpts =
          options.includeHighLikedReplies || options.authorMid !== undefined
            ? {
                ...(options.includeHighLikedReplies ? { includeHighLikedReplies: true } : {}),
                ...(options.authorMid !== undefined ? { authorMid: options.authorMid } : {})
              }
            : undefined;
        if (deps.fetchBiliHotComments) {
          outcome = await (biliOpts
            ? deps.fetchBiliHotComments(limit, biliOpts)
            : deps.fetchBiliHotComments(limit));
        } else if (targetMatchesGlobalClip) {
          outcome = await fetchHotCommentsResult(limit, biliOpts);
        } else {
          const reqVideoId = String(options.videoId || "").trim();
          let targetOid = /^\d+$/.test(reqVideoId) ? Number(reqVideoId) : 0;
          if (!targetOid && /^BV/i.test(reqVideoId)) {
            const meta = await fetchVideoMeta(contentFetchJson, reqVideoId);
            targetOid = Number(meta?.aid) || 0;
          }
          outcome = targetOid
            ? await fetchHotCommentsResultJson(contentFetchJson, targetOid, limit, {
                replyType: DEFAULT_REPLY_TYPE,
                ...(biliOpts || {})
              })
            : { comments: [], status: "fetch_failed", error: "无法获取目标视频 aid" };
        }
        break;
      }
      default: {
        const _exhaustive: never = site;
        return _exhaustive;
      }
    }
    comments = Array.isArray(outcome.comments) ? outcome.comments : [];
    error =
      typeof outcome.error === "string" && outcome.error.trim()
        ? outcome.error.trim()
        : undefined;
    disabled = outcome.disabled === true;
    status = normalizeHotCommentsStatus(outcome.status, comments, error);
  } catch (failure) {
    comments = [];
    status = "fetch_failed";
    error = getErrorMessage(failure);
  }

  ledger.setHotComments(comments);
  ledger.setHotCommentsStatus(status);
  if (notifyPresenter) {
    const inc = options.includeComments ?? getSiteCapabilities(site).supportsHotComments;
    if (status === "fetch_failed") {
      logWarn("[BILISCRIPT] failed to fetch hot comments", error || "未知错误");
    }
    ledger.setHotCommentsNotice(
      formatHotCommentsIssueNotice({
        status,
        ...(error ? { error } : {}),
        ...(disabled ? { disabled: true } : {}),
        includeComments: inc
      })
    );
    triggerRerender();
  }

  return {
    comments,
    status,
    ...(error ? { error } : {}),
    ...(disabled ? { disabled: true } : {})
  };
}

export async function fetchSiteDanmakuWithLedger(
  options: SiteDanmakuLedgerOptions,
  deps: SiteDanmakuLedgerDeps = {}
): Promise<DanmakuResult> {
  const site = normalizeSiteId(options.site);
  const isolatedDefaultLedger =
    !deps.clipState &&
    !doesCommunityTargetMatchClip(
      {
        site,
        ...(options.videoId !== undefined ? { videoId: options.videoId } : {}),
        ...(options.cid !== undefined ? { cid: options.cid } : {})
      },
      state.clip
    );
  const ledger: SiteDanmakuLedgerPort = deps.clipState
    ? deps.clipState
    : isolatedDefaultLedger
      ? createEphemeralCommunityLedger()
      : clipState;
  const notifyPresenter = isolatedDefaultLedger ? false : options.notifyPresenter === true;
  const triggerRerender =
    deps.notifyPresenter ?? (() => notifyReaderPresenter({ kind: "rerender" }));

  if (!getSiteCapabilities(site).supportsDanmaku) {
    if (
      ledger.danmakuDigest !== null ||
      ledger.danmakuNotice ||
      ledger.danmakuStatus !== "empty"
    ) {
      ledger.setDanmakuDigest(null);
      ledger.setDanmakuStatus("empty");
      ledger.setDanmakuNotice("");
      if (notifyPresenter) {
        triggerRerender();
      }
    }
    return { digest: null, status: "empty" };
  }

  const forceRefresh = options.refresh === true;
  if (!forceRefresh && !isolatedDefaultLedger && ledger.danmakuStatus === "present" &&
      isReusableDanmakuDigest(ledger.danmakuDigest)) {
    return {
      digest: ledger.danmakuDigest,
      status: "present"
    };
  }

  const cacheVideoId =
    String(options.videoId ?? "").trim() ||
    (!deps.clipState && !isolatedDefaultLedger ? String(state.clip.bvid ?? "").trim() : "");
  const cacheTarget: DanmakuCacheTarget = {
    site,
    ...(cacheVideoId ? { videoId: cacheVideoId } : {}),
    ...(options.cid !== undefined ? { cid: options.cid } : {})
  };
  const loadCache = deps.loadCachedDanmaku ?? loadCachedSiteDanmakuDigest;
  const saveCache = deps.saveCachedDanmaku ?? saveCachedSiteDanmakuDigest;

  if (!forceRefresh) {
    const cachedDigest = await loadCache(cacheTarget).catch(() => null);
    const compactedCached = compactDanmakuDigest(cachedDigest);
    if (isReusableDanmakuDigest(compactedCached)) {
      ledger.setDanmakuDigest(compactedCached);
      ledger.setDanmakuStatus("present");
      ledger.setDanmakuNotice("");
      if (notifyPresenter) {
        triggerRerender();
      }
      return {
        digest: compactedCached,
        status: "present"
      };
    }
  }

  const runFetch =
    deps.fetchDanmaku ??
    ((danmakuOptions: FetchBiliDanmakuOptions) =>
      fetchBiliDanmakuResult(danmakuOptions, { fetchSegmentBytes: fetchDanmakuSegmentBytes }));
  let outcome: DanmakuResult;
  try {
    outcome = normalizeDanmakuOutcome(
      await runFetch({
        cid: options.cid ?? "",
        ...(options.durationSeconds !== undefined
          ? { durationSeconds: options.durationSeconds }
          : {}),
        ...(options.authorMid !== undefined ? { authorMid: options.authorMid } : {})
      })
    );
  } catch (failure) {
    outcome = {
      digest: null,
      status: "fetch_failed",
      error: getErrorMessage(failure)
    };
  }

  if (outcome.status === "present" && isReusableDanmakuDigest(outcome.digest)) {
    await saveCache(cacheTarget, outcome.digest).catch(() => {});
  }

  ledger.setDanmakuDigest(outcome.digest);
  ledger.setDanmakuStatus(outcome.status);
  ledger.setDanmakuNotice(
    formatDanmakuIssueNotice({
      digest: outcome.digest,
      status: outcome.status,
      ...(outcome.error ? { error: outcome.error } : {}),
      includeDanmaku: options.includeDanmaku !== false
    })
  );
  if (notifyPresenter) {
    triggerRerender();
  }
  return outcome;
}

export async function ensureSiteCommunitySignals(
  options: EnsureSiteCommunitySignalsOptions,
  deps: EnsureSiteCommunitySignalsDeps = {}
): Promise<SiteCommunitySignalsResult> {
  const site = normalizeSiteId(options.site);
  const isolatedDefaultLedger =
    !deps.clipState &&
    !doesCommunityTargetMatchClip(
      {
        site,
        ...(options.videoId !== undefined ? { videoId: options.videoId } : {}),
        ...(options.cid !== undefined ? { cid: options.cid } : {})
      },
      state.clip
    );
  const effectiveClipState =
    deps.clipState ?? (isolatedDefaultLedger ? createEphemeralCommunityLedger() : undefined);
  const hotCommentsRefresh = isolatedDefaultLedger ? true : options.refresh;
  const notifyPresenter = isolatedDefaultLedger ? false : options.notifyPresenter === true;
  const triggerRerender =
    deps.notifyPresenter ?? (() => notifyReaderPresenter({ kind: "rerender" }));
  let shouldNotify = false;
  const markNotify = () => {
    shouldNotify = true;
  };

  const [hotComments, danmaku] = await Promise.all([
    options.includeComments
      ? fetchSiteHotCommentsWithLedger(
          {
            site,
            ...(options.videoId !== undefined ? { videoId: options.videoId } : {}),
            ...(options.authorMid !== undefined ? { authorMid: options.authorMid } : {}),
            ...(options.limit !== undefined ? { limit: options.limit } : {}),
            ...(hotCommentsRefresh !== undefined ? { refresh: hotCommentsRefresh } : {}),
            ...(options.includeHighLikedReplies ? { includeHighLikedReplies: true } : {}),
            includeComments: true,
            notifyPresenter
          },
          {
            ...(effectiveClipState ? { clipState: effectiveClipState } : {}),
            ...(deps.fetchBiliHotComments
              ? { fetchBiliHotComments: deps.fetchBiliHotComments }
              : {}),
            ...(deps.fetchYoutubeHotComments
              ? { fetchYoutubeHotComments: deps.fetchYoutubeHotComments }
              : {}),
            ...(notifyPresenter ? { notifyPresenter: markNotify } : {})
          }
        )
      : Promise.resolve<HotCommentsResult>({ comments: [], status: "empty" }),
    options.includeDanmaku
      ? fetchSiteDanmakuWithLedger(
          {
            site,
            ...(options.videoId !== undefined ? { videoId: options.videoId } : {}),
            ...(options.cid !== undefined ? { cid: options.cid } : {}),
            ...(options.durationSeconds !== undefined
              ? { durationSeconds: options.durationSeconds }
              : {}),
            ...(options.authorMid !== undefined ? { authorMid: options.authorMid } : {}),
            ...(options.refresh !== undefined ? { refresh: options.refresh } : {}),
            includeDanmaku: true,
            notifyPresenter
          },
          {
            ...(effectiveClipState ? { clipState: effectiveClipState } : {}),
            ...(deps.fetchDanmaku ? { fetchDanmaku: deps.fetchDanmaku } : {}),
            ...(deps.loadCachedDanmaku ? { loadCachedDanmaku: deps.loadCachedDanmaku } : {}),
            ...(deps.saveCachedDanmaku ? { saveCachedDanmaku: deps.saveCachedDanmaku } : {}),
            ...(notifyPresenter ? { notifyPresenter: markNotify } : {})
          }
        )
      : Promise.resolve<DanmakuResult>({ digest: null, status: "empty" })
  ]);

  if (shouldNotify) {
    triggerRerender();
  }
  return { hotComments, danmaku };
}
