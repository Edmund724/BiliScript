import { isNonNullObject } from "../shared/record.js";
import {
  normalizeBaseUrl,
  RETIRED_SEARCH_PRESET_IDS,
  SEARCH_PROVIDER_PRESETS,
  type SearchProviderPreset,
  type SearchProviderType
} from "../settings/presets.js";

const RETIRED_PRESET_SET = new Set<string>(RETIRED_SEARCH_PRESET_IDS);

export interface SearchProvider {
  id: string;
  presetId: string;
  name: string;
  type: SearchProviderType;
  baseUrl: string;
  mcpServerName?: string;
  mcpToolName?: string;
  enabled: boolean;
}

export function normalizeSearchProvider(item: unknown): SearchProvider | null {
  return normalizeHttpSearchProvider(item, SEARCH_PROVIDER_PRESETS);
}

export function normalizeHttpSearchProvider(item: unknown, presets: readonly SearchProviderPreset[]): SearchProvider | null {
  if (!isNonNullObject(item)) return null;
  const id = String(item.id || "").trim();
  if (!id) return null;
  const rawType = String(item.type || "").trim();
  const type = presets.find(preset => preset.type === rawType)?.type;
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
