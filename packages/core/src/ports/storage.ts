export const DEFAULT_CACHE_LRU_MAX_BYTES = 100 * 1024 * 1024;

export type StorageScope = "sync" | "local" | "cache" | "user-asset";

export interface CacheEntryMetadata {
  readonly key: string;
  readonly family: string;
  readonly clipKey: string;
  readonly bytes: number;
  readonly updatedAtMs: number;
  readonly lastUsedAtMs: number;
}

export interface CacheWriteOptions {
  readonly family: string;
  readonly clipKey: string;
  readonly bytes?: number;
  readonly nowMs?: number;
}

export interface CacheEvictionReport {
  readonly evictedKeys: readonly string[];
  readonly freedBytes: number;
  readonly remainingBytes: number;
  readonly protectedClipKeys: readonly string[];
}

export interface ActiveClipEvictionLease {
  readonly clipKey: string;
  release(): void;
}

export interface StorageChangeEvent {
  readonly scope: StorageScope;
  readonly changedKeys: readonly string[];
}

export type StorageChangeListener = (event: StorageChangeEvent) => void;

export interface StoragePort {
  get<T = unknown>(scope: StorageScope, key: string): Promise<T | undefined>;
  getMany(
    scope: StorageScope,
    keys: readonly string[]
  ): Promise<Readonly<Record<string, unknown>>>;
  set(scope: StorageScope, key: string, value: unknown): Promise<void>;
  setMany(scope: StorageScope, entries: Readonly<Record<string, unknown>>): Promise<void>;
  remove(scope: StorageScope, keys: string | readonly string[]): Promise<void>;
  listKeys(scope: StorageScope, prefix?: string): Promise<readonly string[]>;
  writeCacheEntry(key: string, value: unknown, options: CacheWriteOptions): Promise<void>;
  touchCacheEntry(key: string, nowMs?: number): Promise<void>;
  listCacheEntries(family?: string): Promise<readonly CacheEntryMetadata[]>;
  getCacheTotalBytes(): Promise<number>;
  acquireActiveClipLock(clipKey: string): ActiveClipEvictionLease;
  getActiveClipKeys(): ReadonlySet<string>;
  evictCacheToBudget(maxBytes?: number): Promise<CacheEvictionReport>;
  subscribe?(listener: StorageChangeListener): () => void;
}
