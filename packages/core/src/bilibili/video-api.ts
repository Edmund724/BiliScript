import { isRecord } from "../shared/record.js";
import { parseBvid } from "../shared/brand.js";
import {
  decodeBiliEpisodeStorageKey,
  encodeBiliEpisodeStorageKey,
  type BiliContentKind
} from "../shared/site.js";
import { formatLocalDate } from "../shared/utils.js";
import { getErrorMessage, isAbortedMarkerError, isAbortNamedError, toReadableText } from "../shared/error-helpers.js";
import { logInfo, logWarn } from "../shared/logging.js";
import {
  normalizeVideoTags,
  type Chapter,
  type SubtitleTrack,
  type SubtitleTrackOrigin,
  type VideoTagsStatus
} from "../shared/video-dto.js";
import {
  BILI_DM_VIEW_URL,
  BILI_SUBTITLE_CDN,
  resolveJsonTransport,
  VIDEO_TAGS_TIMEOUT_MS,
  type BiliJsonTransport,
  type JsonTransport
} from "./gateway-core.js";
import {
  buildSubtitleInfoRequests,
  buildBiliApiError,
  type SubtitleInfoRequest
} from "./bili-api-shared.js";
import { mapChaptersFromPlayerData, mapSubtitleTracks } from "./native-payload.js";
import type { BiliResolvedTarget } from "./video-id-shared.js";

export interface VideoPage {
  cid: string;
  page: number;
  part: string;
  duration: number;
  epId?: string;
  aid?: string;
  bvid?: string;
  isPreview?: boolean;
  sectionTitle?: string;
}

export interface VideoPageQuery {
  cid?: string;
  pageIndex?: number;
  epId?: string;
}

export interface VideoMetaLike {
  aid?: string | number;
  bvid?: string;
  storageBvid?: string;
  contentKind?: BiliContentKind;
  epId?: string;
  seasonId?: string;
  defaultCid?: string | number;
  defaultDuration?: string | number;
  pages?: ReadonlyArray<{
    cid?: string | number;
    page?: string | number;
    part?: string;
    duration?: string | number;
    epId?: string | number;
    aid?: string | number;
    bvid?: string;
    isPreview?: boolean;
    sectionTitle?: string;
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
  bvid?: string;
  storageBvid?: string;
  contentKind?: BiliContentKind;
  epId?: string;
  seasonId?: string;
  seasonTitle?: string;
  isPreview?: boolean;
  title: string;
  author: string;
  authorMid?: string;
  coverUrl?: string;
  description: string;
  uploadDate: string;
  defaultCid: string;
  defaultDuration: number;
  pages: VideoPage[];
  tags: string[];
  tagsStatus: VideoTagsStatus;
  upowerBlocked?: boolean;
}

export { VIDEO_TAGS_TIMEOUT_MS };

export interface VideoTagsResult {
  tags: string[];
  tagsStatus: Exclude<VideoTagsStatus, "unsupported">;
}

export interface FetchVideoMetaOptions {
  tagsTimeoutMs?: number;
  activeEpId?: string;
  activeCid?: string;
}

export function resolveVideoPageFromMeta(
  meta: VideoMetaLike | null | undefined,
  query: VideoPageQuery = {}
): ResolvedVideoPage {
  const rawPages = Array.isArray(meta?.pages) ? meta.pages : [];
  const pages: VideoPage[] = rawPages.map((item) => {
    const epId = String(item?.epId ?? "").trim();
    const aid = String(item?.aid ?? "").trim();
    const bvid = String(item?.bvid ?? "").trim();
    const sectionTitle = String(item?.sectionTitle ?? "").trim();
    return {
      cid: String(item?.cid ?? "").trim(),
      page: Number(item?.page || 0) || 0,
      part: String(item?.part || "").trim(),
      duration: Number(item?.duration || 0) || 0,
      ...(epId ? { epId } : {}),
      ...(aid ? { aid } : {}),
      ...(bvid ? { bvid } : {}),
      ...(item?.isPreview ? { isPreview: true } : {}),
      ...(sectionTitle ? { sectionTitle } : {})
    };
  });

  const targetEpId = String(query.epId || "").trim();
  const targetCid = String(query.cid || "").trim();
  const hasExplicitPage = query.pageIndex !== undefined && Number(query.pageIndex) > 0;
  const safePageIndex = hasExplicitPage ? Math.floor(Number(query.pageIndex)) : 1;

  let matched: VideoPage | null = null;
  if (targetEpId) {
    matched = pages.find((item) => item.epId === targetEpId) || null;
  }
  if (!matched && targetCid) {
    matched = pages.find((item) => item.cid === targetCid) || null;
  }
  if (!matched && !hasExplicitPage && (meta?.contentKind === "bangumi" || meta?.contentKind === "cheese")) {
    const metaEpId = String(meta?.epId || "").trim();
    const metaCid = String(meta?.defaultCid || "").trim();
    if (metaEpId) {
      matched = pages.find((item) => item.epId === metaEpId) || null;
    }
    if (!matched && metaCid) {
      matched = pages.find((item) => item.cid === metaCid) || null;
    }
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

export async function fetchSubtitleBodyJson<T = unknown>(
  transport: BiliJsonTransport,
  url: string
): Promise<T[]> {
  const fetchJson = resolveJsonTransport(transport);
  logInfo("[BILISCRIPT] fetch subtitle body");
  const payload = asRecord(await fetchJson(url));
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

async function fetchVideoTagsByUrl(
  transport: JsonTransport,
  url: string,
  logKey: Record<string, unknown>,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<VideoTagsResult> {
  logInfo("[BILISCRIPT] fetch video tags", { url, ...logKey });
  const rawTimeoutMs = Number(options.timeoutMs);
  const timeoutMs = Number.isFinite(rawTimeoutMs) && rawTimeoutMs > 0 ? rawTimeoutMs : VIDEO_TAGS_TIMEOUT_MS;
  if (options.signal?.aborted) {
    return { tags: [], tagsStatus: "fetch_failed" };
  }

  const controller = new AbortController();
  const abort = () => controller.abort();
  const timer = setTimeout(abort, timeoutMs);
  options.signal?.addEventListener("abort", abort, { once: true });
  let result: unknown;
  try {
    const request = transport(url, { signal: controller.signal, timeoutMs });
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.throwIfAborted();
      controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
    });
    result = await Promise.race([request, cancelled]);
  } catch (error) {
    if (!controller.signal.aborted) {
      logWarn("[BILISCRIPT] fetch video tags failed", { ...logKey, error: getErrorMessage(error) });
    } else if (!options.signal?.aborted) {
      logWarn("[BILISCRIPT] fetch video tags timed out", { ...logKey, timeoutMs });
    }
    return { tags: [], tagsStatus: "fetch_failed" };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
  }

  const payload = asRecord(result);
  if (payload?.code !== 0) {
    logWarn("[BILISCRIPT] fetch video tags returned error code", {
      ...logKey,
      code: payload?.code,
      message: payload?.message
    });
    return { tags: [], tagsStatus: "fetch_failed" };
  }

  if (payload.data === null || payload.data === undefined) {
    return { tags: [], tagsStatus: "empty" };
  }
  if (!Array.isArray(payload.data)) {
    logWarn("[BILISCRIPT] fetch video tags returned invalid data", { ...logKey });
    return { tags: [], tagsStatus: "fetch_failed" };
  }

  const tags = normalizeVideoTags(payload.data);
  return {
    tags,
    tagsStatus: tags.length > 0 ? "present" : "empty"
  };
}

export async function fetchVideoTags(
  transport: BiliJsonTransport,
  bvid: string,
  options: { timeoutMs?: number; signal?: AbortSignal } = {}
): Promise<VideoTagsResult> {
  const fetchJson = resolveJsonTransport(transport);
  const url = `https://api.bilibili.com/x/tag/archive/tags?bvid=${encodeURIComponent(bvid)}`;
  return fetchVideoTagsByUrl(fetchJson, url, { bvid }, options);
}

function normalizePositiveId(value: unknown): string {
  const digits = String(value ?? "").trim();
  return /^[1-9]\d*$/.test(digits) ? digits : "";
}

export function normalizeBiliCoverUrl(raw: unknown): string {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return "";
  const candidate = text.startsWith("//")
    ? `https:${text}`
    : /^http:\/\//i.test(text)
      ? `https://${text.slice("http://".length)}`
      : text;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) {
      return "";
    }
    if (!/(^|\.)(?:bilibili|hdslb)\.com$/i.test(parsed.hostname)) {
      return "";
    }
    return parsed.toString();
  } catch {
    return "";
  }
}

function buildUgcVideoMeta(
  data: Record<string, unknown>,
  fallbackBvid: string,
  tagsResult: VideoTagsResult
): VideoMeta {
  const owner = asRecord(data.owner);
  const authorMid = normalizePositiveId(owner?.mid);
  const coverUrl = normalizeBiliCoverUrl(data.pic);
  const pubdate = Number(data.pubdate || 0);
  const pages = Array.isArray(data.pages) ? data.pages : [];
  const seasonId = normalizePositiveId(asRecord(data.ugc_season)?.id) || normalizePositiveId(data.season_id);
  const upowerBlocked = isUpowerBlockedPayload(data);
  const resolvedBvid =
    parseBvid(data.bvid) ??
    parseBvid(fallbackBvid) ??
    String(data.bvid || fallbackBvid || "").trim();

  return {
    aid: String(data.aid || ""),
    ...(resolvedBvid ? { bvid: resolvedBvid, storageBvid: resolvedBvid } : {}),
    contentKind: "ugc",
    ...(seasonId ? { seasonId } : {}),
    title: String(data.title || ""),
    author: String(owner?.name || ""),
    ...(authorMid ? { authorMid } : {}),
    ...(coverUrl ? { coverUrl } : {}),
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

async function fetchUgcVideoMeta(
  transport: JsonTransport,
  queryParam: string,
  logKey: Record<string, unknown>,
  fallbackBvid: string,
  options: FetchVideoMetaOptions = {}
): Promise<VideoMeta> {
  const url = `https://api.bilibili.com/x/web-interface/view?${queryParam}`;
  logInfo("[BILISCRIPT] fetch video meta", { url, ...logKey });
  const tagsAbort = new AbortController();
  let viewPromise: Promise<unknown>;
  try {
    viewPromise = Promise.resolve(transport(url));
  } catch (error) {
    tagsAbort.abort();
    throw error;
  }
  const tagsPromise = fetchVideoTagsByUrl(
    transport,
    `https://api.bilibili.com/x/tag/archive/tags?${queryParam}`,
    logKey,
    {
      ...(options.tagsTimeoutMs !== undefined ? { timeoutMs: options.tagsTimeoutMs } : {}),
      signal: tagsAbort.signal
    }
  );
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
  return buildUgcVideoMeta(asRecord(payload.data) ?? {}, fallbackBvid, await tagsPromise);
}

export function fetchVideoMeta(
  transport: BiliJsonTransport,
  bvid: string,
  options: FetchVideoMetaOptions = {}
): Promise<VideoMeta> {
  const fetchJson = resolveJsonTransport(transport);
  return fetchUgcVideoMeta(fetchJson, `bvid=${encodeURIComponent(bvid)}`, { bvid }, bvid, options);
}

export function fetchVideoMetaByAid(
  transport: BiliJsonTransport,
  aid: string | number,
  options: FetchVideoMetaOptions = {}
): Promise<VideoMeta> {
  const fetchJson = resolveJsonTransport(transport);
  const cleanAid = normalizePositiveId(String(aid ?? "").replace(/^av/i, ""));
  if (!cleanAid) {
    return Promise.reject(new Error("无法获取视频信息"));
  }
  return fetchUgcVideoMeta(fetchJson, `aid=${encodeURIComponent(cleanAid)}`, { aid: cleanAid }, "", options);
}

function normalizePgcDurationSec(raw: unknown): number {
  const value = Number(raw || 0);
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return value >= 36000 ? Math.round(value / 1000) : Math.round(value);
}

function formatPgcEpisodePart(ep: Record<string, unknown>): string {
  const showTitle = String(ep.show_title || "").trim();
  if (showTitle) {
    return showTitle;
  }
  const shortTitle = String(ep.title || "").trim();
  const longTitle = String(ep.long_title || "").trim();
  if (shortTitle && longTitle) {
    if (longTitle.includes(shortTitle)) {
      return longTitle;
    }
    if (/^\d+$/.test(shortTitle)) {
      return `第${shortTitle}话 ${longTitle}`;
    }
    return `${shortTitle} ${longTitle}`;
  }
  if (longTitle) {
    return longTitle;
  }
  if (shortTitle) {
    return /^\d+$/.test(shortTitle) ? `第${shortTitle}话` : shortTitle;
  }
  return String(ep.share_copy || "").trim();
}

function combineSeasonEpisodeTitle(
  seasonTitle: string,
  episodePart: string,
  shareCopy = ""
): string {
  const cleanSeason = seasonTitle.trim();
  const cleanPart = episodePart.trim();
  const cleanShare = shareCopy.trim();
  if (cleanSeason && cleanPart) {
    if (cleanPart.includes(cleanSeason)) {
      return cleanPart;
    }
    return `${cleanSeason} · ${cleanPart}`;
  }
  if (cleanShare) {
    return cleanShare;
  }
  return cleanSeason || cleanPart;
}

function parsePublishDateText(pubTime: unknown, unixSeconds: unknown): string {
  const seconds = Number(unixSeconds || 0);
  if (Number.isFinite(seconds) && seconds > 0) {
    return formatLocalDate(seconds * 1000);
  }
  const text = String(pubTime || "").trim();
  const dateMatch = text.match(/^(\d{4}-\d{2}-\d{2})/);
  return dateMatch?.[1] ?? "";
}

function pickSeasonEpisode<T extends { epId: string; cid: string }>(
  episodes: readonly T[],
  mainEpisodes: readonly T[],
  targetType: "ep" | "ss",
  targetId: string,
  options: { activeEpId?: string; activeCid?: string; lastEpId?: string }
): T | null {
  if (targetType === "ep") {
    return episodes.find((item) => item.epId === targetId) ?? null;
  }
  const activeEpId = normalizePositiveId(options.activeEpId);
  if (activeEpId) {
    const byActiveEp = episodes.find((item) => item.epId === activeEpId);
    if (byActiveEp) {
      return byActiveEp;
    }
  }
  const activeCid = normalizePositiveId(options.activeCid);
  if (activeCid) {
    const byActiveCid = episodes.find((item) => item.cid === activeCid);
    if (byActiveCid) {
      return byActiveCid;
    }
  }
  const lastEpId = normalizePositiveId(options.lastEpId);
  if (lastEpId) {
    const byProgress = episodes.find((item) => item.epId === lastEpId);
    if (byProgress) {
      return byProgress;
    }
  }
  return mainEpisodes[0] ?? episodes[0] ?? null;
}

interface NormalizedSeasonEp {
  epId: string;
  aid: string;
  bvid: string;
  cid: string;
  part: string;
  shareCopy: string;
  coverUrl: string;
  duration: number;
  pubTime: unknown;
  isPreview: boolean;
  sectionTitle: string;
}

async function fetchSeasonMeta(
  transport: JsonTransport,
  target: Extract<BiliResolvedTarget, { kind: "bangumi" | "cheese" }>,
  options: FetchVideoMetaOptions = {}
): Promise<VideoMeta> {
  const isBangumi = target.kind === "bangumi";
  const label = isBangumi ? "番剧" : "课程";
  const query = `${target.targetType === "ep" ? "ep_id" : "season_id"}=${encodeURIComponent(target.id)}`;
  const url = `https://api.bilibili.com/${isBangumi ? "pgc" : "pugv"}/view/web/season?${query}`;
  logInfo("[BILISCRIPT] fetch season meta", { url, target });
  const payload = asRecord(await transport(url));
  if (payload?.code !== 0) {
    throw new Error(toReadableText(payload?.message, `无法获取${label}信息`));
  }
  const root = asRecord(isBangumi ? payload.result : payload.data);
  if (!root) {
    throw new Error(`无法获取${label}信息`);
  }

  const seasonId = normalizePositiveId(root.season_id) || (target.targetType === "ss" ? target.id : "");
  const seasonTitle = String((isBangumi ? root.season_title || root.title : root.title) || "").trim();
  const userStatus = asRecord(root.user_status);
  const progress = asRecord(userStatus?.user_progress) ?? asRecord(userStatus?.progress);
  const lastEpId = normalizePositiveId(progress?.last_ep_id);
  const userVip = userStatus?.vip !== undefined ? Number(userStatus.vip) : undefined;
  const userPayed = userStatus?.payed !== undefined ? Number(userStatus.payed) : undefined;
  const upInfo = asRecord(root.up_info);
  const authorMid = normalizePositiveId(upInfo?.mid);
  const publish = asRecord(root.publish);
  const brief = asRecord(root.brief);

  const seen = new Set<string>();
  const mainEps: NormalizedSeasonEp[] = [];
  const allEps: NormalizedSeasonEp[] = [];

  const collect = (raw: unknown, sectionTitle: string, isMain: boolean) => {
    const ep = asRecord(raw);
    const epId = ep ? normalizePositiveId(ep.id ?? ep.ep_id) : "";
    if (!ep || !epId || seen.has(epId)) return;
    seen.add(epId);
    const epStatus = ep.status !== undefined ? Number(ep.status) : undefined;
    const isPreview =
      ep.is_preview === 1 ||
      ep.is_preview === true ||
      (isBangumi
        ? userVip === 0 && epStatus === 13
        : userPayed !== 1 && (epStatus === 2 || (userPayed === 0 && epStatus !== undefined && epStatus !== 1)));
    const item: NormalizedSeasonEp = {
      epId,
      aid: normalizePositiveId(ep.aid),
      bvid: isBangumi ? parseBvid(ep.bvid) ?? "" : "",
      cid: normalizePositiveId(ep.cid),
      part: isBangumi ? formatPgcEpisodePart(ep) : String(ep.title || "").trim(),
      shareCopy: isBangumi ? String(ep.share_copy || "").trim() : "",
      coverUrl: normalizeBiliCoverUrl(ep.cover),
      duration: isBangumi ? normalizePgcDurationSec(ep.duration) : Number(ep.duration || 0) || 0,
      pubTime: isBangumi ? ep.pub_time : ep.release_date,
      isPreview,
      sectionTitle
    };
    if (isMain) mainEps.push(item);
    allEps.push(item);
  };

  for (const raw of Array.isArray(root.episodes) ? root.episodes : []) collect(raw, "", true);
  if (isBangumi) {
    for (const rawSection of Array.isArray(root.section) ? root.section : []) {
      const sec = asRecord(rawSection);
      const secTitle = String(sec?.title || "").trim();
      for (const raw of Array.isArray(sec?.episodes) ? sec.episodes : []) collect(raw, secTitle, false);
    }
  }

  const matched = pickSeasonEpisode(allEps, isBangumi ? mainEps : allEps, target.targetType, target.id, {
    ...(options.activeEpId ? { activeEpId: options.activeEpId } : {}),
    ...(options.activeCid ? { activeCid: options.activeCid } : {}),
    ...(lastEpId ? { lastEpId } : {})
  });
  if (!matched) {
    throw new Error(isBangumi ? "未找到对应的番剧分集信息" : "未找到对应的课程课时信息");
  }

  const storageBvid = encodeBiliEpisodeStorageKey(target.kind, matched.epId);
  const coverUrl = matched.coverUrl || normalizeBiliCoverUrl(root.cover);
  return {
    aid: matched.aid,
    bvid: matched.bvid,
    ...(storageBvid ? { storageBvid } : {}),
    contentKind: target.kind,
    epId: matched.epId,
    ...(seasonId ? { seasonId } : {}),
    ...(seasonTitle ? { seasonTitle } : {}),
    ...(matched.isPreview ? { isPreview: true } : {}),
    title: combineSeasonEpisodeTitle(seasonTitle, matched.part, matched.shareCopy),
    author: String(upInfo?.uname || "").trim(),
    ...(authorMid ? { authorMid } : {}),
    ...(coverUrl ? { coverUrl } : {}),
    description: String((isBangumi ? root.evaluate : root.subtitle || brief?.content) || "").trim(),
    uploadDate: parsePublishDateText(isBangumi ? publish?.pub_time : "", matched.pubTime),
    defaultCid: matched.cid,
    defaultDuration: matched.duration,
    pages: allEps.map((ep, index) => ({
      cid: ep.cid,
      page: index + 1,
      part: ep.part,
      duration: ep.duration,
      epId: ep.epId,
      ...(ep.aid ? { aid: ep.aid } : {}),
      ...(ep.bvid ? { bvid: ep.bvid } : {}),
      ...(ep.isPreview ? { isPreview: true } : {}),
      ...(ep.sectionTitle ? { sectionTitle: ep.sectionTitle } : {})
    })),
    tags: [],
    tagsStatus: "unsupported"
  };
}

export async function fetchBiliTargetMeta(
  transport: BiliJsonTransport,
  target: BiliResolvedTarget,
  options: FetchVideoMetaOptions = {}
): Promise<VideoMeta> {
  const fetchJson = resolveJsonTransport(transport);
  switch (target.kind) {
    case "ugc":
      return fetchVideoMeta(fetchJson, target.bvid, options);
    case "ugc-av":
      return fetchVideoMetaByAid(fetchJson, target.aid, options);
    case "bangumi":
    case "cheese":
      return fetchSeasonMeta(fetchJson, target, options);
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }
}

export interface ResolvedBiliTargetUnit {
  meta: VideoMeta;
  page: VideoPage | null;
  contentKind: BiliContentKind;
  storageBvid: string;
  realBvid: string;
  cid: string;
  aid: string;
  epId: string;
  seasonId: string;
  isPreview: boolean;
  pageIndex: number;
  pageCount: number;
  pageTitle: string;
  duration: number;
  subtitleBundleParams: FetchSubtitleBundleParams;
}

export interface FetchBiliTargetUnitOptions extends FetchVideoMetaOptions, VideoPageQuery {}

export function resolveBiliTargetUnit(
  target: BiliResolvedTarget,
  meta: VideoMeta,
  query: VideoPageQuery = {}
): ResolvedBiliTargetUnit {
  const contentKind: BiliContentKind =
    meta.contentKind === "bangumi" || meta.contentKind === "cheese"
      ? meta.contentKind
      : target.kind === "bangumi" || target.kind === "cheese"
        ? target.kind
        : "ugc";
  const hasExplicitPage = query.pageIndex !== undefined && Number(query.pageIndex) > 0;
  const effectiveQuery: VideoPageQuery = {
    ...(query.cid ? { cid: query.cid } : {}),
    ...(hasExplicitPage ? { pageIndex: query.pageIndex } : {}),
    ...(query.epId
      ? { epId: query.epId }
      : !hasExplicitPage && !query.cid && meta.epId
        ? { epId: meta.epId }
        : {})
  };
  const resolved = resolveVideoPageFromMeta(meta, effectiveQuery);
  const epId = String(
    resolved.page?.epId ||
      meta.epId ||
      ((target.kind === "bangumi" || target.kind === "cheese") && target.targetType === "ep"
        ? target.id
        : "")
  ).trim();
  const seasonId = String(
    meta.seasonId ||
      ((target.kind === "bangumi" || target.kind === "cheese") && target.targetType === "ss"
        ? target.id
        : "")
  ).trim();
  const aid = String(
    resolved.page?.aid || meta.aid || (target.kind === "ugc-av" ? target.aid : "")
  ).trim();
  const realBvid =
    parseBvid(resolved.page?.bvid) ??
    parseBvid(meta.bvid) ??
    (target.kind === "ugc" ? parseBvid(target.bvid) ?? "" : "");
  const storageBvid =
    contentKind === "bangumi" || contentKind === "cheese"
      ? encodeBiliEpisodeStorageKey(contentKind, epId) || String(meta.storageBvid || "").trim()
      : parseBvid(meta.storageBvid) ?? realBvid;
  const isPreview = Boolean(resolved.page?.isPreview ?? meta.isPreview);
  const subtitleBundleParams: FetchSubtitleBundleParams = {
    ...(realBvid ? { bvid: realBvid } : {}),
    ...(resolved.cid ? { cid: resolved.cid } : {}),
    ...(aid ? { aid } : {}),
    ...(epId ? { epId } : {}),
    ...(!epId && (meta.upowerBlocked || isPreview || contentKind !== "ugc") ? { skipAnonymous: true } : {})
  };

  return {
    meta,
    page: resolved.page,
    contentKind,
    storageBvid,
    realBvid,
    cid: resolved.cid,
    aid,
    epId,
    seasonId,
    isPreview,
    pageIndex: resolved.pageIndex,
    pageCount: resolved.pageCount,
    pageTitle: resolved.pageTitle,
    duration: resolved.duration,
    subtitleBundleParams
  };
}

export async function fetchBiliTargetUnit(
  transport: BiliJsonTransport,
  target: BiliResolvedTarget,
  options: FetchBiliTargetUnitOptions = {}
): Promise<ResolvedBiliTargetUnit> {
  const fetchJson = resolveJsonTransport(transport);
  const activeCid = options.activeCid ?? options.cid;
  const activeEpId = options.activeEpId ?? options.epId;
  const meta = await fetchBiliTargetMeta(fetchJson, target, {
    ...(options.tagsTimeoutMs !== undefined ? { tagsTimeoutMs: options.tagsTimeoutMs } : {}),
    ...(activeEpId ? { activeEpId } : {}),
    ...(activeCid ? { activeCid } : {})
  });
  const unit = resolveBiliTargetUnit(target, meta, {
    ...(options.cid ? { cid: options.cid } : {}),
    ...(options.pageIndex !== undefined ? { pageIndex: options.pageIndex } : {}),
    ...(options.epId ? { epId: options.epId } : {})
  });
  if (!unit.cid) {
    throw new Error("视频信息缺少 cid，无法定位分P");
  }
  if (!unit.storageBvid) {
    throw new Error(
      target.kind === "ugc-av"
        ? "无法从 av 号解析出有效的 BV 视频标识"
        : "无法解析当前视频的唯一标识"
    );
  }
  return unit;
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
  absence?: "empty" | "anonymous-empty" | "anonymous-failed";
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

export function formatBiliSubtitleAccessBlockerMessage(
  blocker: BiliSubtitleAccessBlocker,
  subject = "该视频"
): string {
  switch (blocker) {
    case "bili-login-required":
      return `未登录 B 站，无法获取${subject}字幕，请先在浏览器登录 B 站后重试`;
    case "upower-exclusive":
      return `${subject}为充电专属视频，无法获取完整字幕`;
    default: {
      const _exhaustive: never = blocker;
      return _exhaustive;
    }
  }
}

function readSubtitleTracks(data: Record<string, unknown> | null, source: string) {
  const raw = asRecord(data?.subtitle)?.subtitles;
  const tracks = Array.isArray(raw) ? mapSubtitleTracks(raw, source).filter(track => track.subtitleUrl) : [];
  return { tracks, empty: Array.isArray(raw) && raw.length === 0 };
}

async function fetchAnonymousTracks(transport: JsonTransport, aid: string, cid: string) {
  const url = `${BILI_DM_VIEW_URL}?aid=${aid}&oid=${cid}&type=1`;
  const payload = asRecord(await transport(url));
  if (payload?.code !== 0) return null;
  const { tracks, empty } = readSubtitleTracks(asRecord(payload.data), "dm-view");
  const accepted = tracks.flatMap(track => {
    const subtitleUrl = track.subtitleUrl.replace(/^http:\/\//i, "https://");
    if (!subtitleUrl.startsWith(BILI_SUBTITLE_CDN)) return [];
    const path = subtitleUrl.slice(BILI_SUBTITLE_CDN.length).replace(/[?#].*$/, "");
    const ai = /^ai_subtitle\/prod\/(\d*)[a-f0-9]{32}$/i.exec(path);
    if (ai?.[1] && ai[1] !== aid + cid) return [];
    if (!ai && !/^subtitle\/[a-f0-9]{40}\.json$/i.test(path)) return [];
    const lanDoc = track.lanDoc?.replace(/（自动(?:生成|翻译)）$/, "") || track.lan;
    return [{ ...track, lanDoc, subtitleUrl }];
  });
  return { tracks: accepted, empty };
}

export interface FetchSubtitleBundleParams {
  bvid?: string | number;
  cid?: string | number;
  aid?: string | number;
  epId?: string | number;
  skipAnonymous?: boolean;
}

export async function fetchSubtitleBundle(
  transport: BiliJsonTransport,
  params: FetchSubtitleBundleParams,
  onRetry?: (error: unknown) => void
): Promise<SubtitleBundleResult> {
  const fetchJson = resolveJsonTransport(transport);
  const rawBvid = String(params.bvid ?? "").trim();
  const realBvid = parseBvid(rawBvid) ?? "";
  const inferredEpId = decodeBiliEpisodeStorageKey(rawBvid)?.epId ?? "";
  const effectiveEpId = normalizePositiveId(params.epId) || inferredEpId;
  const sanitizedParams: FetchSubtitleBundleParams = {
    ...(realBvid ? { bvid: realBvid } : {}),
    ...(params.cid !== undefined ? { cid: params.cid } : {}),
    ...(params.aid !== undefined ? { aid: params.aid } : {}),
    ...(effectiveEpId ? { epId: effectiveEpId } : {}),
    ...(params.skipAnonymous ? { skipAnonymous: true } : {})
  };
  try {
    return await fetchSubtitleBundleInner(fetchJson, sanitizedParams, onRetry);
  } catch (error) {
    logWarn("[BILISCRIPT] subtitles API request failed", {
      bvid: realBvid,
      cid: params.cid,
      aid: params.aid,
      ...(effectiveEpId ? { epId: effectiveEpId } : {}),
      message: getErrorMessage(error)
    });
    throw error;
  }
}

async function fetchSubtitleBundleInner(
  transport: JsonTransport,
  params: FetchSubtitleBundleParams,
  onRetry?: (error: unknown) => void
): Promise<SubtitleBundleResult> {
  const { bvid, cid, aid, epId } = params;
  logInfo("[BILISCRIPT] fetch subtitles list", {
    bvid,
    cid,
    aid,
    ...(epId !== undefined ? { epId } : {})
  });
  const requests: SubtitleInfoRequest[] = buildSubtitleInfoRequests(params);

  const fetchByRequest = async (request: SubtitleInfoRequest) => {
    const rawPayload = await transport(request.url);
    const payload = asRecord(rawPayload);
    if (payload?.code !== 0) {
      throw buildBiliApiError(rawPayload, "无法获取字幕列表");
    }

    return { data: asRecord(payload.data), source: request.source };
  };

  const primaryRequest = requests[0];
  if (!primaryRequest) {
    return { tracks: [], chapters: [] };
  }

  const { data, source } = await fetchByRequest(primaryRequest).catch(primaryError => {
    const fallbackRequest = requests[1];
    if (!fallbackRequest) throw primaryError;
    onRetry?.(primaryError);
    return fetchByRequest(fallbackRequest);
  });
  const chapters = mapChaptersFromPlayerData(data);
  const { tracks, empty } = readSubtitleTracks(data, source);
  const result: SubtitleBundleResult = {
    tracks,
    chapters,
    ...(empty ? { absence: "empty" } : {}),
    ...(isUpowerBlockedPayload(data) ? { upowerBlocked: true } : {}),
    ...(isLoginRequiredPayload(data) ? { loginRequired: true } : {})
  };
  if (result.tracks.length || !result.loginRequired || result.upowerBlocked || params.skipAnonymous || epId) {
    return result;
  }
  const videoId = normalizePositiveId(aid);
  const partId = normalizePositiveId(cid);
  if (!videoId || !partId || normalizePositiveId(data?.login_mid)) return result;
  try {
    const anonymous = await fetchAnonymousTracks(transport, videoId, partId);
    if (!anonymous) return { ...result, absence: "anonymous-failed" };
    if (anonymous.tracks.length) return { tracks: anonymous.tracks, chapters };
    if (anonymous.empty && empty) return { ...result, absence: "anonymous-empty" };
  } catch (error) {
    if (isAbortedMarkerError(error) || isAbortNamedError(error)) throw error;
    logWarn("[BILISCRIPT] anonymous subtitle request failed", { aid, cid });
    return { ...result, absence: "anonymous-failed" };
  }
  return result;
}
