import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import type {
  ChatSessionMessage,
  ConversationSummaryItem,
  LiveTextToolSummaryItem,
  OrdinaryConversation
} from "@biliscript/core/ai/conversation-types";
import type {
  AiContext,
  CapturedVideoFrame,
  StreamChatEvent,
  VideoFrameCaptureRequest
} from "@biliscript/core/ai/types";
import type { AsrPreviewSessionSnapshot } from "@biliscript/core/asr/preview-session";
import type { NoteHighlightItem } from "@biliscript/core/notes/template";
import type { ExportArtifactResult, ExportDeliveryMode } from "@biliscript/core/ports/export";
import type { DownloadFormat, KnownSettings, NoteExportTarget } from "@biliscript/core/settings/defaults";
import type { LiveTextToolHistoryEntry } from "@biliscript/core/settings/live-text-tool-history";
import type { ConversationId } from "@biliscript/core/shared/brand";
import type { OverviewAiSections } from "@biliscript/core/shared/overview-sections";
import type { DanmakuResult, HotCommentsResult, SubtitleBodyItem } from "@biliscript/core/shared/video-dto";

export interface RuntimeCapabilities {
  readonly persistsChatTurns?: boolean;
  readonly isFirefox: boolean;
  readonly hasEmbeddedPlayer: boolean;
  readonly supportsTts: boolean;
  readonly supportsLiveCompanion: boolean;
  readonly supportsBuiltinOfflineAsr: boolean;
  readonly supportsHoverExplain: boolean;
  readonly supportsPanelResize: boolean;
  readonly supportsPanelClose?: boolean;
  readonly supportsBrowserSidePanel: boolean;
  readonly supportsDetachedWindow: boolean;
  readonly supportsShortcuts: boolean;
  readonly supportsHostPermissionRecovery: boolean;
  readonly supportsAgentBridge: boolean;
  readonly supportsMcp: boolean;
  readonly supportsScreenshot: boolean;
  readonly supportsVideoFrames: boolean;
  readonly supportsBatchSummary?: boolean;
}

export interface PlayerTarget {
  clipKey: string;
  pageIndex?: number;
  seconds?: number;
  autoplay?: boolean;
}

export interface PlaybackState {
  seconds: number;
  paused: boolean;
  rate: number;
}

export interface PlayerAdvanceResult {
  readonly triggered: boolean;
  readonly reason?: "no-next-button" | "player-unavailable";
}

export interface PlayerBridge {
  seek(target: PlayerTarget): Promise<void>;
  getPlaybackState?(clipKey: string): Promise<PlaybackState>;
  setPlaybackRate?(clipKey: string, rate: number): Promise<void>;
  captureFrames?(clipKey: string, request: VideoFrameCaptureRequest): Promise<CapturedVideoFrame[]>;
  canAdvanceToNextVideo?(): Promise<boolean>;
  advanceToNextVideo?(): Promise<PlayerAdvanceResult>;
}

export type ReaderProviderKind = "ai" | "asr" | "search" | "live";

export interface ReaderProvider {
  id: string;
  name: string;
  baseUrl: string;
  presetId?: string;
  type?: string;
  model?: string;
  models?: string[];
  protocol?: string;
  enabled?: boolean;
  requiresKey?: boolean;
  hasSavedKey?: boolean;
  supportsTimestamps?: boolean;
  language?: string;
  tencentAppId?: string;
  voiceId?: string;
}

export type ReaderProviderInput = ReaderProvider & { apiKey?: string };

export interface ReaderSubtitles {
  body: SubtitleBodyItem[];
  trackId?: string;
  language?: string;
}

export interface ReaderLoadedSubtitles extends ReaderSubtitles {
  secondary?: ReaderSubtitles;
}

export interface ReaderTaskId {
  clipKey: string;
  requestId: string;
}

export type ReaderTask = ReaderTaskId & (
  | { kind: "overview"; costConfirmed?: boolean; forceRefresh?: boolean; sections?: OverviewAiSections }
  | { kind: "asr"; providerId?: string; language?: string }
  | { kind: "translation"; targetLanguage: string; trackId?: string }
  | {
      kind: "chat";
      costConfirmed?: boolean;
      conversationId: ConversationId;
      messages: ChatSessionMessage[];
      providerId?: string;
      model?: string;
    }
);

export interface ReaderSnapshot {
  clip: AiContext;
  asrEligible?: boolean;
  conversationId?: ConversationId;
  overview: OverviewAnalysis | null;
  secondary?: ReaderSubtitles;
  noteDraft: string;
  highlights: NoteHighlightItem[];
  activeTasks: Array<{
    requestId: string;
    kind: ReaderTask["kind"];
    progress?: string;
    partialText?: string;
    partialThinking?: string;
    conversationId?: ConversationId;
  }>;
}

export type ReaderTaskEvent = ReaderTaskId & (
  | {
      type: "progress";
      message: string;
      fraction?: number;
      preview?: Pick<AsrPreviewSessionSnapshot, "islands" | "coveredDurationSec" | "completedChunkIndices" | "totalChunks">;
    }
  | { type: "overview-delta"; text: string }
  | { type: "overview-ready"; analysis: OverviewAnalysis }
  | { type: "asr-ready"; subtitles: ReaderSubtitles }
  | { type: "translation-delta"; startIndex: number; items: SubtitleBodyItem[] }
  | { type: "translation-ready"; subtitles: ReaderSubtitles }
  | { type: "chat"; conversationId: ConversationId; event: StreamChatEvent }
  | { type: "cancelled" }
  | { type: "failed"; error: string; permissionOrigin?: string }
);

export type ReaderEvent =
  | ReaderTaskEvent
  | { type: "snapshot"; clipKey: string; snapshot: ReaderSnapshot }
  | { type: "playback"; clipKey: string; state: PlaybackState }
  | { type: "settings"; clipKey: string; changes: Partial<KnownSettings> }
  | { type: "load-error"; clipKey: string; error: string };

export type ReaderExport = { clipKey: string; fileName: string; mode: ExportDeliveryMode } & (
  | { kind: "note"; markdown: string; target?: NoteExportTarget }
  | { kind: "subtitles"; format: DownloadFormat; text: string }
  | { kind: "quote"; pngBase64: string }
);

export type ReaderConversation = OrdinaryConversation | (
  Omit<LiveTextToolSummaryItem, "recordCount"> & Pick<LiveTextToolHistoryEntry, "messages" | "records">
);

export interface ReaderHost {
  getSettings(): Promise<KnownSettings>;
  saveSettings(changes: Partial<KnownSettings>): Promise<void>;
  listProviders(kind: ReaderProviderKind): Promise<ReaderProvider[]>;
  saveProviders(kind: ReaderProviderKind, providers: ReaderProviderInput[]): Promise<ReaderProvider[]>;
  deleteProvider(kind: ReaderProviderKind, providerId: string): Promise<ReaderProvider[]>;
  testProvider(kind: ReaderProviderKind, provider: ReaderProviderInput): Promise<{ ok: true } | { ok: false; error: string }>;
  listModels(provider: ReaderProviderInput): Promise<string[]>;
  loadSubtitles(clipKey: string, trackId?: string): Promise<ReaderLoadedSubtitles>;
  loadCommunity(clipKey: string): Promise<{ comments: HotCommentsResult; danmaku: DanmakuResult }>;
  loadOverview(clipKey: string): Promise<OverviewAnalysis | null>;
  startTask(task: ReaderTask): Promise<void>;
  cancelTask(task: ReaderTaskId): Promise<void>;
  listConversations(): Promise<ConversationSummaryItem[]>;
  loadConversation(id: ConversationId): Promise<ReaderConversation | null>;
  saveConversation(conversation: OrdinaryConversation): Promise<void>;
  deleteConversation(id: ConversationId): Promise<void>;
  saveNoteDraft(clipKey: string, markdown: string): Promise<void>;
  saveHighlights(clipKey: string, highlights: NoteHighlightItem[]): Promise<void>;
  exportArtifact(artifact: ReaderExport): Promise<ExportArtifactResult>;
  requestHostPermission?(origin: string): Promise<boolean>;
}
