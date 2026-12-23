import { AGENT_BRIDGE_ORIGIN_PATTERN } from "../../agent-bridge/protocol.js";
import { DEFAULT_AI_SYSTEM_PROMPT } from "@biliscript/core/settings/default-prompts";
import {
  DEFAULT_SETTINGS,
  type AsrAutoFallbackMode,
  type DetachedWindowMode,
  type KnownSettingKey,
  type KnownSettings,
  type Settings
} from "@biliscript/core/settings/defaults";
import { resetDetachedWindowBounds } from "../../core/detached-bounds-store.js";
import { requestProviderOriginsViaBackground } from "../../core/host-permissions.js";
import { stripUnsupportedRuntimeSettingsPatch } from "../../core/settings-store.js";
import {
  buildDefaultPreferencePatch,
  normalizeSettingField
} from "@biliscript/core/settings/schema";
import { getReaderShellState, isReaderViewOpen, state } from "@biliscript/reader/state/page-state";
import { normalizeReaderContentWidth, normalizeReaderTheme } from "@biliscript/core/settings/validators";
import {
  applyLiveAudioSettings,
  persistLiveAudioSettings
} from "../../live/live-audio-settings.js";
import { DEFAULT_NOTE_TEMPLATE } from "@biliscript/core/notes/template-defaults";
import {
  CHAT_DISPLAY_SETTING_KEYS,
  CHAT_DISPLAY_SLIDER_SPECS,
  applyChatDisplaySettings,
  persistChatDisplaySettings,
  type ChatDisplaySettingsPatch
} from "../../reader/chat/display-settings.js";
import {
  applyChatInputGlow,
  applyReaderContentWidth,
  applyReaderHeaderButtonsVisibility,
  applyReadingViewPresentation,
  applyReadingViewTypography,
  applyReduceTransparency,
  hydrateReaderStateFromSettings
} from "../../reader/presentation.js";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import {
  resolveEffectiveTheme,
  resolveReaderThemeMode,
  writeThemeSnapshot
} from "../../shared/host-theme.js";
import { contentEventBus } from "../../shared/content-event-bus.js";
import { isFirefoxRuntime, isNativeSidePanelHost, supportsBrowserSidePanel } from "../../shared/runtime-capabilities.js";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import type { SaveSettingsResponse } from "../../shared/messaging-protocol.js";
import { stripReaderModeUrl } from "../../bilibili/video-id-shared.js";
import { syncSidePanelModePreference } from "../../shared/side-panel-page-state.js";
import { getSidePanelBridgeRuntime } from "../../shared/side-panel-runtime-hooks.js";
import {
  captureReaderMigrationSnapshot,
  closeOverlayForSidePanelMigration
} from "../../reader/window/side-panel-migration.js";
import { confirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import { initCustomSelect, setCustomSelectState, setCustomSelectValue } from "@biliscript/reader/ui/custom-select";
import { bindResettableRangeSlider, setResettableRangeValue } from "@biliscript/reader/ui/range-slider";
import { withReader } from "../reader-gate.js";
import { initToggleSwitch, syncToggleSwitch } from "@biliscript/reader/ui/toggle-switch";
import { attachSegmentedControl, type SegmentedControlHandle } from "@biliscript/reader/ui/segmented-control";
import {
  clearStatusClearTimer,
  debounce,
  getStatusVersion,
  scheduleStatusAutoClear,
  setBusy,
  setStatus,
  type SettingsElements
} from "./elements.js";

import { buildSingleSettingPatch, syncOverviewAutoGenerateAvailability } from "@biliscript/reader/ui/settings/scalar-engine";

export { buildSingleSettingPatch, clearStatusClearTimer };

export interface ScalarBindingRuntimeHooks {
  onAgentBridgeSaved?: (val: boolean, elements: SettingsElements) => void;
  onAsrAutoFallbackSaved?: (val: AsrAutoFallbackMode, elements: SettingsElements) => void;
  onDetachedWindowModeChanged?: (val: DetachedWindowMode, elements: SettingsElements) => void;
  onDownloadsPermissionNeeded?: (elements: SettingsElements) => Promise<void> | void;
}

export type KnownSettingsPatch = Partial<KnownSettings>;

export type ScalarFieldPersist = (patch: KnownSettingsPatch) => Promise<SaveSettingsResponse>;

export type SaveSettingPatchFn = (
  elements: SettingsElements,
  patch: KnownSettingsPatch,
  persist?: ScalarFieldPersist,
  options?: { isCurrent?: () => boolean }
) => Promise<boolean>;

export interface OptimisticSettingCommitOptions<TCommitted> {
  elements: SettingsElements;
  readBaseline: () => TCommitted;
  next: TCommitted;
  patch: KnownSettingsPatch;
  persist?: ScalarFieldPersist;
  savePatch?: SaveSettingPatchFn;
  applyOptimistic: () => void;
  applyRollback: (baseline: TCommitted, isCurrent: () => boolean) => void;
  onCommitted?: (committed: TCommitted) => void;
}

export interface OptimisticSettingChannel<TCommitted> {
  hydrate(value: TCommitted): void;
  invalidateInFlight(readBaseline?: () => TCommitted): () => boolean;
  commit(options: OptimisticSettingCommitOptions<TCommitted>): Promise<boolean>;
  getCommitted(fallback: () => TCommitted): TCommitted;
  hasInFlight(): boolean;
}

export interface ScalarSettingsBindDeps {
  syncSummary: (key: KnownSettingKey) => void;
  reloadSettings: () => Promise<void>;
  hooks?: ScalarBindingRuntimeHooks;
}

type CommittedSlot<T> =
  | { readonly set: false }
  | { readonly set: true; readonly value: T };

type StringSettingKey = {
  [K in KnownSettingKey]: KnownSettings[K] extends string ? K : never;
}[KnownSettingKey];

type PlainStringSettingKey = {
  [K in KnownSettingKey]: string extends KnownSettings[K] ? K : never;
}[KnownSettingKey];

type BooleanSettingKey = {
  [K in KnownSettingKey]: boolean extends KnownSettings[K] ? K : never;
}[KnownSettingKey];

type NumberSettingKey = {
  [K in KnownSettingKey]: number extends KnownSettings[K] ? K : never;
}[KnownSettingKey];

interface SelectFieldChange {
  readonly value: string;
  readonly patch: KnownSettingsPatch;
  readonly apply: () => void;
  readonly notifyChange: (hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
  readonly notifySaved: (hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
}

interface SelectFieldSpec<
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

interface SelectFieldBinding {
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

interface ToggleFieldBinding<K extends BooleanSettingKey = BooleanSettingKey> {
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

interface SegmentedFieldBinding<K extends KnownSettingKey = KnownSettingKey> {
  readonly kind: "segmented";
  readonly key: K;
  readonly getElement: (elements: SettingsElements) => HTMLElement;
  readonly normalize: (value: unknown) => KnownSettings[K];
  readonly watchSync?: boolean;
  onApply?(val: KnownSettings[K]): void;
  onChange?(val: KnownSettings[K], hooks: ScalarBindingRuntimeHooks, elements: SettingsElements): void;
  onSaved?(val: KnownSettings[K], hooks: ScalarBindingRuntimeHooks, elements: SettingsElements): void;
}

interface SliderFieldBinding<K extends NumberSettingKey = NumberSettingKey> {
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

interface DebouncedTextFieldBinding<K extends PlainStringSettingKey = PlainStringSettingKey> {
  readonly kind: "debounced-text";
  readonly key: K;
  readonly getElement: (elements: SettingsElements) => HTMLTextAreaElement | HTMLInputElement;
  readonly normalize?: (value: unknown) => string;
  readonly patchState?: boolean;
  readonly watchSync?: boolean;
  readonly onChange?: (val: string, hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
  readonly onSaved?: (val: string, hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
}

type ScalarFieldBinding =
  | SelectFieldBinding
  | ToggleFieldBinding
  | SegmentedFieldBinding
  | SliderFieldBinding
  | DebouncedTextFieldBinding;

interface SelectCommitted {
  readonly value: string;
  readonly extras?: KnownSettingsPatch;
}

interface SliderCommitted {
  readonly value: number;
  readonly extras?: KnownSettingsPatch;
}

const persistLiveAudioField: ScalarFieldPersist = (patch) =>
  persistLiveAudioSettings(patch);

const persistChatDisplayField: ScalarFieldPersist = (patch) =>
  persistChatDisplaySettings(patch);

const persistAgentBridgeEnabledField: ScalarFieldPersist = async (patch) => {
  if (patch.enableAgentBridge === true) {
    const permission = await requestProviderOriginsViaBackground([AGENT_BRIDGE_ORIGIN_PATTERN]);
    if (!permission.ok) {
      return { ok: false, error: permission.error || "未授权本机连接权限" };
    }
  }
  return sendRuntimeMessage({ type: "save-settings", settings: patch });
};

const persistReaderSplitLayoutField: ScalarFieldPersist = (patch) => {
  const next = patch.readerSplitLayout === true;
  if (
    next &&
    !isFirefoxRuntime() &&
    supportsBrowserSidePanel() &&
    !isNativeSidePanelHost() &&
    (isReaderViewOpen() || getReaderShellState() === "entering")
  ) {
    const migration = captureReaderMigrationSnapshot();
    const readerUrl = stripReaderModeUrl(location.href);
    const openPromise = sendRuntimeMessage({
      type: "side-panel-open-request",
      enableSidePanelMode: true,
      intent: {
        action: "hydrate-migration",
        readerUrl,
        migration
      }
    });
    return openPromise.then(async (resp) => {
      if (!resp?.ok) {
        return { ok: false, error: resp?.error || "打开浏览器侧边栏失败，请重试。" };
      }
      syncSidePanelModePreference(true);
      await closeOverlayForSidePanelMigration();
      return { ok: true };
    });
  }

  if (!next && isNativeSidePanelHost()) {
    const migration = captureReaderMigrationSnapshot();
    const hostHandle = typeof window !== "undefined" ? window.__BILISCRIPT_SIDE_PANEL_HOST__ : undefined;
    const bridge = getSidePanelBridgeRuntime();
    const tabId = hostHandle?.tabId || bridge?.tabId || 0;
    if (tabId > 0) {
      const windowId = hostHandle?.windowId;
      const request = sendRuntimeMessage({
        type: "side-panel-migrate-to-overlay",
        tabId,
        ...(windowId !== undefined ? { windowId } : {}),
        migration
      });
      if (isFirefoxRuntime()) {
        void browser.sidebarAction.close().catch(() => {});
      }
      return request.then((resp) => {
        if (!resp?.ok) {
          return { ok: false, error: resp?.error || "切换页内覆盖模式失败，请重试。" };
        }
        contentEventBus.emit("side-panel:state-changed", { open: false });
        try {
          window.close();
        } catch {
        }
        return { ok: true };
      });
    }
  }

  return sendRuntimeMessage({ type: "save-settings", settings: patch });
};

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

function defineSelectBinding<K extends StringSettingKey, V extends KnownSettings[K]>(
  spec: SelectFieldSpec<K, V> & { readonly normalize: (value: unknown) => V }
): SelectFieldBinding;
function defineSelectBinding<K extends StringSettingKey>(
  spec: SelectFieldSpec<K, KnownSettings[K]> & { readonly normalize?: undefined }
): SelectFieldBinding;
function defineSelectBinding<K extends StringSettingKey, V extends KnownSettings[K]>(
  spec:
    | (SelectFieldSpec<K, V> & { readonly normalize: (value: unknown) => V })
    | (SelectFieldSpec<K, KnownSettings[K]> & { readonly normalize?: undefined })
): SelectFieldBinding {
  if (spec.normalize) {
    return buildSelectBinding(spec, spec.normalize);
  }
  return buildSelectBinding(spec, (value) => normalizeSettingField(spec.key, value));
}

function defineSegmentedBinding<K extends KnownSettingKey>(spec: {
  readonly key: K;
  readonly getElement: (elements: SettingsElements) => HTMLElement;
  readonly normalize?: (value: unknown) => KnownSettings[K];
  readonly watchSync?: boolean;
  readonly onApply?: (val: KnownSettings[K]) => void;
  readonly onChange?: (val: KnownSettings[K], hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
  readonly onSaved?: (val: KnownSettings[K], hooks: ScalarBindingRuntimeHooks, elements: SettingsElements) => void;
}): SegmentedFieldBinding<K> {
  return {
    kind: "segmented",
    key: spec.key,
    getElement: spec.getElement,
    normalize: spec.normalize ?? ((value) => normalizeSettingField(spec.key, value)),
    ...(spec.watchSync !== undefined ? { watchSync: spec.watchSync } : {}),
    ...(spec.onApply ? { onApply: spec.onApply } : {}),
    ...(spec.onChange ? { onChange: spec.onChange } : {}),
    ...(spec.onSaved ? { onSaved: spec.onSaved } : {})
  };
}

function normalizeScalarBindingValue(binding: SelectFieldBinding, value: unknown): string;
function normalizeScalarBindingValue(binding: ToggleFieldBinding, value: unknown): boolean;
function normalizeScalarBindingValue<K extends KnownSettingKey>(binding: SegmentedFieldBinding<K>, value: unknown): KnownSettings[K];
function normalizeScalarBindingValue(binding: SliderFieldBinding, value: unknown): number;
function normalizeScalarBindingValue(binding: DebouncedTextFieldBinding, value: unknown): string;
function normalizeScalarBindingValue(binding: ScalarFieldBinding, value: unknown): unknown {
  return binding.normalize ? binding.normalize(value) : normalizeSettingField(binding.key, value);
}

const SCALAR_FIELD_BINDINGS: readonly ScalarFieldBinding[] = [
  defineSelectBinding({
    key: "downloadFormat",
    getElement: (el) => el.downloadFormat
  }),
  defineSegmentedBinding({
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
      if (val.trim() && normalizeSettingField("noteExportTarget", readChoiceControlValue(elements.noteExportTarget)) === "download") {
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
    kind: "toggle",
    key: "noteIncludeDateInFilename",
    getElement: (el) => el.noteIncludeDateInFilename,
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
    getElement: (el) => el.subtitleSegmentationStrategy,
    watchSync: true
  }),
  defineSegmentedBinding({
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
  defineSegmentedBinding({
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
  defineSegmentedBinding({
    key: "readerContentWidth",
    getElement: (el) => el.readerContentWidth,
    normalize: normalizeReaderContentWidth,
    watchSync: true,
    onApply: () => {
      applyReaderContentWidth();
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
  defineSegmentedBinding({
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
  defineSegmentedBinding({
    key: "overviewSummaryMode",
    getElement: (el) => el.overviewSummaryMode,
    watchSync: true
  }),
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
    key: "summaryIncludeComments",
    getElement: (el) => el.summaryIncludeComments,
    watchSync: true
  },
  {
    kind: "toggle",
    key: "summaryIncludeDanmaku",
    getElement: (el) => el.summaryIncludeDanmaku,
    watchSync: true
  },
  {
    kind: "toggle",
    key: "enablePlayerAiQuickAction",
    getElement: (el) => el.enablePlayerAiQuickAction
  },
  defineSegmentedBinding({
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
      if (val && normalizeSettingField("noteExportTarget", readChoiceControlValue(elements.noteExportTarget)) === "download") {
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
    key: "showVideoPageReaderButton",
    getElement: (el) => el.showVideoPageReaderButton,
    watchSync: true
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
    key: "enableWatchLaterRemoveButton",
    getElement: (el) => el.enableWatchLaterRemoveButton,
    watchSync: true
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
    kind: "toggle",
    key: "readerSplitLayout",
    getElement: (el) => el.readerSplitLayout,
    watchSync: true,
    persist: persistReaderSplitLayoutField
  },
  {
    kind: "toggle",
    key: "showReaderThemeButton",
    getElement: (el) => el.showReaderThemeButton,
    watchSync: true,
    onApply: () => {
      applyReaderHeaderButtonsVisibility();
    }
  },
  {
    kind: "toggle",
    key: "showReaderDetachButton",
    getElement: (el) => el.showReaderDetachButton,
    watchSync: true,
    onApply: () => {
      applyReaderHeaderButtonsVisibility();
    }
  },
  {
    kind: "debounced-text",
    key: "aiSystemPrompt",
    getElement: (el) => el.aiSystemPrompt
  },
  defineSegmentedBinding({
    key: "ocrEnabled",
    getElement: (el) => el.ocrEnabled,
    normalize: (value) => value === true || value === "true",
    watchSync: true
  }),
  defineSegmentedBinding({
    key: "asrAutoFallback",
    getElement: (el) => el.asrAutoFallback,
    watchSync: true,
    onSaved: (val, hooks, elements) => {
      hooks.onAsrAutoFallbackSaved?.(val, elements);
    }
  }),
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

const WATCHED_SCALAR_BINDINGS = SCALAR_FIELD_BINDINGS.filter((binding) => binding.watchSync);

export const WATCHED_SCALAR_SYNC_KEYS: readonly string[] = WATCHED_SCALAR_BINDINGS.map(
  (binding) => binding.key
);

export function syncPlayerQuickPromptVisibility(elements: SettingsElements): void {
  const toggleRow = elements.enablePlayerAiQuickAction.closest<HTMLElement>(".biliscript-toggle-row");
  const gated = Boolean(toggleRow?.hidden);
  const enabled = !gated && elements.enablePlayerAiQuickAction.checked;
  const mode = normalizeSettingField("playerAiActionMode", readChoiceControlValue(elements.playerAiActionMode));
  const modeRow = elements.playerAiActionMode.closest<HTMLElement>(".biliscript-set-row");
  if (modeRow) {
    modeRow.hidden = !enabled;
  }
  setChoiceControlDisabled(elements.playerAiActionMode, !enabled);
  const quickPromptHidden = !enabled || mode === "note" || mode === "overview";
  const quickPromptRow = elements.playerAiQuickPrompt.closest<HTMLElement>(".biliscript-set-row");
  if (quickPromptRow) {
    quickPromptRow.hidden = quickPromptHidden;
  }
  elements.playerAiQuickPrompt.hidden = quickPromptHidden;
}

function syncNoteCustomPromptVisibility(elements: SettingsElements): void {
  const isCustom = normalizeSettingField("notePromptPreset", elements.notePromptPreset.value) === "custom";
  const row = elements.noteCustomPrompt.closest<HTMLElement>(".biliscript-set-row");
  if (row) {
    row.hidden = !isCustom;
  }
  elements.noteCustomPrompt.hidden = !isCustom;
}

function syncNoteExportTargetAvailability(elements: SettingsElements): void {
  const isDownload = normalizeSettingField("noteExportTarget", readChoiceControlValue(elements.noteExportTarget)) === "download";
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

function syncChatInputGlowAvailability(elements: SettingsElements): void {
  const isEditorial = normalizeSettingField("readerPalette", readChoiceControlValue(elements.readerPalette)) === "editorial";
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

const SIDE_PANEL_OVERLAY_ONLY_HINT_TEXT = "仅在页内覆盖模式生效";

export function syncBrowserSidePanelAvailability(
  elements: SettingsElements,
  sidePanelAvailable = supportsBrowserSidePanel()
): void {
  const active = sidePanelAvailable && elements.readerSplitLayout.checked;

  const detachRow = elements.showReaderDetachButton.closest<HTMLElement>(".biliscript-toggle-row");
  elements.showReaderDetachButton.disabled = active;
  syncToggleSwitch(elements.showReaderDetachButton);
  detachRow?.classList.toggle("is-disabled", active);
  if (detachRow) {
    detachRow.title = active ? SIDE_PANEL_OVERLAY_ONLY_HINT_TEXT : "";
  }

  const detachedModeRow = elements.detachedWindowMode.closest<HTMLElement>(".biliscript-set-row");
  setChoiceControlDisabled(elements.detachedWindowMode, active);
  detachedModeRow?.classList.toggle("is-disabled", active);
  if (detachedModeRow) {
    detachedModeRow.title = active ? SIDE_PANEL_OVERLAY_ONLY_HINT_TEXT : "";
  }

  elements.sidePanelOverlayOnlyHint.hidden = !active;
  elements.autoOpenReaderSidePanelHint.hidden = !active;
}

type ScalarEffect = (elements: SettingsElements) => void;
const scalarEffects: Partial<Record<KnownSettingKey, ScalarEffect>> = {
  overviewAiSummary: syncOverviewAutoGenerateAvailability,
  overviewAiChapters: syncOverviewAutoGenerateAvailability,
  autoGenerateOverview: syncOverviewAutoGenerateAvailability,
  enablePlayerAiQuickAction: syncPlayerQuickPromptVisibility,
  playerAiActionMode: syncPlayerQuickPromptVisibility,
  notePromptPreset: syncNoteCustomPromptVisibility,
  noteExportTarget: syncNoteExportTargetAvailability,
  readerPalette: syncChatInputGlowAvailability,
  readerSplitLayout: syncBrowserSidePanelAvailability,
  showReaderDetachButton: syncBrowserSidePanelAvailability,
  detachedWindowMode: syncBrowserSidePanelAvailability
};
const allScalarEffects = new Set(Object.values(scalarEffects));

const pendingDebounceCancels = new Set<() => void>();
const debouncedTextResetters = new WeakMap<HTMLElement, (nextValue: string) => void>();
let suppressingChatDisplaySync = false;

function withSuppressedChatDisplaySync<T>(fn: () => T): T {
  const prev = suppressingChatDisplaySync;
  suppressingChatDisplaySync = true;
  try {
    return fn();
  } finally {
    suppressingChatDisplaySync = prev;
  }
}

function snapshotExtrasFromSettings(
  extras: KnownSettingsPatch,
  source: Partial<Settings>
): KnownSettingsPatch {
  const snapshot: KnownSettingsPatch = {};
  for (const key of Object.keys(extras)) {
    Reflect.set(snapshot, key, Reflect.get(source, key));
  }
  return snapshot;
}

export async function saveSettingField(
  elements: SettingsElements,
  patch: KnownSettingsPatch,
  persist?: ScalarFieldPersist,
  options?: { isCurrent?: () => boolean }
): Promise<boolean> {
  const statusVerAtStart = getStatusVersion();
  const isCurrent = options?.isCurrent ?? (() => true);
  try {
    const resp = persist
      ? await withSuppressedChatDisplaySync(() => persist(patch))
      : await sendRuntimeMessage({ type: "save-settings", settings: patch });
    if (!isCurrent()) {
      return false;
    }
    if (!resp?.ok) {
      setStatus(elements, resp?.error || "保存失败", true);
      return false;
    }
    if (getStatusVersion() === statusVerAtStart) {
      setStatus(elements, "已保存");
      scheduleStatusAutoClear(elements, "已保存", 1500);
    }
    return true;
  } catch (error) {
    if (!isCurrent()) {
      return false;
    }
    setStatus(elements, getErrorMessage(error, "保存失败"), true);
    return false;
  }
}

export function createOptimisticSettingChannel<TCommitted>(): OptimisticSettingChannel<TCommitted> {
  let seq = 0;
  let inFlight = false;
  let slot: CommittedSlot<TCommitted> = { set: false };

  const ensureBaseline = (readBaseline: () => TCommitted): TCommitted => {
    if (!slot.set) {
      slot = { set: true, value: readBaseline() };
    }
    return slot.value;
  };

  return {
    hydrate(value: TCommitted): void {
      seq += 1;
      inFlight = false;
      slot = { set: true, value };
    },
    invalidateInFlight(readBaseline?: () => TCommitted): () => boolean {
      if (readBaseline) {
        ensureBaseline(readBaseline);
      }
      seq += 1;
      inFlight = false;
      const token = seq;
      return () => seq === token;
    },
    getCommitted(fallback: () => TCommitted): TCommitted {
      return slot.set ? slot.value : fallback();
    },
    hasInFlight(): boolean {
      return inFlight;
    },
    async commit(options: OptimisticSettingCommitOptions<TCommitted>): Promise<boolean> {
      const baseline = ensureBaseline(options.readBaseline);
      const reqId = ++seq;
      inFlight = true;
      const isCurrent = (): boolean => seq === reqId;
      options.applyOptimistic();
      const save = options.savePatch ?? saveSettingField;
      const saved = await save(options.elements, options.patch, options.persist, { isCurrent });
      if (!isCurrent()) {
        return false;
      }
      inFlight = false;
      if (saved) {
        slot = { set: true, value: options.next };
        options.onCommitted?.(options.next);
        return true;
      }
      options.applyRollback(baseline, isCurrent);
      return false;
    }
  };
}

function createElementChannelMap<TCommitted>(): (el: HTMLElement) => OptimisticSettingChannel<TCommitted> {
  const channels = new WeakMap<HTMLElement, OptimisticSettingChannel<TCommitted>>();
  return (el: HTMLElement): OptimisticSettingChannel<TCommitted> => {
    let channel = channels.get(el);
    if (!channel) {
      channel = createOptimisticSettingChannel<TCommitted>();
      channels.set(el, channel);
    }
    return channel;
  };
}

const getSelectChannel = createElementChannelMap<SelectCommitted>();
const getToggleChannel = createElementChannelMap<boolean>();
const getSegmentedChannel = createElementChannelMap<string>();
const getSliderChannel = createElementChannelMap<SliderCommitted>();
const getTextChannel = createElementChannelMap<string>();
const segmentedControls = new Map<HTMLElement, SegmentedControlHandle>();

function getSegmentedButtons(tablist: HTMLElement): HTMLButtonElement[] {
  return Array.from(tablist.querySelectorAll<HTMLButtonElement>(':scope > button[role="tab"]'));
}

function isSelectControl(el: HTMLElement): el is HTMLSelectElement {
  return el.tagName === "SELECT";
}

function readChoiceControlValue(el: HTMLElement): string {
  if (isSelectControl(el)) return el.value;
  const buttons = getSegmentedButtons(el);
  const selected = buttons.find((btn) => btn.getAttribute("aria-selected") === "true") ?? buttons[0];
  return selected?.dataset.value ?? "";
}

function setChoiceControlDisabled(el: HTMLElement, disabled: boolean): void {
  if (isSelectControl(el)) {
    el.disabled = disabled;
    setCustomSelectState(el, { disabled });
    return;
  }
  if (disabled) {
    el.setAttribute("data-disabled", "1");
  } else {
    el.removeAttribute("data-disabled");
  }
  el.setAttribute("aria-disabled", disabled ? "true" : "false");
  for (const btn of getSegmentedButtons(el)) {
    btn.disabled = disabled;
  }
}

function syncSegmentedTabs(tablist: HTMLElement, value: string, animate = false): void {
  for (const btn of getSegmentedButtons(tablist)) {
    const active = btn.dataset.value === value;
    btn.setAttribute("aria-selected", active ? "true" : "false");
    btn.tabIndex = active ? 0 : -1;
    btn.classList.toggle("is-active", active);
  }
  segmentedControls.get(tablist)?.sync({ animate });
}

export function syncSegmentedControlsLayout(): void {
  for (const [tablist, handle] of segmentedControls) {
    if (tablist.isConnected) {
      handle.sync({ animate: false });
    }
  }
}

export function disposeScalarBindings(): void {
  clearStatusClearTimer();
  for (const cancel of pendingDebounceCancels) {
    cancel();
  }
  pendingDebounceCancels.clear();
  for (const handle of segmentedControls.values()) {
    handle.destroy();
  }
  segmentedControls.clear();
}

function hydrateScalarField(
  binding: ScalarFieldBinding,
  elements: SettingsElements,
  rawValue: unknown,
  settingsSource?: Partial<Settings>
): void {
  switch (binding.kind) {
    case "select": {
      const el = binding.getElement(elements);
      const normalized = normalizeScalarBindingValue(binding, rawValue);
      const extras = binding.commitExtras
        ? snapshotExtrasFromSettings(binding.commitExtras(), settingsSource ?? state.settings)
        : undefined;
      getSelectChannel(el).hydrate({ value: normalized, ...(extras ? { extras } : {}) });
      setCustomSelectValue(el, normalized);
      initCustomSelect(el, "custom-select-wrapper");
      break;
    }
    case "toggle": {
      const el = binding.getElement(elements);
      const normalized = normalizeScalarBindingValue(binding, rawValue);
      getToggleChannel(el).hydrate(normalized);
      el.checked = normalized;
      syncToggleSwitch(el);
      break;
    }
    case "segmented": {
      const el = binding.getElement(elements);
      const normalized = normalizeScalarBindingValue(binding, rawValue);
      getSegmentedChannel(el).hydrate(String(normalized));
      syncSegmentedTabs(el, String(normalized), false);
      break;
    }
    case "slider": {
      const el = binding.getElement(elements);
      const normalized = normalizeScalarBindingValue(binding, rawValue);
      const extras = binding.commitExtras
        ? snapshotExtrasFromSettings(binding.commitExtras(), settingsSource ?? state.settings)
        : undefined;
      getSliderChannel(el).hydrate({ value: normalized, ...(extras ? { extras } : {}) });
      setResettableRangeValue(el, normalized);
      break;
    }
    case "debounced-text": {
      const el = binding.getElement(elements);
      const normalized = normalizeScalarBindingValue(binding, rawValue);
      getTextChannel(el).hydrate(normalized);
      el.value = normalized;
      break;
    }
    default: {
      const _exhaustive: never = binding;
      return _exhaustive;
    }
  }
}

export function hydrateScalarSettings(elements: SettingsElements, settings: Settings): void {
  for (const binding of SCALAR_FIELD_BINDINGS) {
    const rawValue =
      binding.kind === "select" && binding.readFromSettings
        ? binding.readFromSettings(settings)
        : settings[binding.key];
    hydrateScalarField(binding, elements, rawValue, settings);
  }
  for (const effect of allScalarEffects) effect(elements);
}

export function applyScalarStorageChanges(
  elements: SettingsElements,
  changes: Record<string, chrome.storage.StorageChange>,
  syncSummary: ScalarSettingsBindDeps["syncSummary"]
): void {
  const effects = new Set<ScalarEffect>();
  for (const binding of WATCHED_SCALAR_BINDINGS) {
    const change = changes[binding.key];
    if (change) {
      hydrateScalarField(binding, elements, change.newValue);
      const effect = scalarEffects[binding.key];
      if (effect) effects.add(effect);
      syncSummary(binding.key);
    }
  }
  for (const effect of effects) effect(elements);
}

export function applyChatDisplayPatch(
  elements: SettingsElements,
  patch: ChatDisplaySettingsPatch
): void {
  for (const key of CHAT_DISPLAY_SETTING_KEYS) {
    if (key in patch) {
      const el = elements[key];
      if (!suppressingChatDisplaySync) {
        getSliderChannel(el).hydrate({ value: normalizeSettingField(key, patch[key]) });
      }
      setResettableRangeValue(el, patch[key]);
    }
  }
}

async function resetPreferences(
  elements: SettingsElements,
  deps: { reloadSettings: () => Promise<void> }
): Promise<void> {
  if (!(await confirmDialog({
    message: "确定要把外观与交互偏好恢复默认值吗？AI 平台与密钥、自定义提示词与模板、术语表、导出路径、快捷键及缓存上限不受影响。",
    confirmText: "恢复默认",
    danger: true
  }))) {
    return;
  }
  setBusy(elements, true);
  try {
    const defaultPayload = buildDefaultPreferencePatch();
    const payload = stripUnsupportedRuntimeSettingsPatch(defaultPayload);
    const resp = await sendRuntimeMessage({ type: "save-settings", settings: payload });
    if (!resp?.ok) {
      setStatus(elements, resp?.error || "重置失败", true);
      return;
    }
    await resetDetachedWindowBounds();
    state.patchSettings(payload);
    hydrateReaderStateFromSettings(state.settings);
    applyReadingViewPresentation();
    if (state.reader.readingViewOpen) {
      withReader("reset reader layout", (reader) => reader.relayoutScriptHost());
    }
    applyChatDisplaySettings({
      chatLineHeight: defaultPayload.chatLineHeight,
      chatParagraphSpacing: defaultPayload.chatParagraphSpacing,
      speechVoiceVolume: defaultPayload.speechVoiceVolume
    });
    applyLiveAudioSettings({
      liveVoiceVolume: defaultPayload.liveVoiceVolume,
      liveVoiceSpeed: defaultPayload.liveVoiceSpeed,
      liveShareVideoAudio: defaultPayload.liveShareVideoAudio,
      liveVoicePriority: defaultPayload.liveVoicePriority
    });
    await deps.reloadSettings();
    setStatus(elements, "已恢复默认设置");
  } catch (error) {
    setStatus(elements, getErrorMessage(error, "重置失败"), true);
  } finally {
    setBusy(elements, false);
  }
}

function bindSegmentedFieldEvents<K extends KnownSettingKey>(
  binding: SegmentedFieldBinding<K>,
  elements: SettingsElements,
  deps: Pick<ScalarSettingsBindDeps, "syncSummary" | "hooks">
): void {
  const el = binding.getElement(elements);
  const channel = getSegmentedChannel(el);
  const readBaseline = (): string => String(normalizeScalarBindingValue(binding, state.settings[binding.key]));
  const commitValue = (rawValue: string): void => {
    if (el.getAttribute("data-disabled") === "1") return;
    const val = binding.normalize(rawValue);
    const serialized = String(val);
    const selectedValue = getSegmentedButtons(el).find(
      (btn) => btn.getAttribute("aria-selected") === "true"
    )?.dataset.value;
    if (serialized === selectedValue && !channel.hasInFlight()) {
      syncSegmentedTabs(el, serialized, false);
      return;
    }
    const patch = buildSingleSettingPatch(binding.key, val);
    void channel.commit({
      elements,
      readBaseline,
      next: serialized,
      patch,
      applyOptimistic: () => {
        state.patchSettings(patch);
        syncSegmentedTabs(el, serialized, true);
        binding.onApply?.(val);
        try {
          binding.onChange?.(val, deps.hooks ?? {}, elements);
        } catch {
        }
        scalarEffects[binding.key]?.(elements);
        deps.syncSummary(binding.key);
      },
      onCommitted: () => {
        binding.onSaved?.(val, deps.hooks ?? {}, elements);
      },
      applyRollback: (baseline) => {
        const baseVal = binding.normalize(baseline);
        state.patchSettings(buildSingleSettingPatch(binding.key, baseVal));
        syncSegmentedTabs(el, String(baseVal), false);
        binding.onApply?.(baseVal);
        scalarEffects[binding.key]?.(elements);
        deps.syncSummary(binding.key);
      }
    });
  };
  for (const btn of getSegmentedButtons(el)) {
    btn.addEventListener("click", () => {
      commitValue(btn.dataset.value ?? "");
    });
  }
  segmentedControls.get(el)?.destroy();
  const handle = attachSegmentedControl({
    tablist: el,
    enableKeyboard: true,
    getTabs: () => getSegmentedButtons(el),
    getActiveIndex: () => {
      const buttons = getSegmentedButtons(el);
      const idx = buttons.findIndex((btn) => btn.getAttribute("aria-selected") === "true");
      return idx >= 0 ? idx : 0;
    },
    onSelect: (index, { moveFocus }) => {
      const btn = getSegmentedButtons(el)[index];
      if (!btn) return;
      if (moveFocus) btn.focus({ preventScroll: true });
      commitValue(btn.dataset.value ?? "");
    }
  });
  segmentedControls.set(el, handle);
  syncSegmentedTabs(el, String(binding.normalize(state.settings[binding.key])), false);
}

function bindScalarFieldEvents(
  binding: ScalarFieldBinding,
  elements: SettingsElements,
  deps: Pick<ScalarSettingsBindDeps, "syncSummary" | "hooks">
): void {
  switch (binding.kind) {
    case "select": {
      const el = binding.getElement(elements);
      const channel = getSelectChannel(el);
      const readBaseline = (): SelectCommitted => {
        const rawPrev = binding.readFromSettings
          ? binding.readFromSettings(state.settings)
          : state.settings[binding.key];
        const extras = binding.commitExtras
          ? snapshotExtrasFromSettings(binding.commitExtras(), state.settings)
          : undefined;
        return {
          value: normalizeScalarBindingValue(binding, rawPrev),
          ...(extras ? { extras } : {})
        };
      };
      el.addEventListener("change", () => {
        const change = binding.prepareChange(el.value);
        const nextExtras = binding.commitExtras?.();
        void channel.commit({
          elements,
          readBaseline,
          next: { value: change.value, ...(nextExtras ? { extras: nextExtras } : {}) },
          patch: change.patch,
          applyOptimistic: () => {
            if (binding.patchState !== false) {
              state.patchSettings(change.patch);
            }
            change.apply();
            try {
              change.notifyChange(deps.hooks ?? {}, elements);
            } catch {
            }
            scalarEffects[binding.key]?.(elements);
          },
          onCommitted: () => {
            change.notifySaved(deps.hooks ?? {}, elements);
          },
          applyRollback: (baseline) => {
            const rollbackChange = binding.prepareChange(baseline.value);
            const rollbackPatch: KnownSettingsPatch = {
              ...rollbackChange.patch,
              ...(baseline.extras ?? {})
            };
            state.patchSettings(rollbackPatch);
            setCustomSelectValue(el, baseline.value);
            rollbackChange.apply();
            scalarEffects[binding.key]?.(elements);
          }
        });
      });
      break;
    }
    case "toggle": {
      const el = binding.getElement(elements);
      const channel = getToggleChannel(el);
      const readBaseline = (): boolean => normalizeScalarBindingValue(binding, state.settings[binding.key]);
      initToggleSwitch(el);
      el.addEventListener("change", () => {
        const val = el.checked;
        const patch = buildSingleSettingPatch(binding.key, val);
        void channel.commit({
          elements,
          readBaseline,
          next: val,
          patch,
          ...(binding.persist ? { persist: binding.persist } : {}),
          applyOptimistic: () => {
            try {
              binding.onChange?.(val, deps.hooks ?? {}, elements);
            } catch {
            }
            if (binding.patchState !== false) {
              state.patchSettings(patch);
            }
            binding.onApply?.(val);
            scalarEffects[binding.key]?.(elements);
            deps.syncSummary(binding.key);
          },
          onCommitted: () => {
            binding.onSaved?.(val, deps.hooks ?? {}, elements);
          },
          applyRollback: (baseline) => {
            state.patchSettings(buildSingleSettingPatch(binding.key, baseline));
            el.checked = baseline;
            syncToggleSwitch(el);
            binding.onApply?.(baseline);
            scalarEffects[binding.key]?.(elements);
            deps.syncSummary(binding.key);
          }
        });
      });
      break;
    }
    case "segmented": {
      bindSegmentedFieldEvents(binding, elements, deps);
      break;
    }
    case "slider": {
      const inputEl = binding.getElement(elements);
      const channel = getSliderChannel(inputEl);
      const resetExtras = binding.resetExtras;
      const readBaseline = (): SliderCommitted => {
        const extras = binding.commitExtras
          ? snapshotExtrasFromSettings(binding.commitExtras(), state.settings)
          : undefined;
        return {
          value: normalizeScalarBindingValue(binding, state.settings[binding.key]),
          ...(extras ? { extras } : {})
        };
      };
      const commitSlider = (val: number, extras?: KnownSettingsPatch, beforeCommit?: () => void): void => {
        const patch: KnownSettingsPatch = {
          ...buildSingleSettingPatch(binding.key, val),
          ...(extras ?? {})
        };
        void channel.commit({
          elements,
          readBaseline,
          next: { value: val, ...(extras ? { extras } : {}) },
          patch,
          ...(binding.persist ? { persist: binding.persist } : {}),
          applyOptimistic: () => beforeCommit?.(),
          applyRollback: (baseline) => {
            const rollbackPatch: KnownSettingsPatch = {
              ...buildSingleSettingPatch(binding.key, baseline.value),
              ...(baseline.extras ?? {})
            };
            state.patchSettings(rollbackPatch);
            setResettableRangeValue(inputEl, baseline.value);
            withSuppressedChatDisplaySync(() => {
              binding.onPreview?.(baseline.value);
            });
          }
        });
      };
      bindResettableRangeSlider({
        input: inputEl,
        badge: binding.getBadge(elements),
        resetBtn: binding.getResetBtn(elements),
        defaultValue: binding.defaultValue,
        normalize: (value) => normalizeScalarBindingValue(binding, value),
        ...(binding.format !== undefined ? { format: binding.format } : {}),
        onPreview: (val) => {
          channel.invalidateInFlight(readBaseline);
          if (binding.patchState !== false) {
            state.patchSettings({
              ...buildSingleSettingPatch(binding.key, val),
              ...(binding.commitExtras?.() ?? {})
            });
          }
          withSuppressedChatDisplaySync(() => {
            binding.onPreview?.(val);
          });
        },
        onCommit: (val) => {
          commitSlider(val, binding.commitExtras?.());
        },
        ...(resetExtras
          ? {
              onReset: (val: number) => {
                const extras = resetExtras();
                commitSlider(val, extras, () => {
                  if (binding.patchState !== false) {
                    state.patchSettings({
                      ...buildSingleSettingPatch(binding.key, val),
                      ...extras
                    });
                  }
                  withSuppressedChatDisplaySync(() => {
                    binding.onPreview?.(val);
                  });
                });
              }
            }
          : {})
      });
      break;
    }
    case "debounced-text": {
      const el = binding.getElement(elements);
      const channel = getTextChannel(el);
      const readBaseline = (): string => normalizeScalarBindingValue(binding, state.settings[binding.key]);
      const save = (normalizedVal?: string) => {
        const val = normalizedVal ?? normalizeScalarBindingValue(binding, el.value);
        const patch = buildSingleSettingPatch(binding.key, val);
        void channel.commit({
          elements,
          readBaseline,
          next: val,
          patch,
          applyOptimistic: () => {
            if (binding.patchState !== false) {
              state.patchSettings(patch);
            }
          },
          onCommitted: () => {
            binding.onSaved?.(val, deps.hooks ?? {}, elements);
          },
          applyRollback: (baseline) => {
            state.patchSettings(buildSingleSettingPatch(binding.key, baseline));
            el.value = baseline;
            deps.syncSummary(binding.key);
          }
        });
      };
      const debouncedSave = debounce(() => save(), 400);
      pendingDebounceCancels.add(debouncedSave.cancel);
      debouncedTextResetters.set(el, (nextValue: string) => {
        debouncedSave.cancel();
        el.value = nextValue;
        deps.syncSummary(binding.key);
        save(normalizeScalarBindingValue(binding, nextValue));
      });
      el.addEventListener("input", () => {
        channel.invalidateInFlight(readBaseline);
        debouncedSave();
        deps.syncSummary(binding.key);
      });
      el.addEventListener("change", () => {
        debouncedSave.cancel();
        const val = normalizeScalarBindingValue(binding, el.value);
        try {
          binding.onChange?.(val, deps.hooks ?? {}, elements);
        } catch {
        }
        save(val);
      });
      el.addEventListener("blur", () => debouncedSave.flush());
      break;
    }
    default: {
      const _exhaustive: never = binding;
      return _exhaustive;
    }
  }
}

function bindScalarSectionActions(
  elements: SettingsElements,
  deps: Pick<ScalarSettingsBindDeps, "syncSummary" | "reloadSettings">
): void {
  elements.resetBtn.addEventListener("click", () => {
    void resetPreferences(elements, { reloadSettings: deps.reloadSettings });
  });
  elements.aiSystemPromptResetBtn.addEventListener("click", () => {
    const reset = debouncedTextResetters.get(elements.aiSystemPrompt);
    if (reset) {
      reset(DEFAULT_AI_SYSTEM_PROMPT);
      return;
    }
    elements.aiSystemPrompt.value = DEFAULT_AI_SYSTEM_PROMPT;
    state.patchSettings({ aiSystemPrompt: DEFAULT_AI_SYSTEM_PROMPT });
    deps.syncSummary("aiSystemPrompt");
    void saveSettingField(elements, { aiSystemPrompt: DEFAULT_AI_SYSTEM_PROMPT });
  });
  elements.noteExportResetTemplateBtn.addEventListener("click", () => {
    const reset = debouncedTextResetters.get(elements.noteExportTemplate);
    if (reset) {
      reset(DEFAULT_NOTE_TEMPLATE);
      return;
    }
    elements.noteExportTemplate.value = DEFAULT_NOTE_TEMPLATE;
    state.patchSettings({ noteExportTemplate: DEFAULT_NOTE_TEMPLATE });
    deps.syncSummary("noteExportTemplate");
    void saveSettingField(elements, { noteExportTemplate: DEFAULT_NOTE_TEMPLATE });
  });
  elements.openCredentialTransferBtn.addEventListener("click", async (event) => {
    if (!event.isTrusted) return;
    const response = await sendRuntimeMessage({ type: "open-credential-transfer" }).catch(() => null);
    if (!response?.ok) {
      setStatus(elements, response?.error || "无法打开凭据迁移页，请刷新后重试。", true);
    }
  });
  elements.openOnboardingBtn.addEventListener("click", () => {
    void sendRuntimeMessage({ type: "open-onboarding" }).then((resp) => {
      if (resp && !resp.ok) {
        setStatus(elements, resp.error || "打开引导页失败", true);
      }
    }).catch(() => {
      setStatus(elements, "打开引导页失败", true);
    });
  });
}

export function bindScalarSettings(
  elements: SettingsElements,
  deps: ScalarSettingsBindDeps
): void {
  for (const binding of SCALAR_FIELD_BINDINGS) {
    bindScalarFieldEvents(binding, elements, deps);
  }
  bindScalarSectionActions(elements, deps);
}
