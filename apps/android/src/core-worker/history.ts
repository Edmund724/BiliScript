import type { ChatTranscriptMode } from "@biliscript/core/ai/chat-protocol";
import type { OverviewAnalysis } from "@biliscript/core/ai/analysis-validate";
import type { AiContext } from "@biliscript/core/ai/types";
import { buildAiContextRef } from "@biliscript/core/ai/conversation";
import {
  type ChatConversationSummaryItem,
  type ChatSessionMessage,
  type OrdinaryConversation,
  toConversationSummaryItem
} from "@biliscript/core/ai/conversation-types";
import type { NoteHighlightItem } from "@biliscript/core/notes/template";
import type { ActiveClipEvictionLease, StoragePort } from "@biliscript/core/ports/storage";
import { normalizeChatHistoryMaxCount } from "@biliscript/core/settings/validators";
import { isConversationId, type ConversationId } from "@biliscript/core/shared/brand";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import { decodeBiliEpisodeStorageKey } from "@biliscript/core/shared/site";
import type { ReaderTask } from "./host-contracts";
import { ANDROID_CONFIG_STORAGE_KEY } from "./storage";

const historyFamily = "androidHistory:";
export const overviewFamily = "androidOverview:";
export const GENERAL_CHAT_CONTEXT_KEY = "general";
export const draftKey = (clipKey: string) => `androidDraft:${clipKey}`;
export const highlightsKey = (clipKey: string) => `androidHighlights:${clipKey}`;
const conversationFamily = "androidConversation:";
export const conversationPrefix = (clipKey: string) => `${conversationFamily}${clipKey}:`;

interface HistoryClip {
  input: string;
  title: string;
  author: string;
  coverUrl?: string;
}

function normalizeHighlights(raw: unknown): NoteHighlightItem[] {
  if (!Array.isArray(raw)) return [];
  const seenIds = new Set<string>();
  const out: NoteHighlightItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const text = typeof obj.text === "string" ? obj.text.trim() : "";
    if (!id || !text || seenIds.has(id)) continue;
    const source = obj.source === "overview" ? "overview" : "subtitle";
    const from = typeof obj.from === "number" && Number.isFinite(obj.from) ? obj.from : null;
    const createdAt = typeof obj.createdAt === "number" && Number.isFinite(obj.createdAt)
      ? Math.max(0, Math.floor(obj.createdAt))
      : Date.now();
    const subtitleIndex = typeof obj.subtitleIndex === "number" && Number.isInteger(obj.subtitleIndex) && obj.subtitleIndex >= 0
      ? obj.subtitleIndex
      : undefined;
    seenIds.add(id);
    out.push({
      id,
      text,
      from,
      source,
      createdAt,
      ...(subtitleIndex !== undefined ? { subtitleIndex } : {})
    });
  }
  return out;
}

async function readChatHistoryMaxCount(storage: StoragePort): Promise<number> {
  const stored = await storage.get("local", ANDROID_CONFIG_STORAGE_KEY);
  if (!stored || typeof stored !== "object" || !("settings" in stored)) return 0;
  const rawSettings = stored.settings;
  const rawMax = rawSettings && typeof rawSettings === "object" && "chatHistoryMaxCount" in rawSettings
    ? rawSettings.chatHistoryMaxCount
    : undefined;
  return normalizeChatHistoryMaxCount(rawMax);
}

export function createHistory(storage: StoragePort) {
  const pending = new Map<string, { lease: ActiveClipEvictionLease; conversation: OrdinaryConversation | undefined }>();

  function conversationKey(clipKey: string, id: ConversationId) {
    if (!isConversationId(id)) throw new Error("请选择有效的对话。");
    return conversationPrefix(clipKey) + id;
  }

  async function pruneConversations(keepKey: string) {
    const maxCount = await readChatHistoryMaxCount(storage);
    if (maxCount <= 0) return;
    const keys = await storage.listKeys("user-asset", conversationFamily);
    if (keys.length <= maxCount) return;
    const rows = await storage.getMany("user-asset", keys);
    const ranked = keys.map((key) => {
      const value = rows[key];
      const updatedAt = value && typeof value === "object" && "updatedAt" in value && typeof value.updatedAt === "number"
        ? value.updatedAt
        : 0;
      return { key, updatedAt };
    }).sort((a, b) => {
      if (a.key === keepKey && b.key !== keepKey) return -1;
      if (b.key === keepKey && a.key !== keepKey) return 1;
      return b.updatedAt - a.updatedAt;
    });
    const toRemove = ranked.slice(maxCount).map(item => item.key).filter(key => key !== keepKey);
    if (toRemove.length) await storage.remove("user-asset", toRemove);
  }

  async function loadConversation(clipKey: string, id: ConversationId) {
    const inflight = pending.get(clipKey)?.conversation;
    if (inflight?.id === id) return inflight;
    const value = await storage.get("user-asset", conversationKey(clipKey, id));
    return (value as OrdinaryConversation | undefined) ?? null;
  }

  async function listConversations(clipKey: string) {
    const keys = await storage.listKeys("user-asset", conversationPrefix(clipKey));
    const summaries: ChatConversationSummaryItem[] = [];
    for (const key of keys) {
      const summary = toConversationSummaryItem(await storage.get("user-asset", key));
      if (summary?.kind === "chat") summaries.push(summary);
    }
    return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async function listAllConversations(keyword = "") {
    const keys = await storage.listKeys("user-asset", conversationFamily);
    if (!keys.length) return [];
    const rows = await storage.getMany("user-asset", keys);
    const query = keyword.trim().toLowerCase();
    const summaries: ChatConversationSummaryItem[] = [];
    for (const key of keys) {
      const summary = toConversationSummaryItem(rows[key]);
      if (summary?.kind !== "chat") continue;
      if (query) {
        const matched = [summary.title, summary.contextTitle, summary.contextUrl].some(text =>
          text.toLowerCase().includes(query)
        );
        if (!matched) continue;
      }
      summaries.push(summary);
    }
    return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async function saveConversation(clipKey: string, value: OrdinaryConversation) {
    if (value.kind !== "chat" || value.contextKey !== clipKey || !Array.isArray(value.messages)) {
      throw new Error("对话与当前视频不匹配，请重新打开视频。");
    }
    const danmakuDigest = compactDanmakuDigest(value.danmakuDigest);
    const { danmakuDigest: _dropped, ...base } = value;
    const key = conversationKey(clipKey, value.id);
    await storage.set("user-asset", key, {
      ...base,
      ...(danmakuDigest ? { danmakuDigest } : {})
    });
    await pruneConversations(key);
  }

  async function deleteConversation(clipKey: string, id: ConversationId) {
    await storage.remove("user-asset", conversationKey(clipKey, id));
  }

  async function saveNoteDraft(clipKey: string, markdown: string) {
    await storage.set("user-asset", draftKey(clipKey), markdown);
  }

  async function saveHighlights(clipKey: string, highlights: NoteHighlightItem[]) {
    await storage.set("user-asset", highlightsKey(clipKey), normalizeHighlights(highlights));
  }

  async function begin(task: Extract<ReaderTask, { kind: "chat" | "overview" }>, clip: AiContext) {
    const { clipKey } = task;
    const key = task.kind === "chat" ? clipKey : overviewFamily + clipKey;
    if (pending.has(key)) throw new Error("当前任务正在生成，请先停止。");
    let conversation: OrdinaryConversation | undefined;
    if (task.kind === "chat") {
      const { conversationId: id, messages } = task;
      const isGeneral = clipKey === GENERAL_CHAT_CONTEXT_KEY || clip.isVideoContext === false;
      const effectiveClipKey = isGeneral ? GENERAL_CHAT_CONTEXT_KEY : clipKey;
      const previous = await loadConversation(effectiveClipKey, id);
      const now = Date.now();
      const previousDanmaku = isGeneral ? null : compactDanmakuDigest(previous?.danmakuDigest);
      const previousTranscriptMode = previous?.transcriptMode;
      const previousSummaryAnchor = previous?.summaryAnchor;
      const firstUser = messages.find(item => item.role === "user");
      const rawTitle = (firstUser && "userInput" in firstUser && typeof firstUser.userInput === "string" && firstUser.userInput.trim())
        || firstUser?.content?.trim()
        || messages[0]?.content?.trim()
        || "新对话";
      conversation = isGeneral
        ? {
            kind: "chat",
            id,
            contextKey: GENERAL_CHAT_CONTEXT_KEY,
            isVideoContext: false,
            messages,
            contextRef: null,
            contextTitle: "",
            contextUrl: "",
            title: previous?.title || rawTitle.slice(0, 48) || "新对话",
            createdAt: previous?.createdAt ?? now,
            updatedAt: now,
            ...(previousTranscriptMode ? { transcriptMode: previousTranscriptMode } : {}),
            ...(previousSummaryAnchor ? { summaryAnchor: previousSummaryAnchor } : {})
          }
        : {
            ...previous,
            kind: "chat",
            id,
            contextKey: clipKey,
            isVideoContext: true,
            messages,
            contextRef: buildAiContextRef(clip),
            contextTitle: clip.title ?? "",
            contextUrl: clip.url ?? "",
            title: previous?.title || rawTitle.slice(0, 48) || "新对话",
            createdAt: previous?.createdAt ?? now,
            updatedAt: now,
            ...(previousDanmaku ? { danmakuDigest: previousDanmaku } : {})
          };
    }
    pending.set(key, { lease: storage.acquireActiveClipLock(clipKey), conversation });
    return conversation?.transcriptMode;
  }

  async function finish(
    clipKey: string,
    kind: "overview" | "chat",
    result: OverviewAnalysis | ChatSessionMessage | ChatSessionMessage[] | null,
    transcriptMode?: ChatTranscriptMode,
    danmakuDigest?: unknown
  ) {
    const key = kind === "chat" ? clipKey : overviewFamily + clipKey;
    const job = pending.get(key);
    if (!job) throw new Error("生成任务已失效，请重试。");
    pending.delete(key);
    try {
      if (!result) return;
      const appendedMessages = Array.isArray(result)
        ? result.filter((item): item is ChatSessionMessage => Boolean(item && typeof item === "object" && "role" in item))
        : ("role" in result ? [result] : null);
      if (job.conversation && appendedMessages && appendedMessages.length > 0) {
        const conversation = job.conversation;
        const turnDanmaku = conversation.isVideoContext ? compactDanmakuDigest(danmakuDigest) : null;
        const nextDanmaku = conversation.isVideoContext
          ? (turnDanmaku ?? compactDanmakuDigest(conversation.danmakuDigest))
          : null;
        await saveConversation(conversation.contextKey, {
          ...conversation,
          ...(transcriptMode ? { transcriptMode } : {}),
          ...(nextDanmaku ? { danmakuDigest: nextDanmaku } : {}),
          messages: [...conversation.messages, ...appendedMessages],
          updatedAt: Date.now()
        });
      } else if (kind === "overview" && !Array.isArray(result) && !("role" in result)) {
        await storage.writeCacheEntry(key, result, { family: overviewFamily, clipKey });
      }
    } finally {
      job.lease.release();
    }
  }

  async function restore(clipKey: string) {
    const overview = await storage.get("cache", overviewFamily + clipKey) as OverviewAnalysis | undefined;
    const noteDraft = await storage.get("user-asset", draftKey(clipKey));
    const highlights = normalizeHighlights(await storage.get("user-asset", highlightsKey(clipKey)));
    return { overview: overview ?? null, noteDraft: typeof noteDraft === "string" ? noteDraft : "", highlights };
  }

  async function record(clipKey: string, clip: AiContext) {
    const restored = await restore(clipKey);
    const title = clip.title || clip.bvid || "";
    const part = (clip.pageCount ?? 1) > 1 && !decodeBiliEpisodeStorageKey(clip.bvid)
      ? [`P${clip.pageIndex}`, clip.pageTitle].filter(Boolean).join(" ") : "";
    const entry: HistoryClip = {
      input: clip.url!,
      title: [title, part].filter(Boolean).join(" · "),
      author: clip.author ?? "",
      ...(clip.coverUrl ? { coverUrl: clip.coverUrl } : {})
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
    record, list, remove, begin, finish, saveNoteDraft, saveHighlights,
    listConversations, listAllConversations, loadConversation, saveConversation, deleteConversation,
    async loadOverview(clipKey: string) {
      return await storage.get("cache", overviewFamily + clipKey) ?? null;
    }
  };
}
