import type { PlayerAiActionMode } from "@biliscript/core/settings/defaults";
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

export const SIDE_PANEL_PORT_NAME = "biliscript-side-panel" as const;
export const SIDE_PANEL_PAGE_PATH = "side-panel.html" as const;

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

export type SidePanelTabBridgeEvent =
  | {
      kind: "playback-update";
      playback: SidePanelPlaybackState;
    }
  | {
      kind: "clip-changed";
      url: string;
      clipKey?: string;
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

export type SidePanelBridgeContentMessage =
  | SidePanelBridgeGetContextMessage
  | SidePanelBridgeFetchSubtitlesMessage
  | SidePanelBridgeFetchCommentsMessage
  | SidePanelBridgePlayerCommandMessage
  | SidePanelBridgeSyncPlayerSubtitlesMessage
  | SidePanelBridgeResolveAudioSourceMessage;

const SIDE_PANEL_INTENT_ACTIONS: ReadonlySet<string> = new Set<SidePanelIntent["action"]>([
  "open",
  "overview",
  "quick-action",
  "open-settings",
  "focus",
  "hydrate-migration"
]);

export function isValidSidePanelIntent(value: unknown): value is SidePanelIntent {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("action" in value)) {
    return false;
  }
  const action = Reflect.get(value, "action");
  return typeof action === "string" && SIDE_PANEL_INTENT_ACTIONS.has(action);
}

export function isValidSidePanelTabBridgeEvent(value: unknown): value is SidePanelTabBridgeEvent {
  if (!value || typeof value !== "object" || Array.isArray(value) || !("kind" in value)) {
    return false;
  }
  const kind = Reflect.get(value, "kind");
  if (kind === "playback-update") {
    const playback = Reflect.get(value, "playback");
    return Boolean(playback && typeof playback === "object" && !Array.isArray(playback));
  }
  if (kind === "clip-changed") {
    const url = Reflect.get(value, "url");
    return typeof url === "string" && url.length > 0;
  }
  return false;
}
