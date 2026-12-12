import type {
  AiContext,
  AssistantChatMessage,
  ChatToolCall,
  ThinkingBlock,
  ToolChatMessage,
  UserChatMessage
} from "@biliscript/core/ai/types";
import type { LiveTextToolHistoryEntry, LiveTextToolVideo } from "@biliscript/core/settings/live-text-tool-history";
import {
  isConversationId,
  parseConversationId,
  type ConversationId
} from "@biliscript/core/shared/brand";
import { normalizeSiteId, type SiteId } from "../shared/site.js";
import type { ConversationSummaryAnchor } from "../subtitle/idb-store.js";
import {
  normalizeChatMessageQuote,
  type ChatMessageQuote,
  type ChatMessageQuoteSourceRole
} from "./message-quote.js";
import type { ChatTranscriptMode } from "./protocol.js";

export type { ConversationSummaryAnchor } from "../subtitle/idb-store.js";
export {
  normalizeChatMessageQuote,
  type ChatMessageQuote,
  type ChatMessageQuoteSourceRole
};

export type SlashSkillSource = "builtin" | "custom";

export interface SlashSkillMeta {
  id: string;
  command: string;
  name: string;
  source: SlashSkillSource;
}

export interface ChatSessionMessageMeta {
  id?: string;
  contextKey?: string;
}

export type ChatSessionUserMessage = Omit<UserChatMessage, "parts"> &
  ChatSessionMessageMeta & {
    slashSkill?: SlashSkillMeta;
    userInput?: string;
    quote?: ChatMessageQuote;
  };
export type ChatSessionAssistantMessage = Omit<AssistantChatMessage, "parts"> & ChatSessionMessageMeta;
export type ChatSessionToolMessage = ToolChatMessage & ChatSessionMessageMeta;

export type ChatSessionMessage =
  | ChatSessionUserMessage
  | ChatSessionAssistantMessage
  | ChatSessionToolMessage;

export interface OrdinaryConversation {
  id: ConversationId;
  kind: "chat";
  title: string;
  contextKey: string;
  contextTitle: string;
  contextUrl: string;
  isVideoContext: boolean;
  createdAt: number;
  updatedAt: number;
  contextRef: AiContext | null;
  messages: ChatSessionMessage[];
  transcriptMode?: ChatTranscriptMode;
  summaryAnchor?: ConversationSummaryAnchor;
}

export interface ConversationSummaryBase {
  id: ConversationId;
  title: string;
  contextKey: string;
  contextTitle: string;
  contextUrl: string;
  createdAt: number;
  updatedAt: number;
  site?: SiteId;
  bvid?: string;
  cid?: string;
  aid?: string;
}

export interface ChatConversationSummaryItem extends ConversationSummaryBase {
  kind: "chat";
  isVideoContext: boolean;
  contextRef: AiContext | null;
  messageCount: number;
  hasImages: boolean;
  transcriptMode?: ChatTranscriptMode;
}

export interface LiveTextToolSummaryItem extends ConversationSummaryBase {
  kind: "live-text-tool";
  isVideoContext: true;
  contextRef: LiveTextToolVideo;
  recordCount: number;
}

export type ConversationSummaryItem = ChatConversationSummaryItem | LiveTextToolSummaryItem;

export type FullSavedConversation = OrdinaryConversation | LiveTextToolHistoryEntry;

export type ChatSessionSavedConversation = ConversationSummaryItem;

export type ConversationSummaryInput = ConversationSummaryItem | FullSavedConversation;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const SLASH_META_COMMAND_RE = /^[\p{L}\p{N}_-]{1,32}$/u;

export function normalizeSlashSkillMeta(raw: unknown): SlashSkillMeta | undefined {
  if (!isPlainObject(raw)) {
    return undefined;
  }
  const command = String(raw.command ?? "")
    .trim()
    .replace(/^\/+/, "")
    .toLowerCase();
  if (!command || !SLASH_META_COMMAND_RE.test(command)) {
    return undefined;
  }
  const source: SlashSkillSource = raw.source === "custom" ? "custom" : "builtin";
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim()
      : `${source}:${command}`;
  const name =
    typeof raw.name === "string" && raw.name.trim()
      ? raw.name.trim().slice(0, 32)
      : `/${command}`;
  return { id, command, name, source };
}

export function isChatToolCall(value: unknown): value is ChatToolCall {
  if (!isPlainObject(value)) {
    return false;
  }
  const fn = value.function;
  return (
    typeof value.id === "string" &&
    value.type === "function" &&
    isPlainObject(fn) &&
    typeof fn.name === "string" &&
    typeof fn.arguments === "string"
  );
}

export function normalizeChatToolCall(value: unknown): ChatToolCall | null {
  if (!isPlainObject(value)) {
    return null;
  }
  const fn = value.function;
  if (
    typeof value.id !== "string" ||
    (value.type !== undefined && value.type !== "function") ||
    !isPlainObject(fn) ||
    typeof fn.name !== "string" ||
    typeof fn.arguments !== "string"
  ) {
    return null;
  }
  return {
    id: value.id,
    type: "function",
    function: {
      name: fn.name,
      arguments: fn.arguments
    }
  };
}

export function isThinkingBlock(value: unknown): value is ThinkingBlock {
  if (!isPlainObject(value)) {
    return false;
  }
  if (value.type === "thinking") {
    return typeof value.thinking === "string" && typeof value.signature === "string";
  }
  if (value.type === "redacted_thinking") {
    return typeof value.data === "string";
  }
  return false;
}

function isLiveTextToolVideo(value: unknown): value is LiveTextToolVideo {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    typeof value.bvid === "string" &&
    typeof value.cid === "string" &&
    typeof value.pageIndex === "number" &&
    Number.isFinite(value.pageIndex) &&
    (value.pageTitle === undefined || typeof value.pageTitle === "string") &&
    typeof value.title === "string" &&
    typeof value.url === "string"
  );
}

export function isLiveTextToolSummary(value: unknown): value is LiveTextToolSummaryItem {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    value.kind === "live-text-tool" &&
    isConversationId(value.id) &&
    typeof value.title === "string" &&
    typeof value.contextKey === "string" &&
    typeof value.contextTitle === "string" &&
    typeof value.contextUrl === "string" &&
    value.isVideoContext === true &&
    typeof value.createdAt === "number" &&
    Number.isFinite(value.createdAt) &&
    typeof value.updatedAt === "number" &&
    Number.isFinite(value.updatedAt) &&
    typeof value.recordCount === "number" &&
    Number.isFinite(value.recordCount) &&
    isLiveTextToolVideo(value.contextRef) &&
    (value.site === undefined || value.site === "bilibili" || value.site === "youtube") &&
    (value.bvid === undefined || typeof value.bvid === "string") &&
    (value.cid === undefined || typeof value.cid === "string") &&
    (value.aid === undefined || typeof value.aid === "string")
  );
}

export function toConversationSummaryItem(raw: unknown): ConversationSummaryItem | null {
  if (!isPlainObject(raw)) {
    return null;
  }
  const id = parseConversationId(raw.id);
  if (!id) {
    return null;
  }
  const isLive = raw.kind === "live-text-tool";
  const ref = isPlainObject(raw.contextRef) ? raw.contextRef : null;
  const pickStr = (a: unknown, b: unknown): string | undefined =>
    typeof a === "string" && a.trim() ? a.trim() : typeof b === "string" && b.trim() ? b.trim() : undefined;

  const siteRaw = raw.site ?? ref?.site;
  const site = siteRaw !== undefined && siteRaw !== null && String(siteRaw).trim() !== ""
    ? normalizeSiteId(siteRaw)
    : undefined;
  const bvid = pickStr(raw.bvid, ref?.bvid);
  const cid = pickStr(raw.cid, ref?.cid);
  const aid = pickStr(raw.aid, ref?.aid);

  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : 0;
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt;

  const base: ConversationSummaryBase = {
    id,
    title: typeof raw.title === "string" ? raw.title : "",
    contextKey: typeof raw.contextKey === "string" ? raw.contextKey : "",
    contextTitle: typeof raw.contextTitle === "string" ? raw.contextTitle : "",
    contextUrl: typeof raw.contextUrl === "string" ? raw.contextUrl : "",
    createdAt,
    updatedAt,
    ...(site ? { site } : {}),
    ...(bvid ? { bvid } : {}),
    ...(cid ? { cid } : {}),
    ...(aid ? { aid } : {})
  };

  if (isLive) {
    const rawRecords = Array.isArray(raw.records) ? raw.records : null;
    const recordCount =
      typeof raw.recordCount === "number" && Number.isFinite(raw.recordCount)
        ? Math.max(0, Math.floor(raw.recordCount))
        : rawRecords
          ? rawRecords.length
          : 0;
    const liveRef: LiveTextToolVideo = {
      bvid: String(ref?.bvid || bvid || "").trim(),
      cid: String(ref?.cid || cid || "").trim(),
      pageIndex: Number(ref?.pageIndex) > 0 ? Math.floor(Number(ref?.pageIndex)) : 1,
      ...(typeof ref?.pageTitle === "string" && ref.pageTitle.trim() ? { pageTitle: ref.pageTitle.trim() } : {}),
      title: String(ref?.title || base.contextTitle || base.title || "").trim(),
      url: String(ref?.url || base.contextUrl || "").trim()
    };
    return {
      ...base,
      kind: "live-text-tool",
      isVideoContext: true,
      contextRef: liveRef,
      recordCount
    };
  }

  const rawMessages = Array.isArray(raw.messages) ? raw.messages : null;
  const messageCount =
    typeof raw.messageCount === "number" && Number.isFinite(raw.messageCount)
      ? Math.max(0, Math.floor(raw.messageCount))
      : rawMessages
        ? rawMessages.length
        : 0;
  const hasImages =
    typeof raw.hasImages === "boolean"
      ? raw.hasImages
      : rawMessages
        ? rawMessages.some(
            (msg) =>
              isPlainObject(msg) &&
              Array.isArray(msg.images) &&
              msg.images.length > 0
          )
        : false;
  const transcriptMode: ChatTranscriptMode | undefined =
    raw.transcriptMode === "full" || raw.transcriptMode === "hybrid"
      ? raw.transcriptMode
      : undefined;

  return {
    ...base,
    kind: "chat",
    isVideoContext: raw.isVideoContext !== false,
    contextRef: ref ? ({ ...ref } as AiContext) : null,
    messageCount,
    hasImages,
    ...(transcriptMode ? { transcriptMode } : {})
  };
}
