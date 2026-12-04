import { isVideoKey, isYoutubeVideoId, parseYoutubeVideoId, type VideoKey, type YoutubeVideoId } from "./brand.js";
import type { YoutubeBroadcastPhase } from "../youtube/broadcast-phase.js";

export type SiteId = "bilibili" | "youtube";

export type YoutubeRouteSurface =
  | { surface: "watch"; videoId: string }
  | { surface: "shorts"; videoId: string }
  | { surface: "live"; videoId: string };

export type { YoutubeBroadcastPhase };

export const YOUTUBE_UNIT_CID = "yt" as const;
export const YOUTUBE_STORAGE_KEY_PREFIX = "yt~" as const;

export interface SiteCapabilities {
  readonly supportsAsr: boolean;
  readonly supportsLiveCompanion: boolean;
  readonly supportsNativeBilingualPair: boolean;
  readonly supportsPlayerInterpretOverlay: boolean;
  readonly supportsPlayerQuickAiButton: boolean;
  readonly supportsExtraPlaybackRates: boolean;
  readonly supportsEnhancedPlayerSubtitles: boolean;
  readonly supportsCurrentFrameCapture: boolean;
  readonly supportsHistoricalFrameCapture: boolean;
  readonly supportsHotComments: boolean;
  readonly supportsAgentBridge: boolean;
  readonly supportsMultiPage: boolean;
}

const BILIBILI_CAPABILITIES: SiteCapabilities = Object.freeze({
  supportsAsr: true,
  supportsLiveCompanion: true,
  supportsNativeBilingualPair: true,
  supportsPlayerInterpretOverlay: true,
  supportsPlayerQuickAiButton: true,
  supportsExtraPlaybackRates: true,
  supportsEnhancedPlayerSubtitles: true,
  supportsCurrentFrameCapture: true,
  supportsHistoricalFrameCapture: true,
  supportsHotComments: true,
  supportsAgentBridge: true,
  supportsMultiPage: true
});

const SITE_CAPABILITIES: Record<SiteId, SiteCapabilities> = Object.freeze({
  bilibili: BILIBILI_CAPABILITIES,
  youtube: Object.freeze({
    ...BILIBILI_CAPABILITIES,
    supportsLiveCompanion: false,
    supportsExtraPlaybackRates: false,
    supportsEnhancedPlayerSubtitles: false,
    supportsMultiPage: false
  })
});

function defaultHref(): string {
  return typeof location !== "undefined" ? location.href : "";
}

export function normalizeSiteId(value: unknown): SiteId {
  return typeof value === "string" && value.trim().toLowerCase() === "youtube"
    ? "youtube"
    : "bilibili";
}

export function getSiteCapabilities(site: SiteId | unknown = "bilibili"): SiteCapabilities {
  return SITE_CAPABILITIES[normalizeSiteId(site)];
}

export function detectSiteFromUrl(url?: unknown): SiteId {
  const target = arguments.length === 0 ? defaultHref() : url;
  try {
    const host = new URL(String(target || "")).hostname.toLowerCase();
    if (host === "youtube.com" || host.endsWith(".youtube.com") || host === "youtu.be") {
      return "youtube";
    }
  } catch {
  }
  return "bilibili";
}

export function detectActiveSite(): SiteId {
  return detectSiteFromUrl(defaultHref());
}

export function parseYoutubeRouteSurface(url?: unknown): YoutubeRouteSurface | null {
  const t = arguments.length === 0 ? defaultHref() : url;
  if (typeof t !== "string" || !t) return null;
  try {
    const u = new URL(t);
    if (u.protocol !== "https:" || u.hostname !== "www.youtube.com") return null;
    const p = u.pathname.replace(/\/+$/, "");
    if (p === "/watch") {
      const v = u.searchParams.get("v") || "";
      return isYoutubeVideoId(v) ? { surface: "watch", videoId: v } : null;
    }
    const m = p.match(/^\/(shorts|live)\/([^/?#]+)$/);
    if (!m?.[2] || !isYoutubeVideoId(m[2])) return null;
    return { surface: m[1] === "shorts" ? "shorts" : "live", videoId: m[2] };
  } catch {
    return null;
  }
}

export function extractYoutubeVideoId(url?: unknown): string {
  return parseYoutubeRouteSurface(arguments.length === 0 ? defaultHref() : url)?.videoId ?? "";
}

export function extractYoutubeVideoIdFromTarget(raw: string): YoutubeVideoId | null {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return null;
  const bare = parseYoutubeVideoId(s);
  if (bare) return bare;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    const h = u.hostname.toLowerCase();
    if (h === "youtu.be") {
      return parseYoutubeVideoId(u.pathname.replace(/^\/+/, "").split("/")[0] || "");
    }
    if (h === "www.youtube.com" || h === "youtube.com" || h === "m.youtube.com") {
      if (u.pathname.replace(/\/+$/, "") === "/watch") {
        return parseYoutubeVideoId(u.searchParams.get("v"));
      }
      return parseYoutubeVideoId(u.pathname.match(/^\/(?:shorts|embed|live)\/([^/?#]+)(?:\/|$)/)?.[1]);
    }
  } catch {
  }
  return null;
}

export function isYoutubeWatchPage(url?: unknown): boolean {
  const target = arguments.length === 0 ? defaultHref() : url;
  return Boolean(extractYoutubeVideoId(target));
}

export function isYoutubeAutoOpenEligible(
  url?: unknown,
  phase?: YoutubeBroadcastPhase
): boolean {
  const t = arguments.length === 0 ? defaultHref() : url;
  const route = parseYoutubeRouteSurface(t);
  return Boolean(
    route &&
      route.surface !== "shorts" &&
      phase !== "live-now" &&
      phase !== "upcoming" &&
      !new URL(String(t)).searchParams.has("list")
  );
}

export function cleanYoutubeWatchUrl(url?: string): string {
  const target = arguments.length === 0 ? defaultHref() : url;
  if (typeof target !== "string") return String(target ?? "");
  const route = parseYoutubeRouteSurface(target);
  if (!route) return target;
  return route.surface === "watch"
    ? `https://www.youtube.com/watch?v=${route.videoId}`
    : `https://www.youtube.com/${route.surface}/${route.videoId}`;
}

export function isToastEligibleHostPage(url: unknown): boolean {
  try {
    const hostname = new URL(String(url || "")).hostname;
    return hostname === "www.bilibili.com" || hostname === "www.youtube.com";
  } catch {
    return false;
  }
}

export function isEncodedYoutubeStorageBvid(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(YOUTUBE_STORAGE_KEY_PREFIX);
}

export function encodeVideoStorageBvid(site: SiteId | unknown, rawVideoId: string): VideoKey | "" {
  const raw = String(rawVideoId ?? "").trim();
  if (!isVideoKey(raw)) {
    return "";
  }
  if (normalizeSiteId(site) !== "youtube") {
    return raw;
  }
  if (isEncodedYoutubeStorageBvid(raw)) {
    return raw;
  }
  const encoded = `${YOUTUBE_STORAGE_KEY_PREFIX}${raw.replace(/~/g, "~t").replace(/_/g, "~u")}`;
  return isVideoKey(encoded) ? encoded : "";
}

export function decodeVideoStorageBvid(storedBvid: string): string {
  const raw = String(storedBvid ?? "").trim();
  if (!isEncodedYoutubeStorageBvid(raw)) {
    return raw;
  }
  return raw
    .slice(YOUTUBE_STORAGE_KEY_PREFIX.length)
    .replace(/~([tu])/g, (_, code: string) => (code === "u" ? "_" : "~"));
}

export interface VideoStorageKey {
  site: SiteId;
  bvid: VideoKey | "";
  cid: string;
}

export function resolveVideoStorageKey(
  site: SiteId | unknown,
  rawVideoId: string,
  cid: string | number = ""
): VideoStorageKey {
  const normalizedSite = normalizeSiteId(site);
  if (normalizedSite === "youtube") {
    return {
      site: "youtube",
      bvid: encodeVideoStorageBvid("youtube", rawVideoId),
      cid: YOUTUBE_UNIT_CID
    };
  }
  return {
    site: "bilibili",
    bvid: encodeVideoStorageBvid("bilibili", rawVideoId),
    cid: String(cid ?? "").trim()
  };
}
