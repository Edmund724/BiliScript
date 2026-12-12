import type { DanmakuStatus, HotCommentsStatus } from "./video-dto.js";

const HOT_COMMENTS_FAILURE_PREFIX = "评论区获取失败（";
const HOT_COMMENTS_LEGACY_PREFIX = "热评没拿到（";
const HOT_COMMENTS_LEGACY_SUFFIX = "）：本次概览没有评论目录。";
const DANMAKU_FAILURE_PREFIX = "弹幕获取失败（";
const FULLWIDTH_CLOSE_PAREN = "）";

export function extractHotCommentsErrorReason(noticeOrError?: string): string {
  const raw = String(noticeOrError || "").trim();
  if (!raw) {
    return "";
  }
  if (raw.startsWith(HOT_COMMENTS_FAILURE_PREFIX) && raw.endsWith(FULLWIDTH_CLOSE_PAREN)) {
    return raw.slice(HOT_COMMENTS_FAILURE_PREFIX.length, -FULLWIDTH_CLOSE_PAREN.length).trim();
  }
  if (raw.startsWith(HOT_COMMENTS_LEGACY_PREFIX) && raw.endsWith(HOT_COMMENTS_LEGACY_SUFFIX)) {
    return raw.slice(HOT_COMMENTS_LEGACY_PREFIX.length, -HOT_COMMENTS_LEGACY_SUFFIX.length).trim();
  }
  return raw;
}

export function extractDanmakuErrorReason(noticeOrError?: string): string {
  const raw = String(noticeOrError || "").trim();
  if (!raw) {
    return "";
  }
  if (raw.startsWith(DANMAKU_FAILURE_PREFIX) && raw.endsWith(FULLWIDTH_CLOSE_PAREN)) {
    return raw.slice(DANMAKU_FAILURE_PREFIX.length, -FULLWIDTH_CLOSE_PAREN.length).trim();
  }
  return raw;
}

export function formatHotCommentsIssueNotice(input: {
  status?: HotCommentsStatus;
  error?: string;
  disabled?: boolean;
  includeComments?: boolean;
}): string {
  if (input.disabled) {
    return input.includeComments ? "评论区已关闭，未纳入评论区。" : "";
  }
  if (input.status !== "fetch_failed") {
    return "";
  }
  const reason = extractHotCommentsErrorReason(input.error) || "未知错误";
  return input.includeComments
    ? `${HOT_COMMENTS_FAILURE_PREFIX}${reason}${FULLWIDTH_CLOSE_PAREN}`
    : `${HOT_COMMENTS_LEGACY_PREFIX}${reason}${HOT_COMMENTS_LEGACY_SUFFIX}`;
}

export function formatDanmakuIssueNotice(input: {
  status?: DanmakuStatus;
  error?: string;
  includeDanmaku?: boolean;
}): string {
  if (!input.includeDanmaku || input.status !== "fetch_failed") {
    return "";
  }
  const reason = extractDanmakuErrorReason(input.error) || "未知错误";
  return `${DANMAKU_FAILURE_PREFIX}${reason}${FULLWIDTH_CLOSE_PAREN}`;
}
