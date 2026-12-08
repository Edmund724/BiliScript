import {
  ASR_PROVIDER_KEYS_STORAGE,
  ASR_PROVIDERS_STORAGE,
  normalizeAsrProvider,
  resolveActiveAsrProviderId,
  type AsrProvider
} from "./asr-provider-normalize.js";
import { mergeTencentCredentials } from "./tencent-credentials.js";
import { createProviderStore } from "../core/provider-store.js";

export { ASR_PROVIDER_KEYS_STORAGE, ASR_PROVIDERS_STORAGE, resolveActiveAsrProviderId };
export type { AsrProvider } from "./asr-provider-normalize.js";

export const asrProviderStore = createProviderStore<AsrProvider>({
  listStorageKey: ASR_PROVIDERS_STORAGE,
  keysStorageKey: ASR_PROVIDER_KEYS_STORAGE,
  normalizeProvider: normalizeAsrProvider,
  mergeKey: (incomingKey, existingKey, provider) =>
    provider.type === "tencent-asr"
      ? mergeTencentCredentials(incomingKey, existingKey)
      : incomingKey
});
