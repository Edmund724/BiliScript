import type { ThinkingLevelValue } from "./thinking-levels.js";
import type {
  BilingualDisplayOrder,
  InterpretSubtitleDisplayMode,
  InterpretSubtitlePositionPreset,
  InterpretSubtitleStrokeStyle,
  InterpretSubtitleTextColor,
  LiveInterpretTargetLang
} from "./interpret-subtitle-preferences.js";
import type { SubtitleSegmentationStrategy } from "../subtitle/segmentation.js";
import type { ShortcutBindings } from "../shared/shortcut-defaults.js";
import type { PersonalMemoryItem } from "./personal-memory.js";
export type { SubtitleSegmentationStrategy, BilingualDisplayOrder, ShortcutBindings, PersonalMemoryItem };

export const SUBTITLE_SEGMENTATION_STRATEGY_OPTIONS: ReadonlyArray<{
  readonly value: SubtitleSegmentationStrategy;
  readonly label: string;
}> = [
  { value: "auto", label: "自动判断" },
  { value: "rule", label: "按标点和停顿断句" },
  { value: "stats", label: "按说话节奏断句" },
  { value: "off", label: "保留原始断句" }
];

export type DetachedWindowMode = "pip" | "popup";
export type GeneralChatMode = "tab" | "window" | "off";
export const READER_CONTENT_WIDTH_OPTIONS = ["standard", "fill"] as const;
export type ReaderContentWidth = (typeof READER_CONTENT_WIDTH_OPTIONS)[number];
export const READER_TABLE_DISPLAY_OPTIONS = ["auto", "wrap", "scroll"] as const;
export type ReaderTableDisplay = (typeof READER_TABLE_DISPLAY_OPTIONS)[number];
export type AsrAutoFallbackMode = "always" | "on-demand" | "manual";
export const ASR_AUTO_FALLBACK_MODES: readonly AsrAutoFallbackMode[] = [
  "always",
  "on-demand",
  "manual"
];
export const ASR_AUTO_FALLBACK_LABELS: Readonly<Record<AsrAutoFallbackMode, string>> = Object.freeze({
  always: "全部自动",
  "on-demand": "按需自动",
  manual: "从不自动"
});
export const DOWNLOAD_FORMAT_VALUES = [
  "srt", "srt-bilingual", "vtt", "vtt-bilingual", "vtt-secondary", "txt", "txt-bilingual"
] as const;
export type DownloadFormat = (typeof DOWNLOAD_FORMAT_VALUES)[number];
export type PlayerAiActionMode = "summary" | "note" | "overview";
export const CHAT_FOLLOW_UP_MODES = ["queue", "steer"] as const;
export type ChatFollowUpMode = (typeof CHAT_FOLLOW_UP_MODES)[number];
export const OVERVIEW_SUMMARY_MODES = ["fast", "deep"] as const;
export type OverviewSummaryMode = (typeof OVERVIEW_SUMMARY_MODES)[number];
export type NotePromptPreset = "general" | "tutorial" | "course" | "opinion" | "custom";
export type NoteExportTarget = "download" | "obsidian";
export const CHAT_HISTORY_MAX_COUNT_OPTIONS = [0, 20, 50, 100, 200] as const;
export const VIDEO_CACHE_MAX_MB_OPTIONS = [50, 150, 300, 500, 1024] as const;
export type ChatHistoryMaxCount = (typeof CHAT_HISTORY_MAX_COUNT_OPTIONS)[number];
export type VideoCacheMaxMb = (typeof VIDEO_CACHE_MAX_MB_OPTIONS)[number];

export { BILISCRIPT_VERSION } from "./version.js";

export const AI_PROVIDER_MODELS_LOCAL_KEY = "biliscript_ai_provider_models_v1";

export interface KnownSettings {
  downloadFormat: DownloadFormat;
  includeDateInFilename: boolean;
  enablePlayerAiQuickAction: boolean;
  aiBtnDefaultOnMigrated: boolean;
  playerAiQuickPrompt: string;
  includeTimestampInBody: boolean;
  enableDebugLogs: boolean;
  enableAgentBridge: boolean;
  agentBridgeUrl: string;
  readerTheme: string;
  readerThemeUserSet: boolean;
  readerPalette: string;
  readerContentWidth: ReaderContentWidth;
  readerTableDisplay: ReaderTableDisplay;
  chatInputGlow: boolean;
  reduceTransparency: boolean;
  aiSystemPrompt: string;
  personalMemories: PersonalMemoryItem[];
  defaultModel: string;
  defaultAiModel: string;
  chatThinkingLevel: ThinkingLevelValue | null;
  enableCostGuard: boolean;
  activeAsrProviderId: string;
  activeLiveProviderId: string;
  liveVoiceVolume: number;
  liveVoiceSpeed: number;
  speechVoiceVolume: number;
  liveVoicePriority: boolean;
  liveShareVideoAudio: boolean;
  liveGeminiNativeSearch: boolean;
  liveLowBandwidth: boolean;
  enablePlayerLiveQuickAction: boolean;
  subtitleTranslateProviderId: string;
  subtitleTranslateModel: string;
  subtitleTranslateGlossary: string;
  liveInterpretTargetLang: LiveInterpretTargetLang;
  liveInterpretDisplayMode: InterpretSubtitleDisplayMode;
  liveInterpretFontScale: number;
  liveInterpretBlurSecondary: boolean;
  liveInterpretTextColor: InterpretSubtitleTextColor;
  liveInterpretStrokeStyle: InterpretSubtitleStrokeStyle;
  liveInterpretBgOpacity: number;
  liveInterpretPositionPreset: InterpretSubtitlePositionPreset;
  liveInterpretProportionalScale: boolean;
  liveInterpretFadeTransition: boolean;
  asrAutoFallback: AsrAutoFallbackMode;
  ocrEnabled: boolean;
  asrLanguage: string;
  asrSiliconFlowPreBillingDismissed: boolean;
  asrSiliconFlowPaidConfirmed: boolean;
  liveCaptionPlatformId: string;
  liveCaptionCloudConfirmedProviderId: string;
  activeSearchProviderId: string;
  webSearchEnabled: boolean;
  webSearchMaxToolCalls: number;
  allowPaidSearchProviders: boolean;
  searchPresetsAutoActivated: boolean;
  bilingualSubtitles: boolean;
  secondarySubtitleLang: string;
  readerBilingualTargetLang: LiveInterpretTargetLang;
  bilingualDisplayOrder: BilingualDisplayOrder;
  subtitleSegmentationStrategy: SubtitleSegmentationStrategy;
  readerFontSizeScale: number;
  chatLineHeight: number;
  chatParagraphSpacing: number;
  customPanelWidthEnabled: boolean;
  customPanelWidth: number;
  readerSplitLayout: boolean;
  biliSidePanelReduceMargins: boolean;
  generalChatMode: GeneralChatMode;
  showReaderThemeButton: boolean;
  showReaderDetachButton: boolean;
  detachedWindowMode: DetachedWindowMode;
  autoOpenReader: boolean;
  showVideoPageReaderButton: boolean;
  timestampSeekAutoPlay: boolean;
  chatHistoryMaxCount: ChatHistoryMaxCount;
  videoCacheMaxMb: VideoCacheMaxMb;
  enableExtraPlaybackRates: boolean;
  enableWatchLaterRemoveButton: boolean;
  enableEnhancedPlayerSubtitles: boolean;
  noteExportTemplate: string;
  obsidianVaultName: string;
  obsidianFolder: string;
  playerAiActionMode: PlayerAiActionMode;
  playerAiAutoExportNote: boolean;
  notePromptPreset: NotePromptPreset;
  noteCustomPrompt: string;
  noteExportTarget: NoteExportTarget;
  noteDownloadSubdir: string;
  noteIncludeKeyframes: boolean;
  noteIncludeDateInFilename: boolean;
  autoGenerateOverview: boolean;
  overviewSummaryMode: OverviewSummaryMode;
  overviewAiSummary: boolean;
  overviewAiChapters: boolean;
  overviewDanmakuHotspots: boolean;
  autoGenerateQuestions: boolean;
  showChatTimeline: boolean;
  chatTimelineCompact: boolean;
  chatTimelineRight: boolean;
  summaryIncludeComments: boolean;
  summaryIncludeDanmaku: boolean;
  chatFollowUpMode: ChatFollowUpMode;
  chatSendOnEnter: boolean;
  shortcuts: Partial<ShortcutBindings>;
}

export interface Settings extends KnownSettings {
  [key: string]: unknown;
}

export type KnownSettingKey = keyof KnownSettings;

export const DEFAULT_SETTINGS: Settings = {
  downloadFormat: "srt",
  includeDateInFilename: true,
  enablePlayerAiQuickAction: true,
  aiBtnDefaultOnMigrated: false,
  playerAiQuickPrompt: "",
  includeTimestampInBody: true,
  enableDebugLogs: false,
  enableAgentBridge: false,
  agentBridgeUrl: "ws://127.0.0.1:18492",
  readerTheme: "bilibili",
  readerThemeUserSet: false,
  readerPalette: "flyme",
  readerContentWidth: "standard",
  readerTableDisplay: "auto",
  chatInputGlow: true,
  reduceTransparency: false,
  aiSystemPrompt: "",
  personalMemories: [],
  defaultModel: "",
  defaultAiModel: "",
  chatThinkingLevel: null,
  enableCostGuard: false,
  activeAsrProviderId: "",
  activeLiveProviderId: "",
  liveVoiceVolume: 100,
  liveVoiceSpeed: 1,
  speechVoiceVolume: 100,
  liveVoicePriority: true,
  liveShareVideoAudio: false,
  liveGeminiNativeSearch: false,
  liveLowBandwidth: false,
  enablePlayerLiveQuickAction: true,
  subtitleTranslateProviderId: "bilibili-index-translate",
  subtitleTranslateModel: "Index-Translate-35B-A3B",
  subtitleTranslateGlossary: "",
  liveInterpretTargetLang: "zh",
  liveInterpretDisplayMode: "auto",
  liveInterpretFontScale: 100,
  liveInterpretBlurSecondary: false,
  liveInterpretTextColor: "#ffffff",
  liveInterpretStrokeStyle: "shadow",
  liveInterpretBgOpacity: 68,
  liveInterpretPositionPreset: "bottom-center",
  liveInterpretProportionalScale: true,
  liveInterpretFadeTransition: false,
  asrAutoFallback: "on-demand",
  ocrEnabled: false,
  asrLanguage: "auto",
  asrSiliconFlowPreBillingDismissed: false,
  asrSiliconFlowPaidConfirmed: false,
  liveCaptionPlatformId: "local-sensevoice",
  liveCaptionCloudConfirmedProviderId: "",
  activeSearchProviderId: "",
  webSearchEnabled: true,
  webSearchMaxToolCalls: 5,
  allowPaidSearchProviders: false,
  searchPresetsAutoActivated: false,
  bilingualSubtitles: false,
  secondarySubtitleLang: "en-US",
  readerBilingualTargetLang: "zh",
  bilingualDisplayOrder: "original-first",
  subtitleSegmentationStrategy: "auto",
  readerFontSizeScale: 100,
  chatLineHeight: 160,
  chatParagraphSpacing: 12,
  customPanelWidthEnabled: false,
  customPanelWidth: 540,
  readerSplitLayout: false,
  biliSidePanelReduceMargins: true,
  generalChatMode: "tab",
  showReaderThemeButton: true,
  showReaderDetachButton: true,
  detachedWindowMode: "pip",
  autoOpenReader: false,
  showVideoPageReaderButton: true,
  timestampSeekAutoPlay: true,
  chatHistoryMaxCount: 0,
  videoCacheMaxMb: 150,
  enableExtraPlaybackRates: false,
  enableWatchLaterRemoveButton: false,
  enableEnhancedPlayerSubtitles: true,
  noteExportTemplate: "",
  obsidianVaultName: "",
  obsidianFolder: "",
  playerAiActionMode: "summary",
  playerAiAutoExportNote: false,
  notePromptPreset: "general",
  noteCustomPrompt: "",
  noteExportTarget: "download",
  noteDownloadSubdir: "",
  noteIncludeKeyframes: false,
  noteIncludeDateInFilename: true,
  autoGenerateOverview: true,
  overviewSummaryMode: "fast",
  overviewAiSummary: true,
  overviewAiChapters: true,
  overviewDanmakuHotspots: false,
  autoGenerateQuestions: true,
  showChatTimeline: true,
  chatTimelineCompact: false,
  chatTimelineRight: false,
  summaryIncludeComments: false,
  summaryIncludeDanmaku: false,
  chatFollowUpMode: "queue",
  chatSendOnEnter: true,
  shortcuts: {}
};
