import { makeAbortedError, isRetryableNetworkError, isAbortedMarkerError, isAbortNamedError } from "../shared/error-helpers.js";
import {
  clampToLearnedMaxTokens,
  classifyBudgetError,
  CONSERVATIVE_MAX_TOKENS,
  makeOverflowError,
  noteLearnedMaxTokens
} from "./output-budget.js";
import { resolveAdapter } from "./protocol-adapter.js";
import { planThinkingWire } from "./plan-thinking.js";
import { presetRequestHeaders } from "./preset-headers.js";
import { noteUsageSample } from "./usage-stats.js";
import type {
  ChatToolDefinition,
  DrainResult,
  NativeWebSearchConfig,
  NativeWebSearchResult
} from "./protocol-adapter.js";
import type { ChatMessage, ChatToolCall, ChatUsage, ProviderRequest, ResolvedAiProvider, StreamChatEvent, ThinkingBlock } from "./types.js";
import type { ThinkingLevelInput } from "./thinking-levels.js";
import {
  isAgenticMediaProcessingUnsupportedError,
  type NativeVideoMediaResolution
} from "./youtube-native-video.js";
import { isHostPermissionGateError } from "../core/host-permissions.js";
import type { ProviderHttpResponseLike, ProviderStreamTransport } from "../core/provider-http-shared.js";

interface HttpError extends Error {
  status: number;
  retryable: boolean;
}

function makeHttpError(status: number, detail: string): HttpError {
  const error = Object.assign(new Error(`HTTP ${status}${detail ? `: ${detail}` : ""}`), {
    status,
    retryable: false
  });
  error.retryable = isRetryableNetworkError(error);
  return error;
}

interface NetworkError extends Error {
  cause: unknown;
  retryable: boolean;
}

function readCauseText(cause: unknown): unknown {
  if (cause instanceof Error && cause.message) {
    return cause.message;
  }
  if (typeof cause === "object" && cause !== null && "message" in cause && cause.message) {
    return cause.message;
  }
  return cause;
}

function makeNetworkError(cause: unknown): NetworkError {
  const error = Object.assign(new Error(`网络错误：${readCauseText(cause)}`), {
    cause,
    retryable: false
  });
  error.retryable = isRetryableNetworkError(error);
  return error;
}

export const EMPTY_STREAM_ERROR_MESSAGE = "模型未返回任何内容";

function defaultRetries(stream: boolean): number {
  return stream ? 3 : 0;
}

function computeRetryDelayMs(baseDelayMs: number, attempt: number): number {
  return baseDelayMs * (2 * attempt - 1);
}

function waitRetryDelay(delayMs: number, signal?: AbortSignal | null): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(makeAbortedError());
  }
  if (delayMs <= 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(makeAbortedError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

interface RetryPayload {
  attempt: number;
  maxRetries: number;
  kind: "fetch" | "http" | "stream" | "empty";
  error: Error;
}

export interface ChatCompletionStreamResult {
  done: true;
  finishReason: string | null;
}

export interface ChatCompletionToolResult {
  done: true;
  finishReason: string | null;
  assistantContent: string;
  toolCalls: ChatToolCall[];
  thoughtSignature?: string;
  thinkingBlocks?: ThinkingBlock[];
}

export type ChatCompletionResult = string | ChatCompletionStreamResult | ChatCompletionToolResult;

export interface ChatCompletionInput {
  provider: ProviderRequest;
  messages: ChatMessage[];
  stream?: boolean;
  signal?: AbortSignal | null;
  thinkingLevel?: ThinkingLevelInput;
  retries?: number;
  probe?: boolean;
  maxTokens?: number | null;
  temperature?: number;
  extraBody?: Record<string, unknown>;
  headers?: Record<string, string>;
  tools?: ChatToolDefinition[];
  nativeWebSearch?: NativeWebSearchConfig;
  mediaResolution?: NativeVideoMediaResolution;
  onNativeSearch?: (result: NativeWebSearchResult) => void;
  onEvent?: (event: StreamChatEvent) => void;
  onRetry?: (payload: RetryPayload) => void;
  onStreamReset?: () => void;
  retryDelayMs?: number;
  fetchImpl?: ProviderStreamTransport;
}

export function validateProviderBasics(
  provider?: (Omit<ProviderRequest, "baseUrl" | "model"> & { baseUrl?: unknown; model?: unknown }) | null
): ResolvedAiProvider {
  const baseUrl = String(provider?.baseUrl || "").trim().replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error("baseUrl 未配置");
  }
  const model = provider?.model;
  if (!model) {
    throw new Error("模型未配置");
  }
  return {
    ...(provider ?? {}),
    baseUrl,
    model: String(model)
  };
}

export async function chatCompletion({
  provider,
  messages,
  stream = false,
  signal,
  thinkingLevel,
  retries,
  probe = false,
  maxTokens,
  temperature,
  extraBody,
  headers: extraHeaders,
  tools,
  nativeWebSearch,
  mediaResolution,
  onNativeSearch,
  onEvent,
  onRetry,
  onStreamReset,
  retryDelayMs = 1000,
  fetchImpl = globalThis.fetch
}: ChatCompletionInput): Promise<ChatCompletionResult> {
  const { baseUrl, model } = validateProviderBasics(provider);

  if (stream && fetchImpl.supportsStreaming === false) {
    throw new Error("当前传输通道不支持流式响应");
  }

  const adapter = resolveAdapter(provider.protocol);

  const thinkingWire = planThinkingWire({
    protocol: adapter.protocol,
    model,
    ...(provider.presetId !== undefined ? { presetId: provider.presetId } : {}),
    baseUrl,
    ...(thinkingLevel !== undefined ? { level: thinkingLevel } : {}),
    stream,
    probe
  });

  const maxRetries = retries ?? defaultRetries(stream);

  const headers: Record<string, string> = {
    ...adapter.authHeaders(provider.apiKey),
    ...presetRequestHeaders(provider),
    ...extraHeaders,
    "Content-Type": "application/json"
  };

  const budgetScope = { baseUrl, model };
  let effectiveMaxTokens = clampToLearnedMaxTokens(
    probe ? (maxTokens ?? 1) : (maxTokens ?? adapter.defaultMaxTokens ?? null),
    budgetScope
  );

  const buildBody = (): Record<string, unknown> => {
    const built = adapter.buildBody({
      model,
      messages,
      stream,
      thinkingWire,
      maxTokens: effectiveMaxTokens,
      ...(temperature !== undefined ? { temperature } : {}),
      ...(tools !== undefined ? { tools } : {}),
      ...(nativeWebSearch ? { nativeWebSearch } : {}),
      ...(mediaResolution !== undefined ? { mediaResolution } : {})
    });
    if (extraBody) {
      Object.assign(built, extraBody);
    }
    return built;
  };
  let body = buildBody();

  const noteResponseUsage = (usage: ChatUsage | undefined): void => {
    if (!usage) {
      return;
    }
    const payloadChars = (Array.isArray(messages) ? messages : []).reduce(
      (sum, message) => sum + (typeof message?.content === "string" ? message.content.length : 0),
      0
    );
    noteUsageSample(budgetScope, {
      payloadChars,
      ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {})
    });
  };

  const errorDetail = (bodyText: string): string => {
    const extracted = adapter.extractErrorDetail(bodyText);
    return extracted ? `[${adapter.protocol}] ${extracted}`.slice(0, 200) : "";
  };

  const sendOnce = async (): Promise<{ response: ProviderHttpResponseLike; bodyText: string }> => {
    let sentBudget = effectiveMaxTokens;
    let retreatedTo: number | null = null;
    for (;;) {
      const response = await fetchImpl(adapter.endpoint(baseUrl, { model, stream }), {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        ...(signal !== undefined ? { signal } : {})
      });
      if (response.ok) {
        if (retreatedTo != null) {
          noteLearnedMaxTokens(budgetScope, retreatedTo);
        }
        return { response, bodyText: "" };
      }
      let bodyText = "";
      try {
        bodyText = await response.text();
      } catch {}
      if (
        sentBudget != null &&
        sentBudget > CONSERVATIVE_MAX_TOKENS &&
        classifyBudgetError(errorDetail(bodyText)) === "output-budget-too-large"
      ) {
        sentBudget = CONSERVATIVE_MAX_TOKENS;
        retreatedTo = sentBudget;
        effectiveMaxTokens = sentBudget;
        body = buildBody();
        continue;
      }
      return { response, bodyText };
    }
  };

  let lastFailure: { kind: "fetch" | "http" | "stream" | "empty"; error: Error } | null = null;
  for (let attempt = 0; ; attempt++) {
    if (lastFailure) {
      onRetry?.({ attempt, maxRetries, kind: lastFailure.kind, error: lastFailure.error });
      if (stream && (lastFailure.kind === "stream" || lastFailure.kind === "empty")) {
        onStreamReset?.();
      }
      await waitRetryDelay(computeRetryDelayMs(retryDelayMs, attempt), signal);
      lastFailure = null;
    }

    let response: ProviderHttpResponseLike;
    let bodyText = "";
    try {
      ({ response, bodyText } = await sendOnce());
    } catch (e) {
      if (signal?.aborted || isAbortedMarkerError(e) || isAbortNamedError(e)) {
        throw makeAbortedError();
      }
      if (isHostPermissionGateError(e)) {
        throw e instanceof Error ? e : new Error(String(readCauseText(e)));
      }
      const error = makeNetworkError(e);
      if (attempt >= maxRetries) {
        throw error;
      }
      lastFailure = { kind: "fetch", error };
      continue;
    }

    if (!response.ok) {
      const detail = errorDetail(bodyText);
      if (classifyBudgetError(detail) === "context-overflow") {
        throw makeOverflowError(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
      }
      const error = makeHttpError(response.status, detail);
      if (!error.retryable || isAgenticMediaProcessingUnsupportedError(error)) {
        throw error;
      }
      if (attempt >= maxRetries) {
        throw error;
      }
      lastFailure = { kind: "http", error };
      continue;
    }

    if (probe) {
      return "";
    }

    if (stream) {
      let streamResult: DrainResult;
      try {
        streamResult = await adapter.drainStream(response, {
          ...(signal !== undefined ? { signal } : {}),
          ...(onEvent !== undefined ? { onEvent } : {})
        });
      } catch (e) {
        if (isAbortedMarkerError(e) || signal?.aborted) {
          throw makeAbortedError();
        }
        const error =
          e instanceof Error
            ? e
            : new Error(
                String(
                  typeof e === "object" && e !== null && "message" in e && e.message !== undefined && e.message !== null
                    ? e.message
                    : e
                )
              );
        if (isAgenticMediaProcessingUnsupportedError(error)) {
          throw error;
        }
        if (attempt >= maxRetries) {
          throw error;
        }
        lastFailure = { kind: "stream", error };
        continue;
      }
      noteResponseUsage(streamResult.usage);
      if (streamResult.nativeSearch) {
        onNativeSearch?.(streamResult.nativeSearch);
      }
      if (streamResult.toolCalls.length) {
        return {
          done: true,
          finishReason: streamResult.finishReason,
          assistantContent: streamResult.content,
          toolCalls: streamResult.toolCalls,
          ...(streamResult.thoughtSignature ? { thoughtSignature: streamResult.thoughtSignature } : {}),
          ...(streamResult.thinkingBlocks?.length ? { thinkingBlocks: streamResult.thinkingBlocks } : {})
        };
      }
      if (!streamResult.content.trim() && streamResult.finishReason !== "length") {
        const error = new Error(EMPTY_STREAM_ERROR_MESSAGE);
        if (attempt >= maxRetries) {
          throw error;
        }
        lastFailure = { kind: "empty", error };
        continue;
      }
      return { done: true, finishReason: streamResult.finishReason };
    }

    let json = null;
    try {
      json = await response.json();
    } catch (e) {
      throw new Error(`响应解析失败：${(e as { message?: unknown })?.message || e}`);
    }
    const parsed = adapter.parseResponse(json);
    noteResponseUsage(parsed.usage);
    if (parsed.nativeSearch) {
      onNativeSearch?.(parsed.nativeSearch);
    }
    if (parsed.toolCalls.length) {
      return {
        done: true,
        finishReason: parsed.finishReason,
        assistantContent: parsed.content,
        toolCalls: parsed.toolCalls,
        ...(parsed.thoughtSignature ? { thoughtSignature: parsed.thoughtSignature } : {}),
        ...(parsed.thinkingBlocks?.length ? { thinkingBlocks: parsed.thinkingBlocks } : {})
      };
    }
    return parsed.content;
  }
}
