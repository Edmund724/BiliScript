import {
  INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT,
  INTERPRET_SUBTITLE_BG_OPACITY_MAX,
  INTERPRET_SUBTITLE_BG_OPACITY_MIN,
  INTERPRET_SUBTITLE_COLOR_DEFAULT,
  INTERPRET_SUBTITLE_POSITION_DEFAULT,
  INTERPRET_SUBTITLE_SCALE_DEFAULT,
  INTERPRET_SUBTITLE_SCALE_MAX,
  INTERPRET_SUBTITLE_SCALE_MIN,
  INTERPRET_SUBTITLE_STROKE_DEFAULT,
  LIVE_INTERPRET_TARGET_BCP47,
  normalizeInterpretDisplayMode,
  normalizeInterpretPositionPreset,
  normalizeInterpretStrokeStyle,
  normalizeInterpretTextColor,
  normalizeLiveInterpretTargetLang,
  type BilingualDisplayOrder,
  type InterpretSubtitleDisplayMode,
  type InterpretSubtitlePositionPreset,
  type InterpretSubtitleStrokeStyle,
  type InterpretSubtitleTextColor,
  type LiveInterpretTargetLang
} from "../subtitle/interpret-subtitle-values.js";

export {
  INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT,
  INTERPRET_SUBTITLE_BG_OPACITY_MAX,
  INTERPRET_SUBTITLE_BG_OPACITY_MIN,
  INTERPRET_SUBTITLE_COLOR_DEFAULT,
  INTERPRET_SUBTITLE_POSITION_DEFAULT,
  INTERPRET_SUBTITLE_SCALE_DEFAULT,
  INTERPRET_SUBTITLE_SCALE_MAX,
  INTERPRET_SUBTITLE_SCALE_MIN,
  INTERPRET_SUBTITLE_STROKE_DEFAULT,
  LIVE_INTERPRET_TARGET_BCP47,
  normalizeInterpretDisplayMode,
  normalizeInterpretPositionPreset,
  normalizeInterpretStrokeStyle,
  normalizeInterpretTextColor,
  normalizeLiveInterpretTargetLang,
  type BilingualDisplayOrder,
  type InterpretSubtitleDisplayMode,
  type InterpretSubtitlePositionPreset,
  type InterpretSubtitleStrokeStyle,
  type InterpretSubtitleTextColor,
  type LiveInterpretTargetLang
};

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

export const LIVE_INTERPRET_DISPLAY_MODE_OPTIONS = [
  { value: "auto", label: "自动" },
  { value: "translation", label: "仅译文" },
  { value: "bilingual", label: "双语" }
] as const;

export const BILINGUAL_DISPLAY_ORDER_OPTIONS = [
  { value: "original-first", label: "主轨/原文在上" },
  { value: "translation-first", label: "副轨/译文在上" }
] as const;

export const LIVE_INTERPRET_LATIN_TARGET_LANGS = new Set<LiveInterpretTargetLang>([
  "en", "fr", "de", "es", "it", "pt", "tr", "id", "ms"
]);

export const INTERPRET_SUBTITLE_SCALE_STEPS = [
  75, 80, 90, 100, 110, 120, 130, 140, 150
] as const;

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

export const INTERPRET_SUBTITLE_STROKE_OPTIONS = [
  { value: "none", label: "无描边" },
  { value: "heavy", label: "重墨" },
  { value: "shadow", label: "投影" },
  { value: "angle", label: "45°投影" }
] as const;

export const INTERPRET_SUBTITLE_POSITION_OPTIONS = [
  { value: "bottom-center", label: "底部居中" },
  { value: "bottom-left", label: "左下角" },
  { value: "bottom-right", label: "右下角" },
  { value: "top-center", label: "顶部居中" }
] as const;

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
      const step = INTERPRET_SUBTITLE_SCALE_STEPS[i];
      if (step !== undefined && step < normalized) {
        return step;
      }
    }
    return INTERPRET_SUBTITLE_SCALE_MIN;
  }
  for (const step of INTERPRET_SUBTITLE_SCALE_STEPS) {
    if (step > normalized) {
      return step;
    }
  }
  return INTERPRET_SUBTITLE_SCALE_MAX;
}
