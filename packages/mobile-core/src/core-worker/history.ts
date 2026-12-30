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
import { isConversationId, type ConversationId } from "@biliscript/core/shared/brand";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import { isRecord } from "@biliscript/core/shared/record";
import type { ReaderTask } from "./host-contracts";
import { finishTask, pendingTask, stageTask } from "./storage";

export const GENERAL_CHAT_CONTEXT_KEY = "general";
export { GENERAL_MAIN_STREAM_ID, isGeneralMainStreamId };

declare const __bsStorage: {
  readConversation(clip: string, id: ConversationId, summaryOnly: boolean): string | null;
  listConversations(clip: string | null, search: boolean): string;
  patchConversationSummary(clip: string, id: ConversationId, patch: string): string;
  saveConversation(clip: string, data: string, taskClip: string | null): string;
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

export function createHistory() {
  type Generation = { conversation?: OrdinaryConversation };

  async function loadConversation(clipKey: string, id: ConversationId) {
    const inflight = pendingTask<Generation>("chat", clipKey)?.conversation;
    if (inflight?.id === id) return inflight;
    return savedConversation(clipKey, id) ?? null;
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

  async function canCompactConversation(clipKey: string, id: ConversationId) {
    const row = await loadConversation(clipKey, id);
    return !!row && canCompactHistory(row.messages, row.summaryAnchor);
  }

  async function patchSummaryAnchor(clipKey: string, id: ConversationId, anchor: ConversationSummaryAnchor) {
    function target(row: OrdinaryConversation | undefined) {
      if (row?.id !== id || !isSummaryAnchorValidForMessages(row.messages, anchor)) return;
      if (isSummaryAnchorValidForMessages(row.messages, row.summaryAnchor) &&
          row.summaryAnchor.coveredMessageCount >= anchor.coveredMessageCount) return;
      return { updatedAt: row.updatedAt, count: row.messages.length, summaryAnchor: row.summaryAnchor };
    }
    const saved = target(savedConversation(clipKey, id));
    const active = target(pendingTask<Generation>("chat", clipKey)?.conversation);
    if (!saved && !active) return false;
    const patch = JSON.stringify({ anchor, saved, active });
    return rows<boolean>(__bsStorage.patchConversationSummary(clipKey, id, patch))[0];
  }

  async function saveConversation(clipKey: string, value: OrdinaryConversation, taskClip: string | null = null) {
    if (value.kind !== "chat" || value.contextKey !== clipKey || !Array.isArray(value.messages)) {
      throw new Error("对话与当前视频不匹配，请重新打开视频。");
    }
    const danmakuDigest = compactDanmakuDigest(value.danmakuDigest);
    const { danmakuDigest: _dropped, summaryAnchor, ...base } = value;
    const previous = savedConversation(clipKey, value.id, true);
    const validAnchor = summaryForWrite(value.messages, summaryAnchor, previous);
    const data = JSON.stringify({
      ...base,
      ...(validAnchor ? { summaryAnchor: validAnchor } : {}),
      ...(danmakuDigest ? { danmakuDigest } : {})
    });
    return rows<string>(__bsStorage.saveConversation(clipKey, data, taskClip));
  }

  async function deleteConversation(clipKey: string, id: ConversationId) {
    validateId(id);
    rows(__bsStorage.deleteConversation(clipKey, id));
  }

  async function begin(task: Extract<ReaderTask, { kind: "chat" }>, clip: AiContext) {
    const { clipKey } = task;
    if (pendingTask(task.kind, clipKey)) throw new Error("当前任务正在生成，请先停止。");
    const { conversationId: id, messages } = task;
    const isGeneral = clipKey === GENERAL_CHAT_CONTEXT_KEY || clip.isVideoContext === false;
    const effectiveClipKey = isGeneral ? GENERAL_CHAT_CONTEXT_KEY : clipKey;
    const previous = await loadConversation(effectiveClipKey, id);
    const now = Date.now();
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
      title: isGeneralMainStreamId(id) ? "通用对话" : (previous?.title || rawTitle.slice(0, 48)),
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
    stageTask(task.kind, clipKey, { conversation });
    return conversation.transcriptMode;
  }

  async function finish(
    clipKey: string,
    kind: "chat",
    result: ChatSessionMessage | ChatSessionMessage[] | null,
    transcriptMode?: ChatTranscriptMode,
    danmakuDigest?: unknown,
    onPruned?: (ids: string[]) => void
  ) {
    const job = pendingTask<Generation>(kind, clipKey);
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
        const messages = [...conversation.messages, ...appendedMessages];
        const removed = await saveConversation(conversation.contextKey, {
          ...conversation,
          ...(transcriptMode ? { transcriptMode } : {}),
          ...(nextDanmaku ? { danmakuDigest: nextDanmaku } : {}),
          messages,
          updatedAt: Date.now()
        }, clipKey);
        onPruned?.(removed);
        return canCompactHistory(messages, conversation.summaryAnchor);
      }
      return false;
    } finally {
      finishTask(kind, clipKey);
    }
  }

  return {
    begin, finish, canCompactConversation, patchSummaryAnchor,
    listConversations, listAllConversations, loadConversation, saveConversation, deleteConversation
  };
}
