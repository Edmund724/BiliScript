import { isRecord } from "../shared/record.js";
import {
  avToBvid,
  extractPageIndexFromUrl,
  extractVideoId,
  parseBiliUrlTarget
} from "../bilibili/video-id-shared.js";
import {
  isConversationId,
  parseBvid,
  parseConversationId,
  type Bvid,
  type ConversationId
} from "../shared/brand.js";
import {
  detectSiteFromUrl,
  encodeBiliEpisodeStorageKey,
  extractYoutubeVideoId,
  normalizeSiteId,
  type SiteId
} from "../shared/site.js";
import {
  createBiliVideoRef,
  createYoutubeVideoRef,
  parseVideoRef,
  toLegacyVideoStoragePair,
  type VideoRef,
  type YoutubeVideoRef
} from "../shared/video-ref.js";
import type { AiContext } from "./types.js";
export type { AiContext };
import type { ChapterItem, HotComment, ImagePart } from "./types.js";
import { compactDanmakuDigest } from "../shared/danmaku-digest.js";
import { normalizeTextAttachmentParts } from "../shared/text-attachments.js";
import { isSummaryAnchorValidForMessages } from "./compaction.js";
import { normalizeChatTurnKind } from "./chat-protocol.js";
import { normalizeVideoQuestions } from "./video-questions.js";
import {
  GENERAL_MAIN_STREAM_ID,
  isGeneralMainStreamId,
  isThinkingBlock,
  normalizeChatMessageQuote,
  normalizeChatToolCall,
  normalizeSlashSkillMeta,
  type ChatSessionAssistantMessage,
  type ChatSessionMessage,
  type ChatSessionMessageMeta,
  type ChatSessionToolMessage,
  type ChatSessionUserMessage,
  type GeneralPageAnchor,
  type GeneralSegmentBoundary,
  type GeneralSegmentBoundaryReason,
  type OrdinaryConversation
} from "./conversation-types.js";
import {
  hasLiveTextToolHistoryKind,
  normalizeLiveTextToolHistoryEntry,
  type LiveTextToolHistoryEntry
} from "../settings/live-text-tool-history.js";

export interface NormalizeConversationsOptions {
  maxCount?: number;
}

interface BuildContextKeyPayload {
  isVideoContext?: boolean;
  site?: unknown;
  bvid?: unknown;
  cid?: unknown;
  aid?: unknown;
  url?: unknown;
}

function resolveExplicitSite(site: unknown): SiteId | undefined {
  if (typeof site !== "string" || !site.trim()) {
    return undefined;
  }
  return normalizeSiteId(site);
}

function resolveConversationVideoRef(payload: BuildContextKeyPayload): VideoRef | null {
  const parsed = parseVideoRef(payload);
  if (parsed) {
    return parsed;
  }
  const explicitSite = resolveExplicitSite(payload.site);
  const url = String(payload.url || "").trim();
  if (url && explicitSite !== "bilibili") {
    const ytId = extractYoutubeVideoId(url);
    if (ytId) {
      return createYoutubeVideoRef(ytId);
    }
  }
  if (url && explicitSite !== "youtube" && payload.cid !== undefined && payload.cid !== null) {
    const urlVideoId = extractVideoId(url);
    if (urlVideoId) {
      return createBiliVideoRef({ bvid: urlVideoId, cid: payload.cid });
    }
  }
  return null;
}

export function buildContextKey(payload: BuildContextKeyPayload | null | undefined): string {
  if (!payload) {
    return "";
  }
  if (payload.isVideoContext === false) return "general";
  const ref = resolveConversationVideoRef(payload);
  if (ref) {
    switch (ref.site) {
      case "youtube":
        return `video:youtube:${ref.videoId}`;
      case "bilibili":
        return `video:${ref.bvid}|${ref.cid}`;
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  const explicitSite = resolveExplicitSite(payload.site);
  const site = explicitSite ?? (payload.url ? detectSiteFromUrl(payload.url) : "bilibili");
  if (site === "youtube") {
    const rawBvid = String(payload.bvid || "").trim();
    if (rawBvid) {
      return `video:youtube:${rawBvid}`;
    }
    const normalizedUrl = normalizeContextUrlForKey(payload.url);
    return normalizedUrl ? `url:${normalizedUrl}` : "";
  }
  const bvid = String(payload.bvid || "").trim();
  const cid = String(payload.cid || "").trim();
  const aid = String(payload.aid || "").trim();
  if (bvid || cid || aid) {
    return `video:${bvid}|${cid || aid}`;
  }
  const normalizedUrl = normalizeContextUrlForKey(payload.url);
  return normalizedUrl ? `url:${normalizedUrl}` : "";
}

function normalizeContextUrlForKey(value: unknown): string {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }
  try {
    const parsed = new URL(text);
    parsed.hash = "";
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return text;
  }
}

export function normalizeImageParts(value: unknown): ImagePart[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const parts = value.filter((item): item is ImagePart => {
    const part = item as { mime?: unknown; data?: unknown };
    return Boolean(part) && typeof part.mime === "string" && Boolean(part.mime) && typeof part.data === "string" && Boolean(part.data);
  });
  return parts.length ? parts : undefined;
}

export function retainLatestImage<T extends object>(messages: T[]): T[] {
  const fields = messages.map((message) => (message as { images?: unknown }).images);
  let keepIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (normalizeImageParts(fields[i])) {
      keepIndex = i;
      break;
    }
  }
  if (!fields.some((value) => value !== undefined)) {
    return messages;
  }
  return messages.map((message, index) => {
    const parts = normalizeImageParts(fields[index]);
    if (parts && index === keepIndex) {
      return { ...message, images: [parts[parts.length - 1]] };
    }
    if (fields[index] === undefined) {
      return message;
    }
    const next = { ...message } as T & { images?: unknown };
    delete next.images;
    return next as T;
  });
}

function normalizeSegmentReason(value: unknown): GeneralSegmentBoundaryReason | undefined {
  if (value === "url-change" || value === "timeout" || value === "manual" || value === "parallel-window") {
    return value;
  }
  return undefined;
}

function normalizeSegmentBoundary(value: unknown): GeneralSegmentBoundary | undefined {
  if (!isRecord(value)) return undefined;
  const reason = normalizeSegmentReason(value.reason);
  if (!reason) return undefined;
  const createdAt = Number(value.createdAt);
  const label = typeof value.label === "string" ? value.label.trim().slice(0, 80) : "";
  return {
    reason,
    ...(label ? { label } : {}),
    createdAt: Number.isFinite(createdAt) && createdAt > 0 ? Math.floor(createdAt) : 0
  };
}

function normalizePageAnchor(value: unknown): GeneralPageAnchor | undefined {
  if (!isRecord(value)) return undefined;
  const url = typeof value.url === "string" ? value.url.trim().split(/[?#]/, 1)[0] ?? "" : "";
  const origin = typeof value.origin === "string" ? value.origin.trim() : "";
  const title = typeof value.title === "string" ? value.title.trim().slice(0, 120) : "";
  if (!url && !origin) return undefined;
  return { origin, url, title };
}

export function normalizeConversations(
  value: unknown,
  options: NormalizeConversationsOptions = {}
): Array<OrdinaryConversation | LiveTextToolHistoryEntry> {
  if (!Array.isArray(value)) {
    return [];
  }
  const sorted = value
    .map((item) => {
      if (hasLiveTextToolHistoryKind(item)) {
        return normalizeLiveTextToolHistoryEntry(item);
      }
      const messages: ChatSessionMessage[] = Array.isArray(item?.messages)
        ? item.messages
            .map((rawMsg: unknown): ChatSessionMessage | null => {
              if (!rawMsg || typeof rawMsg !== "object") {
                return null;
              }
              const msg = rawMsg as Record<string, unknown>;
              if (typeof msg.content !== "string") {
                return null;
              }
              const meta: ChatSessionMessageMeta = {};
              if (typeof msg.id === "string" && msg.id.trim()) {
                meta.id = msg.id.trim();
              }
              if (typeof msg.contextKey === "string" && msg.contextKey.trim()) {
                meta.contextKey = msg.contextKey;
              }
              if (typeof msg.segmentId === "string" && msg.segmentId.trim()) {
                meta.segmentId = msg.segmentId.trim().slice(0, 80);
              }
              if (typeof msg.createdAt === "number" && Number.isFinite(msg.createdAt) && msg.createdAt > 0) {
                meta.createdAt = Math.floor(msg.createdAt);
              }
              if (msg.role === "user") {
                const userMsg: ChatSessionUserMessage = {
                  role: "user",
                  content: msg.content,
                  ...meta
                };
                const segmentBoundary = normalizeSegmentBoundary(msg.segmentBoundary);
                if (segmentBoundary) {
                  userMsg.segmentBoundary = segmentBoundary;
                }
                const pageAnchor = normalizePageAnchor(msg.pageAnchor);
                if (pageAnchor) {
                  userMsg.pageAnchor = pageAnchor;
                }
                const images = normalizeImageParts(msg.images);
                if (images) {
                  userMsg.images = images;
                }
                const slashSkill = normalizeSlashSkillMeta(msg.slashSkill);
                if (slashSkill) {
                  userMsg.slashSkill = slashSkill;
                  if (typeof msg.userInput === "string") {
                    userMsg.userInput = msg.userInput;
                  }
                }
                const quote = normalizeChatMessageQuote(msg.quote);
                if (Array.isArray(msg.webSources)) {
                  userMsg.webSources = msg.webSources.slice(0, 10).flatMap((source: unknown) => {
                    if (!isRecord(source) || typeof source.title !== "string") return [];
                    const url = typeof source.url === "string" && /^https?:\/\//i.test(source.url)
                      ? source.url.split(/[?#]/)[0] || "" : "";
                    return [{ title: source.title, url }];
                  });
                }
                if (quote) {
                  userMsg.quote = quote;
                }
                const attachments = normalizeTextAttachmentParts(msg.attachments);
                if (attachments) {
                  userMsg.attachments = attachments;
                }
                if (typeof msg.thoughtSignature === "string" && msg.thoughtSignature) {
                  userMsg.thoughtSignature = msg.thoughtSignature;
                }
                return userMsg;
              }
              if (msg.role === "assistant") {
                const assistantMsg: ChatSessionAssistantMessage = {
                  role: "assistant",
                  content: msg.content,
                  ...meta
                };
                if (typeof msg.thoughtSignature === "string" && msg.thoughtSignature) {
                  assistantMsg.thoughtSignature = msg.thoughtSignature;
                }
                if (Array.isArray(msg.thinkingBlocks)) {
                  const blocks = msg.thinkingBlocks.filter(isThinkingBlock);
                  if (blocks.length) {
                    assistantMsg.thinkingBlocks = blocks;
                  }
                }
                if (typeof msg.thinking === "string" && msg.thinking.trim()) {
                  assistantMsg.thinking = msg.thinking;
                }
                if (typeof msg.processElapsedMs === "number" && Number.isFinite(msg.processElapsedMs) && msg.processElapsedMs >= 0) {
                  assistantMsg.processElapsedMs = msg.processElapsedMs;
                }
                if (msg.stopped === true) {
                  assistantMsg.stopped = true;
                }
                const questions = normalizeVideoQuestions(msg.questions);
                if (questions.length) assistantMsg.questions = questions;
                const turnKind = normalizeChatTurnKind(msg.turnKind);
                if (turnKind) {
                  assistantMsg.turnKind = turnKind;
                }
                if (Array.isArray(msg.tool_calls)) {
                  const calls = msg.tool_calls
                    .map(normalizeChatToolCall)
                    .filter((call): call is NonNullable<typeof call> => call !== null);
                  if (calls.length) {
                    assistantMsg.tool_calls = calls;
                  }
                }
                return assistantMsg;
              }
              if (msg.role === "tool") {
                const toolMsg: ChatSessionToolMessage = {
                  role: "tool",
                  content: msg.content,
                  ...meta
                };
                if (typeof msg.tool_call_id === "string" && msg.tool_call_id) {
                  toolMsg.tool_call_id = msg.tool_call_id;
                }
                return toolMsg;
              }
              return null;
            })
            .filter((msg: ChatSessionMessage | null): msg is ChatSessionMessage => msg !== null)
        : [];
      const id = parseConversationId(item?.id);
      if (!id || !messages.length) {
        return null;
      }
      const contextTitle = String(item?.contextTitle || "").trim();
      const contextRef = buildAiContextRef(item?.contextRef || item?.contextSnapshot || item);
      const contextUrl = String(item?.contextUrl || "").trim();
      const danmakuDigest = compactDanmakuDigest(item?.danmakuDigest);
      const normalized: OrdinaryConversation = {
        id,
        kind: "chat",
        title: isGeneralMainStreamId(id)
          ? "通用对话"
          : item?.isVideoContext === false
            ? generalConversationTitle(String(item.title || ""))
            : normalizeConversationTitle(item?.title, contextTitle, contextRef, contextUrl),
        contextKey: resolveConversationStorageKey(item?.contextKey, contextRef, contextUrl),
        contextTitle,
        contextUrl,
        isVideoContext: item?.isVideoContext !== false,
        createdAt: Number(item?.createdAt) || Date.now(),
        updatedAt: Number(item?.updatedAt) || Date.now(),
        contextRef,
        messages,
        ...(item?.transcriptMode === "full" || item?.transcriptMode === "hybrid"
          ? { transcriptMode: item.transcriptMode }
          : {}),
        ...(item?.summaryAnchor &&
        typeof item.summaryAnchor === "object" &&
        isSummaryAnchorValidForMessages(messages, item.summaryAnchor)
          ? { summaryAnchor: { ...item.summaryAnchor } }
          : {}),
        ...(danmakuDigest ? { danmakuDigest } : {})
      };
      return normalized;
    })
    .filter((item): item is OrdinaryConversation | LiveTextToolHistoryEntry => Boolean(item))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  const maxCount = Math.floor(Number(options.maxCount ?? 0));
  if (Number.isFinite(maxCount) && maxCount > 0 && sorted.length > maxCount) {
    const mainStream = sorted.find((entry) => entry.kind === "chat" && isGeneralMainStreamId(entry.id));
    const trimmed = sorted.slice(0, maxCount);
    if (mainStream && !trimmed.includes(mainStream)) {
      return [mainStream, ...trimmed.slice(0, Math.max(0, maxCount - 1))];
    }
    return trimmed;
  }
  return sorted;
}

export { GENERAL_MAIN_STREAM_ID, isGeneralMainStreamId };

export function resolveConversationStorageKey(rawKey: unknown, contextRef: AiContext, contextUrl = ""): string {
  const normalizedRefKey = buildContextKey(contextRef);
  if (normalizedRefKey) {
    return normalizedRefKey;
  }
  const normalizedUrlKey = buildContextKey({ url: contextUrl });
  if (normalizedUrlKey) {
    return normalizedUrlKey;
  }
  return String(rawKey || "").trim();
}

function isChapterItem(value: unknown): value is ChapterItem {
  if (!isRecord(value)) {
    return false;
  }
  return (
    typeof value.title === "string" &&
    typeof value.from === "number" &&
    Number.isFinite(value.from) &&
    (value.to === undefined || (typeof value.to === "number" && Number.isFinite(value.to))) &&
    (value.source === undefined || typeof value.source === "string")
  );
}

export function parseChapterItems(value: unknown): ChapterItem[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  if (value.every(isChapterItem)) {
    return value;
  }
  const items: ChapterItem[] = [];
  for (const raw of value) {
    if (isChapterItem(raw)) {
      items.push(raw);
    }
  }
  return items;
}

export function buildAiContextRef(context: unknown): AiContext {
  const value = context && typeof context === "object" ? (context as Record<string, unknown>) : {};
  const url = String(value.url || "").trim();
  const videoRef = resolveConversationVideoRef(value);
  let site: SiteId;
  let bvid: string;
  let cid: string;
  let aid: string;
  let pageIndex: number;
  let pageTitle: string;
  if (videoRef) {
    switch (videoRef.site) {
      case "youtube": {
        const legacy = toLegacyVideoStoragePair(videoRef);
        site = "youtube";
        bvid = legacy.bvid;
        cid = legacy.cid;
        aid = "";
        pageIndex = 1;
        pageTitle = "";
        break;
      }
      case "bilibili": {
        const legacy = toLegacyVideoStoragePair(videoRef);
        site = "bilibili";
        bvid = legacy.bvid;
        cid = legacy.cid;
        aid = String(value.aid || "").trim();
        pageIndex = Number(value.pageIndex) > 0 ? Number(value.pageIndex) : 1;
        pageTitle = String(value.pageTitle || "").trim();
        break;
      }
      default: {
        const _exhaustive: never = videoRef;
        return _exhaustive;
      }
    }
  } else {
    const explicitSite = resolveExplicitSite(value.site);
    site = explicitSite ?? detectSiteFromUrl(url);
    bvid = String(value.bvid || extractVideoId(url) || "").trim();
    cid = String(value.cid || "").trim();
    aid = site === "youtube" ? "" : String(value.aid || "").trim();
    pageIndex = site === "youtube" ? 1 : (Number(value.pageIndex) > 0 ? Number(value.pageIndex) : 1);
    pageTitle = site === "youtube" ? "" : String(value.pageTitle || "").trim();
  }
  return {
    site,
    title: String(value.title || "").trim(),
    url,
    author: String(value.author || "").trim(),
    uploadDate: String(value.uploadDate || "").trim(),
    bvid,
    cid,
    aid,
    pageIndex,
    pageCount: Number(value.pageCount) > 0 ? Number(value.pageCount) : 0,
    pageTitle,
    subtitleLang: String(value.subtitleLang || "").trim(),
    selectedSubtitleId: String(value.selectedSubtitleId || "").trim(),
    selectedSubtitleUrl: String(value.selectedSubtitleUrl || "").trim(),
    chapters: parseChapterItems(value.chapters),
    isVideoContext: value.isVideoContext !== false
  };
}

export function buildContextPlaceholder(ref: unknown): AiContext | null {
  if (!ref || typeof ref !== "object") {
    return null;
  }
  return {
    ...buildAiContextRef(ref),
    hotComments: []
  };
}

export function generalConversationTitle(firstQuestion: string): string {
  return Array.from(firstQuestion.trim().replace(/\s+/g, " ")).slice(0, 32).join("") || "通用对话";
}

export function buildConversationTitle(context: AiContext | null | undefined): string {
  const rawTitle = String(context?.title || "当前页面").trim() || "当前页面";
  const baseTitle = extractConversationBaseTitle(rawTitle);
  return appendConversationPageSuffix(baseTitle, context || {});
}

export function normalizeConversationTitle(
  title: unknown,
  contextTitle = "",
  contextRef: AiContext | null = null,
  contextUrl = ""
): string {
  const preferredTitle = String(contextTitle || "").trim() || String(title || "").trim();
  const baseTitle = extractConversationBaseTitle(preferredTitle);
  return appendConversationPageSuffix(baseTitle || "历史对话", contextRef || { url: contextUrl });
}

function extractConversationBaseTitle(title: unknown): string {
  const raw = String(title || "").trim();
  if (!raw) {
    return "当前页面";
  }
  const normalizedRaw = raw.replace(/-P\d+$/i, "").trim();
  const parts = normalizedRaw
    .split(/\s+[|｜]\s+|\s+-\s+|\s+[—–]\s+|\s+[·•]\s+|\r?\n+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return parts[0] || normalizedRaw;
}

export function buildConversationTitleDisplay(title: unknown, maxChars = 22): { main: string; suffix: string } {
  const value = String(title || "").trim();
  const match = value.match(/^(.*?)(-P\d+)$/i);
  if (!match) {
    return {
      main: value.length > maxChars ? `${value.slice(0, maxChars)}...` : value,
      suffix: ""
    };
  }

  const suffix = String(match[2] || "").trim();
  const baseTitle = String(match[1] || "").trim();
  const reservedChars = Math.max(suffix.length + 3, 6);
  const availableChars = Math.max(maxChars - reservedChars, 8);
  return {
    main: baseTitle.length > availableChars ? `${baseTitle.slice(0, availableChars)}...` : baseTitle,
    suffix
  };
}

function appendConversationPageSuffix(title: string, context: AiContext | { url?: string }): string {
  const baseTitle = String(title || "").trim() || "历史对话";
  const existingSuffixMatch = baseTitle.match(/-P\d+$/i);
  const cleanTitle = existingSuffixMatch ? baseTitle.replace(/-P\d+$/i, "").trim() : baseTitle;
  const pageSuffix = extractConversationPageSuffix(context);
  return pageSuffix ? `${cleanTitle}${pageSuffix}` : cleanTitle;
}

function extractConversationPageSuffix(
  context: AiContext | { site?: unknown; url?: string; pageIndex?: unknown; page?: unknown }
): string {
  const ref = parseVideoRef(context);
  let site: SiteId;
  if (ref) {
    switch (ref.site) {
      case "youtube":
        site = "youtube";
        break;
      case "bilibili":
        site = "bilibili";
        break;
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  } else {
    site = normalizeSiteId(context?.site ?? detectSiteFromUrl(context?.url));
  }
  if (site === "youtube") {
    return "";
  }
  const page = "page" in context ? context.page : undefined;
  const pageIndex = Number(context?.pageIndex || page || 0) || extractPageIndexFromUrl(context?.url || "");
  return pageIndex > 1 ? `-P${pageIndex}` : "";
}

export function generateConversationId(): ConversationId {
  const id = `conv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  if (!isConversationId(id)) {
    throw new Error("Invalid generated conversation id");
  }
  return id;
}

export function formatConversationTimestamp(value: unknown): string {
  const date = new Date(Number(value) || Date.now());
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

export function hasSummaryTurn(messages: readonly ChatSessionMessage[]): boolean {
  return messages.some(
    (message) => message.role === "assistant" && message.turnKind === "player-ai"
  );
}

export function hasCompletedSummaryTurn(messages: readonly ChatSessionMessage[]): boolean {
  return messages.some(
    (message) =>
      message.role === "assistant" &&
      message.turnKind === "player-ai" &&
      message.stopped !== true &&
      message.content.trim().length > 0
  );
}

export function doesConversationMatchCurrentContext(
  conversation: { kind?: unknown; contextKey?: unknown; contextRef?: unknown; contextUrl?: unknown } | null | undefined,
  currentRef: AiContext | null | undefined,
  targetContextKey = ""
): boolean {
  if (!conversation || hasLiveTextToolHistoryKind(conversation)) {
    return false;
  }
  const normalizedConversationKey = resolveConversationStorageKey(
    conversation.contextKey,
    buildAiContextRef(conversation.contextRef),
    String(conversation.contextUrl || "")
  );
  const normalizedTargetKey = String(targetContextKey || buildContextKey(currentRef)).trim();
  if (normalizedConversationKey && normalizedTargetKey && normalizedConversationKey === normalizedTargetKey) {
    return true;
  }

  const conversationRef = buildAiContextRef(conversation.contextRef);
  const conversationUrl = String(conversation.contextUrl || conversationRef.url || "").trim();
  const currentUrl = String(currentRef?.url || "").trim();
  if (conversationUrl && currentUrl) {
    if (doesTabMatchContextUrl(currentUrl, conversationUrl)) {
      return true;
    }
    const currentId = extractVideoIdentity(currentUrl);
    const targetId = extractVideoIdentity(conversationUrl);
    if (currentId?.site === "bilibili" && targetId?.site === "bilibili") {
      if (
        currentId.kind === "ugc" &&
        targetId.kind === "ugc-av" &&
        currentId.page === targetId.page &&
        String(currentRef?.aid || "").trim() === targetId.aid
      ) {
        return true;
      }
      if (
        currentId.kind === "ugc-av" &&
        targetId.kind === "ugc" &&
        currentId.page === targetId.page &&
        String(conversationRef.aid || "").trim() === currentId.aid
      ) {
        return true;
      }
    }
  }
  return false;
}

type UrlVideoIdentity =
  | { readonly site: "youtube"; readonly ref: YoutubeVideoRef }
  | { readonly site: "bilibili"; readonly kind: "ugc"; readonly bvid: Bvid; readonly page: number }
  | { readonly site: "bilibili"; readonly kind: "ugc-av"; readonly aid: string; readonly page: number }
  | { readonly site: "bilibili"; readonly kind: "episode"; readonly key: string }
  | { readonly site: "bilibili"; readonly kind: "season"; readonly mediaKind: "bangumi" | "cheese"; readonly seasonId: string };

export function doesTabMatchContextUrl(tabUrl: unknown, targetUrl: unknown): boolean {
  const current = extractVideoIdentity(tabUrl);
  const target = extractVideoIdentity(targetUrl);
  if (!current || !target) {
    return String(tabUrl || "").trim() === String(targetUrl || "").trim();
  }
  switch (current.site) {
    case "youtube":
      return target.site === "youtube" && current.ref.videoId === target.ref.videoId;
    case "bilibili": {
      if (target.site !== "bilibili") {
        return false;
      }
      if (current.kind === "episode" && target.kind === "episode") {
        return current.key === target.key;
      }
      if (current.kind === "season" && target.kind === "season") {
        return current.mediaKind === target.mediaKind && current.seasonId === target.seasonId;
      }
      if (current.kind === "ugc" && target.kind === "ugc") {
        return current.bvid === target.bvid && current.page === target.page;
      }
      if (current.kind === "ugc-av" && target.kind === "ugc-av") {
        return current.aid === target.aid && current.page === target.page;
      }
      if (current.kind === "ugc" && target.kind === "ugc-av") {
        return current.page === target.page && avToBvid(target.aid) === current.bvid;
      }
      if (current.kind === "ugc-av" && target.kind === "ugc") {
        return current.page === target.page && avToBvid(current.aid) === target.bvid;
      }
      return false;
    }
    default: {
      const _exhaustive: never = current;
      return _exhaustive;
    }
  }
}

function extractVideoIdentity(url: unknown): UrlVideoIdentity | null {
  const text = String(url || "").trim();
  const site = detectSiteFromUrl(text);
  if (site === "youtube") {
    const ytRef = createYoutubeVideoRef(extractYoutubeVideoId(text));
    return ytRef ? { site: "youtube", ref: ytRef } : null;
  }
  const parsed = parseBiliUrlTarget(text);
  if (!parsed) {
    return null;
  }
  switch (parsed.kind) {
    case "bangumi":
    case "cheese":
      if (parsed.targetType === "ep") {
        const key = encodeBiliEpisodeStorageKey(parsed.kind, parsed.id);
        return key ? { site: "bilibili", kind: "episode", key } : null;
      }
      return { site: "bilibili", kind: "season", mediaKind: parsed.kind, seasonId: parsed.id };
    case "ugc": {
      const bvid = parseBvid(parsed.bvid);
      if (!bvid) {
        return null;
      }
      return {
        site: "bilibili",
        kind: "ugc",
        bvid,
        page: parsed.pageIndex ?? extractPageIndexFromUrl(text)
      };
    }
    case "ugc-av":
      return {
        site: "bilibili",
        kind: "ugc-av",
        aid: parsed.aid,
        page: parsed.pageIndex ?? extractPageIndexFromUrl(text)
      };
    default: {
      const _exhaustive: never = parsed;
      return _exhaustive;
    }
  }
}
