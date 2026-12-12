import { parseBvid } from "@biliscript/core/shared/brand";
import { decodeBiliEpisodeStorageKey } from "../shared/site.js";
import { toReadableText } from "@biliscript/core/shared/error-helpers";
import { hasOutlineTimestampLine } from "@biliscript/core/shared/chapter-outline";
import {
  normalizeCommentDedupeText,
  rankHotComments
} from "@biliscript/core/shared/community-context";
import type {
  HotComment,
  HotCommentSubReply,
  HotCommentsResult,
  HotCommentsStatus
} from "@biliscript/core/shared/video-dto";

export type {
  HotComment,
  HotCommentSubReply,
  HotCommentsResult,
  HotCommentsStatus
} from "@biliscript/core/shared/video-dto";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function makeSubReply(uname: unknown, message: string, isAuthor: boolean): HotCommentSubReply {
  return {
    uname: String(uname || "匿名").trim() || "匿名",
    message,
    ...(isAuthor ? { isAuthor: true } : {})
  };
}

function normalizeSubReplies(raw: unknown): HotCommentSubReply[] {
  if (!Array.isArray(raw)) return [];
  const out: HotCommentSubReply[] = [];
  for (const item of raw) {
    const r = asRecord(item);
    const m = String(r?.message ?? "").trim();
    if (r && m) out.push(makeSubReply(r.uname, m, r.isAuthor === true));
  }
  return out;
}

export function normalizeHotComments(comments: unknown, limit = 20): HotComment[] {
  if (!Array.isArray(comments)) {
    return [];
  }
  const safeLimit = Math.max(0, Math.floor(Number(limit) || 0));
  if (!safeLimit) {
    return [];
  }

  return comments
    .map((rawItem) => {
      const item = asRecord(rawItem);
      const subMessages = Array.isArray(item?.subMessages)
        ? item.subMessages
            .map((sub) => String(sub ?? "").trim())
            .filter(Boolean)
        : [];
      const subReplies = normalizeSubReplies(item?.subReplies);
      const normalized: HotComment = {
        uname: String(item?.uname || "匿名").trim() || "匿名",
        like: Number(item?.like || 0) || 0,
        message: String(item?.message || "").trim()
      };
      if (subMessages.length) {
        normalized.subMessages = subMessages;
      }
      if (subReplies.length) {
        normalized.subReplies = subReplies;
      }
      if (item?.pinned === true) {
        normalized.pinned = true;
      }
      if (item?.highSignal === true) {
        normalized.highSignal = true;
      }
      if (item?.isAuthor === true) {
        normalized.isAuthor = true;
      }
      return normalized;
    })
    .filter((item) => item.message)
    .slice(0, safeLimit);
}

function toReplyList(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter(isRecord);
  }
  return isRecord(value) ? [value] : [];
}

function replyRpidKey(item: Record<string, unknown>): string | null {
  const rpid = item.rpid;
  if (typeof rpid === "number" && Number.isFinite(rpid)) {
    return String(rpid);
  }
  if (typeof rpid === "string" && rpid) {
    return rpid;
  }
  return null;
}

function replyContentMessage(item: Record<string, unknown>): string {
  return String(asRecord(item.content)?.message || "").trim();
}

function replySenderMid(item: Record<string, unknown>): string {
  return normalizePositiveNumericId(item.mid) || normalizePositiveNumericId(asRecord(item.member)?.mid);
}

export function resolveReplyAuthorMid(payload: unknown, authorMid?: string | number): string {
  return normalizePositiveNumericId(authorMid) || normalizePositiveNumericId(asRecord(asRecord(asRecord(payload)?.data)?.upper)?.mid);
}

function toSubReplyEntry(item: Record<string, unknown>, authorMid: string): HotCommentSubReply | null {
  const m = replyContentMessage(item);
  return m ? makeSubReply(asRecord(item.member)?.uname, m, Boolean(authorMid && replySenderMid(item) === authorMid)) : null;
}

function extractPartitionedReplyItems(payload: unknown): {
  pinned: Record<string, unknown>[];
  replies: Record<string, unknown>[];
} {
  const data = asRecord(asRecord(payload)?.data);
  const top = asRecord(data?.top);
  const upper = asRecord(data?.upper);
  const directTop = top && replyContentMessage(top) ? [top] : [];

  const rawPinned: Record<string, unknown>[] = [
    ...toReplyList(top?.upper),
    ...toReplyList(upper?.top),
    ...directTop,
    ...toReplyList(data?.top_replies)
  ];
  const rawReplies = toReplyList(data?.replies);

  const seenRpid = new Set<string>();
  const seenTextAll = new Set<string>();
  const seenTextNoRpid = new Set<string>();

  const collectDeduped = (
    items: Record<string, unknown>[],
    target: Record<string, unknown>[]
  ): void => {
    for (const item of items) {
      const message = replyContentMessage(item);
      const normText = normalizeCommentDedupeText(message);
      if (!normText) {
        continue;
      }
      const key = replyRpidKey(item);
      if (key !== null) {
        if (seenRpid.has(key) || seenTextNoRpid.has(normText)) {
          continue;
        }
        seenRpid.add(key);
        seenTextAll.add(normText);
      } else {
        if (seenTextAll.has(normText)) {
          continue;
        }
        seenTextAll.add(normText);
        seenTextNoRpid.add(normText);
      }
      target.push(item);
    }
  };

  const pinned: Record<string, unknown>[] = [];
  const replies: Record<string, unknown>[] = [];
  collectDeduped(rawPinned, pinned);
  collectDeduped(rawReplies, replies);
  return { pinned, replies };
}

function mergedReplyItems(payload: unknown): Record<string, unknown>[] {
  const { pinned, replies } = extractPartitionedReplyItems(payload);
  return [...pinned, ...replies];
}

export function subReplyRootIds(payload: unknown): (number | string)[] {
  return mergedReplyItems(payload)
    .filter((item) => hasOutlineTimestampLine(replyContentMessage(item)))
    .map((item) => item.rpid)
    .filter((rpid): rpid is number | string => typeof rpid === "number" || (typeof rpid === "string" && !!rpid));
}

export function highLikedReplyRootIds(payload: unknown, limit = 5): (number | string)[] {
  return mergedReplyItems(payload)
    .filter((item) => Number(item.like) > 0)
    .sort((a, b) => Number(b.like || 0) - Number(a.like || 0))
    .slice(0, limit)
    .map((item) => item.rpid)
    .filter((rpid): rpid is number | string => typeof rpid === "number" || (typeof rpid === "string" && !!rpid));
}

export function subReplyMessages(payload: unknown): string[] {
  return subReplyEntries(payload).map((e) => e.message);
}

export function subReplyEntries(payload: unknown, authorMid?: string | number): HotCommentSubReply[] {
  const mid = normalizePositiveNumericId(authorMid);
  return toReplyList(asRecord(asRecord(payload)?.data)?.replies)
    .map((item) => toSubReplyEntry(item, mid))
    .filter((entry): entry is HotCommentSubReply => entry !== null);
}

export interface SubReplyInput {
  root: number | string;
  messages: string[];
  entries?: HotCommentSubReply[];
}

export interface MergeHotCommentsOptions {
  authorMid?: string | number;
}

export function mergeHotCommentsFromPayload(
  payload: unknown,
  limit = 20,
  subReplies: SubReplyInput[] = [],
  options: MergeHotCommentsOptions = {}
): HotComment[] {
  const safeLimit = Math.max(0, Math.floor(Number(limit) || 0));
  if (!safeLimit) return [];

  const resolvedAuthorMid = resolveReplyAuthorMid(payload, options.authorMid);
  const subByKey = new Map<string, string[]>();
  const subEntriesByKey = new Map<string, HotCommentSubReply[]>();
  for (const sub of subReplies) {
    const rootKey = String(sub.root);
    const messages = (Array.isArray(sub?.messages) ? sub.messages : []).map((m) => String(m ?? "").trim()).filter(Boolean);
    if (messages.length) subByKey.set(rootKey, messages);
    if (Array.isArray(sub?.entries) && sub.entries.length) subEntriesByKey.set(rootKey, sub.entries);
  }

  const toRawComment = (item: Record<string, unknown>) => {
    const key = replyRpidKey(item);
    const subMessages = key !== null ? subByKey.get(key) : undefined;
    const fetched = key !== null ? subEntriesByKey.get(key) : undefined;
    const inline = toReplyList(item.replies)
      .map((child) => toSubReplyEntry(child, resolvedAuthorMid))
      .filter((e): e is HotCommentSubReply => e !== null);
    const mergedEntries = fetched?.length
      ? [...fetched, ...inline.filter((e) => !fetched.some((f) => f.message === e.message))]
      : inline;
    return {
      uname: asRecord(item.member)?.uname || "匿名",
      like: item.like || 0,
      message: replyContentMessage(item),
      ...(subMessages ? { subMessages } : {}),
      ...(mergedEntries.length ? { subReplies: mergedEntries } : {}),
      ...(resolvedAuthorMid && replySenderMid(item) === resolvedAuthorMid ? { isAuthor: true } : {})
    };
  };

  const { pinned, replies } = extractPartitionedReplyItems(payload);
  return rankHotComments(
    normalizeHotComments(pinned.map(toRawComment), pinned.length),
    normalizeHotComments(replies.map(toRawComment), safeLimit)
  );
}

export interface SubtitleInfoRequest {
  source: string;
  url: string;
}

function normalizePositiveNumericId(value: unknown): string {
  const digits = String(value ?? "").trim();
  return /^[1-9]\d*$/.test(digits) ? digits : "";
}

export function buildSubtitleInfoRequests({
  bvid,
  cid,
  aid,
  epId
}: {
  bvid?: string | number;
  cid?: string | number;
  aid?: string | number;
  epId?: string | number;
}): SubtitleInfoRequest[] {
  const rawBvid = String(bvid ?? "").trim();
  const realBvid = parseBvid(rawBvid) ?? "";
  const inferredEpId = decodeBiliEpisodeStorageKey(rawBvid)?.epId ?? "";
  const cleanEpId = normalizePositiveNumericId(epId) || inferredEpId;
  const cleanAid = normalizePositiveNumericId(aid);
  const cleanCid = String(cid ?? "").trim();
  const safeBvid = encodeURIComponent(realBvid);
  const safeCid = encodeURIComponent(cleanCid);
  const safeAid = encodeURIComponent(cleanAid);
  const safeEpId = encodeURIComponent(cleanEpId);
  const requests: SubtitleInfoRequest[] = [];

  if (cleanAid) {
    requests.push({
      source: "player-wbi-v2",
      url:
        "https://api.bilibili.com/x/player/wbi/v2" +
        `?aid=${safeAid}` +
        `&cid=${safeCid}` +
        (realBvid ? `&bvid=${safeBvid}` : "") +
        (cleanEpId ? `&ep_id=${safeEpId}` : "")
    });
  }

  const v2Params: string[] = [];
  if (realBvid) {
    v2Params.push(`bvid=${safeBvid}`);
  }
  v2Params.push(`cid=${safeCid}`);
  if (cleanAid) {
    v2Params.push(`aid=${safeAid}`);
  }
  if (cleanEpId) {
    v2Params.push(`ep_id=${safeEpId}`);
  }
  requests.push({
    source: "player-v2",
    url: `https://api.bilibili.com/x/player/v2?${v2Params.join("&")}`
  });

  return requests;
}

export interface BiliApiError extends Error {
  code?: number | string;
  retryable?: boolean;
}

export function buildBiliApiError(payload: unknown, fallbackMessage: string): BiliApiError {
  const record = asRecord(payload);
  const msg = toReadableText(record?.message, fallbackMessage);
  const rawCode = record?.code;
  const code = typeof rawCode === "number" || typeof rawCode === "string" ? rawCode : undefined;
  return Object.assign(new Error(msg), {
    ...(code !== undefined ? { code } : {}),
    retryable: isRetryableError(code)
  });
}

function isRetryableError(code: number | string | undefined): boolean {
  if (code === 12002) {
    return false;
  }
  return code === -509 || code === -3 || (typeof code === "number" && code < 0);
}

export function isHotCommentsDisabledError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === 12002;
}

export function buildHotCommentsApiError(payload: unknown): BiliApiError | null {
  const code = asRecord(payload)?.code;
  if (typeof code !== "number" || code === 0) {
    return null;
  }
  const message =
    code === -352
      ? "B 站风控校验失败（-352），拿不到热评目录"
      : code === -404
        ? "评论不存在或已关闭（-404）"
        : code === 12002
          ? "评论区已关闭（12002）"
          : `热评接口返回错误码 ${code}`;
  return Object.assign(new Error(message), {
    code,
    retryable: isRetryableError(code)
  });
}
