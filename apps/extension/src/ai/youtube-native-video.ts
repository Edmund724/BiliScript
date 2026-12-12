import { isYoutubeVideoId } from "@biliscript/core/shared/brand";
import {
  detectSiteFromUrl,
  extractYoutubeVideoId,
  isEncodedYoutubeStorageBvid,
  normalizeSiteId,
  type SiteId
} from "../shared/site.js";
import {
  YOUTUBE_BROADCAST_RESTRICTED_MESSAGE,
  isYoutubeBroadcastRestricted,
  type YoutubeBroadcastPhase
} from "../youtube/broadcast-phase.js";
import { isOfficialNativeSearchEndpoint } from "./native-web-search.js";

export const YOUTUBE_NATIVE_VIDEO_MAX_DURATION_SECONDS = 3600;
export const YOUTUBE_NATIVE_VIDEO_AGENTIC_THRESHOLD_SECONDS = 300;
export const YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION = "MEDIA_RESOLUTION_LOW" as const;
export const YOUTUBE_NATIVE_VIDEO_LOW_RES_TOKENS_PER_SECOND = 100;
export const YOUTUBE_NATIVE_VIDEO_STANDARD_TOKENS_PER_SECOND = 300;

const NATIVE_VIDEO_OFFICIAL_ONLY_ERROR = "原生看片仅支持官方 Gemini 接口";
const NATIVE_VIDEO_MISSING_URL_ERROR = "暂未获取到当前 YouTube 视频地址";
const NATIVE_VIDEO_DURATION_EXCEEDED_ERROR = "视频超过 60 分钟上限，请使用字幕 + 混合召回";

const GEMINI_AGENTIC_VIDEO_MODEL_PREFIXES = [
  "gemini-4-",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite"
] as const;

export type NativeVideoProcessingMode = "STATIC" | "AGENTIC";

export type NativeVideoMediaResolution =
  | "MEDIA_RESOLUTION_LOW"
  | "MEDIA_RESOLUTION_MEDIUM"
  | "MEDIA_RESOLUTION_HIGH";

export interface NativeVideoProcessingPlan {
  mode: NativeVideoProcessingMode;
  mediaResolution?: NativeVideoMediaResolution;
}

export type NativeVideoDisableReason =
  | "live"
  | "private"
  | "unlisted"
  | "restricted"
  | "duration-exceeded"
  | "missing-video-id";

export type NativeVideoEligibility =
  | { visible: false }
  | { visible: true; eligible: true; videoUrl: string; durationSeconds?: number }
  | {
      visible: true;
      eligible: false;
      reasonCode: NativeVideoDisableReason;
      reasonText: string;
    };

export interface YoutubeNativeVideoMeta {
  site?: SiteId;
  videoId?: string;
  url?: string;
  durationSeconds?: number;
  isLiveNow?: boolean;
  isUpcoming?: boolean;
  broadcastPhase?: YoutubeBroadcastPhase;
  isPrivate?: boolean;
  isUnlisted?: boolean;
  playabilityStatus?: string;
  playabilityReason?: string;
}

export interface NativeVideoContextPayload {
  enabled: boolean;
  videoUrl: string;
  durationSeconds?: number;
  mode?: NativeVideoProcessingMode;
  mediaResolution?: NativeVideoMediaResolution;
}

export interface YoutubeNativeVideoPart {
  fileData: { fileUri: string };
  mediaProcessing: NativeVideoProcessingMode;
}

export function isOfficialGeminiNativeEndpoint(
  provider?: { protocol?: unknown; baseUrl?: unknown } | null
): boolean {
  if (!provider || provider.protocol !== "gemini") {
    return false;
  }
  return isOfficialNativeSearchEndpoint("gemini", provider.baseUrl);
}

export function buildCanonicalYoutubeWatchUrl(videoIdOrUrl: string): string {
  const raw = typeof videoIdOrUrl === "string" ? videoIdOrUrl.trim() : "";
  if (!raw || isEncodedYoutubeStorageBvid(raw)) {
    return "";
  }
  const fromUrl = extractYoutubeVideoId(raw);
  const videoId = fromUrl || (isYoutubeVideoId(raw) ? raw : "");
  return videoId ? `https://www.youtube.com/watch?v=${videoId}` : "";
}

export function evaluateYoutubeNativeVideoEligibility(input: {
  site?: SiteId;
  provider?: { protocol?: unknown; baseUrl?: unknown } | null;
  meta?: YoutubeNativeVideoMeta | null;
}): NativeVideoEligibility {
  const resolvedSite = input.site ?? input.meta?.site;
  if (normalizeSiteId(resolvedSite) !== "youtube") {
    return { visible: false };
  }
  if (!isOfficialGeminiNativeEndpoint(input.provider)) {
    return { visible: false };
  }

  const meta = input.meta;
  if (meta?.isLiveNow || meta?.isUpcoming || isYoutubeBroadcastRestricted(meta?.broadcastPhase)) {
    return {
      visible: true,
      eligible: false,
      reasonCode: "live",
      reasonText:
        meta?.isUpcoming || meta?.broadcastPhase === "upcoming"
          ? YOUTUBE_BROADCAST_RESTRICTED_MESSAGE
          : "直播中不支持原生看片"
    };
  }
  if (meta?.isPrivate) {
    return {
      visible: true,
      eligible: false,
      reasonCode: "private",
      reasonText: "私享视频不支持原生看片，仅公开视频可用"
    };
  }
  if (meta?.isUnlisted) {
    return {
      visible: true,
      eligible: false,
      reasonCode: "unlisted",
      reasonText: "不公开列出视频不支持原生看片，仅公开视频可用"
    };
  }

  const playabilityStatus = typeof meta?.playabilityStatus === "string" ? meta.playabilityStatus.trim() : "";
  if (playabilityStatus && playabilityStatus.toUpperCase() !== "OK") {
    return {
      visible: true,
      eligible: false,
      reasonCode: "restricted",
      reasonText: "非公开或受限视频不支持原生看片，仅公开视频可用"
    };
  }

  const rawDuration = Number(meta?.durationSeconds);
  const validDuration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : undefined;
  if (validDuration !== undefined && validDuration > YOUTUBE_NATIVE_VIDEO_MAX_DURATION_SECONDS) {
    return {
      visible: true,
      eligible: false,
      reasonCode: "duration-exceeded",
      reasonText: NATIVE_VIDEO_DURATION_EXCEEDED_ERROR
    };
  }

  const videoUrl =
    buildCanonicalYoutubeWatchUrl(typeof meta?.videoId === "string" ? meta.videoId : "") ||
    buildCanonicalYoutubeWatchUrl(typeof meta?.url === "string" ? meta.url : "");
  if (!videoUrl) {
    return {
      visible: true,
      eligible: false,
      reasonCode: "missing-video-id",
      reasonText: NATIVE_VIDEO_MISSING_URL_ERROR
    };
  }

  return {
    visible: true,
    eligible: true,
    videoUrl,
    ...(validDuration !== undefined ? { durationSeconds: validDuration } : {})
  };
}

export function estimateNativeVideoInputTokens(
  plan: Pick<NativeVideoProcessingPlan, "mediaResolution">,
  durationSeconds?: unknown
): number {
  const seconds = Number(durationSeconds);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 0;
  }
  const tokensPerSecond =
    plan.mediaResolution === YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
      ? YOUTUBE_NATIVE_VIDEO_LOW_RES_TOKENS_PER_SECOND
      : YOUTUBE_NATIVE_VIDEO_STANDARD_TOKENS_PER_SECOND;
  return Math.round(seconds * tokensPerSecond);
}

export function buildYoutubeNativeVideoPart(
  videoUrl: string,
  mode: NativeVideoProcessingMode = "STATIC"
): YoutubeNativeVideoPart {
  return {
    fileData: { fileUri: videoUrl },
    mediaProcessing: mode
  };
}

const sessionAgenticUnsupportedModels = new Set<string>();

function normalizeGeminiVideoModelKey(model: unknown): string {
  if (typeof model !== "string") {
    return "";
  }
  const lowered = model.trim().toLowerCase();
  if (!lowered) {
    return "";
  }
  return lowered.replace(/^models\//, "").trim();
}

function supportsGeminiAgenticVideoModel(model: unknown): boolean {
  const key = normalizeGeminiVideoModelKey(model);
  if (!key) {
    return false;
  }
  return GEMINI_AGENTIC_VIDEO_MODEL_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export function resetSessionAgenticUnsupportedModels(): void {
  sessionAgenticUnsupportedModels.clear();
}

function resolveNativeVideoProcessingPlan(input: {
  purpose: "overview" | "chat";
  durationSeconds?: number;
  model?: unknown;
  agenticUnsupportedModels?: ReadonlySet<string> | null;
}): NativeVideoProcessingPlan {
  if (input.purpose === "overview") {
    return {
      mode: "STATIC",
      mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
    };
  }

  const rawDuration = Number(input.durationSeconds);
  const validDuration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : undefined;
  if (
    validDuration !== undefined &&
    validDuration > YOUTUBE_NATIVE_VIDEO_AGENTIC_THRESHOLD_SECONDS &&
    validDuration <= YOUTUBE_NATIVE_VIDEO_MAX_DURATION_SECONDS
  ) {
    const modelKey = normalizeGeminiVideoModelKey(input.model);
    const blocked = modelKey ? Boolean(input.agenticUnsupportedModels?.has(modelKey)) : true;
    if (modelKey && !blocked && supportsGeminiAgenticVideoModel(modelKey)) {
      return { mode: "AGENTIC" };
    }
  }

  return {
    mode: "STATIC",
    mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
  };
}

function pickPositiveDuration(...values: unknown[]): number | undefined {
  for (const value of values) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric;
    }
  }
  return undefined;
}

export interface ResolveNativeVideoRunInput {
  purpose: "overview" | "chat";
  site?: SiteId;
  provider?: { protocol?: unknown; baseUrl?: unknown; model?: unknown } | null;
  nativeVideo?: NativeVideoContextPayload | null;
  contextUrl?: unknown;
  durationSeconds?: unknown;
  agenticUnsupportedModels?: Set<string> | null;
}

export type ResolvedNativeVideoRun =
  | { status: "inactive" }
  | { status: "rejected"; error: string }
  | {
      status: "active";
      readonly payload: NativeVideoContextPayload;
      readonly plan: NativeVideoProcessingPlan;
      fallbackToStaticOnError(error: unknown): NativeVideoContextPayload | null;
    };

export function resolveNativeVideoRun(input: ResolveNativeVideoRunInput): ResolvedNativeVideoRun {
  if (input.nativeVideo?.enabled !== true) {
    return { status: "inactive" };
  }

  const contextUrl = typeof input.contextUrl === "string" ? input.contextUrl : "";
  const resolvedSite = normalizeSiteId(input.site ?? (contextUrl ? detectSiteFromUrl(contextUrl) : undefined));
  if (resolvedSite !== "youtube" || !isOfficialGeminiNativeEndpoint(input.provider)) {
    return { status: "rejected", error: NATIVE_VIDEO_OFFICIAL_ONLY_ERROR };
  }

  const videoUrl =
    buildCanonicalYoutubeWatchUrl(input.nativeVideo.videoUrl) ||
    buildCanonicalYoutubeWatchUrl(contextUrl);
  if (!videoUrl) {
    return { status: "rejected", error: NATIVE_VIDEO_MISSING_URL_ERROR };
  }

  const durationSeconds = pickPositiveDuration(input.nativeVideo.durationSeconds, input.durationSeconds);
  if (durationSeconds !== undefined && durationSeconds > YOUTUBE_NATIVE_VIDEO_MAX_DURATION_SECONDS) {
    return { status: "rejected", error: NATIVE_VIDEO_DURATION_EXCEEDED_ERROR };
  }

  const unsupportedModels = input.agenticUnsupportedModels ?? sessionAgenticUnsupportedModels;
  let currentPlan = resolveNativeVideoProcessingPlan({
    purpose: input.purpose,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    model: input.provider?.model,
    agenticUnsupportedModels: unsupportedModels
  });

  const buildPayload = (plan: NativeVideoProcessingPlan): NativeVideoContextPayload => ({
    enabled: true,
    videoUrl,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    mode: plan.mode,
    ...(plan.mediaResolution !== undefined ? { mediaResolution: plan.mediaResolution } : {})
  });

  let currentPayload = buildPayload(currentPlan);

  return {
    status: "active",
    get payload() {
      return currentPayload;
    },
    get plan() {
      return currentPlan;
    },
    fallbackToStaticOnError(error: unknown): NativeVideoContextPayload | null {
      if (currentPlan.mode !== "AGENTIC" || !isAgenticMediaProcessingUnsupportedError(error)) {
        return null;
      }
      const modelKey = normalizeGeminiVideoModelKey(input.provider?.model);
      if (modelKey) {
        unsupportedModels.add(modelKey);
      }
      currentPlan = {
        mode: "STATIC",
        mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
      };
      currentPayload = buildPayload(currentPlan);
      return currentPayload;
    }
  };
}

const NON_400_HTTP_STATUS_RE = /\bhttp\s+(?:401|403|404|408|409|413|429|5\d\d)\b/i;
const NON_AGENTIC_ERROR_SIGNALS = [
  "permission_denied",
  "permission denied",
  "unauthenticated",
  "not_found",
  "resource_exhausted",
  "rate limit",
  "quota exceeded",
  "deadline_exceeded",
  "timed out",
  "timeout",
  "failed to fetch",
  "fetch failed",
  "network error",
  "video unavailable",
  "private video",
  "cannot access",
  "inaccessible"
];
const UNRELATED_UNKNOWN_FIELD_RE = /unknown\s+name\s+["']?(?:thinkingconfig|thinking_config|googlesearch|google_search|tools|toolconfig|tool_config)["']?/i;

function extractErrorTextForAgenticCheck(error: unknown): { status: number | null; text: string } {
  if (typeof error === "string") {
    return { status: null, text: error };
  }
  if (!error || typeof error !== "object") {
    return { status: null, text: "" };
  }
  const rawStatus = "status" in error ? Number(error.status) : NaN;
  const status = Number.isInteger(rawStatus) && rawStatus > 0 ? rawStatus : null;
  const parts: string[] = [];
  if ("message" in error && typeof error.message === "string" && error.message) {
    parts.push(error.message);
  }
  if ("detail" in error && typeof error.detail === "string" && error.detail) {
    parts.push(error.detail);
  }
  if ("error" in error && typeof error.error === "string" && error.error) {
    parts.push(error.error);
  }
  return { status, text: parts.join(" ") };
}

export function isAgenticMediaProcessingUnsupportedError(error: unknown): boolean {
  const { status, text } = extractErrorTextForAgenticCheck(error);
  if (status !== null && status !== 400) {
    return false;
  }
  const lower = text.trim().toLowerCase();
  if (!lower) {
    return false;
  }
  if (status === null && NON_400_HTTP_STATUS_RE.test(lower)) {
    return false;
  }
  for (const signal of NON_AGENTIC_ERROR_SIGNALS) {
    if (lower.includes(signal)) {
      return false;
    }
  }

  const has400Signal =
    status === 400 ||
    /\bhttp\s*400\b/i.test(lower) ||
    /\b400\b/.test(lower) ||
    lower.includes("invalid_argument") ||
    lower.includes("invalid argument");
  if (!has400Signal) {
    return false;
  }

  if (
    lower.includes("mediaprocessing") ||
    lower.includes("media_processing") ||
    /\bagentic\b/.test(lower)
  ) {
    return true;
  }

  if (lower.includes("unknown name") && !UNRELATED_UNKNOWN_FIELD_RE.test(lower)) {
    return true;
  }

  return false;
}
