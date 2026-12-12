export {
  CACHE_FAMILIES,
  CacheWriteError,
  LRU_INDEX_ENTRY_PREFIX,
  LRU_MANIFEST_STORAGE_KEY,
  buildLruIndexEntryKey,
  parseBvidFromCacheKey,
  type CacheFamilyKeyFields,
  type CacheSaveResult,
  type EvictionFailure,
  type EvictionResult,
  type LruIndexEntryKeyArgs
} from "@biliscript/core/settings/cache-lru";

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
