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

async function fetchSubReplyInputs(
  transport: JsonTransport,
  aid: number,
  payload: unknown,
  includeHighLiked: boolean
): Promise<SubReplyInput[]> {
  const rootIds = includeHighLiked
    ? highLikedReplyRootIds(payload, MAX_SUB_REPLY_ROOTS)
    : subReplyRootIds(payload);
  const roots = rootIds.slice(0, MAX_SUB_REPLY_ROOTS);
  return Promise.all(
    roots.map(async (root) => {
      const url =
        `https://api.bilibili.com/x/v2/reply/reply` +
        `?oid=${aid}&type=1&root=${encodeURIComponent(String(root))}` +
        `&ps=${SUB_REPLY_PAGE_SIZE}&pn=1`;
      const subPayload = await transport(url).catch(() => null);
      return { root, messages: subReplyMessages(subPayload) };
    })
  );
}

export async function fetchHotCommentsJson(
  transport: JsonTransport,
  aid: number | string,
  count = 18,
  { includeHighLikedReplies = false }: { includeHighLikedReplies?: boolean } = {}
): Promise<HotComment[]> {
  const safeAid = Number(aid || 0) || 0;
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (!safeAid || !safeCount) {
    return [];
  }

  const url = `https://api.bilibili.com/x/v2/reply/main?type=1&oid=${safeAid}&mode=3&ps=${safeCount}&pn=1`;
  const payload = await transport(url).catch((error: unknown) => {
    throw new Error(`热评请求失败：${getErrorMessage(error)}`);
  });
  const apiError = buildHotCommentsApiError(payload);
  if (apiError) {
    throw apiError;
  }
  const subReplies = await fetchSubReplyInputs(transport, safeAid, payload, includeHighLikedReplies);
  return mergeHotCommentsFromPayload(payload, safeCount, subReplies);
}

export async function fetchHotCommentsResultJson(
  transport: JsonTransport,
  aid: number | string,
  count = 20,
  options: { includeHighLikedReplies?: boolean } = {}
): Promise<HotCommentsResult> {
  const safeCount = Math.max(0, Math.floor(Number(count) || 0));
  if (!safeCount) {
    return { comments: [], status: "empty" };
  }
  const safeAid = Number(aid || 0) || 0;
  if (!safeAid) {
    return { comments: [], status: "fetch_failed", error: "无法获取视频 aid" };
  }
  try {
    const comments = await fetchHotCommentsJson(transport, safeAid, safeCount, options);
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
