import { AGENT_BRIDGE_ORIGIN_PATTERN } from "../../agent-bridge/protocol.js";
import { DEFAULT_SETTINGS, type DetachedWindowMode, type KnownSettingKey, type KnownSettings } from "../../core/defaults.js";
import { requestProviderOriginsViaBackground } from "../../core/host-permissions.js";
import { normalizeSettingField } from "../../core/settings-store.js";
import { state } from "../../core/state.js";
import { normalizeReaderTheme } from "../../core/validators.js";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import {
  applyLiveAudioSettings,
  persistLiveAudioSettings
} from "../../live/live-audio-settings.js";
import {
  applyChatDisplaySettings,
  CHAT_DISPLAY_SLIDER_SPECS,
  persistChatDisplaySettings
} from "../../reader/chat-display-settings.js";
import {
  applyChatInputGlow,
  applyReadingViewPresentation,
  applyReadingViewTypography,
  applyReduceTransparency
} from "../../reader/presentation.js";
import {
  resolveEffectiveTheme,
  resolveReaderThemeMode,
  writeThemeSnapshot
} from "../../shared/host-theme.js";
import type { SaveSettingsResponse } from "../../shared/messaging-protocol.js";
import { syncToggleSwitch } from "../toggle-switch.js";
import { withReader } from "../reader-gate.js";
import type { SettingsElements } from "./elements.js";

export interface ScalarBindingRuntimeHooks {
  onAgentBridgeSaved?: (val: boolean, elements: SettingsElements) => void;
  onAsrAutoFallbackSaved?: (val: boolean, elements: SettingsElements) => void;
  onDetachedWindowModeChanged?: (val: DetachedWindowMode, elements: SettingsElements) => void;
  onDownloadsPermissionNeeded?: (elements: SettingsElements) => Promise<void> | void;
}

export type KnownSettingsPatch = Partial<KnownSettings>;

export type ScalarFieldPersist = (patch: KnownSettingsPatch) => Promise<SaveSettingsResponse>;

export const persistLiveAudioField: ScalarFieldPersist = (patch) =>
  persistLiveAudioSettings(patch);

export const persistChatDisplayField: ScalarFieldPersist = (patch) =>
  persistChatDisplaySettings(patch);

export const persistAgentBridgeEnabledField: ScalarFieldPersist = async (patch) => {
  if (patch.enableAgentBridge === true) {
    const permission = await requestProviderOriginsViaBackground([AGENT_BRIDGE_ORIGIN_PATTERN]);
    if (!permission.ok) {
      return { ok: false, error: permission.error || "未授权本机连接权限" };
    }
  }
  return sendRuntimeMessage({ type: "save-settings", settings: patch });
};

export type StringSettingKey = {
  [K in KnownSettingKey]: KnownSettings[K] extends string ? K : never;
}[KnownSettingKey];

export type PlainStringSettingKey = {
  [K in KnownSettingKey]: string extends KnownSettings[K] ? K : never;
}[KnownSettingKey];

export type BooleanSettingKey = {
  [K in KnownSettingKey]: boolean extends KnownSettings[K] ? K : never;
}[KnownSettingKey];

export type NumberSettingKey = {
  [K in KnownSettingKey]: number extends KnownSettings[K] ? K : never;
}[KnownSettingKey];

export function buildSingleSettingPatch<K extends KnownSettingKey>(
  key: K,
  value: KnownSettings[K]
): KnownSettingsPatch {
  return { [key]: value } as KnownSettingsPatch;
}

export interface SelectFieldChange {
  readonly value: string;
  readonly patch: KnownSettingsPatch;
  readonly apply: () => void;
  readonly notifyChange: (hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
  readonly notifySaved: (hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
}

export interface SelectFieldSpec<
  K extends StringSettingKey = StringSettingKey,
  V extends KnownSettings[K] = KnownSettings[K]
> {
  readonly key: K;
  readonly getElement: (elements: SettingsElements) => HTMLSelectElement;
  readonly normalize?: (value: unknown) => V;
  readonly readFromSettings?: (settings: KnownSettingsPatch) => unknown;
  readonly commitExtras?: () => KnownSettingsPatch;
  readonly patchState?: boolean;
  readonly watchSync?: boolean;
  readonly onApply?: (val: V) => void;
  readonly onChange?: (val: V, hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
  readonly onSaved?: (val: V, hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
}

export interface SelectFieldBinding {
  readonly kind: "select";
  readonly key: StringSettingKey;
  readonly getElement: (elements: SettingsElements) => HTMLSelectElement;
  readonly normalize: (value: unknown) => string;
  readonly readFromSettings?: (settings: KnownSettingsPatch) => unknown;
  readonly commitExtras?: () => KnownSettingsPatch;
  readonly patchState?: boolean;
  readonly watchSync?: boolean;
  readonly prepareChange: (rawValue: unknown) => SelectFieldChange;
}

function buildSelectBinding<K extends StringSettingKey, V extends KnownSettings[K]>(
  spec: Omit<SelectFieldSpec<K, V>, "normalize">,
  normalize: (value: unknown) => V
): SelectFieldBinding {
  return {
    kind: "select",
    key: spec.key,
    getElement: spec.getElement,
    normalize,
    ...(spec.readFromSettings !== undefined ? { readFromSettings: spec.readFromSettings } : {}),
    ...(spec.commitExtras !== undefined ? { commitExtras: spec.commitExtras } : {}),
    ...(spec.patchState !== undefined ? { patchState: spec.patchState } : {}),
    ...(spec.watchSync !== undefined ? { watchSync: spec.watchSync } : {}),
    prepareChange: (rawValue) => {
      const val = normalize(rawValue);
      return {
        value: val,
        patch: { ...buildSingleSettingPatch(spec.key, val), ...(spec.commitExtras?.() ?? {}) },
        apply: () => {
          spec.onApply?.(val);
        },
        notifyChange: (hooks, elements) => {
          spec.onChange?.(val, hooks, elements);
        },
        notifySaved: (hooks, elements) => {
          spec.onSaved?.(val, hooks, elements);
        }
      };
    }
  };
}

export function defineSelectBinding<K extends StringSettingKey, V extends KnownSettings[K]>(
  spec: SelectFieldSpec<K, V> & { readonly normalize: (value: unknown) => V }
): SelectFieldBinding;
export function defineSelectBinding<K extends StringSettingKey>(
  spec: SelectFieldSpec<K, KnownSettings[K]> & { readonly normalize?: undefined }
): SelectFieldBinding;
export function defineSelectBinding<K extends StringSettingKey, V extends KnownSettings[K]>(
  spec:
    | (SelectFieldSpec<K, V> & { readonly normalize: (value: unknown) => V })
    | (SelectFieldSpec<K, KnownSettings[K]> & { readonly normalize?: undefined })
): SelectFieldBinding {
  if (spec.normalize) {
    return buildSelectBinding(spec, spec.normalize);
  }
  return buildSelectBinding(spec, (value) => normalizeSettingField(spec.key, value));
}

export interface ToggleFieldBinding<K extends BooleanSettingKey = BooleanSettingKey> {
  readonly kind: "toggle";
  readonly key: K;
  readonly getElement: (elements: SettingsElements) => HTMLInputElement;
  readonly normalize?: (value: unknown) => boolean;
  readonly patchState?: boolean;
  readonly watchSync?: boolean;
  readonly persist?: ScalarFieldPersist;
  readonly onApply?: (val: boolean) => void;
  readonly onChange?: (val: boolean, hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
  readonly onSaved?: (val: boolean, hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
}

export interface SliderFieldBinding<K extends NumberSettingKey = NumberSettingKey> {
  readonly kind: "slider";
  readonly key: K;
  readonly getElement: (elements: SettingsElements) => HTMLInputElement;
  readonly getBadge: (elements: SettingsElements) => HTMLElement;
  readonly getResetBtn: (elements: SettingsElements) => HTMLButtonElement;
  readonly defaultValue: number;
  readonly normalize?: (value: unknown) => number;
  readonly format?: (val: number) => string;
  readonly patchState?: boolean;
  readonly watchSync?: boolean;
  readonly persist?: ScalarFieldPersist;
  readonly commitExtras?: () => KnownSettingsPatch;
  readonly resetExtras?: () => KnownSettingsPatch;
  readonly onPreview?: (val: number) => void;
}

export interface DebouncedTextFieldBinding<K extends PlainStringSettingKey = PlainStringSettingKey> {
  readonly kind: "debounced-text";
  readonly key: K;
  readonly getElement: (elements: SettingsElements) => HTMLTextAreaElement | HTMLInputElement;
  readonly normalize?: (value: unknown) => string;
  readonly patchState?: boolean;
  readonly watchSync?: boolean;
  readonly onChange?: (val: string, hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
  readonly onSaved?: (val: string, hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
}

export type ScalarFieldBinding =
  | SelectFieldBinding
  | ToggleFieldBinding
  | SliderFieldBinding
  | DebouncedTextFieldBinding;

export function normalizeScalarBindingValue(binding: SelectFieldBinding, value: unknown): string;
export function normalizeScalarBindingValue(binding: ToggleFieldBinding, value: unknown): boolean;
export function normalizeScalarBindingValue(binding: SliderFieldBinding, value: unknown): number;
export function normalizeScalarBindingValue(binding: DebouncedTextFieldBinding, value: unknown): string;
export function normalizeScalarBindingValue(binding: ScalarFieldBinding, value: unknown): unknown {
  return binding.normalize ? binding.normalize(value) : normalizeSettingField(binding.key, value);
}

export const SCALAR_FIELD_BINDINGS: readonly ScalarFieldBinding[] = [
  defineSelectBinding({
    key: "downloadFormat",
    getElement: (el) => el.downloadFormat
  }),
  defineSelectBinding({
    key: "noteExportTarget",
    getElement: (el) => el.noteExportTarget,
    watchSync: true,
    onChange: (val, hooks, elements) => {
      if (
        val === "download"
        && (Boolean(elements.noteDownloadSubdir.value.trim()) || elements.playerAiAutoExportNote.checked)
      ) {
        void hooks.onDownloadsPermissionNeeded?.(elements);
      }
    }
  }),
  {
    kind: "debounced-text",
    key: "noteDownloadSubdir",
    getElement: (el) => el.noteDownloadSubdir,
    watchSync: true,
    onChange: (val, hooks, elements) => {
      if (val.trim() && normalizeSettingField("noteExportTarget", elements.noteExportTarget.value) === "download") {
        void hooks.onDownloadsPermissionNeeded?.(elements);
      }
    }
  },
  defineSelectBinding({
    key: "notePromptPreset",
    getElement: (el) => el.notePromptPreset,
    watchSync: true
  }),
  {
    kind: "debounced-text",
    key: "noteCustomPrompt",
    getElement: (el) => el.noteCustomPrompt,
    watchSync: true
  },
  {
    kind: "toggle",
    key: "noteIncludeKeyframes",
    getElement: (el) => el.noteIncludeKeyframes,
    watchSync: true
  },
  {
    kind: "debounced-text",
    key: "noteExportTemplate",
    getElement: (el) => el.noteExportTemplate,
    watchSync: true
  },
  {
    kind: "debounced-text",
    key: "obsidianVaultName",
    getElement: (el) => el.obsidianVaultName,
    watchSync: true
  },
  {
    kind: "debounced-text",
    key: "obsidianFolder",
    getElement: (el) => el.obsidianFolder,
    watchSync: true
  },
  defineSelectBinding({
    key: "subtitleSegmentationStrategy",
    getElement: (el) => el.subtitleSegmentationStrategy
  }),
  defineSelectBinding({
    key: "bilingualDisplayOrder",
    getElement: (el) => el.bilingualDisplayOrder,
    watchSync: true
  }),
  {
    kind: "debounced-text",
    key: "subtitleTranslateGlossary",
    getElement: (el) => el.subtitleTranslateGlossary,
    watchSync: true
  },
  defineSelectBinding({
    key: "readerTheme",
    getElement: (el) => el.readerTheme,
    normalize: normalizeReaderTheme,
    readFromSettings: (settings) => resolveReaderThemeMode(settings),
    commitExtras: () => ({ readerThemeUserSet: true }),
    watchSync: true,
    onApply: (mode) => {
      const resolved = resolveEffectiveTheme(mode);
      state.reader?.setThemeMode?.(mode);
      state.reader?.setTheme?.(resolved);
      writeThemeSnapshot({
        mode,
        palette: state.reader?.readingPalette || "flyme",
        resolved
      });
      applyReadingViewPresentation();
    }
  }),
  defineSelectBinding({
    key: "readerPalette",
    getElement: (el) => el.readerPalette,
    onApply: (val) => {
      state.reader?.setPalette?.(val);
      writeThemeSnapshot({
        mode: normalizeReaderTheme(state.reader?.readingThemeMode),
        palette: val,
        resolved: state.reader?.readingTheme === "dark" ? "dark" : "light"
      });
      applyReadingViewPresentation();
    }
  }),
  {
    kind: "slider",
    key: "readerFontSizeScale",
    getElement: (el) => el.readerFontSizeScale,
    getBadge: (el) => el.readerFontSizeScaleValue,
    getResetBtn: (el) => el.readerFontSizeScaleResetBtn,
    defaultValue: DEFAULT_SETTINGS.readerFontSizeScale,
    format: (val) => `${val}%`,
    onPreview: () => {
      applyReadingViewTypography();
    }
  },
  {
    kind: "slider",
    key: "chatLineHeight",
    getElement: (el) => el.chatLineHeight,
    getBadge: (el) => el.chatLineHeightValue,
    getResetBtn: (el) => el.chatLineHeightResetBtn,
    defaultValue: CHAT_DISPLAY_SLIDER_SPECS.chatLineHeight.defaultValue,
    format: CHAT_DISPLAY_SLIDER_SPECS.chatLineHeight.format,
    patchState: false,
    persist: persistChatDisplayField,
    onPreview: (val) => applyChatDisplaySettings({ chatLineHeight: val })
  },
  {
    kind: "slider",
    key: "chatParagraphSpacing",
    getElement: (el) => el.chatParagraphSpacing,
    getBadge: (el) => el.chatParagraphSpacingValue,
    getResetBtn: (el) => el.chatParagraphSpacingResetBtn,
    defaultValue: CHAT_DISPLAY_SLIDER_SPECS.chatParagraphSpacing.defaultValue,
    format: CHAT_DISPLAY_SLIDER_SPECS.chatParagraphSpacing.format,
    patchState: false,
    persist: persistChatDisplayField,
    onPreview: (val) => applyChatDisplaySettings({ chatParagraphSpacing: val })
  },
  {
    kind: "slider",
    key: "speechVoiceVolume",
    getElement: (el) => el.speechVoiceVolume,
    getBadge: (el) => el.speechVoiceVolumeValue,
    getResetBtn: (el) => el.speechVoiceVolumeResetBtn,
    defaultValue: CHAT_DISPLAY_SLIDER_SPECS.speechVoiceVolume.defaultValue,
    format: CHAT_DISPLAY_SLIDER_SPECS.speechVoiceVolume.format,
    patchState: false,
    persist: persistChatDisplayField,
    onPreview: (val) => applyChatDisplaySettings({ speechVoiceVolume: val })
  },
  defineSelectBinding({
    key: "detachedWindowMode",
    getElement: (el) => el.detachedWindowMode,
    watchSync: true,
    onChange: (val, hooks, elements) => {
      hooks.onDetachedWindowModeChanged?.(val, elements);
    }
  }),
  {
    kind: "toggle",
    key: "includeDateInFilename",
    getElement: (el) => el.includeDateInFilename
  },
  {
    kind: "toggle",
    key: "autoGenerateOverview",
    getElement: (el) => el.autoGenerateOverview,
    watchSync: true,
    onApply: () => {
      if (state.reader.readingViewOpen) {
        withReader("overview settings change", (reader) => reader.renderReadingOverview());
      }
    }
  },
  {
    kind: "toggle",
    key: "overviewAiSummary",
    getElement: (el) => el.overviewAiSummary,
    watchSync: true,
    onApply: () => {
      if (state.reader.readingViewOpen) {
        withReader("overview settings change", (reader) => reader.renderReadingOverview());
      }
    }
  },
  {
    kind: "toggle",
    key: "overviewAiChapters",
    getElement: (el) => el.overviewAiChapters,
    watchSync: true,
    onApply: () => {
      if (state.reader.readingViewOpen) {
        withReader("overview settings change", (reader) => reader.renderReadingOverview());
      }
    }
  },
  {
    kind: "toggle",
    key: "overviewAiQuotes",
    getElement: (el) => el.overviewAiQuotes,
    watchSync: true,
    onApply: () => {
      if (state.reader.readingViewOpen) {
        withReader("overview settings change", (reader) => reader.renderReadingOverview());
      }
    }
  },
  {
    kind: "toggle",
    key: "summaryIncludeComments",
    getElement: (el) => el.summaryIncludeComments,
    watchSync: true,
    onApply: () => {
      if (state.reader.readingViewOpen) {
        withReader("overview settings change", (reader) => reader.renderReadingOverview());
      }
    }
  },
  {
    kind: "toggle",
    key: "summaryIncludeDanmaku",
    getElement: (el) => el.summaryIncludeDanmaku,
    watchSync: true,
    onApply: () => {
      if (state.reader.readingViewOpen) {
        withReader("overview settings change", (reader) => reader.renderReadingOverview());
      }
    }
  },
  {
    kind: "toggle",
    key: "enablePlayerAiQuickAction",
    getElement: (el) => el.enablePlayerAiQuickAction
  },
  defineSelectBinding({
    key: "playerAiActionMode",
    getElement: (el) => el.playerAiActionMode,
    watchSync: true
  }),
  {
    kind: "debounced-text",
    key: "playerAiQuickPrompt",
    getElement: (el) => el.playerAiQuickPrompt
  },
  {
    kind: "toggle",
    key: "playerAiAutoExportNote",
    getElement: (el) => el.playerAiAutoExportNote,
    watchSync: true,
    onChange: (val, hooks, elements) => {
      if (val && normalizeSettingField("noteExportTarget", elements.noteExportTarget.value) === "download") {
        void hooks.onDownloadsPermissionNeeded?.(elements);
      }
    }
  },
  {
    kind: "toggle",
    key: "includeTimestampInBody",
    getElement: (el) => el.includeTimestampInBody
  },
  {
    kind: "toggle",
    key: "enableDebugLogs",
    getElement: (el) => el.enableDebugLogs,
    watchSync: true
  },
  {
    kind: "toggle",
    key: "enableAgentBridge",
    getElement: (el) => el.enableAgentBridge,
    patchState: false,
    watchSync: true,
    persist: persistAgentBridgeEnabledField,
    onSaved: (val, hooks, elements) => {
      hooks.onAgentBridgeSaved?.(val, elements);
    }
  },
  {
    kind: "toggle",
    key: "autoOpenReader",
    getElement: (el) => el.autoOpenReader
  },
  {
    kind: "toggle",
    key: "timestampSeekAutoPlay",
    getElement: (el) => el.timestampSeekAutoPlay,
    watchSync: true
  },
  {
    kind: "toggle",
    key: "enableCostGuard",
    getElement: (el) => el.enableCostGuard,
    watchSync: true
  },
  {
    kind: "toggle",
    key: "enableExtraPlaybackRates",
    getElement: (el) => el.enableExtraPlaybackRates
  },
  {
    kind: "toggle",
    key: "enableEnhancedPlayerSubtitles",
    getElement: (el) => el.enableEnhancedPlayerSubtitles
  },
  {
    kind: "toggle",
    key: "chatInputGlow",
    getElement: (el) => el.chatInputGlow,
    onApply: () => {
      applyChatInputGlow();
    }
  },
  {
    kind: "toggle",
    key: "reduceTransparency",
    getElement: (el) => el.reduceTransparency,
    onApply: () => {
      applyReduceTransparency();
    }
  },
  {
    kind: "debounced-text",
    key: "aiSystemPrompt",
    getElement: (el) => el.aiSystemPrompt
  },
  {
    kind: "toggle",
    key: "asrAutoFallback",
    getElement: (el) => el.asrAutoFallback,
    patchState: false,
    watchSync: true,
    onSaved: (val, hooks, elements) => {
      hooks.onAsrAutoFallbackSaved?.(val, elements);
    }
  },
  {
    kind: "slider",
    key: "liveVoiceVolume",
    getElement: (el) => el.liveVoiceVolume,
    getBadge: (el) => el.liveVoiceVolumeValue,
    getResetBtn: (el) => el.liveVoiceVolumeResetBtn,
    defaultValue: DEFAULT_SETTINGS.liveVoiceVolume,
    format: (val) => `${val}%`,
    patchState: false,
    watchSync: true,
    persist: persistLiveAudioField,
    onPreview: (val) => applyLiveAudioSettings({ liveVoiceVolume: val })
  },
  {
    kind: "slider",
    key: "liveVoiceSpeed",
    getElement: (el) => el.liveVoiceSpeed,
    getBadge: (el) => el.liveVoiceSpeedValue,
    getResetBtn: (el) => el.liveVoiceSpeedResetBtn,
    defaultValue: DEFAULT_SETTINGS.liveVoiceSpeed,
    normalize: (value) => normalizeSettingField("liveVoiceSpeed", typeof value === "string" ? Number(value) : value),
    format: (val) => `${val}×`,
    patchState: false,
    watchSync: true,
    persist: persistLiveAudioField,
    onPreview: (val) => applyLiveAudioSettings({ liveVoiceSpeed: val })
  },
  {
    kind: "toggle",
    key: "liveShareVideoAudio",
    getElement: (el) => el.liveShareVideoAudio,
    patchState: false,
    watchSync: true,
    persist: persistLiveAudioField,
    onApply: (val) => applyLiveAudioSettings({ liveShareVideoAudio: val })
  },
  {
    kind: "toggle",
    key: "liveVoicePriority",
    getElement: (el) => el.liveVoicePriority,
    patchState: false,
    watchSync: true,
    persist: persistLiveAudioField,
    onApply: (val) => applyLiveAudioSettings({ liveVoicePriority: val })
  },
  {
    kind: "toggle",
    key: "liveLowBandwidth",
    getElement: (el) => el.liveLowBandwidth,
    patchState: false,
    watchSync: true
  },
  {
    kind: "toggle",
    key: "enablePlayerLiveQuickAction",
    getElement: (el) => el.enablePlayerLiveQuickAction,
    watchSync: true
  },
  {
    kind: "toggle",
    key: "allowPaidSearchProviders",
    getElement: (el) => el.allowPaidSearchProviders,
    patchState: false,
    watchSync: true
  },
  {
    kind: "slider",
    key: "webSearchMaxToolCalls",
    getElement: (el) => el.webSearchMaxToolCalls,
    getBadge: (el) => el.webSearchMaxToolCallsValue,
    getResetBtn: (el) => el.webSearchMaxToolCallsResetBtn,
    defaultValue: DEFAULT_SETTINGS.webSearchMaxToolCalls,
    patchState: false,
    watchSync: true
  }
];

export function syncPlayerQuickPromptVisibility(elements: SettingsElements): void {
  const toggleRow = elements.enablePlayerAiQuickAction.closest<HTMLElement>(".biliscript-toggle-row");
  const gated = Boolean(toggleRow?.hidden);
  const enabled = !gated && elements.enablePlayerAiQuickAction.checked;
  const mode = normalizeSettingField("playerAiActionMode", elements.playerAiActionMode.value);
  const modeRow = elements.playerAiActionMode.closest<HTMLElement>(".biliscript-set-row");
  if (modeRow) {
    modeRow.hidden = !enabled;
  }
  elements.playerAiActionMode.disabled = !enabled;
  elements.playerAiQuickPrompt.hidden = !enabled || mode === "note" || mode === "overview";
}

export function syncNoteCustomPromptVisibility(elements: SettingsElements): void {
  const isCustom = normalizeSettingField("notePromptPreset", elements.notePromptPreset.value) === "custom";
  const row = elements.noteCustomPrompt.closest<HTMLElement>(".biliscript-set-row");
  if (row) {
    row.hidden = !isCustom;
  }
  elements.noteCustomPrompt.hidden = !isCustom;
}

export function syncNoteExportTargetAvailability(elements: SettingsElements): void {
  const isDownload = normalizeSettingField("noteExportTarget", elements.noteExportTarget.value) === "download";
  elements.noteDownloadSubdir.disabled = !isDownload;
  const subdirRow = elements.noteDownloadSubdir.closest<HTMLElement>(".biliscript-set-row");
  if (subdirRow) {
    subdirRow.hidden = !isDownload;
  }
  elements.obsidianVaultName.disabled = isDownload;
  const vaultRow = elements.obsidianVaultName.closest<HTMLElement>(".biliscript-set-row");
  if (vaultRow) {
    vaultRow.hidden = isDownload;
  }
  elements.obsidianFolder.disabled = isDownload;
  const folderRow = elements.obsidianFolder.closest<HTMLElement>(".biliscript-set-row");
  if (folderRow) {
    folderRow.hidden = isDownload;
  }
}

export function syncChatInputGlowAvailability(elements: SettingsElements): void {
  const isEditorial = normalizeSettingField("readerPalette", elements.readerPalette.value) === "editorial";
  const row = elements.chatInputGlow.closest<HTMLElement>(".biliscript-toggle-row");
  elements.chatInputGlow.disabled = isEditorial;
  syncToggleSwitch(elements.chatInputGlow);
  row?.classList.toggle("is-disabled", isEditorial);
  if (row) {
    row.title = isEditorial ? "仅在「蓝雾玻璃」外观色板下生效" : "";
  }
}

const PLAYER_LIVE_QUICK_ACTION_HINT_TEXT = "配妥并启用实时伴看平台后生效";

export function syncPlayerLiveQuickActionAvailability(
  elements: SettingsElements,
  hasReadyCredential: boolean
): void {
  const disabled = !hasReadyCredential;
  const row = elements.enablePlayerLiveQuickAction.closest<HTMLElement>(".biliscript-toggle-row");
  const gated = Boolean(row?.hidden);
  elements.enablePlayerLiveQuickAction.disabled = disabled;
  syncToggleSwitch(elements.enablePlayerLiveQuickAction);
  row?.classList.toggle("is-disabled", disabled);
  if (row) {
    row.title = disabled ? PLAYER_LIVE_QUICK_ACTION_HINT_TEXT : "";
  }
  const hint = elements.enablePlayerLiveQuickActionHint;
  if (hint) {
    hint.textContent = disabled ? PLAYER_LIVE_QUICK_ACTION_HINT_TEXT : "";
    hint.hidden = gated || !disabled;
  }
}

export function syncOverviewAutoGenerateAvailability(elements: SettingsElements): void {
  const hasAnySection =
    elements.overviewAiSummary.checked ||
    elements.overviewAiChapters.checked ||
    elements.overviewAiQuotes.checked;
  const disabled = !hasAnySection;
  const autoRow = elements.autoGenerateOverview.closest<HTMLElement>(".biliscript-toggle-row");
  elements.autoGenerateOverview.disabled = disabled;
  syncToggleSwitch(elements.autoGenerateOverview);
  autoRow?.classList.toggle("is-disabled", disabled);
  if (autoRow) {
    autoRow.title = disabled ? "至少开启一项 AI 概览内容后生效" : "";
  }
}

export function syncScalarSideEffects(key: KnownSettingKey, elements: SettingsElements): void {
  if (
    key === "overviewAiSummary" ||
    key === "overviewAiChapters" ||
    key === "overviewAiQuotes" ||
    key === "autoGenerateOverview"
  ) {
    syncOverviewAutoGenerateAvailability(elements);
  } else if (key === "enablePlayerAiQuickAction" || key === "playerAiActionMode") {
    syncPlayerQuickPromptVisibility(elements);
  } else if (key === "notePromptPreset") {
    syncNoteCustomPromptVisibility(elements);
  } else if (key === "noteExportTarget") {
    syncNoteExportTargetAvailability(elements);
  } else if (key === "readerPalette") {
    syncChatInputGlowAvailability(elements);
  }
}
