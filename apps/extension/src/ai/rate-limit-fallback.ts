import type { AiProvider, ResolvedAiProvider } from "@biliscript/core/ai/types";
import { normalizeBaseUrl } from "@biliscript/core/settings/presets";
import { normalizeProviderModels } from "@biliscript/core/shared/selected-provider";
import { makeAbortedError } from "@biliscript/core/shared/error-helpers";
import { checkHostPermissionFromOffscreen } from "../core/host-permissions.js";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { classifyFailure, failureLabel, FIRST_RESPONSE_SECONDS } from "@biliscript/core/shared/fallback-policy";
import type { AiFallbackHealthMessage } from "../shared/messaging-protocol.js";
import { browserHttp } from "../shared/browser-http-stream.js";
import { aiCooldownKey, type AiFallbackTarget } from "../core/ai-fallback-prefs.js";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import { chatCompletion, type ChatCompletionInput } from "./completion.js";

async function resolveTarget(target: AiFallbackTarget): Promise<ResolvedAiProvider | null> {
  const response = await sendRuntimeMessagePromise({ type: "resolve-ai-provider", providerId: target.providerId });
  if (!response.ok) return null;
  const { provider, apiKey } = response;
  if (provider.id !== target.providerId || provider.enabled === false ||
      normalizeBaseUrl(provider.baseUrl) !== target.baseUrl ||
      !normalizeProviderModels(provider).includes(target.model) ||
      !(await checkHostPermissionFromOffscreen(target.baseUrl)).granted) return null;
  return { ...provider, apiKey, model: target.model, baseUrl: target.baseUrl };
}

function switchProvider(input: ChatCompletionInput, provider: ResolvedAiProvider): ChatCompletionInput {
  const { nativeWebSearch, onNativeSearch, tools, ...options } = input;
  const bindings = input.bindProviderTools?.(provider) ?? (tools ? { tools } : {});
  return { ...options, ...bindings, provider };
}

type SwitchFailure = NonNullable<AiFallbackHealthMessage["failure"]>;
const MODEL_IDLE_MS = 45_000;
const CONNECTION_RETRIES = 2;

async function readState() {
  const state = await sendRuntimeMessagePromise({ type: "get-ai-fallback-prefs" }).catch(() => null);
  return state?.ok && state.prefs?.enabled && state.prefs.targets.length ? state : null;
}

async function recordHealth(target: AiFallbackTarget, failure: SwitchFailure | null, retryAfterMs?: number) {
  if (!target.providerId) return;
  await sendRuntimeMessagePromise({
    type: "ai-fallback-health", target, failure, ...(retryAfterMs ? { retryAfterMs } : {})
  }).catch(() => {});
}

function createModelTimeout(input: ChatCompletionInput, onActivity?: () => void) {
  const http = input.http ?? browserHttp;
  const first = new AbortController();
  const signal = input.signal ? AbortSignal.any([input.signal, first.signal]) : first.signal;
  let received = false;
  let idle: AbortController;
  let timer = setTimeout(() => first.abort(new Error("模型首响超时")), FIRST_RESPONSE_SECONDS * 1000);
  const clear = () => clearTimeout(timer);
  const progress = () => {
    received = true;
    clear();
    timer = setTimeout(() => idle.abort(new Error("模型请求超时")), MODEL_IDLE_MS);
  };
  const port: HttpStreamPort = {
    supportsStreaming: http.supportsStreaming,
    async request(request) {
      idle = new AbortController();
      if (received) progress();
      onActivity?.();
      try {
        return await http.request({ ...request, signal: AbortSignal.any([signal, idle.signal]) });
      } catch (error) {
        if (idle.signal.aborted) throw idle.signal.reason;
        throw error;
      }
    }
  };
  return {
    port, signal, clear, progress,
    first: first.signal,
    idleExpired: () => idle?.signal.aborted
  };
}

async function tryModel(input: ChatCompletionInput, expanded: boolean, onActivity?: () => void) {
  const timeout = expanded ? createModelTimeout(input, onActivity) : undefined;
  let emittedText = false;
  let interruptions = 0;
  let failure: SwitchFailure | undefined;
  let retryAfterMs: number | undefined;
  try {
    const result = await chatCompletion({
      ...input,
      ...(timeout ? {
        http: timeout.port,
        signal: timeout.signal,
        onToolProgress: () => {
          if (!emittedText) timeout.progress();
          onActivity?.();
        }
      } : {}),
      onEvent: event => {
        if (event.type === "token" && event.data.trim()) emittedText = true;
        if (emittedText) timeout?.clear();
        else if ((event.type === "reasoning" && event.data.trim()) || event.type === "tool-call" ||
                 event.type === "video-navigation") timeout?.progress();
        input.onEvent?.(event);
      },
      onRetry: retry => input.onRetry?.(interruptions ? { ...retry, attempt: interruptions, maxRetries: CONNECTION_RETRIES } : retry),
      retryPolicy: retry => {
        if (timeout?.signal.aborted || input.signal?.aborted) return false;
        const category = timeout?.idleExpired() ? "timeout" : classifyFailure(retry.error);
        if (retry.kind === "http" && category === "rate-limit") {
          failure = category;
          retryAfterMs = retry.retryAfterMs;
          return false;
        }
        if (!expanded || emittedText || (category !== "timeout" && category !== "connection")) {
          interruptions = 0;
          return undefined;
        }
        interruptions += 1;
        if (interruptions <= CONNECTION_RETRIES) return input.retries !== 0;
        failure = category;
        return false;
      }
    });
    return { result };
  } catch (error) {
    if (input.signal?.aborted) throw makeAbortedError();
    if (timeout?.first.aborted && !emittedText) {
      return { failure: "first-response" as const, error: timeout.first.reason };
    }
    if (!failure || emittedText) throw error;
    return { failure, retryAfterMs, error };
  } finally {
    timeout?.clear();
  }
}

export interface TurnDiagnostics {
  onProvider?: (provider: AiProvider) => void;
}

export function createTurnCompletion(
  primary: AiProvider,
  notify: ((message: string) => void) | undefined,
  onActivity?: () => void,
  onRetry?: (error: unknown) => void,
  onProvider?: TurnDiagnostics["onProvider"]
): typeof chatCompletion {
  const attempted = new Set<string>();
  let active: ResolvedAiProvider | undefined;
  return async input => {
    onProvider?.(primary);
    if (input.probe || input.messages.some(message => message.role === "user" && message.parts?.some(part => "fileData" in part))) {
      return chatCompletion(input);
    }
    const original: AiFallbackTarget = {
      providerId: primary.id ?? "", model: input.provider.model ?? "", baseUrl: input.provider.baseUrl ?? ""
    };
    const isOriginal = (item: AiFallbackTarget) => item.providerId === original.providerId && item.model === original.model;
    let state = await readState();
    if (input.signal?.aborted) throw makeAbortedError();
    if (!state || !state.prefs.targets.some(item => !isOriginal(item))) return chatCompletion(input);
    for (;;) {
      if (input.signal?.aborted) throw makeAbortedError();
      const current = active;
      const target = current
        ? { providerId: current.id ?? "", model: current.model, baseUrl: current.baseUrl }
        : original;
      const key = aiCooldownKey(target);
      if (current && !state.prefs.targets.some(item => aiCooldownKey(item) === key)) return chatCompletion(input);
      const expanded = state.prefs.expanded === true;
      const cooldown = expanded ? state.cooldowns[key] : undefined;
      let cause: unknown;
      let reason: string;
      const coolingDown = cooldown && cooldown.cooldownUntil > Date.now();
      if (coolingDown) {
        reason = `模型冷却中（${failureLabel(cooldown.failure)}）`;
        cause = new Error(`${reason}，暂无可用备用模型，请稍后重试`);
      } else {
        onProvider?.(current ?? primary);
        const outcome = await tryModel(current ? switchProvider(input, current) : input, expanded, onActivity)
          .catch(async error => {
            if (cooldown?.failure === "first-response" && !input.signal?.aborted) await recordHealth(target, null);
            throw error;
          });
        if (!outcome.failure) {
          if (cooldown) await recordHealth(target, null);
          return outcome.result;
        }
        cause = outcome.error;
        reason = outcome.failure === "first-response" ? `模型 ${FIRST_RESPONSE_SECONDS} 秒内未响应`
          : outcome.failure === "rate-limit" ? "模型请求被限流（HTTP 429）" : "模型连续三次超时或连接中断";
        if (expanded) await recordHealth(target, outcome.failure, outcome.retryAfterMs);
        const latest = await readState();
        if (!latest || (outcome.failure !== "rate-limit" && !latest.prefs.expanded)) throw cause;
        state = latest;
      }

      if (current !== active) continue;
      for (const candidate of state.prefs.targets) {
        if (input.signal?.aborted) throw makeAbortedError();
        const candidateKey = aiCooldownKey(candidate);
        if (isOriginal(candidate) || attempted.has(candidateKey) ||
            (state.cooldowns?.[candidateKey]?.cooldownUntil ?? 0) > Date.now()) continue;
        attempted.add(candidateKey);
        const next = await resolveTarget(candidate).catch(() => null);
        if (!next) continue;
        if (input.signal?.aborted) throw makeAbortedError();
        if (current !== active) break;
        if (!coolingDown) onRetry?.(cause);
        active = { ...next, ...(input.provider.sessionId ? { sessionId: input.provider.sessionId } : {}) };
        notify?.(`${reason}，已切换至 ${next.name || "备用平台"} / ${next.model}`);
        break;
      }
      if (current === active) throw cause;
    }
  };
}
