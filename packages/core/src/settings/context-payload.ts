import { detectSiteFromUrl, normalizeSiteId, type SiteId } from "../shared/site.js";
import {
  normalizeVideoTags,
  normalizeVideoTagsStatus,
  type ChapterItem,
  type DanmakuDigest,
  type DanmakuStatus,
  type HotComment,
  type HotCommentsStatus,
  type NoSubtitleReason,
  type SubtitleBodyItem,
  type SubtitleFetchState,
  type SubtitleOption,
  type VideoTagsStatus
} from "../shared/video-dto.js";
import type { Settings } from "./defaults.js";

export interface ReaderClipSnapshotLike {
  site?: SiteId | string;
  title?: string;
  author?: string;
  authorMid?: string;
  uploadDate?: string;
  tags?: string[];
  tagsStatus?: VideoTagsStatus;
  bvid?: string;
  cid?: string;
  aid?: string;
  pageIndex?: number;
  pageCount?: number;
  pageTitle?: string;
  rawSubtitleBody?: SubtitleBodyItem[];
  subtitleBody?: SubtitleBodyItem[];
  aiSubtitleBody?: SubtitleBodyItem[];
  videoDuration?: number;
  subtitleFetchState?: SubtitleFetchState;
  noSubtitleReason?: NoSubtitleReason;
  selectedSubtitleLang?: string;
  selectedSubtitleId?: string;
  selectedSubtitleUrl?: string;
  subtitles?: SubtitleOption[];
  chapters?: ChapterItem[];
}

export type ReaderContextPayload = {
  site: SiteId;
  url: string | undefined;
  title: string;
  author: string;
  authorMid: string;
  uploadDate: string;
  tags: string[];
  tagsStatus: VideoTagsStatus;
  bvid: string;
  cid: string;
  aid: string;
  pageIndex: number;
  pageCount: number;
  pageTitle: string;
  rawSubtitleBody: SubtitleBodyItem[];
  subtitleBody: SubtitleBodyItem[];
  videoDuration: number;
  subtitleFetchState: SubtitleFetchState;
  noSubtitleReason: NoSubtitleReason;
  subtitleLang: string;
  selectedSubtitleId: string;
  selectedSubtitleUrl: string;
  subtitleOptions: SubtitleOption[];
  chapters: ChapterItem[];
  hotComments: HotComment[];
  hotCommentsStatus: HotCommentsStatus;
  hotCommentsError: string;
  hotCommentsDisabled: boolean;
  summaryIncludeComments: boolean;
  danmakuDigest: DanmakuDigest | null;
  danmakuStatus: DanmakuStatus;
  danmakuError: string;
  summaryIncludeDanmaku: boolean;
};

export const READER_CONTEXT_PAYLOAD_FIELDS: readonly (keyof ReaderContextPayload)[] = Object.freeze([
  "site",
  "url",
  "title",
  "author",
  "authorMid",
  "uploadDate",
  "tags",
  "tagsStatus",
  "bvid",
  "cid",
  "aid",
  "pageIndex",
  "pageCount",
  "pageTitle",
  "rawSubtitleBody",
  "subtitleBody",
  "videoDuration",
  "subtitleFetchState",
  "noSubtitleReason",
  "subtitleLang",
  "selectedSubtitleId",
  "selectedSubtitleUrl",
  "subtitleOptions",
  "chapters",
  "hotComments",
  "hotCommentsStatus",
  "hotCommentsError",
  "hotCommentsDisabled",
  "summaryIncludeComments",
  "danmakuDigest",
  "danmakuStatus",
  "danmakuError",
  "summaryIncludeDanmaku"
]);

export function createReaderContextPayload({
  clip,
  settings,
  url
}: {
  clip?: ReaderClipSnapshotLike;
  settings?: Partial<Settings>;
  url?: string;
} = {}): ReaderContextPayload {
  const c = clip || {};
  const rawSite = typeof c.site === "string" && c.site.trim() ? c.site : detectSiteFromUrl(url);
  const site = normalizeSiteId(rawSite);
  const readingBody = Array.isArray(c.subtitleBody) ? c.subtitleBody : [];
  const rawBody =
    Array.isArray(c.rawSubtitleBody) && c.rawSubtitleBody.length > 0
      ? c.rawSubtitleBody
      : readingBody;
  const aiBody =
    Array.isArray(c.aiSubtitleBody) && c.aiSubtitleBody.length > 0
      ? c.aiSubtitleBody
      : readingBody;
  const tags = site === "youtube" ? [] : normalizeVideoTags(c.tags);
  const tagsStatus = normalizeVideoTagsStatus(c.tagsStatus, site, tags);
  const payload: ReaderContextPayload = {
    site,
    url,
    title: c.title || "",
    author: c.author || "",
    authorMid: c.authorMid || "",
    uploadDate: c.uploadDate || "",
    tags,
    tagsStatus,
    bvid: c.bvid || "",
    cid: c.cid || "",
    aid: c.aid || "",
    pageIndex: Number(c.pageIndex) > 0 ? Number(c.pageIndex) : 1,
    pageCount: Number(c.pageCount) > 0 ? Number(c.pageCount) : 0,
    pageTitle: c.pageTitle || "",
    rawSubtitleBody: rawBody,
    subtitleBody: aiBody,
    videoDuration: Number(c.videoDuration || 0) || 0,
    subtitleFetchState: c.subtitleFetchState || "idle",
    noSubtitleReason: c.noSubtitleReason || null,
    subtitleLang: c.selectedSubtitleLang || "",
    selectedSubtitleId: c.selectedSubtitleId || "",
    selectedSubtitleUrl: c.selectedSubtitleUrl || "",
    subtitleOptions: c.subtitles || [],
    chapters: Array.isArray(c.chapters) ? c.chapters : [],
    hotComments: [],
    hotCommentsStatus: "empty",
    hotCommentsError: "",
    hotCommentsDisabled: false,
    summaryIncludeComments: settings?.summaryIncludeComments === true,
    danmakuDigest: null,
    danmakuStatus: "empty",
    danmakuError: "",
    summaryIncludeDanmaku: settings?.summaryIncludeDanmaku === true
  };
  return payload;
}

export interface FetchedContextFacts {
  site?: SiteId;
  bvid: string;
  cid: string;
  aid: string;
  title: string;
  author: string;
  authorMid?: string;
  uploadDate: string;
  tags?: string[];
  tagsStatus?: VideoTagsStatus;
  url: string | undefined;
  pageIndex: number;
  pageCount: number;
  pageTitle: string;
  duration: number;
  rawSubtitleBody?: SubtitleBodyItem[];
  subtitleBody: SubtitleBodyItem[];
  selectedSubtitleId: string;
  selectedSubtitleUrl: string;
  subtitleLang: string;
  subtitleOptions: SubtitleOption[];
  chapters: ChapterItem[];
  settings?: Partial<Settings>;
}

export function createFetchedContextPayload({
  site,
  bvid,
  cid,
  aid,
  title,
  author,
  authorMid,
  uploadDate,
  tags,
  tagsStatus,
  url,
  pageIndex,
  pageCount,
  pageTitle,
  duration,
  rawSubtitleBody,
  subtitleBody,
  selectedSubtitleId,
  selectedSubtitleUrl,
  subtitleLang,
  subtitleOptions,
  chapters,
  settings
}: FetchedContextFacts): ReaderContextPayload {
  const body = Array.isArray(subtitleBody) ? subtitleBody : [];
  const rawBody = Array.isArray(rawSubtitleBody) && rawSubtitleBody.length > 0 ? rawSubtitleBody : body;
  const resolvedSite = normalizeSiteId(
    typeof site === "string" && site.trim() ? site : detectSiteFromUrl(url)
  );
  const resolvedTags = resolvedSite === "youtube" ? [] : normalizeVideoTags(tags);
  const resolvedTagsStatus = normalizeVideoTagsStatus(tagsStatus, resolvedSite, resolvedTags);
  const merged: ReaderClipSnapshotLike = {
    site: resolvedSite,
    title,
    author,
    ...(authorMid ? { authorMid } : {}),
    uploadDate,
    tags: resolvedTags,
    tagsStatus: resolvedTagsStatus,
    bvid,
    cid,
    aid,
    pageIndex,
    pageCount,
    pageTitle,
    videoDuration: duration,
    rawSubtitleBody: rawBody,
    subtitleBody: body,
    aiSubtitleBody: body,
    subtitleFetchState: body.length > 0 || rawBody.length > 0 ? "ready" : "idle",
    noSubtitleReason: null,
    selectedSubtitleLang: subtitleLang,
    selectedSubtitleId,
    selectedSubtitleUrl,
    subtitles: subtitleOptions,
    chapters
  };
  return createReaderContextPayload({
    clip: merged,
    ...(settings !== undefined ? { settings } : {}),
    ...(url !== undefined ? { url } : {})
  });
}

export type ReaderContextSignatureInput = {
  [K in keyof ReaderContextPayload]?: ReaderContextPayload[K] | undefined;
};

type SignatureProjection = readonly [keyof ReaderContextPayload | "cid", (s: ReaderContextSignatureInput) => string | number];

const SIGNATURE_FIELD_PROJECTIONS: readonly SignatureProjection[] = Object.freeze([
  ["site", (s: ReaderContextSignatureInput) => normalizeSiteId(s.site ?? detectSiteFromUrl(s.url))],
  ["bvid", (s: ReaderContextSignatureInput) => String(s.bvid || "").trim()],
  ["cid", (s: ReaderContextSignatureInput) => String(s.cid || "").trim() || String(s.aid || "").trim()],
  ["pageIndex", (s: ReaderContextSignatureInput) => (Number(s.pageIndex) > 0 ? Number(s.pageIndex) : 1)],
  ["subtitleFetchState", (s: ReaderContextSignatureInput) => String(s.subtitleFetchState || "idle")],
  [
    "rawSubtitleBody",
    (s: ReaderContextSignatureInput) =>
      (Array.isArray(s.rawSubtitleBody) && s.rawSubtitleBody.length > 0
        ? s.rawSubtitleBody
        : Array.isArray(s.subtitleBody)
          ? s.subtitleBody
          : []
      ).length
  ],
  ["selectedSubtitleId", (s: ReaderContextSignatureInput) => String(s.selectedSubtitleId || "").trim()],
  ["subtitleOptions", (s: ReaderContextSignatureInput) => (Array.isArray(s.subtitleOptions) ? s.subtitleOptions : []).length],
  ["chapters", (s: ReaderContextSignatureInput) => (Array.isArray(s.chapters) ? s.chapters : []).length],
  ["summaryIncludeComments", (s: ReaderContextSignatureInput) => (s.summaryIncludeComments === true ? "1" : "0")],
  ["summaryIncludeDanmaku", (s: ReaderContextSignatureInput) => (s.summaryIncludeDanmaku === true ? "1" : "0")],
  ["subtitleLang", (s: ReaderContextSignatureInput) => String(s.subtitleLang || "").trim()]
]);

export const SIGNATURE_PARTICIPATING_FIELDS: readonly string[] = Object.freeze(
  SIGNATURE_FIELD_PROJECTIONS.map(([name]) => name)
);

export const SIGNATURE_INDIRECT_FIELDS: readonly string[] = Object.freeze(["aid", "subtitleBody"]);

export const SIGNATURE_EXCLUDED_FIELDS: readonly string[] = Object.freeze([
  "hotComments",
  "hotCommentsStatus",
  "hotCommentsError",
  "hotCommentsDisabled",
  "danmakuDigest",
  "danmakuStatus",
  "danmakuError",
  "url",
  "title",
  "author",
  "authorMid",
  "uploadDate",
  "tags",
  "tagsStatus",
  "pageCount",
  "pageTitle",
  "videoDuration",
  "selectedSubtitleUrl",
  "noSubtitleReason"
]);

const COMMUNITY_FLAG_FIELD_NAMES = new Set<keyof ReaderContextPayload>([
  "summaryIncludeComments",
  "summaryIncludeDanmaku"
]);

const COMMUNITY_FLAG_FIELD_INDICES: readonly number[] = Object.freeze(
  SIGNATURE_FIELD_PROJECTIONS.reduce<number[]>((indices, [name], index) => {
    if (COMMUNITY_FLAG_FIELD_NAMES.has(name)) {
      indices.push(index);
    }
    return indices;
  }, [])
);

export function computeContextStateSignature(snapshot: ReaderContextSignatureInput): string {
  return SIGNATURE_FIELD_PROJECTIONS.map(([, project]) => String(project(snapshot))).join("|");
}

export function stripCommunityFlagsFromContextSignature(signature: unknown): string {
  const raw = String(signature ?? "").trim();
  if (!raw) {
    return "";
  }
  const parts = raw.split("|");
  if (parts.length !== SIGNATURE_FIELD_PROJECTIONS.length) {
    return raw;
  }
  for (const index of COMMUNITY_FLAG_FIELD_INDICES) {
    const val = parts[index];
    if (val !== "0" && val !== "1") {
      return raw;
    }
  }
  return parts.filter((_, index) => !COMMUNITY_FLAG_FIELD_INDICES.includes(index)).join("|");
}
