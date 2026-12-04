import { parseBvid } from "../shared/brand.js";
import { decodeBiliEpisodeStorageKey } from "../shared/site.js";
import { toReadableText } from "../shared/error-helpers.js";
import { hasOutlineTimestampLine } from "../shared/chapter-outline.js";
import {
  normalizeCommentDedupeText,
  rankHotComments
} from "../shared/community-context.js";
import type { HotComment, HotCommentsResult, HotCommentsStatus } from "../shared/video-dto.js";

export type { HotComment, HotCommentsResult, HotCommentsStatus } from "../shared/video-dto.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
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
      const normalized: HotComment = {
        uname: String(item?.uname || "匿名").trim() || "匿名",
        like: Number(item?.like || 0) || 0,
        message: String(item?.message || "").trim()
      };
      if (subMessages.length) {
        normalized.subMessages = subMessages;
      }
      if (item?.pinned === true) {
        normalized.pinned = true;
      }
      if (item?.highSignal === true) {
        normalized.highSignal = true;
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
  const content = asRecord(item.content);
  return String(content?.message || "").trim();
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
  const data = asRecord(asRecord(payload)?.data);
  return toReplyList(data?.replies)
    .map(replyContentMessage)
    .filter(Boolean);
}

export interface SubReplyInput {
  root: number | string;
  messages: string[];
}

export function mergeHotCommentsFromPayload(
  payload: unknown,
  limit = 20,
  subReplies: SubReplyInput[] = []
): HotComment[] {
  const safeLimit = Math.max(0, Math.floor(Number(limit) || 0));
  if (!safeLimit) {
    return [];
  }

  const subByKey = new Map<string, string[]>();
  for (const sub of subReplies) {
    const messages = (Array.isArray(sub?.messages) ? sub.messages : [])
      .map((message) => String(message ?? "").trim())
      .filter(Boolean);
    if (messages.length) {
      subByKey.set(String(sub.root), messages);
    }
  }

  const toRawComment = (item: Record<string, unknown>) => {
    const key = replyRpidKey(item);
    const subMessages = key !== null ? subByKey.get(key) : undefined;
    const member = asRecord(item.member);
    return {
      uname: member?.uname || "匿名",
      like: item.like || 0,
      message: replyContentMessage(item),
      ...(subMessages ? { subMessages } : {})
    };
  };

  const { pinned, replies } = extractPartitionedReplyItems(payload);
  const pinnedComments = normalizeHotComments(pinned.map(toRawComment), pinned.length);
  const hotReplies = normalizeHotComments(replies.map(toRawComment), safeLimit);
  return rankHotComments(pinnedComments, hotReplies);
}

export interface SubtitleInfoRequest {
  source: string;
  url: string;
}

function normalizePositiveNumericId(value: string | number | undefined): string {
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
  return code === -509 || code === -3 || (typeof code === "number" && code < 0);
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
        : `热评接口返回错误码 ${code}`;
  return Object.assign(new Error(message), {
    code,
    retryable: isRetryableError(code)
  });
}
