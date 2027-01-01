import type { ChatSessionUserMessage } from "@biliscript/core/ai/conversation-types";
import type { ChatPortMessage } from "../chat/protocol.js";
import type { OffscreenChatMessage, OffscreenChatPortMessage } from "../shared/messaging-protocol.js";
import type { ConversationMetaRecord, PersistedConversationRecord, PutChatImageInput } from "../subtitle/idb-leaf.js";
import type { getGeneralDraft } from "./composer.js";

export const GENERAL_SESSION_PORT = "biliscript-general-session";
export type GeneralDraft = ReturnType<typeof getGeneralDraft>;

export interface GeneralTurnView {
  questions: ChatSessionUserMessage[];
  initialRaw: string;
  initialThinking: string;
  replaceFrom?: number;
  replaceMessageId?: string;
}

export interface GeneralTurnRecord {
  conversation: PersistedConversationRecord;
  chatImages: PutChatImageInput[];
}

export interface GeneralCommit {
  summary: ConversationMetaRecord;
  prunedIds: string[];
}

type DraftChange = { segmentId: string; draft: GeneralDraft | null };

export type GeneralClientMessage =
  | { action: "bind"; windowId: number; sessionId: string }
  | { action: "browser"; enabled: boolean }
  | ({ action: "draft" } & DraftChange)
  | { action: "reserve"; turnId: string; updatedAt: number }
  | { action: "release"; turnId: string }
  | { action: "start"; turnId: string; view: GeneralTurnView; record: GeneralTurnRecord; request: OffscreenChatMessage }
  | { action: "respond"; turnId: string; message: OffscreenChatPortMessage };

export type GeneralServerMessage =
  | { type: "browser"; enabled: boolean }
  | { type: "bound"; latest: GeneralCommit | null; browser: boolean }
  | ({ type: "draft" } & DraftChange)
  | { type: "reserved"; turnId: string; accepted: boolean }
  | { type: "started"; turnId: string; view: GeneralTurnView; events: ChatPortMessage[] }
  | { type: "event"; turnId: string; event: ChatPortMessage }
  | { type: "committed"; commit: GeneralCommit }
  | { type: "closed" };
