import type {
  ChatSessionMessage,
  ChatSessionUserMessage,
  ConversationSummaryAnchor,
  GeneralPageAnchor,
  GeneralSegmentBoundary,
  GeneralSegmentBoundaryReason
} from "./conversation-types.js";
import { isSummaryPrefixValid, type HistoryItem } from "./compaction.js";

export const GENERAL_SEGMENT_TIMEOUT_MS = 30 * 60_000;
export const GENERAL_CONTINUATION_MAX_GAP_MS = 4 * 60 * 60_000;
export const LEGACY_GENERAL_SEGMENT_ID = "legacy";

const CONTINUATION_CUES_ZH =
  /(?:刚才|上面|上一条|上一段|前一条|继续|接着|再详细|详细说说|展开说说|换个方式|换种说法|对比一下|比较一下|总结一下上面|基于上面|结合上面|它|这个|那个|后者|前者)/u;
const CONTINUATION_CUES_EN =
  /\b(?:above|earlier|previous|continue|go on|elaborate|compare|contrast|that one|this one|the former|the latter|as mentioned)\b/iu;

export function normalizeGeneralPageAnchor(
  input: { url?: unknown; title?: unknown; origin?: unknown } | null | undefined
): GeneralPageAnchor | undefined {
  if (!input) return undefined;
  const rawUrl = typeof input.url === "string" ? input.url.trim() : "";
  const rawTitle = typeof input.title === "string" ? input.title.trim().slice(0, 120) : "";
  const rawOrigin = typeof input.origin === "string" ? input.origin.trim() : "";
  if (!rawUrl && !rawOrigin) return undefined;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      if (parsed.protocol === "file:") {
        return { origin: "file:", url: "", title: rawTitle || parsed.pathname.split("/").pop() || "本地文件" };
      }
      return undefined;
    }
    const cleanUrl = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "") || parsed.origin;
    return {
      origin: parsed.origin,
      url: cleanUrl,
      title: rawTitle || parsed.hostname
    };
  } catch {
    const cleanUrl = rawUrl.split(/[?#]/, 1)[0]?.trim() ?? "";
    if (!cleanUrl && !rawOrigin) return undefined;
    return {
      origin: rawOrigin,
      url: cleanUrl,
      title: rawTitle || rawOrigin
    };
  }
}

export function anchorHostLabel(anchor: GeneralPageAnchor | undefined): string {
  if (!anchor) return "";
  if (anchor.origin === "file:") return anchor.title || "本地文件";
  const candidate = anchor.url || anchor.origin;
  try {
    return new URL(candidate).hostname.replace(/^www\./, "");
  } catch {
    return anchor.title || anchor.origin;
  }
}

export function hasContinuationCue(userText: string): boolean {
  const text = userText.trim();
  if (!text) return false;
  return CONTINUATION_CUES_ZH.test(text) || CONTINUATION_CUES_EN.test(text);
}

export function getMessageSegmentId(message: Pick<ChatSessionMessage, "segmentId"> | null | undefined): string {
  const id = typeof message?.segmentId === "string" ? message.segmentId.trim() : "";
  return id || LEGACY_GENERAL_SEGMENT_ID;
}

export function findLatestSegmentId(messages: readonly ChatSessionMessage[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg) continue;
    return getMessageSegmentId(msg);
  }
  return undefined;
}

export function extractSegmentMessages<T extends { segmentId?: string }>(
  messages: readonly T[],
  segmentId: string | undefined
): T[] {
  if (!messages.length || !segmentId) return [];
  return messages.filter((msg) => getMessageSegmentId(msg) === segmentId);
}

export function restoreGeneralSegments<T extends HistoryItem>(messages: readonly T[]): T[] {
  let segmentId = LEGACY_GENERAL_SEGMENT_ID;
  return messages.map(message => {
    if (!message || typeof message !== "object") return message;
    const explicit = typeof message.segmentId === "string" ? message.segmentId.trim() : "";
    if (message.role === "user") segmentId = explicit || LEGACY_GENERAL_SEGMENT_ID;
    return explicit ? message : { ...message, segmentId };
  });
}

export function generalSegmentAnchor(
  messages: readonly HistoryItem[], segmentId: string, anchor: ConversationSummaryAnchor | null | undefined
): ConversationSummaryAnchor | undefined {
  return anchor && isSummaryPrefixValid(extractSegmentMessages(messages, segmentId), anchor) ? anchor : undefined;
}

export function migrateGeneralAnchor(
  messages: readonly HistoryItem[], anchor: ConversationSummaryAnchor | null | undefined
) {
  if (!isSummaryPrefixValid(messages, anchor)) return;
  const segmentId = getMessageSegmentId(messages[0]);
  if (messages.slice(0, anchor.coveredMessageCount).some(message => getMessageSegmentId(message) !== segmentId)) return;
  return { segmentId, anchor };
}

function findLastTimestamp(messages: readonly ChatSessionMessage[]): number | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const ts = messages[i]?.createdAt;
    if (typeof ts === "number" && Number.isFinite(ts) && ts > 0) return ts;
  }
  return undefined;
}

function findLastUserAnchor(messages: readonly ChatSessionMessage[]): GeneralPageAnchor | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (msg?.role === "user" && msg.pageAnchor) return msg.pageAnchor;
  }
  return undefined;
}

function anchorsDiffer(prev: GeneralPageAnchor | undefined, next: GeneralPageAnchor | undefined): boolean {
  if (!prev || !next) return false;
  if (prev.origin && next.origin && prev.origin !== next.origin) return true;
  if (prev.url && next.url && prev.url !== next.url) return true;
  return false;
}

export interface ResolveGeneralSegmentInput {
  currentSegmentMessages: readonly ChatSessionMessage[];
  activeSegmentId?: string;
  nextPageAnchor?: GeneralPageAnchor;
  userText: string;
  hasQuote?: boolean;
  nowMs?: number;
  forceNewReason?: Extract<GeneralSegmentBoundaryReason, "manual" | "parallel-window">;
  createSegmentId?: () => string;
}

export interface GeneralSegmentDecision {
  segmentId: string;
  isNewSegment: boolean;
  boundary?: GeneralSegmentBoundary;
  activeHistory: ChatSessionMessage[];
}

function buildBoundary(
  reason: GeneralSegmentBoundaryReason,
  nowMs: number,
  nextPageAnchor?: GeneralPageAnchor
): GeneralSegmentBoundary {
  const host = anchorHostLabel(nextPageAnchor);
  const label =
    reason === "url-change"
      ? host || "新网页"
      : reason === "timeout"
        ? host || "新话题"
        : reason === "parallel-window"
          ? host || "并行窗口"
          : host || "手动新起一段";
  return { reason, label, createdAt: nowMs };
}

export function resolveGeneralSegmentDecision(input: ResolveGeneralSegmentInput): GeneralSegmentDecision {
  const nowMs = typeof input.nowMs === "number" && Number.isFinite(input.nowMs) ? Math.floor(input.nowMs) : Date.now();
  const makeId = input.createSegmentId ?? (() => `seg_${nowMs}_${Math.random().toString(36).slice(2, 8)}`);
  const existing = [...input.currentSegmentMessages];

  if (input.forceNewReason) {
    const segmentId = makeId();
    return {
      segmentId,
      isNewSegment: true,
      boundary: buildBoundary(input.forceNewReason, nowMs, input.nextPageAnchor),
      activeHistory: []
    };
  }

  if (!input.activeSegmentId || existing.length === 0) {
    const segmentId = input.activeSegmentId || makeId();
    return {
      segmentId,
      isNewSegment: existing.length === 0,
      ...(existing.length === 0 && input.nextPageAnchor
        ? { boundary: buildBoundary("url-change", nowMs, input.nextPageAnchor) }
        : {}),
      activeHistory: existing
    };
  }

  const lastTs = findLastTimestamp(existing);
  const elapsed = lastTs !== undefined ? Math.max(0, nowMs - lastTs) : 0;
  const continuation = Boolean(input.hasQuote) ||
    (hasContinuationCue(input.userText) && elapsed <= GENERAL_CONTINUATION_MAX_GAP_MS);

  if (continuation) {
    return {
      segmentId: input.activeSegmentId,
      isNewSegment: false,
      activeHistory: existing
    };
  }

  const lastAnchor = findLastUserAnchor(existing);
  if (anchorsDiffer(lastAnchor, input.nextPageAnchor)) {
    return {
      segmentId: makeId(),
      isNewSegment: true,
      boundary: buildBoundary("url-change", nowMs, input.nextPageAnchor),
      activeHistory: []
    };
  }

  if (lastTs !== undefined && elapsed >= GENERAL_SEGMENT_TIMEOUT_MS) {
    return {
      segmentId: makeId(),
      isNewSegment: true,
      boundary: buildBoundary("timeout", nowMs, input.nextPageAnchor),
      activeHistory: []
    };
  }

  return {
    segmentId: input.activeSegmentId,
    isNewSegment: false,
    activeHistory: existing
  };
}

export function formatSegmentBoundaryLabel(boundary: GeneralSegmentBoundary | undefined): string {
  if (!boundary) return "";
  switch (boundary.reason) {
    case "url-change":
      return boundary.label ? `已切换至 ${boundary.label}` : "新网页话题";
    case "timeout":
      return boundary.label && boundary.label !== "新话题" ? `新话题 · ${boundary.label}` : "新话题";
    case "parallel-window":
      return boundary.label && boundary.label !== "并行窗口" ? `新窗口 · ${boundary.label}` : "新窗口话题";
    case "manual":
      return boundary.label && boundary.label !== "手动新起一段" ? `新起一段 · ${boundary.label}` : "新起一段";
    default: {
      const _exhaustive: never = boundary.reason;
      return _exhaustive;
    }
  }
}

export function stampSegmentOnMessages(
  messages: readonly ChatSessionMessage[],
  segmentId: string,
  nowMs: number,
  boundary?: GeneralSegmentBoundary,
  pageAnchor?: GeneralPageAnchor
): ChatSessionMessage[] {
  let stampedFirstUser = false;
  return messages.map((msg) => {
    const base: ChatSessionMessage = {
      ...msg,
      segmentId: msg.segmentId || segmentId,
      createdAt: msg.createdAt ?? nowMs
    };
    if (base.role === "user" && !stampedFirstUser) {
      stampedFirstUser = true;
      const userMsg: ChatSessionUserMessage = {
        ...base,
        ...(boundary && !base.segmentBoundary ? { segmentBoundary: boundary } : {}),
        ...(pageAnchor && !base.pageAnchor ? { pageAnchor } : {})
      };
      return userMsg;
    }
    return base;
  });
}

export interface AppendGeneralTurnOptions {
  replaceMessageId?: string;
}

export function historyBeforeGeneralReplacement<T extends { segmentId?: string }>(
  existing: readonly T[], index: number
): T[] {
  const replaced = getMessageSegmentId(existing[index]);
  return existing.filter((message, i) => i < index || getMessageSegmentId(message) !== replaced);
}

export function appendGeneralTurnMessages<T extends { id?: string; segmentId?: string }>(
  existing: readonly T[],
  turnMessages: readonly T[],
  options: AppendGeneralTurnOptions = {}
): T[] {
  if (!turnMessages.length) return [...existing];
  const replaceId = options.replaceMessageId?.trim();
  if (replaceId) {
    const idx = existing.findIndex((msg) => msg.id === replaceId);
    if (idx >= 0) {
      return [...historyBeforeGeneralReplacement(existing, idx), ...turnMessages];
    }
  }
  const existingIds = new Set(existing.map((msg) => msg.id).filter((id): id is string => Boolean(id)));
  const fresh = turnMessages.filter((msg) => !msg.id || !existingIds.has(msg.id));
  return [...existing, ...fresh];
}

export function isGeneralNewSegmentCommand(input: string): boolean {
  return /^\/new$/iu.test(input.trim());
}

export function shouldAutoStartNewGeneralSegmentOnOpen(
  messages: readonly ChatSessionMessage[],
  activeSegmentId: string | undefined,
  nowMs = Date.now(),
  options: { reopened?: boolean } = {}
): boolean {
  if (!messages.length || !activeSegmentId) return false;
  const segmentMessages = extractSegmentMessages(messages, activeSegmentId);
  if (!segmentMessages.length) return false;
  const lastTs = findLastTimestamp(segmentMessages);
  if (lastTs !== undefined && Math.max(0, nowMs - lastTs) >= GENERAL_SEGMENT_TIMEOUT_MS) {
    return true;
  }
  if (options.reopened) {
    for (let i = segmentMessages.length - 1; i >= 0; i -= 1) {
      const role = segmentMessages[i]?.role;
      if (role === "assistant") return true;
      if (role === "user") return false;
    }
  }
  return false;
}

export interface GeneralSegmentCard {
  segmentId: string;
  title: string;
  summary: string;
  createdAt: number;
  updatedAt: number;
  dateKey: string;
  dateLabel: string;
  messageCount: number;
  thumbnailDataUrl?: string;
  pageAnchor?: GeneralPageAnchor;
  searchText: string;
}

export interface GeneralSegmentDateGroup {
  dateKey: string;
  dateLabel: string;
  cards: GeneralSegmentCard[];
}

function cleanSnippetText(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|>\s+)/gm, "")
    .replace(/[*_~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function extractCardTitle(msg: ChatSessionUserMessage | undefined, anchor: GeneralPageAnchor | undefined): string {
  const raw = (msg?.userInput ?? msg?.content ?? "").trim();
  const firstLine = raw.split(/\r?\n/, 1)[0] ?? "";
  const cleaned = cleanSnippetText(firstLine);
  if (cleaned) return cleaned.slice(0, 48);
  if (anchor?.title?.trim()) return anchor.title.trim().slice(0, 48);
  return "通用对话";
}

function extractCardSummary(assistantMessages: readonly ChatSessionMessage[]): string {
  for (const msg of assistantMessages) {
    if (msg.role !== "assistant" || typeof msg.content !== "string") continue;
    const cleaned = cleanSnippetText(msg.content);
    if (cleaned) return cleaned.slice(0, 96);
  }
  return "";
}

function extractCardThumbnail(messages: readonly ChatSessionMessage[]): string | undefined {
  for (const msg of messages) {
    if (msg.role !== "user" || !Array.isArray(msg.images)) continue;
    for (const img of msg.images) {
      if (img && typeof img.mime === "string" && typeof img.data === "string" && img.mime && img.data) {
        return `data:${img.mime};base64,${img.data}`;
      }
    }
  }
  return undefined;
}

export function formatGeneralDateKey(ts: number): string {
  const d = new Date(Number.isFinite(ts) && ts > 0 ? ts : Date.now());
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function formatGeneralDateLabel(ts: number, nowMs = Date.now()): string {
  const target = new Date(Number.isFinite(ts) && ts > 0 ? ts : nowMs);
  const now = new Date(nowMs);
  const targetStart = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const diffDays = Math.round((todayStart - targetStart) / 86_400_000);
  if (diffDays === 0) return "今天";
  if (diffDays === 1) return "昨天";
  if (target.getFullYear() === now.getFullYear()) {
    return `${target.getMonth() + 1}月${target.getDate()}日`;
  }
  return `${target.getFullYear()}年${target.getMonth() + 1}月${target.getDate()}日`;
}

export interface BuildGeneralSegmentCardsOptions {
  excludeSegmentIds?: ReadonlySet<string>;
  nowMs?: number;
}

export function buildGeneralSegmentCards(
  messages: readonly ChatSessionMessage[],
  options: BuildGeneralSegmentCardsOptions = {}
): GeneralSegmentCard[] {
  const nowMs = typeof options.nowMs === "number" && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const grouped = new Map<string, ChatSessionMessage[]>();
  const order: string[] = [];
  for (const msg of messages) {
    if (!msg) continue;
    const segId = getMessageSegmentId(msg);
    if (options.excludeSegmentIds?.has(segId)) continue;
    let list = grouped.get(segId);
    if (!list) {
      list = [];
      grouped.set(segId, list);
      order.push(segId);
    }
    list.push(msg);
  }

  const cards: GeneralSegmentCard[] = [];
  for (const segmentId of order) {
    const list = grouped.get(segmentId);
    if (!list || !list.length) continue;
    let firstUser: ChatSessionUserMessage | undefined;
    let pageAnchor: GeneralPageAnchor | undefined;
    let createdAt = Number.POSITIVE_INFINITY;
    let updatedAt = 0;
    let messageCount = 0;
    const searchParts: string[] = [];

    for (const msg of list) {
      const ts = typeof msg.createdAt === "number" && Number.isFinite(msg.createdAt) && msg.createdAt > 0
        ? msg.createdAt
        : 0;
      if (ts > 0) {
        createdAt = Math.min(createdAt, ts);
        updatedAt = Math.max(updatedAt, ts);
      }
      if (msg.role === "user") {
        messageCount += 1;
        if (!firstUser) firstUser = msg;
        if (!pageAnchor && msg.pageAnchor) pageAnchor = msg.pageAnchor;
        if (msg.userInput) searchParts.push(msg.userInput);
        if (typeof msg.content === "string" && msg.content) searchParts.push(msg.content);
      } else if (msg.role === "assistant") {
        messageCount += 1;
        if (typeof msg.content === "string" && msg.content) searchParts.push(msg.content);
      }
    }
    if (messageCount === 0) continue;
    const resolvedCreatedAt = Number.isFinite(createdAt) ? createdAt : (updatedAt || nowMs);
    const resolvedUpdatedAt = updatedAt || resolvedCreatedAt;
    const title = extractCardTitle(firstUser, pageAnchor);
    const summary = extractCardSummary(list);
    const thumbnailDataUrl = extractCardThumbnail(list);
    if (pageAnchor?.title) searchParts.push(pageAnchor.title);
    if (pageAnchor?.url) searchParts.push(pageAnchor.url);
    cards.push({
      segmentId,
      title,
      summary,
      createdAt: resolvedCreatedAt,
      updatedAt: resolvedUpdatedAt,
      dateKey: formatGeneralDateKey(resolvedCreatedAt),
      dateLabel: formatGeneralDateLabel(resolvedCreatedAt, nowMs),
      messageCount,
      ...(thumbnailDataUrl ? { thumbnailDataUrl } : {}),
      ...(pageAnchor ? { pageAnchor } : {}),
      searchText: `${title}\n${summary}\n${searchParts.join("\n")}`.toLowerCase()
    });
  }

  cards.sort((a, b) => a.createdAt - b.createdAt || a.updatedAt - b.updatedAt);
  return cards;
}

export function filterGeneralSegmentCards(
  cards: readonly GeneralSegmentCard[],
  query: string
): GeneralSegmentCard[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [...cards];
  return cards.filter((card) => terms.every((term) => card.searchText.includes(term)));
}

export function groupGeneralSegmentCardsByDate(
  cards: readonly GeneralSegmentCard[]
): GeneralSegmentDateGroup[] {
  const groups: GeneralSegmentDateGroup[] = [];
  const byKey = new Map<string, GeneralSegmentDateGroup>();
  for (const card of cards) {
    let group = byKey.get(card.dateKey);
    if (!group) {
      group = { dateKey: card.dateKey, dateLabel: card.dateLabel, cards: [] };
      byKey.set(card.dateKey, group);
      groups.push(group);
    }
    group.cards.push(card);
  }
  return groups;
}

export function removeGeneralSegmentMessages<T extends { id?: string; segmentId?: string }>(
  messages: readonly T[],
  segmentId: string
): { messages: T[]; removedIds: string[] } {
  const target = segmentId.trim();
  if (!target) return { messages: [...messages], removedIds: [] };
  const kept: T[] = [];
  const removedIds: string[] = [];
  for (const msg of messages) {
    if (getMessageSegmentId(msg) === target) {
      if (msg.id) removedIds.push(msg.id);
    } else {
      kept.push(msg);
    }
  }
  return { messages: kept, removedIds };
}

export interface LegacyGeneralConversationInput {
  id: string;
  createdAt?: number;
  updatedAt?: number;
  messages: readonly ChatSessionMessage[];
}

export function mergeLegacyGeneralConversations(
  mainMessages: readonly ChatSessionMessage[],
  legacyConversations: readonly LegacyGeneralConversationInput[]
): { messages: ChatSessionMessage[]; migratedIds: string[] } {
  if (!legacyConversations.length) {
    return { messages: [...mainMessages], migratedIds: [] };
  }
  const existingSegments = new Set(mainMessages.map((msg) => getMessageSegmentId(msg)));
  const existingIds = new Set(mainMessages.map((msg) => msg.id).filter((id): id is string => Boolean(id)));
  const migratedBlocks: { createdAt: number; messages: ChatSessionMessage[] }[] = [];
  const migratedIds: string[] = [];

  const sortedLegacy = [...legacyConversations].sort(
    (a, b) => (a.createdAt ?? a.updatedAt ?? 0) - (b.createdAt ?? b.updatedAt ?? 0)
  );

  for (const legacy of sortedLegacy) {
    const segId = legacy.id.trim();
    if (!segId) continue;
    migratedIds.push(segId);
    if (existingSegments.has(segId) || !legacy.messages.length) continue;
    const baseTs = legacy.createdAt || legacy.updatedAt || Date.now();
    const stamped: ChatSessionMessage[] = [];
    for (let i = 0; i < legacy.messages.length; i += 1) {
      const msg = legacy.messages[i];
      if (!msg) continue;
      if (msg.id && existingIds.has(msg.id)) continue;
      const msgId = msg.id || `migrated_${segId}_${i}`;
      existingIds.add(msgId);
      stamped.push({
        ...msg,
        id: msgId,
        segmentId: segId,
        createdAt: typeof msg.createdAt === "number" && msg.createdAt > 0 ? msg.createdAt : baseTs + i
      });
    }
    if (stamped.length) {
      existingSegments.add(segId);
      const firstTs = stamped[0]?.createdAt ?? baseTs;
      migratedBlocks.push({ createdAt: firstTs, messages: stamped });
    }
  }

  if (!migratedBlocks.length) {
    return { messages: [...mainMessages], migratedIds };
  }

  const legacyFlat = migratedBlocks.flatMap((block) => block.messages);
  return {
    messages: [...legacyFlat, ...mainMessages],
    migratedIds
  };
}
