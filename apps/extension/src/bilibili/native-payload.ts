import { normalizeChapters } from "../subtitle/chapters.js";
import type { Chapter, SubtitleTrack } from "./gateway.js";

export interface RawSubtitleTrack {
  id?: string | number | null;
  id_str?: string | number | null;
  lan?: string;
  lan_doc?: string;
  subtitle_url?: string;
  subtitleUrl?: string;
  lanDoc?: string;
}

interface RawChapterPoint {
  content?: string;
  title?: string;
  label?: string;
  from?: number | string;
  start?: number | string;
  start_time?: number | string;
  to?: number | string;
  end?: number | string;
  end_time?: number | string;
}

interface RawPlayerData {
  view_points?: RawChapterPoint[];
}

function normalizeSubtitleUrl(url: unknown): string {
  if (!url) {
    return "";
  }

  const text = String(url);
  if (text.startsWith("//")) {
    return `https:${text}`;
  }

  if (text.startsWith("http://") || text.startsWith("https://")) {
    return text;
  }

  return `https://${text.replace(/^\/+/, "")}`;
}

export function normalizeSubtitleUrlForCache(url: unknown): string {
  const text = String(url || "").trim();
  if (!text) {
    return "";
  }

  try {
    const parsed = new URL(text);
    const path = parsed.pathname.replace(/[^\w/.-]+/g, "_");
    return `${parsed.hostname}${path}`;
  } catch {
    return text.replace(/[^\w/.-]+/g, "_");
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readTrackString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readTrackIdPart(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  return "";
}

function mapRawSubtitleTrackId(item: Record<string, unknown>): string {
  const idStr = readTrackIdPart(item.id_str);
  if (idStr !== "") {
    return idStr;
  }
  return readTrackIdPart(item.id);
}

export function mapSubtitleTracks(subtitles: unknown[], source = "unknown"): SubtitleTrack[] {
  if (!Array.isArray(subtitles)) {
    return [];
  }
  const tracks: SubtitleTrack[] = [];
  for (const item of subtitles) {
    if (!isPlainObject(item)) {
      continue;
    }
    tracks.push({
      id: mapRawSubtitleTrackId(item),
      lan: readTrackString(item.lan),
      lanDoc: readTrackString(item.lan_doc),
      subtitleUrl: normalizeSubtitleUrl(readTrackString(item.subtitle_url)),
      source,
      origin: "bilibili"
    });
  }
  return tracks;
}

export function mapChaptersFromPlayerData(data: RawPlayerData | unknown): Chapter[] {
  const viewPoints = isPlainObject(data) ? data.view_points : undefined;
  const raw = Array.isArray(viewPoints) ? viewPoints : [];
  const points = [];
  for (const item of raw) {
    if (!isPlainObject(item)) {
      continue;
    }
    points.push({
      title: String(item.content || item.title || item.label || "").trim(),
      from: normalizeChapterTime(item.from ?? item.start ?? item.start_time),
      to: normalizeChapterTime(item.to ?? item.end ?? item.end_time),
      source: "player-view-points"
    });
  }
  return normalizeChapters(points);
}

function normalizeChapterTime(value: unknown): number {
  if (value === undefined || value === null || value === "") {
    return 0;
  }

  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return 0;
  }

  return num > 60 * 60 * 24 ? num / 1000 : num;
}
