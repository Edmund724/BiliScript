import {
  normalizeBaseUrl,
  RETIRED_SEARCH_PRESET_IDS,
  SEARCH_PROVIDER_PRESETS,
  type SearchProviderType
} from "../core/presets.js";

const SEARCH_PROVIDER_TYPES = new Set<string>(SEARCH_PROVIDER_PRESETS.map((p) => p.type));
const RETIRED_PRESET_SET = new Set<string>(RETIRED_SEARCH_PRESET_IDS);

export interface SearchProvider {
  id: string;
  presetId: string;
  name: string;
  type: SearchProviderType;
  baseUrl: string;
  enabled: boolean;
}

export function normalizeSearchProvider(item: unknown): SearchProvider | null {
  if (!item || typeof item !== "object") return null;
  const raw = item as Partial<SearchProvider>;
  const id = String(raw.id || "").trim();
  if (!id) return null;
  const type = String(raw.type || "").trim();
  if (!SEARCH_PROVIDER_TYPES.has(type)) return null;
  const presetId = String(raw.presetId || "custom").trim();
  if (RETIRED_PRESET_SET.has(presetId)) return null;
  return {
    id,
    presetId,
    name: String(raw.name || "自定义").trim() || "自定义",
    type: type as SearchProviderType,
    baseUrl: normalizeBaseUrl(raw.baseUrl),
    enabled: raw.enabled !== false
  };
}
