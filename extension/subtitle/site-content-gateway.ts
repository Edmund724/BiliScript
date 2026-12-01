import {
  fetchHotCommentsWithLedger,
  type HotComment,
  type HotCommentsResult,
  type HotCommentsStatus,
  type HotCommentsWithLedgerOutcome
} from "../bilibili/gateway.js";
import { readBiliPageMetadata } from "../bilibili/host-adapter.js";
import { clipState } from "../core/state.js";
import { notifyReaderPresenter } from "../reader/reader-bus.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";
import { getSiteCapabilities, normalizeSiteId, type SiteId } from "../shared/site.js";
import { normalizeHotCommentsStatus } from "../shared/video-dto.js";
import { readYoutubePageMetadata } from "../youtube/host-adapter.js";

export interface SitePageMetadata {
  title: string;
  author: string;
  uploadDate: string;
  description: string;
}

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
        status = normalizeHotCommentsStatus(outcome.status, comments, error);
        break;
      }
      case "bilibili": {
        const outcome = deps.fetchBiliHotComments
          ? await deps.fetchBiliHotComments(limit)
          : await fetchHotCommentsWithLedger(limit === 20 ? undefined : { limit });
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
    if (status === "fetch_failed") {
      logWarn("[BILISCRIPT] failed to fetch hot comments", error || "unknown error");
      ledger.setHotCommentsNotice(
        `热评没拿到（${error || "未知错误"}）：本次概览没有评论目录。`
      );
    } else {
      ledger.setHotCommentsNotice("");
    }
    triggerRerender();
  }

  return {
    comments,
    status,
    ...(error ? { error } : {})
  };
}
