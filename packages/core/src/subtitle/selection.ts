import type { SubtitleTrack } from "../shared/video-dto.js";
import { getSiteCapabilities, type SiteId } from "../shared/site.js";
export type { SubtitleTrackOrigin } from "../shared/video-dto.js";
import {
  LIVE_INTERPRET_TARGET_BCP47,
  LIVE_INTERPRET_TARGET_LANG_OPTIONS,
  type LiveInterpretTargetLang
} from "../settings/interpret-subtitle-preferences.js";
import {
  buildYoutubeAutoTranslateTrackId,
  buildYoutubeAutoTranslateTrackUrl,
  extractYoutubeTlangFromUrl,
  isYoutubeAutoTranslateTrackId,
  resolveYoutubeTranslationLangCode
} from "./youtube-tlang.js";
import {
  getLangFamily,
  inferSubtitleLangFromItems,
  inferSubtitleLangFromText,
  isSameLangFamily,
  parseInterpretTargetLang,
  resolveAsrTrackLan,
  toAsrTrackLan,
  toCanonicalTargetLangBcp47,
  subtitlePrimaryLangTag
} from "./lang-family.js";
import {
  ASR_SUBTITLE_TRACK_ID,
  classifySubtitleTrack,
  findTrackByRef,
  isAsrSubtitleTrack,
  isLoadableNativeTrack,
  isPlatformAutoTrack,
  normalizeSubtitleTracks,
  pickPreferredSubtitle,
  resolveSubtitleTrackOrigin,
  resolveTrackTarget,
  type PreferredSubtitleContext,
  type SubtitleTrackCandidate,
  type SubtitleTrackKind,
  type SubtitleTrackOriginLike,
  type SubtitleTrackRef,
  type SubtitleTrackTarget
} from "./track-selection-core.js";

export {
  ASR_SUBTITLE_TRACK_ID,
  classifySubtitleTrack,
  findTrackByRef,
  getLangFamily,
  inferSubtitleLangFromItems,
  inferSubtitleLangFromText,
  isAsrSubtitleTrack,
  isLoadableNativeTrack,
  isPlatformAutoTrack,
  isSameLangFamily,
  normalizeSubtitleTracks,
  parseInterpretTargetLang,
  pickPreferredSubtitle,
  resolveAsrTrackLan,
  resolveSubtitleTrackOrigin,
  resolveTrackTarget,
  subtitlePrimaryLangTag,
  toAsrTrackLan,
  toCanonicalTargetLangBcp47,
  type PreferredSubtitleContext,
  type SubtitleTrackCandidate,
  type SubtitleTrackKind,
  type SubtitleTrackOriginLike,
  type SubtitleTrackRef,
  type SubtitleTrackTarget
};

export function createAsrPseudoTrack(
  sourceLabel: string,
  lan: string = "asr-zh"
): SubtitleTrack {
  return {
    id: ASR_SUBTITLE_TRACK_ID,
    lan,
    lanDoc: sourceLabel,
    subtitleUrl: "",
    source: "asr",
    origin: "asr"
  };
}

export function upsertAsrPseudoTrack<T extends SubtitleTrackOriginLike>(
  tracks: readonly T[] | null | undefined,
  asrTrack: T
): T[] {
  const list = [...(tracks || [])];
  const existingIndex = list.findIndex((item) => isAsrSubtitleTrack(item));
  if (existingIndex === -1) {
    return [asrTrack, ...list];
  }
  const deduped: T[] = [];
  for (const [i, item] of list.entries()) {
    if (i === existingIndex) {
      deduped.push(asrTrack);
      continue;
    }
    if (!isAsrSubtitleTrack(item)) {
      deduped.push(item);
    }
  }
  return deduped;
}

export function isMonolingualNativeTracks(
  tracks: readonly { id?: unknown; lan?: unknown; subtitleUrl?: unknown }[] | null | undefined
): boolean {
  const nativeTracks = (tracks || []).filter(isLoadableNativeTrack);
  if (nativeTracks.length === 0) {
    return false;
  }
  const families = new Set<string>();
  for (const track of nativeTracks) {
    const family = getLangFamily(track.lan);
    if (family) {
      families.add(family);
    }
  }
  return families.size <= 1;
}

export function canUseNativeBilingualPair(
  tracks: readonly SubtitleTrackOriginLike[] | null | undefined,
  site?: SiteId
): boolean {
  if (site && !getSiteCapabilities(site).supportsNativeBilingualPair) {
    return false;
  }
  const nativeTracks = (tracks || []).filter(isLoadableNativeTrack);
  if (nativeTracks.length < 2) {
    return false;
  }
  return !isMonolingualNativeTracks(nativeTracks);
}

export function resolveYoutubeTlangSourceTrack<T extends SubtitleTrack>(
  tracks: readonly T[] | null | undefined,
  selectedId?: string,
  selectedUrl?: string
): T | null {
  const translatable = (tracks || []).filter(
    (track) =>
      isLoadableNativeTrack(track) &&
      resolveSubtitleTrackOrigin(track) === "youtube" &&
      track.isTranslatable === true
  );
  if (translatable.length === 0) {
    return null;
  }
  const cleanId = String(selectedId || "").trim();
  const cleanUrl = String(selectedUrl || "").trim();
  const directMatch = findTrackByRef(translatable, { id: cleanId, url: cleanUrl });
  if (directMatch) {
    return directMatch;
  }
  if (isYoutubeAutoTranslateTrackId(cleanId) || extractYoutubeTlangFromUrl(cleanUrl)) {
    const tlang = extractYoutubeTlangFromUrl(cleanUrl);
    if (tlang && cleanId) {
      const exactSource = translatable.find(
        (track) => buildYoutubeAutoTranslateTrackId(track.id || track.lan || "track", tlang) === cleanId
      );
      if (exactSource) {
        return exactSource;
      }
    }
    if (cleanId) {
      const prefixSource = translatable.find((track) => {
        const prefix = buildYoutubeAutoTranslateTrackId(track.id || track.lan || "track", "");
        return cleanId.startsWith(prefix);
      });
      if (prefixSource) {
        return prefixSource;
      }
    }
  }
  return (
    translatable.find((track) => classifySubtitleTrack(track) === "manual-cc") ??
    translatable[0] ??
    null
  );
}

export function buildYoutubeSingleLangTlangTracks(options: {
  tracks: readonly SubtitleTrack[] | null | undefined;
  selectedId?: string;
  selectedUrl?: string;
  translationLanguages?: readonly string[] | null;
}): SubtitleTrack[] {
  const allTracks = options.tracks || [];
  const sourceTrack = resolveYoutubeTlangSourceTrack(
    allTracks,
    options.selectedId,
    options.selectedUrl
  );
  if (!sourceTrack) {
    return [];
  }
  const nativeFamilies = new Set(
    allTracks
      .filter(isLoadableNativeTrack)
      .map((track) => getLangFamily(track.lan))
      .filter(Boolean)
  );
  const result: SubtitleTrack[] = [];
  const seenTlang = new Set<string>();
  for (const option of LIVE_INTERPRET_TARGET_LANG_OPTIONS) {
    const family = getLangFamily(option.value);
    if (family && nativeFamilies.has(family)) {
      continue;
    }
    const tlang = resolveYoutubeTranslationLangCode(option.value, options.translationLanguages);
    if (!tlang || isSameLangFamily(tlang, sourceTrack.lan)) {
      continue;
    }
    const tlangKey = tlang.toLowerCase();
    if (seenTlang.has(tlangKey)) {
      continue;
    }
    const subtitleUrl = buildYoutubeAutoTranslateTrackUrl(sourceTrack.subtitleUrl, tlang);
    if (!subtitleUrl) {
      continue;
    }
    seenTlang.add(tlangKey);
    result.push({
      id: buildYoutubeAutoTranslateTrackId(sourceTrack.id || sourceTrack.lan || "track", tlang),
      lan: tlang,
      lanDoc: option.label,
      subtitleUrl,
      source: "youtube-tlang",
      origin: "youtube",
      site: "youtube"
    });
  }
  return result;
}

export interface YoutubeOfficialSecondaryResolution {
  kind: "native" | "tlang";
  target: SubtitleTrackTarget;
  sourceTrack: SubtitleTrack;
  targetLang: LiveInterpretTargetLang;
  tlang?: string;
}

export function resolveYoutubeOfficialSecondaryTarget(options: {
  tracks: readonly SubtitleTrack[] | null | undefined;
  mainTrack?: SubtitleTrack | null;
  targetLang?: unknown;
  translationLanguages?: readonly string[] | null;
}): YoutubeOfficialSecondaryResolution | null {
  const tracks = (options.tracks || []).filter(isLoadableNativeTrack);
  const mainTrack = options.mainTrack ?? tracks[0] ?? null;
  if (!mainTrack || !isLoadableNativeTrack(mainTrack)) {
    return null;
  }
  if (resolveSubtitleTrackOrigin(mainTrack) !== "youtube") {
    return null;
  }

  const resolvedLang = resolveTargetLang(mainTrack.lan, options.targetLang);
  if (isSameLangFamily(mainTrack.lan, resolvedLang)) {
    return null;
  }

  const preferredBcp47 = toCanonicalTargetLangBcp47(resolvedLang);
  const nativePartner = findSecondaryTrackByPreferredLang(tracks, preferredBcp47, mainTrack.id);
  if (nativePartner) {
    return {
      kind: "native",
      target: resolveTrackTarget(nativePartner, tracks),
      sourceTrack: mainTrack,
      targetLang: resolvedLang
    };
  }

  if (mainTrack.isTranslatable !== true || !String(mainTrack.subtitleUrl || "").trim()) {
    return null;
  }
  const tlang = resolveYoutubeTranslationLangCode(resolvedLang, options.translationLanguages);
  if (!tlang || isSameLangFamily(tlang, mainTrack.lan)) {
    return null;
  }
  const tlangUrl = buildYoutubeAutoTranslateTrackUrl(mainTrack.subtitleUrl, tlang);
  if (!tlangUrl) {
    return null;
  }
  const tlangId = buildYoutubeAutoTranslateTrackId(mainTrack.id || mainTrack.lan || "track", tlang);
  return {
    kind: "tlang",
    target: {
      id: tlangId,
      url: tlangUrl,
      lang: resolvedLang,
      origin: "youtube"
    },
    sourceTrack: mainTrack,
    targetLang: resolvedLang,
    tlang
  };
}

export function hasCrossLangManualTracks(
  tracks: readonly { id?: unknown; lan?: unknown; subtitleUrl?: unknown }[] | null | undefined
): boolean {
  const manualTracks = (tracks || []).filter(
    (track) => isLoadableNativeTrack(track) && classifySubtitleTrack(track) === "manual-cc"
  );
  const families = new Set(manualTracks.map((track) => getLangFamily(track.lan)).filter(Boolean));
  return families.size >= 2;
}

export function findManualForeignTrackForAiRefine<
  T extends { id?: string; lan?: string; lanDoc?: string; subtitleUrl?: string }
>(tracks: readonly T[] | null | undefined): T | null {
  const nativeTracks = (tracks || []).filter(isLoadableNativeTrack);
  const hasManualZh = nativeTracks.some(
    (track) => classifySubtitleTrack(track) === "manual-cc" && getLangFamily(track.lan) === "zh"
  );
  if (hasManualZh) {
    return null;
  }
  const hasAiZh = nativeTracks.some(
    (track) => isPlatformAutoTrack(track) && getLangFamily(track.lan) === "zh"
  );
  if (!hasAiZh) {
    return null;
  }
  return (
    nativeTracks.find(
      (track) => classifySubtitleTrack(track) === "manual-cc" && getLangFamily(track.lan) !== "zh"
    ) ?? null
  );
}

export function getAvailableTargetLangOptions(
  sourceLan: unknown
): ReadonlyArray<(typeof LIVE_INTERPRET_TARGET_LANG_OPTIONS)[number]> {
  const sourceFamily = getLangFamily(sourceLan);
  if (!sourceFamily) {
    return LIVE_INTERPRET_TARGET_LANG_OPTIONS;
  }
  return LIVE_INTERPRET_TARGET_LANG_OPTIONS.filter(
    (option) => getLangFamily(option.value) !== sourceFamily
  );
}

export function resolveTargetLang(
  sourceLan: unknown,
  preferredTargetLan?: unknown
): LiveInterpretTargetLang {
  const sourceFamily = getLangFamily(sourceLan);
  const preferred = parseInterpretTargetLang(preferredTargetLan);
  if (preferred && (!sourceFamily || getLangFamily(preferred) !== sourceFamily)) {
    return preferred;
  }
  return sourceFamily === "zh" ? "en" : "zh";
}

export function translationLanguageView(sourceLan: unknown, preferred: unknown) {
  const preferredTarget = parseInterpretTargetLang(preferred) ?? "zh";
  const effectiveTarget = resolveTargetLang(sourceLan, preferredTarget);
  return {
    options: getAvailableTargetLangOptions(sourceLan),
    preferredTarget,
    effectiveTarget,
    sourceFamily: getLangFamily(sourceLan),
    targetFamily: getLangFamily(effectiveTarget)
  };
}

export function resolveTargetLangBcp47(
  sourceLan: unknown,
  preferredTargetLan?: unknown
): string {
  return LIVE_INTERPRET_TARGET_BCP47[resolveTargetLang(sourceLan, preferredTargetLan)];
}

export function findTrackByPreferredLang<T extends { id?: string; lan?: string; subtitleUrl?: string }>(
  tracks: readonly T[] | null | undefined,
  preference: unknown
): T | null {
  const wanted = String(preference || "")
    .trim()
    .toLowerCase();
  const target = getLangFamily(wanted);
  if (!target) {
    return null;
  }
  const loadable = (tracks || []).filter((track) => isLoadableNativeTrack(track));
  const exactManual = loadable.find(
    (track) =>
      classifySubtitleTrack(track) === "manual-cc" &&
      String(track.lan || "").trim().toLowerCase() === wanted
  );
  if (exactManual) {
    return exactManual;
  }
  const exactAny = loadable.find((track) => String(track.lan || "").trim().toLowerCase() === wanted);
  if (exactAny) {
    return exactAny;
  }
  const familyManual = loadable.find(
    (track) => classifySubtitleTrack(track) === "manual-cc" && getLangFamily(track.lan) === target
  );
  if (familyManual) {
    return familyManual;
  }
  return loadable.find((track) => getLangFamily(track.lan) === target) || null;
}

export function isMainSubtitleTrack(track: { id?: string } | null | undefined, mainTrackId: unknown): boolean {
  const id = String(track?.id || "");
  return !!id && id === String(mainTrackId || "");
}

export function findSecondaryTrackByPreferredLang<T extends { id?: string; lan?: string; subtitleUrl?: string }>(
  tracks: readonly T[] | null | undefined,
  preference: unknown,
  mainTrackId: unknown
): T | null {
  const track = findTrackByPreferredLang(tracks, preference);
  if (!track || isMainSubtitleTrack(track, mainTrackId)) {
    return null;
  }
  const mainIdStr = String(mainTrackId || "");
  const mainTrack = mainIdStr
    ? (tracks || []).find((item) => String(item?.id || "") === mainIdStr) ?? null
    : null;
  if (mainTrack && isSameLangFamily(track.lan, mainTrack.lan)) {
    return null;
  }
  return track;
}

function readSubtitleFromSec(item: unknown): number {
  if (typeof item !== "object" || item === null || !("from" in item)) {
    return 0;
  }
  return Number(item.from || 0) || 0;
}

export function sortSubtitleBodyByFrom<T>(body: T[] | null | undefined): T[] | null | undefined {
  if (!Array.isArray(body)) {
    return body;
  }
  return [...body].sort((a, b) => readSubtitleFromSec(a) - readSubtitleFromSec(b));
}
