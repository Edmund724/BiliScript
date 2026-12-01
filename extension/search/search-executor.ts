import { HOST_PERMISSION_HINT, toPermissionMatchPattern } from "../core/host-permissions.js";
import { providerFetchViaBackground } from "../core/provider-http.js";
import type { SearchProviderType } from "../core/presets.js";
import { resolveSearchAdapter } from "./search-adapters.js";
import type { ParsedSearchResponse } from "./adapters/types.js";

export const SEARCH_RESULT_COUNT = 5;

export interface SearchExecutorConfig {
  type: SearchProviderType;
  baseUrl: string;
  apiKey?: string;
}

export interface ExecuteWebSearchDeps {
  fetchImpl?: typeof fetch;
  checkPermission?: (url: string) => Promise<boolean>;
}

export interface WebSearchOutcome extends ParsedSearchResponse {
  platform: string;
}

export interface SearchPermissionDeniedError extends Error {
  permissionDenied: true;
  origin?: string;
}

export function createSearchPermissionDeniedError(url: string): SearchPermissionDeniedError {
  const origin = toPermissionMatchPattern(url) ?? url;
  return Object.assign(
    new Error(`搜索平台域名未授权（${origin}），请在设置中保存或测试该搜索平台并允许权限`),
    { permissionDenied: true as const, origin }
  );
}

export function isSearchPermissionDeniedError(error: unknown): error is SearchPermissionDeniedError {
  if (!error || typeof error !== "object") return false;
  if ("permissionDenied" in error && error.permissionDenied === true) return true;
  return error instanceof Error && error.message === HOST_PERMISSION_HINT;
}

export async function executeWebSearch(
  config: SearchExecutorConfig,
  query: string,
  deps?: ExecuteWebSearchDeps,
  signal?: AbortSignal | null
): Promise<WebSearchOutcome> {
  const fetchImpl = deps?.fetchImpl ?? providerFetchViaBackground;
  const adapter = resolveSearchAdapter(config.type);
  const built = adapter.build({
    baseUrl: config.baseUrl,
    ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
    query,
    count: SEARCH_RESULT_COUNT
  });

  if (deps?.checkPermission) {
    const granted = await deps.checkPermission(built.url);
    if (!granted) {
      throw createSearchPermissionDeniedError(built.url);
    }
  }

  let response: Response;
  try {
    response = await fetchImpl(built.url, {
      method: built.method,
      headers: built.headers,
      ...(built.body !== undefined ? { body: built.body } : {}),
      ...(signal ? { signal } : {})
    });
  } catch (error) {
    if (error instanceof Error && error.message === HOST_PERMISSION_HINT) {
      throw createSearchPermissionDeniedError(built.url);
    }
    throw error;
  }
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  }
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch (e) {
    const detail =
      typeof e === "object" && e !== null && "message" in e && e.message ? String(e.message) : String(e);
    throw new Error(`搜索响应解析失败：${detail}`);
  }
  const parsed = adapter.parse(payload);
  return { ...parsed, platform: adapter.name };
}
