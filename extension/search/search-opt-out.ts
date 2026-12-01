import { clearSearchCache } from "./search-cache.js";
import { logWarn } from "../shared/logging.js";

export function isSearchOptOut(prevEnabled: boolean, payload: unknown): boolean {
  return (
    prevEnabled === true &&
    typeof payload === "object" &&
    payload !== null &&
    "webSearchEnabled" in payload &&
    payload.webSearchEnabled === false
  );
}

export interface SearchOptOutHookDeps {
  clearCache?: () => Promise<void>;
  logWarn?: (message: string, error?: unknown) => void;
}

export function createSearchOptOutHook({
  clearCache,
  logWarn: warn
}: SearchOptOutHookDeps = {}): () => Promise<void> {
  return async function onSearchOptOut(): Promise<void> {
    try {
      await (clearCache ?? clearSearchCache)();
    } catch (error) {
      (warn ?? logWarn)("[BILISCRIPT] search cache clear on opt-out failed", error);
    }
  };
}
