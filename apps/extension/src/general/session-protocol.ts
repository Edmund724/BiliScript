import { isRecord } from "@biliscript/core/shared/record";
import type { ChatSessionUserMessage } from "@biliscript/core/ai/conversation-types";
import type { ChatPortMessage } from "../chat/protocol.js";
import type { OffscreenChatMessage, OffscreenChatPortMessage } from "../shared/messaging-protocol.js";
import type { ConversationMetaRecord, PersistedConversationRecord, PutChatImageInput } from "../subtitle/idb-leaf.js";
import type { ComposerDraft } from "../chat/composer-draft.js";

export const GENERAL_SESSION_PORT = "biliscript-general-session";

export interface ChatTurnView {
  questions: ChatSessionUserMessage[];
  initialRaw: string;
  initialThinking: string;
  replaceFrom?: number;
  replaceMessageId?: string;
}

export interface ChatTurnRecord {
  conversation: PersistedConversationRecord;
  chatImages: PutChatImageInput[];
}

export interface ChatCommit {
  summary: ConversationMetaRecord;
  prunedIds: string[];
}

type DraftChange = { segmentId: string; draft: ComposerDraft | null };

export type ChatSessionRequest =
  | { action: "bind"; windowId: number; sessionId: string; segmentId?: string }
  | { action: "select"; segmentId: string }
  | { action: "browser"; enabled: boolean }
  | ({ action: "draft" } & DraftChange)
  | { action: "reserve"; turnId: string; updatedAt: number; segmentId?: string }
  | { action: "release"; turnId: string }
  | { action: "start"; turnId: string; view: ChatTurnView; record: ChatTurnRecord; request: OffscreenChatMessage }
  | { action: "respond"; turnId: string; message: TurnResponse };

export type ChatSessionReply =
  | { type: "browser"; enabled: boolean }
  | { type: "bound"; latest: ChatCommit | null; browser: boolean }
  | ({ type: "draft" } & DraftChange)
  | { type: "reserved"; turnId: string; accepted: boolean }
  | { type: "started"; turnId: string; view: ChatTurnView; events: ChatPortMessage[] }
  | { type: "event"; turnId: string; event: ChatPortMessage }
  | { type: "committed"; turnId: string; commit: ChatCommit }
  | { type: "closed" };

type TurnResponse = Exclude<OffscreenChatPortMessage, { action: "chat" | "compact-history" }>;

export function isTurnResponse(value: unknown): value is TurnResponse {
  return isRecord(value) && typeof value.action === "string" && [
    "stop", "steer-result", "tool-approval-result", "cost-guard-confirm", "browser-disable",
    "video-frame-result", "player-control-result", "note-tool-result", "community-fetch-result"
  ].includes(value.action);
}
