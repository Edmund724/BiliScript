import { resolveChapterSource, type ChapterSource, type OutlineChapter } from "./chapter-outline.js";
import {
  extractYoutubeVideoId,
  getSiteCapabilities,
  normalizeSiteId,
  resolveVideoStorageKey,
  type SiteId,
  type VideoStorageKey
} from "./site.js";
import { fromLegacyVideoStoragePair, toLegacyVideoStoragePair, toVideoStorageIdentity } from "./video-ref.js";
import { buildSubtitleSignature } from "../subtitle/signature.js";
import type { AnalysisChapter } from "../ai/analysis-validate.js";

export interface OverviewAiSections {
  summary: boolean;
  chapters: boolean;
  quotes: boolean;
}

export interface OverviewGenerationConfig {
  autoGenerate: boolean;
  sections: OverviewAiSections;
  includeComments?: boolean;
  includeDanmaku?: boolean;
}

export const DEFAULT_OVERVIEW_AI_SECTIONS: Readonly<OverviewAiSections> = Object.freeze({
  summary: true,
  chapters: true,
  quotes: true
});

export const DEFAULT_OVERVIEW_GENERATION_CONFIG: Readonly<OverviewGenerationConfig> = Object.freeze({
  autoGenerate: true,
  sections: DEFAULT_OVERVIEW_AI_SECTIONS,
  includeComments: false,
  includeDanmaku: false
});

export function normalizeOverviewAiSections(
  input?: Partial<OverviewAiSections> | null
): OverviewAiSections {
  return {
    summary: input?.summary !== false,
    chapters: input?.chapters !== false,
    quotes: input?.quotes !== false
  };
}

export function resolveOverviewConfigFromSettings(
  settings?: Record<string, unknown> | null
): OverviewGenerationConfig {
  return {
    autoGenerate: settings?.autoGenerateOverview !== false,
    sections: {
      summary: settings?.overviewAiSummary !== false,
      chapters: settings?.overviewAiChapters !== false,
      quotes: settings?.overviewAiQuotes !== false
    },
    includeComments: settings?.summaryIncludeComments === true,
    includeDanmaku: settings?.summaryIncludeDanmaku === true
  };
}

export function hasAnyOverviewAiSection(sections: OverviewAiSections): boolean {
  return sections.summary || sections.chapters || sections.quotes;
}

export function isFullOverviewAiSections(sections: OverviewAiSections): boolean {
  return sections.summary && sections.chapters && sections.quotes;
}

export function overviewSectionsCacheSuffix(sections: OverviewAiSections): string {
  if (isFullOverviewAiSections(sections)) {
    return "";
  }
  return `_s${sections.summary ? 1 : 0}c${sections.chapters ? 1 : 0}q${sections.quotes ? 1 : 0}`;
}

export function overviewCommunityCacheSuffix(
  options?: { includeComments?: boolean; includeDanmaku?: boolean } | null
): string {
  const commentsPart = options?.includeComments === true ? "_cm1" : "";
  const danmakuPart = options?.includeDanmaku === true ? "_dm1" : "";
  return `${commentsPart}${danmakuPart}`;
}

export interface OverviewClipIdentityInput {
  bvid?: unknown;
  cid?: unknown;
  site?: SiteId | unknown;
  url?: unknown;
  currentUrl?: unknown;
  description?: unknown;
  videoDescription?: unknown;
  hotComments?: unknown;
  summaryIncludeComments?: unknown;
  summaryIncludeDanmaku?: unknown;
  includeComments?: unknown;
  includeDanmaku?: unknown;
  chapters?: unknown;
  selectedSubtitleId?: unknown;
  selectedSubtitleUrl?: unknown;
  selectedSubtitleLang?: unknown;
  subtitleLang?: unknown;
  subtitleBody?: unknown;
  nativeVideo?: { enabled?: boolean; videoUrl?: string } | null;
}

export interface OverviewClipIdentity {
  site: SiteId;
  bvid: string;
  externalBvid: string;
  cid: string;
  clipIdentityKey: string;
  subtitleId: unknown;
  subtitleUrl: unknown;
  subtitleLang: unknown;
  body: unknown[];
  chapterSource: ChapterSource;
  subtitleSignature: string;
  communitySuffix: string;
  sectionSuffix: string;
  coordinatorKey: string;
  finalSignature: string;
  hasCacheIdentity: boolean;
}

export function resolvePureVideoStorageIdentity(
  bvid: unknown,
  cid: unknown,
  site?: SiteId | unknown
): VideoStorageKey {
  const cleanBvid = String(bvid ?? "").trim();
  const cleanCid = String(cid ?? "").trim();
  const explicitSite =
    site !== undefined && site !== null && String(site).trim() !== ""
      ? normalizeSiteId(site)
      : undefined;
  const ref = fromLegacyVideoStoragePair({
    bvid: cleanBvid,
    cid: cleanCid,
    ...(explicitSite !== undefined ? { site: explicitSite } : {})
  });
  if (ref) {
    return toVideoStorageIdentity(ref);
  }
  return resolveVideoStorageKey(explicitSite ?? "bilibili", cleanBvid, cleanCid);
}

export function resolveOverviewClipIdentity(
  input: OverviewClipIdentityInput | null | undefined,
  sections?: Partial<OverviewAiSections> | null
): OverviewClipIdentity {
  const initialResolved = resolvePureVideoStorageIdentity(input?.bvid, input?.cid, input?.site);
  let bvid = initialResolved.bvid;
  let cid = initialResolved.cid;
  let site = initialResolved.site;
  if ((!bvid || !cid) && site === "youtube") {
    const ytId =
      extractYoutubeVideoId(input?.nativeVideo?.videoUrl) ||
      extractYoutubeVideoId(input?.url) ||
      extractYoutubeVideoId(input?.currentUrl);
    if (ytId) {
      const fallback = resolveVideoStorageKey("youtube", ytId);
      bvid = fallback.bvid;
      cid = fallback.cid;
      site = fallback.site;
    }
  }
  const resolvedRef = fromLegacyVideoStoragePair({ site, bvid, cid });
  const externalBvid = resolvedRef ? toLegacyVideoStoragePair(resolvedRef).bvid : bvid;
  const subtitleId = input?.selectedSubtitleId;
  const subtitleUrl = input?.selectedSubtitleUrl;
  const subtitleLang =
    input?.selectedSubtitleLang !== undefined &&
    input.selectedSubtitleLang !== null &&
    input.selectedSubtitleLang !== ""
      ? input.selectedSubtitleLang
      : (input?.subtitleLang ?? input?.selectedSubtitleLang);
  const description = input?.description !== undefined ? input.description : input?.videoDescription;
  const body = Array.isArray(input?.subtitleBody) ? input.subtitleBody : [];
  const caps = getSiteCapabilities(site);
  const chapterSource = resolveChapterSource(
    description,
    caps.supportsHotComments ? input?.hotComments : [],
    input?.chapters
  );
  const subtitleSignature = buildSubtitleSignature({
    lang: subtitleLang,
    subtitleId,
    subtitleUrl,
    body,
    chapters: chapterSource.signatureChapters,
    chapterOutline: chapterSource.chapters
  });
  const communitySuffix = overviewCommunityCacheSuffix({
    includeComments:
      (input?.includeComments === true || input?.summaryIncludeComments === true) &&
      caps.supportsHotComments,
    includeDanmaku:
      (input?.includeDanmaku === true || input?.summaryIncludeDanmaku === true) &&
      caps.supportsDanmaku
  });
  const sectionSuffix = sections
    ? overviewSectionsCacheSuffix(normalizeOverviewAiSections(sections))
    : "";
  const clipIdentityKey = `${bvid}|${cid}`;
  const finalSignature = `${subtitleSignature}${communitySuffix}`;
  const coordinatorKey = `${clipIdentityKey}|${finalSignature}${sectionSuffix}`;

  return {
    site,
    bvid,
    externalBvid,
    cid,
    clipIdentityKey,
    subtitleId,
    subtitleUrl,
    subtitleLang,
    body,
    chapterSource,
    subtitleSignature,
    communitySuffix,
    sectionSuffix,
    coordinatorKey,
    finalSignature,
    hasCacheIdentity: Boolean(
      bvid && cid && (body.length > 0 || Boolean(input?.nativeVideo?.enabled))
    )
  };
}

export function buildLocalOutlineChapters(
  chapterSource: ChapterSource,
  videoDuration: unknown,
  body?: ReadonlyArray<{ from?: unknown; to?: unknown }>
): AnalysisChapter[] {
  const given: OutlineChapter[] = Array.isArray(chapterSource?.chapters) ? chapterSource.chapters : [];
  if (given.length === 0) {
    return [];
  }
  const durationNum = Math.floor(Number(videoDuration) || 0);
  const lastBodyTo =
    Array.isArray(body) && body.length > 0
      ? Math.floor(Number(body[body.length - 1]?.to ?? body[body.length - 1]?.from) || 0)
      : 0;
  const endSeconds = Math.max(durationNum, lastBodyTo, 0);
  const validGiven = endSeconds > 0 ? given.filter((item) => item.seconds <= endSeconds) : given;
  const out: AnalysisChapter[] = [];
  for (let i = 0; i < validGiven.length; i += 1) {
    const item = validGiven[i];
    const from = Math.max(0, Math.floor(Number(item?.seconds) || 0));
    const nextFrom = i + 1 < validGiven.length ? Math.floor(Number(validGiven[i + 1]?.seconds) || 0) : null;
    const explicitTo = Math.floor(Number(item?.to));
    const to =
      Number.isFinite(explicitTo) && explicitTo > from
        ? explicitTo
        : nextFrom !== null && nextFrom > from
          ? nextFrom
          : Math.max(from, endSeconds);
    const title = String(item?.title ?? "").trim().slice(0, 300);
    if (!title) {
      continue;
    }
    out.push({ from, to, title, summary: "" });
  }
  return out;
}
