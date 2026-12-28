import { SEARCH_PROVIDER_PRESETS, type SearchProviderPreset } from "@biliscript/core/settings/presets";
import { normalizeSearchProvider, type SearchProvider } from "@biliscript/core/search/search-provider-normalize";
import { isRecord } from "@biliscript/core/shared/record";

export const EXTENSION_SEARCH_PROVIDER_PRESETS: readonly SearchProviderPreset[] = [
  ...SEARCH_PROVIDER_PRESETS,
  { id: "mcp", name: "MCP", type: "mcp", baseUrl: "", access: "mcp" }
];

export function normalizeExtensionSearchProvider(item: unknown): SearchProvider | null {
  if (!isRecord(item) || item.type !== "mcp") return normalizeSearchProvider(item);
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
