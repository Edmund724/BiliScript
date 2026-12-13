import {
  CONFIG_BACKUP_APP,
  CONFIG_BACKUP_MAX_BYTES,
  CONFIG_BACKUP_SCHEMA_VERSION,
  ConfigBackupImportError,
  buildExportedProviderList,
  captureBackupAreaSnapshot,
  executeTransactionalBackupWrites,
  formatConfigBackupFilename,
  mergeProviderFamily,
  mergeSlashSkillsByCommand,
  overwriteProviderFamily,
  parseAndValidateConfigBackupCore,
  pickBackupAreaSnapshot,
  readProviderKeysMap,
  serializeConfigBackup,
  type BackupStorageWriteStep,
  type BiliScriptConfigBackupMcpToolPrefsV1,
  type ConfigBackupImportMode,
  type ConfigBackupStorageAdapter,
  type ConfigBackupStorageAreaName,
  type ConfigBackupSummary
} from "@biliscript/core/settings/config-backup";
import {
  DEFAULT_SETTINGS,
  type KnownSettingKey,
  type KnownSettings,
  type Settings
} from "@biliscript/core/settings/defaults";
import { SILICONFLOW_TRANSLATE_KEY_STORAGE } from "../ai/subtitle-translate-config.js";
import {
  ASR_PROVIDER_KEYS_STORAGE,
  ASR_PROVIDERS_STORAGE,
  normalizeAsrProvider,
  type AsrProvider
} from "@biliscript/core/asr/asr-provider-normalize";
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
  isGeminiLiveProvider,
  LIVE_PROVIDER_KEYS_STORAGE,
  LIVE_PROVIDERS_STORAGE,
  normalizeLiveProvider,
  type LiveProvider
} from "../live/live-provider-store.js";
import { normalizeSearchProviderOrder } from "@biliscript/core/search/search-order";
import { normalizeSearchProvider, type SearchProvider } from "@biliscript/core/search/search-provider-normalize";
import {
  SEARCH_PROVIDER_KEYS_STORAGE,
  SEARCH_PROVIDER_ORDER_STORAGE,
  SEARCH_PROVIDERS_STORAGE
} from "../search/search-provider-store.js";
import { supportsBrowserSidePanel, supportsLiveCompanion } from "../shared/runtime-capabilities.js";
import {
  AI_PROVIDER_KEYS_STORAGE,
  AI_PROVIDER_MODELS_LOCAL_KEY,
  AI_PROVIDERS_STORAGE,
  buildLocalModelsMap,
  buildSlimSyncAiProviders,
  normalizeAiProvider,
  normalizeLocalModelsMap,
  type AiProvider
} from "./ai-provider-store.js";
import {
  checkHostPermissionViaBackground,
  collectPermissionMatchPatterns,
  type HostPermissionResult
} from "./host-permissions.js";
import {
  mergeSettingsWithDefaults,
  normalizeSettingsPatch,
  stripUnsupportedRuntimeSettingsPatch
} from "./settings-store.js";

export {
  CONFIG_BACKUP_APP,
  CONFIG_BACKUP_MAX_BYTES,
  CONFIG_BACKUP_SCHEMA_VERSION,
  ConfigBackupImportError,
  formatConfigBackupFilename,
  serializeConfigBackup,
  type BiliScriptConfigBackupMcpToolPrefsV1,
  type ConfigBackupImportMode,
  type ConfigBackupStorageAdapter,
  type ConfigBackupStorageAreaName,
  type ConfigBackupSummary
};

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

export interface ExportConfigBackupOptions {
  includesSecrets?: boolean;
  storage?: ConfigBackupStorageAdapter;
  now?: Date;
}

export interface ValidatedConfigBackup {
  backup: BiliScriptConfigBackupV1;
  summary: ConfigBackupSummary;
}

export type ParseConfigBackupResult =
  | ({ ok: true } & ValidatedConfigBackup)
  | { ok: false; error: string };

export interface ImportConfigBackupOptions {
  mode: ConfigBackupImportMode;
  storage?: ConfigBackupStorageAdapter;
}

export interface ImportConfigBackupResult {
  mode: ConfigBackupImportMode;
  settings: Settings;
  providerCount: number;
  slashSkillCount: number;
  enabledOriginPatterns: string[];
}

const KNOWN_SETTING_KEYS = Object.keys(DEFAULT_SETTINGS) as KnownSettingKey[];

const BACKUP_SYNC_KEYS = [
  ...KNOWN_SETTING_KEYS,
  AI_PROVIDERS_STORAGE,
  ASR_PROVIDERS_STORAGE,
  LIVE_PROVIDERS_STORAGE,
  SEARCH_PROVIDERS_STORAGE,
  SEARCH_PROVIDER_ORDER_STORAGE
];

const BACKUP_LOCAL_KEYS = [
  AI_PROVIDER_KEYS_STORAGE,
  AI_PROVIDER_MODELS_LOCAL_KEY,
  ASR_PROVIDER_KEYS_STORAGE,
  LIVE_PROVIDER_KEYS_STORAGE,
  SEARCH_PROVIDER_KEYS_STORAGE,
  SILICONFLOW_TRANSLATE_KEY_STORAGE,
  CUSTOM_SLASH_SKILLS_STORAGE_KEY,
  CHAT_MCP_PREFS_STORAGE_KEY
];

function resolveStorageAdapter(storage?: ConfigBackupStorageAdapter): ConfigBackupStorageAdapter {
  if (storage) {
    return storage;
  }
  return {
    sync: chrome.storage.sync,
    local: chrome.storage.local
  };
}

function cloneSettingValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return [...value];
  }
  if (value && typeof value === "object") {
    return { ...value };
  }
  return value;
}

function pickKnownSettings(merged: Record<string, unknown>): Partial<KnownSettings> {
  const normalized = mergeSettingsWithDefaults(merged);
  const out: Record<string, unknown> = {};
  for (const key of KNOWN_SETTING_KEYS) {
    const value = normalized[key];
    if (value !== undefined) {
      out[key] = cloneSettingValue(value);
    }
  }
  return out as Partial<KnownSettings>;
}

const stripAiKey = ({ apiKey: _apiKey, ...rest }: ExportedAiProvider): AiProvider => rest;
const stripAsrKey = ({ apiKey: _apiKey, ...rest }: ExportedAsrProvider): AsrProvider => rest;
const stripLiveKey = ({ apiKey: _apiKey, ...rest }: ExportedLiveProvider): LiveProvider => rest;
const stripSearchKey = ({ apiKey: _apiKey, ...rest }: ExportedSearchProvider): SearchProvider => rest;

export async function exportConfigBackup(
  options: ExportConfigBackupOptions = {}
): Promise<BiliScriptConfigBackupV1> {
  const includesSecrets = options.includesSecrets === true;
  const storage = resolveStorageAdapter(options.storage);
  const now = options.now ?? new Date();

  const [syncData, localData] = await Promise.all([
    storage.sync.get(BACKUP_SYNC_KEYS),
    storage.local.get(BACKUP_LOCAL_KEYS)
  ]);

  const settings = pickKnownSettings(syncData || {});

  const aiKeys = readProviderKeysMap(localData?.[AI_PROVIDER_KEYS_STORAGE]);
  const localAiModels = normalizeLocalModelsMap(localData?.[AI_PROVIDER_MODELS_LOCAL_KEY]);
  const aiProviders = buildExportedProviderList(
    syncData?.[AI_PROVIDERS_STORAGE],
    normalizeAiProvider,
    aiKeys,
    {
      includesSecrets,
      enrich: (provider) => {
        const mergedModels = localAiModels[provider.id];
        return mergedModels && mergedModels.length > 0
          ? { ...provider, models: [...mergedModels] }
          : provider;
      }
    }
  );

  const asrKeys = readProviderKeysMap(localData?.[ASR_PROVIDER_KEYS_STORAGE]);
  const asrProviders = buildExportedProviderList(
    syncData?.[ASR_PROVIDERS_STORAGE],
    normalizeAsrProvider,
    asrKeys,
    { includesSecrets }
  );

  const liveKeys = readProviderKeysMap(localData?.[LIVE_PROVIDER_KEYS_STORAGE]);
  const liveProviders = buildExportedProviderList(
    syncData?.[LIVE_PROVIDERS_STORAGE],
    normalizeLiveProvider,
    liveKeys,
    {
      includesSecrets,
      redactSecret: isGeminiLiveProvider
    }
  );

  const searchKeys = readProviderKeysMap(localData?.[SEARCH_PROVIDER_KEYS_STORAGE]);
  const searchProviders = buildExportedProviderList(
    syncData?.[SEARCH_PROVIDERS_STORAGE],
    normalizeSearchProvider,
    searchKeys,
    { includesSecrets }
  );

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

export async function scanMissingHostPermissions(
  originPatterns: readonly string[],
  checkPermission: (target: unknown) => Promise<HostPermissionResult> = checkHostPermissionViaBackground
): Promise<string[]> {
  const uniquePatterns = collectPermissionMatchPatterns(originPatterns);
  if (uniquePatterns.length === 0) {
    return [];
  }
  const results = await Promise.all(
    uniquePatterns.map(async (origin) => ({
      origin,
      result: await checkPermission(origin)
    }))
  );
  return results.filter(({ result }) => result.status === "denied").map(({ origin }) => origin);
}

export function parseAndValidateConfigBackup(rawText: string): ParseConfigBackupResult {
  return parseAndValidateConfigBackupCore(rawText, {
    normalizeSettingsPatch,
    normalizeAiProvider,
    normalizeAsrProvider,
    normalizeLiveProvider,
    shouldStripLiveKey: isGeminiLiveProvider,
    normalizeSearchProvider,
    normalizeSlashSkills: normalizeCustomSlashSkills
  });
}

export async function hasLocalProviderSecrets(storage?: ConfigBackupStorageAdapter): Promise<boolean> {
  const adapter = resolveStorageAdapter(storage);
  const localData = await adapter.local.get([
    AI_PROVIDER_KEYS_STORAGE,
    ASR_PROVIDER_KEYS_STORAGE,
    LIVE_PROVIDER_KEYS_STORAGE,
    SEARCH_PROVIDER_KEYS_STORAGE,
    SILICONFLOW_TRANSLATE_KEY_STORAGE
  ]);
  const keyMaps = [
    readProviderKeysMap(localData?.[AI_PROVIDER_KEYS_STORAGE]),
    readProviderKeysMap(localData?.[ASR_PROVIDER_KEYS_STORAGE]),
    readProviderKeysMap(localData?.[LIVE_PROVIDER_KEYS_STORAGE]),
    readProviderKeysMap(localData?.[SEARCH_PROVIDER_KEYS_STORAGE])
  ];
  if (keyMaps.some((map) => Object.keys(map).length > 0)) {
    return true;
  }
  return Boolean(String(localData?.[SILICONFLOW_TRANSLATE_KEY_STORAGE] || "").trim());
}

export async function importConfigBackup(
  validated: ValidatedConfigBackup,
  options: ImportConfigBackupOptions
): Promise<ImportConfigBackupResult> {
  const { backup } = validated;
  const mode = options.mode;
  const storage = resolveStorageAdapter(options.storage);

  const [currentSync, currentLocal] = await Promise.all([
    storage.sync.get(BACKUP_SYNC_KEYS),
    storage.local.get(BACKUP_LOCAL_KEYS)
  ]);
  const initialSyncSnapshot = captureBackupAreaSnapshot(currentSync, BACKUP_SYNC_KEYS);
  const initialLocalSnapshot = captureBackupAreaSnapshot(currentLocal, BACKUP_LOCAL_KEYS);

  const syncWrite: Record<string, unknown> = {};
  const localWrite: Record<string, unknown> = {};
  const localRemove: string[] = [];

  let finalSettings: Settings;
  const preserveSidePanelPref = !supportsBrowserSidePanel();
  if (mode === "overwrite") {
    finalSettings = mergeSettingsWithDefaults(backup.settings);
    for (const key of KNOWN_SETTING_KEYS) {
      if (preserveSidePanelPref && key === "readerSplitLayout") {
        continue;
      }
      syncWrite[key] = finalSettings[key];
    }
    if (preserveSidePanelPref) {
      finalSettings = mergeSettingsWithDefaults({
        ...finalSettings,
        readerSplitLayout: currentSync?.readerSplitLayout
      });
    }
  } else {
    const patch = stripUnsupportedRuntimeSettingsPatch(normalizeSettingsPatch(backup.settings));
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) {
        syncWrite[key] = value;
      }
    }
    finalSettings = mergeSettingsWithDefaults({ ...(currentSync || {}), ...syncWrite });
  }

  const existingLocalAiModels = normalizeLocalModelsMap(currentLocal?.[AI_PROVIDER_MODELS_LOCAL_KEY]);
  const existingAiList = (
    Array.isArray(currentSync?.[AI_PROVIDERS_STORAGE]) ? currentSync[AI_PROVIDERS_STORAGE] : []
  )
    .map(normalizeAiProvider)
    .filter((p): p is AiProvider => Boolean(p))
    .map((provider) => {
      const localModels = existingLocalAiModels[provider.id];
      return localModels && localModels.length > 0 ? { ...provider, models: [...localModels] } : provider;
    });
  const existingAsrList = (
    Array.isArray(currentSync?.[ASR_PROVIDERS_STORAGE]) ? currentSync[ASR_PROVIDERS_STORAGE] : []
  )
    .map(normalizeAsrProvider)
    .filter((p): p is AsrProvider => Boolean(p));
  const existingLiveList = (
    Array.isArray(currentSync?.[LIVE_PROVIDERS_STORAGE]) ? currentSync[LIVE_PROVIDERS_STORAGE] : []
  )
    .map(normalizeLiveProvider)
    .filter((p): p is LiveProvider => Boolean(p));
  const existingSearchList = (
    Array.isArray(currentSync?.[SEARCH_PROVIDERS_STORAGE]) ? currentSync[SEARCH_PROVIDERS_STORAGE] : []
  )
    .map(normalizeSearchProvider)
    .filter((p): p is SearchProvider => Boolean(p));

  const existingAiKeys = readProviderKeysMap(currentLocal?.[AI_PROVIDER_KEYS_STORAGE]);
  const existingAsrKeys = readProviderKeysMap(currentLocal?.[ASR_PROVIDER_KEYS_STORAGE]);
  const existingLiveKeys = readProviderKeysMap(currentLocal?.[LIVE_PROVIDER_KEYS_STORAGE]);
  const existingSearchKeys = readProviderKeysMap(currentLocal?.[SEARCH_PROVIDER_KEYS_STORAGE]);

  let finalAi = existingAiList;
  let finalAsr = existingAsrList;
  let finalLive = existingLiveList;
  let finalSearch = existingSearchList;

  if (backup.providers || mode === "overwrite") {
    const incomingProviders = backup.providers ?? {};
    if (mode === "overwrite") {
      const aiRes = overwriteProviderFamily(incomingProviders.ai ?? [], stripAiKey);
      const asrRes = overwriteProviderFamily(incomingProviders.asr ?? [], stripAsrKey);
      const liveRes = overwriteProviderFamily(incomingProviders.live ?? [], stripLiveKey);
      const searchRes = overwriteProviderFamily(incomingProviders.search ?? [], stripSearchKey);

      finalAi = aiRes.list;
      finalAsr = asrRes.list;
      finalLive = liveRes.list;
      finalSearch = searchRes.list;

      syncWrite[AI_PROVIDERS_STORAGE] = buildSlimSyncAiProviders(aiRes.list);
      localWrite[AI_PROVIDER_MODELS_LOCAL_KEY] = buildLocalModelsMap(aiRes.list);
      localWrite[AI_PROVIDER_KEYS_STORAGE] = aiRes.keys;

      syncWrite[ASR_PROVIDERS_STORAGE] = asrRes.list;
      localWrite[ASR_PROVIDER_KEYS_STORAGE] = asrRes.keys;

      syncWrite[LIVE_PROVIDERS_STORAGE] = liveRes.list;
      localWrite[LIVE_PROVIDER_KEYS_STORAGE] = liveRes.keys;

      syncWrite[SEARCH_PROVIDERS_STORAGE] = searchRes.list;
      localWrite[SEARCH_PROVIDER_KEYS_STORAGE] = searchRes.keys;
      syncWrite[SEARCH_PROVIDER_ORDER_STORAGE] = normalizeSearchProviderOrder(
        incomingProviders.searchOrder ?? [],
        searchRes.list.map((p) => p.id)
      );

      const incomingTranslateKey = (incomingProviders.subtitleTranslateSiliconFlowKey || "").trim();
      if (incomingTranslateKey) {
        localWrite[SILICONFLOW_TRANSLATE_KEY_STORAGE] = incomingTranslateKey;
      } else {
        localRemove.push(SILICONFLOW_TRANSLATE_KEY_STORAGE);
      }
    } else {
      const aiRes = mergeProviderFamily(existingAiList, existingAiKeys, incomingProviders.ai ?? [], stripAiKey);
      const asrRes = mergeProviderFamily(existingAsrList, existingAsrKeys, incomingProviders.asr ?? [], stripAsrKey);
      const liveRes = mergeProviderFamily(existingLiveList, existingLiveKeys, incomingProviders.live ?? [], stripLiveKey);
      const searchRes = mergeProviderFamily(
        existingSearchList,
        existingSearchKeys,
        incomingProviders.search ?? [],
        stripSearchKey
      );

      finalAi = aiRes.list;
      finalAsr = asrRes.list;
      finalLive = liveRes.list;
      finalSearch = searchRes.list;

      syncWrite[AI_PROVIDERS_STORAGE] = buildSlimSyncAiProviders(aiRes.list);
      localWrite[AI_PROVIDER_MODELS_LOCAL_KEY] = buildLocalModelsMap(aiRes.list);
      localWrite[AI_PROVIDER_KEYS_STORAGE] = aiRes.keys;

      syncWrite[ASR_PROVIDERS_STORAGE] = asrRes.list;
      localWrite[ASR_PROVIDER_KEYS_STORAGE] = asrRes.keys;

      syncWrite[LIVE_PROVIDERS_STORAGE] = liveRes.list;
      localWrite[LIVE_PROVIDER_KEYS_STORAGE] = liveRes.keys;

      syncWrite[SEARCH_PROVIDERS_STORAGE] = searchRes.list;
      localWrite[SEARCH_PROVIDER_KEYS_STORAGE] = searchRes.keys;
      const existingOrder = Array.isArray(currentSync?.[SEARCH_PROVIDER_ORDER_STORAGE])
        ? currentSync[SEARCH_PROVIDER_ORDER_STORAGE]
        : [];
      const orderSource =
        incomingProviders.searchOrder && incomingProviders.searchOrder.length > 0
          ? [...incomingProviders.searchOrder, ...existingOrder]
          : existingOrder;
      syncWrite[SEARCH_PROVIDER_ORDER_STORAGE] = normalizeSearchProviderOrder(
        orderSource,
        searchRes.list.map((p) => p.id)
      );

      const incomingTranslateKey = (incomingProviders.subtitleTranslateSiliconFlowKey || "").trim();
      if (incomingTranslateKey) {
        localWrite[SILICONFLOW_TRANSLATE_KEY_STORAGE] = incomingTranslateKey;
      }
    }
  }

  const existingSlashSkills = normalizeCustomSlashSkills(currentLocal?.[CUSTOM_SLASH_SKILLS_STORAGE_KEY]);
  let finalSlashSkills = existingSlashSkills;
  if (mode === "overwrite") {
    finalSlashSkills = normalizeCustomSlashSkills(backup.slashSkills ?? []);
    localWrite[CUSTOM_SLASH_SKILLS_STORAGE_KEY] = finalSlashSkills;
  } else if (backup.slashSkills !== undefined) {
    finalSlashSkills = mergeSlashSkillsByCommand(
      existingSlashSkills,
      backup.slashSkills,
      normalizeCustomSlashSkills
    );
    localWrite[CUSTOM_SLASH_SKILLS_STORAGE_KEY] = finalSlashSkills;
  }

  if (mode === "overwrite") {
    localWrite[CHAT_MCP_PREFS_STORAGE_KEY] = {
      enabled: backup.mcpToolPrefs?.enabled === true,
      selectedServers: null,
      configRevision: 0
    };
  } else if (backup.mcpToolPrefs !== undefined) {
    const existingMcpPrefs = normalizeChatMcpLocalPrefs(currentLocal?.[CHAT_MCP_PREFS_STORAGE_KEY]);
    localWrite[CHAT_MCP_PREFS_STORAGE_KEY] = {
      ...existingMcpPrefs,
      enabled: backup.mcpToolPrefs.enabled
    };
  }

  const steps: BackupStorageWriteStep[] = [];
  const localWriteKeys = Object.keys(localWrite);
  if (localWriteKeys.length > 0) {
    steps.push({
      areaName: "local",
      area: storage.local,
      affectedKeys: localWriteKeys,
      snapshot: pickBackupAreaSnapshot(initialLocalSnapshot, localWriteKeys),
      apply: () => storage.local.set(localWrite)
    });
  }
  const localRemoveFn = storage.local.remove;
  if (localRemove.length > 0 && typeof localRemoveFn === "function") {
    const removeKeys = [...localRemove];
    steps.push({
      areaName: "local",
      area: storage.local,
      affectedKeys: removeKeys,
      snapshot: pickBackupAreaSnapshot(initialLocalSnapshot, removeKeys),
      apply: () => localRemoveFn.call(storage.local, removeKeys)
    });
  }
  const syncWriteKeys = Object.keys(syncWrite);
  if (syncWriteKeys.length > 0) {
    steps.push({
      areaName: "sync",
      area: storage.sync,
      affectedKeys: syncWriteKeys,
      snapshot: pickBackupAreaSnapshot(initialSyncSnapshot, syncWriteKeys),
      apply: () => storage.sync.set(syncWrite)
    });
  }

  await executeTransactionalBackupWrites(steps);

  const enabledUrls: string[] = [
    ...finalAi.filter((p) => p.enabled !== false).map((p) => p.baseUrl),
    ...finalAsr.filter((p) => p.enabled !== false).map((p) => p.baseUrl),
    ...(supportsLiveCompanion() ? finalLive.filter((p) => p.enabled !== false).map((p) => p.baseUrl) : []),
    ...finalSearch.filter((p) => p.enabled !== false).map((p) => p.baseUrl)
  ];
  const enabledOriginPatterns = collectPermissionMatchPatterns(enabledUrls);

  return {
    mode,
    settings: finalSettings,
    providerCount: finalAi.length + finalAsr.length + finalLive.length + finalSearch.length,
    slashSkillCount: finalSlashSkills.length,
    enabledOriginPatterns
  };
}
