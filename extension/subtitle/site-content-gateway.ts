import {
  fetchHotCommentsWithLedger,
  type HotComment,
  type HotCommentsResult,
  type HotCommentsStatus,
  type HotCommentsWithLedgerOutcome
} from "../bilibili/gateway.js";
import { readBiliPageMetadata } from "../bilibili/host-adapter.js";
import { state, clipState } from "../core/state.js";
import { notifyReaderPresenter } from "../reader/reader-bus.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";
import { getSiteCapabilities, normalizeSiteId, type SiteId } from "../shared/site.js";
import { normalizeHotCommentsStatus, type SitePageMetadata } from "../shared/video-dto.js";
import { readYoutubePageMetadata } from "../youtube/host-adapter.js";

export type { SitePageMetadata } from "../shared/video-dto.js";

export function readSitePageMetadata(
  site: SiteId,
  doc: Document = document
): SitePageMetadata {
  switch (site) {
    case "youtube":
      return readYoutubePageMetadata(doc);
    case "bilibili":
      return readBiliPageMetadata(doc);
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

export interface SiteHotCommentsLedgerOptions {
  site: SiteId;
  videoId?: string;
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
  fetchBiliHotComments?: (limit: number) => Promise<HotCommentsWithLedgerOutcome>;
  fetchYoutubeHotComments?: (
    limit: number,
    options: { videoId?: string }
  ) => Promise<HotCommentsResult>;
  notifyPresenter?: () => void;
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
  const triggerRerender = deps.notifyPresenter ?? (() => notifyReaderPresenter({ kind: "rerender" }));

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
    switch (site) {
      case "youtube": {
        const fetchYoutube =
          deps.fetchYoutubeHotComments ??
          (async (count, opts) =>
            (await import("../youtube/gateway.js")).fetchYoutubeHotCommentsResult(count, opts));
        const outcome = await fetchYoutube(limit, {
          ...(options.videoId ? { videoId: options.videoId } : {})
        });
        comments = Array.isArray(outcome.comments) ? outcome.comments : [];
        error =
          typeof outcome.error === "string" && outcome.error.trim()
            ? outcome.error.trim()
            : undefined;
        disabled = outcome.disabled === true;
        status = normalizeHotCommentsStatus(outcome.status, comments, error);
        break;
      }
      case "bilibili": {
        const outcome = deps.fetchBiliHotComments
          ? await deps.fetchBiliHotComments(limit)
          : await fetchHotCommentsWithLedger(
              limit === 20 && !options.includeHighLikedReplies
                ? undefined
                : {
                    limit,
                    ...(options.includeHighLikedReplies ? { includeHighLikedReplies: true } : {})
                  }
            );
        comments = Array.isArray(outcome.comments) ? outcome.comments : [];
        error =
          typeof outcome.note === "string" && outcome.note.trim()
            ? outcome.note.trim()
            : undefined;
        status = normalizeHotCommentsStatus(outcome.status, comments, error);
        break;
      }
      default: {
        const _exhaustive: never = site;
        return _exhaustive;
      }
    }
  } catch (failure) {
    comments = [];
    status = "fetch_failed";
    error = getErrorMessage(failure);
  }

  ledger.setHotComments(comments);
  ledger.setHotCommentsStatus(status);
  if (notifyPresenter) {
    const inc = options.includeComments ?? state.settings?.summaryIncludeComments === true;
    const reason = error || "未知错误";
    if (status === "fetch_failed") {
      logWarn("[BILISCRIPT] failed to fetch hot comments", reason);
      ledger.setHotCommentsNotice(inc ? `评论区获取失败（${reason}）` : `热评没拿到（${reason}）：本次概览没有评论目录。`);
    } else {
      ledger.setHotCommentsNotice(disabled && inc ? "评论区已关闭。" : "");
    }
    triggerRerender();
  }

  return { comments, status, ...(error ? { error } : {}), ...(disabled ? { disabled: true } : {}) };
}
