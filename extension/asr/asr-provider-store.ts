import {
  ASR_PROVIDER_KEYS_STORAGE,
  ASR_PROVIDERS_STORAGE,
  normalizeAsrProvider,
  resolveActiveAsrProviderId,
  type AsrProvider
} from "./asr-provider-normalize.js";
import { decodeTencentCredentials, mergeTencentCredentials } from "./tencent-credentials.js";
import { createProviderStore, type ProviderKeys, type ProviderStore } from "../core/provider-store.js";

export { ASR_PROVIDER_KEYS_STORAGE, ASR_PROVIDERS_STORAGE, resolveActiveAsrProviderId };
export type { AsrProvider } from "./asr-provider-normalize.js";

export type AsrProviderRecord = AsrProvider & {
  hasSavedKey: boolean;
  tencentAppId?: string;
};

function attachTencentAppId(
  providers: Array<AsrProvider & { hasSavedKey: boolean }>,
  keys: ProviderKeys
): AsrProviderRecord[] {
  return providers.map((provider) => {
    if (provider.type !== "tencent-asr") {
      return provider;
    }
    const { appId } = decodeTencentCredentials(keys[provider.id]);
    return appId ? { ...provider, tencentAppId: appId } : provider;
  });
}

const baseAsrProviderStore = createProviderStore<AsrProvider>({
  listStorageKey: ASR_PROVIDERS_STORAGE,
  keysStorageKey: ASR_PROVIDER_KEYS_STORAGE,
  normalizeProvider: normalizeAsrProvider,
  mergeKey: (incomingKey, existingKey, provider) =>
    provider.type === "tencent-asr"
      ? mergeTencentCredentials(incomingKey, existingKey)
      : incomingKey
});

export const asrProviderStore: Omit<
  ProviderStore<AsrProvider>,
  "loadProviders" | "saveProviders" | "deleteProvider"
> & {
  loadProviders: () => Promise<AsrProviderRecord[]>;
  saveProviders: (items: unknown[]) => Promise<AsrProviderRecord[]>;
  deleteProvider: (providerId: string) => Promise<AsrProviderRecord[]>;
} = {
  loadKeys: baseAsrProviderStore.loadKeys,
  getKey: baseAsrProviderStore.getKey,
  resolveDraftApiKey: baseAsrProviderStore.resolveDraftApiKey,
  async loadProviders() {
    const [providers, keys] = await Promise.all([
      baseAsrProviderStore.loadProviders(),
      baseAsrProviderStore.loadKeys()
    ]);
    return attachTencentAppId(providers, keys);
  },
  async saveProviders(items) {
    const providers = await baseAsrProviderStore.saveProviders(items);
    const keys = await baseAsrProviderStore.loadKeys();
    return attachTencentAppId(providers, keys);
  },
  async deleteProvider(providerId) {
    const providers = await baseAsrProviderStore.deleteProvider(providerId);
    const keys = await baseAsrProviderStore.loadKeys();
    return attachTencentAppId(providers, keys);
  }
};
