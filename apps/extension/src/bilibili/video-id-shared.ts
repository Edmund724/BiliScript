import { parseBvid } from "@biliscript/core/shared/brand";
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
import type { VideoRef } from "@biliscript/core/shared/video-ref";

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

const BILI_HOST = "www.bilibili.com";
const BILI_ORIGIN = "https://www.bilibili.com";
const POS_INT_RE = /^[1-9]\d*$/;
const MEDIALIST_PATH_RE = /^\/medialist\/play\/.+$/;
const ANY_PLAYLIST_RE = /^\/(?:list\/(?:watchlater|ml\d+|\d+)\/?|medialist\/play\/.+)$/;
const FESTIVAL_PATH_RE = /^\/festival\/[^/]+\/?$/;
const PLAY_PATH_RE = /^\/(bangumi|cheese)\/play\/(ep|ss)([1-9]\d*)\/?$/i;
const AV_PATH_RE = /^\/(?:video|medialist\/play\/[^/]+)\/av([1-9]\d*)(?:\/|$)/i;
const MEDIALIST_BVID_PATH_RE = /^\/medialist\/play\/[^/]+\/(BV[0-9A-Za-z]+)(?:\/|$)/;
const TRACKING_PARAM_RE =
  /^(?:biliscript_reader|spm_id_from|vd_source|from_spmid|buvid|is_story_h5|plat_id|seid|search_source|unique_k|bbid|fbclid|gclid|share_|utm_)/i;

function defaultHref(): string {
  return typeof location !== "undefined" ? location.href : "";
}

function tryUrl(url: unknown): URL | null {
  try {
    return new URL(String(url || ""));
  } catch {
    return null;
  }
}

function parseBiliUrl(url: unknown): URL | null {
  const parsed = tryUrl(url);
  return parsed && parsed.hostname === BILI_HOST ? parsed : null;
}

function matchPlayPath(parsed: URL | null): RegExpMatchArray | null {
  return parsed ? parsed.pathname.match(PLAY_PATH_RE) : null;
}

export function isReaderMode(url: string = defaultHref()): boolean {
  return tryUrl(url)?.searchParams.get("biliscript_reader") === "1";
}

export function stripReaderModeUrl(url: string = defaultHref()): string {
  const parsed = tryUrl(url);
  if (!parsed) return url;
  parsed.searchParams.delete("biliscript_reader");
  return parsed.toString();
}

export function isWatchlaterPage(url: string = defaultHref()): boolean {
  const pathname = tryUrl(url)?.pathname.replace(/\/+$/, "");
  return pathname === "/list/watchlater" || pathname === "/medialist/play/watchlater";
}

export function isMedialistPage(url: string = defaultHref()): boolean {
  const p = parseBiliUrl(url);
  return Boolean(p && MEDIALIST_PATH_RE.test(p.pathname));
}

export function isPlaylistPage(url: string = defaultHref()): boolean {
  const p = parseBiliUrl(url);
  return Boolean(p && ANY_PLAYLIST_RE.test(p.pathname));
}

export function isBangumiPlayPage(url: string = defaultHref()): boolean {
  return matchPlayPath(parseBiliUrl(url))?.[1]?.toLowerCase() === "bangumi";
}

export function isCheesePlayPage(url: string = defaultHref()): boolean {
  return matchPlayPath(parseBiliUrl(url))?.[1]?.toLowerCase() === "cheese";
}

export function isFestivalPage(url: string = defaultHref()): boolean {
  const p = parseBiliUrl(url);
  return Boolean(p && FESTIVAL_PATH_RE.test(p.pathname));
}

export function supportsReaderModeUrlSync(url: string = defaultHref()): boolean {
  if (detectSiteFromUrl(url) === "youtube") return false;
  const p = parseBiliUrl(url);
  return !p || (!ANY_PLAYLIST_RE.test(p.pathname) && !FESTIVAL_PATH_RE.test(p.pathname) && !PLAY_PATH_RE.test(p.pathname));
}

export function isAutoOpenEligible(url: string = defaultHref()): boolean {
  if (detectSiteFromUrl(url) === "youtube") return isYoutubeAutoOpenEligible(url);
  const p = parseBiliUrl(url);
  if (!p) return false;
  const playMatch = matchPlayPath(p);
  if (playMatch) return (playMatch[1] || "").toLowerCase() === "cheese";
  if (MEDIALIST_PATH_RE.test(p.pathname)) return Boolean(extractBvid(url) || extractAid(url));
  if (!p.pathname.startsWith("/video/")) return false;
  const meta = `${p.searchParams.get("from") || ""}|${p.searchParams.get("business") || ""}`.toLowerCase();
  return !/watchlater|fav|collection/.test(meta);
}

export function isSupportedVideoPage(url: string = defaultHref()): boolean {
  return detectSiteFromUrl(url) === "youtube" ? isYoutubeWatchPage(url) : isSupportedBilibiliPage(url);
}

export function parseLiveRoomId(url: string = defaultHref()): string {
  const p = tryUrl(url);
  return p?.hostname === "live.bilibili.com"
    ? p.pathname.match(/^\/(?:blanc\/)?(\d+)\/?$/)?.[1] ?? ""
    : "";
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
  const p = parseBiliUrl(safe);
  if (p) {
    const m = p.pathname.match(AV_PATH_RE);
    if (m?.[1]) return m[1];
    if (ANY_PLAYLIST_RE.test(p.pathname) || FESTIVAL_PATH_RE.test(p.pathname)) {
      const oid = (p.searchParams.get("oid") || "").trim();
      if (POS_INT_RE.test(oid)) return oid;
    }
    const aid = (p.searchParams.get("aid") || "").trim();
    return POS_INT_RE.test(aid) ? aid : "";
  }
  return tryUrl(safe) ? "" : safe.match(/\/video\/av([1-9]\d*)(?:\/|\?|#|$)/i)?.[1] || "";
}

export function parseBiliUrlTarget(url: string): BiliResolvedTarget | null {
  const safe = String(url || "").trim();
  if (!safe) return null;
  const play = matchPlayPath(parseBiliUrl(safe));
  if (play?.[1] && play[2] && play[3]) {
    return {
      kind: play[1].toLowerCase() === "bangumi" ? "bangumi" : "cheese",
      targetType: play[2].toLowerCase() === "ep" ? "ep" : "ss",
      id: play[3]
    };
  }
  const pageIndex = extractPageIndex(safe);
  const bvid = extractBvid(safe);
  if (bvid) return { kind: "ugc", bvid, ...(pageIndex > 1 ? { pageIndex } : {}) };
  const aid = extractAid(safe);
  return aid ? { kind: "ugc-av", aid, ...(pageIndex > 1 ? { pageIndex } : {}) } : null;
}

const BV_XOR_CODE = 23442827791579n;
const BV_MAX_AID = 1n << 51n;
const BV_BASE = 58n;
const BV_ALPHABET = "FcwAPNKTMug3GV5Lj7EJnHpWsx4tb8haYeviqBz6rkCy12mUSDQX9RdoZf";

export function avToBvid(aidStr: string): string {
  if (!POS_INT_RE.test(aidStr)) return "";
  const aid = BigInt(aidStr);
  if (aid <= 0n || aid >= BV_MAX_AID) return "";
  const bytes = ["B", "V", "1", "0", "0", "0", "0", "0", "0", "0", "0", "0"];
  let bvIdx = bytes.length - 1;
  let tmp = (BV_MAX_AID | aid) ^ BV_XOR_CODE;
  while (tmp > 0n) {
    bytes[bvIdx] = BV_ALPHABET[Number(tmp % BV_BASE)] || "0";
    tmp /= BV_BASE;
    bvIdx -= 1;
  }
  const b3 = bytes[3] ?? "0";
  const b4 = bytes[4] ?? "0";
  const b7 = bytes[7] ?? "0";
  const b9 = bytes[9] ?? "0";
  bytes[3] = b9;
  bytes[9] = b3;
  bytes[4] = b7;
  bytes[7] = b4;
  return bytes.join("");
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
  if (detectSiteFromUrl(url) === "youtube") {
    return `youtube|${extractYoutubeVideoId(url)}|${YOUTUBE_UNIT_CID}`;
  }
  const target = parseBiliUrlTarget(url);
  if (target?.kind === "bangumi" || target?.kind === "cheese") {
    if (target.targetType === "ep") return `${target.kind}|ep|${target.id}`;
    const resolvedHint = activeEpisode ?? readDomActiveEpisodeHint(url);
    const ep = (resolvedHint?.epId || "").trim();
    const cid = (resolvedHint?.cid || "").trim();
    return ep || cid ? `${target.kind}|ss|${target.id}|${ep}|${cid}` : `${target.kind}|ss|${target.id}`;
  }
  const page = extractPageIndex(url);
  const id = target?.kind === "ugc" ? target.bvid : target?.kind === "ugc-av" ? `av${target.aid}` : extractBvid(url);
  return `${String(id || "").trim()}|${page}`;
}

export function extractBvid(url: string): string {
  const direct = url.match(/\/video\/(BV[0-9A-Za-z]+)/)?.[1];
  if (direct) return direct;
  const p = tryUrl(url);
  if (!p) return "";
  return p.pathname.match(MEDIALIST_BVID_PATH_RE)?.[1] || parseBvid(p.searchParams.get("bvid")) || "";
}

export function extractVideoId(url: string = defaultHref()): string {
  if (detectSiteFromUrl(url) === "youtube") return extractYoutubeVideoId(url);
  const bvid = extractBvid(url);
  if (bvid) return bvid;
  const target = parseBiliUrlTarget(url);
  return target && (target.kind === "bangumi" || target.kind === "cheese") && target.targetType === "ep"
    ? encodeBiliEpisodeStorageKey(target.kind, target.id)
    : "";
}

export function cleanVideoUrl(href: string = defaultHref()): string {
  if (detectSiteFromUrl(href) === "youtube") return cleanYoutubeWatchUrl(href);
  const p = parseBiliUrl(href);
  if (!p) return href;
  if (ANY_PLAYLIST_RE.test(p.pathname) || FESTIVAL_PATH_RE.test(p.pathname) || PLAY_PATH_RE.test(p.pathname)) {
    const cleaned = new URL(`${BILI_ORIGIN}${p.pathname.replace(/\/+$/, "")}`);
    for (const [k, v] of p.searchParams.entries()) {
      if (!TRACKING_PARAM_RE.test(k)) cleaned.searchParams.append(k, v);
    }
    return cleaned.toString();
  }
  const bvid = extractBvid(href);
  const pv = p.searchParams.get("p");
  const qs = pv ? `?p=${encodeURIComponent(pv)}` : "";
  if (bvid) return `${BILI_ORIGIN}/video/${bvid}/${qs}`;
  const aid = p.pathname.startsWith("/video/") ? extractAid(href) : "";
  return aid ? `${BILI_ORIGIN}/video/av${aid}/${qs}` : href;
}

export function buildReaderModeUrl(rawUrl: string): string {
  const base = cleanVideoUrl(rawUrl);
  const p = tryUrl(base);
  if (!p) return base;
  p.searchParams.set("biliscript_reader", "1");
  return p.toString();
}

export function extractPageIndex(url: string): number {
  return extractPageIndexFromUrl(url);
}

export function extractPageIndexFromUrl(url: string): number {
  const page = Number(tryUrl(url)?.searchParams.get("p") || "1");
  return Number.isFinite(page) && page > 0 ? page : 1;
}

export function buildCanonicalVideoUrl(
  videoId: string | VideoRef,
  pageIndex: number | string = 1,
  site?: SiteId,
  timeSec?: number
): string {
  const t = typeof timeSec === "number" && Number.isFinite(timeSec) && timeSec >= 0 ? Math.floor(timeSec) : -1;
  const fmtBili = (bv: string) => {
    const ep = decodeBiliEpisodeStorageKey(bv);
    if (ep) return `${BILI_ORIGIN}/${ep.kind}/play/ep${ep.epId}${t >= 0 ? `?t=${t}` : ""}`;
    const p = Number(pageIndex);
    const q = `${p > 1 ? `p=${p}` : ""}${p > 1 && t >= 0 ? "&" : ""}${t >= 0 ? `t=${t}` : ""}`;
    return `${BILI_ORIGIN}/video/${bv}/${q ? `?${q}` : ""}`;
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
  const raw = String(url || "");
  const p = parseBiliUrl(raw);
  if (!p) return false;
  if (ANY_PLAYLIST_RE.test(p.pathname) || PLAY_PATH_RE.test(p.pathname)) return true;
  if (FESTIVAL_PATH_RE.test(p.pathname)) return Boolean(extractBvid(raw) || extractAid(raw));
  return p.pathname.startsWith("/video/");
}

export function isSupportedPage(url: unknown): boolean {
  return typeof url === "string" && Boolean(url) && (isSupportedBilibiliPage(url) || isYoutubeWatchPage(url));
}
