import { normalizeCustomSlashSkills, type CustomSlashSkill } from "@biliscript/core/ai/slash-skills";
import {
  INDEX_TRANSLATE_PROVIDER_ID, SILICONFLOW_TRANSLATE_PROVIDER_ID, resolveSubtitleTranslateProviderConfig
} from "@biliscript/core/ai/subtitle-translate-config";
import { SETTINGS_OPTIONS } from "@biliscript/core/settings/options";
import { normalizeSettingField } from "@biliscript/core/settings/schema";
import { translationLanguageView } from "@biliscript/core/subtitle/selection";
import { thinkingViewOf } from "@biliscript/core/ai/thinking-picker";
import { normalizeAsrProvider, resolveActiveAsrProviderId } from "@biliscript/core/asr/asr-provider-normalize";
import { supportsBatchAsrType, supportsStreamingAsrType } from "@biliscript/core/asr/streaming";
import { ASR_CUSTOM_STREAMING_PROTOCOL_OPTIONS, ASR_STREAMING_LANGUAGE_OPTIONS } from "@biliscript/core/settings/presets";
import { resolveDictationProvider } from "@biliscript/core/asr/dictation";
import { resolveAiCredentialKey } from "@biliscript/core/settings/ai-credential-reference";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { normalizeSearchProvider } from "@biliscript/core/search/search-provider-normalize";
import { planSearchPresetsAutoActivation } from "@biliscript/core/search/search-presets-auto-activation";
import { SMART_SEARCH_ACTIVE_ID } from "@biliscript/core/settings/search-mode";
import {
  CONFIG_BACKUP_APP,
  CONFIG_BACKUP_SCHEMA_VERSION,
  mergeSlashSkillsByCommand,
  parseAndValidateConfigBackupCore,
  redactConfigBackup,
  serializeConfigBackup
} from "@biliscript/core/settings/config-backup";
import { DEFAULT_SETTINGS, type KnownSettings } from "@biliscript/core/settings/defaults";
import * as validators from "@biliscript/core/settings/validators";
import { resolveCatalogModel } from "@biliscript/core/shared/selected-provider";
import type { ReaderProviderInput, ReaderTask } from "./host-contracts";
import type {
  AndroidReaderPalette,
  AndroidSettings,
  AndroidSettingsCommands,
  AndroidSubtitleExportFormat,
  AndroidThemeMode
} from "../settings-contract";
import type { GenerationConfig } from "./ai";
import { createTransferCommands } from "./credential-transfer";
import { listModels, testProvider } from "./provider-probes";
import {
  resolveDefaultModel, resolveGenerationModel, families, family, isExtensionSearchBackup, keyFor, keys,
  listPresets, normalize, publicRows, streamingCredentialIssue, type Family, type Providers
} from "./providers";
import { ANDROID_CONFIG_STORAGE_KEY } from "./storage";

type StoredSettings = Partial<Omit<AndroidSettings, "defaultSubtitleExportFormat">>;

type Config = Providers & {
  settings: StoredSettings;
  slashSkills: CustomSlashSkill[];
};

function normalizeAndroidTheme(value: unknown): AndroidThemeMode {
  if (value === "light" || value === "dark" || value === "system") return value;
  return "system";
}

function normalizeAndroidPalette(value: unknown): AndroidReaderPalette {
  return value === "editorial" ? "editorial" : "flyme";
}

function normalizeSubtitleExportFormat(value: unknown): AndroidSubtitleExportFormat {
  const format = validators.normalizeDownloadFormat(value).split("-")[0];
  return SETTINGS_OPTIONS.subtitleExportFormats.find(option => option.value === format)?.value ?? "srt";
}

async function read(storage: StoragePort): Promise<Config> {
  const stored = await storage.get("local", ANDROID_CONFIG_STORAGE_KEY) as Partial<Config> | undefined;
  const settings = { ...stored?.settings };
  if ("defaultSubtitleExportFormat" in settings) {
    settings.downloadFormat = normalizeSubtitleExportFormat(settings.defaultSubtitleExportFormat);
    delete settings.defaultSubtitleExportFormat;
  }
  return {
    settings,
    slashSkills: normalizeCustomSlashSkills(stored?.slashSkills),
    ai: Array.isArray(stored?.ai) ? [...stored.ai] : [],
    asr: Array.isArray(stored?.asr) ? [...stored.asr] : [],
    search: Array.isArray(stored?.search) ? [...stored.search] : []
  };
}

type SettingValidators = { [K in keyof StoredSettings]: (raw: unknown) => Exclude<StoredSettings[K], undefined> };

const ANDROID_BACKUP_FIELD_KEYS = [
  "downloadFormat",
  "includeDateInFilename",
  "includeTimestampInBody",
  "readerTheme",
  "readerPalette",
  "readerFontSizeScale",
  "defaultModel",
  "defaultAiModel",
  "chatThinkingLevel",
  "autoGenerateOverview",
  "overviewSummaryMode",
  "autoGenerateQuestions",
  "summaryIncludeComments",
  "summaryIncludeDanmaku",
  "chatFollowUpMode",
  "chatSendOnEnter",
  "enableCostGuard",
  "subtitleTranslateProviderId",
  "subtitleTranslateModel",
  "readerBilingualTargetLang",
  "activeAsrProviderId",
  "asrLanguage",
  "liveCaptionPlatformId",
  "webSearchEnabled",
  "allowPaidSearchProviders",
  "activeSearchProviderId",
  "videoCacheMaxMb",
  "chatHistoryMaxCount"
] as const satisfies readonly (keyof AndroidSettings & keyof KnownSettings)[];

type AndroidBackupFieldKey = (typeof ANDROID_BACKUP_FIELD_KEYS)[number];

type AndroidBackupFieldValidators = {
  readonly [K in AndroidBackupFieldKey]: (raw: unknown) => Exclude<StoredSettings[K], undefined>;
};

const ANDROID_FIELD_OVERRIDES: Partial<AndroidBackupFieldValidators> = {
  readerTheme: normalizeAndroidTheme,
  readerPalette: normalizeAndroidPalette,
  activeAsrProviderId: validators.normalizeDefaultModel,
  liveCaptionPlatformId: validators.normalizeLiveCaptionCloudConfirmedProviderId,
  activeSearchProviderId: validators.normalizeDefaultModel
};

function androidFieldNormalizer<K extends AndroidBackupFieldKey>(
  key: K
): (raw: unknown) => Exclude<StoredSettings[K], undefined> {
  const override = ANDROID_FIELD_OVERRIDES[key];
  if (override) {
    return override;
  }
  return (raw: unknown) =>
    normalizeSettingField(key, raw) as unknown as Exclude<StoredSettings[K], undefined>;
}

const backupFields = Object.fromEntries(
  ANDROID_BACKUP_FIELD_KEYS.map((key) => [key, androidFieldNormalizer(key)])
) as AndroidBackupFieldValidators;

const backupKeys = Object.keys(backupFields) as AndroidBackupFieldKey[];

const fields = {
  ...backupFields,
  onboarded: validators.booleanField(false)
} satisfies SettingValidators;

function settingsPatch(raw: Record<string, unknown>): StoredSettings {
  const patch: StoredSettings = Object.fromEntries(
    Object.entries(fields)
      .filter(([key]) => Object.hasOwn(raw, key))
      .map(([key, validate]) => [key, validate(raw[key])])
  );
  if (Object.hasOwn(raw, "defaultSubtitleExportFormat")) {
    patch.downloadFormat = normalizeSubtitleExportFormat(raw.defaultSubtitleExportFormat);
  }
  return patch;
}

function resolveSettings(config: Config): AndroidSettings {
  const stored = config.settings;
  const { bilingualDisplayOrder, bilingualSubtitles, ...defaults } = DEFAULT_SETTINGS;
  return {
    ...defaults,
    liveCaptionPlatformId: "",
    liveCaptionCloudConfirmedProviderId: stored.liveCaptionCloudConfirmedProviderId ?? "",
    ...settingsPatch(stored),
    onboarded: stored.onboarded === true,
    readerTheme: normalizeAndroidTheme(stored.readerTheme),
    readerPalette: normalizeAndroidPalette(stored.readerPalette),
    defaultSubtitleExportFormat: normalizeSubtitleExportFormat(stored.downloadFormat),
    asrSiliconFlowPaidConfirmed: stored.asrSiliconFlowPaidConfirmed === true
  };
}

function importBackup(text: string, config: Config) {
  let skippedSearchProviders = 0;
  function codec(kind: Family) {
    return (item: unknown) => {
      if (!item || typeof item !== "object" || !("id" in item) || !("baseUrl" in item)) return null;
      if (kind === "search" && isExtensionSearchBackup(item)) {
        skippedSearchProviders++;
        return null;
      }
      const stream = kind === "asr" && "type" in item && item.type === "custom-streaming";
      if (!stream && (typeof item.baseUrl !== "string" || !item.baseUrl.startsWith("https://"))) return null;
      return normalize(kind, item as ReaderProviderInput, []);
    };
  }
  const result = parseAndValidateConfigBackupCore(text, {
    normalizeSettingsPatch: settingsPatch,
    normalizeAiProvider: codec("ai"),
    normalizeAsrProvider: codec("asr"),
    normalizeSearchProvider: codec("search"),
    normalizeLiveProvider: () => null,
    normalizeSlashSkills: normalizeCustomSlashSkills
  });
  if (!result.ok) throw new Error(result.error);
  const { settings, providers, includesSecrets, slashSkills } = result.backup;
  const imported = settings as StoredSettings;
  if (skippedSearchProviders) {
    delete imported.webSearchEnabled;
    delete imported.allowPaidSearchProviders;
    if (!providers?.search?.some(row => row.enabled && row.id === imported.activeSearchProviderId)) {
      delete imported.activeSearchProviderId;
    }
  }
  Object.assign(config.settings, imported);
  config.settings.liveCaptionCloudConfirmedProviderId = "";
  if (slashSkills !== undefined) {
    config.slashSkills = mergeSlashSkillsByCommand(config.slashSkills, slashSkills, normalizeCustomSlashSkills);
  }
  if (providers?.asr?.length || settings.activeAsrProviderId !== undefined) {
    config.settings.asrSiliconFlowPaidConfirmed = false;
  }
  const changes = { cacheBudgetUpdated: imported.videoCacheMaxMb !== undefined, skippedSearchProviders };
  if (!providers) return changes;
  const translationKey = providers.subtitleTranslateSiliconFlowKey;
  if ((includesSecrets && translationKey) || settings.subtitleTranslateProviderId === SILICONFLOW_TRANSLATE_PROVIDER_ID) {
    const preset = listPresets("ai").find(item => item.id === SILICONFLOW_TRANSLATE_PROVIDER_ID);
    if (preset) providers.ai?.push(normalize("ai", { ...preset, apiKey: translationKey ?? "" }, []));
  }
  for (const kind of families) {
    const rows = new Map(config[kind].map(item => [item.id, item]));
    for (const { apiKey, ...input } of providers[kind] ?? []) {
      const draft = includesSecrets && apiKey ? { ...input, apiKey } : input;
      rows.set(input.id, normalize(kind, draft, config[kind]));
    }
    config[kind] = [...rows.values()];
  }
  const importedIds = new Set(providers.search?.map(row => row.id));
  const order = providers.searchOrder?.filter(id => !skippedSearchProviders || importedIds.has(id)) ?? [];
  const rank = (id: string) => order.includes(id) ? order.indexOf(id) : order.length;
  config.search.sort((a, b) => rank(a.id) - rank(b.id));
  return changes;
}

function reconcile({ settings, ai, asr, search }: Config) {
  Object.assign(settings, resolveDefaultModel(ai, settings));
  const selected = asr.find(item => item.id === settings.liveCaptionPlatformId && item.enabled && supportsStreamingAsrType(item.type));
  if (!selected) settings.liveCaptionPlatformId = "";
  if (!selected || settings.liveCaptionCloudConfirmedProviderId !== selected.id) {
    settings.liveCaptionCloudConfirmedProviderId = "";
  }
  const activeAsr = resolveActiveAsrProviderId(asr.filter(item => item.enabled && supportsBatchAsrType(item.type)), settings.activeAsrProviderId);
  if (activeAsr !== settings.activeAsrProviderId) {
    settings.activeAsrProviderId = activeAsr;
    settings.asrSiliconFlowPaidConfirmed = false;
  }
  if (!search.some(item => item.enabled && item.id === settings.activeSearchProviderId)) settings.activeSearchProviderId = "";
  const id = settings.subtitleTranslateProviderId;
  if (!id || id === INDEX_TRANSLATE_PROVIDER_ID) return;
  const translator = ai.find(item => item.id === id && item.enabled);
  if (translator) {
    settings.subtitleTranslateModel = resolveCatalogModel(translator, settings.subtitleTranslateModel);
  } else {
    settings.subtitleTranslateProviderId = INDEX_TRANSLATE_PROVIDER_ID;
    settings.subtitleTranslateModel = DEFAULT_SETTINGS.subtitleTranslateModel;
  }
}

function saveConfig(storage: StoragePort, config: Config) {
  reconcile(config);
  return storage.set("local", ANDROID_CONFIG_STORAGE_KEY, config);
}

const seedRequests = new WeakMap<StoragePort, Promise<void>>();

async function seedSearchPresets(storage: StoragePort) {
  const config = await read(storage);
  if (config.settings.searchPresetsAutoActivated === true) return;
  const plan = planSearchPresetsAutoActivation(config.settings, config.search);
  if (plan.providersToAdd.length > 0) {
    const rows = new Map(config.search.map(item => [item.id, item]));
    for (const input of plan.providersToAdd) {
      const row = normalize("search", input, config.search);
      rows.set(row.id, row);
    }
    config.search = [...rows.values()];
  }
  if (plan.activeSearchProviderId !== undefined) {
    config.settings.activeSearchProviderId =
      plan.activeSearchProviderId === SMART_SEARCH_ACTIVE_ID ? "" : plan.activeSearchProviderId;
  }
  if (plan.shouldWriteFlag) config.settings.searchPresetsAutoActivated = true;
  await saveConfig(storage, config);
}

function ensureSearchPresets(storage: StoragePort): Promise<void> {
  let pending = seedRequests.get(storage);
  if (!pending) {
    pending = seedSearchPresets(storage);
    seedRequests.set(storage, pending);
  }
  return pending;
}

export function createSettings(storage: StoragePort, http: HttpStreamPort): AndroidSettingsCommands {
  function save(config: Config) {
    return saveConfig(storage, config);
  }
  return {
    ...createTransferCommands(() => read(storage), save),
    async listPresets(kind) {
      return listPresets(kind);
    },
    async getSettings() {
      await ensureSearchPresets(storage);
      return resolveSettings(await read(storage));
    },
    async getSettingsOptions() {
      return {
        ...SETTINGS_OPTIONS,
        streamingLanguages: ASR_STREAMING_LANGUAGE_OPTIONS,
        streamingProtocols: ASR_CUSTOM_STREAMING_PROTOCOL_OPTIONS
      };
    },
    async getTranslationLanguageView(source, preferred) {
      return translationLanguageView(source, preferred);
    },
    async getThinkingView(input) {
      return thinkingViewOf({ ...input, stream: true });
    },
    async saveSettings(changes) {
      await ensureSearchPresets(storage);
      const config = await read(storage);
      const raw = changes as Record<string, unknown>;
      const patch = settingsPatch(raw);
      if (patch.activeAsrProviderId !== undefined && patch.activeAsrProviderId !== config.settings.activeAsrProviderId) {
        config.settings.asrSiliconFlowPaidConfirmed = false;
      }
      if (typeof changes.asrSiliconFlowPaidConfirmed === "boolean") {
        config.settings.asrSiliconFlowPaidConfirmed = changes.asrSiliconFlowPaidConfirmed;
      }
      if (typeof changes.liveCaptionCloudConfirmedProviderId === "string") {
        config.settings.liveCaptionCloudConfirmedProviderId = changes.liveCaptionCloudConfirmedProviderId;
      }
      Object.assign(config.settings, patch);
      await save(config);
      if (patch.videoCacheMaxMb !== undefined) {
        await storage.evictCacheToBudget(validators.videoCacheMaxMbToBytes(patch.videoCacheMaxMb));
      }
    },
    async listProviders(kind) {
      await ensureSearchPresets(storage);
      return publicRows(family(kind), await read(storage));
    },
    async saveProviders(kind, inputs) {
      await ensureSearchPresets(storage);
      const group = family(kind);
      const config = await read(storage);
      const rows = inputs.map(input => normalize(group, input, config[group]));
      if (new Set(rows.map(item => item.id)).size !== rows.length) throw new Error("平台标识重复，请重新添加。");
      if (group === "asr") {
        config.settings.asrSiliconFlowPaidConfirmed = false;
        const id = config.settings.liveCaptionCloudConfirmedProviderId;
        const old = config.asr.find(item => item.id === id);
        const next = rows.find(item => item.id === id);
        if (!old || !next || old.apiKey !== next.apiKey || old.baseUrl !== next.baseUrl ||
            old.streamingUrl !== next.streamingUrl || old.streamingModel !== next.streamingModel ||
            old.streamingProtocol !== next.streamingProtocol) {
          config.settings.liveCaptionCloudConfirmedProviderId = "";
        }
      }
      config[group] = rows;
      await save(config);
      return publicRows(group, config);
    },
    async deleteProvider(kind, id) {
      await ensureSearchPresets(storage);
      const group = family(kind);
      const config = await read(storage);
      config[group] = config[group].filter(item => item.id !== id);
      await save(config);
      return publicRows(group, config);
    },
    async testProvider(kind, input) {
      return testProvider(http, family(kind), input, await read(storage));
    },
    async listModels(input) {
      return listModels(http, input, await read(storage));
    },
    async importSettings(text) {
      await ensureSearchPresets(storage);
      const config = await read(storage);
      const { cacheBudgetUpdated, skippedSearchProviders } = importBackup(text, config);
      await save(config);
      if (cacheBudgetUpdated) {
        const budget = validators.videoCacheMaxMbToBytes(
          validators.normalizeVideoCacheMaxMb(config.settings.videoCacheMaxMb)
        );
        await storage.evictCacheToBudget(budget);
      }
      return { skippedSearchProviders };
    },
    async exportSettings() {
      await ensureSearchPresets(storage);
      const config = await read(storage);
      reconcile(config);
      const current = resolveSettings(config);
      const backup = redactConfigBackup({
        app: CONFIG_BACKUP_APP,
        schemaVersion: CONFIG_BACKUP_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        includesSecrets: false,
        settings: Object.fromEntries(backupKeys.map(key => [key, current[key]])),
        providers: {
          ai: config.ai.map(item => ({ ...item, apiKey: "" })),
          asr: config.asr.map(item => ({ ...item, apiKey: "" })),
          search: config.search.map(item => ({ ...item, apiKey: "" })),
          searchOrder: config.search.map(item => item.id),
          subtitleTranslateSiliconFlowKey: ""
        },
        slashSkills: normalizeCustomSlashSkills(config.slashSkills)
      });
      return serializeConfigBackup(backup);
    }
  };
}

export async function generationConfig(
  this: { storage: StoragePort }, task: Extract<ReaderTask, { kind: "chat" | "overview" }>
): Promise<GenerationConfig> {
  await ensureSearchPresets(this.storage);
  const config = await read(this.storage);
  const { ai, search } = config;
  const settings = resolveSettings(config);
  if (task.kind === "chat" && task.search) {
    settings.webSearchEnabled = task.search.webSearchEnabled;
    settings.activeSearchProviderId = task.search.activeSearchProviderId;
    settings.allowPaidSearchProviders &&= task.search.allowPaidSearchProviders;
  }
  const { provider, model } = resolveGenerationModel(ai, settings, task);
  if (!model) throw new Error("请在设置中为 AI 平台选择模型。");
  const searchProviders = search.flatMap(item => {
    const row = normalizeSearchProvider(item);
    return row?.enabled ? [{ ...row, apiKey: item.apiKey }] : [];
  });
  return { settings, provider: { ...provider, model }, searchProviders };
}

export async function liveCaptionConfig(storage: StoragePort, providerId: string, mode: "probe" | "stream") {
  const { asr, settings } = await read(storage);
  const row = asr.find(item => item.id === providerId && item.enabled);
  const provider = normalizeAsrProvider(row);
  if (!row || !provider?.supportsStreaming) {
    throw new Error("请在实时字幕设置中选择已启用的流式识别平台。");
  }
  if (mode === "stream" && (settings.liveCaptionPlatformId !== providerId ||
      settings.liveCaptionCloudConfirmedProviderId !== providerId)) {
    throw new Error("请在实时字幕设置中确认音频上传和计费提示。");
  }
  const issue = streamingCredentialIssue(row);
  if (issue) throw new Error(issue);
  return { provider, apiKey: row.apiKey };
}

export async function asrConfig(storage: StoragePort, providerId?: string) {
  const config = await read(storage);
  const { asr } = config;
  const settings = resolveSettings(config);
  const id = providerId?.trim() || settings.activeAsrProviderId;
  const row = asr.find(item => item.id === id && item.enabled && supportsBatchAsrType(item.type));
  return { provider: normalizeAsrProvider(row), apiKey: row ? keyFor(row, config) : "", settings };
}

export async function dictationProvider(storage: StoragePort) {
  const { ai, asr, settings } = await read(storage);
  const active = asr.find(row => row.id === settings.activeAsrProviderId && row.enabled && supportsBatchAsrType(row.type));
  const provider = normalizeAsrProvider(active);
  const deepSeek = resolveAiCredentialKey("deepseek-asr", ai, keys(ai)).key;
  const selected = active && provider && /^https:\/\//i.test(provider.baseUrl)
    ? { ...provider, apiKey: provider.type === "deepseek-asr" ? deepSeek : active.apiKey }
    : null;
  return resolveDictationProvider(selected, deepSeek, false);
}

export async function translationConfig(storage: StoragePort) {
  const config = await read(storage);
  const { ai, asr } = config;
  const settings = resolveSettings(config);
  const provider = resolveSubtitleTranslateProviderConfig({
    providers: publicRows("ai", config),
    keys: keys(ai), settings, asrProviders: asr, asrKeys: keys(asr),
    siliconFlowApiKey: ai.find(item => item.enabled && item.id === SILICONFLOW_TRANSLATE_PROVIDER_ID)?.apiKey ?? "",
    activeAsrProviderId: settings.activeAsrProviderId, chromeTranslatorSupported: false
  });
  return {
    provider,
    glossary: settings.subtitleTranslateGlossary,
    segmentationStrategy: settings.subtitleSegmentationStrategy
  };
}
