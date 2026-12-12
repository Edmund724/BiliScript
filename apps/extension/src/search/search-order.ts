import { DEFAULT_SEARCH_PROVIDER_ORDER, RETIRED_SEARCH_PRESET_IDS } from "@biliscript/core/settings/presets";

const RETIRED_SEARCH_ORDER_IDS = new Set<string>([
  ...RETIRED_SEARCH_PRESET_IDS,
  ...RETIRED_SEARCH_PRESET_IDS.map((id) => `search_${id}`)
]);

export function normalizeSearchProviderOrder(raw: unknown, knownRecordIds: Iterable<string>): string[] {
  if (!Array.isArray(raw)) return [];
  const known = new Set<string>(knownRecordIds);
  const seen = new Set<string>();
  const order: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string" || value.trim() === "") return [];
    if (seen.has(value)) return [];
    if (!known.has(value)) {
      if (RETIRED_SEARCH_ORDER_IDS.has(value)) {
        seen.add(value);
        continue;
      }
      return [];
    }
    seen.add(value);
    order.push(value);
  }
  return order;
}

export function providerOrderRank(
  id: string,
  presetId: string,
  order: readonly string[]
): readonly [number, number] {
  const orderIndex = order.indexOf(id);
  const defaultIndex = DEFAULT_SEARCH_PROVIDER_ORDER.indexOf(presetId);
  return [
    orderIndex === -1 ? Number.POSITIVE_INFINITY : orderIndex,
    defaultIndex === -1 ? DEFAULT_SEARCH_PROVIDER_ORDER.length : defaultIndex
  ];
}
