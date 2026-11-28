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

const YOUTUBE_UNIT_CID = "yt";
const YOUTUBE_STORAGE_KEY_PREFIX = "yt~";

function normalizeSegmentSite(value: unknown): "bilibili" | "youtube" {
  return typeof value === "string" && value.trim().toLowerCase() === "youtube"
    ? "youtube"
    : "bilibili";
}

function encodeYoutubeSegmentBvid(rawBvid: string): string {
  if (!rawBvid || rawBvid.startsWith(YOUTUBE_STORAGE_KEY_PREFIX)) {
    return rawBvid;
  }
  return `${YOUTUBE_STORAGE_KEY_PREFIX}${rawBvid.replace(/~/g, "~t").replace(/_/g, "~u")}`;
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
  const fields: SegmentCacheKeyStringFields = {
    bvid: String(context?.bvid ?? ""),
    cid: String(context?.cid ?? ""),
    subtitleId: String(context?.selectedSubtitleId ?? ""),
    subtitleUrl: String(context?.selectedSubtitleUrl ?? ""),
    lang: String(context?.subtitleLang ?? "")
  };
  const explicitSite = site !== undefined && site !== null && String(site).trim() !== "" ? site : context?.site;
  const isYoutube =
    explicitSite !== undefined && explicitSite !== null && String(explicitSite).trim() !== ""
      ? normalizeSegmentSite(explicitSite) === "youtube"
      : fields.cid.trim() === YOUTUBE_UNIT_CID ||
        fields.bvid.trim().startsWith(YOUTUBE_STORAGE_KEY_PREFIX);
  if (isYoutube) {
    fields.bvid = encodeYoutubeSegmentBvid(fields.bvid.trim());
    fields.cid = YOUTUBE_UNIT_CID;
  }
  return fields;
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
