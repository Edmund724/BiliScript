import type { HttpStreamPort, HttpStreamResponse } from "../ports/http-stream.js";
import { parseRetryAfterMs } from "../shared/fallback-policy.js";
import type { SearchProviderType } from "../settings/presets.js";
import { resolveSearchAdapter } from "./search-adapters.js";
import { SEARCH_RESULT_COUNT, type ParsedSearchResponse } from "./adapters/types.js";

export { SEARCH_RESULT_COUNT };
export const SEARCH_HOST_PERMISSION_HINT = "该平台域名未授权，请在保存时允许权限" as const;

export interface SearchExecutorConfig {
  type: SearchProviderType;
  baseUrl: string;
  apiKey?: string;
}

export interface ExecuteWebSearchDeps {
  http: HttpStreamPort;
  checkPermission?: (url: string) => Promise<boolean>;
  isHostPermissionDenied?: (error: unknown) => boolean;
}

export interface WebSearchOutcome extends ParsedSearchResponse {
  platform: string;
}

export interface SearchPermissionDeniedError extends Error {
  permissionDenied: true;
  origin?: string;
}

function toSearchOriginPattern(rawUrl: string): string {
  const text = String(rawUrl || "").trim();
  try {
    const url = new URL(text);
    if (
      (url.protocol === "http:" ||
        url.protocol === "https:" ||
        url.protocol === "ws:" ||
        url.protocol === "wss:") &&
      url.hostname &&
      !url.hostname.includes("*")
    ) {
      return `${url.protocol}//${url.hostname}/*`;
    }
  } catch {
  }
  return text;
}

export function createSearchPermissionDeniedError(url: string): SearchPermissionDeniedError {
  const origin = toSearchOriginPattern(url);
  return Object.assign(
    new Error(`搜索平台域名未授权（${origin}），请在设置中保存或测试该搜索平台并允许权限`),
    { permissionDenied: true as const, origin }
  );
}

export function isSearchPermissionDeniedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("permissionDenied" in error && error.permissionDenied === true) return true;
  return error instanceof Error && error.message === SEARCH_HOST_PERMISSION_HINT;
}

export async function executeWebSearch(
  config: SearchExecutorConfig,
  query: string,
  deps: ExecuteWebSearchDeps,
  signal?: AbortSignal | null
): Promise<WebSearchOutcome> {
  const adapter = resolveSearchAdapter(config.type);
  const built = adapter.build({
    baseUrl: config.baseUrl,
    ...(config.apiKey !== undefined ? { apiKey: config.apiKey } : {}),
    query,
    count: SEARCH_RESULT_COUNT
  });

  if (deps.checkPermission) {
    const granted = await deps.checkPermission(built.url);
    if (!granted) {
      throw createSearchPermissionDeniedError(built.url);
    }
  }

  let response: HttpStreamResponse;
  try {
    response = await deps.http.request({
      url: built.url,
      method: built.method,
      headers: built.headers,
      ...(built.body !== undefined ? { body: built.body } : {}),
      ...(signal ? { signal } : {})
    });
  } catch (error) {
    const isHostDenied =
      deps.isHostPermissionDenied?.(error) ??
      (error instanceof Error && error.message === SEARCH_HOST_PERMISSION_HINT);
    if (isHostDenied) {
      throw createSearchPermissionDeniedError(built.url);
    }
    throw error;
  }
  if (!response.ok) {
    const retryAfterMs = response.status === 429 ? parseRetryAfterMs(response.headers["retry-after"]) : undefined;
    throw Object.assign(new Error(`HTTP ${response.status}`), {
      status: response.status,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {})
    });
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
