import { withTimeout } from "../shared/error-helpers.js";
import type {
  SearchCacheGetMessage,
  SearchCacheGetResponse,
  SearchCacheMessage,
  SearchCachePutMessage,
  SearchCachePutResponse,
  SearchCacheResponse
} from "../shared/messaging-protocol.js";
import type { NormalizedSearchResult } from "./adapters/types.js";
import type { SearchCacheEntryView } from "./search-cache.js";

export type { SearchCacheEntryView };

export const SEARCH_CACHE_READ_TIMEOUT_MS = 1000;

async function searchCacheRequest(message: SearchCacheGetMessage): Promise<SearchCacheGetResponse | null>;
async function searchCacheRequest(message: SearchCachePutMessage): Promise<SearchCachePutResponse | null>;
async function searchCacheRequest(message: SearchCacheMessage): Promise<SearchCacheResponse | null> {
  try {
    const pending = chrome.runtime.sendMessage(message) as Promise<SearchCacheResponse>;
    return (await withTimeout(pending, SEARCH_CACHE_READ_TIMEOUT_MS, null)) ?? null;
  } catch {
    return null;
  }
}

export const searchCacheClient = {
  async get(query: string): Promise<SearchCacheEntryView | null> {
    const response = await searchCacheRequest({ type: "search-cache", op: "get", query });
    if (!response?.ok || response.hit !== true || !response.entry) return null;
    const { results, platform } = response.entry;
    if (!Array.isArray(results) || typeof platform !== "string") return null;
    return { results, platform };
  },

  async put(input: { query: string; results: NormalizedSearchResult[]; platform: string }): Promise<void> {
    await searchCacheRequest({
      type: "search-cache",
      op: "put",
      query: input.query,
      results: input.results,
      platform: input.platform
    });
  }
};
