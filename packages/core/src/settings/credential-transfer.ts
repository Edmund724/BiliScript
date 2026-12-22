import {
  ASR_PROVIDER_PRESETS, RETIRED_SEARCH_PRESET_IDS, SEARCH_PROVIDER_PRESETS, type SearchProviderType
} from "./presets.js";
import { isAiProtocol, type AiProtocol } from "./ai-protocol.js";
import {
  isAsrProviderType, isBuiltinOfflineAsrProvider, isDeepSeekAsrProvider, type AsrProviderType
} from "../asr/asr-provider-normalize.js";
import { decodeTencentCredentials, encodeTencentCredentials } from "../asr/tencent-credentials.js";
import { isRecord } from "../shared/record.js";
import { INDEX_TRANSLATE_PROVIDER_ID, SILICONFLOW_TRANSLATE_PROVIDER_ID } from "../shared/translation-provider-ids.js";

export function isTransferText(value: unknown): value is string {
  return typeof value === "string" && value !== "" && value.trim() === value &&
    !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value);
}

export function transferSecrets(apiKey: string): string[] {
  if (!apiKey.startsWith("{")) return apiKey ? [apiKey] : [];
  const { secretId, secretKey, appId } = decodeTencentCredentials(apiKey);
  return [apiKey, secretId, secretKey, appId ?? ""].filter(Boolean);
}

interface TransferMetadata {
  id: string;
  name: string;
  baseUrl: string;
  presetId?: string;
  type?: string;
  protocol?: string;
  model?: string;
  models?: readonly string[];
}

export function isSafeTransferMetadata(row: TransferMetadata, secrets: readonly string[]): boolean {
  const fields = [row.id, row.name, row.presetId, row.type, row.protocol, ...row.models ?? []];
  if (row.baseUrl) fields.push(row.baseUrl);
  if (row.model) fields.push(row.model);
  return fields.every(value => value === undefined ||
    (isTransferText(value) && !secrets.some(secret => value.includes(secret))));
}

export type TransferKind = "ai" | "asr" | "search" | "translation";

export interface AiTransferEntry {
  kind: "ai";
  id: string;
  presetId: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  protocol: AiProtocol;
  models: string[];
  requiresKey: boolean;
  apiKey: string;
}

export interface AsrTransferEntry {
  kind: "asr";
  id: string;
  presetId: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  type: AsrProviderType;
  model: string;
  supportsTimestamps: boolean;
  apiKey: string;
}

export interface SearchTransferEntry {
  kind: "search";
  id: string;
  presetId: string;
  name: string;
  baseUrl: string;
  enabled: boolean;
  type: SearchProviderType;
  apiKey: string;
}

export interface TranslationTransferEntry {
  kind: "translation";
  apiKey: string;
}

export type TransferEntry = AiTransferEntry | AsrTransferEntry | SearchTransferEntry | TranslationTransferEntry;

const commonFields = ["kind", "id", "presetId", "name", "baseUrl", "enabled", "apiKey"];
const entryFields: Record<TransferKind, readonly string[]> = {
  ai: [...commonFields, "protocol", "models", "requiresKey"],
  asr: [...commonFields, "type", "model", "supportsTimestamps"],
  search: [...commonFields, "type"],
  translation: ["kind", "apiKey"]
};

export function transferEntryFields(kind: TransferKind): readonly string[] {
  return entryFields[kind];
}

function isTransferKind(value: unknown): value is TransferKind {
  return value === "ai" || value === "asr" || value === "search" || value === "translation";
}

function isSearchProviderType(value: unknown): value is SearchProviderType {
  return typeof value === "string" && SEARCH_PROVIDER_PRESETS.some(preset => preset.type === value);
}

const reservedProviderIds: ReadonlySet<string> = new Set([
  INDEX_TRANSLATE_PROVIDER_ID, SILICONFLOW_TRANSLATE_PROVIDER_ID
]);
const retiredSearchPresetIds: ReadonlySet<string> = new Set(RETIRED_SEARCH_PRESET_IDS);
const transferableAsrPresets = ASR_PROVIDER_PRESETS.filter(
  preset => preset.baseUrl.startsWith("https:") || preset.id === "custom"
);

export function validateTransferAddress(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return /^https:\/\/[^/@]+(?:\/|$)/.test(value) && !url.username && !url.password && !/[\s?#\\]/.test(value);
  } catch {
    return false;
  }
}

export function validateTransferEntry(raw: unknown): TransferEntry | null {
  if (!isRecord(raw)) return null;
  const { kind } = raw;
  if (!isTransferKind(kind)) return null;
  if (Object.keys(raw).some(key => !entryFields[kind].includes(key))) return null;
  const { apiKey } = raw;
  if (!isTransferText(apiKey)) return null;
  if (kind === "translation") return { kind, apiKey };
  const { id, presetId, name, baseUrl, enabled } = raw;
  if (!isTransferText(id) || reservedProviderIds.has(id) ||
      !isTransferText(presetId) || reservedProviderIds.has(presetId) ||
      !isTransferText(name) || typeof enabled !== "boolean" ||
      !isTransferText(baseUrl) || !validateTransferAddress(baseUrl)) return null;
  if (kind === "ai") {
    const { protocol, models, requiresKey } = raw;
    if (!isAiProtocol(protocol) || !Array.isArray(models) || !models.every(isTransferText) ||
        typeof requiresKey !== "boolean") return null;
    return {
      kind, id, presetId, name, baseUrl, enabled,
      protocol, models: [...models], requiresKey, apiKey
    };
  }
  const { type } = raw;
  if (!isTransferText(type)) return null;
  if (kind === "search") {
    if (!isSearchProviderType(type) || retiredSearchPresetIds.has(presetId)) return null;
    return { kind, id, presetId, name, baseUrl, enabled, type, apiKey };
  }
  const { model, supportsTimestamps } = raw;
  if (isBuiltinOfflineAsrProvider(raw) || isDeepSeekAsrProvider(raw)) return null;
  if (!isAsrProviderType(type) || type === "bcut-asr" || type === "builtin-offline" || type === "deepseek-asr") {
    return null;
  }
  const preset = transferableAsrPresets.find(item => item.id === presetId);
  if (preset && preset.type !== type) return null;
  if (typeof model !== "string" || (model !== "" && !isTransferText(model))) return null;
  if (typeof supportsTimestamps !== "boolean") return null;
  if (type === "tencent-asr") {
    const credentials = decodeTencentCredentials(apiKey);
    if (!credentials.secretId || !credentials.secretKey) return null;
    const clean = (value: string | undefined) =>
      (value ?? "").replace(/[\u0000-\u001f\u007f-\u009f]/g, "").trim();
    const canonical = encodeTencentCredentials({
      secretId: clean(credentials.secretId),
      secretKey: clean(credentials.secretKey),
      appId: clean(credentials.appId)
    });
    if (canonical !== apiKey) return null;
  }
  return {
    kind, id, presetId, name, baseUrl, enabled,
    type, model, supportsTimestamps, apiKey
  };
}

export function parseTransferEntries(text: string): TransferEntry[] | null {
  try {
    const data: unknown = JSON.parse(text);
    if (!isRecord(data) || Object.keys(data).length !== 1 ||
        !Array.isArray(data.entries) || !data.entries.length) return null;
    const entries: TransferEntry[] = [];
    for (const raw of data.entries) {
      const entry = validateTransferEntry(raw);
      if (!entry) return null;
      entries.push(entry);
    }
    return entries;
  } catch {
    return null;
  }
}
