import { extractVideoId } from "../bilibili/video-id-shared.js";
import { parseBiliStorageId, parseVideoKey, type VideoKey } from "../shared/brand.js";
import {
  detectSiteFromUrl,
  extractYoutubeVideoId,
  normalizeSiteId,
  type SiteId
} from "../shared/site.js";
import {
  createBiliVideoRef,
  createYoutubeVideoRef,
  fromLegacyVideoStoragePair,
  toVideoStorageBvid
} from "../shared/video-ref.js";
import {
  clearSharedMemoryNoteHighlightsForTests,
  type NoteHighlightBucketRecord,
  type SubtitleIdbStore
} from "../subtitle/idb-leaf.js";
import {
  registerSubtitleStoreResetHookForTests,
  resolveActiveSubtitleStore
} from "../subtitle/store-client.js";

export type NoteHighlightSource = "subtitle" | "overview";

export interface NoteHighlightItem {
  id: string;
  text: string;
  from: number | null;
  source: NoteHighlightSource;
  subtitleIndex?: number;
  createdAt: number;
}

export interface AddNoteHighlightInput {
  text: string;
  from: number | null;
  source: NoteHighlightSource;
  subtitleIndex?: number;
}

export interface RemovedNoteHighlightSnapshot {
  item: NoteHighlightItem;
  index: number;
}

export const NOTE_HIGHLIGHTS_STORAGE_KEY = "biliscript_note_highlights_v1";
export const NOTE_HIGHLIGHTS_MIGRATED_META_KEY = "note_highlights_migrated_v1";
const MAX_HIGHLIGHTS_PER_VIDEO = 200;

let migratedStores = new WeakSet<SubtitleIdbStore>();
let inflightMigrations = new WeakMap<SubtitleIdbStore, Promise<void>>();
let highlightWriteQueues = new Map<VideoKey, Promise<void>>();

registerSubtitleStoreResetHookForTests(() => {
  migratedStores = new WeakSet<SubtitleIdbStore>();
  inflightMigrations = new WeakMap<SubtitleIdbStore, Promise<void>>();
  highlightWriteQueues = new Map<VideoKey, Promise<void>>();
});

async function enqueueHighlightWrite<T>(key: VideoKey, task: () => Promise<T>): Promise<T> {
  const previous = highlightWriteQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const tail = new Promise<void>((resolve) => {
    release = resolve;
  });
  highlightWriteQueues.set(key, tail);
  try {
    await previous;
    return await task();
  } finally {
    release();
    if (highlightWriteQueues.get(key) === tail) {
      highlightWriteQueues.delete(key);
    }
  }
}

function hasLocalStorage(): boolean {
  return typeof chrome !== "undefined" && Boolean(chrome?.storage?.local);
}

export function resolveHighlightVideoKey(
  bvid?: unknown,
  url?: unknown,
  site?: SiteId | unknown
): VideoKey | "" {
  const cleanBvid = String(bvid || "").trim();
  const rawUrl = String(url || "").trim();
  const hasExplicitSite = site !== undefined && site !== null && String(site).trim() !== "";
  const explicitSite = hasExplicitSite ? normalizeSiteId(site) : undefined;
  const parsedFromPair = fromLegacyVideoStoragePair({
    ...(explicitSite !== undefined ? { site: explicitSite } : {}),
    bvid: cleanBvid
  });
  const ytRef =
    parsedFromPair && parsedFromPair.site === "youtube"
      ? parsedFromPair
      : explicitSite !== "bilibili" && rawUrl
        ? createYoutubeVideoRef(extractYoutubeVideoId(rawUrl))
        : null;
  if (ytRef) {
    return toVideoStorageBvid(ytRef);
  }

  const effectiveSite: SiteId =
    explicitSite ?? (rawUrl && detectSiteFromUrl(rawUrl) === "youtube" ? "youtube" : "bilibili");
  switch (effectiveSite) {
    case "youtube":
      return "";
    case "bilibili": {
      const parsedBiliId = parseBiliStorageId(cleanBvid);
      if (parsedBiliId) {
        const ref = createBiliVideoRef({ bvid: parsedBiliId, cid: 1 });
        if (ref) {
          return toVideoStorageBvid(ref);
        }
      }
      if (cleanBvid) {
        return parseVideoKey(cleanBvid) ?? "";
      }
      if (!rawUrl) {
        return "";
      }
      const fromUrlId = parseBiliStorageId(extractVideoId(rawUrl));
      if (fromUrlId) {
        const ref = createBiliVideoRef({ bvid: fromUrlId, cid: 1 });
        if (ref) {
          return toVideoStorageBvid(ref);
        }
      }
      try {
        const parsed = new URL(rawUrl);
        return parseVideoKey(`${parsed.origin}${parsed.pathname}`) ?? "";
      } catch {
        return parseVideoKey(rawUrl) ?? "";
      }
    }
    default: {
      const _exhaustive: never = effectiveSite;
      return _exhaustive;
    }
  }
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return isObjectRecord(value) && !Array.isArray(value);
}

function normalizeHighlightItem(raw: unknown): NoteHighlightItem | null {
  if (!isObjectRecord(raw)) return null;
  const text = String(raw.text || "").trim();
  const id = String(raw.id || "").trim();
  if (!text || !id) return null;
  const fromNum = raw.from === null || raw.from === undefined ? null : Number(raw.from);
  const from = fromNum !== null && Number.isFinite(fromNum) && fromNum >= 0 ? fromNum : null;
  const source: NoteHighlightSource = raw.source === "overview" ? "overview" : "subtitle";
  const subtitleIndexNum =
    raw.subtitleIndex === undefined || raw.subtitleIndex === null ? undefined : Number(raw.subtitleIndex);
  const subtitleIndex =
    subtitleIndexNum !== undefined && Number.isInteger(subtitleIndexNum) && subtitleIndexNum >= 0
      ? subtitleIndexNum
      : undefined;
  const createdAtNum = Number(raw.createdAt);
  const createdAt = Number.isFinite(createdAtNum) && createdAtNum > 0 ? createdAtNum : Date.now();
  return {
    id,
    text,
    from,
    source,
    ...(subtitleIndex !== undefined ? { subtitleIndex } : {}),
    createdAt
  };
}

function inferBucketMeta(videoKey: VideoKey): { site: SiteId; bvid: string } {
  const ref = fromLegacyVideoStoragePair({ bvid: videoKey });
  if (ref) {
    switch (ref.site) {
      case "youtube":
        return { site: "youtube", bvid: ref.videoId };
      case "bilibili":
        return { site: "bilibili", bvid: ref.bvid };
      default: {
        const _exhaustive: never = ref;
        return _exhaustive;
      }
    }
  }
  return { site: "bilibili", bvid: videoKey.startsWith("http") ? "" : videoKey };
}

function normalizeLegacyBuckets(raw: unknown): NoteHighlightBucketRecord[] {
  if (!isPlainRecord(raw)) return [];
  const records: NoteHighlightBucketRecord[] = [];
  for (const [videoKey, bucket] of Object.entries(raw)) {
    const key = parseVideoKey(videoKey);
    if (!key || !isObjectRecord(bucket)) continue;
    const rawItems = Array.isArray(bucket.items) ? bucket.items : [];
    const items = rawItems
      .map(normalizeHighlightItem)
      .filter((entry): entry is NoteHighlightItem => entry !== null)
      .slice(-MAX_HIGHLIGHTS_PER_VIDEO);
    const lastItem = items[items.length - 1];
    if (!lastItem) continue;
    const updatedAt = Number(bucket.updatedAt) || lastItem.createdAt;
    const meta = inferBucketMeta(key);
    records.push({
      videoKey: key,
      site: meta.site,
      bvid: meta.bvid,
      updatedAt,
      items
    });
  }
  return records;
}

async function ensureLegacyHighlightsMigrated(store: SubtitleIdbStore): Promise<void> {
  if (migratedStores.has(store)) return;
  if (!hasLocalStorage()) {
    migratedStores.add(store);
    return;
  }
  const inflight = inflightMigrations.get(store);
  if (inflight) {
    await inflight;
    return;
  }
  const task = (async () => {
    const marker = await store.getStoreMeta<{ done?: boolean }>(NOTE_HIGHLIGHTS_MIGRATED_META_KEY).catch(() => null);
    if (marker && marker.done === true) {
      migratedStores.add(store);
      return;
    }
    let legacyRecords: NoteHighlightBucketRecord[] = [];
    let hasLegacyKey = false;
    if (hasLocalStorage()) {
      try {
        const data = await chrome.storage.local.get(NOTE_HIGHLIGHTS_STORAGE_KEY);
        if (data && Object.prototype.hasOwnProperty.call(data, NOTE_HIGHLIGHTS_STORAGE_KEY)) {
          hasLegacyKey = true;
          legacyRecords = normalizeLegacyBuckets(data[NOTE_HIGHLIGHTS_STORAGE_KEY]);
        }
      } catch {
      }
    }
    const mergedRecords: NoteHighlightBucketRecord[] = [];
    for (const legacy of legacyRecords) {
      const existing = await store.getNoteHighlights(legacy.videoKey).catch(() => null);
      if (existing && existing.items.length > 0) {
        const seen = new Set(existing.items.map((item) => item.id));
        const mergedItems = [
          ...legacy.items.filter((item) => !seen.has(item.id)),
          ...existing.items
        ].slice(-MAX_HIGHLIGHTS_PER_VIDEO);
        mergedRecords.push({
          ...existing,
          updatedAt: Math.max(existing.updatedAt, legacy.updatedAt),
          items: mergedItems
        });
      } else {
        mergedRecords.push(legacy);
      }
    }
    await store.putNoteHighlightsMany(mergedRecords, NOTE_HIGHLIGHTS_MIGRATED_META_KEY, {
      done: true,
      migratedAt: Date.now()
    });
    if (hasLegacyKey && hasLocalStorage()) {
      await chrome.storage.local.remove(NOTE_HIGHLIGHTS_STORAGE_KEY).catch(() => {});
    }
    migratedStores.add(store);
  })();
  inflightMigrations.set(store, task);
  try {
    await task;
  } finally {
    if (inflightMigrations.get(store) === task) {
      inflightMigrations.delete(store);
    }
  }
}

function createHighlightId(): string {
  return `hl_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function isSameHighlight(existing: NoteHighlightItem, candidate: AddNoteHighlightInput): boolean {
  if (existing.text !== candidate.text.trim()) return false;
  if (existing.source !== candidate.source) return false;
  if (existing.from === null && candidate.from === null) return true;
  if (existing.from !== null && candidate.from !== null) return Math.abs(existing.from - candidate.from) < 0.5;
  return false;
}

function normalizeBucketItems(bucket: NoteHighlightBucketRecord | null): NoteHighlightItem[] {
  if (!bucket || !Array.isArray(bucket.items)) return [];
  return bucket.items
    .map(normalizeHighlightItem)
    .filter((entry): entry is NoteHighlightItem => entry !== null);
}

export async function loadVideoHighlights(videoKey: VideoKey | string): Promise<NoteHighlightItem[]> {
  const key = parseVideoKey(videoKey);
  if (!key) return [];
  const store = resolveActiveSubtitleStore();
  await ensureLegacyHighlightsMigrated(store);
  const bucket = await store.getNoteHighlights(key);
  return normalizeBucketItems(bucket).map((item) => ({ ...item }));
}

export async function addVideoHighlight(
  videoKey: VideoKey | string,
  input: AddNoteHighlightInput
): Promise<{ item: NoteHighlightItem | null; added: boolean; items: NoteHighlightItem[] }> {
  const key = parseVideoKey(videoKey);
  const text = String(input.text || "").trim();
  if (!key || !text) return { item: null, added: false, items: [] };
  const normalizedSubtitleIndex =
    input.subtitleIndex !== undefined && Number.isInteger(input.subtitleIndex) && input.subtitleIndex >= 0
      ? input.subtitleIndex
      : undefined;
  const normalizedInput: AddNoteHighlightInput = {
    text,
    from: input.from !== null && Number.isFinite(input.from) && input.from >= 0 ? input.from : null,
    source: input.source === "overview" ? "overview" : "subtitle",
    ...(normalizedSubtitleIndex !== undefined ? { subtitleIndex: normalizedSubtitleIndex } : {})
  };

  return enqueueHighlightWrite(key, async () => {
    const store = resolveActiveSubtitleStore();
    await ensureLegacyHighlightsMigrated(store);
    const current = normalizeBucketItems(await store.getNoteHighlights(key));

    const duplicate = current.find((entry) => isSameHighlight(entry, normalizedInput));
    if (duplicate) {
      return { item: { ...duplicate }, added: false, items: current.map((item) => ({ ...item })) };
    }

    const now = Date.now();
    const created: NoteHighlightItem = {
      id: createHighlightId(),
      text: normalizedInput.text,
      from: normalizedInput.from,
      source: normalizedInput.source,
      ...(normalizedInput.subtitleIndex !== undefined ? { subtitleIndex: normalizedInput.subtitleIndex } : {}),
      createdAt: now
    };
    const nextItems = [...current, created].slice(-MAX_HIGHLIGHTS_PER_VIDEO);
    const meta = inferBucketMeta(key);
    await store.putNoteHighlights({
      videoKey: key,
      site: meta.site,
      bvid: meta.bvid,
      updatedAt: now,
      items: nextItems
    });
    return { item: created, added: true, items: nextItems.map((item) => ({ ...item })) };
  });
}

export async function removeVideoHighlight(
  videoKey: VideoKey | string,
  highlightId: string
): Promise<{ removed: boolean; items: NoteHighlightItem[] }> {
  const key = parseVideoKey(videoKey);
  const targetId = String(highlightId || "").trim();
  if (!key || !targetId) return { removed: false, items: [] };
  return enqueueHighlightWrite(key, async () => {
    const store = resolveActiveSubtitleStore();
    await ensureLegacyHighlightsMigrated(store);
    const current = normalizeBucketItems(await store.getNoteHighlights(key));
    const nextItems = current.filter((item) => item.id !== targetId);
    if (nextItems.length === current.length) {
      return { removed: false, items: current.map((item) => ({ ...item })) };
    }
    if (nextItems.length === 0) {
      await store.deleteNoteHighlights(key);
    } else {
      const meta = inferBucketMeta(key);
      await store.putNoteHighlights({
        videoKey: key,
        site: meta.site,
        bvid: meta.bvid,
        updatedAt: Date.now(),
        items: nextItems
      });
    }
    return { removed: true, items: nextItems.map((item) => ({ ...item })) };
  });
}

export async function removeSubtitleIndexHighlights(
  videoKey: VideoKey | string,
  subtitleIndex: number
): Promise<{
  removedCount: number;
  removedItems: RemovedNoteHighlightSnapshot[];
  items: NoteHighlightItem[];
}> {
  const key = parseVideoKey(videoKey);
  if (!key || !Number.isInteger(subtitleIndex) || subtitleIndex < 0) {
    return { removedCount: 0, removedItems: [], items: [] };
  }
  return enqueueHighlightWrite(key, async () => {
    const store = resolveActiveSubtitleStore();
    await ensureLegacyHighlightsMigrated(store);
    const current = normalizeBucketItems(await store.getNoteHighlights(key));
    const removedItems: RemovedNoteHighlightSnapshot[] = [];
    const nextItems: NoteHighlightItem[] = [];
    for (let index = 0; index < current.length; index += 1) {
      const item = current[index];
      if (!item) continue;
      if (item.source === "subtitle" && item.subtitleIndex === subtitleIndex) {
        removedItems.push({ index, item: { ...item } });
      } else {
        nextItems.push(item);
      }
    }
    const removedCount = removedItems.length;
    if (removedCount === 0) {
      return { removedCount: 0, removedItems: [], items: current.map((item) => ({ ...item })) };
    }
    if (nextItems.length === 0) {
      await store.deleteNoteHighlights(key);
    } else {
      const meta = inferBucketMeta(key);
      await store.putNoteHighlights({
        videoKey: key,
        site: meta.site,
        bvid: meta.bvid,
        updatedAt: Date.now(),
        items: nextItems
      });
    }
    return {
      removedCount,
      removedItems,
      items: nextItems.map((item) => ({ ...item }))
    };
  });
}

export async function restoreVideoHighlights(
  videoKey: VideoKey | string,
  entries: readonly RemovedNoteHighlightSnapshot[]
): Promise<{ restoredCount: number; items: NoteHighlightItem[] }> {
  const key = parseVideoKey(videoKey);
  if (!key || entries.length === 0) {
    return { restoredCount: 0, items: key ? await loadVideoHighlights(key) : [] };
  }
  const normalizedEntries = entries
    .map((entry) => {
      const normalized = normalizeHighlightItem(entry?.item);
      if (!normalized) return null;
      const index =
        Number.isInteger(entry.index) && entry.index >= 0 ? entry.index : Number.MAX_SAFE_INTEGER;
      return { index, item: normalized };
    })
    .filter((entry): entry is RemovedNoteHighlightSnapshot => entry !== null)
    .sort((a, b) => a.index - b.index);
  if (normalizedEntries.length === 0) {
    return { restoredCount: 0, items: await loadVideoHighlights(key) };
  }
  return enqueueHighlightWrite(key, async () => {
    const store = resolveActiveSubtitleStore();
    await ensureLegacyHighlightsMigrated(store);
    const current = normalizeBucketItems(await store.getNoteHighlights(key));
    const nextItems = current.map((item) => ({ ...item }));
    let restoredCount = 0;
    for (const entry of normalizedEntries) {
      const { item } = entry;
      const alreadyPresent = nextItems.some(
        (existing) =>
          existing.id === item.id ||
          (item.source === "subtitle" &&
            item.subtitleIndex !== undefined &&
            existing.source === "subtitle" &&
            existing.subtitleIndex === item.subtitleIndex) ||
          isSameHighlight(existing, item)
      );
      if (alreadyPresent) {
        continue;
      }
      const insertAt = Math.min(entry.index, nextItems.length);
      nextItems.splice(insertAt, 0, { ...item });
      restoredCount += 1;
    }
    if (restoredCount === 0) {
      return { restoredCount: 0, items: nextItems.map((item) => ({ ...item })) };
    }
    const bounded = nextItems.slice(-MAX_HIGHLIGHTS_PER_VIDEO);
    const meta = inferBucketMeta(key);
    await store.putNoteHighlights({
      videoKey: key,
      site: meta.site,
      bvid: meta.bvid,
      updatedAt: Date.now(),
      items: bounded
    });
    return { restoredCount, items: bounded.map((item) => ({ ...item })) };
  });
}

export function resetHighlightMemoryStoreForTests(): void {
  migratedStores = new WeakSet<SubtitleIdbStore>();
  inflightMigrations = new WeakMap<SubtitleIdbStore, Promise<void>>();
  highlightWriteQueues = new Map<VideoKey, Promise<void>>();
  clearSharedMemoryNoteHighlightsForTests();
}
