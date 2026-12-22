import {
  DEFAULT_AI_SYSTEM_PROMPT,
  isLegacyDefaultAiSystemPrompt
} from "@biliscript/core/settings/current-default-prompts";
import { DEFAULT_SETTINGS, type KnownSettingKey, type KnownSettings, type Settings } from "@biliscript/core/settings/defaults";
import { normalizeAsrLanguage } from "@biliscript/core/settings/presets";
import { normalizeChatThinkingLevel } from "@biliscript/core/settings/thinking-levels";
import {
  CHROME_TRANSLATOR_DEFAULT_MODEL,
  CHROME_TRANSLATOR_PROVIDER_ID,
  INDEX_TRANSLATE_PROVIDER_ID,
  SILICONFLOW_TRANSLATE_PROVIDER_ID,
  normalizeIndexTranslateModel,
  normalizeSiliconFlowTranslateModel
} from "../ai/subtitle-translate-config.js";
import { withTimeout } from "@biliscript/core/shared/error-helpers";
import { supportsBrowserSidePanel } from "../shared/runtime-capabilities.js";
import {
  booleanField,
  normalizeDownloadFormat,
  normalizeNoteExportTemplate,
  normalizeObsidianVaultName,
  normalizeObsidianFolder,
  normalizePlayerAiActionMode,
  normalizePlayerAiAutoExportNote,
  normalizeNotePromptPreset,
  normalizeNoteCustomPrompt,
  normalizeNoteExportTarget,
  normalizeNoteDownloadSubdir,
  normalizeNoteIncludeKeyframes,
  normalizeNoteIncludeDateInFilename,
  normalizeAgentBridgeUrl,
  normalizeEnablePlayerAiQuickAction,
  normalizePlayerAiQuickPrompt,
  normalizeReaderTheme,
  normalizeReaderPalette,
  normalizeChatInputGlow,
  normalizeReduceTransparency,
  normalizeDefaultModel,
  normalizeDefaultAiModel,
  normalizeAiThinkingLevel,
  normalizeLiveVoiceVolume,
  normalizeLiveVoiceSpeed,
  normalizeLiveVoicePriority,
  normalizeLiveShareVideoAudio,
  normalizeSpeechVoiceVolume,
  normalizeLiveGeminiNativeSearch,
  normalizeLiveLowBandwidth,
  normalizeEnablePlayerLiveQuickAction,
  normalizeSubtitleTranslateProviderId,
  normalizeSubtitleTranslateModel,
  normalizeSubtitleTranslateGlossary,
  normalizeLiveInterpretTargetLang,
  normalizeLiveInterpretDisplayMode,
  normalizeLiveInterpretFontScale,
  normalizeLiveInterpretBlurSecondary,
  normalizeLiveInterpretTextColor,
  normalizeLiveInterpretStrokeStyle,
  normalizeLiveInterpretBgOpacity,
  normalizeLiveInterpretPositionPreset,
  normalizeLiveInterpretProportionalScale,
  normalizeLiveInterpretFadeTransition,
  normalizeAsrAutoFallback,
  normalizeWebSearchEnabled,
  normalizeWebSearchMaxToolCalls,
  normalizeSearchPresetsAutoActivated,
  normalizeAllowPaidSearchProviders,
  normalizeBilingualSubtitles,
  normalizeSecondarySubtitleLang,
  normalizeReaderBilingualTargetLang,
  normalizeBilingualDisplayOrder,
  normalizeSubtitleSegmentationStrategy,
  normalizeCustomPanelWidthEnabled,
  normalizeCustomPanelWidth,
  normalizeReaderSplitLayout,
  normalizeDetachedWindowMode,
  normalizeAutoOpenReader,
  normalizeShowVideoPageReaderButton,
  normalizeChatHistoryMaxCount,
  normalizeVideoCacheMaxMb,
  normalizeReaderFontSizeScale,
  normalizeChatLineHeight,
  normalizeChatParagraphSpacing,
  normalizeShortcuts,
  MAX_AI_SYSTEM_PROMPT_BYTES,
  truncateUtf8ByBytes,
  toString
} from "@biliscript/core/settings/validators";

function normalizeStoredAiSystemPrompt(value: unknown): string {
  const normalized = toString(value).trim();
  if (!normalized) {
    return "";
  }
  if (isLegacyDefaultAiSystemPrompt(normalized)) {
    return DEFAULT_AI_SYSTEM_PROMPT;
  }
  return truncateUtf8ByBytes(normalized, MAX_AI_SYSTEM_PROMPT_BYTES);
}

interface SettingFieldSchemaBase<K extends KnownSettingKey = KnownSettingKey> {
  readonly defaultValue: KnownSettings[K];
  readonly resetPreference?: true;
  readonly resetPreferenceValue?: KnownSettings[K];
}

export type SettingFieldSchema<K extends KnownSettingKey = KnownSettingKey> =
  | (SettingFieldSchemaBase<K> & {
      readonly kind: "passthrough";
      readonly passthrough: true;
    })
  | (SettingFieldSchemaBase<K> & {
      readonly kind: "normalize";
      readonly normalize: (value: unknown) => KnownSettings[K];
    });

type SettingSchemaTuple<K extends KnownSettingKey = KnownSettingKey> =
  | readonly [((value: unknown) => KnownSettings[K]) | null]
  | readonly [((value: unknown) => KnownSettings[K]) | null, true | KnownSettings[K]];

const boolFalse = booleanField(false);
const trimId = (value: unknown): string => String(value || "").trim();

const SETTINGS_SCHEMA_SPECS = {
  downloadFormat: [normalizeDownloadFormat, true],
  includeDateInFilename: [null, true],
  enablePlayerAiQuickAction: [normalizeEnablePlayerAiQuickAction, true],
  aiBtnDefaultOnMigrated: [null],
  playerAiQuickPrompt: [normalizePlayerAiQuickPrompt],
  includeTimestampInBody: [null, true],
  enableDebugLogs: [null, true],
  enableAgentBridge: [boolFalse],
  agentBridgeUrl: [normalizeAgentBridgeUrl],
  readerTheme: [normalizeReaderTheme, true],
  readerThemeUserSet: [boolFalse, true],
  readerPalette: [normalizeReaderPalette, true],
  chatInputGlow: [normalizeChatInputGlow, true],
  reduceTransparency: [normalizeReduceTransparency, true],
  aiSystemPrompt: [normalizeStoredAiSystemPrompt],
  defaultModel: [normalizeDefaultModel],
  defaultAiModel: [normalizeDefaultAiModel],
  aiThinkingLevel: [normalizeAiThinkingLevel],
  chatThinkingLevel: [normalizeChatThinkingLevel],
  enableCostGuard: [boolFalse, true],
  activeAsrProviderId: [trimId],
  activeLiveProviderId: [trimId],
  liveVoiceVolume: [normalizeLiveVoiceVolume, true],
  liveVoiceSpeed: [normalizeLiveVoiceSpeed, true],
  speechVoiceVolume: [normalizeSpeechVoiceVolume, true],
  liveVoicePriority: [normalizeLiveVoicePriority, true],
  liveShareVideoAudio: [normalizeLiveShareVideoAudio, true],
  liveGeminiNativeSearch: [normalizeLiveGeminiNativeSearch],
  liveLowBandwidth: [normalizeLiveLowBandwidth],
  enablePlayerLiveQuickAction: [normalizeEnablePlayerLiveQuickAction, true],
  subtitleTranslateProviderId: [normalizeSubtitleTranslateProviderId],
  subtitleTranslateModel: [normalizeSubtitleTranslateModel],
  subtitleTranslateGlossary: [normalizeSubtitleTranslateGlossary],
  liveInterpretTargetLang: [normalizeLiveInterpretTargetLang],
  liveInterpretDisplayMode: [normalizeLiveInterpretDisplayMode, true],
  liveInterpretFontScale: [normalizeLiveInterpretFontScale, true],
  liveInterpretBlurSecondary: [normalizeLiveInterpretBlurSecondary, true],
  liveInterpretTextColor: [normalizeLiveInterpretTextColor, true],
  liveInterpretStrokeStyle: [normalizeLiveInterpretStrokeStyle, true],
  liveInterpretBgOpacity: [normalizeLiveInterpretBgOpacity, true],
  liveInterpretPositionPreset: [normalizeLiveInterpretPositionPreset, true],
  liveInterpretProportionalScale: [normalizeLiveInterpretProportionalScale, true],
  liveInterpretFadeTransition: [normalizeLiveInterpretFadeTransition, true],
  asrAutoFallback: [normalizeAsrAutoFallback],
  ocrEnabled: [boolFalse],
  asrLanguage: [normalizeAsrLanguage],
  asrSiliconFlowPreBillingDismissed: [boolFalse],
  asrSiliconFlowPaidConfirmed: [boolFalse],
  activeSearchProviderId: [trimId],
  webSearchEnabled: [normalizeWebSearchEnabled],
  webSearchMaxToolCalls: [normalizeWebSearchMaxToolCalls],
  allowPaidSearchProviders: [normalizeAllowPaidSearchProviders],
  searchPresetsAutoActivated: [normalizeSearchPresetsAutoActivated],
  bilingualSubtitles: [normalizeBilingualSubtitles, true],
  secondarySubtitleLang: [normalizeSecondarySubtitleLang, true],
  readerBilingualTargetLang: [normalizeReaderBilingualTargetLang, true],
  bilingualDisplayOrder: [normalizeBilingualDisplayOrder, true],
  subtitleSegmentationStrategy: [normalizeSubtitleSegmentationStrategy, true],
  readerFontSizeScale: [normalizeReaderFontSizeScale, true],
  chatLineHeight: [normalizeChatLineHeight, true],
  chatParagraphSpacing: [normalizeChatParagraphSpacing, true],
  customPanelWidthEnabled: [normalizeCustomPanelWidthEnabled, true],
  customPanelWidth: [normalizeCustomPanelWidth, true],
  readerSplitLayout: [normalizeReaderSplitLayout, true],
  showReaderThemeButton: [booleanField(true), true],
  showReaderDetachButton: [booleanField(true), true],
  detachedWindowMode: [normalizeDetachedWindowMode, true],
  autoOpenReader: [normalizeAutoOpenReader, true],
  showVideoPageReaderButton: [normalizeShowVideoPageReaderButton, true],
  timestampSeekAutoPlay: [booleanField(true), true],
  chatHistoryMaxCount: [normalizeChatHistoryMaxCount],
  videoCacheMaxMb: [normalizeVideoCacheMaxMb],
  enableExtraPlaybackRates: [boolFalse, true],
  enableWatchLaterRemoveButton: [boolFalse, true],
  enableEnhancedPlayerSubtitles: [booleanField(true), true],
  noteExportTemplate: [normalizeNoteExportTemplate],
  obsidianVaultName: [normalizeObsidianVaultName],
  obsidianFolder: [normalizeObsidianFolder],
  playerAiActionMode: [normalizePlayerAiActionMode, true],
  playerAiAutoExportNote: [normalizePlayerAiAutoExportNote, true],
  notePromptPreset: [normalizeNotePromptPreset, true],
  noteCustomPrompt: [normalizeNoteCustomPrompt],
  noteExportTarget: [normalizeNoteExportTarget, true],
  noteDownloadSubdir: [normalizeNoteDownloadSubdir],
  noteIncludeKeyframes: [normalizeNoteIncludeKeyframes, true],
  noteIncludeDateInFilename: [normalizeNoteIncludeDateInFilename, true],
  autoGenerateOverview: [booleanField(true), true],
  overviewAiSummary: [booleanField(true), true],
  overviewAiChapters: [booleanField(true), true],
  summaryIncludeComments: [boolFalse, true],
  summaryIncludeDanmaku: [boolFalse, true],
  shortcuts: [normalizeShortcuts]
} as const satisfies { readonly [K in KnownSettingKey]: SettingSchemaTuple<K> };

type SettingsSchemaSpecs = typeof SETTINGS_SCHEMA_SPECS;

export type PassthroughSettingKey = {
  [K in KnownSettingKey]: SettingsSchemaSpecs[K][0] extends null ? K : never;
}[KnownSettingKey];

export type NormalizableSettingKey = Exclude<KnownSettingKey, PassthroughSettingKey>;

export type DefaultPreferenceKey = {
  [K in KnownSettingKey]: SettingsSchemaSpecs[K] extends readonly [unknown, unknown] ? K : never;
}[KnownSettingKey];

export type DefaultPreferencePatch = Pick<KnownSettings, DefaultPreferenceKey>;

function buildSettingFieldSchema<K extends KnownSettingKey>(
  key: K,
  spec: SettingSchemaTuple<K>
): SettingFieldSchema<K> {
  const [normalize, reset] = spec;
  const resetFields: Pick<SettingFieldSchemaBase<K>, "resetPreference" | "resetPreferenceValue"> =
    reset === true
      ? { resetPreference: true }
      : reset !== undefined
        ? { resetPreferenceValue: reset }
        : {};
  if (normalize) {
    return {
      kind: "normalize",
      defaultValue: DEFAULT_SETTINGS[key],
      normalize,
      ...resetFields
    };
  }
  return {
    kind: "passthrough",
    defaultValue: DEFAULT_SETTINGS[key],
    passthrough: true,
    ...resetFields
  };
}

type SettingsSchemaMap = { readonly [K in KnownSettingKey]: SettingFieldSchema<K> };

function buildSettingsSchema(): SettingsSchemaMap {
  const specs: { readonly [K in KnownSettingKey]: SettingSchemaTuple<K> } = SETTINGS_SCHEMA_SPECS;
  const buildEntry = <K extends KnownSettingKey>(key: K): readonly [K, SettingFieldSchema<K>] => [
    key,
    buildSettingFieldSchema(key, specs[key])
  ];
  const entries = (Object.keys(specs) as KnownSettingKey[]).map(buildEntry);
  return Object.freeze(Object.fromEntries(entries) as SettingsSchemaMap);
}

export const SETTINGS_SCHEMA: SettingsSchemaMap = buildSettingsSchema();

const SETTINGS_SCHEMA_ENTRIES = Object.entries(SETTINGS_SCHEMA) as Array<
  [KnownSettingKey, SettingFieldSchema]
>;

const SETTINGS_PASSTHROUGH_LIST: PassthroughSettingKey[] = [];
const SETTINGS_NORMALIZER_ENTRIES: Array<[NormalizableSettingKey, (value: unknown) => unknown]> = [];
for (const [key, entry] of SETTINGS_SCHEMA_ENTRIES) {
  if (entry.kind === "passthrough") {
    SETTINGS_PASSTHROUGH_LIST.push(key as PassthroughSettingKey);
  } else {
    SETTINGS_NORMALIZER_ENTRIES.push([key as NormalizableSettingKey, entry.normalize]);
  }
}

export const SETTINGS_PASSTHROUGH_KEYS: readonly PassthroughSettingKey[] = Object.freeze(
  SETTINGS_PASSTHROUGH_LIST
);

export const SETTINGS_FIELD_NORMALIZERS: {
  readonly [K in NormalizableSettingKey]: (value: unknown) => Settings[K];
} = Object.freeze(
  Object.fromEntries(SETTINGS_NORMALIZER_ENTRIES) as {
    readonly [K in NormalizableSettingKey]: (value: unknown) => Settings[K];
  }
);

export const SETTINGS_NORMALIZER_KEYS: readonly string[] = Object.freeze(
  SETTINGS_NORMALIZER_ENTRIES.map(([key]) => key)
);

const SETTINGS_STORAGE_KEYS = new Set<string>(Object.keys(SETTINGS_SCHEMA));

export function normalizeSettingField<K extends KnownSettingKey>(
  key: K,
  value: unknown
): KnownSettings[K] {
  const schema = SETTINGS_SCHEMA[key];
  if (schema.kind === "normalize") {
    return schema.normalize(value);
  }
  if (typeof schema.defaultValue === "boolean") {
    return (schema.defaultValue ? value !== false : value === true) as KnownSettings[K];
  }
  return (value === undefined ? schema.defaultValue : value) as KnownSettings[K];
}

export function buildDefaultPreferencePatch(): DefaultPreferencePatch {
  const patch: Record<string, unknown> = {};
  for (const [key, entry] of SETTINGS_SCHEMA_ENTRIES) {
    const val = entry.resetPreferenceValue !== undefined
      ? entry.resetPreferenceValue
      : entry.resetPreference
        ? entry.defaultValue
        : undefined;
    if (val !== undefined) {
      patch[key] = Array.isArray(val) ? [...val] : val && typeof val === "object" ? { ...val } : val;
    }
  }
  return patch as DefaultPreferencePatch;
}

function applySubtitleTranslateModelNormalization(target: Record<string, unknown>): void {
  if (!("subtitleTranslateModel" in target)) {
    return;
  }
  if (target.subtitleTranslateProviderId === INDEX_TRANSLATE_PROVIDER_ID) {
    target.subtitleTranslateModel = normalizeIndexTranslateModel(target.subtitleTranslateModel);
  } else if (target.subtitleTranslateProviderId === SILICONFLOW_TRANSLATE_PROVIDER_ID) {
    target.subtitleTranslateModel = normalizeSiliconFlowTranslateModel(target.subtitleTranslateModel);
  } else if (target.subtitleTranslateProviderId === CHROME_TRANSLATOR_PROVIDER_ID) {
    target.subtitleTranslateModel = CHROME_TRANSLATOR_DEFAULT_MODEL;
  }
}

export const SYNC_SETTINGS_READ_DEFAULTS: Readonly<Record<string, unknown>> = Object.freeze({
  ...DEFAULT_SETTINGS,
  noteIncludeDateInFilename: null,
  readerBilingualTargetLang: null,
  overviewAiQuotes: null
});

function applyLegacySettingFallbacks(
  target: Record<string, unknown>,
  source: Record<string, unknown>
): void {
  if (source.noteIncludeDateInFilename == null && typeof source.includeDateInFilename === "boolean") {
    target.noteIncludeDateInFilename = source.includeDateInFilename;
  }
  if (
    source.readerBilingualTargetLang == null &&
    typeof source.liveInterpretTargetLang === "string" &&
    source.liveInterpretTargetLang.trim()
  ) {
    target.readerBilingualTargetLang = source.liveInterpretTargetLang;
  }
  if (
    source.overviewAiSummary === false &&
    source.overviewAiChapters === false &&
    source.overviewAiQuotes === true
  ) {
    target.overviewAiSummary = true;
  }
  delete target.overviewAiQuotes;
}

export function normalizeSettings(merged: Record<string, unknown>): Settings {
  const source: Record<string, unknown> = { ...merged };
  applyLegacySettingFallbacks(source, source);
  const normalized: Record<string, unknown> = { ...source };
  for (const [key, normalizeField] of SETTINGS_NORMALIZER_ENTRIES) {
    normalized[key] = normalizeField(source[key]);
  }
  applySubtitleTranslateModelNormalization(normalized);
  if (
    normalized.customPanelWidthEnabled !== true &&
    normalized.customPanelWidth !== DEFAULT_SETTINGS.customPanelWidth
  ) {
    normalized.customPanelWidthEnabled = true;
  }
  return normalized as Settings;
}

export function mergeSettingsWithDefaults(raw: Record<string, unknown>): Settings {
  const merged: Record<string, unknown> = { ...DEFAULT_SETTINGS, ...raw };
  applyLegacySettingFallbacks(merged, raw);
  return normalizeSettings(merged);
}

function isKnownSettingKey(key: string): key is KnownSettingKey {
  return SETTINGS_STORAGE_KEYS.has(key);
}

export function normalizeSettingsPatch(settings: unknown): Partial<KnownSettings> {
  const entries = settings && typeof settings === "object" ? Object.entries(settings) : [];
  const normalized: Record<string, unknown> = {};
  for (const [key, value] of entries) {
    if (value === undefined || !isKnownSettingKey(key)) {
      continue;
    }
    const schema = SETTINGS_SCHEMA[key];
    normalized[key] = schema.kind === "passthrough" ? value : schema.normalize(value);
  }
  const hasEntry = (key: string, value: unknown): boolean =>
    entries.some(([entryKey, entryValue]) => entryKey === key && entryValue === value);
  if (
    hasEntry("overviewAiQuotes", true) &&
    hasEntry("overviewAiSummary", false) &&
    hasEntry("overviewAiChapters", false)
  ) {
    normalized.overviewAiSummary = true;
  }
  applySubtitleTranslateModelNormalization(normalized);
  return normalized as Partial<KnownSettings>;
}

export function getMergedSettings(timeoutMs = 5000): Promise<Settings> {
  return readMergedSettings(timeoutMs).catch(() => mergeSettingsWithDefaults({}));
}

export async function readMergedSettings(timeoutMs: number): Promise<Settings> {
  const syncSettings = await withTimeout(
    chrome.storage.sync.get(SYNC_SETTINGS_READ_DEFAULTS),
    timeoutMs,
    new Error("storage timeout")
  );

  return mergeSettingsWithDefaults(syncSettings);
}

export function stripUnsupportedRuntimeSettingsPatch<T extends Partial<KnownSettings>>(
  patch: T
): Omit<T, "readerSplitLayout"> | T {
  const supported = { ...patch };
  if (!supportsBrowserSidePanel()) delete supported.readerSplitLayout;
  return supported;
}

export async function saveSettings(settings: unknown): Promise<void> {
  const patch = stripUnsupportedRuntimeSettingsPatch(normalizeSettingsPatch(settings));
  if (Object.keys(patch).length === 0) {
    return;
  }
  await chrome.storage.sync.set(patch);
}
