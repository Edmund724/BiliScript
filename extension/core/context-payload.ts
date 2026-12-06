import { detectSiteFromUrl, normalizeSiteId, type SiteId } from "../shared/site.js";
import {
  normalizeVideoTags,
  normalizeVideoTagsStatus,
  type DanmakuDigest,
  type DanmakuStatus,
  type HotCommentsStatus,
  type VideoTagsStatus
} from "../shared/video-dto.js";
import type {
  ClipState,
  ChapterItem,
  HotComment,
  NoSubtitleReason,
  SubtitleBodyItem,
  SubtitleFetchState,
  SubtitleOption
} from "./state.js";
import type { Settings } from "./defaults.js";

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
  subtitleBody: SubtitleBodyItem[];
  videoDuration: number;
  includeTimestampInBody: boolean;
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
  "subtitleBody",
  "videoDuration",
  "includeTimestampInBody",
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
  clip?: Partial<ClipState>;
  settings?: Partial<Settings>;
  url?: string;
} = {}): ReaderContextPayload {
  const c = clip || {};
  const rawSite = typeof c.site === "string" && c.site.trim() ? c.site : detectSiteFromUrl(url);
  const site = normalizeSiteId(rawSite);
  const body = c.subtitleBody || [];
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
    subtitleBody: body,
    videoDuration: Number(c.videoDuration || 0) || 0,
    includeTimestampInBody: settings?.includeTimestampInBody !== false,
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
  subtitleBody,
  selectedSubtitleId,
  selectedSubtitleUrl,
  subtitleLang,
  subtitleOptions,
  chapters,
  settings
}: FetchedContextFacts): ReaderContextPayload {
  const body = Array.isArray(subtitleBody) ? subtitleBody : [];
  const resolvedSite = normalizeSiteId(
    typeof site === "string" && site.trim() ? site : detectSiteFromUrl(url)
  );
  const resolvedTags = resolvedSite === "youtube" ? [] : normalizeVideoTags(tags);
  const resolvedTagsStatus = normalizeVideoTagsStatus(tagsStatus, resolvedSite, resolvedTags);
  const merged: Partial<ClipState> = {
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
    subtitleBody: body,
    subtitleFetchState: body.length > 0 ? "ready" : "idle",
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
  ["subtitleBody", (s: ReaderContextSignatureInput) => (Array.isArray(s.subtitleBody) ? s.subtitleBody : []).length],
  ["selectedSubtitleId", (s: ReaderContextSignatureInput) => String(s.selectedSubtitleId || "").trim()],
  ["subtitleOptions", (s: ReaderContextSignatureInput) => (Array.isArray(s.subtitleOptions) ? s.subtitleOptions : []).length],
  ["chapters", (s: ReaderContextSignatureInput) => (Array.isArray(s.chapters) ? s.chapters : []).length],
  ["includeTimestampInBody", (s: ReaderContextSignatureInput) => (s.includeTimestampInBody !== false ? "1" : "0")],
  ["summaryIncludeComments", (s: ReaderContextSignatureInput) => (s.summaryIncludeComments === true ? "1" : "0")],
  ["summaryIncludeDanmaku", (s: ReaderContextSignatureInput) => (s.summaryIncludeDanmaku === true ? "1" : "0")],
  ["subtitleLang", (s: ReaderContextSignatureInput) => String(s.subtitleLang || "").trim()]
]);

export const SIGNATURE_PARTICIPATING_FIELDS: readonly string[] = Object.freeze(
  SIGNATURE_FIELD_PROJECTIONS.map(([name]) => name)
);

export const SIGNATURE_INDIRECT_FIELDS: readonly string[] = Object.freeze(["aid"]);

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

export function computeContextStateSignature(snapshot: ReaderContextSignatureInput): string {
  return SIGNATURE_FIELD_PROJECTIONS.map(([, project]) => String(project(snapshot))).join("|");
}
