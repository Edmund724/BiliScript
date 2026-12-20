import { OVERVIEW_QUESTIONS, normalizeVideoQuestions } from "./video-questions.js";
import { isRecord } from "../shared/record.js";
import {
  detectSiteFromUrl,
  getSiteCapabilities,
  normalizeSiteId,
  type SiteId
} from "../shared/site.js";
import { fromLegacyVideoStoragePair } from "../shared/video-ref.js";
import { buildSubtitleSourceKey } from "../subtitle/source-key.js";
import { normalizeSubtitleItems } from "../subtitle/signature.js";
import { makeAbortedError, isAbortedMarkerError } from "../shared/error-helpers.js";
import { runCostGuard } from "./cost-guard.js";
import {
  chatCompletion as _chatCompletion,
  runWithEmptyBodyRecovery
} from "./completion.js";
import { parseLooseJson } from "./json-repair.js";
import { buildProgressNotice } from "./map-reduce.js";
import {
  budgetScaleSuffix,
  formatAiArtifactCacheKey,
  segmentCacheKeyStringFields
} from "./segment-cache-key-fields.js";
import { estimateTokensFromChars } from "./usage-stats.js";
import {
  MAX_ANALYSIS_CHAPTERS,
  isIncompleteOverview,
  selectSourceQuote,
  validateAnalysis,
  type AnalysisChapter,
  type OverviewAnalysis
} from "./analysis-validate.js";
import {
  formatCommunityCommentsForPrompt,
  formatCommunityDanmakuForPrompt
} from "../shared/community-prompt.js";
import {
  buildLocalOutlineChapters,
  hasAnyOverviewAiSection,
  isFullOverviewAiSections,
  normalizeOverviewAiSections,
  overviewSectionsCacheSuffix,
  resolvePureVideoStorageIdentity,
  type OverviewAiSections
} from "../shared/overview-sections.js";
import {
  INLINE_QUOTE_INSTRUCTION,
  buildAnalysisPrompt,
  buildNativeVideoAnalysisPrompt,
  buildStateRelayFinalSummaryPrompt,
  buildStateRelayStepPrompt,
  estimateOutputTokens,
  getNativeVideoOverviewSystemPrompt,
  getOverviewSystemPrompt,
  getStateRelayFinalSummarySystemPrompt,
  getStateRelaySystemPrompt,
  type BuiltAnalysisPrompt
} from "./analysis-prompts.js";
import {
  buildYoutubeNativeVideoPart,
  estimateNativeVideoInputTokens,
  resolveNativeVideoRun,
  type NativeVideoMediaResolution
} from "./youtube-native-video.js";
import { resolveChapterPlan, flagMissingChapterSummaries, type ChapterPlan } from "./chapter-plan.js";
import { normalizeL0SubtitleLines } from "./l0-bm25.js";
import { isL1ChapterNode, isL1QuoteRef } from "./l1-index-schema.js";
import { buildL1VideoIndex } from "./l1-directory.js";
import {
  buildAnalysisFinalCacheKey,
  buildClipOverviewIdentity,
  isOverviewShape,
  type ClipOverviewIdentity
} from "./l1-chapter-index.js";
export { buildAnalysisFinalCacheKey };
import {
  advanceFallbackStateCard,
  decideOverviewRelaySplit,
  mergeRelayOutcomes,
  parseRelayFinalSummary,
  parseStateRelayOutput,
  type MergedRelayResult,
  type RawRelayStepData
} from "./state-relay.js";
import type { L0SubtitleLine, L1ChapterNode, L1QuoteRef, StateRelayCard } from "./long-video-hybrid-types.js";
import type { AiContext, ChatMessage, ChatMessagePart, OverviewReading, ProviderRequest, StreamChatEvent } from "./types.js";
import type { ThinkingLevelInput } from "./thinking-levels.js";
import type { HttpStreamPort } from "../ports/http-stream.js";
import type { L1VideoIndexCacheRecord } from "./long-video-hybrid-types.js";

export const ANALYSIS_SEGMENT_PREFIX = "biliscript_lvs_analysis_";

export interface OverviewArtifactTargetMeta {
  bvid?: string;
  cid?: string;
  site?: SiteId;
}

export interface OverviewArtifactCachePort {
  loadFinal(key: string): Promise<OverviewAnalysis | null>;
  saveFinal(key: string, analysis: OverviewAnalysis, meta?: OverviewArtifactTargetMeta): Promise<unknown>;
  loadL1(key: string): Promise<L1VideoIndexCacheRecord | null>;
  saveL1(key: string, record: L1VideoIndexCacheRecord): Promise<unknown>;
  loadSegment(key: string): Promise<OverviewAnalysis | null>;
  saveSegment(key: string, value: OverviewAnalysis, meta?: OverviewArtifactTargetMeta): Promise<unknown>;
}

const NOOP_OVERVIEW_ARTIFACT_CACHE: OverviewArtifactCachePort = {
  async loadFinal() {
    return null;
  },
  async saveFinal() {
    return { ok: true };
  },
  async loadL1() {
    return null;
  },
  async saveL1() {
    return { ok: true };
  },
  async loadSegment() {
    return null;
  },
  async saveSegment() {
    return { ok: true };
  }
};

interface RelaySegmentCacheEntry extends OverviewAnalysis {
  relayVersion: 1;
  nextStateCard: StateRelayCard;
  l1Chapters: L1ChapterNode[];
  l1Quotes: RawRelayStepData["quotes"];
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isAnalysisChapter(value: unknown): value is AnalysisChapter {
  if (!isRecord(value)) {
    return false;
  }
  return (
    isFiniteNumber(value.from) &&
    isFiniteNumber(value.to) &&
    typeof value.title === "string" &&
    typeof value.summary === "string" &&
    (value.missingSummary === undefined || typeof value.missingSummary === "boolean")
  );
}

function isAnalysisQuote(value: unknown): value is { from: number; content: string } {
  if (!isRecord(value)) {
    return false;
  }
  return isFiniteNumber(value.from) && typeof value.content === "string";
}

function isStateRelayCard(value: unknown): value is StateRelayCard {
  if (!isRecord(value)) {
    return false;
  }
  if (value.activeTopic !== undefined) {
    if (
      !isRecord(value.activeTopic) ||
      typeof value.activeTopic.title !== "string" ||
      !isFiniteNumber(value.activeTopic.from) ||
      (value.activeTopic.thesisDraft !== undefined && typeof value.activeTopic.thesisDraft !== "string")
    ) {
      return false;
    }
  }
  return (
    isFiniteNumber(value.windowIndex) &&
    isFiniteNumber(value.coveredUntilSeconds) &&
    isFiniteNumber(value.coveredUntilLineNumber) &&
    typeof value.rollingSummary === "string" &&
    isStringArray(value.confirmedEntities) &&
    isStringArray(value.openThreads) &&
    isStringArray(value.recentChapterTitles) &&
    isFiniteNumber(value.collectedQuoteCount)
  );
}

function isRelaySegmentCacheEntry(value: unknown): value is RelaySegmentCacheEntry {
  if (!isOverviewShape(value) || !isRecord(value)) {
    return false;
  }
  return (
    typeof value.summary === "string" &&
    Array.isArray(value.chapters) &&
    value.chapters.every(isAnalysisChapter) &&
    Array.isArray(value.quotes) &&
    value.quotes.every(isAnalysisQuote) &&
    value.relayVersion === 1 &&
    isStateRelayCard(value.nextStateCard) &&
    Array.isArray(value.l1Chapters) &&
    value.l1Chapters.every(isL1ChapterNode) &&
    Array.isArray(value.l1Quotes) &&
    value.l1Quotes.every(isL1QuoteRef)
  );
}

export interface BuildAnalysisSegmentCacheKeyInput {
  context: AiContext | undefined | null;
  segmentIndex: number | string | unknown;
  signature: unknown;
  budgetScale?: number | string | unknown;
}

export function buildAnalysisSegmentCacheKey({
  context,
  segmentIndex,
  signature,
  budgetScale = 1
}: BuildAnalysisSegmentCacheKeyInput): string {
  const fields = segmentCacheKeyStringFields(context);
  const resolved = resolvePureVideoStorageIdentity(fields.bvid, fields.cid, context?.site);
  const sourceKey = buildSubtitleSourceKey(fields.subtitleId, fields.subtitleUrl, fields.lang);
  return formatAiArtifactCacheKey(
    ANALYSIS_SEGMENT_PREFIX,
    resolved.bvid,
    resolved.cid,
    sourceKey,
    `${segmentIndex}${budgetScaleSuffix(budgetScale)}_${String(signature ?? "")}`
  );
}

type ChatCompletionFn = typeof _chatCompletion;

interface TokenProgressState {
  contentChars: number;
  reasoningChars: number;
}

export interface RunOverviewAnalysisArgs {
  provider: ProviderRequest;
  context: AiContext;
  signal?: AbortSignal | null;
  thinkingLevel?: ThinkingLevelInput;
  forceRefresh?: boolean;
  preserveComplete?: boolean;
  sections?: Partial<OverviewAiSections>;
}

export interface RunOverviewAnalysisDeps {
  chatCompletion?: ChatCompletionFn;
  askCostGuard?: (message: string) => Promise<unknown>;
  onProgress?: (notice: string) => void;
  onSummaryDelta?: SummaryDeltaHandler;
  http?: HttpStreamPort;
  cache?: OverviewArtifactCachePort;
}

const inflightOverviews = new Map<string, Promise<OverviewAnalysis>>();

function makeOverviewCancelledError(): Error & { cancelled: true } {
  return Object.assign(new Error("已取消"), { cancelled: true as const });
}

function makeEmptyAnalysisError(): Error {
  return new Error("模型没有产出有效的简介、章节或金句，请重试。");
}

type SummaryDeltaHandler = (text: string, reset?: boolean, detail?: {
  chapter?: AnalysisChapter;
  hasConclusion?: true;
}) => void;

type ReadingSections = Pick<OverviewAiSections, "summary" | "chapters">;

function buildSummaryReporter(onDelta: SummaryDeltaHandler, reset: boolean, reading: ReadingSections | undefined, maxSeconds: number) {
  let inChapters = false;
  let chapter = "";
  let count = 0;
  let conclusion = "";
  let showConclusion = false;
  let depth = 0;
  let quoted = false;
  let escape = "";
  let key = "";
  let phase: "key" | "colon" | "value" | "summary" | "boolean" | "skip" | "done" = "skip";

  return (chunk: string) => {
    if (phase === "done") return;
    let delta = "";
    const flush = (item?: AnalysisChapter) => {
      if (!delta && !item) return;
      if (item || showConclusion) {
        onDelta(delta, reset, { ...(item && { chapter: item }), ...(showConclusion && { hasConclusion: true }) });
      } else {
        onDelta(delta, reset);
      }
      delta = "";
      reset = showConclusion = false;
    };
    for (let ch of chunk) {
      if (chapter) chapter += ch;
      if (quoted) {
        if (escape) {
          escape += ch;
          if (escape[1] === "u" && escape.length < 6) continue;
          try {
            ch = JSON.parse('"' + escape + '"');
          } catch {
            phase = "done";
            break;
          }
          escape = "";
        } else if (ch === "\\") {
          escape = ch;
          continue;
        } else if (ch === '"') {
          quoted = false;
          if (phase === "summary" && !reading) {
            phase = "done";
            break;
          }
          phase = phase === "key" ? "colon" : "skip";
          continue;
        }
        if (phase === "summary") delta += ch;
        if (phase === "key" && key.length <= "hasConclusion".length) key += ch;
        continue;
      }

      if (!depth && ch !== "{") continue;
      if (/\s/.test(ch)) continue;
      if (phase === "boolean") {
        if (ch !== "," && ch !== "}") {
          if (conclusion.length < 5) conclusion += ch;
          continue;
        }
        showConclusion = conclusion === "true";
      }
      if (ch === '"') {
        quoted = true;
        if (phase === "value") phase = key === "summary" && reading?.summary !== false ? "summary" : "skip";
        key = "";
      } else if (ch === ":" && phase === "colon") {
        phase = reading?.summary && key === "hasConclusion" ? "boolean" : "value";
      } else {
        if (reading?.chapters && depth === 1 && phase === "value" && key === "chapters" && ch === "[") inChapters = true;
        if (inChapters && depth === 2 && ch === "]") inChapters = false;
        if (inChapters && depth === 2 && ch === "{" && count++ < MAX_ANALYSIS_CHAPTERS) chapter = "{";
        if (chapter && depth === 3 && ch === "}") {
          let raw: unknown;
          try {
            raw = JSON.parse(chapter);
          } catch {
            raw = null;
          }
          chapter = "";
          const item = validateAnalysis({ chapters: [raw] }, maxSeconds).chapters[0];
          if (item?.summary) flush(item);
        }
        if (ch === "{" || ch === "[") depth++;
        if (ch === "}" || ch === "]") depth--;
        phase = depth === 1 && (ch === "{" || ch === ",") ? "key" : "skip";
      }
    }
    flush();
  };
}

async function requestStreamedAnalysisText({
  provider,
  systemPrompt,
  built,
  userParts,
  mediaResolution,
  thinkingLevel,
  signal,
  retries,
  chatCompletionImpl,
  http,
  onTokenProgress,
  reading,
  onSummaryDelta,
  onNotice
}: {
  provider: ProviderRequest;
  systemPrompt: string;
  built: BuiltAnalysisPrompt;
  userParts?: ChatMessagePart[];
  mediaResolution?: NativeVideoMediaResolution;
  thinkingLevel?: ThinkingLevelInput;
  signal?: AbortSignal | null;
  retries?: number;
  chatCompletionImpl: ChatCompletionFn;
  http?: HttpStreamPort;
  onTokenProgress?: (state: TokenProgressState) => void;
  reading?: ReadingSections;
  onSummaryDelta?: SummaryDeltaHandler;
  onNotice?: (notice: string) => void;
}): Promise<string> {
  if (signal?.aborted) {
    throw makeAbortedError();
  }
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt },
    {
      role: "user",
      content: built.prompt,
      ...(userParts && userParts.length > 0 ? { parts: userParts } : {})
    }
  ];
  const baseMaxTokens = estimateOutputTokens(built.transcriptChars, { ratio: 0.5, floor: 2048 });
  let text = "";
  let reasoningChars = 0;
  let reportSummary = onSummaryDelta && buildSummaryReporter(onSummaryDelta, false, reading, built.timing.maxTimestampSeconds);
  const resetStream = () => {
    text = "";
    reasoningChars = 0;
    reportSummary = onSummaryDelta && buildSummaryReporter(onSummaryDelta, true, reading, built.timing.maxTimestampSeconds);
  };

  const onEvent = (event: StreamChatEvent): void => {
    if (event.type === "token") {
      text += event.data;
      reportSummary?.(event.data);
    } else if (event.type === "reasoning") {
      reasoningChars += event.data.length;
    } else {
      return;
    }
    onTokenProgress?.({ contentChars: text.length, reasoningChars });
  };

  const requestBase = {
    provider,
    messages,
    ...(mediaResolution !== undefined ? { mediaResolution } : {}),
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(retries !== undefined ? { retries } : {}),
    ...(onNotice !== undefined ? { onNotice } : {}),
    ...(http !== undefined ? { http } : {}),
    stream: true,
    onEvent,
    onStreamReset: resetStream
  };

  await runWithEmptyBodyRecovery({
    provider,
    baseBudget: baseMaxTokens,
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    stream: true,
    trigger: "empty-or-truncated",
    runAttempt: ({ maxTokens, thinkingLevel: attemptThinkingLevel }) =>
      chatCompletionImpl({
        ...requestBase,
        maxTokens: maxTokens ?? baseMaxTokens,
        ...(attemptThinkingLevel !== undefined ? { thinkingLevel: attemptThinkingLevel } : {})
      }),
    hasBody: () => Boolean(text.trim()),
    onReset: resetStream,
    ...(onNotice !== undefined ? { onNotice } : {})
  });
  if (!text.trim()) {
    throw new Error("模型没有返回正文（输出预算可能被思考过程占满），请重试。");
  }
  return text;
}

const OVERVIEW_TOKEN_PROGRESS_THROTTLE_MS = 1000;

function buildTokenProgressReporter(
  onProgress?: (notice: string) => void
): ((state: TokenProgressState) => void) | undefined {
  if (typeof onProgress !== "function") {
    return undefined;
  }
  let lastAt = 0;
  let lastNotice = "";
  return ({ contentChars, reasoningChars }) => {
    const notice = contentChars > 0 ? `正在生成概览…（已接收 ${contentChars} 字）` : reasoningChars > 0 ? "模型正在思考…" : "";
    if (!notice || notice === lastNotice) {
      return;
    }
    const now = Date.now();
    if (now - lastAt < OVERVIEW_TOKEN_PROGRESS_THROTTLE_MS) {
      return;
    }
    lastAt = now;
    lastNotice = notice;
    onProgress(notice);
  };
}

function resolveOverviewSite(ctx: AiContext): SiteId {
  if (ctx.site !== undefined) {
    return normalizeSiteId(ctx.site);
  }
  const ref = fromLegacyVideoStoragePair({ bvid: ctx.bvid, cid: ctx.cid });
  if (ref) {
    switch (ref.site) {
      case "bilibili":
        return "bilibili";
      case "youtube":
        return "youtube";
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  return ctx.url ? detectSiteFromUrl(ctx.url) : "bilibili";
}

function appendOverviewSectionsDirective(prompt: string, sections: OverviewAiSections): string {
  if (isFullOverviewAiSections(sections)) {
    return prompt;
  }
  const skipped: string[] = [];
  if (!sections.summary) {
    skipped.push('顶层 "summary" 留空字符串 ""，省略 hasConclusion');
  }
  if (!sections.chapters) {
    skipped.push('"chapters" 返回空数组 []');
  }
  if (!sections.quotes) {
    skipped.push('"keyQuotes" / "quotes" 返回空数组 []');
  }
  return `${prompt}\n\n⚠️ 本次生成范围约束 ⚠️\n用户仅需要部分概览模块，请严格遵守：${skipped.join("；")}，不要为上述省略模块消耗输出。`;
}

function selectOverviewSystemPrompt({
  reading,
  chapterPlan,
  site,
  sections,
  includeComments = false,
  includeDanmaku = false
}: {
  reading: OverviewReading;
  chapterPlan: ChapterPlan;
  site: SiteId;
  sections: OverviewAiSections;
  includeComments?: boolean;
  includeDanmaku?: boolean;
}): string {
  const base = getOverviewSystemPrompt({
    reading,
    site,
    hasGivenChapters: chapterPlan.hasGivenChapters,
    titlesOnly: chapterPlan.titlesOnly,
    includeComments,
    includeDanmaku
  });
  return appendOverviewSectionsDirective(base, sections);
}

function selectRelaySystemPrompt({
  reading,
  chapterPlan,
  site,
  sections
}: {
  reading: OverviewReading;
  chapterPlan: ChapterPlan;
  site: SiteId;
  sections: OverviewAiSections;
}): string {
  const base = getStateRelaySystemPrompt({
    reading,
    site,
    hasGivenChapters: chapterPlan.hasGivenChapters,
    titlesOnly: chapterPlan.titlesOnly
  });
  return appendOverviewSectionsDirective(base, sections);
}

function applyOverviewSections({
  analysis,
  sections,
  localChapters
}: {
  analysis: OverviewAnalysis;
  sections: OverviewAiSections;
  localChapters: AnalysisChapter[];
}): OverviewAnalysis {
  const summary = sections.summary ? String(analysis.summary || "") : "";
  const chapters = sections.chapters
    ? Array.isArray(analysis.chapters)
      ? analysis.chapters
      : []
    : localChapters;
  const quotes = sections.quotes ? (Array.isArray(analysis.quotes) ? analysis.quotes : []) : [];
  const next: OverviewAnalysis = {
    ...analysis,
    summary,
    chapters,
    quotes
  };
  if (!sections.summary) {
    next.summaryFailed = false;
    delete next.hasConclusion;
  }
  return next;
}

function hasRequestedOverviewContent(analysis: OverviewAnalysis, sections: OverviewAiSections): boolean {
  return (
    (sections.summary && Boolean(String(analysis.summary || "").trim())) ||
    (sections.chapters && analysis.chapters.length > 0) ||
    (sections.quotes && analysis.quotes.length > 0)
  );
}

function normalizeOverviewContext(context: AiContext | undefined | null): { ctx: AiContext; site: SiteId } {
  const rawCtx = context || {};
  const site = resolveOverviewSite(rawCtx);
  const caps = getSiteCapabilities(site);
  const ctx: AiContext = {
    ...rawCtx,
    site,
    ...(caps.supportsHotComments ? {} : { hotComments: [] }),
    ...(caps.supportsDanmaku
      ? {}
      : { danmakuDigest: null, danmakuStatus: "empty" })
  };
  return { ctx, site };
}

function overviewDuration(ctx: AiContext): number {
  return Number(ctx.videoDuration) > 0
    ? Number(ctx.videoDuration)
    : Number(ctx.nativeVideo?.durationSeconds) > 0
      ? Number(ctx.nativeVideo?.durationSeconds)
      : 0;
}

function overviewSource(ctx: AiContext, identity: ClipOverviewIdentity, duration: number) {
  let items: ReturnType<typeof normalizeSubtitleItems> | undefined;
  let plan: ChapterPlan | undefined;
  let localChapters: AnalysisChapter[] | undefined;
  return {
    ctx,
    identity,
    get normalizedItems() {
      return items ??= normalizeSubtitleItems(identity.body);
    },
    get chapterPlan() {
      return plan ??= resolveChapterPlan({
        chapterSource: identity.chapterSource,
        context: duration > 0 ? { ...ctx, videoDuration: duration } : ctx,
        body: this.normalizedItems
      });
    },
    get localChapters() {
      return localChapters ??= buildLocalOutlineChapters(
        identity.chapterSource, duration || ctx.videoDuration, this.normalizedItems
      );
    }
  };
}

export async function loadCachedOverviewAnalysis(
  context: AiContext,
  rawSections?: Partial<OverviewAiSections>,
  deps?: { cache?: OverviewArtifactCachePort }
): Promise<OverviewAnalysis | null> {
  const cache = deps?.cache ?? NOOP_OVERVIEW_ARTIFACT_CACHE;
  const sections = normalizeOverviewAiSections(rawSections);
  if (!hasAnyOverviewAiSection(sections)) {
    return null;
  }
  const { ctx } = normalizeOverviewContext(context);
  const identity = buildClipOverviewIdentity(ctx, sections);
  return readOverviewCache(overviewSource(ctx, identity, overviewDuration(ctx)), sections, cache, false);
}

async function readOverviewCache(
  source: ReturnType<typeof overviewSource>,
  sections: OverviewAiSections,
  cache: OverviewArtifactCachePort,
  requireNative: boolean
): Promise<OverviewAnalysis | null> {
  const { ctx, identity } = source;
  if (!identity.bvid || !identity.cid) return null;

  const tryValidateCached = async (cached: OverviewAnalysis | null, fromFullCache: boolean): Promise<OverviewAnalysis | null> => {
    if (!cached || (requireNative && cached.source !== "native-media")) return null;
    if (cached.source !== "native-media" && !source.normalizedItems.length) return null;
    const expectsChapterSummaries = sections.chapters && source.chapterPlan.hasGivenChapters && !source.chapterPlan.titlesOnly;
    const shaped = fromFullCache
      ? applyOverviewSections({ analysis: cached, sections, localChapters: source.localChapters })
      : cached;
    const allSummariesEmpty =
      expectsChapterSummaries &&
      shaped.chapters.length > 0 &&
      shaped.chapters.every((chapter) => !String(chapter?.summary ?? "").trim());
    if (allSummariesEmpty) {
      return null;
    }
    const result = expectsChapterSummaries ? flagMissingChapterSummaries(shaped) : shaped;
    if (
      canPersistL1IndexForOverview(sections, result.chapters) &&
      source.normalizedItems.length > 0 &&
      !(await cache.loadL1(identity.l1Key))
    ) {
      await persistL1IndexForOverview({
        identity,
        videoDuration: ctx.videoDuration,
        l0Lines: normalizeL0SubtitleLines(source.normalizedItems),
        analysis: result,
        sections,
        cache,
        fallbackGlobalSummary: String(ctx.title || "").trim()
      });
    }
    return result;
  };

  const direct = await tryValidateCached(await cache.loadFinal(identity.effectiveFinalKey), false);
  if (direct) {
    return direct;
  }
  if (ctx.readingOverview === true && isFullOverviewAiSections(sections)) {
    const previous = overviewSectionsCacheSuffix({ ...sections, quotes: false });
    return tryValidateCached(await cache.loadFinal(identity.finalKey + previous), false);
  }
  if (!isFullOverviewAiSections(sections)) {
    return tryValidateCached(await cache.loadFinal(identity.finalKey), true);
  }
  return null;
}

function canPersistL1IndexForOverview(
  sections: OverviewAiSections,
  chapters: ReadonlyArray<{ title?: unknown }> | null | undefined
): boolean {
  return (
    sections.chapters === true &&
    Array.isArray(chapters) &&
    chapters.some((chapter) => Boolean(chapter && String(chapter.title ?? "").trim()))
  );
}

async function persistL1IndexForOverview({
  identity,
  videoDuration,
  l0Lines,
  analysis,
  sections,
  cache,
  l1Chapters,
  l1Quotes,
  fallbackGlobalSummary
}: {
  identity: ClipOverviewIdentity;
  videoDuration: unknown;
  l0Lines: readonly L0SubtitleLine[];
  analysis: OverviewAnalysis;
  sections: OverviewAiSections;
  cache: OverviewArtifactCachePort;
  l1Chapters?: readonly L1ChapterNode[];
  l1Quotes?: readonly L1QuoteRef[];
  fallbackGlobalSummary?: string;
}): Promise<void> {
  if (!identity.bvid || !identity.cid || !sections.chapters) {
    return;
  }
  const effectiveChapters = sections.quotes
    ? (l1Chapters ?? analysis.chapters)
    : l1Chapters
      ? l1Chapters.map((chapter) => ({ ...chapter, quoteLineNumbers: [] }))
      : analysis.chapters;
  if (!canPersistL1IndexForOverview(sections, effectiveChapters)) {
    return;
  }
  const globalSummary =
    (sections.summary ? String(analysis.summary || "").trim() : "") ||
    String(fallbackGlobalSummary || "").trim();
  const effectiveQuotes = sections.quotes ? (l1Quotes ?? analysis.quotes) : [];
  const duration = Number(videoDuration);
  const record = buildL1VideoIndex({
    bvid: identity.bvid,
    cid: identity.cid,
    subtitleId: identity.subtitleId,
    subtitleUrl: identity.subtitleUrl,
    subtitleLang: identity.subtitleLang,
    subtitleSignature: identity.signature,
    ...(duration ? { videoDuration: duration } : {}),
    globalSummary,
    lines: l0Lines,
    chapters: effectiveChapters,
    quotes: effectiveQuotes
  });
  if (record.chapters.length === 0) {
    return;
  }
  await cache.saveL1(identity.l1Key, record);
}

export function runOverviewAnalysis(
  { provider, context, signal, thinkingLevel, forceRefresh = false, preserveComplete = false, sections: rawSections }: RunOverviewAnalysisArgs,
  deps: RunOverviewAnalysisDeps = {}
): Promise<OverviewAnalysis> {
  const { ctx, site } = normalizeOverviewContext(context);
  const sections = normalizeOverviewAiSections(rawSections);
  const identity = buildClipOverviewIdentity(ctx, sections);
  const { effectiveFinalKey } = identity;
  const cache = deps.cache ?? NOOP_OVERVIEW_ARTIFACT_CACHE;

  const inflight = forceRefresh ? undefined : inflightOverviews.get(effectiveFinalKey);
  if (inflight) {
    return inflight;
  }
  const runProvider = { ...provider, sessionId: effectiveFinalKey };
  const promise = executeOverviewRun({
    provider: runProvider,
    ctx,
    site,
    identity,
    sections,
    ...(signal !== undefined ? { signal } : {}),
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    forceRefresh,
    preserveComplete,
    chatCompletionImpl: deps.chatCompletion ?? _chatCompletion,
    ...(deps.http !== undefined ? { http: deps.http } : {}),
    cache,
    ...(deps.askCostGuard !== undefined ? { askCostGuard: deps.askCostGuard } : {}),
    ...(deps.onProgress !== undefined ? { onProgress: deps.onProgress } : {}),
    ...((sections.summary || (ctx.readingOverview && sections.chapters)) && deps.onSummaryDelta
      ? { onSummaryDelta: deps.onSummaryDelta }
      : {})
  });
  if (!forceRefresh) {
    inflightOverviews.set(effectiveFinalKey, promise);
    const cleanup = () => {
      if (inflightOverviews.get(effectiveFinalKey) === promise) {
        inflightOverviews.delete(effectiveFinalKey);
      }
    };
    void promise.then(cleanup, cleanup);
  }
  return promise;
}

interface ExecuteOverviewRunArgs {
  provider: ProviderRequest;
  ctx: AiContext;
  site: SiteId;
  identity: ClipOverviewIdentity;
  sections: OverviewAiSections;
  signal?: AbortSignal | null;
  thinkingLevel?: ThinkingLevelInput;
  forceRefresh: boolean;
  preserveComplete: boolean;
  chatCompletionImpl: ChatCompletionFn;
  http?: HttpStreamPort;
  cache: OverviewArtifactCachePort;
  askCostGuard?: (message: string) => Promise<unknown>;
  onProgress?: (notice: string) => void;
  onSummaryDelta?: SummaryDeltaHandler;
}

function readOverviewResponse(text: string, suggestQuestions: boolean) {
  try {
    const parsed = parseLooseJson(text);
    const questions = suggestQuestions && isRecord(parsed) ? normalizeVideoQuestions(parsed.questions) : [];
    return { text, parsed, questions };
  } catch {
    if (!suggestQuestions) return { text, questions: [] };
    const start = text.search(/,\s*"questions"\s*:/);
    return { text: start < 0 ? text : text.slice(0, start) + "}", questions: [] };
  }
}

async function executeOverviewRun({
  provider,
  ctx,
  site,
  identity,
  sections,
  signal,
  thinkingLevel,
  forceRefresh,
  preserveComplete,
  chatCompletionImpl,
  http,
  cache,
  askCostGuard,
  onProgress,
  onSummaryDelta
}: ExecuteOverviewRunArgs): Promise<OverviewAnalysis> {
  const { body, signature, sectionSuffix, effectiveFinalKey } = identity;
  const reading = ctx.readingOverview ?? false;
  const suggestQuestions = ctx.suggestQuestions === true;
  const questionInstruction = suggestQuestions ? OVERVIEW_QUESTIONS : "";
  const guardOverviewCost = async (estimatedCalls: number, estimatedTokens: number): Promise<void> => {
    if (typeof askCostGuard !== "function") {
      return;
    }
    await runCostGuard({
      estimatedCalls,
      estimatedTokens,
      taskLabel: "当前视频较长，生成「全片概览」",
      precheck: () => {
        if (signal?.aborted) {
          throw makeAbortedError();
        }
      },
      ask: askCostGuard,
      onDecline: () => {
        throw makeOverviewCancelledError();
      }
    });
  };
  const effectiveDuration = overviewDuration(ctx);
  const nativeVideoRun = resolveNativeVideoRun({
    purpose: "overview",
    site,
    provider,
    ...(ctx.nativeVideo !== undefined ? { nativeVideo: ctx.nativeVideo } : {}),
    contextUrl: ctx.url,
    durationSeconds: effectiveDuration
  });
  if (nativeVideoRun.status === "rejected") {
    throw new Error(nativeVideoRun.error);
  }

  const native = nativeVideoRun.status === "active";
  const resolvedDuration = native ? nativeVideoRun.payload.durationSeconds ?? effectiveDuration : Number(ctx.videoDuration) || 0;
  const source = overviewSource(ctx, identity, resolvedDuration);
  const hasAi = hasAnyOverviewAiSection(sections);
  const cached = hasAi && !forceRefresh ? await readOverviewCache(source, sections, cache, native) : null;
  if (!native && !source.normalizedItems.length) throw new Error("没有可用的字幕");
  if (cached) return cached;

  const { localChapters } = source;
  if (!hasAi) {
    return {
      summary: "",
      chapters: localChapters,
      quotes: [],
      ...(native ? { source: "native-media" } : {})
    };
  }
  const { normalizedItems, chapterPlan } = source;
  const l0Lines = normalizeL0SubtitleLines(normalizedItems);
  const showChapterText = sections.chapters && !chapterPlan.titlesOnly;
  const allowInline = reading === "extension" && showChapterText && sections.quotes && l0Lines.length > 0;
  const inlineInstruction = allowInline ? "\n\n" + INLINE_QUOTE_INSTRUCTION : "";
  const caps = getSiteCapabilities(site);
  const communityContext =
    caps.supportsHotComments && Array.isArray(ctx.hotComments) && ctx.hotComments.length > 0
      ? formatCommunityCommentsForPrompt(ctx.hotComments, { site })
      : "";
  const danmakuContext = caps.supportsDanmaku ? formatCommunityDanmakuForPrompt(ctx.danmakuDigest) : "";
  const hasCommentsContext = Boolean(communityContext);
  const hasDanmakuContext = Boolean(danmakuContext);
  const hasCommunityContext = hasCommentsContext || hasDanmakuContext;

  async function saveOverview(analysis: OverviewAnalysis, merged?: MergedRelayResult): Promise<OverviewAnalysis> {
    if (reading === true) analysis.quotes = selectSourceQuote(analysis.quotes, l0Lines);
    if (reading === "extension" && showChapterText) analysis = flagMissingChapterSummaries(analysis);
    if (!hasRequestedOverviewContent(analysis, sections)) {
      throw makeEmptyAnalysisError();
    }
    if (preserveComplete && showChapterText && !analysis.chapters.length) {
      throw new Error("模型没有返回有效章节，已保留上次的完整概览。请重新生成。");
    }
    if (preserveComplete && isIncompleteOverview(analysis)) return analysis;
    await cache.saveFinal(effectiveFinalKey, analysis, {
      bvid: identity.bvid,
      cid: identity.cid,
      site: identity.site
    });
    if (native && !l0Lines.length) return analysis;
    await persistL1IndexForOverview({
      identity,
      videoDuration: native && effectiveDuration ? effectiveDuration : ctx.videoDuration,
      l0Lines,
      analysis,
      sections,
      cache,
      ...(merged ? { l1Chapters: merged.l1Chapters, l1Quotes: merged.l1Quotes } : {}),
      fallbackGlobalSummary: String(merged?.finalStateCard?.rollingSummary || "").trim() || String(ctx.title || "").trim()
    });
    return analysis;
  }

  async function runSingleOverview(
    built: BuiltAnalysisPrompt,
    baseSystemPrompt: string,
    startSeconds: number
  ): Promise<OverviewAnalysis> {
    const systemPrompt = baseSystemPrompt + inlineInstruction + questionInstruction;
    const mediaResolution = native ? nativeVideoRun.plan.mediaResolution : undefined;
    const mediaTokens = native ? estimateNativeVideoInputTokens(nativeVideoRun.plan, resolvedDuration) : 0;
    await guardOverviewCost(
      1,
      mediaTokens + estimateTokensFromChars(provider, built.prompt.length + systemPrompt.length)
    );
    const userParts = native
      ? [buildYoutubeNativeVideoPart(nativeVideoRun.payload.videoUrl, nativeVideoRun.plan.mode), { text: built.prompt }]
      : undefined;
    const tokenProgress = buildTokenProgressReporter(onProgress);
    const text = await requestStreamedAnalysisText({
      ...(reading ? { reading: { summary: sections.summary, chapters: showChapterText } } : {}),
      provider,
      systemPrompt,
      built,
      ...(userParts ? { userParts } : {}),
      ...(mediaResolution !== undefined ? { mediaResolution } : {}),
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
      ...(signal !== undefined ? { signal } : {}),
      retries: native ? 0 : 2,
      chatCompletionImpl,
      ...(http !== undefined ? { http } : {}),
      ...(tokenProgress !== undefined ? { onTokenProgress: tokenProgress } : {}),
      ...(onSummaryDelta ? { onSummaryDelta } : {}),
      ...(onProgress !== undefined ? { onNotice: onProgress } : {})
    });
    const response = readOverviewResponse(text, suggestQuestions);
    const parsed = response.parsed ?? parseLooseJson(response.text);
    const part = validateAnalysis(
      parsed,
      built.timing.maxTimestampSeconds,
      chapterPlan.hasGivenChapters ? 0 : startSeconds,
      allowInline ? l0Lines : undefined
    );
    if (reading && isRecord(parsed) && parsed.hasConclusion === true && part.summary) part.hasConclusion = true;
    if (response.questions.length) part.questions = response.questions;
    if (sections.chapters) part.chapters = chapterPlan.graft(part.chapters);
    if (native) part.source = "native-media";
    const analysis = applyOverviewSections({ analysis: part, sections, localChapters });
    analysis.summaryFailed = sections.summary ? !analysis.summary : false;
    return saveOverview(analysis);
  }

  if (native) {
    const built = buildNativeVideoAnalysisPrompt({
      ...chapterPlan.promptVars,
      videoDuration: resolvedDuration,
      ...(hasCommunityContext ? { communityContext } : {})
    });
    const systemPrompt = appendOverviewSectionsDirective(
      getNativeVideoOverviewSystemPrompt({
        reading: reading === "extension",
        hasGivenChapters: chapterPlan.hasGivenChapters,
        titlesOnly: chapterPlan.titlesOnly,
        includeComments: hasCommunityContext
      }),
      sections
    );
    return runSingleOverview(built, systemPrompt, 0);
  }

  const relayDecision = decideOverviewRelaySplit(l0Lines, {
    budgetChapters: chapterPlan.budgetChapters
  });

  if (!relayDecision.shouldRelay) {
    const startSeconds = Math.max(0, Math.floor(Number(normalizedItems[0]?.from) || 0));
    const built = buildAnalysisPrompt({
      ...chapterPlan.promptVars,
      site,
      items: body,
      contextItems: [],
      videoDuration: ctx.videoDuration,
      startSeconds,
      segmentIndex: 1,
      totalSegments: 1,
      ...(hasCommentsContext ? { communityContext } : {}),
      ...(hasDanmakuContext ? { danmakuContext } : {})
    });
    const systemPrompt = selectOverviewSystemPrompt({
      reading,
      chapterPlan,
      site,
      sections,
      includeComments: hasCommentsContext,
      includeDanmaku: hasDanmakuContext
    });
    return runSingleOverview(built, systemPrompt, startSeconds);
  }

  const windows = relayDecision.windows;
  await guardOverviewCost(
    windows.length + (sections.summary ? 1 : 0),
    estimateTokensFromChars(provider, relayDecision.totalChars)
  );

  const relaySystemPrompt = selectRelaySystemPrompt({ reading, chapterPlan, site, sections }) + inlineInstruction;
  function previewChapters(step: RawRelayStepData) {
    if (!reading || !showChapterText || !onSummaryDelta) return;
    for (const { from, to, title, coreThesis } of step.chapters) {
      if (coreThesis) onSummaryDelta("", false, { chapter: { from, to, title, summary: coreThesis } });
    }
  }
  const outlineSuffix = ctx.summarizeAllChapters && chapterPlan.kind === "outline" ? "_all_chapters" : "";
  const readingSuffix = reading === "extension" ? "_reading" : "";
  const totalWindows = windows.length;
  const stepOutcomes: Array<{ ok: true; data: RawRelayStepData } | { ok: false; from: number; to: number; error: unknown }> = [];
  let previousStateCard: StateRelayCard | null = null;

  for (let i = 0; i < totalWindows; i += 1) {
    const win = windows[i];
    if (!win) {
      continue;
    }
    if (signal?.aborted) {
      throw makeAbortedError();
    }
    const segKey = buildAnalysisSegmentCacheKey({
      context: ctx,
      segmentIndex: win.windowIndex + 1,
      signature: `${signature}${sectionSuffix}${outlineSuffix}${readingSuffix}`
    });
    try {
      const cachedSeg = await cache.loadSegment(segKey);
      if (isRelaySegmentCacheEntry(cachedSeg)) {
        const reused: RawRelayStepData = {
          nextStateCard: cachedSeg.nextStateCard,
          chapters: cachedSeg.l1Chapters,
          quotes: cachedSeg.l1Quotes,
          windowSummary: cachedSeg.summary
        };
        stepOutcomes.push({ ok: true, data: reused });
        previewChapters(reused);
        previousStateCard = reused.nextStateCard;
        onProgress?.(buildProgressNotice(i + 1, totalWindows));
        continue;
      }

      const built = buildStateRelayStepPrompt({
        site,
        title: ctx.title,
        ownerName: ctx.author,
        videoDescription: ctx.videoDescription,
        window: win,
        totalWindows,
        previousStateCard,
        chapterOutline: chapterPlan.givenChapters,
        titlesOnly: chapterPlan.titlesOnly
      });

      const rawText = await requestStreamedAnalysisText({
        provider,
        systemPrompt: relaySystemPrompt,
        built,
        ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
        ...(signal !== undefined ? { signal } : {}),
        chatCompletionImpl,
        ...(http !== undefined ? { http } : {}),
        ...(onProgress !== undefined ? { onNotice: onProgress } : {})
      });

      const stepData = parseStateRelayOutput(rawText, {
        readingOverview: Boolean(reading),
        allowInline,
        allLines: l0Lines,
        window: win,
        previousStateCard,
        hasGivenChapters: chapterPlan.hasGivenChapters,
        titlesOnly: chapterPlan.titlesOnly
      });

      const cachePayload: RelaySegmentCacheEntry = {
        relayVersion: 1,
        summary: stepData.windowSummary,
        chapters: stepData.chapters.map((ch) => ({
          from: ch.from,
          to: ch.to,
          title: ch.title,
          summary: ch.coreThesis
        })),
        quotes: stepData.quotes.map((q) => ({
          from: q.from,
          content: q.content
        })),
        nextStateCard: stepData.nextStateCard,
        l1Chapters: stepData.chapters,
        l1Quotes: stepData.quotes
      };
      await cache.saveSegment(segKey, cachePayload, {
        bvid: identity.bvid,
        cid: identity.cid,
        site: identity.site
      });

      stepOutcomes.push({ ok: true, data: stepData });
      previewChapters(stepData);
      previousStateCard = stepData.nextStateCard;
    } catch (error) {
      if (isAbortedMarkerError(error) || signal?.aborted) {
        throw error;
      }
      stepOutcomes.push({ ok: false, from: win.fromSeconds, to: win.toSeconds, error });
      previousStateCard = advanceFallbackStateCard(previousStateCard, win);
    }
    onProgress?.(buildProgressNotice(i + 1, totalWindows));
  }

  const successfulSteps = stepOutcomes
    .filter((item): item is { ok: true; data: RawRelayStepData } => item.ok)
    .map((item) => item.data);
  const failedRanges = stepOutcomes
    .filter((item): item is { ok: false; from: number; to: number; error: unknown } => !item.ok)
    .map((item) => ({ from: item.from, to: item.to }));

  if (successfulSteps.length === 0) {
    const firstError = stepOutcomes.find((item) => !item.ok)?.error;
    if (firstError instanceof Error) {
      throw firstError;
    }
    throw new Error(firstError ? String(firstError) : "概览生成失败。");
  }

  const lastL0Line = l0Lines[l0Lines.length - 1];
  const endSeconds = Math.max(
    Math.floor(Number(ctx.videoDuration) || 0),
    lastL0Line ? Math.max(0, Math.floor(lastL0Line.to)) : 0
  );
  const merged = mergeRelayOutcomes(successfulSteps, chapterPlan, l0Lines, endSeconds);

  const analysis: OverviewAnalysis = {
    summary: "",
    chapters: sections.chapters ? merged.chapters : localChapters,
    quotes: sections.quotes ? merged.quotes : [],
    ...(failedRanges.length > 0 ? { failedRanges } : {})
  };

  if (sections.summary) {
    onProgress?.("正在生成全片简介…");
    try {
      const summaryBuilt = buildStateRelayFinalSummaryPrompt({
        title: ctx.title,
        videoDuration: endSeconds,
        chapters: merged.l1Chapters,
        finalStateCard: merged.finalStateCard,
        ...(hasCommentsContext ? { communityContext } : {}),
        ...(hasDanmakuContext ? { danmakuContext } : {})
      });
      const summaryText = await requestStreamedAnalysisText({
        ...(reading ? { reading: { summary: true, chapters: false } } : {}),
        provider,
        systemPrompt: getStateRelayFinalSummarySystemPrompt(site, hasCommentsContext, hasDanmakuContext, Boolean(reading)) + questionInstruction,
        built: summaryBuilt,
        ...(onSummaryDelta ? {
          onSummaryDelta: (text, reset, detail) => {
            onSummaryDelta(text, reset, detail);
            if (!reset || reading !== "extension" || !showChapterText) return;
            for (const chapter of analysis.chapters) {
              if (chapter.summary) onSummaryDelta("", false, { chapter });
            }
          }
        } : {}),
        ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
        ...(signal !== undefined ? { signal } : {}),
        retries: 2,
        chatCompletionImpl,
        ...(http !== undefined ? { http } : {}),
        ...(onProgress !== undefined ? { onNotice: onProgress } : {})
      });
      const response = readOverviewResponse(summaryText, suggestQuestions);
      const parsedSummary = parseRelayFinalSummary(response.text);
      const parsedExtra = hasCommunityContext
        ? validateAnalysis(response.parsed ?? parseLooseJson(response.text), endSeconds, 0)
        : null;
      if (reading && parsedSummary && isRecord(response.parsed) && response.parsed.hasConclusion === true) {
        analysis.hasConclusion = true;
      }
      if (response.questions.length) analysis.questions = response.questions;
      if (parsedExtra?.communitySupplement?.length) {
        analysis.communitySupplement = parsedExtra.communitySupplement;
      }
      analysis.summary = parsedSummary || merged.finalStateCard?.rollingSummary || "";
      analysis.summaryFailed = reading === "extension" ? !parsedSummary : !analysis.summary;
    } catch (error) {
      if (isAbortedMarkerError(error) || signal?.aborted) {
        throw error;
      }
      analysis.summaryFailed = true;
    }
  } else {
    analysis.summaryFailed = false;
  }

  return saveOverview(analysis, merged);
}
