import type { CapturedVideoFrame, VideoFrameCaptureRequest } from "@biliscript/core/ai/types";
import type { PlayerAiActionMode } from "@biliscript/core/settings/defaults";
import type { LiveTextToolRecord } from "@biliscript/core/settings/live-text-tool-history";
import type {
  ChapterItem,
  HotComment,
  HotCommentsStatus,
  NoSubtitleReason,
  SubtitleBodyItem,
  SubtitleFetchState,
  SubtitleOption
} from "@biliscript/core/shared/video-dto";
import type { BiliContentKind, SiteId } from "@biliscript/reader/shared/site";
import type { LiveFailureKind } from "../live/live-session-tracker.js";

export const SIDE_PANEL_PORT_NAME = "biliscript-side-panel" as const;
export const SIDE_PANEL_PAGE_PATH = "side-panel.html" as const;

export interface SidePanelMigrationDraftImage {
  dataUrl: string;
  mimeType: string;
  name?: string;
  width?: number;
  height?: number;
}

export interface SidePanelMigrationChatDraft {
  text: string;
  images?: SidePanelMigrationDraftImage[];
}

export interface SidePanelMigrationSettings {
  open: boolean;
  section?: string;
}

export type SidePanelMigrationTab = "subtitle" | "subtitles" | "overview" | "chat";

export interface SidePanelMigrationSnapshot {
  activeTab: SidePanelMigrationTab;
  activeConversationId?: string;
  chatDraft?: SidePanelMigrationChatDraft;
  settings?: SidePanelMigrationSettings;
}

export type SidePanelChatIntentPayload = {
  prompt?: string;
  mode?: PlayerAiActionMode;
  turnKind?: "player-ai" | "video-note";
};

export type SidePanelIntent =
  | {
      action: "open";
      readerUrl?: string;
    }
  | {
      action: "overview";
      readerUrl?: string;
      manual?: boolean;
    }
  | {
      action: "quick-action";
      readerUrl?: string;
      chat?: SidePanelChatIntentPayload;
    }
  | {
      action: "open-settings";
      section?: string;
    }
  | {
      action: "focus";
    }
  | {
      action: "hydrate-migration";
      readerUrl?: string;
      migration?: SidePanelMigrationSnapshot;
    };

export type SidePanelCloseReason =
  | "toggle"
  | "mode-disabled"
  | "unsupported-navigation"
  | "tab-removed";

export interface SidePanelLoopRange {
  start: number;
  end: number;
}

export interface SidePanelPlaybackState {
  currentTime: number;
  duration: number;
  paused: boolean;
  playbackRate: number;
  loopRange: SidePanelLoopRange | null;
}

export interface SidePanelVideoPageItem {
  page: number;
  cid: string;
  part: string;
  duration?: number;
  epId?: string;
  aid?: string;
  bvid?: string;
  isPreview?: boolean;
  sectionTitle?: string;
}

export interface SidePanelTabVideoContext {
  url: string;
  site: SiteId;
  clipKey: string;
  title: string;
  author?: string;
  description?: string;
  uploadDate?: string;
  duration: number;
  bvid?: string;
  aid?: string;
  cid?: string;
  contentKind?: BiliContentKind;
  epId?: string;
  seasonId?: string;
  pageIndex?: number;
  totalPages?: number;
  pages?: SidePanelVideoPageItem[];
  youtubeVideoId?: string;
  youtubePlaybackRestricted?: boolean;
  playback: SidePanelPlaybackState;
  subtitleFetchState: SubtitleFetchState;
  subtitlesReady: boolean;
}

export interface SidePanelBridgeSecondarySubtitle {
  id: string;
  url: string;
  body: SubtitleBodyItem[];
  state: "idle" | "loading" | "ready" | "error";
}

export interface SidePanelBridgeSubtitlesResult {
  context: SidePanelTabVideoContext;
  subtitleFetchState: SubtitleFetchState;
  subtitles: SubtitleOption[];
  selectedSubtitleId: string;
  selectedSubtitleUrl: string;
  selectedSubtitleLang: string;
  subtitleTrackIsManual: boolean;
  subtitleBody: SubtitleBodyItem[];
  rawSubtitleBody: SubtitleBodyItem[];
  aiSubtitleBody: SubtitleBodyItem[];
  secondarySubtitle: SidePanelBridgeSecondarySubtitle;
  chapters: ChapterItem[];
  noSubtitleReason?: NoSubtitleReason;
  noSubtitleDetail?: string;
}

export interface SidePanelBridgeCommentsResult {
  site: SiteId;
  comments: HotComment[];
  status: HotCommentsStatus;
  notice?: string;
}

export type SidePanelPlayerCommand =
  | {
      command: "seek";
      time: number;
      autoPlay?: boolean;
    }
  | {
      command: "play";
    }
  | {
      command: "pause";
    }
  | {
      command: "togglePlay";
    }
  | {
      command: "setPlaybackRate";
      rate: number;
    }
  | {
      command: "setLoopRange";
      range: SidePanelLoopRange | null;
    }
  | {
      command: "getPlaybackState";
    };

export type SidePanelResolvedAudioSource =
  | {
      site: "bilibili";
      status: "full";
      url?: string;
      backupUrls: string[];
      audioUrls: string[];
    }
  | {
      site: "bilibili";
      status: "restricted";
      reason: "vip-or-paid-required" | "preview-only" | "region-limited";
      message: string;
    }
  | {
      site: "youtube";
      status: "sabr-page-bound";
      videoId: string;
      audioTrackId: string;
      itag: number;
      hasSniffedTemplate: boolean;
      isLive: boolean;
      isAdPlaying: boolean;
    };

export interface SidePanelLiveStatusSnapshot {
  state: "idle" | "connecting" | "connected" | "failure";
  reconnecting: boolean;
  muted: boolean;
  outputMuted: boolean;
  error?: string;
  failureKind?: LiveFailureKind;
  textToolRecords: LiveTextToolRecord[];
}

export type SidePanelLiveAction =
  | { action: "get-status" }
  | { action: "start" }
  | { action: "stop" }
  | { action: "retry" }
  | { action: "restore-overlay" }
  | { action: "refresh-target" }
  | { action: "toggle-mute" }
  | { action: "set-muted"; muted: boolean }
  | { action: "toggle-output-mute" }
  | { action: "set-output-muted"; muted: boolean }
  | { action: "interrupt" }
  | { action: "retry-text-tool-record"; callId: string }
  | { action: "dismiss-text-tool-record"; callId: string };

export type SidePanelBridgeScreenshotResult =
  | {
      kind: "confirm";
      dataUrl: string;
      mimeType: string;
      width: number;
      height: number;
    }
  | {
      kind: "cancel";
      reason: "user" | "resize" | "error";
    };

export type SidePanelTabBridgeEvent =
  | {
      kind: "playback-update";
      playback: SidePanelPlaybackState;
    }
  | {
      kind: "clip-changed";
      url: string;
      clipKey?: string;
    }
  | {
      kind: "live-status-changed";
      status: SidePanelLiveStatusSnapshot;
    }
  | {
      kind: "shortcut-action";
      action: "toggleSubtitleLoop";
    };

export type SidePanelHelloMessage = {
  type: "side-panel-hello";
  tabId: number;
  windowId?: number;
};

export type SidePanelReadyMessage = {
  type: "side-panel-ready";
  tabId: number;
  windowId?: number;
};

export type SidePanelPortClientMessage =
  | SidePanelHelloMessage
  | SidePanelReadyMessage;

export type SidePanelCloseCommand = {
  type: "side-panel-close";
  reason?: SidePanelCloseReason;
};

export type SidePanelIntentCommand = {
  type: "side-panel-intent";
  tabId: number;
  intent: SidePanelIntent;
};

export type SidePanelTabUpdatedEvent = {
  type: "side-panel-tab-updated";
  tabId: number;
  url: string;
  status?: string;
};

export type SidePanelTabEventPortMessage = {
  type: "side-panel-tab-event";
  tabId: number;
  event: SidePanelTabBridgeEvent;
};

export type SidePanelPortHostMessage =
  | SidePanelCloseCommand
  | SidePanelIntentCommand
  | SidePanelTabUpdatedEvent
  | SidePanelTabEventPortMessage;

export type SidePanelStateChangedMessage = {
  type: "side-panel-state-changed";
  open: boolean;
};

export type SidePanelStateChangedResponse =
  | { ok: true }
  | { ok: false; error?: string };

export type SidePanelOpenRequestMessage = {
  type: "side-panel-open-request";
  enableSidePanelMode?: boolean;
  intent?: SidePanelIntent;
};

export type SidePanelOpenRequestResponse =
  | { ok: true; alreadyOpen: boolean }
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

export type SidePanelToggleRequestMessage = {
  type: "side-panel-toggle-request";
  intent?: SidePanelIntent;
};

export type SidePanelToggleRequestResponse =
  | { ok: true; open: boolean }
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

export type SidePanelBridgeGetContextMessage = {
  type: "side-panel-bridge-get-context";
};

export type SidePanelBridgeGetContextResponse =
  | { ok: true; context: SidePanelTabVideoContext }
  | { ok: false; error?: string };

export type SidePanelBridgeFetchSubtitlesMessage = {
  type: "side-panel-bridge-fetch-subtitles";
  forceRefresh?: boolean;
  manualAsr?: boolean;
};

export type SidePanelBridgeFetchSubtitlesResponse =
  | { ok: true; result: SidePanelBridgeSubtitlesResult }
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
  | { ok: true; playback: SidePanelPlaybackState }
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
  | SidePanelBridgeFetchCommentsMessage
  | SidePanelBridgePlayerCommandMessage
  | SidePanelBridgeSyncPlayerSubtitlesMessage
  | SidePanelBridgeResolveAudioSourceMessage
  | SidePanelBridgeCaptureScreenshotMessage
  | SidePanelBridgeCancelScreenshotMessage
  | SidePanelBridgeCaptureVideoFramesMessage
  | SidePanelBridgeLiveActionMessage;

const SIDE_PANEL_INTENT_ACTIONS: ReadonlySet<string> = new Set<SidePanelIntent["action"]>([
  "open",
  "overview",
  "quick-action",
  "open-settings",
  "focus",
  "hydrate-migration"
]);

const SIDE_PANEL_MIGRATION_TABS: ReadonlySet<string> = new Set<SidePanelMigrationTab>([
  "subtitle",
  "subtitles",
  "overview",
  "chat"
]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

export function isValidSidePanelMigrationSnapshot(
  value: unknown
): value is SidePanelMigrationSnapshot {
  if (!isPlainObject(value)) return false;
  const { activeTab, activeConversationId, chatDraft, settings } = value;
  if (typeof activeTab !== "string" || !SIDE_PANEL_MIGRATION_TABS.has(activeTab)) return false;
  if (activeConversationId !== undefined && typeof activeConversationId !== "string") return false;
  if (chatDraft !== undefined) {
    if (!isPlainObject(chatDraft) || typeof chatDraft.text !== "string") return false;
    if (chatDraft.images !== undefined && !Array.isArray(chatDraft.images)) return false;
  }
  if (settings !== undefined) {
    if (!isPlainObject(settings) || typeof settings.open !== "boolean") return false;
    if (settings.section !== undefined && typeof settings.section !== "string") return false;
  }
  return true;
}

export function isValidSidePanelIntent(value: unknown): value is SidePanelIntent {
  if (!isPlainObject(value)) return false;
  const { action, migration } = value;
  if (typeof action !== "string" || !SIDE_PANEL_INTENT_ACTIONS.has(action)) return false;
  return action !== "hydrate-migration" || migration === undefined || isValidSidePanelMigrationSnapshot(migration);
}

export function isValidSidePanelTabBridgeEvent(value: unknown): value is SidePanelTabBridgeEvent {
  if (!isPlainObject(value)) return false;
  if (value.kind === "playback-update") return isPlainObject(value.playback);
  if (value.kind === "live-status-changed") return isPlainObject(value.status);
  if (value.kind === "shortcut-action") return value.action === "toggleSubtitleLoop";
  return value.kind === "clip-changed" && typeof value.url === "string" && value.url.length > 0;
}
