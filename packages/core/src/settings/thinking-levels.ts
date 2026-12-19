export const AI_THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type ThinkingLevel = (typeof AI_THINKING_LEVELS)[number];

export const THINKING_DEFAULT_LEVEL = "default";
export const AI_THINKING_LEVEL_VALUES = [THINKING_DEFAULT_LEVEL, ...AI_THINKING_LEVELS] as const;

export type ThinkingLevelValue = (typeof AI_THINKING_LEVEL_VALUES)[number];

export const OVERVIEW_THINKING_LEVEL = "off" satisfies ThinkingLevel;

export const THINKING_LEVEL_LABELS = {
  default: "默认",
  off: "关闭",
  minimal: "极低",
  low: "轻度",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "Max"
} as const satisfies Record<ThinkingLevelValue, string>;

const LEVEL_SET: ReadonlySet<string> = new Set<string>(AI_THINKING_LEVELS);
const VALUE_SET: ReadonlySet<string> = new Set<string>(AI_THINKING_LEVEL_VALUES);

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
  return typeof value === "string" && LEVEL_SET.has(value);
}

export function isThinkingLevelValue(value: unknown): value is ThinkingLevelValue {
  return typeof value === "string" && VALUE_SET.has(value);
}

export type ThinkingLevelInput = unknown;

export function normalizeThinkingLevel(value: unknown): ThinkingLevelValue {
  return isThinkingLevelValue(value) ? value : THINKING_DEFAULT_LEVEL;
}

export function normalizeChatThinkingLevel(value: unknown): ThinkingLevelValue | null {
  return isThinkingLevelValue(value) ? value : null;
}

export function resolveChatThinkingLevel(global: unknown, chat: unknown): ThinkingLevelValue {
  return normalizeChatThinkingLevel(chat) ?? normalizeThinkingLevel(global);
}
