import {
  resolveThinkingAdjustment,
  type ResolveThinkingInput,
  type ThinkingLevelAdjustment
} from "./thinking-profiles.js";
import {
  AI_THINKING_LEVELS,
  isThinkingLevel,
  normalizeThinkingLevel,
  type ThinkingLevel
} from "../settings/thinking-levels.js";

const MEDIUM_RANK = AI_THINKING_LEVELS.indexOf("medium");

export interface OverviewDeepThinkingInput {
  chatThinkingLevel: unknown;
  provider: {
    presetId?: string | undefined;
    baseUrl?: string | undefined;
    model?: string | undefined;
  };
  stream?: boolean;
  declaredThinkingLevels?: readonly ThinkingLevel[];
}

function rank(level: ThinkingLevel): number {
  return AI_THINKING_LEVELS.indexOf(level);
}

function providerInput({
  provider,
  stream = true,
  declaredThinkingLevels
}: OverviewDeepThinkingInput): Omit<ResolveThinkingInput, "level"> {
  return {
    ...(provider.presetId !== undefined ? { presetId: provider.presetId } : {}),
    ...(provider.baseUrl !== undefined ? { baseUrl: provider.baseUrl } : {}),
    model: provider.model ?? "",
    stream,
    ...(declaredThinkingLevels !== undefined ? { declaredThinkingLevels } : {})
  };
}

export function resolveOverviewDeepThinkingLevel(input: OverviewDeepThinkingInput): ThinkingLevel {
  const base = providerInput(input);
  const chatLevel = normalizeThinkingLevel(input.chatThinkingLevel);
  const chat: ThinkingLevelAdjustment = resolveThinkingAdjustment({ ...base, level: chatLevel });
  const actual = chat.effectiveLevel !== null ? chat.effectiveLevel : chatLevel;
  if (isThinkingLevel(actual) && rank(actual) >= MEDIUM_RANK) return actual;
  const available = chat.availableLevels.filter(isThinkingLevel);
  const eligible = available.filter((level) => rank(level) >= MEDIUM_RANK);
  const selected = eligible[0] ?? [...available].reverse().find((level) => level !== "off");
  return selected ?? "medium";
}
