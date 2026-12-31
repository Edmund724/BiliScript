import { makeAbortedError, isAbortedMarkerError, isAbortNamedError, readErrorMessage } from "../shared/error-helpers.js";
import { splitVideoAnswer, videoAnswerInstructions } from "./video-questions.js";
import { formatClock, shouldUseHoursForRange } from "../shared/clock-text.js";
import { isOverflowError } from "./output-budget.js";
import { resolveStaticEvidenceProvenance } from "../shared/provenance.js";
import {
  formatSegmentHeading,
  formatSegmentItem,
  UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT
} from "./subtitle-prompt.js";
import { buildBudgetPlan, FINAL_OUTPUT_CHARS, SEGMENT_SUMMARY_CHARS, SEGMENT_INPUT_CHARS, REDUCE_GROUP_INPUT_CHARS } from "./budgeter.js";
import { chatCompletion } from "./completion.js";
import { runCachedMap, type MapItemOutcome } from "./pool.js";
import { shouldReduce, reduceSummaries } from "./reduce.js";
import type { SegmentCacheOps } from "./segment-cache-key-fields.js";
import type {
  AiContext,
  BudgetPlan,
  BudgetPlanSegment,
  ProviderRequest,
  SubtitleBodyItem,
  UserChatMessage
} from "./types.js";
import type { ThinkingLevelInput } from "./thinking-levels.js";
import type { ChatEventSink, ChatPortMessage } from "./chat-protocol.js";
import type { HttpStreamPort } from "../ports/http-stream.js";

const NOOP_SEGMENT_CACHE: SegmentCacheOps = {
  async loadSummary() {
    return null;
  },
  async loadSummaries() {
    return [];
  },
  async loadStoredSummaries() {
    return [];
  },
  async saveSummary() {
    return { ok: true };
  }
};

const MAX_ITEM_CHARS = 4000;

const NOTE_EDITOR_SYSTEM_PROMPT =
  "你是视频笔记编辑。忠实理解语境与作者意图，允许结合上下文保守修正明显的口误、笔误和语音转写错误。" +
  "字幕是自动语音识别（ASR）生成的：同音错别字多，人名、品牌名与术语尤其易错——按视频标题与上下文推断本字后再写入笔记，但不要改写原意。";

const OVERFLOW_RETRY_BUDGET_SCALE = 0.5;
const OVERFLOW_RETRY_NOTICE = "模型上下文不足，已自动调低单段素材量并重试";
const OVERFLOW_STILL_MESSAGE = "该视频素材在调低分段量后仍超出模型上下文，请更换上下文窗口更大的模型后重试";

type ChatCompletionImpl = typeof chatCompletion;

function buildNoteEditorSystemPrompt(timestampsReliable: boolean): string {
  return timestampsReliable
    ? NOTE_EDITOR_SYSTEM_PROMPT
    : `${NOTE_EDITOR_SYSTEM_PROMPT}\n\n${UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT}`;
}

export function buildProgressNotice(index: number | unknown, total: number | unknown): string {
  const safeTotal = Math.max(1, Number(total) || 1);
  const safeIndex = Math.min(Math.max(1, Number(index) || 1), safeTotal);
  const percent = Math.round((safeIndex / safeTotal) * 100);
  return `正在整理第 ${safeIndex}/${safeTotal} 段（${percent}%）`;
}

function buildSegmentPrompt({
  title,
  index,
  total,
  items,
  timestampsReliable = true
}: {
  title: string;
  index: number;
  total: number;
  items: readonly SubtitleBodyItem[];
  timestampsReliable?: boolean;
}): string {
  const segmentLines = (Array.isArray(items) ? items : []).map((item) => {
    const text = formatSegmentItem(item, { includeTimestamps: timestampsReliable });
    return text.length > MAX_ITEM_CHARS ? text.slice(0, MAX_ITEM_CHARS) + "…" : text;
  });
  const preserveLine = timestampsReliable
    ? "保留重要事实、例子、论证关系和原有时间点；"
    : "保留重要事实、例子和论证关系；当前字幕缺少可靠时间轴，严禁估算或编造具体时间戳；";
  return `视频标题：${title}
这是第 ${index}/${total} 个连续片段。

请把这个片段忠实压缩到原文的约五分之一（重要内容多可适当放宽），供后续撰写完整笔记使用。
${preserveLine}
结合上下文理解表达意图，不做评价，不补充外部知识。

字幕：
${segmentLines.join("\n")}`;
}

export interface FailedSegmentRecord {
  segmentIndex: number;
  from: number;
  to: number;
  reason: string;
}

export function formatSegmentTimeRange(from: number, to: number): string {
  const safeFrom = Math.max(0, Number.isFinite(from) ? from : 0);
  const safeTo = Math.max(safeFrom, Number.isFinite(to) ? to : safeFrom);
  const hours = shouldUseHoursForRange(safeFrom, safeTo) ? "always" : "never";
  return `${formatClock(safeFrom, { hours })}-${formatClock(safeTo, { hours })}`;
}

export function formatMissingSegmentPlaceholder(
  from: number,
  to: number,
  options: { timestampsReliable?: boolean; segmentIndex?: number } = {}
): string {
  if (options.timestampsReliable === false) {
    const label =
      typeof options.segmentIndex === "number" && options.segmentIndex > 0
        ? `片段 ${options.segmentIndex} `
        : "";
    return `[${label}分段摘要未生成]`;
  }
  return `[${formatSegmentTimeRange(from, to)} 分段摘要未生成]`;
}

export function buildSkippedSegmentsNotice(
  failedSegments: readonly FailedSegmentRecord[],
  timestampsReliable = true
): string {
  if (!timestampsReliable) {
    const labels = failedSegments.map((item) => `片段 ${item.segmentIndex}`);
    return `部分分段摘要未生成，已跳过分段：${labels.join("、")}（重新生成时将自动复用已完成分段并仅补跑缺失片段）`;
  }
  const ranges = failedSegments.map((item) => formatSegmentTimeRange(item.from, item.to));
  return `部分分段摘要未生成，已跳过字幕时间区间：${ranges.join("、")}（重新生成时将自动复用已完成分段并仅补跑缺失区间）`;
}

function resolveSegmentBounds(segment: BudgetPlanSegment): { from: number; to: number } {
  const items = Array.isArray(segment.items) ? segment.items : [];
  const rawFrom = Number.isFinite(segment.from) ? segment.from : Number(items[0]?.from);
  const safeFrom = Number.isFinite(rawFrom) && rawFrom >= 0 ? rawFrom : 0;
  const lastItem = items[items.length - 1];
  const rawTo = Number.isFinite(segment.to)
    ? segment.to
    : Number(lastItem?.to ?? lastItem?.from);
  const safeTo = Number.isFinite(rawTo) && rawTo >= safeFrom ? rawTo : safeFrom;
  return { from: safeFrom, to: safeTo };
}

function isAbortLikeError(error: unknown): boolean {
  return isAbortedMarkerError(error) || isAbortNamedError(error);
}

function buildNotePrompt({
  title,
  material,
  hasMissingSegments = false,
  timestampsReliable = true
}: {
  title: string;
  material: string;
  hasMissingSegments?: boolean;
  timestampsReliable?: boolean;
}): string {
  const missingConstraint = hasMissingSegments
    ? timestampsReliable
      ? "\n注意：材料中标注为「[起止时间 分段摘要未生成]」的时间窗缺失原始分段摘要，严禁猜测或编造这些缺失时间窗的内容。"
      : "\n注意：材料中标注为「[片段 N 分段摘要未生成]」的部分缺失原始分段摘要，严禁猜测或编造这些缺失片段的内容。"
    : "";
  const timestampSentence = timestampsReliable
    ? "并在有帮助时加入关键时间点。"
    : "请按内容脉络与主题小节组织，不要输出估算或编造的具体时间戳。";
  const timestampSourceSentence = timestampsReliable
    ? "时间点只能取自材料。"
    : "当前缺少可靠时间轴，严禁编造或反推时间点。";
  return `写一份翔实、自然的 Markdown 视频笔记。完整复原内容脉络、具体例子、核心观点及其依据，
${timestampSentence}不要加入外部知识或评价。信息点要齐全，长视频不要过度压缩；
全文以一万二千字以内为宜，密度优先，不要为凑长度注水。

视频标题：${title}

以准确理解语境和作者立场为先。${timestampSourceSentence}可在上下文支持时直接修正明显的口误、
笔误或转写错误。结构按内容自然组织，不必凑固定模板。标题使用：# 视频笔记：《${title}》${missingConstraint}

材料：
${material}`;
}

function buildMaterial(summaries: unknown[]): string {
  const list = Array.isArray(summaries) ? summaries : [];
  return list
    .map((summary, i) => `${formatSegmentHeading(i)}\n${String(summary || "")}`)
    .join("\n\n");
}

export type MapReduceContext = Pick<
  AiContext,
  | "site"
  | "url"
  | "bvid"
  | "cid"
  | "title"
  | "subtitleSource"
  | "timestampsReliable"
  | "subtitleFetchState"
  | "subtitleOptions"
  | "subtitleLang"
  | "selectedSubtitleLang"
  | "selectedSubtitleId"
  | "selectedSubtitleUrl"
  | "subtitleBody"
  | "chapters"
  | "suggestQuestions"
  | "displayedOverview"
>;

interface SummarizeSegmentInput {
  provider: ProviderRequest;
  context: MapReduceContext;
  segment: BudgetPlanSegment;
  total: number;
  timestampsReliable: boolean;
  editorSystemPrompt: string;
  signal?: AbortSignal | null;
  thinkingLevel?: ThinkingLevelInput;
  chatCompletionImpl: ChatCompletionImpl;
  segmentCache: SegmentCacheOps;
  notifyCacheWriteError: () => void;
  budgetScale?: number | unknown;
}

async function summarizeSegment({
  provider,
  context,
  segment,
  total,
  timestampsReliable,
  editorSystemPrompt,
  signal,
  thinkingLevel,
  chatCompletionImpl,
  segmentCache,
  notifyCacheWriteError,
  budgetScale = 1
}: SummarizeSegmentInput): Promise<string> {
  if (signal?.aborted) {
    throw makeAbortedError();
  }

  const prompt = buildSegmentPrompt({
    title: String(context?.title || "未知"),
    index: segment.index,
    total,
    items: segment.items || [],
    timestampsReliable
  });
  const summary = await chatCompletionImpl({
    provider,
    messages: [
      { role: "system", content: editorSystemPrompt },
      { role: "user", content: prompt }
    ],
    ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
    ...(signal !== undefined ? { signal } : {})
  });

  const trimmed = String(summary || "").trim();
  if (!trimmed) {
    throw new Error("分段摘要返回空响应");
  }
  const clamped = trimmed.length > SEGMENT_SUMMARY_CHARS ? trimmed.slice(0, SEGMENT_SUMMARY_CHARS) : trimmed;
  const savedSummary = await segmentCache.saveSummary({ context, segmentIndex: segment.index, budgetScale, summary: clamped });
  if (savedSummary && savedSummary.ok === false && typeof notifyCacheWriteError === "function") {
    notifyCacheWriteError();
  }
  return clamped;
}

export interface OrchestrateMapReduceInput {
  provider: ProviderRequest;
  deliveredSteers?: readonly UserChatMessage[];
  context?: MapReduceContext | null;
  plan?: BudgetPlan | null;
  port?: ChatEventSink | null;
  signal?: AbortSignal | null;
  thinkingLevel?: ThinkingLevelInput;
  onProgress?: (notice: string) => void;
  chatCompletion?: ChatCompletionImpl;
  segmentCache?: SegmentCacheOps;
  http?: HttpStreamPort;
}

export interface MapReduceResult {
  draft: string;
  segmentSummaries: string[];
  aborted: boolean;
  failedSegments?: FailedSegmentRecord[];
}

export async function orchestrateMapReduce({
  provider,
  deliveredSteers,
  context,
  plan,
  port,
  signal,
  thinkingLevel,
  onProgress,
  chatCompletion: customChatCompletion,
  segmentCache = NOOP_SEGMENT_CACHE,
  http
}: OrchestrateMapReduceInput): Promise<MapReduceResult> {
  const post = (message: ChatPortMessage) => {
    if (port && typeof port.postMessage === "function") {
      port.postMessage(message);
    }
  };
  const emitNotice = (notice: string) => {
    if (typeof onProgress === "function") {
      onProgress(notice);
    } else {
      post({ type: "notice", data: notice });
    }
  };
  const baseChatCompletion = customChatCompletion ?? chatCompletion;
  const chatCompletionImpl: ChatCompletionImpl = (req) =>
    baseChatCompletion({
      ...(http ? { http } : {}),
      ...req,
      onNotice: req.onNotice ?? emitNotice
    });
  const ctx = context || {};
  const timestampsReliable = resolveStaticEvidenceProvenance(ctx).timestampsReliable;
  const editorSystemPrompt = buildNoteEditorSystemPrompt(timestampsReliable);

  const abortReturn = (segmentSummaries: string[] = []): MapReduceResult => {
    post({ type: "stopped", reason: "已停止生成" });
    return { draft: "", segmentSummaries, aborted: true };
  };

  let cacheWriteNoticeShown = false;
  const notifyCacheWriteError = () => {
    if (cacheWriteNoticeShown) {
      return;
    }
    cacheWriteNoticeShown = true;
    post({ type: "notice", data: "本地字幕缓存写入失败（已自动清理旧视频缓存仍失败），本次结果可能无法跨会话复用。" });
  };

  interface RunOnceInput {
    budgetScale: number;
    injectedPlan: BudgetPlan | null | undefined;
  }

  const runOnce = async ({ budgetScale, injectedPlan }: RunOnceInput): Promise<MapReduceResult> => {
    const resolvedPlan =
      injectedPlan ||
      buildBudgetPlan(
        {
          body: Array.isArray(ctx.subtitleBody) ? ctx.subtitleBody : [],
          chapters: Array.isArray(ctx.chapters) ? ctx.chapters : []
        },
        {
          segmentInputChars: Math.round(SEGMENT_INPUT_CHARS * budgetScale),
          reduceGroupInputChars: Math.round(REDUCE_GROUP_INPUT_CHARS * budgetScale)
        }
      );
    const segments = Array.isArray(resolvedPlan.segments) ? resolvedPlan.segments : [];
    const total = segments.length;

    const segmentSummaries: string[] = [];

    const emitProgress = (index: number) => {
      const notice = buildProgressNotice(index, total);
      emitNotice(notice);
    };

    let outcomes: Array<MapItemOutcome<{ segment: BudgetPlanSegment; summary: string }>>;
    try {
      outcomes = await runCachedMap({
        items: segments,
        allowPartialFailure: true,
        loadCached: async (segment) => {
          const cached = await segmentCache.loadSummary({ context: ctx, segmentIndex: segment.index, budgetScale });
          return cached != null && cached.trim().length > 0 ? { segment, summary: cached } : null;
        },
        run: async (segment, _index, poolSignal) => ({
          segment,
          summary: await summarizeSegment({
            provider,
            context: ctx,
            segment,
            total,
            timestampsReliable,
            editorSystemPrompt,
            signal: poolSignal,
            ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
            chatCompletionImpl,
            segmentCache,
            notifyCacheWriteError,
            budgetScale
          })
        }),
        ...(signal !== undefined ? { signal } : {}),
        onItemDone: (result, index) => {
          segmentSummaries[index] = result?.summary || "";
          emitProgress(result?.segment?.index ?? index + 1);
        }
      });
    } catch (e) {
      if (isAbortLikeError(e) || signal?.aborted) {
        return abortReturn(segmentSummaries);
      }
      throw e;
    }

    if (signal?.aborted) {
      return abortReturn(segmentSummaries);
    }

    const failedSegments: FailedSegmentRecord[] = [];
    let firstFailureError: unknown = null;
    const orderedSummaries: string[] = [];

    for (let i = 0; i < segments.length; i++) {
      const segment = segments[i];
      if (!segment) continue;
      const outcome = outcomes[i];
      if (outcome && outcome.ok) {
        const text = outcome.value?.summary || "";
        orderedSummaries.push(text);
        segmentSummaries[i] = text;
      } else {
        const error = outcome && !outcome.ok ? outcome.error : new Error("分段摘要未生成");
        if (firstFailureError === null) {
          firstFailureError = error;
        }
        const bounds = resolveSegmentBounds(segment);
        failedSegments.push({
          segmentIndex: segment.index,
          from: bounds.from,
          to: bounds.to,
          reason: readErrorMessage(error) || String(error || "分段摘要失败")
        });
        const placeholder = formatMissingSegmentPlaceholder(bounds.from, bounds.to, {
          timestampsReliable,
          segmentIndex: segment.index
        });
        orderedSummaries.push(placeholder);
        segmentSummaries[i] = placeholder;
      }
    }

    const succeededCount = total - failedSegments.length;
    if (failedSegments.length > 0 && (succeededCount < 1 || failedSegments.length * 3 > total)) {
      throw firstFailureError instanceof Error
        ? firstFailureError
        : new Error(String(firstFailureError || "分段摘要失败"));
    }

    if (failedSegments.length > 0) {
      emitNotice(buildSkippedSegmentsNotice(failedSegments, timestampsReliable));
    }

    let materialSummaries = orderedSummaries;
    if (shouldReduce(resolvedPlan) && materialSummaries.length > 1) {
      let merged;
      try {
        merged = await reduceSummaries({
          summaries: materialSummaries,
          title: String(ctx.title || "未知"),
          groupInputChars: resolvedPlan.reduceGroupInputChars,
          timestampsReliable,
          runPrompts: async ({ prompt, messages }) => {
            const text = await chatCompletionImpl({
              provider,
              messages: messages || [
                { role: "system", content: editorSystemPrompt },
                { role: "user", content: prompt || "" }
              ],
              ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
              ...(signal !== undefined ? { signal } : {})
            });
            return String(text || "");
          },
          ...(signal !== undefined ? { signal } : {}),
          onProgress: emitNotice
        });
      } catch (e) {
        if (isAbortLikeError(e) || signal?.aborted) {
          return abortReturn(segmentSummaries);
        }
        throw e;
      }
      materialSummaries = Array.isArray(merged?.merged) ? merged.merged : materialSummaries;
    }
    if (signal?.aborted) {
      return abortReturn(segmentSummaries);
    }

    const material = buildMaterial(materialSummaries);
    const notePrompt = buildNotePrompt({
      title: String(ctx.title || "未知"),
      material,
      hasMissingSegments: failedSegments.length > 0,
      timestampsReliable
    });

    let draft = "";
    try {
      draft = String(
        await chatCompletionImpl({
          provider,
          messages: [
            { role: "system", content: [editorSystemPrompt, ...videoAnswerInstructions(ctx)].join("\n\n") },
            { role: "user", content: [ctx.displayedOverview, notePrompt].filter(Boolean).join("\n\n") },
            ...(deliveredSteers ?? [])
          ],
          ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
          ...(signal !== undefined ? { signal } : {})
        }) || ""
      ).trim();
    } catch (e) {
      if (isAbortLikeError(e) || signal?.aborted) {
        return abortReturn(segmentSummaries);
      }
      throw e;
    }

    if (signal?.aborted) {
      return abortReturn(segmentSummaries);
    }

    const answer = ctx.suggestQuestions ? splitVideoAnswer(draft) : { content: draft, questions: [] };
    draft = answer.content.slice(0, FINAL_OUTPUT_CHARS);

    post({ type: "token", data: draft });
    post({ type: "done", ...(answer.questions.length ? { questions: answer.questions } : {}) });
    return {
      draft,
      segmentSummaries,
      aborted: false,
      ...(failedSegments.length > 0 ? { failedSegments } : {})
    };
  };

  try {
    return await runOnce({ budgetScale: 1, injectedPlan: plan });
  } catch (e) {
    if (isAbortLikeError(e) || signal?.aborted) {
      return abortReturn();
    }
    if (!isOverflowError(e)) {
      throw e;
    }
    post({ type: "notice", data: OVERFLOW_RETRY_NOTICE });
    try {
      return await runOnce({ budgetScale: OVERFLOW_RETRY_BUDGET_SCALE, injectedPlan: null });
    } catch (e2) {
      if (isAbortLikeError(e2) || signal?.aborted) {
        return abortReturn();
      }
      if (isOverflowError(e2)) {
        throw new Error(OVERFLOW_STILL_MESSAGE);
      }
      throw e2;
    }
  }
}
