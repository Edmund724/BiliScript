import type { ChatCompletionInput } from "./completion.js";
import type { ChatMessage, ProviderRequest } from "./types.js";
import { resolveModelLimits } from "./model-limits.js";
import { budgetScopeKey, clampToLearnedMaxTokens, DEFAULT_MAX_TOKENS } from "./output-budget.js";
import { fnv1a32 } from "../shared/text-primitives.js";
import { createLruCache } from "../shared/lru-cache.js";
import { estimateCompactPromptTokens } from "./l0-bm25.js";
import { estimateNativeVideoInputTokens } from "./youtube-native-video.js";

export interface ConversationBudgetState {
  scope?: number;
  ceiling?: number;
  fixedTokens?: number;
  baseline?: { count: number; hash: number; tokens: number };
}

const sessions = createLruCache<string, ConversationBudgetState>(128);

export function conversationBudgetState(
  provider: ProviderRequest, conversationId: string, external?: ConversationBudgetState
): ConversationBudgetState {
  const state = external ?? sessions.get(conversationId) ?? {};
  const scope = fnv1a32(JSON.stringify([conversationId, budgetScopeKey(provider), provider.protocol, provider.presetId]));
  if (scope !== state.scope) {
    state.scope = scope;
    delete state.ceiling;
    delete state.fixedTokens;
    delete state.baseline;
  }
  if (!external && conversationId) sessions.set(conversationId, state);
  return state;
}

export function conversationBudget(provider: ProviderRequest, state: ConversationBudgetState, requested?: number | null) {
  const limits = resolveModelLimits(provider);
  const windowSize = limits?.contextWindow ?? 32768;
  const output = Math.min(
    clampToLearnedMaxTokens(requested ?? DEFAULT_MAX_TOKENS, provider) ?? DEFAULT_MAX_TOKENS,
    limits?.maxTokens ?? Infinity
  );
  const reserve = Math.min(output, Math.floor(windowSize / 4));
  const inputLimit = Math.max(1, Math.floor(Math.min(windowSize * 0.95, windowSize - Math.min(1024, reserve) - 256)));
  const trigger = Math.floor(Math.min(inputLimit, (windowSize - reserve) * 0.95, state.ceiling ?? Infinity));
  return {
    trigger, background: Math.floor(trigger * 0.9), target: Math.floor(trigger * 0.6),
    inputLimit, windowSize, output, knownWindow: limits !== undefined
  };
}

const ESTIMATED_IMAGE_TOKENS = 1024;

function measureMessage(message: ChatMessage) {
  let media = 0;
  const payload = JSON.stringify(message, (key, value: unknown) => {
    if ((key === "images" && Array.isArray(value)) || key === "inlineData") {
      media += ESTIMATED_IMAGE_TOKENS * (Array.isArray(value) ? value.length : 1);
      return fnv1a32(JSON.stringify(value));
    }
    return value;
  });
  return { payload, tokens: estimateCompactPromptTokens(payload) + media };
}

export function measureRequest(
  input: ChatCompletionInput, state: ConversationBudgetState, videoDuration: number | undefined
) {
  const video = estimateNativeVideoInputTokens({
    ...(input.mediaResolution ? { mediaResolution: input.mediaResolution } : {})
  }, videoDuration);
  const definitions = JSON.stringify([input.tools, input.nativeWebSearch, input.mediaResolution, video, input.thinkingLevel]);
  let hash = fnv1a32(definitions);
  let tokens = video + estimateCompactPromptTokens(definitions);
  let fixedTokens = tokens;
  const baseline = state.baseline;
  input.messages.forEach((message, index) => {
    const part = measureMessage(message);
    hash = fnv1a32(part.payload, hash);
    tokens += part.tokens;
    if (message.role === "system") fixedTokens += part.tokens;
    if (baseline && index + 1 === baseline.count && hash === baseline.hash) tokens = baseline.tokens;
  });
  return {
    tokens,
    fixedTokens,
    record(total: number) {
      if (Number.isSafeInteger(total) && total > 0) {
        state.baseline = { count: input.messages.length, hash, tokens: total };
      }
    }
  };
}
