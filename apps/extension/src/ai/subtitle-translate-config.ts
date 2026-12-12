import type { Settings } from "@biliscript/core/settings/defaults";
import { sendRuntimeMessage } from "../shared/messaging.js";
import type { ProviderListEntry } from "../shared/messaging-protocol.js";
import { isAiProtocol } from "@biliscript/core/ai/protocol-vocab";
import {
  CHROME_TRANSLATOR_BUILTIN_PROVIDER,
  CHROME_TRANSLATOR_DEFAULT_MODEL,
  CHROME_TRANSLATOR_PROVIDER_ID,
  CHROME_TRANSLATOR_PROVIDER_NAME,
  INDEX_TRANSLATE_BASE_URL,
  INDEX_TRANSLATE_BUILTIN_PROVIDER,
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_HOST,
  INDEX_TRANSLATE_MODEL,
  INDEX_TRANSLATE_MODELS,
  INDEX_TRANSLATE_MODEL_OPTIONS,
  INDEX_TRANSLATE_PROVIDER_ID,
  INDEX_TRANSLATE_PROVIDER_NAME,
  INDEX_TRANSLATE_USER_AGENT,
  MISSING_SILICONFLOW_TRANSLATE_KEY_MESSAGE,
  SILICONFLOW_TRANSLATE_BASE_URL,
  SILICONFLOW_TRANSLATE_BUILTIN_PROVIDER,
  SILICONFLOW_TRANSLATE_DEFAULT_MODEL,
  SILICONFLOW_TRANSLATE_HOST,
  SILICONFLOW_TRANSLATE_KEY_STORAGE,
  SILICONFLOW_TRANSLATE_MODELS,
  SILICONFLOW_TRANSLATE_MODEL_OPTIONS,
  SILICONFLOW_TRANSLATE_PROVIDER_ID,
  SILICONFLOW_TRANSLATE_PROVIDER_NAME,
  createChromeTranslatorResolution,
  createIndexTranslateResolution,
  hasSavedSiliconFlowAsrKey,
  isChromeBuiltInTranslatorSupported,
  isChromeTranslatorProvider,
  isFreeSubtitleTranslateProvider,
  isIndexTranslateModelId,
  isIndexTranslateProvider,
  isOfficialSiliconFlowEndpoint,
  isSiliconFlowAsrProvider,
  isSiliconFlowTranslateProvider,
  normalizeIndexTranslateModel,
  normalizeSiliconFlowTranslateModel,
  parseSubtitleGlossary,
  resolveSiliconFlowAsrApiKey,
  resolveSubtitleTranslateGlossary,
  resolveSubtitleTranslateProviderConfig,
  type IndexTranslateModelId,
  type IndexTranslateModelOption,
  type ResolveSiliconFlowAsrApiKeyInput,
  type ResolveSubtitleTranslateProviderConfigInput,
  type ResolveSubtitleTranslateProviderConfigOptions,
  type SiliconFlowAsrProviderLike,
  type SiliconFlowTranslateModelId,
  type SiliconFlowTranslateModelOption,
  type SubtitleGlossaryEntry,
  type SubtitleGlossaryInput,
  type SubtitleTranslateProviderResolution,
  type SubtitleTranslateSettingsInput
} from "@biliscript/core/ai/subtitle-translate-config";

export {
  CHROME_TRANSLATOR_BUILTIN_PROVIDER,
  CHROME_TRANSLATOR_DEFAULT_MODEL,
  CHROME_TRANSLATOR_PROVIDER_ID,
  CHROME_TRANSLATOR_PROVIDER_NAME,
  INDEX_TRANSLATE_BASE_URL,
  INDEX_TRANSLATE_BUILTIN_PROVIDER,
  INDEX_TRANSLATE_DEFAULT_MODEL,
  INDEX_TRANSLATE_HOST,
  INDEX_TRANSLATE_MODEL,
  INDEX_TRANSLATE_MODELS,
  INDEX_TRANSLATE_MODEL_OPTIONS,
  INDEX_TRANSLATE_PROVIDER_ID,
  INDEX_TRANSLATE_PROVIDER_NAME,
  INDEX_TRANSLATE_USER_AGENT,
  MISSING_SILICONFLOW_TRANSLATE_KEY_MESSAGE,
  SILICONFLOW_TRANSLATE_BASE_URL,
  SILICONFLOW_TRANSLATE_BUILTIN_PROVIDER,
  SILICONFLOW_TRANSLATE_DEFAULT_MODEL,
  SILICONFLOW_TRANSLATE_HOST,
  SILICONFLOW_TRANSLATE_KEY_STORAGE,
  SILICONFLOW_TRANSLATE_MODELS,
  SILICONFLOW_TRANSLATE_MODEL_OPTIONS,
  SILICONFLOW_TRANSLATE_PROVIDER_ID,
  SILICONFLOW_TRANSLATE_PROVIDER_NAME,
  createChromeTranslatorResolution,
  createIndexTranslateResolution,
  hasSavedSiliconFlowAsrKey,
  isChromeBuiltInTranslatorSupported,
  isChromeTranslatorProvider,
  isFreeSubtitleTranslateProvider,
  isIndexTranslateModelId,
  isIndexTranslateProvider,
  isOfficialSiliconFlowEndpoint,
  isSiliconFlowAsrProvider,
  isSiliconFlowTranslateProvider,
  normalizeIndexTranslateModel,
  normalizeSiliconFlowTranslateModel,
  parseSubtitleGlossary,
  resolveSiliconFlowAsrApiKey,
  resolveSubtitleTranslateGlossary,
  resolveSubtitleTranslateProviderConfig,
  type IndexTranslateModelId,
  type IndexTranslateModelOption,
  type ResolveSiliconFlowAsrApiKeyInput,
  type ResolveSubtitleTranslateProviderConfigInput,
  type ResolveSubtitleTranslateProviderConfigOptions,
  type SiliconFlowAsrProviderLike,
  type SiliconFlowTranslateModelId,
  type SiliconFlowTranslateModelOption,
  type SubtitleGlossaryEntry,
  type SubtitleGlossaryInput,
  type SubtitleTranslateProviderResolution,
  type SubtitleTranslateSettingsInput
};

export interface ResolveSubtitleTranslateProviderDeps {
  getSettings?: () => Promise<Partial<Settings>>;
  loadProviders?: () => Promise<ProviderListEntry[]>;
  loadKeys?: () => Promise<Record<string, string>>;
  isChromeTranslatorSupported?: () => boolean;
}

export async function resolveSubtitleTranslateProvider(
  deps?: ResolveSubtitleTranslateProviderDeps
): Promise<SubtitleTranslateProviderResolution> {
  if (deps?.getSettings && deps?.loadProviders && deps?.loadKeys) {
    const [settings, providers, keys] = await Promise.all([
      deps.getSettings(),
      deps.loadProviders(),
      deps.loadKeys()
    ]);
    return resolveSubtitleTranslateProviderConfig({
      providers,
      keys,
      settings,
      ...(deps.isChromeTranslatorSupported
        ? { chromeTranslatorSupported: deps.isChromeTranslatorSupported() }
        : {})
    });
  }

  const resp = await sendRuntimeMessage({ type: "resolve-subtitle-translate-provider" });
  if (!resp?.ok) {
    throw new Error(String(resp?.error || "解析字幕翻译平台配置失败"));
  }
  if (!resp.provider) {
    throw new Error("解析字幕翻译平台配置失败");
  }
  const provider = resp.provider;
  if (isChromeTranslatorProvider(provider)) {
    const supported = deps?.isChromeTranslatorSupported
      ? deps.isChromeTranslatorSupported()
      : isChromeBuiltInTranslatorSupported();
    if (!supported) {
      return {
        ...createIndexTranslateResolution(),
        isFallback: true
      };
    }
    return createChromeTranslatorResolution();
  }
  return {
    provider,
    apiKey: String(resp.apiKey || "").trim(),
    baseUrl: String(provider.baseUrl || "").trim(),
    model: String(resp.model || provider.model || "").trim(),
    presetId: String(provider.presetId || ""),
    ...(isAiProtocol(provider.protocol) ? { protocol: provider.protocol } : {}),
    isFallback: resp.isFallback === true
  };
}
