export const LIVE_INTERPRET_TARGET_LANG_OPTIONS = [
  { value: "zh", label: "中文" },
  { value: "en", label: "English" },
  { value: "ja", label: "日语" },
  { value: "ko", label: "韩语" },
  { value: "de", label: "德语" },
  { value: "fr", label: "法语" },
  { value: "es", label: "西班牙语" },
  { value: "ru", label: "俄语" },
  { value: "it", label: "意大利语" },
  { value: "pt", label: "葡萄牙语" },
  { value: "tr", label: "土耳其语" },
  { value: "el", label: "希腊语" },
  { value: "id", label: "印尼语" },
  { value: "ms", label: "马来语" }
] as const;

export type LiveInterpretTargetLang = (typeof LIVE_INTERPRET_TARGET_LANG_OPTIONS)[number]["value"];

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

export const LIVE_INTERPRET_DISPLAY_MODE_OPTIONS = [
  { value: "auto", label: "自动" },
  { value: "translation", label: "仅译文" },
  { value: "bilingual", label: "双语" }
] as const;
export type InterpretSubtitleDisplayMode = (typeof LIVE_INTERPRET_DISPLAY_MODE_OPTIONS)[number]["value"];

export const BILINGUAL_DISPLAY_ORDER_OPTIONS = [
  { value: "original-first", label: "主轨/原文在上" },
  { value: "translation-first", label: "副轨/译文在上" }
] as const;
export type BilingualDisplayOrder = (typeof BILINGUAL_DISPLAY_ORDER_OPTIONS)[number]["value"];

export const LIVE_INTERPRET_LATIN_TARGET_LANGS = new Set<LiveInterpretTargetLang>([
  "en", "fr", "de", "es", "it", "pt", "tr", "id", "ms"
]);

export const INTERPRET_SUBTITLE_SCALE_STEPS = [
  75, 80, 90, 100, 110, 120, 130, 140, 150
] as const;

export const INTERPRET_SUBTITLE_SCALE_MIN = 75;
export const INTERPRET_SUBTITLE_SCALE_MAX = 150;
export const INTERPRET_SUBTITLE_SCALE_DEFAULT = 100;

export const INTERPRET_SUBTITLE_SCALE_PRESETS = [
  { value: 75, label: "超小" },
  { value: 85, label: "较小" },
  { value: 100, label: "适中" },
  { value: 120, label: "较大" },
  { value: 140, label: "超大" },
  { value: 150, label: "特大" }
] as const;

export const INTERPRET_SUBTITLE_COLOR_OPTIONS = [
  { value: "#ffffff", label: "白色" },
  { value: "#ffe135", label: "黄色" },
  { value: "#fb7299", label: "粉色" },
  { value: "#00aeec", label: "天蓝" },
  { value: "#4ade80", label: "绿色" },
  { value: "#e5e7eb", label: "浅灰" }
] as const;
export type InterpretSubtitleTextColor = (typeof INTERPRET_SUBTITLE_COLOR_OPTIONS)[number]["value"];
export const INTERPRET_SUBTITLE_COLOR_DEFAULT: InterpretSubtitleTextColor = "#ffffff";

export const INTERPRET_SUBTITLE_STROKE_OPTIONS = [
  { value: "none", label: "无描边" },
  { value: "heavy", label: "重墨" },
  { value: "shadow", label: "投影" },
  { value: "angle", label: "45°投影" }
] as const;
export type InterpretSubtitleStrokeStyle = (typeof INTERPRET_SUBTITLE_STROKE_OPTIONS)[number]["value"];
export const INTERPRET_SUBTITLE_STROKE_DEFAULT: InterpretSubtitleStrokeStyle = "shadow";

export const INTERPRET_SUBTITLE_POSITION_OPTIONS = [
  { value: "bottom-center", label: "底部居中" },
  { value: "bottom-left", label: "左下角" },
  { value: "bottom-right", label: "右下角" },
  { value: "top-center", label: "顶部居中" }
] as const;
export type InterpretSubtitlePositionPreset = (typeof INTERPRET_SUBTITLE_POSITION_OPTIONS)[number]["value"];
export const INTERPRET_SUBTITLE_POSITION_DEFAULT: InterpretSubtitlePositionPreset = "bottom-center";

export const INTERPRET_SUBTITLE_BG_OPACITY_MIN = 0;
export const INTERPRET_SUBTITLE_BG_OPACITY_MAX = 100;
export const INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT = 68;

export function normalizeLiveInterpretTargetLang(
  value: unknown,
  fallback: LiveInterpretTargetLang = "zh"
): LiveInterpretTargetLang {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (
    LIVE_INTERPRET_TARGET_LANG_OPTIONS.find((opt) => opt.value === normalized)?.value ?? fallback
  );
}

export function normalizeInterpretDisplayMode(
  value: unknown,
  fallback: InterpretSubtitleDisplayMode = "auto"
): InterpretSubtitleDisplayMode {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (
    LIVE_INTERPRET_DISPLAY_MODE_OPTIONS.find((opt) => opt.value === normalized)?.value ?? fallback
  );
}

export function normalizeInterpretTextColor(value: unknown): InterpretSubtitleTextColor {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (
    INTERPRET_SUBTITLE_COLOR_OPTIONS.find((opt) => opt.value === normalized)?.value ??
    INTERPRET_SUBTITLE_COLOR_DEFAULT
  );
}

export function normalizeInterpretStrokeStyle(value: unknown): InterpretSubtitleStrokeStyle {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (
    INTERPRET_SUBTITLE_STROKE_OPTIONS.find((opt) => opt.value === normalized)?.value ??
    INTERPRET_SUBTITLE_STROKE_DEFAULT
  );
}

export function normalizeInterpretPositionPreset(value: unknown): InterpretSubtitlePositionPreset {
  const normalized = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (
    INTERPRET_SUBTITLE_POSITION_OPTIONS.find((opt) => opt.value === normalized)?.value ??
    INTERPRET_SUBTITLE_POSITION_DEFAULT
  );
}

export function normalizeInterpretBgOpacity(value: unknown): number {
  if (value === null || value === undefined || value === "") {
    return INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT;
  }
  return Math.min(
    INTERPRET_SUBTITLE_BG_OPACITY_MAX,
    Math.max(INTERPRET_SUBTITLE_BG_OPACITY_MIN, Math.round(parsed))
  );
}

export function normalizeInterpretFontScale(value: unknown): number {
  if (value === null || value === undefined || value === "") {
    return INTERPRET_SUBTITLE_SCALE_DEFAULT;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return INTERPRET_SUBTITLE_SCALE_DEFAULT;
  }
  return Math.min(
    INTERPRET_SUBTITLE_SCALE_MAX,
    Math.max(INTERPRET_SUBTITLE_SCALE_MIN, Math.round(parsed))
  );
}

export function stepInterpretFontScale(current: number, direction: -1 | 1): number {
  const normalized = normalizeInterpretFontScale(current);
  if (direction < 0) {
    for (let i = INTERPRET_SUBTITLE_SCALE_STEPS.length - 1; i >= 0; i -= 1) {
      if (INTERPRET_SUBTITLE_SCALE_STEPS[i] < normalized) {
        return INTERPRET_SUBTITLE_SCALE_STEPS[i];
      }
    }
    return INTERPRET_SUBTITLE_SCALE_MIN;
  }
  for (let i = 0; i < INTERPRET_SUBTITLE_SCALE_STEPS.length; i += 1) {
    if (INTERPRET_SUBTITLE_SCALE_STEPS[i] > normalized) {
      return INTERPRET_SUBTITLE_SCALE_STEPS[i];
    }
  }
  return INTERPRET_SUBTITLE_SCALE_MAX;
}
