import type { HttpStreamPort } from "../ports/http-stream.js";
import { extractHttpsHost } from "../settings/ai-credential-reference.js";
import type { ProviderHttpResponseLike } from "../settings/provider-http-shared.js";
import { mapSearchResultRows } from "../search/adapters/rows.js";
import { SEARCH_SNIPPET_MAX_LENGTH, type NormalizedSearchResult } from "../search/adapters/types.js";
import { SEARCH_RESULT_COUNT } from "../search/search-executor.js";
import { isAiProtocol, type AiProtocol } from "./protocol-vocab.js";

export type NativeWebSearchProvider = AiProtocol | "deepseek";

export const OFFICIAL_NATIVE_SEARCH_HOSTS: Readonly<Record<NativeWebSearchProvider, string>> = {
  openai: "api.openai.com",
  anthropic: "api.anthropic.com",
  gemini: "generativelanguage.googleapis.com",
  deepseek: "api.deepseek.com"
};

export const NATIVE_SEARCH_PLATFORM_LABELS: Readonly<Record<NativeWebSearchProvider, string>> = {
  openai: "OpenAI 原生搜索",
  anthropic: "Anthropic 原生搜索",
  gemini: "Google Search",
  deepseek: "DeepSeek 原生搜索"
};

export const DEEPSEEK_NATIVE_SEARCH_URL = "https://api.deepseek.com/v1/tools/search";

export interface NativeWebSearchConfig {
  provider: NativeWebSearchProvider;
  maxUses?: number;
}

export interface NativeWebSearchResult {
  platform: string;
  query: string;
  sources: NormalizedSearchResult[];
}

export type NativeWebSearchPlan =
  | { mode: "native"; config: NativeWebSearchConfig; omitOtherClientTools?: boolean }
  | { mode: "third-party" };

export function isOfficialNativeSearchEndpoint(
  provider: NativeWebSearchProvider,
  baseUrl: unknown
): boolean {
  return extractHttpsHost(baseUrl) === OFFICIAL_NATIVE_SEARCH_HOSTS[provider];
}

export function isOfficialDeepSeekEndpoint(baseUrl: unknown): boolean {
  return isOfficialNativeSearchEndpoint("deepseek", baseUrl);
}

export function supportsOpenAiChatWebSearch(model: unknown): boolean {
  const clean = String(model || "").trim().toLowerCase();
  if (!clean) return false;
  return /(?:^|[-_/])search(?:[-_]|$)/i.test(clean);
}

function isGemini3OrHigherModel(model: unknown): boolean {
  const clean = String(model || "").trim().replace(/^models\//, "");
  return /^(gemini-[3-9]|gemini-[1-9][0-9]|gemma-[4-9])/i.test(clean);
}

export function canUseDeepSeekOfficialSearchEndpoint(input: {
  baseUrl?: unknown;
  apiKey?: unknown;
}): boolean {
  return isOfficialDeepSeekEndpoint(input.baseUrl) && String(input.apiKey || "").trim().length > 0;
}

export function canAttemptNativeWebSearch(input: {
  protocol?: unknown;
  baseUrl?: unknown;
  model?: unknown;
  apiKey?: unknown;
}): boolean {
  const protocol: AiProtocol = isAiProtocol(input.protocol) ? input.protocol : "openai";
  if (isOfficialDeepSeekEndpoint(input.baseUrl)) {
    return protocol === "openai" || String(input.apiKey || "").trim().length > 0;
  }
  if (!isOfficialNativeSearchEndpoint(protocol, input.baseUrl)) {
    return false;
  }
  if (protocol === "openai") {
    return supportsOpenAiChatWebSearch(input.model);
  }
  return true;
}

export interface ResolveNativeWebSearchPlanInput {
  protocol: AiProtocol;
  baseUrl?: unknown;
  model?: unknown;
  maxUses?: number;
  hasOtherClientTools?: boolean;
  hasThirdPartyFallback?: boolean;
}

export function resolveNativeWebSearchPlan(
  input: ResolveNativeWebSearchPlanInput
): NativeWebSearchPlan {
  const maxUses = Math.max(1, Math.min(20, Math.floor(Number(input.maxUses) || 5)));

  if (isOfficialDeepSeekEndpoint(input.baseUrl)) {
    if (input.protocol === "openai") {
      return {
        mode: "native",
        config: { provider: "deepseek", maxUses }
      };
    }
    return { mode: "third-party" };
  }

  if (!isOfficialNativeSearchEndpoint(input.protocol, input.baseUrl)) {
    return { mode: "third-party" };
  }

  if (input.protocol === "anthropic") {
    return {
      mode: "native",
      config: { provider: "anthropic", maxUses }
    };
  }

  if (input.protocol === "gemini") {
    if (!input.hasOtherClientTools) {
      return {
        mode: "native",
        config: { provider: "gemini" }
      };
    }
    if (isGemini3OrHigherModel(input.model)) {
      return {
        mode: "native",
        config: { provider: "gemini" }
      };
    }
    if (input.hasThirdPartyFallback !== false) {
      return { mode: "third-party" };
    }
    return {
      mode: "native",
      config: { provider: "gemini" },
      omitOtherClientTools: true
    };
  }

  if (!supportsOpenAiChatWebSearch(input.model)) {
    return { mode: "third-party" };
  }
  return {
    mode: "native",
    config: { provider: "openai" },
    ...(input.hasOtherClientTools ? { omitOtherClientTools: true } : {})
  };
}

export function dedupeNativeSearchSources(
  rawSources: readonly NormalizedSearchResult[]
): NormalizedSearchResult[] {
  const byUrl = new Map<string, NormalizedSearchResult>();
  for (const item of rawSources) {
    const url = String(item.url || "").trim();
    if (!url) continue;
    const title = String(item.title || "").trim() || url;
    const snippet = String(item.snippet || "").trim().slice(0, SEARCH_SNIPPET_MAX_LENGTH);
    const existing = byUrl.get(url);
    if (!existing) {
      byUrl.set(url, { title, url, snippet });
      continue;
    }
    if ((existing.title === url && title !== url) || (!existing.snippet && snippet)) {
      byUrl.set(url, {
        title: existing.title === url && title !== url ? title : existing.title,
        url,
        snippet: existing.snippet || snippet
      });
    }
  }
  return Array.from(byUrl.values());
}

export interface NativeSearchFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal | null;
}

export type NativeSearchResponseLike = Pick<ProviderHttpResponseLike, "ok" | "status" | "json">;

export type NativeSearchFetchImpl = (
  input: string,
  init?: NativeSearchFetchInit
) => Promise<NativeSearchResponseLike>;

export interface ExecuteDeepSeekNativeSearchInput {
  apiKey: string;
  query: string;
  count?: number;
  fetchImpl?: NativeSearchFetchImpl;
  http?: HttpStreamPort;
  signal?: AbortSignal | null;
}

export function parseDeepSeekNativeSearchResponse(payload: unknown): NormalizedSearchResult[] {
  const root = payload && typeof payload === "object" ? (payload as Record<string, unknown>) : {};
  const nestedData = root.data && typeof root.data === "object" ? (root.data as Record<string, unknown>) : null;
  const rows = Array.isArray(root.results)
    ? root.results
    : Array.isArray(nestedData?.results)
      ? nestedData.results
      : [];
  return mapSearchResultRows(rows, (row) => ({
    title: row.title,
    url: row.url,
    snippet: row.summary ?? row.snippet ?? row.content
  }));
}

export async function executeDeepSeekNativeSearch({
  apiKey,
  query,
  count = SEARCH_RESULT_COUNT,
  fetchImpl,
  http,
  signal
}: ExecuteDeepSeekNativeSearchInput): Promise<{ results: NormalizedSearchResult[]; platform: string }> {
  const key = String(apiKey || "").trim();
  if (!key) {
    throw new Error("DeepSeek API Key 未配置");
  }
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${key}`
  };
  const body = JSON.stringify({
    query,
    count,
    need_content: false
  });
  let response: NativeSearchResponseLike;
  if (http) {
    response = await http.request({
      url: DEEPSEEK_NATIVE_SEARCH_URL,
      method: "POST",
      headers,
      body,
      ...(signal ? { signal } : {})
    });
  } else if (fetchImpl) {
    response = await fetchImpl(DEEPSEEK_NATIVE_SEARCH_URL, {
      method: "POST",
      headers,
      body,
      ...(signal ? { signal } : {})
    });
  } else {
    throw new Error("executeDeepSeekNativeSearch 缺少网络传输实现（请提供 http 或 fetchImpl）");
  }
  if (!response.ok) {
    throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
  }
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch (error) {
    throw new Error(`搜索响应解析失败：${(error as { message?: unknown })?.message || error}`);
  }
  return {
    results: parseDeepSeekNativeSearchResponse(payload),
    platform: NATIVE_SEARCH_PLATFORM_LABELS.deepseek
  };
}
