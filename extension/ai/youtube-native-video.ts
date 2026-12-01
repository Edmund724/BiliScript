import { isYoutubeVideoId } from "../shared/brand.js";
import {
  extractYoutubeVideoId,
  isEncodedYoutubeStorageBvid,
  normalizeSiteId,
  type SiteId
} from "../shared/site.js";
import { isOfficialNativeSearchEndpoint } from "./native-web-search.js";

export const YOUTUBE_NATIVE_VIDEO_MAX_DURATION_SECONDS = 3600;
export const YOUTUBE_NATIVE_VIDEO_AGENTIC_THRESHOLD_SECONDS = 300;
export const YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION = "MEDIA_RESOLUTION_LOW" as const;

export type NativeVideoProcessingMode = "STATIC" | "AGENTIC";

export type NativeVideoMediaResolution =
  | "MEDIA_RESOLUTION_LOW"
  | "MEDIA_RESOLUTION_MEDIUM"
  | "MEDIA_RESOLUTION_HIGH";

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
  if (meta?.isLiveNow) {
    return {
      visible: true,
      eligible: false,
      reasonCode: "live",
      reasonText: "直播中不支持原生看片"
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
      reasonText: "视频超过 60 分钟上限，请使用字幕 + 混合召回"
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
      reasonText: "暂未获取到当前 YouTube 视频地址"
    };
  }

  return {
    visible: true,
    eligible: true,
    videoUrl,
    ...(validDuration !== undefined ? { durationSeconds: validDuration } : {})
  };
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
