import { buildMessages } from "./context.js";
import type { SummaryAnchorLike } from "./compaction.js";
import {
  canDowngradeThinkingForEmptyBody,
  chatCompletion,
  EMPTY_STREAM_ERROR_MESSAGE,
  THINKING_DOWNGRADE_EMPTY_BODY_NOTICE,
  validateProviderBasics,
  type ChatCompletionResult
} from "./completion.js";
import {
  runToolLoop,
  type FetchHotCommentsFn,
  type ReadTranscriptRangeFn,
  type RequestToolApprovalFn,
  type ToolDescriptor,
  type ToolLoopSearchOutcome,
  type ToolStatusPayload
} from "./tool-loop.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId } from "../shared/site.js";
import {
  resolveNativeVideoRun,
  type NativeVideoContextPayload
} from "./youtube-native-video.js";
import type { AiContext, AiProvider, CaptureCurrentVideoFrame, ImagePart, ResolvedAiProvider, StreamChatEvent } from "./types.js";
import type { TextAttachmentPart } from "../shared/text-attachments.js";
import type { ChatEventSink, ChatPortMessage } from "../chat/protocol.js";
import type { ThinkingLevelInput } from "./thinking-levels.js";
import { TokenBatcher } from "./token-batcher.js";
import { DEFAULT_MAX_TOKENS, isOverflowError, resolveEmptyBodyRecoveryStep } from "./output-budget.js";
import { isAbortedMarkerError, readErrorMessage } from "../shared/error-helpers.js";

export const TRUNCATED_NOTICE = "回答被截断（达到模型输出上限）";
export { THINKING_DOWNGRADE_EMPTY_BODY_NOTICE };

interface StreamChatInput {
  provider: AiProvider;
  context?: AiContext | null;
  nativeVideo?: NativeVideoContextPayload | null;
  agenticUnsupportedModels?: Set<string>;
  playbackCursorSeconds?: number;
  userPrompt?: string;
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
  webSearch?: {
    maxToolCalls: number;
    nativeOnly?: boolean;
    fallbackNotice?: string;
    executeSearch: (query: string) => Promise<ToolLoopSearchOutcome>;
  };
  fetchHotComments?: FetchHotCommentsFn;
  readTranscriptRange?: ReadTranscriptRangeFn;
  extraTools?: readonly ToolDescriptor<ToolStatusPayload>[];
  requestApproval?: RequestToolApprovalFn;
  sessionApprovedKeys?: Set<string>;
  maxToolHops?: number;
  onApprovalPause?: () => void;
  onApprovalResume?: () => void;
}

export async function streamChat({ provider, context, nativeVideo, agenticUnsupportedModels, playbackCursorSeconds, userPrompt, history, summaryAnchor, userImages, userAttachments, captureCurrentVideoFrame, initialFramesUsed, fetchHotComments, readTranscriptRange, extraTools, requestApproval, sessionApprovedKeys, maxToolHops, onApprovalPause, onApprovalResume, port, signal, onActivity, thinkingLevel, webSearch }: StreamChatInput): Promise<{ done: true } | undefined> {
  if (!port) return;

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
  const effectiveReadTranscriptRange = !activeNativeVideo ? readTranscriptRange : undefined;
  const effectiveExtraTools = Array.isArray(extraTools) && extraTools.length > 0 ? extraTools : undefined;

  const buildTurnMessages = (nativePayload: NativeVideoContextPayload | undefined) => {
    return buildMessages({
      ...(context !== undefined ? { context } : {}),
      ...(nativePayload ? { nativeVideo: nativePayload } : {}),
      ...(playbackCursorSeconds !== undefined ? { playbackCursorSeconds } : {}),
      ...(userPrompt !== undefined ? { userPrompt } : {}),
      ...(history !== undefined ? { history } : {}),
      ...(summaryAnchor !== undefined ? { summaryAnchor } : {}),
      ...(userImages !== undefined ? { images: userImages } : {}),
      ...(userAttachments !== undefined ? { attachments: userAttachments } : {}),
      ...(context?.aiSystemPrompt !== undefined ? { systemPrompt: context.aiSystemPrompt } : {}),
      includeToolHistory: Boolean(webSearch || effectiveFetchHotComments || effectiveReadTranscriptRange || effectiveExtraTools)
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
  let emittedNoText = true;
  let emittedAnyStreamEvent = false;
  const hasToolLoop = Boolean(
    webSearch || effectiveCaptureFrame || effectiveFetchHotComments || effectiveReadTranscriptRange || effectiveExtraTools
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
      onNotice: (text: string) => {
        onActivity?.();
        flushTokens();
        emittedAnyStreamEvent = true;
        port.postMessage({ type: "notice", data: text } satisfies ChatPortMessage);
      },
      onRetry: ({ attempt, maxRetries, kind, error }: { attempt: number; maxRetries: number; kind: string; error: Error }) => {
        if (kind === "empty") {
          port.postMessage({
            type: "notice",
            data: `模型未返回内容，正在重试（${attempt}/${maxRetries}）...`
          } satisfies ChatPortMessage);
          return;
        }
        if (kind === "stream") {
          port.postMessage({
            type: "notice",
            data: `${error.message}，正在重试（${attempt}/${maxRetries}）...`
          } satisfies ChatPortMessage);
          return;
        }
        port.postMessage({
          type: "notice",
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
      const messages = buildTurnMessages(nativePayload);
      const effectiveMediaResolution = nativePayload?.mediaResolution;
      const nativeRetries = activeNativeVideo ? { retries: 0 } : {};
      const maxTokens = options?.maxTokens;
      const effectiveThinkingLevel = options?.thinkingLevel !== undefined ? options.thinkingLevel : thinkingLevel;
      return hasToolLoop
        ? runToolLoop({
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
              ...(webSearch?.fallbackNotice ? { thirdPartyFallbackNotice: webSearch.fallbackNotice } : {}),
              includeHistoricalFrameTool: effectiveIncludeHistoricalFrameTool,
              ...streamCallbacks
            },
            messages: messages.slice(),
            maxToolCalls: webSearch?.maxToolCalls ?? 1,
            ...(maxToolHops !== undefined ? { maxToolHops } : {}),
            executeSearch: webSearch?.executeSearch ?? (async () => {
              throw new Error("本轮未启用联网搜索");
            }),
            ...(effectiveCaptureFrame !== undefined ? { captureCurrentVideoFrame: effectiveCaptureFrame } : {}),
            ...(initialFramesUsed !== undefined ? { initialFramesUsed } : {}),
            ...(effectiveFetchHotComments !== undefined ? { fetchHotComments: effectiveFetchHotComments } : {}),
            ...(effectiveReadTranscriptRange !== undefined ? { readTranscriptRange: effectiveReadTranscriptRange } : {}),
            ...(effectiveExtraTools !== undefined ? { extraTools: effectiveExtraTools } : {}),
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
              port.postMessage({ type: "tool-turn", messages: toolMessages, generation: toolGeneration } satisfies ChatPortMessage);
            }
          })
        : chatCompletion({
            provider: resolvedProvider,
            messages,
            stream: true,
            ...nativeRetries,
            ...(signal !== undefined ? { signal } : {}),
            ...(effectiveThinkingLevel !== undefined ? { thinkingLevel: effectiveThinkingLevel } : {}),
            ...(maxTokens !== undefined ? { maxTokens } : {}),
            ...(effectiveMediaResolution !== undefined ? { mediaResolution: effectiveMediaResolution } : {}),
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

    const extractFinishReason = (result: ChatCompletionResult): string | null =>
      typeof result === "object" && result !== null ? result.finishReason : null;

    let activeMaxTokens: number | undefined;
    let alreadyRaisedBudget = false;
    let alreadyDowngradedThinking = false;

    lastFinishReason = extractFinishReason(await runTurnWithAgenticFallback());
    for (;;) {
      const step = resolveEmptyBodyRecoveryStep({
        scope: resolvedProvider,
        baseBudget: DEFAULT_MAX_TOKENS,
        finishReason: lastFinishReason,
        hasBody: !emittedNoText,
        canDowngradeThinking: canDowngradeThinkingForEmptyBody({
          provider: resolvedProvider,
          ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
          stream: true
        }),
        alreadyRaisedBudget,
        alreadyDowngradedThinking
      });
      if (step.action === "raise-budget") {
        alreadyRaisedBudget = true;
        activeMaxTokens = step.nextMaxTokens;
        emitStreamReset();
        lastFinishReason = null;
        lastFinishReason = extractFinishReason(await runTurnWithAgenticFallback({ maxTokens: activeMaxTokens }));
        continue;
      }
      if (step.action === "downgrade-thinking") {
        alreadyDowngradedThinking = true;
        emitStreamReset();
        streamCallbacks.onNotice(THINKING_DOWNGRADE_EMPTY_BODY_NOTICE);
        lastFinishReason = null;
        lastFinishReason = extractFinishReason(
          await runTurnWithAgenticFallback({
            ...(activeMaxTokens !== undefined ? { maxTokens: activeMaxTokens } : {}),
            thinkingLevel: step.nextThinkingLevel
          })
        );
        continue;
      }
      break;
    }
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
  port.postMessage({ type: "done" } satisfies ChatPortMessage);
  return { done: true };
}
