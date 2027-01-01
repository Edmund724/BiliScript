import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import type { ChatSearchSource, ChatTranscriptMode } from "@biliscript/core/ai/chat-protocol";
import type { ChatSessionMessage } from "@biliscript/core/ai/conversation-types";
import type { AiContext, ChatMessage, StreamChatEvent } from "@biliscript/core/ai/types";
import type { ConversationBudgetState } from "@biliscript/core/ai/ladder";
import type { AsrPreviewSessionSnapshot } from "@biliscript/core/asr/preview-session";
import type { KnownSettings } from "@biliscript/core/settings/defaults";
import type { ConversationId } from "@biliscript/core/shared/brand";
import type { ContactSheetLayoutKind, ContactSheetMode } from "@biliscript/core/shared/contact-sheet";
import type { OverviewAiSections } from "@biliscript/core/shared/overview-sections";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";

export type ReaderProviderKind = "ai" | "asr" | "search" | "live";

export interface ReaderProvider {
  id: string;
  name: string;
  baseUrl: string;
  presetId?: string;
  apiKeyUrl?: string;
  type?: string;
  model?: string;
  models?: string[];
  protocol?: string;
  protocolBaseUrls?: Record<string, string>;
  enabled?: boolean;
  requiresKey?: boolean;
  hasSavedKey?: boolean;
  chatAvailable?: boolean;
  defaultAvailable?: boolean;
  translationAvailable?: boolean;
  modelLabels?: Record<string, string>;
  supportsTimestamps?: boolean;
  language?: string;
  streamingUrl?: string;
  streamingModel?: string;
  streamingLanguage?: string;
  streamingProtocol?: string;
  tencentAppId?: string;
  streamingIssue?: string;
  voiceId?: string;
}

export type ReaderProviderInput = ReaderProvider & { apiKey?: string };

export interface ReaderSubtitles {
  body: SubtitleBodyItem[];
  trackId?: string;
  language?: string;
}

export interface ReaderLoadedSubtitles extends ReaderSubtitles {
  timestampsReliable: boolean;
  secondary?: ReaderSubtitles;
}

export interface ReaderTaskId {
  clipKey: string;
  requestId: string;
}

export type ReaderTask = ReaderTaskId & (
  | {
      kind: "overview";
      costConfirmed?: boolean;
      forceRefresh?: boolean;
      sections?: OverviewAiSections;
      deep?: boolean;
    }
  | { kind: "asr"; providerId?: string; language?: string }
  | { kind: "translation"; targetLanguage: string; trackId?: string }
  | {
      kind: "chat";
      costConfirmed?: boolean;
      conversationId: ConversationId;
      budgetState?: ConversationBudgetState;
      activeSegmentId?: string;
      historySegmentId?: string;
      incremental?: boolean;
      replaceFromId?: string;
      messages: ChatSessionMessage[];
      displayedOverview?: OverviewAnalysis;
      chatClip?: AiContext;
      providerId?: string;
      model?: string;
      thinkingLevel?: string;
      search?: {
        webSearchEnabled: boolean;
        allowPaidSearchProviders: boolean;
        activeSearchProviderId: string;
      };
      transcriptMode?: ChatTranscriptMode;
    }
);

export type ReaderStreamChatEvent =
  | Exclude<StreamChatEvent, { type: "done" }>
  | { type: "done"; questions?: string[] }
  | {
      type: "tool-call";
      id?: string;
      name: string;
      args: { query: string };
      status?: string;
    }
  | {
      type: "tool-result";
      id?: string;
      name: string;
      query: string;
      status: "done" | "failed" | "cancelled";
      resultCount?: number;
      sources: ChatSearchSource[];
    }
  | {
      type: "tool-turn";
      messages: ChatMessage[];
    };

export type ReaderTaskEvent = ReaderTaskId & (
  | {
      type: "progress";
      message: string;
      fraction?: number;
      preview?: Pick<AsrPreviewSessionSnapshot, "islands" | "coveredDurationSec" | "completedChunkIndices" | "totalChunks">;
    }
  | { type: "overview-delta"; text: string; reset?: boolean; chapter?: OverviewAnalysis["chapters"][number]; hasConclusion?: true }
  | { type: "overview-ready"; analysis: OverviewAnalysis }
  | { type: "asr-ready"; subtitles: ReaderSubtitles }
  | { type: "translation-delta"; startIndex: number; items: SubtitleBodyItem[] }
  | { type: "translation-ready"; subtitles: ReaderSubtitles }
  | { type: "chat"; conversationId: ConversationId; event: ReaderStreamChatEvent }
  | { type: "cancelled" }
  | { type: "failed"; error: string; permissionOrigin?: string }
);

export interface ContactSheetRequest {
  mode: ContactSheetMode;
  times?: readonly number[];
  spanSeconds?: number;
  maxFrames?: number;
  detail?: "low" | "high";
}

export interface ContactSheetAttachmentMeta {
  mode: ContactSheetMode;
  layoutKind: ContactSheetLayoutKind;
  canvasWidth: number;
  canvasHeight: number;
  timestamps: readonly number[];
  cellCount: number;
  droppedDarkCount?: number;
  droppedDuplicateCount?: number;
  usedDedupeFallback?: boolean;
  usedPeakFallback?: boolean;
  mime?: string;
  byteSize?: number;
}

export interface ReaderHost {
  getSettings(): Promise<KnownSettings>;
  saveSettings(changes: Partial<KnownSettings>): Promise<void>;
  listProviders(kind: ReaderProviderKind): Promise<ReaderProvider[]>;
  saveProviders(kind: ReaderProviderKind, providers: ReaderProviderInput[]): Promise<ReaderProvider[]>;
  deleteProvider(kind: ReaderProviderKind, providerId: string): Promise<ReaderProvider[]>;
  testProvider(kind: ReaderProviderKind, provider: ReaderProviderInput): Promise<{ ok: true } | { ok: false; error: string }>;
  listModels(provider: ReaderProviderInput): Promise<string[]>;
}
