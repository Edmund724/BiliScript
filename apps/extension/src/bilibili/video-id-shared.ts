import {
  avToBvid,
  bvidToAid,
  buildCanonicalVideoUrl,
  buildReaderModeUrl,
  cleanVideoUrl as cleanVideoUrlPure,
  computeCurrentClipSignature as computeCurrentClipSignaturePure,
  extractAid,
  extractBvid,
  extractPageIndex,
  extractPageIndexFromUrl,
  extractVideoId as extractVideoIdPure,
  isAutoOpenEligible as isAutoOpenEligiblePure,
  isBangumiPlayPage as isBangumiPlayPagePure,
  isCheesePlayPage as isCheesePlayPagePure,
  isFestivalPage as isFestivalPagePure,
  isLiveRoomPage as isLiveRoomPagePure,
  isMedialistPage as isMedialistPagePure,
  isPlaylistPage as isPlaylistPagePure,
  isReaderMode as isReaderModePure,
  isSupportedBilibiliPage,
  isSupportedPage,
  isSupportedVideoPage as isSupportedVideoPagePure,
  isWatchlaterPage as isWatchlaterPagePure,
  parseBiliUrlTarget,
  parseLiveRoomId as parseLiveRoomIdPure,
  resolveSafeVideoNavigationUrl,
  stripReaderModeUrl as stripReaderModeUrlPure,
  supportsReaderModeUrlSync as supportsReaderModeUrlSyncPure,
  type BiliContentKind,
  type BiliResolvedTarget,
  type ClipSignatureEpisodeHint
} from "@biliscript/core/bilibili/video-id-shared";

export {
  avToBvid,
  bvidToAid,
  buildCanonicalVideoUrl,
  buildReaderModeUrl,
  extractAid,
  extractBvid,
  extractPageIndex,
  extractPageIndexFromUrl,
  isSupportedBilibiliPage,
  isSupportedPage,
  parseBiliUrlTarget,
  resolveSafeVideoNavigationUrl,
  type BiliContentKind,
  type BiliResolvedTarget,
  type ClipSignatureEpisodeHint
};

const POS_INT_RE = /^[1-9]\d*$/;

function defaultHref(): string {
  return typeof location !== "undefined" ? location.href : "";
}

export function isReaderMode(url: string = defaultHref()): boolean {
  return isReaderModePure(url);
}

export function stripReaderModeUrl(url: string = defaultHref()): string {
  return stripReaderModeUrlPure(url);
}

export function isWatchlaterPage(url: string = defaultHref()): boolean {
  return isWatchlaterPagePure(url);
}

export function isMedialistPage(url: string = defaultHref()): boolean {
  return isMedialistPagePure(url);
}

export function isPlaylistPage(url: string = defaultHref()): boolean {
  return isPlaylistPagePure(url);
}

export function isBangumiPlayPage(url: string = defaultHref()): boolean {
  return isBangumiPlayPagePure(url);
}

export function isCheesePlayPage(url: string = defaultHref()): boolean {
  return isCheesePlayPagePure(url);
}

export function isFestivalPage(url: string = defaultHref()): boolean {
  return isFestivalPagePure(url);
}

export function supportsReaderModeUrlSync(url: string = defaultHref()): boolean {
  return supportsReaderModeUrlSyncPure(url);
}

export function isAutoOpenEligible(url: string = defaultHref()): boolean {
  return isAutoOpenEligiblePure(url);
}

export function isSupportedVideoPage(url: string = defaultHref()): boolean {
  return isSupportedVideoPagePure(url);
}

export function parseLiveRoomId(url: string = defaultHref()): string {
  return parseLiveRoomIdPure(url);
}

export function isLiveRoomPage(
  url: string = defaultHref(),
  embedded: boolean = typeof window !== "undefined" ? window.self !== window.top : false
): boolean {
  return isLiveRoomPagePure(url, embedded);
}

export function readDomActiveEpisodeHint(url: string = defaultHref()): ClipSignatureEpisodeHint | undefined {
  if (typeof document === "undefined") return undefined;
  const target = parseBiliUrlTarget(url);
  if (!target || (target.kind !== "bangumi" && target.kind !== "cheese") || target.targetType !== "ss") {
    return undefined;
  }
  const epRe = new RegExp(`/${target.kind}/play/ep([1-9]\\d*)`, "i");
  const el = document.querySelector<HTMLElement>(
    '.ep-item.on a[href*="/play/ep"],[class*="cursor"] a[href*="/play/ep"],[class*="active"] a[href*="/play/ep"],[data-ep-id].on,[data-ep-id].active'
  );
  const epId =
    el?.getAttribute("href")?.match(epRe)?.[1] ||
    (el?.getAttribute("data-ep-id") || "").trim().match(POS_INT_RE)?.[0] ||
    document.querySelector('link[rel="canonical"]')?.getAttribute("href")?.match(epRe)?.[1] ||
    "";
  const cid = (el?.getAttribute("data-cid") || "").trim().match(POS_INT_RE)?.[0] || "";
  return epId || cid ? { kind: target.kind, epId, cid } : undefined;
}

export function computeCurrentClipSignature(
  url: string = defaultHref(),
  activeEpisode?: ClipSignatureEpisodeHint
): string {
  const resolvedHint = activeEpisode ?? readDomActiveEpisodeHint(url);
  return computeCurrentClipSignaturePure(url, resolvedHint);
}

export function extractVideoId(url: string = defaultHref()): string {
  return extractVideoIdPure(url);
}

export function cleanVideoUrl(href: string = defaultHref()): string {
  return cleanVideoUrlPure(href);
}

export const WATCHLATER_REMOVE_SETTING_KEY = "enableWatchLaterRemoveButton" as const;
