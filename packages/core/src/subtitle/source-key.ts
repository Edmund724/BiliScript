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
import {
  isSourceKey,
  isTrackKey,
  type SourceKey,
  type TrackKey
} from "../shared/brand.js";

export type TrackIdentity =
  | { kind: "track"; trackId: unknown }
  | { kind: "url"; url: unknown }
  | { kind: "lang"; lang: unknown }
  | { kind: "asr"; providerId: unknown; model: unknown; lang: unknown; audioTrackId?: unknown }
  | { kind: "translated"; targetLang: unknown }
  | { kind: "track-translated"; sourceKey: unknown; targetLang: unknown };

const ASR_VARIANT_ROOT = "asr";
export const LOCAL_SUBTITLE_ORIGINS = ["ocr", "srt", "fusion", "manual"] as const;
export type LocalSubtitleOrigin = typeof LOCAL_SUBTITLE_ORIGINS[number];

export function isLocalSubtitleOrigin(value: unknown): value is LocalSubtitleOrigin {
  return LOCAL_SUBTITLE_ORIGINS.some(origin => origin === value);
}

export function localTrackPrefix(origin: LocalSubtitleOrigin): string {
  return origin + "-";
}

export function localSourcePrefix(origin: LocalSubtitleOrigin): string {
  return trackIdComponent(localTrackPrefix(origin));
}

export const ASR_SOURCE_KEY_PREFIX = `id_${ASR_VARIANT_ROOT}:`;
export const ASR_AUDIO_TRACK_SUFFIX_PREFIX = ":track~" as const;

const TRANSLATED_VARIANT_ROOT = "translate-";
export const TRANSLATED_SOURCE_KEY_PREFIX = `id_${TRANSLATED_VARIANT_ROOT}`;
export const SEGMENTATION_ALGORITHM_VERSION = "seg-v4";
export const TRANSLATION_ALGORITHM_VERSION = "tr-v2";

export function translatedTrackId(targetLang: unknown): string {
  return `${TRANSLATED_VARIANT_ROOT}${String(targetLang || "").trim()}`;
}

export function trackTranslatedSlotId(sourceKey: unknown, targetLang: unknown): TrackKey {
  const key = `${String(sourceKey || "").trim()}_${translatedTrackId(targetLang)}`;
  if (!isTrackKey(key)) {
    throw new Error("Invalid translated track slot id");
  }
  return key;
}

function trackIdComponent(rawId: unknown): string {
  return `id_${String(rawId || "").trim()}`;
}

function asrSegmentText(value: unknown): string {
  return String(value || "");
}

function normalizeAsrAudioTrackSegment(value: unknown): string {
  const text = String(value || "").trim();
  if (!text) return "";
  return text.replace(/[^A-Za-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "");
}

export function trackIdentity(subtitleId: unknown, subtitleUrl: unknown, lang: unknown): TrackIdentity {
  if (String(subtitleId || "").trim()) {
    return { kind: "track", trackId: subtitleId };
  }
  if (normalizeSubtitleUrlForCache(subtitleUrl)) {
    return { kind: "url", url: subtitleUrl };
  }
  return { kind: "lang", lang };
}

export function subtitleSourceKey(identity: TrackIdentity): SourceKey {
  let raw: string;
  switch (identity.kind) {
    case "track":
      raw = trackIdComponent(identity.trackId);
      break;
    case "url":
      raw = `url_${normalizeSubtitleUrlForCache(identity.url)}`;
      break;
    case "lang":
      raw = `lang_${String(identity.lang || "").trim().toLowerCase() || "unknown"}`;
      break;
    case "asr": {
      const audioTrackSeg = normalizeAsrAudioTrackSegment(identity.audioTrackId);
      const trackSuffix = audioTrackSeg ? `${ASR_AUDIO_TRACK_SUFFIX_PREFIX}${audioTrackSeg}` : "";
      raw = trackIdComponent(
        `${ASR_VARIANT_ROOT}:${asrSegmentText(identity.providerId)}:${asrSegmentText(identity.model)}:${asrSegmentText(identity.lang)}${trackSuffix}`
      );
      break;
    }
    case "translated":
      raw = trackIdComponent(translatedTrackId(identity.targetLang));
      break;
    case "track-translated":
      raw = trackTranslatedSlotId(identity.sourceKey, identity.targetLang);
      break;
    default: {
      const _exhaustive: never = identity;
      throw new Error(`Unsupported track identity: ${String(_exhaustive)}`);
    }
  }
  if (!isSourceKey(raw)) {
    throw new Error(`Invalid subtitle source key: ${raw}`);
  }
  return raw;
}

export function buildSubtitleSourceKey(subtitleId: unknown, subtitleUrl: unknown, lang: unknown): SourceKey {
  return subtitleSourceKey(trackIdentity(subtitleId, subtitleUrl, lang));
}

export function isAsrVariantSourceKey(sourceKey: unknown): boolean {
  return String(sourceKey || "").startsWith(ASR_SOURCE_KEY_PREFIX);
}

export function extractAsrLangFromTrackKey(trackKey: unknown): string {
  const raw = String(trackKey || "");
  if (!isAsrVariantSourceKey(raw)) {
    return "";
  }
  let rest = raw.slice(ASR_SOURCE_KEY_PREFIX.length);
  const trackIdx = rest.lastIndexOf(ASR_AUDIO_TRACK_SUFFIX_PREFIX);
  if (trackIdx !== -1) {
    rest = rest.slice(0, trackIdx);
  }
  const lastColon = rest.lastIndexOf(":");
  return lastColon === -1 ? "" : rest.slice(lastColon + 1).trim();
}

export function isTranslatedVariantSourceKey(sourceKey: unknown): boolean {
  return String(sourceKey || "").startsWith(TRANSLATED_SOURCE_KEY_PREFIX);
}
