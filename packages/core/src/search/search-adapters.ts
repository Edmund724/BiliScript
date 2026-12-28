import type { SearchProviderType } from "../settings/presets.js";
import { firecrawlAdapter } from "./adapters/firecrawl.js";
import { tavilyAdapter } from "./adapters/tavily.js";
import { exaAdapter } from "./adapters/exa.js";
import { contextDevAdapter, keenableAdapter, searxngAdapter, youAdapter } from "./adapters/keyless.js";
import { volcengineAdapter } from "./adapters/volcengine.js";
import type { SearchAdapter } from "./adapters/types.js";

export const SEARCH_ADAPTERS: Record<Exclude<SearchProviderType, "mcp">, SearchAdapter> = {
  tavily: tavilyAdapter,
  exa: exaAdapter,
  firecrawl: firecrawlAdapter,
  you: youAdapter,
  contextdev: contextDevAdapter,
  keenable: keenableAdapter,
  searxng: searxngAdapter,
  volcengine: volcengineAdapter
};

const SEARCH_ADAPTER_MAP: ReadonlyMap<string, SearchAdapter> = new Map(Object.entries(SEARCH_ADAPTERS));

export function resolveSearchAdapter(type: unknown): SearchAdapter {
  if (type === "mcp") throw new Error("MCP 搜索需要通过本机 Bridge 调用");
  if (typeof type === "string") {
    return SEARCH_ADAPTER_MAP.get(type) ?? SEARCH_ADAPTERS.tavily;
  }
  return SEARCH_ADAPTERS.tavily;
}
