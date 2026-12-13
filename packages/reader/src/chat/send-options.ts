import type { InteractionAnchorHint } from "@biliscript/core/ai/chat-hybrid-retrieval";
import type { AiContext, ImagePart } from "@biliscript/core/ai/types";
import type { ChatMessageQuote, SlashSkillMeta } from "./conversation-types.js";
import type { ChatTranscriptMode, ChatTurnKind } from "@biliscript/core/ai/chat-protocol";

export type SendVerdict = "accepted" | "blocked" | "ignored";

export interface TurnContextOverride {
  context: AiContext | null;
  contextKey: string;
  contextMismatched: boolean;
}

export interface SendTurnOptions {
  preserveInputDraft?: boolean;
  interactionAnchor?: InteractionAnchorHint;
  turnKind?: ChatTurnKind;
  transcriptMode?: ChatTranscriptMode;
  expectedClipSignature?: string;
  slashSkill?: SlashSkillMeta;
  userInput?: string;
  quote?: ChatMessageQuote;
  outgoingPrompt?: string;
  forceWebSearch?: boolean;
  overrideImages?: ImagePart[];
  overrideContext?: TurnContextOverride;
  clearSummaryAnchorOnCommit?: boolean;
}
