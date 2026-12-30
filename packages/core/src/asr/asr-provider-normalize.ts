import {
  ASR_PRESET_CONCURRENCY,
  ASR_PROVIDER_PRESETS,
  BAILIAN_ASR_PRESET_ID,
  BCUT_ASR_BASE_URL,
  BCUT_ASR_MODEL_ID,
  BCUT_ASR_NAME,
  BCUT_ASR_PRESET_ID,
  BUILTIN_OFFLINE_ASR_MODEL_ID,
  BUILTIN_OFFLINE_ASR_PRESET_ID,
  CUSTOM_STREAMING_ASR_NAME,
  CUSTOM_STREAMING_ASR_PRESET_ID,
  DEEPSEEK_ASR_BASE_URL,
  DEEPSEEK_ASR_PRESET_ID,
  GROQ_ASR_PRESET_ID,
  MAGPIE_ASR_MODEL_ID,
  MAGPIE_ASR_PRESET_ID,
  OPENROUTER_ASR_PRESET_ID,
  SILICONFLOW_SENSEVOICE_MODEL_ID,
  TENCENT_ASR_AUTO_ENGINE,
  TENCENT_ASR_DEFAULT_HOST,
  TENCENT_ASR_FLASH_HOST,
  TENCENT_ASR_PRESET_ID,
  normalizeBaseUrl
} from "../settings/presets.js";
import {
  isAiCredentialKeyOptional,
  resolveAiCredentialTargetForConsumer
} from "../settings/ai-credential-reference.js";
import {
  resolveStreamingDefaults,
  supportsStreamingAsrType,
  type AsrStreamingLanguage,
  type AsrStreamingProtocol
} from "./streaming.js";
import {
  isSiliconFlowAsrProvider,
  isSiliconFlowXingChenBillingTarget
} from "./siliconflow-billing-guard.js";

export const ASR_CONCURRENCY = 10 as const;

export const ASR_PROVIDER_KEYS_STORAGE = "asrProviderKeys";
export const ASR_PROVIDERS_STORAGE = "asrProviders";
export { BUILTIN_OFFLINE_ASR_PRESET_ID };

export type AsrProviderType =
  | "bcut-asr"
  | "openai-transcriptions"
  | "deepseek-asr"
  | "dashscope-paraformer"
  | "tencent-asr"
  | "builtin-offline"
  | "custom-streaming";

export function isAsrProviderType(value: unknown): value is AsrProviderType {
  return (
    value === "openai-transcriptions" ||
    value === BCUT_ASR_PRESET_ID ||
    value === "deepseek-asr" ||
    value === "dashscope-paraformer" ||
    value === "tencent-asr" ||
    value === "builtin-offline" ||
    value === "custom-streaming"
  );
}

function readProviderHostname(baseUrl: unknown): string {
  if (typeof baseUrl !== "string") return "";
  const trimmed = baseUrl.trim();
  if (!trimmed) return "";
  try {
    return new URL(trimmed).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function isDeepSeekAsrProvider(
  provider: { type?: unknown; presetId?: unknown; id?: unknown } | null | undefined
): boolean {
  return (
    provider?.type === "deepseek-asr" ||
    provider?.presetId === DEEPSEEK_ASR_PRESET_ID ||
    provider?.id === DEEPSEEK_ASR_PRESET_ID
  );
}

export function isBailianAsrProvider(
  provider: { type?: unknown; presetId?: unknown; baseUrl?: unknown } | null | undefined
): boolean {
  return (
    provider?.type === "dashscope-paraformer" ||
    provider?.presetId === BAILIAN_ASR_PRESET_ID ||
    readProviderHostname(provider?.baseUrl) === "dashscope.aliyuncs.com"
  );
}

export function isGroqAsrProvider(
  provider: { type?: unknown; presetId?: unknown; baseUrl?: unknown } | null | undefined
): boolean {
  return (
    provider?.presetId === GROQ_ASR_PRESET_ID ||
    readProviderHostname(provider?.baseUrl) === "api.groq.com"
  );
}

export function isTencentAsrProvider(
  provider: { type?: unknown; presetId?: unknown; baseUrl?: unknown } | null | undefined
): boolean {
  const host = readProviderHostname(provider?.baseUrl);
  return (
    provider?.type === "tencent-asr" ||
    provider?.presetId === TENCENT_ASR_PRESET_ID ||
    host === TENCENT_ASR_DEFAULT_HOST ||
    host === TENCENT_ASR_FLASH_HOST
  );
}

export function isOpenRouterAsrProvider(
  provider: { type?: unknown; presetId?: unknown; baseUrl?: unknown } | null | undefined
): boolean {
  if (provider?.presetId === OPENROUTER_ASR_PRESET_ID) return true;
  const host = readProviderHostname(provider?.baseUrl);
  return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
}

export function isBuiltinOfflineAsrProvider(
  provider: { type?: unknown; presetId?: unknown; id?: unknown } | null | undefined
): boolean {
  return (
    provider?.type === "builtin-offline" ||
    provider?.presetId === BUILTIN_OFFLINE_ASR_PRESET_ID ||
    provider?.id === BUILTIN_OFFLINE_ASR_PRESET_ID
  );
}

function isSenseVoiceModel(model: unknown): boolean {
  return typeof model === "string" && model.trim().toLowerCase() === SILICONFLOW_SENSEVOICE_MODEL_ID.toLowerCase();
}

function isMagpieAsrModel(model: unknown): boolean {
  return typeof model === "string" && model.trim().toLowerCase() === MAGPIE_ASR_MODEL_ID.toLowerCase();
}

export function isMagpieAsrProvider(
  provider: { presetId?: unknown; model?: unknown } | null | undefined
): boolean {
  return provider?.presetId === MAGPIE_ASR_PRESET_ID || isMagpieAsrModel(provider?.model);
}

export function isKeylessAsrProvider(
  provider: { presetId?: unknown; type?: unknown } | null | undefined
): boolean {
  const presetId = typeof provider?.presetId === "string" ? provider.presetId.trim() : "";
  const type = typeof provider?.type === "string" ? provider.type.trim() : "";
  if (!presetId) return false;
  const preset = ASR_PROVIDER_PRESETS.find(
    (item) => item.id === presetId && (!type || item.type === type)
  );
  if (!preset || preset.requiresKey !== false) return false;
  if (preset.credentialMode !== "ai-reference") return true;
  const target = resolveAiCredentialTargetForConsumer("asr", presetId);
  return Boolean(target && isAiCredentialKeyOptional(target));
}

export function isSiliconFlowSenseVoice(provider: AsrProvider): boolean {
  return provider.type === "openai-transcriptions" && isSenseVoiceModel(provider.model) &&
    isSiliconFlowAsrProvider(provider);
}

export function isKnownTimestamplessAsrModel(
  provider: { type?: unknown; presetId?: unknown; model?: unknown } | null | undefined
): boolean {
  if (!provider) return false;
  if (isDeepSeekAsrProvider(provider) || isMagpieAsrProvider(provider)) {
    return true;
  }
  return isSenseVoiceModel(provider.model);
}

export function shouldProbeCloudTimestamps(
  provider:
    | {
        type?: unknown;
        presetId?: unknown;
        baseUrl?: unknown;
        model?: unknown;
        supportsTimestamps?: unknown;
      }
    | null
    | undefined
): boolean {
  if (!provider) return false;
  if (
    provider.type === "builtin-offline" ||
    provider.type === BCUT_ASR_PRESET_ID ||
    provider.supportsTimestamps === false ||
    isKnownTimestamplessAsrModel(provider)
  ) {
    return false;
  }
  if (
    isBailianAsrProvider(provider) ||
    isTencentAsrProvider(provider) ||
    isGroqAsrProvider(provider) ||
    isOpenRouterAsrProvider(provider)
  ) {
    return false;
  }
  if (isSiliconFlowAsrProvider(provider)) {
    if (isSiliconFlowXingChenBillingTarget(provider)) {
      return false;
    }
    const model = typeof provider.model === "string" ? provider.model.trim().toLowerCase() : "";
    if (model.startsWith("funasr-nano") || model.startsWith("xingchenagi/")) {
      return false;
    }
    return true;
  }
  return true;
}

export interface AsrProvider {
  id: string;
  presetId: string;
  name: string;
  type: AsrProviderType;
  baseUrl: string;
  model: string;
  supportsTimestamps: boolean;
  enabled: boolean;
  apiKey?: string;
  language?: string;
  streamingUrl?: string;
  streamingModel?: string;
  streamingLanguage?: AsrStreamingLanguage;
  streamingProtocol?: AsrStreamingProtocol;
  supportsBatch?: boolean;
  supportsStreaming?: boolean;
}

export function isCustomStreamingAsrProvider(
  provider: { type?: unknown; presetId?: unknown; id?: unknown } | null | undefined
): boolean {
  return (
    provider?.type === "custom-streaming" ||
    provider?.presetId === CUSTOM_STREAMING_ASR_PRESET_ID ||
    provider?.id === CUSTOM_STREAMING_ASR_PRESET_ID
  );
}

export function canUseProviderForLiveStreaming(
  provider: { type?: unknown } | null | undefined
): boolean {
  return supportsStreamingAsrType(provider?.type);
}

function presetConcurrencyById(presetId: string): number | undefined {
  const value = ASR_PRESET_CONCURRENCY[presetId];
  return typeof value === "number" && value > 0 ? value : undefined;
}

export function resolveAsrConcurrency(
  provider: Pick<AsrProvider, "type" | "presetId" | "baseUrl">
): number {
  if (provider.type === BCUT_ASR_PRESET_ID) return 1;
  if (provider.type === "custom-streaming") return 1;
  if (isBuiltinOfflineAsrProvider(provider)) {
    return 1;
  }
  const byPresetId = presetConcurrencyById(String(provider.presetId || "").trim());
  if (byPresetId !== undefined) return byPresetId;
  if (isBailianAsrProvider(provider)) return presetConcurrencyById(BAILIAN_ASR_PRESET_ID) ?? ASR_CONCURRENCY;
  if (isTencentAsrProvider(provider)) return presetConcurrencyById(TENCENT_ASR_PRESET_ID) ?? ASR_CONCURRENCY;
  if (isGroqAsrProvider(provider)) return presetConcurrencyById(GROQ_ASR_PRESET_ID) ?? ASR_CONCURRENCY;
  if (isOpenRouterAsrProvider(provider)) {
    return presetConcurrencyById(OPENROUTER_ASR_PRESET_ID) ?? ASR_CONCURRENCY;
  }
  return ASR_CONCURRENCY;
}

export type NormalizedAsrProviderFields = Omit<AsrProvider, "id" | "apiKey" | "language">;

type ConfigurableAsrProviderType = Exclude<AsrProviderType, "builtin-offline" | "bcut-asr">;

const DEFAULT_ASR_PRESET_ID: Record<ConfigurableAsrProviderType, string> = {
  "deepseek-asr": DEEPSEEK_ASR_PRESET_ID,
  "dashscope-paraformer": BAILIAN_ASR_PRESET_ID,
  "tencent-asr": TENCENT_ASR_PRESET_ID,
  "openai-transcriptions": "custom",
  "custom-streaming": CUSTOM_STREAMING_ASR_PRESET_ID
};

const DEFAULT_ASR_NAME: Record<ConfigurableAsrProviderType, string> = {
  "deepseek-asr": "DeepSeek",
  "dashscope-paraformer": "阿里云百炼",
  "tencent-asr": "腾讯云 ASR",
  "openai-transcriptions": "自定义",
  "custom-streaming": CUSTOM_STREAMING_ASR_NAME
};

export function normalizeAsrProviderFields(item: unknown): NormalizedAsrProviderFields | null {
  if (!item || typeof item !== "object") return null;
  const type = "type" in item ? String(item.type || "").trim() : "";
  if (!isAsrProviderType(type)) return null;
  const rawPresetId = "presetId" in item ? item.presetId : undefined;
  const rawName = "name" in item ? item.name : undefined;
  const rawBaseUrl = "baseUrl" in item ? item.baseUrl : undefined;
  const rawModel = "model" in item ? item.model : undefined;
  const rawSupportsTimestamps = "supportsTimestamps" in item ? item.supportsTimestamps : undefined;
  const rawEnabled = "enabled" in item ? item.enabled : undefined;
  if (type === BCUT_ASR_PRESET_ID) {
    return {
      presetId: BCUT_ASR_PRESET_ID,
      name: String(rawName || "").trim() || BCUT_ASR_NAME,
      type,
      baseUrl: BCUT_ASR_BASE_URL,
      model: BCUT_ASR_MODEL_ID,
      supportsTimestamps: true,
      enabled: rawEnabled !== false
    };
  }
  if (type === "builtin-offline") {
    return {
      presetId: String(rawPresetId || BUILTIN_OFFLINE_ASR_PRESET_ID).trim() || BUILTIN_OFFLINE_ASR_PRESET_ID,
      name: String(rawName || "浏览器内置离线").trim() || "浏览器内置离线",
      type,
      baseUrl: "",
      model: String(rawModel || BUILTIN_OFFLINE_ASR_MODEL_ID).trim() || BUILTIN_OFFLINE_ASR_MODEL_ID,
      supportsTimestamps: true,
      enabled: rawEnabled !== false
    };
  }
  const isDeepSeek = type === "deepseek-asr";
  const isTencent = type === "tencent-asr";
  const isCustomStreaming = type === "custom-streaming";
  const defaultPresetId = DEFAULT_ASR_PRESET_ID[type];
  const defaultName = DEFAULT_ASR_NAME[type];
  const rawNormalizedModel = isDeepSeek || isCustomStreaming ? "" : String(rawModel || "").trim();
  const normalizedModel =
    isTencent && !rawNormalizedModel ? TENCENT_ASR_AUTO_ENGINE : rawNormalizedModel;
  const knownTimestampless = isKnownTimestamplessAsrModel({
    type,
    presetId: rawPresetId,
    model: normalizedModel
  });
  const base = {
    presetId: String(rawPresetId || defaultPresetId).trim() || defaultPresetId,
    name: String(rawName || defaultName).trim() || defaultName,
    type,
    baseUrl: isDeepSeek
      ? DEEPSEEK_ASR_BASE_URL
      : isCustomStreaming
        ? ""
        : normalizeBaseUrl(rawBaseUrl),
    model: normalizedModel,
    supportsTimestamps: knownTimestampless ? false : rawSupportsTimestamps !== false,
    enabled: rawEnabled !== false
  };
  if (!supportsStreamingAsrType(type)) {
    return base;
  }
  const streaming = resolveStreamingDefaults(type, {
    ...("streamingUrl" in item ? { streamingUrl: item.streamingUrl } : {}),
    ...("streamingModel" in item ? { streamingModel: item.streamingModel } : {}),
    ...("streamingLanguage" in item ? { streamingLanguage: item.streamingLanguage } : {}),
    ...("streamingProtocol" in item ? { streamingProtocol: item.streamingProtocol } : {})
  });
  return { ...base, ...streaming };
}

export function normalizeAsrProvider(item: unknown): AsrProvider | null {
  const fields = normalizeAsrProviderFields(item);
  if (!fields || !item || typeof item !== "object") return null;
  const id = "id" in item ? String(item.id || "").trim() : "";
  if (!id) return null;
  return { id, ...fields };
}

export function resolveActiveAsrProviderId(
  providers: ReadonlyArray<{ id?: string | null }> | null | undefined,
  activeId?: string | null
): string {
  const list = Array.isArray(providers) ? providers : [];
  const trimmed = String(activeId || "").trim();
  if (trimmed && list.some((p) => String(p?.id || "").trim() === trimmed)) {
    return trimmed;
  }
  return String(list[0]?.id || "").trim();
}
