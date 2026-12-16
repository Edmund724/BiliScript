import {
  CacheWriteError,
  buildLruIndexEntryKey,
  listStorageKeysByPrefix,
  type CacheFamilyKeyFields,
  type CacheSaveResult
} from "../core/cache-lru.js";
import { formatAiArtifactCacheKey } from "@biliscript/core/ai/segment-cache-key-fields";
import type { SourceKey } from "@biliscript/core/shared/brand";
import type { SiteId } from "@biliscript/reader/shared/site";
import {
  fromLegacyVideoStoragePair,
  toVideoStorageIdentity,
  type VideoRef
} from "@biliscript/core/shared/video-ref";
import {
  parseAiArtifactKey,
  resolveVideoStorageIdentity,
  type AiArtifactFamily,
  type SubtitleIdbStore
} from "./idb-leaf.js";
import { isLegacyLocalMigrationDone, registerSubtitleStoreResetHookForTests } from "./direct-store.js";

export interface AiArtifactKeyFields extends CacheFamilyKeyFields {
  site?: SiteId | unknown;
  videoRef?: VideoRef;
}

export interface AiArtifactTargetMeta {
  videoRef?: VideoRef;
  bvid?: unknown;
  cid?: unknown;
  site?: SiteId | unknown;
}

export interface AiArtifactPrefixEntry<TValue> {
  key: string;
  payload: TValue;
  updatedAt: number;
}

export interface AiArtifactFamilyClient<TValue> {
  readonly prefix: AiArtifactFamily;
  key(fields: AiArtifactKeyFields, tail: unknown): string;
  load(key: string): Promise<TValue | null>;
  loadMany(keys: string[]): Promise<Array<TValue | null>>;
  loadByPrefix(
    bvid: string,
    keyPrefix: string,
    site?: SiteId | unknown
  ): Promise<Array<AiArtifactPrefixEntry<TValue>>>;
  save(key: string, value: TValue, meta?: AiArtifactTargetMeta): Promise<CacheSaveResult>;
  remove(key: string, meta?: AiArtifactTargetMeta): Promise<void>;
}

export interface AiArtifactBatchSpec<TValue = unknown> {
  key: string;
  family: AiArtifactFamily;
  payloadField: string;
  videoRef?: VideoRef;
  bvid?: string;
  cid?: string;
  site?: SiteId | unknown;
  validate: (value: unknown) => value is TValue;
}

export interface AiArtifactFamilyCoreOptions<TValue> {
  family: AiArtifactFamily;
  payloadField: string;
  toSourceKey: (subtitleId: unknown, subtitleUrl: unknown, lang: unknown) => SourceKey | string;
  validate: (value: unknown) => value is TValue;
  logFailure?: (info: { key: string; error: unknown }) => void;
  getStore: () => SubtitleIdbStore;
}

const MAX_REMEMBERED_KEY_META = 256;
const generatedKeyMeta = new Map<string, { bvid: string; cid: string }>();

registerSubtitleStoreResetHookForTests(() => {
  generatedKeyMeta.clear();
});

function rememberGeneratedKeyMeta(key: string, meta: { bvid: string; cid: string }): void {
  if (!key || !meta.bvid) {
    return;
  }
  if (generatedKeyMeta.has(key)) {
    generatedKeyMeta.delete(key);
  }
  generatedKeyMeta.set(key, meta);
  while (generatedKeyMeta.size > MAX_REMEMBERED_KEY_META) {
    const oldest = generatedKeyMeta.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    generatedKeyMeta.delete(oldest);
  }
}

function resolveArtifactWriteTarget(
  key: string,
  meta?: AiArtifactTargetMeta
): { bvid: string; cid: string } {
  if (meta?.videoRef) {
    const resolved = toVideoStorageIdentity(meta.videoRef);
    return { bvid: resolved.bvid, cid: resolved.cid };
  }
  const rawMetaBvid = String(meta?.bvid ?? "").trim();
  if (rawMetaBvid) {
    const resolved = resolveVideoStorageIdentity(rawMetaBvid, meta?.cid, meta?.site);
    return { bvid: resolved.bvid, cid: resolved.cid };
  }
  const remembered = generatedKeyMeta.get(key);
  if (remembered) {
    return remembered;
  }
  const parsed = parseAiArtifactKey(key);
  if (!parsed?.bvid) {
    return { bvid: "", cid: "" };
  }
  const resolved = resolveVideoStorageIdentity(parsed.bvid, parsed.cid, meta?.site);
  return { bvid: resolved.bvid, cid: resolved.cid };
}

function readLegacyEnvelope<TValue>(
  envelope: unknown,
  payloadField: string,
  validate: (value: unknown) => value is TValue
): { value: TValue; timestamp?: number } | null {
  if (typeof envelope !== "object" || envelope === null || Array.isArray(envelope)) {
    return null;
  }
  const value: unknown = Object.hasOwn(envelope, payloadField)
    ? Reflect.get(envelope, payloadField)
    : undefined;
  if (value === undefined || value === null || !validate(value)) {
    return null;
  }
  const rawTsValue: unknown = Object.hasOwn(envelope, "timestamp")
    ? Reflect.get(envelope, "timestamp")
    : undefined;
  const rawTs = Number(rawTsValue);
  const timestamp = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : undefined;
  return timestamp !== undefined ? { value, timestamp } : { value };
}

function legacyCleanupKeys(family: AiArtifactFamily, key: string, bvid: string): string[] {
  return bvid ? [key, buildLruIndexEntryKey({ family, bvid, cacheKey: key })] : [key];
}

async function tryWriteArtifactToIdb(
  store: SubtitleIdbStore,
  family: AiArtifactFamily,
  key: string,
  payload: unknown,
  timestamp?: number,
  meta?: AiArtifactTargetMeta
): Promise<{ ok: boolean; bvid: string }> {
  const { bvid, cid } = resolveArtifactWriteTarget(key, meta);
  if (!bvid) {
    return { ok: false, bvid: "" };
  }
  try {
    const res = await store.putAiArtifact({
      key,
      family,
      bvid,
      cid,
      payload,
      ...(timestamp !== undefined ? { createdAt: timestamp, updatedAt: timestamp } : {})
    });
    return { ok: res.ok === true, bvid };
  } catch {
    return { ok: false, bvid };
  }
}

async function removeLegacyKeysSafe(keys: string[]): Promise<void> {
  if (keys.length === 0 || !globalThis.chrome?.storage?.local) {
    return;
  }
  try {
    await chrome.storage.local.remove(keys);
  } catch {
  }
}

export async function loadAiArtifactsBatchWithStore<TValue = unknown>(
  specs: readonly AiArtifactBatchSpec<TValue>[],
  store: SubtitleIdbStore
): Promise<Array<TValue | null>> {
  const first = specs[0];
  if (!first) return [];
  const keys = specs.map((spec) => spec.key);
  const hits = await (keys.length === 1
    ? store.getAiArtifact(first.key).then((hit) => [hit])
    : store.getAiArtifactsMany(keys)
  ).catch(() => []);
  const misses: Array<{ index: number; spec: AiArtifactBatchSpec<TValue> }> = [];
  const results = specs.map<TValue | null>((spec, index) => {
    const value = hits[index]?.payload;
    if (value != null && spec.validate(value)) return value;
    misses.push({ index, spec });
    return null;
  });

  if (!misses.length || !globalThis.chrome?.storage?.local || await isLegacyLocalMigrationDone(store)) {
    return results;
  }

  try {
    const missedKeys = misses.map(({ spec }) => spec.key);
    const legacyStored = (await chrome.storage.local.get(missedKeys)) || {};
    const keysToRemove: string[] = [];

    for (const { index, spec } of misses) {
      const extracted = readLegacyEnvelope(legacyStored[spec.key], spec.payloadField, spec.validate);
      if (!extracted) {
        continue;
      }
      const migrated = await tryWriteArtifactToIdb(
        store,
        spec.family,
        spec.key,
        extracted.value,
        extracted.timestamp,
        spec
      );
      if (migrated.ok) {
        keysToRemove.push(...legacyCleanupKeys(spec.family, spec.key, migrated.bvid));
      }
      results[index] = extracted.value;
    }

    if (keysToRemove.length > 0) {
      await removeLegacyKeysSafe(keysToRemove);
    }
  } catch {
  }

  return results;
}

export function createAiArtifactFamilyWithStore<TValue>(
  options: AiArtifactFamilyCoreOptions<TValue>
): AiArtifactFamilyClient<TValue> {
  const { family, payloadField, toSourceKey, validate, logFailure, getStore } = options;

  function loadMany(keys: string[]) {
    return loadAiArtifactsBatchWithStore(
      keys.map((key) => ({ key, family, payloadField, validate })),
      getStore()
    );
  }

  return {
    prefix: family,

    key(fields, tail) {
      const resolved = fields.videoRef
        ? toVideoStorageIdentity(fields.videoRef)
        : resolveVideoStorageIdentity(fields.bvid, fields.cid, fields.site);
      const sourceKey = toSourceKey(fields.subtitleId, fields.subtitleUrl, fields.lang);
      const builtKey = formatAiArtifactCacheKey(
        family,
        resolved.bvid,
        resolved.cid,
        sourceKey,
        tail
      );
      rememberGeneratedKeyMeta(builtKey, { bvid: resolved.bvid, cid: resolved.cid });
      return builtKey;
    },

    async load(key) {
      const cleanKey = String(key || "").trim();
      return cleanKey ? (await loadMany([cleanKey]))[0] ?? null : null;
    },

    loadMany(keys) {
      return loadMany((Array.isArray(keys) ? keys : []).filter((key) => typeof key === "string" && key !== ""));
    },

    async loadByPrefix(bvid, keyPrefix, site) {
      const rawBvid = String(bvid || "").trim();
      const prefix = String(keyPrefix || "");
      if (!rawBvid || !prefix) {
        return [];
      }
      const parsedPrefix = parseAiArtifactKey(prefix);
      const prefixRef = parsedPrefix
        ? fromLegacyVideoStoragePair({ bvid: parsedPrefix.bvid, cid: parsedPrefix.cid })
        : null;
      const effectiveSite =
        site !== undefined && site !== null && String(site).trim() !== ""
          ? site
          : prefixRef?.site;
      const resolved = resolveVideoStorageIdentity(rawBvid, undefined, effectiveSite);
      const cleanBvid = resolved.bvid;

      const store = getStore();
      const byKey = new Map<string, AiArtifactPrefixEntry<TValue>>();

      try {
        const idbRecords = await store.listAiArtifactsByFamilyBvid(family, cleanBvid, prefix);
        for (const record of idbRecords) {
          if (record.payload != null && validate(record.payload)) {
            byKey.set(record.key, {
              key: record.key,
              payload: record.payload,
              updatedAt: record.updatedAt
            });
          }
        }
      } catch {
      }

      if (globalThis.chrome?.storage?.local && !(await isLegacyLocalMigrationDone(store))) {
        try {
          const matchedLegacyKeys = (await listStorageKeysByPrefix(prefix)).filter((k) =>
            k.startsWith(prefix)
          );
          if (matchedLegacyKeys.length > 0) {
            const legacyItems = (await chrome.storage.local.get(matchedLegacyKeys)) || {};
            const keysToRemove: string[] = [];
            for (const legacyKey of matchedLegacyKeys) {
              const extracted = readLegacyEnvelope<TValue>(
                legacyItems[legacyKey],
                payloadField,
                validate
              );
              if (!extracted) {
                continue;
              }
              if (byKey.has(legacyKey)) {
                keysToRemove.push(...legacyCleanupKeys(family, legacyKey, cleanBvid));
                continue;
              }
              const migrated = await tryWriteArtifactToIdb(
                store,
                family,
                legacyKey,
                extracted.value,
                extracted.timestamp,
                {
                  bvid: cleanBvid,
                  cid: parsedPrefix?.cid || resolved.cid,
                  site: resolved.site
                }
              );
              if (migrated.ok) {
                keysToRemove.push(...legacyCleanupKeys(family, legacyKey, migrated.bvid || cleanBvid));
              }
              byKey.set(legacyKey, {
                key: legacyKey,
                payload: extracted.value,
                updatedAt: extracted.timestamp ?? 0
              });
            }
            if (keysToRemove.length > 0) {
              await removeLegacyKeysSafe(keysToRemove);
            }
          }
        } catch {
        }
      }

      return Array.from(byKey.values());
    },

    async save(key, value, meta) {
      const cleanKey = String(key || "").trim();
      const { bvid, cid } = resolveArtifactWriteTarget(cleanKey, meta);
      try {
        const res = await getStore().putAiArtifact({
          key: cleanKey,
          family,
          bvid,
          cid,
          payload: value
        });
        if (res.ok) {
          return { ok: true };
        }
        const err = new CacheWriteError(res.error?.message || "写入 AI 产物缓存失败", res.error);
        logFailure?.({ key: cleanKey, error: err.message });
        return { ok: false, error: err };
      } catch (error) {
        const err = new CacheWriteError(error instanceof Error ? error.message : String(error), error);
        logFailure?.({ key: cleanKey, error: err.message });
        return { ok: false, error: err };
      }
    },

    async remove(key, meta) {
      const cleanKey = String(key || "").trim();
      if (!cleanKey) {
        return;
      }
      const store = getStore();
      try {
        await store.deleteAiArtifact(cleanKey);
      } catch {
      }
      if (!globalThis.chrome?.storage?.local || await isLegacyLocalMigrationDone(store)) return;
      const { bvid } = resolveArtifactWriteTarget(cleanKey, meta);
      await removeLegacyKeysSafe(legacyCleanupKeys(family, cleanKey, bvid));
    }
  };
}
