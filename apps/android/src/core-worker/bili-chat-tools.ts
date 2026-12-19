import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import type {
  ToolDescriptor,
  ToolExecutionContext,
  ToolExecutionOutcome
} from "@biliscript/core/ai/tool-registry";
import type { ToolStatusPayload } from "@biliscript/core/ai/tool-loop";
import { parseTranscriptRangeTime } from "@biliscript/core/ai/transcript-range-tool";
import {
  BILI_LOGIN_REQUIRED_ERROR,
  type CollectionFolderKind,
  type CollectionsQueryResult
} from "@biliscript/core/bilibili/collections-api";
import { fetchBiliDanmakuResult } from "@biliscript/core/bilibili/danmaku";
import { buildBiliJsonRequest, type JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import type {
  BiliWatchHistoryItem,
  BiliWatchHistoryPage
} from "@biliscript/core/bilibili/history-api";
import {
  CHEESE_REPLY_TYPE,
  DEFAULT_REPLY_TYPE,
  fetchHotCommentsResultJson
} from "@biliscript/core/bilibili/hot-comments";
import { buildUrlFromBiliTarget, parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import {
  fetchBiliTargetUnit,
  fetchSubtitleBodyJson,
  fetchSubtitleBundle,
  resolveBiliSubtitleAccessBlocker,
  type ResolvedBiliTargetUnit,
  type SubtitleBundleResult
} from "@biliscript/core/bilibili/video-api";
import {
  buildCanonicalVideoUrl,
  type BiliResolvedTarget
} from "@biliscript/core/bilibili/video-id-shared";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { isCid } from "@biliscript/core/shared/brand";
import { formatClock, shouldUseHours, shouldUseHoursForRange } from "@biliscript/core/shared/clock-text";
import {
  escapeCommunityContextText,
  wrapUntrustedCommunityContext
} from "@biliscript/core/shared/community-context";
import {
  formatCommunityCommentsForPrompt,
  formatCommunityDanmakuForPrompt
} from "@biliscript/core/shared/community-prompt";
import { formatDanmakuCoverageNotice } from "@biliscript/core/shared/community-notice";
import { compactDanmakuDigest, createDanmakuDigestCache } from "@biliscript/core/shared/danmaku-digest";
import { isAbortedMarkerError, isAbortNamedError } from "@biliscript/core/shared/error-helpers";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import { buildBilingualVideoKey } from "@biliscript/core/subtitle/bilingual-policy";
import {
  loadPreferredNativeSubtitleCore,
  type SubtitleBodyCacheAdapter
} from "@biliscript/core/subtitle/body";
import { SUBTITLE_CACHE_KEY_PREFIX } from "@biliscript/core/subtitle/legacy-key";
import { sortSubtitleBodyByFrom } from "@biliscript/core/subtitle/selection";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { ANDROID_LOGIN_REQUIRED_ERROR } from "./auth";

export const GET_BILI_VIDEO_INFO_TOOL_NAME = "get_bilibili_video_info";
export const GET_BILI_SUBTITLES_TOOL_NAME = "get_bilibili_subtitles";
export const GET_BILI_HOT_COMMENTS_TOOL_NAME = "get_bilibili_hot_comments";
export const GET_BILI_DANMAKU_SUMMARY_TOOL_NAME = "get_bilibili_danmaku_summary";
export const QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME = "query_bilibili_personal_library";

const SUBTITLE_TOOL_MAX_CHARS = 12000;
const MAX_VIDEO_PAGES_LISTED = 15;
const DEFAULT_HOT_COMMENTS_LIMIT = 12;
const MAX_HOT_COMMENTS_LIMIT = 20;
const LOGIN_PROMPT_MESSAGE = "当前未登录 B 站，请先在「我」页面登录后再试。";
const SHORT_LINK_HOSTS = new Set(["b23.tv", "bili2233.cn"]);
const OFFICIAL_BILI_HOSTS = new Set(["www.bilibili.com", "m.bilibili.com", "bilibili.com"]);
const EMBEDDED_URL_RE = /https?:\/\/(?:b23\.tv|bili2233\.cn|(?:www\.|m\.)?bilibili\.com)\/[^\s<>'"）】》]+/i;
const EMBEDDED_BVID_RE = /\bBV1[0-9A-Za-z]{9}\b/;

type PersonalLibrarySource = "watchlater" | "folders" | "folder" | "all" | "watch_history";

export interface BiliChatToolsHttpPort extends HttpStreamPort {
  resolveShortLink?(url: string): Promise<URL>;
}

export interface BiliChatToolsAuthPort {
  signUrl(rawUrl: string): Promise<string>;
  queryPersonalLibrary(rawInput?: Record<string, unknown>): Promise<CollectionsQueryResult>;
  queryWatchHistory(rawInput?: Record<string, unknown>): Promise<BiliWatchHistoryPage>;
}

export interface CreateBiliChatToolsDeps {
  http: BiliChatToolsHttpPort;
  storage: StoragePort;
  auth?: BiliChatToolsAuthPort;
  signal: AbortSignal;
}

interface ResolvedVideoContext {
  unit: ResolvedBiliTargetUnit;
  url: string;
  clipKey: string;
  transport: JsonTransport;
}

function readErrorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return String(error);
}

function isLoginError(error: unknown): boolean {
  const message = readErrorMessage(error);
  return (
    message === ANDROID_LOGIN_REQUIRED_ERROR ||
    message === BILI_LOGIN_REQUIRED_ERROR ||
    message.includes("未登录")
  );
}

function parseOptionalPositiveInt(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(num) || num < 1) return undefined;
  return Math.floor(num);
}

function parsePersonalLibrarySource(value: unknown): PersonalLibrarySource | null {
  if (
    value === "watchlater" ||
    value === "folders" ||
    value === "folder" ||
    value === "all" ||
    value === "watch_history"
  ) {
    return value;
  }
  return null;
}

function formatFolderKindLabel(kind: CollectionFolderKind): string {
  switch (kind) {
    case "created_folder":
      return "自建收藏夹";
    case "collected_folder":
      return "订阅收藏夹";
    case "collected_season":
      return "订阅合集";
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

function formatDurationLabel(durationSec: number): string {
  return durationSec > 0 ? formatClock(durationSec, { hours: "auto" }) : "未知时长";
}

function createAbortableHttp(http: HttpStreamPort, signal: AbortSignal): HttpStreamPort {
  return {
    supportsStreaming: http.supportsStreaming,
    async request(request) {
      const response = await http.request({ ...request, signal });
      if (!response.ok) await response.cancel();
      return response;
    }
  };
}

function createBiliTransport(
  http: HttpStreamPort,
  signal: AbortSignal,
  referrer: string
): JsonTransport {
  return async (url, options) => {
    signal.throwIfAborted();
    const target = new URL(url);
    if (!/(^|\.)(?:bilibili|hdslb)\.com$/i.test(target.hostname)) {
      throw new Error("请求地址不属于 B 站官方域名。");
    }
    const response = await http.request({
      ...buildBiliJsonRequest(url),
      ...options,
      referrer,
      signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal
    });
    if (response.ok) return response.json();
    await response.cancel();
    throw new Error(`B 站请求失败，HTTP ${response.status}`);
  };
}

function createSubtitleCacheAdapter(
  storage: StoragePort,
  clipKey: string
): SubtitleBodyCacheAdapter<SubtitleBodyItem> {
  return {
    getCacheKey: ({ bvid, cid, identity }) =>
      `${SUBTITLE_CACHE_KEY_PREFIX}${bvid}_${cid}_${subtitleSourceKey(identity)}`,
    async load(key) {
      const items = normalizeSubtitleItems(await storage.get("cache", key));
      if (items.length) await storage.touchCacheEntry(key);
      return items;
    },
    save: (key, body) =>
      storage.writeCacheEntry(key, body, { family: SUBTITLE_CACHE_KEY_PREFIX, clipKey }),
    clear: (key) => storage.remove("cache", key)
  };
}

async function resolveTargetCandidates(
  http: BiliChatToolsHttpPort,
  rawVideo: string
): Promise<BiliResolvedTarget[]> {
  const trimmed = rawVideo.trim();
  if (!trimmed) {
    throw new Error("请提供有效的 B 站视频链接、BV 号、av 号或番剧/课程编号。");
  }

  const resolveSingle = async (candidateText: string): Promise<BiliResolvedTarget[]> => {
    if (/^https?:\/\//i.test(candidateText)) {
      const source = new URL(candidateText);
      const sourceHost = source.hostname.toLowerCase();
      const targetUrl = SHORT_LINK_HOSTS.has(sourceHost)
        ? await (async () => {
            if (typeof http.resolveShortLink !== "function") {
              throw new Error("当前环境不支持解析 B 站短链，请改传完整链接或 BV 号。");
            }
            return http.resolveShortLink(source.href);
          })()
        : source;
      if (
        targetUrl.protocol !== "https:" ||
        targetUrl.port ||
        targetUrl.username ||
        targetUrl.password ||
        !OFFICIAL_BILI_HOSTS.has(targetUrl.hostname.toLowerCase())
      ) {
        throw new Error("无法识别视频地址，请使用 B 站官方 HTTPS 链接。");
      }
      const parsedUrl = parseBiliTargetInput(targetUrl.href);
      if (!parsedUrl.ok) {
        throw new Error(parsedUrl.message);
      }
      return [parsedUrl.target];
    }

    const parsed = parseBiliTargetInput(candidateText);
    if (parsed.ok) {
      return [parsed.target];
    }
    if (parsed.code === "ambiguous-episode-id") {
      const bangumi = parseBiliTargetInput(`bangumi:${candidateText}`);
      const cheese = parseBiliTargetInput(`cheese:${candidateText}`);
      const candidates: BiliResolvedTarget[] = [];
      if (bangumi.ok) candidates.push(bangumi.target);
      if (cheese.ok) candidates.push(cheese.target);
      if (candidates.length > 0) return candidates;
    }
    throw new Error(parsed.message);
  };

  try {
    return await resolveSingle(trimmed);
  } catch (primaryError) {
    const embeddedUrl = trimmed.match(EMBEDDED_URL_RE)?.[0];
    if (embeddedUrl && embeddedUrl !== trimmed) {
      return resolveSingle(embeddedUrl);
    }
    const embeddedBvid = trimmed.match(EMBEDDED_BVID_RE)?.[0];
    if (embeddedBvid && embeddedBvid !== trimmed) {
      return resolveSingle(embeddedBvid);
    }
    throw primaryError;
  }
}

async function resolveVideoContext(
  deps: CreateBiliChatToolsDeps,
  rawVideo: string,
  page?: number
): Promise<ResolvedVideoContext> {
  const candidates = await resolveTargetCandidates(deps.http, rawVideo);
  let lastError: unknown;
  for (const target of candidates) {
    deps.signal.throwIfAborted();
    const explicitPage = page ?? ("pageIndex" in target ? target.pageIndex : undefined);
    const options = explicitPage !== undefined ? { pageIndex: explicitPage } : {};
    const metadataTransport = createBiliTransport(deps.http, deps.signal, buildUrlFromBiliTarget(target));
    try {
      const unit = await fetchBiliTargetUnit(metadataTransport, target, options);
      const expectedPage = unit.contentKind === "ugc" ? (options.pageIndex ?? 1) : unit.pageIndex;
      const invalidPage = unit.page
        ? unit.page.cid !== unit.cid || unit.page.page !== expectedPage
        : expectedPage !== 1;
      if (!isCid(unit.cid) || invalidPage) {
        throw new Error("无法定位视频分 P，请检查链接或分 P 编号。");
      }
      const url = buildCanonicalVideoUrl(unit.storageBvid, unit.pageIndex, "bilibili");
      const clipKey = buildBilingualVideoKey("bilibili", unit.storageBvid, unit.cid);
      const transport = createBiliTransport(deps.http, deps.signal, url);
      return { unit, url, clipKey, transport };
    } catch (error) {
      if (isAbortedMarkerError(error) || isAbortNamedError(error) || deps.signal.aborted) {
        throw error;
      }
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("无法获取目标视频信息，请检查链接或编号。");
}

async function fetchSignedSubtitleBundle(
  deps: CreateBiliChatToolsDeps,
  resolved: ResolvedVideoContext
): Promise<SubtitleBundleResult> {
  return fetchSubtitleBundle(async (requestUrl) => {
    const signedUrl =
      deps.auth && requestUrl.includes("/x/player/wbi/")
        ? await deps.auth.signUrl(requestUrl).catch(() => requestUrl)
        : requestUrl;
    return resolved.transport(signedUrl);
  }, resolved.unit.subtitleBundleParams);
}

function buildNoSubtitleGuidance(
  unit: ResolvedBiliTargetUnit,
  url: string,
  bundle: SubtitleBundleResult | null
): string {
  const blocker = resolveBiliSubtitleAccessBlocker(unit.meta, bundle);
  const titleText = unit.meta.title || unit.realBvid || unit.storageBvid;
  if (blocker === "bili-login-required") {
    return `视频「${titleText}」（${url}）暂无匿名可用字幕，疑似需要登录 B 站获取 AI 字幕。请先在「我」页面登录 B 站后重试，或前往该视频详情页手动确认启动语音转写（不可自动转写）。`;
  }
  if (blocker === "upower-exclusive") {
    return `视频「${titleText}」（${url}）为充电专属视频，无法获取完整原生字幕。`;
  }
  return `视频「${titleText}」（${url}）暂无原生字幕。如需识别视频语音内容，请引导用户前往该视频详情页手动确认启动语音转写，不可自动转写或编造视频内容。`;
}

function formatVideoInfoOutput(
  resolved: ResolvedVideoContext,
  bundle: SubtitleBundleResult | null
): string {
  const { unit, url } = resolved;
  const { meta } = unit;
  const lines: string[] = [];

  lines.push(`标题：${meta.title || "未命名视频"}`);
  lines.push(`链接：${url}`);

  const ids: string[] = [];
  if (unit.realBvid) ids.push(`BV: ${unit.realBvid}`);
  if (unit.aid) ids.push(`av${unit.aid}`);
  if (unit.epId) ids.push(`ep${unit.epId}`);
  if (ids.length > 0) lines.push(`标识：${ids.join(" | ")}`);

  const metaParts: string[] = [
    `UP 主：${meta.author || "未知"}`,
    `时长：${formatDurationLabel(unit.duration)}`
  ];
  if (meta.uploadDate) metaParts.push(`发布日期：${meta.uploadDate}`);
  if (unit.pageCount > 1) {
    const pageSuffix = unit.pageTitle ? `（${unit.pageTitle}）` : "";
    metaParts.push(`当前分 P：P${unit.pageIndex}/${unit.pageCount}${pageSuffix}`);
  }
  lines.push(metaParts.join(" | "));

  if (meta.tags.length > 0) {
    lines.push(`标签：${meta.tags.slice(0, 12).join("、")}`);
  }

  const desc = meta.description.replace(/\s+/g, " ").trim();
  if (desc) {
    lines.push(`简介：${desc.length > 300 ? `${desc.slice(0, 299)}…` : desc}`);
  }

  if (meta.pages.length > 1) {
    lines.push(`分 P 概览（共 ${meta.pages.length} 个）：`);
    for (const item of meta.pages.slice(0, MAX_VIDEO_PAGES_LISTED)) {
      const partName = item.part || `第 ${item.page} 集`;
      const dur = item.duration > 0 ? `（${formatDurationLabel(item.duration)}）` : "";
      lines.push(`- P${item.page} ${partName}${dur}`);
    }
    if (meta.pages.length > MAX_VIDEO_PAGES_LISTED) {
      lines.push(`- …其余 ${meta.pages.length - MAX_VIDEO_PAGES_LISTED} 个分 P 已省略`);
    }
  }

  const tracks = bundle?.tracks ?? [];
  if (tracks.length > 0) {
    const trackNames = tracks.map((track) => {
      const isAi = track.lan.toLowerCase().startsWith("ai-");
      const suffix = isAi ? " [AI 字幕]" : "";
      const label = track.lanDoc || track.lan || track.id;
      return `${label} (${track.lan})${suffix}`;
    });
    lines.push(`可用原生字幕轨道（${tracks.length} 条）：${trackNames.join("；")}`);
  } else {
    lines.push(`原生字幕状态：无可用原生字幕。${buildNoSubtitleGuidance(unit, url, bundle)}`);
  }

  return lines.join("\n");
}

function formatSubtitlesWindowOutput(input: {
  videoArg: string;
  title: string;
  url: string;
  trackLabel: string;
  body: readonly SubtitleBodyItem[];
  from?: number;
  to?: number;
}): { content: string; returnedCount: number } {
  const sorted = sortSubtitleBodyByFrom([...input.body]) ?? [];
  if (sorted.length === 0) {
    return {
      content: `视频「${input.title}」（${input.url}）的字幕内容为空。`,
      returnedCount: 0
    };
  }

  const filtered = sorted.filter((item) => {
    const itemFrom = Number.isFinite(item.from) && item.from >= 0 ? item.from : 0;
    const itemTo = Number.isFinite(item.to) && item.to >= itemFrom ? item.to : itemFrom;
    if (input.from !== undefined && itemTo < input.from) return false;
    if (input.to !== undefined && itemFrom > input.to) return false;
    return true;
  });

  const firstAll = sorted[0];
  const lastAll = sorted[sorted.length - 1];
  if (filtered.length === 0 || !firstAll || !lastAll) {
    const minSec = Math.max(0, Math.floor(firstAll?.from ?? 0));
    const maxSec = Math.max(minSec, Math.floor(Math.max(lastAll?.from ?? 0, lastAll?.to ?? 0)));
    const useHoursAll = shouldUseHoursForRange(minSec, maxSec);
    const availableRange = `${formatClock(minSec, { hours: useHoursAll ? "always" : "never" })}–${formatClock(maxSec, { hours: useHoursAll ? "always" : "never" })}`;
    return {
      content: `视频「${input.title}」（${input.url}）在指定时间区间内无字幕内容（可用字幕范围为 ${availableRange}）。`,
      returnedCount: 0
    };
  }

  const firstMatched = filtered[0];
  const lastMatched = filtered[filtered.length - 1];
  const maxMatchedTime = Math.max(lastMatched?.from ?? 0, lastMatched?.to ?? 0, input.to ?? 0);
  const useHours = shouldUseHours(maxMatchedTime);
  const clockHours = useHours ? "always" : "never";

  const formattedLines: string[] = [];
  for (const item of filtered) {
    const text = String(item.content ?? "").replace(/\s+/g, " ").trim();
    if (!text) continue;
    const sec = Number.isFinite(item.from) && item.from >= 0 ? item.from : 0;
    formattedLines.push(`[${formatClock(sec, { hours: clockHours })}] ${text}`);
  }

  const header = `视频「${input.title}」（${input.url}）原生字幕（轨道：${input.trackLabel}，命中 ${formattedLines.length}/${sorted.length} 条）：`;
  const fullText = `${header}\n${formattedLines.join("\n")}`;
  if (fullText.length <= SUBTITLE_TOOL_MAX_CHARS) {
    return { content: fullText, returnedCount: formattedLines.length };
  }

  const kept: string[] = [];
  let usedChars = header.length;
  const startClock = formatClock(firstMatched?.from ?? 0, { hours: clockHours });

  const buildFooter = (count: number, nextItem: SubtitleBodyItem, lastItem: SubtitleBodyItem) => {
    const remaining = formattedLines.length - count;
    const endClock = formatClock(lastItem.from, { hours: clockHours });
    const nextFromSec = Math.max(0, Math.floor(nextItem.from));
    const nextClock = formatClock(nextFromSec, { hours: clockHours });
    const toPart = input.to !== undefined ? `, to=${Math.floor(input.to)}` : "";
    return `[已按字幕行边界截断：本段返回前 ${count}/${formattedLines.length} 条（已覆盖 ${startClock}–${endClock}），剩余 ${remaining} 条未返回。如需续读，请调用 ${GET_BILI_SUBTITLES_TOOL_NAME} 传入 video="${input.videoArg}", from=${nextFromSec}（${nextClock}）${toPart}。]`;
  };

  for (let i = 0; i < formattedLines.length; i += 1) {
    const line = formattedLines[i];
    if (!line) continue;
    const nextLen = usedChars + 1 + line.length;
    const nextItem = filtered[i + 1];
    const currentItem = filtered[i];
    if (!nextItem || !currentItem) {
      if (nextLen <= SUBTITLE_TOOL_MAX_CHARS) {
        kept.push(line);
        usedChars = nextLen;
      }
      break;
    }
    const footer = buildFooter(i + 1, nextItem, currentItem);
    if (nextLen + 1 + footer.length <= SUBTITLE_TOOL_MAX_CHARS) {
      kept.push(line);
      usedChars = nextLen;
    } else {
      break;
    }
  }

  if (kept.length === 0) {
    const firstLine = formattedLines[0] ?? "";
    const secondItem = filtered[1];
    const firstItem = filtered[0];
    const footer =
      secondItem && firstItem
        ? buildFooter(1, secondItem, firstItem)
        : "[单条字幕超出长度上限，已截断展示。]";
    const lineBudget = Math.max(32, SUBTITLE_TOOL_MAX_CHARS - header.length - footer.length - 2);
    const clipped = firstLine.length > lineBudget ? `${firstLine.slice(0, lineBudget - 1)}…` : firstLine;
    return {
      content: `${header}\n${clipped}\n${footer}`,
      returnedCount: 1
    };
  }

  const nextItem = filtered[kept.length];
  const lastKeptItem = filtered[kept.length - 1];
  if (!nextItem || !lastKeptItem) {
    return {
      content: `${header}\n${kept.join("\n")}`,
      returnedCount: kept.length
    };
  }
  const footer = buildFooter(kept.length, nextItem, lastKeptItem);
  return {
    content: `${header}\n${kept.join("\n")}\n${footer}`,
    returnedCount: kept.length
  };
}

function formatWatchHistoryItemLine(item: BiliWatchHistoryItem, index: number): string {
  const idLabel =
    item.business === "pgc" && item.epId !== undefined
      ? item.bvid
        ? `ep${item.epId} / ${item.bvid}`
        : `ep${item.epId}`
      : item.bvid;
  const meta: string[] = [
    idLabel,
    item.author ? `UP: ${item.author}` : "番剧/影视",
    formatDurationLabel(item.durationSec)
  ];
  if (item.partTitle) meta.push(`分 P: ${item.partTitle}`);
  if (item.progressSec !== undefined && item.progressSec > 0) {
    meta.push(`已看至 ${formatClock(item.progressSec, { hours: "auto" })}`);
  }
  meta.push(item.input);
  return `${index + 1}. ${item.title}（${meta.join(" | ")}）`;
}

function formatWatchHistoryResult(page: BiliWatchHistoryPage, keyword?: string): string {
  const lines: string[] = [];
  const suffix = [
    `本页 ${page.items.length} 条`,
    ...(keyword ? [`关键词：${keyword}`] : []),
    ...(page.hasMore ? ["还有更多历史记录"] : ["已到末尾"])
  ].join(" · ");
  lines.push(`来源：B 站云端观看历史（${suffix}）`);
  if (page.items.length === 0) {
    lines.push("未找到符合条件的观看历史条目。");
  } else {
    page.items.forEach((item, index) => {
      lines.push(formatWatchHistoryItemLine(item, index));
    });
  }
  lines.push(
    `提示：可对上述视频链接、BV 号或 ep 编号调用 ${GET_BILI_VIDEO_INFO_TOOL_NAME}、${GET_BILI_SUBTITLES_TOOL_NAME}、${GET_BILI_HOT_COMMENTS_TOOL_NAME} 或 ${GET_BILI_DANMAKU_SUMMARY_TOOL_NAME} 继续读取内容。`
  );
  return lines.join("\n");
}

function formatPersonalLibraryResult(result: CollectionsQueryResult): string {
  const lines: string[] = [];
  const headerParts: string[] = [];
  if (result.account) {
    headerParts.push(`B 站账号：${result.account.uname}`);
  }
  if (result.folderInfo) {
    headerParts.push(
      `片单：${result.folderInfo.title}（${formatFolderKindLabel(result.folderInfo.kind)} · ID: ${result.folderInfo.id} · 共 ${result.folderInfo.mediaCount} 项）`
    );
  } else if (result.source === "watchlater") {
    headerParts.push("来源：稍后再看");
  } else if (result.source === "folders") {
    headerParts.push("来源：收藏夹与订阅合集目录");
  } else if (result.source === "all") {
    headerParts.push("来源：跨源片单（稍后再看 + 全部自建收藏夹）");
  }
  if (headerParts.length > 0) lines.push(headerParts.join(" | "));
  if (result.scopeNotice) lines.push(result.scopeNotice);

  const folderList = result.candidates?.length ? result.candidates : result.folders;
  if (folderList) {
    lines.push(
      result.candidates?.length
        ? `匹配到多个候选目录（共 ${folderList.length} 个），请指定具体 ID 或完整标题：`
        : `共 ${folderList.length} 个目录：`
    );
    for (const folder of folderList) {
      const visibility = folder.isPrivate ? "私密" : "公开";
      const ownerPart = folder.ownerName ? ` · UP: ${folder.ownerName}` : "";
      lines.push(
        `- [${folder.id}] ${folder.title}（${formatFolderKindLabel(folder.kind)} · ${visibility} · ${folder.mediaCount} 项${ownerPart}）`
      );
    }
    return lines.join("\n");
  }

  lines.push(
    `第 ${result.page} 页（本页 ${result.items.length} 条 / 共 ${result.totalCount} 条${result.hasMore && result.nextPage ? `，下一页 page=${result.nextPage}` : ""}）`
  );
  if (result.items.length === 0) {
    lines.push("未找到符合条件的视频条目。");
  } else {
    result.items.forEach((item, index) => {
      const num = (result.page - 1) * result.pageSize + index + 1;
      const url = item.bvid ? `https://www.bilibili.com/video/${item.bvid}` : "";
      const meta: string[] = [
        item.bvid || "无 BV 号",
        `UP: ${item.author}`,
        formatDurationLabel(item.durationSec),
        ...(url ? [url] : [])
      ];
      lines.push(`${num}. ${item.title}（${meta.join(" | ")}）`);
    });
  }
  lines.push(
    `提示：可对候选视频调用 ${GET_BILI_VIDEO_INFO_TOOL_NAME}、${GET_BILI_SUBTITLES_TOOL_NAME}、${GET_BILI_HOT_COMMENTS_TOOL_NAME} 或 ${GET_BILI_DANMAKU_SUMMARY_TOOL_NAME} 继续读取内容。`
  );
  return lines.join("\n");
}

const GET_BILI_VIDEO_INFO_DEFINITION: ChatToolDefinition = {
  type: "function",
  function: {
    name: GET_BILI_VIDEO_INFO_TOOL_NAME,
    description:
      "只读查询任意 B 站视频的基本信息、分 P 概览与可用原生字幕轨道列表。支持 B 站完整链接、b23.tv 短链、BV 号、av 号或番剧/课程 ep/ss 编号。不会自动启动语音转写。",
    parameters: {
      type: "object",
      properties: {
        video: {
          type: "string",
          description: "B 站视频链接、b23 短链、BV 号、av 号或 ep/ss 编号"
        },
        page: {
          type: "number",
          minimum: 1,
          description: "可选分 P 编号（从 1 开始）"
        }
      },
      required: ["video"]
    }
  }
};

const GET_BILI_SUBTITLES_DEFINITION: ChatToolDefinition = {
  type: "function",
  function: {
    name: GET_BILI_SUBTITLES_TOOL_NAME,
    description:
      "只读拉取指定 B 站视频的首选原生字幕（带 [M:SS] 时间戳），支持按 from/to（秒或 mm:ss）截取时间区间。若返回因长度截断可按提示分段续读；若目标视频无原生字幕将如实返回说明，绝不自动启动 ASR 语音转写。",
    parameters: {
      type: "object",
      properties: {
        video: {
          type: "string",
          description: "B 站视频链接、b23 短链、BV 号、av 号或 ep/ss 编号"
        },
        page: {
          type: "number",
          minimum: 1,
          description: "可选分 P 编号（从 1 开始）"
        },
        from: {
          type: "number",
          minimum: 0,
          description: "可选起始时间（单位：秒，非负；兼容 mm:ss 或 hh:mm:ss）"
        },
        to: {
          type: "number",
          minimum: 0,
          description: "可选结束时间（单位：秒，须大于等于 from；兼容 mm:ss 或 hh:mm:ss）"
        }
      },
      required: ["video"]
    }
  }
};

const GET_BILI_HOT_COMMENTS_DEFINITION: ChatToolDefinition = {
  type: "function",
  function: {
    name: GET_BILI_HOT_COMMENTS_TOOL_NAME,
    description:
      "只读获取指定 B 站视频的置顶评论与热门评论（属于不可信社区观点，仅作观众反响、勘误或线索参考，不可当作视频正文事实）。",
    parameters: {
      type: "object",
      properties: {
        video: {
          type: "string",
          description: "B 站视频链接、b23 短链、BV 号、av 号或 ep/ss 编号"
        },
        limit: {
          type: "number",
          minimum: 1,
          maximum: MAX_HOT_COMMENTS_LIMIT,
          description: `可选返回条数上限（1 到 ${MAX_HOT_COMMENTS_LIMIT}，默认 ${DEFAULT_HOT_COMMENTS_LIMIT}）`
        }
      },
      required: ["video"]
    }
  }
};

const GET_BILI_DANMAKU_SUMMARY_DEFINITION: ChatToolDefinition = {
  type: "function",
  function: {
    name: GET_BILI_DANMAKU_SUMMARY_TOOL_NAME,
    description:
      "只读获取指定 B 站视频的 UP 主弹幕、高赞精选弹幕和观众互动热点（带时间戳，优先读取本地缓存）。弹幕属于不可信社区观点，热点仅作观众反馈参考，不能据此判断内容重要性。",
    parameters: {
      type: "object",
      properties: {
        video: {
          type: "string",
          description: "B 站视频链接、b23 短链、BV 号、av 号或 ep/ss 编号"
        },
        page: {
          type: "number",
          minimum: 1,
          description: "可选分 P 编号（从 1 开始）"
        }
      },
      required: ["video"]
    }
  }
};

const QUERY_BILI_PERSONAL_LIBRARY_DEFINITION: ChatToolDefinition = {
  type: "function",
  function: {
    name: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME,
    description:
      "只读查询当前登录 B 站账号的稍后再看、个人收藏夹/订阅合集目录或内容、跨夹搜索以及云端观看历史。",
    parameters: {
      type: "object",
      properties: {
        source: {
          type: "string",
          enum: ["watchlater", "folders", "folder", "all", "watch_history"],
          description:
            "查询来源：watchlater（稍后再看）、folders（收藏夹/合集目录）、folder（指定收藏夹/合集）、all（跨稍后再看与自建收藏夹搜索）、watch_history（云端观看历史）"
        },
        folder: {
          type: "string",
          description: "当 source 为 folder 时指定收藏夹/合集编号、标题或链接"
        },
        keyword: {
          type: "string",
          description: "可选筛选关键词"
        },
        page: {
          type: "number",
          minimum: 1,
          description: "可选页码（默认 1）"
        },
        pageSize: {
          type: "number",
          minimum: 1,
          maximum: 50,
          description: "可选每页返回条数（watch_history 上限 30，其他来源上限 50）"
        }
      },
      required: ["source"]
    }
  }
};

function buildPersonalLibraryQueryLabel(
  source: PersonalLibrarySource,
  folder?: string,
  keyword?: string
): string {
  const parts: string[] = [];
  switch (source) {
    case "watchlater":
      parts.push("稍后再看");
      break;
    case "folders":
      parts.push("收藏目录");
      break;
    case "folder":
      parts.push(folder || "指定收藏夹");
      break;
    case "all":
      parts.push("跨源片单");
      break;
    case "watch_history":
      parts.push("观看历史");
      break;
    default: {
      const _exhaustive: never = source;
      parts.push(_exhaustive);
      break;
    }
  }
  if (keyword) parts.push(`「${keyword}」`);
  return parts.join(" ");
}

export function createBiliChatTools(
  deps: CreateBiliChatToolsDeps
): ToolDescriptor<ToolStatusPayload>[] {
  const abortableHttp = createAbortableHttp(deps.http, deps.signal);
  const danmakuCache = createDanmakuDigestCache(deps.storage);

  const videoInfoTool: ToolDescriptor<ToolStatusPayload> = {
    name: GET_BILI_VIDEO_INFO_TOOL_NAME,
    definition: GET_BILI_VIDEO_INFO_DEFINITION,
    unavailableActionLabel: "查询 B 站视频信息",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<ToolStatusPayload>): Promise<ToolExecutionOutcome> {
      const rawVideo = typeof ctx.parsedArgs?.video === "string" ? ctx.parsedArgs.video.trim() : "";
      if (!rawVideo) {
        return { content: `${GET_BILI_VIDEO_INFO_TOOL_NAME} 参数无效：video 必须是非空字符串。` };
      }
      const page = parseOptionalPositiveInt(ctx.parsedArgs?.page);
      const query = page !== undefined ? `${rawVideo} (P${page})` : rawVideo;
      ctx.emitStatus({
        tool: "custom_tool",
        toolName: GET_BILI_VIDEO_INFO_TOOL_NAME,
        label: "查询 B 站视频信息",
        status: "searching",
        query,
        callId: ctx.call.id
      });
      try {
        const resolved = await resolveVideoContext(deps, rawVideo, page);
        const bundle = await fetchSignedSubtitleBundle(deps, resolved).catch(() => null);
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: GET_BILI_VIDEO_INFO_TOOL_NAME,
          label: "查询 B 站视频信息",
          status: "done",
          query,
          callId: ctx.call.id,
          resultCount: 1
        });
        return { content: formatVideoInfoOutput(resolved, bundle) };
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || deps.signal.aborted) {
          throw error;
        }
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: GET_BILI_VIDEO_INFO_TOOL_NAME,
          label: "查询 B 站视频信息",
          status: "failed",
          query,
          callId: ctx.call.id
        });
        return { content: `查询 B 站视频信息失败：${readErrorMessage(error)}` };
      }
    }
  };

  const subtitlesTool: ToolDescriptor<ToolStatusPayload> = {
    name: GET_BILI_SUBTITLES_TOOL_NAME,
    definition: GET_BILI_SUBTITLES_DEFINITION,
    unavailableActionLabel: "读取 B 站视频字幕",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<ToolStatusPayload>): Promise<ToolExecutionOutcome> {
      const rawVideo = typeof ctx.parsedArgs?.video === "string" ? ctx.parsedArgs.video.trim() : "";
      if (!rawVideo) {
        return { content: `${GET_BILI_SUBTITLES_TOOL_NAME} 参数无效：video 必须是非空字符串。` };
      }
      const page = parseOptionalPositiveInt(ctx.parsedArgs?.page);
      const rawFrom = ctx.parsedArgs?.from;
      const rawTo = ctx.parsedArgs?.to;
      const from = rawFrom !== undefined ? parseTranscriptRangeTime(rawFrom) : null;
      const to = rawTo !== undefined ? parseTranscriptRangeTime(rawTo) : null;
      if (rawFrom !== undefined && from === null) {
        return { content: `${GET_BILI_SUBTITLES_TOOL_NAME} 参数无效：from 必须是非负秒数或 mm:ss 时间格式。` };
      }
      if (rawTo !== undefined && to === null) {
        return { content: `${GET_BILI_SUBTITLES_TOOL_NAME} 参数无效：to 必须是非负秒数或 mm:ss 时间格式。` };
      }
      if (from !== null && to !== null && to < from) {
        return { content: `${GET_BILI_SUBTITLES_TOOL_NAME} 参数无效：to 不能小于 from。` };
      }

      const query = page !== undefined ? `${rawVideo} (P${page})` : rawVideo;
      ctx.emitStatus({
        tool: "custom_tool",
        toolName: GET_BILI_SUBTITLES_TOOL_NAME,
        label: "读取 B 站视频字幕",
        status: "searching",
        query,
        callId: ctx.call.id
      });
      try {
        const resolved = await resolveVideoContext(deps, rawVideo, page);
        const bundle = await fetchSignedSubtitleBundle(deps, resolved);
        if (bundle.tracks.length === 0) {
          ctx.emitStatus({
            tool: "custom_tool",
            toolName: GET_BILI_SUBTITLES_TOOL_NAME,
            label: "读取 B 站视频字幕",
            status: "done",
            query,
            callId: ctx.call.id,
            resultCount: 0
          });
          return { content: buildNoSubtitleGuidance(resolved.unit, resolved.url, bundle) };
        }

        const lease = deps.storage.acquireActiveClipLock(resolved.clipKey);
        let loaded: Awaited<ReturnType<typeof loadPreferredNativeSubtitleCore<SubtitleBodyItem>>> = null;
        try {
          loaded = await loadPreferredNativeSubtitleCore<SubtitleBodyItem>({
            site: "bilibili",
            bvid: resolved.unit.storageBvid,
            cid: resolved.unit.cid,
            videoDuration: resolved.unit.duration,
            isPreview: resolved.unit.isPreview,
            tracks: bundle.tracks,
            cache: createSubtitleCacheAdapter(deps.storage, resolved.clipKey),
            fetchBodyForUrl: async (url) =>
              normalizeSubtitleItems(await fetchSubtitleBodyJson(resolved.transport, url))
          });
        } finally {
          lease.release();
        }

        if (!loaded || loaded.body.length === 0) {
          ctx.emitStatus({
            tool: "custom_tool",
            toolName: GET_BILI_SUBTITLES_TOOL_NAME,
            label: "读取 B 站视频字幕",
            status: "done",
            query,
            callId: ctx.call.id,
            resultCount: 0
          });
          return { content: buildNoSubtitleGuidance(resolved.unit, resolved.url, bundle) };
        }

        const trackLabel = loaded.track.lanDoc || loaded.track.lan || loaded.track.id;
        const formatted = formatSubtitlesWindowOutput({
          videoArg: rawVideo,
          title: resolved.unit.meta.title || resolved.unit.realBvid || resolved.unit.storageBvid,
          url: resolved.url,
          trackLabel,
          body: loaded.body,
          ...(from !== null ? { from } : {}),
          ...(to !== null ? { to } : {})
        });
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: GET_BILI_SUBTITLES_TOOL_NAME,
          label: "读取 B 站视频字幕",
          status: "done",
          query,
          callId: ctx.call.id,
          resultCount: formatted.returnedCount
        });
        return { content: formatted.content };
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || deps.signal.aborted) {
          throw error;
        }
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: GET_BILI_SUBTITLES_TOOL_NAME,
          label: "读取 B 站视频字幕",
          status: "failed",
          query,
          callId: ctx.call.id
        });
        return { content: `读取 B 站视频字幕失败：${readErrorMessage(error)}` };
      }
    }
  };

  const hotCommentsTool: ToolDescriptor<ToolStatusPayload> = {
    name: GET_BILI_HOT_COMMENTS_TOOL_NAME,
    definition: GET_BILI_HOT_COMMENTS_DEFINITION,
    unavailableActionLabel: "读取 B 站热门评论",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<ToolStatusPayload>): Promise<ToolExecutionOutcome> {
      const rawVideo = typeof ctx.parsedArgs?.video === "string" ? ctx.parsedArgs.video.trim() : "";
      if (!rawVideo) {
        return { content: `${GET_BILI_HOT_COMMENTS_TOOL_NAME} 参数无效：video 必须是非空字符串。` };
      }
      const rawLimit = parseOptionalPositiveInt(ctx.parsedArgs?.limit);
      const limit = Math.min(MAX_HOT_COMMENTS_LIMIT, rawLimit ?? DEFAULT_HOT_COMMENTS_LIMIT);
      ctx.emitStatus({
        tool: "custom_tool",
        toolName: GET_BILI_HOT_COMMENTS_TOOL_NAME,
        label: "读取 B 站热门评论",
        status: "searching",
        query: rawVideo,
        callId: ctx.call.id
      });
      try {
        const resolved = await resolveVideoContext(deps, rawVideo);
        const isCheese = resolved.unit.contentKind === "cheese";
        const oid = isCheese ? resolved.unit.epId : resolved.unit.aid;
        const replyType = isCheese ? CHEESE_REPLY_TYPE : DEFAULT_REPLY_TYPE;
        const result = await fetchHotCommentsResultJson(abortableHttp, oid, limit, {
          ...(resolved.unit.meta.authorMid ? { authorMid: resolved.unit.meta.authorMid } : {}),
          includeHighLikedReplies: true,
          replyType
        });
        const title = resolved.unit.meta.title || resolved.unit.realBvid || resolved.unit.storageBvid;

        if (result.status === "fetch_failed") {
          ctx.emitStatus({
            tool: "custom_tool",
            toolName: GET_BILI_HOT_COMMENTS_TOOL_NAME,
            label: "读取 B 站热门评论",
            status: "failed",
            query: rawVideo,
            callId: ctx.call.id
          });
          return {
            content: `${title}（${resolved.url}）热门评论：\n${wrapUntrustedCommunityContext("fetch_failed", escapeCommunityContextText(`获取热门评论失败：${result.error || "未知错误"}`))}`
          };
        }

        ctx.emitStatus({
          tool: "custom_tool",
          toolName: GET_BILI_HOT_COMMENTS_TOOL_NAME,
          label: "读取 B 站热门评论",
          status: "done",
          query: rawVideo,
          callId: ctx.call.id,
          resultCount: result.comments.length
        });

        if (result.disabled) {
          return {
            content: `${title}（${resolved.url}）热门评论：\n${wrapUntrustedCommunityContext("empty", "该视频已关闭评论区。")}`
          };
        }
        const formatted = formatCommunityCommentsForPrompt(result.comments, {
          site: "bilibili",
          maxComments: limit
        });
        if (!formatted) {
          return {
            content: `${title}（${resolved.url}）热门评论：\n${wrapUntrustedCommunityContext("empty", "该视频暂无热门评论。")}`
          };
        }
        return { content: `${title}（${resolved.url}）热门评论：\n${formatted}` };
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || deps.signal.aborted) {
          throw error;
        }
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: GET_BILI_HOT_COMMENTS_TOOL_NAME,
          label: "读取 B 站热门评论",
          status: "failed",
          query: rawVideo,
          callId: ctx.call.id
        });
        return { content: `读取 B 站热门评论失败：${readErrorMessage(error)}` };
      }
    }
  };

  const danmakuSummaryTool: ToolDescriptor<ToolStatusPayload> = {
    name: GET_BILI_DANMAKU_SUMMARY_TOOL_NAME,
    definition: GET_BILI_DANMAKU_SUMMARY_DEFINITION,
    unavailableActionLabel: "读取 B 站弹幕摘要",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<ToolStatusPayload>): Promise<ToolExecutionOutcome> {
      const rawVideo = typeof ctx.parsedArgs?.video === "string" ? ctx.parsedArgs.video.trim() : "";
      if (!rawVideo) {
        return { content: `${GET_BILI_DANMAKU_SUMMARY_TOOL_NAME} 参数无效：video 必须是非空字符串。` };
      }
      const page = parseOptionalPositiveInt(ctx.parsedArgs?.page);
      const query = page !== undefined ? `${rawVideo} (P${page})` : rawVideo;
      ctx.emitStatus({
        tool: "custom_tool",
        toolName: GET_BILI_DANMAKU_SUMMARY_TOOL_NAME,
        label: "读取 B 站弹幕摘要",
        status: "searching",
        query,
        callId: ctx.call.id
      });
      try {
        const resolved = await resolveVideoContext(deps, rawVideo, page);
        const title = resolved.unit.meta.title || resolved.unit.realBvid || resolved.unit.storageBvid;
        let compact = compactDanmakuDigest(await danmakuCache.load(resolved.clipKey).catch(() => null));
        let fetchError: string | undefined;

        if (!compact) {
          const result = await fetchBiliDanmakuResult(
            {
              cid: resolved.unit.cid,
              durationSeconds: resolved.unit.duration,
              ...(resolved.unit.meta.authorMid ? { authorMid: resolved.unit.meta.authorMid } : {}),
              signal: deps.signal
            },
            { http: abortableHttp }
          );
          if (result.status === "fetch_failed") {
            fetchError = result.error || "未知错误";
          } else if (result.status === "present" && result.digest) {
            compact = compactDanmakuDigest(result.digest);
            if (compact && !resolved.unit.isPreview) {
              const lease = deps.storage.acquireActiveClipLock(resolved.clipKey);
              try {
                await danmakuCache.save(resolved.clipKey, compact).catch(() => {});
              } finally {
                lease.release();
              }
            }
          }
        }

        if (fetchError) {
          ctx.emitStatus({
            tool: "custom_tool",
            toolName: GET_BILI_DANMAKU_SUMMARY_TOOL_NAME,
            label: "读取 B 站弹幕摘要",
            status: "failed",
            query,
            callId: ctx.call.id
          });
          return {
            content: `${title}（${resolved.url}）弹幕摘要：\n${wrapUntrustedCommunityContext("fetch_failed", escapeCommunityContextText(`获取弹幕失败：${fetchError}`))}`
          };
        }

        const coverage = formatDanmakuCoverageNotice(compact);
        if (coverage) ctx.emitNotice(coverage);
        const itemCount = compact ? compact.upItems.length + compact.featuredItems.length : 0;
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: GET_BILI_DANMAKU_SUMMARY_TOOL_NAME,
          label: "读取 B 站弹幕摘要",
          status: "done",
          query,
          callId: ctx.call.id,
          resultCount: itemCount
        });

        const formatted = formatCommunityDanmakuForPrompt(compact);
        if (!formatted) {
          return {
            content: `${title}（${resolved.url}）弹幕摘要：\n${wrapUntrustedCommunityContext("empty", "该视频暂无高赞精选弹幕或 UP 主弹幕。")}`
          };
        }
        return { content: `${title}（${resolved.url}）弹幕摘要：\n${formatted}` };
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || deps.signal.aborted) {
          throw error;
        }
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: GET_BILI_DANMAKU_SUMMARY_TOOL_NAME,
          label: "读取 B 站弹幕摘要",
          status: "failed",
          query,
          callId: ctx.call.id
        });
        return { content: `读取 B 站弹幕摘要失败：${readErrorMessage(error)}` };
      }
    }
  };

  const personalLibraryTool: ToolDescriptor<ToolStatusPayload> = {
    name: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME,
    definition: QUERY_BILI_PERSONAL_LIBRARY_DEFINITION,
    unavailableActionLabel: "查询 B 站个人片单",
    requiresApproval: false,
    async execute(ctx: ToolExecutionContext<ToolStatusPayload>): Promise<ToolExecutionOutcome> {
      const source = parsePersonalLibrarySource(ctx.parsedArgs?.source);
      if (!source) {
        return {
          content: `${QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME} 参数无效：source 必须是 "watchlater"、"folders"、"folder"、"all" 或 "watch_history"。`
        };
      }
      const folder = typeof ctx.parsedArgs?.folder === "string" ? ctx.parsedArgs.folder.trim() : "";
      const keyword = typeof ctx.parsedArgs?.keyword === "string" ? ctx.parsedArgs.keyword.trim() : "";
      const page = parseOptionalPositiveInt(ctx.parsedArgs?.page);
      const pageSize = parseOptionalPositiveInt(ctx.parsedArgs?.pageSize);
      const query = buildPersonalLibraryQueryLabel(source, folder || undefined, keyword || undefined);

      ctx.emitStatus({
        tool: "custom_tool",
        toolName: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME,
        label: "查询 B 站个人片单",
        status: "searching",
        query,
        callId: ctx.call.id
      });

      if (!deps.auth) {
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME,
          label: "查询 B 站个人片单",
          status: "failed",
          query,
          callId: ctx.call.id
        });
        return { content: LOGIN_PROMPT_MESSAGE };
      }

      try {
        if (source === "watch_history") {
          const historyPage = await deps.auth.queryWatchHistory({
            ...(keyword ? { keyword } : {}),
            ...(pageSize !== undefined ? { pageSize } : {})
          });
          ctx.emitStatus({
            tool: "custom_tool",
            toolName: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME,
            label: "查询 B 站个人片单",
            status: "done",
            query,
            callId: ctx.call.id,
            resultCount: historyPage.items.length
          });
          return { content: formatWatchHistoryResult(historyPage, keyword || undefined) };
        }

        const result = await deps.auth.queryPersonalLibrary({
          source,
          ...(folder ? { folder } : {}),
          ...(keyword ? { keyword } : {}),
          ...(page !== undefined ? { page } : {}),
          ...(pageSize !== undefined ? { pageSize } : {})
        });
        const count = result.candidates?.length
          ? result.candidates.length
          : result.folders
            ? result.folders.length
            : result.items.length;
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME,
          label: "查询 B 站个人片单",
          status: "done",
          query,
          callId: ctx.call.id,
          resultCount: count
        });
        return { content: formatPersonalLibraryResult(result) };
      } catch (error) {
        if (isAbortedMarkerError(error) || isAbortNamedError(error) || deps.signal.aborted) {
          throw error;
        }
        ctx.emitStatus({
          tool: "custom_tool",
          toolName: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME,
          label: "查询 B 站个人片单",
          status: "failed",
          query,
          callId: ctx.call.id
        });
        if (isLoginError(error)) {
          return { content: LOGIN_PROMPT_MESSAGE };
        }
        return { content: `查询 B 站个人片单失败：${readErrorMessage(error)}` };
      }
    }
  };

  return [
    videoInfoTool,
    subtitlesTool,
    hotCommentsTool,
    danmakuSummaryTool,
    personalLibraryTool
  ];
}
