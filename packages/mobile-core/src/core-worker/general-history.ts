import {
  extractSegmentMessages, findLatestSegmentId, generalSegmentAnchor, getMessageSegmentId, migrateGeneralAnchor,
  resolveGeneralSegmentDecision, restoreGeneralSegments, stampSegmentOnMessages
} from "@biliscript/core/ai/general-stream";
import { syncGeneralIndex, type GeneralIndexStore } from "@biliscript/core/ai/general-index";
import type { ChatSessionMessage, ConversationSummaryAnchor, OrdinaryConversation } from "@biliscript/core/ai/conversation-types";

declare const __bsStorage: {
  readGeneralSummary(segmentId: string): string | null;
  readGeneralIndex?(keys: string): string;
  writeGeneralIndex?(changes: string): string;
};

export const generalIndexStore: GeneralIndexStore = {
  async read(keys) {
    const result = __bsStorage.readGeneralIndex?.(JSON.stringify(keys));
    if (!result?.startsWith("{")) throw new Error("无法读取对话索引。");
    return JSON.parse(result);
  },
  async write(changes) {
    if (__bsStorage.writeGeneralIndex?.(JSON.stringify(changes)) !== "true") throw new Error("无法写入对话索引。");
  }
};

export function updateGeneralIndex(messages: readonly ChatSessionMessage[]) {
  return syncGeneralIndex(generalIndexStore, restoreGeneralSegments(messages));
}

export function prepareGeneralMessages(messages: readonly ChatSessionMessage[], now: number, activeSegmentId?: string) {
  const user = messages.at(-1);
  if (user?.role !== "user") throw new Error("通用对话缺少问题，请重新发送。");
  let first = messages.length - 1;
  while (first > 0 && messages[first - 1]?.role === "user" && !messages[first - 1]?.segmentId) first--;
  const prior = restoreGeneralSegments(messages.slice(0, first));
  const current = findLatestSegmentId(prior);
  const explicit = activeSegmentId || user.segmentId?.trim();
  const decision = explicit ? { segmentId: explicit, boundary: undefined } : resolveGeneralSegmentDecision({
    currentSegmentMessages: extractSegmentMessages(prior, current),
    ...(current ? { activeSegmentId: current } : {}),
    userText: user.userInput ?? user.content,
    hasQuote: Boolean(user.quote),
    nowMs: now
  });
  const questions = stampSegmentOnMessages(messages.slice(first), decision.segmentId, now, decision.boundary);
  return { segmentId: decision.segmentId, messages: [...prior, ...questions] };
}

function storedSummary(segmentId: string): ConversationSummaryAnchor | undefined {
  const raw = __bsStorage.readGeneralSummary(segmentId);
  return raw?.startsWith("{") ? JSON.parse(raw) : undefined;
}

export function generalHistory(
  messages: readonly ChatSessionMessage[], segmentId: string, legacyAnchor?: ConversationSummaryAnchor
) {
  const history = extractSegmentMessages(messages, segmentId);
  const saved = storedSummary(segmentId);
  const migrated = legacyAnchor && migrateGeneralAnchor(messages, legacyAnchor);
  const summaryAnchor = generalSegmentAnchor(history, segmentId, saved)
    ?? (migrated?.segmentId === segmentId ? migrated.anchor : undefined);
  return { history, summaryAnchor, saved };
}

export function generalSummaryPatch(
  row: OrdinaryConversation, segmentId: string, anchor: ConversationSummaryAnchor
) {
  const messages = restoreGeneralSegments(row.messages);
  const { history, summaryAnchor, saved } = generalHistory(messages, segmentId, row.summaryAnchor);
  if (!generalSegmentAnchor(history, segmentId, anchor) ||
      (summaryAnchor && summaryAnchor.coveredMessageCount >= anchor.coveredMessageCount)) return;
  return { segmentId, anchor, saved: { updatedAt: row.updatedAt, count: messages.length, summaryAnchor: saved } };
}

export function generalSummaryChanges(
  messages: readonly ChatSessionMessage[], previous: OrdinaryConversation | undefined, incoming?: ConversationSummaryAnchor
) {
  const migrated = migrateGeneralAnchor(messages, incoming ?? previous?.summaryAnchor);
  const invalidated: string[] = [];
  if (previous) {
    const old = restoreGeneralSegments(previous.messages);
    const affected = new Set<string>();
    for (let i = 0; i < old.length; i++) {
      const before = old[i];
      const after = messages[i];
      if (before && (before.id !== after?.id || before.segmentId !== after?.segmentId || before.content !== after?.content)) {
        affected.add(getMessageSegmentId(before));
      }
    }
    for (const id of affected) {
      const anchor = storedSummary(id);
      if (anchor && !generalSegmentAnchor(messages, id, anchor)) invalidated.push(id);
    }
  }
  return { migrated, invalidated };
}
