import { canAttemptNativeWebSearch } from "@biliscript/core/ai/native-web-search";
import type { WebSearchRuntime as CoreWebSearchRuntime } from "@biliscript/core/ai/tool-loop";
import {
  DEFAULT_WEB_SEARCH_MAX_TOOL_CALLS,
  normalizeWebSearchMaxToolCalls
} from "@biliscript/core/settings/search-mode";
import { withTimeout } from "@biliscript/core/shared/error-helpers";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import type {
  SearchCacheMessage,
  SearchCacheResponse
} from "../shared/messaging-protocol.js";
import type { NormalizedSearchResult } from "@biliscript/core/search/adapters/types";
import type { SearchCacheEntryView } from "./search-cache.js";
import { executeSearchChain } from "./search-chain.js";

export interface WebSearchRuntime extends CoreWebSearchRuntime {
  mcpBindings?: Array<{ serverName: string; toolName: string }>;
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

async function searchCacheRequest(message: SearchCacheMessage): Promise<SearchCacheResponse | null> {
  try {
    const pending = sendRuntimeMessagePromise(message);
    return (await withTimeout(pending, SEARCH_CACHE_READ_TIMEOUT_MS, null)) ?? null;
  } catch {
    return null;
  }
}

async function readSearchCache(query: string, scope: string): Promise<SearchCacheEntryView | null> {
  const response = await searchCacheRequest({ type: "search-cache", op: "get", query, scope });
  if (!response?.ok || !("hit" in response) || response.hit !== true || !response.entry) return null;
  const { results, platform } = response.entry;
  if (!Array.isArray(results) || typeof platform !== "string") return null;
  return { results, platform };
}

async function writeSearchCache(input: {
  query: string;
  scope: string;
  results: NormalizedSearchResult[];
  platform: string;
}): Promise<void> {
  await searchCacheRequest({
    type: "search-cache",
    op: "put",
    query: input.query,
    scope: input.scope,
    results: input.results,
    platform: input.platform
  });
}

function resolveMaxToolCalls(value: unknown): number {
  const num = Number(value);
  return Number.isFinite(num) && num > 0
    ? normalizeWebSearchMaxToolCalls(num)
    : DEFAULT_WEB_SEARCH_MAX_TOOL_CALLS;
}

function createNativeOnlyWebSearchRuntime(
  fallbackNotice = SEARCH_NOT_CONFIGURED_NOTICE,
  maxToolCalls: number = DEFAULT_WEB_SEARCH_MAX_TOOL_CALLS
): WebSearchRuntime {
  return {
    maxToolCalls: resolveMaxToolCalls(maxToolCalls),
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

  const fallbackForNotice = (notice: string, maxToolCalls?: number): WebSearchRuntimeResolution =>
    provider && canAttemptNativeWebSearch(provider)
      ? { runtime: createNativeOnlyWebSearchRuntime(notice, maxToolCalls) }
      : { notice };

  try {
    const resp = await sendRuntimeMessagePromise({
      type: "resolve-search-provider"
    });
    if (!resp?.ok) {
      return fallbackForNotice(SEARCH_NOT_CONFIGURED_NOTICE);
    }
    const maxToolCalls = resolveMaxToolCalls(resp.maxToolCalls);
    const chain = Array.isArray(resp.chain) ? resp.chain : [];
    if (chain.length === 0) {
      if (resp.mcpOnly) return { notice: "所选 MCP 搜索不可用，请在设置中启用搜索平台并连接本机 Bridge" };
      return fallbackForNotice(
        resp.chainEmptyReason === "cooldown" ? SEARCH_COOLDOWN_NOTICE : SEARCH_NOT_CONFIGURED_NOTICE,
        maxToolCalls
      );
    }
    const scope = JSON.stringify(chain.map(({ provider }) => [
      provider.id, provider.type, provider.baseUrl, provider.mcpServerName, provider.mcpToolName
    ]));
    const mcpBindings = chain.flatMap(({ provider }) =>
      provider.type === "mcp" && provider.mcpServerName && provider.mcpToolName
        ? [{ serverName: provider.mcpServerName, toolName: provider.mcpToolName }]
        : []
    );
    return {
      runtime: {
        maxToolCalls,
        ...(mcpBindings.length ? { mcpBindings } : {}),
        ...(resp.mcpOnly ? { mcpOnly: true } : {}),
        executeSearch: async (query) => {
          const cached = await readSearchCache(query, scope);
          if (cached) {
            return { results: cached.results, platform: cached.platform };
          }
          const outcome = await executeSearchChain(chain, query, { signal });
          void writeSearchCache({
            query,
            scope,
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
