import {
  extractSegmentMessages, findLatestSegmentId, generalSegmentAnchor, getMessageSegmentId, migrateGeneralAnchor,
  resolveGeneralSegmentDecision, restoreGeneralSegments, stampSegmentOnMessages, videoSegmentId
} from "@biliscript/core/ai/general-stream";
import { applyGeneralIndexChanges, DamagedIndex, GENERAL_INDEX_VERSION } from "@biliscript/core/ai/general-index";
import type { GeneralHistorySource, GeneralIndexChange } from "@biliscript/core/ai/general-history-port";
import type { ChatSessionMessage, ConversationSummaryAnchor, OrdinaryConversation } from "@biliscript/core/ai/conversation-types";
import type { ReaderTask } from "./host-contracts";

declare const __bsStorage: {
  readGeneralSummary(segmentId: string): string | null;
  readGeneralSegment?(segmentId: string | null): string | null;
  readGeneralIndex(keys: string): string;
  scoreGeneralBlocks?(request: string): string;
  readGeneralMessages(query: string): string;
  repairGeneralIndex(sequences: string): string;
  prepareGeneralIndex(version: string): string;
  writeGeneralIndex(changes: string, token: number): string;
};

export function hasGeneralStore() {
  return typeof __bsStorage.readGeneralSegment === "function";
}

export function hasGeneralIndex() {
  return typeof __bsStorage.readGeneralIndex === "function";
}

export function readGeneralSegment(segmentId: string | null): (OrdinaryConversation & { lastSegmentId?: string }) | undefined {
  const data = __bsStorage.readGeneralSegment?.(segmentId);
  if (data == null) return;
  if (!data.startsWith("{")) throw new Error(data);
  return JSON.parse(data);
}

export const generalSource: GeneralHistorySource = {
  async read(keys) {
    const result = __bsStorage.readGeneralIndex(JSON.stringify(keys));
    if (!result?.startsWith("{")) throw new Error("无法读取对话索引。");
    return JSON.parse(result);
  },
  scoreBlocks(request) {
    if (!__bsStorage.scoreGeneralBlocks) return;
    try {
      const blocks: unknown = JSON.parse(__bsStorage.scoreGeneralBlocks(JSON.stringify(request)));
      if (Array.isArray(blocks) && blocks.every(Number.isSafeInteger)) return blocks;
    } catch {
      return undefined;
    }
    return undefined;
  },
  async messages(query) {
    const result = __bsStorage.readGeneralMessages(JSON.stringify(query));
    if (!result?.startsWith("[")) throw new Error("无法读取对话原文。");
    const rows: (GeneralIndexChange & { videoKey?: string })[] = JSON.parse(result);
    for (const row of rows) {
      if (row.videoKey && row.message) row.message.segmentId = videoSegmentId(row.videoKey);
    }
    return rows;
  },
  async repair(sequences) {
    if (__bsStorage.repairGeneralIndex(JSON.stringify(sequences)) !== "true") throw new Error("无法修复对话索引。");
  }
};

export async function updateGeneralIndex(retry = true): Promise<boolean> {
  if (!hasGeneralIndex()) return true;
  const batch: { token: number; changes: GeneralIndexChange[] } = JSON.parse(__bsStorage.prepareGeneralIndex(GENERAL_INDEX_VERSION));
  if (!batch.changes.length) return true;
  const writes: Record<string, string | null> = {};
  try {
    await applyGeneralIndexChanges({
      read: generalSource.read,
      async write(changes) { Object.assign(writes, changes); }
    }, batch.changes);
  } catch (error) {
    if (!retry || !(error instanceof DamagedIndex)) throw error;
    await generalSource.repair([]);
    return updateGeneralIndex(false);
  }
  const result = __bsStorage.writeGeneralIndex(JSON.stringify(writes), batch.token);
  if (result === "stale") return false;
  if (result !== "true") throw new Error("无法写入对话索引。");
  return batch.changes.length < 100;
}

export function prepareGeneralTurn(task: Extract<ReaderTask, { kind: "chat" }>, now: number) {
  const user = task.messages.at(-1);
  if (!user || task.messages.some(item => item.role !== "user" || !item.id) || !hasGeneralStore()) {
    throw new Error("通用对话缺少有效问题，请重新发送。");
  }
  const explicit = task.activeSegmentId || user.segmentId?.trim();
  const previous = readGeneralSegment(explicit || null);
  const prior = previous?.messages ?? [];
  const index = task.replaceFromId ? prior.findIndex(item => item.role === "user" && item.id === task.replaceFromId) : prior.length;
  if (index < 0 || (task.replaceFromId && task.replaceFromId !== task.messages[0]?.id)) {
    throw new Error("原问题已变更，请重新打开对话。");
  }
  const prepared = prepareQuestions(prior.slice(0, index), task.messages, now, explicit);
  return { ...prepared, previous };
}

export function prepareGeneralMessages(messages: readonly ChatSessionMessage[], now: number, activeSegmentId?: string) {
  let first = messages.length - 1;
  while (first > 0 && messages[first - 1]?.role === "user" && !messages[first - 1]?.segmentId) first--;
  return prepareQuestions(restoreGeneralSegments(messages.slice(0, first)), messages.slice(first), now, activeSegmentId);
}

function prepareQuestions(
  prior: ChatSessionMessage[], input: readonly ChatSessionMessage[], now: number, activeSegmentId?: string
) {
  const user = input.at(-1);
  if (user?.role !== "user") throw new Error("通用对话缺少问题，请重新发送。");
  const current = findLatestSegmentId(prior);
  const explicit = activeSegmentId || user.segmentId?.trim();
  const decision = explicit ? { segmentId: explicit, boundary: undefined } : resolveGeneralSegmentDecision({
    currentSegmentMessages: extractSegmentMessages(prior, current),
    ...(current ? { activeSegmentId: current } : {}),
    userText: user.userInput ?? user.content,
    hasQuote: Boolean(user.quote),
    nowMs: now
  });
  const questions = stampSegmentOnMessages(input, decision.segmentId, now, decision.boundary);
  return { segmentId: decision.segmentId, messages: [...prior, ...questions], questions };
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
