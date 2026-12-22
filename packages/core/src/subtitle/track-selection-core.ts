import { normalizeSubtitleUrlForCache, isLocalSubtitleOrigin, LOCAL_SUBTITLE_ORIGINS, localTrackPrefix, type LocalSubtitleOrigin } from "./source-key.js";
import type { SubtitleTrack, SubtitleTrackOrigin } from "../shared/video-dto.js";
import type { SiteId } from "../shared/site.js";
import { isYoutubeAutoTranslateTrackId } from "./youtube-tlang.js";

export const ASR_SUBTITLE_TRACK_ID = "asr";

export type SubtitleTrackKind = "manual-cc" | "bili-ai" | "youtube-auto" | "asr" | LocalSubtitleOrigin;

export interface SubtitleTrackOriginLike {
  id?: unknown;
  lan?: unknown;
  subtitleUrl?: unknown;
  source?: unknown;
  origin?: unknown;
  kind?: unknown;
  site?: unknown;
}

export function resolveSubtitleTrackOrigin(
  track: SubtitleTrackOriginLike | null | undefined
): SubtitleTrackOrigin {
  const explicit = String(track?.origin ?? "").trim().toLowerCase();
  if (explicit === "asr" || isLocalSubtitleOrigin(explicit) || explicit === "bilibili" || explicit === "youtube") {
    return explicit;
  }
  const site = String(track?.site ?? "").trim().toLowerCase();
  if (site === "youtube") {
    return "youtube";
  }
  const source = String(track?.source ?? "").trim().toLowerCase();
  if (source === "asr") {
    return "asr";
  }
  if (source === "youtube-auto" || source === "youtube-cc" || source === "youtube") {
    return "youtube";
  }
  const id = String(track?.id ?? "").trim();
  if (isLocalSubtitleOrigin(source)) return source;
  for (const origin of LOCAL_SUBTITLE_ORIGINS) {
    if (id.startsWith(localTrackPrefix(origin))) return origin;
  }
  const lan = String(track?.lan ?? "").trim().toLowerCase();
  if (id === ASR_SUBTITLE_TRACK_ID || lan === "asr" || lan.startsWith("asr-")) {
    return "asr";
  }
  if (id.startsWith("yt-auto-") || id.startsWith("yt-cc-") || isYoutubeAutoTranslateTrackId(id)) {
    return "youtube";
  }
  const url = String(track?.subtitleUrl ?? "").trim().toLowerCase();
  if (url.startsWith("https://www.youtube.com/") || url.startsWith("https://youtube.com/")) {
    return "youtube";
  }
  return "bilibili";
}

export function isAsrSubtitleTrack(
  track: SubtitleTrackOriginLike | null | undefined
): boolean {
  return resolveSubtitleTrackOrigin(track) === "asr";
}

export function classifySubtitleTrack(
  track: SubtitleTrackOriginLike | null | undefined
): SubtitleTrackKind {
  const origin = resolveSubtitleTrackOrigin(track);
  if (origin === "asr" || isLocalSubtitleOrigin(origin)) return origin;
  const kind = String(track?.kind ?? "").trim().toLowerCase();
  const source = String(track?.source ?? "").trim().toLowerCase();
  const id = String(track?.id ?? "").trim().toLowerCase();
  if (
    source === "youtube-auto" ||
    (origin === "youtube" && (kind === "asr" || id.startsWith("yt-auto-") || id.startsWith("youtube-auto")))
  ) {
    return "youtube-auto";
  }
  const lan = String(track?.lan ?? "").trim().toLowerCase();
  if (lan.startsWith("ai-")) {
    return "bili-ai";
  }
  return "manual-cc";
}

export function isPlatformAutoTrack(
  track: SubtitleTrackOriginLike | null | undefined
): boolean {
  const kind = classifySubtitleTrack(track);
  return kind === "bili-ai" || kind === "youtube-auto";
}

export function isLoadableNativeTrack(
  track: SubtitleTrackOriginLike | null | undefined
): boolean {
  const origin = resolveSubtitleTrackOrigin(track);
  return (
    (origin === "bilibili" || origin === "youtube") &&
    String(track?.subtitleUrl ?? "").trim().length > 0
  );
}

export interface PreferredSubtitleContext {
  previousId?: string;
  previousUrl?: string;
  previousLang?: string;
}

export interface SubtitleTrackTarget {
  id: string;
  url: string;
  lang: string;
  origin: SubtitleTrackOrigin;
}

export interface SubtitleTrackRef {
  id?: string;
  url?: string;
  subtitleUrl?: string;
  lang?: string;
  lan?: string;
  lanDoc?: string;
  source?: string;
  origin?: SubtitleTrackOrigin;
  kind?: string;
  site?: SiteId;
}

export function findTrackByRef<T extends { id?: string; subtitleUrl?: string }>(
  tracks: readonly T[] | null | undefined,
  ref: { id?: string; url?: string; subtitleUrl?: string } | null | undefined
): T | null {
  const id = String(ref?.id || "");
  const url = String(ref?.url || ref?.subtitleUrl || "");
  return (
    (tracks || []).find(
      (track) => (!!id && String(track.id || "") === id) || (!!url && String(track.subtitleUrl || "") === url)
    ) ?? null
  );
}

export function resolveTrackTarget(
  trackOrRef: SubtitleTrackRef | null | undefined,
  tracks?: readonly SubtitleTrackCandidate[] | null
): SubtitleTrackTarget {
  const resolved = tracks ? (findTrackByRef(tracks, trackOrRef) ?? trackOrRef) : trackOrRef;
  const fallbackUrl = resolved && "url" in resolved ? resolved.url : "";
  const fallbackLang = resolved && "lang" in resolved ? resolved.lang : "";
  return {
    id: String(resolved?.id || ""),
    url: String(resolved?.subtitleUrl || fallbackUrl || ""),
    lang: String(resolved?.lanDoc || resolved?.lan || fallbackLang || "unknown"),
    origin: resolveSubtitleTrackOrigin(resolved)
  };
}

export interface SubtitleTrackCandidate {
  id?: string;
  lan?: string;
  lanDoc?: string;
  subtitleUrl?: string;
  source?: string;
  origin?: SubtitleTrackOrigin;
  kind?: string;
  site?: SiteId;
}

function subtitlePriority(item: SubtitleTrackCandidate): number {
  const lan = String(item?.lan || "").toLowerCase();
  const label = String(item?.lanDoc || "").toLowerCase();
  const autoPenalty = isPlatformAutoTrack(item) ? 0.5 : 0;

  if (lan === "zh-cn" || lan === "zh-hans") {
    return 0 + autoPenalty;
  }
  if (lan === "zh") {
    return 1 + autoPenalty;
  }
  if (lan.includes("zh")) {
    return 2 + autoPenalty;
  }
  if (label.includes("中文")) {
    return 3 + autoPenalty;
  }

  if (lan === "en" || lan === "en-us" || lan === "en-gb") {
    return 10 + autoPenalty;
  }
  if (lan.includes("en")) {
    return 11 + autoPenalty;
  }
  if (label.includes("英文") || label.includes("英语") || label.includes("english")) {
    return 12 + autoPenalty;
  }

  return 50 + autoPenalty;
}

export function normalizeSubtitleTracks<TTrack extends SubtitleTrackCandidate = SubtitleTrack>(
  subtitles?: readonly TTrack[] | null
): TTrack[] {
  return [...(subtitles || [])].sort((a, b) => subtitlePriority(a) - subtitlePriority(b));
}

export function pickPreferredSubtitle<TTrack extends SubtitleTrackCandidate = SubtitleTrack>(
  subtitles: readonly TTrack[] | null | undefined,
  { previousId = "", previousUrl = "", previousLang = "" }: PreferredSubtitleContext = {}
): TTrack | null {
  const tracks = subtitles || [];
  if (tracks.length === 0) {
    return null;
  }

  if (previousId) {
    const byId = tracks.find((item) => String(item.id || "") === String(previousId));
    if (byId) {
      return byId;
    }
  }

  const prevUrlKey = normalizeSubtitleUrlForCache(previousUrl);
  if (prevUrlKey) {
    const byUrl = tracks.find(
      (item) => normalizeSubtitleUrlForCache(item.subtitleUrl) === prevUrlKey
    );
    if (byUrl) {
      return byUrl;
    }
  }

  const normalizedPrevLang = String(previousLang || "").trim().toLowerCase();
  if (normalizedPrevLang) {
    const byLang = tracks.find((item) => {
      const label = String(item.lanDoc || item.lan || "").trim().toLowerCase();
      return label === normalizedPrevLang;
    });
    if (byLang) {
      return byLang;
    }
  }

  return tracks[0] ?? null;
}
