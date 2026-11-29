import {
  clearSharedMemoryDbsForTests,
  defaultSubtitleIdbStore,
  type SubtitleIdbStore,
  type SubtitleStoreWriteInterceptor
} from "./idb-store.js";

let storeOverrideForTests: SubtitleIdbStore | null = null;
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
}

export function getSubtitleStoreOverrideForTests(): SubtitleIdbStore | null {
  return storeOverrideForTests;
}

export function setSubtitleCacheWriteInterceptorForTests(
  interceptor: SubtitleStoreWriteInterceptor | null
): void {
  (storeOverrideForTests ?? defaultSubtitleIdbStore).setWriteInterceptorForTests(interceptor);
}

export function registerSubtitleStoreResetHookForTests(hook: () => void): void {
  extraResetHooks.add(hook);
}

export function resetSubtitleStoreClientForTests(): void {
  storeOverrideForTests = null;
  for (const hook of extraResetHooks) {
    try {
      hook();
    } catch {
    }
  }
  clearSharedMemoryDbsForTests();
  void defaultSubtitleIdbStore.clearAll();
}

(globalThis as SubtitleStoreResetGlobal)[SUBTITLE_STORE_RESET_SYMBOL] =
  resetSubtitleStoreClientForTests;

export function resolveDirectSubtitleStore(): SubtitleIdbStore {
  return storeOverrideForTests ?? defaultSubtitleIdbStore;
}
