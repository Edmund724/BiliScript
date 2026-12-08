import { detectSiteFromUrl, normalizeSiteId, type SiteId } from "./site.js";
import {
  normalizeHotCommentsStatus,
  normalizeVideoTags,
  normalizeVideoTagsStatus,
  type HotCommentsStatus,
  type SubtitleBodyItem,
  type SubtitleTrack,
  type VideoTagsStatus
} from "./video-dto.js";

export type EvidenceSubtitleSource = "native_cc" | "ai_subtitle" | "offscreen_asr" | "none";

export type EvidenceCommentsStatus =
  | "present"
  | "empty"
  | "fetch_failed"
  | "disabled"
  | "unsupported";

export interface EvidenceProvenance {
  subtitleSource: EvidenceSubtitleSource;
  timestampsReliable: boolean;
  tagsStatus: VideoTagsStatus;
  commentsStatus: EvidenceCommentsStatus;
}

export type StaticEvidenceProvenance = Omit<EvidenceProvenance, "commentsStatus">;

export interface SubtitleTrackEvidenceLike {
  id?: unknown;
  lan?: unknown;
  lanDoc?: unknown;
  subtitleUrl?: unknown;
  source?: unknown;
  origin?: unknown;
  kind?: unknown;
  site?: unknown;
}

export interface ResolveEvidenceSubtitleSourceInput {
  explicitSource?: unknown;
  track?: SubtitleTrackEvidenceLike | null | undefined;
  trackId?: unknown;
  trackUrl?: unknown;
  language?: unknown;
  site?: SiteId | unknown;
  hasSubtitles?: boolean;
}

export interface SubtitleTimeSummaryLike {
  from?: unknown;
  to?: unknown;
  count?: unknown;
}

export interface ResolveTimestampsReliableInput {
  subtitleSource: EvidenceSubtitleSource;
  items?: readonly Pick<SubtitleBodyItem, "from" | "to">[] | null | undefined;
  summary?: SubtitleTimeSummaryLike | null | undefined;
  includeTimestampInBody?: boolean | undefined;
  explicitReliable?: boolean | undefined;
  fallbackWhenItemsOmitted?: boolean | undefined;
}

export interface NormalizeEvidenceCommentsStatusOptions {
  comments?: readonly unknown[] | undefined;
  error?: unknown;
  enabled?: boolean | undefined;
  supported?: boolean | undefined;
}

export interface CreateEvidenceProvenanceInput {
  site?: SiteId | unknown;
  url?: unknown;
  subtitleSource?: unknown;
  track?: SubtitleTrackEvidenceLike | null | undefined;
  trackId?: unknown;
  trackUrl?: unknown;
  language?: unknown;
  hasSubtitles?: boolean | undefined;
  items?: readonly Pick<SubtitleBodyItem, "from" | "to">[] | null | undefined;
  summary?: SubtitleTimeSummaryLike | null | undefined;
  includeTimestampInBody?: boolean | undefined;
  timestampsReliable?: boolean | undefined;
  fallbackWhenItemsOmitted?: boolean | undefined;
  tags?: unknown;
  tagsStatus?: unknown;
  commentsStatus?: unknown;
  comments?: readonly unknown[] | undefined;
  commentsError?: unknown;
  commentsEnabled?: boolean | undefined;
  commentsSupported?: boolean | undefined;
}

export interface StaticProvenanceContextLike {
  site?: SiteId | unknown;
  url?: unknown;
  tags?: unknown;
  tagsStatus?: unknown;
  subtitleSource?: unknown;
  timestampsReliable?: boolean | undefined;
  subtitleFetchState?: unknown;
  subtitleBody?: readonly Pick<SubtitleBodyItem, "from" | "to">[] | null | undefined;
  subtitleOptions?: readonly SubtitleTrack[] | null | undefined;
  selectedSubtitleId?: unknown;
  selectedSubtitleUrl?: unknown;
  subtitleLang?: unknown;
  selectedSubtitleLang?: unknown;
  includeTimestampInBody?: boolean | undefined;
  staticDirectoryMarkdown?: unknown;
  compressedSummaryMarkdown?: unknown;
  hybridRetrievalMarkdown?: unknown;
}

const CANONICAL_SUBTITLE_SOURCES: ReadonlySet<string> = new Set<string>([
  "native_cc",
  "ai_subtitle",
  "offscreen_asr",
  "none"
] satisfies readonly EvidenceSubtitleSource[]);

const AI_LANGUAGE_LABEL_PATTERN =
  /(?:（\s*B\s*站\s*AI\s*）|（\s*YouTube\s*自动\s*）|[（(]\s*(?:auto[- ]?generated|自动生成|自動生成)\s*[）)]|\bAI\s*字幕)/i;

function normalizeLowerString(value: unknown): string {
  return String(value ?? "").trim().toLowerCase();
}

export function isEvidenceSubtitleSource(value: unknown): value is EvidenceSubtitleSource {
  return typeof value === "string" && CANONICAL_SUBTITLE_SOURCES.has(value);
}

export function findSelectedSubtitleTrack<T extends { id?: string; subtitleUrl?: string }>(
  tracks: readonly T[] | null | undefined,
  ref: { id?: unknown; url?: unknown } | null | undefined
): T | null {
  if (!Array.isArray(tracks) || tracks.length === 0 || !ref) {
    return null;
  }
  const id = String(ref.id ?? "").trim();
  const url = String(ref.url ?? "").trim();
  if (!id && !url) {
    return null;
  }
  return (
    tracks.find(
      (track) =>
        (Boolean(id) && String(track?.id ?? "").trim() === id) ||
        (Boolean(url) && String(track?.subtitleUrl ?? "").trim() === url)
    ) ?? null
  );
}

export function hasReliableSubtitleTimestamps(
  items: readonly Pick<SubtitleBodyItem, "from" | "to">[] | null | undefined
): boolean {
  if (!Array.isArray(items) || items.length === 0) {
    return false;
  }
  let minFrom = Number.POSITIVE_INFINITY;
  let maxFrom = -1;
  let maxTo = -1;
  let validCount = 0;

  for (const item of items) {
    if (!item || typeof item !== "object") {
      return false;
    }
    const from = typeof item.from === "number" ? item.from : Number(item.from);
    const to = item.to === undefined ? from : typeof item.to === "number" ? item.to : Number(item.to);
    if (!Number.isFinite(from) || from < 0 || !Number.isFinite(to) || to < from) {
      return false;
    }
    if (from < minFrom) minFrom = from;
    if (from > maxFrom) maxFrom = from;
    if (to > maxTo) maxTo = to;
    validCount += 1;
  }

  if (validCount === 0) {
    return false;
  }
  if (validCount === 1) {
    return maxTo > minFrom || minFrom > 0;
  }
  return maxFrom > minFrom || maxTo > minFrom;
}

function hasReliableSummaryTimestamps(summary: SubtitleTimeSummaryLike | null | undefined): boolean {
  if (!summary || typeof summary !== "object") {
    return false;
  }
  const count = Number(summary.count);
  if (!Number.isFinite(count) || count <= 0) {
    return false;
  }
  const from = summary.from === null || summary.from === undefined ? Number.NaN : Number(summary.from);
  const to = summary.to === null || summary.to === undefined ? Number.NaN : Number(summary.to);
  if (!Number.isFinite(from) || from < 0 || !Number.isFinite(to) || to < from) {
    return false;
  }
  return to > from || from > 0;
}

export function resolveEvidenceSubtitleSource(
  input: ResolveEvidenceSubtitleSourceInput = {}
): EvidenceSubtitleSource {
  if (input.hasSubtitles === false) {
    return "none";
  }

  const explicit = normalizeLowerString(input.explicitSource);
  if (isEvidenceSubtitleSource(explicit)) {
    return explicit;
  }

  const track = input.track;
  const origin = normalizeLowerString(track?.origin);
  const source = normalizeLowerString(track?.source) || explicit;
  const kind = normalizeLowerString(track?.kind);
  const id = normalizeLowerString(track?.id ?? input.trackId);
  const lan = normalizeLowerString(track?.lan);
  const languageRaw = String(track?.lanDoc ?? input.language ?? track?.lan ?? "").trim();
  const language = languageRaw.toLowerCase();
  const url = normalizeLowerString(track?.subtitleUrl ?? input.trackUrl);
  const siteHint = normalizeLowerString(track?.site ?? input.site);
  const isYoutube =
    origin === "youtube" ||
    siteHint === "youtube" ||
    source === "youtube" ||
    source === "youtube-cc" ||
    source === "youtube-auto" ||
    id.startsWith("yt-auto-") ||
    id.startsWith("yt-cc-") ||
    id.startsWith("yt-tlang-") ||
    url.startsWith("https://www.youtube.com/") ||
    url.startsWith("https://youtube.com/");

  if (
    origin === "asr" ||
    source === "asr" ||
    source === "offscreen_asr" ||
    source === "offscreen-asr" ||
    (!isYoutube && kind === "asr") ||
    id === "asr" ||
    lan === "asr" ||
    lan.startsWith("asr-") ||
    languageRaw.startsWith("语音转写") ||
    languageRaw.startsWith("自配平台转写")
  ) {
    return "offscreen_asr";
  }

  if (
    source === "bili-ai" ||
    source === "ai_subtitle" ||
    source === "ai-subtitle" ||
    source === "youtube-auto" ||
    source === "yt-auto" ||
    kind === "bili-ai" ||
    kind === "youtube-auto" ||
    (isYoutube && (kind === "asr" || id.startsWith("yt-auto-") || id.startsWith("youtube-auto") || id.startsWith("yt-tlang-yt-auto-"))) ||
    id.startsWith("yt-auto-") ||
    id.startsWith("youtube-auto") ||
    id.startsWith("yt-tlang-yt-auto-") ||
    lan.startsWith("ai-") ||
    lan.startsWith("ai_") ||
    language.startsWith("ai-") ||
    language.startsWith("ai_") ||
    AI_LANGUAGE_LABEL_PATTERN.test(languageRaw)
  ) {
    return "ai_subtitle";
  }

  if (input.hasSubtitles === true) {
    return "native_cc";
  }

  if (source || id || lan || url || track) {
    return "native_cc";
  }

  return "none";
}

export function resolveTimestampsReliable(input: ResolveTimestampsReliableInput): boolean {
  if (input.subtitleSource === "none") {
    return false;
  }
  if (input.includeTimestampInBody === false) {
    return false;
  }
  if (input.explicitReliable === false) {
    return false;
  }
  if (Array.isArray(input.items) && input.items.length > 0) {
    return hasReliableSubtitleTimestamps(input.items);
  }
  if (typeof input.explicitReliable === "boolean") {
    return input.explicitReliable;
  }
  if (input.summary) {
    return hasReliableSummaryTimestamps(input.summary);
  }
  return input.fallbackWhenItemsOmitted === true;
}

export function normalizeEvidenceCommentsStatus(
  status: unknown,
  options: NormalizeEvidenceCommentsStatusOptions = {}
): EvidenceCommentsStatus {
  if (options.supported === false || status === "unsupported") {
    return "unsupported";
  }
  if (options.enabled === false || status === "disabled") {
    return "disabled";
  }
  return normalizeHotCommentsStatus(status, options.comments ?? [], options.error);
}

export function createEvidenceProvenance(input: CreateEvidenceProvenanceInput): EvidenceProvenance {
  const site = normalizeSiteId(
    typeof input.site === "string" && input.site.trim()
      ? input.site
      : input.url
        ? detectSiteFromUrl(input.url)
        : undefined
  );
  const subtitleSource = resolveEvidenceSubtitleSource({
    explicitSource: input.subtitleSource,
    track: input.track,
    trackId: input.trackId,
    trackUrl: input.trackUrl,
    language: input.language,
    site,
    ...(input.hasSubtitles !== undefined ? { hasSubtitles: input.hasSubtitles } : {})
  });
  const timestampsReliable = resolveTimestampsReliable({
    subtitleSource,
    items: input.items,
    summary: input.summary,
    includeTimestampInBody: input.includeTimestampInBody,
    explicitReliable: input.timestampsReliable,
    fallbackWhenItemsOmitted: input.fallbackWhenItemsOmitted
  });
  const normalizedTags = site === "youtube" ? [] : normalizeVideoTags(input.tags);
  const tagsStatus = normalizeVideoTagsStatus(input.tagsStatus, site, normalizedTags);
  const commentsStatus = normalizeEvidenceCommentsStatus(input.commentsStatus, {
    comments: input.comments,
    error: input.commentsError,
    enabled: input.commentsEnabled,
    supported: input.commentsSupported
  });
  return {
    subtitleSource,
    timestampsReliable,
    tagsStatus,
    commentsStatus
  };
}

export function resolveStaticEvidenceProvenance(
  ctx: StaticProvenanceContextLike | null | undefined
): StaticEvidenceProvenance {
  const input = ctx || {};
  const site = normalizeSiteId(
    typeof input.site === "string" && input.site.trim()
      ? input.site
      : input.url
        ? detectSiteFromUrl(input.url)
        : undefined
  );
  const items = Array.isArray(input.subtitleBody) ? input.subtitleBody : [];
  const hasSummaryOrHybrid = Boolean(
    String(input.staticDirectoryMarkdown || "").trim() ||
      String(input.compressedSummaryMarkdown || "").trim() ||
      String(input.hybridRetrievalMarkdown || "").trim()
  );
  const hasExplicitNonEmptySource =
    isEvidenceSubtitleSource(input.subtitleSource) && input.subtitleSource !== "none";
  const hasSubtitles =
    items.length > 0 ||
    hasExplicitNonEmptySource ||
    (hasSummaryOrHybrid && input.subtitleSource !== "none") ||
    (input.subtitleFetchState === "ready" &&
      Boolean(input.selectedSubtitleId || input.selectedSubtitleUrl || input.subtitleLang || input.selectedSubtitleLang));

  const matchedTrack = findSelectedSubtitleTrack(input.subtitleOptions, {
    id: input.selectedSubtitleId,
    url: input.selectedSubtitleUrl
  });
  const subtitleSource = resolveEvidenceSubtitleSource({
    explicitSource: input.subtitleSource,
    track: matchedTrack,
    trackId: input.selectedSubtitleId,
    trackUrl: input.selectedSubtitleUrl,
    language: input.subtitleLang ?? input.selectedSubtitleLang,
    site,
    hasSubtitles
  });
  const timestampsReliable = resolveTimestampsReliable({
    subtitleSource,
    items,
    includeTimestampInBody: input.includeTimestampInBody,
    explicitReliable: input.timestampsReliable,
    fallbackWhenItemsOmitted: hasSummaryOrHybrid || input.subtitleFetchState === "ready"
  });
  const normalizedTags = site === "youtube" ? [] : normalizeVideoTags(input.tags);
  const tagsStatus = normalizeVideoTagsStatus(input.tagsStatus, site, normalizedTags);
  return {
    subtitleSource,
    timestampsReliable,
    tagsStatus
  };
}

export function formatStaticEvidenceProvenanceLine(
  provenance: StaticEvidenceProvenance
): string {
  return `证据来源：subtitleSource=${provenance.subtitleSource} | timestampsReliable=${provenance.timestampsReliable ? "true" : "false"} | tagsStatus=${provenance.tagsStatus}`;
}

export function formatCommentsToolProvenanceLine(
  status: EvidenceCommentsStatus | HotCommentsStatus
): string {
  return `证据状态：commentsStatus=${status}`;
}
