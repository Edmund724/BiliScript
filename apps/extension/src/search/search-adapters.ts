import type { SearchProviderType } from "@biliscript/core/settings/presets";
import { firecrawlAdapter } from "./adapters/firecrawl.js";
import { tavilyAdapter } from "./adapters/tavily.js";
import { exaAdapter } from "./adapters/exa.js";
import type { SearchAdapter } from "./adapters/types.js";

export const SEARCH_ADAPTERS: Record<SearchProviderType, SearchAdapter> = {
  tavily: tavilyAdapter,
  exa: exaAdapter,
  firecrawl: firecrawlAdapter
};

const SEARCH_ADAPTER_MAP: ReadonlyMap<string, SearchAdapter> = new Map(Object.entries(SEARCH_ADAPTERS));

export function resolveSearchAdapter(type: unknown): SearchAdapter {
  if (typeof type === "string") {
    return SEARCH_ADAPTER_MAP.get(type) ?? SEARCH_ADAPTERS.tavily;
  }
  return SEARCH_ADAPTERS.tavily;
}
