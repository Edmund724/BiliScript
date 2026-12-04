import { DEEPSEEK_ASR_BASE_URL, DEEPSEEK_ASR_PRESET_ID, normalizeBaseUrl } from "../core/presets.js";

export const ASR_PROVIDER_KEYS_STORAGE = "asrProviderKeys";
export const ASR_PROVIDERS_STORAGE = "asrProviders";

export type AsrProviderType = "openai-transcriptions" | "deepseek-asr";

export function isAsrProviderType(value: unknown): value is AsrProviderType {
  return value === "openai-transcriptions" || value === "deepseek-asr";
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

export type NormalizedAsrProviderFields = Omit<AsrProvider, "id" | "apiKey" | "language">;

export function normalizeAsrProviderFields(item: unknown): NormalizedAsrProviderFields | null {
  if (!item || typeof item !== "object") return null;
  const type = "type" in item ? String(item.type || "").trim() : "";
  if (!isAsrProviderType(type)) return null;
  const isDeepSeek = type === "deepseek-asr";
  const rawPresetId = "presetId" in item ? item.presetId : undefined;
  const rawName = "name" in item ? item.name : undefined;
  const rawBaseUrl = "baseUrl" in item ? item.baseUrl : undefined;
  const rawModel = "model" in item ? item.model : undefined;
  const rawSupportsTimestamps = "supportsTimestamps" in item ? item.supportsTimestamps : undefined;
  const rawEnabled = "enabled" in item ? item.enabled : undefined;
  return {
    presetId: String(rawPresetId || (isDeepSeek ? DEEPSEEK_ASR_PRESET_ID : "custom")).trim(),
    name: String(rawName || (isDeepSeek ? "DeepSeek" : "自定义")).trim() || (isDeepSeek ? "DeepSeek" : "自定义"),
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
