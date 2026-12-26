import { PRESETS, type AiProviderPreset } from "../settings/presets.js";
import { hostOf, presetIdForHost } from "../settings/preset-host-index.js";
import { MODEL_ID_ALIASES } from "./catalog/models-dev-thinking.generated.js";

const IDENTITYLESS_PRESETS = new Set<string>(["custom"]);

function presetById(id: string): AiProviderPreset | undefined {
  return PRESETS.find((preset) => preset.id === id);
}

export function resolveCatalogProvider(presetId: unknown, baseUrl: unknown): string | null {
  const id = typeof presetId === "string" ? presetId.trim() : "";
  if (id) {
    const preset = presetById(id);
    if (preset) {
      if (preset.catalogProvider) {
        return preset.catalogProvider;
      }
      if (!IDENTITYLESS_PRESETS.has(preset.id)) {
        return null;
      }
    }
  }
  const host = hostOf(baseUrl);
  if (!host) {
    return null;
  }
  const hostPresetId = presetIdForHost(host);
  if (!hostPresetId) {
    return null;
  }
  return presetById(hostPresetId)?.catalogProvider ?? null;
}

export function lookupCatalogValue<T>(
  catalog: Readonly<Record<string, Readonly<Record<string, T>>>>,
  presetId: unknown,
  baseUrl: unknown,
  modelId: unknown
): T | undefined {
  const providerId = resolveCatalogProvider(presetId, baseUrl);
  const id = typeof modelId === "string" ? modelId.trim() : "";
  if (!providerId || !id) return undefined;
  const table = catalog[providerId];
  if (table && Object.hasOwn(table, id)) return table[id];
  const folded = id.toLowerCase();
  for (const candidate of Object.keys(table ?? {})) {
    if (candidate.toLowerCase() === folded) return table?.[candidate];
  }
  for (const alias of MODEL_ID_ALIASES) {
    if (alias.provider !== providerId || alias.localId.toLowerCase() !== folded) continue;
    const slash = alias.upstream.indexOf("/");
    if (slash > 0 && slash < alias.upstream.length - 1) {
      return catalog[alias.upstream.slice(0, slash)]?.[alias.upstream.slice(slash + 1)];
    }
  }
  return undefined;
}
