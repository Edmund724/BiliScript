import {
  INDEX_TRANSLATE_PROVIDER_ID, SILICONFLOW_TRANSLATE_PROVIDER_ID, resolveSubtitleTranslateProviderConfig
} from "@biliscript/core/ai/subtitle-translate-config";
import { normalizeAsrProvider, resolveActiveAsrProviderId } from "@biliscript/core/asr/asr-provider-normalize";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import type { StoragePort } from "@biliscript/core/ports/storage";
import { normalizeSearchProvider } from "@biliscript/core/search/search-provider-normalize";
import { parseAndValidateConfigBackupCore } from "@biliscript/core/settings/config-backup";
import { DEFAULT_SETTINGS, type KnownSettings } from "@biliscript/core/settings/defaults";
import * as validators from "@biliscript/core/settings/validators";
import { normalizeAsrLanguage } from "@biliscript/core/settings/presets";
import { resolveCatalogModel } from "@biliscript/core/shared/selected-provider";
import type { ReaderHost, ReaderProviderInput, ReaderProviderKind, ReaderTask } from "@biliscript/reader/host/contracts";
import type { GenerationConfig } from "./ai";
import { listModels, testProvider } from "./provider-probes";
import { families, family, keyFor, keys, listPresets, normalize, publicRows, type Family, type Providers } from "./providers";

const storageKey = "androidProviderSettings";
type Config = Providers & { settings: Partial<KnownSettings> };

async function read(storage: StoragePort): Promise<Config> {
  const stored = await storage.get("local", storageKey) as Config | undefined;
  return stored ?? { settings: {}, ai: [], asr: [], search: [] };
}

const fields = {
  defaultModel: validators.normalizeDefaultModel,
  defaultAiModel: validators.normalizeDefaultAiModel,
  aiSystemPrompt: validators.normalizeAiSystemPrompt,
  aiThinkingLevel: validators.normalizeAiThinkingLevel,
  enableCostGuard: validators.booleanField(),
  overviewAiSummary: validators.booleanField(true),
  overviewAiChapters: validators.booleanField(true),
  overviewAiQuotes: validators.booleanField(true),
  autoGenerateOverview: validators.booleanField(true),
  summaryIncludeComments: validators.booleanField(),
  summaryIncludeDanmaku: validators.booleanField(),
  webSearchEnabled: validators.normalizeWebSearchEnabled,
  webSearchMaxToolCalls: validators.normalizeWebSearchMaxToolCalls,
  allowPaidSearchProviders: validators.normalizeAllowPaidSearchProviders,
  activeSearchProviderId: validators.normalizeDefaultModel,
  activeAsrProviderId: validators.normalizeDefaultModel,
  asrAutoFallback: validators.normalizeAsrAutoFallback,
  asrLanguage: normalizeAsrLanguage,
  subtitleSegmentationStrategy: validators.normalizeSubtitleSegmentationStrategy,
  subtitleTranslateProviderId: validators.normalizeSubtitleTranslateProviderId,
  subtitleTranslateModel: validators.normalizeSubtitleTranslateModel,
  subtitleTranslateGlossary: validators.normalizeSubtitleTranslateGlossary,
  readerBilingualTargetLang: validators.normalizeReaderBilingualTargetLang,
  bilingualDisplayOrder: validators.normalizeBilingualDisplayOrder,
  bilingualSubtitles: validators.normalizeBilingualSubtitles
} satisfies Partial<{ [K in keyof KnownSettings]: (raw: unknown) => KnownSettings[K] }>;

function settingsPatch(raw: Record<string, unknown>): Partial<KnownSettings> {
  return Object.fromEntries(Object.entries(fields)
    .filter(([key]) => Object.hasOwn(raw, key))
    .map(([key, validate]) => [key, validate(raw[key])]));
}

function importBackup(text: string, config: Config) {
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
    normalizeSlashSkills: () => []
  });
  if (!result.ok) throw new Error(result.error);
  const { settings, providers, includesSecrets } = result.backup;
  Object.assign(config.settings, settings);
  if (providers?.asr?.length || settings.activeAsrProviderId !== undefined) {
    config.settings.asrSiliconFlowPaidConfirmed = false;
  }
  if (!providers) return;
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
}

function reconcile({ settings, ai, asr, search }: Config) {
  const active = ai.filter(item => item.enabled && item.id !== SILICONFLOW_TRANSLATE_PROVIDER_ID);
  const selected = active.find(item => item.id === settings.defaultModel) ?? active[0];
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

type Commands = Pick<ReaderHost,
  "getSettings" | "saveSettings" | "listProviders" | "saveProviders" | "deleteProvider" | "listModels" | "testProvider"
> & {
  listPresets(kind: ReaderProviderKind): Promise<ReturnType<typeof listPresets>>;
  importSettings(text: string): Promise<void>;
};

export function createSettings(storage: StoragePort, http: HttpStreamPort): Commands {
  function save(config: Config) {
    reconcile(config);
    return storage.set("local", storageKey, config);
  }
  return {
    async listPresets(kind) {
      return listPresets(kind);
    },
    async getSettings() {
      const preferences = await storage.get("sync", "androidPreferences") as { mode?: string; palette?: string } | undefined;
      const stored = (await read(storage)).settings;
      return {
        ...DEFAULT_SETTINGS, ...stored,
        asrAutoFallback: validators.normalizeAsrAutoFallback(stored.asrAutoFallback),
        readerTheme: preferences?.mode ?? "system",
        readerPalette: preferences?.palette ?? DEFAULT_SETTINGS.readerPalette
      };
    },
    async saveSettings(changes) {
      const config = await read(storage);
      const patch = settingsPatch(changes);
      if (patch.activeAsrProviderId !== undefined && patch.activeAsrProviderId !== config.settings.activeAsrProviderId) {
        config.settings.asrSiliconFlowPaidConfirmed = false;
      }
      if (typeof changes.asrSiliconFlowPaidConfirmed === "boolean") {
        config.settings.asrSiliconFlowPaidConfirmed = changes.asrSiliconFlowPaidConfirmed;
      }
      Object.assign(config.settings, patch);
      await save(config);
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
      importBackup(text, config);
      await save(config);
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
