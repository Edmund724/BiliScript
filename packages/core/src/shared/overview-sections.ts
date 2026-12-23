import type { ChapterSource, OutlineChapter } from "./chapter-outline.js";
import type { OverviewSummaryMode } from "../settings/defaults.js";
import {
  normalizeSiteId,
  resolveVideoStorageKey,
  type SiteId,
  type VideoStorageKey
} from "./site.js";
import { fromLegacyVideoStoragePair, toVideoStorageIdentity } from "./video-ref.js";

export interface OverviewAnalysisChapter {
  from: number;
  to: number;
  title: string;
  summary: string;
  missingSummary?: boolean;
}

export interface OverviewAiSections {
  summary: boolean;
  chapters: boolean;
}

export interface OverviewGenerationConfig {
  autoGenerate: boolean;
  summaryMode: OverviewSummaryMode;
  sections: OverviewAiSections;
  includeComments?: boolean;
  includeDanmaku?: boolean;
}

export const DEFAULT_OVERVIEW_AI_SECTIONS: Readonly<OverviewAiSections> = Object.freeze({
  summary: true,
  chapters: true
});

export const DEFAULT_OVERVIEW_GENERATION_CONFIG: Readonly<OverviewGenerationConfig> = Object.freeze({
  autoGenerate: true,
  summaryMode: "fast",
  sections: DEFAULT_OVERVIEW_AI_SECTIONS,
  includeComments: false,
  includeDanmaku: false
});

export function normalizeOverviewAiSections(
  input?: Partial<OverviewAiSections> | null
): OverviewAiSections {
  return {
    summary: input?.summary !== false,
    chapters: input?.chapters !== false
  };
}

export function resolveOverviewConfigFromSettings(
  settings?: Record<string, unknown> | null
): OverviewGenerationConfig {
  return {
    autoGenerate: settings?.autoGenerateOverview !== false,
    summaryMode: settings?.overviewSummaryMode === "deep" ? "deep" : "fast",
    sections: {
      summary: settings?.overviewAiSummary !== false,
      chapters: settings?.overviewAiChapters !== false
    },
    includeComments: settings?.summaryIncludeComments === true,
    includeDanmaku: settings?.summaryIncludeDanmaku === true
  };
}

export function hasAnyOverviewAiSection(sections: OverviewAiSections): boolean {
  return sections.summary || sections.chapters;
}

export function isFullOverviewAiSections(sections: OverviewAiSections): boolean {
  return sections.summary && sections.chapters;
}

const OVERVIEW_CACHE_VERSION_SUFFIX = "v2";

export function overviewSectionsCacheSuffix(sections: OverviewAiSections): string {
  if (isFullOverviewAiSections(sections)) {
    return `_${OVERVIEW_CACHE_VERSION_SUFFIX}`;
  }
  return `_${OVERVIEW_CACHE_VERSION_SUFFIX}_s${sections.summary ? 1 : 0}c${sections.chapters ? 1 : 0}`;
}

export function overviewCommunityCacheSuffix(
  options?: { includeComments?: boolean; includeDanmaku?: boolean } | null
): string {
  const commentsPart = options?.includeComments === true ? "_cm1" : "";
  const danmakuPart = options?.includeDanmaku === true ? "_dm1" : "";
  return `${commentsPart}${danmakuPart}`;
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

export function isTitlesOnlyOutline(kind: ChapterSource["kind"], chapterCount: number): boolean {
  return kind === "outline" && chapterCount > 9;
}

export function buildLocalOutlineChapters(
  chapterSource: ChapterSource,
  videoDuration: unknown,
  body?: ReadonlyArray<{ from?: unknown; to?: unknown }>
): OverviewAnalysisChapter[] {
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
  const out: OverviewAnalysisChapter[] = [];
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
