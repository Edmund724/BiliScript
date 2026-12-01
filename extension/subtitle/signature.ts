import { fnv1a32 } from "../shared/text-primitives.js";
import { normalizeSubtitleUrlForCache } from "../bilibili/native-payload.js";
import { buildSubtitleSourceKey } from "./source-key.js";
import type { SubtitleTrack } from "../bilibili/video-api.js";
import type { SubtitleTrackCandidate } from "./selection.js";
import type { SubtitleBodyItem } from "../ai/types.js";
import type { SubtitleWord } from "../shared/video-dto.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseOptionalFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function isSubtitleWord(value: unknown): value is SubtitleWord {
  if (!isPlainObject(value)) {
    return false;
  }
  const { word, text, start, end, startMs, endMs } = value;
  return (
    (word === undefined || typeof word === "string") &&
    (text === undefined || typeof text === "string") &&
    (start === undefined || (typeof start === "number" && Number.isFinite(start))) &&
    (end === undefined || (typeof end === "number" && Number.isFinite(end))) &&
    (startMs === undefined || (typeof startMs === "number" && Number.isFinite(startMs))) &&
    (endMs === undefined || (typeof endMs === "number" && Number.isFinite(endMs)))
  );
}

export function normalizeSubtitleItems(items: unknown): SubtitleBodyItem[] {
  if (!Array.isArray(items)) {
    return [];
  }
  const normalized: SubtitleBodyItem[] = [];
  for (const item of items) {
    if (!isPlainObject(item)) {
      continue;
    }
    if (typeof item.content !== "string" || item.content.trim().length === 0) {
      continue;
    }
    const from = parseOptionalFiniteNumber(item.from) ?? 0;
    const to = parseOptionalFiniteNumber(item.to) ?? from;
    const words = Array.isArray(item.words) ? item.words.filter(isSubtitleWord) : undefined;
    normalized.push({
      from,
      to,
      content: item.content,
      ...(words && words.length > 0 ? { words } : {})
    });
  }
  return normalized;
}

function chapterOutlineText(chapterOutline: unknown): string {
  if (!Array.isArray(chapterOutline)) {
    return "";
  }
  return chapterOutline
    .map((item) => {
      if (!isPlainObject(item)) {
        return "0|";
      }
      return `${Number(item.seconds) || 0}|${String(item.title ?? "")}`;
    })
    .join("\n");
}

export interface SubtitleSignatureInput {
  lang?: unknown;
  subtitleId?: unknown;
  subtitleUrl?: unknown;
  body?: unknown;
  chapters?: unknown;
  chapterOutline?: unknown;
}

interface BodySignatureMetrics {
  count: number;
  firstFrom: number;
  lastTo: number;
  totalChars: number;
}

const bodySignatureMetricsCache = new WeakMap<object, BodySignatureMetrics>();

function measureSubtitleBody(body: unknown): BodySignatureMetrics {
  const items = Array.isArray(body) ? body : [];
  const cached = bodySignatureMetricsCache.get(items);
  if (cached) {
    return cached;
  }
  let count = 0;
  let totalChars = 0;
  let firstFrom = 0;
  let lastTo = 0;
  for (const item of normalizeSubtitleItems(items)) {
    const content = item.content.trim();
    if (!content) continue;
    if (count === 0) {
      firstFrom = Math.max(0, Math.floor(item.from));
    }
    lastTo = Math.max(0, Math.floor(item.to || item.from));
    totalChars += content.length;
    count += 1;
  }
  const metrics = { count, firstFrom, lastTo, totalChars };
  bodySignatureMetricsCache.set(items, metrics);
  return metrics;
}

export function buildSubtitleSignature({
  lang,
  subtitleId,
  subtitleUrl,
  body,
  chapters,
  chapterOutline
}: SubtitleSignatureInput = {}): string {
  const sourceKey = buildSubtitleSourceKey(subtitleId, subtitleUrl, lang);
  const { count, firstFrom, lastTo, totalChars } = measureSubtitleBody(body);
  const basis = [
    "v4",
    sourceKey,
    String(lang ?? ""),
    String(count),
    String(firstFrom),
    String(lastTo),
    String(totalChars),
    String(Array.isArray(chapters) && chapters.length > 0),
    String(fnv1a32(chapterOutlineText(chapterOutline)))
  ].join("|");
  return `sig${fnv1a32(basis).toString(36)}`;
}

export function buildSubtitleCandidates<TTrack extends SubtitleTrackCandidate = SubtitleTrack>(
  subtitles: readonly TTrack[] | null | undefined,
  preferred: TTrack | null | undefined
): TTrack[] {
  const tracks = subtitles || [];
  const seen = new Set<string>();
  const list: TTrack[] = [];

  const pushUnique = (item: TTrack | null | undefined) => {
    if (!item) {
      return;
    }
    const key =
      `${String(item.id || "").trim()}|` +
      `${normalizeSubtitleUrlForCache(item.subtitleUrl)}|` +
      `${String(item.lan || "").trim().toLowerCase()}`;
    if (seen.has(key)) {
      return;
    }
    seen.add(key);
    list.push(item);
  };

  pushUnique(preferred);
  for (const item of tracks) {
    pushUnique(item);
  }
  return list;
}
