import { resolveChapterSource, type ChapterSource } from "../shared/chapter-outline.js";
import {
  normalizeOverviewAiSections,
  overviewCommunityCacheSuffix,
  overviewSectionsCacheSuffix,
  resolvePureVideoStorageIdentity,
  type OverviewAiSections
} from "../shared/overview-sections.js";
import {
  extractYoutubeVideoId,
  getSiteCapabilities,
  resolveVideoStorageKey,
  type SiteId
} from "../shared/site.js";
import { fromLegacyVideoStoragePair, toLegacyVideoStoragePair } from "../shared/video-ref.js";
import { buildSubtitleSignature } from "../subtitle/signature.js";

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
  rawSubtitleBody?: unknown;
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
  const rawBody =
    Array.isArray(input?.rawSubtitleBody) && input.rawSubtitleBody.length > 0
      ? input.rawSubtitleBody
      : body;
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
    body: rawBody,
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
      bvid && cid && (rawBody.length > 0 || body.length > 0 || Boolean(input?.nativeVideo?.enabled))
    )
  };
}
