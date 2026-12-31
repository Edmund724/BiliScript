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
