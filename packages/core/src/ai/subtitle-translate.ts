import type { HttpStreamPort } from "../ports/http-stream.js";
import type { ProviderStreamTransport } from "../settings/provider-http-shared.js";
import {
  LIVE_INTERPRET_TARGET_LANG_OPTIONS,
  type LiveInterpretTargetLang
} from "../settings/interpret-subtitle-preferences.js";
import {
  CHROME_TRANSLATOR_BUILTIN_PROVIDER,
  CHROME_TRANSLATOR_DEFAULT_MODEL,
  CHROME_TRANSLATOR_PROVIDER_ID,
  INDEX_TRANSLATE_BASE_URL,
  INDEX_TRANSLATE_BUILTIN_PROVIDER,
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_MODEL,
  INDEX_TRANSLATE_MODELS,
  INDEX_TRANSLATE_MODEL_OPTIONS,
  INDEX_TRANSLATE_PROVIDER_ID,
  createChromeTranslatorResolution,
  createIndexTranslateResolution,
  isChromeBuiltInTranslatorSupported,
  isChromeTranslatorProvider,
  isIndexTranslateModelId,
  isIndexTranslateProvider,
  isSiliconFlowTranslateProvider,
  normalizeIndexTranslateModel,
  resolveSubtitleTranslateProviderConfig,
  type IndexTranslateModelId,
  type IndexTranslateModelOption,
  type SubtitleTranslateProviderResolution
} from "./subtitle-translate-config.js";
import {
  createIndexTranslateRateLimiter,
  createThinkBlockStreamFilter,
  defaultIndexTranslateLimiter,
  getHttpStatusFromError,
  isAbortLikeError,
  isHttp429Error,
  isIndexTranslateRetryableError,
  runWithIndexTranslateRetry,
  stripThinkBlocks,
  type IndexTranslateRateLimiter,
  type IndexTranslateRetryOptions
} from "./index-translate.js";
import {
  createRuntimeSubtitleFallbackController,
  isFatalSubtitleTranslateConfigError,
  type RuntimeSubtitleFallbackController
} from "./subtitle-translate-fallback.js";
import type { SubtitleTrackOrigin } from "../shared/video-dto.js";
import type { AiProtocol } from "./protocol-vocab.js";
import type { ChatMessage, SubtitleBodyItem } from "./types.js";
import { chatCompletion, httpStreamPortToProviderTransport, type ChatCompletionInput } from "./completion.js";
import {
  toAtomicSubtitleEvents,
  type AtomicSubtitleEvent,
  type SubtitleSegmentationStrategy
} from "../subtitle/segmentation.js";
import { isNonSpeechSegment } from "../subtitle/text-classification.js";
import {
  createStreamingSubtitleParser,
  type CreateStreamingSubtitleParserOptions,
  type StreamingSubtitleCue
} from "../subtitle/streaming-parser.js";
import {
  BOUNDARY_HARD_PAUSE_MS,
  buildCueDedupeKey,
  finalizeAiCues,
  formatBoundaryEvents,
  formatCcSubtitleItems,
  mapBoundaryGroupsToCues,
  parseCcTranslationMap,
  resolveSubtitleTranslateProtocolMode,
  salvageTruncatedSubtitleJson,
  splitEventsIntoAiChunks,
  type BoundaryCue,
  type SubtitleProtocolRouteInput,
  type SubtitleTranslateProtocolMode
} from "../subtitle/boundary-protocol.js";

import {
  buildChunkSubtitleContext,
  buildSubtitleContextPromptBlock,
  extractPreviousBilingualLines,
  resolveL1ChapterTranslateContext,
  resolveSubtitlePromptContext,
  type ResolveRuntimeSubtitleContextInput,
  type SubtitleGlossaryEntry,
  type SubtitleGlossaryInput,
  type SubtitlePreviousLine,
  type SubtitleTimeItemHint,
  type SubtitleTranslatePromptContext
} from "./subtitle-context.js";
import type { L1VideoIndexCacheRecord } from "./long-video-hybrid-types.js";

export interface ChromeTranslatorDownloadProgress {
  status: "downloadable" | "downloading" | "available";
  loaded: number;
  total: number;
  progress: number;
  sourceLanguage: string;
  targetLanguage: string;
}

export interface ChromeTranslatorTranslateInput {
  items: readonly SubtitleBodyItem[];
  targetLang: string;
  sourceLang?: string;
  trackLan?: string;
  selectedSubtitleLang?: string;
  signal?: AbortSignal | null;
  fallbackToOriginal?: boolean;
  onCueReady?: (cue: StreamingSubtitleCue) => void;
  onDownloadProgress?: (progress: ChromeTranslatorDownloadProgress) => void;
}

export interface ChromeTranslatorTranslateResult {
  mode: "cc-json";
  items: SubtitleBodyItem[];
  translations: SubtitleBodyItem[];
}

export type ChromeTranslatorTranslateFn = (
  input: ChromeTranslatorTranslateInput
) => Promise<ChromeTranslatorTranslateResult>;

export type {
  IndexTranslateModelId,
  IndexTranslateModelOption,
  StreamingSubtitleCue,
  SubtitleGlossaryEntry,
  SubtitleGlossaryInput,
  SubtitlePreviousLine,
  SubtitleProtocolRouteInput,
  SubtitleTranslatePromptContext,
  SubtitleTranslateProtocolMode
};

export {
  CHROME_TRANSLATOR_BUILTIN_PROVIDER,
  CHROME_TRANSLATOR_DEFAULT_MODEL,
  CHROME_TRANSLATOR_PROVIDER_ID,
  INDEX_TRANSLATE_BASE_URL,
  INDEX_TRANSLATE_BUILTIN_PROVIDER,
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_MODEL,
  INDEX_TRANSLATE_MODELS,
  INDEX_TRANSLATE_MODEL_OPTIONS,
  INDEX_TRANSLATE_PROVIDER_ID,
  createChromeTranslatorResolution,
  createIndexTranslateRateLimiter,
  createIndexTranslateResolution,
  createRuntimeSubtitleFallbackController,
  createThinkBlockStreamFilter,
  isAbortLikeError,
  isChromeBuiltInTranslatorSupported,
  isChromeTranslatorProvider,
  isFatalSubtitleTranslateConfigError,
  isHttp429Error,
  isIndexTranslateModelId,
  isIndexTranslateProvider,
  isSiliconFlowTranslateProvider,
  normalizeIndexTranslateModel,
  resolveSubtitleTranslateProtocolMode,
  resolveSubtitleTranslateProviderConfig,
  stripThinkBlocks
};

export type { RuntimeSubtitleFallbackController };

export interface SubtitleTranslateRequestInput {
  provider: {
    id?: string;
    baseUrl: string;
    apiKey: string;
    model: string;
    presetId?: string;
    protocol?: AiProtocol;
  };
  messages: ChatMessage[];
  stream?: boolean;
  retries?: number;
  signal?: AbortSignal | null;
  maxTokens?: number | null;
  fetchImpl?: ProviderStreamTransport;
  http?: HttpStreamPort;
  onEvent?: ChatCompletionInput["onEvent"];
  onStreamReset?: ChatCompletionInput["onStreamReset"];
  thinkingLevel?: unknown;
}

export function buildSubtitleTranslateRequest(
  input: SubtitleTranslateRequestInput
): ChatCompletionInput {
  const isIndexTranslate = isIndexTranslateProvider(input.provider);
  const isSiliconFlowTranslate = isSiliconFlowTranslateProvider(input.provider);
  const rawBaseUrl = String(input.provider.baseUrl || "").trim();
  const rawModel = String(input.provider.model || "").trim();
  const rawPresetId = String(input.provider.presetId || "").trim();
  const effectiveFetchImpl =
    input.fetchImpl ?? (input.http ? httpStreamPortToProviderTransport(input.http) : undefined);

  return {
    provider: {
      baseUrl: rawBaseUrl || (isIndexTranslate ? INDEX_TRANSLATE_BASE_URL : ""),
      apiKey: String(input.provider.apiKey || "").trim(),
      model: isIndexTranslate ? normalizeIndexTranslateModel(rawModel) : rawModel,
      presetId: rawPresetId || (isIndexTranslate ? INDEX_TRANSLATE_PROVIDER_ID : "custom"),
      protocol: isIndexTranslate ? "openai" : (input.provider.protocol || "openai")
    },
    messages: input.messages,
    stream: input.stream ?? true,
    ...(input.retries !== undefined ? { retries: input.retries } : {}),
    signal: input.signal ?? null,
    maxTokens: input.maxTokens ?? null,
    ...(isIndexTranslate
      ? {
          temperature: 0,
          extraBody: { chat_template_kwargs: { enable_thinking: false } }
        }
      : {}),
    ...(effectiveFetchImpl !== undefined ? { fetchImpl: effectiveFetchImpl } : {}),
    ...(input.onEvent ? { onEvent: input.onEvent } : {}),
    ...(input.onStreamReset ? { onStreamReset: input.onStreamReset } : {}),
    ...(isSiliconFlowTranslate ? {} : { thinkingLevel: "off" })
  };
}

const PROMPT_LANG_NAME_OVERRIDES: Partial<Record<LiveInterpretTargetLang, string>> = {
  en: "英文"
};

export const TARGET_LANG_NAME_MAP: Record<string, string> = Object.fromEntries(
  LIVE_INTERPRET_TARGET_LANG_OPTIONS.map((option) => [
    option.value,
    PROMPT_LANG_NAME_OVERRIDES[option.value] ?? option.label
  ])
);

export function resolveTargetLangDisplayName(lang: string): string {
  const code = String(lang || "").trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TARGET_LANG_NAME_MAP, code)) {
    const exact = TARGET_LANG_NAME_MAP[code];
    if (exact !== undefined) {
      return exact;
    }
  }
  const primary = code.replace(/^(ai|asr)[-_]/, "").split(/[-_]/)[0] || "";
  if (Object.prototype.hasOwnProperty.call(TARGET_LANG_NAME_MAP, primary)) {
    const mapped = TARGET_LANG_NAME_MAP[primary];
    if (mapped !== undefined) {
      return mapped;
    }
  }
  return lang;
}

export interface BuildBoundaryTranslateMessagesOptions {
  omitTextField?: boolean;
}

export function buildBoundaryTranslateMessages(
  events: readonly AtomicSubtitleEvent[],
  targetLang: string,
  context?: SubtitleTranslatePromptContext,
  options: BuildBoundaryTranslateMessagesOptions = {}
): ChatMessage[] {
  const langName = resolveTargetLangDisplayName(targetLang);
  const contextBlock = buildSubtitleContextPromptBlock(context);
  const encodedEvents = formatBoundaryEvents(events);
  const omitTextField = options.omitTextField === true;

  const formatRule = omitTextField
    ? `1. 输出格式：仅输出严格合法的 JSON 对象，结构为 {"groups":[{"ids":["0","2"],"translation":"..."}]}；当某组仅含单个片段时写 {"ids":["3"],"translation":"..."}，含连续多个片段时写首尾端点 ["startId","endId"]。严禁输出 \`\`\`json 等 Markdown 围栏、前言或任何解释文字；translation 字段必须仅填写${langName}译文，禁止回显原文。`
    : `1. 输出格式：仅输出严格合法的 JSON 对象，结构为 {"groups":[{"ids":["0","2"],"text":"...","translation":"..."}]}；当某组仅含单个片段时写 {"ids":["3"],"text":"...","translation":"..."}，含连续多个片段时写首尾端点 ["startId","endId"]。严禁输出 \`\`\`json 等 Markdown 围栏、前言或任何解释文字。`;

  const systemContent =
    `你是一个专业的音视频字幕智能断句与翻译专家。请将输入的细粒度字幕片段按自然语义合并断句，并翻译为${langName}。\n` +
    `输入格式为 JSON 数组，每项包含唯一递增字符串索引 "id"、片段文本 "text"，以及可选的与下一片段的静音停顿毫秒数 "pauseMs" 和硬切组标记 "breakAfter": true（表示当前片段已到达句末标点或后接显著静音停顿）。\n\n` +
    `严格遵守以下协议与断句规则：\n` +
    `${formatRule}\n` +
    `2. 硬性长度上限：空格分隔源语言（如英文等）每组原文 <= 15 词（有自然停顿时目标控制在 8–12 词）；中日韩等无空格分隔源语言每组原文 <= 30 字。每组译文控制在单屏 1–2 行，超长从句必须在逗号、连词或自然意群处拆分，严禁把多句吞并成超长段落。\n` +
    `3. 硬句界与停顿约束：凡带有 "breakAfter": true 的片段必须作为该组终点立即切组，严禁跨过 "breakAfter": true 吞并后续片段；严禁在同一个 group 中合并两个及以上完整句子（不得在同一 translation 内塞入多句）；请结合句末标点与 pauseMs 停顿强度判断自然句界，纯音效/音乐标记（如 [Music]、♪）单独成组。\n` +
    `4. 完整覆盖不变量：所有 groups 的 ids 必须从 "0" 开始单调递增、无遗漏、无重叠地精确覆盖全部输入片段一次。` +
    contextBlock;

  return [
    { role: "system", content: systemContent },
    { role: "user", content: JSON.stringify(encodedEvents) }
  ];
}

export function buildCcTranslateMessages(
  items: ReadonlyArray<{ content?: unknown }>,
  targetLang: string,
  context?: SubtitleTranslatePromptContext
): ChatMessage[] {
  const langName = resolveTargetLangDisplayName(targetLang);
  const contextBlock = buildSubtitleContextPromptBlock(context);
  const payload = formatCcSubtitleItems(items);

  const systemContent =
    `你是一个专业的音视频字幕翻译专家。用户将提供已精校的人工 CC 字幕 JSON 数组 [{"id":"0","text":"..."}]，请将其逐条翻译为${langName}。\n\n` +
    `严格遵守以下规则：\n` +
    `1. 仅输出严格合法的 JSON 数组，格式为 [{"id":"0","translation":"..."}]；严禁输出 \`\`\`json 等 Markdown 围栏、前言或任何解释文字。\n` +
    `2. 严格保持 id 与输入数组 1:1 对应，禁止合并、拆分、打乱顺序或遗漏任何 id。\n` +
    `3. 结合上下文保持口语自然流畅与术语统一。` +
    contextBlock;

  return [
    { role: "system", content: systemContent },
    { role: "user", content: JSON.stringify(payload) }
  ];
}

export function buildSubtitleTranslateMessages(
  items: SubtitleBodyItem[],
  targetLang: string,
  context?: SubtitleTranslatePromptContext
): ChatMessage[] {
  return buildCcTranslateMessages(items, targetLang, context);
}

export interface TranslateSubtitleItemsInput extends SubtitleTranslatePromptContext {
  items: SubtitleBodyItem[];
  events?: readonly AtomicSubtitleEvent[];
  targetLang: string;
  sourceLang?: string;
  mode?: "auto" | SubtitleTranslateProtocolMode;
  segmentationStrategy?: SubtitleSegmentationStrategy | string;
  selectedSubtitleId?: string;
  selectedSubtitleLang?: string;
  trackLan?: string;
  origin?: SubtitleTrackOrigin;
  kind?: string;
  source?: string;
  context?: SubtitleTranslatePromptContext;
  l1Index?: L1VideoIndexCacheRecord | null;
  chunkFromSec?: number;
  chunkToSec?: number;
  maxChunkChars?: number;
  maxChunkEvents?: number;
  providerResolution?: SubtitleTranslateProviderResolution;
  stream?: boolean;
  onCueReady?: (cue: StreamingSubtitleCue) => void;
  onDownloadProgress?: (progress: ChromeTranslatorDownloadProgress) => void;
  signal?: AbortSignal | null;
  fallbackToOriginal?: boolean;
  chatCompletionFn?: typeof chatCompletion;
  fetchImpl?: ProviderStreamTransport;
  http?: HttpStreamPort;
  resolveProvider?: () => Promise<SubtitleTranslateProviderResolution>;
  translateWithChromeTranslator?: ChromeTranslatorTranslateFn;
  readCachedL1VideoIndex?: () => Promise<L1VideoIndexCacheRecord | null>;
  resolveRuntimeSubtitleContext?: (
    input: ResolveRuntimeSubtitleContextInput
  ) => Promise<SubtitleTranslatePromptContext | undefined>;
  indexTranslateOptions?: Omit<IndexTranslateRetryOptions, "signal" | "onRetry"> & {
    limiter?: IndexTranslateRateLimiter;
  };
}

export interface TranslateSubtitleTrackResult {
  mode: SubtitleTranslateProtocolMode;
  items: SubtitleBodyItem[];
  translations: SubtitleBodyItem[];
}

const DEFAULT_MAX_CHUNK_CHARS = 1000;
export const INDEX_TRANSLATE_BOUNDARY_MAX_CHUNK_CHARS = 360;
export const INDEX_TRANSLATE_BOUNDARY_MAX_CHUNK_EVENTS = 16;

function splitCcItemsIntoBatches(
  items: readonly SubtitleBodyItem[],
  maxChunkChars = DEFAULT_MAX_CHUNK_CHARS
): SubtitleBodyItem[][] {
  if (items.length === 0) {
    return [];
  }
  const hardLimit = Math.max(1, Math.floor(Number(maxChunkChars) || DEFAULT_MAX_CHUNK_CHARS));
  const batches: SubtitleBodyItem[][] = [];
  let current: SubtitleBodyItem[] = [];
  let currentChars = 0;

  for (const item of items) {
    const len = String(item?.content ?? "").length;
    if (current.length > 0 && currentChars + len > hardLimit) {
      batches.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(item);
    currentChars += len;
  }

  if (current.length > 0) {
    batches.push(current);
  }
  return batches;
}

function throwIfAborted(signal?: AbortSignal | null): void {
  if (signal?.aborted) {
    if (signal.reason instanceof Error) {
      throw signal.reason;
    }
    const err = new Error("The operation was aborted.");
    err.name = "AbortError";
    throw err;
  }
}

async function invokeSingleTranslationAttempt(args: {
  providerConfig: SubtitleTranslateRequestInput["provider"];
  messages: ChatMessage[];
  stream: boolean;
  retries?: number;
  signal?: AbortSignal | null;
  fetchImpl?: ProviderStreamTransport;
  chatCompletionFn: typeof chatCompletion;
  onDelta?: (delta: string) => void;
  onStreamReset?: () => void;
}): Promise<string> {
  const {
    providerConfig,
    messages,
    stream,
    retries,
    signal,
    fetchImpl,
    chatCompletionFn,
    onDelta,
    onStreamReset
  } = args;

  if (!stream) {
    const request = buildSubtitleTranslateRequest({
      provider: providerConfig,
      messages,
      stream: false,
      ...(retries !== undefined ? { retries } : {}),
      ...(signal !== undefined ? { signal } : {}),
      ...(fetchImpl !== undefined ? { fetchImpl } : {})
    });
    const rawResult = await chatCompletionFn(request);
    const cleaned = stripThinkBlocks(typeof rawResult === "string" ? rawResult : "");
    if (cleaned) {
      onDelta?.(cleaned);
    }
    return cleaned;
  }

  let streamedText = "";
  const thinkFilter = onDelta
    ? createThinkBlockStreamFilter((cleanChunk) => onDelta(cleanChunk))
    : null;
  const resetStream = (): void => {
    streamedText = "";
    thinkFilter?.reset();
    onStreamReset?.();
  };

  const streamRequest = buildSubtitleTranslateRequest({
    provider: providerConfig,
    messages,
    stream: true,
    retries: retries ?? 0,
    ...(signal !== undefined ? { signal } : {}),
    ...(fetchImpl !== undefined ? { fetchImpl } : {}),
    onEvent: (event) => {
      if (event.type === "token" && event.data) {
        streamedText += event.data;
        thinkFilter?.push(event.data);
      }
    },
    onStreamReset: resetStream
  });

  const rawResult = await chatCompletionFn(streamRequest);
  thinkFilter?.flush();
  if (typeof rawResult === "string") {
    const cleanedRaw = stripThinkBlocks(rawResult);
    if (!streamedText && cleanedRaw) {
      onDelta?.(cleanedRaw);
      return cleanedRaw;
    }
    return stripThinkBlocks(streamedText) || cleanedRaw;
  }
  return stripThinkBlocks(streamedText);
}

interface TranslationExecutionContext {
  resolved: SubtitleTranslateProviderResolution;
  stream?: boolean;
  signal?: AbortSignal | null;
  fetchImpl?: ProviderStreamTransport;
  chatCompletionFn: typeof chatCompletion;
  indexTranslateOptions?: TranslateSubtitleItemsInput["indexTranslateOptions"];
}

interface TranslationChannelAdapter {
  executeAttempt: <T>(attempt: () => Promise<T>) => Promise<T>;
  nonStreamRetries?: number;
  shouldSkipStreamFallback?: (err: unknown) => boolean;
}

async function runStreamWithFallback(
  args: {
    providerConfig: SubtitleTranslateRequestInput["provider"];
    messages: ChatMessage[];
    stream: boolean;
    signal?: AbortSignal | null;
    fetchImpl?: ProviderStreamTransport;
    chatCompletionFn: typeof chatCompletion;
    onDelta?: (delta: string) => void;
    onStreamReset?: () => void;
  },
  channel: TranslationChannelAdapter
): Promise<string> {
  const invoke = (useStream: boolean) =>
    channel.executeAttempt(() => {
      const attemptRetries = useStream ? 0 : channel.nonStreamRetries;
      return invokeSingleTranslationAttempt({
        providerConfig: args.providerConfig,
        messages: args.messages,
        stream: useStream,
        ...(attemptRetries !== undefined ? { retries: attemptRetries } : {}),
        ...(args.signal !== undefined ? { signal: args.signal } : {}),
        ...(args.fetchImpl !== undefined ? { fetchImpl: args.fetchImpl } : {}),
        chatCompletionFn: args.chatCompletionFn,
        ...(args.onDelta !== undefined ? { onDelta: args.onDelta } : {}),
        ...(useStream && args.onStreamReset ? { onStreamReset: args.onStreamReset } : {})
      });
    });

  if (!args.stream) {
    return invoke(false);
  }

  try {
    return await invoke(true);
  } catch (err) {
    if (isAbortLikeError(err, args.signal) || channel.shouldSkipStreamFallback?.(err)) {
      throw err;
    }

    args.onStreamReset?.();
    throwIfAborted(args.signal);
    return invoke(false);
  }
}

async function invokeTranslationLlm(
  exec: TranslationExecutionContext,
  args: {
    messages: ChatMessage[];
    onDelta?: (delta: string) => void;
    onStreamReset?: () => void;
  }
): Promise<string> {
  throwIfAborted(exec.signal);
  const providerConfig: SubtitleTranslateRequestInput["provider"] = {
    ...(exec.resolved.provider?.id !== undefined ? { id: exec.resolved.provider.id } : {}),
    baseUrl: exec.resolved.baseUrl,
    apiKey: exec.resolved.apiKey,
    model: exec.resolved.model,
    presetId: exec.resolved.presetId,
    ...(exec.resolved.protocol !== undefined ? { protocol: exec.resolved.protocol } : {})
  };

  let channel: TranslationChannelAdapter;
  if (isIndexTranslateProvider(providerConfig)) {
    const retryOpts: IndexTranslateRetryOptions = {
      ...(exec.indexTranslateOptions ?? {}),
      limiter: exec.indexTranslateOptions?.limiter ?? defaultIndexTranslateLimiter,
      ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
      onRetry: () => {
        args.onStreamReset?.();
      }
    };
    channel = {
      executeAttempt: (attempt) => runWithIndexTranslateRetry(attempt, retryOpts),
      nonStreamRetries: 0,
      shouldSkipStreamFallback: (err) =>
        isIndexTranslateRetryableError(err) || getHttpStatusFromError(err) === 412
    };
  } else {
    channel = {
      executeAttempt: (attempt) => attempt(),
      nonStreamRetries: 1
    };
  }

  return runStreamWithFallback(
    {
      providerConfig,
      messages: args.messages,
      stream: exec.stream ?? true,
      ...(exec.signal !== undefined ? { signal: exec.signal } : {}),
      ...(exec.fetchImpl !== undefined ? { fetchImpl: exec.fetchImpl } : {}),
      chatCompletionFn: exec.chatCompletionFn,
      ...(args.onDelta !== undefined ? { onDelta: args.onDelta } : {}),
      ...(args.onStreamReset !== undefined ? { onStreamReset: args.onStreamReset } : {})
    },
    channel
  );
}

function invokeWithOptionalStreamingParser(
  exec: TranslationExecutionContext,
  messages: ChatMessage[],
  parserOptions: CreateStreamingSubtitleParserOptions | null
): Promise<string> {
  const parser = parserOptions?.onCueReady
    ? createStreamingSubtitleParser(parserOptions)
    : null;
  return invokeTranslationLlm(exec, {
    messages,
    ...(parser ? { onDelta: (delta: string) => parser.feed(delta), onStreamReset: () => parser.resetStreamAttempt() } : {})
  });
}

function emitStreamingCueOnce(
  onCueReady: ((cue: StreamingSubtitleCue) => void) | undefined,
  emittedKeys: Set<string>,
  cue: StreamingSubtitleCue
): void {
  if (!onCueReady) {
    return;
  }
  const dedupeKey = buildCueDedupeKey(cue);
  if (emittedKeys.has(dedupeKey)) {
    return;
  }
  emittedKeys.add(dedupeKey);
  onCueReady(cue);
}

async function translateCcBatchWithRetry(args: {
  batch: readonly SubtitleBodyItem[];
  targetLang: string;
  context?: SubtitleTranslatePromptContext;
  previousLines?: readonly SubtitlePreviousLine[];
  exec: TranslationExecutionContext;
  fallbackToOriginal: boolean;
  allowMissingRetry: boolean;
  batchOffset?: number;
  emittedKeys?: Set<string>;
  onCueReady?: (cue: StreamingSubtitleCue) => void;
}): Promise<{ items: SubtitleBodyItem[]; translations: SubtitleBodyItem[] }> {
  const {
    batch,
    targetLang,
    context,
    previousLines,
    exec,
    fallbackToOriginal,
    allowMissingRetry,
    batchOffset = 0,
    emittedKeys = new Set<string>(),
    onCueReady
  } = args;

  const normalizedItems: SubtitleBodyItem[] = batch.map((item) => ({
    from: Number(item?.from) || 0,
    to: Number(item?.to) || 0,
    content: String(item?.content ?? "").trim()
  }));

  const batchText = normalizedItems.map((item) => item.content).join(" ");
  const effectivePreviousLines = previousLines ?? context?.previousLines;
  const chunkContext = buildChunkSubtitleContext({
    baseContext: context,
    chunkText: batchText,
    ...(effectivePreviousLines !== undefined ? { previousLines: effectivePreviousLines } : {})
  });
  const primaryMessages = buildCcTranslateMessages(normalizedItems, targetLang, chunkContext);
  const primaryRaw = await invokeWithOptionalStreamingParser(exec, primaryMessages, {
    items: normalizedItems,
    mode: "cc-json",
    indexOffset: batchOffset,
    emittedKeys,
    ...(onCueReady !== undefined ? { onCueReady } : {})
  });

  const translationMap = parseCcTranslationMap(primaryRaw, normalizedItems.length);

  if (allowMissingRetry) {
    const missingIndices: number[] = [];
    for (let i = 0; i < normalizedItems.length; i += 1) {
      const srcText = normalizedItems[i]?.content ?? "";
      if (srcText && !isNonSpeechSegment(srcText) && !translationMap.has(i)) {
        missingIndices.push(i);
      }
    }

    if (missingIndices.length > 0) {
      throwIfAborted(exec.signal);
      const missingItems = missingIndices.map((idx) => ({
        content: normalizedItems[idx]?.content ?? ""
      }));
      try {
        const missingText = missingItems.map((item) => item.content).join(" ");
        const retryContext = buildChunkSubtitleContext({
          baseContext: context,
          chunkText: missingText,
          ...(effectivePreviousLines !== undefined ? { previousLines: effectivePreviousLines } : {})
        });
        const retryMessages = buildCcTranslateMessages(missingItems, targetLang, retryContext);
        const retryRaw = await invokeTranslationLlm(exec, { messages: retryMessages });
        const retryMap = parseCcTranslationMap(retryRaw, missingIndices.length);
        for (const [retryIdx, translatedText] of retryMap.entries()) {
          const origIdx = missingIndices[retryIdx];
          const origItem = origIdx !== undefined ? normalizedItems[origIdx] : undefined;
          if (origIdx !== undefined && origItem !== undefined && translatedText) {
            translationMap.set(origIdx, translatedText);
            const globalIdx = origIdx + batchOffset;
            emitStreamingCueOnce(onCueReady, emittedKeys, {
              startIndex: globalIdx,
              endIndex: globalIdx,
              from: origItem.from,
              to: origItem.to,
              text: origItem.content,
              translation: translatedText
            });
          }
        }
      } catch (err) {
        if (exec.signal?.aborted) {
          throw err;
        }
      }
    }
  }

  const translations: SubtitleBodyItem[] = normalizedItems.map((item, idx) => {
    const translated = translationMap.get(idx);
    return {
      from: item.from,
      to: item.to,
      content:
        translated && translated.length > 0
          ? translated
          : fallbackToOriginal
            ? item.content
            : ""
    };
  });

  return { items: normalizedItems, translations };
}

async function translateBoundaryChunkWithRecovery(args: {
  chunkEvents: readonly AtomicSubtitleEvent[];
  targetLang: string;
  sourceLang?: string;
  context?: SubtitleTranslatePromptContext;
  previousLines?: readonly SubtitlePreviousLine[];
  exec: TranslationExecutionContext;
  fallbackToOriginal: boolean;
  eventOffset?: number;
  emittedKeys?: Set<string>;
  onCueReady?: (cue: StreamingSubtitleCue) => void;
}): Promise<{ items: SubtitleBodyItem[]; translations: SubtitleBodyItem[] }> {
  const {
    chunkEvents,
    targetLang,
    sourceLang,
    context,
    previousLines,
    exec,
    fallbackToOriginal,
    eventOffset = 0,
    emittedKeys = new Set<string>(),
    onCueReady
  } = args;

  const chunkText = chunkEvents.map((ev) => String(ev?.text ?? "")).join(" ");
  const effectivePreviousLines = previousLines ?? context?.previousLines;
  const chunkContext = buildChunkSubtitleContext({
    baseContext: context,
    chunkText,
    ...(effectivePreviousLines !== undefined ? { previousLines: effectivePreviousLines } : {})
  });
  const omitTextField = isIndexTranslateProvider(exec.resolved.provider);
  const primaryMessages = buildBoundaryTranslateMessages(chunkEvents, targetLang, chunkContext, {
    omitTextField
  });
  const primaryRaw = await invokeWithOptionalStreamingParser(exec, primaryMessages, {
    events: chunkEvents,
    ...(sourceLang !== undefined ? { sourceLang } : {}),
    mode: "boundary-v3",
    indexOffset: eventOffset,
    emittedKeys,
    ...(onCueReady !== undefined ? { onCueReady } : {})
  });

  const salvagedPrimary = salvageTruncatedSubtitleJson(primaryRaw);
  let cues: BoundaryCue[] = salvagedPrimary
    ? mapBoundaryGroupsToCues(salvagedPrimary, chunkEvents, sourceLang)
    : [];

  const lastCue = cues[cues.length - 1];
  const coveredEnd = lastCue ? lastCue.endIndex : -1;
  if (coveredEnd >= 0 && coveredEnd < chunkEvents.length - 1) {
    throwIfAborted(exec.signal);
    const offset = coveredEnd + 1;
    const tailEvents = chunkEvents.slice(offset);
    try {
      const tailText = tailEvents.map((ev) => String(ev?.text ?? "")).join(" ");
      const tailPrevLines = cues.length > 0
        ? cues
            .slice(-2)
            .filter((cue) => cue.text.trim().length > 0 && cue.translation.trim().length > 0)
            .map((cue) => ({ original: cue.text.trim(), translation: cue.translation.trim() }))
        : effectivePreviousLines;
      const tailContext = buildChunkSubtitleContext({
        baseContext: context,
        chunkText: tailText,
        ...(tailPrevLines !== undefined ? { previousLines: tailPrevLines } : {})
      });
      const retryMessages = buildBoundaryTranslateMessages(tailEvents, targetLang, tailContext, {
        omitTextField
      });
      const retryRaw = await invokeWithOptionalStreamingParser(exec, retryMessages, {
        events: tailEvents,
        ...(sourceLang !== undefined ? { sourceLang } : {}),
        mode: "boundary-v3",
        indexOffset: eventOffset + offset,
        emittedKeys,
        ...(onCueReady !== undefined ? { onCueReady } : {})
      });
      const salvagedRetry = salvageTruncatedSubtitleJson(retryRaw);
      if (salvagedRetry) {
        const tailCues = mapBoundaryGroupsToCues(salvagedRetry, tailEvents, sourceLang);
        const shiftedTailCues: BoundaryCue[] = tailCues.map((cue) => ({
          ...cue,
          startIndex: cue.startIndex + offset,
          endIndex: cue.endIndex + offset
        }));
        cues = [...cues, ...shiftedTailCues];
      }
    } catch (err) {
      if (exec.signal?.aborted) {
        throw err;
      }
    }
  }

  const finalized = await finalizeAiCues(cues, chunkEvents, {
    ...(sourceLang !== undefined ? { sourceLang } : {}),
    fallbackToOriginal,
    translateFallbackLines: async (texts: string[]) => {
      throwIfAborted(exec.signal);
      const pseudoItems: SubtitleBodyItem[] = texts.map((text, idx) => ({
        from: idx,
        to: idx + 1,
        content: text
      }));
      const res = await translateCcBatchWithRetry({
        batch: pseudoItems,
        targetLang,
        ...(context !== undefined ? { context } : {}),
        ...(effectivePreviousLines !== undefined ? { previousLines: effectivePreviousLines } : {}),
        exec,
        fallbackToOriginal: false,
        allowMissingRetry: false
      });
      return res.translations.map((t) => t.content);
    }
  });

  throwIfAborted(exec.signal);
  if (onCueReady) {
    for (const cue of finalized.cues) {
      emitStreamingCueOnce(onCueReady, emittedKeys, {
        startIndex: cue.startIndex + eventOffset,
        endIndex: cue.endIndex + eventOffset,
        ...(cue.subIndex !== undefined ? { subIndex: cue.subIndex } : {}),
        from: cue.from,
        to: cue.to,
        text: cue.text,
        translation: cue.translation
      });
    }
  }

  return {
    items: finalized.items.map((item) => ({ ...item })),
    translations: finalized.translations.map((item) => ({ ...item }))
  };
}

interface TrackContextSetup {
  baseContext: SubtitleTranslatePromptContext | undefined;
  l1Index: L1VideoIndexCacheRecord | null;
  chunkFromSec: number | undefined;
  chunkToSec: number | undefined;
  explicitChapterContext: unknown;
  explicitReferenceEntities: unknown;
}

async function resolveTrackContextSetup(
  input: TranslateSubtitleItemsInput
): Promise<TrackContextSetup> {
  const explicitChapterContext = input.chapterContext ?? input.context?.chapterContext;
  const explicitReferenceEntities = input.referenceEntities ?? input.context?.referenceEntities;
  const hasCompleteExplicitChapter =
    explicitChapterContext !== undefined && explicitReferenceEntities !== undefined;
  const l1Index =
    input.l1Index !== undefined
      ? input.l1Index
      : hasCompleteExplicitChapter
        ? null
        : input.readCachedL1VideoIndex
          ? await input.readCachedL1VideoIndex()
          : null;

  const { items: _ignoredItems, chunkFromSec: _ignoredFrom, chunkToSec: _ignoredTo, ...runtimeInput } = input;
  const resolveContext =
    input.resolveRuntimeSubtitleContext ??
    ((ctxInput: ResolveRuntimeSubtitleContextInput) => resolveSubtitlePromptContext(ctxInput));
  const baseContext = await resolveContext({
    ...runtimeInput,
    l1Index
  });

  return {
    baseContext,
    l1Index,
    chunkFromSec: input.chunkFromSec,
    chunkToSec: input.chunkToSec,
    explicitChapterContext,
    explicitReferenceEntities
  };
}

function resolveChunkPromptContext(
  setup: TrackContextSetup,
  chunkItems: ReadonlyArray<SubtitleTimeItemHint>
): SubtitleTranslatePromptContext | undefined {
  const {
    baseContext,
    l1Index,
    chunkFromSec,
    chunkToSec,
    explicitChapterContext,
    explicitReferenceEntities
  } = setup;

  if (
    !l1Index ||
    (explicitChapterContext !== undefined && explicitReferenceEntities !== undefined)
  ) {
    return baseContext;
  }
  const l1Chapter = resolveL1ChapterTranslateContext({
    l1Index,
    items: chunkItems,
    ...(chunkFromSec !== undefined ? { chunkFromSec } : {}),
    ...(chunkToSec !== undefined ? { chunkToSec } : {}),
    ...(baseContext?.glossary !== undefined ? { glossary: baseContext.glossary } : {})
  });
  if (
    !l1Chapter.chapterContext &&
    (!l1Chapter.referenceEntities || l1Chapter.referenceEntities.length === 0)
  ) {
    return baseContext;
  }
  return {
    ...(baseContext ?? {}),
    ...(explicitChapterContext === undefined && l1Chapter.chapterContext
      ? { chapterContext: l1Chapter.chapterContext }
      : {}),
    ...(explicitReferenceEntities === undefined && l1Chapter.referenceEntities?.length
      ? { referenceEntities: l1Chapter.referenceEntities }
      : {})
  };
}

interface RollingBatchExecutionState {
  context: SubtitleTranslatePromptContext | undefined;
  previousLines: readonly SubtitlePreviousLine[] | undefined;
  offset: number;
}

async function runRollingTranslationBatches<TBatch extends SubtitleTimeItemHint>(args: {
  mode: SubtitleTranslateProtocolMode;
  batches: ReadonlyArray<readonly TBatch[]>;
  signal?: AbortSignal | null;
  contextSetup: TrackContextSetup;
  runBatch: (
    batch: readonly TBatch[],
    state: RollingBatchExecutionState
  ) => Promise<{ items: SubtitleBodyItem[]; translations: SubtitleBodyItem[] }>;
}): Promise<TranslateSubtitleTrackResult> {
  const { mode, batches, signal, contextSetup, runBatch } = args;
  const outItems: SubtitleBodyItem[] = [];
  const outTranslations: SubtitleBodyItem[] = [];
  let offset = 0;
  let rollingPreviousLines = contextSetup.baseContext?.previousLines;

  for (const batch of batches) {
    throwIfAborted(signal);
    const context = resolveChunkPromptContext(contextSetup, batch);
    const batchResult = await runBatch(batch, {
      context,
      previousLines: rollingPreviousLines,
      offset
    });
    outItems.push(...batchResult.items);
    outTranslations.push(...batchResult.translations);
    const nextPrevious = extractPreviousBilingualLines({
      items: batchResult.items,
      translations: batchResult.translations,
      maxLines: 2
    });
    if (nextPrevious.length > 0) {
      rollingPreviousLines = nextPrevious;
    }
    offset += batch.length;
  }

  return {
    mode,
    items: outItems,
    translations: outTranslations
  };
}

export async function translateSubtitleTrack(
  input: TranslateSubtitleItemsInput
): Promise<TranslateSubtitleTrackResult> {
  const {
    items = [],
    events: explicitEvents,
    targetLang,
    sourceLang,
    mode = "auto",
    segmentationStrategy,
    selectedSubtitleId,
    selectedSubtitleLang,
    trackLan,
    origin,
    kind,
    source,
    maxChunkChars,
    maxChunkEvents,
    providerResolution,
    stream,
    onCueReady,
    onDownloadProgress,
    signal,
    fallbackToOriginal = false,
    chatCompletionFn = chatCompletion,
    fetchImpl,
    http,
    resolveProvider,
    translateWithChromeTranslator,
    indexTranslateOptions
  } = input;

  const hasExplicitEvents = Array.isArray(explicitEvents) && explicitEvents.length > 0;
  const hasItems = Array.isArray(items) && items.length > 0;

  const resolvedMode = resolveSubtitleTranslateProtocolMode({
    mode,
    ...(segmentationStrategy !== undefined ? { segmentationStrategy } : {}),
    ...(selectedSubtitleId !== undefined ? { selectedSubtitleId } : {}),
    ...(selectedSubtitleLang !== undefined ? { selectedSubtitleLang } : {}),
    ...(trackLan !== undefined ? { trackLan } : {}),
    ...(origin !== undefined ? { origin } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(source !== undefined ? { source } : {}),
    items,
    ...(explicitEvents !== undefined ? { events: explicitEvents } : {})
  });

  if (!hasExplicitEvents && !hasItems) {
    return { mode: resolvedMode, items: [], translations: [] };
  }

  const resolvedProvider = providerResolution || (resolveProvider ? await resolveProvider() : null);
  if (!resolvedProvider) {
    throw new Error("translateSubtitleTrack requires providerResolution or resolveProvider");
  }
  if (isChromeTranslatorProvider(resolvedProvider.provider)) {
    if (!translateWithChromeTranslator) {
      throw new Error("Chrome 内置翻译需要由宿主注入 translateWithChromeTranslator 实现");
    }
    const sourceItems: SubtitleBodyItem[] = hasItems
      ? items
      : (explicitEvents ?? []).map((ev) => ({
          from: (Number(ev.startMs) || 0) / 1000,
          to: (Number(ev.endMs) || 0) / 1000,
          content: String(ev.text ?? "")
        }));
    const chromeResult = await translateWithChromeTranslator({
      items: sourceItems,
      targetLang,
      ...(sourceLang !== undefined ? { sourceLang } : {}),
      ...(trackLan !== undefined ? { trackLan } : {}),
      ...(selectedSubtitleLang !== undefined ? { selectedSubtitleLang } : {}),
      ...(signal !== undefined ? { signal } : {}),
      fallbackToOriginal,
      ...(onCueReady !== undefined ? { onCueReady } : {}),
      ...(onDownloadProgress !== undefined ? { onDownloadProgress } : {})
    });
    return {
      mode: chromeResult.mode,
      items: chromeResult.items,
      translations: chromeResult.translations
    };
  }

  const atomicEvents =
    resolvedMode === "boundary-v3"
      ? hasExplicitEvents && explicitEvents
        ? explicitEvents
        : toAtomicSubtitleEvents(items)
      : null;

  if (atomicEvents && atomicEvents.length === 0) {
    return { mode: "boundary-v3", items: [], translations: [] };
  }

  const contextSetup = await resolveTrackContextSetup(input);
  const effectiveFetchImpl = fetchImpl ?? (http ? httpStreamPortToProviderTransport(http) : undefined);
  const exec: TranslationExecutionContext = {
    resolved: resolvedProvider,
    ...(stream !== undefined ? { stream } : {}),
    ...(signal !== undefined ? { signal } : {}),
    ...(effectiveFetchImpl !== undefined ? { fetchImpl: effectiveFetchImpl } : {}),
    chatCompletionFn,
    ...(indexTranslateOptions !== undefined ? { indexTranslateOptions } : {})
  };
  const emittedKeys = new Set<string>();
  const effectiveSourceLang = sourceLang ?? trackLan ?? selectedSubtitleLang;

  if (atomicEvents) {
    const isCompactBoundaryProvider = isIndexTranslateProvider(resolvedProvider.provider);
    const effectiveBoundaryMaxChars =
      maxChunkChars ??
      (isCompactBoundaryProvider ? INDEX_TRANSLATE_BOUNDARY_MAX_CHUNK_CHARS : DEFAULT_MAX_CHUNK_CHARS);
    const effectiveBoundaryMaxEvents =
      maxChunkEvents ??
      (isCompactBoundaryProvider ? INDEX_TRANSLATE_BOUNDARY_MAX_CHUNK_EVENTS : undefined);
    const chunks = splitEventsIntoAiChunks(atomicEvents, {
      maxChunkChars: effectiveBoundaryMaxChars,
      ...(effectiveBoundaryMaxEvents !== undefined
        ? { maxChunkEvents: effectiveBoundaryMaxEvents }
        : {}),
      ...(isCompactBoundaryProvider ? { softPauseMs: BOUNDARY_HARD_PAUSE_MS } : {})
    });
    return runRollingTranslationBatches({
      mode: "boundary-v3",
      batches: chunks,
      ...(signal !== undefined ? { signal } : {}),
      contextSetup,
      runBatch: (chunkEvents, batchState) =>
        translateBoundaryChunkWithRecovery({
          chunkEvents,
          targetLang,
          ...(effectiveSourceLang !== undefined ? { sourceLang: effectiveSourceLang } : {}),
          ...(batchState.context !== undefined ? { context: batchState.context } : {}),
          ...(batchState.previousLines !== undefined ? { previousLines: batchState.previousLines } : {}),
          exec,
          fallbackToOriginal,
          eventOffset: batchState.offset,
          emittedKeys,
          ...(onCueReady !== undefined ? { onCueReady } : {})
        })
    });
  }

  const batches = splitCcItemsIntoBatches(items, maxChunkChars ?? DEFAULT_MAX_CHUNK_CHARS);
  return runRollingTranslationBatches({
    mode: "cc-json",
    batches,
    ...(signal !== undefined ? { signal } : {}),
    contextSetup,
    runBatch: (batch, batchState) =>
      translateCcBatchWithRetry({
        batch,
        targetLang,
        ...(batchState.context !== undefined ? { context: batchState.context } : {}),
        ...(batchState.previousLines !== undefined ? { previousLines: batchState.previousLines } : {}),
        exec,
        fallbackToOriginal,
        allowMissingRetry: true,
        batchOffset: batchState.offset,
        emittedKeys,
        ...(onCueReady !== undefined ? { onCueReady } : {})
      })
  });
}
