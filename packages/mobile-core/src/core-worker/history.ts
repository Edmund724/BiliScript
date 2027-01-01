import type { ChatTranscriptMode } from "@biliscript/core/ai/chat-protocol";
import type { AiContext } from "@biliscript/core/ai/types";
import { buildAiContextRef } from "@biliscript/core/ai/conversation";
import { findConversationExcerpt, matchConversationMetadata } from "@biliscript/core/ai/conversation-search";
import { canCompactHistory, isSummaryAnchorValidForMessages, summaryForWrite } from "@biliscript/core/ai/compaction";
import {
  GENERAL_MAIN_STREAM_ID,
  isGeneralMainStreamId,
  type ChatConversationSummaryItem,
  type ChatSessionMessage,
  type ConversationSummaryAnchor,
  type OrdinaryConversation,
  toConversationSummaryItem
} from "@biliscript/core/ai/conversation-types";
import {
  appendGeneralTurnMessages, findLatestSegmentId, restoreGeneralSegments, stampSegmentOnMessages
} from "@biliscript/core/ai/general-stream";
import {
  generalHistory, generalSummaryChanges, generalSummaryPatch, hasGeneralStore, prepareGeneralMessages,
  prepareGeneralTurn, readGeneralSegment, updateGeneralIndex
} from "./general-history";
import { isConversationId, type ConversationId } from "@biliscript/core/shared/brand";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import { isRecord } from "@biliscript/core/shared/record";
import type { ReaderTask } from "./host-contracts";
import { finishTask, pendingChats, stageTask } from "./storage";

export const GENERAL_CHAT_CONTEXT_KEY = "general";
export { GENERAL_MAIN_STREAM_ID, isGeneralMainStreamId };

declare const __bsStorage: {
  readConversation(clip: string, id: ConversationId, summaryOnly: boolean): string | null;
  listConversations(clip: string | null, search: boolean): string;
  patchConversationSummary(clip: string, id: ConversationId, patch: string): string;
  saveConversation(clip: string, data: string, taskClip: string | null, summaries: string | null, requestId?: string): string;
  appendGeneralTurn(data: string, taskClip: string, replaceFromId: string | null, summaries: string | null, requestId: string): string;
  deleteConversation(clip: string, id: ConversationId): string;
};

function validateId(id: ConversationId) {
  if (!isConversationId(id)) throw new Error("请选择有效的对话。");
}

function rows<T>(json: string): T[] {
  if (!json.startsWith("[")) throw new Error(json);
  return JSON.parse(json);
}

function savedConversation(clipKey: string, id: ConversationId, summaryOnly = false): OrdinaryConversation | undefined {
  validateId(id);
  const data = __bsStorage.readConversation(clipKey, id, summaryOnly);
  if (data == null) return;
  if (!data.startsWith("{")) throw new Error(data);
  return JSON.parse(data);
}

function isMainStream(clipKey: string, id: ConversationId) {
  return clipKey === GENERAL_CHAT_CONTEXT_KEY && isGeneralMainStreamId(id);
}

export function historyForMessages(
  messages: ChatSessionMessage[], segmentId: string | undefined, anchor: ConversationSummaryAnchor | undefined
) {
  return segmentId ? generalHistory(messages, segmentId, anchor) : { history: messages, summaryAnchor: anchor };
}

export function compactionHistory(clipKey: string, id: ConversationId, requested?: string) {
  const main = isMainStream(clipKey, id);
  const row = main && hasGeneralStore() ? readGeneralSegment(requested || null) : savedConversation(clipKey, id);
  if (!row) return;
  const messages = main ? restoreGeneralSegments(row.messages) : row.messages;
  const segmentId = main ? requested || findLatestSegmentId(messages) : undefined;
  if (main && !segmentId) return;
  return { ...historyForMessages(messages, segmentId, row.summaryAnchor), segmentId };
}

export function latestSummary(
  clipKey: string, id: ConversationId, messages: ChatSessionMessage[], segmentId: string | undefined
) {
  return segmentId ? generalHistory(messages, segmentId).summaryAnchor : savedConversation(clipKey, id, true)?.summaryAnchor;
}

export function createHistory() {
  interface Generation {
    requestId: string;
    conversation?: OrdinaryConversation;
    segmentId?: string;
    replaceFromId?: string;
  }

  async function loadConversation(clipKey: string, id: ConversationId) {
    const jobs = pendingChats<Generation>(clipKey);
    let row: OrdinaryConversation | undefined;
    for (const job of jobs) {
      const inflight = job.conversation;
      if (inflight?.id !== id) continue;
      if (!job.segmentId) return inflight;
      const previous = row ?? savedConversation(clipKey, id);
      const messages = appendGeneralTurnMessages(previous?.messages ?? [], inflight.messages,
        job.replaceFromId ? { replaceMessageId: job.replaceFromId } : {});
      row = { ...inflight, messages };
    }
    return row ?? savedConversation(clipKey, id) ?? null;
  }

  async function conversationSummaries(clipKey: string | null, keyword: string) {
    const query = keyword.trim();
    const summaries: (ChatConversationSummaryItem & { excerpt?: string })[] = [];
    for (const record of rows<unknown>(__bsStorage.listConversations(clipKey, !!query))) {
      if (!isRecord(record)) continue;
      const summary = toConversationSummaryItem(record);
      if (summary?.kind !== "chat" || (clipKey !== null && summary.contextKey !== clipKey)) continue;
      const excerpt = query ? findConversationExcerpt(record.messages, query) : null;
      if (query && !excerpt && !matchConversationMetadata(summary, query)) continue;
      summaries.push(excerpt ? { ...summary, excerpt } : summary);
    }
    return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  function listConversations(clipKey: string, keyword = "") {
    return conversationSummaries(clipKey, keyword);
  }

  function listAllConversations(keyword = "") {
    return conversationSummaries(null, keyword);
  }

  async function latestGeneralSegment() {
    if (hasGeneralStore()) return readGeneralSegment("")?.lastSegmentId;
    const row = savedConversation(GENERAL_CHAT_CONTEXT_KEY, GENERAL_MAIN_STREAM_ID);
    return row && findLatestSegmentId(restoreGeneralSegments(row.messages));
  }

  async function canCompactConversation(clipKey: string, id: ConversationId, activeSegmentId?: string) {
    const scope = compactionHistory(clipKey, id, activeSegmentId);
    return !!scope && canCompactHistory(scope.history, scope.summaryAnchor);
  }

  async function patchSummaryAnchor(
    clipKey: string, id: ConversationId, anchor: ConversationSummaryAnchor, segmentId?: string
  ) {
    if (isMainStream(clipKey, id)) {
      if (!segmentId) return false;
      const row = hasGeneralStore() ? readGeneralSegment(segmentId) : savedConversation(clipKey, id);
      if (!row) return false;
      const patch = generalSummaryPatch(row, segmentId, anchor);
      return !!patch && rows<boolean>(__bsStorage.patchConversationSummary(clipKey, id, JSON.stringify(patch)))[0];
    }
    function target(row: OrdinaryConversation | undefined) {
      if (row?.id !== id || !isSummaryAnchorValidForMessages(row.messages, anchor)) return;
      if (isSummaryAnchorValidForMessages(row.messages, row.summaryAnchor) &&
          row.summaryAnchor.coveredMessageCount >= anchor.coveredMessageCount) return;
      return { updatedAt: row.updatedAt, count: row.messages.length, summaryAnchor: row.summaryAnchor };
    }
    const saved = target(savedConversation(clipKey, id));
    const job = pendingChats<Generation>(clipKey).find(item => item.conversation?.id === id);
    const active = target(job?.conversation);
    if (!saved && !active) return false;
    const patch = JSON.stringify({ anchor, saved, active, requestId: job?.requestId });
    return rows<boolean>(__bsStorage.patchConversationSummary(clipKey, id, patch))[0];
  }

  async function saveConversation(
    clipKey: string, value: OrdinaryConversation, taskClip: string | null = null, requestId?: string
  ) {
    if (value.kind !== "chat" || value.contextKey !== clipKey || !Array.isArray(value.messages)) {
      throw new Error("对话与当前视频不匹配，请重新打开视频。");
    }
    const danmakuDigest = compactDanmakuDigest(value.danmakuDigest);
    const { danmakuDigest: _dropped, summaryAnchor, ...base } = value;
    const main = isMainStream(clipKey, value.id);
    const previous = savedConversation(clipKey, value.id, !main);
    const messages = main ? restoreGeneralSegments(value.messages) : value.messages;
    const changes = main ? generalSummaryChanges(messages, previous, summaryAnchor) : null;
    const validAnchor = main ? undefined : summaryForWrite(messages, summaryAnchor, previous);
    const data = JSON.stringify({
      ...base, messages,
      ...(validAnchor ? { summaryAnchor: validAnchor } : {}),
      ...(danmakuDigest ? { danmakuDigest } : {})
    });
    return rows<string>(__bsStorage.saveConversation(clipKey, data, taskClip, changes ? JSON.stringify(changes) : null, requestId));
  }

  async function deleteConversation(clipKey: string, id: ConversationId) {
    validateId(id);
    rows(__bsStorage.deleteConversation(clipKey, id));
  }

  async function begin(task: Extract<ReaderTask, { kind: "chat" }>, clip: AiContext) {
    return (await beginGeneration(task, clip)).transcriptMode;
  }

  async function beginGeneration(task: Extract<ReaderTask, { kind: "chat" }>, clip: AiContext) {
    const { clipKey, conversationId: id, requestId } = task;
    const isGeneral = clipKey === GENERAL_CHAT_CONTEXT_KEY || clip.isVideoContext === false;
    const effectiveClipKey = isGeneral ? GENERAL_CHAT_CONTEXT_KEY : clipKey;
    const now = Date.now();
    const main = isMainStream(effectiveClipKey, id);
    const turn = main && task.incremental ? prepareGeneralTurn(task, now) : undefined;
    const conflict = pendingChats<Generation>(clipKey).some(job =>
      job.requestId === requestId || (job.conversation?.id === id &&
        (!turn || !job.segmentId || job.segmentId === turn.segmentId)));
    if (conflict) throw new Error("当前任务正在生成，请先停止。");
    const previous = turn ? turn.previous : savedConversation(effectiveClipKey, id);
    const general = turn ?? (main ? prepareGeneralMessages(task.messages, now) : undefined);
    const messages = turn?.questions ?? general?.messages ?? task.messages;
    const previousDanmaku = isGeneral ? null : compactDanmakuDigest(previous?.danmakuDigest);
    const firstUser = messages.find(item => item.role === "user");
    const rawTitle = (firstUser && "userInput" in firstUser && typeof firstUser.userInput === "string" && firstUser.userInput.trim())
      || firstUser?.content?.trim()
      || messages[0]?.content?.trim()
      || "新对话";
    const shared = {
      kind: task.kind,
      id,
      contextKey: effectiveClipKey,
      messages,
      title: main ? "通用对话" : (previous?.title || rawTitle.slice(0, 48)),
      createdAt: previous?.createdAt ?? now,
      updatedAt: now
    };
    const conversation: OrdinaryConversation = isGeneral
      ? {
          ...shared,
          isVideoContext: false,
          contextRef: null,
          contextTitle: "",
          contextUrl: "",
          ...(previous?.transcriptMode ? { transcriptMode: previous.transcriptMode } : {}),
          ...(previous?.summaryAnchor ? { summaryAnchor: previous.summaryAnchor } : {})
        }
      : {
          ...previous,
          ...shared,
          isVideoContext: true,
          contextRef: buildAiContextRef(clip),
          contextTitle: clip.title ?? "",
          contextUrl: clip.url ?? "",
          ...(previousDanmaku ? { danmakuDigest: previousDanmaku } : {})
        };
    stageTask(task.kind, clipKey, { requestId, conversation, segmentId: turn?.segmentId, replaceFromId: task.replaceFromId }, requestId);
    return { transcriptMode: conversation.transcriptMode, activeSegmentId: general?.segmentId };
  }

  async function finish(
    clipKey: string,
    kind: "chat",
    result: ChatSessionMessage | ChatSessionMessage[] | null,
    transcriptMode?: ChatTranscriptMode,
    danmakuDigest?: unknown,
    requestOrPruned?: string | ((ids: string[]) => void)
  ) {
    const jobs = pendingChats<Generation>(clipKey);
    const onPruned = typeof requestOrPruned === "function" ? requestOrPruned : undefined;
    if (typeof requestOrPruned !== "string" && jobs.length > 1) throw new Error("存在多个生成任务，请指定请求。");
    const job = typeof requestOrPruned === "string" ? jobs.find(row => row.requestId === requestOrPruned) : jobs[0];
    if (!job && result === null) return false;
    if (!job) throw new Error("生成任务已失效，请重试。");
    try {
      if (!job.conversation) return null;
      if (!result) return false;
      const appendedMessages = Array.isArray(result)
        ? result.filter((item): item is ChatSessionMessage => Boolean(item && typeof item === "object" && "role" in item))
        : ("role" in result ? [result] : null);
      if (appendedMessages && appendedMessages.length > 0) {
        const conversation = job.conversation;
        const turnDanmaku = conversation.isVideoContext ? compactDanmakuDigest(danmakuDigest) : null;
        const nextDanmaku = conversation.isVideoContext
          ? (turnDanmaku ?? compactDanmakuDigest(conversation.danmakuDigest))
          : null;
        const main = isMainStream(conversation.contextKey, conversation.id);
        const segmentId = main ? findLatestSegmentId(conversation.messages) : undefined;
        const appended = segmentId ? stampSegmentOnMessages(appendedMessages, segmentId, Date.now()) : appendedMessages;
        const messages = [...conversation.messages, ...appended];
        const next = {
          ...conversation,
          ...(transcriptMode ? { transcriptMode } : {}),
          ...(nextDanmaku ? { danmakuDigest: nextDanmaku } : {}),
          messages,
          updatedAt: Date.now()
        };
        if (segmentId && job.segmentId) {
          const previous = readGeneralSegment(segmentId);
          const merged = appendGeneralTurnMessages(previous?.messages ?? [], messages,
            job.replaceFromId ? { replaceMessageId: job.replaceFromId } : {});
          const summaries = job.replaceFromId ? JSON.stringify(generalSummaryChanges(merged, previous)) : null;
          const removed = rows<string>(__bsStorage.appendGeneralTurn(
            JSON.stringify(next), clipKey, job.replaceFromId ?? null, summaries, job.requestId
          ));
          onPruned?.(removed);
          const { history, summaryAnchor } = generalHistory(merged, segmentId);
          return canCompactHistory(history, summaryAnchor);
        }
        const removed = await saveConversation(conversation.contextKey, next, clipKey, job.requestId);
        onPruned?.(removed);
        const { history, summaryAnchor } = historyForMessages(messages, segmentId, conversation.summaryAnchor);
        return canCompactHistory(history, summaryAnchor);
      }
      return false;
    } finally {
      finishTask(kind, clipKey, job.requestId);
    }
  }

  return {
    begin, beginGeneration, finish, prepareGeneralMessages, canCompactConversation, patchSummaryAnchor, latestGeneralSegment,
    backfillGeneralIndex: updateGeneralIndex,
    listConversations, listAllConversations, loadConversation, saveConversation, deleteConversation
  };
}
