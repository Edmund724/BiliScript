import {
  state,
  clipState,
  type ChapterItem,
  type SecondarySubtitleState,
  type State,
  type SubtitleBodyItem
} from "../core/state.js";
import { getActiveAsrPreviewSession, getRenderableSubtitleItems } from "../core/reader-transcribing.js";
import type { Settings } from "../core/defaults.js";
import { getAsrFailureNotice } from "../core/asr-failure-notice.js";
import { detectActiveSite, getSiteCapabilities, type SiteId } from "../shared/site.js";
import { readSitePageMetadata } from "./site-page-metadata.js";
import { normalizeChapters } from "./chapters.js";
import { createSecondaryLineResolver } from "./alignment.js";
import {
  buildMarkdown,
  buildSrt,
  buildTxt
} from "../notes/render.js";

export interface ReadingSubtitleItem {
  index: number;
  from: number;
  to: number;
  content: string;
}

interface SubtitleBodyItemLike {
  from?: unknown;
  to?: unknown;
  content?: unknown;
}

interface ChapterItemLike {
  from?: unknown;
  to?: unknown;
  title?: string;
}

function resolveCurrentMetadataSite(): SiteId {
  return state.clip.site === "youtube" || detectActiveSite() === "youtube"
    ? "youtube"
    : "bilibili";
}

export function readVideoTitle(): string {
  return readSitePageMetadata(resolveCurrentMetadataSite(), document).title;
}

export function readVideoAuthor(): string {
  return readSitePageMetadata(resolveCurrentMetadataSite(), document).author;
}

export function readUploadDate(): string {
  return readSitePageMetadata(resolveCurrentMetadataSite(), document).uploadDate;
}

export function readVideoDescription(): string {
  return readSitePageMetadata(resolveCurrentMetadataSite(), document).description;
}

const readingSubtitleItemsCache = new WeakMap<object, ReadingSubtitleItem[]>();

export { getActiveAsrPreviewSession, getRenderableSubtitleItems };

export function getReadingSubtitleItems(
  body: readonly SubtitleBodyItemLike[] = state.clip.subtitleBody
): ReadingSubtitleItem[] {
  if (Array.isArray(body)) {
    const cached = readingSubtitleItemsCache.get(body);
    if (cached) {
      return cached;
    }
    const items = buildReadingSubtitleItems(body);
    readingSubtitleItemsCache.set(body, items);
    return items;
  }
  return buildReadingSubtitleItems([]);
}

export function getRenderableReadingSubtitleItems(s: State = state): ReadingSubtitleItem[] {
  return getReadingSubtitleItems(getRenderableSubtitleItems(s));
}

function buildReadingSubtitleItems(body: readonly SubtitleBodyItemLike[]): ReadingSubtitleItem[] {
  return body
    .map((item, index) => ({
      index,
      from: Number(item?.from || 0) || 0,
      to: Number(item?.to || 0) || 0,
      content: String(item?.content || "").trim()
    }))
    .filter((item) => item.content);
}

export function getReadingSubtitlePlaceholderText(): string {
  if (state.clip.subtitleFetchState === "loading") {
    return "正在加载字幕...";
  }
  if (state.clip.subtitleFetchState === "error") {
    return "字幕加载失败，请刷新重试。";
  }
  if (state.clip.subtitleFetchState === "empty" && clipState.noSubtitleReason) {
    const notice = getAsrFailureNotice(clipState.noSubtitleReason);
    const text = [notice.cause, notice.remedyText].filter(Boolean).join(" ");
    if (text) {
      return text;
    }
  }
  return "当前视频无字幕。";
}

const ACTIVE_SUBTITLE_BACKWARD_SCAN_LIMIT = 8;

function subtitleActiveRange(item: SubtitleBodyItemLike): { from: number; to: number } {
  const from = Number(item?.from || 0) || 0;
  const rawTo = Number(item?.to || 0) || 0;
  return { from, to: rawTo > from ? rawTo : from + 2 };
}

export function findActiveSubtitleIndexInItems(
  items: readonly SubtitleBodyItemLike[],
  currentTime: number
): number {
  if (!Array.isArray(items) || items.length === 0 || !Number.isFinite(currentTime)) {
    return -1;
  }
  let lo = 0;
  let hi = items.length - 1;
  let candidate = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((Number(items[mid]?.from || 0) || 0) <= currentTime) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (candidate < 0) {
    return -1;
  }
  for (let i = candidate, scanned = 0; i >= 0 && scanned <= ACTIVE_SUBTITLE_BACKWARD_SCAN_LIMIT; i -= 1, scanned += 1) {
    const { from, to } = subtitleActiveRange(items[i]);
    if (currentTime >= from && currentTime < to) {
      return i;
    }
  }
  return -1;
}

export function findActiveSubtitleIndex(currentTime: number): number {
  const items = Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
  return findActiveSubtitleIndexInItems(items, currentTime);
}

export function findActiveChapterIndex(currentTime: number): number {
  const chapters = normalizeChapters(state.clip.chapters || []);
  for (let index = 0; index < chapters.length; index += 1) {
    const item = chapters[index];
    const from = Number(item?.from || 0) || 0;
    const next = chapters[index + 1];
    const explicitTo = Number(item?.to || 0) || 0;
    const fallbackTo = next && Number(next.from) > from ? Number(next.from) : explicitTo;
    const to = fallbackTo > from ? fallbackTo : Number.POSITIVE_INFINITY;
    if (currentTime >= from && currentTime < to) {
      return index;
    }
  }
  return -1;
}

export function invalidateDerived(): void {
  derivedContentCache = null;
  clipState.setMarkdown("");
  clipState.setSrt("");
  clipState.setTxt("");
}

export function resolveTimelineExportSubtitleBody(
  clip: Pick<
    State["clip"],
    "subtitleTrackIsManual" | "rawSubtitleBody" | "subtitleBody"
  > = state.clip
): SubtitleBodyItem[] {
  const readingBody = Array.isArray(clip.subtitleBody) ? clip.subtitleBody : [];
  const rawBody =
    Array.isArray(clip.rawSubtitleBody) && clip.rawSubtitleBody.length > 0
      ? clip.rawSubtitleBody
      : readingBody;
  return clip.subtitleTrackIsManual ? rawBody : readingBody;
}

export function rebuildDerivedContent(): void {
  const body = Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
  if (!body.length) {
    invalidateDerived();
    return;
  }
  const secondaryFor = createSecondaryLineResolver();
  const timelineBody = resolveTimelineExportSubtitleBody(state.clip);
  clipState.setMarkdown(buildMarkdown(state.clip, body, state.settings, secondaryFor));
  clipState.setSrt(buildSrt(timelineBody, secondaryFor, state.settings));
  clipState.setTxt(buildTxt(body, state.settings, secondaryFor));
}

const DERIVED_SCALAR_FIELDS = ["description", "videoDuration"] as const;

interface DerivedContentCacheEntry {
  rawBody: readonly SubtitleBodyItem[];
  body: readonly SubtitleBodyItem[];
  secondaryBody: readonly SubtitleBodyItem[];
  secondaryState: SecondarySubtitleState;
  settings: Readonly<Settings>;
  chapters: readonly ChapterItem[];
  description: string;
  videoDuration: number;
}

let derivedContentCache: DerivedContentCacheEntry | null = null;

function captureDerivedContentInputs(source: Readonly<State> = state): DerivedContentCacheEntry {
  const { clip, settings } = source;
  return {
    rawBody: clip.rawSubtitleBody,
    body: clip.subtitleBody,
    secondaryBody: clip.secondarySubtitle.body,
    secondaryState: clip.secondarySubtitle.state,
    settings,
    chapters: clip.chapters,
    description: clip.description,
    videoDuration: clip.videoDuration
  };
}

function isDerivedContentCacheValid(source: Readonly<State> = state): boolean {
  const cached = derivedContentCache;
  if (!cached) {
    return false;
  }
  const { clip, settings } = source;
  if (Array.isArray(clip.subtitleBody) && clip.subtitleBody.length > 0 && (!clip.markdown || !clip.srt || !clip.txt)) {
    return false;
  }
  if (
    cached.rawBody !== clip.rawSubtitleBody ||
    cached.body !== clip.subtitleBody ||
    cached.secondaryBody !== clip.secondarySubtitle.body ||
    cached.secondaryState !== clip.secondarySubtitle.state ||
    cached.settings !== settings ||
    cached.chapters !== clip.chapters
  ) {
    return false;
  }
  return DERIVED_SCALAR_FIELDS.every((key) => cached[key] === clip[key]);
}

export function ensureDerivedContent(): void {
  if (isDerivedContentCacheValid()) {
    return;
  }
  rebuildDerivedContent();
  derivedContentCache = captureDerivedContentInputs();
}

export async function refreshHotComments({ refreshComments = false } = {}): Promise<void> {
  const supportsHotComments = getSiteCapabilities(state.clip.site).supportsHotComments;
  const { fetchSiteHotCommentsWithLedger } = await import("./fetcher.js");
  await fetchSiteHotCommentsWithLedger(
    {
      site: state.clip.site,
      videoId: state.clip.bvid,
      refresh: refreshComments,
      notifyPresenter: true,
      includeComments: supportsHotComments,
      ...(supportsHotComments ? { includeHighLikedReplies: true } : {})
    },
    { clipState }
  );
}

export async function refreshDerivedContent({ refreshComments = false } = {}): Promise<void> {
  await refreshHotComments({ refreshComments });
  ensureDerivedContent();
}
