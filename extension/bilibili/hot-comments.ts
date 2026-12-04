import { getErrorMessage } from "../shared/error-helpers.js";
import {
  buildHotCommentsApiError,
  highLikedReplyRootIds,
  mergeHotCommentsFromPayload,
  subReplyMessages,
  subReplyRootIds,
  type HotComment,
  type HotCommentsResult,
  type SubReplyInput
} from "./bili-api-shared.js";
import type { JsonTransport } from "./gateway-core.js";

const MAX_SUB_REPLY_ROOTS = 5;
const SUB_REPLY_PAGE_SIZE = 20;
export const DEFAULT_REPLY_TYPE = 1;
export const CHEESE_REPLY_TYPE = 33;

export interface FetchHotCommentsOptions {
  includeHighLikedReplies?: boolean;
  replyType?: number;
}

function normalizeReplyType(replyType?: number): number {
  const num = Number(replyType);
  return Number.isInteger(num) && num > 0 ? num : DEFAULT_REPLY_TYPE;
}

async function fetchSubReplyInputs(
  transport: JsonTransport,
  oid: number,
  payload: unknown,
  includeHighLiked: boolean,
  replyType: number
): Promise<SubReplyInput[]> {
  const rootIds = includeHighLiked
    ? highLikedReplyRootIds(payload, MAX_SUB_REPLY_ROOTS)
    : subReplyRootIds(payload);
  const roots = rootIds.slice(0, MAX_SUB_REPLY_ROOTS);
  return Promise.all(
    roots.map(async (root) => {
      const url =
        `https://api.bilibili.com/x/v2/reply/reply` +
        `?oid=${oid}&type=${replyType}&root=${encodeURIComponent(String(root))}` +
        `&ps=${SUB_REPLY_PAGE_SIZE}&pn=1`;
      const subPayload = await transport(url).catch(() => null);
      return { root, messages: subReplyMessages(subPayload) };
    })
  );
}

export async function fetchHotCommentsJson(
  transport: JsonTransport,
  oid: number | string,
  count = 18,
  { includeHighLikedReplies = false, replyType }: FetchHotCommentsOptions = {}
): Promise<HotComment[]> {
  const safeOid = Number(oid || 0) || 0;
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (!safeOid || !safeCount) {
    return [];
  }

  const effectiveReplyType = normalizeReplyType(replyType);
  const url = `https://api.bilibili.com/x/v2/reply/main?type=${effectiveReplyType}&oid=${safeOid}&mode=3&ps=${safeCount}&pn=1`;
  const payload = await transport(url).catch((error: unknown) => {
    throw new Error(`热评请求失败：${getErrorMessage(error)}`);
  });
  const apiError = buildHotCommentsApiError(payload);
  if (apiError) {
    throw apiError;
  }
  const subReplies = await fetchSubReplyInputs(
    transport,
    safeOid,
    payload,
    includeHighLikedReplies,
    effectiveReplyType
  );
  return mergeHotCommentsFromPayload(payload, safeCount, subReplies);
}

export async function fetchHotCommentsResultJson(
  transport: JsonTransport,
  oid: number | string,
  count = 20,
  options: FetchHotCommentsOptions = {}
): Promise<HotCommentsResult> {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (!safeCount) {
    return { comments: [], status: "empty" };
  }
  const safeOid = Number(oid || 0) || 0;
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
    return {
      comments: [],
      status: "fetch_failed",
      error: getErrorMessage(error)
    };
  }
}
