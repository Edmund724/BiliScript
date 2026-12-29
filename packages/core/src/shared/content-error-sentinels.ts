export const DUPLICATE_CLASSIC_INJECTION_SENTINEL: string =
  "Identifier 'DEFAULT_SETTINGS' has already been declared";

export const RECEIVING_END_MISSING_SENTINEL: string =
  "Could not establish connection. Receiving end does not exist.";

export const YOUTUBE_BROADCAST_RESTRICTED_MESSAGE: string =
  "当前直播尚未结束或尚未开播，暂不支持文摘";

export const READER_OPEN_FAILED_FALLBACK_MESSAGE: string =
  "文摘面板打开失败，请刷新浏览器网页重试";

export const READER_OPEN_FAILED_PERMISSION_MESSAGE: string =
  "文摘面板打开失败：缺少当前网站访问权限，请在浏览器扩展管理页开启网站访问权限后重试";

const MAX_READER_OPEN_ERROR_DETAIL_LENGTH = 140;

function extractErrorText(error: unknown): string {
  if (typeof error === "string") {
    return error;
  }
  if (error && typeof error === "object" && "message" in error) {
    return String(error.message ?? "");
  }
  return "";
}

export function isTabHostPermissionError(error: unknown): boolean {
  const message = extractErrorText(error);
  return (
    /\bcannot access (?:contents of|a )/i.test(message) ||
    /\bmissing host permission\b/i.test(message) ||
    /\bmust request permission\b/i.test(message) ||
    /\bextensions gallery cannot be scripted\b/i.test(message) ||
    /\brestricted (?:frame|url|page|origin)\b/i.test(message) ||
    /\bpermission denied\b/i.test(message)
  );
}

export function formatReaderOpenFailureMessage(error?: unknown): string {
  const normalized = extractErrorText(error).replace(/\s+/g, " ").trim();
  if (isTabHostPermissionError(normalized)) {
    return READER_OPEN_FAILED_PERMISSION_MESSAGE;
  }
  if (!normalized) {
    return READER_OPEN_FAILED_FALLBACK_MESSAGE;
  }
  if (normalized.startsWith("文摘面板打开失败")) {
    return normalized;
  }
  const detail =
    normalized.length > MAX_READER_OPEN_ERROR_DETAIL_LENGTH
      ? `${normalized.slice(0, MAX_READER_OPEN_ERROR_DETAIL_LENGTH)}…`
      : normalized;
  return `文摘面板打开失败：${detail}`;
}
