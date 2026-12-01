import { formatLocalDate } from "../shared/utils.js";
import { getErrorMessage, toReadableText } from "../shared/error-helpers.js";
import { logInfo, logWarn } from "../shared/logging.js";
import {
  normalizeVideoTags,
  type Chapter,
  type SubtitleTrack,
  type SubtitleTrackOrigin,
  type VideoTagsStatus
} from "../shared/video-dto.js";
import type { JsonTransport } from "./gateway-core.js";
import {
  buildSubtitleInfoRequests,
  buildBiliApiError,
  type SubtitleInfoRequest
} from "./bili-api-shared.js";
import { mapChaptersFromPlayerData, mapSubtitleTracks } from "./native-payload.js";

export interface VideoPage {
  cid: string;
  page: number;
  part: string;
  duration: number;
}

export interface VideoPageQuery {
  cid?: string;
  pageIndex?: number;
}

export interface VideoMetaLike {
  aid?: string | number;
  defaultCid?: string | number;
  defaultDuration?: string | number;
  pages?: ReadonlyArray<{
    cid?: string | number;
    page?: string | number;
    part?: string;
    duration?: string | number;
  }>;
}

export interface ResolvedVideoPage {
  page: VideoPage | null;
  cid: string;
  pageIndex: number;
  pageTitle: string;
  duration: number;
  pageCount: number;
}

export interface VideoMeta {
  aid: string;
  title: string;
  author: string;
  description: string;
  uploadDate: string;
  defaultCid: string;
  defaultDuration: number;
  pages: VideoPage[];
  tags: string[];
  tagsStatus: VideoTagsStatus;
  upowerBlocked?: boolean;
}

export const VIDEO_TAGS_TIMEOUT_MS = 2500;

export interface VideoTagsResult {
  tags: string[];
  tagsStatus: Exclude<VideoTagsStatus, "unsupported">;
}

export interface FetchVideoMetaOptions {
  tagsTimeoutMs?: number;
}

export function resolveVideoPageFromMeta(
  meta: VideoMetaLike | null | undefined,
  query: VideoPageQuery = {}
): ResolvedVideoPage {
  const rawPages = Array.isArray(meta?.pages) ? meta.pages : [];
  const pages: VideoPage[] = rawPages.map((item) => ({
    cid: String(item?.cid ?? "").trim(),
    page: Number(item?.page || 0) || 0,
    part: String(item?.part || "").trim(),
    duration: Number(item?.duration || 0) || 0
  }));

  const targetCid = String(query.cid || "").trim();
  const hasExplicitPage = query.pageIndex !== undefined && Number(query.pageIndex) > 0;
  const safePageIndex = hasExplicitPage ? Math.floor(Number(query.pageIndex)) : 1;

  let matched: VideoPage | null = null;
  if (targetCid) {
    matched = pages.find((item) => item.cid === targetCid) || null;
  }
  if (!matched) {
    matched =
      pages.find((item) => item.page === safePageIndex && Boolean(item.cid)) ||
      pages.find((item) => item.page === safePageIndex) ||
      null;
  }
  if (!matched && safePageIndex > 0) {
    const byPos = pages[safePageIndex - 1];
    if (byPos) {
      matched = byPos;
    }
  }

  const firstWithCid = pages.find((item) => Boolean(item.cid));
  const cid = String(targetCid || matched?.cid || firstWithCid?.cid || meta?.defaultCid || "").trim();
  const firstWithDuration = pages.find((item) => item.duration > 0);
  const duration =
    (matched && matched.duration > 0 ? matched.duration : 0) ||
    firstWithDuration?.duration ||
    (Number(meta?.defaultDuration || 0) || 0);
  const pageIndex = matched?.page && matched.page > 0 ? matched.page : safePageIndex;
  const pageTitle = matched?.part || "";

  return {
    page: matched,
    cid,
    pageIndex,
    pageTitle,
    duration,
    pageCount: pages.length
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export async function fetchSubtitleBodyJson<T = unknown>(
  transport: JsonTransport,
  url: string
): Promise<T[]> {
  logInfo("[BILISCRIPT] fetch subtitle body", { url });
  const payload = asRecord(await transport(url));
  return Array.isArray(payload?.body) ? (payload.body as T[]) : [];
}

function isUpowerBlockedPayload(data: Record<string, unknown> | null | undefined): boolean {
  return Boolean(data?.is_upower_exclusive) && !Boolean(data?.is_upower_play);
}

function isLoginRequiredPayload(data: Record<string, unknown> | null | undefined): boolean {
  if (!data) {
    return false;
  }
  if (Boolean(data.need_login_subtitle)) {
    return true;
  }
  return data.login_mid === 0 || data.login_mid === "0";
}

export async function fetchVideoTags(
  transport: JsonTransport,
  bvid: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<VideoTagsResult> {
  const url = `https://api.bilibili.com/x/tag/archive/tags?bvid=${encodeURIComponent(bvid)}`;
  logInfo("[BILISCRIPT] fetch video tags", { url, bvid });
  const rawTimeoutMs = Number(options.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeoutMs) && rawTimeoutMs > 0 ? rawTimeoutMs : VIDEO_TAGS_TIMEOUT_MS;
  if (options.signal?.aborted) {
    return { tags: [], tagsStatus: "fetch_failed" };
  }

  let requestPromise: Promise<unknown>;
  try {
    requestPromise = Promise.resolve(transport(url));
  } catch (error) {
    logWarn("[BILISCRIPT] fetch video tags failed", { bvid, error: getErrorMessage(error) });
    return { tags: [], tagsStatus: "fetch_failed" };
  }

  type RequestOutcome =
    | { ok: true; payload: unknown }
    | { ok: false; error: unknown }
    | { ok: false; timedOut: true };

  const settledRequest: Promise<RequestOutcome> = requestPromise.then(
    (payload) => ({ ok: true as const, payload }),
    (error) => ({ ok: false as const, error })
  );

  let timer: ReturnType<typeof setTimeout> | null = null;
  let onAbort: (() => void) | null = null;
  const timeoutPromise = new Promise<RequestOutcome>((resolve) => {
    timer = setTimeout(() => {
      resolve({ ok: false, timedOut: true });
    }, timeoutMs);
    if (options.signal) {
      onAbort = () => {
        resolve({ ok: false, timedOut: true });
      };
      options.signal.addEventListener("abort", onAbort, { once: true });
    }
  });

  let outcome: RequestOutcome;
  try {
    outcome = await Promise.race([settledRequest, timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
    if (options.signal && onAbort) {
      options.signal.removeEventListener("abort", onAbort);
    }
  }

  if (!outcome.ok) {
    if ("timedOut" in outcome) {
      if (!options.signal?.aborted) {
        logWarn("[BILISCRIPT] fetch video tags timed out", { bvid, timeoutMs });
      }
      return { tags: [], tagsStatus: "fetch_failed" };
    }
    logWarn("[BILISCRIPT] fetch video tags failed", { bvid, error: getErrorMessage(outcome.error) });
    return { tags: [], tagsStatus: "fetch_failed" };
  }

  const payload = asRecord(outcome.payload);
  if (payload?.code !== 0) {
    logWarn("[BILISCRIPT] fetch video tags returned error code", {
      bvid,
      code: payload?.code,
      message: payload?.message
    });
    return { tags: [], tagsStatus: "fetch_failed" };
  }

  if (payload.data === null || payload.data === undefined) {
    return { tags: [], tagsStatus: "empty" };
  }
  if (!Array.isArray(payload.data)) {
    logWarn("[BILISCRIPT] fetch video tags returned invalid data", { bvid });
    return { tags: [], tagsStatus: "fetch_failed" };
  }

  const tags = normalizeVideoTags(payload.data);
  return {
    tags,
    tagsStatus: tags.length > 0 ? "present" : "empty"
  };
}

export async function fetchVideoMeta(
  transport: JsonTransport,
  bvid: string,
  options: FetchVideoMetaOptions = {}
): Promise<VideoMeta> {
  const url = `https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`;
  logInfo("[BILISCRIPT] fetch video meta", { url, bvid });
  const tagsAbort = new AbortController();
  let viewPromise: Promise<unknown>;
  try {
    viewPromise = Promise.resolve(transport(url));
  } catch (error) {
    tagsAbort.abort();
    throw error;
  }
  const tagsPromise = fetchVideoTags(transport, bvid, {
    ...(options.tagsTimeoutMs !== undefined ? { timeoutMs: options.tagsTimeoutMs } : {}),
    signal: tagsAbort.signal
  });

  let payload: Record<string, unknown> | null;
  try {
    payload = asRecord(await viewPromise);
    if (payload?.code !== 0) {
      throw new Error(toReadableText(payload?.message, "无法获取视频信息"));
    }
  } catch (error) {
    tagsAbort.abort();
    throw error;
  }

  const tagsResult = await tagsPromise;
  const data = asRecord(payload.data) ?? {};
  const owner = asRecord(data.owner);
  const pubdate = Number(data.pubdate || 0);
  const pages = Array.isArray(data.pages) ? data.pages : [];
  const upowerBlocked = isUpowerBlockedPayload(data);

  return {
    aid: String(data.aid || ""),
    title: String(data.title || ""),
    author: String(owner?.name || ""),
    description: String(data.desc || ""),
    uploadDate: pubdate > 0 ? formatLocalDate(pubdate * 1000) : "",
    defaultCid: data.cid ? String(data.cid) : "",
    defaultDuration: Number(data.duration || 0) || 0,
    pages: pages.map((item) => {
      const record = asRecord(item);
      return {
        cid: String(record?.cid || ""),
        page: Number(record?.page || 0) || 0,
        part: String(record?.part || "").trim(),
        duration: Number(record?.duration || 0) || 0
      };
    }),
    tags: tagsResult.tags,
    tagsStatus: tagsResult.tagsStatus,
    ...(upowerBlocked ? { upowerBlocked: true } : {})
  };
}

export type {
  Chapter,
  SubtitleTrack,
  SubtitleTrackOrigin,
  VideoTagsStatus
} from "../shared/video-dto.js";

export interface SubtitleBundleResult {
  tracks: SubtitleTrack[];
  chapters: Chapter[];
  upowerBlocked?: boolean;
  loginRequired?: boolean;
}

export type BiliSubtitleAccessBlocker = "upower-exclusive" | "bili-login-required";

export function resolveBiliSubtitleAccessBlocker(
  meta?: Pick<VideoMeta, "upowerBlocked"> | null,
  bundle?: Pick<SubtitleBundleResult, "upowerBlocked" | "loginRequired"> | null
): BiliSubtitleAccessBlocker | null {
  if (meta?.upowerBlocked || bundle?.upowerBlocked) {
    return "upower-exclusive";
  }
  if (bundle?.loginRequired) {
    return "bili-login-required";
  }
  return null;
}

function buildSubtitleBundleResult(result: {
  chapters: Chapter[];
  withUrl: SubtitleTrack[];
  upowerBlocked: boolean;
  loginRequired: boolean;
}): SubtitleBundleResult {
  return {
    tracks: result.withUrl,
    chapters: result.chapters,
    ...(result.upowerBlocked ? { upowerBlocked: true } : {}),
    ...(result.loginRequired ? { loginRequired: true } : {})
  };
}

export async function fetchSubtitleBundle(
  transport: JsonTransport,
  params: { bvid?: string | number; cid?: string | number; aid?: string | number }
): Promise<SubtitleBundleResult> {
  const { bvid, cid, aid } = params;
  try {
    return await fetchSubtitleBundleInner(transport, params);
  } catch (error) {
    logWarn("[BILISCRIPT] subtitles API request failed", {
      bvid,
      cid,
      aid,
      message: getErrorMessage(error)
    });
    throw error;
  }
}

async function fetchSubtitleBundleInner(
  transport: JsonTransport,
  params: { bvid?: string | number; cid?: string | number; aid?: string | number }
): Promise<SubtitleBundleResult> {
  const { bvid, cid, aid } = params;
  logInfo("[BILISCRIPT] fetch subtitles list", { bvid, cid, aid });
  const requests: SubtitleInfoRequest[] = buildSubtitleInfoRequests(params);

  const fetchByRequest = async (request: SubtitleInfoRequest) => {
    const rawPayload = await transport(request.url);
    const payload = asRecord(rawPayload);
    if (payload?.code !== 0) {
      throw buildBiliApiError(rawPayload, "无法获取字幕列表");
    }

    const data = asRecord(payload.data);
    const subtitleBlock = asRecord(data?.subtitle);
    const rawSubtitles = Array.isArray(subtitleBlock?.subtitles) ? subtitleBlock.subtitles : [];
    const chapters = mapChaptersFromPlayerData(data ?? undefined);
    const subtitles = mapSubtitleTracks(rawSubtitles, request.source);
    const withUrl = subtitles.filter((item) => item.subtitleUrl);
    const upowerBlocked = isUpowerBlockedPayload(data);
    const loginRequired = isLoginRequiredPayload(data);
    return { chapters, withUrl, upowerBlocked, loginRequired };
  };

  const primaryRequest = requests[0];
  if (!primaryRequest) {
    return { tracks: [], chapters: [] };
  }

  try {
    return buildSubtitleBundleResult(await fetchByRequest(primaryRequest));
  } catch (primaryError) {
    const fallbackRequest = requests[1];
    if (fallbackRequest) {
      return buildSubtitleBundleResult(await fetchByRequest(fallbackRequest));
    }
    throw primaryError;
  }
}
