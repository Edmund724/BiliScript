import type { AiContext, SubtitleBodyItem } from "@biliscript/core/ai/types";
import {
  readTranscriptRangeFromBody,
  TRANSCRIPT_RANGE_MAX_CHARS,
  type ReadTranscriptRangeFn
} from "@biliscript/core/ai/transcript-range-tool";
import { fetchBiliArticle, formatBiliArticleForPrompt, parseBiliArticleTarget } from "@biliscript/core/bilibili/article";
import { inspectBiliSubtitles } from "@biliscript/core/bilibili/subtitle-inspection";
import type { JsonTransport } from "@biliscript/core/bilibili/gateway-core";
import { parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import {
  fetchBiliTargetUnit,
  fetchSubtitleBodyJson,
  formatBiliSubtitleAccessBlockerMessage,
  type ResolvedBiliTargetUnit
} from "@biliscript/core/bilibili/video-api";
import { buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
import { validateSubtitleByDuration } from "@biliscript/core/subtitle/duration-validation";
import { normalizeSubtitleItems } from "@biliscript/core/subtitle/signature";
import { buildSubtitleSourceKey, isAsrVariantSourceKey } from "@biliscript/core/subtitle/source-key";
import { normalizeSubtitleTracks } from "@biliscript/core/subtitle/track-selection-core";
import { hasHostPermissionFromOffscreen } from "../core/host-permissions.js";
import { articleKey } from "../general/page-source.js";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import type { SubtitleIdbStore } from "../subtitle/idb-leaf.js";
import { resolveActiveSubtitleStore } from "../subtitle/store-client.js";

export type LinkedVideoTranscriber = (input: {
  batchRetry?: boolean;
  unit: ResolvedBiliTargetUnit;
  signal: AbortSignal;
  transport: JsonTransport;
  onNotice: (text: string) => void;
}) => Promise<SubtitleBodyItem[]>;

interface LinkedVideo {
  title: string;
  items: SubtitleBodyItem[];
}

class LinkedVideoError extends Error {}

export function transcriptionFailure(error: unknown): string {
  const reason = error instanceof Error && "reason" in error ? error.reason : "";
  switch (reason) {
    case "asr-disabled":
      return "「语音识别」已设为「从不自动」。可切换到「按需自动」后重试。";
    case "asr-siliconflow-paid-blocked":
      return "请先在语音识别设置中确认硅基流动按量计费，或切换平台后重试。";
    case "no-asr-config":
      return "请先在「语音识别」中配置并选中支持视频转写的平台。";
    default:
      return "视频没有原生字幕，语音转写未完成。请检查语音识别设置、平台授权和播放权限后重试。";
  }
}

async function resolveLink(input: string, signal: AbortSignal): Promise<string> {
  if (!/^https:\/\/(b23\.tv|bili2233\.cn)\//i.test(input)) return input;
  const { origin } = new URL(input);
  if (!await hasHostPermissionFromOffscreen(origin)) {
    signal.throwIfAborted();
    const grant = await sendRuntimeMessagePromise({ type: "request-provider-origins", baseUrls: [origin] });
    if (!grant?.ok) throw new LinkedVideoError("未授权访问短链域名，请粘贴完整视频链接、图文链接或 BV 号。");
  }
  const response = await fetch(input, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(12000)])
  });
  await response.body?.cancel();
  if (!/^https:\/\/(?:(?:www|m|t)\.)?bilibili\.com\//i.test(response.url)) {
    throw new Error("短链目标无效");
  }
  return response.url;
}

type LinkedSubtitleCache = Pick<SubtitleIdbStore, "getPageRecord" | "putRawTrack">;

async function cachedBody(unit: ResolvedBiliTargetUnit, cache: LinkedSubtitleCache): Promise<SubtitleBodyItem[] | undefined> {
  const page = await cache.getPageRecord(unit.storageBvid, unit.cid, "bilibili");
  const tracks = Object.values(page?.rawTracks ?? {});
  const priority = (track: typeof tracks[number]) => Number(track.kind === "asr" || isAsrVariantSourceKey(track.trackKey));
  tracks.sort((a, b) => priority(b) - priority(a) || b.updatedAt - a.updatedAt);
  for (const track of tracks) {
    const items = normalizeSubtitleItems(track.items);
    if (validateSubtitleByDuration(items, unit.duration).ok) return items;
  }
  return undefined;
}

export async function readLinkedSubtitles(
  unit: ResolvedBiliTargetUnit,
  transport: JsonTransport,
  signal: AbortSignal,
  cache: LinkedSubtitleCache
) {
  const cached = await cachedBody(unit, cache);
  signal.throwIfAborted();
  if (cached) return { items: cached, source: "本地缓存" };
  const { bundle, blocker, asrEligible } = await inspectBiliSubtitles(unit, transport);
  signal.throwIfAborted();
  if (bundle?.tracks.length) {
    for (const track of normalizeSubtitleTracks(bundle.tracks)) {
      const raw = await fetchSubtitleBodyJson(transport, track.subtitleUrl).catch(() => []);
      signal.throwIfAborted();
      const items = normalizeSubtitleItems(raw);
      if (!validateSubtitleByDuration(items, unit.duration).ok) continue;
      await cache.putRawTrack({
        bvid: unit.storageBvid, cid: unit.cid, items,
        trackKey: buildSubtitleSourceKey(track.id, track.subtitleUrl, track.lan)
      }).catch(() => {});
      return { items, source: "原生字幕" };
    }
  } else if (asrEligible) {
    return null;
  }
  if (blocker) throw new LinkedVideoError(formatBiliSubtitleAccessBlockerMessage(blocker));
  throw new LinkedVideoError("读取视频字幕失败，未启动语音转写。请稍后重试。");
}

export async function prepareLinkedBiliVideos(args: {
  inputs: readonly string[];
  excludedBiliArticles: readonly string[] | undefined;
  context: AiContext | undefined;
  signal: AbortSignal;
  onNotice: (text: string) => void;
  transport: JsonTransport;
  transcribe: LinkedVideoTranscriber;
  fallback?: ReadTranscriptRangeFn;
}) {
  const { inputs, signal, onNotice, context, fallback } = args;
  const transport: JsonTransport = (url, options) => args.transport(url, {
    ...options, signal: options?.signal ? AbortSignal.any([options.signal, signal]) : signal
  });
  const seen = new Set<string>();
  const articles = new Set(args.excludedBiliArticles);
  const videos = new Map<string, LinkedVideo>();
  const sections: string[] = [];
  const maxChars = Math.floor((TRANSCRIPT_RANGE_MAX_CHARS * 4) / inputs.length);

  for (const input of inputs) {
    signal.throwIfAborted();
    let failure = "无法解析 B 站链接，请粘贴完整视频链接、图文链接或 BV 号后重试。";
    try {
      const resolved = await resolveLink(input, signal);
      const article = parseBiliArticleTarget(resolved);
      if (article) {
        const key = articleKey(article);
        if (articles.has(key)) continue;
        articles.add(key);
        onNotice("正在读取 B 站图文和评论…");
        failure = "未能读取 B 站图文，请检查原文是否可访问后重试。";
        const result = await fetchBiliArticle(transport, article, { signal });
        signal.throwIfAborted();
        const resolvedKey = articleKey(result);
        if (resolvedKey !== key && articles.has(resolvedKey)) continue;
        articles.add(resolvedKey);
        sections.push(formatBiliArticleForPrompt(result));
        continue;
      }
      const parsed = parseBiliTargetInput(resolved);
      if (!parsed.ok) throw new Error(failure);
      onNotice("正在读取 B 站视频字幕…");
      const target = parsed.target;
      const pageIndex = target.kind === "ugc" || target.kind === "ugc-av" ? target.pageIndex ?? 1 : undefined;
      failure = "无法获取该视频或分 P 的信息，请检查链接和播放权限后重试。";
      const unit = await fetchBiliTargetUnit(transport, target, pageIndex ? { pageIndex } : {});
      if ((pageIndex && (unit.pageIndex !== pageIndex || (!unit.page && pageIndex > 1))) ||
          (unit.page && unit.page.cid !== unit.cid) || unit.isPreview || unit.meta.upowerBlocked) {
        throw new Error(failure);
      }
      const { storageBvid: bvid, cid, duration } = unit;
      const id = bvid + ":" + cid;
      if (seen.has(id)) continue;
      seen.add(id);
      const title = [unit.meta.title, unit.pageCount > 1 ? "P" + unit.pageIndex + " " + unit.pageTitle : ""].filter(Boolean).join(" · ");
      const url = buildCanonicalVideoUrl(bvid, unit.pageIndex, "bilibili");
      const current = context?.bvid === bvid && String(context.cid) === cid ? context.subtitleBody : undefined;
      failure = "读取视频字幕失败，未启动语音转写。请稍后重试。";
      const existing = current?.length
        ? { items: current, source: "当前视频" }
        : await readLinkedSubtitles(unit, transport, signal, resolveActiveSubtitleStore());
      const { items, source } = existing ?? {
        source: "语音转写",
        items: await args.transcribe({ unit, signal, transport, onNotice }).catch(error => {
          throw new LinkedVideoError(transcriptionFailure(error));
        })
      };
      signal.throwIfAborted();
      const video = { title, items };
      videos.set(id, video);
      videos.set(input, video);
      videos.set(url, video);
      if (unit.pageIndex === 1) videos.set(bvid, video);
      const to = Math.max(duration, items.at(-1)?.to ?? 0);
      const excerpt = current?.length
        ? title + "（见当前视频逐字稿）"
        : readTranscriptRangeFromBody(items, { from: 0, to, video: id }, { videoLabel: title, maxChars }).content;
      sections.push([url, source, excerpt].join("\n"));
    } catch (error) {
      signal.throwIfAborted();
      if (error instanceof LinkedVideoError) failure = error.message;
      onNotice(failure);
      sections.push(input + "：" + failure);
    }
  }
  const readTranscriptRange: ReadTranscriptRangeFn = (range, options) => {
    const video = range.video ? videos.get(range.video.trim()) : !fallback && seen.size === 1 ? videos.values().next().value : undefined;
    if (video) return readTranscriptRangeFromBody(video.items, range, { ...options, videoLabel: video.title });
    if (fallback) return fallback(range, options);
    return readTranscriptRangeFromBody([], range, { ...options, videoLabel: range.video ?? "本轮链接" });
  };
  return {
    linkedVideoSections: sections,
    ...(videos.size || fallback ? { readTranscriptRange } : {})
  };
}
