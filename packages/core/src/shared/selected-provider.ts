import {
  CHROME_TRANSLATOR_PROVIDER_ID,
  INDEX_TRANSLATE_PROVIDER_ID,
  SILICONFLOW_TRANSLATE_PROVIDER_ID
} from "./translation-provider-ids.js";

export const SELECTED_PROVIDER_KEY = "biliscript_ai_selected_provider";

export const MODEL_OPTION_SEPARATOR = String.fromCharCode(1);

export function buildModelOptionValue(providerId: string, model: string): string {
  return `${String(providerId || "").trim()}${MODEL_OPTION_SEPARATOR}${String(model || "").trim()}`;
}

export function parseModelOptionValue(value: unknown): { providerId: string; model: string } {
  const raw = String(value || "");
  const idx = raw.indexOf(MODEL_OPTION_SEPARATOR);
  if (idx === -1) {
    return { providerId: raw.trim(), model: "" };
  }
  return {
    providerId: raw.slice(0, idx).trim(),
    model: raw.slice(idx + MODEL_OPTION_SEPARATOR.length).trim()
  };
}

export function displayModelName(model: string): string {
  const trimmed = String(model || "").trim();
  const slash = trimmed.lastIndexOf("/");
  if (slash < 0 || slash === trimmed.length - 1) {
    return trimmed;
  }
  return trimmed.slice(slash + 1);
}

export function formatProviderModelLabel(providerLabel: string, model: string): string {
  const platform = String(providerLabel || "").trim();
  const modelName = displayModelName(model);
  if (!modelName) {
    return "";
  }
  return platform ? `${platform}·${modelName}` : modelName;
}

export function normalizeProviderModels(
  provider: { models?: unknown; model?: unknown } | null | undefined
): string[] {
  if (Array.isArray(provider?.models)) {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const entry of provider.models) {
      const id = String(entry ?? "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      result.push(id);
    }
    if (result.length) return result;
  }
  const legacy = String(provider?.model || "").trim();
  return legacy ? [legacy] : [];
}

export function resolveCatalogModel(
  provider: { models?: unknown; model?: unknown } | null | undefined,
  preferredModel?: unknown
): string {
  return preferredCatalogModel(normalizeProviderModels(provider), preferredModel);
}

function preferredCatalogModel(models: readonly string[], preferredModel: unknown): string {
  if (!models.length) {
    return "";
  }
  const preferred = String(preferredModel || "").trim();
  if (preferred && models.includes(preferred)) {
    return preferred;
  }
  return models[0] ?? "";
}

interface ModelProvider {
  id?: string;
  presetId?: string;
  name?: string;
  model?: unknown;
  models?: unknown;
  enabled?: boolean;
  requiresKey?: boolean;
  hasSavedKey?: boolean;
}

export interface ModelChoiceGroup<T> {
  provider: T;
  providerId: string;
  label: string;
  models: string[];
}

const TRANSLATION_ONLY = new Set([
  INDEX_TRANSLATE_PROVIDER_ID, CHROME_TRANSLATOR_PROVIDER_ID, SILICONFLOW_TRANSLATE_PROVIDER_ID
]);

export function isEnabledAiProvider(provider: ModelProvider): boolean {
  const id = provider?.id?.trim();
  return Boolean(id && provider.enabled !== false && !TRANSLATION_ONLY.has(id)
    && !TRANSLATION_ONLY.has(provider.presetId ?? ""));
}

export function hasChatCredential(provider: ModelProvider): boolean {
  return provider.requiresKey === false || provider.hasSavedKey !== false;
}

export function modelAvailability(provider: ModelProvider, models: readonly string[]) {
  const translationAvailable = Boolean(provider.id?.trim() && provider.enabled !== false && models.length);
  const defaultAvailable = translationAvailable && isEnabledAiProvider(provider);
  return {
    translationAvailable,
    defaultAvailable,
    chatAvailable: defaultAvailable && hasChatCredential(provider)
  };
}

export function buildModelChoices<T extends ModelProvider>(
  providers: readonly T[],
  purpose: "chat" | "settings"
): ModelChoiceGroup<T>[] {
  const groups: ModelChoiceGroup<T>[] = [];
  for (const provider of providers) {
    const providerId = provider?.id?.trim();
    if (!providerId) continue;
    const models = normalizeProviderModels(provider);
    const available = modelAvailability(provider, models);
    if (!(purpose === "chat" ? available.chatAvailable : available.defaultAvailable)) continue;
    const label = provider.name?.trim() || String(provider.model || "").trim() || (purpose === "chat" ? "" : "自定义");
    groups.push({ provider, providerId, models, label });
  }
  return groups;
}

export function resolveModelChoice<T>(
  groups: readonly ModelChoiceGroup<T>[],
  preference: { providerId?: unknown; model?: unknown }
) {
  const preferredId = String(preference.providerId || "").trim();
  const group = groups.find(item => item.providerId === preferredId) ?? groups[0];
  if (!group) return null;
  const { provider, providerId, models } = group;
  const model = preferredCatalogModel(models, preferredId === providerId ? preference.model : "");
  return { provider, providerId, model };
}
