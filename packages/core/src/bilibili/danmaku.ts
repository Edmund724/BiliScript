import type { HttpStreamPort } from "../ports/http-stream.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import type { DanmakuResult } from "../shared/video-dto.js";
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
  http?: HttpStreamPort;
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

function readHeaderCaseInsensitive(
  headers: Readonly<Record<string, string>>,
  target: string
): string {
  const lowerTarget = target.toLowerCase();
  const direct = headers[lowerTarget];
  if (typeof direct === "string") {
    return direct;
  }
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lowerTarget) {
      return value;
    }
  }
  return "";
}

export function createHttpStreamDanmakuTransport(http: HttpStreamPort): DanmakuBinaryTransport {
  return async (url: string, signal?: AbortSignal): Promise<Uint8Array> => {
    const response = await http.request({
      url,
      method: "GET",
      credentials: "include",
      ...(signal ? { signal } : {})
    });
    if (!response.ok) {
      throw new Error(formatDanmakuHttpError(response.status));
    }
    const contentType = readHeaderCaseInsensitive(response.headers, "content-type").toLowerCase();
    if (contentType.includes("application/json")) {
      const json: unknown = await response.json().catch(() => null);
      if (json && typeof json === "object") {
        const code = "code" in json ? json.code : undefined;
        const message = "message" in json ? json.message : undefined;
        throw new Error(formatBiliJsonError(code, message));
      }
      throw new Error("弹幕接口返回异常 JSON");
    }
    return response.bytes();
  };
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

  const transport =
    deps.fetchSegmentBytes ?? (deps.http ? createHttpStreamDanmakuTransport(deps.http) : null);
  if (!transport) {
    return {
      digest: null,
      status: "fetch_failed",
      error: "缺少弹幕传输层"
    };
  }

  const maxSegments = Math.max(1, Math.floor(options.maxSegments ?? DEFAULT_DANMAKU_MAX_SEGMENTS));
  const concurrency = Math.max(1, Math.min(6, Math.floor(options.concurrency ?? DEFAULT_DANMAKU_CONCURRENCY)));
  const plan = planDanmakuSegments(Number(options.durationSeconds ?? 0), maxSegments);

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
