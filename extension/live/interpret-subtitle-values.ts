export const LIVE_INTERPRET_TARGET_LANG_VALUES = [
  "zh",
  "en",
  "ja",
  "ko",
  "de",
  "fr",
  "es",
  "ru",
  "it",
  "pt",
  "tr",
  "el",
  "id",
  "ms"
] as const;

export type LiveInterpretTargetLang = (typeof LIVE_INTERPRET_TARGET_LANG_VALUES)[number];

export const LIVE_INTERPRET_TARGET_BCP47: Record<LiveInterpretTargetLang, string> = {
  zh: "zh-CN",
  en: "en-US",
  ja: "ja-JP",
  ko: "ko-KR",
  de: "de-DE",
  fr: "fr-FR",
  es: "es-ES",
  ru: "ru-RU",
  it: "it-IT",
  pt: "pt-PT",
  tr: "tr-TR",
  el: "el-GR",
  id: "id-ID",
  ms: "ms-MY"
};

export const LIVE_INTERPRET_DISPLAY_MODE_VALUES = ["auto", "translation", "bilingual"] as const;
export type InterpretSubtitleDisplayMode = (typeof LIVE_INTERPRET_DISPLAY_MODE_VALUES)[number];

export const BILINGUAL_DISPLAY_ORDER_VALUES = ["original-first", "translation-first"] as const;
export type BilingualDisplayOrder = (typeof BILINGUAL_DISPLAY_ORDER_VALUES)[number];

export const INTERPRET_SUBTITLE_SCALE_MIN = 75;
export const INTERPRET_SUBTITLE_SCALE_MAX = 150;
export const INTERPRET_SUBTITLE_SCALE_DEFAULT = 100;

export const INTERPRET_SUBTITLE_COLOR_VALUES = [
  "#ffffff",
  "#ffe135",
  "#fb7299",
  "#00aeec",
  "#4ade80",
  "#e5e7eb"
] as const;
export type InterpretSubtitleTextColor = (typeof INTERPRET_SUBTITLE_COLOR_VALUES)[number];
export const INTERPRET_SUBTITLE_COLOR_DEFAULT: InterpretSubtitleTextColor = "#ffffff";

export const INTERPRET_SUBTITLE_STROKE_VALUES = ["none", "heavy", "shadow", "angle"] as const;
export type InterpretSubtitleStrokeStyle = (typeof INTERPRET_SUBTITLE_STROKE_VALUES)[number];
export const INTERPRET_SUBTITLE_STROKE_DEFAULT: InterpretSubtitleStrokeStyle = "shadow";

export const INTERPRET_SUBTITLE_POSITION_VALUES = [
  "bottom-center",
  "bottom-left",
  "bottom-right",
  "top-center"
] as const;
export type InterpretSubtitlePositionPreset = (typeof INTERPRET_SUBTITLE_POSITION_VALUES)[number];
export const INTERPRET_SUBTITLE_POSITION_DEFAULT: InterpretSubtitlePositionPreset = "bottom-center";

export const INTERPRET_SUBTITLE_BG_OPACITY_MIN = 0;
export const INTERPRET_SUBTITLE_BG_OPACITY_MAX = 100;
export const INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT = 68;

function pickNormalizedValue<T extends string>(
  values: readonly T[],
  value: unknown,
  fallback: T
): T {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return values.find((item) => item === normalized) ?? fallback;
}

export function normalizeLiveInterpretTargetLang(
  value: unknown,
  fallback: LiveInterpretTargetLang = "zh"
): LiveInterpretTargetLang {
  return pickNormalizedValue(LIVE_INTERPRET_TARGET_LANG_VALUES, value, fallback);
}

export function normalizeInterpretDisplayMode(
  value: unknown,
  fallback: InterpretSubtitleDisplayMode = "auto"
): InterpretSubtitleDisplayMode {
  return pickNormalizedValue(LIVE_INTERPRET_DISPLAY_MODE_VALUES, value, fallback);
}

export function normalizeInterpretTextColor(value: unknown): InterpretSubtitleTextColor {
  return pickNormalizedValue(INTERPRET_SUBTITLE_COLOR_VALUES, value, INTERPRET_SUBTITLE_COLOR_DEFAULT);
}

export function normalizeInterpretStrokeStyle(value: unknown): InterpretSubtitleStrokeStyle {
  return pickNormalizedValue(INTERPRET_SUBTITLE_STROKE_VALUES, value, INTERPRET_SUBTITLE_STROKE_DEFAULT);
}

export function normalizeInterpretPositionPreset(value: unknown): InterpretSubtitlePositionPreset {
  return pickNormalizedValue(INTERPRET_SUBTITLE_POSITION_VALUES, value, INTERPRET_SUBTITLE_POSITION_DEFAULT);
}
