import { lookupCatalogValue } from "./catalog-identity.js";
import { MODEL_LIMITS } from "./catalog/models-dev-limits.generated.js";
import type { ProviderRequest } from "./types.js";

export function resolveModelLimits(provider: ProviderRequest): { contextWindow: number; maxTokens: number } | undefined {
  const limits = lookupCatalogValue(MODEL_LIMITS, provider.presetId, provider.baseUrl, provider.model);
  if (!limits) return undefined;
  const [contextWindow, maxTokens] = limits;
  return { contextWindow, maxTokens };
}
