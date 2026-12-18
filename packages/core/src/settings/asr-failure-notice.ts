import type { NoSubtitleReason } from "../shared/video-dto.js";

export type AsrRemedy = "open-settings" | "retry-later" | "none";

export interface AsrFailureDetailInput {
  status?: number | string | null;
  detail?: string | number | null;
}

export interface AsrFailureNotice {
  cause: string;
  remedyText: string;
  remedy: AsrRemedy;
  detail: string;
}

export const STATUS_LINE_BASE = "当前视频无字幕。";
export const SIDEPANEL_BASE = "当前视频没有字幕，无法总结。";

export const SIDEPANEL_EMPTY_NOTICE = "这个视频没有识别到语音内容，无法总结。";
export const SIDEPANEL_ASR_DISABLED_NOTICE = "当前视频无字幕，自动转写未开启";

export const ASR_FAILURE_DETAIL_MAX_CHARS = 80;
export const OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR = "请先下载离线语音模型后再测试";

type NonNullReason = NonNullable<NoSubtitleReason>;

interface CopyEntry {
  cause: string;
  remedyText: string;
  remedy: AsrRemedy;
  allowDetail: boolean;
  retryOnSend: boolean;
  isAsrFailureKind: boolean;
}

type StandardReason = Exclude<NonNullReason, "asr-offline-model-required">;

const OFFLINE_MODEL_REQUIRED_ENTRY: CopyEntry = {
  cause: "需先下载离线语音模型（约 230 MB）。",
  remedyText: "可在上方横幅点击「立即下载并转写」下载后自动转写",
  remedy: "none",
  allowDetail: false,
  retryOnSend: false,
  isAsrFailureKind: false
};

const COPY_TABLE: Record<StandardReason, CopyEntry> = {
  "upower-exclusive": {
    cause: "该视频为充电专属视频，未开通充电无法获取完整音轨。",
    remedyText: "开通充电后可重新抓取生成字幕",
    remedy: "retry-later",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: false
  },
  "bili-login-required": {
    cause: "未登录 B 站，无法获取视频自带字幕。",
    remedyText: "请登录 B 站后重新抓取",
    remedy: "retry-later",
    allowDetail: false,
    retryOnSend: true,
    isAsrFailureKind: false
  },
  "bili-vip-required": {
    cause: "当前剧集或课程需开通大会员/购买课程，无法获取完整音轨进行转写。",
    remedyText: "开通对应权限后可重新抓取生成字幕",
    remedy: "retry-later",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: false
  },
  "bili-preview-only": {
    cause: "当前剧集/课程处于试看状态，无法完整转写。",
    remedyText: "开通大会员或购买课程后可重新抓取完整字幕",
    remedy: "retry-later",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: false
  },
  "bili-region-limited": {
    cause: "当前剧集受版权地区限制，无法获取音轨进行转写。",
    remedyText: "",
    remedy: "none",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: false
  },
  "youtube-no-subtitles": {
    cause: "该 YouTube 视频未提供原生字幕或自动字幕。",
    remedyText: "",
    remedy: "none",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: false
  },
  "youtube-captions-unavailable": {
    cause: "未能获取该 YouTube 视频的字幕正文。",
    remedyText: "请尝试在页面开启视频原生字幕开关后重试",
    remedy: "retry-later",
    allowDetail: false,
    retryOnSend: true,
    isAsrFailureKind: false
  },
  "no-asr-config": {
    cause: "语音识别平台不可用：未配置平台、域名未授权，或这个模型不存在。",
    remedyText: "请到设置页检查语音转写平台",
    remedy: "open-settings",
    allowDetail: true,
    retryOnSend: true,
    isAsrFailureKind: true
  },
  "asr-disabled": {
    cause: "未开启自动语音转写。",
    remedyText: "可点击手动转写，或在设置页调整「无字幕语音转写」策略",
    remedy: "open-settings",
    allowDetail: false,
    retryOnSend: true,
    isAsrFailureKind: false
  },
  "asr-siliconflow-paid-blocked": {
    cause: "当前硅基流动语音转写模型已转为按量计费，已阻止自动转写以避免意外扣费。",
    remedyText: "请到设置页切换免费语音转写平台，或手动确认后继续使用",
    remedy: "open-settings",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: false
  },
  "asr-auth": {
    cause: "语音识别平台拒绝了本次请求：API Key 无效、已过期，或没有权限。",
    remedyText: "请到设置页检查或更换 API Key",
    remedy: "open-settings",
    allowDetail: true,
    retryOnSend: true,
    isAsrFailureKind: true
  },
  "asr-quota": {
    cause: "语音识别平台的额度或余额不足。",
    remedyText: "请到平台充值，或稍后重试",
    remedy: "retry-later",
    allowDetail: true,
    retryOnSend: false,
    isAsrFailureKind: true
  },
  "asr-ratelimit": {
    cause: "请求过于频繁，已被语音识别平台限流。",
    remedyText: "请稍后重试",
    remedy: "retry-later",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: true
  },
  "asr-network": {
    cause: "无法连接语音识别平台（网络不通或请求超时）。",
    remedyText: "请检查网络后重新抓取",
    remedy: "retry-later",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: true
  },
  "asr-media": {
    cause: "这个视频的音轨下载或解码失败（可能受保护，或文件过大）。",
    remedyText: "可换一个视频，或稍后重新抓取",
    remedy: "retry-later",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: true
  },
  "asr-server": {
    cause: "语音识别平台暂时不可用（服务端错误）。",
    remedyText: "请稍后重新抓取",
    remedy: "retry-later",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: true
  },
  "asr-unknown": {
    cause: "语音识别失败，未能识别具体原因。",
    remedyText: "可重新抓取或稍后重试",
    remedy: "retry-later",
    allowDetail: true,
    retryOnSend: false,
    isAsrFailureKind: true
  },
  "asr-empty": {
    cause: "未识别到语音内容，这个视频可能没有人声。",
    remedyText: "",
    remedy: "none",
    allowDetail: false,
    retryOnSend: false,
    isAsrFailureKind: false
  }
};

const NULL_REASON_ENTRY: CopyEntry = {
  cause: "",
  remedyText: "可在设置页配置语音识别平台自动生成字幕。",
  remedy: "open-settings",
  allowDetail: false,
  retryOnSend: false,
  isAsrFailureKind: false
};

const UNKNOWN_ENTRY = COPY_TABLE["asr-unknown"];

function isStandardReason(reason: unknown): reason is StandardReason {
  return typeof reason === "string" && Object.hasOwn(COPY_TABLE, reason);
}

function lookupCopyEntry(reason: unknown): CopyEntry | null {
  if (
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    reason === "asr-offline-model-required"
  ) {
    return OFFLINE_MODEL_REQUIRED_ENTRY;
  }
  return isStandardReason(reason) ? COPY_TABLE[reason] : null;
}

export function reasonFromFailureKind(kind: unknown): NoSubtitleReason {
  if (!isStandardReason(kind)) {
    return "asr-unknown";
  }
  return COPY_TABLE[kind].isAsrFailureKind ? kind : "asr-unknown";
}

function normalizeDetailText(value: unknown): string {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatAsrFailureDetail(input?: AsrFailureDetailInput | null): string {
  const status = Number(input?.status);
  const hasStatus = Number.isFinite(status) && status > 0;
  const text = normalizeDetailText(input?.detail);
  const parts: string[] = [];
  if (hasStatus) {
    parts.push(`HTTP ${status}`);
  }
  if (text) {
    parts.push(text);
  }
  if (parts.length === 0) {
    return "";
  }
  const content = parts.join(": ").slice(0, ASR_FAILURE_DETAIL_MAX_CHARS);
  return `（错误详情：${content}）`;
}

export function getAsrFailureNotice(reason: NoSubtitleReason, detail?: AsrFailureDetailInput | null): AsrFailureNotice {
  const matched = reason === null ? NULL_REASON_ENTRY : lookupCopyEntry(reason);
  const entry = matched ?? UNKNOWN_ENTRY;
  return {
    cause: entry.cause,
    remedyText: entry.remedyText,
    remedy: entry.remedy,
    detail: matched?.allowDetail ? formatAsrFailureDetail(detail) : ""
  };
}

export function requiresAsrSetup(reason: NoSubtitleReason): boolean {
  return getAsrFailureNotice(reason).remedy === "open-settings";
}

export function canOfferManualAsrReason(reason: NoSubtitleReason): boolean {
  return (
    reason === null ||
    reason === "youtube-no-subtitles" ||
    reason === "youtube-captions-unavailable" ||
    reason === "asr-disabled" ||
    reason === "asr-siliconflow-paid-blocked"
  );
}

export function canTriggerOnDemandAsrReason(reason: NoSubtitleReason): boolean {
  return (
    reason === null ||
    reason === "asr-disabled" ||
    reason === "youtube-no-subtitles" ||
    reason === "no-asr-config" ||
    reason === "asr-auth" ||
    reason === "asr-siliconflow-paid-blocked" ||
    reason === "asr-offline-model-required"
  );
}

export const ASR_NOT_CONFIGURED_ERROR_CODE = "ASR_NOT_CONFIGURED";

export function createAsrNotConfiguredError(message: string): Error & { code: string } {
  return Object.assign(new Error(message), { code: ASR_NOT_CONFIGURED_ERROR_CODE });
}

export function isAsrNotConfiguredError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === ASR_NOT_CONFIGURED_ERROR_CODE
  );
}

export function canRetryNoSubtitleOnSend(reason: NoSubtitleReason): boolean {
  return Boolean(lookupCopyEntry(reason)?.retryOnSend);
}

export function buildAsrNoSubtitleMessage(
  surface: "status-line" | "sidepanel",
  reason: NoSubtitleReason,
  detail?: AsrFailureDetailInput | null
): string {
  if (surface === "sidepanel" && reason === "asr-empty") {
    return SIDEPANEL_EMPTY_NOTICE;
  }
  if (surface === "sidepanel" && reason === "asr-disabled") {
    return SIDEPANEL_ASR_DISABLED_NOTICE;
  }
  const base = surface === "sidepanel" ? SIDEPANEL_BASE : STATUS_LINE_BASE;
  const notice = getAsrFailureNotice(reason, detail);
  return [base, notice.cause, notice.remedyText, notice.detail].filter(Boolean).join(" ");
}

export function formatAsrFailureNoticeMessage(
  reason: NoSubtitleReason,
  detailLine = ""
): string {
  const notice = getAsrFailureNotice(reason);
  return [notice.cause, notice.remedyText, detailLine].filter(Boolean).join(" ");
}

const PROBE_AUTH_ERROR_RE =
  /\bHTTP\s*(?:401|403)\b|\b(?:token\s+is\s+invalid|invalid[_\s-]?token|invalid[_\s-]?api[_\s-]?key|unauthorized|authfailure|authentication\s+failed)\b/i;

export function formatAsrProbeFailureMessage(error?: string | null): string {
  const trimmed = String(error ?? "").trim();
  if (trimmed === OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR) return trimmed;
  if (trimmed.startsWith("阿里云百炼鉴权失败")) {
    return "阿里云百炼鉴权失败，请确认使用华北2（北京）地域 API Key";
  }
  if (trimmed.startsWith("阿里云百炼免费额度") || /\bHTTP\s*402\b/i.test(trimmed)) {
    return "转写额度不足，请检查平台剩余额度和账户余额";
  }
  if (/腾讯云.*(?:密钥|签名|SecretId)/i.test(trimmed)) {
    return "腾讯云转写验证失败，请检查 SecretId 和 SecretKey";
  }
  if (/离线语音|离线模型/.test(trimmed)) {
    return "离线转写不可用，请检查浏览器支持情况和模型下载状态";
  }
  if (PROBE_AUTH_ERROR_RE.test(trimmed)) {
    return "转写平台未授权，请检查 API Key 和访问权限";
  }
  if (/\bHTTP\s*429\b|触发限流/i.test(trimmed)) {
    return "转写请求过于频繁或额度不足，请稍后重试或检查额度";
  }
  if (trimmed.includes("DeepSeek") && /密钥|API Key/.test(trimmed)) {
    return "请先在 AI 平台中配置并启用 DeepSeek 密钥";
  }
  return "暂时无法验证转写服务，请检查网络、接口地址和模型后重试";
}
