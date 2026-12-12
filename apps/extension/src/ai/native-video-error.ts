export type NativeVideoRuntimeErrorKind =
  | "inaccessible"
  | "daily-limit"
  | "rate-limit"
  | "timeout"
  | "other";

export interface NativeVideoRuntimeErrorInfo {
  kind: NativeVideoRuntimeErrorKind;
  message: string;
  rawDetail?: string;
}

export interface FormatNativeVideoRuntimeErrorOptions {
  allowSubtitleRetryAction?: boolean;
}

const SUBTITLE_RETRY_SUFFIX = "可点击「改用字幕重试」。";
const MANUAL_TOGGLE_OFF_SUFFIX = "请关闭原生看片开关后重试。";

const INACCESSIBLE_BODY =
  "原生看片失败：当前视频无法被 Gemini 访问（可能为私享、不公开列出、会员专属、年龄或地区受限）。";

const DAILY_LIMIT_BODY =
  "原生看片失败：已达到 Gemini 每日视频处理额度上限（免费层上限 8 小时/天）。";

const RATE_LIMIT_MESSAGE =
  "原生看片失败：Gemini 接口请求受限或触发限流（429），请稍后再试或点击「改用字幕重试」。";

const RATE_LIMIT_MANUAL_MESSAGE =
  "原生看片失败：Gemini 接口请求受限或触发限流（429），请稍后再试。请关闭原生看片开关后重试。";

const TIMEOUT_BODY =
  "原生看片失败：长视频处理超时，已中断本次请求。";

const FALLBACK_OTHER_BODY =
  "原生看片失败：模型服务返回异常。";

const MAX_DETAIL_CHARS = 180;

const NATIVE_ERROR_PREFIX_RE = /^(?:(?:概览生成失败|原生看片失败|错误)\s*[:：]\s*)+/;
const RETRY_SUFFIX_RE = /[。.]?\s*可点击「改用字幕重试」[。.]?$/;

interface ErrorRecordLike {
  status?: unknown;
  code?: unknown;
  message?: unknown;
  error?: unknown;
}

function isObjectRecord(value: unknown): value is ErrorRecordLike {
  return typeof value === "object" && value !== null;
}

function toCleanString(value: unknown): string {
  if (typeof value === "string") {
    return value.replace(/\s+/g, " ").trim();
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return "";
}

function extractRawText(error: unknown): string {
  if (typeof error === "string") {
    return toCleanString(error);
  }
  if (isObjectRecord(error)) {
    const parts: string[] = [];
    const statusNum = Number(error.status);
    const codeText = toCleanString(error.code);
    const messageText = toCleanString(error.message);
    if (messageText) {
      parts.push(messageText);
    } else if (isObjectRecord(error.error)) {
      const nestedStatus = toCleanString(error.error.status);
      const nestedMessage = toCleanString(error.error.message);
      if (nestedStatus && nestedMessage) {
        parts.push(`${nestedStatus}: ${nestedMessage}`);
      } else if (nestedMessage) {
        parts.push(nestedMessage);
      } else if (nestedStatus) {
        parts.push(nestedStatus);
      }
    } else {
      const nestedError = toCleanString(error.error);
      if (nestedError) {
        parts.push(nestedError);
      }
    }
    if (codeText && !parts.some((item) => item.includes(codeText))) {
      parts.push(codeText);
    }
    if (Number.isFinite(statusNum) && statusNum >= 400 && statusNum < 600) {
      const statusToken = String(statusNum);
      if (!parts.some((item) => item.includes(statusToken))) {
        parts.unshift(`HTTP ${statusToken}`);
      }
    }
    if (parts.length > 0) {
      return parts.join(" ");
    }
    try {
      const serialized = JSON.stringify(error);
      if (serialized && serialized !== "{}") {
        return toCleanString(serialized);
      }
    } catch {
    }
  }
  const fallback = toCleanString(String(error ?? ""));
  return fallback === "[object Object]" ? "" : fallback;
}

function extractHttpStatus(error: unknown, rawText: string): number | null {
  if (isObjectRecord(error)) {
    for (const candidate of [
      error.status,
      error.code,
      isObjectRecord(error.error) ? error.error.code : undefined,
      isObjectRecord(error.error) ? error.error.status : undefined
    ]) {
      const numeric = Number(candidate);
      if (Number.isInteger(numeric) && numeric >= 400 && numeric < 600) {
        return numeric;
      }
    }
  }
  const contextualMatch = rawText.match(
    /(?:\bhttp\b[\s:/-]*|\bstatus\b[\s:=]*|\bcode\b[\s:=]*|\berror\b[\s:=]*|\(|\[|（)\s*(403|404|408|429|503|504)\b/i
  );
  if (contextualMatch?.[1]) {
    return Number(contextualMatch[1]);
  }
  const leadingMatch = rawText.match(
    /\b(403|404|408|429|503|504)\s*(?:forbidden|not\s+found|request\s+timeout|too\s+many\s+requests|service\s+unavailable|gateway\s+timeout|permission_denied|resource_exhausted|deadline_exceeded|failed_precondition)\b/i
  );
  if (leadingMatch?.[1]) {
    return Number(leadingMatch[1]);
  }
  return null;
}

function isDailyLimitError(status: number | null, text: string): boolean {
  if (
    /8\s*hours?\b|8\s*小时|per\s*day|\bdaily\b|free\s*tier|quota\s*exceeded|exceeded\s+your\s+current\s+quota|每日.*(?:额度|上限|配额)/i.test(
      text
    )
  ) {
    return true;
  }
  const isQuotaExhausted =
    (status === 429 || /\bRESOURCE_EXHAUSTED\b/i.test(text)) && /\bquota\b/i.test(text);
  return isQuotaExhausted;
}

function isInaccessibleError(status: number | null, text: string): boolean {
  if (status === 403 || status === 404) {
    return true;
  }
  if (/\b(?:PERMISSION_DENIED|NOT_FOUND|FAILED_PRECONDITION)\b/i.test(text)) {
    return true;
  }
  const isServiceOutage =
    status === 503 ||
    /\b(?:service|server|model|backend|api)\s+(?:is\s+)?(?:temporarily\s+|currently\s+)?unavailable\b/i.test(
      text
    );
  if (isServiceOutage) {
    return false;
  }
  if (
    /\b(?:private|unlisted|members?[- ]only|member|age|region|country|restricted|unavailable|inaccessible|cannot\s+access|can't\s+access|not\s+accessible|unable\s+to\s+access|video\s+not\s+found)\b/i.test(
      text
    )
  ) {
    return true;
  }
  if (
    /\byoutube\b/i.test(text) &&
    /\b(?:forbidden|denied|blocked|failed\s+to\s+fetch|could\s+not\s+be\s+accessed|cannot\s+be\s+accessed)\b|无法访问|不可访问|私享|不公开|会员|年龄|地区/i.test(
      text
    )
  ) {
    return true;
  }
  return false;
}

function isRateLimitError(status: number | null, text: string): boolean {
  if (status === 429) {
    return true;
  }
  return /\bRESOURCE_EXHAUSTED\b|rate[\s_-]*limit|too\s+many\s+requests|请求过于频繁|限流|频控/i.test(
    text
  );
}

function isTimeoutError(status: number | null, text: string): boolean {
  if (status === 408 || status === 504) {
    return true;
  }
  return /\bDEADLINE_EXCEEDED\b|\btimeout\b|\btimed\s*out\b|空闲超时|请求超时|超时/i.test(text);
}

function buildOtherMessage(rawText: string, allowSubtitleRetryAction: boolean): string {
  const suffix = allowSubtitleRetryAction ? SUBTITLE_RETRY_SUFFIX : MANUAL_TOGGLE_OFF_SUFFIX;
  const cleaned = rawText
    .replace(NATIVE_ERROR_PREFIX_RE, "")
    .replace(RETRY_SUFFIX_RE, "")
    .replace(/[。.]+\s*$/, "")
    .trim();
  if (!cleaned) {
    return `${FALLBACK_OTHER_BODY}${suffix}`;
  }
  const truncated =
    cleaned.length > MAX_DETAIL_CHARS ? `${cleaned.slice(0, MAX_DETAIL_CHARS).trimEnd()}…` : cleaned;
  return `原生看片失败：${truncated}。${suffix}`;
}

function buildKindMessage(
  kind: NativeVideoRuntimeErrorKind,
  rawDetail: string,
  allowSubtitleRetryAction: boolean
): string {
  const suffix = allowSubtitleRetryAction ? SUBTITLE_RETRY_SUFFIX : MANUAL_TOGGLE_OFF_SUFFIX;
  switch (kind) {
    case "daily-limit":
      return `${DAILY_LIMIT_BODY}${suffix}`;
    case "inaccessible":
      return `${INACCESSIBLE_BODY}${suffix}`;
    case "rate-limit":
      return allowSubtitleRetryAction ? RATE_LIMIT_MESSAGE : RATE_LIMIT_MANUAL_MESSAGE;
    case "timeout":
      return `${TIMEOUT_BODY}${suffix}`;
    case "other":
      return buildOtherMessage(rawDetail, allowSubtitleRetryAction);
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export function classifyNativeVideoRuntimeError(
  error: unknown,
  options?: FormatNativeVideoRuntimeErrorOptions
): NativeVideoRuntimeErrorInfo {
  const allowSubtitleRetryAction = options?.allowSubtitleRetryAction ?? true;
  const rawDetail = extractRawText(error);
  const status = extractHttpStatus(error, rawDetail);
  const detailField = rawDetail ? { rawDetail } : {};

  if (isDailyLimitError(status, rawDetail)) {
    return {
      kind: "daily-limit",
      message: buildKindMessage("daily-limit", rawDetail, allowSubtitleRetryAction),
      ...detailField
    };
  }
  if (isInaccessibleError(status, rawDetail)) {
    return {
      kind: "inaccessible",
      message: buildKindMessage("inaccessible", rawDetail, allowSubtitleRetryAction),
      ...detailField
    };
  }
  if (isRateLimitError(status, rawDetail)) {
    return {
      kind: "rate-limit",
      message: buildKindMessage("rate-limit", rawDetail, allowSubtitleRetryAction),
      ...detailField
    };
  }
  if (isTimeoutError(status, rawDetail)) {
    return {
      kind: "timeout",
      message: buildKindMessage("timeout", rawDetail, allowSubtitleRetryAction),
      ...detailField
    };
  }
  return {
    kind: "other",
    message: buildKindMessage("other", rawDetail, allowSubtitleRetryAction),
    ...detailField
  };
}

export function formatNativeVideoRuntimeError(
  error: unknown,
  options?: FormatNativeVideoRuntimeErrorOptions
): string {
  return classifyNativeVideoRuntimeError(error, options).message;
}
