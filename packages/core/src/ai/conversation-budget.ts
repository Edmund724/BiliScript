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
  segmentId?: string;
  ceiling?: number;
  fixedTokens?: number;
  baseline?: { count: number; hash: number; tokens: number };
}

const sessions = createLruCache<string, ConversationBudgetState>(128);
const generalCeilings = createLruCache<number, number>(32);

export function conversationScopeKey(conversationId: string, segmentId: string | undefined) {
  return segmentId ? JSON.stringify([conversationId, segmentId]) : conversationId;
}

export function conversationBudgetState(
  provider: ProviderRequest, conversationId: string, external?: ConversationBudgetState, segmentId?: string
): ConversationBudgetState {
  const key = conversationScopeKey(conversationId, segmentId);
  const state = external ?? sessions.get(key) ?? {};
  const scope = fnv1a32(JSON.stringify([conversationId, budgetScopeKey(provider), provider.protocol, provider.presetId]));
  if (scope !== state.scope || segmentId !== state.segmentId) {
    delete state.fixedTokens;
    delete state.baseline;
  }
  if (scope !== state.scope) {
    state.scope = scope;
    delete state.ceiling;
  }
  if (segmentId) {
    state.segmentId = segmentId;
    const ceiling = generalCeilings.get(scope);
    if (ceiling) state.ceiling = Math.min(state.ceiling ?? Infinity, ceiling);
  } else delete state.segmentId;
  if (!external && conversationId) sessions.set(key, state);
  return state;
}

export function tightenConversationBudget(state: ConversationBudgetState, trigger: number, tokens: number) {
  state.ceiling = Math.max(1, Math.floor(Math.min(trigger, tokens * 0.8)));
  if (state.segmentId && state.scope !== undefined) generalCeilings.set(state.scope, state.ceiling);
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
  const background = state.segmentId
    ? Math.min(trigger, Math.floor((windowSize - reserve) * 0.6))
    : Math.floor(trigger * 0.9);
  return {
    trigger, background, target: state.segmentId ? Math.floor(background * 0.2) : Math.floor(trigger * 0.6),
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
