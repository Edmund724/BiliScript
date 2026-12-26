import { UPSTREAM_CATALOG, type CatalogModelMeta } from "./catalog/models-dev-catalog.generated.js";
import { lookupCatalogValue } from "./catalog-identity.js";

export { resolveCatalogProvider } from "./catalog-identity.js";
export { UPSTREAM_CATALOG_SOURCE } from "./catalog/models-dev-catalog.generated.js";
export type { CatalogModelMeta };

export function lookupCatalogMeta(
  presetId: unknown,
  baseUrl: unknown,
  modelId: unknown
): CatalogModelMeta | null {
  return lookupCatalogValue(UPSTREAM_CATALOG, presetId, baseUrl, modelId) ?? null;
}
