import { getErrorMessage } from "../shared/error-helpers.js";
import {
  buildHotCommentsApiError,
  highLikedReplyRootIds,
  isHotCommentsDisabledError,
  mergeHotCommentsFromPayload,
  resolveReplyAuthorMid,
  subReplyEntries,
  subReplyRootIds,
  type HotComment,
  type HotCommentsResult,
  type SubReplyInput
} from "./bili-api-shared.js";
import { resolveJsonTransport, type BiliJsonTransport, type JsonTransport } from "./gateway-core.js";

const MAX_SUB_REPLY_ROOTS = 5;
const SUB_REPLY_PAGE_SIZE = 20;
export const DEFAULT_REPLY_TYPE = 1;
export const CHEESE_REPLY_TYPE = 33;

export interface FetchHotCommentsOptions {
  includeHighLikedReplies?: boolean;
  replyType?: number;
  authorMid?: string | number;
}

function normalizeOid(value: string | number): string {
  const digits = String(value).trim();
  return /^[1-9]\d*$/.test(digits) ? digits : "";
}

function normalizeReplyType(replyType?: number): number {
  const num = Number(replyType);
  return Number.isInteger(num) && num > 0 ? num : DEFAULT_REPLY_TYPE;
}

async function fetchSubReplyInputs(
  transport: JsonTransport,
  oid: string,
  payload: unknown,
  includeHighLiked: boolean,
  replyType: number,
  authorMid?: string | number
): Promise<SubReplyInput[]> {
  const roots = (includeHighLiked
    ? highLikedReplyRootIds(payload, MAX_SUB_REPLY_ROOTS)
    : subReplyRootIds(payload)
  ).slice(0, MAX_SUB_REPLY_ROOTS);
  const resolvedAuthorMid = resolveReplyAuthorMid(payload, authorMid);
  return Promise.all(
    roots.map(async (root) => {
      const url =
        `https://api.bilibili.com/x/v2/reply/reply` +
        `?oid=${oid}&type=${replyType}&root=${encodeURIComponent(String(root))}` +
        `&ps=${SUB_REPLY_PAGE_SIZE}&pn=1`;
      const subPayload = await transport(url).catch(() => null);
      const entries = subReplyEntries(subPayload, resolvedAuthorMid);
      return {
        root,
        messages: entries.map((e) => e.message),
        ...(entries.length > 0 ? { entries } : {})
      };
    })
  );
}

export async function fetchHotCommentsJson(
  transport: BiliJsonTransport,
  oid: number | string,
  count = 18,
  { includeHighLikedReplies = false, replyType, authorMid }: FetchHotCommentsOptions = {}
): Promise<HotComment[]> {
  const fetchJson = resolveJsonTransport(transport);
  const safeOid = normalizeOid(oid);
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (!safeOid || !safeCount) {
    return [];
  }

  const effectiveReplyType = normalizeReplyType(replyType);
  const readFeed = async (mode: 2 | 3) => {
    const url = `https://api.bilibili.com/x/v2/reply/main?type=${effectiveReplyType}&oid=${safeOid}&mode=${mode}&ps=${Math.min(safeCount, 20)}&pn=1`;
    const payload = await fetchJson(url).catch((error: unknown) => {
      throw new Error(`热评请求失败：${getErrorMessage(error)}`);
    });
    const apiError = buildHotCommentsApiError(payload);
    if (apiError) throw apiError;
    return payload;
  };
  const [hot, latest] = await Promise.allSettled([
    readFeed(3),
    includeHighLikedReplies ? readFeed(2) : undefined
  ]);
  if (hot.status === "rejected" && (!includeHighLikedReplies || latest.status === "rejected")) throw hot.reason;
  const payload = hot.status === "fulfilled" ? hot.value : null;
  const recent = latest.status === "fulfilled" ? latest.value : null;
  const subReplies = await fetchSubReplyInputs(
    fetchJson,
    safeOid,
    payload,
    includeHighLikedReplies,
    effectiveReplyType,
    authorMid
  );
  const comments = mergeHotCommentsFromPayload(payload, safeCount, subReplies, {
    ...(includeHighLikedReplies ? { latestPayload: recent ?? null } : {}),
    ...(authorMid !== undefined ? { authorMid } : {})
  });
  if (!comments.length && hot.status === "rejected") throw hot.reason;
  if (!comments.length && latest.status === "rejected") throw latest.reason;
  return comments;
}

export async function fetchHotCommentsResultJson(
  transport: BiliJsonTransport,
  oid: number | string,
  count = 20,
  options: FetchHotCommentsOptions = {}
): Promise<HotCommentsResult> {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (!safeCount) {
    return { comments: [], status: "empty" };
  }
  const safeOid = normalizeOid(oid);
  const effectiveReplyType = normalizeReplyType(options.replyType);
  if (!safeOid) {
    return {
      comments: [],
      status: "fetch_failed",
      error: effectiveReplyType === CHEESE_REPLY_TYPE ? "无法获取课程 epId" : "无法获取视频 aid"
    };
  }
  try {
    const comments = await fetchHotCommentsJson(transport, safeOid, safeCount, options);
    return {
      comments,
      status: comments.length > 0 ? "present" : "empty"
    };
  } catch (error) {
    if (isHotCommentsDisabledError(error)) {
      return {
        comments: [],
        status: "empty",
        disabled: true
      };
    }
    return {
      comments: [],
      status: "fetch_failed",
      error: getErrorMessage(error)
    };
  }
}
