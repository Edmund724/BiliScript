import { buildMessages } from "./context.js";
import { filterVideoAnswer } from "./video-questions.js";
import { createBudgetedTurn, type ConversationSession } from "./budgeted-completion.js";
import { isRecord } from "../shared/record.js";
import type { SummaryAnchorLike } from "./compaction.js";
import {
  chatCompletion,
  EMPTY_STREAM_ERROR_MESSAGE,
  runWithEmptyBodyRecovery,
  THINKING_DOWNGRADE_EMPTY_BODY_NOTICE,
  validateProviderBasics,
  type ChatCompletionResult
} from "./completion.js";
import {
  runToolLoop,
  type FetchCommentImageFn,
  type FetchDanmakuSummaryFn,
  type FetchHotCommentsFn,
  type ReadTranscriptRangeFn,
  type RequestToolApprovalFn,
  type ToolDescriptor,
  type WebSearchRuntime,
  type ToolStatusPayload
} from "./tool-loop.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId } from "../shared/site.js";
import {
  resolveNativeVideoRun,
  type NativeVideoContextPayload
} from "./youtube-native-video.js";
import type { AiContext, AiProvider, CaptureCurrentVideoFrame, ImagePart, ResolvedAiProvider, StreamChatEvent, UserChatMessage } from "./types.js";
import type { TextAttachmentPart } from "../shared/text-attachments.js";
import type { ChatEventSink, ChatPortMessage, ChatTurnKind } from "./chat-protocol.js";
import type { ThinkingLevelInput } from "./thinking-levels.js";
import { TokenBatcher } from "./token-batcher.js";
import { DEFAULT_MAX_TOKENS, isOverflowError } from "./output-budget.js";
import { isAbortedMarkerError, readErrorMessage } from "../shared/error-helpers.js";
import type { HttpStreamPort } from "../ports/http-stream.js";

export const TRUNCATED_NOTICE = "回答被截断（达到模型输出上限）";
export { THINKING_DOWNGRADE_EMPTY_BODY_NOTICE };

export interface StreamChatInput extends ConversationSession {
  onRetry?: (error: unknown) => void;
  provider: AiProvider;
  context?: AiContext | null;
  nativeVideo?: NativeVideoContextPayload | null;
  agenticUnsupportedModels?: Set<string>;
  playbackCursorSeconds?: number;
  userPrompt?: string;
  turnKind?: ChatTurnKind;
  history?: unknown[];
  summaryAnchor?: SummaryAnchorLike | null;
  userImages?: ImagePart[];
  userAttachments?: TextAttachmentPart[];
  captureCurrentVideoFrame?: CaptureCurrentVideoFrame;
  initialFramesUsed?: number;
  port: ChatEventSink;
  signal?: AbortSignal | null;
  onActivity?: () => void;
  thinkingLevel?: ThinkingLevelInput;
  webSearch?: WebSearchRuntime;
  fetchHotComments?: FetchHotCommentsFn;
  fetchCommentImage?: FetchCommentImageFn;
  fetchDanmakuSummary?: FetchDanmakuSummaryFn;
  readTranscriptRange?: ReadTranscriptRangeFn;
  extraTools?: readonly ToolDescriptor<ToolStatusPayload>[];
  disclosedMcpTools?: Set<string>;
  requestApproval?: RequestToolApprovalFn;
  steering?: {
    delivered: readonly UserChatMessage[];
    take: () => Promise<UserChatMessage[]>;
  };
  sessionApprovedKeys?: Set<string>;
  maxToolHops?: number;
  onApprovalPause?: () => void;
  onApprovalResume?: () => void;
  http?: HttpStreamPort;
  chatCompletionFn?: typeof chatCompletion;
  runToolLoopFn?: typeof runToolLoop;
}

export async function streamChat({ provider, context, nativeVideo, agenticUnsupportedModels, playbackCursorSeconds, userPrompt, turnKind, history, summaryAnchor, userImages, userAttachments, captureCurrentVideoFrame, initialFramesUsed, fetchHotComments, fetchCommentImage, fetchDanmakuSummary, readTranscriptRange, extraTools, disclosedMcpTools, requestApproval, steering, sessionApprovedKeys, maxToolHops, onApprovalPause, onApprovalResume, port: output, signal, onRetry, onActivity, thinkingLevel, webSearch, http, chatCompletionFn = chatCompletion, runToolLoopFn = runToolLoop, ...session }: StreamChatInput): Promise<{ done: true } | undefined> {
  if (!output) return;
  const port = context?.suggestQuestions ? filterVideoAnswer(output) : output;

  let resolvedProvider: ResolvedAiProvider;
  try {
    resolvedProvider = validateProviderBasics(provider);
  } catch (error) {
    port.postMessage({ type: "error", error: readErrorMessage(error, String(error)) } satisfies ChatPortMessage);
    return;
  }

  const site = normalizeSiteId(context?.site ?? (context?.url ? detectSiteFromUrl(context.url) : undefined));
  const capabilities = getSiteCapabilities(site);
  const nativeVideoRun = resolveNativeVideoRun({
    purpose: "chat",
    site,
    provider: resolvedProvider,
    ...(nativeVideo !== undefined ? { nativeVideo } : {}),
    contextUrl: context?.url,
    durationSeconds: context?.videoDuration,
    ...(agenticUnsupportedModels !== undefined ? { agenticUnsupportedModels } : {})
  });
  if (nativeVideoRun.status === "rejected") {
    port.postMessage({ type: "error", error: nativeVideoRun.error } satisfies ChatPortMessage);
    return;
  }
  const activeNativeVideo = nativeVideoRun.status === "active" ? nativeVideoRun : null;

  const effectiveCaptureFrame =
    !activeNativeVideo && capabilities.supportsCurrentFrameCapture ? captureCurrentVideoFrame : undefined;
  const effectiveIncludeHistoricalFrameTool =
    !activeNativeVideo && capabilities.supportsHistoricalFrameCapture;
  const effectiveFetchHotComments = capabilities.supportsHotComments ? fetchHotComments : undefined;
  const effectiveFetchCommentImage = capabilities.supportsHotComments && site === "bilibili" ? fetchCommentImage : undefined;
  const effectiveFetchDanmakuSummary = capabilities.supportsDanmaku ? fetchDanmakuSummary : undefined;
  const effectiveReadTranscriptRange = !activeNativeVideo ? readTranscriptRange : undefined;
  const effectiveExtraTools = Array.isArray(extraTools) && extraTools.length > 0 ? extraTools : undefined;
  const extraToolNames = new Set(effectiveExtraTools?.map(tool => tool.name));

  const buildTurnMessages = (nativePayload: NativeVideoContextPayload | undefined, anchor: SummaryAnchorLike | null | undefined) => {
    return buildMessages({
      extraToolNames,
      ...(context !== undefined ? { context } : {}),
      ...(nativePayload ? { nativeVideo: nativePayload } : {}),
      ...(playbackCursorSeconds !== undefined ? { playbackCursorSeconds } : {}),
      ...(userPrompt !== undefined ? { userPrompt } : {}),
      ...(turnKind !== undefined ? { turnKind } : {}),
      ...(history !== undefined ? { history } : {}),
      ...(anchor ? { summaryAnchor: anchor } : {}),
      ...(userImages !== undefined ? { images: userImages } : {}),
      ...(userAttachments !== undefined ? { attachments: userAttachments } : {}),
      ...(context?.aiSystemPrompt !== undefined ? { systemPrompt: context.aiSystemPrompt } : {}),
      includeToolHistory: Boolean(webSearch || effectiveFetchHotComments || effectiveFetchCommentImage || effectiveFetchDanmakuSummary || effectiveReadTranscriptRange || effectiveExtraTools)
    });
  };

  const tokenBatcher = new TokenBatcher({
    onFlush: (tokens) => {
      const firstToken = tokens[0];
      if (tokens.length === 1 && firstToken !== undefined) {
        port.postMessage({ type: "token", data: firstToken } satisfies ChatPortMessage);
      } else {
        port.postMessage({ type: "token-batch", data: tokens } satisfies ChatPortMessage);
      }
    }
  });
  const flushTokens = () => tokenBatcher.flush();

  let lastFinishReason: string | null = null;
  let activeSummary = summaryAnchor;
  let shouldCheckHistory = () => false;
  let emittedNoText = true;
  let emittedAnyStreamEvent = false;
  const hasToolLoop = Boolean(
    webSearch || effectiveCaptureFrame || effectiveFetchHotComments || effectiveFetchCommentImage || effectiveFetchDanmakuSummary || effectiveReadTranscriptRange || effectiveExtraTools
  );
  let toolGeneration = 0;
  const emitStreamReset = () => {
    onActivity?.();
    flushTokens();
    toolGeneration += 1;
    emittedAnyStreamEvent = false;
    emittedNoText = true;
    port.postMessage({
      type: "stream-reset",
      ...(hasToolLoop || activeNativeVideo ? { generation: toolGeneration } : {})
    } satisfies ChatPortMessage);
  };

  try {
    const streamCallbacks = {
      onEvent: (event: StreamChatEvent) => {
        onActivity?.();
        if (event.type === "token") {
          emittedAnyStreamEvent = true;
          if (event.data.trim()) emittedNoText = false;
          tokenBatcher.push(event.data);
          return;
        }
        flushTokens();
        if (event.type === "tool-call") {
          return;
        }
        if (event.type === "video-navigation") {
          emittedAnyStreamEvent = true;
          port.postMessage({
            type: "tool-status",
            tool: "video_navigation",
            status: event.status === "running" ? "searching" : "done",
            query: event.detail || event.label,
            label: event.label,
            ...(event.detail !== undefined ? { detail: event.detail } : {}),
            phase: event.phase,
            ...(event.callId !== undefined ? { callId: event.callId } : {}),
            generation: toolGeneration
          } satisfies ChatPortMessage);
          return;
        }
        emittedAnyStreamEvent = true;
        port.postMessage(event);
      },
      onStreamReset: emitStreamReset,
      ...(onRetry ? { onParameterRetry: onRetry } : {}),
      onNotice: (text: string) => {
        onActivity?.();
        flushTokens();
        emittedAnyStreamEvent = true;
        port.postMessage({ type: "notice", data: text } satisfies ChatPortMessage);
      },
      onRetry: ({ attempt, maxRetries, kind, error }: { attempt: number; maxRetries: number; kind: string; error: Error }) => {
        onRetry?.(error);
        if (kind === "empty") {
          port.postMessage({
            type: "notice",
            code: "retry",
            data: `模型未返回内容，正在重试（${attempt}/${maxRetries}）...`
          } satisfies ChatPortMessage);
          return;
        }
        if (kind === "stream") {
          port.postMessage({
            type: "notice",
            code: "retry",
            data: `${error.message}，正在重试（${attempt}/${maxRetries}）...`
          } satisfies ChatPortMessage);
          return;
        }
        port.postMessage({
          type: "notice",
          code: "retry",
          data: kind === "http"
            ? `${error.message}，正在重试...`
            : `连接中断，正在重新连接（${attempt}/${maxRetries}）...`
        } satisfies ChatPortMessage);
      }
    };

    const runTurn = (
      nativePayload: NativeVideoContextPayload | undefined,
      options?: { maxTokens?: number; thinkingLevel?: ThinkingLevelInput }
    ): Promise<ChatCompletionResult> => {
      const turn = createBudgetedTurn({
        ...session, provider: resolvedProvider, history: Array.isArray(history) ? history.filter(isRecord) : [],
        summaryAnchor: activeSummary,
        onSummaryAnchor: async next => {
          activeSummary = next;
          await session.onSummaryAnchor?.(next);
        },
        complete: chatCompletionFn, build: anchor => buildTurnMessages(nativePayload, anchor),
        videoDuration: nativePayload ? nativePayload.durationSeconds ?? context?.videoDuration : undefined
      });
      const { initial: messages, complete } = turn;
      shouldCheckHistory = turn.shouldCheckHistory;
      const effectiveMediaResolution = nativePayload?.mediaResolution;
      const nativeRetries = activeNativeVideo ? { retries: 0 } : {};
      const maxTokens = options?.maxTokens;
      const effectiveThinkingLevel = options?.thinkingLevel !== undefined ? options.thinkingLevel : thinkingLevel;
      return hasToolLoop
        ? runToolLoopFn({
            requestProfile: {
              provider: resolvedProvider,
              stream: true,
              ...nativeRetries,
              ...(signal !== undefined ? { signal } : {}),
              ...(effectiveThinkingLevel !== undefined ? { thinkingLevel: effectiveThinkingLevel } : {}),
              ...(maxTokens !== undefined ? { maxTokens } : {}),
              ...(effectiveMediaResolution !== undefined ? { mediaResolution: effectiveMediaResolution } : {}),
              includeWebSearchTool: Boolean(webSearch),
              hasThirdPartyWebSearch: Boolean(webSearch && !webSearch.nativeOnly),
              ...(webSearch?.mcpOnly ? { mcpOnly: true } : {}),
              ...(webSearch?.fallbackNotice ? { thirdPartyFallbackNotice: webSearch.fallbackNotice } : {}),
              includeHistoricalFrameTool: effectiveIncludeHistoricalFrameTool,
              ...(http !== undefined ? { http } : {}),
              ...streamCallbacks
            },
            messages: steering ? [...messages, ...steering.delivered] : messages.slice(),
            ...(steering ? { takeSteers: steering.take } : {}),
            maxToolCalls: webSearch?.maxToolCalls ?? 1,
            ...(maxToolHops !== undefined ? { maxToolHops } : {}),
            executeSearch: webSearch?.executeSearch ?? (async () => {
              throw new Error("本轮未启用联网搜索");
            }),
            ...(effectiveCaptureFrame !== undefined ? { captureCurrentVideoFrame: effectiveCaptureFrame } : {}),
            ...(initialFramesUsed !== undefined ? { initialFramesUsed } : {}),
            ...(effectiveFetchHotComments !== undefined ? { fetchHotComments: effectiveFetchHotComments } : {}),
            ...(effectiveFetchCommentImage !== undefined ? { fetchCommentImage: effectiveFetchCommentImage } : {}),
            ...(Array.isArray(context?.hotComments) && context.hotComments.length > 0 ? { initialHotComments: context.hotComments } : {}),
            ...(effectiveFetchDanmakuSummary !== undefined ? { fetchDanmakuSummary: effectiveFetchDanmakuSummary } : {}),
            ...(effectiveReadTranscriptRange !== undefined ? { readTranscriptRange: effectiveReadTranscriptRange } : {}),
            ...(effectiveExtraTools !== undefined ? { extraTools: effectiveExtraTools } : {}),
            ...(disclosedMcpTools !== undefined ? { disclosedMcpTools } : {}),
            ...(requestApproval !== undefined
              ? {
                  requestApproval: (request, reqSignal) => {
                    flushTokens();
                    emittedAnyStreamEvent = true;
                    return requestApproval(request, reqSignal);
                  }
                }
              : {}),
            ...(sessionApprovedKeys !== undefined ? { sessionApprovedKeys } : {}),
            ...(onApprovalPause !== undefined ? { onApprovalPause } : {}),
            ...(onApprovalResume !== undefined ? { onApprovalResume } : {}),
            onNotice: streamCallbacks.onNotice,
            onToolStatus: (payload: ToolStatusPayload) => {
              onActivity?.();
              flushTokens();
              emittedAnyStreamEvent = true;
              port.postMessage({ type: "tool-status", ...payload, generation: toolGeneration } satisfies ChatPortMessage);
            },
            onToolTurn: (toolMessages) => {
              flushTokens();
              port.postMessage({ type: "tool-turn", messages: toolMessages, generation: toolGeneration } satisfies ChatPortMessage);
            },
            chatCompletionFn: complete
          })
        : complete({
            provider: resolvedProvider,
            messages,
            stream: true,
            ...nativeRetries,
            ...(signal !== undefined ? { signal } : {}),
            ...(effectiveThinkingLevel !== undefined ? { thinkingLevel: effectiveThinkingLevel } : {}),
            ...(maxTokens !== undefined ? { maxTokens } : {}),
            ...(effectiveMediaResolution !== undefined ? { mediaResolution: effectiveMediaResolution } : {}),
            ...(http !== undefined ? { http } : {}),
            ...streamCallbacks
          });
    };

    let currentNativePayload = activeNativeVideo?.payload;
    const runTurnWithAgenticFallback = async (
      options?: { maxTokens?: number; thinkingLevel?: ThinkingLevelInput }
    ): Promise<ChatCompletionResult> => {
      try {
        return await runTurn(currentNativePayload, options);
      } catch (err) {
        const fallbackPayload = activeNativeVideo?.fallbackToStaticOnError(err) ?? null;
        if (fallbackPayload) {
          onRetry?.(err);
          currentNativePayload = fallbackPayload;
          if (emittedAnyStreamEvent) {
            emitStreamReset();
            emittedNoText = true;
          }
          return await runTurn(currentNativePayload, options);
        }
        throw err;
      }
    };

    ({ finishReason: lastFinishReason } = await runWithEmptyBodyRecovery({
      provider: resolvedProvider,
      baseBudget: DEFAULT_MAX_TOKENS,
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
      stream: true,
      runAttempt: (options) => runTurnWithAgenticFallback(options),
      hasBody: () => !emittedNoText,
      onReset: () => {
        onRetry?.(undefined);
        emitStreamReset();
      },
      onNotice: streamCallbacks.onNotice
    }));
  } catch (e) {
    if (isOverflowError(e)) {
      throw e;
    }
    if (isAbortedMarkerError(e) || signal?.aborted) {
      flushTokens();
      port.postMessage({ type: "stopped", reason: "已停止生成" } satisfies ChatPortMessage);
      return;
    }
    flushTokens();
    port.postMessage({ type: "error", error: readErrorMessage(e, String(e)) } satisfies ChatPortMessage);
    return;
  }

  flushTokens();
  if (emittedNoText && lastFinishReason !== "length") {
    port.postMessage({ type: "error", error: EMPTY_STREAM_ERROR_MESSAGE } satisfies ChatPortMessage);
    return;
  }
  if (lastFinishReason === "length") {
    port.postMessage({ type: "notice", data: TRUNCATED_NOTICE, code: "truncated" } satisfies ChatPortMessage);
  }
  port.postMessage({ type: "done", ...(shouldCheckHistory() ? { checkHistory: true } : {}) } satisfies ChatPortMessage);
  return { done: true };
}
