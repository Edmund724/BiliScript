import {
  buildCanonicalVideoUrl,
  extractBvid,
  extractPageIndex,
  extractVideoId,
  type BiliResolvedTarget
} from "../bilibili/video-id-shared.js";
import { buildUrlFromBiliTarget, parseBiliTargetInput } from "@biliscript/core/bilibili/target-input";
import { parseBiliStorageId, parseBvid, parseCid, parseYoutubeVideoId } from "@biliscript/core/shared/brand";
import {
  decodeBiliEpisodeStorageKey,
  decodeVideoStorageBvid,
  detectSiteFromUrl,
  encodeBiliEpisodeStorageKey,
  encodeVideoStorageBvid,
  extractYoutubeVideoIdFromTarget,
  isEncodedYoutubeStorageBvid,
  normalizeSiteId,
  YOUTUBE_UNIT_CID,
  type SiteId
} from "../shared/site.js";
import type { ChapterItem, SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import type { NativeVideoProcessingMode } from "./youtube-native-video.js";

export type CrossVideoSourceKind =
  | "cache"
  | "open-tab"
  | "bilibili-api"
  | "gemini-native-video"
  | "bridge-host"
  | "youtube-temp-tab";

export interface CrossVideoPageSummary {
  cid: string;
  page: number;
  part: string;
  duration: number;
}

export interface CrossVideoRecord {
  key: string;
  site: SiteId;
  bvid: string;
  videoId?: string;
  cid: string;
  aid?: string;
  pageIndex?: number;
  pageCount?: number;
  pageTitle?: string;
  title: string;
  author?: string;
  description?: string;
  uploadDate?: string;
  url: string;
  duration?: number;
  source: CrossVideoSourceKind;
  chapters: ChapterItem[];
  pages?: CrossVideoPageSummary[];
  subtitleItems: SubtitleBodyItem[];
  subtitleLanguage?: string;
  summary?: string;
  nativeVideoPart?: {
    fileUri: string;
    mode: NativeVideoProcessingMode;
  };
}

export type ParsedCrossVideoTarget =
  | {
      kind: "bilibili";
      bvid: string;
      cid?: string;
      pageIndex?: number;
      url: string;
      raw: string;
      biliTarget?: BiliResolvedTarget;
    }
  | {
      kind: "youtube";
      videoId: string;
      storageBvid: string;
      cid: typeof YOUTUBE_UNIT_CID;
      url: string;
      raw: string;
    }
  | {
      kind: "tab";
      tabId: number;
      raw: string;
    }
  | {
      kind: "current-bili-part";
      bvid: string;
      pageIndex: number;
      url: string;
      raw: string;
    };

export interface CurrentVideoAnchorHint {
  site?: SiteId;
  bvid?: string;
  cid?: string;
  url?: string;
  pageIndex?: number;
}

const TAB_TARGET_RE = /^tab\s*[:#]\s*(\d+)$/i;
const PART_ONLY_RE = /^(?:第\s*)?p?\s*(\d{1,4})\s*(?:p|集|话|分\s*p)?$/i;
const EXPLICIT_PART_RE = /^(?:p\s*(\d{1,4})|第\s*(\d{1,4})\s*(?:p|集|话|分\s*p)|分\s*p\s*(\d{1,4}))$/i;
const STORAGE_KEY_COLON_RE = /^([^:\s]+):([^:\s]+)$/;
const BILI_URL_BVID_RE = /BV[0-9A-Za-z]{10}/i;

export function extractYoutubeIdFromAnyInput(rawInput: string): string {
  const trimmed = String(rawInput ?? "").trim();
  if (!trimmed) {
    return "";
  }
  if (isEncodedYoutubeStorageBvid(trimmed)) {
    return parseYoutubeVideoId(decodeVideoStorageBvid(trimmed)) ?? "";
  }
  return extractYoutubeVideoIdFromTarget(trimmed) ?? "";
}

export function buildVideoDeepLink(input: {
  site?: SiteId;
  bvid?: string;
  videoId?: string;
  pageIndex?: number;
  fromSeconds?: number | null;
}): string {
  const rawBvid = String(input.bvid ?? "").trim();
  const rawVideoId = String(input.videoId ?? "").trim();
  const inferredSite: SiteId =
    input.site ??
    (rawVideoId || isEncodedYoutubeStorageBvid(rawBvid) ? "youtube" : "bilibili");
  const fromSec =
    typeof input.fromSeconds === "number" && Number.isFinite(input.fromSeconds) && input.fromSeconds > 0
      ? Math.floor(input.fromSeconds)
      : undefined;

  if (inferredSite === "youtube") {
    const ytId =
      parseYoutubeVideoId(rawVideoId) ??
      (isEncodedYoutubeStorageBvid(rawBvid)
        ? parseYoutubeVideoId(decodeVideoStorageBvid(rawBvid))
        : parseYoutubeVideoId(rawBvid)) ??
      "";
    return ytId ? buildCanonicalVideoUrl(ytId, 1, "youtube", fromSec) : "";
  }

  const storageId = parseBiliStorageId(rawBvid) ?? parseBiliStorageId(extractVideoId(rawBvid)) ?? "";
  if (storageId) {
    const page =
      typeof input.pageIndex === "number" && Number.isInteger(input.pageIndex) && input.pageIndex > 1
        ? input.pageIndex
        : 1;
    return buildCanonicalVideoUrl(storageId, page, "bilibili", fromSec);
  }
  const parsedInput = parseBiliTargetInput(rawBvid);
  if (parsedInput.ok) {
    const target =
      (parsedInput.target.kind === "ugc" || parsedInput.target.kind === "ugc-av") &&
      typeof input.pageIndex === "number" &&
      Number.isInteger(input.pageIndex) &&
      input.pageIndex > 1
        ? { ...parsedInput.target, pageIndex: input.pageIndex }
        : parsedInput.target;
    return buildUrlFromBiliTarget(target, fromSec);
  }
  return "";
}

export function parseCrossVideoTarget(
  rawTarget: unknown,
  current?: CurrentVideoAnchorHint
): ParsedCrossVideoTarget | null {
  const raw = String(rawTarget ?? "").trim();
  if (!raw) {
    return null;
  }

  const tabMatch = raw.match(TAB_TARGET_RE);
  if (tabMatch?.[1]) {
    const tabId = Number(tabMatch[1]);
    if (Number.isInteger(tabId) && tabId > 0) {
      return { kind: "tab", tabId, raw };
    }
  }

  const keyMatch = raw.match(STORAGE_KEY_COLON_RE);
  if (keyMatch && !/^https?$/i.test(keyMatch[1] || "")) {
    const left = keyMatch[1] || "";
    const right = keyMatch[2] || "";
    if (isEncodedYoutubeStorageBvid(left)) {
      const ytId = parseYoutubeVideoId(decodeVideoStorageBvid(left));
      if (ytId) {
        return {
          kind: "youtube",
          videoId: ytId,
          storageBvid: encodeVideoStorageBvid("youtube", ytId),
          cid: YOUTUBE_UNIT_CID,
          url: `https://www.youtube.com/watch?v=${ytId}`,
          raw
        };
      }
    }
    const storageId = parseBiliStorageId(left);
    const cid = parseCid(right);
    if (storageId) {
      const decodedEpisode = decodeBiliEpisodeStorageKey(storageId);
      const biliTarget: BiliResolvedTarget = decodedEpisode
        ? { kind: decodedEpisode.kind, targetType: "ep", id: decodedEpisode.epId }
        : { kind: "ugc", bvid: storageId };
      return {
        kind: "bilibili",
        bvid: storageId,
        ...(cid ? { cid } : {}),
        url: buildVideoDeepLink({ site: "bilibili", bvid: storageId }),
        raw,
        biliTarget
      };
    }
  }

  const parsedBiliInput = parseBiliTargetInput(raw);
  if (parsedBiliInput.ok) {
    const target = parsedBiliInput.target;
    if (target.kind === "ugc") {
      const pageIndex = raw.includes("p=") || raw.includes("?") ? extractPageIndex(raw) : target.pageIndex;
      return {
        kind: "bilibili",
        bvid: target.bvid,
        ...(pageIndex && pageIndex > 0 ? { pageIndex } : {}),
        url: buildVideoDeepLink({
          site: "bilibili",
          bvid: target.bvid,
          ...(pageIndex && pageIndex > 1 ? { pageIndex } : {})
        }),
        raw,
        biliTarget: target
      };
    }
    if (target.kind === "ugc-av") {
      const pageIndex = raw.includes("p=") || raw.includes("?") ? extractPageIndex(raw) : target.pageIndex;
      return {
        kind: "bilibili",
        bvid: `av${target.aid}`,
        ...(pageIndex && pageIndex > 0 ? { pageIndex } : {}),
        url: buildUrlFromBiliTarget(target),
        raw,
        biliTarget: target
      };
    }
    if (target.targetType === "ep") {
      const storageId = encodeBiliEpisodeStorageKey(target.kind, target.id);
      if (storageId) {
        return {
          kind: "bilibili",
          bvid: storageId,
          url: buildUrlFromBiliTarget(target),
          raw,
          biliTarget: target
        };
      }
    }
    return {
      kind: "bilibili",
      bvid: `${target.kind}:ss${target.id}`,
      url: buildUrlFromBiliTarget(target),
      raw,
      biliTarget: target
    };
  }
  if (
    parsedBiliInput.code === "ambiguous-episode-id" ||
    parsedBiliInput.code === "medialist-requires-item"
  ) {
    return null;
  }

  const directBvid = parseBvid(raw) ?? parseBvid(extractBvid(raw));
  if (directBvid) {
    const pageIndex = raw.includes("p=") || raw.includes("?") ? extractPageIndex(raw) : undefined;
    const explicitPartAfterSpace = raw.match(/(?:\s+|#)(?:p|P)(\d{1,4})\b/);
    const parsedPage =
      explicitPartAfterSpace?.[1]
        ? Math.max(1, Number(explicitPartAfterSpace[1]))
        : pageIndex;
    return {
      kind: "bilibili",
      bvid: directBvid,
      ...(parsedPage && parsedPage > 0 ? { pageIndex: parsedPage } : {}),
      url: buildVideoDeepLink({
        site: "bilibili",
        bvid: directBvid,
        ...(parsedPage && parsedPage > 1 ? { pageIndex: parsedPage } : {})
      }),
      raw
    };
  }

  const embeddedBvid = raw.match(BILI_URL_BVID_RE)?.[0];
  if (embeddedBvid) {
    const bv = parseBvid(embeddedBvid);
    if (bv) {
      const pMatch = raw.match(/[?&]p=(\d{1,4})|\b[pP](\d{1,4})\b/);
      const pageIndex = pMatch ? Number(pMatch[1] || pMatch[2]) : undefined;
      return {
        kind: "bilibili",
        bvid: bv,
        ...(pageIndex && pageIndex > 0 ? { pageIndex } : {}),
        url: buildVideoDeepLink({
          site: "bilibili",
          bvid: bv,
          ...(pageIndex && pageIndex > 1 ? { pageIndex } : {})
        }),
        raw
      };
    }
  }

  const ytId = extractYoutubeIdFromAnyInput(raw);
  if (ytId) {
    return {
      kind: "youtube",
      videoId: ytId,
      storageBvid: encodeVideoStorageBvid("youtube", ytId),
      cid: YOUTUBE_UNIT_CID,
      url: `https://www.youtube.com/watch?v=${ytId}`,
      raw
    };
  }

  const currentSite = normalizeSiteId(
    current?.site ?? (current?.url ? detectSiteFromUrl(current.url) : undefined)
  );
  const currentBvid =
    currentSite === "bilibili"
      ? parseBvid(String(current?.bvid || "")) ?? parseBvid(extractBvid(String(current?.url || "")))
      : null;
  if (currentBvid) {
    const explicitMatch = raw.match(EXPLICIT_PART_RE);
    const numStr = explicitMatch?.[1] || explicitMatch?.[2] || explicitMatch?.[3] || "";
    const fallbackNumMatch = !numStr && /^\d{1,3}$/.test(raw) ? raw.match(PART_ONLY_RE) : null;
    const partNum = Number(numStr || fallbackNumMatch?.[1] || 0);
    if (Number.isInteger(partNum) && partNum >= 1 && partNum <= 999) {
      return {
        kind: "current-bili-part",
        bvid: currentBvid,
        pageIndex: partNum,
        url: buildVideoDeepLink({ site: "bilibili", bvid: currentBvid, pageIndex: partNum }),
        raw
      };
    }
  }

  return null;
}

export function normalizeCrossVideoCacheKey(site: SiteId, bvid: string, cid?: string): string {
  if (site === "youtube") {
    const ytId = extractYoutubeIdFromAnyInput(bvid);
    const storageBvid = ytId ? encodeVideoStorageBvid("youtube", ytId) : bvid;
    return `${storageBvid}:${YOUTUBE_UNIT_CID}`;
  }
  const cleanBvid = parseBiliStorageId(bvid) ?? bvid;
  const cleanCid = String(cid || "").trim();
  return cleanCid ? `${cleanBvid}:${cleanCid}` : cleanBvid;
}
