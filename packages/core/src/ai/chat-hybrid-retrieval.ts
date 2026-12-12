import { resolveChapterSource } from "../shared/chapter-outline.js";
import { formatClock, parseClock, parseTimestampSeconds, shouldUseHoursForRange } from "../shared/clock-text.js";
import { isAbortedMarkerError, isAbortNamedError, makeAbortedError } from "../shared/error-helpers.js";
import { resolveStaticEvidenceProvenance } from "../shared/provenance.js";
import { findNearestTimedLineIndex, getSharedZhWordSegmenter, truncateWithEllipsis } from "../shared/text-primitives.js";
import type { HttpStreamPort } from "../ports/http-stream.js";
import type { ProviderStreamTransport } from "../settings/provider-http-shared.js";
import type { ChatTurnKind } from "./chat-protocol.js";
import { MATERIAL_BUDGET_CHARS } from "./budgeter.js";
import { chatCompletion } from "./completion.js";
import { parseLooseJson, stripModelReasoningAndFences } from "./json-repair.js";
import {
  computeLocalTextSimilarity,
  DEFAULT_QUERY_EXPANSION_WEIGHT,
  expandAndMergeHitWindows,
  findLineIndexByLineNumber,
  findNearestLineIndexBySeconds,
  getOrCreateL0ContextualBm25Index,
  matchChapterByTitle,
  parseL0SecondsValue,
  resolveCachedL0SubtitleLines,
  stripCommunityFlagsFromContextSignature,
  tokenizeLexicalText,
  type L0ContextualBm25Index,
  type L0ContextualBm25SearchResult
} from "./l0-bm25.js";
import {
  findL1ChapterForTime,
  L1_INDEX_SCHEMA_VERSION,
  serializeL1DirectoryPrompt
} from "./l1-directory.js";
import {
  LONG_VIDEO_DURATION_THRESHOLD_SECONDS,
  type ChatRetrievalDegradeReason,
  type DirectAnswerRoutePlan,
  type HybridSingleHopRoutePlan,
  type InteractionAnchorKind,
  type InteractionAnchorPoint,
  type InteractionAnchorRoutePlan,
  type L0ContextWindow,
  type L0SemanticChunk,
  type L0SubtitleLine,
  type L1ChapterNode,
  type L1VideoIndexCacheRecord,
  type RetrievalTimeRange
} from "./long-video-hybrid-types.js";
import type { ChatMessage, ProviderRequest } from "./types.js";

export const DEFAULT_ROUTER_TIMEOUT_MS = 10_000;
export const ROUTER_MAX_TOKENS = 256;
export const MAX_ROUTED_CHAPTER_RANGES = 2;
export const MAX_ROUTED_TERMS = 6;
export const FAST_PATH_WINDOW_RADIUS_LINES = 8;
export const FAST_PATH_WINDOW_RADIUS_SECONDS = 30;
export const HYBRID_BM25_TOP_K = 6;
export const HYBRID_BM25_CANDIDATE_TOP_K = 16;
export const HYBRID_BM25_RADIUS_LINES = 4;
export const HYBRID_BM25_RADIUS_SECONDS = 15;
export const HYBRID_BM25_MAX_CHARS = 40_000;
export const ROUTED_RANGE_MAX_CHARS = 40_000;
export const STAGE_B_TOTAL_SUBTITLE_MAX_CHARS = 80_000;
export const LOCAL_HYBRID_MIN_CHARS = 40_000;
export const LOCAL_FALLBACK_BUCKET_SECONDS = 300;
export const RECENT_TURN_HINT_MAX_CHARS = 280;
export const COREF_ASSISTANT_PREFIX_CHARS = 300;
export const COREF_EXPANSION_WEIGHT = DEFAULT_QUERY_EXPANSION_WEIGHT;
export const HIGH_CONFIDENCE_BM25_Z_THRESHOLD = 2.8;
export const HIGH_CONFIDENCE_BM25_COVERAGE_THRESHOLD = 0.8;
export const RRF_K = 60;
export const RRF_WEIGHT_L1 = 1.0;
export const RRF_WEIGHT_BM25 = 1.1;

const SIMPLE_GREETING_RE =
  /^(?:你好|您好|嗨|哈喽|早上好|中午好|晚上好|早安|晚安|谢谢|感谢|多谢|好的|好哒|行|收到|明白|了解|知道了|再见|拜拜|在吗|你是谁|你能做什么|帮我看看|hi+|hello+|hey+|thanks?|thank you|ok+|okay|bye)[!！。.~～？?、，,\s]*$/i;

const MACRO_SUMMARY_INTENT_RE =
  /(?:^(?:请|帮我|帮忙|再|重新)?(?:总结|概括|归纳)(?:一下|下)?[！!。.~～？?\s]*$|(?:总结|概括|梳理|归纳|提炼|整理)(?:一下|下)?(?:这期|这个|本|整[期个部篇]|全[片篇文])?(?:视频)?(?:核心|主要|关键)?(?:内容|要点|大纲|笔记|主旨|脉络|框架|结构|目录)|(?:全[片篇文]|视频|整[期个部篇]视频?)(?:概要|大意|脉络|总结|要点|大纲|目录|笔记|框架|结构|核心内容|主要讲了什么)|整体(?:内容|脉络|框架|结构)|一共(?:有)?几(?:个|部分|章)|(?:生成|写一份)(?:完整|全[片篇文])?(?:视频)?笔记|summarize\s+(?:the\s+|this\s+)?(?:whole\s+|full\s+)?video|full\s+summary)/i;

const EXPLICIT_CHAPTER_REF_RE = /第\s*[一二三四五六七八九十百\d]+\s*[章节部分节]/;

const PLAYBACK_DEICTIC_RE =
  /(当前|现在|此时|此刻|这里|这儿|这边|刚才|刚刚|方才|这一[段句幕节帧步块]|这段|这句|刚讲|刚说|看到这|听到这|播放到|进度|下面这段|前面一点)/;

const VISUAL_DEICTIC_RE =
  /(画面|截图|截帧|看下|看看|长什么样|板书|黑板|白板|PPT|幻灯片|图表|曲线|柱状图|折线图|表格|公式|代码|报错|界面|UI|演示|操作界面|步骤图|屏幕|图里|图中|写的什么|画的什么|显示什么|怎么写的|哪一行)/i;

export interface InteractionAnchorHint {
  kind: "explain-selection";
  from: number;
  lineContent?: string;
  selection?: string;
}

export interface LongVideoChatContextInput {
  title?: unknown;
  bvid?: unknown;
  cid?: unknown;
  signature?: unknown;
  description?: unknown;
  videoDescription?: unknown;
  hotComments?: unknown[];
  videoDuration?: unknown;
  chapters?: unknown[] | undefined;
  subtitleSource?: unknown;
  timestampsReliable?: boolean | undefined;
  subtitleBody?: unknown[];
  l1Index?: L1VideoIndexCacheRecord | null;
}

export function isMacroSummaryPrompt(prompt: unknown): boolean {
  const text = String(prompt ?? "").trim();
  if (!text) {
    return false;
  }
  if (
    parseTimestampSeconds(text).length > 0 ||
    EXPLICIT_CHAPTER_REF_RE.test(text) ||
    PLAYBACK_DEICTIC_RE.test(text)
  ) {
    return false;
  }
  return MACRO_SUMMARY_INTENT_RE.test(text);
}

export function isMacroSummaryTurn(input: {
  turnKind?: ChatTurnKind | string;
  userPrompt?: unknown;
  isFirstTurn?: boolean;
}): boolean {
  if (input.turnKind === "player-ai" || input.turnKind === "video-note") {
    return true;
  }
  if (!input.isFirstTurn) {
    return false;
  }
  return isMacroSummaryPrompt(input.userPrompt);
}

function extractTopMultiCharContentWords(texts: readonly string[], maxKeywords = 5): string[] {
  const wordSegmenter = getSharedZhWordSegmenter();
  const counts = new Map<string, { freq: number; firstOrder: number }>();
  let order = 0;

  for (const text of texts) {
    const raw = String(text ?? "").trim();
    if (!raw) {
      continue;
    }
    const candidateTokens: string[] = [];
    if (wordSegmenter) {
      for (const seg of wordSegmenter.segment(raw)) {
        if (!seg.isWordLike) {
          continue;
        }
        const normalized = seg.segment.trim().toLowerCase();
        if (normalized.length < 2) {
          continue;
        }
        for (const clean of tokenizeLexicalText(normalized)) {
          if (clean.length >= 2) {
            candidateTokens.push(clean);
          }
        }
      }
    } else {
      for (const clean of tokenizeLexicalText(raw)) {
        if (clean.length >= 2) {
          candidateTokens.push(clean);
        }
      }
    }
    for (const token of candidateTokens) {
      if (/^\d+$/.test(token)) {
        continue;
      }
      const existing = counts.get(token);
      if (existing) {
        existing.freq += 1;
      } else {
        counts.set(token, { freq: 1, firstOrder: order });
        order += 1;
      }
    }
  }

  return [...counts.entries()]
    .sort((a, b) => b[1].freq - a[1].freq || a[1].firstOrder - b[1].firstOrder)
    .slice(0, maxKeywords)
    .map(([word]) => word);
}

export interface BuildLocalFallbackDirectoryInput {
  context?: LongVideoChatContextInput | null;
  lines: readonly L0SubtitleLine[];
  bucketSeconds?: number;
}

export function buildLocalFallbackDirectory(
  input: BuildLocalFallbackDirectoryInput
): L1VideoIndexCacheRecord | null {
  const lines = Array.isArray(input.lines) ? input.lines : [];
  if (lines.length === 0) {
    return null;
  }
  const ctx = input.context ?? {};
  const lastLineTo = Math.max(0, Math.ceil(lines[lines.length - 1].to));
  const durationNum = Number(ctx.videoDuration);
  const endSeconds = Math.max(
    Number.isFinite(durationNum) && durationNum > 0 ? Math.floor(durationNum) : 0,
    lastLineTo,
    1
  );

  const chapterSource = resolveChapterSource(
    ctx.videoDescription ?? ctx.description,
    ctx.hotComments,
    ctx.chapters
  );
  const validGivenChapters = chapterSource.chapters.filter((ch) => ch.seconds <= endSeconds);

  const builtChapters: L1ChapterNode[] = [];

  if (validGivenChapters.length >= 2) {
    for (let idx = 0; idx < validGivenChapters.length; idx += 1) {
      const ch = validGivenChapters[idx];
      if (!ch) continue;
      const nextCh = validGivenChapters[idx + 1];
      const nextFrom = nextCh !== undefined ? nextCh.seconds : null;
      const to =
        ch.to !== undefined && ch.to > ch.seconds
          ? Math.min(ch.to, endSeconds)
          : nextFrom !== null && nextFrom > ch.seconds
            ? nextFrom
            : Math.max(ch.seconds, endSeconds);
      const isLast = idx === validGivenChapters.length - 1;
      const chapterLines = lines.filter((line) =>
        isLast ? line.from >= ch.seconds && line.from <= to : line.from >= ch.seconds && line.from < to
      );
      const keyEntities = extractTopMultiCharContentWords(
        [ch.title, ...chapterLines.map((l) => l.content)],
        5
      );
      const firstChapterLine = chapterLines[0];
      const lastChapterLine = chapterLines[chapterLines.length - 1];
      builtChapters.push({
        chapterIndex: idx,
        title: ch.title,
        from: ch.seconds,
        to: Math.max(ch.seconds + 1, to),
        coreThesis: "",
        keyEntities,
        quoteLineNumbers: [],
        ...(firstChapterLine && lastChapterLine
          ? {
              startLineNumber: firstChapterLine.lineNumber,
              endLineNumber: lastChapterLine.lineNumber
            }
          : {})
      });
    }
  } else {
    const bucketSec =
      Number(input.bucketSeconds) > 0 ? Math.floor(Number(input.bucketSeconds)) : LOCAL_FALLBACK_BUCKET_SECONDS;
    const buckets = new Map<number, L0SubtitleLine[]>();
    for (const line of lines) {
      const bucketIdx = Math.max(0, Math.floor(line.from / bucketSec));
      let list = buckets.get(bucketIdx);
      if (!list) {
        list = [];
        buckets.set(bucketIdx, list);
      }
      list.push(line);
    }
    const sortedBucketIndices = [...buckets.keys()].sort((a, b) => a - b);
    for (let i = 0; i < sortedBucketIndices.length; i += 1) {
      const bucketIdx = sortedBucketIndices[i];
      if (bucketIdx === undefined) continue;
      const bucketLines = buckets.get(bucketIdx);
      const firstBucketLine = bucketLines?.[0];
      const lastBucketLine = bucketLines?.[bucketLines.length - 1];
      if (!bucketLines || !firstBucketLine || !lastBucketLine) continue;
      const from = bucketIdx * bucketSec;
      const rawTo = Math.min((bucketIdx + 1) * bucketSec, Math.max(endSeconds, Math.ceil(lastBucketLine.to)));
      const to = Math.max(from + 1, rawTo);
      const keywords = extractTopMultiCharContentWords(bucketLines.map((l) => l.content), 5);
      const title =
        keywords.length > 0
          ? `片段 ${i + 1}（${keywords.slice(0, 3).join(" / ")}）`
          : `片段 ${i + 1}`;
      builtChapters.push({
        chapterIndex: i,
        title,
        from,
        to,
        coreThesis: "",
        keyEntities: keywords,
        quoteLineNumbers: [],
        startLineNumber: firstBucketLine.lineNumber,
        endLineNumber: lastBucketLine.lineNumber
      });
    }
  }

  const title = String(ctx.title ?? "").trim();
  return {
    schemaVersion: L1_INDEX_SCHEMA_VERSION,
    bvid: String(ctx.bvid ?? "").trim(),
    cid: String(ctx.cid ?? "").trim(),
    sourceKey: validGivenChapters.length >= 2 ? `local-${chapterSource.kind}` : "local-time-buckets",
    subtitleSignature: stripCommunityFlagsFromContextSignature(ctx.signature),
    videoDuration: endSeconds,
    lineCount: lines.length,
    globalSummary: title ? `视频标题：${title}` : "",
    chapters: builtChapters,
    quotes: [],
    createdAt: 0,
    updatedAt: 0
  };
}

export function isSimpleGreetingPrompt(prompt: unknown): boolean {
  const text = String(prompt ?? "").trim();
  if (!text || text.length > 28) {
    return false;
  }
  return SIMPLE_GREETING_RE.test(text);
}

export function doesPromptNeedVisualFrame(prompt: unknown): boolean {
  const text = String(prompt ?? "").trim();
  if (!text) {
    return false;
  }
  return VISUAL_DEICTIC_RE.test(text);
}

export function isLongVideoForHybridChat(
  l0Lines: readonly L0SubtitleLine[],
  context?: LongVideoChatContextInput | null
): boolean {
  if (l0Lines.length === 0) {
    return false;
  }
  const totalChars = l0Lines.reduce((sum, line) => sum + line.content.length, 0);
  if (totalChars > MATERIAL_BUDGET_CHARS) {
    return true;
  }
  const firstLine = l0Lines[0];
  const lastLine = l0Lines[l0Lines.length - 1];
  if (!firstLine || !lastLine) {
    return false;
  }
  const firstFrom = Math.max(0, firstLine.from);
  const lastTo = Math.max(firstFrom, lastLine.to);
  const spanSeconds = Math.floor(lastTo - firstFrom);
  if (spanSeconds > LONG_VIDEO_DURATION_THRESHOLD_SECONDS) {
    return true;
  }
  const duration = Number(context?.videoDuration);
  return Number.isFinite(duration) && duration > LONG_VIDEO_DURATION_THRESHOLD_SECONDS;
}

function hasUsablePlaybackCursorAnchor(
  userPrompt: string,
  playbackCursorSeconds: unknown,
  chapters: readonly { title?: unknown; from?: unknown; to?: unknown }[]
): playbackCursorSeconds is number {
  if (typeof playbackCursorSeconds !== "number" || !Number.isFinite(playbackCursorSeconds) || playbackCursorSeconds < 0) {
    return false;
  }
  const prompt = String(userPrompt || "").trim();
  if (!prompt || isSimpleGreetingPrompt(prompt)) {
    return false;
  }
  if (MACRO_SUMMARY_INTENT_RE.test(prompt)) {
    return false;
  }
  if (EXPLICIT_CHAPTER_REF_RE.test(prompt) || matchChapterByTitle(prompt, chapters).length > 0) {
    return false;
  }
  return PLAYBACK_DEICTIC_RE.test(prompt) || VISUAL_DEICTIC_RE.test(prompt);
}

export function detectInteractionAnchorPlan(input: {
  userPrompt: string;
  interactionAnchor?: InteractionAnchorHint | null;
  playbackCursorSeconds?: number;
  chapters?: readonly { title?: unknown; from?: unknown; to?: unknown }[];
  l1Chapters?: readonly L1ChapterNode[];
}): InteractionAnchorRoutePlan | null {
  const { userPrompt, interactionAnchor, playbackCursorSeconds, chapters = [], l1Chapters = [] } = input;

  if (interactionAnchor && interactionAnchor.kind === "explain-selection") {
    const from = Number(interactionAnchor.from);
    if (Number.isFinite(from) && from >= 0) {
      return {
        mode: "interaction-anchor",
        anchorKind: "explain-selection",
        reason: "划词解释交互锚点直通",
        anchors: [
          {
            from,
            ...(interactionAnchor.lineContent ? { lineContent: String(interactionAnchor.lineContent) } : {}),
            ...(interactionAnchor.selection ? { selection: String(interactionAnchor.selection) } : {})
          }
        ],
        windowRadiusLines: FAST_PATH_WINDOW_RADIUS_LINES,
        maxInjectedChars: STAGE_B_TOTAL_SUBTITLE_MAX_CHARS,
        fallbackPolicy: "full-l0-bm25"
      };
    }
  }

  const timestamps = parseTimestampSeconds(userPrompt);
  if (timestamps.length > 0) {
    return {
      mode: "interaction-anchor",
      anchorKind: "timestamp",
      reason: "显式时间戳锚点直通",
      anchors: timestamps.slice(0, 4).map((from) => ({ from })),
      windowRadiusLines: FAST_PATH_WINDOW_RADIUS_LINES,
      maxInjectedChars: STAGE_B_TOTAL_SUBTITLE_MAX_CHARS,
      fallbackPolicy: "full-l0-bm25"
    };
  }

  const chapterList = l1Chapters.length > 0 ? l1Chapters : chapters;
  if (hasUsablePlaybackCursorAnchor(userPrompt, playbackCursorSeconds, chapterList)) {
    return {
      mode: "interaction-anchor",
      anchorKind: "playback-cursor",
      reason: "当前播放进度锚点直通",
      anchors: [{ from: playbackCursorSeconds }],
      windowRadiusLines: FAST_PATH_WINDOW_RADIUS_LINES,
      maxInjectedChars: STAGE_B_TOTAL_SUBTITLE_MAX_CHARS,
      fallbackPolicy: "full-l0-bm25"
    };
  }

  return null;
}

function findLineIndexForAnchor(
  lines: readonly L0SubtitleLine[],
  anchor: InteractionAnchorPoint
): number {
  if (lines.length === 0) {
    return -1;
  }
  if (typeof anchor.lineNumber === "number" && Number.isInteger(anchor.lineNumber) && anchor.lineNumber >= 0) {
    const byLineNumber = findLineIndexByLineNumber(lines, anchor.lineNumber);
    if (byLineNumber >= 0) {
      return byLineNumber;
    }
  }

  const targetSec = Math.max(0, Number(anchor.from) || 0);
  if (anchor.lineContent) {
    const lineContent = anchor.lineContent;
    const bestIdx = findNearestTimedLineIndex(lines, targetSec, {
      maxTimeDistanceSeconds: 20,
      scoreLine: (line, dist) => computeLocalTextSimilarity(lineContent, line.content) * 100 - dist * 0.5
    });
    if (bestIdx >= 0) {
      return bestIdx;
    }
  }

  return findNearestLineIndexBySeconds(lines, targetSec);
}

function formatChapterHeaderSummary(
  chapter: L1ChapterNode | { title?: unknown; from?: unknown; to?: unknown; coreThesis?: unknown; keyEntities?: readonly string[] },
  withHours: boolean,
  includeTimestamps = true
): string {
  const from = Math.max(0, Number(chapter.from) || 0);
  const to = Math.max(from, Number(chapter.to) || from);
  const title = String(chapter.title || "").trim() || "未命名章节";
  const hours = withHours ? "always" : "never";
  const range = `[${formatClock(from, { hours })}-${formatClock(to, { hours })}]`;
  const parts = [includeTimestamps ? `- ${range} ${title}` : `- ${title}`];
  const coreThesis = String(chapter.coreThesis || "").trim();
  if (coreThesis) {
    parts.push(`核心要点：${coreThesis}`);
  }
  const entities = chapter.keyEntities;
  if (Array.isArray(entities) && entities.length > 0) {
    parts.push(`关键词：${entities.slice(0, 5).join("、")}`);
  }
  return parts.join(" | ");
}

function renderWindowsMarkdown(
  windows: readonly L0ContextWindow[],
  anchorLineNumbers?: ReadonlySet<number>,
  videoDuration = 0,
  includeTimestamps = true
): string {
  if (windows.length === 0) {
    return "";
  }
  if (!includeTimestamps) {
    return windows
      .map((win, idx) => {
        const rangeHeader = `### 片段 ${idx + 1}`;
        const bodyLines = win.lines.map((line) => {
          const mark = anchorLineNumbers?.has(line.lineNumber) ? "→ " : "";
          return `${mark}${line.content}`;
        });
        return `${rangeHeader}\n${bodyLines.join("\n")}`;
      })
      .join("\n\n");
  }
  const maxEnd = Math.max(
    Number(videoDuration) || 0,
    windows[windows.length - 1]?.to || 0
  );
  const hours = shouldUseHoursForRange(0, maxEnd) ? "always" : "never";
  return windows
    .map((win) => {
      const rangeHeader = `### [${formatClock(win.from, { hours })}-${formatClock(win.to, { hours })}]`;
      const bodyLines = win.lines.map((line) => {
        const mark = anchorLineNumbers?.has(line.lineNumber) ? "→ " : "";
        return `${mark}[${formatClock(line.from, { hours })}] ${line.content}`;
      });
      return `${rangeHeader}\n${bodyLines.join("\n")}`;
    })
    .join("\n\n");
}

function clampWindowsToBudget(
  allLines: readonly L0SubtitleLine[],
  spans: ReadonlyArray<{ startIdx: number; endIdx: number; anchorLineNumber: number }>,
  maxInjectedChars: number
): { windows: L0ContextWindow[]; injectedChars: number; truncated: boolean } {
  const windows: L0ContextWindow[] = [];
  let injectedChars = 0;
  let truncated = false;

  for (const span of spans) {
    const slice = allLines.slice(span.startIdx, span.endIdx + 1);
    const firstSliceLine = slice[0];
    const lastSliceLine = slice[slice.length - 1];
    if (!firstSliceLine || !lastSliceLine) {
      continue;
    }
    const spanChars = slice.reduce((sum, item) => sum + item.content.length, 0);
    if (injectedChars + spanChars <= maxInjectedChars) {
      windows.push({
        anchorLineNumber: span.anchorLineNumber,
        startLineNumber: firstSliceLine.lineNumber,
        endLineNumber: lastSliceLine.lineNumber,
        from: firstSliceLine.from,
        to: lastSliceLine.to,
        lines: slice
      });
      injectedChars += spanChars;
      continue;
    }

    const keptLines: L0SubtitleLine[] = [];
    for (const line of slice) {
      if (injectedChars + line.content.length <= maxInjectedChars || windows.length === 0 && keptLines.length === 0) {
        keptLines.push(line);
        injectedChars += line.content.length;
      } else {
        truncated = true;
        break;
      }
    }
    const firstKept = keptLines[0];
    const lastKept = keptLines[keptLines.length - 1];
    if (firstKept && lastKept) {
      windows.push({
        anchorLineNumber: span.anchorLineNumber,
        startLineNumber: firstKept.lineNumber,
        endLineNumber: lastKept.lineNumber,
        from: firstKept.from,
        to: lastKept.to,
        lines: keptLines
      });
    }
    truncated = true;
    break;
  }

  return { windows, injectedChars, truncated };
}

export function mergeL0ContextWindows(
  allLines: readonly L0SubtitleLine[],
  windowGroups: ReadonlyArray<readonly L0ContextWindow[]>,
  options: { mergeGapSeconds?: number; maxInjectedChars?: number } = {}
): { windows: L0ContextWindow[]; injectedChars: number; truncated: boolean } {
  if (!Array.isArray(allLines) || allLines.length === 0) {
    return { windows: [], injectedChars: 0, truncated: false };
  }
  const mergeGapSeconds =
    options.mergeGapSeconds !== undefined && Number.isFinite(Number(options.mergeGapSeconds))
      ? Math.max(0, Number(options.mergeGapSeconds))
      : 1;
  const maxInjectedChars =
    options.maxInjectedChars !== undefined && Number(options.maxInjectedChars) > 0
      ? Math.floor(Number(options.maxInjectedChars))
      : STAGE_B_TOTAL_SUBTITLE_MAX_CHARS;

  const lineIndexByNumber = new Map<number, number>();
  allLines.forEach((line, i) => {
    lineIndexByNumber.set(line.lineNumber, i);
  });

  const rawSpans: Array<{ startIdx: number; endIdx: number; anchorLineNumber: number }> = [];
  for (const group of windowGroups) {
    if (!Array.isArray(group)) {
      continue;
    }
    for (const win of group) {
      if (!win || !Array.isArray(win.lines) || win.lines.length === 0) {
        continue;
      }
      const firstWinLine = win.lines[0];
      const lastWinLine = win.lines[win.lines.length - 1];
      const startIdx =
        lineIndexByNumber.get(win.startLineNumber) ??
        (firstWinLine !== undefined ? lineIndexByNumber.get(firstWinLine.lineNumber) : undefined);
      const endIdx =
        lineIndexByNumber.get(win.endLineNumber) ??
        (lastWinLine !== undefined ? lineIndexByNumber.get(lastWinLine.lineNumber) : undefined);
      if (startIdx === undefined || endIdx === undefined || endIdx < startIdx) {
        continue;
      }
      rawSpans.push({
        startIdx,
        endIdx,
        anchorLineNumber: win.anchorLineNumber
      });
    }
  }

  rawSpans.sort((a, b) => a.startIdx - b.startIdx || a.endIdx - b.endIdx);
  const firstRawSpan = rawSpans[0];
  if (!firstRawSpan) {
    return { windows: [], injectedChars: 0, truncated: false };
  }
  const mergedSpans: Array<{ startIdx: number; endIdx: number; anchorLineNumber: number }> = [{ ...firstRawSpan }];
  for (let i = 1; i < rawSpans.length; i += 1) {
    const next = rawSpans[i];
    const current = mergedSpans[mergedSpans.length - 1];
    if (!next || !current) {
      continue;
    }
    const adjacentOrOverlap = next.startIdx <= current.endIdx + 1;
    const nextLine = allLines[next.startIdx];
    const currentEndLine = allLines[current.endIdx];
    const touchesByTime =
      nextLine !== undefined &&
      currentEndLine !== undefined &&
      nextLine.from <= currentEndLine.to + mergeGapSeconds;
    if (adjacentOrOverlap || touchesByTime) {
      current.endIdx = Math.max(current.endIdx, next.endIdx);
    } else {
      mergedSpans.push({ ...next });
    }
  }

  return clampWindowsToBudget(allLines, mergedSpans, maxInjectedChars);
}

export interface FastPathResolutionResult {
  plan: InteractionAnchorRoutePlan;
  windows: L0ContextWindow[];
  injectedChars: number;
  coreTimestamp: number;
  hybridRetrievalMarkdown: string;
}

export function buildFastPathContext(input: {
  allLines: readonly L0SubtitleLine[];
  plan: InteractionAnchorRoutePlan;
  l1Index?: L1VideoIndexCacheRecord | null;
  fallbackChapters?: readonly { title?: unknown; from?: unknown; to?: unknown }[];
  videoDuration?: number;
  includeTimestamps?: boolean;
}): FastPathResolutionResult {
  const {
    allLines,
    plan,
    l1Index,
    fallbackChapters = [],
    videoDuration = 0,
    includeTimestamps = true
  } = input;
  const resolvedAnchors = plan.anchors.map((anchor) => {
    const idx = findLineIndexForAnchor(allLines, anchor);
    const matchedLine = idx >= 0 ? allLines[idx] : undefined;
    return {
      anchor,
      lineNumber: matchedLine ? matchedLine.lineNumber : 0,
      from: matchedLine ? matchedLine.from : anchor.from
    };
  });

  const windows = expandAndMergeHitWindows(
    allLines,
    resolvedAnchors.map((item) => ({ lineNumber: item.lineNumber, score: 1 })),
    {
      windowRadiusLines: plan.windowRadiusLines || FAST_PATH_WINDOW_RADIUS_LINES,
      windowRadiusSeconds: FAST_PATH_WINDOW_RADIUS_SECONDS,
      mergeGapSeconds: 2
    }
  );
  const capped = mergeL0ContextWindows(allLines, [windows], {
    maxInjectedChars: plan.maxInjectedChars || STAGE_B_TOTAL_SUBTITLE_MAX_CHARS
  });

  const lastAllLine = allLines[allLines.length - 1];
  const maxEnd = Math.max(
    Number(videoDuration) || 0,
    Number(l1Index?.videoDuration) || 0,
    lastAllLine ? lastAllLine.to : 0
  );
  const withHours = shouldUseHoursForRange(0, maxEnd);
  const sections: string[] = [];

  if (l1Index?.globalSummary) {
    sections.push(`## 全片简介\n${l1Index.globalSummary}`);
  }

  const ownerChapterLines: string[] = [];
  const seenChapters = new Set<string>();
  const l1Chapters = l1Index?.chapters ?? [];
  for (const item of resolvedAnchors) {
    const owner =
      l1Chapters.length > 0
        ? findL1ChapterForTime(l1Chapters, item.anchor.from)
        : findFallbackChapterForTime(fallbackChapters, item.anchor.from);
    if (!owner) {
      continue;
    }
    const key = `${owner.from}:${owner.title}`;
    if (seenChapters.has(key)) {
      continue;
    }
    seenChapters.add(key);
    ownerChapterLines.push(formatChapterHeaderSummary(owner, withHours, includeTimestamps));
  }
  if (ownerChapterLines.length > 0) {
    sections.push(`## 锚点所属章节摘要\n${ownerChapterLines.join("\n")}`);
  }

  const anchorSet = new Set<number>(resolvedAnchors.map((a) => a.lineNumber));
  const renderedWindows = renderWindowsMarkdown(capped.windows, anchorSet, maxEnd, includeTimestamps);
  if (renderedWindows) {
    if (includeTimestamps) {
      const anchorLabels = resolvedAnchors
        .map((a) => {
          const clock = formatClock(a.anchor.from, { hours: withHours ? "always" : "never" });
          if (a.anchor.selection) {
            return `${clock}（划词：「${a.anchor.selection}」）`;
          }
          return clock;
        })
        .join("、");
      sections.push(`## 锚点附近原始字幕（焦点：${anchorLabels}，→ 标记锚点所在句）\n\n${renderedWindows}`);
    } else {
      const selectionLabels = resolvedAnchors
        .map((a) => (a.anchor.selection ? `划词：「${a.anchor.selection}」` : ""))
        .filter(Boolean)
        .join("、");
      const heading = selectionLabels
        ? `## 锚点附近原始字幕（焦点：${selectionLabels}，→ 标记锚点所在句）`
        : "## 锚点附近原始字幕（→ 标记锚点所在句）";
      sections.push(`${heading}\n\n${renderedWindows}`);
    }
  }

  return {
    plan,
    windows: capped.windows,
    injectedChars: capped.injectedChars,
    coreTimestamp: plan.anchors[0]?.from ?? resolvedAnchors[0]?.from ?? 0,
    hybridRetrievalMarkdown: sections.join("\n\n")
  };
}

function findFallbackChapterForTime(
  chapters: readonly { title?: unknown; from?: unknown; to?: unknown }[],
  seconds: number
): { title: string; from: number; to: number } | null {
  if (!Array.isArray(chapters) || chapters.length === 0) {
    return null;
  }
  const normalized = chapters
    .map((ch) => ({
      title: String(ch?.title ?? "").trim(),
      from: Number(ch?.from),
      to: Number(ch?.to)
    }))
    .filter((ch) => ch.title && Number.isFinite(ch.from) && ch.from >= 0)
    .sort((a, b) => a.from - b.from);
  const firstNormalized = normalized[0];
  if (!firstNormalized) {
    return null;
  }
  let owner = firstNormalized;
  for (const ch of normalized) {
    if (ch.from <= seconds) {
      owner = ch;
    } else {
      break;
    }
  }
  return {
    title: owner.title,
    from: owner.from,
    to: Number.isFinite(owner.to) && owner.to > owner.from ? owner.to : owner.from
  };
}

const L1_ROUTER_SYSTEM_PROMPT = [
  "你是长视频问答的章节路由器。阅读下方 L1 章节目录和用户问题，仅输出一个 JSON 对象（禁止输出思考过程、Markdown 解释或多余文字）。",
  "规则：",
  "1. 若问题属于宏观概览、全局主题或无需查看具体字幕细节即可基于目录回答，输出：",
  '   {"mode":"direct-answer","ranges":[],"terms":[]}',
  "2. 若问题需要具体细节、数据、例子或某段内容，从目录中挑选最多 1~2 个最相关的章节时间区间，并给出 0~5 个补充检索词，输出：",
  '   {"mode":"expand","ranges":[{"from":"MM:SS","to":"MM:SS"}],"terms":["关键词1","关键词2"]}',
  "3. 时间戳沿用目录里的格式；不确定时优先选最相关的 1~2 个章节。"
].join("\n");

function findLastTurnMessages(history: readonly ChatMessage[]): { lastUser: string; lastAssistant: string } {
  let lastUser = "";
  let lastAssistant = "";
  if (!Array.isArray(history) || history.length === 0) {
    return { lastUser, lastAssistant };
  }
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const msg = history[i];
    if (!msg || typeof msg.content !== "string") {
      continue;
    }
    const content = msg.content.trim();
    if (!content) {
      continue;
    }
    if (!lastAssistant && msg.role === "assistant") {
      lastAssistant = content;
    } else if (!lastUser && msg.role === "user") {
      lastUser = content;
    }
    if (lastUser && lastAssistant) {
      break;
    }
  }
  return { lastUser, lastAssistant };
}

export function extractPriorTurnExpansion(
  history: readonly ChatMessage[],
  lines?: readonly L0SubtitleLine[]
): { expansionTerms: string[]; anchorTimestamps: number[] } {
  const { lastUser, lastAssistant } = findLastTurnMessages(history);
  if (!lastUser && !lastAssistant) {
    return { expansionTerms: [], anchorTimestamps: [] };
  }
  const assistantPrefix = lastAssistant.slice(0, COREF_ASSISTANT_PREFIX_CHARS);
  const combinedText = [lastUser, assistantPrefix].filter(Boolean).join("\n");
  const termSet = new Set<string>();
  for (const token of tokenizeLexicalText(lastUser)) {
    termSet.add(token);
  }
  for (const token of tokenizeLexicalText(assistantPrefix)) {
    termSet.add(token);
  }
  const anchorTimestamps = parseTimestampSeconds(combinedText).slice(0, 3);
  if (anchorTimestamps.length > 0 && Array.isArray(lines) && lines.length > 0) {
    for (const ts of anchorTimestamps) {
      const idx = findNearestLineIndexBySeconds(lines, ts);
      if (idx < 0) {
        continue;
      }
      const anchorLine = lines[idx];
      if (!anchorLine) {
        continue;
      }
      const fromMin = Math.max(0, anchorLine.from - 15);
      const toMax = Math.max(anchorLine.to, anchorLine.from) + 15;
      for (let j = Math.max(0, idx - 3); j <= Math.min(lines.length - 1, idx + 3); j += 1) {
        const nearby = lines[j];
        if (!nearby || nearby.to < fromMin || nearby.from > toMax) {
          continue;
        }
        for (const token of tokenizeLexicalText(nearby.content)) {
          termSet.add(token);
        }
      }
    }
  }
  return {
    expansionTerms: [...termSet],
    anchorTimestamps
  };
}

function buildRecentTurnHint(history: readonly ChatMessage[]): string {
  const { lastUser, lastAssistant } = findLastTurnMessages(history);
  if (!lastUser && !lastAssistant) {
    return "";
  }
  if (lastUser && lastAssistant) {
    const userPart = truncateWithEllipsis(lastUser, 130, { singleLine: true });
    const assistantPart = truncateWithEllipsis(lastAssistant.slice(0, COREF_ASSISTANT_PREFIX_CHARS), 140, { singleLine: true });
    return truncateWithEllipsis(`问：${userPart} | 答：${assistantPart}`, RECENT_TURN_HINT_MAX_CHARS, { singleLine: true });
  }
  const single = lastUser || lastAssistant.slice(0, COREF_ASSISTANT_PREFIX_CHARS);
  return truncateWithEllipsis(single, RECENT_TURN_HINT_MAX_CHARS, { singleLine: true });
}

export function buildL1RouterMessages(input: {
  l1DirectoryPrompt: string;
  userPrompt: string;
  history?: readonly ChatMessage[];
}): ChatMessage[] {
  const recentHint = buildRecentTurnHint(input.history ?? []);
  const userLines = [`L1 章节目录：\n${input.l1DirectoryPrompt}`];
  if (recentHint) {
    userLines.push(`上一轮用户问题参考：${recentHint}`);
  }
  userLines.push(`当前用户问题：${input.userPrompt}`);
  return [
    { role: "system", content: L1_ROUTER_SYSTEM_PROMPT },
    { role: "user", content: userLines.join("\n\n") }
  ];
}

function resolveRangeFromRouterItem(
  rawItem: unknown,
  l1Index: L1VideoIndexCacheRecord
): RetrievalTimeRange | null {
  const chapters = l1Index.chapters;
  const lastChapter = chapters[chapters.length - 1];
  const maxDuration = Math.max(
    l1Index.videoDuration || 0,
    lastChapter ? lastChapter.to : 0
  );

  if (typeof rawItem === "number" && Number.isInteger(rawItem)) {
    const ch = chapters.find((c) => c.chapterIndex === rawItem) ?? chapters[rawItem];
    if (ch) {
      return { from: ch.from, to: ch.to, chapterIndex: ch.chapterIndex, title: ch.title };
    }
    return null;
  }

  if (typeof rawItem === "string") {
    const rangeMatch = rawItem.trim().match(/(\d{1,2}:\d{2}(?::\d{2})?)\s*[-~～到]\s*(\d{1,2}:\d{2}(?::\d{2})?)/);
    if (rangeMatch) {
      const from = parseClock(rangeMatch[1]);
      const to = parseClock(rangeMatch[2]);
      if (from !== null && to !== null && to > from) {
        return { from, to };
      }
    }
    const chByTitle = chapters.find((c) => c.title.includes(rawItem.trim()) || rawItem.trim().includes(c.title));
    if (chByTitle) {
      return { from: chByTitle.from, to: chByTitle.to, chapterIndex: chByTitle.chapterIndex, title: chByTitle.title };
    }
    return null;
  }

  if (!isPlainObject(rawItem)) {
    return null;
  }

  const obj = rawItem;
  const idxCandidate = obj.chapterIndex ?? obj.index ?? obj.chapter;
  if (typeof idxCandidate === "number" && Number.isInteger(idxCandidate)) {
    const ch = chapters.find((c) => c.chapterIndex === idxCandidate) ?? chapters[idxCandidate];
    if (ch) {
      return { from: ch.from, to: ch.to, chapterIndex: ch.chapterIndex, title: ch.title };
    }
  }

  const from =
    parseL0SecondsValue(obj.from ?? obj.start ?? obj.startTime ?? obj.fromSeconds ?? obj.startSeconds);
  const to =
    parseL0SecondsValue(obj.to ?? obj.end ?? obj.endTime ?? obj.toSeconds ?? obj.endSeconds);
  if (from !== null) {
    const owner = findL1ChapterForTime(chapters, from);
    const resolvedTo =
      to !== null && to > from
        ? to
        : owner && owner.to > from
          ? owner.to
          : Math.min(maxDuration > from ? maxDuration : from + 180, from + 180);
    return {
      from,
      to: resolvedTo,
      ...(owner ? { chapterIndex: owner.chapterIndex, title: owner.title } : {})
    };
  }

  const title = String(obj.title ?? "").trim();
  if (title) {
    const matched = chapters.find((c) => c.title.includes(title) || title.includes(c.title));
    if (matched) {
      return { from: matched.from, to: matched.to, chapterIndex: matched.chapterIndex, title: matched.title };
    }
  }

  return null;
}

function parseRouterTerms(rawTerms: unknown): string[] {
  let list: unknown[] = [];
  if (Array.isArray(rawTerms)) {
    list = rawTerms;
  } else if (typeof rawTerms === "string") {
    list = rawTerms.split(/[,，、;；/|]+/);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const clean = String(item ?? "").trim();
    if (!clean || clean.length > 40 || seen.has(clean.toLowerCase())) {
      continue;
    }
    seen.add(clean.toLowerCase());
    out.push(clean);
    if (out.length >= MAX_ROUTED_TERMS) {
      break;
    }
  }
  return out;
}

export type ParsedL1RouteResult =
  | { ok: true; plan: DirectAnswerRoutePlan }
  | { ok: true; plan: HybridSingleHopRoutePlan }
  | { ok: false; reason: "router-invalid-output" };

export function parseL1RouterOutput(
  rawText: unknown,
  l1Index: L1VideoIndexCacheRecord
): ParsedL1RouteResult {
  const cleaned = stripModelReasoningAndFences(rawText);
  if (!cleaned) {
    return { ok: false, reason: "router-invalid-output" };
  }

  let parsed: unknown;
  try {
    parsed = parseLooseJson(cleaned);
  } catch {
    return { ok: false, reason: "router-invalid-output" };
  }

  if (!isPlainObject(parsed)) {
    return { ok: false, reason: "router-invalid-output" };
  }

  const obj = parsed;
  const modeToken = String(obj.mode ?? obj.action ?? obj.decision ?? obj.type ?? "").trim().toLowerCase();
  const explicitNoExpand = obj.needsExpand === false || obj.expand === false;

  const rawRangesList =
    obj.ranges ?? obj.chapterRanges ?? obj.timeRanges ?? obj.chapters ?? obj.sections ?? obj.intervals;
  const ranges: RetrievalTimeRange[] = [];
  if (Array.isArray(rawRangesList)) {
    for (const item of rawRangesList) {
      const resolved = resolveRangeFromRouterItem(item, l1Index);
      if (resolved && resolved.to > resolved.from) {
        ranges.push(resolved);
        if (ranges.length >= MAX_ROUTED_CHAPTER_RANGES) {
          break;
        }
      }
    }
  }

  const terms = parseRouterTerms(obj.terms ?? obj.keywords ?? obj.lexicalTerms ?? obj.queries ?? obj.entities);

  const isDirectMode =
    modeToken === "direct-answer" ||
    modeToken === "direct" ||
    modeToken === "macro" ||
    modeToken === "overview" ||
    modeToken === "no-expand" ||
    modeToken === "skip" ||
    explicitNoExpand;

  if (isDirectMode && ranges.length === 0) {
    return {
      ok: true,
      plan: {
        mode: "direct-answer",
        reason: "L1 目录路由判定宏观/直答问题无需展开 L0",
        includeL1Outline: true,
        includeGlobalSummary: true,
        includeCompressedSummary: true
      }
    };
  }

  if (ranges.length > 0 || terms.length > 0) {
    return {
      ok: true,
      plan: {
        mode: "hybrid-single-hop",
        reason: "L1 目录路由选定展开章节与补充检索词",
        chapterRanges: ranges,
        lexicalTerms: terms,
        maxHits: HYBRID_BM25_TOP_K,
        windowRadiusLines: HYBRID_BM25_RADIUS_LINES,
        maxInjectedChars: STAGE_B_TOTAL_SUBTITLE_MAX_CHARS,
        fallbackPolicy: "full-l0-bm25"
      }
    };
  }

  if (modeToken === "expand") {
    return { ok: false, reason: "router-invalid-output" };
  }

  return { ok: false, reason: "router-invalid-output" };
}

export interface RrfRankedSource {
  source: string;
  weight: number;
  chunkIndexes: readonly number[];
}

export interface FuseAndPackRrfChunksInput {
  lines: readonly L0SubtitleLine[];
  chunks: readonly L0SemanticChunk[];
  rankedSources: readonly RrfRankedSource[];
  maxInjectedChars?: number;
  mergeGapSeconds?: number;
  rrfK?: number;
}

export interface FuseAndPackRrfChunksResult {
  windows: L0ContextWindow[];
  injectedChars: number;
  truncated: boolean;
  selectedChunkIndexes: number[];
  topChunkIndex?: number;
}

export function fuseAndPackRrfChunks(input: FuseAndPackRrfChunksInput): FuseAndPackRrfChunksResult {
  const { lines, chunks, rankedSources } = input;
  if (!Array.isArray(lines) || lines.length === 0 || !Array.isArray(chunks) || chunks.length === 0) {
    return { windows: [], injectedChars: 0, truncated: false, selectedChunkIndexes: [] };
  }
  const maxInjectedChars =
    input.maxInjectedChars !== undefined && Number(input.maxInjectedChars) > 0
      ? Math.floor(Number(input.maxInjectedChars))
      : STAGE_B_TOTAL_SUBTITLE_MAX_CHARS;
  const mergeGapSeconds =
    input.mergeGapSeconds !== undefined && Number.isFinite(Number(input.mergeGapSeconds))
      ? Math.max(0, Number(input.mergeGapSeconds))
      : 1;
  const rrfK = Number(input.rrfK) > 0 ? Number(input.rrfK) : RRF_K;

  const rrfScores = new Map<number, number>();
  for (const source of rankedSources) {
    if (!source || !Array.isArray(source.chunkIndexes) || source.chunkIndexes.length === 0) {
      continue;
    }
    const weight = Number(source.weight);
    if (!Number.isFinite(weight) || weight <= 0) {
      continue;
    }
    const seenInSource = new Set<number>();
    let rank = 0;
    for (const chunkIdx of source.chunkIndexes) {
      if (chunkIdx < 0 || chunkIdx >= chunks.length || seenInSource.has(chunkIdx)) {
        continue;
      }
      seenInSource.add(chunkIdx);
      rank += 1;
      const contrib = weight / (rrfK + rank);
      rrfScores.set(chunkIdx, (rrfScores.get(chunkIdx) ?? 0) + contrib);
    }
  }

  if (rrfScores.size === 0) {
    return { windows: [], injectedChars: 0, truncated: false, selectedChunkIndexes: [] };
  }

  const orderedCandidates = [...rrfScores.entries()].sort(
    (a, b) => b[1] - a[1] || a[0] - b[0]
  );

  const firstCandidate = orderedCandidates[0];
  if (!firstCandidate) {
    return { windows: [], injectedChars: 0, truncated: false, selectedChunkIndexes: [] };
  }
  const topChunkIndex = firstCandidate[0];
  const selectedLineIndices = new Set<number>();
  const acceptedSpans: Array<{ startIdx: number; endIdx: number; anchorLineNumber: number }> = [];
  const selectedChunkIndexes: number[] = [];
  let totalSelectedChars = 0;
  let truncated = false;

  for (const [chunkIdx] of orderedCandidates) {
    const chunk = chunks[chunkIdx];
    if (!chunk) {
      continue;
    }
    const startIdx = Math.max(0, chunk.startLineIdx);
    const endIdx = Math.min(lines.length - 1, chunk.endLineIdx);
    if (endIdx < startIdx) {
      continue;
    }
    const startLine = lines[startIdx];
    if (!startLine) {
      continue;
    }

    let deltaChars = 0;
    for (let i = startIdx; i <= endIdx; i += 1) {
      const line = lines[i];
      if (line && !selectedLineIndices.has(i)) {
        deltaChars += line.content.length;
      }
    }

    if (totalSelectedChars + deltaChars <= maxInjectedChars) {
      for (let i = startIdx; i <= endIdx; i += 1) {
        selectedLineIndices.add(i);
      }
      totalSelectedChars += deltaChars;
      selectedChunkIndexes.push(chunkIdx);
      acceptedSpans.push({
        startIdx,
        endIdx,
        anchorLineNumber: startLine.lineNumber
      });
      continue;
    }

    if (acceptedSpans.length === 0) {
      let keptEnd = startIdx;
      let acc = 0;
      for (let i = startIdx; i <= endIdx; i += 1) {
        const line = lines[i];
        if (!line) {
          continue;
        }
        const len = line.content.length;
        if (acc + len <= maxInjectedChars || i === startIdx) {
          selectedLineIndices.add(i);
          acc += len;
          keptEnd = i;
        } else {
          break;
        }
      }
      totalSelectedChars += acc;
      selectedChunkIndexes.push(chunkIdx);
      acceptedSpans.push({
        startIdx,
        endIdx: keptEnd,
        anchorLineNumber: startLine.lineNumber
      });
      truncated = true;
      break;
    }

    truncated = true;
    if (maxInjectedChars - totalSelectedChars < 10) {
      break;
    }
  }

  acceptedSpans.sort((a, b) => a.startIdx - b.startIdx || a.endIdx - b.endIdx);
  const firstAcceptedSpan = acceptedSpans[0];
  if (!firstAcceptedSpan) {
    return { windows: [], injectedChars: 0, truncated, selectedChunkIndexes: [], topChunkIndex };
  }

  const mergedSpans: Array<{ startIdx: number; endIdx: number; anchorLineNumber: number }> = [
    { ...firstAcceptedSpan }
  ];
  for (let i = 1; i < acceptedSpans.length; i += 1) {
    const next = acceptedSpans[i];
    const current = mergedSpans[mergedSpans.length - 1];
    if (!next || !current) {
      continue;
    }
    const adjacentOrOverlap = next.startIdx <= current.endIdx + 1;
    const nextLine = lines[next.startIdx];
    const currentEndLine = lines[current.endIdx];
    const touchesByTime =
      nextLine !== undefined &&
      currentEndLine !== undefined &&
      nextLine.from <= currentEndLine.to + mergeGapSeconds;
    if (adjacentOrOverlap || touchesByTime) {
      current.endIdx = Math.max(current.endIdx, next.endIdx);
    } else {
      mergedSpans.push({ ...next });
    }
  }

  const windows: L0ContextWindow[] = [];
  let injectedChars = 0;
  for (const span of mergedSpans) {
    const slice = lines.slice(span.startIdx, span.endIdx + 1);
    const firstSliceLine = slice[0];
    const lastSliceLine = slice[slice.length - 1];
    if (!firstSliceLine || !lastSliceLine) {
      continue;
    }
    for (const item of slice) {
      injectedChars += item.content.length;
    }
    windows.push({
      anchorLineNumber: span.anchorLineNumber,
      startLineNumber: firstSliceLine.lineNumber,
      endLineNumber: lastSliceLine.lineNumber,
      from: firstSliceLine.from,
      to: lastSliceLine.to,
      lines: slice
    });
  }

  return {
    windows,
    injectedChars,
    truncated,
    selectedChunkIndexes,
    topChunkIndex
  };
}

export function shouldBypassRouterByBm25(
  userPrompt: string,
  bm25Result: L0ContextualBm25SearchResult
): boolean {
  if (isMacroSummaryPrompt(userPrompt)) {
    return false;
  }
  const topHit = bm25Result.hits[0];
  if (!topHit || topHit.score <= 0 || bm25Result.stdDevScore <= 0) {
    return false;
  }
  const threshold = bm25Result.meanScore + HIGH_CONFIDENCE_BM25_Z_THRESHOLD * bm25Result.stdDevScore;
  return (
    topHit.score > threshold &&
    topHit.coreTermCoverage >= HIGH_CONFIDENCE_BM25_COVERAGE_THRESHOLD
  );
}

function collectRoutedL1ChunkRanks(input: {
  allLines: readonly L0SubtitleLine[];
  bm25Index: L0ContextualBm25Index;
  l1Index: L1VideoIndexCacheRecord;
  plan: HybridSingleHopRoutePlan;
  userPrompt: string;
  expansionTerms: readonly string[];
}): { chunkIndexes: number[]; topHitTimestamp?: number } {
  const { allLines, bm25Index, l1Index, plan, userPrompt, expansionTerms } = input;
  const chunks = bm25Index.getChunks();
  const ranges = plan.chapterRanges;

  if (ranges.length === 0) {
    if (plan.lexicalTerms.length === 0) {
      return { chunkIndexes: [] };
    }
    const termSearch = bm25Index.search({
      query: userPrompt,
      terms: plan.lexicalTerms,
      expansionTerms,
      expansionWeight: COREF_EXPANSION_WEIGHT,
      topK: HYBRID_BM25_CANDIDATE_TOP_K
    });
    const topHitTimestamp = termSearch.hits[0]?.chunk.fromSeconds;
    return {
      chunkIndexes: termSearch.hits.map((h) => h.chunk.chunkIndex),
      ...(topHitTimestamp !== undefined ? { topHitTimestamp } : {})
    };
  }

  const chapterEntities: string[] = [];
  for (const r of ranges) {
    const ch =
      r.chapterIndex !== undefined
        ? l1Index.chapters.find((c) => c.chapterIndex === r.chapterIndex)
        : findL1ChapterForTime(l1Index.chapters, r.from);
    if (ch?.keyEntities?.length) {
      chapterEntities.push(...ch.keyEntities.slice(0, 4));
    }
  }

  const scopedSearch = bm25Index.search({
    query: userPrompt,
    terms: [...plan.lexicalTerms, ...chapterEntities],
    expansionTerms,
    expansionWeight: COREF_EXPANSION_WEIGHT,
    timeRanges: ranges,
    topK: Math.max(HYBRID_BM25_CANDIDATE_TOP_K, chunks.length)
  });

  const inRangeChunks = chunks.filter((chunk) =>
    ranges.some((r) => chunk.toSeconds >= r.from && chunk.fromSeconds <= r.to)
  );
  let rangeTotalChars = 0;
  for (const line of allLines) {
    if (ranges.some((r) => line.to >= r.from && line.from <= r.to)) {
      rangeTotalChars += line.content.length;
    }
  }

  const rankedSet = new Set<number>();
  const chunkIndexes: number[] = [];
  for (const hit of scopedSearch.hits) {
    if (!rankedSet.has(hit.chunk.chunkIndex)) {
      rankedSet.add(hit.chunk.chunkIndex);
      chunkIndexes.push(hit.chunk.chunkIndex);
    }
  }

  if (rangeTotalChars > 0 && rangeTotalChars <= ROUTED_RANGE_MAX_CHARS) {
    for (const chunk of inRangeChunks) {
      if (!rankedSet.has(chunk.chunkIndex)) {
        rankedSet.add(chunk.chunkIndex);
        chunkIndexes.push(chunk.chunkIndex);
      }
    }
  } else if (chunkIndexes.length === 0) {
    let fallbackChars = 0;
    for (const chunk of inRangeChunks) {
      const chunkLen = chunk.lines.reduce((s, l) => s + l.content.length, 0);
      if (fallbackChars + chunkLen <= ROUTED_RANGE_MAX_CHARS || chunkIndexes.length === 0) {
        chunkIndexes.push(chunk.chunkIndex);
        fallbackChars += chunkLen;
      } else {
        break;
      }
    }
  }

  const topHitTimestamp = scopedSearch.hits[0]?.chunk.fromSeconds ?? inRangeChunks[0]?.fromSeconds;
  return {
    chunkIndexes,
    ...(topHitTimestamp !== undefined ? { topHitTimestamp } : {})
  };
}

export type HybridChatMode = "interaction-anchor" | "direct-answer" | "hybrid-single-hop" | "degraded-bm25";

export interface ResolveLongVideoHybridContextInput {
  context: LongVideoChatContextInput;
  userPrompt: string;
  history?: readonly ChatMessage[];
  l1Index?: L1VideoIndexCacheRecord | null;
  preNormalizedLines?: readonly L0SubtitleLine[];
  subtitleCacheKey?: string;
  compressedSummaryMarkdown?: string;
  interactionAnchor?: InteractionAnchorHint | null;
  playbackCursorSeconds?: number;
  provider?: ProviderRequest;
  signal?: AbortSignal | null;
  routeChatCompletion?: typeof chatCompletion;
  routerTimeoutMs?: number;
  fetchImpl?: ProviderStreamTransport;
  http?: HttpStreamPort;
}

export type HybridDegradeReason =
  | ChatRetrievalDegradeReason
  | "router-timeout"
  | "router-rate-limited"
  | "router-error"
  | "router-invalid-output";

interface LongVideoHybridResolutionBase {
  staticDirectoryMarkdown: string;
  hybridRetrievalMarkdown: string;
  windows: readonly L0ContextWindow[];
  injectedChars: number;
  usedLocalFallbackDirectory?: boolean;
}

export interface InteractionAnchorHybridResolution extends LongVideoHybridResolutionBase {
  mode: "interaction-anchor";
  anchorKind: InteractionAnchorKind;
  degraded: false;
  coreTimestamp: number;
}

export interface DirectAnswerHybridResolution extends LongVideoHybridResolutionBase {
  mode: "direct-answer";
  windows: readonly [];
  injectedChars: 0;
  degraded: false;
}

export interface HybridSingleHopResolution extends LongVideoHybridResolutionBase {
  mode: "hybrid-single-hop";
  degraded: false;
  coreTimestamp?: number;
  routerBypassed?: boolean;
}

export interface DegradedBm25HybridResolution extends LongVideoHybridResolutionBase {
  mode: "degraded-bm25";
  degraded: true;
  degradeReason: HybridDegradeReason;
  coreTimestamp?: number;
}

export type LongVideoHybridResolution =
  | InteractionAnchorHybridResolution
  | DirectAnswerHybridResolution
  | HybridSingleHopResolution
  | DegradedBm25HybridResolution;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function classifyRouterErrorReason(error: unknown): "router-timeout" | "router-rate-limited" | "router-error" {
  const status = typeof error === "object" && error !== null && "status" in error ? error.status : undefined;
  const rawMessage = typeof error === "object" && error !== null && "message" in error ? error.message : undefined;
  const msg = String(rawMessage ?? error ?? "");
  if (status === 429 || /\b429\b|rate[- ]?limit|too many requests|限流|频控/i.test(msg)) {
    return "router-rate-limited";
  }
  if (isAbortNamedError(error) || /timeout|timed out|超时/i.test(msg)) {
    return "router-timeout";
  }
  return "router-error";
}

function buildStaticDirectoryMarkdown(l1DirectoryPrompt: string): string {
  const trimmed = l1DirectoryPrompt.trim();
  return trimmed ? `## 视频 L1 章节目录\n${trimmed}` : "";
}

function buildDynamicHybridMarkdown(input: {
  compressedSummaryMarkdown: string;
  windows: readonly L0ContextWindow[];
  videoDuration: number;
  includeTimestamps?: boolean;
  noteText?: string;
}): string {
  const includeTimestamps = input.includeTimestamps !== false;
  const sections: string[] = [];
  if (input.compressedSummaryMarkdown) {
    const maxCompressed = input.windows.length > 0 ? 18_000 : 40_000;
    const summaryBlock =
      input.compressedSummaryMarkdown.length > maxCompressed
        ? `${input.compressedSummaryMarkdown.slice(0, maxCompressed)}\n…（摘要已按预算截断）`
        : input.compressedSummaryMarkdown;
    sections.push(`## 已有整理摘要\n${summaryBlock}`);
  }
  const renderedWindows = renderWindowsMarkdown(
    input.windows,
    undefined,
    input.videoDuration,
    includeTimestamps
  );
  if (renderedWindows) {
    const heading = includeTimestamps
      ? "## 召回的原始字幕片段（按时间顺序去重合并）"
      : "## 召回的原始字幕片段";
    sections.push(`${heading}\n\n${renderedWindows}`);
  } else if (input.noteText) {
    sections.push(input.noteText);
  }
  return sections.join("\n\n");
}

export async function resolveLongVideoHybridContext(
  input: ResolveLongVideoHybridContextInput
): Promise<LongVideoHybridResolution> {
  const {
    context,
    userPrompt,
    history = [],
    l1Index = context.l1Index ?? null,
    compressedSummaryMarkdown = "",
    interactionAnchor = null,
    playbackCursorSeconds,
    provider,
    signal = null,
    routeChatCompletion = chatCompletion,
    routerTimeoutMs = DEFAULT_ROUTER_TIMEOUT_MS,
    fetchImpl,
    http
  } = input;

  const rawBody = Array.isArray(context.subtitleBody)
    ? (context.subtitleBody as Array<{ from?: unknown; to?: unknown; content?: unknown }>)
    : [];
  const { subtitleKey, lines: l0Lines } = resolveCachedL0SubtitleLines(
    rawBody,
    {
      signature: context.signature ?? l1Index?.subtitleSignature,
      bvid: context.bvid ?? l1Index?.bvid,
      cid: context.cid ?? l1Index?.cid
    },
    {
      ...(input.preNormalizedLines !== undefined ? { preNormalizedLines: input.preNormalizedLines } : {}),
      ...(input.subtitleCacheKey !== undefined ? { subtitleCacheKey: input.subtitleCacheKey } : {})
    }
  );

  const timestampsReliable = resolveStaticEvidenceProvenance({
    ...context,
    subtitleBody: rawBody.length > 0 ? rawBody : l0Lines
  }).timestampsReliable;
  const effectiveDirectory = l1Index ?? (timestampsReliable ? buildLocalFallbackDirectory({ context, lines: l0Lines }) : null);
  const usedLocalFallbackDirectory = !l1Index && effectiveDirectory !== null;
  const lastL0Line = l0Lines[l0Lines.length - 1];
  const videoDuration = Math.max(
    Number(context.videoDuration) || 0,
    Number(effectiveDirectory?.videoDuration) || 0,
    lastL0Line ? Math.ceil(lastL0Line.to) : 0
  );
  const l1DirectoryPrompt = effectiveDirectory ? serializeL1DirectoryPrompt(effectiveDirectory) : "";
  const staticDirectoryMarkdown = buildStaticDirectoryMarkdown(l1DirectoryPrompt);

  const fastPathPlan = detectInteractionAnchorPlan({
    userPrompt,
    interactionAnchor,
    ...(playbackCursorSeconds !== undefined ? { playbackCursorSeconds } : {}),
    chapters: Array.isArray(context.chapters) ? (context.chapters as Array<{ title?: unknown; from?: unknown; to?: unknown }>) : [],
    ...(effectiveDirectory?.chapters !== undefined ? { l1Chapters: effectiveDirectory.chapters } : {})
  });
  if (fastPathPlan) {
    const fast = buildFastPathContext({
      allLines: l0Lines,
      plan: fastPathPlan,
      l1Index: effectiveDirectory,
      fallbackChapters: Array.isArray(context.chapters) ? (context.chapters as Array<{ title?: unknown; from?: unknown; to?: unknown }>) : [],
      videoDuration,
      includeTimestamps: timestampsReliable
    });
    return {
      mode: "interaction-anchor",
      anchorKind: fastPathPlan.anchorKind,
      staticDirectoryMarkdown,
      hybridRetrievalMarkdown: fast.hybridRetrievalMarkdown,
      windows: fast.windows,
      injectedChars: fast.injectedChars,
      degraded: false,
      coreTimestamp: fast.coreTimestamp,
      ...(usedLocalFallbackDirectory ? { usedLocalFallbackDirectory: true } : {})
    };
  }

  if (isSimpleGreetingPrompt(userPrompt)) {
    return {
      mode: "direct-answer",
      staticDirectoryMarkdown,
      hybridRetrievalMarkdown: buildDynamicHybridMarkdown({
        compressedSummaryMarkdown,
        windows: [],
        videoDuration,
        includeTimestamps: timestampsReliable
      }),
      windows: [],
      injectedChars: 0,
      degraded: false,
      ...(usedLocalFallbackDirectory ? { usedLocalFallbackDirectory: true } : {})
    };
  }

  const bm25Index = getOrCreateL0ContextualBm25Index({
    subtitleKey,
    lines: l0Lines,
    ...(effectiveDirectory?.chapters !== undefined ? { chapters: effectiveDirectory.chapters } : {})
  });
  const chunks = bm25Index.getChunks();
  const { expansionTerms } = extractPriorTurnExpansion(history, l0Lines);

  const bm25Result = bm25Index.search({
    query: userPrompt,
    expansionTerms,
    expansionWeight: COREF_EXPANSION_WEIGHT,
    topK: HYBRID_BM25_CANDIDATE_TOP_K
  });
  const bm25ChunkIndexes = bm25Result.hits.map((h) => h.chunk.chunkIndex);

  if (shouldBypassRouterByBm25(userPrompt, bm25Result)) {
    const bypassedPacked = fuseAndPackRrfChunks({
      lines: l0Lines,
      chunks,
      rankedSources: [
        { source: "bm25", weight: RRF_WEIGHT_BM25, chunkIndexes: bm25ChunkIndexes }
      ],
      maxInjectedChars: STAGE_B_TOTAL_SUBTITLE_MAX_CHARS
    });
    const bypassedCoreTimestamp = bm25Result.hits[0]?.chunk.fromSeconds ?? bypassedPacked.windows[0]?.from;
    return {
      mode: "hybrid-single-hop",
      staticDirectoryMarkdown,
      hybridRetrievalMarkdown: buildDynamicHybridMarkdown({
        compressedSummaryMarkdown,
        windows: bypassedPacked.windows,
        videoDuration,
        includeTimestamps: timestampsReliable
      }),
      windows: bypassedPacked.windows,
      injectedChars: bypassedPacked.injectedChars,
      degraded: false,
      routerBypassed: true,
      ...(bypassedCoreTimestamp !== undefined ? { coreTimestamp: bypassedCoreTimestamp } : {}),
      ...(usedLocalFallbackDirectory ? { usedLocalFallbackDirectory: true } : {})
    };
  }

  const canRouteDirectory =
    Boolean(effectiveDirectory && l1DirectoryPrompt && provider?.baseUrl && provider?.model) &&
    (!usedLocalFallbackDirectory || (effectiveDirectory?.chapters.length ?? 0) >= 2);

  if (!canRouteDirectory || !effectiveDirectory || !provider) {
    const degradedPacked = fuseAndPackRrfChunks({
      lines: l0Lines,
      chunks,
      rankedSources: [
        { source: "bm25", weight: RRF_WEIGHT_BM25, chunkIndexes: bm25ChunkIndexes }
      ],
      maxInjectedChars: STAGE_B_TOTAL_SUBTITLE_MAX_CHARS
    });
    const degradedCoreTimestamp = bm25Result.hits[0]?.chunk.fromSeconds;
    return {
      mode: "degraded-bm25",
      staticDirectoryMarkdown,
      hybridRetrievalMarkdown: buildDynamicHybridMarkdown({
        compressedSummaryMarkdown,
        windows: degradedPacked.windows,
        videoDuration,
        includeTimestamps: timestampsReliable
      }),
      windows: degradedPacked.windows,
      injectedChars: degradedPacked.injectedChars,
      degraded: true,
      degradeReason: "l1-index-missing",
      ...(degradedCoreTimestamp !== undefined ? { coreTimestamp: degradedCoreTimestamp } : {}),
      ...(usedLocalFallbackDirectory ? { usedLocalFallbackDirectory: true } : {})
    };
  }

  const routerController = new AbortController();
  let timedOut = false;
  const onParentAbort = () => routerController.abort();
  signal?.addEventListener("abort", onParentAbort, { once: true });
  const timerId = setTimeout(() => {
    timedOut = true;
    routerController.abort();
  }, Math.max(500, routerTimeoutMs));

  let parsedRoute: ParsedL1RouteResult | null = null;
  let routeErrorReason: "router-timeout" | "router-rate-limited" | "router-error" | "router-invalid-output" | undefined;

  try {
    const routerMessages = buildL1RouterMessages({
      l1DirectoryPrompt,
      userPrompt,
      history
    });
    const rawRouterText = await routeChatCompletion({
      provider,
      messages: routerMessages,
      stream: false,
      thinkingLevel: "off",
      maxTokens: ROUTER_MAX_TOKENS,
      temperature: 0,
      retries: 0,
      signal: routerController.signal,
      ...(fetchImpl !== undefined ? { fetchImpl } : {}),
      ...(http !== undefined ? { http } : {})
    });
    if (signal?.aborted) {
      throw makeAbortedError();
    }
    const result = parseL1RouterOutput(rawRouterText, effectiveDirectory);
    if (result.ok) {
      parsedRoute = result;
    } else {
      routeErrorReason = result.reason;
    }
  } catch (error) {
    if (signal?.aborted || (!timedOut && (isAbortedMarkerError(error) || isAbortNamedError(error)))) {
      throw makeAbortedError();
    }
    routeErrorReason = timedOut ? "router-timeout" : classifyRouterErrorReason(error);
  } finally {
    clearTimeout(timerId);
    signal?.removeEventListener("abort", onParentAbort);
  }

  if (!parsedRoute) {
    const degradedPacked = fuseAndPackRrfChunks({
      lines: l0Lines,
      chunks,
      rankedSources: [
        { source: "bm25", weight: RRF_WEIGHT_BM25, chunkIndexes: bm25ChunkIndexes }
      ],
      maxInjectedChars: STAGE_B_TOTAL_SUBTITLE_MAX_CHARS
    });
    const fallbackCoreTimestamp = bm25Result.hits[0]?.chunk.fromSeconds;
    return {
      mode: "degraded-bm25",
      staticDirectoryMarkdown,
      hybridRetrievalMarkdown: buildDynamicHybridMarkdown({
        compressedSummaryMarkdown,
        windows: degradedPacked.windows,
        videoDuration,
        includeTimestamps: timestampsReliable
      }),
      windows: degradedPacked.windows,
      injectedChars: degradedPacked.injectedChars,
      degraded: true,
      degradeReason: routeErrorReason ?? "router-error",
      ...(fallbackCoreTimestamp !== undefined ? { coreTimestamp: fallbackCoreTimestamp } : {}),
      ...(usedLocalFallbackDirectory ? { usedLocalFallbackDirectory: true } : {})
    };
  }

  if (parsedRoute.plan.mode === "direct-answer") {
    return {
      mode: "direct-answer",
      staticDirectoryMarkdown,
      hybridRetrievalMarkdown: buildDynamicHybridMarkdown({
        compressedSummaryMarkdown,
        windows: [],
        videoDuration,
        includeTimestamps: timestampsReliable
      }),
      windows: [],
      injectedChars: 0,
      degraded: false,
      ...(usedLocalFallbackDirectory ? { usedLocalFallbackDirectory: true } : {})
    };
  }

  const routed = collectRoutedL1ChunkRanks({
    allLines: l0Lines,
    bm25Index,
    l1Index: effectiveDirectory,
    plan: parsedRoute.plan,
    userPrompt,
    expansionTerms
  });
  const packed = fuseAndPackRrfChunks({
    lines: l0Lines,
    chunks,
    rankedSources: [
      { source: "l1", weight: RRF_WEIGHT_L1, chunkIndexes: routed.chunkIndexes },
      { source: "bm25", weight: RRF_WEIGHT_BM25, chunkIndexes: bm25ChunkIndexes }
    ],
    maxInjectedChars: STAGE_B_TOTAL_SUBTITLE_MAX_CHARS
  });
  const coreTimestamp = routed.topHitTimestamp ?? bm25Result.hits[0]?.chunk.fromSeconds ?? packed.windows[0]?.from;

  return {
    mode: "hybrid-single-hop",
    staticDirectoryMarkdown,
    hybridRetrievalMarkdown: buildDynamicHybridMarkdown({
      compressedSummaryMarkdown,
      windows: packed.windows,
      videoDuration,
      includeTimestamps: timestampsReliable
    }),
    windows: packed.windows,
    injectedChars: packed.injectedChars,
    degraded: false,
    ...(coreTimestamp !== undefined ? { coreTimestamp } : {}),
    ...(usedLocalFallbackDirectory ? { usedLocalFallbackDirectory: true } : {})
  };
}
