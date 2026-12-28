import {
  clearSharedMemoryDbsForTests,
  LEGACY_LOCAL_MIGRATION_DONE_META_KEY,
  getRegisteredDefaultDirectSubtitleStore,
  type SubtitleIdbStore,
  type SubtitleStoreWriteInterceptor
} from "./idb-leaf.js";

let migratedStores = new WeakSet<SubtitleIdbStore>();

export async function isLegacyLocalMigrationDone(store: SubtitleIdbStore): Promise<boolean> {
  if (migratedStores.has(store)) return true;
  try {
    const key = LEGACY_LOCAL_MIGRATION_DONE_META_KEY;
    const marker = store.viaBackground
      ? (await chrome.storage.local.get(key))[key]
      : await store.getStoreMeta(key);
    if (marker && typeof marker === "object" && "version" in marker && Number(marker.version) >= 2) {
      migratedStores.add(store);
      return true;
    }
  } catch {
  }
  return false;
}

let storeOverrideForTests: SubtitleIdbStore | null = null;
let pendingWriteInterceptorForTests: SubtitleStoreWriteInterceptor | null = null;
declare const SUBTITLE_STORE_RESET_KEY: unique symbol;
const SUBTITLE_STORE_RESET_SYMBOL: typeof SUBTITLE_STORE_RESET_KEY = Symbol.for(
  "biliscript.subtitleStoreReset"
) as typeof SUBTITLE_STORE_RESET_KEY;
const extraResetHooks = new Set<() => void>();

type SubtitleStoreResetGlobal = typeof globalThis & {
  [SUBTITLE_STORE_RESET_SYMBOL]?: () => void;
};

export function configureSubtitleCacheStoreForTests(store: SubtitleIdbStore | null): void {
  storeOverrideForTests = store;
  if (store && pendingWriteInterceptorForTests) {
    store.setWriteInterceptorForTests(pendingWriteInterceptorForTests);
  }
}

export function getSubtitleStoreOverrideForTests(): SubtitleIdbStore | null {
  return storeOverrideForTests;
}

export function getDirectSubtitleStoreIfAvailable(): SubtitleIdbStore | null {
  const store = storeOverrideForTests ?? getRegisteredDefaultDirectSubtitleStore();
  if (store && pendingWriteInterceptorForTests) {
    store.setWriteInterceptorForTests(pendingWriteInterceptorForTests);
  }
  return store;
}

export function setSubtitleCacheWriteInterceptorForTests(
  interceptor: SubtitleStoreWriteInterceptor | null
): void {
  pendingWriteInterceptorForTests = interceptor;
  (storeOverrideForTests ?? getRegisteredDefaultDirectSubtitleStore())?.setWriteInterceptorForTests(interceptor);
}

export function registerSubtitleStoreResetHookForTests(hook: () => void): void {
  extraResetHooks.add(hook);
}

export function resetSubtitleStoreClientForTests(): void {
  migratedStores = new WeakSet();
  storeOverrideForTests = null;
  pendingWriteInterceptorForTests = null;
  for (const hook of extraResetHooks) {
    try {
      hook();
    } catch {
    }
  }
  clearSharedMemoryDbsForTests();
  const store = getRegisteredDefaultDirectSubtitleStore();
  if (store) {
    store.setWriteInterceptorForTests(null);
    void store.clearAll();
  }
}

if (typeof __BILISCRIPT_TARGET__ === "undefined") {
  (globalThis as SubtitleStoreResetGlobal)[SUBTITLE_STORE_RESET_SYMBOL] = resetSubtitleStoreClientForTests;
}

export function resolveDirectSubtitleStore(): SubtitleIdbStore {
  const store = getDirectSubtitleStoreIfAvailable();
  if (!store) {
    throw new Error("Direct subtitle IDB store is unavailable in this context");
  }
  return store;
}
