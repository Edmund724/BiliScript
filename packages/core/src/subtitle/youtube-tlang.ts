import { createLruCache } from "../shared/lru-cache.js";
import type { LiveInterpretTargetLang } from "../settings/interpret-subtitle-preferences.js";

export const YOUTUBE_AUTO_TRANSLATE_TRACK_ID_PREFIX = "yt-tlang-";

const YOUTUBE_TLANG_CANDIDATES: Record<LiveInterpretTargetLang, readonly string[]> = {
  zh: ["zh-Hans", "zh-CN", "zh"],
  en: ["en", "en-US", "en-GB"],
  ja: ["ja"],
  ko: ["ko"],
  de: ["de"],
  fr: ["fr"],
  es: ["es"],
  ru: ["ru"],
  it: ["it"],
  pt: ["pt", "pt-PT", "pt-BR"],
  tr: ["tr"],
  el: ["el"],
  id: ["id"],
  ms: ["ms"]
};

const YOUTUBE_TLANG_CANDIDATES_MAP: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(YOUTUBE_TLANG_CANDIDATES)
);

const BCP47_CODE_RE = /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

function getCandidatesForTargetLang(rawTarget: string): readonly string[] {
  const clean = String(rawTarget || "").trim();
  if (!clean) {
    return [];
  }
  const lower = clean.toLowerCase();
  if (lower === "zh-tw" || lower === "zh-hk" || lower === "zh-hant" || lower === "zh-mo") {
    return ["zh-Hant", "zh-TW", "zh-HK", "zh-Hans", "zh"];
  }
  const primary = lower.replace(/^(?:ai|asr)[-_]/, "").split(/[-_]/)[0] || "";
  const matched = YOUTUBE_TLANG_CANDIDATES_MAP.get(primary);
  if (matched) {
    return matched;
  }
  return BCP47_CODE_RE.test(clean) ? [clean] : [];
}

export function resolveYoutubeTranslationLangCode(
  targetLang: string,
  translationLanguages?: readonly string[] | null
): string {
  const candidates = getCandidatesForTargetLang(targetLang);
  const firstCandidate = candidates[0];
  if (firstCandidate === undefined) {
    return "";
  }
  const available = Array.isArray(translationLanguages)
    ? translationLanguages.map((code) => String(code || "").trim()).filter(Boolean)
    : [];
  if (available.length === 0) {
    return firstCandidate;
  }

  const byLower = new Map<string, string>();
  for (const code of available) {
    const key = code.toLowerCase();
    if (!byLower.has(key)) {
      byLower.set(key, code);
    }
  }
  for (const candidate of candidates) {
    const exact = byLower.get(candidate.toLowerCase());
    if (exact) {
      return exact;
    }
  }
  const primary = firstCandidate.toLowerCase().split("-")[0] || "";
  if (primary) {
    const prefixMatch = available.find((code) => {
      const lc = code.toLowerCase();
      return lc === primary || lc.startsWith(`${primary}-`);
    });
    if (prefixMatch) {
      return prefixMatch;
    }
  }
  return "";
}

export function extractYoutubeTlangFromUrl(rawUrl: unknown): string {
  const text = String(rawUrl ?? "").trim();
  if (!text) {
    return "";
  }
  try {
    return (new URL(text).searchParams.get("tlang") || "").trim();
  } catch {
    return "";
  }
}

export function buildYoutubeAutoTranslateTrackUrl(baseUrl: string, tlang: string): string {
  const cleanUrl = String(baseUrl || "").trim();
  const cleanTlang = String(tlang || "").trim();
  if (!cleanUrl || !cleanTlang) {
    return "";
  }
  try {
    const parsed = new URL(cleanUrl);
    parsed.searchParams.set("tlang", cleanTlang);
    return parsed.toString();
  } catch {
    return "";
  }
}

export function buildYoutubeAutoTranslateTrackId(sourceTrackId: string, tlang: string): string {
  const cleanSource = String(sourceTrackId || "track")
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-") || "track";
  const cleanTlang = String(tlang || "")
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, "-");
  return `${YOUTUBE_AUTO_TRANSLATE_TRACK_ID_PREFIX}${cleanSource}-${cleanTlang}`;
}

export function isYoutubeAutoTranslateTrackId(trackId: unknown): boolean {
  return String(trackId ?? "").trim().startsWith(YOUTUBE_AUTO_TRANSLATE_TRACK_ID_PREFIX);
}

const translationLanguagesByVideoId = createLruCache<string, readonly string[]>(256);

export function setYoutubeTranslationLanguages(
  videoId: string,
  languages: readonly string[] | null | undefined
): void {
  const key = String(videoId || "").trim();
  if (!key) {
    return;
  }
  const normalized = Array.isArray(languages)
    ? Array.from(new Set(languages.map((code) => String(code || "").trim()).filter(Boolean)))
    : [];
  if (normalized.length > 0) {
    translationLanguagesByVideoId.set(key, normalized);
  } else {
    translationLanguagesByVideoId.delete(key);
  }
}

export function getYoutubeTranslationLanguages(videoId: string): readonly string[] | undefined {
  const key = String(videoId || "").trim();
  return key ? translationLanguagesByVideoId.get(key) : undefined;
}

export function clearYoutubeTranslationLanguagesForTests(): void {
  translationLanguagesByVideoId.clear();
}
