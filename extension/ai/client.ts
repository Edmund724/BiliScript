import { buildMessages } from "./context.js";
import type { SummaryAnchorLike } from "./compaction.js";
import { chatCompletion, validateProviderBasics, type ChatCompletionResult } from "./completion.js";
import { runToolLoop, type FetchHotCommentsFn, type ToolStatusPayload, type ToolLoopSearchOutcome } from "./tool-loop.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId } from "../shared/site.js";
import {
  buildCanonicalYoutubeWatchUrl,
  getSessionAgenticUnsupportedModels,
  isAgenticMediaProcessingUnsupportedError,
  isOfficialGeminiNativeEndpoint,
  normalizeGeminiVideoModelKey,
  resolveNativeVideoProcessingPlan,
  YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION,
  type NativeVideoContextPayload,
  type NativeVideoProcessingPlan
} from "./youtube-native-video.js";
import type { AiContext, AiProvider, CaptureCurrentVideoFrame, ImagePart, StreamChatEvent } from "./types.js";
import type { ChatPort, ChatPortMessage } from "../chat/protocol.js";
import type { ThinkingLevelInput } from "./thinking-levels.js";
import { TokenBatcher } from "./token-batcher.js";
import { resolveEmptyTextRetryBudget } from "./output-budget.js";
import { isAbortedMarkerError } from "../shared/error-helpers.js";

export const TRUNCATED_NOTICE = "回答被截断（达到模型输出上限）";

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
  captureCurrentVideoFrame?: CaptureCurrentVideoFrame;
  initialFramesUsed?: number;
  port: ChatPort;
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
}

export async function streamChat({ provider, context, nativeVideo, agenticUnsupportedModels, playbackCursorSeconds, userPrompt, history, summaryAnchor, userImages, captureCurrentVideoFrame, initialFramesUsed, fetchHotComments, port, signal, onActivity, thinkingLevel, webSearch }: StreamChatInput): Promise<{ done: true } | undefined> {
  if (!port) return;

  try {
    validateProviderBasics(provider);
  } catch (error) {
    port.postMessage({ type: "error", error: (error as Error).message } satisfies ChatPortMessage);
    return;
  }

  const site = normalizeSiteId(context?.site ?? (context?.url ? detectSiteFromUrl(context.url) : undefined));
  const capabilities = getSiteCapabilities(site);
  if (nativeVideo?.enabled === true && (site !== "youtube" || !isOfficialGeminiNativeEndpoint(provider))) {
    port.postMessage({ type: "error", error: "原生看片仅支持官方 Gemini 接口" } satisfies ChatPortMessage);
    return;
  }
  const canonicalNativeVideoUrl =
    nativeVideo?.enabled === true
      ? buildCanonicalYoutubeWatchUrl(nativeVideo.videoUrl) ||
        buildCanonicalYoutubeWatchUrl(String(context?.url || ""))
      : "";
  const rawDuration = Number(nativeVideo?.durationSeconds ?? context?.videoDuration);
  const resolvedDurationSeconds = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : undefined;
  const unsupportedModels = agenticUnsupportedModels ?? getSessionAgenticUnsupportedModels();
  const effectiveNativeVideoBase =
    nativeVideo?.enabled === true &&
    canonicalNativeVideoUrl &&
    site === "youtube" &&
    isOfficialGeminiNativeEndpoint(provider)
      ? {
          videoUrl: canonicalNativeVideoUrl,
          ...(resolvedDurationSeconds !== undefined ? { durationSeconds: resolvedDurationSeconds } : {})
        }
      : null;

  let currentNativeVideoPlan: NativeVideoProcessingPlan | null = effectiveNativeVideoBase
    ? resolveNativeVideoProcessingPlan({
        purpose: "chat",
        ...(effectiveNativeVideoBase.durationSeconds !== undefined
          ? { durationSeconds: effectiveNativeVideoBase.durationSeconds }
          : {}),
        model: provider.model,
        agenticUnsupportedModels: unsupportedModels
      })
    : null;

  const effectiveCaptureFrame =
    !effectiveNativeVideoBase && capabilities.supportsCurrentFrameCapture ? captureCurrentVideoFrame : undefined;
  const effectiveIncludeHistoricalFrameTool =
    !effectiveNativeVideoBase && capabilities.supportsHistoricalFrameCapture;
  const effectiveFetchHotComments = capabilities.supportsHotComments ? fetchHotComments : undefined;

  const buildTurnMessages = (plan: NativeVideoProcessingPlan | null) => {
    const effectiveNativeVideo: NativeVideoContextPayload | undefined =
      effectiveNativeVideoBase && plan
        ? {
            enabled: true,
            videoUrl: effectiveNativeVideoBase.videoUrl,
            ...(effectiveNativeVideoBase.durationSeconds !== undefined
              ? { durationSeconds: effectiveNativeVideoBase.durationSeconds }
              : {}),
            mode: plan.mode,
            ...(plan.mediaResolution !== undefined ? { mediaResolution: plan.mediaResolution } : {})
          }
        : undefined;
    return buildMessages({
      ...(context !== undefined ? { context } : {}),
      ...(effectiveNativeVideo ? { nativeVideo: effectiveNativeVideo } : {}),
      ...(playbackCursorSeconds !== undefined ? { playbackCursorSeconds } : {}),
      ...(userPrompt !== undefined ? { userPrompt } : {}),
      ...(history !== undefined ? { history } : {}),
      ...(summaryAnchor !== undefined ? { summaryAnchor } : {}),
      ...(userImages !== undefined ? { images: userImages } : {}),
      ...(context?.aiSystemPrompt !== undefined ? { systemPrompt: context.aiSystemPrompt } : {}),
      includeToolHistory: Boolean(webSearch || effectiveFetchHotComments)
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
  const hasToolLoop = Boolean(webSearch || effectiveCaptureFrame || effectiveFetchHotComments);
  let toolGeneration = 0;
  const emitStreamReset = () => {
    onActivity?.();
    flushTokens();
    toolGeneration += 1;
    emittedAnyStreamEvent = false;
    port.postMessage({
      type: "stream-reset",
      ...(hasToolLoop || effectiveNativeVideoBase ? { generation: toolGeneration } : {})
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
      onRetry: ({ attempt, maxRetries, kind, error }: { attempt: number; maxRetries: number; kind: string; error: Error }) => {
        if (kind === "stream") {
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

    const runTurn = (plan: NativeVideoProcessingPlan | null, maxTokens?: number): Promise<ChatCompletionResult> => {
      const messages = buildTurnMessages(plan);
      const effectiveMediaResolution = plan?.mediaResolution;
      const nativeRetries = effectiveNativeVideoBase ? { retries: 0 } : {};
      return hasToolLoop
        ? runToolLoop({
            requestProfile: {
              provider,
              stream: true,
              ...nativeRetries,
              ...(signal !== undefined ? { signal } : {}),
              ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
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
            executeSearch: webSearch?.executeSearch ?? (async () => {
              throw new Error("本轮未启用联网搜索");
            }),
            ...(effectiveCaptureFrame !== undefined ? { captureCurrentVideoFrame: effectiveCaptureFrame } : {}),
            ...(initialFramesUsed !== undefined ? { initialFramesUsed } : {}),
            ...(effectiveFetchHotComments !== undefined ? { fetchHotComments: effectiveFetchHotComments } : {}),
            onNotice: (text) => {
              onActivity?.();
              flushTokens();
              emittedAnyStreamEvent = true;
              port.postMessage({ type: "notice", data: text } satisfies ChatPortMessage);
            },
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
            provider,
            messages,
            stream: true,
            ...nativeRetries,
            ...(signal !== undefined ? { signal } : {}),
            ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
            ...(maxTokens !== undefined ? { maxTokens } : {}),
            ...(effectiveMediaResolution !== undefined ? { mediaResolution: effectiveMediaResolution } : {}),
            ...streamCallbacks
          });
    };

    const runTurnWithAgenticFallback = async (maxTokens?: number): Promise<ChatCompletionResult> => {
      try {
        return await runTurn(currentNativeVideoPlan, maxTokens);
      } catch (err) {
        if (
          effectiveNativeVideoBase &&
          currentNativeVideoPlan?.mode === "AGENTIC" &&
          isAgenticMediaProcessingUnsupportedError(err)
        ) {
          const modelKey = normalizeGeminiVideoModelKey(provider.model);
          if (modelKey) {
            unsupportedModels.add(modelKey);
          }
          currentNativeVideoPlan = {
            mode: "STATIC",
            mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
          };
          if (emittedAnyStreamEvent) {
            emitStreamReset();
            emittedNoText = true;
          }
          return await runTurn(currentNativeVideoPlan, maxTokens);
        }
        throw err;
      }
    };

    const extractFinishReason = (result: ChatCompletionResult): string | null =>
      typeof result === "object" && result !== null ? result.finishReason : null;

    lastFinishReason = extractFinishReason(await runTurnWithAgenticFallback());
    const retryMaxTokens = resolveEmptyTextRetryBudget({
      finishReason: lastFinishReason,
      hasBody: !emittedNoText
    });
    if (retryMaxTokens !== null) {
      emitStreamReset();
      lastFinishReason = null;
      lastFinishReason = extractFinishReason(await runTurnWithAgenticFallback(retryMaxTokens));
    }
  } catch (e) {
    if ((e as { overflow?: boolean })?.overflow) {
      throw e;
    }
    if (isAbortedMarkerError(e) || signal?.aborted) {
      flushTokens();
      port.postMessage({ type: "stopped", reason: "已停止生成" } satisfies ChatPortMessage);
      return;
    }
    flushTokens();
    port.postMessage({ type: "error", error: String((e as { message?: unknown })?.message ?? e) } satisfies ChatPortMessage);
    return;
  }

  flushTokens();
  if (lastFinishReason === "length") {
    port.postMessage({ type: "notice", data: TRUNCATED_NOTICE, code: "truncated" } satisfies ChatPortMessage);
  }
  port.postMessage({ type: "done" } satisfies ChatPortMessage);
  return { done: true };
}
