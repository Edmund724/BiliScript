import type { LiveProvider } from "./live-provider-store.js";

export type LiveProviderListEntry = LiveProvider & { hasSavedKey: boolean };

export const LIVE_PROVIDERS_STORAGE = "liveProviders";
export const LIVE_PROVIDER_KEYS_STORAGE = "liveProviderKeys";

export const liveProviderStore = {
  async loadProviders(): Promise<LiveProviderListEntry[]> {
    return [];
  },
  async loadKeys(): Promise<Record<string, string>> {
    return {};
  },
  async saveProviders(_items: unknown[]): Promise<LiveProviderListEntry[]> {
    return [];
  },
  async deleteProvider(_providerId: string): Promise<LiveProviderListEntry[]> {
    return [];
  }
};
