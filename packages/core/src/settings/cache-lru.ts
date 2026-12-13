import { DANMAKU_DIGEST_CACHE_PREFIX } from "../shared/danmaku-digest.js";
import {
  DEFAULT_CACHE_LRU_MAX_BYTES,
  type ActiveClipEvictionLease,
  type CacheEntryMetadata,
  type CacheEvictionReport,
  type CacheWriteOptions,
  type StoragePort,
  type StorageScope
} from "../ports/storage.js";

export {
  DEFAULT_CACHE_LRU_MAX_BYTES,
  type ActiveClipEvictionLease,
  type CacheEntryMetadata,
  type CacheEvictionReport,
  type CacheWriteOptions
};

export const LRU_MANIFEST_STORAGE_KEY = "biliscript_cache_lru_index";
export const LRU_INDEX_ENTRY_PREFIX = "biliscript_cache_lru_index:";

export interface LruIndexEntryKeyArgs {
  family: string;
  bvid: string;
  cacheKey: string;
}

export function buildLruIndexEntryKey({ family, bvid, cacheKey }: LruIndexEntryKeyArgs): string {
  return `${LRU_INDEX_ENTRY_PREFIX}${family}:${bvid}:${cacheKey}`;
}

export const CACHE_FAMILIES = [
  "biliscript_lvs_raw_",
  "biliscript_lvs_summary_",
  "biliscript_subtitle_cache_",
  "biliscript_lvs_analysis_",
  "biliscript_lvs_analysis_final_",
  "biliscript_lvs_l1_index_",
  DANMAKU_DIGEST_CACHE_PREFIX
];

export interface EvictionResult {
  ok: true;
}

export interface EvictionFailure {
  ok: false;
  error: CacheWriteError;
}

export class CacheWriteError extends Error {
  override cause?: unknown;
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "CacheWriteError";
    if (cause !== undefined) {
      this.cause = cause;
    }
  }
}

export function parseBvidFromCacheKey(key: unknown, familyPrefix = ""): string {
  let rest = String(key == null ? "" : key);
  if (familyPrefix && rest.startsWith(familyPrefix)) {
    rest = rest.slice(familyPrefix.length);
  }
  const cut = rest.indexOf("_");
  return cut === -1 ? rest : rest.slice(0, cut);
}

export type CacheSaveResult = EvictionResult | EvictionFailure;

export interface CacheFamilyKeyFields {
  bvid?: unknown;
  cid?: unknown;
  subtitleId?: unknown;
  subtitleUrl?: unknown;
  lang?: unknown;
}

const utf8Encoder = new TextEncoder();

export function estimateCacheEntryBytes(value: unknown): number {
  if (value === undefined || value === null) {
    return 0;
  }
  if (typeof value === "string") {
    return utf8Encoder.encode(value).byteLength;
  }
  if (value instanceof Uint8Array) {
    return value.byteLength;
  }
  if (ArrayBuffer.isView(value)) {
    return value.byteLength;
  }
  if (value instanceof ArrayBuffer) {
    return value.byteLength;
  }
  try {
    const serialized = JSON.stringify(value);
    return typeof serialized === "string" ? utf8Encoder.encode(serialized).byteLength : 0;
  } catch {
    return utf8Encoder.encode(String(value)).byteLength;
  }
}

export function normalizeCacheBudgetBytes(
  maxBytes: number | undefined,
  fallback: number = DEFAULT_CACHE_LRU_MAX_BYTES
): number {
  if (typeof maxBytes !== "number" || !Number.isFinite(maxBytes)) {
    return Math.max(0, Math.floor(fallback));
  }
  return Math.max(0, Math.floor(maxBytes));
}

export function normalizeClipKey(clipKey: unknown): string {
  return String(clipKey ?? "").trim();
}

export function isClipEvictionProtected(
  protectedClipKeys: ReadonlySet<string>,
  clipKey: string
): boolean {
  const normalized = normalizeClipKey(clipKey);
  return Boolean(normalized) && protectedClipKeys.has(normalized);
}

export interface ActiveClipEvictionLockRegistry {
  acquire(clipKey: string): ActiveClipEvictionLease;
  isProtected(clipKey: string): boolean;
  getActiveClipKeys(): ReadonlySet<string>;
  getLeaseCount(clipKey: string): number;
  clear(): void;
}

export function createActiveClipEvictionLockRegistry(): ActiveClipEvictionLockRegistry {
  const refCounts = new Map<string, number>();

  function acquire(rawClipKey: string): ActiveClipEvictionLease {
    const clipKey = normalizeClipKey(rawClipKey);
    let released = false;
    if (clipKey) {
      refCounts.set(clipKey, (refCounts.get(clipKey) ?? 0) + 1);
    }
    return {
      clipKey,
      release(): void {
        if (released) {
          return;
        }
        released = true;
        if (!clipKey) {
          return;
        }
        const current = refCounts.get(clipKey) ?? 0;
        if (current <= 1) {
          refCounts.delete(clipKey);
        } else {
          refCounts.set(clipKey, current - 1);
        }
      }
    };
  }

  function isProtected(clipKey: string): boolean {
    const normalized = normalizeClipKey(clipKey);
    return Boolean(normalized) && (refCounts.get(normalized) ?? 0) > 0;
  }

  function getActiveClipKeys(): ReadonlySet<string> {
    return new Set(refCounts.keys());
  }

  function getLeaseCount(clipKey: string): number {
    const normalized = normalizeClipKey(clipKey);
    return normalized ? (refCounts.get(normalized) ?? 0) : 0;
  }

  function clear(): void {
    refCounts.clear();
  }

  return {
    acquire,
    isProtected,
    getActiveClipKeys,
    getLeaseCount,
    clear
  };
}

export async function withActiveClipEvictionLock<T>(
  port: Pick<StoragePort, "acquireActiveClipLock">,
  clipKey: string,
  task: () => Promise<T>
): Promise<T> {
  const lease = port.acquireActiveClipLock(clipKey);
  try {
    return await task();
  } finally {
    lease.release();
  }
}

export interface PlanCacheEvictionOptions {
  readonly maxBytes?: number;
  readonly protectedClipKeys?: ReadonlySet<string>;
}

export interface CacheEvictionPlan extends CacheEvictionReport {
  readonly evictedEntries: readonly CacheEntryMetadata[];
  readonly skippedProtectedEntries: readonly CacheEntryMetadata[];
  readonly overBudgetWithProtectedOnly: boolean;
}

function compareLruEntryAsc(a: CacheEntryMetadata, b: CacheEntryMetadata): number {
  if (a.lastUsedAtMs !== b.lastUsedAtMs) {
    return a.lastUsedAtMs - b.lastUsedAtMs;
  }
  if (a.updatedAtMs !== b.updatedAtMs) {
    return a.updatedAtMs - b.updatedAtMs;
  }
  return a.key.localeCompare(b.key);
}

function cloneEntryMetadata(entry: CacheEntryMetadata): CacheEntryMetadata {
  return {
    key: entry.key,
    family: entry.family,
    clipKey: entry.clipKey,
    bytes: Math.max(0, Math.floor(Number(entry.bytes) || 0)),
    updatedAtMs: Math.max(0, Math.floor(Number(entry.updatedAtMs) || 0)),
    lastUsedAtMs: Math.max(0, Math.floor(Number(entry.lastUsedAtMs) || 0))
  };
}

export function computeCacheTotalBytes(
  entries: readonly CacheEntryMetadata[],
  family?: string
): number {
  const filterFamily = typeof family === "string" ? family.trim() : "";
  let total = 0;
  for (const entry of entries) {
    if (filterFamily && entry.family !== filterFamily) {
      continue;
    }
    total += Math.max(0, Math.floor(Number(entry.bytes) || 0));
  }
  return total;
}

export interface CacheEntryReadOnlyFilter {
  readonly family?: string;
  readonly clipKey?: string;
}

export function queryCacheEntriesReadOnly(
  entries: readonly CacheEntryMetadata[],
  filter?: CacheEntryReadOnlyFilter
): readonly CacheEntryMetadata[] {
  const filterFamily = typeof filter?.family === "string" ? filter.family.trim() : "";
  const filterClipKey = normalizeClipKey(filter?.clipKey);
  const matched: CacheEntryMetadata[] = [];
  for (const entry of entries) {
    if (filterFamily && entry.family !== filterFamily) {
      continue;
    }
    if (filterClipKey && normalizeClipKey(entry.clipKey) !== filterClipKey) {
      continue;
    }
    matched.push(cloneEntryMetadata(entry));
  }
  matched.sort((a, b) => compareLruEntryAsc(b, a));
  return matched;
}

export function planCacheEviction(
  entries: readonly CacheEntryMetadata[],
  options: PlanCacheEvictionOptions = {}
): CacheEvictionPlan {
  const maxBytes = normalizeCacheBudgetBytes(options.maxBytes, DEFAULT_CACHE_LRU_MAX_BYTES);
  const protectedSet = options.protectedClipKeys ?? new Set<string>();
  const normalized = entries.map(cloneEntryMetadata);
  const totalBytes = computeCacheTotalBytes(normalized);
  const protectedList = [...protectedSet].filter(Boolean).sort();

  if (totalBytes <= maxBytes) {
    return {
      evictedEntries: [],
      evictedKeys: [],
      skippedProtectedEntries: [],
      freedBytes: 0,
      remainingBytes: totalBytes,
      protectedClipKeys: protectedList,
      overBudgetWithProtectedOnly: false
    };
  }

  const ordered = [...normalized].sort(compareLruEntryAsc);
  const evictedEntries: CacheEntryMetadata[] = [];
  const skippedProtectedEntries: CacheEntryMetadata[] = [];
  let remainingBytes = totalBytes;
  let freedBytes = 0;

  for (const entry of ordered) {
    if (remainingBytes <= maxBytes) {
      break;
    }
    if (isClipEvictionProtected(protectedSet, entry.clipKey)) {
      skippedProtectedEntries.push(entry);
      continue;
    }
    evictedEntries.push(entry);
    remainingBytes = Math.max(0, remainingBytes - entry.bytes);
    freedBytes += entry.bytes;
  }

  return {
    evictedEntries,
    evictedKeys: evictedEntries.map((entry) => entry.key),
    skippedProtectedEntries,
    freedBytes,
    remainingBytes,
    protectedClipKeys: protectedList,
    overBudgetWithProtectedOnly: remainingBytes > maxBytes
  };
}

export interface CacheLruBackingRecord {
  readonly value: unknown;
  readonly metadata: CacheEntryMetadata;
}

export interface CacheLruBackingStore {
  getRecord(key: string): Promise<CacheLruBackingRecord | undefined>;
  putRecord(key: string, record: CacheLruBackingRecord): Promise<void>;
  deleteRecords(keys: readonly string[]): Promise<void>;
  listMetadata(): Promise<readonly CacheEntryMetadata[]>;
  getMetadata?(key: string): Promise<CacheEntryMetadata | undefined>;
  updateMetadata?(key: string, metadata: CacheEntryMetadata): Promise<void>;
}

export interface CacheLruStoreOptions {
  readonly defaultMaxBytes?: number;
  readonly autoEvictOnWrite?: boolean;
  readonly now?: () => number;
  readonly lockRegistry?: ActiveClipEvictionLockRegistry;
}

export interface CacheLruStore {
  writeCacheEntry(key: string, value: unknown, options: CacheWriteOptions): Promise<CacheEntryMetadata>;
  readCacheEntryReadOnly(key: string): Promise<unknown>;
  getCacheEntryMetadata(key: string): Promise<CacheEntryMetadata | undefined>;
  touchCacheEntry(key: string, nowMs?: number): Promise<boolean>;
  removeCacheEntries(keys: string | readonly string[]): Promise<void>;
  listCacheEntries(family?: string): Promise<readonly CacheEntryMetadata[]>;
  getCacheTotalBytes(family?: string): Promise<number>;
  acquireActiveClipLock(clipKey: string): ActiveClipEvictionLease;
  getActiveClipKeys(): ReadonlySet<string>;
  evictCacheToBudget(maxBytes?: number): Promise<CacheEvictionReport>;
}

export function createInMemoryCacheLruBackingStore(): CacheLruBackingStore {
  const records = new Map<string, CacheLruBackingRecord>();
  return {
    async getRecord(key: string): Promise<CacheLruBackingRecord | undefined> {
      const record = records.get(key);
      if (!record) {
        return undefined;
      }
      return {
        value: record.value,
        metadata: cloneEntryMetadata(record.metadata)
      };
    },
    async putRecord(key: string, record: CacheLruBackingRecord): Promise<void> {
      records.set(key, {
        value: record.value,
        metadata: cloneEntryMetadata(record.metadata)
      });
    },
    async deleteRecords(keys: readonly string[]): Promise<void> {
      for (const key of keys) {
        records.delete(key);
      }
    },
    async listMetadata(): Promise<readonly CacheEntryMetadata[]> {
      return [...records.values()].map((record) => cloneEntryMetadata(record.metadata));
    }
  };
}

export function createCacheLruStore(
  backing: CacheLruBackingStore = createInMemoryCacheLruBackingStore(),
  options: CacheLruStoreOptions = {}
): CacheLruStore {
  const defaultMaxBytes = normalizeCacheBudgetBytes(
    options.defaultMaxBytes,
    DEFAULT_CACHE_LRU_MAX_BYTES
  );
  const autoEvictOnWrite = options.autoEvictOnWrite !== false;
  const now = options.now ?? (() => Date.now());
  const locks = options.lockRegistry ?? createActiveClipEvictionLockRegistry();

  async function evictCacheToBudget(maxBytes: number = defaultMaxBytes): Promise<CacheEvictionReport> {
    const entries = await backing.listMetadata();
    const plan = planCacheEviction(entries, {
      maxBytes,
      protectedClipKeys: locks.getActiveClipKeys()
    });
    if (plan.evictedKeys.length > 0) {
      await backing.deleteRecords(plan.evictedKeys);
    }
    return {
      evictedKeys: plan.evictedKeys,
      freedBytes: plan.freedBytes,
      remainingBytes: plan.remainingBytes,
      protectedClipKeys: plan.protectedClipKeys
    };
  }

  async function writeCacheEntry(
    key: string,
    value: unknown,
    writeOptions: CacheWriteOptions
  ): Promise<CacheEntryMetadata> {
    const cleanKey = String(key || "").trim();
    if (!cleanKey) {
      throw new CacheWriteError("缓存键不能为空");
    }
    const timestamp =
      typeof writeOptions.nowMs === "number" && Number.isFinite(writeOptions.nowMs)
        ? Math.max(0, Math.floor(writeOptions.nowMs))
        : Math.max(0, Math.floor(now()));
    const bytes =
      typeof writeOptions.bytes === "number" && Number.isFinite(writeOptions.bytes)
        ? Math.max(0, Math.floor(writeOptions.bytes))
        : estimateCacheEntryBytes(value);
    const metadata: CacheEntryMetadata = {
      key: cleanKey,
      family: String(writeOptions.family || "").trim(),
      clipKey: normalizeClipKey(writeOptions.clipKey),
      bytes,
      updatedAtMs: timestamp,
      lastUsedAtMs: timestamp
    };
    try {
      await backing.putRecord(cleanKey, { value, metadata });
    } catch (error) {
      throw new CacheWriteError("缓存写入失败", error);
    }
    if (autoEvictOnWrite) {
      await evictCacheToBudget(defaultMaxBytes);
    }
    return cloneEntryMetadata(metadata);
  }

  async function readCacheEntryReadOnly(key: string): Promise<unknown> {
    const record = await backing.getRecord(key);
    return record ? record.value : undefined;
  }

  async function getCacheEntryMetadata(key: string): Promise<CacheEntryMetadata | undefined> {
    if (typeof backing.getMetadata === "function") {
      const metadata = await backing.getMetadata(key);
      return metadata ? cloneEntryMetadata(metadata) : undefined;
    }
    const record = await backing.getRecord(key);
    return record ? cloneEntryMetadata(record.metadata) : undefined;
  }

  async function touchCacheEntry(key: string, nowMs?: number): Promise<boolean> {
    const timestamp =
      typeof nowMs === "number" && Number.isFinite(nowMs)
        ? Math.max(0, Math.floor(nowMs))
        : Math.max(0, Math.floor(now()));
    if (typeof backing.updateMetadata === "function") {
      const existingMetadata =
        typeof backing.getMetadata === "function"
          ? await backing.getMetadata(key)
          : (await backing.getRecord(key))?.metadata;
      if (!existingMetadata) {
        return false;
      }
      const nextMetadata: CacheEntryMetadata = {
        ...cloneEntryMetadata(existingMetadata),
        lastUsedAtMs: Math.max(existingMetadata.lastUsedAtMs, timestamp)
      };
      await backing.updateMetadata(key, nextMetadata);
      return true;
    }
    const record = await backing.getRecord(key);
    if (!record) {
      return false;
    }
    const nextMetadata: CacheEntryMetadata = {
      ...record.metadata,
      lastUsedAtMs: Math.max(record.metadata.lastUsedAtMs, timestamp)
    };
    await backing.putRecord(key, {
      value: record.value,
      metadata: nextMetadata
    });
    return true;
  }

  async function removeCacheEntries(keys: string | readonly string[]): Promise<void> {
    const list = typeof keys === "string" ? [keys] : [...keys];
    if (list.length > 0) {
      await backing.deleteRecords(list);
    }
  }

  async function listCacheEntries(family?: string): Promise<readonly CacheEntryMetadata[]> {
    const entries = await backing.listMetadata();
    return queryCacheEntriesReadOnly(entries, family !== undefined ? { family } : undefined);
  }

  async function getCacheTotalBytes(family?: string): Promise<number> {
    const entries = await backing.listMetadata();
    return computeCacheTotalBytes(entries, family);
  }

  return {
    writeCacheEntry,
    readCacheEntryReadOnly,
    getCacheEntryMetadata,
    touchCacheEntry,
    removeCacheEntries,
    listCacheEntries,
    getCacheTotalBytes,
    acquireActiveClipLock: (clipKey: string) => locks.acquire(clipKey),
    getActiveClipKeys: () => locks.getActiveClipKeys(),
    evictCacheToBudget
  };
}

export async function listStorageKeysByPrefixFromPort(
  storage: Pick<StoragePort, "listKeys">,
  keyPrefix = "",
  scope: StorageScope = "local"
): Promise<string[]> {
  const prefix = typeof keyPrefix === "string" ? keyPrefix : "";
  const keys = await storage.listKeys(scope, prefix || undefined);
  return prefix ? keys.filter((key) => key.startsWith(prefix)) : [...keys];
}
