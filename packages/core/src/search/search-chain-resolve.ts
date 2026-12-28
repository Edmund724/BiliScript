import type { SearchProviderAccess, SearchProviderPreset } from "../settings/presets.js";
import type { Brand } from "../shared/brand.js";
import type { SearchMode } from "../settings/search-mode.js";
import { normalizeSearchProviderOrder, providerOrderRank } from "./search-order.js";
import type { SearchProvider } from "./search-provider-normalize.js";

export type SearchChainCandidate = {
  provider: Omit<SearchProvider, "enabled"> & { access?: SearchProviderAccess };
  apiKey: string;
};

export function searchHealthKey(provider: Pick<SearchProvider, "id" | "presetId" | "type">): string {
  return provider.type === "mcp" ? `mcp:${provider.id}` : provider.presetId;
}

export type SearchProviderId = Brand<string, "SearchProviderId">;
export type SearchPresetId = Brand<string, "SearchPresetId">;

export function isSearchProviderId(value: unknown): value is SearchProviderId {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

export function isSearchPresetId(value: unknown): value is SearchPresetId {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

export function parseSearchProviderId(value: unknown): SearchProviderId | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return isSearchProviderId(trimmed) ? trimmed : null;
}

export function parseSearchPresetId(value: unknown): SearchPresetId | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return isSearchPresetId(trimmed) ? trimmed : null;
}

export interface SearchChainOptions {
  mode: SearchMode;
  order?: readonly string[] | null;
  cooldownUntil?: Record<string, number> | null;
  allowPaid?: boolean;
  paidKeys?: Record<string, string> | null;
  now?: number;
}

export interface SearchChainResolution {
  chain: SearchChainCandidate[];
  emptyCause?: "cooldown";
}

function buildTrimmedKeyMap<K extends string>(
  keys: Record<string, string> | null | undefined,
  parseKey: (raw: unknown) => K | null
): Map<K, string> {
  const out = new Map<K, string>();
  if (!keys) return out;
  for (const [rawId, rawKey] of Object.entries(keys)) {
    const id = parseKey(rawId);
    const trimmedKey = String(rawKey ?? "").trim();
    if (id && trimmedKey) {
      out.set(id, trimmedKey);
    }
  }
  return out;
}

function buildPresetCooldownMap(
  cooldownUntil: Record<string, number> | null | undefined
): Map<string, number> {
  const out = new Map<string, number>();
  if (!cooldownUntil) return out;
  for (const [rawId, rawUntil] of Object.entries(cooldownUntil)) {
    const presetId = parseSearchPresetId(rawId);
    const until = Number(rawUntil ?? 0);
    if (presetId && Number.isFinite(until)) {
      out.set(presetId, until);
    }
  }
  return out;
}

export interface ResolveSearchChainInput extends SearchChainOptions {
  providers: ReadonlyArray<SearchProvider>;
  keys: Record<string, string> | null | undefined;
  activeId: string | null | undefined;
  presets: readonly SearchProviderPreset[];
}

export function resolveSearchChain({
  providers,
  keys,
  activeId,
  presets,
  ...options
}: ResolveSearchChainInput): SearchChainResolution {
  const presetById = new Map<SearchPresetId, SearchProviderPreset>();
  for (const preset of presets) {
    const presetId = parseSearchPresetId(preset.id);
    if (presetId && !presetById.has(presetId)) presetById.set(presetId, preset);
  }

  const providerKeys = buildTrimmedKeyMap(keys, parseSearchProviderId);
  const paidKeysByPreset = buildTrimmedKeyMap(options.paidKeys, parseSearchPresetId);
  const cooldownByPreset = buildPresetCooldownMap(options.cooldownUntil);

  const knownIds = new Set<SearchProviderId>();
  for (const record of providers) {
    const providerId = parseSearchProviderId(record.id);
    if (providerId) knownIds.add(providerId);
  }
  const activeRecordId = parseSearchProviderId(activeId);
  const mode: SearchMode =
    options.mode === "single" && activeRecordId !== null && knownIds.has(activeRecordId)
      ? "single"
      : "smart";
  const order = normalizeSearchProviderOrder(options.order, knownIds);

  const qualify = (
    record: SearchProvider
  ): { candidate: SearchChainCandidate; providerId: SearchProviderId; presetId: SearchPresetId } | null => {
    if (record.enabled === false) return null;
    const providerId = parseSearchProviderId(record.id);
    const presetId = parseSearchPresetId(record.presetId);
    if (!providerId || !presetId) return null;
    const preset = presetById.get(presetId);
    if (!preset || preset.type !== record.type) return null;
    if (record.type === "mcp" && (!record.mcpServerName || !record.mcpToolName)) return null;
    let apiKey = preset.credentialMode === "none" ? "" : providerKeys.get(providerId) ?? "";
    if (preset.access === "paid") {
      if (mode === "smart" && options.allowPaid !== true) return null;
      apiKey = paidKeysByPreset.get(presetId) ?? apiKey;
      if (!apiKey) return null;
    } else if (preset.access === "free-quota" && !apiKey) {
      return null;
    }
    return {
      providerId,
      presetId,
      candidate: {
        provider: {
          id: providerId,
          presetId,
          name: record.name,
          type: record.type,
          baseUrl: record.baseUrl,
          ...(record.mcpServerName && record.type === "mcp" ? { mcpServerName: record.mcpServerName } : {}),
          ...(record.mcpToolName && record.type === "mcp" ? { mcpToolName: record.mcpToolName } : {}),
          access: preset.access
        },
        apiKey
      }
    };
  };

  if (mode === "single") {
    const record = providers.find((item) => parseSearchProviderId(item.id) === activeRecordId);
    const qualified = record ? qualify(record) : null;
    return { chain: qualified ? [qualified.candidate] : [] };
  }

  const ranked: Array<{
    candidate: SearchChainCandidate;
    orderIndex: number;
    defaultIndex: number;
  }> = [];
  for (const record of providers) {
    const qualified = qualify(record);
    if (!qualified) continue;
    const [orderIndex, defaultIndex] = providerOrderRank(qualified.providerId, qualified.presetId, order);
    ranked.push({ candidate: qualified.candidate, orderIndex, defaultIndex });
  }
  ranked.sort((a, b) =>
    a.orderIndex !== b.orderIndex ? a.orderIndex - b.orderIndex : a.defaultIndex - b.defaultIndex
  );

  const now = Number.isFinite(options.now) ? Number(options.now) : 0;
  const seen = new Set<string>();
  const chain: SearchChainCandidate[] = [];
  let cooledFiltered = false;
  for (const { candidate } of ranked) {
    const key = searchHealthKey(candidate.provider);
    if (seen.has(key)) continue;
    seen.add(key);
    if ((cooldownByPreset.get(key) ?? 0) > now) {
      cooledFiltered = true;
      continue;
    }
    chain.push(candidate);
  }
  return chain.length === 0 && cooledFiltered ? { chain, emptyCause: "cooldown" } : { chain };
}

export type PaidFallbackReason = "balance" | "rate-limit" | "timeout";

export interface PaidSearchFallback {
  platform: string;
  reason: PaidFallbackReason;
  fallbackTo: string;
}

export function formatPaidFallbackNotice(fallback: PaidSearchFallback): string {
  let reasonText: string;
  switch (fallback.reason) {
    case "balance":
      reasonText = "余额不足";
      break;
    case "rate-limit":
      reasonText = "已达限速";
      break;
    case "timeout":
      reasonText = "请求超时";
      break;
    default: {
      const _exhaustive: never = fallback.reason;
      return _exhaustive;
    }
  }
  return `${fallback.platform} 搜索不可用（${reasonText}），已回退至 ${fallback.fallbackTo}`;
}
