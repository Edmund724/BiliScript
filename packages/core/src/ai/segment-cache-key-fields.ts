import { normalizeSiteId, resolveVideoStorageKey, type SiteId } from "../shared/site.js";
import { fromLegacyVideoStoragePair, toVideoStorageIdentity } from "../shared/video-ref.js";

export const SEGMENT_CACHE_KEY_FIELDS = [
  { key: "bvid", context: "bvid" },
  { key: "cid", context: "cid" },
  { key: "subtitleId", context: "selectedSubtitleId" },
  { key: "subtitleUrl", context: "selectedSubtitleUrl" },
  { key: "lang", context: "subtitleLang" }
] as const;

export type SegmentCacheKeyFieldName = (typeof SEGMENT_CACHE_KEY_FIELDS)[number]["key"];
export type SegmentCacheContextFieldName = (typeof SEGMENT_CACHE_KEY_FIELDS)[number]["context"];

export type SegmentCacheKeyFields = { [K in SegmentCacheKeyFieldName]: unknown };

export type SegmentCacheKeyStringFields = { [K in SegmentCacheKeyFieldName]: string };

export type SegmentCacheContextFields = { [K in SegmentCacheContextFieldName]?: unknown } & { site?: unknown };

function resolveExplicitSite(site: unknown, contextSite: unknown): SiteId | undefined {
  const candidate =
    site !== undefined && site !== null && String(site).trim() !== ""
      ? site
      : contextSite;
  if (candidate === undefined || candidate === null || String(candidate).trim() === "") {
    return undefined;
  }
  return normalizeSiteId(candidate);
}

function resolveSegmentStoragePair(
  rawBvid: string,
  rawCid: string,
  explicitSite: SiteId | undefined
): { bvid: string; cid: string } {
  const ref = fromLegacyVideoStoragePair({
    bvid: rawBvid,
    cid: rawCid,
    ...(explicitSite !== undefined ? { site: explicitSite } : {})
  });
  if (ref) {
    switch (ref.site) {
      case "bilibili":
      case "youtube": {
        const identity = toVideoStorageIdentity(ref);
        return { bvid: identity.bvid, cid: identity.cid };
      }
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  if (explicitSite === "youtube") {
    const identity = resolveVideoStorageKey("youtube", rawBvid.trim(), rawCid.trim());
    return { bvid: identity.bvid, cid: identity.cid };
  }
  return { bvid: rawBvid, cid: rawCid };
}

export function segmentCacheKeyFields(context?: SegmentCacheContextFields | null): SegmentCacheKeyFields {
  return {
    bvid: context?.bvid,
    cid: context?.cid,
    subtitleId: context?.selectedSubtitleId,
    subtitleUrl: context?.selectedSubtitleUrl,
    lang: context?.subtitleLang
  };
}

export function segmentCacheKeyStringFields(
  context?: SegmentCacheContextFields | null,
  site?: unknown
): SegmentCacheKeyStringFields {
  const rawBvid = String(context?.bvid ?? "");
  const rawCid = String(context?.cid ?? "");
  const explicitSite = resolveExplicitSite(site, context?.site);
  const pair = resolveSegmentStoragePair(rawBvid, rawCid, explicitSite);
  return {
    bvid: pair.bvid,
    cid: pair.cid,
    subtitleId: String(context?.selectedSubtitleId ?? ""),
    subtitleUrl: String(context?.selectedSubtitleUrl ?? ""),
    lang: String(context?.subtitleLang ?? "")
  };
}

export function projectSegmentCacheContext(context?: SegmentCacheContextFields | null): SegmentCacheContextFields {
  const fields: SegmentCacheContextFields = {
    bvid: context?.bvid,
    cid: context?.cid,
    selectedSubtitleId: context?.selectedSubtitleId,
    selectedSubtitleUrl: context?.selectedSubtitleUrl,
    subtitleLang: context?.subtitleLang
  };
  if (context && context.site !== undefined) {
    fields.site = context.site;
  }
  return fields;
}

export function budgetScaleSuffix(budgetScale: unknown): string {
  const scale = Number(budgetScale);
  return Number.isFinite(scale) && scale !== 1 ? `_b${Math.round(scale * 100)}` : "";
}

export function formatAiArtifactCacheKey(
  family: string,
  bvid: string,
  cid: string,
  sourceKey: string,
  tail: unknown
): string {
  return `${family}${bvid}_${cid}_${sourceKey}_${String(tail)}`;
}

export interface SegmentCacheOps {
  loadSummary(input: {
    context?: SegmentCacheContextFields | null;
    segmentIndex?: number | string;
    budgetScale?: unknown;
  }): Promise<string | null>;
  loadSummaries(input: {
    context?: SegmentCacheContextFields | null;
    segmentIndexes?: Array<number | string>;
    budgetScale?: unknown;
  }): Promise<(string | null)[]>;
  loadStoredSummaries(input: {
    context?: SegmentCacheContextFields | null;
    budgetScale?: unknown;
  }): Promise<string[]>;
  saveSummary(input: {
    context?: SegmentCacheContextFields | null;
    segmentIndex?: number | string;
    budgetScale?: unknown;
    summary: string;
  }): Promise<{ ok: boolean; error?: unknown }>;
}

export type SegmentCacheReadOps = Pick<
  SegmentCacheOps,
  "loadSummary" | "loadSummaries" | "loadStoredSummaries"
>;
