import type { SiteId } from "./site.js";
import { isRecord } from "./record.js";
import type { LocalSubtitleOrigin } from "../subtitle/source-key.js";
export type { Milliseconds, Seconds } from "./brand.js";

export type SubtitleFetchState = "idle" | "loading" | "ready" | "error" | "empty";

export interface SitePageMetadata {
  title: string;
  author: string;
  uploadDate: string;
  description: string;
}

export type NoSubtitleReason =
  | null
  | "upower-exclusive"
  | "bili-login-required"
  | "bili-vip-required"
  | "bili-preview-only"
  | "bili-region-limited"
  | "youtube-no-subtitles"
  | "youtube-captions-unavailable"
  | "no-asr-config"
  | "asr-disabled"
  | "asr-siliconflow-paid-blocked"
  | "asr-offline-model-required"
  | "asr-auth"
  | "asr-quota"
  | "asr-ratelimit"
  | "asr-network"
  | "asr-media"
  | "asr-server"
  | "asr-unknown"
  | "asr-empty";

export type SubtitleTrackOrigin = "bilibili" | "youtube" | "asr" | LocalSubtitleOrigin;

export interface SubtitleTrack {
  id: string;
  lan: string;
  lanDoc?: string;
  subtitleUrl: string;
  source?: string;
  origin?: SubtitleTrackOrigin;
  kind?: string;
  site?: SiteId;
  isTranslatable?: boolean;
}

export type SubtitleOption = SubtitleTrack;

export interface SubtitleWord {
  word?: string;
  text?: string;
  start?: number;
  end?: number;
  startMs?: number;
  endMs?: number;
}

export interface SubtitleBodyItem {
  from: number;
  to: number;
  content: string;
  words?: SubtitleWord[];
  ocrUncertain?: boolean;
  speechReview?: SpeechReview;
  asrSpacing?: { original?: string };
}

export function readAsrSpacing(value: unknown): SubtitleBodyItem["asrSpacing"] {
  if (!isRecord(value)) return;
  if (value.original === undefined) return {};
  if (typeof value.original !== "string" || !value.original.trim()) return;
  return { original: value.original };
}

export interface SpeechReview {
  speech: string;
  picture?: string;
  confirmed?: boolean;
}

export function readSpeechReview(value: unknown): SpeechReview | undefined {
  if (!isRecord(value)) return;
  const { speech, picture, confirmed } = value;
  if (typeof speech !== "string" || !speech.trim()) return;
  if (picture !== undefined && (typeof picture !== "string" || !picture.trim())) return;
  return { speech, ...(picture ? { picture } : {}), ...(confirmed === true ? { confirmed } : {}) };
}

export type ChapterSource = "native" | "description";

export function normalizeChapterSource(source: unknown): ChapterSource {
  return source === "description" ? "description" : "native";
}

export interface ChapterItem {
  title: string;
  from: number;
  to?: number;
  source?: ChapterSource | (string & {});
}

export interface Chapter extends ChapterItem {
  to: number;
  source: ChapterSource | (string & {});
}

export interface HotCommentSubReply {
  publishedAt?: number;
  uname: string;
  message: string;
  isAuthor?: boolean;
}

export interface HotCommentImage {
  id: string;
  url: string;
  width?: number;
  height?: number;
}

export interface HotComment {
  source?: "hot" | "latest";
  publishedAt?: number;
  uname: string;
  like: number;
  message: string;
  images?: HotCommentImage[];
  subMessages?: string[];
  subReplies?: HotCommentSubReply[];
  pinned?: boolean;
  highSignal?: boolean;
  isAuthor?: boolean;
}

export type HotCommentsStatus = "present" | "empty" | "fetch_failed";

export interface HotCommentsResult {
  comments: HotComment[];
  status: HotCommentsStatus;
  error?: string;
  disabled?: boolean;
}

export interface DanmakuExcerpt {
  timeSec: number;
  content: string;
}

export interface DanmakuHotspot {
  startSec: number;
  endSec: number;
  count: number;
  repetitive: boolean;
  examples: DanmakuExcerpt[];
}

export interface DanmakuDigestItem extends DanmakuExcerpt {
  variants?: DanmakuExcerpt[];
  count: number;
  likes?: number;
  weight?: number;
  isUp?: boolean;
}

export interface DanmakuDigest {
  upItems: DanmakuDigestItem[];
  featuredItems: DanmakuDigestItem[];
  hotspots?: DanmakuHotspot[];
  sampledSegments: number;
  totalSegments: number;
  totalRawCount: number;
}

export type DanmakuStatus = "present" | "empty" | "fetch_failed";

export interface DanmakuResult {
  digest: DanmakuDigest | null;
  status: DanmakuStatus;
  error?: string;
}

export function hasDanmakuContent(digest: DanmakuDigest | null | undefined): boolean {
  return Boolean(digest && (digest.upItems.length || digest.featuredItems.length || digest.hotspots?.length));
}

export function normalizeDanmakuOutcome(input: DanmakuDigest | DanmakuResult | null): DanmakuResult {
  if (!input) return { digest: null, status: "empty" };
  if ("digest" in input && (input.status === "fetch_failed" || input.error?.trim())) {
    const error = input.error?.trim();
    return { digest: null, status: "fetch_failed", ...(error ? { error } : {}) };
  }
  const digest = "digest" in input ? input.digest : input;
  return hasDanmakuContent(digest) ? { digest, status: "present" } : { digest: null, status: "empty" };
}

export function normalizeHotCommentsStatus(
  status: unknown,
  comments: readonly unknown[] = [],
  error?: unknown
): HotCommentsStatus {
  if (status === "fetch_failed") {
    return "fetch_failed";
  }
  if (typeof error === "string" && error.trim()) {
    return "fetch_failed";
  }
  if (status === "present" || status === "empty") {
    return comments.length > 0 ? "present" : "empty";
  }
  return comments.length > 0 ? "present" : "empty";
}

export type VideoTagsStatus = "present" | "empty" | "fetch_failed" | "unsupported";

export const MAX_VIDEO_TAGS = 15;

export function normalizeVideoTags(raw: unknown, maxTags = MAX_VIDEO_TAGS): string[] {
  if (!Array.isArray(raw) || maxTags <= 0) {
    return [];
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const rawName =
      typeof item === "string"
        ? item
        : item && typeof item === "object" && "tag_name" in item
          ? item.tag_name
          : "";
    if (typeof rawName !== "string") {
      continue;
    }
    const cleaned = rawName.replace(/\s+/g, " ").trim();
    if (!cleaned) {
      continue;
    }
    const dedupeKey = cleaned.toLowerCase();
    if (seen.has(dedupeKey)) {
      continue;
    }
    seen.add(dedupeKey);
    result.push(cleaned);
    if (result.length >= maxTags) {
      break;
    }
  }
  return result;
}

export function normalizeVideoTagsStatus(
  status: unknown,
  site: SiteId = "bilibili",
  tags: readonly string[] = []
): VideoTagsStatus {
  if (site === "youtube") {
    return "unsupported";
  }
  if (status === "fetch_failed") {
    return "fetch_failed";
  }
  if (status === "present" || status === "empty") {
    return tags.length > 0 ? "present" : "empty";
  }
  return tags.length > 0 ? "present" : "empty";
}

export type {
  EvidenceCommentsStatus,
  EvidenceProvenance,
  EvidenceSubtitleSource,
  StaticEvidenceProvenance
} from "./provenance.js";
