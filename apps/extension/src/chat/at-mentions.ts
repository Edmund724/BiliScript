import type { AgentBridgeTabSnapshot } from "../agent-bridge/protocol.js";
import { buildVideoDeepLink, extractYoutubeIdFromAnyInput } from "@biliscript/core/ai/cross-video-types";
import { extractVideoId } from "../bilibili/video-id-shared.js";
import { formatClock } from "@biliscript/core/shared/clock-text";
import {
  decodeVideoStorageBvid,
  formatBiliStorageDisplayId,
  isEncodedYoutubeStorageBvid,
  normalizeSiteId,
  YOUTUBE_UNIT_CID,
  type SiteId
} from "@biliscript/reader/shared/site";
import {
  hasSubtitleTrackTier,
  type ConversationMetaRecord,
  type NoteHighlightBucketRecord,
  type SubtitlePageHeaderRecord
} from "../subtitle/idb-leaf.js";
import { detectLeadingSlashQuery } from "./slash-skills.js";

export type AtMentionCategory = "cached-video" | "highlights" | "open-tab" | "bili-part" | "collection-video";

export interface AtMentionItem {
  id: string;
  category: AtMentionCategory;
  categoryLabel: string;
  label: string;
  subtitle?: string;
  target: string;
  site?: SiteId;
  url?: string;
  summary?: string;
  searchText: string;
}

export interface ActiveAtMentionQuery {
  query: string;
  triggerStart: number;
  triggerEnd: number;
}

export interface BiliVideoPartItem {
  cid: string;
  page: number;
  part: string;
  duration?: number;
}

export interface CollectAtMentionCandidatesDeps {
  currentSite?: SiteId;
  currentBvid?: string;
  currentCid?: string;
  currentPageIndex?: number;
  currentTitle?: string;
  subtitleSegmentationStrategy?: string;
  listPageHeaders?: () => Promise<SubtitlePageHeaderRecord[]>;
  listConversationMetas?: () => Promise<ConversationMetaRecord[]>;
  listNoteHighlights?: () => Promise<NoteHighlightBucketRecord[]>;
  listOpenTabs?: () => Promise<AgentBridgeTabSnapshot[]>;
  listCurrentBiliParts?: () => Promise<BiliVideoPartItem[]>;
}

export const MAX_ATTACHED_AT_MENTIONS = 6;

const CATEGORY_ORDER: Record<AtMentionCategory, number> = {
  "open-tab": 0,
  "bili-part": 1,
  highlights: 2,
  "cached-video": 3,
  "collection-video": 4
};

const CATEGORY_LABELS: Record<AtMentionCategory, string> = {
  "cached-video": "历史视频",
  highlights: "高亮批注",
  "open-tab": "已开标签页",
  "bili-part": "同稿件分P",
  "collection-video": "片单"
};

const VALID_TRIGGER_PREFIX_RE = /[\s,，。、!！?？;；:：(\[【（'"“‘\-]/;

export function getAtMentionCategoryLabel(category: AtMentionCategory): string {
  return CATEGORY_LABELS[category];
}

export function detectActiveAtMentionQuery(
  inputValue: string,
  selectionStart: number = inputValue.length
): ActiveAtMentionQuery | null {
  if (!inputValue) {
    return null;
  }
  const caret = Math.max(0, Math.min(selectionStart, inputValue.length));
  if (caret < 1) {
    return null;
  }
  if (detectLeadingSlashQuery(inputValue, caret)) {
    return null;
  }

  let atIdx = -1;
  for (let i = caret - 1; i >= 0; i -= 1) {
    const ch = inputValue[i] ?? "";
    if (ch === "@") {
      atIdx = i;
      break;
    }
    if (/\s/.test(ch)) {
      return null;
    }
  }
  if (atIdx < 0) {
    return null;
  }
  if (atIdx > 0) {
    const prev = inputValue[atIdx - 1] ?? "";
    if (!VALID_TRIGGER_PREFIX_RE.test(prev)) {
      return null;
    }
  }

  let triggerEnd = caret;
  while (triggerEnd < inputValue.length) {
    const ch = inputValue[triggerEnd] ?? "";
    if (/\s/.test(ch) || ch === "@") {
      break;
    }
    triggerEnd += 1;
  }

  return {
    query: inputValue.slice(atIdx + 1, triggerEnd),
    triggerStart: atIdx,
    triggerEnd
  };
}

export function stripAtMentionToken(
  inputValue: string,
  triggerStart: number,
  triggerEnd: number
): { value: string; caret: number } {
  const safeStart = Math.max(0, Math.min(triggerStart, inputValue.length));
  const safeEnd = Math.max(safeStart, Math.min(triggerEnd, inputValue.length));
  const before = inputValue.slice(0, safeStart);
  const after = inputValue.slice(safeEnd).replace(/^[ \t]+/, "");
  if (before && after && !/\s$/.test(before)) {
    return { value: `${before} ${after}`, caret: before.length + 1 };
  }
  const nextValue = `${before}${after}`;
  return { value: nextValue, caret: before.length };
}

function scoreSubsequence(needle: string, haystack: string): number {
  let ni = 0;
  let consecutive = 0;
  let bestRun = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi += 1) {
    if (haystack[hi] === needle[ni]) {
      ni += 1;
      consecutive += 1;
      if (consecutive > bestRun) bestRun = consecutive;
    } else {
      consecutive = 0;
    }
  }
  if (ni < needle.length) {
    return 0;
  }
  return 10 + bestRun * 2;
}

function scoreMentionMatch(item: AtMentionItem, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) {
    return 100 - CATEGORY_ORDER[item.category] * 5;
  }
  const labelLower = item.label.toLowerCase();
  const targetLower = item.target.toLowerCase();
  const catLower = item.categoryLabel.toLowerCase();
  const hay = item.searchText.toLowerCase();

  if (labelLower.startsWith(q) || targetLower.startsWith(q)) {
    return 200;
  }
  if (labelLower.includes(q)) {
    return 150;
  }
  if (catLower.includes(q) || targetLower.includes(q)) {
    return 130;
  }
  if (hay.includes(q)) {
    return 110;
  }
  const parts = q.split(/\s+/).filter(Boolean);
  if (parts.length > 1 && parts.every((p) => hay.includes(p))) {
    return 95;
  }
  return scoreSubsequence(q.replace(/\s+/g, ""), hay);
}

export function filterAtMentionItems(
  items: readonly AtMentionItem[],
  query: string,
  attachedIds?: ReadonlySet<string>
): AtMentionItem[] {
  const available = attachedIds?.size ? items.filter((item) => !attachedIds.has(item.id)) : items.slice();
  const cleanQuery = String(query ?? "").trim();
  if (!cleanQuery) {
    return available.sort((a, b) => CATEGORY_ORDER[a.category] - CATEGORY_ORDER[b.category]);
  }
  const scored: Array<{ item: AtMentionItem; score: number }> = [];
  for (const item of available) {
    const score = scoreMentionMatch(item, cleanQuery);
    if (score > 0) {
      scored.push({ item, score });
    }
  }
  scored.sort(
    (a, b) =>
      b.score - a.score ||
      CATEGORY_ORDER[a.item.category] - CATEGORY_ORDER[b.item.category]
  );
  return scored.map((entry) => entry.item);
}

function resolveSiteDisplay(site: SiteId): string {
  return site === "youtube" ? "YouTube" : "B站";
}

function formatMentionDisplayId(site: SiteId, rawId: string, ytId = ""): string {
  if (site === "youtube") {
    return ytId || rawId;
  }
  return formatBiliStorageDisplayId(rawId);
}

function isSameVideoIdentity(
  candidate: { site: SiteId; bvid: string; cid?: string },
  current: { site?: SiteId; bvid?: string; cid?: string }
): boolean {
  if (!current.bvid) return false;
  if (candidate.site === "youtube" && current.site === "youtube") {
    return (
      extractYoutubeIdFromAnyInput(candidate.bvid) === extractYoutubeIdFromAnyInput(current.bvid) &&
      Boolean(extractYoutubeIdFromAnyInput(candidate.bvid))
    );
  }
  if (candidate.site !== "bilibili" || current.site !== "bilibili") return false;
  if (candidate.bvid !== current.bvid) return false;
  if (candidate.cid && current.cid) {
    return candidate.cid === current.cid;
  }
  return true;
}

function asRefObj(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export async function collectAtMentionCandidates(
  deps: CollectAtMentionCandidatesDeps
): Promise<AtMentionItem[]> {
  const [pages, conversations, highlights, openTabs, biliParts] = await Promise.all([
    deps.listPageHeaders?.().catch(() => []) ?? [],
    deps.listConversationMetas ? deps.listConversationMetas().catch(() => [] as ConversationMetaRecord[]) : Promise.resolve([]),
    deps.listNoteHighlights ? deps.listNoteHighlights().catch(() => [] as NoteHighlightBucketRecord[]) : Promise.resolve([]),
    deps.listOpenTabs ? deps.listOpenTabs().catch(() => [] as AgentBridgeTabSnapshot[]) : Promise.resolve([]),
    deps.listCurrentBiliParts ? deps.listCurrentBiliParts().catch(() => [] as BiliVideoPartItem[]) : Promise.resolve([])
  ]);

  const titleByKey = new Map<string, { title: string; url: string; site: SiteId; pageIndex?: number }>();
  for (const conv of conversations) {
    const ref = asRefObj(conv.contextRef);
    const url = String(conv.contextUrl || (typeof ref?.url === "string" ? ref.url : "") || "").trim();
    const rawBvid = String(
      conv.bvid || (typeof ref?.bvid === "string" ? ref.bvid : "") || (url ? extractVideoId(url) : "")
    ).trim();
    if (!rawBvid) continue;
    const rawCid = String(conv.cid || (typeof ref?.cid === "string" ? ref.cid : "") || "").trim();
    const site: SiteId =
      conv.site === "youtube" || isEncodedYoutubeStorageBvid(rawBvid) || rawCid === YOUTUBE_UNIT_CID
        ? "youtube"
        : "bilibili";
    const title = String(conv.contextTitle || (typeof ref?.title === "string" ? ref.title : "") || conv.title || "").trim();
    const pageIndex =
      typeof ref?.pageIndex === "number" && ref.pageIndex > 0
        ? ref.pageIndex
        : undefined;
    if (title) {
      if (rawCid) titleByKey.set(`${rawBvid}:${rawCid}`, { title, url, site, ...(pageIndex ? { pageIndex } : {}) });
      if (!titleByKey.has(rawBvid)) {
        titleByKey.set(rawBvid, { title, url, site, ...(pageIndex ? { pageIndex } : {}) });
      }
      if (site === "youtube") {
        const ytId = extractYoutubeIdFromAnyInput(rawBvid);
        if (ytId && !titleByKey.has(ytId)) {
          titleByKey.set(ytId, { title, url, site });
        }
      }
    }
  }

  const out: AtMentionItem[] = [];
  const currentIdentity = {
    ...(deps.currentSite ? { site: deps.currentSite } : {}),
    ...(deps.currentBvid ? { bvid: deps.currentBvid } : {}),
    ...(deps.currentCid ? { cid: deps.currentCid } : {})
  };

  for (const tab of openTabs) {
    if (!tab.tabId || !tab.bvid) continue;
    const site: SiteId = tab.site === "youtube" || isEncodedYoutubeStorageBvid(tab.bvid) ? "youtube" : "bilibili";
    if (isSameVideoIdentity({ site, bvid: tab.bvid, cid: tab.cid }, currentIdentity)) {
      continue;
    }
    const ytId = site === "youtube" ? extractYoutubeIdFromAnyInput(tab.bvid) : "";
    const displayId = formatMentionDisplayId(site, tab.bvid, ytId);
    const label = String(tab.title || displayId).trim();
    const url = buildVideoDeepLink({ site, bvid: tab.bvid, ...(ytId ? { videoId: ytId } : {}) });
    const subtitle = `${resolveSiteDisplay(site)} · 已打开${tab.subtitlesReady ? " · 字幕就绪" : ""}`;
    out.push({
      id: `tab:${tab.tabId}`,
      category: "open-tab",
      categoryLabel: CATEGORY_LABELS["open-tab"],
      label,
      subtitle,
      target: `tab:${tab.tabId}`,
      site,
      ...(url ? { url } : {}),
      summary: `已打开的${resolveSiteDisplay(site)}视频标签页「${label}」（标识 ${displayId}）`,
      searchText: `${label} ${subtitle} ${displayId} ${ytId} tab:${tab.tabId} 标签页`
    });
  }

  if (deps.currentSite === "bilibili" && deps.currentBvid && biliParts.length > 1) {
    for (const part of biliParts) {
      if (deps.currentPageIndex && part.page === deps.currentPageIndex) {
        continue;
      }
      if (deps.currentCid && part.cid === deps.currentCid) {
        continue;
      }
      const partName = String(part.part || `第 ${part.page} P`).trim();
      const label = `P${part.page} ${partName}`;
      const durationText = part.duration && part.duration > 0 ? ` · ${formatClock(part.duration, { hours: "auto" })}` : "";
      const url = buildVideoDeepLink({ site: "bilibili", bvid: deps.currentBvid, pageIndex: part.page });
      out.push({
        id: `part:${deps.currentBvid}:p${part.page}`,
        category: "bili-part",
        categoryLabel: CATEGORY_LABELS["bili-part"],
        label,
        subtitle: `同稿件分P${durationText}`,
        target: `${deps.currentBvid}?p=${part.page}`,
        site: "bilibili",
        ...(url ? { url } : {}),
        summary: `当前 B 站稿件 ${deps.currentBvid} 的第 ${part.page} P「${partName}」`,
        searchText: `${label} p${part.page} 第${part.page}p 分p ${partName} ${deps.currentBvid}`
      });
    }
  }

  const nonEmptyHighlightBuckets = highlights
    .filter((bucket) => Array.isArray(bucket.items) && bucket.items.length > 0)
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  const totalHighlights = nonEmptyHighlightBuckets.reduce((sum, b) => sum + b.items.length, 0);
  if (totalHighlights > 0) {
    const sampleSnippets = nonEmptyHighlightBuckets
      .flatMap((bucket) => {
        const bucketSite: SiteId =
          bucket.site === "youtube" || isEncodedYoutubeStorageBvid(bucket.videoKey) ? "youtube" : "bilibili";
        const bucketYtId =
          bucketSite === "youtube" ? extractYoutubeIdFromAnyInput(bucket.videoKey || bucket.bvid) : "";
        const meta = titleByKey.get(bucket.videoKey) ?? titleByKey.get(bucket.bvid);
        const vTitle =
          meta?.title || formatMentionDisplayId(bucketSite, bucket.bvid || bucket.videoKey, bucketYtId);
        return bucket.items.slice(-2).map((item) => {
          const clock = typeof item.from === "number" ? `[${formatClock(item.from, { hours: "auto" })}] ` : "";
          return `《${vTitle}》${clock}${item.text.slice(0, 80)}`;
        });
      })
      .slice(0, 6);
    out.push({
      id: "highlights:all",
      category: "highlights",
      categoryLabel: CATEGORY_LABELS.highlights,
      label: `全量高亮批注（${totalHighlights} 条）`,
      subtitle: `覆盖 ${nonEmptyHighlightBuckets.length} 个视频`,
      target: "highlights:all",
      summary: `用户跨视频全量高亮批注（共 ${totalHighlights} 条，覆盖 ${nonEmptyHighlightBuckets.length} 个视频）。近期摘录：${sampleSnippets.join("；")}`,
      searchText: `全量高亮批注 全部批注 高亮 划线 笔记 highlights ${sampleSnippets.join(" ")}`
    });

    for (const bucket of nonEmptyHighlightBuckets.slice(0, 12)) {
      const site: SiteId =
        bucket.site === "youtube" || isEncodedYoutubeStorageBvid(bucket.videoKey) ? "youtube" : "bilibili";
      const ytId = site === "youtube" ? extractYoutubeIdFromAnyInput(bucket.videoKey || bucket.bvid) : "";
      const meta = titleByKey.get(bucket.videoKey) ?? titleByKey.get(bucket.bvid) ?? (ytId ? titleByKey.get(ytId) : undefined);
      const displayId = formatMentionDisplayId(site, bucket.bvid || bucket.videoKey, ytId);
      const videoTitle = meta?.title || displayId;
      const snippets = bucket.items
        .slice(-3)
        .map((item) => {
          const clock = typeof item.from === "number" ? `[${formatClock(item.from, { hours: "auto" })}] ` : "";
          return `${clock}${item.text.slice(0, 80)}`;
        })
        .join("；");
      const url =
        meta?.url ||
        buildVideoDeepLink({ site, bvid: bucket.bvid || bucket.videoKey, ...(ytId ? { videoId: ytId } : {}) });
      out.push({
        id: `highlights:${bucket.videoKey}`,
        category: "highlights",
        categoryLabel: CATEGORY_LABELS.highlights,
        label: `批注：${videoTitle}`,
        subtitle: `${bucket.items.length} 条高亮 · ${snippets.slice(0, 48)}`,
        target: ytId || bucket.bvid || bucket.videoKey,
        site,
        ...(url ? { url } : {}),
        summary: `视频「${videoTitle}」的 ${bucket.items.length} 条用户高亮批注：${snippets}`,
        searchText: `批注 高亮 ${videoTitle} ${displayId} ${ytId} ${snippets}`
      });
    }
  }

  const strategyOff = String(deps.subtitleSegmentationStrategy ?? "").trim().toLowerCase() === "off";
  const seenCached = new Set<string>();
  const sortedPages = pages.slice().sort((a, b) => Number(b.lastUsed || b.updatedAt || 0) - Number(a.lastUsed || a.updatedAt || 0));
  for (const page of sortedPages) {
    const hasTracks =
      hasSubtitleTrackTier(page, "raw") ||
      (!strategyOff && hasSubtitleTrackTier(page, "segmented"));
    if (!hasTracks) continue;
    const site: SiteId = isEncodedYoutubeStorageBvid(page.bvid) || page.cid === YOUTUBE_UNIT_CID ? "youtube" : "bilibili";
    if (isSameVideoIdentity({ site, bvid: page.bvid, cid: page.cid }, currentIdentity)) {
      continue;
    }
    const dedupeKey = `${page.bvid}:${page.cid}`;
    if (seenCached.has(dedupeKey)) continue;
    seenCached.add(dedupeKey);
    const ytId = site === "youtube"
      ? (isEncodedYoutubeStorageBvid(page.bvid) ? decodeVideoStorageBvid(page.bvid) : extractYoutubeIdFromAnyInput(page.bvid))
      : "";
    const meta =
      titleByKey.get(`${page.bvid}:${page.cid}`) ??
      titleByKey.get(page.bvid) ??
      (ytId ? titleByKey.get(ytId) : undefined);
    const displayId = formatMentionDisplayId(site, page.bvid, ytId);
    const label = meta?.title || displayId;
    const url =
      meta?.url ||
      buildVideoDeepLink({
        site,
        bvid: page.bvid,
        ...(ytId ? { videoId: ytId } : {}),
        ...(meta?.pageIndex ? { pageIndex: meta.pageIndex } : {})
      });
    const target = site === "youtube" ? (ytId || page.bvid) : (page.cid ? `${page.bvid}:${page.cid}` : page.bvid);
    const displayTarget = site === "youtube" ? displayId : (page.cid ? `${displayId}:${page.cid}` : displayId);
    const subtitle = `${resolveSiteDisplay(site)} · ${displayId}${meta?.pageIndex && meta.pageIndex > 1 ? ` · P${meta.pageIndex}` : ""}`;
    out.push({
      id: `cached:${dedupeKey}`,
      category: "cached-video",
      categoryLabel: CATEGORY_LABELS["cached-video"],
      label,
      subtitle,
      target,
      site,
      ...(url ? { url } : {}),
      summary: `本地已缓存的${resolveSiteDisplay(site)}历史视频「${label}」（标识 ${displayTarget}）`,
      searchText: `${label} ${subtitle} ${displayId} ${ytId} 历史 缓存`
    });
    if (seenCached.size >= 30) break;
  }

  for (const conv of conversations) {
    const ref = asRefObj(conv.contextRef);
    const rawConvUrl = String(conv.contextUrl || (typeof ref?.url === "string" ? ref.url : "") || "").trim();
    const rawBvid = String(
      conv.bvid || (typeof ref?.bvid === "string" ? ref.bvid : "") || (rawConvUrl ? extractVideoId(rawConvUrl) : "")
    ).trim();
    const rawCid = String(conv.cid || (typeof ref?.cid === "string" ? ref.cid : "") || "").trim();
    if (!rawBvid) continue;
    const site: SiteId =
      normalizeSiteId(conv.site ?? (isEncodedYoutubeStorageBvid(rawBvid) ? "youtube" : "bilibili"));
    if (isSameVideoIdentity({ site, bvid: rawBvid, cid: rawCid }, currentIdentity)) {
      continue;
    }
    const dedupeKey = `${rawBvid}:${rawCid || (site === "youtube" ? YOUTUBE_UNIT_CID : "")}`;
    if (seenCached.has(dedupeKey)) continue;
    seenCached.add(dedupeKey);
    const ytId = site === "youtube" ? extractYoutubeIdFromAnyInput(rawBvid) : "";
    const displayId = formatMentionDisplayId(site, rawBvid, ytId);
    const label = String(conv.contextTitle || (typeof ref?.title === "string" ? ref.title : "") || conv.title || displayId).trim();
    const url =
      rawConvUrl ||
      buildVideoDeepLink({ site, bvid: rawBvid, ...(ytId ? { videoId: ytId } : {}) });
    const target = site === "youtube" ? (ytId || rawBvid) : (rawCid ? `${rawBvid}:${rawCid}` : rawBvid);
    const displayTarget = site === "youtube" ? displayId : (rawCid ? `${displayId}:${rawCid}` : displayId);
    const subtitle = `${resolveSiteDisplay(site)} · ${displayId}`;
    out.push({
      id: `cached:${dedupeKey}`,
      category: "cached-video",
      categoryLabel: CATEGORY_LABELS["cached-video"],
      label,
      subtitle,
      target,
      site,
      ...(url ? { url } : {}),
      summary: `历史对话关联的${resolveSiteDisplay(site)}视频「${label}」（标识 ${displayTarget}）`,
      searchText: `${label} ${subtitle} ${displayId} ${ytId} 历史`
    });
    if (seenCached.size >= 30) break;
  }

  return out;
}

export function buildMentionInjectedOutgoingPrompt(
  baseOutgoingPrompt: string,
  mentions: readonly AtMentionItem[]
): string {
  const cleanPrompt = String(baseOutgoingPrompt ?? "").trim();
  if (!mentions.length) {
    return cleanPrompt;
  }

  const refLines = mentions.map((item, idx) => {
    const parts = [`${idx + 1}. [${item.categoryLabel}] ${item.label}`];
    if (item.target) parts.push(`target=${item.target}`);
    if (item.url) parts.push(`url=${item.url}`);
    if (item.summary) parts.push(`摘要=${item.summary}`);
    return parts.join(" | ");
  });

  const block = [
    "<referenced_assets>",
    "用户在当前提问中显式 @ 引用了以下跨视频/批注资产（当前主视频锚点保持不变；如需精读引用目标的具体逐字稿或跨片证据，请直接调用 fetch_video_context(target)、search_watched_library(query) 或 read_transcript_range(from, to, video)）：",
    ...refLines,
    "</referenced_assets>"
  ].join("\n");

  return cleanPrompt ? `${block}\n\n${cleanPrompt}` : `${block}\n\n请结合以上引用资产与当前视频进行对比分析与解答。`;
}

export function formatMentionDisplayText(
  userText: string,
  mentions: readonly AtMentionItem[]
): string {
  const trimmed = String(userText ?? "").trim();
  if (!mentions.length) {
    return trimmed;
  }
  const tags = mentions.map((m) => `@${m.label}`).join(" ");
  return trimmed ? `${tags} ${trimmed}` : tags;
}
