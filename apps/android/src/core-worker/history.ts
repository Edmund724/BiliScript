import type { ChatTranscriptMode } from "@biliscript/core/ai/chat-protocol";
import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import type { AiContext } from "@biliscript/core/ai/types";
import { buildAiContextRef } from "@biliscript/core/ai/conversation";
import {
  type ChatSessionMessage,
  type OrdinaryConversation,
  toConversationSummaryItem
} from "@biliscript/core/ai/conversation-types";
import { isConversationId, type ConversationId } from "@biliscript/core/shared/brand";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import type { ReaderTask } from "@biliscript/reader/host/contracts";
import type { ActiveClipEvictionLease, StoragePort } from "@biliscript/core/ports/storage";
import { decodeBiliEpisodeStorageKey } from "@biliscript/core/shared/site";
import { clearTurnDanmakuDigest, consumeTurnDanmakuDigest } from "./ai";

const historyFamily = "androidHistory:";
export const overviewFamily = "androidOverview:";
export const draftKey = (clipKey: string) => `androidDraft:${clipKey}`;
const conversationFamily = "androidConversation:";
export const conversationPrefix = (clipKey: string) => `${conversationFamily}${clipKey}:`;

interface HistoryClip {
  input: string;
  title: string;
  author: string;
}

export function createHistory(storage: StoragePort) {
  const pending = new Map<string, { lease: ActiveClipEvictionLease; conversation: OrdinaryConversation | undefined }>();

  function conversationKey(clipKey: string, id: ConversationId) {
    if (!isConversationId(id)) throw new Error("请选择有效的对话。");
    return conversationPrefix(clipKey) + id;
  }

  async function loadConversation(clipKey: string, id: ConversationId) {
    const inflight = pending.get(clipKey)?.conversation;
    if (inflight?.id === id) return inflight;
    const value = await storage.get("user-asset", conversationKey(clipKey, id));
    return (value as OrdinaryConversation | undefined) ?? null;
  }

  async function listConversations(clipKey: string) {
    const keys = await storage.listKeys("user-asset", conversationPrefix(clipKey));
    const summaries = [];
    for (const key of keys) {
      const summary = toConversationSummaryItem(await storage.get("user-asset", key));
      if (summary?.kind === "chat") summaries.push(summary);
    }
    return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async function saveConversation(clipKey: string, value: OrdinaryConversation) {
    if (value.kind !== "chat" || value.contextKey !== clipKey || !Array.isArray(value.messages)) {
      throw new Error("对话与当前视频不匹配，请重新打开视频。");
    }
    const danmakuDigest = compactDanmakuDigest(value.danmakuDigest);
    const { danmakuDigest: _dropped, ...base } = value;
    await storage.set("user-asset", conversationKey(clipKey, value.id), {
      ...base,
      ...(danmakuDigest ? { danmakuDigest } : {})
    });
  }

  async function deleteConversation(clipKey: string, id: ConversationId) {
    await storage.remove("user-asset", conversationKey(clipKey, id));
  }

  async function saveNoteDraft(clipKey: string, markdown: string) {
    await storage.set("user-asset", draftKey(clipKey), markdown);
  }

  async function begin(task: Extract<ReaderTask, { kind: "chat" | "overview" }>, clip: AiContext) {
    const { clipKey } = task;
    const key = task.kind === "chat" ? clipKey : overviewFamily + clipKey;
    if (pending.has(key)) throw new Error("当前任务正在生成，请先停止。");
    let conversation: OrdinaryConversation | undefined;
    if (task.kind === "chat") {
      await clearTurnDanmakuDigest(storage, clipKey).catch(() => {});
      const { conversationId: id, messages } = task;
      const previous = await loadConversation(clipKey, id);
      const now = Date.now();
      const previousDanmaku = compactDanmakuDigest(previous?.danmakuDigest);
      conversation = {
        ...previous, kind: "chat", id, contextKey: clipKey, isVideoContext: true, messages,
        contextRef: buildAiContextRef(clip), contextTitle: clip.title ?? "", contextUrl: clip.url ?? "",
        title: previous?.title || messages[0]?.content.slice(0, 48) || "新对话",
        createdAt: previous?.createdAt ?? now, updatedAt: now,
        ...(previousDanmaku ? { danmakuDigest: previousDanmaku } : {})
      };
    }
    pending.set(key, { lease: storage.acquireActiveClipLock(clipKey), conversation });
    return conversation?.transcriptMode;
  }

  async function finish(
    clipKey: string,
    kind: "overview" | "chat",
    result: OverviewAnalysis | ChatSessionMessage | null,
    transcriptMode?: ChatTranscriptMode
  ) {
    const key = kind === "chat" ? clipKey : overviewFamily + clipKey;
    const job = pending.get(key);
    if (!job) throw new Error("生成任务已失效，请重试。");
    pending.delete(key);
    try {
      if (!result) return;
      if (job.conversation && "role" in result) {
        const conversation = job.conversation;
        const turnDanmaku = await consumeTurnDanmakuDigest(storage, clipKey).catch(() => null);
        const nextDanmaku = turnDanmaku ?? compactDanmakuDigest(conversation.danmakuDigest);
        await saveConversation(clipKey, {
          ...conversation,
          ...(transcriptMode ? { transcriptMode } : {}),
          ...(nextDanmaku ? { danmakuDigest: nextDanmaku } : {}),
          messages: [...conversation.messages, result],
          updatedAt: Date.now()
        });
      } else if (kind === "overview") {
        await storage.writeCacheEntry(key, result, { family: overviewFamily, clipKey });
      }
    } finally {
      if (kind === "chat") {
        await clearTurnDanmakuDigest(storage, clipKey).catch(() => {});
      }
      job.lease.release();
    }
  }

  async function restore(clipKey: string) {
    const overview = await storage.get("cache", overviewFamily + clipKey) as OverviewAnalysis | undefined;
    const noteDraft = await storage.get("user-asset", draftKey(clipKey));
    return { overview: overview ?? null, noteDraft: typeof noteDraft === "string" ? noteDraft : "" };
  }

  async function record(clipKey: string, clip: AiContext) {
    const restored = await restore(clipKey);
    const title = clip.title || clip.bvid || "";
    const part = (clip.pageCount ?? 1) > 1 && !decodeBiliEpisodeStorageKey(clip.bvid)
      ? [`P${clip.pageIndex}`, clip.pageTitle].filter(Boolean).join(" ") : "";
    const entry: HistoryClip = {
      input: clip.url!,
      title: [title, part].filter(Boolean).join(" · "),
      author: clip.author ?? ""
    };
    await storage.writeCacheEntry(historyFamily + clipKey, entry, { family: historyFamily, clipKey });
    const conversationId = (await listConversations(clipKey))[0]?.id;
    return { ...restored, conversationId };
  }

  async function list(keyword: string) {
    const entries = await storage.listCacheEntries(historyFamily);
    const clips = await storage.getMany("cache", entries.map(entry => entry.key));
    const conversations = await storage.listKeys("user-asset", conversationFamily);
    const withChats = new Set(conversations.map(name => name.slice(conversationFamily.length).split(":")[0]));
    const query = keyword.trim().toLowerCase();
    const items = [];
    for (const { key, clipKey } of entries) {
      const clip = clips[key] as HistoryClip | undefined;
      if (!clip) continue;
      const { overview, noteDraft } = await restore(clipKey);
      const summary = overview?.summary ?? "";
      const match = [clip.title, clip.author, clip.input, summary, noteDraft]
        .some(text => text.toLowerCase().includes(query));
      if (!match) continue;
      items.push({
        ...clip, clipKey,
        excerpt: (noteDraft.trim() || summary).slice(0, 120),
        hasDraft: Boolean(noteDraft.trim()),
        hasOverview: Boolean(overview),
        hasChat: withChats.has(clipKey)
      });
    }
    return items;
  }

  async function remove(clipKey: string) {
    const entries = (await storage.listCacheEntries()).filter(entry => entry.clipKey === clipKey);
    if (!entries.some(entry => entry.family === historyFamily)) return;
    await storage.remove("cache", entries.map(entry => entry.key));
  }

  return {
    record, list, remove, begin, finish, saveNoteDraft,
    listConversations, loadConversation, saveConversation, deleteConversation,
    async loadOverview(clipKey: string) {
      return await storage.get("cache", overviewFamily + clipKey) ?? null;
    }
  };
}
