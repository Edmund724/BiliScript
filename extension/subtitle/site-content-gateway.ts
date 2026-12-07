import {
  fetchBiliDanmakuResult,
  type FetchBiliDanmakuOptions
} from "../bilibili/danmaku.js";
import {
  fetchHotCommentsResult,
  type HotComment,
  type HotCommentsResult,
  type HotCommentsStatus
} from "../bilibili/gateway.js";
import { state, clipState } from "../core/state.js";
import { notifyReaderPresenter } from "../reader/reader-bus.js";
import {
  formatDanmakuIssueNotice,
  formatHotCommentsIssueNotice
} from "../shared/community-notice.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";
import { getSiteCapabilities, normalizeSiteId, type SiteId } from "../shared/site.js";
import {
  normalizeHotCommentsStatus,
  type DanmakuDigest,
  type DanmakuResult,
  type DanmakuStatus
} from "../shared/video-dto.js";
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

export interface SiteDanmakuLedgerDeps {
  clipState?: SiteDanmakuLedgerPort;
  fetchDanmaku?: (options: FetchBiliDanmakuOptions) => Promise<DanmakuResult>;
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
  notifyPresenter?: () => void;
}

export interface SiteCommunitySignalsResult {
  hotComments: HotCommentsResult;
  danmaku: DanmakuResult;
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
  const refresh = options.refresh !== false;
  const notifyPresenter = options.notifyPresenter === true;
  const ledger: SiteHotCommentsLedgerPort = deps.clipState ?? clipState;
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
    switch (site) {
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
        outcome = deps.fetchBiliHotComments
          ? await (biliOpts
              ? deps.fetchBiliHotComments(limit, biliOpts)
              : deps.fetchBiliHotComments(limit))
          : await fetchHotCommentsResult(limit, biliOpts);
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
    const inc = options.includeComments ?? state.settings?.summaryIncludeComments === true;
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
  const ledger: SiteDanmakuLedgerPort = deps.clipState ?? clipState;
  const notifyPresenter = options.notifyPresenter === true;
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

  const refresh = options.refresh !== false;
  if (!refresh && ledger.danmakuDigest !== null && ledger.danmakuStatus === "present") {
    return {
      digest: ledger.danmakuDigest,
      status: "present"
    };
  }

  const runFetch = deps.fetchDanmaku ?? fetchBiliDanmakuResult;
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

  ledger.setDanmakuDigest(outcome.digest);
  ledger.setDanmakuStatus(outcome.status);
  ledger.setDanmakuNotice(
    formatDanmakuIssueNotice({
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
  const notifyPresenter = options.notifyPresenter === true;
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
            ...(options.refresh !== undefined ? { refresh: options.refresh } : {}),
            ...(options.includeHighLikedReplies ? { includeHighLikedReplies: true } : {}),
            includeComments: true,
            notifyPresenter
          },
          {
            ...(deps.clipState ? { clipState: deps.clipState } : {}),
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
            ...(deps.clipState ? { clipState: deps.clipState } : {}),
            ...(deps.fetchDanmaku ? { fetchDanmaku: deps.fetchDanmaku } : {}),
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
