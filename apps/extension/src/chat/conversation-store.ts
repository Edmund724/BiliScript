import {
  buildAiContextRef,
  buildContextPlaceholder,
  buildConversationTitle,
  generateConversationId,
  normalizeConversations,
  normalizeImageParts,
  retainLatestImage,
  resolveConversationStorageKey,
  normalizeConversationTitle,
  doesConversationMatchCurrentContext
} from "@biliscript/core/ai/conversation";
import { extractPageIndexFromUrl } from "../bilibili/video-id-shared.js";
import { BACKGROUND_BATCH_ORIGIN } from "../shared/messaging-protocol.js";
import {
  YOUTUBE_CACHE_EVICTED,
  YOUTUBE_CACHE_EVICTED_MESSAGE,
  isYoutubeCacheEvictedError
} from "../ai/context-resolver.js";
import { isLiveTextToolHistoryEntry } from "@biliscript/core/settings/live-text-tool-history";
import { parseConversationId, type ConversationId } from "@biliscript/core/shared/brand";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { supportsLiveCompanion } from "../shared/runtime-capabilities.js";
import { detectSiteFromUrl, normalizeSiteId, type SiteId } from "@biliscript/reader/shared/site";
import { isStorageArea, type StorageArea } from "@biliscript/core/shared/storage-area";
import { parseVideoRef } from "@biliscript/core/shared/video-ref";
import { normalizeTextAttachmentParts } from "@biliscript/core/shared/text-attachments";
import {
  CONVERSATIONS_SYNC_SIGNAL_KEY,
  HISTORY_STORAGE_KEY,
  clearConversationHistory,
  deleteConversationEntry,
  getTabClientId,
  listConversationSummaries,
  patchSavedConversationSummaries,
  readConversationById,
  resolveChatHistoryMaxCount,
  saveConversationEntry,
  type SaveConversationEntryOptions,
  type ConversationSyncSignal
} from "./conversation-storage.js";
import { isSummaryAnchorValidForMessages } from "@biliscript/core/ai/compaction";
import type { AiContext, DanmakuDigest } from "@biliscript/core/ai/types";
import { compactDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import { confirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import {
  applyContextToMain,
  applyConversationIdentity,
  applyLiveContextToMain,
  chatSessionState,
  detachConversationIdentity,
  pinCurrentContextKey,
  setSavedConversations,
  type CurrentConversationMeta
} from "@biliscript/reader/chat/chat-state";
import {
  isLiveTextToolSummary,
  normalizeChatMessageQuote,
  normalizeSlashSkillMeta,
  toConversationSummaryItem,
  type ChatSessionAssistantMessage,
  type ChatSessionMessage,
  type ChatSessionMessageMeta,
  type ChatSessionSavedConversation,
  type ChatSessionToolMessage,
  type ChatSessionUserMessage,
  type ConversationSummaryAnchor,
  type ConversationSummaryItem,
  type OrdinaryConversation
} from "@biliscript/reader/chat/conversation-types";
import type { ChatTranscriptMode } from "./protocol.js";

export type Conversation = ChatSessionSavedConversation;

const evictedYoutubeContextKeys = new Set<string>();

export function markPinnedYoutubeCacheEvicted(contextKey: unknown): void {
  const cleanKey = String(contextKey || "").trim();
  if (cleanKey) {
    evictedYoutubeContextKeys.add(cleanKey);
  }
}

export function clearPinnedYoutubeCacheEvicted(contextKey?: unknown): void {
  if (contextKey === undefined) {
    evictedYoutubeContextKeys.clear();
    return;
  }
  const cleanKey = String(contextKey || "").trim();
  if (cleanKey) {
    evictedYoutubeContextKeys.delete(cleanKey);
  }
}

function resolveConversationSite(
  contextRef: AiContext | null | undefined,
  contextUrl?: string
): SiteId {
  if (contextRef?.site !== undefined) {
    return normalizeSiteId(contextRef.site);
  }
  const ref = parseVideoRef(contextRef);
  if (ref) {
    switch (ref.site) {
      case "bilibili":
        return "bilibili";
      case "youtube":
        return "youtube";
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  return detectSiteFromUrl(contextRef?.url || contextUrl);
}

export function isPinnedYoutubeCacheEvicted(meta: CurrentConversationMeta | null | undefined): boolean {
  if (!meta || !meta.pinnedContext || meta.resolvedContext) {
    return false;
  }
  const key = String(meta.contextKey || "").trim();
  if (!key || !evictedYoutubeContextKeys.has(key)) {
    return false;
  }
  return resolveConversationSite(meta.contextRef, meta.contextUrl) === "youtube";
}

function normalizeHistoryMessage(item: ChatSessionMessage): ChatSessionMessage {
  const meta: ChatSessionMessageMeta = {};
  if (typeof item.id === "string" && item.id.trim()) {
    meta.id = item.id.trim();
  }
  if (typeof item.contextKey === "string" && item.contextKey.trim()) {
    meta.contextKey = item.contextKey;
  }
  const content = String(item.content || "");
  switch (item.role) {
    case "user": {
      const userMsg: ChatSessionUserMessage = { role: "user", content, ...meta };
      if (item.webSources?.length) userMsg.webSources = item.webSources;
      const images = normalizeImageParts(item.images);
      if (images) {
        userMsg.images = images;
      }
      const slashSkill = normalizeSlashSkillMeta(item.slashSkill);
      if (slashSkill) {
        userMsg.slashSkill = slashSkill;
        if (typeof item.userInput === "string") {
          userMsg.userInput = item.userInput;
        }
      }
      const quote = normalizeChatMessageQuote(item.quote);
      if (quote) {
        userMsg.quote = quote;
      }
      const attachments = normalizeTextAttachmentParts(item.attachments);
      if (attachments) {
        userMsg.attachments = attachments;
      }
      if (typeof item.thoughtSignature === "string" && item.thoughtSignature) {
        userMsg.thoughtSignature = item.thoughtSignature;
      }
      return userMsg;
    }
    case "assistant": {
      const assistantMsg: ChatSessionAssistantMessage = { role: "assistant", content, ...meta };
      if (typeof item.thoughtSignature === "string" && item.thoughtSignature) {
        assistantMsg.thoughtSignature = item.thoughtSignature;
      }
      if (Array.isArray(item.thinkingBlocks) && item.thinkingBlocks.length) {
        assistantMsg.thinkingBlocks = item.thinkingBlocks;
      }
      if (typeof item.thinking === "string" && item.thinking.trim()) {
        assistantMsg.thinking = item.thinking;
      }
      if (item.processElapsedMs !== undefined) {
        assistantMsg.processElapsedMs = item.processElapsedMs;
      }
      if (item.stopped === true) {
        assistantMsg.stopped = true;
      }
      if (item.questions?.length) assistantMsg.questions = item.questions;
      if (item.turnKind === "user" || item.turnKind === "player-ai" || item.turnKind === "video-note") {
        assistantMsg.turnKind = item.turnKind;
      }
      if (Array.isArray(item.tool_calls) && item.tool_calls.length) {
        assistantMsg.tool_calls = item.tool_calls;
      }
      return assistantMsg;
    }
    case "tool": {
      const toolMsg: ChatSessionToolMessage = { role: "tool", content, ...meta };
      if (typeof item.tool_call_id === "string" && item.tool_call_id) {
        toolMsg.tool_call_id = item.tool_call_id;
      }
      return toolMsg;
    }
    default: {
      const _exhaustive: never = item;
      return _exhaustive;
    }
  }
}

export interface ConversationMeta {
  id: ConversationId;
  title: string;
  createdAt: number;
  updatedAt: number;
  contextKey: string;
  contextTitle: string;
  contextUrl: string;
  isVideoContext: boolean;
  pinnedContext: boolean;
  contextRef: AiContext | null;
  resolvedContext?: AiContext | null;
  transcriptMode?: ChatTranscriptMode;
  summaryAnchor?: ConversationSummaryAnchor;
  danmakuDigest?: DanmakuDigest | null;
}

export interface LoadContextStateOptions {
  deferRestore?: boolean;
  forceRefresh?: boolean;
  silent?: boolean;
  preserveInput?: boolean;
}

export interface HydratePinnedOptions {
  silent?: boolean;
  preserveInput?: boolean;
}

export interface ConversationChange {
  historyCleared?: boolean;
  resetView?: boolean;
}

export type ConversationContextNotice =
  | { kind: "pending"; message: string }
  | { kind: "clear" }
  | { kind: "error"; message: string };

export interface StreamInterruptOptions {
  preserveStream?: boolean;
}

export interface CreateConversationStoreDeps {
  loadContextState: (opts: LoadContextStateOptions) => Promise<boolean | object>;
  resolveAiConversationRef: (
    contextRef: AiContext,
    purpose: "context" | "page"
  ) => Promise<AiContext>;
  onConversationChanged: (change: ConversationChange) => void;
  onStreamInterrupted: (opts?: StreamInterruptOptions) => void;
  onContextNotice: (notice: ConversationContextNotice) => void;
  storage?: StorageArea;
  syncStorage?: StorageArea;
  getMaxCount?: () => Promise<number> | number;
  confirmClearAll?: (message: string) => boolean | Promise<boolean>;
  clientId?: string;
}

export interface ConversationDeletion {
  id: ConversationId;
  title?: string;
  contextKey?: string;
  undo: () => Promise<void>;
}

export interface PersistCurrentOptions extends Pick<SaveConversationEntryOptions, "replaceSummaries" | "canReplaceSummaries"> {
  transcriptMode?: ChatTranscriptMode;
  clearSummaryAnchor?: boolean;
  danmakuDigest?: DanmakuDigest | null;
}

export interface ConversationStore {
  loadAll: () => Promise<void>;
  isCurrent: (id: string) => boolean;
  persistCurrent: (opts?: PersistCurrentOptions) => Promise<void>;
  applyById: (id: string) => Promise<boolean>;
  deleteById: (id: string) => Promise<ConversationDeletion | null>;
  clearAll: () => Promise<void>;
  restoreLatest: (opts?: StreamInterruptOptions) => Promise<boolean>;
  detachForRestart: (opts?: StreamInterruptOptions) => void;
  hydratePinned: (opts?: HydratePinnedOptions) => Promise<boolean>;
}

export function needsConversationPageHydration(
  conversation: Conversation | OrdinaryConversation | null | undefined
): boolean {
  if (!conversation?.isVideoContext || isLiveTextToolSummary(conversation)) {
    return false;
  }
  if (resolveConversationSite(conversation.contextRef, conversation.contextUrl) !== "bilibili") {
    return false;
  }
  if (/-P\d+$/i.test(String(conversation.title || "").trim())) {
    return false;
  }
  const pageIndex = Number(conversation.contextRef?.pageIndex || 0) || 0;
  if (pageIndex > 1) {
    return true;
  }
  const urlPageIndex = extractPageIndexFromUrl(conversation.contextUrl || conversation.contextRef?.url || "");
  if (urlPageIndex > 1) {
    return true;
  }
  return Boolean(conversation.contextRef?.bvid && conversation.contextRef?.cid);
}

export const CONVERSATIONS_STORAGE_KEY = HISTORY_STORAGE_KEY;
export { CONVERSATIONS_SYNC_SIGNAL_KEY };

export function createConversationStore(deps: CreateConversationStoreDeps): ConversationStore {
  for (const key of [
    "loadContextState",
    "resolveAiConversationRef",
    "onConversationChanged",
    "onStreamInterrupted",
    "onContextNotice"
  ] as const) {
    if (typeof deps[key] !== "function") {
      throw new Error(`createConversationStore: deps.${key} is required (must be a function)`);
    }
  }
  const { loadContextState, resolveAiConversationRef, onConversationChanged, onStreamInterrupted, onContextNotice } = deps;
  const storage = deps.storage || (typeof chrome !== "undefined" ? chrome.storage?.local : undefined);
  const confirmClearAll = deps.confirmClearAll || ((message: string) => confirmDialog({ message, confirmText: "清空", danger: true }));
  const clientId = deps.clientId;
  let applySeq = 0;

  function emitChange(change: ConversationChange = {}): void {
    onConversationChanged(change);
  }

  function saved(): ConversationSummaryItem[] {
    return chatSessionState.savedConversations;
  }
  function commitSaved(next: readonly ConversationSummaryItem[]): void {
    setSavedConversations(next);
  }

  function detachCurrent(opts?: StreamInterruptOptions): void {
    applySeq += 1;
    onStreamInterrupted(opts);
    detachConversationIdentity();
  }

  function repopulateLive(): void {
    applyLiveContextToMain();
  }

  async function resolveExplicitMaxCount(): Promise<number | undefined> {
    if (typeof deps.getMaxCount === "function") {
      const value = Math.floor(Number(await deps.getMaxCount()));
      return Number.isFinite(value) && value > 0 ? value : 0;
    }
    if (deps.syncStorage) {
      return resolveChatHistoryMaxCount(deps.syncStorage);
    }
    return undefined;
  }

  async function loadAll(): Promise<void> {
    const summaries = await listConversationSummaries(storage);
    commitSaved(summaries);
    emitChange({});
  }

  async function hydrateConversationPage(conversation: OrdinaryConversation): Promise<boolean> {
    const contextRef = conversation.contextRef || null;
    if (resolveConversationSite(contextRef, conversation.contextUrl) !== "bilibili" || !contextRef?.bvid || !contextRef?.cid) {
      return false;
    }
    let response: { ok?: boolean; payload?: unknown; error?: string } = { ok: false };
    try {
      const payload = await resolveAiConversationRef(contextRef, "page");
      response = { ok: true, payload };
    } catch (error: unknown) {
      response = { ok: false, error: readErrorMessage(error, String(error || "")) };
    }
    if (!response.ok || !response.payload) {
      return false;
    }

    const payload = response.payload as {
      pageIndex?: number;
      url?: string;
      cid?: string;
      pageTitle?: string;
    };
    const nextPageIndex = Number(payload.pageIndex) > 0 ? Number(payload.pageIndex) : 1;
    const nextUrl = String(payload.url || conversation.contextUrl || contextRef.url || "").trim();
    const nextContextRef: AiContext = {
      ...contextRef,
      url: nextUrl,
      cid: String(payload.cid || contextRef.cid || "").trim(),
      pageIndex: nextPageIndex,
      pageTitle: String(payload.pageTitle || contextRef.pageTitle || "").trim()
    };
    const nextTitle = normalizeConversationTitle(
      conversation.title,
      conversation.contextTitle,
      nextContextRef,
      nextUrl
    );
    const nextContextKey = resolveConversationStorageKey(conversation.contextKey, nextContextRef, nextUrl);
    if (
      nextTitle === conversation.title &&
      nextUrl === conversation.contextUrl &&
      nextContextKey === conversation.contextKey &&
      Number(conversation.contextRef?.pageIndex || 1) === nextPageIndex
    ) {
      return false;
    }

    conversation.title = nextTitle;
    conversation.contextUrl = nextUrl;
    conversation.contextKey = nextContextKey;
    conversation.contextRef = nextContextRef;
    return true;
  }

  async function saveHydratedConversation(hydrated: OrdinaryConversation): Promise<void> {
    const maxCount = await resolveExplicitMaxCount();
    await saveConversationEntry(hydrated, {
      ...(storage !== undefined ? { storage } : {}),
      ...(maxCount !== undefined ? { maxCount } : {}),
      ...(clientId ? { clientId } : {})
    });
    emitChange({});
  }

  async function savePersistedConversation(
    nextConversation: OrdinaryConversation,
    opts: Pick<PersistCurrentOptions, "clearSummaryAnchor" | "replaceSummaries" | "canReplaceSummaries">
  ): Promise<void> {
    const maxCount = await resolveExplicitMaxCount();
    const saved = await saveConversationEntry(nextConversation, {
      ...(storage !== undefined ? { storage } : {}),
      ...(maxCount !== undefined ? { maxCount } : {}),
      ...(clientId ? { clientId } : {}),
      ...opts
    });
    if (!saved.summary || saved.prunedIds.includes(nextConversation.id)) throw new Error("新对话未能保存到历史记录");
    emitChange({});
  }

  async function restoreLatest(opts?: StreamInterruptOptions): Promise<boolean> {
    const targetContextKey = chatSessionState.liveContextKey || chatSessionState.currentContextKey;
    const currentRef = chatSessionState.liveContextData || chatSessionState.contextData;
    const conversations = saved();
    const latest = conversations.find((item) =>
      doesConversationMatchCurrentContext(item, currentRef, targetContextKey)
    );
    if (!latest || isLiveTextToolSummary(latest)) {
      detachCurrent(opts);
      return false;
    }
    const seq = ++applySeq;
    const full = await readConversationById(latest.id, storage);
    if (seq !== applySeq) {
      return false;
    }
    if (!full || isLiveTextToolHistoryEntry(full)) {
      detachCurrent(opts);
      return false;
    }
    if (needsConversationPageHydration(full) && (await hydrateConversationPage(full))) {
      if (seq !== applySeq) {
        return false;
      }
      await saveHydratedConversation(full);
      if (seq !== applySeq) {
        return false;
      }
    }
    apply(full);
    return true;
  }

  function apply(conversation: OrdinaryConversation | null | undefined, change: ConversationChange = {}): void {
    if (!conversation) {
      return;
    }
    const liveData = chatSessionState.liveContextData;
    const liveKey = chatSessionState.liveContextKey;
    const matchesLive = Boolean(liveData && conversation.contextKey && conversation.contextKey === liveKey);
    const persistedDanmakuDigest = compactDanmakuDigest(conversation.danmakuDigest);
    const meta: CurrentConversationMeta = {
      id: conversation.id,
      title: conversation.title,
      createdAt: conversation.createdAt,
      updatedAt: conversation.updatedAt,
      contextKey: conversation.contextKey,
      contextTitle: conversation.contextTitle,
      contextUrl: conversation.contextUrl,
      isVideoContext: conversation.isVideoContext !== false,
      pinnedContext: true,
      contextRef: conversation.contextRef || null,
      resolvedContext: matchesLive && liveData ? { ...liveData } : null,
      ...(conversation.transcriptMode ? { transcriptMode: conversation.transcriptMode } : {}),
      ...(conversation.summaryAnchor && isSummaryAnchorValidForMessages(conversation.messages, conversation.summaryAnchor)
        ? { summaryAnchor: { ...conversation.summaryAnchor } }
        : {}),
      ...(persistedDanmakuDigest ? { danmakuDigest: persistedDanmakuDigest } : {})
    };
    applyConversationIdentity({
      id: conversation.id,
      meta,
      history: Array.isArray(conversation.messages)
        ? conversation.messages.map((item) => normalizeHistoryMessage(item))
        : []
    });
    if (matchesLive && liveData) {
      clearPinnedYoutubeCacheEvicted(conversation.contextKey);
      applyContextToMain({ ...liveData }, liveKey);
    } else if (conversation.contextRef) {
      applyContextToMain(buildContextPlaceholder(conversation.contextRef), conversation.contextKey);
    }
    emitChange(change);
  }

  async function applyById(id: string): Promise<boolean> {
    const summary = saved().find((item) => item.id === id);
    if (!summary || isLiveTextToolSummary(summary)) {
      return false;
    }
    const seq = ++applySeq;
    const full = await readConversationById(id, storage);
    if (seq !== applySeq) {
      return false;
    }
    if (!full || isLiveTextToolHistoryEntry(full)) {
      return false;
    }
    apply(full, { resetView: true });
    if (full.contextKey && full.contextKey !== chatSessionState.liveContextKey) {
      onContextNotice({ kind: "pending", message: "正在加载原视频上下文..." });
      void hydratePinned({ silent: true });
    }
    return true;
  }

  async function deleteById(id: string): Promise<ConversationDeletion | null> {
    const parsedId = parseConversationId(id);
    if (!parsedId) {
      return null;
    }
    const initialIndex = saved().findIndex((item) => item.id === parsedId);
    if (initialIndex < 0) {
      return null;
    }
    const fullRecord = await readConversationById(parsedId, storage);
    const currentIndex = saved().findIndex((item) => item.id === parsedId);
    if (currentIndex < 0) {
      return null;
    }
    const summarySnapshot = saved()[currentIndex];
    if (!summarySnapshot) {
      return null;
    }
    const wasCurrent = parsedId === chatSessionState.currentConversationId;
    const deletedLiveContextKey = chatSessionState.liveContextKey;
    if (wasCurrent) {
      detachCurrent();
    } else {
      applySeq += 1;
    }
    const next = saved().filter((item) => item.id !== parsedId);
    commitSaved(next);
    await deleteConversationEntry(parsedId, {
      ...(storage !== undefined ? { storage } : {}),
      ...(clientId ? { clientId } : {})
    });
    emitChange({});
    if (wasCurrent) {
      repopulateLive();
      emitChange({ resetView: true });
    }

    let consumed = false;
    return {
      id: parsedId,
      title: summarySnapshot.title,
      contextKey: summarySnapshot.contextKey,
      undo: async () => {
        if (consumed) {
          return;
        }
        consumed = true;
        if (fullRecord) {
          const maxCount = await resolveExplicitMaxCount();
          const saveRes = await saveConversationEntry(fullRecord, {
            ...(storage !== undefined ? { storage } : {}),
            ...(maxCount !== undefined ? { maxCount } : {}),
            ...(clientId ? { clientId } : {})
          });
          const prunedSet = new Set<string>(saveRes.prunedIds);
          const restored = saved().filter((item) => item.id !== parsedId && !prunedSet.has(item.id));
          const restoredSummary = saveRes.summary ?? summarySnapshot;
          if (!prunedSet.has(parsedId)) {
            restored.splice(Math.min(currentIndex, restored.length), 0, restoredSummary);
          }
          commitSaved(restored);
          emitChange({});
          const sameVideoContext =
            !deletedLiveContextKey || chatSessionState.liveContextKey === deletedLiveContextKey;
          const canRestoreActiveChat =
            wasCurrent &&
            sameVideoContext &&
            !chatSessionState.currentConversationId &&
            chatSessionState.chatHistory.length === 0 &&
            !isLiveTextToolHistoryEntry(fullRecord) &&
            !prunedSet.has(parsedId);
          if (canRestoreActiveChat) {
            apply(fullRecord, { resetView: true });
          }
          return;
        }
        const restored = saved().filter((item) => item.id !== parsedId);
        restored.splice(Math.min(currentIndex, restored.length), 0, summarySnapshot);
        commitSaved(restored);
        emitChange({});
      }
    };
  }

  async function clearAll(): Promise<void> {
    if (!saved().length) {
      return;
    }
    const confirmMessage =
      supportsLiveCompanion() || saved().some(isLiveTextToolSummary)
        ? "确定要清空全部历史记录吗？普通对话和伴看记录都会删除。"
        : "确定要清空全部历史记录吗？";
    if (!(await confirmClearAll(confirmMessage))) {
      return;
    }
    commitSaved([]);
    detachCurrent();
    await clearConversationHistory({
      ...(storage !== undefined ? { storage } : {}),
      ...(clientId ? { clientId } : {})
    });
    emitChange({});
    repopulateLive();
    emitChange({ historyCleared: true, resetView: true });
  }

  function detachForRestart(opts?: StreamInterruptOptions): void {
    detachCurrent(opts);
  }

  function isCurrent(id: string): boolean {
    return id === chatSessionState.currentConversationId;
  }

  async function persistCurrent(opts?: PersistCurrentOptions): Promise<void> {
    const chat = chatSessionState.chatHistory;
    const context = chatSessionState.contextData;
    if (!chat.length || !context) {
      if (opts?.replaceSummaries) throw new Error("缺少新总结或视频信息，旧总结已保留");
      return;
    }
    const now = Date.now();
    let currentId = chatSessionState.currentConversationId;
    let meta = chatSessionState.currentConversationMeta;
    const resolvedTranscriptMode = opts?.transcriptMode ?? meta?.transcriptMode;
    if (!currentId) {
      currentId = generateConversationId();
      meta = {
        id: currentId,
        title: buildConversationTitle(context),
        createdAt: now,
        updatedAt: now,
        contextKey: chatSessionState.currentContextKey,
        contextTitle: String(context.title || "").trim(),
        contextUrl: String(context.url || "").trim(),
        isVideoContext: context.isVideoContext !== false,
        pinnedContext: true,
        contextRef: buildAiContextRef(context),
        resolvedContext: { ...context },
        ...(resolvedTranscriptMode ? { transcriptMode: resolvedTranscriptMode } : {})
      };
      applyConversationIdentity({ id: currentId, meta });
    }
    const normalizedMessages = retainLatestImage(chat.map((item) => normalizeHistoryMessage(item)));
    const rawAnchor = meta?.summaryAnchor;
    const anchorValid = !opts?.clearSummaryAnchor && isSummaryAnchorValidForMessages(normalizedMessages, rawAnchor);
    const nextSummaryAnchor = anchorValid && rawAnchor ? { ...rawAnchor } : undefined;
    const shouldClearSummaryAnchor = Boolean(opts?.clearSummaryAnchor || (rawAnchor && !anchorValid));
    const nextDanmakuDigest =
      compactDanmakuDigest(opts?.danmakuDigest) ??
      (context.summaryIncludeDanmaku === true ? compactDanmakuDigest(context.danmakuDigest) : null) ??
      compactDanmakuDigest(meta?.danmakuDigest) ??
      undefined;
    const nextConversation: OrdinaryConversation = {
      id: currentId,
      kind: "chat",
      title: meta?.title || buildConversationTitle(context),
      contextKey: String(meta?.contextKey || chatSessionState.currentContextKey || "").trim(),
      contextTitle: String(meta?.contextTitle || context.title || "").trim(),
      contextUrl: String(meta?.contextUrl || context.url || "").trim(),
      isVideoContext: context.isVideoContext !== false && meta?.isVideoContext !== false,
      createdAt: Number(meta?.createdAt) || now,
      updatedAt: now,
      contextRef: meta?.contextRef || buildAiContextRef(context),
      messages: normalizedMessages,
      ...(resolvedTranscriptMode ? { transcriptMode: resolvedTranscriptMode } : {}),
      ...(nextSummaryAnchor ? { summaryAnchor: nextSummaryAnchor } : {}),
      ...(nextDanmakuDigest ? { danmakuDigest: nextDanmakuDigest } : {})
    };
    applyConversationIdentity({
      meta: {
        id: nextConversation.id,
        title: nextConversation.title,
        createdAt: nextConversation.createdAt,
        updatedAt: nextConversation.updatedAt,
        contextKey: nextConversation.contextKey,
        contextTitle: nextConversation.contextTitle,
        contextUrl: nextConversation.contextUrl,
        isVideoContext: nextConversation.isVideoContext,
        pinnedContext: true,
        contextRef: nextConversation.contextRef,
        resolvedContext: meta?.resolvedContext ? { ...meta.resolvedContext } : { ...context },
        ...(resolvedTranscriptMode ? { transcriptMode: resolvedTranscriptMode } : {}),
        ...(nextSummaryAnchor ? { summaryAnchor: nextSummaryAnchor } : {}),
        ...(nextDanmakuDigest ? { danmakuDigest: nextDanmakuDigest } : {})
      }
    });
    await savePersistedConversation(nextConversation, {
      ...(shouldClearSummaryAnchor ? { clearSummaryAnchor: true } : {}),
      ...(opts?.replaceSummaries ? { replaceSummaries: opts.replaceSummaries } : {}),
      ...(opts?.canReplaceSummaries ? { canReplaceSummaries: opts.canReplaceSummaries } : {})
    });
  }

  async function hydratePinned({ silent = false, preserveInput = false }: HydratePinnedOptions = {}): Promise<boolean> {
    const startSeq = applySeq;
    const startConvId = chatSessionState.currentConversationId;
    const isStaleHydrate = () =>
      startSeq !== applySeq || chatSessionState.currentConversationId !== startConvId;
    let meta = chatSessionState.currentConversationMeta;
    const targetKey = String(meta?.contextKey || "").trim();
    const cachedResolvedContext = meta?.resolvedContext;
    if (cachedResolvedContext && typeof cachedResolvedContext === "object") {
      clearPinnedYoutubeCacheEvicted(targetKey);
      applyContextToMain({ ...cachedResolvedContext }, targetKey);
      emitChange();
      onContextNotice({ kind: "clear" });
      return true;
    }

    if (targetKey && chatSessionState.liveContextKey && targetKey === chatSessionState.liveContextKey) {
      const ok = await loadContextState({ forceRefresh: false, silent: true, preserveInput });
      if (isStaleHydrate()) {
        return false;
      }
      const liveContext = chatSessionState.liveContextData;
      const context =
        liveContext && Array.isArray(liveContext.subtitleBody) && liveContext.subtitleBody.length > 0
          ? liveContext
          : chatSessionState.contextData;
      const isYoutubeEmptyPlaceholder =
        resolveConversationSite(meta?.contextRef, meta?.contextUrl) === "youtube" &&
        !(Array.isArray(context?.subtitleBody) && context.subtitleBody.length > 0);
      if (ok && context && !isYoutubeEmptyPlaceholder) {
        clearPinnedYoutubeCacheEvicted(targetKey);
        applyContextToMain({ ...context }, targetKey);
        pinCurrentContextKey(targetKey);
        meta = chatSessionState.currentConversationMeta;
        applyConversationIdentity({
          meta: {
            ...meta,
            resolvedContext: { ...context }
          }
        });
        emitChange();
        onContextNotice({ kind: "clear" });
        return true;
      }
    }

    const contextRef = chatSessionState.currentConversationMeta?.contextRef || null;
    if (!contextRef) {
      onContextNotice({ kind: "clear" });
      if (!silent) {
        onContextNotice({ kind: "error", message: "历史对话缺少原视频信息，无法继续。" });
      }
      return false;
    }

    const response: { ok?: boolean; payload?: unknown; error?: string; code?: string } = await resolveContext(
      contextRef
    ).catch((error: unknown) => ({
      ok: false,
      error: readErrorMessage(error, String(error || "")),
      ...(isYoutubeCacheEvictedError(error) ? { code: YOUTUBE_CACHE_EVICTED } : {})
    }));
    if (isStaleHydrate()) {
      return false;
    }
    if (!response?.ok || !response.payload) {
      onContextNotice({ kind: "clear" });
      const isYoutubeEvicted =
        response?.code === YOUTUBE_CACHE_EVICTED ||
        isYoutubeCacheEvictedError({ code: response?.code, message: response?.error }) ||
        response?.error === YOUTUBE_CACHE_EVICTED_MESSAGE;
      if (isYoutubeEvicted) {
        if (targetKey) {
          markPinnedYoutubeCacheEvicted(targetKey);
        }
        return false;
      }
      if (!silent) {
        onContextNotice({ kind: "error", message: `历史视频上下文获取失败：${response?.error || "未知错误"}` });
      }
      return false;
    }

    clearPinnedYoutubeCacheEvicted(targetKey);
    const resolved = response.payload as AiContext;
    applyContextToMain(resolved, targetKey);
    meta = chatSessionState.currentConversationMeta;
    applyConversationIdentity({
      meta: {
        ...meta,
        contextKey: chatSessionState.currentContextKey,
        contextTitle: String(resolved.title || meta?.contextTitle || "").trim(),
        contextUrl: String(resolved.url || meta?.contextUrl || "").trim(),
        contextRef: buildAiContextRef(resolved),
        resolvedContext: { ...resolved }
      }
    });
    emitChange();
    onContextNotice({ kind: "clear" });
    return true;
  }

  async function resolveContext(
    contextRef: AiContext
  ): Promise<{ ok?: boolean; payload?: unknown; error?: string; code?: string }> {
    try {
      const payload = await resolveAiConversationRef(contextRef, "context");
      return { ok: true, payload };
    } catch (error: unknown) {
      return {
        ok: false,
        error: readErrorMessage(error, String(error || "")),
        ...(isYoutubeCacheEvictedError(error) ? { code: YOUTUBE_CACHE_EVICTED } : {})
      };
    }
  }

  return {
    loadAll,
    isCurrent,
    persistCurrent,
    applyById,
    deleteById,
    clearAll,
    restoreLatest,
    detachForRestart,
    hydratePinned
  };
}

function areSavedConversationsEquivalent(
  left: readonly ConversationSummaryItem[],
  right: readonly ConversationSummaryItem[]
): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let i = 0; i < left.length; i += 1) {
    const a = left[i];
    const b = right[i];
    if (!a || !b) {
      return false;
    }
    if (
      a.id !== b.id ||
      a.kind !== b.kind ||
      Number(a.updatedAt) !== Number(b.updatedAt) ||
      a.title !== b.title ||
      a.contextKey !== b.contextKey
    ) {
      return false;
    }
    if (a.kind === "chat" && b.kind === "chat") {
      if (
        a.messageCount !== b.messageCount ||
        a.hasImages !== b.hasImages ||
        a.transcriptMode !== b.transcriptMode
      ) {
        return false;
      }
    } else if (a.kind === "live-text-tool" && b.kind === "live-text-tool") {
      if (a.recordCount !== b.recordCount) {
        return false;
      }
    }
  }
  return true;
}

export function syncSavedConversationsFromStorage(rawValue: unknown): boolean {
  const next = normalizeConversations(rawValue)
    .map((item) => toConversationSummaryItem(item))
    .filter((item): item is ConversationSummaryItem => item !== null);
  if (areSavedConversationsEquivalent(chatSessionState.savedConversations, next)) {
    return false;
  }
  setSavedConversations(next);
  return true;
}

export interface ApplyConversationSyncSignalOptions {
  storage?: StorageArea;
  clientId?: string;
  onCurrentUpdated?: () => void;
}

const CONVERSATION_SYNC_OPS: Record<ConversationSyncSignal["op"], true> = {
  clear: true,
  delete: true,
  upsert: true
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isConversationSyncOp(value: unknown): value is ConversationSyncSignal["op"] {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(CONVERSATION_SYNC_OPS, value);
}

export async function applyConversationSyncSignal(
  rawSignal: unknown,
  storageOrOptions?: StorageArea | ApplyConversationSyncSignalOptions
): Promise<boolean> {
  if (!isPlainRecord(rawSignal)) {
    return false;
  }
  const opts: ApplyConversationSyncSignalOptions = isStorageArea(storageOrOptions)
    ? { storage: storageOrOptions }
    : (storageOrOptions ?? {});
  const localClientId = opts.clientId || getTabClientId();

  if (typeof rawSignal.originClientId === "string" && rawSignal.originClientId === localClientId) {
    return false;
  }

  const op = rawSignal.op;
  if (!isConversationSyncOp(op)) {
    return false;
  }

  switch (op) {
    case "clear": {
      if (chatSessionState.savedConversations.length === 0 && !chatSessionState.currentConversationId) {
        return false;
      }
      setSavedConversations([]);
      if (chatSessionState.currentConversationId) {
        detachConversationIdentity();
        applyLiveContextToMain();
        opts.onCurrentUpdated?.();
      }
      return true;
    }
    case "delete": {
      const rawIds = Array.isArray(rawSignal.deletedIds)
        ? rawSignal.deletedIds
        : Array.isArray(rawSignal.ids)
          ? rawSignal.ids
          : [];
      const ids = rawIds
        .map((id) => parseConversationId(id))
        .filter((id): id is ConversationId => id !== null);
      if (ids.length === 0) {
        return false;
      }
      const removedSet = new Set<string>(ids);
      const next = chatSessionState.savedConversations.filter((item) => !removedSet.has(item.id));
      const listChanged = next.length !== chatSessionState.savedConversations.length;
      if (listChanged) {
        setSavedConversations(next);
      }
      let currentChanged = false;
      if (chatSessionState.currentConversationId && removedSet.has(chatSessionState.currentConversationId)) {
        detachConversationIdentity();
        applyLiveContextToMain();
        opts.onCurrentUpdated?.();
        currentChanged = true;
      }
      return listChanged || currentChanged;
    }
    case "upsert": {
      const summary = toConversationSummaryItem(rawSignal.summary);
      if (!summary) {
        return false;
      }
      const prunedIds = Array.isArray(rawSignal.prunedIds)
        ? rawSignal.prunedIds
            .map((id) => parseConversationId(id))
            .filter((id): id is ConversationId => id !== null)
        : [];
      const prunedSet = new Set<string>(prunedIds);
      const prev = chatSessionState.savedConversations;
      const next = patchSavedConversationSummaries(summary, prunedIds);
      const listChanged = !areSavedConversationsEquivalent(prev, next);

      const currentId = chatSessionState.currentConversationId;
      let currentChanged = false;
      if (currentId && prunedSet.has(currentId) && rawSignal.originClientId !== BACKGROUND_BATCH_ORIGIN) {
        detachConversationIdentity();
        applyLiveContextToMain();
        opts.onCurrentUpdated?.();
        currentChanged = true;
      } else if (currentId && currentId === summary.id && !isLiveTextToolSummary(summary)) {
        const refreshed = await readConversationById(summary.id, opts.storage);
        if (
          refreshed &&
          !isLiveTextToolHistoryEntry(refreshed) &&
          chatSessionState.currentConversationId === summary.id
        ) {
          const prevMeta = chatSessionState.currentConversationMeta;
          const nextMeta: CurrentConversationMeta = {
            ...prevMeta,
            id: refreshed.id,
            title: refreshed.title,
            createdAt: refreshed.createdAt,
            updatedAt: refreshed.updatedAt,
            contextKey: refreshed.contextKey,
            contextTitle: refreshed.contextTitle,
            contextUrl: refreshed.contextUrl,
            isVideoContext: refreshed.isVideoContext !== false,
            contextRef: refreshed.contextRef || prevMeta?.contextRef || null,
            ...(refreshed.transcriptMode ? { transcriptMode: refreshed.transcriptMode } : {})
          };
          if (refreshed.summaryAnchor && isSummaryAnchorValidForMessages(refreshed.messages, refreshed.summaryAnchor)) {
            nextMeta.summaryAnchor = { ...refreshed.summaryAnchor };
          } else {
            delete nextMeta.summaryAnchor;
          }
          const refreshedDanmakuDigest = compactDanmakuDigest(refreshed.danmakuDigest);
          if (refreshedDanmakuDigest) {
            nextMeta.danmakuDigest = refreshedDanmakuDigest;
          } else {
            delete nextMeta.danmakuDigest;
          }
          applyConversationIdentity({
            meta: nextMeta,
            history: refreshed.messages.map((item) => normalizeHistoryMessage(item))
          });
          opts.onCurrentUpdated?.();
          currentChanged = true;
        }
      }
      return listChanged || currentChanged;
    }
    default: {
      const _exhaustive: never = op;
      void _exhaustive;
      return false;
    }
  }
}
