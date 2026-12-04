import { SILICONFLOW_TRANSLATE_KEY_STORAGE } from "../ai/subtitle-translate-config.js";
import {
  ASR_PROVIDER_KEYS_STORAGE,
  ASR_PROVIDERS_STORAGE,
  type AsrProvider
} from "../asr/asr-provider-store.js";
import { normalizeAsrProvider } from "../asr/asr-provider-normalize.js";
import {
  CHAT_MCP_PREFS_STORAGE_KEY,
  normalizeChatMcpLocalPrefs
} from "../chat/mcp-prefs.js";
import {
  CUSTOM_SLASH_SKILLS_STORAGE_KEY,
  normalizeCustomSlashSkills,
  type CustomSlashSkill
} from "../chat/slash-skills.js";
import {
  LIVE_PROVIDER_KEYS_STORAGE,
  LIVE_PROVIDERS_STORAGE,
  normalizeLiveProvider,
  type LiveProvider
} from "../live/live-provider-store.js";
import { normalizeSearchProviderOrder } from "../search/search-order.js";
import { normalizeSearchProvider, type SearchProvider } from "../search/search-provider-normalize.js";
import {
  SEARCH_PROVIDER_KEYS_STORAGE,
  SEARCH_PROVIDER_ORDER_STORAGE,
  SEARCH_PROVIDERS_STORAGE
} from "../search/search-provider-store.js";
import type { StorageArea } from "../shared/storage-area.js";
import {
  AI_PROVIDER_KEYS_STORAGE,
  AI_PROVIDER_MODELS_LOCAL_KEY,
  AI_PROVIDERS_STORAGE,
  normalizeAiProvider,
  type AiProvider
} from "./ai-provider-store.js";
import { DEFAULT_SETTINGS, type KnownSettingKey, type KnownSettings } from "./defaults.js";
import type { ProviderKeys } from "./provider-store.js";
import { normalizeSettings } from "./settings-store.js";

export const CONFIG_BACKUP_APP = "biliscript" as const;
export const CONFIG_BACKUP_SCHEMA_VERSION = 1 as const;
export const CONFIG_BACKUP_MAX_BYTES = 1024 * 1024;

export interface ExportedAiProvider extends Omit<AiProvider, "hasSavedKey"> {
  apiKey: string;
}

export interface ExportedAsrProvider extends AsrProvider {
  apiKey: string;
}

export interface ExportedLiveProvider extends LiveProvider {
  apiKey: string;
}

export interface ExportedSearchProvider extends SearchProvider {
  apiKey: string;
}

export interface BiliScriptConfigBackupProvidersV1 {
  ai?: ExportedAiProvider[];
  asr?: ExportedAsrProvider[];
  live?: ExportedLiveProvider[];
  search?: ExportedSearchProvider[];
  searchOrder?: string[];
  subtitleTranslateSiliconFlowKey?: string;
}

export interface BiliScriptConfigBackupMcpToolPrefsV1 {
  enabled: boolean;
}

export interface BiliScriptConfigBackupV1 {
  app: typeof CONFIG_BACKUP_APP;
  schemaVersion: typeof CONFIG_BACKUP_SCHEMA_VERSION;
  exportedAt: string;
  includesSecrets: boolean;
  settings: Partial<KnownSettings>;
  providers?: BiliScriptConfigBackupProvidersV1;
  slashSkills?: CustomSlashSkill[];
  mcpToolPrefs?: BiliScriptConfigBackupMcpToolPrefsV1;
}

export interface ConfigBackupStorageAdapter {
  sync: StorageArea;
  local: StorageArea;
}

export interface ExportConfigBackupOptions {
  includesSecrets?: boolean;
  storage?: ConfigBackupStorageAdapter;
  now?: Date;
}

const KNOWN_SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as KnownSettingKey[];

function resolveStorageAdapter(storage?: ConfigBackupStorageAdapter): ConfigBackupStorageAdapter {
  if (storage) {
    return storage;
  }
  return {
    sync: chrome.storage.sync,
    local: chrome.storage.local
  };
}

function readKeysMap(raw: unknown): ProviderKeys {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out: ProviderKeys = {};
  for (const [id, val] of Object.entries(raw)) {
    const trimmedId = String(id || "").trim();
    const trimmedVal = String(val || "").trim();
    if (trimmedId && trimmedVal) {
      out[trimmedId] = trimmedVal;
    }
  }
  return out;
}

function readLocalAiModels(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string[]> = {};
  for (const [id, value] of Object.entries(raw)) {
    const trimmedId = String(id || "").trim();
    if (!trimmedId || !Array.isArray(value)) continue;
    const seen = new Set<string>();
    const models: string[] = [];
    for (const item of value) {
      const m = String(item ?? "").trim();
      if (!m || seen.has(m)) continue;
      seen.add(m);
      models.push(m);
    }
    if (models.length > 0) {
      out[trimmedId] = models;
    }
  }
  return out;
}

function pickKnownSettings(merged: Record<string, unknown>): Partial<KnownSettings> {
  const normalized = normalizeSettings({ ...DEFAULT_SETTINGS, ...merged });
  const out: Record<string, unknown> = {};
  for (const key of KNOWN_SETTING_KEYS) {
    const value = normalized[key];
    if (value !== undefined) {
      out[key] =
        Array.isArray(value)
          ? [...value]
          : value && typeof value === "object"
            ? { ...(value as Record<string, unknown>) }
            : value;
    }
  }
  return out as Partial<KnownSettings>;
}

export function formatConfigBackupFilename(includesSecrets: boolean, now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  const suffix = includesSecrets ? "-with-keys" : "";
  return `biliscript-config${suffix}-${year}-${month}-${day}.json`;
}

export function serializeConfigBackup(backup: BiliScriptConfigBackupV1): string {
  return `${JSON.stringify(backup, null, 2)}\n`;
}

export async function exportConfigBackup(
  options: ExportConfigBackupOptions = {}
): Promise<BiliScriptConfigBackupV1> {
  const includesSecrets = options.includesSecrets === true;
  const storage = resolveStorageAdapter(options.storage);
  const now = options.now ?? new Date();

  const syncKeys = [
    ...KNOWN_SETTING_KEYS,
    AI_PROVIDERS_STORAGE,
    ASR_PROVIDERS_STORAGE,
    LIVE_PROVIDERS_STORAGE,
    SEARCH_PROVIDERS_STORAGE,
    SEARCH_PROVIDER_ORDER_STORAGE
  ];
  const localKeys = [
    AI_PROVIDER_KEYS_STORAGE,
    AI_PROVIDER_MODELS_LOCAL_KEY,
    ASR_PROVIDER_KEYS_STORAGE,
    LIVE_PROVIDER_KEYS_STORAGE,
    SEARCH_PROVIDER_KEYS_STORAGE,
    SILICONFLOW_TRANSLATE_KEY_STORAGE,
    CUSTOM_SLASH_SKILLS_STORAGE_KEY,
    CHAT_MCP_PREFS_STORAGE_KEY
  ];

  const [syncData, localData] = await Promise.all([
    storage.sync.get(syncKeys),
    storage.local.get(localKeys)
  ]);

  const settings = pickKnownSettings(syncData || {});

  const aiKeys = readKeysMap(localData?.[AI_PROVIDER_KEYS_STORAGE]);
  const localAiModels = readLocalAiModels(localData?.[AI_PROVIDER_MODELS_LOCAL_KEY]);
  const rawAiList = Array.isArray(syncData?.[AI_PROVIDERS_STORAGE]) ? syncData[AI_PROVIDERS_STORAGE] : [];
  const aiProviders: ExportedAiProvider[] = [];
  for (const item of rawAiList) {
    const normalized = normalizeAiProvider(item);
    if (!normalized) continue;
    const mergedModels = localAiModels[normalized.id];
    const provider: ExportedAiProvider = {
      ...normalized,
      ...(mergedModels && mergedModels.length > 0 ? { models: [...mergedModels] } : {}),
      apiKey: includesSecrets ? aiKeys[normalized.id] || "" : ""
    };
    aiProviders.push(provider);
  }

  const asrKeys = readKeysMap(localData?.[ASR_PROVIDER_KEYS_STORAGE]);
  const rawAsrList = Array.isArray(syncData?.[ASR_PROVIDERS_STORAGE]) ? syncData[ASR_PROVIDERS_STORAGE] : [];
  const asrProviders: ExportedAsrProvider[] = [];
  for (const item of rawAsrList) {
    const normalized = normalizeAsrProvider(item);
    if (!normalized) continue;
    asrProviders.push({
      ...normalized,
      apiKey: includesSecrets ? asrKeys[normalized.id] || "" : ""
    });
  }

  const liveKeys = readKeysMap(localData?.[LIVE_PROVIDER_KEYS_STORAGE]);
  const rawLiveList = Array.isArray(syncData?.[LIVE_PROVIDERS_STORAGE]) ? syncData[LIVE_PROVIDERS_STORAGE] : [];
  const liveProviders: ExportedLiveProvider[] = [];
  for (const item of rawLiveList) {
    const normalized = normalizeLiveProvider(item);
    if (!normalized) continue;
    liveProviders.push({
      ...normalized,
      apiKey: includesSecrets ? liveKeys[normalized.id] || "" : ""
    });
  }

  const searchKeys = readKeysMap(localData?.[SEARCH_PROVIDER_KEYS_STORAGE]);
  const rawSearchList = Array.isArray(syncData?.[SEARCH_PROVIDERS_STORAGE])
    ? syncData[SEARCH_PROVIDERS_STORAGE]
    : [];
  const searchProviders: ExportedSearchProvider[] = [];
  for (const item of rawSearchList) {
    const normalized = normalizeSearchProvider(item);
    if (!normalized) continue;
    searchProviders.push({
      ...normalized,
      apiKey: includesSecrets ? searchKeys[normalized.id] || "" : ""
    });
  }

  const searchOrder = normalizeSearchProviderOrder(
    syncData?.[SEARCH_PROVIDER_ORDER_STORAGE],
    searchProviders.map((provider) => provider.id)
  );

  const rawTranslateKey = String(localData?.[SILICONFLOW_TRANSLATE_KEY_STORAGE] || "").trim();
  const subtitleTranslateSiliconFlowKey = includesSecrets ? rawTranslateKey : "";

  const slashSkills = normalizeCustomSlashSkills(localData?.[CUSTOM_SLASH_SKILLS_STORAGE_KEY]);
  const mcpPrefs = normalizeChatMcpLocalPrefs(localData?.[CHAT_MCP_PREFS_STORAGE_KEY]);

  return {
    app: CONFIG_BACKUP_APP,
    schemaVersion: CONFIG_BACKUP_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    includesSecrets,
    settings,
    providers: {
      ai: aiProviders,
      asr: asrProviders,
      live: liveProviders,
      search: searchProviders,
      searchOrder,
      subtitleTranslateSiliconFlowKey
    },
    slashSkills,
    mcpToolPrefs: {
      enabled: mcpPrefs.enabled
    }
  };
}
