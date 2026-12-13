import {
  CHROME_TRANSLATOR_PROVIDER_ID,
  CHROME_TRANSLATOR_PROVIDER_NAME
} from "../../ai/subtitle-translate-config.js";
import { DEFAULT_SETTINGS, type DownloadFormat } from "@biliscript/core/settings/defaults";
import { getNotePromptPresetLabel } from "@biliscript/core/notes/note-prompts";
import {
  normalizeAsrAutoFallback,
  normalizeDownloadFormat,
  normalizeNoteExportTarget,
  normalizeReaderFontSizeScale,
  normalizeReaderPalette,
  normalizeReaderTheme,
  normalizeVideoCacheMaxMb
} from "@biliscript/core/settings/validators";
import { isTagElement } from "@biliscript/reader/shared/cross-doc";
import { formatCacheLimitMb } from "./data-retention-settings.js";
import {
  CHAT_DISPLAY_SLIDER_SPECS,
  isChatDisplaySliderAvailable
} from "../../reader/chat-display-settings.js";
import { formatProviderModelLabel, parseModelOptionValue } from "@biliscript/core/shared/selected-provider";
import { countCustomizedShortcuts, normalizeShortcuts, type ShortcutBindings } from "../../shared/shortcuts.js";
import type { AgentBridgeSettingsState } from "../agent-bridge-settings.js";
import type { ProviderRowItem } from "@biliscript/reader/ui/provider-row";
import type { ProviderSummarySnapshot } from "../provider-settings-host.js";
import { resolveSettingsCapabilities, type SettingsCapabilities, type SettingsElements } from "./elements.js";

const DOWNLOAD_FORMAT_LABELS: Readonly<Record<DownloadFormat, string>> = {
  srt: "SRT（仅主轨）",
  "srt-bilingual": "SRT（双语）",
  vtt: "VTT（仅主轨）",
  "vtt-bilingual": "VTT（双语）",
  "vtt-secondary": "VTT（仅副轨）",
  txt: "TXT（仅主轨）",
  "txt-bilingual": "TXT（双语）"
};

export interface SettingsSummaryContext {
  providerSnapshot: ProviderSummarySnapshot | null;
  agentBridgeState: AgentBridgeSettingsState | null;
  shortcutsBindings?: ShortcutBindings | null;
  customSlashSkillsCount?: number;
  capabilities?: Pick<SettingsCapabilities, "asrAvailable" | "liveAvailable" | "agentAvailable">;
}

export interface SettingsSummaryFormValues {
  aiDefaultModelLabel: string;
  asrAutoFallback: unknown;
  webSearchMaxToolCalls?: unknown;
  autoGenerateOverview?: boolean;
  overviewAiSummary?: boolean;
  overviewAiChapters?: boolean;
  overviewAiQuotes?: boolean;
  enablePlayerAiQuickAction: boolean;
  playerAiActionMode?: unknown;
  playerAiAutoExportNote?: boolean;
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
  customSlashSkillsCount?: number;
  speechVolumeAvailable?: boolean;
  playerQuickAiAvailable?: boolean;
  asrAvailable?: boolean;
  liveAvailable?: boolean;
  agentAvailable?: boolean;
}

export interface DerivedSettingsSummaries {
  aiProviders: string | null;
  voiceSearchLive: string | null;
  aiPrompt: string;
  subtitleSettings: string;
  notesSettings: string;
  appearanceSettings: string;
  shortcutsSettings: string;
  agentSettings: string;
  systemHub: string;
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

function hasEnabledProvider(providers: readonly ProviderRowItem[] | undefined): boolean {
  return Boolean(providers?.some((item) => item && item.enabled !== false));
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
  const asrAvailable = input.asrAvailable ?? true;
  const liveAvailable = input.liveAvailable ?? true;
  const agentAvailable = input.agentAvailable ?? true;

  let aiProviders: string | null = null;
  let voiceSearchLive: string | null = null;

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

    const asrReady = asrAvailable && hasEnabledProvider(providerSnapshot.asrProviders);
    const searchReady = hasEnabledProvider(providerSnapshot.searchProviders);
    const liveReady = liveAvailable && hasEnabledProvider(providerSnapshot.liveProviders);
    const activeCount = (asrReady ? 1 : 0) + (searchReady ? 1 : 0) + (liveReady ? 1 : 0);

    if (activeCount === 0) {
      voiceSearchLive = "未开启";
    } else if (activeCount === 3) {
      voiceSearchLive = "转写 · 搜索 · 伴看";
    } else {
      const parts: string[] = [];
      if (asrReady) {
        const asrMode = normalizeAsrAutoFallback(form.asrAutoFallback);
        parts.push(
          asrMode === "always"
            ? "自动转写"
            : asrMode === "on-demand"
              ? "按需转写"
              : "手动转写"
        );
      }
      if (searchReady) {
        parts.push("联网开");
      }
      if (liveReady) {
        parts.push(activeCount === 1 ? "实时伴看" : "伴看");
      }
      voiceSearchLive = parts.join(" · ");
    }
  }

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
  const slashSkillsCount = Math.max(0, Math.floor(Number(input.customSlashSkillsCount) || 0));
  if (slashSkillsCount > 0) {
    promptParts.push(`${slashSkillsCount} 条指令`);
  }
  const aiPrompt = promptParts.join(" · ");

  const normalizedFormat = normalizeDownloadFormat(form.downloadFormat);
  const formatLabel = DOWNLOAD_FORMAT_LABELS[normalizedFormat];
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

  const videoCacheMaxMb = normalizeVideoCacheMaxMb(form.videoCacheMaxMb);
  const systemParts: string[] = [];
  if (agentAvailable && agentBridgeState?.connected) {
    systemParts.push("外部已连");
  }
  systemParts.push(`缓存 ${formatCacheLimitMb(videoCacheMaxMb)}`);
  if (form.enableDebugLogs) {
    systemParts.push("调试");
  }
  const systemHub = systemParts.join(" · ");

  const customizedShortcutsCount = input.shortcutsBindings
    ? countCustomizedShortcuts(normalizeShortcuts(input.shortcutsBindings))
    : 0;
  const shortcutsSettings = customizedShortcutsCount > 0 ? `已自定义 ${customizedShortcutsCount} 项` : "";

  return {
    aiProviders,
    voiceSearchLive,
    aiPrompt,
    subtitleSettings,
    notesSettings,
    appearanceSettings,
    shortcutsSettings,
    agentSettings,
    systemHub
  };
}

export function syncAllSummaries(elements: SettingsElements, context: SettingsSummaryContext): void {
  const caps = context.capabilities ?? resolveSettingsCapabilities();
  const derived = deriveSettingsSummaries({
    form: {
      aiDefaultModelLabel: resolveSelectedModelLabel(elements.aiDefaultModel),
      asrAutoFallback: elements.asrAutoFallback.value,
      webSearchMaxToolCalls: elements.webSearchMaxToolCalls.value,
      autoGenerateOverview: elements.autoGenerateOverview.checked,
      overviewAiSummary: elements.overviewAiSummary.checked,
      overviewAiChapters: elements.overviewAiChapters.checked,
      overviewAiQuotes: elements.overviewAiQuotes.checked,
      enablePlayerAiQuickAction: elements.enablePlayerAiQuickAction.checked,
      playerAiActionMode: elements.playerAiActionMode.value,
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
    asrAvailable: caps.asrAvailable,
    liveAvailable: caps.liveAvailable,
    agentAvailable: caps.agentAvailable,
    ...(context.shortcutsBindings !== undefined ? { shortcutsBindings: context.shortcutsBindings } : {}),
    ...(context.customSlashSkillsCount !== undefined ? { customSlashSkillsCount: context.customSlashSkillsCount } : {})
  });

  if (derived.aiProviders !== null) elements.aiProvidersSummary.textContent = derived.aiProviders;
  if (derived.voiceSearchLive !== null) elements.voiceSearchLiveSummary.textContent = derived.voiceSearchLive;

  elements.aiPromptSummary.textContent = derived.aiPrompt;
  elements.subtitleSettingsSummary.textContent = derived.subtitleSettings;
  elements.notesSettingsSummary.textContent = derived.notesSettings;
  elements.appearanceSettingsSummary.textContent = derived.appearanceSettings;
  elements.shortcutsSettingsSummary.textContent = derived.shortcutsSettings;
  elements.agentSettingsSummary.textContent = derived.agentSettings;
  elements.systemHubSummary.textContent = derived.systemHub;
}
