import { DEFAULT_SETTINGS, type Settings } from "./defaults.js";
import { getMergedSettings } from "./settings-store.js";
import type { ProviderBase, ProviderKeys } from "./provider-store.js";
import {
  aiProviderStore,
  AI_PROVIDERS_STORAGE,
  AI_PROVIDER_KEYS_STORAGE,
  AI_PROVIDER_MODELS_LOCAL_KEY,
  type AiProvider
} from "./ai-provider-store.js";
import { asrProviderStore, ASR_PROVIDERS_STORAGE, ASR_PROVIDER_KEYS_STORAGE, type AsrProvider } from "../asr/asr-provider-store.js";
import { OFFLINE_ASR_FORCE_WASM_STORAGE_KEY } from "../asr/offline-model-protocol.js";
import { searchProviderStore, SEARCH_PROVIDER_ORDER_STORAGE, SEARCH_PROVIDERS_STORAGE, SEARCH_PROVIDER_KEYS_STORAGE } from "../search/search-provider-store.js";
import { liveProviderStore, LIVE_PROVIDERS_STORAGE, LIVE_PROVIDER_KEYS_STORAGE, type LiveProvider } from "../live/live-provider-store.js";
import type { SearchProvider } from "../search/search-provider-normalize.js";
import { normalizeSearchProviderOrder } from "../search/search-order.js";
import { SEARCH_HEALTH_KEY, readSearchHealth, type SearchHealthMap } from "../search/search-health.js";
import { withTimeout } from "../shared/error-helpers.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";

const PROVIDER_FAMILIES = ["ai", "asr", "search", "live"] as const;

export type ProviderFamily = (typeof PROVIDER_FAMILIES)[number];

interface ProviderFamilyMap {
  ai: AiProvider;
  asr: AsrProvider;
  search: SearchProvider;
  live: LiveProvider;
}

export interface ProviderStoreSnapshot<T extends ProviderBase = ProviderBase> {
  providers: Array<T & { hasSavedKey: boolean }>;
  keys: ProviderKeys;
}

interface ProviderFamilyKeyPair {
  list: string;
  keys: string;
  extraLocalKeys?: readonly string[];
}

const PROVIDER_FAMILY_KEY_PAIRS: Record<ProviderFamily, ProviderFamilyKeyPair> = {
  ai: {
    list: AI_PROVIDERS_STORAGE,
    keys: AI_PROVIDER_KEYS_STORAGE,
    extraLocalKeys: [AI_PROVIDER_MODELS_LOCAL_KEY]
  },
  asr: { list: ASR_PROVIDERS_STORAGE, keys: ASR_PROVIDER_KEYS_STORAGE },
  search: { list: SEARCH_PROVIDERS_STORAGE, keys: SEARCH_PROVIDER_KEYS_STORAGE },
  live: { list: LIVE_PROVIDERS_STORAGE, keys: LIVE_PROVIDER_KEYS_STORAGE }
};

function keyFace({ list, keys, extraLocalKeys = [] }: ProviderFamilyKeyPair): readonly string[] {
  return [list, keys, ...extraLocalKeys];
}

export const PROVIDER_FAMILY_STORAGE_KEYS: Record<ProviderFamily, readonly string[]> = {
  ai: keyFace(PROVIDER_FAMILY_KEY_PAIRS.ai),
  asr: keyFace(PROVIDER_FAMILY_KEY_PAIRS.asr),
  search: keyFace(PROVIDER_FAMILY_KEY_PAIRS.search),
  live: keyFace(PROVIDER_FAMILY_KEY_PAIRS.live)
};

const SETTINGS_DOMAIN_KEYS: ReadonlySet<string> = new Set(Object.keys(DEFAULT_SETTINGS));

export type SnapshotDomain = ProviderFamily | "settings" | "searchOrder" | "searchHealth" | "offlineAsr";

export interface SnapshotStorageKey {
  key: string;
  area: "sync" | "local";
  domain: SnapshotDomain;
}

export const SNAPSHOT_STORAGE_KEYS: readonly SnapshotStorageKey[] = Object.freeze([
  ...[...SETTINGS_DOMAIN_KEYS].map(
    (key): SnapshotStorageKey => ({ key, area: "sync", domain: "settings" })
  ),
  ...PROVIDER_FAMILIES.flatMap(
    (family): SnapshotStorageKey[] => [
      { key: PROVIDER_FAMILY_KEY_PAIRS[family].list, area: "sync", domain: family },
      { key: PROVIDER_FAMILY_KEY_PAIRS[family].keys, area: "local", domain: family },
      ...(PROVIDER_FAMILY_KEY_PAIRS[family].extraLocalKeys ?? []).map(
        (key): SnapshotStorageKey => ({ key, area: "local", domain: family })
      )
    ]
  ),
  { key: SEARCH_PROVIDER_ORDER_STORAGE, area: "sync", domain: "searchOrder" },
  { key: SEARCH_HEALTH_KEY, area: "local", domain: "searchHealth" },
  ...(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox"
    ? []
    : [{ key: OFFLINE_ASR_FORCE_WASM_STORAGE_KEY, area: "local" as const, domain: "offlineAsr" as const }])
]);

const SNAPSHOT_DOMAIN_BY_KEY: ReadonlyMap<string, SnapshotDomain> = new Map(
  SNAPSHOT_STORAGE_KEYS.map(({ key, domain }) => [key, domain] as const)
);

const SNAPSHOT_AREA_BY_KEY: ReadonlyMap<string, "sync" | "local"> = new Map(
  SNAPSHOT_STORAGE_KEYS.map(({ key, area }) => [key, area] as const)
);

type FamilyStoreReader<T extends ProviderBase> = {
  loadProviders: () => Promise<Array<T & { hasSavedKey: boolean }>>;
  loadKeys: () => Promise<ProviderKeys>;
};

interface FamilyCacheSlot<T extends ProviderBase> {
  get(): Promise<ProviderStoreSnapshot<T>>;
  invalidate(): void;
}

function createFamilyCacheSlot<T extends ProviderBase>(
  store: FamilyStoreReader<T>
): FamilyCacheSlot<T> {
  let cached: Promise<ProviderStoreSnapshot<T>> | null = null;
  return {
    get() {
      if (cached) return cached;
      const read = Promise.all([store.loadProviders(), store.loadKeys()]).then(
        ([providers, keys]) => ({ providers, keys })
      );
      read.catch(() => {
        if (cached === read) cached = null;
      });
      cached = read;
      return read;
    },
    invalidate() {
      cached = null;
    }
  };
}

let settingsCache: Promise<Settings> | null = null;
const familyCacheSlots: { [F in ProviderFamily]: FamilyCacheSlot<ProviderFamilyMap[F]> } = {
  ai: createFamilyCacheSlot(aiProviderStore),
  asr: createFamilyCacheSlot(asrProviderStore),
  search: createFamilyCacheSlot(searchProviderStore),
  live: createFamilyCacheSlot(liveProviderStore)
};
let searchOrderCache: Promise<Record<string, unknown> | undefined> | null = null;
let searchHealthCache: Promise<SearchHealthMap> | null = null;
let offlineAsrForceWasmCache: Promise<boolean> | null = null;

export function getSettingsSnapshot(): Promise<Settings> {
  settingsCache ??= getMergedSettings();
  return settingsCache;
}

export function getProviderStore<F extends ProviderFamily>(
  family: F
): Promise<ProviderStoreSnapshot<ProviderFamilyMap[F]>> {
  return familyCacheSlots[family].get();
}

export async function getSearchProviderOrder(): Promise<string[]> {
  try {
    searchOrderCache ??= withTimeout(
      chrome.storage.sync.get([SEARCH_PROVIDER_ORDER_STORAGE]),
      5000,
      new Error("storage timeout")
    ).catch(() => undefined);
    const stored = await searchOrderCache;
    const { providers } = await getProviderStore("search");
    return normalizeSearchProviderOrder(
      stored?.[SEARCH_PROVIDER_ORDER_STORAGE],
      providers.map((provider) => provider.id)
    );
  } catch {
    return [];
  }
}

export async function getSearchHealth(): Promise<SearchHealthMap> {
  try {
    searchHealthCache ??= withTimeout(
      readSearchHealth(),
      5000,
      new Error("storage timeout")
    ).catch(() => ({}));
    return await searchHealthCache;
  } catch {
    return {};
  }
}

export async function getOfflineAsrForceWasmSnapshot(): Promise<boolean> {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    return false;
  }
  try {
    offlineAsrForceWasmCache ??= withTimeout(
      chrome.storage.local
        .get([OFFLINE_ASR_FORCE_WASM_STORAGE_KEY])
        .then((data) => Boolean(data?.[OFFLINE_ASR_FORCE_WASM_STORAGE_KEY])),
      5000,
      new Error("storage timeout")
    ).catch(() => false);
    return await offlineAsrForceWasmCache;
  } catch {
    return false;
  }
}

export function invalidate(storageKeys: readonly string[]): void {
  for (const key of storageKeys) {
    const domain = SNAPSHOT_DOMAIN_BY_KEY.get(key);
    if (domain === "settings") {
      settingsCache = null;
    } else if (domain === "searchOrder") {
      searchOrderCache = null;
    } else if (domain === "searchHealth") {
      searchHealthCache = null;
    } else if (domain === "offlineAsr") {
      if (!(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox")) {
        offlineAsrForceWasmCache = null;
      }
    } else if (domain) {
      familyCacheSlots[domain].invalidate();
    }
  }
}

export function invalidatingWrite<TArgs extends unknown[], TResult>(
  write: (...args: TArgs) => Promise<TResult>,
  storageKeys: readonly string[] | ((...args: TArgs) => readonly string[])
): (...args: TArgs) => Promise<TResult> {
  return async (...args: TArgs) => {
    const result = await write(...args);
    invalidate(typeof storageKeys === "function" ? storageKeys(...args) : storageKeys);
    return result;
  };
}

export async function writeSnapshotKeys(changes: Record<string, unknown>): Promise<void> {
  const syncChanges: Record<string, unknown> = {};
  const localChanges: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(changes)) {
    const area = SNAPSHOT_AREA_BY_KEY.get(key);
    if (!area) {
      throw new Error(`未知的设置快照键：${key}（键面见 SNAPSHOT_STORAGE_KEYS）`);
    }
    (area === "sync" ? syncChanges : localChanges)[key] = value;
  }
  const syncKeys = Object.keys(syncChanges);
  if (syncKeys.length > 0) {
    await chrome.storage.sync.set(syncChanges);
    invalidate(syncKeys);
  }
  const localKeys = Object.keys(localChanges);
  if (localKeys.length > 0) {
    await chrome.storage.local.set(localChanges);
    invalidate(localKeys);
  }
}

watchStorageKeys(
  (changes) => {
    invalidate(Object.keys(changes));
  },
  {
    sync: SNAPSHOT_STORAGE_KEYS.filter((entry) => entry.area === "sync").map((entry) => entry.key),
    local: SNAPSHOT_STORAGE_KEYS.filter((entry) => entry.area === "local").map((entry) => entry.key)
  }
);
