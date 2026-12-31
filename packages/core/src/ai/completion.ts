import { parseRetryAfterMs } from "../shared/fallback-policy.js";
import { createLruCache } from "../shared/lru-cache.js";
import { waitWithAbort } from "../shared/abort.js";
import { escapeRegExp } from "../shared/escape-regexp.js";
import { makeAbortedError, isRetryableNetworkError, isAbortedMarkerError, isAbortNamedError } from "../shared/error-helpers.js";
import {
  clampToLearnedMaxTokens,
  classifyBudgetError,
  CONSERVATIVE_MAX_TOKENS,
  makeOverflowError,
  noteLearnedMaxTokens,
  resolveEmptyBodyRecoveryStep
} from "./output-budget.js";
import {
  classifyRejectedMediaError,
  countMessageImages,
  withRejectedMediaRetry
} from "./rejected-media-retry.js";
import { resolveAdapter } from "./protocol-adapter.js";
import { planThinkingWire } from "./plan-thinking.js";
import { normalizeThinkingLevel, resolveThinkingProfile } from "./thinking-profiles.js";
import type { ThinkingLevel } from "./thinking-levels.js";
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
import { isHostPermissionGateError } from "../shared/host-permission-errors.js";
import type { HttpStreamPort, HttpStreamResponse } from "../ports/http-stream.js";
import {
  createReplyLoopGuard,
  REPLY_LOOP_RETRY_INSTRUCTION,
  REPLY_LOOP_TRUNCATED_NOTICE,
  type ReplyLoopTrip
} from "./reply-loop-guard.js";

export { REPLY_LOOP_RETRY_INSTRUCTION, REPLY_LOOP_TRUNCATED_NOTICE };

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

const MODEL_PROVIDER_UNSUPPORTED_RE = /\bhas\s+no\s+provider\s+supported\b/i;

function makeModelProviderUnsupportedError(status: number, provider: ResolvedAiProvider): HttpError {
  const platform =
    provider.presetId === "modelscope" || /modelscope\.cn/i.test(provider.baseUrl)
      ? " ModelScope（魔搭）"
      : "当前平台";
  return Object.assign(
    new Error(
      `模型 ${provider.model} 在${platform}已下线或暂无可用上游，请在「设置 → AI 模型平台」重新拉取模型列表并更换模型。`
    ),
    { status, retryable: false }
  );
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

export const THINKING_PARAM_UNSUPPORTED_NOTICE = "当前模型不支持思考控制参数，已自动略过";

export const THINKING_DOWNGRADE_EMPTY_BODY_NOTICE = "思考过程占满输出上限，已临时关闭思考重试";

const unsupportedThinkingModels = createLruCache<string, true>(256);

function normalizeThinkingScopeBaseUrl(value: unknown): string {
  return String(value ?? "").trim().replace(/\/+$/, "");
}

export function thinkingScopeKey(scope: { protocol?: unknown; baseUrl?: unknown; model?: unknown }): string {
  return `${String(scope.protocol ?? "")}|${normalizeThinkingScopeBaseUrl(scope.baseUrl)}|${String(scope.model ?? "")}`;
}

export function isThinkingUnsupportedForScope(scope: { protocol?: unknown; baseUrl?: unknown; model?: unknown }): boolean {
  return unsupportedThinkingModels.get(thinkingScopeKey(scope)) === true;
}

export function resetUnsupportedThinkingForTests(): void {
  unsupportedThinkingModels.clear();
}

const AUTH_OR_QUOTA_ERROR_RE =
  /(unauthorized|invalid_api_key|api key|authentication|forbidden|insufficient_quota|quota|billing|balance|payment required|rate limit)/i;

const ANTHROPIC_THINKING_SIGNATURE_RE =
  /(preserved\s*thinking|thinking\s*blocks?\s*.*(?:signature|must|required|missing|invalid|modified)|(?:missing|invalid|required)\s+.*signature|signature\s*.*(?:thinking|required|invalid|missing)|redacted_thinking|must\s+start\s+with\s+a?\s*thinking)/i;

const THINKING_PARAM_REJECT_RE =
  /(unknown|unrecognized|unsupported|not\s+supported|not\s+allowed|unexpected|extra_forbidden|extra\s+inputs|invalid|not\s+valid|cannot\s+be\s+used|does\s+not\s+support|not\s+permitted|disallowed|ignored|forbidden\s+field|不支持|无效|未知|不允许|多余参数|非法参数)/i;

const THINKING_PARAM_SUBJECT_RE = /(thinking|reasoning|effort|思考|推理)/i;

export function isAnthropicThinkingSignatureError(detailOrError: unknown): boolean {
  const text =
    detailOrError instanceof Error
      ? detailOrError.message
      : typeof detailOrError === "object" && detailOrError !== null && "message" in detailOrError
        ? String(detailOrError.message ?? "")
        : String(detailOrError ?? "");
  if (!text) return false;
  return ANTHROPIC_THINKING_SIGNATURE_RE.test(text);
}

function isThinkingParamUnsupportedError(detail: string, fieldKeys: readonly string[]): boolean {
  if (!detail || fieldKeys.length === 0) {
    return false;
  }
  if (classifyBudgetError(detail) !== "none") {
    return false;
  }
  if (isAgenticMediaProcessingUnsupportedError(detail)) {
    return false;
  }
  if (AUTH_OR_QUOTA_ERROR_RE.test(detail)) {
    return false;
  }
  if (isAnthropicThinkingSignatureError(detail)) {
    return false;
  }
  if (!THINKING_PARAM_REJECT_RE.test(detail)) {
    return false;
  }
  const lower = detail.toLowerCase();
  for (const key of fieldKeys) {
    const normalizedKey = key.trim().toLowerCase();
    if (normalizedKey && new RegExp(`\\b${escapeRegExp(normalizedKey)}\\b`, "i").test(lower)) {
      return true;
    }
  }
  return THINKING_PARAM_SUBJECT_RE.test(detail);
}

function canDowngradeThinkingForEmptyBody({
  provider,
  thinkingLevel,
  declaredThinkingLevels,
  stream = true
}: {
  provider: ProviderRequest;
  thinkingLevel?: ThinkingLevelInput;
  declaredThinkingLevels?: readonly ThinkingLevel[];
  stream?: boolean;
}): boolean {
  const currentLevel = normalizeThinkingLevel(thinkingLevel);
  if (currentLevel === "off") {
    return false;
  }
  const baseUrl = normalizeThinkingScopeBaseUrl(provider.baseUrl);
  const model = String(provider.model ?? "");
  if (!model) {
    return false;
  }
  const adapter = resolveAdapter(provider.protocol);
  if (isThinkingUnsupportedForScope({ protocol: adapter.protocol, baseUrl, model })) {
    return false;
  }
  const profile = resolveThinkingProfile({
    ...(provider.presetId !== undefined ? { presetId: provider.presetId } : {}),
    baseUrl,
    model,
    level: currentLevel,
    stream,
    ...(declaredThinkingLevels !== undefined ? { declaredThinkingLevels } : {})
  });
  if (profile.thinkingClass === "never" || profile.effectiveLevel === "off") {
    return false;
  }
  const currentWire = planThinkingWire({
    protocol: adapter.protocol,
    model,
    ...(provider.presetId !== undefined ? { presetId: provider.presetId } : {}),
    baseUrl,
    level: currentLevel,
    stream,
    probe: false,
    ...(declaredThinkingLevels !== undefined ? { declaredThinkingLevels } : {})
  });
  const offWire = planThinkingWire({
    protocol: adapter.protocol,
    model,
    ...(provider.presetId !== undefined ? { presetId: provider.presetId } : {}),
    baseUrl,
    level: "off",
    stream,
    probe: false,
    ...(declaredThinkingLevels !== undefined ? { declaredThinkingLevels } : {})
  });
  return JSON.stringify(currentWire.fields) !== JSON.stringify(offWire.fields);
}

export interface EmptyBodyRecoveryAttemptOptions {
  maxTokens?: number;
  thinkingLevel?: ThinkingLevelInput;
}

export type EmptyBodyRecoveryTrigger = "length-empty" | "empty-or-truncated";

export interface RunWithEmptyBodyRecoveryInput<TResult extends ChatCompletionResult = ChatCompletionResult> {
  provider: ProviderRequest;
  baseBudget: number;
  thinkingLevel?: ThinkingLevelInput;
  stream?: boolean;
  trigger?: EmptyBodyRecoveryTrigger;
  runAttempt: (options: EmptyBodyRecoveryAttemptOptions) => Promise<TResult>;
  hasBody: () => boolean;
  onReset?: () => void;
  onNotice?: (notice: string) => void;
}

export interface EmptyBodyRecoveryResult<TResult extends ChatCompletionResult = ChatCompletionResult> {
  result: TResult;
  finishReason: string | null;
}

function extractFinishReason(result: ChatCompletionResult): string | null {
  return typeof result === "object" && result !== null ? result.finishReason : null;
}

export async function runWithEmptyBodyRecovery<TResult extends ChatCompletionResult = ChatCompletionResult>({
  provider,
  baseBudget,
  thinkingLevel,
  stream = true,
  trigger = "length-empty",
  runAttempt,
  hasBody,
  onReset,
  onNotice
}: RunWithEmptyBodyRecoveryInput<TResult>): Promise<EmptyBodyRecoveryResult<TResult>> {
  let activeMaxTokens: number | undefined;
  let alreadyRaisedBudget = false;
  let alreadyDowngradedThinking = false;

  let result = await runAttempt({});
  for (;;) {
    const finishReason = extractFinishReason(result);
    const bodyPresent = hasBody();
    const step = resolveEmptyBodyRecoveryStep({
      scope: provider,
      baseBudget,
      hasBody: bodyPresent,
      ...(trigger === "empty-or-truncated"
        ? { truncated: finishReason === "length" }
        : { finishReason }),
      canDowngradeThinking: !bodyPresent && !alreadyDowngradedThinking && canDowngradeThinkingForEmptyBody({
        provider,
        ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
        stream
      }),
      alreadyRaisedBudget,
      alreadyDowngradedThinking
    });
    if (step.action === "raise-budget") {
      alreadyRaisedBudget = true;
      activeMaxTokens = step.nextMaxTokens;
      onReset?.();
      result = await runAttempt({ maxTokens: activeMaxTokens });
      continue;
    }
    if (step.action === "downgrade-thinking") {
      alreadyDowngradedThinking = true;
      onReset?.();
      onNotice?.(THINKING_DOWNGRADE_EMPTY_BODY_NOTICE);
      result = await runAttempt({
        ...(activeMaxTokens !== undefined ? { maxTokens: activeMaxTokens } : {}),
        thinkingLevel: step.nextThinkingLevel
      });
      continue;
    }
    return { result, finishReason };
  }
}

function appendReplyLoopInstruction(baseMessages: readonly ChatMessage[]): ChatMessage[] {
  const lastIndex = baseMessages.length - 1;
  const last = baseMessages[lastIndex];
  if (last && last.role === "user") {
    const nextContent = last.content.trim()
      ? `${last.content}\n\n${REPLY_LOOP_RETRY_INSTRUCTION}`
      : REPLY_LOOP_RETRY_INSTRUCTION;
    const nextParts =
      Array.isArray(last.parts) && last.parts.length > 0
        ? [...last.parts, { text: REPLY_LOOP_RETRY_INSTRUCTION }]
        : last.parts;
    return [
      ...baseMessages.slice(0, lastIndex),
      {
        ...last,
        content: nextContent,
        ...(nextParts !== undefined ? { parts: nextParts } : {})
      }
    ];
  }
  return [...baseMessages, { role: "user", content: REPLY_LOOP_RETRY_INSTRUCTION }];
}

function defaultRetries(stream: boolean): number {
  return stream ? 3 : 0;
}

function computeRetryDelayMs(baseDelayMs: number, attempt: number): number {
  return baseDelayMs * (2 * attempt - 1);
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
  responseItems?: DrainResult["responseItems"];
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
  declaredThinkingLevels?: readonly ThinkingLevel[];
  retries?: number;
  retryPolicy?: (failure: Pick<RetryPayload, "kind" | "error"> & { retryAfterMs?: number }) => boolean | undefined;
  bindProviderTools?: (next: ProviderRequest) => Pick<ChatCompletionInput, "tools" | "nativeWebSearch" | "onNativeSearch">;
  probe?: boolean;
  maxTokens?: number | null;
  temperature?: number;
  extraBody?: Record<string, unknown>;
  headers?: Record<string, string>;
  tools?: ChatToolDefinition[];
  nativeWebSearch?: NativeWebSearchConfig;
  mediaResolution?: NativeVideoMediaResolution;
  onNativeSearch?: (result: NativeWebSearchResult) => void;
  onContextUsage?: (inputTokens: number) => void;
  onToolProgress?: () => void;
  onEvent?: (event: StreamChatEvent) => void;
  onRetry?: (payload: RetryPayload) => void;
  onParameterRetry?: (error: { status: number }) => void;
  onStreamReset?: () => void;
  onNotice?: (notice: string) => void;
  omitThinkingFields?: boolean;
  retryDelayMs?: number;
  http?: HttpStreamPort;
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

export function observeCompletionRetries(
  complete: typeof chatCompletion,
  observe: ((error: unknown) => void) | undefined
): typeof chatCompletion {
  if (!observe) return complete;
  return input => complete({
    ...input,
    onParameterRetry: observe,
    onRetry(retry) {
      observe(retry.error);
      input.onRetry?.(retry);
    }
  });
}

export async function chatCompletion({
  provider,
  messages,
  stream = false,
  signal,
  thinkingLevel,
  declaredThinkingLevels,
  retries,
  retryPolicy,
  probe = false,
  maxTokens,
  temperature,
  extraBody,
  headers: extraHeaders,
  tools,
  nativeWebSearch,
  mediaResolution,
  onNativeSearch,
  onToolProgress,
  onContextUsage,
  onEvent,
  onRetry,
  onParameterRetry,
  onStreamReset,
  onNotice,
  omitThinkingFields = false,
  retryDelayMs = 1000,
  http
}: ChatCompletionInput): Promise<ChatCompletionResult> {
  const resolvedProvider = validateProviderBasics(provider);
  const { baseUrl, model } = resolvedProvider;

  if (!http) {
    throw new Error("chatCompletion 缺少 HttpStreamPort");
  }
  if (stream && !http.supportsStreaming) {
    throw new Error("当前传输通道不支持流式响应");
  }

  const adapter = resolveAdapter(provider.protocol);

  const plannedThinkingWire = planThinkingWire({
    protocol: adapter.protocol,
    model,
    ...(provider.presetId !== undefined ? { presetId: provider.presetId } : {}),
    baseUrl,
    ...(thinkingLevel !== undefined ? { level: thinkingLevel } : {}),
    stream,
    probe,
    ...(declaredThinkingLevels !== undefined ? { declaredThinkingLevels } : {})
  });
  const thinkingScope = thinkingScopeKey({ protocol: adapter.protocol, baseUrl, model });
  let thinkingWire =
    omitThinkingFields || unsupportedThinkingModels.get(thinkingScope)
      ? { fields: {}, tokenParam: plannedThinkingWire.tokenParam }
      : plannedThinkingWire;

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

  const errorDetail = (bodyText: string): string => {
    const extracted = adapter.extractErrorDetail(bodyText);
    return extracted ? `[${adapter.protocol}] ${extracted}`.slice(0, 200) : "";
  };

  let emittedOutput = false;
  const trackedOnEvent = (event: StreamChatEvent): void => {
    if (
      (event.type === "token" && event.data.length > 0) ||
      (event.type === "reasoning" && event.data.length > 0) ||
      event.type === "tool-call" ||
      event.type === "video-navigation"
    ) {
      emittedOutput = true;
    }
    onEvent?.(event);
  };

  const runAttempt = async (attemptMessages: ChatMessage[]): Promise<ChatCompletionResult> => {
    const attemptHasMedia = countMessageImages(attemptMessages) > 0;
    let activeMessages = attemptMessages;
    let loopRetried = false;

    const buildBody = (): Record<string, unknown> => {
      const built = adapter.buildBody({
        model,
        messages: activeMessages,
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
      if (usage.contextInputTokens !== undefined) onContextUsage?.(usage.contextInputTokens);
      const payloadChars = (Array.isArray(activeMessages) ? activeMessages : []).reduce(
        (sum, message) => sum + (typeof message?.content === "string" ? message.content.length : 0),
        0
      );
      noteUsageSample(budgetScope, {
        payloadChars,
        ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {})
      });
    };

    let lastFailure: { kind: "fetch" | "http" | "stream" | "empty"; error: Error } | null = null;
    for (let attempt = 0; ; attempt++) {
      if (lastFailure) {
        onRetry?.({ attempt, maxRetries, kind: lastFailure.kind, error: lastFailure.error });
        if (stream && (lastFailure.kind === "stream" || lastFailure.kind === "empty")) {
          onStreamReset?.();
        }
        await waitWithAbort(computeRetryDelayMs(retryDelayMs, attempt), signal, makeAbortedError);
        lastFailure = null;
      }

      const attemptController = !probe && stream ? new AbortController() : null;
      const onCallerAbort = attemptController
        ? (): void => {
            attemptController.abort(signal?.reason);
          }
        : null;
      if (attemptController && onCallerAbort) {
        if (signal?.aborted) {
          attemptController.abort(signal.reason);
        } else {
          signal?.addEventListener("abort", onCallerAbort, { once: true });
        }
      }
      const requestSignal = attemptController ? attemptController.signal : signal;

      try {
        let response: HttpStreamResponse;
        let detail = "";
        let retreated = false;
        try {
          for (;;) {
            response = await http.request({
              url: adapter.endpoint(baseUrl, { model, stream }),
              method: "POST",
              headers,
              body: JSON.stringify(body),
              ...(requestSignal ? { signal: requestSignal } : {})
            });
            if (response.ok) {
              if (retreated) {
                noteLearnedMaxTokens(budgetScope, CONSERVATIVE_MAX_TOKENS);
              }
              break;
            }
            let bodyText = "";
            try {
              bodyText = await response.text();
            } catch {}
            detail = errorDetail(bodyText);
            if (
              effectiveMaxTokens != null &&
              effectiveMaxTokens > CONSERVATIVE_MAX_TOKENS &&
              classifyBudgetError(detail) === "output-budget-too-large"
            ) {
              onParameterRetry?.({ status: response.status });
              retreated = true;
              effectiveMaxTokens = CONSERVATIVE_MAX_TOKENS;
              body = buildBody();
              continue;
            }
            const fieldKeys = Object.keys(thinkingWire.fields);
            if (
              response.status === 400 &&
              fieldKeys.length > 0 &&
              isThinkingParamUnsupportedError(detail, fieldKeys)
            ) {
              onParameterRetry?.({ status: response.status });
              unsupportedThinkingModels.set(thinkingScope, true);
              thinkingWire = { fields: {}, tokenParam: thinkingWire.tokenParam };
              body = buildBody();
              onNotice?.(THINKING_PARAM_UNSUPPORTED_NOTICE);
              continue;
            }
            break;
          }
        } catch (e) {
          if (signal?.aborted || isAbortedMarkerError(e) || isAbortNamedError(e)) {
            throw makeAbortedError();
          }
          if (isHostPermissionGateError(e)) {
            throw e instanceof Error ? e : new Error(String(readCauseText(e)));
          }
          const error = makeNetworkError(e);
          if (!(retryPolicy?.({ kind: "fetch", error }) ?? (attempt < maxRetries))) throw error;
          lastFailure = { kind: "fetch", error };
          continue;
        }

        if (!response.ok) {
          if (response.status === 400 && MODEL_PROVIDER_UNSUPPORTED_RE.test(detail)) {
            throw makeModelProviderUnsupportedError(response.status, resolvedProvider);
          }
          if (
            classifyBudgetError(detail) === "context-overflow" &&
            !(attemptHasMedia && classifyRejectedMediaError(detail, response.status) !== "none")
          ) {
            throw makeOverflowError(`HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
          }
          const error = makeHttpError(response.status, detail);
          if (!error.retryable || isAgenticMediaProcessingUnsupportedError(error)) throw error;
          const retryAfterMs = parseRetryAfterMs(response.headers["retry-after"]);
          if (!(retryPolicy?.({ kind: "http", error, ...(retryAfterMs ? { retryAfterMs } : {}) }) ?? (attempt < maxRetries))) throw error;
          lastFailure = { kind: "http", error };
          continue;
        }

        if (probe) {
          await response.cancel().catch(() => {});
          return "";
        }

        if (stream) {
          const guard = createReplyLoopGuard();
          let accumulatedContent = "";
          let accumulatedReasoning = "";
          const handleLoopTrip = (trip: ReplyLoopTrip): ChatCompletionStreamResult | "retry" => {
            if (!loopRetried) {
              loopRetried = true;
              onStreamReset?.();
              activeMessages = appendReplyLoopInstruction(activeMessages);
              body = buildBody();
              return "retry";
            }
            const trim = (text: string): string =>
              trip.trimFromEnd > 0 ? text.slice(0, Math.max(0, text.length - trip.trimFromEnd)) : text;
            const cleanContent = trip.channel === "content" ? trim(accumulatedContent) : accumulatedContent;
            const cleanReasoning = trip.channel === "reasoning" ? trim(accumulatedReasoning) : accumulatedReasoning;
            if (onStreamReset) {
              onStreamReset();
              if (cleanReasoning) trackedOnEvent({ type: "reasoning", data: cleanReasoning });
              if (cleanContent) trackedOnEvent({ type: "token", data: cleanContent });
            }
            onNotice?.(REPLY_LOOP_TRUNCATED_NOTICE);
            return { done: true, finishReason: "stop" };
          };
          const guardedOnEvent = (event: StreamChatEvent): void => {
            if (guard.isTripped()) {
              return;
            }
            if (event.type === "token" || event.type === "reasoning") {
              if (loopRetried) {
                if (event.type === "token") accumulatedContent += event.data;
                else accumulatedReasoning += event.data;
              }
              const channel = event.type === "token" ? "content" : "reasoning";
              const check = guard.push(channel, event.data);
              if (check.tripped) {
                attemptController?.abort();
                if (!onStreamReset && loopRetried && check.trip.trimFromEnd < event.data.length) {
                  const accepted = event.data.slice(0, event.data.length - check.trip.trimFromEnd);
                  if (accepted) trackedOnEvent({ type: event.type, data: accepted });
                }
                return;
              }
            }
            trackedOnEvent(event);
          };
          let streamResult: DrainResult;
          try {
            streamResult = await adapter.drainStream(response, {
              ...(onToolProgress ? { onToolProgress } : {}),
              ...(requestSignal !== undefined ? { signal: requestSignal } : {}),
              onEvent: guardedOnEvent
            });
          } catch (e) {
            if (signal?.aborted) {
              throw makeAbortedError();
            }
            const trip = guard.getTrip();
            if (trip) {
              const outcome = handleLoopTrip(trip);
              if (outcome === "retry") continue;
              return outcome;
            }
            if (isAbortedMarkerError(e)) {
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
            if (!(retryPolicy?.({ kind: "stream", error }) ?? (attempt < maxRetries))) throw error;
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
              ...(streamResult.responseItems ? { responseItems: streamResult.responseItems } : {}),
              ...(streamResult.thoughtSignature ? { thoughtSignature: streamResult.thoughtSignature } : {}),
              ...(streamResult.thinkingBlocks?.length ? { thinkingBlocks: streamResult.thinkingBlocks } : {})
            };
          }
          const postTrip = guard.getTrip();
          if (postTrip && !signal?.aborted) {
            const outcome = handleLoopTrip(postTrip);
            if (outcome === "retry") continue;
            return outcome;
          }
          if (!streamResult.content.trim() && streamResult.finishReason !== "length") {
            const error = new Error(EMPTY_STREAM_ERROR_MESSAGE);
            if (!(retryPolicy?.({ kind: "empty", error }) ?? (attempt < maxRetries))) throw error;
            lastFailure = { kind: "empty", error };
            continue;
          }
          return { done: true, finishReason: streamResult.finishReason };
        }

        let json = null;
        try {
          json = await response.json();
        } catch (e) {
          const error = new Error(`响应解析失败：${(e as { message?: unknown })?.message || e}`);
          if (!retryPolicy?.({ kind: "stream", error })) throw error;
          lastFailure = { kind: "stream", error };
          continue;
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
            ...(parsed.responseItems ? { responseItems: parsed.responseItems } : {}),
            ...(parsed.thoughtSignature ? { thoughtSignature: parsed.thoughtSignature } : {}),
            ...(parsed.thinkingBlocks?.length ? { thinkingBlocks: parsed.thinkingBlocks } : {})
          };
        }
        if (!probe && parsed.content) {
          const guard = createReplyLoopGuard();
          const check = guard.push("content", parsed.content);
          if (check.tripped) {
            if (!loopRetried) {
              loopRetried = true;
              activeMessages = appendReplyLoopInstruction(activeMessages);
              body = buildBody();
              continue;
            }
            const trimmed = check.trip.trimFromEnd > 0
              ? parsed.content.slice(0, Math.max(0, parsed.content.length - check.trip.trimFromEnd))
              : parsed.content;
            onNotice?.(REPLY_LOOP_TRUNCATED_NOTICE);
            return trimmed;
          }
        }
        return parsed.content;
      } finally {
        if (onCallerAbort) {
          signal?.removeEventListener("abort", onCallerAbort);
        }
      }
    }
  };

  return withRejectedMediaRetry({
    scope: {
      protocol: adapter.protocol,
      baseUrl,
      model
    },
    messages,
    hasEmittedOutput: () => emittedOutput,
    run: runAttempt,
    ...(onNotice ? { onNotice } : {})
  });
}
