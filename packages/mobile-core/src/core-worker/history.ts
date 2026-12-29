import type { ChatTranscriptMode } from "@biliscript/core/ai/chat-protocol";
import type { AiContext } from "@biliscript/core/ai/types";
import { buildAiContextRef } from "@biliscript/core/ai/conversation";
import { findConversationExcerpt, matchConversationMetadata } from "@biliscript/core/ai/conversation-search";
import { canCompactHistory, isSummaryAnchorValidForMessages, summaryForWrite } from "@biliscript/core/ai/compaction";
import {
  type ChatConversationSummaryItem,
  type ChatSessionMessage,
  type ConversationSummaryAnchor,
  type OrdinaryConversation,
  toConversationSummaryItem
} from "@biliscript/core/ai/conversation-types";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { isConversationId, type ConversationId } from "@biliscript/core/shared/brand";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import { isRecord } from "@biliscript/core/shared/record";
import type { ReaderTask } from "./host-contracts";
import { finishTask, pendingTask, persistConversation, stageTask } from "./storage";

export const GENERAL_CHAT_CONTEXT_KEY = "general";
const conversationFamily = "androidConversation:";
export const conversationPrefix = (clipKey: string) => `${conversationFamily}${clipKey}:`;

export function createHistory(storage: StoragePort) {
  type Generation = { conversation?: OrdinaryConversation };

  function conversationKey(clipKey: string, id: ConversationId) {
    if (!isConversationId(id)) throw new Error("请选择有效的对话。");
    return conversationPrefix(clipKey) + id;
  }

  async function loadConversation(clipKey: string, id: ConversationId) {
    const inflight = pendingTask<Generation>("chat", clipKey)?.conversation;
    if (inflight?.id === id) return inflight;
    const value = await storage.get("user-asset", conversationKey(clipKey, id));
    return (value as OrdinaryConversation | undefined) ?? null;
  }

  async function conversationSummaries(clipKey: string | null, keyword: string) {
    const keys = await storage.listKeys("user-asset", clipKey === null ? conversationFamily : conversationPrefix(clipKey));
    const query = keyword.trim();
    const summaries: (ChatConversationSummaryItem & { excerpt?: string })[] = [];
    for (const key of keys) {
      const record = await storage.get("user-asset", key);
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
    const key = conversationKey(clipKey, id);
    const current = pendingTask<Generation>("chat", clipKey)?.conversation;
    if (current?.id === id && isSummaryAnchorValidForMessages(current.messages, anchor) &&
        (!isSummaryAnchorValidForMessages(current.messages, current.summaryAnchor) ||
          current.summaryAnchor.coveredMessageCount < anchor.coveredMessageCount)) {
      current.summaryAnchor = anchor;
      stageTask("chat", clipKey, { conversation: current });
    }
    const row = await storage.get("user-asset", key) as OrdinaryConversation | undefined;
    if (!row || !isSummaryAnchorValidForMessages(row.messages, anchor)) return false;
    if (isSummaryAnchorValidForMessages(row.messages, row.summaryAnchor) &&
        row.summaryAnchor.coveredMessageCount >= anchor.coveredMessageCount) return false;
    await storage.set("user-asset", key, { ...row, summaryAnchor: anchor });
    return true;
  }

  async function saveConversation(clipKey: string, value: OrdinaryConversation) {
    if (value.kind !== "chat" || value.contextKey !== clipKey || !Array.isArray(value.messages)) {
      throw new Error("对话与当前视频不匹配，请重新打开视频。");
    }
    const danmakuDigest = compactDanmakuDigest(value.danmakuDigest);
    const { danmakuDigest: _dropped, summaryAnchor, ...base } = value;
    const key = conversationKey(clipKey, value.id);
    const previous = await storage.get("user-asset", key) as OrdinaryConversation | undefined;
    const validAnchor = summaryForWrite(value.messages, summaryAnchor, previous);
    return persistConversation(key, {
      ...base,
      ...(validAnchor ? { summaryAnchor: validAnchor } : {}),
      ...(danmakuDigest ? { danmakuDigest } : {})
    });
  }

  async function deleteConversation(clipKey: string, id: ConversationId) {
    await storage.remove("user-asset", conversationKey(clipKey, id));
    if (pendingTask<Generation>("chat", clipKey)?.conversation?.id === id) stageTask("chat", clipKey, {});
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
      title: previous?.title || rawTitle.slice(0, 48),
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
    onPruned?: (keys: string[]) => void
  ) {
    const job = pendingTask<Generation>(kind, clipKey);
    if (!job && result === null) return false;
    if (!job) throw new Error("生成任务已失效，请重试。");
    try {
      if (!result) return false;
      const appendedMessages = Array.isArray(result)
        ? result.filter((item): item is ChatSessionMessage => Boolean(item && typeof item === "object" && "role" in item))
        : ("role" in result ? [result] : null);
      if (job.conversation && appendedMessages && appendedMessages.length > 0) {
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
        });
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
