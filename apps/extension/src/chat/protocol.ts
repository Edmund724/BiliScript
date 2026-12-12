import type {
  CapturedVideoFrame,
  ChatMessage,
  ConversationSummaryAnchor,
  StreamDoneEvent,
  StreamErrorEvent,
  StreamNoticeEvent,
  StreamReasoningEvent,
  StreamResetEvent,
  StreamStoppedEvent,
  StreamTokenEvent
} from "@biliscript/core/ai/types";
import type { ToolApprovalRequest } from "@biliscript/core/ai/tool-registry";
import type { ExternalUrlFetchVia } from "@biliscript/core/shared/external-content";
import type {
  ManageVideoNotesAction,
  ManageVideoNotesExportTarget
} from "../ai/manage-video-notes-tool.js";
import type { ChatSearchSource } from "./search-sources.js";
import type { VideoFrameDetail } from "@biliscript/core/shared/video-frame-detail";
import type { VideoPlayerControlCommand } from "@biliscript/core/shared/video-player-control";

export type { ExternalUrlFetchVia };

export const OFFSCREEN_CHAT_PORT_NAME = "offscreen-chat" as const;

export type ChatTurnKind = "user" | "player-ai" | "video-note";

export function isVideoNoteTurn(turnKind?: ChatTurnKind | string | null): boolean {
  return turnKind === "video-note";
}

export type ChatTranscriptMode = "full" | "hybrid";

interface ChatReceipt {
  cachedContextKey?: string;
  transcriptMode?: ChatTranscriptMode;
}

type PortErrorEvent = StreamErrorEvent & { code?: string };

type PortStreamResetEvent = StreamResetEvent & { generation?: number };

type PortNoticeEvent = StreamNoticeEvent & { code?: "truncated" };

export interface ChatCostGuardEvent {
  type: "cost-guard";
  data?: { message?: string };
}

export interface ChatTokenBatchEvent {
  type: "token-batch";
  data: string[];
}

export type ChatToolStatusSource = ChatSearchSource;

export type ChatToolStatus = "searching" | "done" | "failed" | "cancelled";

interface ChatToolStatusBase {
  type: "tool-status";
  query: string;
  callId?: string;
  generation?: number;
}

type ChatToolStatusNonDone = { status: "searching" } | { status: "failed" } | { status: "cancelled" };

export type ChatReadSubtitlesToolStatusEvent =
  | (ChatToolStatusBase & { tool: "read_subtitles" } & ChatToolStatusNonDone)
  | (ChatToolStatusBase & {
      tool: "read_subtitles";
      status: "done";
      resultCount?: number;
    });

interface ChatVideoFrameToolTargetFields {
  targetTime?: number;
  targetTimes?: number[];
  spanSeconds?: number;
}

export type ChatVideoFrameToolStatusEvent =
  | (ChatToolStatusBase &
      ChatVideoFrameToolTargetFields & { tool: "capture_video_frame_at_time" } &
      ChatToolStatusNonDone)
  | (ChatToolStatusBase &
      ChatVideoFrameToolTargetFields & {
        tool: "capture_video_frame_at_time";
        status: "done";
        resultCount?: number;
        expectedCount?: number;
        frames?: CapturedVideoFrame[];
      });

export type ChatWebSearchToolStatusEvent =
  | (ChatToolStatusBase & { tool?: "web_search" } & ChatToolStatusNonDone)
  | (ChatToolStatusBase & {
      tool?: "web_search";
      status: "done";
      resultCount?: number;
      platform?: string;
      sources?: ChatToolStatusSource[];
      paid?: boolean;
      paidFallbackNotice?: string;
    });

export type ChatVideoNavigationPhase = "transcript" | "frames" | "general";

interface ChatVideoNavigationToolFields {
  label?: string;
  detail?: string;
  phase?: ChatVideoNavigationPhase;
}

export type ChatVideoNavigationToolStatusEvent =
  | (ChatToolStatusBase &
      ChatVideoNavigationToolFields & { tool: "video_navigation" } &
      ChatToolStatusNonDone)
  | (ChatToolStatusBase &
      ChatVideoNavigationToolFields & {
        tool: "video_navigation";
        status: "done";
      });

export type ChatReadTranscriptRangeToolStatusEvent =
  | (ChatToolStatusBase & {
      tool: "read_transcript_range";
      from?: number;
      to?: number;
    } & ChatToolStatusNonDone)
  | (ChatToolStatusBase & {
      tool: "read_transcript_range";
      status: "done";
      from?: number;
      to?: number;
      resultCount?: number;
      truncated?: boolean;
    });

export type ChatReadExternalUrlToolStatusEvent =
  | (ChatToolStatusBase & {
      tool: "read_external_url";
      url?: string;
      domain?: string;
    } & ChatToolStatusNonDone)
  | (ChatToolStatusBase & {
      tool: "read_external_url";
      status: "done";
      url?: string;
      domain?: string;
      title?: string;
      via?: ExternalUrlFetchVia;
      truncated?: boolean;
      sources?: ChatToolStatusSource[];
    });

export type ChatGenericToolStatusEvent =
  | (ChatToolStatusBase & {
      tool: "custom_tool";
      toolName: string;
      label?: string;
    } & ChatToolStatusNonDone)
  | (ChatToolStatusBase & {
      tool: "custom_tool";
      toolName: string;
      label?: string;
      status: "done";
      resultCount?: number;
      meta?: string;
    });

export type ChatToolStatusEvent =
  | ChatReadSubtitlesToolStatusEvent
  | ChatReadTranscriptRangeToolStatusEvent
  | ChatReadExternalUrlToolStatusEvent
  | ChatGenericToolStatusEvent
  | ChatVideoFrameToolStatusEvent
  | ChatVideoNavigationToolStatusEvent
  | ChatWebSearchToolStatusEvent;

export type ToolStatusMessage = ChatToolStatusEvent;

export interface ChatToolApprovalRequestEvent extends ToolApprovalRequest {
  type: "tool-approval-request";
  generation?: number;
}

export interface ChatToolApprovalCancelEvent {
  type: "tool-approval-cancel";
  requestId: string;
  generation?: number;
}

export interface ChatVideoFrameRequestEvent {
  type: "video-frame-request";
  requestId: string;
  targetTime?: number;
  times?: number[];
  spanSeconds?: number;
  maxFrames?: number;
  detail?: VideoFrameDetail;
}
export interface ChatVideoFrameCancelEvent {
  type: "video-frame-cancel";
  requestId: string;
}

export interface ChatPlayerControlRequestEvent {
  type: "player-control-request";
  requestId: string;
  command: VideoPlayerControlCommand;
}

export interface ChatPlayerControlCancelEvent {
  type: "player-control-cancel";
  requestId: string;
}

export interface ChatNoteToolRequestEvent {
  type: "note-tool-request";
  requestId: string;
  action: ManageVideoNotesAction;
  text?: string;
  timestamp?: number | null;
  source?: "subtitle" | "overview";
  heading?: string;
  content?: string;
  target?: ManageVideoNotesExportTarget;
}

export interface ChatNoteToolCancelEvent {
  type: "note-tool-cancel";
  requestId: string;
}

export interface ChatCommunityFetchRequestEvent {
  type: "community-fetch-request";
  requestId: string;
  kind: "hot-comments" | "danmaku";
  videoId?: string;
  cid?: string;
  durationSeconds?: number;
  authorMid?: string;
  limit?: number;
}

export interface ChatCommunityFetchCancelEvent {
  type: "community-fetch-cancel";
  requestId: string;
}

export interface ChatToolTurnEvent {
  type: "tool-turn";
  messages: ChatMessage[];
  generation?: number;
}

export type ChatCompactHistoryResultEvent =
  | {
      type: "compact-history-result";
      conversationId: string;
      ok: true;
      updated: boolean;
      summaryAnchor?: ConversationSummaryAnchor;
    }
  | {
      type: "compact-history-result";
      conversationId: string;
      ok: false;
      error?: string;
    };

export type ChatPortMessage =
  | (StreamTokenEvent & ChatReceipt)
  | (ChatTokenBatchEvent & ChatReceipt)
  | (StreamReasoningEvent & ChatReceipt)
  | (PortNoticeEvent & ChatReceipt)
  | (PortStreamResetEvent & ChatReceipt)
  | (ChatToolTurnEvent & ChatReceipt)
  | (ChatToolStatusEvent & ChatReceipt)
  | (ChatToolApprovalRequestEvent & ChatReceipt)
  | (ChatToolApprovalCancelEvent & ChatReceipt)
  | (ChatVideoFrameRequestEvent & ChatReceipt)
  | (ChatVideoFrameCancelEvent & ChatReceipt)
  | (ChatPlayerControlRequestEvent & ChatReceipt)
  | (ChatPlayerControlCancelEvent & ChatReceipt)
  | (ChatNoteToolRequestEvent & ChatReceipt)
  | (ChatNoteToolCancelEvent & ChatReceipt)
  | (ChatCommunityFetchRequestEvent & ChatReceipt)
  | (ChatCommunityFetchCancelEvent & ChatReceipt)
  | (StreamDoneEvent & ChatReceipt)
  | (StreamStoppedEvent & ChatReceipt)
  | (PortErrorEvent & ChatReceipt)
  | (ChatCostGuardEvent & ChatReceipt)
  | (ChatCompactHistoryResultEvent & ChatReceipt);

const CHAT_PORT_MESSAGE_TYPES: Record<ChatPortMessage["type"], true> = {
  token: true,
  "token-batch": true,
  reasoning: true,
  notice: true,
  "stream-reset": true,
  "tool-turn": true,
  "tool-status": true,
  "tool-approval-request": true,
  "tool-approval-cancel": true,
  "video-frame-request": true,
  "video-frame-cancel": true,
  "player-control-request": true,
  "player-control-cancel": true,
  "note-tool-request": true,
  "note-tool-cancel": true,
  "community-fetch-request": true,
  "community-fetch-cancel": true,
  done: true,
  stopped: true,
  error: true,
  "cost-guard": true,
  "compact-history-result": true
};

export function isChatPortMessage(value: unknown): value is ChatPortMessage {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string" &&
    Object.prototype.hasOwnProperty.call(CHAT_PORT_MESSAGE_TYPES, value.type)
  );
}

export interface ChatEventSink {
  postMessage(message: ChatPortMessage): void;
}

export const CHAT_SPEECH_PORT_NAME = "chat-speech" as const;
export const TTS_UNSUPPORTED_ERROR = "TTS_UNSUPPORTED" as const;

export interface ChatSpeechVoice {
  voiceName?: string;
  lang?: string;
  remote?: boolean;
}

export interface ChatSpeechEvent {
  type: string;
  errorMessage?: string;
}

export type ChatSpeechRequest =
  | { type: "get-voices"; requestId: number }
  | { type: "speak"; requestId: number; text: string; voiceName?: string; lang?: string; volume?: number }
  | { type: "stop" };

export type ChatSpeechPortMessage =
  | { type: "voices"; requestId: number; voices: ChatSpeechVoice[] }
  | { type: "event"; requestId: number; event: ChatSpeechEvent }
  | { type: "error"; requestId: number; message: string };
