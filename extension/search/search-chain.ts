import { type SearchProviderPreset } from "../core/presets.js";
import { makeAbortError } from "../core/provider-http-shared.js";
import type { Brand } from "../shared/brand.js";
import { isAbortedMarkerError, isAbortNamedError } from "../shared/error-helpers.js";
import { type SearchMode } from "../core/search-mode.js";
import type { SearchChainCandidate, SearchHealthMessage } from "../shared/messaging-protocol.js";
import { normalizeSearchProviderOrder, providerOrderRank } from "./search-order.js";
import { executeWebSearch, isSearchPermissionDeniedError } from "./search-executor.js";
import type { NormalizedSearchResult } from "./adapters/types.js";
import type { SearchProvider } from "./search-provider-normalize.js";

export type { SearchChainCandidate };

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
): Map<SearchPresetId, number> {
  const out = new Map<SearchPresetId, number>();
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
  const mode: SearchMode = options.mode === "single" && activeRecordId !== null && knownIds.has(activeRecordId)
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
    if (!preset) return null;
    let apiKey = providerKeys.get(providerId) ?? "";
    if (preset.access === "paid") {
      if (mode === "smart" && options.allowPaid !== true) return null;
      apiKey = paidKeysByPreset.get(presetId) ?? "";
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
    presetId: SearchPresetId;
    orderIndex: number;
    defaultIndex: number;
  }> = [];
  for (const record of providers) {
    const qualified = qualify(record);
    if (!qualified) continue;
    const [orderIndex, defaultIndex] = providerOrderRank(qualified.providerId, qualified.presetId, order);
    ranked.push({ candidate: qualified.candidate, presetId: qualified.presetId, orderIndex, defaultIndex });
  }
  ranked.sort((a, b) =>
    a.orderIndex !== b.orderIndex ? a.orderIndex - b.orderIndex : a.defaultIndex - b.defaultIndex
  );

  const now = Number.isFinite(options.now) ? Number(options.now) : 0;
  const seen = new Set<SearchPresetId>();
  const chain: SearchChainCandidate[] = [];
  let cooledFiltered = false;
  for (const { candidate, presetId } of ranked) {
    if (seen.has(presetId)) continue;
    seen.add(presetId);
    if ((cooldownByPreset.get(presetId) ?? 0) > now) {
      cooledFiltered = true;
      continue;
    }
    chain.push(candidate);
  }
  return chain.length === 0 && cooledFiltered ? { chain, emptyCause: "cooldown" } : { chain };
}

export const SEARCH_CHAIN_BUDGET_MS = 30000;

export const SEARCH_QUOTA_MESSAGE =
  "搜索额度已用尽：可稍后再试，或在设置中为搜索平台配置 API Key 提升额度";

export const SEARCH_PERMISSION_DENIED_MESSAGE =
  "搜索平台域名未授权：请在设置中保存或测试搜索平台，或重新开启联网搜索并允许权限";

export type SearchFailureClass = "quota" | "auth" | "other";

export interface SearchChainOutcome {
  results: NormalizedSearchResult[];
  platform: string;
  downgradedFrom?: string;
  paid?: boolean;
  paidFallback?: PaidSearchFallback;
}

export interface PaidSearchFallback {
  platform: string;
  reason: PaidFallbackReason;
  fallbackTo: string;
}

export type PaidFallbackReason = "balance" | "rate-limit" | "timeout";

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

function isErrorRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readErrorField(error: unknown, field: "status" | "providerCode"): unknown {
  return isErrorRecord(error) ? error[field] : undefined;
}

function paidFallbackReason(error: unknown): PaidFallbackReason {
  const status = Number(readErrorField(error, "status"));
  if (status === 402) return "balance";
  if (status === 429) return "rate-limit";
  return "timeout";
}

export interface SearchChainError extends Error {
  searchFailureClass: SearchFailureClass;
  failures: SearchFailureClass[];
}

export interface ExecuteSearchChainDeps {
  execute?: (
    candidate: SearchChainCandidate,
    query: string,
    signal?: AbortSignal | null
  ) => Promise<{ results: NormalizedSearchResult[]; platform: string }>;
  fetchImpl?: typeof fetch;
  checkPermission?: (url: string) => Promise<boolean>;
  signal?: AbortSignal | null;
  recordAttempt?: (presetId: string, ok: boolean, latencyMs: number) => void | Promise<void>;
  nowMs?: () => number;
}

const QUOTA_HTTP_STATUSES = new Set([402, 429]);
const AUTH_HTTP_STATUSES = new Set([401, 403]);
const QUOTA_PROVIDER_CODES = new Set(["10406", "10407", "700429"]);
const AUTH_PROVIDER_CODES = new Set(["700901", "10403"]);

export function classifySearchFailure(error: unknown): SearchFailureClass {
  if (isSearchPermissionDeniedError(error)) return "auth";
  const status = Number(readErrorField(error, "status"));
  if (Number.isFinite(status)) {
    if (QUOTA_HTTP_STATUSES.has(status)) return "quota";
    if (AUTH_HTTP_STATUSES.has(status)) return "auth";
  }
  const providerCode = String(readErrorField(error, "providerCode") ?? "").trim();
  if (QUOTA_PROVIDER_CODES.has(providerCode)) return "quota";
  if (AUTH_PROVIDER_CODES.has(providerCode)) return "auth";
  return "other";
}

function isAbortError(error: unknown): boolean {
  return isAbortedMarkerError(error) || isAbortNamedError(error);
}

function createSearchChainError(
  failures: SearchFailureClass[],
  lastError: unknown,
  budgetExpired: boolean,
  allPermissionDenied = false
): SearchChainError {
  const lastFailure = failures[failures.length - 1];
  const terminal: SearchFailureClass = failures.includes("quota")
    ? "quota"
    : (lastFailure ?? "other");
  const lastMessage =
    lastError instanceof Error ? lastError.message : lastError ? String(lastError) : "";
  const fallback = budgetExpired ? "搜索超时" : "搜索失败：无可用搜索平台";
  const message = allPermissionDenied
    ? SEARCH_PERMISSION_DENIED_MESSAGE
    : terminal === "quota"
      ? SEARCH_QUOTA_MESSAGE
      : lastMessage || fallback;
  return Object.assign(new Error(message), {
    searchFailureClass: terminal,
    failures: failures.slice(),
    ...(allPermissionDenied ? { permissionDenied: true } : {})
  });
}

function recordSearchAttempt(presetId: string, ok: boolean, latencyMs: number): void {
  try {
    const pending = chrome.runtime.sendMessage({
      type: "search-health",
      op: "record",
      presetId,
      ok,
      latencyMs
    } satisfies SearchHealthMessage) as Promise<unknown> | undefined;
    void pending?.catch(() => {});
  } catch {
  }
}

function defaultChainExecute(deps: ExecuteSearchChainDeps) {
  const execDeps =
    deps.fetchImpl || deps.checkPermission
      ? {
          ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
          ...(deps.checkPermission ? { checkPermission: deps.checkPermission } : {})
        }
      : undefined;
  return (candidate: SearchChainCandidate, query: string, signal?: AbortSignal | null) =>
    executeWebSearch(
      {
        type: candidate.provider.type,
        baseUrl: candidate.provider.baseUrl,
        apiKey: candidate.apiKey
      },
      query,
      execDeps,
      signal ?? null
    );
}

export async function executeSearchChain(
  candidates: readonly SearchChainCandidate[],
  query: string,
  deps: ExecuteSearchChainDeps = {}
): Promise<SearchChainOutcome> {
  const externalSignal = deps.signal ?? null;
  if (externalSignal?.aborted) {
    throw makeAbortError();
  }
  const execute = deps.execute ?? defaultChainExecute(deps);
  const nowMs = deps.nowMs ?? Date.now;
  const recordAttempt = deps.recordAttempt ?? recordSearchAttempt;
  const noteAttempt = (presetId: string, ok: boolean, latencyMs: number): void => {
    try {
      const pending = recordAttempt(presetId, ok, Math.max(0, latencyMs));
      if (pending && typeof pending.catch === "function") {
        void pending.catch(() => {});
      }
    } catch {
    }
  };
  const headName = candidates[0]?.provider.name ?? "";
  const failures: SearchFailureClass[] = [];
  const controller = new AbortController();
  let lastError: unknown = null;
  let budgetExpired = false;
  let budgetError: SearchChainError | null = null;

  const onExternalAbort = () => controller.abort();
  externalSignal?.addEventListener("abort", onExternalAbort, { once: true });

  let budgetTimer: ReturnType<typeof setTimeout> | undefined;
  const budgetDeadline = new Promise<never>((_resolve, reject) => {
    budgetTimer = setTimeout(() => {
      budgetExpired = true;
      controller.abort();
      budgetError = createSearchChainError(failures, lastError, true);
      reject(budgetError);
    }, SEARCH_CHAIN_BUDGET_MS);
  });

  const run = async (): Promise<SearchChainOutcome> => {
    const paidFailures: Array<{ name: string; error: unknown }> = [];
    let permissionDeniedCount = 0;
    for (const [index, candidate] of candidates.entries()) {
      if (externalSignal?.aborted) throw makeAbortError();
      const presetId = candidate.provider.presetId;
      const startedAt = nowMs();
      try {
        const outcome = await execute(candidate, query, controller.signal);
        noteAttempt(presetId, true, nowMs() - startedAt);
        const paid = candidate.provider.access === "paid";
        const firstPaidFailure = paidFailures[0];
        const paidFallback = firstPaidFailure
          ? {
              platform: firstPaidFailure.name,
              reason: paidFallbackReason(firstPaidFailure.error),
              fallbackTo: outcome.platform
            }
          : undefined;
        const base =
          index > 0 && headName
            ? { results: outcome.results, platform: outcome.platform, downgradedFrom: headName }
            : { results: outcome.results, platform: outcome.platform };
        return paid || paidFallback ? { ...base, ...(paid ? { paid: true } : {}), ...(paidFallback ? { paidFallback } : {}) } : base;
      } catch (error) {
        if (externalSignal?.aborted) throw error;
        if (!budgetExpired && isAbortError(error)) throw error;
        if (isSearchPermissionDeniedError(error)) {
          permissionDeniedCount += 1;
        } else {
          noteAttempt(presetId, false, nowMs() - startedAt);
        }
        if (candidate.provider.access === "paid") {
          paidFailures.push({ name: candidate.provider.name, error });
        }
        if (budgetExpired) break;
        lastError = error;
        failures.push(classifySearchFailure(error));
      }
    }
    if (externalSignal?.aborted) throw makeAbortError();
    const allPermissionDenied = candidates.length > 0 && permissionDeniedCount === candidates.length;
    throw createSearchChainError(failures, lastError, budgetExpired, allPermissionDenied);
  };

  try {
    return await Promise.race([run(), budgetDeadline]);
  } catch (error) {
    if (externalSignal?.aborted) throw error;
    if (budgetExpired) throw budgetError ?? createSearchChainError(failures, lastError, true);
    throw error;
  } finally {
    clearTimeout(budgetTimer);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}
