import {
  fetchBiliTargetUnit,
  fetchSubtitleBodyJson,
  fetchSubtitleBundle,
  formatBiliSubtitleAccessBlockerMessage,
  resolveBiliSubtitleAccessBlocker
} from "../bilibili/video-api.js";
import { parseBiliTargetInput } from "../bilibili/target-input.js";
import type { BiliResolvedTarget } from "../bilibili/video-id-shared.js";
import type { JsonTransport } from "../bilibili/gateway-core.js";
import type { HttpStreamPort } from "../ports/http-stream.js";
import { formatClock, shouldUseHoursForRange } from "../shared/clock-text.js";
import { YOUTUBE_BROADCAST_RESTRICTED_MESSAGE } from "../shared/content-error-sentinels.js";
import { getErrorMessage } from "../shared/error-helpers.js";
import {
  decodeVideoStorageBvid,
  encodeVideoStorageBvid,
  formatBiliStorageDisplayId,
  isEncodedYoutubeStorageBvid,
  YOUTUBE_UNIT_CID,
  type BiliContentKind,
  type SiteId
} from "../shared/site.js";
import type { ChapterItem, SubtitleBodyItem } from "../shared/video-dto.js";
import { normalizeSubtitleItems } from "../subtitle/signature.js";
import { normalizeSubtitleTracks, pickPreferredSubtitle } from "../subtitle/track-selection-core.js";
import type { AiProvider } from "./types.js";
import {
  buildCanonicalYoutubeWatchUrl,
  isOfficialGeminiNativeEndpoint
} from "./youtube-native-video.js";
import {
  buildVideoDeepLink,
  extractYoutubeIdFromAnyInput,
  normalizeCrossVideoCacheKey,
  parseCrossVideoTarget,
  type CrossVideoPageSummary,
  type CrossVideoRecord,
  type CurrentVideoAnchorHint,
  type ParsedCrossVideoTarget
} from "./cross-video-types.js";
import { unwrapL1IndexEnvelope } from "./l1-index-schema.js";

export interface CrossVideoSubtitleTrackEntry {
  items: SubtitleBodyItem[];
  updatedAt?: number;
}

export interface CrossVideoSubtitlePageRecord {
  bvid: string;
  cid: string;
  lastUsed?: number;
  rawTracks?: Record<string, CrossVideoSubtitleTrackEntry>;
  segmentedTracks?: Record<string, CrossVideoSubtitleTrackEntry>;
}

export interface CrossVideoAiArtifactRecord {
  family: string;
  bvid: string;
  cid: string;
  payload: unknown;
}

export interface CrossVideoConversationMetaRecord {
  bvid?: string;
  cid?: string;
  title?: string;
  contextTitle?: string;
  contextUrl?: string;
  contextRef?: unknown;
}

export interface CrossVideoStoreLike {
  getPageRecord(bvid: string, cid: string): Promise<CrossVideoSubtitlePageRecord | null | undefined>;
  listPageRecords(): Promise<CrossVideoSubtitlePageRecord[]>;
  listAllAiArtifacts(): Promise<CrossVideoAiArtifactRecord[]>;
  listConversationMetas(): Promise<CrossVideoConversationMetaRecord[]>;
}

export interface CrossVideoTabSnapshot {
  site?: SiteId;
  tabId: number;
  bvid: string;
  cid: string;
  contentKind?: BiliContentKind;
  epId?: string;
  seasonId?: string;
}

export interface CrossVideoVideoInfo {
  site?: SiteId;
  bvid: string;
  aid?: string;
  cid?: string;
  title: string;
  author?: string;
  description?: string;
  uploadDate?: string;
  duration?: number;
  page?: number;
  pageCount?: number;
}

export interface CrossVideoPageInfo {
  cid?: string;
  page?: number;
  part?: string;
  duration?: number;
}

export interface CrossVideoChapterInfo {
  title: string;
  from: number;
  to: number;
}

export interface CrossVideoSubtitlePayload {
  language?: string;
  items: SubtitleBodyItem[];
}

export interface CrossVideoSubtitlesResult {
  video: CrossVideoVideoInfo;
  pages?: readonly CrossVideoPageInfo[];
  chapters?: readonly CrossVideoChapterInfo[];
  subtitle?: CrossVideoSubtitlePayload;
}

export interface CrossVideoContentSubtitlesResult {
  site?: SiteId;
  bvid: string;
  cid: string;
  pageIndex?: number;
  video?: CrossVideoVideoInfo;
  chapters?: readonly CrossVideoChapterInfo[];
  subtitle?: CrossVideoSubtitlePayload;
}

export interface CrossVideoTabBridge {
  listTabs: () => Promise<CrossVideoTabSnapshot[]>;
  getTabSubtitles: (tabId: number) => Promise<CrossVideoSubtitlesResult | null>;
  collectYoutubeTempTab: (
    url: string,
    options?: { timeoutMs?: number; signal?: AbortSignal | null }
  ) => Promise<CrossVideoContentSubtitlesResult | null>;
}

export interface CrossVideoPublicSubtitlesRequest {
  url?: string;
  videoId?: string;
  bvid?: string;
  language?: string;
  timeoutMs?: number;
}

export interface CrossVideoPublicSubtitlesCallOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  requestId?: string;
}

export interface CrossVideoPublicSubtitlesResult extends CrossVideoSubtitlesResult {
  reason?: string;
}

export interface CrossVideoPublicSubtitlesPort {
  fetchPublicVideoSubtitles(
    input: CrossVideoPublicSubtitlesRequest,
    callOptions?: CrossVideoPublicSubtitlesCallOptions
  ): Promise<CrossVideoPublicSubtitlesResult>;
}

export interface YoutubePublicOembedInfo {
  title?: string;
  author?: string;
}

export interface CrossVideoFetcherDeps {
  store: CrossVideoStoreLike;
  biliTransport: JsonTransport;
  tabBridge: CrossVideoTabBridge;
  hostClient?: CrossVideoPublicSubtitlesPort | null;
  provider?: Pick<AiProvider, "protocol" | "baseUrl" | "model"> | null;
  currentContext?: CurrentVideoAnchorHint;
  subtitleSegmentationStrategy?: string | (() => string | Promise<string>);
  http?: HttpStreamPort | null;
  fetchYoutubeOembed?: (watchUrl: string, signal?: AbortSignal | null) => Promise<YoutubePublicOembedInfo | null>;
}

export interface FetchCrossVideoOptions {
  preferSubtitles?: boolean;
  signal?: AbortSignal | null;
}

export interface CrossVideoFetchResult {
  record: CrossVideoRecord;
  tiersAttempted: string[];
}

const PREVIEW_MAX_CHARS = 3600;
const PREVIEW_MAX_LINES = 45;
const TEMP_TAB_DEFAULT_TIMEOUT_MS = 22_000;

function pickBestPageTrack(page: CrossVideoSubtitlePageRecord, strategy?: string): SubtitleBodyItem[] {
  if (String(strategy ?? "").trim().toLowerCase() !== "off") {
    const segmented = Object.values(page.segmentedTracks || {})
      .filter((t) => Array.isArray(t?.items) && t.items.length > 0)
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    if (segmented[0]) {
      return segmented[0].items;
    }
  }
  const raw = Object.values(page.rawTracks || {})
    .filter((t) => Array.isArray(t?.items) && t.items.length > 0)
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  return raw[0]?.items ?? [];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function fetchYoutubeOembedWithHttp(
  http: HttpStreamPort,
  watchUrl: string,
  signal?: AbortSignal | null
): Promise<YoutubePublicOembedInfo | null> {
  try {
    const oembedUrl = `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`;
    const resp = await http.request({
      url: oembedUrl,
      method: "GET",
      ...(signal ? { signal } : {})
    });
    if (!resp.ok) return null;
    const data: unknown = await resp.json();
    if (!isPlainRecord(data)) return null;
    const title = typeof data.title === "string" ? data.title.trim() : "";
    const author = typeof data.author_name === "string" ? data.author_name.trim() : "";
    if (!title && !author) return null;
    return { ...(title ? { title } : {}), ...(author ? { author } : {}) };
  } catch {
    return null;
  }
}

export function formatCrossVideoContextForTool(
  record: CrossVideoRecord,
  options: { maxChars?: number } = {}
): string {
  const maxChars = Math.max(800, Number(options.maxChars) || 7000);
  const siteLabel = record.site === "youtube" ? "YouTube" : "B 站";
  const sourceLabels: Record<CrossVideoRecord["source"], string> = {
    cache: "本地缓存",
    "open-tab": "已打开标签页",
    "bilibili-api": "B 站后台直拉",
    "gemini-native-video": "官方 Gemini 原生视频 URL 通道（Tier 1）",
    "bridge-host": "本机 Agent Bridge 公开字幕通道（Tier 2）",
    "youtube-temp-tab": "静音后台临时标签页主世界采集（Tier 3）"
  };

  const lines: string[] = [];
  const videoIdentifier = record.site === "youtube" ? (record.videoId || record.bvid) : record.bvid;
  lines.push(`【跨视频上下文｜${siteLabel}】${record.title || videoIdentifier}`);
  const metaParts: string[] = [`标识: ${videoIdentifier}`];
  if (record.pageIndex && record.pageCount && record.pageCount > 1) {
    metaParts.push(`分P: P${record.pageIndex}/${record.pageCount}${record.pageTitle ? ` (${record.pageTitle})` : ""}`);
  }
  if (record.author) metaParts.push(`作者: ${record.author}`);
  if (record.duration && record.duration > 0) {
    metaParts.push(`时长: ${formatClock(Math.floor(record.duration), { hours: "auto" })}`);
  }
  metaParts.push(`来源: ${sourceLabels[record.source]}`);
  lines.push(metaParts.join(" | "));
  if (record.url) {
    lines.push(`链接: ${record.url}`);
  }

  if (record.pages && record.pages.length > 1) {
    const pagePreview = record.pages
      .slice(0, 20)
      .map((p) => `P${p.page}: ${p.part || `第${p.page}P`}`)
      .join("；");
    lines.push(`分P目录（共 ${record.pages.length} P）: ${pagePreview}${record.pages.length > 20 ? " …" : ""}`);
  }

  if (record.chapters.length > 0) {
    const maxEnd = record.chapters.reduce((acc, ch) => Math.max(acc, Number(ch.to || ch.from || 0)), 0);
    const withHours = shouldUseHoursForRange(0, Math.max(maxEnd, record.duration || 0));
    const chapterText = record.chapters
      .slice(0, 24)
      .map((ch) => `- [${formatClock(ch.from, { hours: withHours ? "always" : "never" })}] ${ch.title}`)
      .join("\n");
    lines.push(`章节目录：\n${chapterText}`);
  }

  if (record.summary) {
    lines.push(`已有摘要：\n${record.summary.slice(0, 1200)}`);
  }

  if (record.nativeVideoPart) {
    lines.push(
      "已通过官方 Gemini 原生多模态视频 URL 通道将此公开 YouTube 视频附带在后续消息中，可直接结合其画面与语音回答用户对比提问。"
    );
  } else if (record.subtitleItems.length > 0) {
    const normalized = normalizeSubtitleItems(record.subtitleItems);
    const lastSec = normalized[normalized.length - 1]?.to ?? normalized[normalized.length - 1]?.from ?? 0;
    const withHours = shouldUseHoursForRange(0, lastSec);
    const previewLines: string[] = [];
    let previewChars = 0;
    for (const item of normalized.slice(0, PREVIEW_MAX_LINES)) {
      const text = String(item.content || "").trim();
      if (!text) continue;
      const line = `[${formatClock(item.from, { hours: withHours ? "always" : "never" })}] ${text}`;
      if (previewChars + line.length + 1 > PREVIEW_MAX_CHARS && previewLines.length > 0) {
        break;
      }
      previewLines.push(line);
      previewChars += line.length + 1;
    }
    const endClock = formatClock(Math.floor(lastSec), { hours: withHours ? "always" : "never" });
    lines.push(
      `字幕预览（共 ${normalized.length} 条，覆盖至 ${endClock}，前 ${previewLines.length} 条）：\n${previewLines.join("\n")}`
    );
    if (normalized.length > previewLines.length) {
      lines.push(
        `如需精读该视频任意时间段的完整逐字稿，请调用 read_transcript_range(from, to, video="${videoIdentifier}")。`
      );
    }
  } else {
    lines.push("（未获取到可用字幕正文，仅返回视频元信息。）");
  }

  return lines.join("\n\n").slice(0, maxChars);
}

export function createCrossVideoFetcher(deps: CrossVideoFetcherDeps) {
  const memoryCache = new Map<string, CrossVideoRecord>();
  const httpPort = deps.http;
  const fetchYoutubeOembed =
    deps.fetchYoutubeOembed ??
    (httpPort
      ? (watchUrl: string, signal?: AbortSignal | null) =>
          fetchYoutubeOembedWithHttp(httpPort, watchUrl, signal)
      : async () => null);

  const remember = (record: CrossVideoRecord): CrossVideoRecord => {
    memoryCache.set(record.key, record);
    memoryCache.set(record.bvid, record);
    if (record.videoId) {
      memoryCache.set(record.videoId, record);
      memoryCache.set(encodeVideoStorageBvid("youtube", record.videoId), record);
    }
    if (record.site === "bilibili" && record.pageIndex) {
      memoryCache.set(`${record.bvid}#p${record.pageIndex}`, record);
    }
    return record;
  };

  const lookupMemory = (parsed: ParsedCrossVideoTarget): CrossVideoRecord | null => {
    if (parsed.kind === "youtube") {
      return memoryCache.get(parsed.videoId) ?? memoryCache.get(parsed.storageBvid) ?? null;
    }
    if (parsed.kind === "current-bili-part") {
      return memoryCache.get(`${parsed.bvid}#p${parsed.pageIndex}`) ?? null;
    }
    if (parsed.kind === "bilibili") {
      if (parsed.cid) {
        const byKey = memoryCache.get(`${parsed.bvid}:${parsed.cid}`);
        if (byKey) return byKey;
      }
      if (parsed.pageIndex) {
        const byPage = memoryCache.get(`${parsed.bvid}#p${parsed.pageIndex}`);
        if (byPage) return byPage;
      }
      return memoryCache.get(parsed.bvid) ?? null;
    }
    return null;
  };

  const lookupFromLocalCache = async (
    parsed: Exclude<ParsedCrossVideoTarget, { kind: "tab" }>
  ): Promise<CrossVideoRecord | null> => {
    const [pages, conversations, artifacts] = await Promise.all([
      deps.store.listPageRecords().catch(() => [] as CrossVideoSubtitlePageRecord[]),
      deps.store.listConversationMetas().catch(() => []),
      deps.store.listAllAiArtifacts().catch(() => [])
    ]);

    let matchedPage: CrossVideoSubtitlePageRecord | undefined;
    if (parsed.kind === "youtube") {
      matchedPage = pages.find(
        (p) =>
          p.bvid === parsed.storageBvid ||
          (isEncodedYoutubeStorageBvid(p.bvid) &&
            decodeVideoStorageBvid(p.bvid) === parsed.videoId)
      );
    } else {
      const sameBvidPages = pages.filter((p) => p.bvid === parsed.bvid);
      if (parsed.kind === "bilibili" && parsed.cid) {
        matchedPage = sameBvidPages.find((p) => p.cid === parsed.cid);
      } else if (parsed.pageIndex !== undefined) {
        const convForPage = conversations.find((c) => {
          const ref = isPlainRecord(c.contextRef) ? c.contextRef : null;
          const cb = c.bvid || (typeof ref?.bvid === "string" ? ref.bvid : "");
          const cc = c.cid || (typeof ref?.cid === "string" ? ref.cid : "");
          return cb === parsed.bvid && ref?.pageIndex === parsed.pageIndex && Boolean(cc);
        });
        const convPageRef = convForPage && isPlainRecord(convForPage.contextRef) ? convForPage.contextRef : null;
        const pageCid = convForPage?.cid || (typeof convPageRef?.cid === "string" ? convPageRef.cid : "");
        if (pageCid) {
          matchedPage = sameBvidPages.find((p) => p.cid === pageCid);
        }
      } else {
        matchedPage = sameBvidPages.sort((a, b) => Number(b.lastUsed || 0) - Number(a.lastUsed || 0))[0];
      }
    }

    if (!matchedPage) {
      return null;
    }
    const strategy =
      typeof deps.subtitleSegmentationStrategy === "function"
        ? await deps.subtitleSegmentationStrategy()
        : deps.subtitleSegmentationStrategy;
    const items = pickBestPageTrack(matchedPage, strategy);
    if (!items.length) {
      return null;
    }

    const site = parsed.kind === "youtube" ? "youtube" : "bilibili";
    const conv = conversations.find((c) => {
      const ref = isPlainRecord(c.contextRef) ? c.contextRef : null;
      const cb = c.bvid || (typeof ref?.bvid === "string" ? ref.bvid : "");
      return cb === matchedPage.bvid && (!matchedPage.cid || !c.cid || c.cid === matchedPage.cid);
    });
    const convRef = conv && isPlainRecord(conv.contextRef) ? conv.contextRef : null;
    const l1Art = artifacts.find(
      (a) =>
        a.family === "biliscript_lvs_l1_index_" &&
        a.bvid === matchedPage.bvid &&
        (!matchedPage.cid || !a.cid || a.cid === matchedPage.cid)
    );
    const l1 = l1Art ? unwrapL1IndexEnvelope(l1Art.payload) : null;
    const chapters: ChapterItem[] = l1
      ? l1.chapters.map((ch) => ({ title: ch.title, from: ch.from, to: ch.to }))
      : [];
    const title =
      String(conv?.contextTitle || (typeof convRef?.title === "string" ? convRef.title : "") || conv?.title || "").trim() ||
      (parsed.kind === "youtube" ? parsed.videoId : parsed.bvid);
    const pageIndex =
      parsed.kind === "youtube"
        ? undefined
        : parsed.pageIndex ?? (typeof convRef?.pageIndex === "number" ? convRef.pageIndex : undefined);
    const convAuthor = typeof convRef?.author === "string" ? convRef.author : "";
    const convUrl = typeof convRef?.url === "string" ? convRef.url : "";

    return remember({
      key: normalizeCrossVideoCacheKey(site, matchedPage.bvid, matchedPage.cid),
      site,
      bvid: matchedPage.bvid,
      ...(parsed.kind === "youtube" ? { videoId: parsed.videoId } : {}),
      cid: matchedPage.cid,
      ...(pageIndex ? { pageIndex } : {}),
      title,
      ...(convAuthor ? { author: convAuthor } : {}),
      url:
        String(conv?.contextUrl || convUrl || "").trim() ||
        buildVideoDeepLink({
          site,
          bvid: matchedPage.bvid,
          ...(parsed.kind === "youtube" ? { videoId: parsed.videoId } : {}),
          ...(pageIndex ? { pageIndex } : {})
        }),
      ...(l1?.videoDuration ? { duration: l1.videoDuration } : {}),
      source: "cache",
      chapters,
      subtitleItems: items,
      ...(l1?.globalSummary ? { summary: l1.globalSummary } : {})
    });
  };

  const toRecordFromSubtitlesResult = (
    res: Pick<CrossVideoSubtitlesResult, "video" | "pages" | "chapters" | "subtitle">,
    source: CrossVideoRecord["source"]
  ): CrossVideoRecord => {
    const site = res.video.site === "youtube" || isEncodedYoutubeStorageBvid(res.video.bvid) ? "youtube" : "bilibili";
    const videoId =
      site === "youtube"
        ? extractYoutubeIdFromAnyInput(res.video.bvid) ||
          (isEncodedYoutubeStorageBvid(res.video.bvid) ? decodeVideoStorageBvid(res.video.bvid) : "")
        : undefined;
    const storageBvid = site === "youtube" && videoId ? encodeVideoStorageBvid("youtube", videoId) : res.video.bvid;
    const cid = site === "youtube" ? YOUTUBE_UNIT_CID : String(res.video.cid || "");
    const pages: CrossVideoPageSummary[] | undefined = Array.isArray(res.pages) && res.pages.length
      ? res.pages.map((p) => ({
          cid: String(p.cid || ""),
          page: Number(p.page || 0),
          part: String(p.part || ""),
          duration: Number(p.duration || 0)
        }))
      : undefined;
    return remember({
      key: normalizeCrossVideoCacheKey(site, storageBvid, cid),
      site,
      bvid: storageBvid,
      ...(videoId ? { videoId } : {}),
      cid,
      ...(res.video.aid ? { aid: res.video.aid } : {}),
      ...(res.video.page ? { pageIndex: res.video.page } : {}),
      ...(res.video.pageCount ? { pageCount: res.video.pageCount } : {}),
      title: res.video.title || (videoId || storageBvid),
      ...(res.video.author ? { author: res.video.author } : {}),
      ...(res.video.description ? { description: res.video.description } : {}),
      ...(res.video.uploadDate ? { uploadDate: res.video.uploadDate } : {}),
      url: buildVideoDeepLink({
        site,
        bvid: storageBvid,
        ...(videoId ? { videoId } : {}),
        ...(res.video.page && res.video.page > 1 ? { pageIndex: res.video.page } : {})
      }),
      ...(res.video.duration && res.video.duration > 0 ? { duration: res.video.duration } : {}),
      source,
      chapters: (res.chapters || []).map((ch) => ({ title: ch.title, from: ch.from, to: ch.to })),
      ...(pages ? { pages } : {}),
      subtitleItems: res.subtitle?.items ?? [],
      ...(res.subtitle?.language ? { subtitleLanguage: res.subtitle.language } : {})
    });
  };

  const toRecordFromContentSubtitles = (
    res: CrossVideoContentSubtitlesResult,
    fallbackVideoId: string,
    source: CrossVideoRecord["source"]
  ): CrossVideoRecord => {
    const site = res.site === "youtube" ? "youtube" : "bilibili";
    const videoId =
      site === "youtube"
        ? extractYoutubeIdFromAnyInput(res.video?.bvid || res.bvid || fallbackVideoId) || fallbackVideoId
        : undefined;
    const storageBvid = site === "youtube" && videoId ? encodeVideoStorageBvid("youtube", videoId) : (res.video?.bvid || res.bvid);
    const cid = site === "youtube" ? YOUTUBE_UNIT_CID : (res.video?.cid || res.cid || "");
    return remember({
      key: normalizeCrossVideoCacheKey(site, storageBvid, cid),
      site,
      bvid: storageBvid,
      ...(videoId ? { videoId } : {}),
      cid,
      ...(res.video?.aid ? { aid: res.video.aid } : {}),
      ...(res.pageIndex ? { pageIndex: res.pageIndex } : {}),
      title:
        res.video?.title ||
        (site === "youtube" ? (videoId || storageBvid) : formatBiliStorageDisplayId(storageBvid)) ||
        "未命名视频",
      ...(res.video?.author ? { author: res.video.author } : {}),
      ...(res.video?.description ? { description: res.video.description } : {}),
      ...(res.video?.uploadDate ? { uploadDate: res.video.uploadDate } : {}),
      url: buildVideoDeepLink({
        site,
        bvid: storageBvid,
        ...(videoId ? { videoId } : {}),
        ...(res.pageIndex && res.pageIndex > 1 ? { pageIndex: res.pageIndex } : {})
      }),
      ...(res.video?.duration && res.video.duration > 0 ? { duration: res.video.duration } : {}),
      source,
      chapters: (res.chapters || []).map((ch) => ({ title: ch.title, from: ch.from, to: ch.to })),
      subtitleItems: res.subtitle?.items ?? [],
      ...(res.subtitle?.language ? { subtitleLanguage: res.subtitle.language } : {})
    });
  };

  const tryOpenTab = async (parsed: ParsedCrossVideoTarget): Promise<CrossVideoRecord | null> => {
    if (parsed.kind === "tab") {
      const subRes = await deps.tabBridge.getTabSubtitles(parsed.tabId);
      return subRes ? toRecordFromSubtitlesResult(subRes, "open-tab") : null;
    }
    const tabs = await deps.tabBridge.listTabs().catch(() => [] as CrossVideoTabSnapshot[]);
    const match = tabs.find((tab) => {
      if (!tab.tabId) return false;
      if (parsed.kind === "youtube") {
        const tabYtId = extractYoutubeIdFromAnyInput(tab.bvid);
        return tab.site === "youtube" && tabYtId === parsed.videoId;
      }
      if (tab.site === "youtube") return false;
      const biliTarget = parsed.kind === "bilibili" ? parsed.biliTarget : undefined;
      if (tab.bvid !== parsed.bvid) {
        const matchesSeason =
          biliTarget &&
          (biliTarget.kind === "bangumi" || biliTarget.kind === "cheese") &&
          biliTarget.targetType === "ss" &&
          tab.contentKind === biliTarget.kind &&
          tab.seasonId === biliTarget.id;
        const matchesEp =
          biliTarget &&
          (biliTarget.kind === "bangumi" || biliTarget.kind === "cheese") &&
          biliTarget.targetType === "ep" &&
          tab.contentKind === biliTarget.kind &&
          tab.epId === biliTarget.id;
        if (!matchesSeason && !matchesEp) {
          return false;
        }
      }
      if (parsed.kind === "bilibili" && parsed.cid && tab.cid && tab.cid !== parsed.cid) {
        return false;
      }
      return true;
    });
    if (!match?.tabId) {
      return null;
    }
    const subRes = await deps.tabBridge.getTabSubtitles(match.tabId).catch((error: unknown) => {
      if (error instanceof Error && error.message === YOUTUBE_BROADCAST_RESTRICTED_MESSAGE) {
        throw error;
      }
      return null;
    });
    if (!subRes) return null;
    if (
      parsed.kind !== "youtube" &&
      parsed.pageIndex &&
      subRes.video.page &&
      subRes.video.page !== parsed.pageIndex
    ) {
      return null;
    }
    return toRecordFromSubtitlesResult(subRes, "open-tab");
  };

  const fetchBilibiliDirect = async (
    bvid: string,
    pageIndex?: number,
    cid?: string,
    biliTarget?: BiliResolvedTarget
  ): Promise<CrossVideoRecord> => {
    let target: BiliResolvedTarget;
    if (biliTarget) {
      target = biliTarget;
    } else {
      const parsedInput = parseBiliTargetInput(bvid);
      if (!parsedInput.ok) {
        throw new Error(parsedInput.message);
      }
      target = parsedInput.target;
    }
    const unit = await fetchBiliTargetUnit(deps.biliTransport, target, {
      ...(cid ? { cid } : {}),
      ...(pageIndex ? { pageIndex } : {})
    });
    const { meta, contentKind, storageBvid, aid } = unit;
    const bundle = await fetchSubtitleBundle(deps.biliTransport, unit.subtitleBundleParams);
    const preferred = pickPreferredSubtitle(normalizeSubtitleTracks(bundle.tracks));
    let items: SubtitleBodyItem[] = [];
    let subtitleLanguage = "";
    if (preferred?.subtitleUrl) {
      const rawBody = await fetchSubtitleBodyJson<SubtitleBodyItem>(deps.biliTransport, preferred.subtitleUrl);
      items = normalizeSubtitleItems(rawBody);
      subtitleLanguage = preferred.lanDoc || preferred.lan || "";
    } else if (!bundle.tracks.length) {
      const blocker = resolveBiliSubtitleAccessBlocker(meta, bundle);
      if (blocker) {
        throw new Error(formatBiliSubtitleAccessBlockerMessage(blocker, "该视频"));
      }
    }

    const record = remember({
      key: normalizeCrossVideoCacheKey("bilibili", storageBvid, unit.cid),
      site: "bilibili",
      bvid: storageBvid,
      cid: unit.cid,
      ...(aid ? { aid } : {}),
      pageIndex: unit.pageIndex,
      pageCount: unit.pageCount,
      ...(unit.pageTitle ? { pageTitle: unit.pageTitle } : {}),
      title: meta.title || formatBiliStorageDisplayId(storageBvid) || "未命名视频",
      ...(meta.author ? { author: meta.author } : {}),
      ...(meta.description ? { description: meta.description } : {}),
      ...(meta.uploadDate ? { uploadDate: meta.uploadDate } : {}),
      url: buildVideoDeepLink({
        site: "bilibili",
        bvid: storageBvid,
        ...(contentKind === "ugc" && unit.pageIndex > 1 ? { pageIndex: unit.pageIndex } : {})
      }),
      ...(unit.duration > 0 ? { duration: unit.duration } : {}),
      source: "bilibili-api",
      chapters: (bundle.chapters || []).map((ch) => ({ title: ch.title, from: ch.from, to: ch.to })),
      pages: meta.pages.map((p) => ({
        cid: p.cid,
        page: p.page,
        part: p.part,
        duration: p.duration
      })),
      subtitleItems: items,
      ...(subtitleLanguage ? { subtitleLanguage } : {})
    });
    if (bvid && bvid !== storageBvid) {
      memoryCache.set(bvid, record);
    }
    return record;
  };

  const fetchYoutubeThreeTier = async (
    videoId: string,
    options: FetchCrossVideoOptions,
    tiersAttempted: string[]
  ): Promise<CrossVideoRecord> => {
    const watchUrl = buildCanonicalYoutubeWatchUrl(videoId);
    if (!watchUrl) {
      throw new Error("无效的 YouTube 视频 ID");
    }
    const errors: string[] = [];

    if (!options.preferSubtitles && isOfficialGeminiNativeEndpoint(deps.provider)) {
      tiersAttempted.push("tier1:gemini-native-video");
      const oembed = await fetchYoutubeOembed(watchUrl, options.signal).catch(() => null);
      const storageBvid = encodeVideoStorageBvid("youtube", videoId);
      return remember({
        key: normalizeCrossVideoCacheKey("youtube", storageBvid, YOUTUBE_UNIT_CID),
        site: "youtube",
        bvid: storageBvid,
        videoId,
        cid: YOUTUBE_UNIT_CID,
        title: oembed?.title || `YouTube 视频 ${videoId}`,
        ...(oembed?.author ? { author: oembed.author } : {}),
        url: watchUrl,
        source: "gemini-native-video",
        chapters: [],
        subtitleItems: [],
        nativeVideoPart: {
          fileUri: watchUrl,
          mode: "STATIC"
        }
      });
    }

    if (deps.hostClient) {
      tiersAttempted.push("tier2:bridge-host");
      try {
        const hostResult = await deps.hostClient.fetchPublicVideoSubtitles(
          { url: watchUrl, videoId },
          options.signal ? { signal: options.signal } : undefined
        );
        if (hostResult?.subtitle?.items && hostResult.subtitle.items.length > 0) {
          return toRecordFromSubtitlesResult(
            {
              video: { ...hostResult.video, site: "youtube" },
              pages: hostResult.pages || [],
              chapters: hostResult.chapters || [],
              subtitle: hostResult.subtitle
            },
            "bridge-host"
          );
        }
        errors.push(`Bridge 公开字幕通道未返回字幕${hostResult?.reason ? `（${hostResult.reason}）` : ""}`);
      } catch (err) {
        if (options.signal?.aborted) {
          throw err;
        }
        errors.push(`Bridge 代抓不可用（${getErrorMessage(err)}）`);
      }
    }

    tiersAttempted.push("tier3:youtube-temp-tab");
    try {
      const tempResult = await deps.tabBridge.collectYoutubeTempTab(watchUrl, {
        timeoutMs: TEMP_TAB_DEFAULT_TIMEOUT_MS,
        signal: options.signal ?? null
      });
      if (tempResult?.subtitle?.items && tempResult.subtitle.items.length > 0) {
        return toRecordFromContentSubtitles(tempResult, videoId, "youtube-temp-tab");
      }
      errors.push("后台临时标签页未采集到字幕");
    } catch (err) {
      if (options.signal?.aborted) {
        throw err;
      }
      errors.push(`后台临时标签页采集失败（${getErrorMessage(err)}）`);
    }

    throw new Error(`无法获取 YouTube 视频 ${videoId} 的上下文：${errors.join("；")}`);
  };

  return {
    getCachedRecord(target: string): CrossVideoRecord | null {
      const parsed = parseCrossVideoTarget(target, deps.currentContext);
      if (!parsed) return null;
      return lookupMemory(parsed);
    },

    async fetchVideoContext(
      rawTarget: string,
      options: FetchCrossVideoOptions = {}
    ): Promise<CrossVideoFetchResult> {
      const parsed = parseCrossVideoTarget(rawTarget, deps.currentContext);
      if (!parsed) {
        throw new Error(
          `无法识别目标视频标识「${rawTarget}」。请传入 BV 号、B 站/YouTube 链接、视频键、tab:<id> 或分 P（如 P2）。`
        );
      }

      const tiersAttempted: string[] = [];

      const memHit = lookupMemory(parsed);
      if (memHit && (!options.preferSubtitles || memHit.subtitleItems.length > 0)) {
        tiersAttempted.push("memory-cache");
        return { record: memHit, tiersAttempted };
      }

      if (parsed.kind !== "tab") {
        const localHit = await lookupFromLocalCache(parsed);
        if (localHit) {
          tiersAttempted.push("local-idb-cache");
          return { record: localHit, tiersAttempted };
        }
      }

      tiersAttempted.push("open-tab");
      const openTabHit = await tryOpenTab(parsed);
      if (openTabHit) {
        return { record: openTabHit, tiersAttempted };
      }

      if (parsed.kind === "tab") {
        throw new Error(`未能从标签页 tab:${parsed.tabId} 读取到视频字幕与元信息`);
      }

      if (parsed.kind === "bilibili" || parsed.kind === "current-bili-part") {
        tiersAttempted.push("bilibili-api");
        const record = await fetchBilibiliDirect(
          parsed.bvid,
          parsed.pageIndex,
          parsed.kind === "bilibili" ? parsed.cid : undefined,
          parsed.kind === "bilibili" ? parsed.biliTarget : undefined
        );
        return { record, tiersAttempted };
      }

      const ytRecord = await fetchYoutubeThreeTier(parsed.videoId, options, tiersAttempted);
      return { record: ytRecord, tiersAttempted };
    }
  };
}
