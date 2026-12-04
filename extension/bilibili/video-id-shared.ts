import { parseBvid } from "../shared/brand.js";
import {
  YOUTUBE_UNIT_CID,
  cleanYoutubeWatchUrl,
  decodeBiliEpisodeStorageKey,
  decodeVideoStorageBvid,
  detectSiteFromUrl,
  encodeBiliEpisodeStorageKey,
  extractYoutubeVideoId,
  isYoutubeAutoOpenEligible,
  isYoutubeWatchPage,
  normalizeSiteId,
  type BiliContentKind,
  type SiteId
} from "../shared/site.js";
import type { VideoRef } from "../shared/video-ref.js";

export type { BiliContentKind } from "../shared/site.js";

export type BiliResolvedTarget =
  | { kind: "ugc"; bvid: string; pageIndex?: number }
  | { kind: "ugc-av"; aid: string; pageIndex?: number }
  | { kind: "bangumi"; targetType: "ep" | "ss"; id: string }
  | { kind: "cheese"; targetType: "ep" | "ss"; id: string };

export interface ClipSignatureEpisodeHint {
  kind?: BiliContentKind;
  epId?: string;
  cid?: string;
}

function defaultHref(): string {
  return typeof location !== "undefined" ? location.href : "";
}

export function isReaderMode(url: string = defaultHref()): boolean {
  try {
    return new URL(url).searchParams.get("biliscript_reader") === "1";
  } catch {
    return false;
  }
}

export function stripReaderModeUrl(url: string = defaultHref()): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete("biliscript_reader");
    return parsed.toString();
  } catch {
    return url;
  }
}

const PLAYLIST_PATH_RE = /^\/list\/(?:watchlater|ml\d+|\d+)\/?$/;
const MEDIALIST_PATH_RE = /^\/medialist\/play\/.+$/;
const FESTIVAL_PATH_RE = /^\/festival\/[^/]+\/?$/;
const BANGUMI_PLAY_PATH_RE = /^\/bangumi\/play\/(ep|ss)([1-9]\d*)\/?$/i;
const CHEESE_PLAY_PATH_RE = /^\/cheese\/play\/(ep|ss)([1-9]\d*)\/?$/i;
const VIDEO_AV_PATH_RE = /^\/video\/av([1-9]\d*)(?:\/|$)/i;
const MEDIALIST_BVID_PATH_RE = /^\/medialist\/play\/[^/]+\/(BV[0-9A-Za-z]+)(?:\/|$)/;
const MEDIALIST_AV_PATH_RE = /^\/medialist\/play\/[^/]+\/av([1-9]\d*)(?:\/|$)/i;

export function isWatchlaterPage(url: string = defaultHref()): boolean {
  try {
    const pathname = new URL(url).pathname.replace(/\/+$/, "");
    return pathname === "/list/watchlater" || pathname === "/medialist/play/watchlater";
  } catch {
    return false;
  }
}

export function isMedialistPage(url: string = defaultHref()): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "www.bilibili.com" && MEDIALIST_PATH_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isPlaylistPage(url: string = defaultHref()): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === "www.bilibili.com" &&
      (PLAYLIST_PATH_RE.test(parsed.pathname) || MEDIALIST_PATH_RE.test(parsed.pathname))
    );
  } catch {
    return false;
  }
}

export function isBangumiPlayPage(url: string = defaultHref()): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "www.bilibili.com" && BANGUMI_PLAY_PATH_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isCheesePlayPage(url: string = defaultHref()): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "www.bilibili.com" && CHEESE_PLAY_PATH_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isFestivalPage(url: string = defaultHref()): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "www.bilibili.com" && FESTIVAL_PATH_RE.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function supportsReaderModeUrlSync(url: string = defaultHref()): boolean {
  const site = detectSiteFromUrl(url);
  switch (site) {
    case "youtube":
      return false;
    case "bilibili":
      return (
        !isPlaylistPage(url) &&
        !isFestivalPage(url) &&
        !isBangumiPlayPage(url) &&
        !isCheesePlayPage(url)
      );
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

export function isAutoOpenEligible(url: string = defaultHref()): boolean {
  const site = detectSiteFromUrl(url);
  switch (site) {
    case "youtube":
      return isYoutubeAutoOpenEligible(url);
    case "bilibili":
      break;
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "www.bilibili.com") {
      return false;
    }
    if (BANGUMI_PLAY_PATH_RE.test(parsed.pathname)) {
      return false;
    }
    if (CHEESE_PLAY_PATH_RE.test(parsed.pathname)) {
      return true;
    }
    if (MEDIALIST_PATH_RE.test(parsed.pathname)) {
      return Boolean(extractBvid(url) || extractAid(url));
    }
    if (!parsed.pathname.startsWith("/video/")) {
      return false;
    }
    const from = (parsed.searchParams.get("from") || "").toLowerCase();
    const business = (parsed.searchParams.get("business") || "").toLowerCase();
    if (from.includes("watchlater") || business.includes("watchlater")) {
      return false;
    }
    if (
      from.includes("fav") ||
      from.includes("collection") ||
      business.includes("fav") ||
      business.includes("collection")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isSupportedVideoPage(url: string = defaultHref()): boolean {
  const site = detectSiteFromUrl(url);
  switch (site) {
    case "youtube":
      return isYoutubeWatchPage(url);
    case "bilibili":
      break;
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
  if (isPlaylistPage(url) || isBangumiPlayPage(url) || isCheesePlayPage(url)) {
    return true;
  }
  if (isFestivalPage(url)) {
    return Boolean(extractBvid(url) || extractAid(url));
  }
  try {
    const parsed = new URL(url);
    return parsed.hostname === "www.bilibili.com" && /\/video\//.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function parseLiveRoomId(url: string = defaultHref()): string {
  try {
    const parsed = new URL(url);
    if (parsed.hostname !== "live.bilibili.com") {
      return "";
    }
    return parsed.pathname.match(/^\/(?:blanc\/)?(\d+)\/?$/)?.[1] ?? "";
  } catch {
    return "";
  }
}

export function isLiveRoomPage(
  url: string = defaultHref(),
  embedded: boolean = typeof window !== "undefined" ? window.self !== window.top : false
): boolean {
  if (!parseLiveRoomId(url)) return false;
  return embedded || !new URL(url).pathname.startsWith("/blanc/");
}

export function extractAid(url: string): string {
  const safe = String(url || "");
  try {
    const parsed = new URL(safe);
    if (parsed.hostname !== "www.bilibili.com") {
      return "";
    }
    const videoMatch = parsed.pathname.match(VIDEO_AV_PATH_RE);
    if (videoMatch?.[1]) {
      return videoMatch[1];
    }
    const medialistAvMatch = parsed.pathname.match(MEDIALIST_AV_PATH_RE);
    if (medialistAvMatch?.[1]) {
      return medialistAvMatch[1];
    }
    if (PLAYLIST_PATH_RE.test(parsed.pathname) || MEDIALIST_PATH_RE.test(parsed.pathname)) {
      const oid = String(parsed.searchParams.get("oid") || "").trim();
      if (/^[1-9]\d*$/.test(oid)) {
        return oid;
      }
    }
    const aidParam = String(parsed.searchParams.get("aid") || "").trim();
    if (/^[1-9]\d*$/.test(aidParam)) {
      return aidParam;
    }
  } catch {
    const avFallback = safe.match(/\/video\/av([1-9]\d*)(?:\/|\?|#|$)/i);
    if (avFallback?.[1]) {
      return avFallback[1];
    }
  }
  return "";
}

export function parseBiliUrlTarget(url: string): BiliResolvedTarget | null {
  const safe = String(url || "").trim();
  if (!safe) {
    return null;
  }
  try {
    const parsed = new URL(safe);
    if (parsed.hostname !== "www.bilibili.com") {
      return null;
    }
    const bangumiMatch = parsed.pathname.match(BANGUMI_PLAY_PATH_RE);
    if (bangumiMatch?.[1] && bangumiMatch[2]) {
      return {
        kind: "bangumi",
        targetType: bangumiMatch[1].toLowerCase() as "ep" | "ss",
        id: bangumiMatch[2]
      };
    }
    const cheeseMatch = parsed.pathname.match(CHEESE_PLAY_PATH_RE);
    if (cheeseMatch?.[1] && cheeseMatch[2]) {
      return {
        kind: "cheese",
        targetType: cheeseMatch[1].toLowerCase() as "ep" | "ss",
        id: cheeseMatch[2]
      };
    }
  } catch {
  }

  const pageIndex = extractPageIndex(safe);
  const bvid = extractBvid(safe);
  if (bvid) {
    return { kind: "ugc", bvid, ...(pageIndex > 1 ? { pageIndex } : {}) };
  }
  const aid = extractAid(safe);
  if (aid) {
    return { kind: "ugc-av", aid, ...(pageIndex > 1 ? { pageIndex } : {}) };
  }
  return null;
}

export function computeCurrentClipSignature(
  url: string = defaultHref(),
  activeEpisode?: ClipSignatureEpisodeHint
): string {
  const site = detectSiteFromUrl(url);
  switch (site) {
    case "youtube": {
      const videoId = extractYoutubeVideoId(url);
      return `youtube|${videoId}|${YOUTUBE_UNIT_CID}`;
    }
    case "bilibili": {
      const target = parseBiliUrlTarget(url);
      if (target?.kind === "bangumi" || target?.kind === "cheese") {
        if (target.targetType === "ep") {
          return `${target.kind}|ep|${target.id}`;
        }
        const hintEpId = String(activeEpisode?.epId || "").trim();
        const hintCid = String(activeEpisode?.cid || "").trim();
        if (hintEpId || hintCid) {
          return `${target.kind}|ss|${target.id}|${hintEpId}|${hintCid}`;
        }
        return `${target.kind}|ss|${target.id}`;
      }
      if (target?.kind === "ugc") {
        const page = extractPageIndex(url);
        return [target.bvid, page].map((item) => String(item || "").trim()).join("|");
      }
      if (target?.kind === "ugc-av") {
        const page = extractPageIndex(url);
        return [`av${target.aid}`, page].map((item) => String(item || "").trim()).join("|");
      }
      const bvid = extractBvid(url);
      const page = extractPageIndex(url);
      return [bvid, page].map((item) => String(item || "").trim()).join("|");
    }
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

export function extractBvid(url: string): string {
  const match = url.match(/\/video\/(BV[0-9A-Za-z]+)/);
  if (match?.[1]) {
    return match[1];
  }

  try {
    const parsed = new URL(url);
    const medialistMatch = parsed.pathname.match(MEDIALIST_BVID_PATH_RE);
    if (medialistMatch?.[1]) {
      return medialistMatch[1];
    }
    const fromQuery = parseBvid(parsed.searchParams.get("bvid"));
    if (fromQuery) {
      return fromQuery;
    }
  } catch {
  }

  return "";
}

export function extractVideoId(url: string = defaultHref()): string {
  const site = detectSiteFromUrl(url);
  switch (site) {
    case "youtube":
      return extractYoutubeVideoId(url);
    case "bilibili": {
      const bvid = extractBvid(url);
      if (bvid) {
        return bvid;
      }
      const target = parseBiliUrlTarget(url);
      if (target && (target.kind === "bangumi" || target.kind === "cheese") && target.targetType === "ep") {
        return encodeBiliEpisodeStorageKey(target.kind, target.id);
      }
      return "";
    }
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
}

const WATCHLATER_TRACKING_PARAM_NAMES = new Set([
  "biliscript_reader",
  "spm_id_from",
  "vd_source",
  "from_spmid",
  "buvid",
  "is_story_h5",
  "plat_id",
  "seid",
  "search_source",
  "unique_k",
  "bbid",
  "fbclid",
  "gclid"
]);

const WATCHLATER_TRACKING_PARAM_PREFIXES = ["share_", "utm_"];

function isWatchlaterTrackingParam(name: string): boolean {
  const normalized = name.toLowerCase();
  if (WATCHLATER_TRACKING_PARAM_NAMES.has(normalized)) {
    return true;
  }
  return WATCHLATER_TRACKING_PARAM_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

function cleanContextPreservingUrl(parsed: URL, normalizedPath: string): string {
  const cleaned = new URL(`https://www.bilibili.com${normalizedPath}`);
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!isWatchlaterTrackingParam(key)) {
      cleaned.searchParams.append(key, value);
    }
  }
  return cleaned.toString();
}

export function cleanVideoUrl(href: string = defaultHref()): string {
  const site = detectSiteFromUrl(href);
  switch (site) {
    case "youtube":
      return cleanYoutubeWatchUrl(href);
    case "bilibili":
      break;
    default: {
      const _exhaustive: never = site;
      return _exhaustive;
    }
  }
  try {
    const parsed = new URL(href);
    if (parsed.hostname !== "www.bilibili.com") {
      return href;
    }

    if (
      PLAYLIST_PATH_RE.test(parsed.pathname) ||
      MEDIALIST_PATH_RE.test(parsed.pathname) ||
      FESTIVAL_PATH_RE.test(parsed.pathname) ||
      BANGUMI_PLAY_PATH_RE.test(parsed.pathname) ||
      CHEESE_PLAY_PATH_RE.test(parsed.pathname)
    ) {
      return cleanContextPreservingUrl(parsed, parsed.pathname.replace(/\/+$/, ""));
    }

    const bvid = extractBvid(href);
    if (bvid) {
      const p = parsed.searchParams.get("p");
      const qs = p ? `?p=${encodeURIComponent(p)}` : "";
      return `https://www.bilibili.com/video/${bvid}/${qs}`;
    }
    const aid = extractAid(href);
    if (aid && VIDEO_AV_PATH_RE.test(parsed.pathname)) {
      const p = parsed.searchParams.get("p");
      const qs = p ? `?p=${encodeURIComponent(p)}` : "";
      return `https://www.bilibili.com/video/av${aid}/${qs}`;
    }
    return href;
  } catch {
    return href;
  }
}

export function buildReaderModeUrl(rawUrl: string): string {
  const base = cleanVideoUrl(rawUrl);
  try {
    const parsed = new URL(base);
    parsed.searchParams.set("biliscript_reader", "1");
    return parsed.toString();
  } catch {
    return base;
  }
}

export function extractPageIndex(url: string): number {
  return extractPageIndexFromUrl(url);
}

export function extractPageIndexFromUrl(url: string): number {
  try {
    const page = Number(new URL(String(url || "")).searchParams.get("p") || "1");
    return Number.isFinite(page) && page > 0 ? page : 1;
  } catch {
    return 1;
  }
}

export function buildCanonicalVideoUrl(
  videoId: string | VideoRef,
  pageIndex: number | string = 1,
  site?: SiteId,
  timeSec?: number
): string {
  const t = typeof timeSec === "number" && Number.isFinite(timeSec) && timeSec >= 0 ? Math.floor(timeSec) : -1;
  const fmtBili = (bv: string) => {
    const episode = decodeBiliEpisodeStorageKey(bv);
    if (episode) {
      const prefix = episode.kind === "bangumi" ? "bangumi" : "cheese";
      return `https://www.bilibili.com/${prefix}/play/ep${episode.epId}${t >= 0 ? `?t=${t}` : ""}`;
    }
    const p = Number(pageIndex);
    const q = `${p > 1 ? `p=${p}` : ""}${p > 1 && t >= 0 ? "&" : ""}${t >= 0 ? `t=${t}` : ""}`;
    return q ? `https://www.bilibili.com/video/${bv}/?${q}` : `https://www.bilibili.com/video/${bv}/`;
  };
  const fmtYt = (id: string) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}${t >= 0 ? `&t=${t}s` : ""}`;
  if (typeof videoId !== "string") {
    return videoId.site === "youtube" ? fmtYt(videoId.videoId) : fmtBili(videoId.bvid);
  }
  const safeId = String(videoId || "").trim();
  if (!safeId) return "";
  if (normalizeSiteId(site) === "youtube") {
    const decoded = decodeVideoStorageBvid(safeId);
    return decoded ? fmtYt(decoded) : "";
  }
  return fmtBili(safeId);
}

export function isSupportedBilibiliPage(url: unknown): boolean {
  try {
    const raw = String(url || "");
    const parsed = new URL(raw);
    if (parsed.hostname !== "www.bilibili.com") {
      return false;
    }
    if (
      PLAYLIST_PATH_RE.test(parsed.pathname) ||
      MEDIALIST_PATH_RE.test(parsed.pathname) ||
      BANGUMI_PLAY_PATH_RE.test(parsed.pathname) ||
      CHEESE_PLAY_PATH_RE.test(parsed.pathname)
    ) {
      return true;
    }
    if (FESTIVAL_PATH_RE.test(parsed.pathname)) {
      return Boolean(extractBvid(raw) || extractAid(raw));
    }
    return parsed.pathname.startsWith("/video/");
  } catch {
    return false;
  }
}

export function isSupportedPage(url: unknown): boolean {
  if (typeof url !== "string" || !url) {
    return false;
  }
  return isSupportedBilibiliPage(url) || isYoutubeWatchPage(url);
}
