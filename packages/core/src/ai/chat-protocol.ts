import { isRecord } from "../shared/record.js";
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
} from "./types.js";
import type { ToolApprovalRequest } from "./tool-registry.js";
import type { BrowserSource } from "./browser-receipt.js";
import type { NoteExportTarget } from "../settings/defaults.js";
import type { ExternalUrlFetchVia } from "../shared/external-content.js";
import type { ContactSheetMode } from "../shared/contact-sheet.js";
import type { VideoFrameDetail } from "../shared/video-frame-detail.js";
import type { VideoPlayerControlCommand } from "../shared/video-player-control.js";

export type { ExternalUrlFetchVia };

export type ManageVideoNotesAction =
  | "add_highlight"
  | "read_draft"
  | "append_draft"
  | "replace_section"
  | "replace_draft"
  | "export_note";

export type ManageVideoNotesExportTarget = "default" | NoteExportTarget;

export interface ChatSearchSource {
  title: string;
  url: string;
  snippet: string;
  paid?: boolean;
}

export const CHAT_QUOTE_MAX_CHARS = 4000;

export type ChatMessageQuoteSourceRole = "assistant" | "user";

export interface ChatMessageQuote {
  text: string;
  sourceRole: ChatMessageQuoteSourceRole;
}

export function truncateChatQuoteText(raw: string): string {
  const normalized = String(raw ?? "").replace(/\r\n?/g, "\n").trim();
  if (!normalized) {
    return "";
  }
  if (normalized.length <= CHAT_QUOTE_MAX_CHARS) {
    return normalized;
  }
  return `${normalized.slice(0, CHAT_QUOTE_MAX_CHARS - 1).trimEnd()}…`;
}

export function normalizeChatMessageQuote(raw: unknown): ChatMessageQuote | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }
  const sourceRole = raw.sourceRole;
  if (sourceRole !== "assistant" && sourceRole !== "user") {
    return undefined;
  }
  if (typeof raw.text !== "string") {
    return undefined;
  }
  const text = truncateChatQuoteText(raw.text);
  if (!text) {
    return undefined;
  }
  return { text, sourceRole };
}

export function formatChatQuoteSingleLine(text: string): string {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

export function formatChatQuoteRoleLabel(sourceRole: ChatMessageQuoteSourceRole): string {
  return sourceRole === "user" ? "用户历史消息" : "AI 回复";
}

export function formatChatQuotePromptBlock(quote: ChatMessageQuote): string {
  const normalized = normalizeChatMessageQuote(quote);
  if (!normalized) {
    return "";
  }
  const roleLabel = formatChatQuoteRoleLabel(normalized.sourceRole);
  const quotedLines = normalized.text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
  return `<quoted_message source="${roleLabel}">\n${quotedLines}\n</quoted_message>`;
}

export function buildQuoteInjectedOutgoingPrompt(
  basePrompt: string,
  quote: ChatMessageQuote | null | undefined
): string {
  const cleanPrompt = String(basePrompt ?? "").trim();
  const block = quote ? formatChatQuotePromptBlock(quote) : "";
  if (!block) {
    return cleanPrompt;
  }
  return cleanPrompt ? `${block}\n\n${cleanPrompt}` : block;
}

export function quotesEqual(
  a: ChatMessageQuote | null | undefined,
  b: ChatMessageQuote | null | undefined
): boolean {
  if (!a && !b) {
    return true;
  }
  if (!a || !b) {
    return false;
  }
  return a.sourceRole === b.sourceRole && a.text === b.text;
}

export type ChatTurnKind = "user" | "player-ai" | "video-note";

export function normalizeChatTurnKind(value: unknown): ChatTurnKind | undefined {
  return value === "user" || value === "player-ai" || value === "video-note"
    ? value
    : undefined;
}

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

type PortNoticeEvent = StreamNoticeEvent & { code?: "truncated" | "retry" };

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
      browserSource?: BrowserSource;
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
  sheetMode?: ContactSheetMode;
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

export interface ChatSteerRequestEvent {
  type: "steer-request";
  requestId: string;
  expiresAt: number;
}

export interface ChatSteerAcceptedEvent {
  type: "steer-accepted";
  requestId: string;
  messages: { id: string; content: string; createdAt: number }[];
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
  | (ChatSteerRequestEvent & ChatReceipt)
  | (ChatSteerAcceptedEvent & ChatReceipt)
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
  | (StreamDoneEvent & ChatReceipt & { questions?: string[]; checkHistory?: true })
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
  "steer-request": true,
  "steer-accepted": true,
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
