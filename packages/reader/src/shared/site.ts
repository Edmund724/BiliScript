import {
  cleanYoutubeWatchUrl as cleanYoutubeWatchUrlPure,
  detectSiteFromUrl as detectSiteFromUrlPure,
  extractYoutubeVideoId as extractYoutubeVideoIdPure,
  isYoutubeAutoOpenEligible as isYoutubeAutoOpenEligiblePure,
  isYoutubeWatchPage as isYoutubeWatchPagePure,
  parseYoutubeRouteSurface as parseYoutubeRouteSurfacePure,
  type SiteId,
  type YoutubeBroadcastPhase,
  type YoutubeRouteSurface
} from "@biliscript/core/shared/site";

export {
  BILI_CHEESE_STORAGE_KEY_PREFIX,
  BILI_PGC_STORAGE_KEY_PREFIX,
  YOUTUBE_STORAGE_KEY_PREFIX,
  YOUTUBE_UNIT_CID,
  decodeBiliEpisodeStorageKey,
  decodeVideoStorageBvid,
  encodeBiliEpisodeStorageKey,
  encodeVideoStorageBvid,
  extractYoutubeVideoIdFromTarget,
  formatBiliStorageDisplayId,
  getSiteCapabilities,
  isBiliEpisodeStorageKey,
  isEncodedYoutubeStorageBvid,
  isToastEligibleHostPage,
  normalizeSiteId,
  resolveVideoStorageKey,
  type BiliContentKind,
  type SiteCapabilities,
  type SiteId,
  type VideoStorageKey,
  type YoutubeBroadcastPhase,
  type YoutubeRouteSurface
} from "@biliscript/core/shared/site";

function defaultHref(): string {
  return typeof location !== "undefined" ? location.href : "";
}

export function detectSiteFromUrl(url?: unknown): SiteId {
  return detectSiteFromUrlPure(arguments.length === 0 ? defaultHref() : url);
}

export function detectActiveSite(): SiteId {
  return detectSiteFromUrlPure(defaultHref());
}

export function parseYoutubeRouteSurface(url?: unknown): YoutubeRouteSurface | null {
  return parseYoutubeRouteSurfacePure(arguments.length === 0 ? defaultHref() : url);
}

export function extractYoutubeVideoId(url?: unknown): string {
  return extractYoutubeVideoIdPure(arguments.length === 0 ? defaultHref() : url);
}

export function isYoutubeWatchPage(url?: unknown): boolean {
  return isYoutubeWatchPagePure(arguments.length === 0 ? defaultHref() : url);
}

export function isYoutubeAutoOpenEligible(
  url?: unknown,
  phase?: YoutubeBroadcastPhase
): boolean {
  return isYoutubeAutoOpenEligiblePure(arguments.length === 0 ? defaultHref() : url, phase);
}

export function cleanYoutubeWatchUrl(url?: string): string {
  return cleanYoutubeWatchUrlPure(arguments.length === 0 ? defaultHref() : (url ?? ""));
}
