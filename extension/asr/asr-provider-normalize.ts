import {
  ASR_PRESET_CONCURRENCY,
  BAILIAN_ASR_PRESET_ID,
  DEEPSEEK_ASR_BASE_URL,
  DEEPSEEK_ASR_PRESET_ID,
  GROQ_ASR_PRESET_ID,
  OPENROUTER_ASR_PRESET_ID,
  TENCENT_ASR_PRESET_ID,
  normalizeBaseUrl
} from "../core/presets.js";
import { ASR_CONCURRENCY } from "../shared/offscreen-constants.js";

export const ASR_PROVIDER_KEYS_STORAGE = "asrProviderKeys";
export const ASR_PROVIDERS_STORAGE = "asrProviders";

export type AsrProviderType =
  | "openai-transcriptions"
  | "deepseek-asr"
  | "dashscope-paraformer"
  | "tencent-asr";

export function isAsrProviderType(value: unknown): value is AsrProviderType {
  return (
    value === "openai-transcriptions" ||
    value === "deepseek-asr" ||
    value === "dashscope-paraformer" ||
    value === "tencent-asr"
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
  return (
    provider?.type === "tencent-asr" ||
    provider?.presetId === TENCENT_ASR_PRESET_ID ||
    readProviderHostname(provider?.baseUrl) === "asr.tencentcloudapi.com"
  );
}

export function isOpenRouterAsrProvider(
  provider: { type?: unknown; presetId?: unknown; baseUrl?: unknown } | null | undefined
): boolean {
  if (provider?.presetId === OPENROUTER_ASR_PRESET_ID) return true;
  const host = readProviderHostname(provider?.baseUrl);
  return host === "openrouter.ai" || host.endsWith(".openrouter.ai");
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
}

function presetConcurrencyById(presetId: string): number | undefined {
  const value = ASR_PRESET_CONCURRENCY[presetId];
  return typeof value === "number" && value > 0 ? value : undefined;
}

export function resolveAsrConcurrency(
  provider: Pick<AsrProvider, "type" | "presetId" | "baseUrl">
): number {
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

function defaultAsrPresetIdForType(type: AsrProviderType): string {
  switch (type) {
    case "deepseek-asr":
      return DEEPSEEK_ASR_PRESET_ID;
    case "dashscope-paraformer":
      return BAILIAN_ASR_PRESET_ID;
    case "tencent-asr":
      return TENCENT_ASR_PRESET_ID;
    case "openai-transcriptions":
      return "custom";
    default: {
      const _exhaustive: never = type;
      return _exhaustive;
    }
  }
}

function defaultAsrNameForType(type: AsrProviderType): string {
  switch (type) {
    case "deepseek-asr":
      return "DeepSeek";
    case "dashscope-paraformer":
      return "阿里云百炼";
    case "tencent-asr":
      return "腾讯云 ASR";
    case "openai-transcriptions":
      return "自定义";
    default: {
      const _exhaustive: never = type;
      return _exhaustive;
    }
  }
}

export function normalizeAsrProviderFields(item: unknown): NormalizedAsrProviderFields | null {
  if (!item || typeof item !== "object") return null;
  const type = "type" in item ? String(item.type || "").trim() : "";
  if (!isAsrProviderType(type)) return null;
  const isDeepSeek = type === "deepseek-asr";
  const defaultPresetId = defaultAsrPresetIdForType(type);
  const defaultName = defaultAsrNameForType(type);
  const rawPresetId = "presetId" in item ? item.presetId : undefined;
  const rawName = "name" in item ? item.name : undefined;
  const rawBaseUrl = "baseUrl" in item ? item.baseUrl : undefined;
  const rawModel = "model" in item ? item.model : undefined;
  const rawSupportsTimestamps = "supportsTimestamps" in item ? item.supportsTimestamps : undefined;
  const rawEnabled = "enabled" in item ? item.enabled : undefined;
  return {
    presetId: String(rawPresetId || defaultPresetId).trim() || defaultPresetId,
    name: String(rawName || defaultName).trim() || defaultName,
    type,
    baseUrl: isDeepSeek ? DEEPSEEK_ASR_BASE_URL : normalizeBaseUrl(rawBaseUrl),
    model: isDeepSeek ? "" : String(rawModel || "").trim(),
    supportsTimestamps: isDeepSeek ? false : rawSupportsTimestamps !== false,
    enabled: rawEnabled !== false
  };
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
