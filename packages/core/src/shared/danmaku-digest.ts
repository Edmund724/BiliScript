import { isRecord } from "./record.js";
import type { StoragePort } from "../ports/storage.js";
import { formatClock } from "./clock-text.js";
import type { DanmakuDigest, DanmakuDigestItem, DanmakuExcerpt, DanmakuHotspot } from "./video-dto.js";

export const DANMAKU_DIGEST_CACHE_PREFIX = "biliscript_danmaku_digest_";

export const DEFAULT_DANMAKU_PERSIST_MAX_UP_ITEMS = 30;
export const DEFAULT_DANMAKU_PERSIST_MAX_FEATURED_ITEMS = 50;
export const DEFAULT_DANMAKU_PERSIST_MAX_ITEM_CHARS = 120;
export const MAX_DANMAKU_HOTSPOTS = 3;
export const MAX_DANMAKU_EXCERPTS = 2;
export const MAX_DANMAKU_VARIANTS = 12;

export const DANMAKU_PREVIEW_WINDOW_SEC = 10;
export const DANMAKU_PREVIEW_MAX_ITEMS = 3;
export const DANMAKU_PREVIEW_MAX_ITEM_CHARS = 90;

export function rankDanmakuItems<T extends DanmakuDigestItem>(
  items: readonly T[],
  limit: number,
  group: "up" | "viewer"
): T[] {
  const candidates = items.map(item => ({ item, likes: item.likes ?? 0, distance: Infinity }));
  candidates.sort((a, b) => b.likes - a.likes || a.item.timeSec - b.item.timeSec);
  const ranked: T[] = [];
  while (ranked.length < limit) {
    const first = candidates[0];
    if (!first) break;
    const reserveSlot = group === "viewer" && (ranked.length + 1) % 5 === 0;
    const uncovered = reserveSlot
      ? candidates.find(candidate => candidate.likes >= first.likes * 0.8 && candidate.distance >= 60)
      : undefined;
    let best = uncovered ?? first;
    for (const candidate of candidates) {
      if (candidate.likes < best.likes) break;
      if (candidate.likes === best.likes && candidate.distance > best.distance) best = candidate;
    }
    ranked.push(best.item);
    candidates.splice(candidates.indexOf(best), 1);
    for (const candidate of candidates) {
      candidate.distance = Math.min(candidate.distance, Math.abs(best.item.timeSec - candidate.item.timeSec));
    }
  }
  return ranked;
}

export interface CompactDanmakuDigestOptions {
  maxUpItems?: number;
  maxFeaturedItems?: number;
  maxItemChars?: number;
}

export interface FindDanmakuPreviewOptions {
  windowSec?: number;
  maxItems?: number;
  maxItemChars?: number;
}

export interface DanmakuPreviewItem {
  variants?: DanmakuExcerpt[];
  timeSec: number;
  time: string;
  content: string;
  count: number;
  likes?: number;
  isUp: boolean;
}

export interface DanmakuDigestCachePort {
  load(clipKey: string): Promise<DanmakuDigest | null>;
  save(clipKey: string, digest: DanmakuDigest): Promise<void>;
  remove(clipKey: string): Promise<void>;
}

function normalizeNonNegativeInt(value: unknown, fallback = 0): number {
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) {
    return fallback;
  }
  return Math.floor(num);
}

function compactExcerpts(raw: unknown, maxChars: number, limit: number): DanmakuExcerpt[] {
  const result: DanmakuExcerpt[] = [];
  if (!Array.isArray(raw)) return result;
  for (const value of raw) {
    if (result.length >= limit) break;
    if (!isRecord(value) || typeof value.content !== "string") continue;
    const timeSec = Math.floor(Number(value.timeSec));
    const content = value.content.replace(/\s+/g, " ").trim().slice(0, maxChars);
    if (!Number.isFinite(timeSec) || timeSec < 0 || !content || result.some(item => item.content === content)) continue;
    result.push({ timeSec, content });
  }
  return result;
}

function compactHotspots(raw: unknown, maxChars: number): DanmakuHotspot[] {
  const result: DanmakuHotspot[] = [];
  if (!Array.isArray(raw)) return result;
  for (const value of raw) {
    if (result.length >= MAX_DANMAKU_HOTSPOTS) break;
    if (!isRecord(value)) continue;
    const startSec = normalizeNonNegativeInt(value.startSec, -1);
    const endSec = normalizeNonNegativeInt(value.endSec);
    const count = normalizeNonNegativeInt(value.count);
    if (startSec < 0 || endSec <= startSec || !count) continue;
    const examples = compactExcerpts(value.examples, maxChars, MAX_DANMAKU_EXCERPTS)
      .filter(item => item.timeSec >= startSec && item.timeSec < endSec);
    result.push({ startSec, endSec, count, repetitive: value.repetitive === true, examples });
  }
  return result;
}

function normalizeDanmakuItem(
  raw: unknown,
  isUp: boolean,
  maxItemChars: number
): DanmakuDigestItem | null {
  if (!isRecord(raw)) {
    return null;
  }
  const rawTime = Number(raw.timeSec);
  if (!Number.isFinite(rawTime) || rawTime < 0) {
    return null;
  }
  const cleaned = String(raw.content ?? "").replace(/\s+/g, " ").trim();
  if (!cleaned) {
    return null;
  }
  const content = cleaned.length > maxItemChars ? cleaned.slice(0, maxItemChars).trimEnd() : cleaned;
  if (!content) {
    return null;
  }
  const count = Math.max(1, normalizeNonNegativeInt(raw.count, 1));
  const hasWeight = raw.weight !== undefined && Number.isFinite(Number(raw.weight));
  return {
    timeSec: Math.floor(rawTime),
    content,
    count,
    ...(typeof raw.likes === "number" && Number.isFinite(raw.likes) ? { likes: normalizeNonNegativeInt(raw.likes) } : {}),
    ...(hasWeight ? { weight: normalizeNonNegativeInt(raw.weight, 0) } : {}),
    isUp
  };
}

function compactDanmakuItemList(
  rawList: unknown,
  isUp: boolean,
  maxItems: number,
  maxItemChars: number,
  budget: { variants: number }
): DanmakuDigestItem[] {
  if (!Array.isArray(rawList) || maxItems <= 0) {
    return [];
  }
  const out: DanmakuDigestItem[] = [];
  for (const raw of rawList) {
    const item = normalizeDanmakuItem(raw, isUp, maxItemChars);
    if (!item) {
      continue;
    }
    if (item.count > 1 && budget.variants > 0 && isRecord(raw)) {
      const variants = compactExcerpts(raw.variants, maxItemChars, Math.min(MAX_DANMAKU_EXCERPTS, item.count - 1, budget.variants))
        .filter(variant => variant.content !== item.content);
      if (variants.length) {
        item.variants = variants;
        budget.variants -= variants.length;
      }
    }
    out.push(item);
    if (out.length >= maxItems) {
      break;
    }
  }
  return out;
}

export function compactDanmakuDigest(
  raw: unknown,
  options: CompactDanmakuDigestOptions = {}
): DanmakuDigest | null {
  if (!isRecord(raw)) {
    return null;
  }
  const maxUpItems = Math.max(0, Math.floor(options.maxUpItems ?? DEFAULT_DANMAKU_PERSIST_MAX_UP_ITEMS));
  const maxFeaturedItems = Math.max(
    0,
    Math.floor(options.maxFeaturedItems ?? DEFAULT_DANMAKU_PERSIST_MAX_FEATURED_ITEMS)
  );
  const maxItemChars = Math.max(
    20,
    Math.floor(options.maxItemChars ?? DEFAULT_DANMAKU_PERSIST_MAX_ITEM_CHARS)
  );

  const budget = { variants: MAX_DANMAKU_VARIANTS };
  const upItems = compactDanmakuItemList(raw.upItems, true, maxUpItems, maxItemChars, budget);
  const featuredItems = compactDanmakuItemList(
    raw.featuredItems,
    false,
    maxFeaturedItems,
    maxItemChars,
    budget
  );
  const hotspots = compactHotspots(raw.hotspots, maxItemChars);
  if (upItems.length === 0 && featuredItems.length === 0 && hotspots.length === 0) {
    return null;
  }

  return {
    upItems,
    featuredItems,
    ...(hotspots.length ? { hotspots } : {}),
    sampledSegments: normalizeNonNegativeInt(raw.sampledSegments, 0),
    totalSegments: normalizeNonNegativeInt(raw.totalSegments, 0),
    totalRawCount: normalizeNonNegativeInt(raw.totalRawCount, 0)
  };
}

export function isReusableDanmakuDigest(digest: DanmakuDigest | null | undefined): digest is DanmakuDigest {
  return !!digest && digest.totalSegments > 0 && digest.sampledSegments === digest.totalSegments &&
    digest.upItems.every(item => item.likes !== undefined) &&
    digest.featuredItems.every(item => item.likes !== undefined && item.likes > 0);
}

export function findDanmakuPreviewAtTime(
  digest: DanmakuDigest | null | undefined,
  seconds: number,
  options: FindDanmakuPreviewOptions = {}
): DanmakuPreviewItem[] {
  if (!digest || !Number.isFinite(seconds) || seconds < 0) {
    return [];
  }
  const windowSec = Math.max(0, Number(options.windowSec ?? DANMAKU_PREVIEW_WINDOW_SEC));
  const maxItems = Math.max(1, Math.floor(Number(options.maxItems ?? DANMAKU_PREVIEW_MAX_ITEMS)));
  const maxItemChars = Math.max(
    20,
    Math.floor(Number(options.maxItemChars ?? DANMAKU_PREVIEW_MAX_ITEM_CHARS))
  );

  const candidates = new Map<string, Omit<DanmakuPreviewItem, "time">>();

  const collect = (items: readonly DanmakuDigestItem[] | undefined, forceUp: boolean): void => {
    if (!Array.isArray(items)) {
      return;
    }
    for (const raw of items) {
      if (!raw) {
        continue;
      }
      const rawTime = Number(raw.timeSec);
      if (!Number.isFinite(rawTime) || rawTime < 0) {
        continue;
      }
      const timeSec = Math.floor(rawTime);
      if (Math.abs(timeSec - seconds) > windowSec) {
        continue;
      }
      const content = String(raw.content ?? "").replace(/\s+/g, " ").trim();
      if (!content) {
        continue;
      }
      const count = Math.max(1, normalizeNonNegativeInt(raw.count, 1));
      const isUp = forceUp || raw.isUp === true;
      const dedupeKey = `${isUp}\u0000${timeSec}\u0000${content.toLowerCase()}`;
      const existing = candidates.get(dedupeKey);
      if (!existing) {
        candidates.set(dedupeKey, {
          timeSec, content, count, isUp,
          ...(raw.likes !== undefined ? { likes: raw.likes } : {}),
          ...(raw.variants?.length ? { variants: raw.variants } : {})
        });
        continue;
      }
      if (raw.likes !== undefined && raw.likes > (existing.likes ?? -1)) existing.likes = raw.likes;
      existing.count = Math.max(existing.count, count);
    }
  };

  collect(digest.upItems, true);
  collect(digest.featuredItems, false);

  if (candidates.size === 0) {
    return [];
  }

  return [...candidates.values()]
    .sort((a, b) => {
      if (a.isUp !== b.isUp) {
        return a.isUp ? -1 : 1;
      }
      const likesDiff = (b.likes ?? 0) - (a.likes ?? 0);
      if (likesDiff !== 0) return likesDiff;
      const distDiff = Math.abs(a.timeSec - seconds) - Math.abs(b.timeSec - seconds);
      if (distDiff !== 0) {
        return distDiff;
      }
      return a.timeSec - b.timeSec;
    })
    .slice(0, maxItems)
    .map((item) => ({
      timeSec: item.timeSec,
      time: formatClock(item.timeSec, { hours: "auto" }),
      content:
        item.content.length > maxItemChars
          ? `${item.content.slice(0, maxItemChars).trimEnd()}…`
          : item.content,
      count: item.count,
      ...(item.variants ? { variants: item.variants } : {}),
      ...(item.likes !== undefined ? { likes: item.likes } : {}),
      isUp: item.isUp
    }));
}

export function buildDanmakuDigestCacheKey(clipKey: string): string {
  const clean = String(clipKey ?? "").trim();
  return clean ? `${DANMAKU_DIGEST_CACHE_PREFIX}${clean}` : "";
}

export function createDanmakuDigestCache(storage: Pick<StoragePort, "get" | "writeCacheEntry" | "remove">): DanmakuDigestCachePort {
  return {
    async load(clipKey: string): Promise<DanmakuDigest | null> {
      const key = buildDanmakuDigestCacheKey(clipKey);
      if (!key) {
        return null;
      }
      const raw = await storage.get("cache", key);
      const compact = compactDanmakuDigest(raw);
      return isReusableDanmakuDigest(compact) ? compact : null;
    },
    async save(clipKey: string, digest: DanmakuDigest): Promise<void> {
      const cleanClipKey = String(clipKey ?? "").trim();
      const key = buildDanmakuDigestCacheKey(cleanClipKey);
      if (!key) {
        return;
      }
      const compact = compactDanmakuDigest(digest);
      if (!isReusableDanmakuDigest(compact)) {
        return;
      }
      await storage.writeCacheEntry(key, compact, {
        family: DANMAKU_DIGEST_CACHE_PREFIX,
        clipKey: cleanClipKey
      });
    },
    async remove(clipKey: string): Promise<void> {
      const key = buildDanmakuDigestCacheKey(clipKey);
      if (!key) {
        return;
      }
      await storage.remove("cache", key);
    }
  };
}
