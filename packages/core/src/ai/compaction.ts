import type { ChatMessage } from "./types.js";
import { fnv1a32 } from "../shared/text-primitives.js";
import {
  computeChatTextAttachmentId, formatAttachedFilesXml, isPersistedTextAttachmentRef, isTextAttachmentPart, normalizeTextAttachmentParts
} from "../shared/text-attachments.js";
import { formatChatQuotePromptBlock, normalizeChatMessageQuote } from "./chat-protocol.js";

export const TOOL_RESULT_FOLD_RECENT_TURNS = 2;
export const TOOL_RESULT_FOLD_MIN_CHARS = 300;

export const SUMMARY_ANCHOR_USER_PREFIX = "【前序对话归档摘要】\n";
export const SUMMARY_ANCHOR_ASSISTANT_ACK = "明白，我将结合上述前序对话结论继续回答。";
export const FOLDED_TOOL_RESULT_PLACEHOLDER = "[历史工具原始返回已折叠，核心结论见紧随其后的助手回复]";

export interface SummaryAnchorLike {
  text?: string;
  summaryText?: string;
  coveredMessageCount: number;
  updatedAt?: number;
  coveredMessageIds?: string[];
  boundaryHash?: string;
}

export interface HistoryItem {
  id?: unknown;
  segmentId?: string;
  role?: unknown;
  content?: unknown;
  tool_calls?: unknown;
  attachments?: unknown;
  images?: unknown;
  quote?: unknown;
}

export function isSummaryPrefixValid(history: readonly HistoryItem[], anchor: SummaryAnchorLike | null | undefined): anchor is SummaryAnchorLike {
  return !!anchor?.boundaryHash && isSummaryAnchorValidForMessages(history, anchor);
}

function attachmentKey(value: unknown): string {
  const id = isPersistedTextAttachmentRef(value) ? value.idbRef :
    isTextAttachmentPart(value) ? computeChatTextAttachmentId("", value.name, value.mime, value.content) : "";
  return id.split("_").slice(-3).join("_");
}

export function historyFingerprint(messages: readonly HistoryItem[], count: number): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < count; i++) {
    const msg = messages[i];
    const attachments = Array.isArray(msg?.attachments) ? msg.attachments.map(attachmentKey) : [];
    hash = fnv1a32(JSON.stringify([msg?.role, msg?.content, msg?.tool_calls, normalizeChatMessageQuote(msg?.quote), attachments]), hash);
  }
  return hash.toString(36);
}

export function getSummaryAnchorText(anchor: SummaryAnchorLike | null | undefined): string {
  if (!anchor || typeof anchor !== "object") {
    return "";
  }
  const primary = typeof anchor.text === "string" ? anchor.text.trim() : "";
  if (primary) {
    return primary;
  }
  return typeof anchor.summaryText === "string" ? anchor.summaryText.trim() : "";
}

export function getUserTurnStartIndexes(messages: readonly { role?: unknown }[]): number[] {
  const starts: number[] = [];
  for (let i = 0; i < messages.length; i += 1) {
    if (messages[i]?.role === "user") {
      starts.push(i);
    }
  }
  return starts;
}

export function isCompleteUserTurnBoundary(
  messages: readonly { role?: unknown; tool_calls?: unknown }[],
  count: number
): boolean {
  if (!Number.isInteger(count) || count <= 0 || count > messages.length) {
    return false;
  }
  if (count < messages.length && messages[count]?.role !== "user") {
    return false;
  }
  const lastCovered = messages[count - 1];
  if (!lastCovered || lastCovered.role !== "assistant") {
    return false;
  }
  if (Array.isArray(lastCovered.tool_calls) && lastCovered.tool_calls.length > 0) {
    return false;
  }
  for (let i = 0; i < count; i += 1) {
    if (messages[i]?.role === "user") {
      return true;
    }
  }
  return false;
}

export function isSummaryAnchorValidForMessages<T extends SummaryAnchorLike>(
  messages: readonly HistoryItem[],
  anchor: T | null | undefined
): anchor is T;
export function isSummaryAnchorValidForMessages(
  messages: readonly HistoryItem[],
  anchor: unknown
): anchor is SummaryAnchorLike;
export function isSummaryAnchorValidForMessages(
  messages: readonly HistoryItem[],
  anchor: unknown
): anchor is SummaryAnchorLike {
  if (!anchor || typeof anchor !== "object" || Array.isArray(anchor)) {
    return false;
  }
  if (!("coveredMessageCount" in anchor) || typeof anchor.coveredMessageCount !== "number") {
    return false;
  }
  const text = "text" in anchor ? anchor.text : undefined;
  if (text !== undefined && typeof text !== "string") {
    return false;
  }
  const summaryText = "summaryText" in anchor ? anchor.summaryText : undefined;
  if (summaryText !== undefined && typeof summaryText !== "string") {
    return false;
  }
  const ids = "coveredMessageIds" in anchor ? anchor.coveredMessageIds : undefined;
  if (ids !== undefined && (!Array.isArray(ids) || ids.length !== anchor.coveredMessageCount ||
      !ids.every((id, index) => typeof id === "string" && id === messages[index]?.id))) return false;
  const summaryCandidate: SummaryAnchorLike = {
    coveredMessageCount: anchor.coveredMessageCount,
    ...(text !== undefined ? { text } : {}),
    ...(summaryText !== undefined ? { summaryText } : {})
  };
  if (!getSummaryAnchorText(summaryCandidate)) {
    return false;
  }
  return isCompleteUserTurnBoundary(messages, anchor.coveredMessageCount) &&
    (!("boundaryHash" in anchor) || anchor.boundaryHash === historyFingerprint(messages, anchor.coveredMessageCount));
}

export function shouldInvalidateSummaryAnchor(
  anchor: SummaryAnchorLike | null | undefined,
  mutationIndex: number,
  nextMessages?: readonly { role?: unknown; tool_calls?: unknown }[]
): boolean {
  if (!anchor || typeof anchor !== "object") {
    return false;
  }
  const covered = Number(anchor.coveredMessageCount);
  if (!Number.isInteger(covered) || covered <= 0) {
    return true;
  }
  if (mutationIndex < covered) {
    return true;
  }
  if (nextMessages && !isCompleteUserTurnBoundary(nextMessages, covered)) {
    return true;
  }
  return false;
}

export function summaryForWrite(
  messages: readonly HistoryItem[],
  incoming: SummaryAnchorLike | undefined,
  previous: { messages: readonly HistoryItem[]; summaryAnchor?: SummaryAnchorLike } | undefined
): SummaryAnchorLike | undefined {
  const saved = previous?.summaryAnchor;
  const candidate = isSummaryAnchorValidForMessages(messages, incoming) ? incoming : undefined;
  if (!previous || !saved) return candidate;
  const count = saved.coveredMessageCount;
  if (candidate && candidate.coveredMessageCount > count) return candidate;
  const fallback = candidate?.boundaryHash ? candidate : undefined;
  if (count > previous.messages.length || count > messages.length) return fallback;
  const comparable = saved.boundaryHash ? saved : { ...saved, boundaryHash: historyFingerprint(previous.messages, count) };
  if (!isSummaryAnchorValidForMessages(messages, comparable)) return fallback;
  for (let i = 0; i < count; i++) {
    const before = previous.messages[i]?.id;
    const after = messages[i]?.id;
    if (typeof before === "string" && typeof after === "string" && before !== after) return fallback;
  }
  return saved;
}

export function invalidateSummaryAnchorIfAffected<T extends SummaryAnchorLike>(
  anchor: T | null | undefined,
  mutationIndex: number,
  nextMessages?: readonly { role?: unknown; tool_calls?: unknown }[]
): T | undefined {
  if (!anchor) {
    return undefined;
  }
  return shouldInvalidateSummaryAnchor(anchor, mutationIndex, nextMessages) ? undefined : anchor;
}

export function sliceActiveHistory<T extends HistoryItem>(
  history: readonly T[], anchor?: SummaryAnchorLike | null
): { activeRawHistory: T[]; anchorText: string } {
  if (!isSummaryAnchorValidForMessages(history, anchor)) {
    return { activeRawHistory: history.slice(), anchorText: "" };
  }
  return { activeRawHistory: history.slice(anchor.coveredMessageCount), anchorText: getSummaryAnchorText(anchor) };
}

export function canCompactHistory(history: readonly HistoryItem[], anchor?: SummaryAnchorLike | null): boolean {
  const { activeRawHistory } = sliceActiveHistory(history, anchor);
  const starts = getUserTurnStartIndexes(activeRawHistory);
  return starts.slice(1, -1).some(index => isCompleteUserTurnBoundary(activeRawHistory, index));
}

export function buildSummaryAnchorTurnPair(anchorText: string): [ChatMessage, ChatMessage] {
  return [
    { role: "user", content: `${SUMMARY_ANCHOR_USER_PREFIX}${anchorText}` },
    { role: "assistant", content: SUMMARY_ANCHOR_ASSISTANT_ACK }
  ];
}

export function foldHistoricalToolResults(messages: readonly ChatMessage[]): ChatMessage[] {
  const turnStarts = getUserTurnStartIndexes(messages);
  if (turnStarts.length <= TOOL_RESULT_FOLD_RECENT_TURNS) {
    return messages.slice();
  }
  const preserveFromIndex = turnStarts[turnStarts.length - TOOL_RESULT_FOLD_RECENT_TURNS];
  if (preserveFromIndex === undefined) {
    return messages.slice();
  }
  return messages.map((msg, index) => {
    if (
      index < preserveFromIndex &&
      msg.role === "tool" &&
      typeof msg.content === "string" &&
      msg.content.length > TOOL_RESULT_FOLD_MIN_CHARS
    ) {
      return {
        ...msg,
        content: FOLDED_TOOL_RESULT_PLACEHOLDER
      };
    }
    return msg;
  });
}

export function historyTranscript(raw: HistoryItem): string {
  const content = typeof raw.content === "string" ? raw.content.trim() : "";
  if (raw.role === "assistant") return content ? "助手：" + content : "";
  if (raw.role !== "user") return "";
  const files = formatAttachedFilesXml(normalizeTextAttachmentParts(raw.attachments));
  const quote = normalizeChatMessageQuote(raw.quote);
  const text = [
    files, quote ? formatChatQuotePromptBlock(quote) : "", content,
    Array.isArray(raw.images) && raw.images.length ? "[附带图片]" : ""
  ].filter(Boolean).join("\n");
  return text ? "用户：" + text : "";
}
