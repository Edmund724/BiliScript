import {
  clearSharedMemoryDbsForTests,
  getRegisteredDefaultDirectSubtitleStore,
  type SubtitleIdbStore,
  type SubtitleStoreWriteInterceptor
} from "./idb-leaf.js";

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

(globalThis as SubtitleStoreResetGlobal)[SUBTITLE_STORE_RESET_SYMBOL] =
  resetSubtitleStoreClientForTests;

export function resolveDirectSubtitleStore(): SubtitleIdbStore {
  const store = getDirectSubtitleStoreIfAvailable();
  if (!store) {
    throw new Error("Direct subtitle IDB store is unavailable in this context");
  }
  return store;
}
