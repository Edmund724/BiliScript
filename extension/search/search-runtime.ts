import { canAttemptNativeWebSearch } from "../ai/native-web-search.js";
import { withTimeout } from "../shared/error-helpers.js";
import type {
  ResolveSearchProviderResponse,
  SearchCacheGetMessage,
  SearchCacheGetResponse,
  SearchCacheMessage,
  SearchCachePutMessage,
  SearchCachePutResponse,
  SearchCacheResponse
} from "../shared/messaging-protocol.js";
import type { NormalizedSearchResult } from "./adapters/types.js";
import type { SearchCacheEntryView } from "./search-cache.js";
import { executeSearchChain, type PaidSearchFallback } from "./search-chain.js";

export interface WebSearchRuntime {
  maxToolCalls: number;
  nativeOnly?: boolean;
  fallbackNotice?: string;
  executeSearch: (query: string) => Promise<{
    results: NormalizedSearchResult[];
    platform: string;
    downgradedFrom?: string;
    paid?: boolean;
    paidFallback?: PaidSearchFallback;
  }>;
}

export interface ResolveWebSearchRuntimeOptions {
  signal?: AbortSignal | null;
  provider?: {
    protocol?: unknown;
    baseUrl?: unknown;
    model?: unknown;
    apiKey?: unknown;
  } | null;
}

export const SEARCH_NOT_CONFIGURED_NOTICE = "未配置搜索平台，本轮未联网";
export const SEARCH_COOLDOWN_NOTICE =
  "搜索平台连续故障，本轮进入冷却稍后自动恢复：可稍后再试，或在设置中手动指定一个平台";

const SEARCH_CACHE_READ_TIMEOUT_MS = 1000;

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

async function readSearchCache(query: string): Promise<SearchCacheEntryView | null> {
  const response = await searchCacheRequest({ type: "search-cache", op: "get", query });
  if (!response?.ok || response.hit !== true || !response.entry) return null;
  const { results, platform } = response.entry;
  if (!Array.isArray(results) || typeof platform !== "string") return null;
  return { results, platform };
}

async function writeSearchCache(input: {
  query: string;
  results: NormalizedSearchResult[];
  platform: string;
}): Promise<void> {
  await searchCacheRequest({
    type: "search-cache",
    op: "put",
    query: input.query,
    results: input.results,
    platform: input.platform
  });
}

export function createNativeOnlyWebSearchRuntime(
  fallbackNotice = SEARCH_NOT_CONFIGURED_NOTICE,
  maxToolCalls = 5
): WebSearchRuntime {
  return {
    maxToolCalls,
    nativeOnly: true,
    fallbackNotice,
    executeSearch: async () => {
      throw new Error(fallbackNotice);
    }
  };
}

export interface WebSearchRuntimeResolution {
  runtime?: WebSearchRuntime;
  notice?: string;
}

function isResolveOptionsObject(
  value: AbortSignal | ResolveWebSearchRuntimeOptions | null | undefined
): value is ResolveWebSearchRuntimeOptions {
  return value !== null && value !== undefined && typeof value === "object" && !("aborted" in value);
}

export async function resolveWebSearchRuntime(
  signalOrOptions?: AbortSignal | ResolveWebSearchRuntimeOptions | null
): Promise<WebSearchRuntimeResolution> {
  const signal = isResolveOptionsObject(signalOrOptions)
    ? (signalOrOptions.signal ?? null)
    : (signalOrOptions ?? null);
  const provider = isResolveOptionsObject(signalOrOptions) ? signalOrOptions.provider : undefined;

  const fallbackForNotice = (notice: string): WebSearchRuntimeResolution =>
    provider && canAttemptNativeWebSearch(provider)
      ? { runtime: createNativeOnlyWebSearchRuntime(notice) }
      : { notice };

  try {
    const resp = (await chrome.runtime.sendMessage({
      type: "resolve-search-provider"
    })) as ResolveSearchProviderResponse | null;
    if (!resp?.ok) {
      return fallbackForNotice(SEARCH_NOT_CONFIGURED_NOTICE);
    }
    const chain = Array.isArray(resp.chain) ? resp.chain : [];
    if (chain.length === 0) {
      return fallbackForNotice(
        resp.chainEmptyReason === "cooldown" ? SEARCH_COOLDOWN_NOTICE : SEARCH_NOT_CONFIGURED_NOTICE
      );
    }
    const maxToolCalls = Number(resp.maxToolCalls) > 0 ? Number(resp.maxToolCalls) : 5;
    return {
      runtime: {
        maxToolCalls,
        executeSearch: async (query) => {
          const cached = await readSearchCache(query);
          if (cached) {
            return { results: cached.results, platform: cached.platform };
          }
          const outcome = await executeSearchChain(chain, query, { signal });
          void writeSearchCache({
            query,
            results: outcome.results,
            platform: outcome.platform
          });
          return outcome;
        }
      }
    };
  } catch {
    return fallbackForNotice(SEARCH_NOT_CONFIGURED_NOTICE);
  }
}
