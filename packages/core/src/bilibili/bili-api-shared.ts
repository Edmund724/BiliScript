import { isRecord } from "../shared/record.js";
import { parseBvid } from "../shared/brand.js";
import { decodeBiliEpisodeStorageKey } from "../shared/site.js";
import { toReadableText } from "../shared/error-helpers.js";
import { hasOutlineTimestampLine } from "../shared/chapter-outline.js";
import {
  isHighSignalCommentText,
  normalizeCommentDedupeText,
  rankHotComments
} from "../shared/community-context.js";
import type {
  HotComment,
  HotCommentImage,
  HotCommentSubReply,
  HotCommentsResult,
  HotCommentsStatus
} from "../shared/video-dto.js";

export type {
  HotComment,
  HotCommentImage,
  HotCommentSubReply,
  HotCommentsResult,
  HotCommentsStatus
} from "../shared/video-dto.js";

const MAX_HOT_COMMENT_IMAGES = 3;
const SAFE_COMMENT_IMAGE_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;

export function normalizeHotCommentImageUrl(raw: unknown): string | null {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return null;
  const candidate = trimmed.startsWith("//")
    ? `https:${trimmed}`
    : trimmed.replace(/^http:\/\//i, "https://");
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.port) return null;
  if (!/(?:^|\.)hdslb\.com$/i.test(parsed.hostname)) return null;
  parsed.hash = "";
  return parsed.toString();
}

function normalizePositiveImageDimension(value: unknown): number | undefined {
  const num = Math.round(Number(value));
  return Number.isFinite(num) && num > 0 && num <= 20000 ? num : undefined;
}

function normalizeHotCommentImages(raw: unknown): HotCommentImage[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const seen = new Set<string>();
  const out: HotCommentImage[] = [];
  for (const entry of raw) {
    const record = asRecord(entry);
    if (!record) continue;
    const url = normalizeHotCommentImageUrl(record.url ?? record.img_src);
    if (!url || seen.has(url)) continue;
    seen.add(url);
    const rawId = String(record.id ?? "").trim();
    const id = SAFE_COMMENT_IMAGE_ID_RE.test(rawId) ? rawId : "";
    const width = normalizePositiveImageDimension(record.width ?? record.img_width);
    const height = normalizePositiveImageDimension(record.height ?? record.img_height);
    out.push({
      id,
      url,
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {})
    });
    if (out.length >= MAX_HOT_COMMENT_IMAGES) break;
  }
  return out;
}

function assignHotCommentImageIds(comments: HotComment[]): HotComment[] {
  return comments.map((comment, commentIndex) => {
    if (!Array.isArray(comment.images) || comment.images.length === 0) return comment;
    return {
      ...comment,
      images: comment.images.map((image, imageIndex) => ({
        ...image,
        id: `c${commentIndex + 1}_${imageIndex + 1}`
      }))
    };
  });
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function publication(value: unknown): Pick<HotComment, "publishedAt"> {
  const publishedAt = Number(value);
  return Number.isInteger(publishedAt) && publishedAt > 0 && publishedAt <= 9999999999 ? { publishedAt } : {};
}

function makeSubReply(uname: unknown, message: string, isAuthor: boolean, publishedAt: unknown): HotCommentSubReply {
  return {
    uname: String(uname || "匿名").trim() || "匿名",
    message,
    ...publication(publishedAt),
    ...(isAuthor ? { isAuthor: true } : {})
  };
}

function normalizeSubReplies(raw: unknown): HotCommentSubReply[] {
  if (!Array.isArray(raw)) return [];
  const out: HotCommentSubReply[] = [];
  for (const item of raw) {
    const r = asRecord(item);
    const m = String(r?.message ?? "").trim();
    if (r && m) out.push(makeSubReply(r.uname, m, r.isAuthor === true, r.publishedAt));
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
      const images = normalizeHotCommentImages(item?.images);
      const normalized: HotComment = {
        uname: String(item?.uname || "匿名").trim() || "匿名",
        like: Number(item?.like || 0) || 0,
        message: String(item?.message || "").trim(),
        ...publication(item?.publishedAt),
        ...(item?.source === "hot" || item?.source === "latest" ? { source: item.source } : {})
      };
      if (images.length) {
        normalized.images = images;
      }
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
  const rpid = item.rpid_str || item.rpid;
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

function replyContentImages(item: Record<string, unknown>): HotCommentImage[] {
  return normalizeHotCommentImages(asRecord(item.content)?.pictures);
}

function replySenderMid(item: Record<string, unknown>): string {
  return normalizePositiveNumericId(item.mid) || normalizePositiveNumericId(asRecord(item.member)?.mid);
}

export function resolveReplyAuthorMid(payload: unknown, authorMid?: string | number): string {
  return normalizePositiveNumericId(authorMid) || normalizePositiveNumericId(asRecord(asRecord(asRecord(payload)?.data)?.upper)?.mid);
}

function toSubReplyEntry(item: Record<string, unknown>, authorMid: string): HotCommentSubReply | null {
  const m = replyContentMessage(item);
  return m ? makeSubReply(asRecord(item.member)?.uname, m, Boolean(authorMid && replySenderMid(item) === authorMid), item.ctime) : null;
}

function pinnedReplies(data: Record<string, unknown> | null) {
  const top = asRecord(data?.top);
  return [
    ...toReplyList(top?.upper),
    ...toReplyList(asRecord(data?.upper)?.top),
    ...(top && replyContentMessage(top) ? [top] : []),
    ...toReplyList(data?.top_replies)
  ];
}

function extractPartitionedReplyItems(payload: unknown, latestPayload?: unknown): {
  pinned: Record<string, unknown>[];
  replies: Record<string, unknown>[];
  latest: Record<string, unknown>[];
} {
  const data = asRecord(asRecord(payload)?.data);
  const recent = asRecord(asRecord(latestPayload)?.data);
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
      const hasImages = replyContentImages(item).length > 0;
      const normText = normalizeCommentDedupeText(message);
      if (!normText && !hasImages) {
        continue;
      }
      const key = replyRpidKey(item);
      if (key !== null) {
        if (seenRpid.has(key) || (normText && seenTextNoRpid.has(normText))) {
          continue;
        }
        seenRpid.add(key);
        if (normText) seenTextAll.add(normText);
      } else {
        if (!normText || seenTextAll.has(normText)) {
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
  const latest: Record<string, unknown>[] = [];
  collectDeduped(pinnedReplies(data), pinned);
  collectDeduped(pinnedReplies(recent), pinned);
  collectDeduped(rawReplies, replies);
  collectDeduped(toReplyList(recent?.replies), latest);
  return { pinned, replies, latest };
}

function mergedReplyItems(payload: unknown): Record<string, unknown>[] {
  const { pinned, replies } = extractPartitionedReplyItems(payload);
  return [...pinned, ...replies];
}

export function subReplyRootIds(payload: unknown): (number | string)[] {
  return mergedReplyItems(payload)
    .filter((item) => hasOutlineTimestampLine(replyContentMessage(item)))
    .map((item) => item.rpid_str || item.rpid)
    .filter((rpid): rpid is number | string => typeof rpid === "number" || (typeof rpid === "string" && !!rpid));
}

export function highLikedReplyRootIds(payload: unknown, limit = 5): (number | string)[] {
  return mergedReplyItems(payload)
    .filter((item) => Number(item.like) > 0 && (item.rcount == null || Number(item.rcount) > toReplyList(item.replies).length))
    .sort((a, b) => Number(b.like || 0) - Number(a.like || 0))
    .slice(0, limit)
    .map((item) => item.rpid_str || item.rpid)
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
  latestPayload?: unknown;
}

function selectSubReplies(entries: HotCommentSubReply[]): HotCommentSubReply[] {
  const score = (entry: HotCommentSubReply) => entry.isAuthor ? 2 : isHighSignalCommentText(entry.message) ? 1 : 0;
  return entries.sort((a, b) => score(b) - score(a)).slice(0, 3).map((entry) => ({
    ...entry,
    uname: entry.uname.slice(0, 48),
    message: entry.message.slice(0, 240)
  }));
}

export function mergeHotCommentsFromPayload(
  payload: unknown,
  limit = 20,
  subReplies: SubReplyInput[] = [],
  options: MergeHotCommentsOptions = {}
): HotComment[] {
  const safeLimit = Math.max(0, Math.floor(Number(limit) || 0));
  if (!safeLimit) return [];

  const enriched = options.latestPayload !== undefined;
  const resolvedAuthorMid = resolveReplyAuthorMid(payload, options.authorMid) || resolveReplyAuthorMid(options.latestPayload);
  const subByKey = new Map<string, string[]>();
  const subEntriesByKey = new Map<string, HotCommentSubReply[]>();
  for (const sub of subReplies) {
    const rootKey = String(sub.root);
    const messages = (Array.isArray(sub?.messages) ? sub.messages : []).map((m) => String(m ?? "").trim()).filter(Boolean);
    if (messages.length) subByKey.set(rootKey, messages);
    if (Array.isArray(sub?.entries) && sub.entries.length) subEntriesByKey.set(rootKey, sub.entries);
  }

  const toRawComment = (item: Record<string, unknown>, source: "hot" | "latest", pinned = false) => {
    const key = replyRpidKey(item);
    const subMessages = key !== null ? subByKey.get(key) : undefined;
    const fetched = key !== null ? subEntriesByKey.get(key) : undefined;
    const inline = toReplyList(item.replies)
      .map((child) => toSubReplyEntry(child, resolvedAuthorMid))
      .filter((e): e is HotCommentSubReply => e !== null);
    const mergedEntries = fetched?.length
      ? [...fetched, ...inline.filter((e) => !fetched.some((f) => f.message === e.message))]
      : inline;
    const subReplies = enriched ? selectSubReplies(mergedEntries) : mergedEntries;
    const images = replyContentImages(item);
    const message = replyContentMessage(item) || (images.length > 0 ? "[图片]" : "");
    const uname = String(asRecord(item.member)?.uname || "匿名");
    const messages = enriched
      ? [...new Set([
          ...mergedEntries.map(entry => entry.message).filter(hasOutlineTimestampLine),
          ...(subMessages ?? [])
        ])].slice(0, 3).map(text => text.slice(0, hasOutlineTimestampLine(text) ? 1024 : 240))
      : subMessages;
    return {
      uname: enriched ? uname.slice(0, 48) : uname,
      like: item.like || 0,
      message: enriched ? message.slice(0, pinned ? 2048 : 500) : message,
      ...publication(item.ctime),
      ...(enriched && !pinned ? { source } : {}),
      ...(images.length ? { images } : {}),
      ...(messages?.length ? { subMessages: messages } : {}),
      ...(subReplies.length ? { subReplies } : {}),
      ...(resolvedAuthorMid && replySenderMid(item) === resolvedAuthorMid ? { isAuthor: true } : {})
    };
  };

  const { pinned, replies, latest } = extractPartitionedReplyItems(payload, options.latestPayload);
  const limitCount = Math.min(20, safeLimit);
  const recent = rankHotComments([], normalizeHotComments(latest.map((item) => toRawComment(item, "latest")), latest.length))
    .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
    .slice(0, Math.min(6, replies.length ? Math.floor((limitCount + 1) / 3) : limitCount));
  const top = normalizeHotComments(pinned.map((item) => toRawComment(item, "hot", true)), enriched ? 2 : pinned.length);
  const hot = rankHotComments([], normalizeHotComments(replies.map((item) => toRawComment(item, "hot")), safeLimit));
  if (!enriched) return assignHotCommentImageIds([...rankHotComments(top, []), ...hot]);
  const popular = hot.slice(0, limitCount - recent.length);
  const leading = [...rankHotComments(top, []), ...popular.slice(0, 1), ...recent.slice(0, 1)];
  const candidates = [...leading, ...popular.slice(1, 3), ...recent.slice(1), ...popular.slice(3)];
  const commentChars = (comment: HotComment) =>
    comment.message.length + comment.uname.length +
    (comment.subReplies ?? []).reduce((sum, reply) => sum + reply.message.length + reply.uname.length, 0);
  const result: HotComment[] = [];
  let remaining = 16000 - leading.reduce((sum, comment) => sum + commentChars(comment), 0);
  for (const [index, comment] of candidates.entries()) {
    if (index >= leading.length) remaining -= commentChars(comment);
    if (remaining < 0) break;
    const { subMessages, ...content } = comment;
    const kept: string[] = [];
    for (const text of subMessages ?? []) {
      if (text.length > remaining) break;
      remaining -= text.length;
      kept.push(text);
    }
    result.push(kept.length ? { ...content, subMessages: kept } : content);
  }
  return assignHotCommentImageIds(result);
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
