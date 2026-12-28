import { createProviderStore } from "../core/provider-store.js";
import { EXTENSION_SEARCH_PROVIDER_PRESETS, normalizeExtensionSearchProvider } from "./search-presets.js";

export const SEARCH_PROVIDER_KEYS_STORAGE = "searchProviderKeys";
export const SEARCH_PROVIDERS_STORAGE = "searchProviders";
export const SEARCH_PROVIDER_ORDER_STORAGE = "searchProviderOrder";

export const searchProviderStore = createProviderStore({
  listStorageKey: SEARCH_PROVIDERS_STORAGE,
  keysStorageKey: SEARCH_PROVIDER_KEYS_STORAGE,
  normalizeProvider: normalizeExtensionSearchProvider,
  acceptsKey: provider => EXTENSION_SEARCH_PROVIDER_PRESETS.find(preset => preset.type === provider.type)?.credentialMode !== "none"
});
