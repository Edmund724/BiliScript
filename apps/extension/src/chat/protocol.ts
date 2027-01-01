import { isRecord } from "@biliscript/core/shared/record";
import type { OffscreenSteerResultMessage } from "../shared/messaging-protocol.js";

export function isSteerResult(value: unknown): value is OffscreenSteerResultMessage {
  return isRecord(value) && value.action === "steer-result" && typeof value.requestId === "string" &&
    Array.isArray(value.prompts) && value.prompts.every(prompt => typeof prompt === "string" && prompt.trim());
}

export {
  isChatPortMessage,
  isVideoNoteTurn,
  type ChatCompactHistoryResultEvent,
  type ChatCommunityFetchCancelEvent,
  type ChatCommunityFetchRequestEvent,
  type ChatCostGuardEvent,
  type ChatEventSink,
  type ChatGenericToolStatusEvent,
  type ChatNoteToolCancelEvent,
  type ChatNoteToolRequestEvent,
  type ChatPlayerControlCancelEvent,
  type ChatPlayerControlRequestEvent,
  type ChatPortMessage,
  type ChatReadExternalUrlToolStatusEvent,
  type ChatReadSubtitlesToolStatusEvent,
  type ChatReadTranscriptRangeToolStatusEvent,
  type ChatTokenBatchEvent,
  type ChatToolApprovalCancelEvent,
  type ChatToolApprovalRequestEvent,
  type ChatToolStatus,
  type ChatToolStatusEvent,
  type ChatToolStatusSource,
  type ChatToolTurnEvent,
  type ChatTranscriptMode,
  type ChatTurnKind,
  type ChatVideoFrameCancelEvent,
  type ChatVideoFrameRequestEvent,
  type ChatVideoFrameToolStatusEvent,
  type ChatVideoNavigationPhase,
  type ChatVideoNavigationToolStatusEvent,
  type ChatWebSearchToolStatusEvent,
  type ExternalUrlFetchVia,
  type ToolStatusMessage
} from "@biliscript/core/ai/chat-protocol";

export const OFFSCREEN_CHAT_PORT_NAME = "offscreen-chat" as const;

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
  | { type: "speak"; requestId: number; text: string; voiceName?: string; lang?: string; volume?: number; rate?: number }
  | { type: "web-speak"; requestId: number }
  | { type: "stop" };

export type ChatSpeechPortMessage =
  | { type: "voices"; requestId: number; voices: ChatSpeechVoice[] }
  | { type: "event"; requestId: number; event: ChatSpeechEvent }
  | { type: "error"; requestId: number; message: string };
