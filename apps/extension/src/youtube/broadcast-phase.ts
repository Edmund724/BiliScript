import { YOUTUBE_BROADCAST_RESTRICTED_MESSAGE } from "@biliscript/core/shared/content-error-sentinels";
import {
  isYoutubeBroadcastRestricted,
  type YoutubeBroadcastPhase
} from "@biliscript/core/shared/site";
import { parseYoutubeRouteSurface } from "@biliscript/reader/shared/site";

export {
  YOUTUBE_BROADCAST_RESTRICTED_MESSAGE,
  isYoutubeBroadcastRestricted,
  type YoutubeBroadcastPhase
};

export function isYoutubeShortsPage(url?: unknown): boolean {
  const target = arguments.length === 0 ? (typeof location !== "undefined" ? location.href : "") : url;
  return parseYoutubeRouteSurface(target)?.surface === "shorts";
}

export function isYoutubeLivePage(url?: unknown): boolean {
  const target = arguments.length === 0 ? (typeof location !== "undefined" ? location.href : "") : url;
  return parseYoutubeRouteSurface(target)?.surface === "live";
}

export interface YoutubeBroadcastPhaseInput {
  isLiveContent?: boolean;
  isLiveNow?: boolean;
  isUpcoming?: boolean;
  playabilityStatus?: string;
  liveBroadcastStartTimestamp?: string;
  liveBroadcastEndTimestamp?: string;
  duration?: number;
  hasVodStream?: boolean;
  nowMs?: number;
}

export function resolveYoutubeBroadcastPhase(
  input: YoutubeBroadcastPhaseInput | null | undefined
): YoutubeBroadcastPhase {
  if (!input) {
    return "vod";
  }
  if (input.isLiveNow === true) {
    return "live-now";
  }
  const status = String(input.playabilityStatus || "").trim().toUpperCase();
  if (status === "LIVE_STREAM_OFFLINE" || input.isUpcoming === true) {
    return "upcoming";
  }
  const startTs = String(input.liveBroadcastStartTimestamp || "").trim();
  if (startTs) {
    const endTs = String(input.liveBroadcastEndTimestamp || "").trim();
    const duration = Number(input.duration);
    const hasDuration = Number.isFinite(duration) && duration > 0;
    const startMs = Date.parse(startTs);
    const nowMs = input.nowMs ?? Date.now();
    if (
      (!endTs && !hasDuration && input.hasVodStream !== true) ||
      (Number.isFinite(startMs) && startMs > nowMs && !hasDuration)
    ) {
      return "upcoming";
    }
  }
  if (input.isLiveContent === true) {
    return "live-replay";
  }
  return "vod";
}
