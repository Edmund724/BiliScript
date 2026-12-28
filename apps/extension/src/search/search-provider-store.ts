import { searchHealthKey } from "@biliscript/core/search/search-chain-resolve";
import { isRecord } from "@biliscript/core/shared/record";
import { createProviderStore } from "../core/provider-store.js";
import { EXTENSION_SEARCH_PROVIDER_PRESETS, normalizeExtensionSearchProvider } from "./search-presets.js";
import { clearSearchHealth } from "./search-health.js";

export const SEARCH_PROVIDER_KEYS_STORAGE = "searchProviderKeys";
export const SEARCH_PROVIDERS_STORAGE = "searchProviders";
export const SEARCH_PROVIDER_ORDER_STORAGE = "searchProviderOrder";

export const searchProviderStore = createProviderStore({
  listStorageKey: SEARCH_PROVIDERS_STORAGE,
  keysStorageKey: SEARCH_PROVIDER_KEYS_STORAGE,
  normalizeProvider: normalizeExtensionSearchProvider,
  acceptsKey: provider => EXTENSION_SEARCH_PROVIDER_PRESETS.find(preset => preset.type === provider.type)?.credentialMode !== "none"
});

function providerList(raw: unknown) {
  return Array.isArray(raw) ? raw.map(normalizeExtensionSearchProvider).filter(item => item !== null) : [];
}

export async function resetChangedSearchHealth(changes: Record<string, chrome.storage.StorageChange>): Promise<void> {
  const list = changes[SEARCH_PROVIDERS_STORAGE];
  const keys = changes[SEARCH_PROVIDER_KEYS_STORAGE];
  if (!list && !keys) return;
  const reset = new Set<string>();
  if (list) {
    const before = new Map(providerList(list.oldValue).map(item => [item.id, item]));
    for (const item of providerList(list.newValue)) {
      const prev = before.get(item.id);
      before.delete(item.id);
      if (!prev || prev.presetId !== item.presetId || prev.baseUrl !== item.baseUrl ||
          prev.mcpServerName !== item.mcpServerName || prev.mcpToolName !== item.mcpToolName) {
        if (prev) reset.add(searchHealthKey(prev));
        reset.add(searchHealthKey(item));
      }
    }
    for (const prev of before.values()) reset.add(searchHealthKey(prev));
  }
  if (keys) {
    const before = isRecord(keys.oldValue) ? keys.oldValue : {};
    const after = isRecord(keys.newValue) ? keys.newValue : {};
    const stored = await chrome.storage.sync.get(SEARCH_PROVIDERS_STORAGE).catch(() => null);
    for (const item of providerList(stored?.[SEARCH_PROVIDERS_STORAGE])) {
      if (before[item.id] !== after[item.id]) reset.add(searchHealthKey(item));
    }
  }
  await clearSearchHealth(reset);
}
