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
  "biliscript_lvs_l1_index_"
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

function requireStorageLocal(): chrome.storage.StorageArea {
  if (!globalThis.chrome?.storage?.local) {
    throw new Error("chrome.storage.local 不可用");
  }
  return globalThis.chrome.storage.local;
}

async function listAllStorageKeys(storage: chrome.storage.StorageArea): Promise<string[]> {
  if (typeof storage.getKeys === "function") {
    const rawKeys = await storage.getKeys();
    return Array.isArray(rawKeys)
      ? rawKeys.filter((key): key is string => typeof key === "string")
      : [];
  }
  const snapshot = (await storage.get(null)) || {};
  return Object.keys(snapshot);
}

export async function listStorageKeysByPrefix(keyPrefix = ""): Promise<string[]> {
  const storage = requireStorageLocal();
  const keys = await listAllStorageKeys(storage);
  const prefix = typeof keyPrefix === "string" ? keyPrefix : "";
  return prefix ? keys.filter((key) => key.startsWith(prefix)) : keys;
}

export type CacheSaveResult = EvictionResult | EvictionFailure;

export interface CacheFamilyKeyFields {
  bvid?: unknown;
  cid?: unknown;
  subtitleId?: unknown;
  subtitleUrl?: unknown;
  lang?: unknown;
}
