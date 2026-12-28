import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { makeAbortError } from "@biliscript/core/settings/provider-http-shared";
import { isAbortedMarkerError, isAbortNamedError } from "@biliscript/core/shared/error-helpers";
import type { SearchHealthMessage } from "../shared/messaging-protocol.js";
import { backgroundProviderHttp } from "../core/provider-http.js";
import { executeMcpSearch } from "./mcp-search.js";
import { executeWebSearch, isSearchPermissionDeniedError } from "@biliscript/core/search/search-executor";
import type { NormalizedSearchResult } from "@biliscript/core/search/adapters/types";
import {
  formatPaidFallbackNotice,
  searchHealthKey,
  type PaidFallbackReason,
  type PaidSearchFallback,
  type SearchChainCandidate
} from "@biliscript/core/search/search-chain-resolve";

export {
  formatPaidFallbackNotice,
  isSearchPresetId,
  isSearchProviderId,
  parseSearchPresetId,
  parseSearchProviderId,
  resolveSearchChain,
  type PaidFallbackReason,
  type PaidSearchFallback,
  type ResolveSearchChainInput,
  type SearchChainCandidate,
  type SearchChainOptions,
  type SearchChainResolution,
  type SearchPresetId,
  type SearchProviderId
} from "@biliscript/core/search/search-chain-resolve";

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
  http?: HttpStreamPort;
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
  const execDeps = {
    http: deps.http ?? backgroundProviderHttp,
    ...(deps.checkPermission ? { checkPermission: deps.checkPermission } : {})
  };
  return async (candidate: SearchChainCandidate, query: string, signal?: AbortSignal | null) => {
    if (candidate.provider.type === "mcp") {
      const results = await executeMcpSearch(candidate.provider, query, signal);
      return { results, platform: candidate.provider.name };
    }
    return executeWebSearch(
      {
        type: candidate.provider.type,
        baseUrl: candidate.provider.baseUrl,
        apiKey: candidate.apiKey
      },
      query,
      execDeps,
      signal ?? null
    );
  };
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
      const presetId = searchHealthKey(candidate.provider);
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
