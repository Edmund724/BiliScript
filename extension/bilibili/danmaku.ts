import { clipState } from "../core/state.js";
import { formatDanmakuIssueNotice } from "../shared/community-notice.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import { getSiteCapabilities, normalizeSiteId, type SiteId } from "../shared/site.js";
import type { DanmakuDigest, DanmakuResult, DanmakuStatus } from "../shared/video-dto.js";
import {
  DEFAULT_DANMAKU_FEATURED_QUOTA,
  DEFAULT_DANMAKU_MAX_SEGMENTS,
  DEFAULT_DANMAKU_UP_QUOTA,
  decodeDmSegMobileReply,
  filterDanmakuElems,
  planDanmakuSegments,
  type RawDanmakuElem
} from "./danmaku-filter.js";

export const DANMAKU_SEG_API = "https://api.bilibili.com/x/v2/dm/web/seg.so";
export const DEFAULT_DANMAKU_CONCURRENCY = 4;

export type DanmakuBinaryTransport = (url: string, signal?: AbortSignal) => Promise<Uint8Array>;

export interface FetchBiliDanmakuOptions {
  cid: string | number;
  durationSeconds?: number;
  authorMid?: string;
  maxSegments?: number;
  concurrency?: number;
  maxUpItems?: number;
  maxFeaturedItems?: number;
  signal?: AbortSignal;
}

export interface FetchBiliDanmakuDeps {
  fetchSegmentBytes?: DanmakuBinaryTransport;
}

function formatDanmakuHttpError(status: number): string {
  if (status === 412) {
    return "B 站风控限制（HTTP 412）";
  }
  if (status === 429) {
    return "请求过于频繁（HTTP 429）";
  }
  if (status === 403) {
    return "弹幕接口拒绝访问（HTTP 403）";
  }
  return `HTTP ${status}`;
}

function formatBiliJsonError(code: unknown, message: unknown): string {
  const numCode = Number(code);
  const text = typeof message === "string" && message.trim() ? message.trim() : "";
  if (numCode === -352) {
    return "B 站风控校验拦截（-352）";
  }
  if (numCode === -404) {
    return "弹幕分片不存在（-404）";
  }
  if (Number.isFinite(numCode) && numCode !== 0) {
    return text ? `${text}（${numCode}）` : `接口错误（${numCode}）`;
  }
  return text || "弹幕接口返回异常 JSON";
}

export async function fetchDanmakuSegmentBytes(
  url: string,
  signal?: AbortSignal
): Promise<Uint8Array> {
  const response = await fetch(url, {
    method: "GET",
    credentials: "include",
    cache: "no-store",
    ...(signal ? { signal } : {})
  });
  if (!response.ok) {
    throw new Error(formatDanmakuHttpError(response.status));
  }
  const contentType = String(response.headers?.get("content-type") || "").toLowerCase();
  if (contentType.includes("application/json")) {
    const json: unknown = await response.json().catch(() => null);
    if (json && typeof json === "object") {
      const code = "code" in json ? json.code : undefined;
      const message = "message" in json ? json.message : undefined;
      throw new Error(formatBiliJsonError(code, message));
    }
    throw new Error("弹幕接口返回异常 JSON");
  }
  return new Uint8Array(await response.arrayBuffer());
}

export function buildDanmakuSegmentUrl(cid: string, segmentIndex: number): string {
  return `${DANMAKU_SEG_API}?type=1&oid=${encodeURIComponent(cid)}&segment_index=${segmentIndex}`;
}

export async function fetchBiliDanmakuResult(
  options: FetchBiliDanmakuOptions,
  deps: FetchBiliDanmakuDeps = {}
): Promise<DanmakuResult> {
  const cid = String(options.cid ?? "").trim();
  if (!cid || !/^\d+$/.test(cid) || cid === "0") {
    return {
      digest: null,
      status: "fetch_failed",
      error: "无法获取视频 cid"
    };
  }

  const maxSegments = Math.max(1, Math.floor(options.maxSegments ?? DEFAULT_DANMAKU_MAX_SEGMENTS));
  const concurrency = Math.max(1, Math.min(6, Math.floor(options.concurrency ?? DEFAULT_DANMAKU_CONCURRENCY)));
  const plan = planDanmakuSegments(Number(options.durationSeconds ?? 0), maxSegments);
  const transport = deps.fetchSegmentBytes ?? fetchDanmakuSegmentBytes;

  const collected: RawDanmakuElem[] = [];
  let succeededCount = 0;
  let firstError = "";
  let cursor = 0;

  const workerCount = Math.min(concurrency, plan.segmentIndices.length);
  const workers: Promise<void>[] = [];
  for (let w = 0; w < workerCount; w++) {
    workers.push(
      (async () => {
        while (cursor < plan.segmentIndices.length) {
          if (options.signal?.aborted) {
            return;
          }
          const segIndex = plan.segmentIndices[cursor++];
          if (segIndex === undefined) {
            return;
          }
          const url = buildDanmakuSegmentUrl(cid, segIndex);
          try {
            const bytes = await transport(url, options.signal);
            const elems = decodeDmSegMobileReply(bytes);
            for (const elem of elems) {
              collected.push(elem);
            }
            succeededCount += 1;
          } catch (error) {
            if (!firstError) {
              firstError = getErrorMessage(error);
            }
          }
        }
      })()
    );
  }
  await Promise.all(workers);

  if (succeededCount === 0) {
    return {
      digest: null,
      status: "fetch_failed",
      error: firstError || "弹幕分片拉取失败"
    };
  }

  const digest = filterDanmakuElems(collected, {
    ...(options.authorMid !== undefined ? { authorMid: options.authorMid } : {}),
    maxUpItems: options.maxUpItems ?? DEFAULT_DANMAKU_UP_QUOTA,
    maxFeaturedItems: options.maxFeaturedItems ?? DEFAULT_DANMAKU_FEATURED_QUOTA,
    sampledSegments: succeededCount,
    totalSegments: plan.totalSegments
  });

  const hasItems = digest.upItems.length > 0 || digest.featuredItems.length > 0;
  if (!hasItems && firstError) {
    return {
      digest: null,
      status: "fetch_failed",
      error: firstError
    };
  }

  return {
    digest: hasItems ? digest : null,
    status: hasItems ? "present" : "empty"
  };
}

export interface SiteDanmakuLedgerOptions {
  site: SiteId;
  cid?: string;
  durationSeconds?: number;
  authorMid?: string;
  refresh?: boolean;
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
}

export async function fetchSiteDanmakuWithLedger(
  options: SiteDanmakuLedgerOptions,
  deps: SiteDanmakuLedgerDeps = {}
): Promise<DanmakuResult> {
  const site = normalizeSiteId(options.site);
  const ledger: SiteDanmakuLedgerPort = deps.clipState ?? clipState;

  if (!getSiteCapabilities(site).supportsDanmaku) {
    if (ledger.danmakuDigest !== null || ledger.danmakuNotice || ledger.danmakuStatus !== "empty") {
      ledger.setDanmakuDigest(null);
      ledger.setDanmakuStatus("empty");
      ledger.setDanmakuNotice("");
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
  const outcome = await runFetch({
    cid: options.cid ?? "",
    ...(options.durationSeconds !== undefined ? { durationSeconds: options.durationSeconds } : {}),
    ...(options.authorMid !== undefined ? { authorMid: options.authorMid } : {})
  });

  ledger.setDanmakuDigest(outcome.digest);
  ledger.setDanmakuStatus(outcome.status);
  ledger.setDanmakuNotice(
    formatDanmakuIssueNotice({
      status: outcome.status,
      ...(outcome.error ? { error: outcome.error } : {}),
      includeDanmaku: true
    })
  );
  return outcome;
}
