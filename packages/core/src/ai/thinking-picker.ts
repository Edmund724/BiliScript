import {
  resolveThinkingAdjustment,
  type ResolveThinkingInput,
  type ThinkingLevelAdjustment
} from "./thinking-profiles.js";
import {
  normalizeChatThinkingLevel,
  resolveChatThinkingLevel,
  THINKING_DEFAULT_LEVEL,
  THINKING_LEVEL_LABELS,
  type ThinkingLevel,
  type ThinkingLevelValue
} from "./thinking-levels.js";

export { THINKING_LEVEL_LABELS };
export const THINKING_ON_LABEL = "开启";
export const THINKING_DEFAULT_LABEL = THINKING_LEVEL_LABELS.default;

const SWITCH_ON_LEVEL: ThinkingLevel = "high";

export type ThinkingPickerInput = Pick<
  ThinkingLevelAdjustment,
  "availableLevels" | "switchOnly" | "requestedLevel" | "effectiveLevel"
>;

export interface ThinkingPickerEntry {
  level: ThinkingLevelValue | "inherit";
  label: string;
  effective: boolean;
  writesPreference: boolean;
}

export interface ThinkingView {
  inheritsGlobal?: boolean;
  label: string;
  entries: readonly ThinkingPickerEntry[];
  hint: string | null;
}

export function thinkingViewOf(input: ResolveThinkingInput): ThinkingView {
  const adjustment = resolveThinkingAdjustment(input);
  return {
    label: thinkingPickerLabel(adjustment),
    entries: thinkingPickerEntries(adjustment),
    hint: thinkingHint(adjustment)
  };
}

export function chatThinkingViewOf(
  { chatThinkingLevel, ...input }: ResolveThinkingInput & { chatThinkingLevel: unknown }
): ThinkingView {
  const inheritsGlobal = normalizeChatThinkingLevel(chatThinkingLevel) === null;
  const view = thinkingViewOf({ ...input, level: resolveChatThinkingLevel(input.level, chatThinkingLevel) });
  return {
    ...view,
    inheritsGlobal,
    entries: [
      { level: "inherit", label: "跟随全局", effective: false, writesPreference: !inheritsGlobal },
      ...view.entries.map(entry => inheritsGlobal ? { ...entry, writesPreference: true } : entry)
    ]
  };
}

function isSwitchCollapsed(input: ThinkingPickerInput): boolean {
  return input.switchOnly || input.availableLevels.filter((level) => level !== "off").length === 1;
}

function shownLevel(input: ThinkingPickerInput): ThinkingLevelValue {
  return input.effectiveLevel ?? input.requestedLevel;
}

export function thinkingLevelValueLabel(value: ThinkingLevelValue): string {
  return THINKING_LEVEL_LABELS[value];
}

export function thinkingPickerEntries(input: ThinkingPickerInput): ThinkingPickerEntry[] {
  const { availableLevels, switchOnly, requestedLevel } = input;
  const effective = input.effectiveLevel;
  const entries: ThinkingPickerEntry[] = [
    {
      level: THINKING_DEFAULT_LEVEL,
      label: THINKING_DEFAULT_LABEL,
      effective: effective === THINKING_DEFAULT_LEVEL,
      writesPreference: requestedLevel !== THINKING_DEFAULT_LEVEL
    }
  ];
  if (availableLevels.length === 0) {
    return entries;
  }
  const tiers = availableLevels.filter((level) => level !== "off");
  if (availableLevels.includes("off")) {
    entries.push({
      level: "off",
      label: thinkingLevelValueLabel("off"),
      effective: effective === "off",
      writesPreference: requestedLevel !== "off"
    });
  }
  if (switchOnly) {
    entries.push({
      level: SWITCH_ON_LEVEL,
      label: THINKING_ON_LABEL,
      effective: effective !== null && effective !== "off" && effective !== THINKING_DEFAULT_LEVEL,
      writesPreference: requestedLevel === "off" || requestedLevel === THINKING_DEFAULT_LEVEL
    });
    return entries;
  }
  const singleTier = tiers[0];
  if (tiers.length === 1 && singleTier !== undefined) {
    entries.push({
      level: singleTier,
      label: THINKING_ON_LABEL,
      effective: effective === singleTier,
      writesPreference: requestedLevel !== singleTier
    });
    return entries;
  }
  for (const level of tiers) {
    entries.push({
      level,
      label: THINKING_LEVEL_LABELS[level],
      effective: effective === level,
      writesPreference: level !== requestedLevel
    });
  }
  return entries;
}

export function thinkingPickerLabel(input: ThinkingPickerInput): string {
  const shown = shownLevel(input);
  if (shown === THINKING_DEFAULT_LEVEL || shown === "off") {
    return thinkingLevelValueLabel(shown);
  }
  return isSwitchCollapsed(input) ? THINKING_ON_LABEL : THINKING_LEVEL_LABELS[shown];
}

const THINKING_OFF_FALLBACK_LOW_HINT = "当前模型不支持关闭思考，已使用最低档位";
const THINKING_OFF_UNAVAILABLE_HINT = "当前模型不支持关闭思考";

export function thinkingHint(adjustment: ThinkingLevelAdjustment): string | null {
  const { requestedLevel, effectiveLevel, resolution, reason } = adjustment;
  if (requestedLevel === "off") {
    if (!resolution.offUnavailable) {
      return null;
    }
    return resolution.offFallback === "low" ? THINKING_OFF_FALLBACK_LOW_HINT : THINKING_OFF_UNAVAILABLE_HINT;
  }
  if (reason && effectiveLevel !== null) {
    return `当前模型不支持「${thinkingLevelValueLabel(requestedLevel)}」，已使用「${thinkingLevelValueLabel(effectiveLevel)}」`;
  }
  return null;
}
