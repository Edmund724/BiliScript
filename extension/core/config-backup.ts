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
  buildLocalModelsMap,
  buildSlimSyncAiProviders,
  normalizeAiProvider,
  type AiProvider
} from "./ai-provider-store.js";
import { DEFAULT_SETTINGS, type KnownSettingKey, type KnownSettings, type Settings } from "./defaults.js";
import {
  checkHostPermissionViaBackground,
  collectPermissionMatchPatterns,
  type HostPermissionResult
} from "./host-permissions.js";
import { normalizeBaseUrl } from "./presets.js";
import type { ProviderKeys } from "./provider-store.js";
import { invalidate, SNAPSHOT_STORAGE_KEYS } from "./settings-snapshot.js";
import { normalizeSettings, normalizeSettingsPatch } from "./settings-store.js";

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

export type ConfigBackupImportMode = "merge" | "overwrite";

export interface ConfigBackupSummary {
  providerCount: number;
  slashSkillCount: number;
  includesSecrets: boolean;
  hasAnyIncomingSecret: boolean;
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

const utf8Encoder = new TextEncoder();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readTrimmedApiKey(item: unknown): string {
  if (!isPlainRecord(item) || typeof item.apiKey !== "string") {
    return "";
  }
  return item.apiKey.trim();
}

function parseProviderList<T extends { id: string }>(
  rawList: unknown,
  normalize: (item: unknown) => T | null,
  options: { stripKey?: (provider: T) => boolean } = {}
): Array<T & { apiKey: string }> {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const seenIds = new Set<string>();
  const out: Array<T & { apiKey: string }> = [];
  for (const item of rawList) {
    const normalized = normalize(item);
    if (!normalized || seenIds.has(normalized.id)) continue;
    seenIds.add(normalized.id);
    const apiKey = options.stripKey?.(normalized) ? "" : readTrimmedApiKey(item);
    out.push({ ...normalized, apiKey });
  }
  return out;
}

export function parseAndValidateConfigBackup(rawText: string): ParseConfigBackupResult {
  if (typeof rawText !== "string") {
    return { ok: false, error: "配置文件内容无效" };
  }
  if (utf8Encoder.encode(rawText).length > CONFIG_BACKUP_MAX_BYTES) {
    return { ok: false, error: "配置文件超过 1 MB 上限，已取消导入" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return { ok: false, error: "文件不是有效的 JSON 格式" };
  }

  if (!isPlainRecord(parsed)) {
    return { ok: false, error: "配置文件顶层结构必须为 JSON 对象" };
  }

  if (parsed.app !== CONFIG_BACKUP_APP) {
    return { ok: false, error: "该文件不是 BiliScript 配置备份包" };
  }

  if (parsed.schemaVersion !== CONFIG_BACKUP_SCHEMA_VERSION) {
    return { ok: false, error: "不支持的配置备份版本（仅支持 schemaVersion: 1）" };
  }

  if (parsed.settings !== undefined && !isPlainRecord(parsed.settings)) {
    return { ok: false, error: "配置备份包中的 settings 字段格式无效" };
  }

  const settings = normalizeSettingsPatch(parsed.settings ?? {});
  const includesSecrets = parsed.includesSecrets === true;
  const exportedAt =
    typeof parsed.exportedAt === "string" && parsed.exportedAt.trim()
      ? parsed.exportedAt.trim()
      : new Date().toISOString();

  const rawProviders = isPlainRecord(parsed.providers) ? parsed.providers : undefined;
  const ai = parseProviderList(rawProviders?.ai, normalizeAiProvider);
  const asr = parseProviderList(rawProviders?.asr, normalizeAsrProvider);
  const live = parseProviderList(rawProviders?.live, normalizeLiveProvider, {
    stripKey: (p) => p.type === "gemini-live" || p.presetId === "gemini-live"
  });
  const search = parseProviderList(rawProviders?.search, normalizeSearchProvider);
  const searchOrder = Array.isArray(rawProviders?.searchOrder)
    ? rawProviders.searchOrder.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  const subtitleTranslateSiliconFlowKey =
    typeof rawProviders?.subtitleTranslateSiliconFlowKey === "string"
      ? rawProviders.subtitleTranslateSiliconFlowKey.trim()
      : "";

  const slashSkills =
    parsed.slashSkills !== undefined ? normalizeCustomSlashSkills(parsed.slashSkills) : undefined;

  const mcpToolPrefs =
    isPlainRecord(parsed.mcpToolPrefs) && typeof parsed.mcpToolPrefs.enabled === "boolean"
      ? { enabled: parsed.mcpToolPrefs.enabled }
      : undefined;

  const hasAnyIncomingSecret =
    ai.some((p) => Boolean(p.apiKey)) ||
    asr.some((p) => Boolean(p.apiKey)) ||
    live.some((p) => Boolean(p.apiKey)) ||
    search.some((p) => Boolean(p.apiKey)) ||
    Boolean(subtitleTranslateSiliconFlowKey);

  const backup: BiliScriptConfigBackupV1 = {
    app: CONFIG_BACKUP_APP,
    schemaVersion: CONFIG_BACKUP_SCHEMA_VERSION,
    exportedAt,
    includesSecrets,
    settings,
    ...(rawProviders
      ? {
          providers: {
            ai,
            asr,
            live,
            search,
            searchOrder,
            subtitleTranslateSiliconFlowKey
          }
        }
      : {}),
    ...(slashSkills !== undefined ? { slashSkills } : {}),
    ...(mcpToolPrefs !== undefined ? { mcpToolPrefs } : {})
  };

  return {
    ok: true,
    backup,
    summary: {
      providerCount: ai.length + asr.length + live.length + search.length,
      slashSkillCount: slashSkills?.length ?? 0,
      includesSecrets,
      hasAnyIncomingSecret
    }
  };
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
    readKeysMap(localData?.[AI_PROVIDER_KEYS_STORAGE]),
    readKeysMap(localData?.[ASR_PROVIDER_KEYS_STORAGE]),
    readKeysMap(localData?.[LIVE_PROVIDER_KEYS_STORAGE]),
    readKeysMap(localData?.[SEARCH_PROVIDER_KEYS_STORAGE])
  ];
  if (keyMaps.some((map) => Object.keys(map).length > 0)) {
    return true;
  }
  return Boolean(String(localData?.[SILICONFLOW_TRANSLATE_KEY_STORAGE] || "").trim());
}

interface MergeableProvider {
  id: string;
  presetId: string;
  baseUrl: string;
  type?: string;
  protocol?: string;
}

function normalizedUrlKey(baseUrl: string): string {
  return normalizeBaseUrl(baseUrl).toLowerCase();
}

function providerDiscriminator(provider: MergeableProvider): string {
  return String(provider.type || provider.protocol || "").trim().toLowerCase();
}

function mergeProviderFamily<T extends MergeableProvider>(
  existingList: readonly T[],
  existingKeys: ProviderKeys,
  incomingList: ReadonlyArray<T & { apiKey: string }>
): { list: T[]; keys: ProviderKeys } {
  const matchedExistingIds = new Set<string>();
  const nextList: T[] = [];
  const nextKeys: ProviderKeys = {};

  function findMatch(incoming: T): T | undefined {
    const byId = existingList.find((item) => !matchedExistingIds.has(item.id) && item.id === incoming.id);
    if (byId) return byId;

    const incomingPreset = String(incoming.presetId || "").trim();
    if (incomingPreset && incomingPreset !== "custom") {
      const incomingDisc = providerDiscriminator(incoming);
      const byPreset = existingList.find(
        (item) =>
          !matchedExistingIds.has(item.id) &&
          item.presetId === incomingPreset &&
          (!incomingDisc || !providerDiscriminator(item) || providerDiscriminator(item) === incomingDisc)
      );
      if (byPreset) return byPreset;
    }

    const incomingUrl = normalizedUrlKey(incoming.baseUrl);
    if (incomingUrl) {
      const incomingDisc = providerDiscriminator(incoming);
      const byUrl = existingList.find(
        (item) =>
          !matchedExistingIds.has(item.id) &&
          normalizedUrlKey(item.baseUrl) === incomingUrl &&
          providerDiscriminator(item) === incomingDisc
      );
      if (byUrl) return byUrl;
    }

    return undefined;
  }

  for (const incoming of incomingList) {
    const { apiKey: incomingKey, ...providerWithoutKey } = incoming;
    const matched = findMatch(incoming);
    if (matched) {
      matchedExistingIds.add(matched.id);
    }
    const cleanProvider = providerWithoutKey as unknown as T;
    nextList.push(cleanProvider);

    const preservedKey = matched ? existingKeys[matched.id] || "" : "";
    const resolvedKey = incomingKey || preservedKey;
    if (resolvedKey) {
      nextKeys[cleanProvider.id] = resolvedKey;
    }
  }

  const usedIds = new Set(nextList.map((item) => item.id));
  for (const existing of existingList) {
    if (matchedExistingIds.has(existing.id) || usedIds.has(existing.id)) {
      continue;
    }
    nextList.push(existing);
    if (existingKeys[existing.id]) {
      nextKeys[existing.id] = existingKeys[existing.id]!;
    }
  }

  return { list: nextList, keys: nextKeys };
}

function overwriteProviderFamily<T extends { id: string }>(
  incomingList: ReadonlyArray<T & { apiKey: string }>
): { list: T[]; keys: ProviderKeys } {
  const nextList: T[] = [];
  const nextKeys: ProviderKeys = {};
  for (const incoming of incomingList) {
    const { apiKey, ...rest } = incoming;
    const clean = rest as unknown as T;
    nextList.push(clean);
    if (apiKey) {
      nextKeys[clean.id] = apiKey;
    }
  }
  return { list: nextList, keys: nextKeys };
}

function mergeSlashSkills(
  existing: readonly CustomSlashSkill[],
  incoming: readonly CustomSlashSkill[]
): CustomSlashSkill[] {
  const byCommand = new Map<string, CustomSlashSkill>();
  const order: string[] = [];
  for (const skill of existing) {
    byCommand.set(skill.command, skill);
    order.push(skill.command);
  }
  for (const skill of incoming) {
    const prev = byCommand.get(skill.command);
    if (prev) {
      byCommand.set(skill.command, {
        ...skill,
        id: prev.id
      });
    } else {
      byCommand.set(skill.command, skill);
      order.push(skill.command);
    }
  }
  const merged = order
    .map((command) => byCommand.get(command))
    .filter((skill): skill is CustomSlashSkill => Boolean(skill));
  return normalizeCustomSlashSkills(merged);
}

export async function importConfigBackup(
  validated: ValidatedConfigBackup,
  options: ImportConfigBackupOptions
): Promise<ImportConfigBackupResult> {
  const { backup } = validated;
  const mode = options.mode;
  const storage = resolveStorageAdapter(options.storage);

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

  const [currentSync, currentLocal] = await Promise.all([
    storage.sync.get(syncKeys),
    storage.local.get(localKeys)
  ]);

  const syncWrite: Record<string, unknown> = {};
  const localWrite: Record<string, unknown> = {};
  const localRemove: string[] = [];

  let finalSettings: Settings;
  if (mode === "overwrite") {
    finalSettings = normalizeSettings({ ...DEFAULT_SETTINGS, ...backup.settings });
    for (const key of KNOWN_SETTING_KEYS) {
      syncWrite[key] = finalSettings[key];
    }
  } else {
    const patch = normalizeSettingsPatch(backup.settings);
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) {
        syncWrite[key] = value;
      }
    }
    finalSettings = normalizeSettings({ ...DEFAULT_SETTINGS, ...(currentSync || {}), ...syncWrite });
  }

  const existingLocalAiModels = readLocalAiModels(currentLocal?.[AI_PROVIDER_MODELS_LOCAL_KEY]);
  const existingAiList = (Array.isArray(currentSync?.[AI_PROVIDERS_STORAGE]) ? currentSync[AI_PROVIDERS_STORAGE] : [])
    .map(normalizeAiProvider)
    .filter((p): p is AiProvider => Boolean(p))
    .map((provider) => {
      const localModels = existingLocalAiModels[provider.id];
      return localModels && localModels.length > 0 ? { ...provider, models: [...localModels] } : provider;
    });
  const existingAsrList = (Array.isArray(currentSync?.[ASR_PROVIDERS_STORAGE]) ? currentSync[ASR_PROVIDERS_STORAGE] : [])
    .map(normalizeAsrProvider)
    .filter((p): p is AsrProvider => Boolean(p));
  const existingLiveList = (Array.isArray(currentSync?.[LIVE_PROVIDERS_STORAGE]) ? currentSync[LIVE_PROVIDERS_STORAGE] : [])
    .map(normalizeLiveProvider)
    .filter((p): p is LiveProvider => Boolean(p));
  const existingSearchList = (
    Array.isArray(currentSync?.[SEARCH_PROVIDERS_STORAGE]) ? currentSync[SEARCH_PROVIDERS_STORAGE] : []
  )
    .map(normalizeSearchProvider)
    .filter((p): p is SearchProvider => Boolean(p));

  const existingAiKeys = readKeysMap(currentLocal?.[AI_PROVIDER_KEYS_STORAGE]);
  const existingAsrKeys = readKeysMap(currentLocal?.[ASR_PROVIDER_KEYS_STORAGE]);
  const existingLiveKeys = readKeysMap(currentLocal?.[LIVE_PROVIDER_KEYS_STORAGE]);
  const existingSearchKeys = readKeysMap(currentLocal?.[SEARCH_PROVIDER_KEYS_STORAGE]);

  let finalAi = existingAiList;
  let finalAsr = existingAsrList;
  let finalLive = existingLiveList;
  let finalSearch = existingSearchList;

  if (backup.providers || mode === "overwrite") {
    const incomingProviders = backup.providers ?? {};
    if (mode === "overwrite") {
      const aiRes = overwriteProviderFamily(incomingProviders.ai ?? []);
      const asrRes = overwriteProviderFamily(incomingProviders.asr ?? []);
      const liveRes = overwriteProviderFamily(incomingProviders.live ?? []);
      const searchRes = overwriteProviderFamily(incomingProviders.search ?? []);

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
      const aiRes = mergeProviderFamily(existingAiList, existingAiKeys, incomingProviders.ai ?? []);
      const asrRes = mergeProviderFamily(existingAsrList, existingAsrKeys, incomingProviders.asr ?? []);
      const liveRes = mergeProviderFamily(existingLiveList, existingLiveKeys, incomingProviders.live ?? []);
      const searchRes = mergeProviderFamily(existingSearchList, existingSearchKeys, incomingProviders.search ?? []);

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
    finalSlashSkills = mergeSlashSkills(existingSlashSkills, backup.slashSkills);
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

  const writes: Promise<unknown>[] = [];
  if (Object.keys(syncWrite).length > 0) {
    writes.push(storage.sync.set(syncWrite));
  }
  if (Object.keys(localWrite).length > 0) {
    writes.push(storage.local.set(localWrite));
  }
  if (localRemove.length > 0 && typeof storage.local.remove === "function") {
    writes.push(storage.local.remove(localRemove));
  }
  await Promise.all(writes);

  invalidate(SNAPSHOT_STORAGE_KEYS.map((entry) => entry.key));

  const enabledUrls: string[] = [
    ...finalAi.filter((p) => p.enabled !== false).map((p) => p.baseUrl),
    ...finalAsr.filter((p) => p.enabled !== false).map((p) => p.baseUrl),
    ...finalLive.filter((p) => p.enabled !== false).map((p) => p.baseUrl),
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
