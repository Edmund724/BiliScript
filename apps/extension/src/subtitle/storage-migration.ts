import {
  CACHE_FAMILIES,
  LRU_INDEX_ENTRY_PREFIX,
  LRU_MANIFEST_STORAGE_KEY,
  buildLruIndexEntryKey,
  listStorageKeysByPrefix,
  parseBvidFromCacheKey
} from "../core/cache-lru.js";
import { parseL1VideoIndexCacheRecord } from "@biliscript/core/ai/l1-index-schema";
import { fromLegacyVideoStoragePair, toVideoStorageIdentity } from "@biliscript/core/shared/video-ref";
import {
  defaultSubtitleIdbStore,
  parseAiArtifactKey,
  sanitizeMonolingualItems,
  sanitizeTranslatedItems,
  type AiArtifactFamily,
  type SubtitleIdbStore
} from "./idb-store.js";
import { SUBTITLE_CACHE_KEY_PREFIX, parseSubtitleCacheKey } from "@biliscript/core/subtitle/legacy-key";
import { LEGACY_LOCAL_MIGRATION_DONE_META_KEY as STORAGE_TO_IDB_MIGRATION_DONE_KEY } from "./idb-leaf.js";

export { STORAGE_TO_IDB_MIGRATION_DONE_KEY };
export const DEFAULT_MIGRATION_BATCH_SIZE = 20;

const LEGACY_RAW_PREFIX = "biliscript_lvs_raw_";

export interface LegacyStorageMigrationOptions {
  store?: SubtitleIdbStore;
  batchSize?: number;
  now?: () => number;
  force?: boolean;
}

export interface LegacyStorageMigrationResult {
  skipped: boolean;
  completed: boolean;
  migratedArtifacts: number;
  migratedSubtitles: number;
  removedLegacyKeys: number;
  failedKeys: string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOverviewAnalysisShape(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    "chapters" in value &&
    Array.isArray(value.chapters) &&
    "quotes" in value &&
    Array.isArray(value.quotes)
  );
}

function extractAiArtifactPayload(
  family: AiArtifactFamily,
  envelope: unknown
): { valid: true; payload: unknown; timestamp?: number } | { valid: false } {
  if (!isPlainRecord(envelope)) {
    return { valid: false };
  }
  const obj = envelope;
  const rawTs = Number(obj.timestamp);
  const timestamp = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : undefined;

  const tsPart = timestamp !== undefined ? { timestamp } : {};

  if (family === "biliscript_lvs_l1_index_") {
    const parsed = parseL1VideoIndexCacheRecord(obj.index);
    return parsed
      ? { valid: true, payload: parsed, ...tsPart }
      : { valid: false };
  }
  if (family === "biliscript_lvs_analysis_final_" || family === "biliscript_lvs_analysis_") {
    return isOverviewAnalysisShape(obj.analysis)
      ? { valid: true, payload: obj.analysis, ...tsPart }
      : { valid: false };
  }
  if (family === "biliscript_lvs_summary_") {
    return typeof obj.summary === "string"
      ? { valid: true, payload: obj.summary, ...tsPart }
      : { valid: false };
  }
  return { valid: false };
}

function chunkKeys(keys: readonly string[], batchSize: number): string[][] {
  const size = Math.max(1, Math.floor(batchSize));
  const batches: string[][] = [];
  for (let i = 0; i < keys.length; i += size) {
    batches.push(keys.slice(i, i + size));
  }
  return batches;
}

function collectKeyWithIndex(
  target: string[],
  removedSet: Set<string>,
  allKeysSet: Set<string>,
  family: string,
  bvid: string,
  dataKey: string
): void {
  if (!removedSet.has(dataKey)) {
    removedSet.add(dataKey);
    target.push(dataKey);
  }
  if (family && bvid) {
    const idxKey = buildLruIndexEntryKey({ family, bvid, cacheKey: dataKey });
    if (allKeysSet.has(idxKey) && !removedSet.has(idxKey)) {
      removedSet.add(idxKey);
      target.push(idxKey);
    }
  }
}

let inflightDefaultMigration: Promise<LegacyStorageMigrationResult> | null = null;

async function runMigration(
  options: LegacyStorageMigrationOptions
): Promise<LegacyStorageMigrationResult> {
  const storage = globalThis.chrome?.storage?.local;
  if (!storage) {
    return {
      skipped: true,
      completed: false,
      migratedArtifacts: 0,
      migratedSubtitles: 0,
      removedLegacyKeys: 0,
      failedKeys: []
    };
  }

  const store = options.store ?? defaultSubtitleIdbStore;
  const batchSize = Math.max(1, Math.floor(options.batchSize ?? DEFAULT_MIGRATION_BATCH_SIZE));
  const now = options.now ?? (() => Date.now());

  if (!options.force) {
    const metaDone = await store
      .getStoreMeta<{ version?: unknown }>(STORAGE_TO_IDB_MIGRATION_DONE_KEY)
      .catch(() => null);
    if (metaDone && Number(metaDone.version) >= 2) {
      return {
        skipped: true,
        completed: true,
        migratedArtifacts: 0,
        migratedSubtitles: 0,
        removedLegacyKeys: 0,
        failedKeys: []
      };
    }
    const marker = await storage.get(STORAGE_TO_IDB_MIGRATION_DONE_KEY);
    const done = marker?.[STORAGE_TO_IDB_MIGRATION_DONE_KEY];
    if (typeof done === "object" && done !== null && "version" in done && Number(done.version) >= 2) {
      await store.putStoreMeta(STORAGE_TO_IDB_MIGRATION_DONE_KEY, done).catch(() => {});
      return {
        skipped: true,
        completed: true,
        migratedArtifacts: 0,
        migratedSubtitles: 0,
        removedLegacyKeys: 0,
        failedKeys: []
      };
    }
  }

  const allKeys = await listStorageKeysByPrefix("");
  const allKeysSet = new Set(allKeys);

  const aiKeys: string[] = [];
  const subtitleKeys: string[] = [];
  const obsoleteRawKeys: string[] = [];

  for (const key of allKeys) {
    if (key.startsWith(LRU_INDEX_ENTRY_PREFIX) || key === LRU_MANIFEST_STORAGE_KEY) {
      continue;
    }
    if (parseAiArtifactKey(key)) {
      aiKeys.push(key);
    } else if (key.startsWith(SUBTITLE_CACHE_KEY_PREFIX)) {
      subtitleKeys.push(key);
    } else if (key.startsWith(LEGACY_RAW_PREFIX)) {
      obsoleteRawKeys.push(key);
    }
  }

  let migratedArtifacts = 0;
  let migratedSubtitles = 0;
  let removedLegacyKeys = 0;
  const failedKeys: string[] = [];
  const removedSet = new Set<string>();

  const dataKeys = [...aiKeys, ...subtitleKeys];
  for (const batch of chunkKeys(dataKeys, batchSize)) {
    const values = (await storage.get(batch)) || {};
    const keysToRemove: string[] = [];

    for (const key of batch) {
      const parsedAi = parseAiArtifactKey(key);
      if (parsedAi) {
        const aiVideoRef = fromLegacyVideoStoragePair({ bvid: parsedAi.bvid, cid: parsedAi.cid });
        const aiStorage = aiVideoRef ? toVideoStorageIdentity(aiVideoRef) : null;
        const aiBvid = aiStorage?.bvid || parsedAi.bvid;
        const aiCid = aiStorage?.cid || parsedAi.cid;
        const extracted = extractAiArtifactPayload(parsedAi.family, values[key]);
        if (extracted.valid) {
          const writeRes = await store.putAiArtifact({
            key,
            family: parsedAi.family,
            ...(aiVideoRef ? { videoRef: aiVideoRef } : {}),
            bvid: aiBvid,
            cid: aiCid,
            payload: extracted.payload,
            ...(extracted.timestamp !== undefined
              ? {
                  createdAt: extracted.timestamp,
                  updatedAt: extracted.timestamp,
                  lastUsedAt: extracted.timestamp
                }
              : {})
          });
          if (writeRes.ok) {
            migratedArtifacts += 1;
            collectKeyWithIndex(
              keysToRemove,
              removedSet,
              allKeysSet,
              parsedAi.family,
              aiBvid,
              key
            );
          } else {
            failedKeys.push(key);
          }
        } else {
          collectKeyWithIndex(
            keysToRemove,
            removedSet,
            allKeysSet,
            parsedAi.family,
            aiBvid,
            key
          );
        }
        continue;
      }

      if (key.startsWith(SUBTITLE_CACHE_KEY_PREFIX)) {
        const parsedSub = parseSubtitleCacheKey(key);
        const rawEntry = values[key];
        const body =
          typeof rawEntry === "object" && rawEntry !== null && "body" in rawEntry
            ? rawEntry.body
            : undefined;
        if (parsedSub && Array.isArray(body) && body.length > 0) {
          const subVideoRef = fromLegacyVideoStoragePair({ bvid: parsedSub.bvid, cid: parsedSub.cid });
          const subStorage = subVideoRef ? toVideoStorageIdentity(subVideoRef) : null;
          const subBvid = subStorage?.bvid || parsedSub.bvid;
          const subCid = subStorage?.cid || parsedSub.cid;
          const writeRes =
            parsedSub.kind === "translated"
              ? await store.upsertTranslatedTrack({
                  ...(subVideoRef ? { videoRef: subVideoRef } : {}),
                  bvid: subBvid,
                  cid: subCid,
                  sourceTrackKey: parsedSub.sourceTrackKey,
                  targetLang: parsedSub.targetLang,
                  translationSig: "legacy",
                  items: sanitizeTranslatedItems(body)
                })
              : await store.putRawTrack({
                  ...(subVideoRef ? { videoRef: subVideoRef } : {}),
                  bvid: subBvid,
                  cid: subCid,
                  trackKey: parsedSub.trackKey,
                  items: sanitizeMonolingualItems(body)
                });
          if (writeRes.ok) {
            migratedSubtitles += 1;
            collectKeyWithIndex(
              keysToRemove,
              removedSet,
              allKeysSet,
              SUBTITLE_CACHE_KEY_PREFIX,
              subBvid,
              key
            );
          } else {
            failedKeys.push(key);
          }
        } else {
          const bvid = parseBvidFromCacheKey(key, SUBTITLE_CACHE_KEY_PREFIX);
          collectKeyWithIndex(
            keysToRemove,
            removedSet,
            allKeysSet,
            SUBTITLE_CACHE_KEY_PREFIX,
            bvid,
            key
          );
        }
      }
    }

    if (keysToRemove.length > 0) {
      await storage.remove(keysToRemove);
      removedLegacyKeys += keysToRemove.length;
    }
  }

  for (const batch of chunkKeys(obsoleteRawKeys, batchSize)) {
    const keysToRemove: string[] = [];
    for (const key of batch) {
      const bvid = parseBvidFromCacheKey(key, LEGACY_RAW_PREFIX);
      collectKeyWithIndex(keysToRemove, removedSet, allKeysSet, LEGACY_RAW_PREFIX, bvid, key);
    }
    if (keysToRemove.length > 0) {
      await storage.remove(keysToRemove);
      removedLegacyKeys += keysToRemove.length;
    }
  }

  if (failedKeys.length > 0) {
    return {
      skipped: false,
      completed: false,
      migratedArtifacts,
      migratedSubtitles,
      removedLegacyKeys,
      failedKeys
    };
  }

  const retiredIndexPrefixes = CACHE_FAMILIES.map(
    (family) => `${LRU_INDEX_ENTRY_PREFIX}${family}:`
  );
  const orphanIndexKeys = allKeys.filter(
    (key) =>
      !removedSet.has(key) &&
      retiredIndexPrefixes.some((prefix) => key.startsWith(prefix))
  );
  for (const batch of chunkKeys(orphanIndexKeys, batchSize)) {
    await storage.remove(batch);
    removedLegacyKeys += batch.length;
  }

  if (allKeysSet.has(LRU_MANIFEST_STORAGE_KEY)) {
    const manifestWrap = (await storage.get(LRU_MANIFEST_STORAGE_KEY)) || {};
    const manifest = manifestWrap[LRU_MANIFEST_STORAGE_KEY];
    if (isPlainRecord(manifest)) {
      const remaining: Record<string, unknown> = {};
      const retiredSet = new Set<string>(CACHE_FAMILIES);
      for (const [family, value] of Object.entries(manifest)) {
        if (!retiredSet.has(family)) {
          remaining[family] = value;
        }
      }
      if (Object.keys(remaining).length === 0) {
        await storage.remove(LRU_MANIFEST_STORAGE_KEY);
        removedLegacyKeys += 1;
      } else {
        await storage.set({ [LRU_MANIFEST_STORAGE_KEY]: remaining });
      }
    } else {
      await storage.remove(LRU_MANIFEST_STORAGE_KEY);
      removedLegacyKeys += 1;
    }
  }

  const donePayload = {
    version: 2,
    completedAt: now()
  };
  await store.putStoreMeta(STORAGE_TO_IDB_MIGRATION_DONE_KEY, donePayload).catch(() => {});
  await storage.set({
    [STORAGE_TO_IDB_MIGRATION_DONE_KEY]: donePayload
  });

  return {
    skipped: false,
    completed: true,
    migratedArtifacts,
    migratedSubtitles,
    removedLegacyKeys,
    failedKeys: []
  };
}

export async function migrateLegacyLocalStorageToIdb(
  options: LegacyStorageMigrationOptions = {}
): Promise<LegacyStorageMigrationResult> {
  const isDefaultCall = !options.store && !options.force && options.batchSize === undefined && !options.now;
  if (isDefaultCall && inflightDefaultMigration) {
    return inflightDefaultMigration;
  }
  const promise = runMigration(options);
  if (isDefaultCall) {
    inflightDefaultMigration = promise;
    try {
      return await promise;
    } finally {
      if (inflightDefaultMigration === promise) {
        inflightDefaultMigration = null;
      }
    }
  }
  return promise;
}
