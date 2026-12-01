import {
  CHROME_TRANSLATOR_PROVIDER_ID,
  CHROME_TRANSLATOR_PROVIDER_NAME
} from "../../ai/subtitle-translate-config.js";
import { MAX_INITIAL_QUICK_PROMPTS } from "../../core/default-prompts.js";
import { DEFAULT_SETTINGS } from "../../core/defaults.js";
import { getNotePromptPresetLabel } from "../../notes/note-prompts.js";
import {
  normalizeChatHistoryMaxCount,
  normalizeDownloadFormat,
  normalizeNoteExportTarget,
  normalizePlayerAiActionMode,
  normalizeReaderFontSizeScale,
  normalizeReaderPalette,
  normalizeReaderTheme,
  normalizeVideoCacheMaxMb,
  normalizeWebSearchMaxToolCalls
} from "../../core/validators.js";
import { isTagElement } from "../../shared/cross-doc.js";
import { formatCacheLimitMb } from "./data-retention-settings.js";
import {
  CHAT_DISPLAY_SLIDER_SPECS,
  isChatDisplaySliderAvailable
} from "../../reader/chat-display-settings.js";
import { formatProviderModelLabel, parseModelOptionValue } from "../../shared/selected-provider.js";
import { countCustomizedShortcuts, normalizeShortcuts, type ShortcutBindings } from "../../shared/shortcuts.js";
import type { AgentBridgeSettingsState } from "../agent-bridge-settings.js";
import type { ProviderRowItem } from "../provider-row.js";
import type { ProviderSummarySnapshot } from "../provider-settings-host.js";
import { resolveSettingsCapabilities, type SettingsElements } from "./elements.js";

export interface SettingsSummaryContext {
  providerSnapshot: ProviderSummarySnapshot | null;
  agentBridgeState: AgentBridgeSettingsState | null;
  shortcutsBindings?: ShortcutBindings | null;
}

export interface SettingsSummaryFormValues {
  aiDefaultModelLabel: string;
  asrAutoFallback: boolean;
  webSearchMaxToolCalls: unknown;
  autoGenerateOverview?: boolean;
  overviewAiSummary?: boolean;
  overviewAiChapters?: boolean;
  overviewAiQuotes?: boolean;
  enablePlayerAiQuickAction: boolean;
  playerAiActionMode?: unknown;
  playerAiAutoExportNote?: boolean;
  initialQuickPromptCount: number;
  speechVoiceVolume: unknown;
  downloadFormat: unknown;
  noteExportTarget?: unknown;
  notePromptPreset?: unknown;
  noteIncludeKeyframes?: boolean;
  subtitleTranslateModelLabel: string;
  subtitleTranslateGlossary?: string;
  readerTheme: unknown;
  readerPalette: unknown;
  readerFontSizeScale: unknown;
  enableAgentBridge: boolean;
  chatHistoryMaxCount?: unknown;
  videoCacheMaxMb?: unknown;
  enableDebugLogs: boolean;
}

export interface SettingsSummariesInput {
  form: SettingsSummaryFormValues;
  providerSnapshot: ProviderSummarySnapshot | null;
  agentBridgeState: AgentBridgeSettingsState | null;
  shortcutsBindings?: ShortcutBindings | null;
  speechVolumeAvailable?: boolean;
  playerQuickAiAvailable?: boolean;
}

export interface DerivedSettingsSummaries {
  aiProviders: string | null;
  liveSettings: string | null;
  asrSettings: string | null;
  searchSettings: string | null;
  aiPrompt: string;
  subtitleSettings: string;
  notesSettings: string;
  appearanceSettings: string;
  shortcutsSettings: string;
  agentSettings: string;
  advancedSettings: string;
}

function resolveSelectedModelLabel(selectEl: HTMLSelectElement): string {
  const rawValue = selectEl.value;
  if (!rawValue) return "";
  const selectedOption = selectEl.options[selectEl.selectedIndex];
  const parent = selectedOption?.parentElement;
  const providerLabel = isTagElement(parent, "optgroup")
    ? String(parent.label || "").trim()
    : "";
  const parsedModel = parseModelOptionValue(rawValue).model;
  if (providerLabel && parsedModel) {
    return formatProviderModelLabel(providerLabel, parsedModel);
  }
  const optionText = selectedOption?.textContent?.trim() || "";
  const modelText =
    optionText && optionText !== "暂无可用模型"
      ? optionText
      : parsedModel;
  if (!modelText) return "";
  return formatProviderModelLabel(providerLabel, modelText);
}

function resolveProviderName(
  providers: readonly ProviderRowItem[] | undefined,
  preferredId: string
): string {
  if (!providers || providers.length === 0) return "";
  const matched = preferredId
    ? providers.find((item) => String(item?.id || "") === preferredId)
    : providers[0];
  const target = matched ?? providers[0];
  return String(target?.name || target?.model || target?.presetId || "").trim();
}

export function collectInitialQuickPrompts(
  elements: Pick<SettingsElements, "aiInitialQuickPrompts">
): string[] {
  return Array.from(elements.aiInitialQuickPrompts || [])
    .map((input) => String(input.value || "").trim())
    .filter(Boolean)
    .slice(0, MAX_INITIAL_QUICK_PROMPTS);
}

const THEME_LABELS: Record<string, string> = {
  bilibili: "跟随当前站点",
  system: "跟随系统",
  light: "浅色",
  dark: "深色"
};

export function deriveSettingsSummaries(input: SettingsSummariesInput): DerivedSettingsSummaries {
  const { form, providerSnapshot, agentBridgeState } = input;
  const speechVolumeAvailable = input.speechVolumeAvailable ?? isChatDisplaySliderAvailable("speechVoiceVolume");

  let aiProviders: string | null = null;
  let liveSettings: string | null = null;
  let asrSettings: string | null = null;
  let searchSettings: string | null = null;

  if (providerSnapshot) {
    const aiTotal = providerSnapshot.aiProviders.length;
    const aiEnabled = providerSnapshot.aiProviders.filter((p) => p && p.enabled !== false).length;
    const defaultModelLabel = form.aiDefaultModelLabel;
    if (aiTotal === 0) {
      aiProviders = "未配置";
    } else if (aiEnabled === 0) {
      aiProviders = "已全部停用";
    } else {
      aiProviders = defaultModelLabel || "未选模型";
    }

    if (providerSnapshot.liveProviders.length === 0) {
      liveSettings = "未配置";
    } else {
      const liveName = resolveProviderName(providerSnapshot.liveProviders, providerSnapshot.activeLiveId);
      liveSettings = liveName || `${providerSnapshot.liveProviders.length} 个平台`;
    }

    const asrAuto = form.asrAutoFallback;
    if (providerSnapshot.asrProviders.length === 0) {
      asrSettings = asrAuto ? "自动 · 未配平台" : "已关闭";
    } else {
      const asrName = resolveProviderName(providerSnapshot.asrProviders, providerSnapshot.activeAsrId);
      asrSettings = `${asrAuto ? "自动" : "手动"} · ${asrName || "语音转写"}`;
    }

    const maxCalls = normalizeWebSearchMaxToolCalls(form.webSearchMaxToolCalls);
    const maxCallsSuffix =
      maxCalls !== DEFAULT_SETTINGS.webSearchMaxToolCalls ? ` · 最多 ${maxCalls} 次` : "";
    if (providerSnapshot.searchProviders.length === 0) {
      searchSettings = "未配置";
    } else if (providerSnapshot.activeSearchProviderId) {
      const matched = providerSnapshot.searchProviders.find(
        (item) => String(item?.id || "") === providerSnapshot.activeSearchProviderId
      );
      const searchLabel = matched
        ? String(matched.name || matched.presetId || "指定平台").trim()
        : "智能回退";
      searchSettings = `${searchLabel}${maxCallsSuffix}`;
    } else {
      searchSettings = `智能回退${maxCallsSuffix}`;
    }
  }

  const playerQuickAiAvailable =
    input.playerQuickAiAvailable ?? resolveSettingsCapabilities().playerQuickAiAvailable;
  const promptParts: string[] = [];
  const overviewAiCount =
    (form.overviewAiSummary !== false ? 1 : 0) +
    (form.overviewAiChapters !== false ? 1 : 0) +
    (form.overviewAiQuotes !== false ? 1 : 0);
  if (overviewAiCount === 0) {
    promptParts.push("概览已关");
  } else if (form.autoGenerateOverview === false) {
    promptParts.push("手动概览");
  } else if (overviewAiCount < 3) {
    promptParts.push(`自动概览 · ${overviewAiCount}/3 项`);
  } else {
    promptParts.push("自动概览");
  }
  if (playerQuickAiAvailable && form.enablePlayerAiQuickAction) {
    const actionMode = normalizePlayerAiActionMode(form.playerAiActionMode);
    if (actionMode === "note") {
      promptParts.push("快捷·笔记");
    } else if (actionMode === "overview") {
      promptParts.push("快捷·概览");
    }
  }
  if (form.initialQuickPromptCount > 0) promptParts.push(`${form.initialQuickPromptCount} 条快捷问题`);
  const aiPrompt = promptParts.join(" · ");

  const normalizedFormat = normalizeDownloadFormat(form.downloadFormat);
  const formatLabel = normalizedFormat === "vtt-secondary" ? "VTT（仅副轨）" : normalizedFormat.toUpperCase();
  const subtitleParts = [
    form.subtitleTranslateModelLabel,
    !form.subtitleTranslateModelLabel || normalizedFormat !== DEFAULT_SETTINGS.downloadFormat ? formatLabel : ""
  ].filter(Boolean);
  const subtitleSettings = subtitleParts.join(" · ");

  const notePresetLabel = getNotePromptPresetLabel(form.notePromptPreset);
  const noteTargetLabel = normalizeNoteExportTarget(form.noteExportTarget) === "obsidian" ? "Obsidian" : "本地 .md";
  const notesSettings = `${notePresetLabel} · ${noteTargetLabel}`;

  const themeLabel = THEME_LABELS[normalizeReaderTheme(form.readerTheme)] ?? "跟随当前站点";
  const normalizedPalette = normalizeReaderPalette(form.readerPalette);
  const paletteLabel =
    normalizedPalette !== DEFAULT_SETTINGS.readerPalette
      ? normalizedPalette === "editorial"
        ? "数字刊物"
        : "蓝雾玻璃"
      : "";
  const fontScale = normalizeReaderFontSizeScale(form.readerFontSizeScale);
  const speechVolume = CHAT_DISPLAY_SLIDER_SPECS.speechVoiceVolume.normalize(form.speechVoiceVolume);
  const appearanceParts = [
    themeLabel,
    paletteLabel,
    fontScale !== DEFAULT_SETTINGS.readerFontSizeScale ? `${fontScale}%` : "",
    speechVolumeAvailable && speechVolume !== CHAT_DISPLAY_SLIDER_SPECS.speechVoiceVolume.defaultValue
      ? `朗读 ${speechVolume}%`
      : ""
  ].filter(Boolean);
  const appearanceSettings = appearanceParts.join(" · ");

  let agentSettings: string;
  if (agentBridgeState?.connected) {
    agentSettings = "已连接";
  } else if (agentBridgeState?.enabled || form.enableAgentBridge) {
    agentSettings = "已启用 · 未连接";
  } else {
    agentSettings = "未启用";
  }

  const advancedParts: string[] = [];
  const chatHistoryMaxCount = normalizeChatHistoryMaxCount(form.chatHistoryMaxCount);
  if (chatHistoryMaxCount > 0) {
    advancedParts.push(`保留 ${chatHistoryMaxCount} 条对话`);
  }
  const videoCacheMaxMb = normalizeVideoCacheMaxMb(form.videoCacheMaxMb);
  advancedParts.push(`缓存 ${formatCacheLimitMb(videoCacheMaxMb)}`);
  if (form.enableDebugLogs) advancedParts.push("调试日志已开");
  const advancedSettings = advancedParts.join(" · ");

  const customizedShortcutsCount = input.shortcutsBindings
    ? countCustomizedShortcuts(normalizeShortcuts(input.shortcutsBindings))
    : 0;
  const shortcutsSettings = customizedShortcutsCount > 0 ? `已自定义 ${customizedShortcutsCount} 项` : "";

  return {
    aiProviders,
    liveSettings,
    asrSettings,
    searchSettings,
    aiPrompt,
    subtitleSettings,
    notesSettings,
    appearanceSettings,
    shortcutsSettings,
    agentSettings,
    advancedSettings
  };
}

export function syncAllSummaries(elements: SettingsElements, context: SettingsSummaryContext): void {
  const derived = deriveSettingsSummaries({
    form: {
      aiDefaultModelLabel: resolveSelectedModelLabel(elements.aiDefaultModel),
      asrAutoFallback: elements.asrAutoFallback.checked,
      webSearchMaxToolCalls: elements.webSearchMaxToolCalls.value,
      autoGenerateOverview: elements.autoGenerateOverview.checked,
      overviewAiSummary: elements.overviewAiSummary.checked,
      overviewAiChapters: elements.overviewAiChapters.checked,
      overviewAiQuotes: elements.overviewAiQuotes.checked,
      enablePlayerAiQuickAction: elements.enablePlayerAiQuickAction.checked,
      playerAiActionMode: elements.playerAiActionMode.value,
      initialQuickPromptCount: collectInitialQuickPrompts(elements).length,
      speechVoiceVolume: elements.speechVoiceVolume.value,
      downloadFormat: elements.downloadFormat.value,
      noteExportTarget: elements.noteExportTarget.value,
      notePromptPreset: elements.notePromptPreset.value,
      subtitleTranslateModelLabel:
        elements.subtitleTranslateSource.value === CHROME_TRANSLATOR_PROVIDER_ID
          ? CHROME_TRANSLATOR_PROVIDER_NAME
          : resolveSelectedModelLabel(elements.subtitleTranslateModel),
      readerTheme: elements.readerTheme.value,
      readerPalette: elements.readerPalette.value,
      readerFontSizeScale: elements.readerFontSizeScale.value,
      enableAgentBridge: elements.enableAgentBridge.checked,
      chatHistoryMaxCount: elements.chatHistoryMaxCount.value,
      videoCacheMaxMb: elements.videoCacheMaxMb.value,
      enableDebugLogs: elements.enableDebugLogs.checked
    },
    providerSnapshot: context.providerSnapshot,
    agentBridgeState: context.agentBridgeState,
    ...(context.shortcutsBindings !== undefined ? { shortcutsBindings: context.shortcutsBindings } : {})
  });

  if (derived.aiProviders !== null) elements.aiProvidersSummary.textContent = derived.aiProviders;
  if (derived.liveSettings !== null) elements.liveSettingsSummary.textContent = derived.liveSettings;
  if (derived.asrSettings !== null) elements.asrSettingsSummary.textContent = derived.asrSettings;
  if (derived.searchSettings !== null) elements.searchSettingsSummary.textContent = derived.searchSettings;

  elements.aiPromptSummary.textContent = derived.aiPrompt;
  elements.subtitleSettingsSummary.textContent = derived.subtitleSettings;
  elements.notesSettingsSummary.textContent = derived.notesSettings;
  elements.appearanceSettingsSummary.textContent = derived.appearanceSettings;
  elements.shortcutsSettingsSummary.textContent = derived.shortcutsSettings;
  elements.agentSettingsSummary.textContent = derived.agentSettings;
  elements.advancedSettingsSummary.textContent = derived.advancedSettings;
}
