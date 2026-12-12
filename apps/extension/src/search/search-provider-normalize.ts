import {
  normalizeBaseUrl,
  RETIRED_SEARCH_PRESET_IDS,
  SEARCH_PROVIDER_PRESETS,
  type SearchProviderType
} from "@biliscript/core/settings/presets";

const RETIRED_PRESET_SET = new Set<string>(RETIRED_SEARCH_PRESET_IDS);

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseSearchProviderType(value: string): SearchProviderType | undefined {
  return SEARCH_PROVIDER_PRESETS.find((preset) => preset.type === value)?.type;
}

export interface SearchProvider {
  id: string;
  presetId: string;
  name: string;
  type: SearchProviderType;
  baseUrl: string;
  enabled: boolean;
}

export function normalizeSearchProvider(item: unknown): SearchProvider | null {
  if (!isObjectRecord(item)) return null;
  const id = String(item.id || "").trim();
  if (!id) return null;
  const type = parseSearchProviderType(String(item.type || "").trim());
  if (!type) return null;
  const presetId = String(item.presetId || "custom").trim();
  if (RETIRED_PRESET_SET.has(presetId)) return null;
  return {
    id,
    presetId,
    name: String(item.name || "自定义").trim() || "自定义",
    type,
    baseUrl: normalizeBaseUrl(item.baseUrl),
    enabled: item.enabled !== false
  };
}
