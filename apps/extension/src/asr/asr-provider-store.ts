import {
  ASR_PROVIDER_KEYS_STORAGE,
  ASR_PROVIDERS_STORAGE,
  normalizeAsrProvider,
  resolveActiveAsrProviderId,
  type AsrProvider
} from "@biliscript/core/asr/asr-provider-normalize";
import {
  areTencentCredentialsEqual,
  decodeTencentCredentials,
  mergeTencentCredentials
} from "@biliscript/core/asr/tencent-credentials";
import { clearTencentFlashExhaustedMonth } from "./tencent-flash-quota.js";
import { createProviderStore, type ProviderKeys, type ProviderStore } from "../core/provider-store.js";

export { ASR_PROVIDER_KEYS_STORAGE, ASR_PROVIDERS_STORAGE, resolveActiveAsrProviderId };
export type { AsrProvider } from "@biliscript/core/asr/asr-provider-normalize";

export type AsrProviderRecord = AsrProvider & {
  hasSavedKey: boolean;
  tencentAppId?: string;
};

function projectAsrCredentials(
  providers: Array<AsrProvider & { hasSavedKey: boolean }>,
  keys: ProviderKeys
): AsrProviderRecord[] {
  return providers.map((provider) => {
    if (provider.type === "bcut-asr") return { ...provider, hasSavedKey: false };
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
  mergeKey: (incomingKey, existingKey, provider) => {
    if (provider.type === "bcut-asr") return "";
    return provider.type === "tencent-asr"
      ? mergeTencentCredentials(incomingKey, existingKey)
      : incomingKey;
  }
});

function hasTencentCredentialsChanged(
  prevProviders: ReadonlyArray<AsrProvider>,
  prevKeys: ProviderKeys,
  nextProviders: ReadonlyArray<AsrProvider>,
  nextKeys: ProviderKeys
): boolean {
  const prevTencentIds = new Set(
    prevProviders.filter((provider) => provider.type === "tencent-asr").map((provider) => provider.id)
  );
  const nextTencentIds = new Set(
    nextProviders.filter((provider) => provider.type === "tencent-asr").map((provider) => provider.id)
  );
  const allTencentIds = new Set([...prevTencentIds, ...nextTencentIds]);
  for (const id of allTencentIds) {
    if (prevTencentIds.has(id) !== nextTencentIds.has(id)) {
      return true;
    }
    if (!areTencentCredentialsEqual(prevKeys[id], nextKeys[id])) {
      return true;
    }
  }
  return false;
}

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
    return projectAsrCredentials(providers, keys);
  },
  async saveProviders(items) {
    const [prevProviders, prevKeysRaw] = await Promise.all([
      baseAsrProviderStore.loadProviders(),
      baseAsrProviderStore.loadKeys()
    ]);
    const prevKeys: ProviderKeys = { ...prevKeysRaw };
    const providers = await baseAsrProviderStore.saveProviders(items);
    const keys = await baseAsrProviderStore.loadKeys();
    if (hasTencentCredentialsChanged(prevProviders, prevKeys, providers, keys)) {
      await clearTencentFlashExhaustedMonth();
    }
    return projectAsrCredentials(providers, keys);
  },
  async deleteProvider(providerId) {
    const prevProviders = await baseAsrProviderStore.loadProviders();
    const deletedTencent = prevProviders.some(
      (provider) => provider.id === providerId && provider.type === "tencent-asr"
    );
    const providers = await baseAsrProviderStore.deleteProvider(providerId);
    const keys = await baseAsrProviderStore.loadKeys();
    if (deletedTencent) {
      await clearTencentFlashExhaustedMonth();
    }
    return projectAsrCredentials(providers, keys);
  }
};
