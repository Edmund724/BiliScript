import {
  INDEX_TRANSLATE_PROVIDER_ID, SILICONFLOW_TRANSLATE_PROVIDER_ID, resolveSubtitleTranslateProviderConfig
} from "@biliscript/core/ai/subtitle-translate-config";
import { normalizeAsrProvider, resolveActiveAsrProviderId } from "@biliscript/core/asr/asr-provider-normalize";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { normalizeSearchProvider } from "@biliscript/core/search/search-provider-normalize";
import {
  CONFIG_BACKUP_APP,
  CONFIG_BACKUP_SCHEMA_VERSION,
  mergeSlashSkillsByCommand,
  parseAndValidateConfigBackupCore,
  redactConfigBackup,
  serializeConfigBackup
} from "@biliscript/core/settings/config-backup";
import { DEFAULT_SETTINGS, type KnownSettings } from "@biliscript/core/settings/defaults";
import { normalizeAsrLanguage } from "@biliscript/core/settings/presets";
import * as validators from "@biliscript/core/settings/validators";
import { resolveCatalogModel } from "@biliscript/core/shared/selected-provider";
import type { ReaderProviderInput, ReaderTask } from "./host-contracts";
import type {
  AndroidReaderPalette,
  AndroidSettings,
  AndroidSettingsCommands,
  AndroidSlashSkill,
  AndroidSubtitleExportFormat,
  AndroidThemeMode
} from "../settings-contract";
import type { GenerationConfig } from "./ai";
import { createTransferCommands } from "./credential-transfer";
import { listModels, testProvider } from "./provider-probes";
import { defaultAiPresetId, families, family, keyFor, keys, listPresets, normalize, publicRows, type Family, type Providers } from "./providers";
import { ANDROID_CONFIG_STORAGE_KEY } from "./storage";

const MAX_CUSTOM_SLASH_SKILLS = 30;
const MAX_SLASH_COMMAND_LENGTH = 32;
const MAX_SLASH_NAME_LENGTH = 32;
const MAX_SLASH_DESCRIPTION_LENGTH = 80;
const MAX_SLASH_TEMPLATE_LENGTH = 4000;
const BUILTIN_SLASH_COMMANDS = new Set([
  "note", "fact-check", "code", "critique", "quiz", "clips", "generative_ui"
]);
const VALID_SLASH_COMMAND_RE = /^[\p{L}\p{N}_-]+$/u;

type StoredSettings = Partial<KnownSettings> & {
  chatThinkingLevel?: KnownSettings["aiThinkingLevel"];
  onboarded?: boolean;
  readerTheme?: AndroidThemeMode;
  readerPalette?: AndroidReaderPalette;
  defaultSubtitleExportFormat?: AndroidSubtitleExportFormat;
};

type Config = Providers & {
  settings: StoredSettings;
  slashSkills: AndroidSlashSkill[];
};

function normalizeAndroidTheme(value: unknown): AndroidThemeMode {
  if (value === "light" || value === "dark" || value === "system") return value;
  return "system";
}

function normalizeAndroidPalette(value: unknown): AndroidReaderPalette {
  return value === "editorial" ? "editorial" : "flyme";
}

function normalizeSubtitleExportFormat(value: unknown): AndroidSubtitleExportFormat {
  if (value === "vtt" || value === "txt" || value === "srt") return value;
  if (typeof value === "string") {
    if (value.startsWith("vtt")) return "vtt";
    if (value.startsWith("txt")) return "txt";
  }
  return "srt";
}

function normalizeSlashCommand(raw: unknown): string {
  const cleaned = typeof raw === "string"
    ? raw.trim().replace(/^\/+/, "").toLowerCase()
    : "";
  if (!cleaned || cleaned.length > MAX_SLASH_COMMAND_LENGTH) return "";
  return VALID_SLASH_COMMAND_RE.test(cleaned) ? cleaned : "";
}

export function normalizeSlashSkills(raw: unknown): AndroidSlashSkill[] {
  if (!Array.isArray(raw)) return [];
  const seenCommands = new Set<string>();
  const seenIds = new Set<string>();
  const out: AndroidSlashSkill[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const obj = item as Record<string, unknown>;
    const command = normalizeSlashCommand(obj.command ?? obj.trigger);
    if (!command || BUILTIN_SLASH_COMMANDS.has(command) || seenCommands.has(command)) continue;
    const rawTemplate = obj.template ?? obj.prompt;
    const template = typeof rawTemplate === "string"
      ? rawTemplate.replace(/\r\n?/g, "\n").trim().slice(0, MAX_SLASH_TEMPLATE_LENGTH)
      : "";
    if (!template) continue;
    const rawId = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : `custom:${command}`;
    const id = seenIds.has(rawId) ? `${rawId}_${out.length + 1}` : rawId;
    const rawName = typeof obj.name === "string" ? obj.name.trim().slice(0, MAX_SLASH_NAME_LENGTH) : "";
    const name = rawName || `/${command}`;
    const description = typeof obj.description === "string"
      ? obj.description.replace(/\s+/g, " ").trim().slice(0, MAX_SLASH_DESCRIPTION_LENGTH)
      : "";
    const enabled = obj.enabled !== false;
    seenCommands.add(command);
    seenIds.add(id);
    out.push({ id, command, name, description, template, enabled });
    if (out.length >= MAX_CUSTOM_SLASH_SKILLS) break;
  }
  return out;
}

async function read(storage: StoragePort): Promise<Config> {
  const stored = await storage.get("local", ANDROID_CONFIG_STORAGE_KEY) as Partial<Config> | undefined;
  return {
    settings: stored?.settings && typeof stored.settings === "object" ? { ...stored.settings } : {},
    slashSkills: normalizeSlashSkills(stored?.slashSkills),
    ai: Array.isArray(stored?.ai) ? [...stored.ai] : [],
    asr: Array.isArray(stored?.asr) ? [...stored.asr] : [],
    search: Array.isArray(stored?.search) ? [...stored.search] : []
  };
}

const fields = {
  onboarded: validators.booleanField(false),
  readerTheme: normalizeAndroidTheme,
  readerPalette: normalizeAndroidPalette,
  readerFontSizeScale: validators.normalizeReaderFontSizeScale,
  bilingualDisplayOrder: validators.normalizeBilingualDisplayOrder,
  bilingualSubtitles: validators.normalizeBilingualSubtitles,
  defaultModel: validators.normalizeDefaultModel,
  defaultAiModel: validators.normalizeDefaultAiModel,
  aiThinkingLevel: validators.normalizeAiThinkingLevel,
  chatThinkingLevel: validators.normalizeAiThinkingLevel,
  autoGenerateOverview: validators.booleanField(true),
  overviewAiSummary: validators.booleanField(true),
  overviewAiChapters: validators.booleanField(true),
  overviewAiQuotes: validators.booleanField(true),
  summaryIncludeComments: validators.booleanField(),
  summaryIncludeDanmaku: validators.booleanField(),
  aiSystemPrompt: validators.normalizeAiSystemPrompt,
  enableCostGuard: validators.booleanField(),
  subtitleTranslateProviderId: validators.normalizeSubtitleTranslateProviderId,
  subtitleTranslateModel: validators.normalizeSubtitleTranslateModel,
  subtitleTranslateGlossary: validators.normalizeSubtitleTranslateGlossary,
  readerBilingualTargetLang: validators.normalizeReaderBilingualTargetLang,
  subtitleSegmentationStrategy: validators.normalizeSubtitleSegmentationStrategy,
  activeAsrProviderId: validators.normalizeDefaultModel,
  asrLanguage: normalizeAsrLanguage,
  asrAutoFallback: validators.normalizeAsrAutoFallback,
  defaultSubtitleExportFormat: normalizeSubtitleExportFormat,
  notePromptPreset: validators.normalizeNotePromptPreset,
  noteCustomPrompt: validators.normalizeNoteCustomPrompt,
  noteExportTemplate: validators.normalizeNoteExportTemplate,
  noteIncludeDateInFilename: validators.normalizeNoteIncludeDateInFilename,
  obsidianVaultName: validators.normalizeObsidianVaultName,
  obsidianFolder: validators.normalizeObsidianFolder,
  webSearchEnabled: validators.normalizeWebSearchEnabled,
  webSearchMaxToolCalls: validators.normalizeWebSearchMaxToolCalls,
  allowPaidSearchProviders: validators.normalizeAllowPaidSearchProviders,
  activeSearchProviderId: validators.normalizeDefaultModel,
  videoCacheMaxMb: validators.normalizeVideoCacheMaxMb,
  chatHistoryMaxCount: validators.normalizeChatHistoryMaxCount
} satisfies { [K in keyof StoredSettings]: (raw: unknown) => NonNullable<StoredSettings[K]> };

function settingsPatch(raw: Record<string, unknown>): StoredSettings {
  const patch: StoredSettings = Object.fromEntries(
    Object.entries(fields)
      .filter(([key]) => Object.hasOwn(raw, key))
      .map(([key, validate]) => [key, validate(raw[key])])
  );
  if (!Object.hasOwn(raw, "defaultSubtitleExportFormat") && Object.hasOwn(raw, "downloadFormat")) {
    patch.defaultSubtitleExportFormat = normalizeSubtitleExportFormat(raw.downloadFormat);
  }
  return patch;
}

function resolveSettings(config: Config): AndroidSettings {
  const stored = config.settings;
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    onboarded: stored.onboarded === true,
    readerTheme: normalizeAndroidTheme(stored.readerTheme),
    readerPalette: normalizeAndroidPalette(stored.readerPalette),
    readerFontSizeScale: validators.normalizeReaderFontSizeScale(stored.readerFontSizeScale),
    bilingualDisplayOrder: validators.normalizeBilingualDisplayOrder(stored.bilingualDisplayOrder),
    bilingualSubtitles: validators.normalizeBilingualSubtitles(stored.bilingualSubtitles),
    asrAutoFallback: validators.normalizeAsrAutoFallback(stored.asrAutoFallback),
    defaultSubtitleExportFormat: normalizeSubtitleExportFormat(stored.defaultSubtitleExportFormat),
    notePromptPreset: validators.normalizeNotePromptPreset(stored.notePromptPreset),
    noteIncludeDateInFilename: validators.normalizeNoteIncludeDateInFilename(stored.noteIncludeDateInFilename),
    videoCacheMaxMb: validators.normalizeVideoCacheMaxMb(stored.videoCacheMaxMb),
    chatHistoryMaxCount: validators.normalizeChatHistoryMaxCount(stored.chatHistoryMaxCount),
    slashSkills: normalizeSlashSkills(config.slashSkills)
  };
}

function importBackup(text: string, config: Config): { cacheBudgetUpdated: boolean } {
  function codec(kind: Family) {
    return (item: unknown) => {
      if (!item || typeof item !== "object" || !("id" in item) || !("baseUrl" in item)) return null;
      if (typeof item.baseUrl !== "string" || !item.baseUrl.startsWith("https://")) return null;
      return normalize(kind, item as ReaderProviderInput, []);
    };
  }
  const result = parseAndValidateConfigBackupCore(text, {
    normalizeSettingsPatch: settingsPatch,
    normalizeAiProvider: codec("ai"),
    normalizeAsrProvider: codec("asr"),
    normalizeSearchProvider: codec("search"),
    normalizeLiveProvider: () => null,
    normalizeSlashSkills
  });
  if (!result.ok) throw new Error(result.error);
  const { settings, providers, includesSecrets, slashSkills } = result.backup;
  const imported = settings as StoredSettings;
  Object.assign(config.settings, imported);
  if (slashSkills !== undefined) {
    config.slashSkills = mergeSlashSkillsByCommand(config.slashSkills, slashSkills, normalizeSlashSkills);
  }
  if (providers?.asr?.length || settings.activeAsrProviderId !== undefined) {
    config.settings.asrSiliconFlowPaidConfirmed = false;
  }
  const cacheBudgetUpdated = imported.videoCacheMaxMb !== undefined;
  if (!providers) return { cacheBudgetUpdated };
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
  const order = providers.searchOrder ?? [];
  const rank = (id: string) => order.includes(id) ? order.indexOf(id) : order.length;
  config.search.sort((a, b) => rank(a.id) - rank(b.id));
  return { cacheBudgetUpdated };
}

function reconcile({ settings, ai, asr, search }: Config) {
  const active = ai.filter(item => item.enabled && item.id !== SILICONFLOW_TRANSLATE_PROVIDER_ID);
  const selected = active.find(item => item.id === settings.defaultModel)
    ?? active.find(item => item.presetId === defaultAiPresetId)
    ?? active[0];
  settings.defaultModel = selected?.id ?? "";
  settings.defaultAiModel = resolveCatalogModel(selected, settings.defaultAiModel);
  const activeAsr = resolveActiveAsrProviderId(asr.filter(item => item.enabled), settings.activeAsrProviderId);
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

export function createSettings(storage: StoragePort, http: HttpStreamPort): AndroidSettingsCommands {
  function save(config: Config) {
    reconcile(config);
    return storage.set("local", ANDROID_CONFIG_STORAGE_KEY, config);
  }
  return {
    ...createTransferCommands(() => read(storage), save),
    async listPresets(kind) {
      return listPresets(kind);
    },
    async getSettings() {
      return resolveSettings(await read(storage));
    },
    async saveSettings(changes) {
      const config = await read(storage);
      const raw = changes as Record<string, unknown>;
      const patch = settingsPatch(raw);
      if (patch.activeAsrProviderId !== undefined && patch.activeAsrProviderId !== config.settings.activeAsrProviderId) {
        config.settings.asrSiliconFlowPaidConfirmed = false;
      }
      if (typeof changes.asrSiliconFlowPaidConfirmed === "boolean") {
        config.settings.asrSiliconFlowPaidConfirmed = changes.asrSiliconFlowPaidConfirmed;
      }
      if (Object.hasOwn(raw, "slashSkills")) {
        config.slashSkills = normalizeSlashSkills(raw.slashSkills);
      }
      Object.assign(config.settings, patch);
      await save(config);
      if (patch.videoCacheMaxMb !== undefined) {
        await storage.evictCacheToBudget(validators.videoCacheMaxMbToBytes(patch.videoCacheMaxMb));
      }
    },
    async listProviders(kind) {
      return publicRows(family(kind), await read(storage));
    },
    async saveProviders(kind, inputs) {
      const group = family(kind);
      const config = await read(storage);
      const rows = inputs.map(input => normalize(group, input, config[group]));
      if (new Set(rows.map(item => item.id)).size !== rows.length) throw new Error("平台标识重复，请重新添加。");
      if (group === "asr") config.settings.asrSiliconFlowPaidConfirmed = false;
      config[group] = rows;
      await save(config);
      return publicRows(group, config);
    },
    async deleteProvider(kind, id) {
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
      const config = await read(storage);
      const { cacheBudgetUpdated } = importBackup(text, config);
      await save(config);
      if (cacheBudgetUpdated) {
        const budget = validators.videoCacheMaxMbToBytes(
          validators.normalizeVideoCacheMaxMb(config.settings.videoCacheMaxMb)
        );
        await storage.evictCacheToBudget(budget);
      }
    },
    async exportSettings() {
      const config = await read(storage);
      reconcile(config);
      const current = resolveSettings(config);
      const exportedSettings: Partial<KnownSettings> = {
        downloadFormat: current.defaultSubtitleExportFormat,
        readerTheme: current.readerTheme,
        readerPalette: current.readerPalette,
        readerFontSizeScale: current.readerFontSizeScale,
        bilingualDisplayOrder: current.bilingualDisplayOrder,
        bilingualSubtitles: current.bilingualSubtitles,
        defaultModel: current.defaultModel,
        defaultAiModel: current.defaultAiModel,
        aiThinkingLevel: current.aiThinkingLevel,
        autoGenerateOverview: current.autoGenerateOverview,
        overviewAiSummary: current.overviewAiSummary,
        overviewAiChapters: current.overviewAiChapters,
        overviewAiQuotes: current.overviewAiQuotes,
        summaryIncludeComments: current.summaryIncludeComments,
        summaryIncludeDanmaku: current.summaryIncludeDanmaku,
        aiSystemPrompt: current.aiSystemPrompt,
        enableCostGuard: current.enableCostGuard,
        subtitleTranslateProviderId: current.subtitleTranslateProviderId,
        subtitleTranslateModel: current.subtitleTranslateModel,
        subtitleTranslateGlossary: current.subtitleTranslateGlossary,
        readerBilingualTargetLang: current.readerBilingualTargetLang,
        subtitleSegmentationStrategy: current.subtitleSegmentationStrategy,
        activeAsrProviderId: current.activeAsrProviderId,
        asrLanguage: current.asrLanguage,
        asrAutoFallback: current.asrAutoFallback,
        notePromptPreset: current.notePromptPreset,
        noteCustomPrompt: current.noteCustomPrompt,
        noteExportTemplate: current.noteExportTemplate,
        noteIncludeDateInFilename: current.noteIncludeDateInFilename,
        obsidianVaultName: current.obsidianVaultName,
        obsidianFolder: current.obsidianFolder,
        webSearchEnabled: current.webSearchEnabled,
        webSearchMaxToolCalls: current.webSearchMaxToolCalls,
        allowPaidSearchProviders: current.allowPaidSearchProviders,
        activeSearchProviderId: current.activeSearchProviderId,
        videoCacheMaxMb: current.videoCacheMaxMb,
        chatHistoryMaxCount: current.chatHistoryMaxCount
      };
      const backup = redactConfigBackup({
        app: CONFIG_BACKUP_APP,
        schemaVersion: CONFIG_BACKUP_SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        includesSecrets: false,
        settings: exportedSettings,
        providers: {
          ai: config.ai.map(item => ({ ...item, apiKey: "" })),
          asr: config.asr.map(item => ({ ...item, apiKey: "" })),
          search: config.search.map(item => ({ ...item, apiKey: "" })),
          searchOrder: config.search.map(item => item.id),
          subtitleTranslateSiliconFlowKey: ""
        },
        slashSkills: normalizeSlashSkills(config.slashSkills)
      });
      return serializeConfigBackup(backup);
    }
  };
}

export async function generationConfig(
  this: { storage: StoragePort }, task: Extract<ReaderTask, { kind: "chat" | "overview" }>
): Promise<GenerationConfig> {
  const { settings, ai, search } = await read(this.storage);
  const selected = task.kind === "chat" ? task.providerId : "";
  const id = selected || settings.defaultModel;
  const provider = ai.find(item => item.enabled && item.id === id && item.id !== SILICONFLOW_TRANSLATE_PROVIDER_ID);
  if (!provider) throw new Error("请在设置中添加并启用 AI 平台。");
  if (provider.requiresKey && !provider.apiKey) throw new Error("请在设置中填写 AI 平台密钥。");
  const preferred = (task.kind === "chat" && task.model) || (settings.defaultModel === id && settings.defaultAiModel);
  const model = resolveCatalogModel(provider, preferred);
  if (!model) throw new Error("请在设置中为 AI 平台选择模型。");
  const searchProviders = search.flatMap(item => {
    const row = normalizeSearchProvider(item);
    return row?.enabled ? [{ ...row, apiKey: item.apiKey }] : [];
  });
  return { settings, provider: { ...provider, model }, searchProviders };
}

export async function asrConfig(storage: StoragePort, providerId?: string) {
  const config = await read(storage);
  const { settings, asr } = config;
  const id = providerId?.trim() || settings.activeAsrProviderId;
  const row = asr.find(item => item.id === id && item.enabled);
  return { provider: normalizeAsrProvider(row), apiKey: row ? keyFor(row, config) : "", settings };
}

export async function readSegmentationStrategy(storage: StoragePort) {
  const { settings } = await read(storage);
  return validators.normalizeSubtitleSegmentationStrategy(settings.subtitleSegmentationStrategy);
}

export async function translationConfig(storage: StoragePort) {
  const config = await read(storage);
  const { settings, ai, asr } = config;
  const provider = resolveSubtitleTranslateProviderConfig({
    providers: publicRows("ai", config),
    keys: keys(ai), settings, asrProviders: asr, asrKeys: keys(asr),
    siliconFlowApiKey: ai.find(item => item.enabled && item.id === SILICONFLOW_TRANSLATE_PROVIDER_ID)?.apiKey ?? "",
    activeAsrProviderId: settings.activeAsrProviderId, chromeTranslatorSupported: false
  });
  return {
    provider,
    glossary: settings.subtitleTranslateGlossary ?? "",
    segmentationStrategy: validators.normalizeSubtitleSegmentationStrategy(settings.subtitleSegmentationStrategy)
  };
}
