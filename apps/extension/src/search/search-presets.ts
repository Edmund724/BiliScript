import { SEARCH_PROVIDER_PRESETS, type SearchProviderPreset } from "@biliscript/core/settings/presets";
import { normalizeHttpSearchProvider, type SearchProvider } from "@biliscript/core/search/search-provider-normalize";
import { isRecord } from "@biliscript/core/shared/record";

export const EXTENSION_HTTP_SEARCH_PRESETS: readonly SearchProviderPreset[] = [
  ...SEARCH_PROVIDER_PRESETS,
  { id: "you", name: "You.com", type: "you", baseUrl: "https://api.you.com", access: "keyless", credentialMode: "none" },
  { id: "contextdev", name: "Context.dev", type: "contextdev", baseUrl: "https://api.context.dev", access: "keyless", credentialMode: "none" },
  { id: "keenable", name: "Keenable", type: "keenable", baseUrl: "https://api.keenable.ai", access: "keyless", credentialMode: "none" },
  {
    id: "searxng", name: "SearXNG", type: "searxng", baseUrl: "", access: "keyless", credentialMode: "none",
    note: "填写已开启 JSON 搜索的实例地址"
  },
  {
    id: "volcengine", name: "豆包搜索", type: "volcengine", baseUrl: "https://open.feedcoopapi.com", access: "paid",
    note: "请使用火山引擎豆包搜索 Custom 版 Key，超出免费额度后可能计费。"
  }
];

export const EXTENSION_SEARCH_PROVIDER_PRESETS: readonly SearchProviderPreset[] = [
  ...EXTENSION_HTTP_SEARCH_PRESETS,
  { id: "mcp", name: "MCP", type: "mcp", baseUrl: "", access: "mcp", credentialMode: "none" }
];

export function normalizeExtensionSearchProvider(item: unknown): SearchProvider | null {
  if (!isRecord(item) || item.type !== "mcp") return normalizeHttpSearchProvider(item, EXTENSION_HTTP_SEARCH_PRESETS);
  const id = typeof item.id === "string" ? item.id.trim() : "";
  const mcpServerName = typeof item.mcpServerName === "string" ? item.mcpServerName.trim() : "";
  const mcpToolName = typeof item.mcpToolName === "string" ? item.mcpToolName.trim() : "";
  if (!id || item.presetId !== "mcp" || !mcpServerName || !mcpToolName) return null;
  return {
    id,
    presetId: "mcp",
    type: "mcp",
    name: String(item.name || "").trim() || mcpServerName,
    baseUrl: "",
    mcpServerName,
    mcpToolName,
    enabled: item.enabled !== false
  };
}
