import { DEEPSEEK_ASR_BASE_URL, DEEPSEEK_ASR_PRESET_ID, normalizeBaseUrl } from "../core/presets.js";

const ASR_PROVIDER_TYPES = new Set([
  "openai-transcriptions",
  "deepseek-asr"
]);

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
  type: string;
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
  const raw = item as Partial<AsrProvider>;
  const type = String(raw.type || "").trim();
  if (!ASR_PROVIDER_TYPES.has(type)) return null;
  const isDeepSeek = type === "deepseek-asr";
  return {
    presetId: String(raw.presetId || (isDeepSeek ? DEEPSEEK_ASR_PRESET_ID : "custom")).trim(),
    name: String(raw.name || (isDeepSeek ? "DeepSeek" : "自定义")).trim() || (isDeepSeek ? "DeepSeek" : "自定义"),
    type,
    baseUrl: isDeepSeek ? DEEPSEEK_ASR_BASE_URL : normalizeBaseUrl(raw.baseUrl),
    model: isDeepSeek ? "" : String(raw.model || "").trim(),
    supportsTimestamps: isDeepSeek ? false : raw.supportsTimestamps !== false,
    enabled: raw.enabled !== false
  };
}

export function normalizeAsrProvider(item: unknown): AsrProvider | null {
  const fields = normalizeAsrProviderFields(item);
  if (!fields) return null;
  const id = String((item as Partial<AsrProvider>).id || "").trim();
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
