import type { QuizPatch, QuizProgress } from "@biliscript/core/ai/quiz-progress";
import type { GeneralIndexChange, GeneralMessageQuery } from "@biliscript/core/ai/general-history-port";
import type { AsrRecoveryReply, AsrRecoveryRequest } from "../asr/recovery-protocol.js";
import type { AsrAutoFallbackMode, NoteExportTarget, PlayerAiActionMode, Settings } from "@biliscript/core/settings/defaults";
import type {
  AiProviderPreset,
  AsrProviderPreset,
  SearchProviderPreset
} from "@biliscript/core/settings/presets";
import type { AiProvider, CapturedVideoFrame, ImagePart, ProviderListEntry, SubtitleBodyItem, VideoFrameCaptureRequest } from "@biliscript/core/ai/types";
import type { ToolApprovalDecision } from "@biliscript/core/ai/tool-registry";
import type { NativeVideoContextPayload } from "@biliscript/core/ai/youtube-native-video";
import type { BrowserScope, BrowserTaskOperation, BrowserTaskReply } from "../browser/protocol.js";
import type { ChatMsg } from "../ai/ladder.js";
import type { ChatTranscriptMode, ChatTurnKind } from "../chat/protocol.js";
import type { SummaryReplacementCandidate } from "@biliscript/core/ai/conversation-types";
import type { ChatMcpSelection } from "../chat/mcp-prefs.js";
import type { AsrProvider } from "../asr/asr-provider-store.js";
import type {
  OfflineModelOp,
  OfflineModelStatusSnapshot
} from "../asr/offline-model-protocol.js";
import type { OfflineModelSourceId } from "../asr/offline-model-registry.js";
import type { SearchProvider } from "@biliscript/core/search/search-provider-normalize";
import type { FailureKind } from "@biliscript/core/shared/fallback-policy";
import type { AiCooldownMap, AiFallbackPrefs, AiFallbackTarget } from "../core/ai-fallback-prefs.js";
import type { NormalizedSearchResult } from "@biliscript/core/search/adapters/types";
import type { SearchChainCandidate } from "@biliscript/core/search/search-chain-resolve";
import type { SearchCacheEntryView } from "../search/search-cache.js";
import type { SegmentCacheContextFields } from "@biliscript/core/ai/segment-cache-key-fields";
import type { L1VideoIndexCacheRecord } from "@biliscript/core/ai/long-video-hybrid-types";
import type {
  AiArtifactFamily,
  AiArtifactRecord,
  ChatAttachmentsUsage,
  ChatImageRecord,
  ConversationMetaRecord,
  ConversationSearchHit,
  ConversationSummaryAnchor,
  NoteDraftStoreRecord,
  NoteHighlightBucketRecord,
  PersistedConversationRecord,
  PutChatImageInput,
  SubtitlePageHeaderRecord,
  SubtitlePageRecord,
  SubtitleTrackStorageKind,
  VideoCacheUsage
} from "../subtitle/idb-store.js";
import type { TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import type { ReadingFontState } from "@biliscript/core/shared/reading-font";
import { SUPPORT_PATHS } from "./support-paths.js";
import type { FeedbackCatalog, FeedbackRecord } from "@biliscript/core/shared/feedback";
import type { DanmakuDigest, DanmakuStatus, HotComment, HotCommentsStatus } from "@biliscript/core/shared/video-dto";
import type {
  AgentBridgeAsrDiagnostics,
  AgentBridgeContentCommentsResult,
  AgentBridgeContentSubtitlesResult,
  AgentBridgeDiagnosticCheck,
  AgentBridgeErrorCode,
  AgentBridgeFramesResult,
  AgentBridgeRemoteTarget,
  AgentBridgePairErrorReason,
  AgentBridgeSubtitlesResult,
  AgentBridgeTabSnapshot,
  OpenVideoResult
} from "../agent-bridge/protocol.js";
import type { AgentBridgeHostCommand } from "../agent-bridge/host-protocol.js";
import type { LiveFailureKind } from "../live/live-session-tracker.js";
import type {
  VideoFrameDetail,
  VideoFrameQualityWarning,
  VideoFrameResolution
} from "@biliscript/core/shared/video-frame-detail";
import type { BiliContentKind, SiteId } from "@biliscript/reader/shared/site";
import type { VideoPlayerControlResult } from "@biliscript/core/shared/video-player-control";
import {
  isValidSidePanelIntent,
  isValidSidePanelMigrationSnapshot,
  isValidSidePanelTabBridgeEvent,
  SIDE_PANEL_PAGE_PATH,
  SIDE_PANEL_PORT_NAME,
  type SidePanelBridgeCommentsResult,
  type SidePanelBridgeScreenshotResult,
  type SidePanelBridgeSecondarySubtitle,
  type SidePanelBridgeSubtitlesResult,
  type SidePanelChatIntentPayload,
  type SidePanelCloseCommand,
  type SidePanelCloseReason,
  type SidePanelHelloMessage,
  type SidePanelIntent,
  type SidePanelIntentCommand,
  type SidePanelLiveAction,
  type SidePanelLiveStatusSnapshot,
  type SidePanelLoopRange,
  type SidePanelMigrationChatDraft,
  type SidePanelMigrationDraftImage,
  type SidePanelMigrationSettings,
  type SidePanelMigrationSnapshot,
  type SidePanelMigrationTab,
  type SidePanelPlaybackState,
  type SidePanelPlayerCommand,
  type SidePanelPortClientMessage,
  type SidePanelPortHostMessage,
  type SidePanelReadyMessage,
  type SidePanelResolvedAudioSource,
  type SidePanelTabBridgeEvent,
  type SidePanelTabEventPortMessage,
  type SidePanelTabUpdatedEvent,
  type SidePanelTabVideoContext,
  type SidePanelVideoPageItem
} from "./side-panel-protocol.js";

export {
  isValidSidePanelIntent,
  isValidSidePanelMigrationSnapshot,
  isValidSidePanelTabBridgeEvent,
  SIDE_PANEL_PAGE_PATH,
  SIDE_PANEL_PORT_NAME,
  type SidePanelBridgeCommentsResult,
  type SidePanelBridgeScreenshotResult,
  type SidePanelBridgeSecondarySubtitle,
  type SidePanelBridgeSubtitlesResult,
  type SidePanelChatIntentPayload,
  type SidePanelCloseCommand,
  type SidePanelCloseReason,
  type SidePanelHelloMessage,
  type SidePanelIntent,
  type SidePanelIntentCommand,
  type SidePanelLiveAction,
  type SidePanelLiveStatusSnapshot,
  type SidePanelLoopRange,
  type SidePanelMigrationChatDraft,
  type SidePanelMigrationDraftImage,
  type SidePanelMigrationSettings,
  type SidePanelMigrationSnapshot,
  type SidePanelMigrationTab,
  type SidePanelPlaybackState,
  type SidePanelPlayerCommand,
  type SidePanelPortClientMessage,
  type SidePanelPortHostMessage,
  type SidePanelReadyMessage,
  type SidePanelResolvedAudioSource,
  type SidePanelTabBridgeEvent,
  type SidePanelTabEventPortMessage,
  type SidePanelTabUpdatedEvent,
  type SidePanelTabVideoContext,
  type SidePanelVideoPageItem
};

export type ReaderEnterChatPayload = {
  prompt?: string;
  mode?: PlayerAiActionMode;
  turnKind?: "player-ai" | "video-note";
};

export type ReaderEnterOverviewPayload = {
  manual?: boolean;
};

export type ReaderEnterMessage = {
  type: "reader-enter";
  readerUrl?: string;
  chat?: ReaderEnterChatPayload;
  overview?: ReaderEnterOverviewPayload;
  migration?: SidePanelMigrationSnapshot;
};

export type ReaderEnterResponse =
  | { ok: true }
  | { ok: false; error?: string };

export type ReaderToggleMessage = {
  type: "reader-toggle";
  readerUrl?: string;
};

export type ReaderToggleResponse =
  | { ok: true; open: boolean }
  | { ok: false; error?: string };

export type TogglePlayerSubtitlesMessage = {
  type: "toggle-player-subtitles";
};

export type TogglePlayerSubtitlesResponse =
  | { ok: true; active: boolean }
  | { ok: false; error?: string };

export type ReaderRestoreMessage = {
  type: "reader-restore";
  readerUrl?: string;
};

export type ReaderRestoreResponse = { ok: true } | { ok: false; error?: string };

export type LiveSessionTakeoverMessage = {
  type: "live-session-takeover";
};
export type LiveSessionTakeoverResponse = { ok: true } | { ok: false };

export type AgentBridgeSnapshotMessage = { type: "agent-bridge-snapshot" };
export type AgentBridgeSnapshotResponse =
  | { ok: true; snapshot: Omit<AgentBridgeTabSnapshot, "tabId"> }
  | { ok: false; error?: string; error_code?: AgentBridgeErrorCode; retryable?: boolean; repair_hint?: string };
export type AgentBridgeSubtitlesMessage = { type: "agent-bridge-read-subtitles"; remote?: AgentBridgeRemoteTarget };
export type AgentBridgeSubtitlesResponse =
  | { ok: true; result: AgentBridgeContentSubtitlesResult }
  | { ok: false; error?: string; error_code?: AgentBridgeErrorCode; retryable?: boolean; repair_hint?: string };
export type AgentBridgeTranscribeMessage = {
  type: "agent-bridge-transcribe";
  remote?: AgentBridgeRemoteTarget;
  force?: boolean;
};
export type AgentBridgeTranscribeResponse =
  | { ok: true; result: AgentBridgeContentSubtitlesResult }
  | { ok: false; error?: string; error_code?: AgentBridgeErrorCode; retryable?: boolean; repair_hint?: string };
export type AgentBridgeCommentsMessage = { type: "agent-bridge-comments"; remote?: AgentBridgeRemoteTarget };
export type AgentBridgeCommentsResponse =
  | { ok: true; result: AgentBridgeContentCommentsResult }
  | { ok: false; error?: string; error_code?: AgentBridgeErrorCode; retryable?: boolean; repair_hint?: string };
export type AgentBridgeFrameMessage = {
  type: "agent-bridge-frame";
  remote?: AgentBridgeRemoteTarget;
  bvid: string;
  cid: string;
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
  targetTime?: number;
  times?: number[];
  spanSeconds?: number;
  detail?: VideoFrameDetail;
  mode?: "single" | "storyboard" | "slides" | "peaks";
  durationSec?: number;
  peakItems?: Array<{ timeSec: number; content?: string; count?: number; weight?: number }>;
};
export type AgentBridgeFrameResponse =
  | { ok: true; result: AgentBridgeFramesResult }
  | { ok: false; error?: string; error_code?: AgentBridgeErrorCode; retryable?: boolean; repair_hint?: string };

export type SidePanelStateChangedMessage = {
  type: "side-panel-state-changed";
  open: boolean;
};

export type SidePanelStateChangedResponse =
  | { ok: true; migration?: SidePanelMigrationSnapshot }
  | { ok: false; error?: string };

export type SidePanelBridgeGetContextMessage = {
  type: "side-panel-bridge-get-context";
};

export type SidePanelBridgeGetContextResponse =
  | { ok: true; context: SidePanelTabVideoContext }
  | { ok: false; error?: string };

export type SidePanelBridgeFetchSubtitlesMessage = {
  type: "side-panel-bridge-fetch-subtitles";
  retryAsrId?: string;
  resumeAsrId?: string;
  forceRefresh?: boolean;
  manualAsr?: boolean;
  onDemandAsr?: boolean;
  requestId?: string;
};

export type SidePanelBridgeFetchSubtitlesResponse =
  | { ok: true; result: SidePanelBridgeSubtitlesResult }
  | { ok: false; error?: string };

export type SidePanelBridgeCancelAsrMessage = {
  type: "side-panel-bridge-cancel-asr";
  requestId: string;
};

export type SidePanelBridgeCancelAsrResponse =
  | { ok: true; cancelled: boolean }
  | { ok: false; error?: string };

export type SidePanelBridgeFetchCommentsMessage = {
  type: "side-panel-bridge-fetch-comments";
  limit?: number;
};

export type SidePanelBridgeFetchCommentsResponse =
  | { ok: true; result: SidePanelBridgeCommentsResult }
  | { ok: false; error?: string };

export type SidePanelBridgePlayerCommandMessage = {
  type: "side-panel-bridge-player-command";
  payload: SidePanelPlayerCommand;
};

export type SidePanelBridgePlayerCommandResponse =
  | {
      ok: true;
      playback: SidePanelPlaybackState;
    }
  | { ok: false; error?: string };

export type SidePanelBridgeSyncPlayerSubtitlesMessage = {
  type: "side-panel-bridge-sync-player-subtitles";
  primary?: {
    id: string;
    url: string;
    lang: string;
    body: SubtitleBodyItem[];
  };
  secondary?: {
    id: string;
    url: string;
    body: SubtitleBodyItem[];
  } | null;
};

export type SidePanelBridgeSyncPlayerSubtitlesResponse =
  | { ok: true }
  | { ok: false; error?: string };

export type SidePanelBridgeResolveAudioSourceMessage = {
  type: "side-panel-bridge-resolve-audio-source";
  bvid?: string;
  cid?: string;
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
  expectedDurationSec?: number;
  isPreviewHint?: boolean;
};

export type SidePanelBridgeResolveAudioSourceResponse =
  | { ok: true; source: SidePanelResolvedAudioSource }
  | { ok: false; error?: string };

export type SidePanelBridgeCaptureScreenshotMessage = {
  type: "side-panel-bridge-capture-screenshot";
  theme?: "light" | "dark";
  palette?: "flyme" | "editorial";
};

export type SidePanelBridgeCaptureScreenshotResponse =
  | { ok: true; result: SidePanelBridgeScreenshotResult }
  | { ok: false; error?: string };

export type SidePanelBridgeCancelScreenshotMessage = {
  type: "side-panel-bridge-cancel-screenshot";
};

export type SidePanelBridgeCancelScreenshotResponse =
  | { ok: true; cancelled: boolean }
  | { ok: false; error?: string };

export type SidePanelBridgeCaptureVideoFramesMessage = {
  type: "side-panel-bridge-capture-video-frames";
  request?: VideoFrameCaptureRequest;
  site?: SiteId;
  bvid?: string;
  cid?: string;
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
};

export type SidePanelBridgeCaptureVideoFramesResponse =
  | { ok: true; frame: CapturedVideoFrame }
  | { ok: true; frames: CapturedVideoFrame[] }
  | { ok: false; error?: string };

export type SidePanelBridgeLiveActionMessage = {
  type: "side-panel-bridge-live-action";
  payload: SidePanelLiveAction;
};

export type SidePanelBridgeLiveActionResponse =
  | { ok: true; status: SidePanelLiveStatusSnapshot }
  | { ok: false; error?: string };

export type SidePanelBridgeContentMessage =
  | SidePanelBridgeGetContextMessage
  | SidePanelBridgeFetchSubtitlesMessage
  | SidePanelBridgeCancelAsrMessage
  | SidePanelBridgeFetchCommentsMessage
  | SidePanelBridgePlayerCommandMessage
  | SidePanelBridgeSyncPlayerSubtitlesMessage
  | SidePanelBridgeResolveAudioSourceMessage
  | SidePanelBridgeCaptureScreenshotMessage
  | SidePanelBridgeCancelScreenshotMessage
  | SidePanelBridgeCaptureVideoFramesMessage
  | SidePanelBridgeLiveActionMessage;

export type HostUrlChangedMessage = { type: "host-url-changed" };
export type HostUrlChangedResponse = { ok: true; version: string } | { ok: false };

export type ContentScriptMessage =
  | HostUrlChangedMessage
  | ReaderEnterMessage
  | ReaderToggleMessage
  | TogglePlayerSubtitlesMessage
  | ReaderRestoreMessage
  | SidePanelStateChangedMessage
  | SidePanelBridgeGetContextMessage
  | SidePanelBridgeFetchSubtitlesMessage
  | SidePanelBridgeCancelAsrMessage
  | SidePanelBridgeFetchCommentsMessage
  | SidePanelBridgePlayerCommandMessage
  | SidePanelBridgeSyncPlayerSubtitlesMessage
  | SidePanelBridgeResolveAudioSourceMessage
  | SidePanelBridgeCaptureScreenshotMessage
  | SidePanelBridgeCancelScreenshotMessage
  | SidePanelBridgeCaptureVideoFramesMessage
  | SidePanelBridgeLiveActionMessage
  | LiveSessionTakeoverMessage
  | AgentBridgeSnapshotMessage
  | AgentBridgeSubtitlesMessage
  | AgentBridgeTranscribeMessage
  | AgentBridgeCommentsMessage
  | AgentBridgeFrameMessage;

export type ContentScriptMessageType = ContentScriptMessage["type"];

export type GetSettingsMessage = { type: "get-settings" };
export type GetSettingsResponse =
  | { ok: true; settings: Settings }
  | { ok: false; error?: string };
export type SaveSettingsMessage = { type: "save-settings"; settings?: unknown };
export type SaveSettingsResponse = { ok: true } | { ok: false; error?: string };
export type BrowserCommandInfo = {
  name: string;
  shortcut: string;
  description?: string;
};
export type GetBrowserCommandsMessage = { type: "get-browser-commands" };
export type GetBrowserCommandsResponse =
  | { ok: true; commands: BrowserCommandInfo[] }
  | { ok: false; error?: string };
export type OpenBrowserShortcutsMessage = { type: "open-browser-shortcuts" };
export type OpenBrowserShortcutsResponse =
  | { ok: true }
  | { ok: false; error?: string; manualGuide?: string };
const READING_FONT_ACTIONS = ["download", "enable", "disable", "delete", "read", "preview", "license"] as const;
export type ReadingFontMessage = { type: "reading-font"; action: typeof READING_FONT_ACTIONS[number] };
export type ReadingFontResponse =
  | { ok: true; state: ReadingFontState; data?: string; sample15?: string; sample20?: string }
  | { ok: false; error: string };
export type AgentBridgeStatusMessage = { type: "agent-bridge-status" };
export type AgentBridgeStatusResponse =
  | {
      ok: true;
      connected: boolean;
      needsPairing?: boolean;
      pairingWindowOpen?: boolean;
      bridgeOutdated?: boolean;
      bridgeVersion?: string;
      protocolVersion?: number;
      asr?: AgentBridgeAsrDiagnostics;
      diagnostics?: AgentBridgeDiagnosticCheck[];
    }
  | { ok: false; error?: string };
export type AgentBridgeConnectMessage = { type: "agent-bridge-connect" };
export type AgentBridgeConnectResponse =
  | {
      ok: true;
      connected: boolean;
      needsPairing?: boolean;
      pairingWindowOpen?: boolean;
      bridgeOutdated?: boolean;
      bridgeVersion?: string;
      protocolVersion?: number;
    }
  | { ok: false; error?: string };
export type AgentBridgeTestMessage = { type: "agent-bridge-test"; url?: unknown };
export type AgentBridgeTestResponse =
  | {
      ok: true;
      connected: boolean;
      needsPairing?: boolean;
      pairingWindowOpen?: boolean;
      bridgeOutdated?: boolean;
      bridgeVersion?: string;
      protocolVersion?: number;
    }
  | { ok: false; error?: string };
export type AgentBridgePairMessage = { type: "agent-bridge-pair"; code?: string; url?: unknown };
export type AgentBridgePairResponse =
  | { ok: true; connected: boolean; reason?: AgentBridgePairErrorReason; attemptsLeft?: number; error?: string }
  | { ok: false; error?: string };
export type AgentBridgeHostRequestMessage = {
  type: "agent-bridge-host-request";
  command: AgentBridgeHostCommand;
  options?: unknown;
  timeoutMs?: number;
  requestId?: string;
};
export type AgentBridgeHostRequestResponse =
  | { ok: true; result: unknown }
  | { ok: false; error?: string; code?: string; aborted?: boolean };
export type AgentBridgeHostCancelMessage = {
  type: "agent-bridge-host-cancel";
  requestId: string;
};
export type AgentBridgeHostCancelResponse =
  | { ok: true; cancelled: boolean }
  | { ok: false; error?: string };
export type RequestProviderOriginsMessage = {
  type: "request-provider-origins";
  baseUrls?: unknown;
};
export type RequestProviderOriginsResponse = { ok: true } | { ok: false; error?: string };
export type CheckProviderOriginMessage = {
  type: "check-provider-origin";
  origin?: unknown;
};
export type CheckProviderOriginStatus = "granted" | "denied" | "invalid-origin" | "ipc-error";
export type CheckProviderOriginResponse =
  | { granted: true; status: "granted" }
  | { granted: false; status: "denied" | "invalid-origin" | "ipc-error" };
export type RevokeProviderOriginMessage = {
  type: "revoke-provider-origin";
  origin?: unknown;
};
export type RevokeProviderOriginResponse = {
  origins: string[];
  revoked: boolean;
};
export type CheckOptionalPermissionMessage = {
  type: "check-optional-permission";
  permission?: unknown;
};
export type CheckOptionalPermissionResponse =
  | { ok: true; granted: boolean }
  | { ok: false; granted?: false; error?: string };
export type RequestOptionalPermissionMessage = {
  type: "request-optional-permission";
  permission?: unknown;
};
export type RequestOptionalPermissionResponse = { ok: true } | { ok: false; error?: string };
export type DownloadNoteArtifactMessage = {
  type: "download-note-artifact";
  markdown: string;
  fileName: string;
  subdir?: string;
};
export type DownloadNoteArtifactResponse =
  | { ok: true; downloadId: number }
  | { ok: false; fallbackRequired?: boolean; error?: string };
export type EnsureOffscreenMessage = { type: "ensure-offscreen"; origin?: string; recreate?: boolean };
export type EnsureOffscreenResponse =
  | { ok: true; ensured: boolean; granted?: true }
  | { ok: false; error?: string; granted?: false; status?: Exclude<CheckProviderOriginStatus, "granted"> };
export type PlayerAiQuickActionMessage = {
  type: "player-ai-quick-action";
  tabId?: number;
};
export type PlayerAiQuickActionResponse = { ok: true } | { ok: false; error?: string };
export type FetchJsonMessage = { type: "fetch-json"; url?: string; timeoutMs?: number };
export type FetchJsonResponse =
  | { ok: true; data: unknown }
  | { ok: false; error?: string };
export type FetchDanmakuSegmentMessage = { type: "fetch-danmaku-segment"; cid: string; segmentIndex: number };
export type FetchDanmakuSegmentResponse =
  | { ok: true; dataBase64: string }
  | { ok: false; error?: string };

export type { ProviderListEntry };
export type AsrProviderListEntry = AsrProvider & { hasSavedKey: boolean; tencentAppId?: string };
export type SearchProviderListEntry = SearchProvider & { hasSavedKey: boolean };

export type AiProvidersListMessage = { type: "ai-providers-list" };
export type AiProvidersListResponse =
  | { ok: true; providers: ProviderListEntry[] }
  | { ok: false; error?: string };
export type AiPresetsListMessage = { type: "ai-presets-list" };
export type AiPresetsListResponse =
  | { ok: true; presets: AiProviderPreset[] }
  | { ok: false; error?: string };
export type GetAiProviderKeyMessage = {
  type: "get-ai-provider-key";
  providerId?: string;
};
export type GetAiProviderKeyResponse =
  | { ok: true; apiKey: string }
  | { ok: false; error?: string };
export type AiProvidersSaveMessage = { type: "ai-providers-save"; providers?: unknown };
export type AiProvidersSaveResponse =
  | { ok: true; providers: ProviderListEntry[] }
  | { ok: false; error?: string };
export type AiProvidersDeleteMessage = {
  type: "ai-providers-delete";
  providerId?: string;
};
export type AiProvidersDeleteResponse =
  | { ok: true; providers: ProviderListEntry[] }
  | { ok: false; error?: string };
export type ProviderHttpMessage = {
  type: "provider-http";
  requestId?: string;
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | undefined;
};
export type ProviderHttpResponse =
  | { ok: true; status: number; body: string; retryAfter?: string }
  | { ok: false; error?: string };
export type ProviderHttpCancelMessage = {
  type: "provider-http-cancel";
  requestId: string;
};
export type ProviderHttpCancelResponse =
  | { ok: true; cancelled: boolean }
  | { ok: false; error?: string };
export type GetAiFallbackPrefsMessage = { type: "get-ai-fallback-prefs" };
export type GetAiFallbackPrefsResponse = { ok: true; prefs: AiFallbackPrefs; cooldowns: AiCooldownMap } | { ok: false; error?: string };
export type AiFallbackHealthMessage = {
  type: "ai-fallback-health";
  target: AiFallbackTarget;
  failure: "first-response" | "rate-limit" | "timeout" | "connection" | null;
  retryAfterMs?: number;
};
export type AiFallbackHealthResponse = { ok: boolean; error?: string };
export type ResolveAiProviderMessage = {
  type: "resolve-ai-provider";
  providerId?: string;
};
export type ResolveAiProviderResponse =
  | {
      ok: true;
      provider: ProviderListEntry;
      apiKey: string;
      model?: string;
      isFallback?: boolean;
    }
  | { ok: false; error?: string };

export type ResolveSubtitleTranslateProviderMessage = {
  type: "resolve-subtitle-translate-provider";
};

export type ResolveSubtitleTranslateProviderResponse =
  | {
      ok: true;
      provider: ProviderListEntry;
      apiKey: string;
      model: string;
      isFallback?: boolean;
    }
  | { ok: false; error?: string };

export type SubtitleTranslateSiliconFlowKeyStatusMessage = {
  type: "subtitle-translate-siliconflow-key-status";
};

export type SubtitleTranslateSiliconFlowKeySaveMessage = {
  type: "subtitle-translate-siliconflow-key-save";
  apiKey: string;
};

export type SubtitleTranslateSiliconFlowKeyResponse =
  | { ok: true; hasOwnKey: boolean; hasAsrKey: boolean }
  | { ok: false; error?: string };

export type SubtitleTranslateSiliconFlowKeyStatusResponse = SubtitleTranslateSiliconFlowKeyResponse;
export type SubtitleTranslateSiliconFlowKeySaveResponse = SubtitleTranslateSiliconFlowKeyResponse;

export type SegmentCacheContext = SegmentCacheContextFields;

export type SegmentCacheLoadSummaryMessage = {
  type: "segment-cache";
  op: "load-summary";
  context?: SegmentCacheContext;
  segmentIndex?: number | string;
  budgetScale?: unknown;
};

export type SegmentCacheLoadSummariesMessage = {
  type: "segment-cache";
  op: "load-summaries";
  context?: SegmentCacheContext;
  segmentIndexes?: Array<number | string>;
  budgetScale?: unknown;
};

export type SegmentCacheSaveSummaryMessage = {
  type: "segment-cache";
  op: "save-summary";
  context?: SegmentCacheContext;
  segmentIndex?: number | string;
  budgetScale?: unknown;
  summary: string;
};

export type SegmentCacheLoadStoredSummariesMessage = {
  type: "segment-cache";
  op: "load-stored-summaries";
  context?: SegmentCacheContext;
  budgetScale?: unknown;
};

export type SegmentCacheLoadL1IndexMessage = {
  type: "segment-cache";
  op: "load-l1-index";
  context?: SegmentCacheContext;
};

export type SegmentCacheMessage =
  | SegmentCacheLoadSummaryMessage
  | SegmentCacheLoadSummariesMessage
  | SegmentCacheSaveSummaryMessage
  | SegmentCacheLoadStoredSummariesMessage
  | SegmentCacheLoadL1IndexMessage;

export type SegmentCacheErrorResponse = { ok: false; error?: string };

export type SegmentCacheResponseMap = {
  "load-summary": { ok: true; summary: string | null } | SegmentCacheErrorResponse;
  "load-summaries": { ok: true; summaries: (string | null)[] } | SegmentCacheErrorResponse;
  "save-summary": { ok: true } | SegmentCacheErrorResponse;
  "load-stored-summaries": { ok: true; summaries: string[] } | SegmentCacheErrorResponse;
  "load-l1-index": { ok: true; l1Index: L1VideoIndexCacheRecord | null } | SegmentCacheErrorResponse;
};

export type SegmentCacheResponse = SegmentCacheResponseMap[SegmentCacheMessage["op"]];

export type SubtitleTimeRange = { from: number; to: number };
export type SubtitleCacheTier = "rawTracks" | "segmentedTracks" | "translatedTracks";

export type WireChatImageRecord = Omit<ChatImageRecord, "blob" | "data"> & {
  dataUrl?: string;
  data?: string;
};

export const CONVERSATIONS_SYNC_SIGNAL_KEY = "biliscript_ai_conversations_sync_v2";
export const BACKGROUND_BATCH_ORIGIN = "background-batch";

export const SUBTITLE_LIBRARY_PORTS = {
  "subtitle-library-pages": "listPageRecords",
  "subtitle-library-artifacts": "listAllAiArtifacts",
  "subtitle-library-conversations": "listConversationMetas",
  "subtitle-library-highlights": "listNoteHighlights"
} as const;
export type SubtitleLibraryPort = keyof typeof SUBTITLE_LIBRARY_PORTS;

export type SubtitleCacheRequestPayloadMap = {
  "asr-recovery": { request: AsrRecoveryRequest };
  "get-page": { bvid: string; cid: string };
  "remember-track": { bvid: string; cid: string; trackId: string };
  "list-page-headers": Record<never, never>;
  "list-pages": Record<never, never>;
  "update-page-meta": {
    bvid: string;
    cid: string;
    site?: SiteId;
    title?: string;
    coverUrl?: string;
  };
  "get-raw": { bvid: string; cid: string; trackKey: string };
  "put-raw": {
    bvid: string;
    cid: string;
    trackKey: string;
    lang?: string;
    kind?: SubtitleTrackStorageKind;
    edited?: boolean;
    items: readonly SubtitleBodyItem[];
  };
  "get-segmented": { bvid: string; cid: string; trackKey: string; segmentationSig: string };
  "put-segmented": {
    bvid: string;
    cid: string;
    trackKey: string;
    segmentationSig: string;
    items: readonly SubtitleBodyItem[];
  };
  "get-translated": {
    bvid: string;
    cid: string;
    sourceTrackKey: string;
    targetLang: string;
    translationSig?: string;
  };
  "upsert-translated": {
    bvid: string;
    cid: string;
    sourceTrackKey: string;
    targetLang: string;
    translationSig: string;
    mode?: "boundary-v3" | "cc-json";
    items: readonly SubtitleBodyItem[];
    replaceRange?: SubtitleTimeRange;
  };
  "delete-entry": { bvid: string; cid: string; tier?: SubtitleCacheTier; key: string };
  "prune-asr": { bvid: string; cid: string; keepTrackKey?: string };
  "clear-translated": { bvid: string; cid: string; sourceTrackKey?: string; targetLang?: string };
  "get-ai-artifact": { key: string };
  "get-ai-artifacts": { keys: string[] };
  "put-ai-artifact": {
    key: string;
    family?: AiArtifactFamily;
    bvid?: string;
    cid?: string;
    payload: unknown;
    createdAt?: number;
    updatedAt?: number;
    lastUsedAt?: number;
  };
  "delete-ai-artifact": { key: string };
  "list-ai-artifacts": { family: AiArtifactFamily; bvid: string; keyPrefix?: string };
  "clear-video": { bvid: string; cid?: string };
  "get-chat-image": { id: string };
  "get-chat-images": { ids: string[] };
  "put-chat-image": { chatImage: PutChatImageInput };
  "delete-chat-images": { ids: string[] };
  "delete-chat-images-by-conversations": { conversationIds: string[] };
  "prune-chat-images": { validConversationIds: string[]; keepImageIds?: string[] };
  "clear-chat-images": Record<never, never>;
  "get-conversation-bytes": Record<never, never>;
  "clear-video-cache": Record<never, never>;
  "get-chat-attachments-usage": Record<never, never>;
  "get-video-cache-usage": Record<never, never>;
  "set-video-cache-limit": { maxBytes: number };
  "get-general-segment-anchor": { segmentId: string };
  "read-general-index": { keys: string[] };
  "read-general-messages": { query: GeneralMessageQuery };
  "repair-general-index": { sequences: number[] };
  "get-conversation": { id: string };
  "list-conversation-metas": Record<never, never>;
  "search-conversation-messages": { ids: string[]; query: string };
  "list-conversations": Record<never, never>;
  "count-conversations": Record<never, never>;
  "put-conversation": { conversation: PersistedConversationRecord };
  "put-conversations": { conversations: PersistedConversationRecord[] };
  "delete-conversations": { ids: string[] };
  "clear-conversations": Record<never, never>;
  "prune-conversations": { maxCount: number };
  "upsert-conversation-atomic": {
    backgroundBatch?: true;
    conversation: PersistedConversationRecord;
    replaceSummaries?: readonly SummaryReplacementCandidate[];
    chatImages?: PutChatImageInput[];
    maxCount?: number;
    appendTurn?: {
      messages: NonNullable<PersistedConversationRecord["messages"]>;
      replaceMessageId?: string;
    };
  };
  "upsert-live-text-tool-item-atomic": {
    liveTextToolRecord: Record<string, unknown>;
    maxRecordsPerVideo?: number;
  };
  "get-quiz-progress": { id: string };
  "patch-quiz-progress": { id: string; patch: QuizPatch };
  "patch-conversation-summary-anchor": {
    segmentId?: string;
    id: string;
    summaryAnchor: ConversationSummaryAnchor;
    expectedCoveredMessageIds?: string[];
    expectedBoundaryContent?: string;
  };
  "delete-conversation-atomic": { ids: string[]; segmentId?: string };
  "clear-conversations-atomic": Record<never, never>;
  "migrate-legacy-conversations": {
    conversations: PersistedConversationRecord[];
    chatImages?: PutChatImageInput[];
  };
  "get-note-highlights": { videoKey: string };
  "put-note-highlights": { noteHighlights: NoteHighlightBucketRecord };
  "put-note-highlights-many": {
    noteHighlightsList: NoteHighlightBucketRecord[];
    markMetaKey?: string;
    markMetaValue?: unknown;
  };
  "delete-note-highlights": { videoKey: string };
  "list-note-highlights": Record<never, never>;
  "get-note-draft": { draftKey: string };
  "put-note-draft": { noteDraft: NoteDraftStoreRecord };
  "delete-note-draft": { draftKey: string };
  "list-note-drafts": Record<never, never>;
  "get-store-meta": { key: string };
  "put-store-meta": { key: string; metaValue?: unknown };
  "delete-store-meta": { key: string };
};

export type SubtitleCacheOp = keyof SubtitleCacheRequestPayloadMap;

export type SubtitleCacheMessageOf<K extends SubtitleCacheOp> = {
  type: "subtitle-cache";
  op: K;
} & SubtitleCacheRequestPayloadMap[K];

export type SubtitleCacheMessage = {
  [K in SubtitleCacheOp]: SubtitleCacheMessageOf<K>;
}[SubtitleCacheOp];

export type SubtitleCacheResponsePayloadMap = {
  "asr-recovery": { recovery: AsrRecoveryReply };
  "get-page": { page: SubtitlePageRecord | null };
  "remember-track": Record<never, never>;
  "list-page-headers": { headers: SubtitlePageHeaderRecord[] };
  "list-pages": { pages: SubtitlePageRecord[] };
  "update-page-meta": { updated: boolean };
  "get-raw": { items: SubtitleBodyItem[] | null };
  "put-raw": { evictedIds: string[]; estimatedBytes?: number };
  "get-segmented": { items: SubtitleBodyItem[] | null };
  "put-segmented": { evictedIds: string[]; estimatedBytes?: number };
  "get-translated": { items: SubtitleBodyItem[] | null };
  "upsert-translated": { evictedIds: string[]; estimatedBytes?: number };
  "delete-entry": Record<never, never>;
  "prune-asr": { removedKeys: string[] };
  "clear-translated": { removedKeys: string[] };
  "get-ai-artifact": { artifact: AiArtifactRecord | null };
  "get-ai-artifacts": { artifacts: Array<AiArtifactRecord | null> };
  "put-ai-artifact": { evictedKeys: string[]; estimatedBytes?: number };
  "delete-ai-artifact": { deleted: boolean };
  "list-ai-artifacts": { artifacts: AiArtifactRecord[] };
  "clear-video": { removedPageIds: string[]; removedArtifactKeys: string[] };
  "get-chat-image": { chatImage: WireChatImageRecord | null };
  "get-chat-images": { chatImages: Array<WireChatImageRecord | null> };
  "put-chat-image": { evictedIds: string[]; estimatedBytes?: number };
  "delete-chat-images": { removedIds: string[] };
  "delete-chat-images-by-conversations": { removedIds: string[] };
  "prune-chat-images": { removedIds: string[] };
  "clear-chat-images": { removedIds: string[] };
  "get-conversation-bytes": { bytes: number };
  "clear-video-cache": Record<never, never>;
  "get-chat-attachments-usage": { usage: ChatAttachmentsUsage };
  "get-video-cache-usage": { usage: VideoCacheUsage };
  "set-video-cache-limit": { evictedPageIds: string[]; evictedKeys: string[]; usage: VideoCacheUsage };
  "get-general-segment-anchor": { summaryAnchor: ConversationSummaryAnchor | null };
  "read-general-index": { entries: Record<string, string> };
  "read-general-messages": { rows: GeneralIndexChange[] };
  "repair-general-index": Record<never, never>;
  "get-conversation": { conversation: PersistedConversationRecord | null };
  "list-conversation-metas": { conversationMetas: ConversationMetaRecord[] };
  "search-conversation-messages": { hits: ConversationSearchHit[] };
  "list-conversations": { conversations: PersistedConversationRecord[] };
  "count-conversations": { count: number };
  "put-conversation": Record<never, never>;
  "put-conversations": Record<never, never>;
  "delete-conversations": { removedIds: string[] };
  "clear-conversations": { removedIds: string[] };
  "prune-conversations": { removedIds: string[]; keptCount: number };
  "upsert-conversation-atomic": { summary: ConversationMetaRecord; prunedIds: string[] };
  "upsert-live-text-tool-item-atomic": { summary: ConversationMetaRecord | null };
  "get-quiz-progress": { progress: QuizProgress[] };
  "patch-quiz-progress": Record<never, never>;
  "patch-conversation-summary-anchor": { updated: boolean; summaryAnchor?: ConversationSummaryAnchor };
  "delete-conversation-atomic": { removedIds: string[]; removedImageIds: string[] };
  "clear-conversations-atomic": { removedIds: string[]; removedImageIds: string[] };
  "migrate-legacy-conversations": { migrated: boolean; importedCount: number };
  "get-note-highlights": { noteHighlights: NoteHighlightBucketRecord | null };
  "put-note-highlights": Record<never, never>;
  "put-note-highlights-many": Record<never, never>;
  "delete-note-highlights": { deleted: boolean };
  "list-note-highlights": { noteHighlightsList: NoteHighlightBucketRecord[] };
  "get-note-draft": { noteDraft: NoteDraftStoreRecord | null };
  "put-note-draft": Record<never, never>;
  "delete-note-draft": { deleted: boolean };
  "list-note-drafts": { noteDraftsList: NoteDraftStoreRecord[] };
  "get-store-meta": { metaValue: unknown };
  "put-store-meta": Record<never, never>;
  "delete-store-meta": Record<never, never>;
};

export type SubtitleCacheOkResponse<K extends SubtitleCacheOp> = {
  ok: true;
  handled: true;
} & SubtitleCacheResponsePayloadMap[K];

export type SubtitleCacheErrorResponse = {
  ok: false;
  handled?: boolean;
  error?: string;
};

export type SubtitleCacheUnhandledResponse = {
  ok: true;
  handled?: false;
};

export type SubtitleCacheOpResponse<K extends SubtitleCacheOp> =
  | SubtitleCacheOkResponse<K>
  | SubtitleCacheErrorResponse
  | SubtitleCacheUnhandledResponse;

export type SubtitleCacheResponseMap = {
  [K in SubtitleCacheOp]: SubtitleCacheOpResponse<K>;
};

export type SubtitleCacheResponse = SubtitleCacheResponseMap[SubtitleCacheOp];

export type AsrPresetsListMessage = { type: "asr-presets-list" };
export type AsrPresetsListResponse =
  | { ok: true; presets: AsrProviderPreset[] }
  | { ok: false; error?: string };
export type AsrProvidersListMessage = { type: "asr-providers-list" };
export type AsrProvidersListResponse =
  | { ok: true; providers: AsrProviderListEntry[] }
  | { ok: false; error?: string };
export type AsrProvidersSaveMessage = { type: "asr-providers-save"; providers?: unknown };
export type AsrProvidersSaveResponse =
  | { ok: true; providers: AsrProviderListEntry[] }
  | { ok: false; error?: string };
export type AsrProvidersDeleteMessage = {
  type: "asr-providers-delete";
  providerId?: string;
};
export type AsrProvidersDeleteResponse =
  | { ok: true; providers: AsrProviderListEntry[] }
  | { ok: false; error?: string };
export type DictationSourceMessage = { type: "dictation-source"; confirmKey?: string };
export type DictationSourceResponse =
  | { ok: true; key: string; notice: string; maxSeconds: number; confirmed: boolean; missingOrigins: string[] }
  | { ok: false; error: string };
export type DictationRuntimeMessage = { type: "dictation-runtime"; key: string };
export type DictationRuntimeResponse =
  | { ok: true; provider: AsrProvider & { apiKey: string }; tencentFlashExhaustedMonth: string }
  | { ok: false; error: string };
export type GetAsrRuntimeConfigMessage = { type: "get-asr-runtime-config" };
export type GetAsrRuntimeConfigResponse =
  | {
      ok: true;
      providers: AsrProviderListEntry[];
      activeAsrProviderId: string;
      activeKey: string;
      asrLanguage?: string;
      asrAutoFallback: AsrAutoFallbackMode;
      asrSiliconFlowPreBillingDismissed?: boolean;
      asrSiliconFlowPaidConfirmed?: boolean;
      liveCaptionPlatformId?: string;
      liveCaptionCloudConfirmedProviderId?: string;
      tencentFlashExhaustedMonth?: string;
    }
  | { ok: false; error?: string };
export type TencentAsrFlashQuotaMessage = {
  type: "tencent-asr-flash-quota";
  op: "set" | "clear";
  month?: string;
};
export type TencentAsrFlashQuotaResponse = { ok: true } | { ok: false; error?: string };
export type OfflineAsrModelMessage = {
  type: "offline-asr-model";
  op: OfflineModelOp;
  modelId?: string;
  sourceId?: OfflineModelSourceId;
  allowFallback?: boolean;
};
export type OfflineAsrModelResponse =
  | { ok: true; status: OfflineModelStatusSnapshot }
  | { ok: false; error?: string };

export type SearchProvidersListMessage = { type: "search-providers-list" };
export type SearchProvidersListResponse =
  | { ok: true; providers: SearchProviderListEntry[] }
  | { ok: false; error?: string };
export type SearchProvidersSaveMessage = { type: "search-providers-save"; providers?: unknown };
export type SearchProvidersSaveResponse =
  | { ok: true; providers: SearchProviderListEntry[] }
  | { ok: false; error?: string };
export type SearchProvidersDeleteMessage = {
  type: "search-providers-delete";
  providerId?: string;
};
export type SearchProvidersDeleteResponse =
  | { ok: true; providers: SearchProviderListEntry[] }
  | { ok: false; error?: string };

export type LiveProviderListEntry = {
  id: string;
  presetId: string;
  name: string;
  type: string;
  baseUrl: string;
  model: string;
  enabled: boolean;
  hasSavedKey: boolean;
};

export type LiveProvidersListMessage = { type: "live-providers-list" };
export type LiveProvidersListResponse =
  | { ok: true; providers: LiveProviderListEntry[] }
  | { ok: false; error?: string };
export type LiveProvidersSaveMessage = { type: "live-providers-save"; providers?: unknown };
export type LiveProvidersSaveResponse =
  | { ok: true; providers: LiveProviderListEntry[] }
  | { ok: false; error?: string };
export type LiveProvidersDeleteMessage = {
  type: "live-providers-delete";
  providerId?: string;
};
export type LiveProvidersDeleteResponse =
  | { ok: true; providers: LiveProviderListEntry[] }
  | { ok: false; error?: string };
export type LiveVoiceFallbackMessage = { type: "live-voice-fallback"; op: "take" | "record" };
export type LiveVoiceFallbackResponse = { ok: true; pending: boolean } | { ok: false; error?: string };

export type LiveSessionPrepareMessage = {
  type: "live-session-prepare";
  sessionId?: string;
};
export type LiveSessionPrepareResponse =
  | {
      ok: true;
      provider: LiveProviderListEntry;
      sessionId: string;
      liveGeminiNativeSearch?: boolean;
      liveLowBandwidth?: boolean;
    }
  | { ok: false; error?: string; failureKind?: LiveFailureKind };
export type LiveSessionCleanupMessage = {
  type: "live-session-cleanup";
  sessionId: string;
};
export type LiveSessionCleanupResponse = { ok: true } | { ok: false; error?: string };

export type ResolveSearchProviderMessage = { type: "resolve-search-provider" };

export type { SearchChainCandidate };

export type ResolveSearchProviderResponse =
  | {
      ok: true;
      chain?: SearchChainCandidate[];
      mcpOnly?: boolean;
      maxToolCalls?: number;
      chainEmptyReason?: "cooldown";
    }
  | { ok: false; error?: string };

export type SearchCacheGetMessage = {
  type: "search-cache";
  op: "get";
  scope?: string;
  query: string;
};

export type SearchCachePutMessage = {
  type: "search-cache";
  op: "put";
  scope?: string;
  query: string;
  results: NormalizedSearchResult[];
  platform: string;
};

export type SearchCacheMessage = SearchCacheGetMessage | SearchCachePutMessage;

export type SearchCacheErrorResponse = { ok: false; error?: string };

export type SearchCacheGetResponse =
  | { ok: true; hit: true; entry: SearchCacheEntryView }
  | { ok: true; hit: false }
  | SearchCacheErrorResponse;

export type SearchCachePutResponse = { ok: true } | SearchCacheErrorResponse;

export type SearchCacheResponseMap = {
  get: SearchCacheGetResponse;
  put: SearchCachePutResponse;
};

export type SearchCacheResponse = SearchCacheResponseMap[SearchCacheMessage["op"]];

export type SearchHealthMessage = {
  type: "search-health";
  op: "record";
  failure?: FailureKind;
  retryAfterMs?: number;
  presetId?: string;
  ok?: boolean;
  latencyMs?: number;
};
export type SearchHealthResponse = { ok: true } | { ok: false; error?: string };

export type OffloadAsrDecodePrepareMessage = {
  type: "offload-task";
  taskType: "asr-decode-prepare";
};

export type OffloadAsrDecodeCleanupMessage = {
  type: "offload-task";
  taskType: "asr-decode-cleanup";
  ruleId?: number;
};

export type OffloadTaskMessage =
  | OffloadAsrDecodePrepareMessage
  | OffloadAsrDecodeCleanupMessage;
export type OffloadTaskResponse =
  | { ok: true; ruleId?: number }
  | { ok: false; error?: string };

export type OffscreenCloseReason = "asr-idle" | "media-idle" | "light-idle" | "no-bilibili-tabs";

export type OffscreenKeepaliveMessage = { type: "offscreen-keepalive" };
export type OffscreenKeepaliveResponse = { ok: true } | { ok: false; error?: string };

export type OffscreenRequestCloseMessage = {
  type: "offscreen-request-close";
  reason?: OffscreenCloseReason;
  onlyIfNoBilibiliTabs?: boolean;
};
export type OffscreenRequestCloseResponse =
  | { ok: true; closed?: boolean }
  | { ok: false; error?: string };

export type GetDebugLogGateMessage = { type: "get-debug-log-gate" };
export type GetDebugLogGateResponse =
  | { ok: true; enabled: boolean }
  | { ok: false; error?: string };

type OpenSettingsPageResponse = { ok: true } | { ok: false; error?: string };

export type OpenCredentialTransferMessage = { type: "open-credential-transfer" };
export type OpenCredentialTransferResponse = OpenSettingsPageResponse;

export type OpenOnboardingMessage = { type: "open-onboarding" };
export type OpenOnboardingResponse = OpenSettingsPageResponse;

export type OpenSupportMessage = { type: "open-support-page"; page: keyof typeof SUPPORT_PATHS };
export type OpenSupportResponse = OpenSettingsPageResponse;
export type FeedbackCatalogMessage = { type: "feedback-catalog" };
export type FeedbackCatalogResponse = { ok: true; catalog: FeedbackCatalog } | { ok: false };
export type FeedbackRecordMessage = { type: "record-diagnostic"; record: FeedbackRecord };
export type FeedbackRecordResponse = { ok: boolean };

export type CheckUpdateMessage = { type: "check-update" };
export type CheckUpdateResponse =
  | {
      ok: true;
      status: number;
      rateLimitRemaining?: string;
      payload: unknown;
    }
  | {
      ok: false;
      timeout?: boolean;
      error?: string;
    };

export type PermissionGrantResultMessage = {
  type: "permission-grant-result";
  reqId: string;
} & ({ ok: true } | { ok: false; error?: string });
export type PermissionGrantResultResponse = { ok: true } | { ok: false; error?: string };

export type YoutubeCaptionTrackSnapshot = {
  baseUrl: string;
  languageCode: string;
  name: string;
  kind?: string;
  vssId?: string;
  isTranslatable?: boolean;
};

export type YoutubeChapterSnapshot = {
  title: string;
  from: number;
  to?: number;
};

export type YoutubePageSnapshot = {
  videoId: string;
  title: string;
  author: string;
  description: string;
  duration: number;
  publishDate: string;
  isLiveContent: boolean;
  isLiveNow: boolean;
  isUpcoming?: boolean;
  liveBroadcastStartTimestamp?: string;
  liveBroadcastEndTimestamp?: string;
  hasVodStream?: boolean;
  isPrivate?: boolean;
  isUnlisted?: boolean;
  playabilityStatus?: string;
  playabilityReason?: string;
  captionTracks: YoutubeCaptionTrackSnapshot[];
  translationLanguages?: string[];
  chapters: YoutubeChapterSnapshot[];
  innertubeContext: Record<string, unknown> | null;
  innertubeApiKey: string;
  transcriptParams: string;
  modernTranscriptParams?: string;
  commentsContinuation?: string;
  commentsDisabled?: boolean;
  observedTimedtextUrls: string[];
};

export type YoutubePageSnapshotMessage = {
  type: "youtube-page-snapshot";
};
export type YoutubePageSnapshotResponse =
  | { ok: true; snapshot: YoutubePageSnapshot }
  | { ok: false; error?: string };

export type YoutubeCaptureTimedtextPotMessage = {
  type: "youtube-capture-timedtext-pot";
  expectedVideoId?: string;
  languageCode?: string;
  kind?: string;
};
export type YoutubeCaptureTimedtextPotResponse =
  | { ok: true; observedTimedtextUrls: string[]; skippedReason?: string }
  | { ok: false; error?: string };

export type YoutubeEnsureSabrWorkerMessage = {
  type: "youtube-ensure-sabr-worker";
};
export type YoutubeEnsureSabrWorkerResponse = { ok: true } | { ok: false; error?: string };

export type ContentStyleInsertMessage = {
  type: "content-style-insert";
  files: string[];
};
export type ContentStyleInsertResponse =
  | { ok: true; styles?: Record<string, string> }
  | { ok: false; error?: string };

export type ContentStyleRemoveMessage = {
  type: "content-style-remove";
  files: string[];
};
export type ContentStyleRemoveResponse = { ok: true } | { ok: false; error?: string };

export type ContentStyleReadMessage = {
  type: "content-style-read";
  files: string[];
};
export type ContentStyleReadResponse =
  | { ok: true; styles: Record<string, string> }
  | { ok: false; error?: string };

export type ContentChunkLoadMessage = {
  type: "content-chunk-load";
  chunkId: string;
};
export type ContentChunkLoadResponse = { ok: true } | { ok: false; error?: string };

export type BrowserHostMessage = { type: "browser-host" };
export type BrowserHostResponse = { tabId: number };
export type BrowserTaskMessage = { type: "browser-task"; taskId: string } & BrowserTaskOperation;
export type BrowserTaskResponse = BrowserTaskReply;

export type CrossVideoTabMessage = {
  type: "cross-video-tab";
} & (
  | { op: "list" }
  | { op: "subtitles"; tabId: number }
  | { op: "yt-temp"; url: string; timeoutMs?: number; requestId?: string }
  | { op: "yt-temp-cancel"; requestId: string }
  | { op: "open"; video: string; page?: number; time?: number | string; active?: boolean }
);

export type CrossVideoTabResponse =
  | {
      ok: true;
      tabs?: AgentBridgeTabSnapshot[];
      subtitles?: AgentBridgeSubtitlesResult;
      contentSubtitles?: AgentBridgeContentSubtitlesResult;
      cancelled?: boolean;
      opened?: OpenVideoResult;
    }
  | { ok: false; error?: string };

export type CaptureVisibleTabMessage = {
  type: "capture-visible-tab";
  activateTab?: boolean;
};

export type CaptureVisibleTabResponse =
  | { ok: true; dataUrl: string }
  | { ok: false; error: string };

export type SidePanelOpenRequestMessage = {
  type: "side-panel-open-request";
  enableSidePanelMode?: boolean;
  intent?: SidePanelIntent;
};

export type SidePanelOpenRequestResponse =
  | { ok: true; alreadyOpen: boolean }
  | { ok: false; error?: string };

export type SidePanelToggleRequestMessage = {
  type: "side-panel-toggle-request";
  intent?: SidePanelIntent;
};

export type SidePanelToggleRequestResponse =
  | { ok: true; open: boolean }
  | { ok: false; error?: string };

export type SidePanelMigrateToOverlayMessage = {
  type: "side-panel-migrate-to-overlay";
  tabId: number;
  windowId?: number;
  migration?: SidePanelMigrationSnapshot;
};

export type SidePanelMigrateToOverlayResponse =
  | { ok: true }
  | { ok: false; error?: string };

export type SidePanelQueryStateMessage = {
  type: "side-panel-query-state";
};

export type SidePanelQueryStateResponse =
  | { ok: true; enabled: boolean; open: boolean }
  | { ok: false; error?: string };

export type SidePanelTabEventMessage = {
  type: "side-panel-tab-event";
  event: SidePanelTabBridgeEvent;
};

export type SidePanelTabEventResponse =
  | { ok: true; delivered: boolean }
  | { ok: false; error?: string };

export type BackgroundMessage =
  | BrowserTaskMessage
  | BrowserHostMessage
  | GetSettingsMessage
  | SaveSettingsMessage
  | GetBrowserCommandsMessage
  | OpenBrowserShortcutsMessage
  | ReadingFontMessage
  | AgentBridgeStatusMessage
  | AgentBridgeConnectMessage
  | AgentBridgeTestMessage
  | AgentBridgePairMessage
  | AgentBridgeHostRequestMessage
  | AgentBridgeHostCancelMessage
  | RequestProviderOriginsMessage
  | CheckProviderOriginMessage
  | RevokeProviderOriginMessage
  | CheckOptionalPermissionMessage
  | RequestOptionalPermissionMessage
  | DownloadNoteArtifactMessage
  | EnsureOffscreenMessage
  | PlayerAiQuickActionMessage
  | FetchJsonMessage
  | FetchDanmakuSegmentMessage
  | AiProvidersListMessage
  | AiPresetsListMessage
  | GetAiProviderKeyMessage
  | AiProvidersSaveMessage
  | AiProvidersDeleteMessage
  | ProviderHttpMessage
  | ProviderHttpCancelMessage
  | ResolveAiProviderMessage
  | AiFallbackHealthMessage
  | GetAiFallbackPrefsMessage
  | ResolveSubtitleTranslateProviderMessage
  | SubtitleTranslateSiliconFlowKeyStatusMessage
  | SubtitleTranslateSiliconFlowKeySaveMessage
  | AsrPresetsListMessage
  | AsrProvidersListMessage
  | AsrProvidersSaveMessage
  | AsrProvidersDeleteMessage
  | DictationSourceMessage
  | DictationRuntimeMessage
  | GetAsrRuntimeConfigMessage
  | TencentAsrFlashQuotaMessage
  | OfflineAsrModelMessage
  | SearchProvidersListMessage
  | SearchProvidersSaveMessage
  | SearchProvidersDeleteMessage
  | LiveProvidersListMessage
  | LiveProvidersSaveMessage
  | LiveProvidersDeleteMessage
  | LiveVoiceFallbackMessage
  | LiveSessionPrepareMessage
  | LiveSessionCleanupMessage
  | ResolveSearchProviderMessage
  | SearchCacheMessage
  | SearchHealthMessage
  | SegmentCacheMessage
  | SubtitleCacheMessage
  | OffloadTaskMessage
  | OffscreenKeepaliveMessage
  | OffscreenRequestCloseMessage
  | GetDebugLogGateMessage
  | OpenOnboardingMessage
  | OpenCredentialTransferMessage
  | OpenSupportMessage
  | FeedbackCatalogMessage
  | FeedbackRecordMessage
  | CheckUpdateMessage
  | PermissionGrantResultMessage
  | YoutubePageSnapshotMessage
  | YoutubeCaptureTimedtextPotMessage
  | YoutubeEnsureSabrWorkerMessage
  | ContentStyleInsertMessage
  | ContentStyleRemoveMessage
  | ContentStyleReadMessage
  | ContentChunkLoadMessage
  | CrossVideoTabMessage
  | CaptureVisibleTabMessage
  | SidePanelOpenRequestMessage
  | SidePanelToggleRequestMessage
  | SidePanelMigrateToOverlayMessage
  | SidePanelQueryStateMessage
  | SidePanelTabEventMessage;

export type BackgroundMessageType = BackgroundMessage["type"];

export type DebugLogGateChangedBroadcast = {
  type: "debug-log-gate-changed";
  enabled: boolean;
};

export type AgentBridgeEnabledChangedBroadcast = {
  type: "agent-bridge-enabled-changed";
  enabled: boolean;
};

export type OffscreenChatMessage = Pick<
  ChatMsg,
  "context" | "history" | "prompt" | "thinkingLevel"
> & {
  action: "chat";
  supportsSteering?: boolean;
  biliVideos?: string[];
  excludedBiliArticles?: string[];
  browserScope?: BrowserScope;
  providerId?: string;
  model?: string;
  conversationId?: string;
  activeSegmentId?: string;
  generalUserText?: string;
  videoContextRemoved?: boolean;
  turnKind?: ChatTurnKind;
  transcriptMode?: ChatTranscriptMode;
  summaryAnchor?: ConversationSummaryAnchor | null;
  webSearchEnabled?: boolean;
  videoFrameToolEnabled?: boolean;
  playerControlToolEnabled?: boolean;
  nativeVideo?: NativeVideoContextPayload;
  interactionAnchor?: {
    kind: "explain-selection";
    from: number;
    lineContent?: string;
    selection?: string;
  };
  playbackCursorSeconds?: number;
  sessionApprovedTools?: string[];
  mcpSelection?: ChatMcpSelection;
  noteExportTarget?: NoteExportTarget;
  noteDownloadSubdir?: string;
  images?: ImagePart[];
  attachments?: TextAttachmentPart[];
  subtitleBody?: unknown;
  [key: string]: unknown;
};

export type OffscreenCompactHistoryMessage = {
  segmentId?: string;
  action: "compact-history";
  conversationId: string;
  providerId?: string;
  model?: string;
  mode: "manual" | "background";
  history: NonNullable<ChatMsg["history"]>;
  summaryAnchor?: ConversationSummaryAnchor;
};

export type OffscreenStopMessage = { action: "stop" };

export type OffscreenSteerResultMessage = {
  action: "steer-result";
  requestId: string;
  prompts: string[];
};

export type OffscreenCostGuardConfirmMessage = {
  action: "cost-guard-confirm";
  ok?: boolean;
};

export type OffscreenVideoFrameResultMessage = {
  action: "video-frame-result";
  requestId: string;
  image?: ImagePart;
  currentTime?: number;
  detail?: VideoFrameDetail;
  sourceResolution?: VideoFrameResolution;
  outputResolution?: VideoFrameResolution;
  qualityWarning?: VideoFrameQualityWarning;
  frames?: CapturedVideoFrame[];
  error?: string;
};

export type OffscreenToolApprovalResultMessage = {
  action: "tool-approval-result";
  requestId: string;
  decision: ToolApprovalDecision;
};

export type OffscreenPlayerControlResultMessage = {
  action: "player-control-result";
  requestId: string;
  result: VideoPlayerControlResult;
};

export type OffscreenNoteToolResultMessage = {
  action: "note-tool-result";
  requestId: string;
  ok: boolean;
  content?: string;
  meta?: string;
  resultCount?: number;
  error?: string;
};

export type OffscreenCommunityFetchResultMessage =
  | {
      action: "community-fetch-result";
      requestId: string;
      kind: "hot-comments";
      comments: HotComment[];
      status: HotCommentsStatus;
      error?: string;
      disabled?: boolean;
    }
  | {
      action: "community-fetch-result";
      requestId: string;
      kind: "danmaku";
      digest: DanmakuDigest | null;
      status: DanmakuStatus;
      error?: string;
    };

export type OffscreenChatPortMessage =
  | OffscreenChatMessage
  | OffscreenCompactHistoryMessage
  | { action: "browser-disable" }
  | OffscreenStopMessage
  | OffscreenSteerResultMessage
  | OffscreenCostGuardConfirmMessage
  | OffscreenVideoFrameResultMessage
  | OffscreenToolApprovalResultMessage
  | OffscreenPlayerControlResultMessage
  | OffscreenNoteToolResultMessage
  | OffscreenCommunityFetchResultMessage;

export type OffscreenAsrPortMessage =
  | {
      action: "asr-decode";
      task: {
        sourceMode?: "url" | "stream";
        trigger?: "auto" | "manual";
        audioUrl?: string;
        backupUrls?: string[];
        videoMeta?: {
          title?: string;
          description?: string;
        };
        [key: string]: unknown;
      };
    }
  | {
      action: "asr-stream-init";
      dataBase64: string;
    }
  | {
      action: "asr-stream-chunk";
      seq: number;
      dataBase64: string;
    }
  | {
      action: "asr-stream-end";
    }
  | {
      action: "asr-stream-error";
      error: string;
      kind?: string;
    }
  | {
      action: "asr-probe";
      task: {
        type?: string;
        baseUrl?: string;
        model?: string;
        apiKey?: string;
        language?: string;
        presetId?: string;
        streaming?: boolean;
        streamingUrl?: string;
        streamingModel?: string;
        streamingLanguage?: string;
        streamingProtocol?: string;
      };
    };

export type OffscreenProviderHttpPortMessage = {
  action: "provider-http";
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string | undefined;
};

export type OffscreenProviderHttpPortReply =
  | { ok: true; accepted: true }
  | { ok: true; status: number; retryAfter?: string; accepted?: false; chunk?: undefined; done?: false }
  | { ok: true; status: number; chunk: string; accepted?: false; done?: false }
  | { ok: true; status: number; done: true; accepted?: false; chunk?: undefined }
  | { ok: false; error?: string; accepted?: false };

export type OffscreenPortMessage =
  | OffscreenChatPortMessage
  | OffscreenAsrPortMessage
  | OffscreenProviderHttpPortMessage;

export type MessageResponse = unknown;

export type SendResponse = (response?: MessageResponse) => void;

export type MessageSender = {
  tab?: { id?: number; url?: string; windowId?: number; active?: boolean };
  frameId?: number;
  url?: string;
  id?: string;
};

export type BackgroundHandlerResult<K extends BackgroundMessageType> =
  BackgroundMessageRegistry[K]["reply"] extends "branch" ? MessageReplyDecision : void;

export type HandlerForType<K extends BackgroundMessageType> = (
  message: Extract<BackgroundMessage, { type: K }>,
  sender: MessageSender,
  sendResponse: (response: BackgroundResponseOf<K>) => void
) => BackgroundHandlerResult<K>;

export type BackgroundMessageHandler<K extends BackgroundMessageType> = HandlerForType<K>;

export type BackgroundMessageHandlers = {
  [K in BackgroundMessageType]: HandlerForType<K>;
};

export type MessageReplyMode = "async" | "sync" | "branch";

export type MessageReplyDecision = "answered" | "hold";

export function resolveReplyKeepOpen(mode: MessageReplyMode, handlerResult: MessageReplyDecision | void): boolean {
  if (mode === "async") return true;
  if (mode === "sync") return false;
  return handlerResult === "hold";
}

export type SenderLabel = string;

export type BackgroundMessageRegistration<
  M extends BackgroundMessage,
  R,
  Mode extends MessageReplyMode = MessageReplyMode
> = {
  readonly reply: Mode;
  readonly shape?: (message: unknown) => boolean;
  readonly sender?: SenderLabel;
  readonly __message?: M;
  readonly __response?: R;
};

type KeysOfUnion<T> = T extends unknown ? keyof T : never;

type BackgroundMessageRegistrationArgument<M extends BackgroundMessage, Mode extends MessageReplyMode> = {
  reply: Mode;
  shape?: (message: Partial<Record<KeysOfUnion<M>, unknown>>) => boolean;
  sender?: SenderLabel;
};

function isMessageRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return value !== null && typeof value === "object";
}

function registerBackgroundMessage<M extends BackgroundMessage, R>(
  registration: BackgroundMessageRegistrationArgument<M, "async">
): BackgroundMessageRegistration<M, R, "async">;
function registerBackgroundMessage<M extends BackgroundMessage, R>(
  registration: BackgroundMessageRegistrationArgument<M, "sync">
): BackgroundMessageRegistration<M, R, "sync">;
function registerBackgroundMessage<M extends BackgroundMessage, R>(
  registration: BackgroundMessageRegistrationArgument<M, "branch">
): BackgroundMessageRegistration<M, R, "branch">;
function registerBackgroundMessage<M extends BackgroundMessage, R>(
  registration: BackgroundMessageRegistrationArgument<M, MessageReplyMode>
): BackgroundMessageRegistration<M, R> {
  const { shape, ...rest } = registration;
  if (!shape) {
    return rest;
  }
  return {
    ...rest,
    shape: (message) => isMessageRecord(message) && shape(message)
  };
}

const isOptStr = (value: unknown): boolean => value === undefined || typeof value === "string";
const isOptBool = (value: unknown): boolean => value === undefined || typeof value === "boolean";
const isOptFinite = (value: unknown): boolean => value === undefined || Number.isFinite(value);
const isNonEmptyStr = (value: unknown): boolean => typeof value === "string" && value.trim().length > 0;
const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isOptPlainObject = (value: unknown): boolean => value === undefined || isPlainObject(value);
const isOptStringRecord = (value: unknown): boolean =>
  value === undefined || (isPlainObject(value) && Object.values(value).every((item) => typeof item === "string"));

const isProvidersArrayOrAbsent = (message: { providers?: unknown }): boolean =>
  message.providers === undefined || Array.isArray(message.providers);
const hasNonEmptyFiles = (message: { files?: unknown }): boolean =>
  Array.isArray(message.files) && message.files.length > 0 && message.files.every((item) => typeof item === "string");
const hasOptProviderId = (message: { providerId?: unknown }): boolean => isOptStr(message.providerId);
const hasOptUrl = (message: { url?: unknown }): boolean => isOptStr(message.url);
const hasOptOrigin = (message: { origin?: unknown }): boolean => isOptStr(message.origin);
const hasOptPermission = (message: { permission?: unknown }): boolean => isOptStr(message.permission);
const hasNonEmptyOp = (message: { op?: unknown }): boolean => isNonEmptyStr(message.op);

export const BACKGROUND_MESSAGE_REGISTRY = {
  "get-settings": registerBackgroundMessage<GetSettingsMessage, GetSettingsResponse>({
    reply: "async"
  }),
  "save-settings": registerBackgroundMessage<SaveSettingsMessage, SaveSettingsResponse>({
    reply: "async",
    shape: (message) => message.settings == null || isPlainObject(message.settings)
  }),
  "get-browser-commands": registerBackgroundMessage<
    GetBrowserCommandsMessage,
    GetBrowserCommandsResponse
  >({
    reply: "async"
  }),
  "open-browser-shortcuts": registerBackgroundMessage<
    OpenBrowserShortcutsMessage,
    OpenBrowserShortcutsResponse
  >({
    reply: "async"
  }),
  "reading-font": registerBackgroundMessage<ReadingFontMessage, ReadingFontResponse>({
    reply: "async",
    shape: (message) => READING_FONT_ACTIONS.some((action) => message.action === action)
  }),
  "agent-bridge-status": registerBackgroundMessage<AgentBridgeStatusMessage, AgentBridgeStatusResponse>({
    reply: "async"
  }),
  "agent-bridge-connect": registerBackgroundMessage<AgentBridgeConnectMessage, AgentBridgeConnectResponse>({
    reply: "async"
  }),
  "agent-bridge-test": registerBackgroundMessage<AgentBridgeTestMessage, AgentBridgeTestResponse>({
    reply: "async",
    shape: hasOptUrl
  }),
  "agent-bridge-pair": registerBackgroundMessage<AgentBridgePairMessage, AgentBridgePairResponse>({
    reply: "async",
    shape: (message) => isOptStr(message.code) && hasOptUrl(message)
  }),
  "agent-bridge-host-request": registerBackgroundMessage<
    AgentBridgeHostRequestMessage,
    AgentBridgeHostRequestResponse
  >({
    reply: "async",
    shape: (message) =>
      isNonEmptyStr(message.command) &&
      (message.timeoutMs === undefined || typeof message.timeoutMs === "number") &&
      isOptStr(message.requestId)
  }),
  "agent-bridge-host-cancel": registerBackgroundMessage<
    AgentBridgeHostCancelMessage,
    AgentBridgeHostCancelResponse
  >({
    reply: "async",
    shape: (message) => isNonEmptyStr(message.requestId)
  }),
  "request-provider-origins": registerBackgroundMessage<
    RequestProviderOriginsMessage,
    RequestProviderOriginsResponse
  >({
    reply: "branch",
    shape: (message) =>
      message.baseUrls === undefined || typeof message.baseUrls === "string" || Array.isArray(message.baseUrls)
  }),
  "check-provider-origin": registerBackgroundMessage<
    CheckProviderOriginMessage,
    CheckProviderOriginResponse
  >({
    reply: "async",
    shape: hasOptOrigin
  }),
  "revoke-provider-origin": registerBackgroundMessage<
    RevokeProviderOriginMessage,
    RevokeProviderOriginResponse
  >({
    reply: "async",
    shape: hasOptOrigin
  }),
  "check-optional-permission": registerBackgroundMessage<
    CheckOptionalPermissionMessage,
    CheckOptionalPermissionResponse
  >({
    reply: "async",
    shape: hasOptPermission
  }),
  "request-optional-permission": registerBackgroundMessage<
    RequestOptionalPermissionMessage,
    RequestOptionalPermissionResponse
  >({
    reply: "branch",
    shape: hasOptPermission
  }),
  "download-note-artifact": registerBackgroundMessage<
    DownloadNoteArtifactMessage,
    DownloadNoteArtifactResponse
  >({
    reply: "branch",
    shape: (message) =>
      typeof message.markdown === "string" && typeof message.fileName === "string" && isOptStr(message.subdir)
  }),
  "ensure-offscreen": registerBackgroundMessage<
    EnsureOffscreenMessage,
    EnsureOffscreenResponse
  >({
    reply: "async",
    shape: (message) => hasOptOrigin(message) && isOptBool(message.recreate)
  }),
  "player-ai-quick-action": registerBackgroundMessage<
    PlayerAiQuickActionMessage,
    PlayerAiQuickActionResponse
  >({
    reply: "branch",
    shape: (message) => isOptFinite(message.tabId)
  }),
  "fetch-json": registerBackgroundMessage<FetchJsonMessage, FetchJsonResponse>({
    reply: "branch",
    shape: (message) => hasOptUrl(message) && isOptFinite(message.timeoutMs)
  }),
  "fetch-danmaku-segment": registerBackgroundMessage<FetchDanmakuSegmentMessage, FetchDanmakuSegmentResponse>({
    reply: "async",
    shape: ({ cid, segmentIndex }) =>
      typeof cid === "string" && /^[1-9]\d{0,19}$/.test(cid) &&
      typeof segmentIndex === "number" && Number.isSafeInteger(segmentIndex) && segmentIndex > 0
  }),
  "ai-providers-list": registerBackgroundMessage<AiProvidersListMessage, AiProvidersListResponse>({
    reply: "async"
  }),
  "ai-presets-list": registerBackgroundMessage<AiPresetsListMessage, AiPresetsListResponse>({
    reply: "sync"
  }),
  "get-ai-provider-key": registerBackgroundMessage<GetAiProviderKeyMessage, GetAiProviderKeyResponse>({
    reply: "branch",
    shape: hasOptProviderId
  }),
  "ai-providers-save": registerBackgroundMessage<AiProvidersSaveMessage, AiProvidersSaveResponse>({
    reply: "async",
    shape: isProvidersArrayOrAbsent
  }),
  "ai-providers-delete": registerBackgroundMessage<
    AiProvidersDeleteMessage,
    AiProvidersDeleteResponse
  >({
    reply: "async",
    shape: hasOptProviderId
  }),
  "provider-http": registerBackgroundMessage<ProviderHttpMessage, ProviderHttpResponse>({
    reply: "async",
    shape: (message) =>
      isOptStr(message.requestId)
      && isOptStr(message.url)
      && isOptStr(message.method)
      && isOptStringRecord(message.headers)
      && isOptStr(message.body)
  }),
  "provider-http-cancel": registerBackgroundMessage<
    ProviderHttpCancelMessage,
    ProviderHttpCancelResponse
  >({
    reply: "sync",
    shape: (message) => isNonEmptyStr(message.requestId)
  }),
  "ai-fallback-health": registerBackgroundMessage<AiFallbackHealthMessage, AiFallbackHealthResponse>({
    reply: "async",
    shape: message => !!message.target && typeof message.target === "object" &&
      (message.failure === null || message.failure === "first-response" || message.failure === "rate-limit" || message.failure === "timeout" || message.failure === "connection")
  }),
  "get-ai-fallback-prefs": registerBackgroundMessage<
    GetAiFallbackPrefsMessage,
    GetAiFallbackPrefsResponse
  >({ reply: "async" }),
  "resolve-ai-provider": registerBackgroundMessage<
    ResolveAiProviderMessage,
    ResolveAiProviderResponse
  >({
    reply: "async",
    shape: hasOptProviderId
  }),
  "resolve-subtitle-translate-provider": registerBackgroundMessage<
    ResolveSubtitleTranslateProviderMessage,
    ResolveSubtitleTranslateProviderResponse
  >({
    reply: "async"
  }),
  "subtitle-translate-siliconflow-key-status": registerBackgroundMessage<
    SubtitleTranslateSiliconFlowKeyStatusMessage,
    SubtitleTranslateSiliconFlowKeyStatusResponse
  >({
    reply: "async"
  }),
  "subtitle-translate-siliconflow-key-save": registerBackgroundMessage<
    SubtitleTranslateSiliconFlowKeySaveMessage,
    SubtitleTranslateSiliconFlowKeySaveResponse
  >({
    reply: "async",
    shape: (message) => typeof message.apiKey === "string"
  }),
  "asr-presets-list": registerBackgroundMessage<AsrPresetsListMessage, AsrPresetsListResponse>({
    reply: "sync"
  }),
  "asr-providers-list": registerBackgroundMessage<
    AsrProvidersListMessage,
    AsrProvidersListResponse
  >({
    reply: "async"
  }),
  "asr-providers-save": registerBackgroundMessage<AsrProvidersSaveMessage, AsrProvidersSaveResponse>({
    reply: "async",
    shape: isProvidersArrayOrAbsent
  }),
  "asr-providers-delete": registerBackgroundMessage<
    AsrProvidersDeleteMessage,
    AsrProvidersDeleteResponse
  >({
    reply: "async",
    shape: hasOptProviderId
  }),
  "dictation-source": registerBackgroundMessage<DictationSourceMessage, DictationSourceResponse>({
    reply: "async",
    shape: (message) => message.confirmKey === undefined || isNonEmptyStr(message.confirmKey)
  }),
  "dictation-runtime": registerBackgroundMessage<DictationRuntimeMessage, DictationRuntimeResponse>({
    reply: "async",
    sender: "offscreen",
    shape: (message) => isNonEmptyStr(message.key)
  }),
  "get-asr-runtime-config": registerBackgroundMessage<
    GetAsrRuntimeConfigMessage,
    GetAsrRuntimeConfigResponse
  >({
    reply: "async",
    sender: "offscreen"
  }),
  "tencent-asr-flash-quota": registerBackgroundMessage<
    TencentAsrFlashQuotaMessage,
    TencentAsrFlashQuotaResponse
  >({
    reply: "async",
    shape: (message) =>
      hasNonEmptyOp(message)
      && (message.op !== "set" || isNonEmptyStr(message.month))
  }),
  "offline-asr-model": registerBackgroundMessage<
    OfflineAsrModelMessage,
    OfflineAsrModelResponse
  >({
    reply: "async",
    shape: hasNonEmptyOp
  }),
  "search-providers-list": registerBackgroundMessage<
    SearchProvidersListMessage,
    SearchProvidersListResponse
  >({
    reply: "async"
  }),
  "search-providers-save": registerBackgroundMessage<
    SearchProvidersSaveMessage,
    SearchProvidersSaveResponse
  >({
    reply: "async",
    shape: isProvidersArrayOrAbsent
  }),
  "search-providers-delete": registerBackgroundMessage<
    SearchProvidersDeleteMessage,
    SearchProvidersDeleteResponse
  >({
    reply: "async",
    shape: hasOptProviderId
  }),
  "live-providers-list": registerBackgroundMessage<
    LiveProvidersListMessage,
    LiveProvidersListResponse
  >({
    reply: "async"
  }),
  "live-providers-save": registerBackgroundMessage<
    LiveProvidersSaveMessage,
    LiveProvidersSaveResponse
  >({
    reply: "async",
    shape: isProvidersArrayOrAbsent
  }),
  "live-providers-delete": registerBackgroundMessage<
    LiveProvidersDeleteMessage,
    LiveProvidersDeleteResponse
  >({
    reply: "async",
    shape: hasOptProviderId
  }),
  "live-voice-fallback": registerBackgroundMessage<LiveVoiceFallbackMessage, LiveVoiceFallbackResponse>({
    reply: "async",
    shape: (message) => message.op === "take" || message.op === "record"
  }),
  "live-session-prepare": registerBackgroundMessage<
    LiveSessionPrepareMessage,
    LiveSessionPrepareResponse
  >({
    reply: "async",
    shape: (message) => isOptStr(message.sessionId)
  }),
  "live-session-cleanup": registerBackgroundMessage<
    LiveSessionCleanupMessage,
    LiveSessionCleanupResponse
  >({
    reply: "async",
    shape: (message) => isNonEmptyStr(message.sessionId)
  }),

  "resolve-search-provider": registerBackgroundMessage<
    ResolveSearchProviderMessage,
    ResolveSearchProviderResponse
  >({
    reply: "async"
  }),
  "search-cache": registerBackgroundMessage<SearchCacheMessage, SearchCacheResponse>({
    reply: "async",
    shape: (message) =>
      hasNonEmptyOp(message)
      && (message.op !== "get" || typeof message.query === "string")
      && (message.op !== "put"
        || (typeof message.query === "string"
          && Array.isArray(message.results)
          && typeof message.platform === "string"))
  }),
  "search-health": registerBackgroundMessage<SearchHealthMessage, SearchHealthResponse>({
    reply: "async",
    shape: (message) =>
      hasNonEmptyOp(message)
      && (message.op !== "record"
        || (isOptStr(message.presetId) && isOptBool(message.ok) && isOptFinite(message.latencyMs)))
  }),
  "segment-cache": registerBackgroundMessage<SegmentCacheMessage, SegmentCacheResponse>({
    reply: "async",
    sender: "offscreen",
    shape: (message) =>
      hasNonEmptyOp(message)
      && isOptPlainObject(message.context)
      && (message.op !== "save-summary" || typeof message.summary === "string")
  }),
  "subtitle-cache": registerBackgroundMessage<SubtitleCacheMessage, SubtitleCacheResponse>({
    reply: "async",
    shape: hasNonEmptyOp
  }),
  "offload-task": registerBackgroundMessage<OffloadTaskMessage, OffloadTaskResponse>({
    reply: "branch",
    shape: (message) =>
      message.taskType === "asr-decode-prepare"
      || (message.taskType === "asr-decode-cleanup" && isOptFinite(message.ruleId))
  }),
  "offscreen-keepalive": registerBackgroundMessage<
    OffscreenKeepaliveMessage,
    OffscreenKeepaliveResponse
  >({ reply: "sync", sender: "offscreen" }),
  "offscreen-request-close": registerBackgroundMessage<
    OffscreenRequestCloseMessage,
    OffscreenRequestCloseResponse
  >({
    reply: "async",
    sender: "offscreen",
    shape: (message) => isOptStr(message.reason) && isOptBool(message.onlyIfNoBilibiliTabs)
  }),
  "get-debug-log-gate": registerBackgroundMessage<
    GetDebugLogGateMessage,
    GetDebugLogGateResponse
  >({
    reply: "async"
  }),
  "open-credential-transfer": registerBackgroundMessage<OpenCredentialTransferMessage, OpenCredentialTransferResponse>({
    reply: "async"
  }),
  "open-onboarding": registerBackgroundMessage<
    OpenOnboardingMessage,
    OpenOnboardingResponse
  >({
    reply: "async"
  }),
  "open-support-page": registerBackgroundMessage<OpenSupportMessage, OpenSupportResponse>({
    reply: "async",
    shape: message => typeof message.page === "string" && Object.hasOwn(SUPPORT_PATHS, message.page)
  }),
  "feedback-catalog": registerBackgroundMessage<FeedbackCatalogMessage, FeedbackCatalogResponse>({
    reply: "async"
  }),
  "record-diagnostic": registerBackgroundMessage<FeedbackRecordMessage, FeedbackRecordResponse>({
    reply: "async",
    shape: message => isPlainObject(message.record)
  }),
  "check-update": registerBackgroundMessage<
    CheckUpdateMessage,
    CheckUpdateResponse
  >({
    reply: "async"
  }),
  "permission-grant-result": registerBackgroundMessage<
    PermissionGrantResultMessage,
    PermissionGrantResultResponse
  >({
    reply: "sync",
    shape: (message) =>
      isNonEmptyStr(message.reqId) && typeof message.ok === "boolean" && isOptStr(message.error)
  }),
  "youtube-page-snapshot": registerBackgroundMessage<
    YoutubePageSnapshotMessage,
    YoutubePageSnapshotResponse
  >({
    reply: "branch"
  }),
  "youtube-capture-timedtext-pot": registerBackgroundMessage<
    YoutubeCaptureTimedtextPotMessage,
    YoutubeCaptureTimedtextPotResponse
  >({
    reply: "branch",
    shape: (message) =>
      isOptStr(message.expectedVideoId) && isOptStr(message.languageCode) && isOptStr(message.kind)
  }),
  "youtube-ensure-sabr-worker": registerBackgroundMessage<
    YoutubeEnsureSabrWorkerMessage,
    YoutubeEnsureSabrWorkerResponse
  >({
    reply: "branch"
  }),
  "content-style-insert": registerBackgroundMessage<
    ContentStyleInsertMessage,
    ContentStyleInsertResponse
  >({
    reply: "branch",
    shape: hasNonEmptyFiles
  }),
  "content-style-remove": registerBackgroundMessage<
    ContentStyleRemoveMessage,
    ContentStyleRemoveResponse
  >({
    reply: "branch",
    shape: hasNonEmptyFiles
  }),
  "content-style-read": registerBackgroundMessage<
    ContentStyleReadMessage,
    ContentStyleReadResponse
  >({
    reply: "branch",
    shape: hasNonEmptyFiles
  }),
  "content-chunk-load": registerBackgroundMessage<
    ContentChunkLoadMessage,
    ContentChunkLoadResponse
  >({
    reply: "branch",
    shape: (message) => isNonEmptyStr(message.chunkId)
  }),
  "browser-host": registerBackgroundMessage<BrowserHostMessage, BrowserHostResponse>({ reply: "sync" }),
  "browser-task": registerBackgroundMessage<BrowserTaskMessage, BrowserTaskResponse>({
    reply: "async",
    sender: "offscreen",
    shape: message => isNonEmptyStr(message.taskId) && hasNonEmptyOp(message)
  }),
  "cross-video-tab": registerBackgroundMessage<
    CrossVideoTabMessage,
    CrossVideoTabResponse
  >({
    reply: "async",
    shape: hasNonEmptyOp
  }),
  "capture-visible-tab": registerBackgroundMessage<
    CaptureVisibleTabMessage,
    CaptureVisibleTabResponse
  >({
    reply: "async",
    shape: (message) =>
      message.activateTab === undefined || typeof message.activateTab === "boolean"
  }),
  "side-panel-open-request": registerBackgroundMessage<
    SidePanelOpenRequestMessage,
    SidePanelOpenRequestResponse
  >({
    reply: "branch",
    shape: (message) =>
      (message.enableSidePanelMode === undefined || typeof message.enableSidePanelMode === "boolean") &&
      (message.intent === undefined || isValidSidePanelIntent(message.intent))
  }),
  "side-panel-toggle-request": registerBackgroundMessage<
    SidePanelToggleRequestMessage,
    SidePanelToggleRequestResponse
  >({
    reply: "branch",
    shape: (message) => message.intent === undefined || isValidSidePanelIntent(message.intent)
  }),
  "side-panel-migrate-to-overlay": registerBackgroundMessage<
    SidePanelMigrateToOverlayMessage,
    SidePanelMigrateToOverlayResponse
  >({
    reply: "branch",
    shape: (message) =>
      typeof message.tabId === "number" &&
      Number.isInteger(message.tabId) &&
      message.tabId > 0 &&
      (message.windowId === undefined || (typeof message.windowId === "number" && Number.isInteger(message.windowId))) &&
      (message.migration === undefined || isValidSidePanelMigrationSnapshot(message.migration))
  }),
  "side-panel-query-state": registerBackgroundMessage<
    SidePanelQueryStateMessage,
    SidePanelQueryStateResponse
  >({
    reply: "branch"
  }),
  "side-panel-tab-event": registerBackgroundMessage<
    SidePanelTabEventMessage,
    SidePanelTabEventResponse
  >({
    reply: "sync",
    shape: (message) => isValidSidePanelTabBridgeEvent(message.event)
  })
} satisfies {
  readonly [K in BackgroundMessageType]: BackgroundMessageRegistration<
    Extract<BackgroundMessage, { type: K }>,
    unknown
  >;
};

export type BackgroundMessageRegistry = typeof BACKGROUND_MESSAGE_REGISTRY;

export const OFFSCREEN_ONLY_MESSAGE_TYPES: ReadonlyArray<BackgroundMessageType> = (
  Object.keys(BACKGROUND_MESSAGE_REGISTRY) as BackgroundMessageType[]
).filter((type) => BACKGROUND_MESSAGE_REGISTRY[type].sender !== undefined);

export type BackgroundResponseOf<K extends BackgroundMessageType> =
  NonNullable<BackgroundMessageRegistry[K]["__response"]>;

export type ResponseOf<M> = M extends ReaderEnterMessage ? ReaderEnterResponse
  : M extends HostUrlChangedMessage ? HostUrlChangedResponse
  : M extends ReaderToggleMessage ? ReaderToggleResponse
  : M extends TogglePlayerSubtitlesMessage ? TogglePlayerSubtitlesResponse
  : M extends ReaderRestoreMessage ? ReaderRestoreResponse
  : M extends SidePanelStateChangedMessage ? SidePanelStateChangedResponse
  : M extends SidePanelBridgeGetContextMessage ? SidePanelBridgeGetContextResponse
  : M extends SidePanelBridgeFetchSubtitlesMessage ? SidePanelBridgeFetchSubtitlesResponse
  : M extends SidePanelBridgeCancelAsrMessage ? SidePanelBridgeCancelAsrResponse
  : M extends SidePanelBridgeFetchCommentsMessage ? SidePanelBridgeFetchCommentsResponse
  : M extends SidePanelBridgePlayerCommandMessage ? SidePanelBridgePlayerCommandResponse
  : M extends SidePanelBridgeSyncPlayerSubtitlesMessage ? SidePanelBridgeSyncPlayerSubtitlesResponse
  : M extends SidePanelBridgeResolveAudioSourceMessage ? SidePanelBridgeResolveAudioSourceResponse
  : M extends SidePanelBridgeCaptureScreenshotMessage ? SidePanelBridgeCaptureScreenshotResponse
  : M extends SidePanelBridgeCancelScreenshotMessage ? SidePanelBridgeCancelScreenshotResponse
  : M extends SidePanelBridgeCaptureVideoFramesMessage ? SidePanelBridgeCaptureVideoFramesResponse
  : M extends SidePanelBridgeLiveActionMessage ? SidePanelBridgeLiveActionResponse
  : M extends LiveSessionTakeoverMessage ? LiveSessionTakeoverResponse
  : M extends AgentBridgeSnapshotMessage ? AgentBridgeSnapshotResponse
  : M extends AgentBridgeSubtitlesMessage ? AgentBridgeSubtitlesResponse
  : M extends AgentBridgeTranscribeMessage ? AgentBridgeTranscribeResponse
  : M extends AgentBridgeCommentsMessage ? AgentBridgeCommentsResponse
  : M extends AgentBridgeFrameMessage ? AgentBridgeFrameResponse
  : M extends SubtitleCacheMessage ? SubtitleCacheOpResponse<M["op"]>
  : M extends SegmentCacheMessage ? SegmentCacheResponseMap[M["op"]]
  : M extends SearchCacheMessage ? SearchCacheResponseMap[M["op"]]
  : M extends BackgroundMessage ? BackgroundResponseOf<M["type"]>
  : never;

