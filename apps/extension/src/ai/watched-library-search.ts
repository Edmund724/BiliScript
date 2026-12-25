import { formatClock, shouldUseHoursForRange } from "@biliscript/core/shared/clock-text";
import { createLruCache } from "@biliscript/core/shared/lru-cache";
import { fnv1a32 } from "@biliscript/core/shared/text-primitives";
import {
  decodeVideoStorageBvid,
  formatBiliStorageDisplayId,
  isEncodedYoutubeStorageBvid,
  normalizeSiteId,
  YOUTUBE_UNIT_CID,
  type SiteId
} from "@biliscript/reader/shared/site";
import type { SubtitleBodyItem } from "@biliscript/core/shared/video-dto";
import type {
  AiArtifactRecord,
  ConversationMetaRecord,
  NoteHighlightBucketRecord,
  SubtitleIdbStore,
  SubtitlePageRecord
} from "../subtitle/idb-store.js";
import { buildVideoDeepLink, extractYoutubeIdFromAnyInput } from "@biliscript/core/ai/cross-video-types";
import {
  buildL0SemanticChunks,
  DEFAULT_QUERY_EXPANSION_WEIGHT,
  normalizeL0SubtitleLines,
  tokenizeDualGranularity
} from "@biliscript/core/ai/l0-bm25";
import { unwrapL1IndexEnvelope } from "@biliscript/core/ai/l1-index-schema";

export type WatchedLibraryStoreLike = Pick<
  SubtitleIdbStore,
  "listPageRecords" | "listAllAiArtifacts" | "listConversationMetas" | "listNoteHighlights"
>;

export type WatchedLibraryHitKind = "subtitle" | "summary" | "highlight";

export interface WatchedLibraryHit {
  kind: WatchedLibraryHitKind;
  site: SiteId;
  bvid: string;
  videoId?: string;
  cid: string;
  videoKey: string;
  title: string;
  url: string;
  deepLink: string;
  from?: number;
  to?: number;
  timeRangeLabel?: string;
  excerpt: string;
  score: number;
  lexicalScore: number;
  vectorScore: number;
}

export interface SearchWatchedLibraryOptions {
  expansionTerms?: readonly string[];
  limit?: number;
  includeHighlights?: boolean;
  videoFilter?: string;
  maxChars?: number;
  subtitleSegmentationStrategy?: string;
}

export interface SearchWatchedLibraryResult {
  query: string;
  scannedVideos: number;
  scannedHighlights: number;
  hits: WatchedLibraryHit[];
  formattedContent: string;
}

const VECTOR_DIM = 256;
const RRF_K = 60;
const MIN_VECTOR_SIMILARITY = 0.14;
const DEFAULT_LIMIT = 8;
const MAX_LIMIT = 15;
const MAX_HITS_PER_VIDEO = 3;
const DEFAULT_MAX_CHARS = 10_000;
const MAX_VECTOR_CACHE_ENTRIES = 2048;

interface VideoMetadataEntry {
  site: SiteId;
  bvid: string;
  videoId?: string;
  cid: string;
  title: string;
  url: string;
  pageIndex?: number;
  updatedAt: number;
}

interface CandidateDocument {
  id: string;
  kind: WatchedLibraryHitKind;
  site: SiteId;
  bvid: string;
  videoId?: string;
  cid: string;
  videoKey: string;
  title: string;
  url: string;
  deepLink: string;
  from?: number;
  to?: number;
  searchableText: string;
  excerpt: string;
  vector: Float32Array;
  termFreqs: Map<string, number>;
  docLength: number;
}

const vectorCache = createLruCache<string, Float32Array>(MAX_VECTOR_CACHE_ENTRIES);

export function clearWatchedLibraryVectorCacheForTests(): void {
  vectorCache.clear();
}

export function embedTextToContinuousVector(text: string): Float32Array {
  const vec = new Float32Array(VECTOR_DIM);
  const raw = String(text ?? "").trim();
  if (!raw) {
    return vec;
  }

  const tokens = tokenizeDualGranularity(raw);
  for (const token of tokens) {
    const h1 = fnv1a32(token.key);
    const h2 = fnv1a32(`s:${token.key}`);
    const idx1 = h1 & (VECTOR_DIM - 1);
    const idx2 = h2 & (VECTOR_DIM - 1);
    const sign1 = (h1 >>> 31) === 0 ? 1 : -1;
    const sign2 = (h2 >>> 31) === 0 ? 1 : -1;
    const w = token.weight;
    vec[idx1] = (vec[idx1] ?? 0) + sign1 * w;
    vec[idx2] = (vec[idx2] ?? 0) + sign2 * w * 0.5;
  }

  const compact = raw.toLowerCase().replace(/\s+/g, "");
  const trigramLimit = Math.min(compact.length - 2, 240);
  for (let i = 0; i < trigramLimit; i += 1) {
    const tri = compact.slice(i, i + 3);
    const h = fnv1a32(`t:${tri}`);
    const idx = h & (VECTOR_DIM - 1);
    const sign = (h >>> 31) === 0 ? 1 : -1;
    vec[idx] = (vec[idx] ?? 0) + sign * 0.35;
  }

  let normSq = 0;
  for (let i = 0; i < VECTOR_DIM; i += 1) {
    const v = vec[i] ?? 0;
    normSq += v * v;
  }
  if (normSq > 0) {
    const inv = 1 / Math.sqrt(normSq);
    for (let i = 0; i < VECTOR_DIM; i += 1) {
      vec[i] = (vec[i] ?? 0) * inv;
    }
  }
  return vec;
}

export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    dot += (a[i] ?? 0) * (b[i] ?? 0);
  }
  return dot;
}

function getOrComputeVector(cacheKey: string, text: string): Float32Array {
  const hit = vectorCache.get(cacheKey);
  if (hit) {
    return hit;
  }
  const vector = embedTextToContinuousVector(text);
  vectorCache.set(cacheKey, vector);
  return vector;
}

function resolveSiteAndIds(bvid: string, cid?: string, explicitSite?: SiteId): {
  site: SiteId;
  bvid: string;
  videoId?: string;
  cid: string;
} {
  const cleanBvid = String(bvid || "").trim();
  const cleanCid = String(cid || "").trim();
  if (explicitSite === "youtube" || isEncodedYoutubeStorageBvid(cleanBvid) || cleanCid === YOUTUBE_UNIT_CID) {
    const videoId =
      (isEncodedYoutubeStorageBvid(cleanBvid) ? decodeVideoStorageBvid(cleanBvid) : "") ||
      extractYoutubeIdFromAnyInput(cleanBvid);
    return {
      site: "youtube",
      bvid: cleanBvid,
      ...(videoId ? { videoId } : {}),
      cid: YOUTUBE_UNIT_CID
    };
  }
  return {
    site: "bilibili",
    bvid: cleanBvid,
    cid: cleanCid
  };
}

function buildMetadataLookup(
  conversations: readonly ConversationMetaRecord[],
  pages: readonly SubtitlePageRecord[]
): Map<string, VideoMetadataEntry> {
  const map = new Map<string, VideoMetadataEntry>();
  const upsert = (key: string, entry: VideoMetadataEntry) => {
    if (!key) return;
    const prev = map.get(key);
    if (!prev || (!prev.title && entry.title) || (entry.title && entry.updatedAt >= prev.updatedAt)) {
      map.set(key, {
        ...prev,
        ...entry,
        title: entry.title || prev?.title || "",
        url: entry.url || prev?.url || ""
      });
    }
  };

  for (const conv of conversations) {
    const ref = isPlainRecord(conv.contextRef) ? conv.contextRef : null;
    const rawBvid = String(conv.bvid || (typeof ref?.bvid === "string" ? ref.bvid : "") || "").trim();
    const rawCid = String(conv.cid || (typeof ref?.cid === "string" ? ref.cid : "") || "").trim();
    if (!rawBvid) continue;
    const ids = resolveSiteAndIds(rawBvid, rawCid, conv.site ? normalizeSiteId(conv.site) : undefined);
    const title = String(conv.contextTitle || (typeof ref?.title === "string" ? ref.title : "") || conv.title || "").trim();
    const pageIndex =
      typeof ref?.pageIndex === "number" && ref.pageIndex > 0
        ? ref.pageIndex
        : undefined;
    const url =
      String(conv.contextUrl || (typeof ref?.url === "string" ? ref.url : "") || "").trim() ||
      buildVideoDeepLink({
        site: ids.site,
        bvid: ids.bvid,
        ...(ids.videoId ? { videoId: ids.videoId } : {}),
        ...(pageIndex ? { pageIndex } : {})
      });
    const entry: VideoMetadataEntry = {
      site: ids.site,
      bvid: ids.bvid,
      ...(ids.videoId ? { videoId: ids.videoId } : {}),
      cid: ids.cid,
      title,
      url,
      ...(pageIndex ? { pageIndex } : {}),
      updatedAt: Number(conv.updatedAt || 0)
    };
    if (ids.cid) {
      upsert(`${ids.bvid}:${ids.cid}`, entry);
    }
    upsert(ids.bvid, entry);
    if (ids.videoId) {
      upsert(ids.videoId, entry);
    }
  }

  for (const page of pages) {
    const ids = resolveSiteAndIds(page.bvid, page.cid);
    const key = ids.cid ? `${ids.bvid}:${ids.cid}` : ids.bvid;
    if (!map.has(key)) {
      const byBvid = map.get(ids.bvid) ?? (ids.videoId ? map.get(ids.videoId) : undefined);
      const url =
        byBvid?.url ||
        buildVideoDeepLink({
          site: ids.site,
          bvid: ids.bvid,
          ...(ids.videoId ? { videoId: ids.videoId } : {})
        });
      upsert(key, {
        site: ids.site,
        bvid: ids.bvid,
        ...(ids.videoId ? { videoId: ids.videoId } : {}),
        cid: ids.cid,
        title: byBvid?.title || "",
        url,
        updatedAt: Number(page.lastUsed || page.updatedAt || 0)
      });
    }
  }

  return map;
}

function resolveVideoMeta(
  lookup: Map<string, VideoMetadataEntry>,
  bvid: string,
  cid?: string,
  explicitSite?: SiteId
): VideoMetadataEntry {
  const ids = resolveSiteAndIds(bvid, cid, explicitSite);
  const direct =
    (ids.cid ? lookup.get(`${ids.bvid}:${ids.cid}`) : undefined) ??
    lookup.get(ids.bvid) ??
    (ids.videoId ? lookup.get(ids.videoId) : undefined);
  const fallbackLabel =
    ids.site === "youtube" ? (ids.videoId || ids.bvid) : formatBiliStorageDisplayId(ids.bvid);
  const url =
    direct?.url ||
    buildVideoDeepLink({
      site: ids.site,
      bvid: ids.bvid,
      ...(ids.videoId ? { videoId: ids.videoId } : {})
    });
  return {
    site: direct?.site ?? ids.site,
    bvid: direct?.bvid ?? ids.bvid,
    ...(direct?.videoId || ids.videoId ? { videoId: direct?.videoId ?? ids.videoId } : {}),
    cid: direct?.cid || ids.cid,
    title: direct?.title || fallbackLabel || "未命名视频",
    url,
    ...(direct?.pageIndex ? { pageIndex: direct.pageIndex } : {}),
    updatedAt: direct?.updatedAt ?? 0
  };
}

function pickBestSubtitleItemsFromPage(
  page: SubtitlePageRecord,
  strategy?: string
): { trackKey: string; items: SubtitleBodyItem[] } | null {
  if (String(strategy ?? "").trim().toLowerCase() !== "off") {
    const segmented = Object.values(page.segmentedTracks || {})
      .filter((t) => Array.isArray(t?.items) && t.items.length > 0)
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
    if (segmented[0]) {
      return { trackKey: segmented[0].key || segmented[0].trackKey, items: segmented[0].items };
    }
  }
  const raw = Object.values(page.rawTracks || {})
    .filter((t) => Array.isArray(t?.items) && t.items.length > 0)
    .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0));
  if (raw[0]) {
    return { trackKey: raw[0].trackKey, items: raw[0].items };
  }
  return null;
}

function tokenizeToFreqs(text: string): { freqs: Map<string, number>; docLength: number } {
  const freqs = new Map<string, number>();
  let docLength = 0;
  for (const tok of tokenizeDualGranularity(text)) {
    freqs.set(tok.key, (freqs.get(tok.key) ?? 0) + tok.weight);
    docLength += tok.weight;
  }
  return { freqs, docLength };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function formatRangeClock(from?: number, to?: number): string | undefined {
  if (typeof from !== "number" || !Number.isFinite(from) || from < 0) {
    return undefined;
  }
  const safeTo = typeof to === "number" && Number.isFinite(to) && to >= from ? to : from;
  const withHours = shouldUseHoursForRange(from, safeTo);
  const f = formatClock(from, { hours: withHours ? "always" : "never" });
  if (Math.abs(safeTo - from) < 1) {
    return f;
  }
  const t = formatClock(safeTo, { hours: withHours ? "always" : "never" });
  return `${f}–${t}`;
}

function matchesVideoFilter(meta: VideoMetadataEntry, filterLower: string): boolean {
  if (!filterLower) return true;
  return (
    meta.bvid.toLowerCase().includes(filterLower) ||
    (meta.videoId?.toLowerCase().includes(filterLower) ?? false) ||
    meta.title.toLowerCase().includes(filterLower) ||
    meta.url.toLowerCase().includes(filterLower)
  );
}

function collectSubtitleCandidates(
  pages: readonly SubtitlePageRecord[],
  lookup: Map<string, VideoMetadataEntry>,
  filterLower: string,
  out: CandidateDocument[],
  strategy?: string
): number {
  let scannedVideos = 0;
  for (const page of pages) {
    const picked = pickBestSubtitleItemsFromPage(page, strategy);
    if (!picked) continue;
    const meta = resolveVideoMeta(lookup, page.bvid, page.cid);
    if (!matchesVideoFilter(meta, filterLower)) continue;
    scannedVideos += 1;
    const lines = normalizeL0SubtitleLines(picked.items);
    if (!lines.length) continue;
    const chunks = buildL0SemanticChunks(lines, undefined, {
      targetSeconds: 30,
      overlapSeconds: 5,
      maxChars: 520
    });
    const videoKey = meta.cid ? `${meta.bvid}:${meta.cid}` : meta.bvid;
    for (const chunk of chunks) {
      const searchableText = `${meta.title}\n${chunk.bodyText}`;
      const { freqs, docLength } = tokenizeToFreqs(searchableText);
      const cacheKey = `sub:${page.id}:${picked.trackKey}:${page.updatedAt}:${chunk.chunkIndex}`;
      const deepLink = buildVideoDeepLink({
        site: meta.site,
        bvid: meta.bvid,
        ...(meta.videoId ? { videoId: meta.videoId } : {}),
        ...(meta.pageIndex ? { pageIndex: meta.pageIndex } : {}),
        fromSeconds: chunk.fromSeconds
      });
      out.push({
        id: `sub:${page.id}:${chunk.chunkIndex}`,
        kind: "subtitle",
        site: meta.site,
        bvid: meta.bvid,
        ...(meta.videoId ? { videoId: meta.videoId } : {}),
        cid: meta.cid,
        videoKey,
        title: meta.title,
        url: meta.url,
        deepLink: deepLink || meta.url,
        from: chunk.fromSeconds,
        to: chunk.toSeconds,
        searchableText,
        excerpt: chunk.bodyText.slice(0, 360),
        vector: getOrComputeVector(cacheKey, searchableText),
        termFreqs: freqs,
        docLength
      });
    }
  }
  return scannedVideos;
}

function collectArtifactCandidates(
  artifacts: readonly AiArtifactRecord[],
  lookup: Map<string, VideoMetadataEntry>,
  filterLower: string,
  out: CandidateDocument[]
): void {
  for (const artifact of artifacts) {
    if (!artifact.bvid) continue;
    const meta = resolveVideoMeta(lookup, artifact.bvid, artifact.cid);
    if (!matchesVideoFilter(meta, filterLower)) continue;
    const videoKey = meta.cid ? `${meta.bvid}:${meta.cid}` : meta.bvid;

    if (artifact.family === "biliscript_lvs_l1_index_") {
      const l1 = unwrapL1IndexEnvelope(artifact.payload);
      if (!l1) continue;
      if (l1.globalSummary?.trim()) {
        const text = `${meta.title}\n${l1.globalSummary.trim()}`;
        const { freqs, docLength } = tokenizeToFreqs(text);
        out.push({
          id: `art:${artifact.key}:global`,
          kind: "summary",
          site: meta.site,
          bvid: meta.bvid,
          ...(meta.videoId ? { videoId: meta.videoId } : {}),
          cid: meta.cid,
          videoKey,
          title: meta.title,
          url: meta.url,
          deepLink: meta.url,
          searchableText: text,
          excerpt: l1.globalSummary.trim().slice(0, 360),
          vector: getOrComputeVector(`art:${artifact.key}:${artifact.updatedAt}:global`, text),
          termFreqs: freqs,
          docLength
        });
      }
      for (const ch of l1.chapters) {
        const chText = [ch.title, ch.coreThesis, ...(ch.keyEntities || [])].filter(Boolean).join(" ").trim();
        if (!chText) continue;
        const searchable = `${meta.title}\n${chText}`;
        const { freqs, docLength } = tokenizeToFreqs(searchable);
        const deepLink = buildVideoDeepLink({
          site: meta.site,
          bvid: meta.bvid,
          ...(meta.videoId ? { videoId: meta.videoId } : {}),
          ...(meta.pageIndex ? { pageIndex: meta.pageIndex } : {}),
          fromSeconds: ch.from
        });
        out.push({
          id: `art:${artifact.key}:ch:${ch.chapterIndex}`,
          kind: "summary",
          site: meta.site,
          bvid: meta.bvid,
          ...(meta.videoId ? { videoId: meta.videoId } : {}),
          cid: meta.cid,
          videoKey,
          title: meta.title,
          url: meta.url,
          deepLink: deepLink || meta.url,
          from: ch.from,
          to: ch.to,
          searchableText: searchable,
          excerpt: `${ch.title ? `【${ch.title}】` : ""}${ch.coreThesis || chText}`.slice(0, 360),
          vector: getOrComputeVector(`art:${artifact.key}:${artifact.updatedAt}:ch:${ch.chapterIndex}`, searchable),
          termFreqs: freqs,
          docLength
        });
      }
      continue;
    }

    if (artifact.family === "biliscript_lvs_analysis_final_" && isPlainRecord(artifact.payload)) {
      const analysis = isPlainRecord(artifact.payload.analysis) ? artifact.payload.analysis : artifact.payload;
      const summaryText = typeof analysis.summary === "string" ? analysis.summary.trim() : "";
      if (summaryText) {
        const searchable = `${meta.title}\n${summaryText}`;
        const { freqs, docLength } = tokenizeToFreqs(searchable);
        out.push({
          id: `art:${artifact.key}:summary`,
          kind: "summary",
          site: meta.site,
          bvid: meta.bvid,
          ...(meta.videoId ? { videoId: meta.videoId } : {}),
          cid: meta.cid,
          videoKey,
          title: meta.title,
          url: meta.url,
          deepLink: meta.url,
          searchableText: searchable,
          excerpt: summaryText.slice(0, 360),
          vector: getOrComputeVector(`art:${artifact.key}:${artifact.updatedAt}:summary`, searchable),
          termFreqs: freqs,
          docLength
        });
      }
      if (Array.isArray(analysis.chapters)) {
        analysis.chapters.forEach((rawCh, idx) => {
          if (!isPlainRecord(rawCh)) return;
          const chTitle = typeof rawCh.title === "string" ? rawCh.title.trim() : "";
          const chSum = typeof rawCh.summary === "string" ? rawCh.summary.trim() : "";
          const combined = [chTitle, chSum].filter(Boolean).join("：").trim();
          if (!combined) return;
          const from = typeof rawCh.from === "number" && Number.isFinite(rawCh.from) ? rawCh.from : undefined;
          const to = typeof rawCh.to === "number" && Number.isFinite(rawCh.to) ? rawCh.to : undefined;
          const searchable = `${meta.title}\n${combined}`;
          const { freqs, docLength } = tokenizeToFreqs(searchable);
          const deepLink = buildVideoDeepLink({
            site: meta.site,
            bvid: meta.bvid,
            ...(meta.videoId ? { videoId: meta.videoId } : {}),
            ...(meta.pageIndex ? { pageIndex: meta.pageIndex } : {}),
            ...(from !== undefined ? { fromSeconds: from } : {})
          });
          out.push({
            id: `art:${artifact.key}:ach:${idx}`,
            kind: "summary",
            site: meta.site,
            bvid: meta.bvid,
            ...(meta.videoId ? { videoId: meta.videoId } : {}),
            cid: meta.cid,
            videoKey,
            title: meta.title,
            url: meta.url,
            deepLink: deepLink || meta.url,
            ...(from !== undefined ? { from } : {}),
            ...(to !== undefined ? { to } : {}),
            searchableText: searchable,
            excerpt: combined.slice(0, 360),
            vector: getOrComputeVector(`art:${artifact.key}:${artifact.updatedAt}:ach:${idx}`, searchable),
            termFreqs: freqs,
            docLength
          });
        });
      }
    }
  }
}

function collectHighlightCandidates(
  buckets: readonly NoteHighlightBucketRecord[],
  lookup: Map<string, VideoMetadataEntry>,
  filterLower: string,
  out: CandidateDocument[]
): number {
  let scannedHighlights = 0;
  for (const bucket of buckets) {
    const rawKey = String(bucket.videoKey || bucket.bvid || "").trim();
    if (!rawKey) continue;
    const meta = resolveVideoMeta(
      lookup,
      rawKey,
      bucket.site === "youtube" ? YOUTUBE_UNIT_CID : "",
      bucket.site
    );
    if (!matchesVideoFilter(meta, filterLower)) continue;
    const videoKey = meta.cid ? `${meta.bvid}:${meta.cid}` : meta.bvid;
    for (const item of bucket.items || []) {
      const text = String(item?.text || "").trim();
      if (!text) continue;
      scannedHighlights += 1;
      const from = typeof item.from === "number" && Number.isFinite(item.from) && item.from >= 0 ? item.from : undefined;
      const searchable = `${meta.title}\n${text}`;
      const { freqs, docLength } = tokenizeToFreqs(searchable);
      const deepLink = buildVideoDeepLink({
        site: meta.site,
        bvid: meta.bvid,
        ...(meta.videoId ? { videoId: meta.videoId } : {}),
        ...(meta.pageIndex ? { pageIndex: meta.pageIndex } : {}),
        ...(from !== undefined ? { fromSeconds: from } : {})
      });
      out.push({
        id: `hl:${bucket.videoKey}:${item.id}`,
        kind: "highlight",
        site: meta.site,
        bvid: meta.bvid,
        ...(meta.videoId ? { videoId: meta.videoId } : {}),
        cid: meta.cid,
        videoKey,
        title: meta.title,
        url: meta.url,
        deepLink: deepLink || meta.url,
        ...(from !== undefined ? { from, to: from } : {}),
        searchableText: searchable,
        excerpt: text.slice(0, 360),
        vector: getOrComputeVector(`hl:${bucket.videoKey}:${item.id}:${item.createdAt}`, searchable),
        termFreqs: freqs,
        docLength
      });
    }
  }
  return scannedHighlights;
}

function scoreHybridCandidates(
  query: string,
  expansionTerms: readonly string[],
  candidates: readonly CandidateDocument[],
  limit: number
): WatchedLibraryHit[] {
  if (!candidates.length) return [];
  const cleanQuery = String(query ?? "").trim();
  if (!cleanQuery) return [];

  const queryLower = cleanQuery.toLowerCase();
  const queryVec = embedTextToContinuousVector(cleanQuery);
  const queryTermWeights = new Map<string, number>();
  for (const tok of tokenizeDualGranularity(cleanQuery)) {
    queryTermWeights.set(tok.key, tok.weight);
  }
  const numericKeys = [...queryTermWeights.keys()].filter((key) => /\d/.test(key));
  for (const term of expansionTerms) {
    for (const tok of tokenizeDualGranularity(term)) {
      if (!queryTermWeights.has(tok.key)) {
        queryTermWeights.set(tok.key, tok.weight * DEFAULT_QUERY_EXPANSION_WEIGHT);
      }
    }
  }

  const docCount = candidates.length;
  const docFreq = new Map<string, number>();
  let totalDocLen = 0;
  for (const doc of candidates) {
    totalDocLen += doc.docLength;
    for (const key of queryTermWeights.keys()) {
      if ((doc.termFreqs.get(key) ?? 0) > 0) {
        docFreq.set(key, (docFreq.get(key) ?? 0) + 1);
      }
    }
  }
  const avgDocLen = totalDocLen > 0 ? totalDocLen / docCount : 1;
  const k1 = 1.2;
  const b = 0.75;

  const scored = candidates.map((doc) => {
    let bm25 = 0;
    for (const [termKey, qWeight] of queryTermWeights) {
      const tf = doc.termFreqs.get(termKey) ?? 0;
      if (tf <= 0) continue;
      const df = docFreq.get(termKey) ?? 0;
      const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
      const denom = tf + k1 * (1 - b + b * (doc.docLength / avgDocLen));
      bm25 += qWeight * idf * ((tf * (k1 + 1)) / Math.max(denom, 1e-6));
    }
    const lowerText = doc.searchableText.toLowerCase();
    const exactSubstringBoost =
      queryLower.length >= 2 && lowerText.includes(queryLower) ? 2.2 : 0;
    const lexicalScore = bm25 + exactSubstringBoost;
    const vectorScore = cosineSimilarity(queryVec, doc.vector);
    return { doc, lexicalScore, vectorScore };
  });

  const lexicalRanked = scored
    .filter((item) => item.lexicalScore > 0)
    .sort((a, b) => b.lexicalScore - a.lexicalScore);
  const vectorRanked = scored
    .filter((item) => item.vectorScore >= MIN_VECTOR_SIMILARITY)
    .sort((a, b) => b.vectorScore - a.vectorScore);

  const lexicalRankMap = new Map<string, number>();
  lexicalRanked.forEach((item, idx) => lexicalRankMap.set(item.doc.id, idx + 1));

  const vectorRankMap = new Map<string, number>();
  vectorRanked.forEach((item, idx) => vectorRankMap.set(item.doc.id, idx + 1));

  const fused: Array<{
    doc: CandidateDocument;
    score: number;
    lexicalScore: number;
    vectorScore: number;
  }> = [];

  for (const item of scored) {
    const lRank = lexicalRankMap.get(item.doc.id);
    const vRank = vectorRankMap.get(item.doc.id);
    if (lRank === undefined && vRank === undefined) {
      continue;
    }
    let score = 0;
    if (lRank !== undefined) {
      const matchesNumbers = numericKeys.length > 0 && numericKeys.every((key) => item.doc.termFreqs.has(key));
      score += (matchesNumbers ? 1.25 : 1) / (RRF_K + lRank);
    }
    if (vRank !== undefined) {
      score += 0.9 / (RRF_K + vRank);
    }
    if (item.doc.kind === "highlight" && lRank !== undefined) {
      score *= 1.08;
    }
    fused.push({
      doc: item.doc,
      score,
      lexicalScore: item.lexicalScore,
      vectorScore: item.vectorScore
    });
  }

  fused.sort((a, b) => b.score - a.score || b.lexicalScore - a.lexicalScore || b.vectorScore - a.vectorScore);

  const perVideoCount = new Map<string, number>();
  const picked: WatchedLibraryHit[] = [];

  for (const entry of fused) {
    if (picked.length >= limit) break;
    const videoBucket = entry.doc.bvid || entry.doc.videoKey;
    const count = perVideoCount.get(videoBucket) ?? 0;
    if (count >= MAX_HITS_PER_VIDEO) continue;
    perVideoCount.set(videoBucket, count + 1);
    const timeRangeLabel = formatRangeClock(entry.doc.from, entry.doc.to);
    picked.push({
      kind: entry.doc.kind,
      site: entry.doc.site,
      bvid: entry.doc.bvid,
      ...(entry.doc.videoId ? { videoId: entry.doc.videoId } : {}),
      cid: entry.doc.cid,
      videoKey: entry.doc.videoKey,
      title: entry.doc.title,
      url: entry.doc.url,
      deepLink: entry.doc.deepLink,
      ...(entry.doc.from !== undefined ? { from: entry.doc.from } : {}),
      ...(entry.doc.to !== undefined ? { to: entry.doc.to } : {}),
      ...(timeRangeLabel ? { timeRangeLabel } : {}),
      excerpt: entry.doc.excerpt,
      score: Number(entry.score.toFixed(5)),
      lexicalScore: Number(entry.lexicalScore.toFixed(4)),
      vectorScore: Number(entry.vectorScore.toFixed(4))
    });
  }

  return picked;
}

function hitKindLabel(kind: WatchedLibraryHitKind): string {
  if (kind === "highlight") return "高亮批注";
  if (kind === "summary") return "概览摘要";
  return "字幕逐字稿";
}

function formatWatchedLibraryResult(
  query: string,
  scannedVideos: number,
  scannedHighlights: number,
  hits: readonly WatchedLibraryHit[],
  maxChars: number
): string {
  if (!hits.length) {
    return `在本地观看记录与高亮批注中未找到与「${query}」高相关的片段（已扫描 ${scannedVideos} 个缓存视频、${scannedHighlights} 条高亮批注）。可尝试换用更简短的关键词，或直接用 fetch_video_context 拉取指定视频链接。`;
  }

  const header = `跨视频记忆检索结果（查询：「${query}」，命中 ${hits.length} 条，扫描 ${scannedVideos} 个本地缓存视频与 ${scannedHighlights} 条高亮批注）：`;
  const footer =
    "提示：如需深入核对某支视频的完整章节或某段逐字稿，可调用 fetch_video_context(target) 或 read_transcript_range(from, to, video)。";
  const blocks: string[] = [header];
  let usedChars = header.length + footer.length + 4;

  hits.forEach((hit, index) => {
    const siteLabel = hit.site === "youtube" ? "YouTube" : "B站";
    const idLabel =
      hit.site === "youtube" ? (hit.videoId || hit.bvid) : formatBiliStorageDisplayId(hit.bvid);
    const timePart = hit.timeRangeLabel ? ` [${hit.timeRangeLabel}]` : "";
    const linkPart = hit.deepLink ? ` | 跳转链接: ${hit.deepLink}` : "";
    const block = [
      `${index + 1}. 【${siteLabel} · ${hitKindLabel(hit.kind)}】${hit.title}${timePart}`,
      `   标识: ${idLabel}${linkPart}`,
      `   片段: ${hit.excerpt}`
    ].join("\n");
    if (usedChars + block.length + 2 <= maxChars || blocks.length === 1) {
      blocks.push(block);
      usedChars += block.length + 2;
    }
  });

  blocks.push(footer);
  return blocks.join("\n\n").slice(0, maxChars);
}

export async function searchWatchedLibrary(
  query: string,
  store: WatchedLibraryStoreLike,
  options: SearchWatchedLibraryOptions = {}
): Promise<SearchWatchedLibraryResult> {
  const cleanQuery = String(query ?? "").trim();
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(Number(options.limit ?? DEFAULT_LIMIT)) || DEFAULT_LIMIT));
  const includeHighlights = options.includeHighlights !== false;
  const filterLower = String(options.videoFilter ?? "").trim().toLowerCase();
  const maxChars = Math.max(500, Math.floor(Number(options.maxChars ?? DEFAULT_MAX_CHARS)) || DEFAULT_MAX_CHARS);

  if (!cleanQuery) {
    return {
      query: "",
      scannedVideos: 0,
      scannedHighlights: 0,
      hits: [],
      formattedContent: "请提供非空的检索关键词 query。"
    };
  }

  const [pages, artifacts, conversations, highlights] = await Promise.all([
    store.listPageRecords().catch(() => [] as SubtitlePageRecord[]),
    store.listAllAiArtifacts().catch(() => [] as AiArtifactRecord[]),
    store.listConversationMetas().catch(() => [] as ConversationMetaRecord[]),
    includeHighlights
      ? store.listNoteHighlights().catch(() => [] as NoteHighlightBucketRecord[])
      : Promise.resolve([] as NoteHighlightBucketRecord[])
  ]);

  const lookup = buildMetadataLookup(conversations, pages);
  const candidates: CandidateDocument[] = [];
  const scannedVideos = collectSubtitleCandidates(
    pages,
    lookup,
    filterLower,
    candidates,
    options.subtitleSegmentationStrategy
  );
  collectArtifactCandidates(artifacts, lookup, filterLower, candidates);
  const scannedHighlights = includeHighlights
    ? collectHighlightCandidates(highlights, lookup, filterLower, candidates)
    : 0;

  const hits = scoreHybridCandidates(cleanQuery, options.expansionTerms ?? [], candidates, limit);
  const formattedContent = formatWatchedLibraryResult(
    cleanQuery,
    scannedVideos,
    scannedHighlights,
    hits,
    maxChars
  );

  return {
    query: cleanQuery,
    scannedVideos,
    scannedHighlights,
    hits,
    formattedContent
  };
}
