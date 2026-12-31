import type { InteractionAnchorHint } from "@biliscript/core/ai/chat-hybrid-retrieval";
import type { AiContext, ImagePart } from "@biliscript/core/ai/types";
import type { ChatMessageQuote, SlashSkillMeta } from "./conversation-types.js";
import type { ChatTranscriptMode, ChatTurnKind } from "@biliscript/core/ai/chat-protocol";
import type { ChatFollowUpMode } from "@biliscript/core/settings/defaults";
import type { SummaryReplacementCandidate } from "@biliscript/core/ai/conversation-types";

export type { ChatFollowUpMode };

export interface ChatFollowUpItem {
  id: string;
  text: string;
  mode: ChatFollowUpMode;
  editing: boolean;
  detail?: string;
}

export interface ChatFollowUpState {
  items: readonly ChatFollowUpItem[];
  paused: boolean;
  mode: ChatFollowUpMode;
}

export interface ChatFollowUps {
  subscribe(listener: (state: ChatFollowUpState) => void): () => void;
  edit(id: string): void;
  save(id: string, text: string): void;
  cancelEdit(id: string): void;
  remove(id: string): void;
  steer(id: string): void;
  resume(): void;
}

export type SendVerdict = "accepted" | "blocked" | "ignored";

export function isChatSendKey(event: KeyboardEvent, sendOnEnter = true): boolean {
  return event.key === "Enter" && !event.shiftKey && !event.altKey && !event.metaKey &&
    (sendOnEnter ? !event.ctrlKey : event.ctrlKey);
}

export interface TurnContextOverride {
  context: AiContext | null;
  contextKey: string;
  contextMismatched: boolean;
}

export interface SendTurnOptions {
  collectionLinks?: readonly string[];
  followUpEdit?: {
    text: string;
    prepare: (text: string) => { text: string; options?: SendTurnOptions };
  };
  preserveInputDraft?: boolean;
  interactionAnchor?: InteractionAnchorHint;
  turnKind?: ChatTurnKind;
  transcriptMode?: ChatTranscriptMode;
  expectedClipSignature?: string;
  replaceSummaries?: readonly SummaryReplacementCandidate[];
  canReplaceSummaries?: () => boolean;
  slashSkill?: SlashSkillMeta;
  userInput?: string;
  quote?: ChatMessageQuote;
  outgoingPrompt?: string;
  forceWebSearch?: boolean;
  overrideImages?: ImagePart[];
  overrideContext?: TurnContextOverride;
  clearSummaryAnchorOnCommit?: boolean;
}
