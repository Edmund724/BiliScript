import { buildMessages } from "./context.js";
import type { SummaryAnchorLike } from "./compaction.js";
import { chatCompletion, validateProviderBasics, type ChatCompletionResult } from "./completion.js";
import { runToolLoop, type FetchHotCommentsFn, type ToolStatusPayload, type ToolLoopSearchOutcome } from "./tool-loop.js";
import { detectSiteFromUrl, getSiteCapabilities, normalizeSiteId } from "../shared/site.js";
import {
  buildCanonicalYoutubeWatchUrl,
  isOfficialGeminiNativeEndpoint,
  YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION,
  type NativeVideoContextPayload
} from "./youtube-native-video.js";
import type { AiContext, AiProvider, CaptureCurrentVideoFrame, ImagePart, StreamChatEvent } from "./types.js";
import type { ChatPort, ChatPortMessage } from "../chat/protocol.js";
import type { ThinkingLevelInput } from "./thinking-levels.js";
import { TokenBatcher } from "./token-batcher.js";
import { isEmptyTextRetryable, retryBudget } from "./empty-text-retry.js";
import { isAbortedMarkerError } from "../shared/error-helpers.js";

export const TRUNCATED_NOTICE = "回答被截断（达到模型输出上限）";

interface StreamChatInput {
  provider: AiProvider;
  context?: AiContext | null;
  nativeVideo?: NativeVideoContextPayload | null;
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

export async function streamChat({ provider, context, nativeVideo, playbackCursorSeconds, userPrompt, history, summaryAnchor, userImages, captureCurrentVideoFrame, initialFramesUsed, fetchHotComments, port, signal, onActivity, thinkingLevel, webSearch }: StreamChatInput): Promise<{ done: true } | undefined> {
  if (!port) return;

  try {
    validateProviderBasics(provider);
  } catch (error) {
    port.postMessage({ type: "error", error: (error as Error).message } satisfies ChatPortMessage);
    return;
  }

  const site = normalizeSiteId(context?.site ?? (context?.url ? detectSiteFromUrl(context.url) : undefined));
  const capabilities = getSiteCapabilities(site);
  const canonicalNativeVideoUrl =
    nativeVideo?.enabled === true
      ? buildCanonicalYoutubeWatchUrl(nativeVideo.videoUrl) ||
        buildCanonicalYoutubeWatchUrl(String(context?.url || ""))
      : "";
  const effectiveNativeVideo: NativeVideoContextPayload | null =
    nativeVideo?.enabled === true &&
    canonicalNativeVideoUrl &&
    site === "youtube" &&
    isOfficialGeminiNativeEndpoint(provider)
      ? {
          enabled: true,
          videoUrl: canonicalNativeVideoUrl,
          ...(nativeVideo.durationSeconds !== undefined ? { durationSeconds: nativeVideo.durationSeconds } : {}),
          mode: nativeVideo.mode ?? "STATIC",
          mediaResolution: nativeVideo.mediaResolution ?? YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
        }
      : null;
  const effectiveCaptureFrame =
    !effectiveNativeVideo && capabilities.supportsCurrentFrameCapture ? captureCurrentVideoFrame : undefined;
  const effectiveIncludeHistoricalFrameTool =
    !effectiveNativeVideo && capabilities.supportsHistoricalFrameCapture;
  const effectiveFetchHotComments = capabilities.supportsHotComments ? fetchHotComments : undefined;
  const effectiveMediaResolution = effectiveNativeVideo?.mediaResolution;

  const messages = buildMessages({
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
  const hasToolLoop = Boolean(webSearch || effectiveCaptureFrame || effectiveFetchHotComments);
  let toolGeneration = 0;
  const emitStreamReset = () => {
    onActivity?.();
    flushTokens();
    toolGeneration += 1;
    port.postMessage({
      type: "stream-reset",
      ...(hasToolLoop ? { generation: toolGeneration } : {})
    } satisfies ChatPortMessage);
  };

  try {
    const streamCallbacks = {
      onEvent: (event: StreamChatEvent) => {
        onActivity?.();
        if (event.type === "token") {
          if (event.data.trim()) emittedNoText = false;
          tokenBatcher.push(event.data);
          return;
        }
        flushTokens();
        if (event.type === "tool-call") {
          return;
        }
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

    const runTurn = (maxTokens?: number): Promise<ChatCompletionResult> => hasToolLoop
      ? runToolLoop({
          requestProfile: {
            provider,
            stream: true,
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
            port.postMessage({ type: "notice", data: text } satisfies ChatPortMessage);
          },
          onToolStatus: (payload: ToolStatusPayload) => {
            onActivity?.();
            flushTokens();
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
          ...(signal !== undefined ? { signal } : {}),
          ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
          ...(maxTokens !== undefined ? { maxTokens } : {}),
          ...(effectiveMediaResolution !== undefined ? { mediaResolution: effectiveMediaResolution } : {}),
          ...streamCallbacks
        });

    const extractFinishReason = (result: ChatCompletionResult): string | null =>
      typeof result === "object" && result !== null ? result.finishReason : null;

    lastFinishReason = extractFinishReason(await runTurn());
    if (isEmptyTextRetryable({ finishReason: lastFinishReason, hasBody: !emittedNoText })) {
      emitStreamReset();
      lastFinishReason = null;
      lastFinishReason = extractFinishReason(await runTurn(retryBudget()));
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
