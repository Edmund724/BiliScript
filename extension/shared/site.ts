import {
  isBiliEpisodeKey,
  isVideoKey,
  isYoutubeVideoId,
  parseBiliEpisodeKey,
  parseYoutubeVideoId,
  type BiliEpisodeKey,
  type VideoKey,
  type YoutubeVideoId
} from "./brand.js";

export type SiteId = "bilibili" | "youtube";
export type BiliContentKind = "ugc" | "bangumi" | "cheese";

export const YOUTUBE_UNIT_CID = "yt" as const;
export const YOUTUBE_STORAGE_KEY_PREFIX = "yt~" as const;
export const BILI_PGC_STORAGE_KEY_PREFIX = "pgc~" as const;
export const BILI_CHEESE_STORAGE_KEY_PREFIX = "cheese~" as const;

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

export function extractYoutubeVideoId(url?: unknown): string {
  const target = arguments.length === 0 ? defaultHref() : url;
  if (typeof target !== "string" || !target) {
    return "";
  }
  try {
    const parsed = new URL(target);
    if (parsed.protocol !== "https:" || parsed.hostname !== "www.youtube.com") {
      return "";
    }
    if (parsed.pathname.replace(/\/+$/, "") !== "/watch") {
      return "";
    }
    const videoId = parsed.searchParams.get("v") || "";
    return isYoutubeVideoId(videoId) ? videoId : "";
  } catch {
    return "";
  }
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

export function isYoutubeAutoOpenEligible(url?: unknown): boolean {
  const target = arguments.length === 0 ? defaultHref() : url;
  if (!isYoutubeWatchPage(target)) {
    return false;
  }
  try {
    const parsed = new URL(String(target || ""));
    return !parsed.searchParams.has("list");
  } catch {
    return false;
  }
}

export function cleanYoutubeWatchUrl(url?: string): string {
  const target = arguments.length === 0 ? defaultHref() : url;
  if (typeof target !== "string") {
    return String(target ?? "");
  }
  const videoId = extractYoutubeVideoId(target);
  return videoId ? `https://www.youtube.com/watch?v=${videoId}` : target;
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

export function isBiliEpisodeStorageKey(value: unknown): value is BiliEpisodeKey {
  return isBiliEpisodeKey(value);
}

export function encodeBiliEpisodeStorageKey(
  kind: "bangumi" | "cheese",
  epId: string | number
): BiliEpisodeKey | "" {
  const digits = String(epId ?? "").trim();
  if (!/^[1-9]\d*$/.test(digits)) {
    return "";
  }
  const prefix = kind === "bangumi" ? BILI_PGC_STORAGE_KEY_PREFIX : BILI_CHEESE_STORAGE_KEY_PREFIX;
  return parseBiliEpisodeKey(`${prefix}${digits}`) ?? "";
}

export function decodeBiliEpisodeStorageKey(
  storedBvid: unknown
): { kind: "bangumi" | "cheese"; epId: string } | null {
  const raw = typeof storedBvid === "string" ? storedBvid.trim() : "";
  if (raw.startsWith(BILI_PGC_STORAGE_KEY_PREFIX)) {
    const epId = raw.slice(BILI_PGC_STORAGE_KEY_PREFIX.length);
    return /^[1-9]\d*$/.test(epId) ? { kind: "bangumi", epId } : null;
  }
  if (raw.startsWith(BILI_CHEESE_STORAGE_KEY_PREFIX)) {
    const epId = raw.slice(BILI_CHEESE_STORAGE_KEY_PREFIX.length);
    return /^[1-9]\d*$/.test(epId) ? { kind: "cheese", epId } : null;
  }
  return null;
}

export function formatBiliStorageDisplayId(storedBvid: string): string {
  const decoded = decodeBiliEpisodeStorageKey(storedBvid);
  if (!decoded) {
    return String(storedBvid || "").trim();
  }
  return `${decoded.kind}:ep${decoded.epId}`;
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
