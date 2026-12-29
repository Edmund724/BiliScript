import {
  DEFAULT_AI_SYSTEM_PROMPT,
  DEFAULT_PLAYER_AI_QUICK_PROMPT,
  isLegacyDefaultAiSystemPrompt,
  isLegacyDefaultPlayerAiQuickPrompt
} from "./current-default-prompts.js";
import {
  ASR_AUTO_FALLBACK_MODES,
  CHAT_FOLLOW_UP_MODES,
  CHAT_HISTORY_MAX_COUNT_OPTIONS,
  DEFAULT_SETTINGS,
  DOWNLOAD_FORMAT_VALUES,
  OVERVIEW_SUMMARY_MODES,
  READER_CONTENT_WIDTH_OPTIONS,
  READER_TABLE_DISPLAY_OPTIONS,
  VIDEO_CACHE_MAX_MB_OPTIONS,
  type AsrAutoFallbackMode,
  type ChatFollowUpMode,
  type ChatHistoryMaxCount,
  type DetachedWindowMode,
  type GeneralChatMode,
  type DownloadFormat,
  type NoteExportTarget,
  type NotePromptPreset,
  type OverviewSummaryMode,
  type PlayerAiActionMode,
  type ReaderContentWidth,
  type ReaderTableDisplay,
  type Settings,
  type SubtitleSegmentationStrategy,
  type VideoCacheMaxMb
} from "./defaults.js";
import {
  DEFAULT_NOTE_TEMPLATE,
  isDefaultNoteTemplate,
  MAX_NOTE_EXPORT_TEMPLATE_BYTES,
  MAX_OBSIDIAN_FIELD_LENGTH
} from "../notes/template-defaults.js";
import {
  BILINGUAL_DISPLAY_ORDER_VALUES,
  INTERPRET_SUBTITLE_BG_OPACITY_MAX,
  INTERPRET_SUBTITLE_BG_OPACITY_MIN,
  INTERPRET_SUBTITLE_SCALE_MAX,
  INTERPRET_SUBTITLE_SCALE_MIN,
  LIVE_INTERPRET_DISPLAY_MODE_VALUES,
  LIVE_INTERPRET_TARGET_LANG_VALUES,
  normalizeInterpretPositionPreset,
  normalizeInterpretStrokeStyle,
  normalizeInterpretTextColor,
  type BilingualDisplayOrder,
  type InterpretSubtitleDisplayMode,
  type LiveInterpretTargetLang
} from "../subtitle/interpret-subtitle-values.js";
import type { ShortcutBindings } from "../shared/shortcut-defaults.js";
export {
  normalizeReaderPalette,
  normalizeReaderTheme,
  type ReaderThemeMode
} from "../shared/reader-theme.js";

export function normalizeShortcuts(value: unknown): Partial<ShortcutBindings> {
  const out: Record<string, string> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [key, val] of Object.entries(value)) {
      if (typeof val === "string" && val.length <= 32) {
        out[key] = val;
      }
    }
  }
  return out as Partial<ShortcutBindings>;
}

export function toString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function booleanField(defaultValue = false): (value: unknown) => boolean {
  return defaultValue
    ? function (value: unknown): boolean { return value !== false; }
    : function (value: unknown): boolean { return value === true; };
}

export interface ClampedIntFieldOptions {
  min: number;
  max: number;
  fallback: number;
}

export function clampedIntField({ min, max, fallback }: ClampedIntFieldOptions): (value: unknown) => number {
  return function (value: unknown): number {
    if (value === null || value === undefined || value === "") {
      return fallback;
    }
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) {
      return fallback;
    }
    return Math.min(max, Math.max(min, Math.round(parsed)));
  };
}

const BOOL_FALSE = booleanField(false);
const BOOL_TRUE = booleanField(true);

function oneOfString<T extends string>(options: readonly T[], value: unknown, fallback: T): T {
  const normalized = toString(value).trim();
  return options.find((item) => item === normalized) ?? fallback;
}

function oneOfNumber<T extends number>(options: readonly T[], value: unknown, fallback: T): T {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }
  const parsed = Number(value);
  return options.find((item) => item === parsed) ?? fallback;
}

export const normalizeChatInputGlow = BOOL_TRUE;

export const normalizeReduceTransparency = BOOL_FALSE;

export { DOWNLOAD_FORMAT_VALUES, CHAT_HISTORY_MAX_COUNT_OPTIONS, VIDEO_CACHE_MAX_MB_OPTIONS };

export function normalizeDownloadFormat(value: unknown): DownloadFormat {
  return oneOfString(DOWNLOAD_FORMAT_VALUES, value, DEFAULT_SETTINGS.downloadFormat);
}

export function truncateUtf8ByBytes(text: string, maxBytes: number): string {
  let used = 0;
  let index = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    used += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (used > maxBytes) return text.slice(0, index).trimEnd();
    index += ch.length;
  }
  return text;
}

export function normalizeNoteExportTemplate(value: unknown): string {
  const normalized = toString(value).replace(/\r\n?/g, "\n").trim();
  if (isDefaultNoteTemplate(normalized)) {
    return DEFAULT_NOTE_TEMPLATE;
  }
  return truncateUtf8ByBytes(normalized, MAX_NOTE_EXPORT_TEMPLATE_BYTES) || DEFAULT_NOTE_TEMPLATE;
}

export function normalizeObsidianVaultName(value: unknown): string {
  return toString(value).trim().slice(0, MAX_OBSIDIAN_FIELD_LENGTH);
}

export function normalizeObsidianFolder(value: unknown): string {
  return toString(value)
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .slice(0, MAX_OBSIDIAN_FIELD_LENGTH);
}

export const MAX_NOTE_CUSTOM_PROMPT_BYTES = 4096;
export const MAX_NOTE_DOWNLOAD_SUBDIR_LENGTH = 120;

const NOTE_PROMPT_PRESETS: readonly NotePromptPreset[] = [
  "general",
  "tutorial",
  "course",
  "opinion",
  "custom"
];

export const WINDOWS_RESERVED_PATH_SEGMENT_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;

export function normalizePlayerAiActionMode(value: unknown): PlayerAiActionMode {
  if (value === "note" || value === "overview") {
    return value;
  }
  return "summary";
}

export const normalizePlayerAiAutoExportNote = BOOL_FALSE;

export function normalizeNotePromptPreset(value: unknown): NotePromptPreset {
  return oneOfString(NOTE_PROMPT_PRESETS, value, DEFAULT_SETTINGS.notePromptPreset);
}

export function normalizeNoteCustomPrompt(value: unknown): string {
  const normalized = toString(value).replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return "";
  }
  return truncateUtf8ByBytes(normalized, MAX_NOTE_CUSTOM_PROMPT_BYTES);
}

export function normalizeNoteExportTarget(value: unknown): NoteExportTarget {
  return value === "obsidian" ? "obsidian" : "download";
}

export function normalizeNoteDownloadSubdir(value: unknown): string {
  const raw = toString(value)
    .replace(/\\/g, "/")
    .replace(/[\u0000-\u001f\u007f]/g, "");
  const segments: string[] = [];
  for (const part of raw.split("/")) {
    const trimmed = part.trim();
    if (!trimmed || trimmed === "." || trimmed === "..") {
      continue;
    }
    const withoutDrive = trimmed.replace(/^[a-zA-Z]:/, "");
    const cleaned = withoutDrive
      .replace(/[<>:"|?*]/g, "")
      .replace(/\.{2,}/g, ".")
      .trim()
      .replace(/[. ]+$/g, "");
    if (!cleaned || cleaned === "." || cleaned === ".." || WINDOWS_RESERVED_PATH_SEGMENT_RE.test(cleaned)) {
      continue;
    }
    segments.push(cleaned);
  }
  let joined = segments.join("/");
  if (joined.length > MAX_NOTE_DOWNLOAD_SUBDIR_LENGTH) {
    joined = joined
      .slice(0, MAX_NOTE_DOWNLOAD_SUBDIR_LENGTH)
      .replace(/[/. ]+$/g, "")
      .split("/")
      .map((seg) => seg.trim().replace(/[. ]+$/g, ""))
      .filter((seg) => seg && seg !== "." && seg !== ".." && !WINDOWS_RESERVED_PATH_SEGMENT_RE.test(seg))
      .join("/");
  }
  return joined;
}

export const normalizeNoteIncludeKeyframes = booleanField(false);
export const normalizeNoteIncludeDateInFilename = booleanField(true);

export function parseAgentBridgeUrl(value: unknown): string | null {
  const input = toString(value).trim();
  if (!input) return null;
  try {
    const url = new URL(input);
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
    const port = Number(url.port);
    if (url.protocol !== "ws:" || !loopback || !url.port || !Number.isInteger(port) || port < 1 || port > 65535) {
      return null;
    }
    if (url.username || url.password || (url.pathname && url.pathname !== "/") || url.search || url.hash) return null;
    return `ws://127.0.0.1:${port}`;
  } catch {
    return null;
  }
}

export function normalizeAgentBridgeUrl(value: unknown): string {
  return parseAgentBridgeUrl(value) ?? DEFAULT_SETTINGS.agentBridgeUrl;
}

export const normalizeEnablePlayerAiQuickAction = booleanField(false);

export function normalizePlayerAiQuickPrompt(value: unknown): string {
  const normalized = toString(value).trim();
  if (!normalized || isLegacyDefaultPlayerAiQuickPrompt(normalized)) {
    return DEFAULT_PLAYER_AI_QUICK_PROMPT;
  }
  return normalized;
}

export const MAX_AI_SYSTEM_PROMPT_BYTES = 4096;
export const MAX_SUBTITLE_TRANSLATE_GLOSSARY_BYTES = 4096;

export function normalizeAiSystemPrompt(value: unknown): string {
  const normalized = toString(value).trim();
  if (!normalized || isLegacyDefaultAiSystemPrompt(normalized)) {
    return DEFAULT_AI_SYSTEM_PROMPT;
  }
  return truncateUtf8ByBytes(normalized, MAX_AI_SYSTEM_PROMPT_BYTES) || DEFAULT_AI_SYSTEM_PROMPT;
}

export function normalizeDefaultModel(value: unknown): string {
  return toString(value).trim();
}

export function normalizeDefaultAiModel(value: unknown): string {
  return toString(value).trim();
}

export function normalizeOverviewSummaryMode(value: unknown): OverviewSummaryMode {
  return oneOfString(OVERVIEW_SUMMARY_MODES, value, DEFAULT_SETTINGS.overviewSummaryMode);
}

export function normalizeChatFollowUpMode(value: unknown): ChatFollowUpMode {
  return oneOfString(CHAT_FOLLOW_UP_MODES, value, DEFAULT_SETTINGS.chatFollowUpMode);
}

export { normalizeLiveVoiceSpeed } from "./live-voice-speed.js";
export const normalizeLiveVoiceVolume = clampedIntField({
  min: 0,
  max: 200,
  fallback: DEFAULT_SETTINGS.liveVoiceVolume
});
export const normalizeSpeechVoiceVolume = clampedIntField({
  min: 0,
  max: 100,
  fallback: DEFAULT_SETTINGS.speechVoiceVolume
});
export const normalizeLiveVoicePriority = BOOL_TRUE;
export const normalizeLiveShareVideoAudio = BOOL_FALSE;
export const normalizeLiveGeminiNativeSearch = BOOL_FALSE;
export const normalizeLiveLowBandwidth = BOOL_FALSE;
export const normalizeEnablePlayerLiveQuickAction = BOOL_TRUE;

export function normalizeSubtitleTranslateProviderId(value: unknown): string {
  return toString(value).trim() || DEFAULT_SETTINGS.subtitleTranslateProviderId;
}

export function normalizeSubtitleTranslateModel(value: unknown): string {
  return toString(value).trim();
}

export function normalizeSubtitleTranslateGlossary(value: unknown): string {
  const normalized = toString(value).replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return "";
  }
  return truncateUtf8ByBytes(normalized, MAX_SUBTITLE_TRANSLATE_GLOSSARY_BYTES);
}

export function normalizeLiveInterpretTargetLang(value: unknown): LiveInterpretTargetLang {
  return oneOfString(LIVE_INTERPRET_TARGET_LANG_VALUES, value, DEFAULT_SETTINGS.liveInterpretTargetLang);
}

export function normalizeReaderBilingualTargetLang(value: unknown): LiveInterpretTargetLang {
  return oneOfString(LIVE_INTERPRET_TARGET_LANG_VALUES, value, DEFAULT_SETTINGS.readerBilingualTargetLang);
}

export function normalizeLiveInterpretDisplayMode(value: unknown): InterpretSubtitleDisplayMode {
  return oneOfString(LIVE_INTERPRET_DISPLAY_MODE_VALUES, value, DEFAULT_SETTINGS.liveInterpretDisplayMode);
}

export const normalizeLiveInterpretFontScale = clampedIntField({
  min: INTERPRET_SUBTITLE_SCALE_MIN,
  max: INTERPRET_SUBTITLE_SCALE_MAX,
  fallback: DEFAULT_SETTINGS.liveInterpretFontScale
});

export const normalizeLiveInterpretBlurSecondary = BOOL_FALSE;

export const normalizeLiveInterpretTextColor = normalizeInterpretTextColor;

export const normalizeLiveInterpretStrokeStyle = normalizeInterpretStrokeStyle;

export const normalizeLiveInterpretBgOpacity = clampedIntField({
  min: INTERPRET_SUBTITLE_BG_OPACITY_MIN,
  max: INTERPRET_SUBTITLE_BG_OPACITY_MAX,
  fallback: DEFAULT_SETTINGS.liveInterpretBgOpacity
});

export const normalizeLiveInterpretPositionPreset = normalizeInterpretPositionPreset;

export const normalizeLiveInterpretProportionalScale = BOOL_TRUE;

export const normalizeLiveInterpretFadeTransition = BOOL_FALSE;

export function normalizeAsrAutoFallback(value: unknown): AsrAutoFallbackMode {
  if (value === true) {
    return "always";
  }
  if (value === false) {
    return "on-demand";
  }
  return oneOfString(ASR_AUTO_FALLBACK_MODES, value, DEFAULT_SETTINGS.asrAutoFallback);
}

export function shouldAutoTranscribeOnVideoOpen(mode: unknown): boolean {
  return normalizeAsrAutoFallback(mode) === "always";
}

export function shouldAutoTranscribeOnDemand(mode: unknown): boolean {
  return normalizeAsrAutoFallback(mode) !== "manual";
}

export const normalizeWebSearchEnabled = BOOL_TRUE;

export const LIVE_CAPTION_LOCAL_PLATFORM_ID = "local-sensevoice" as const;

export function normalizeLiveCaptionPlatformId(value: unknown): string {
  const trimmed = toString(value).trim().slice(0, 128);
  return trimmed || LIVE_CAPTION_LOCAL_PLATFORM_ID;
}

export function normalizeLiveCaptionCloudConfirmedProviderId(value: unknown): string {
  return toString(value).trim().slice(0, 128);
}

export const normalizeSearchPresetsAutoActivated = BOOL_FALSE;

export { normalizeWebSearchMaxToolCalls } from "./search-mode.js";

export const normalizeAllowPaidSearchProviders = BOOL_FALSE;

export const normalizeBilingualSubtitles = BOOL_FALSE;

export const normalizeReaderFontSizeScale = clampedIntField({
  min: 70,
  max: 130,
  fallback: DEFAULT_SETTINGS.readerFontSizeScale
});

export const normalizeChatLineHeight = clampedIntField({
  min: 120,
  max: 200,
  fallback: DEFAULT_SETTINGS.chatLineHeight
});

export const normalizeChatParagraphSpacing = clampedIntField({
  min: 4,
  max: 20,
  fallback: DEFAULT_SETTINGS.chatParagraphSpacing
});

export const CUSTOM_PANEL_WIDTH_STORAGE_MIN = 300;
export const CUSTOM_PANEL_WIDTH_MIN = 400;
export const CUSTOM_PANEL_WIDTH_MAX = 960;

export const normalizeCustomPanelWidthEnabled = BOOL_FALSE;

export const normalizeCustomPanelWidth = clampedIntField({
  min: CUSTOM_PANEL_WIDTH_STORAGE_MIN,
  max: CUSTOM_PANEL_WIDTH_MAX,
  fallback: DEFAULT_SETTINGS.customPanelWidth
});

export const normalizeReaderSplitLayout = BOOL_FALSE;

export function normalizeGeneralChatMode(value: unknown): GeneralChatMode {
  return value === "window" || value === "off" ? value : DEFAULT_SETTINGS.generalChatMode;
}

export function normalizeDetachedWindowMode(value: unknown): DetachedWindowMode {
  return value === "popup" ? "popup" : "pip";
}

export function normalizeReaderContentWidth(value: unknown): ReaderContentWidth {
  return oneOfString(READER_CONTENT_WIDTH_OPTIONS, value, DEFAULT_SETTINGS.readerContentWidth);
}

export function normalizeReaderTableDisplay(value: unknown): ReaderTableDisplay {
  return oneOfString(READER_TABLE_DISPLAY_OPTIONS, value, DEFAULT_SETTINGS.readerTableDisplay);
}

export const normalizeAutoOpenReader = BOOL_FALSE;

export const normalizeShowVideoPageReaderButton = BOOL_TRUE;

export function normalizeSecondarySubtitleLang(value: unknown): string {
  const normalized = toString(value).trim();
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(normalized)) {
    return DEFAULT_SETTINGS.secondarySubtitleLang;
  }
  return normalized;
}

export function normalizeBilingualDisplayOrder(value: unknown): BilingualDisplayOrder {
  return oneOfString(BILINGUAL_DISPLAY_ORDER_VALUES, value, DEFAULT_SETTINGS.bilingualDisplayOrder);
}

const SUBTITLE_SEGMENTATION_STRATEGIES: readonly SubtitleSegmentationStrategy[] = [
  "auto",
  "rule",
  "stats",
  "off"
];

export function normalizeSubtitleSegmentationStrategy(value: unknown): SubtitleSegmentationStrategy {
  const normalized = toString(value).trim().toLowerCase();
  return SUBTITLE_SEGMENTATION_STRATEGIES.find((strategy) => strategy === normalized)
    ?? DEFAULT_SETTINGS.subtitleSegmentationStrategy;
}

export function normalizeChatHistoryMaxCount(value: unknown): ChatHistoryMaxCount {
  return oneOfNumber(CHAT_HISTORY_MAX_COUNT_OPTIONS, value, DEFAULT_SETTINGS.chatHistoryMaxCount);
}

export function normalizeVideoCacheMaxMb(value: unknown): VideoCacheMaxMb {
  return oneOfNumber(VIDEO_CACHE_MAX_MB_OPTIONS, value, DEFAULT_SETTINGS.videoCacheMaxMb);
}

export function videoCacheMaxMbToBytes(mb: VideoCacheMaxMb | number): number {
  return normalizeVideoCacheMaxMb(mb) * 1024 * 1024;
}

export type ValidationResult =
  | { ok: true }
  | { ok: false; message: string };

function isValidationRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function validateAiProviders(items: unknown[]): ValidationResult {
  const seenIds = new Set<string>();
  for (let i = 0; i < items.length; i++) {
    const rawItem = items[i];
    if (!isValidationRecord(rawItem) || !rawItem.baseUrl) {
      return { ok: false, message: "每个平台都需要填写 baseUrl" };
    }
    const baseUrl = String(rawItem.baseUrl);
    try {
      const u = new URL(baseUrl);
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return { ok: false, message: "baseUrl 必须以 http(s):// 开头（" + baseUrl + "）" };
      }
    } catch {
      return { ok: false, message: "baseUrl 格式不正确：" + baseUrl };
    }
    if (rawItem.requiresKey && !rawItem.apiKey && !rawItem.hasSavedKey) {
      return { ok: false, message: "平台「" + String(rawItem.name ?? "") + "」需要填写 API Key" };
    }
    const id = String(rawItem.id);
    if (seenIds.has(id)) {
      return { ok: false, message: "平台 id 重复，请刷新页面后重试" };
    }
    seenIds.add(id);
  }
  return { ok: true };
}

export type { Settings };
