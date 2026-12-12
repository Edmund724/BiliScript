import {
  DEFAULT_SEARCH_PROVIDER_PRESET,
  SEARCH_PROVIDER_PRESETS,
  type SearchProviderType
} from "@biliscript/core/settings/presets";
import { createBrowserHttpStreamPort } from "../shared/browser-http-stream.js";
import { providerFetchViaBackground } from "../core/provider-http.js";
import { classifySearchFailure } from "./search-chain.js";
import { executeWebSearch } from "@biliscript/core/search/search-executor";
import { searchProviderStore } from "./search-provider-store.js";

const providerSearchHttpPort = createBrowserHttpStreamPort({
  fetchImpl: providerFetchViaBackground
});

export const SEARCH_TEST_QUERY = "联网搜索测试";

export function parseSearchProviderType(value: unknown): SearchProviderType | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return SEARCH_PROVIDER_PRESETS.find((preset) => preset.type === trimmed)?.type;
}

export interface SearchConnectionTestInput {
  id?: string;
  presetId?: string;
  type?: SearchProviderType;
  baseUrl: string;
  apiKey?: string;
  requiresKey?: boolean;
}

export type SearchConnectionTestResult =
  | { ok: true; message: string }
  | { ok: false; error: string };

export async function testSearchConnection(
  input: SearchConnectionTestInput
): Promise<SearchConnectionTestResult> {
  const baseUrl = String(input.baseUrl || "").trim();
  if (!baseUrl) {
    return { ok: false, error: "请填写 API 地址" };
  }

  const presetId = String(input.presetId || "").trim();
  const preset = SEARCH_PROVIDER_PRESETS.find((item) => item.id === presetId) ?? null;
  const requiresKey = input.requiresKey ?? preset?.access === "free-quota";

  const apiKey = await searchProviderStore.resolveDraftApiKey(input.apiKey, input.id);

  if (!apiKey && requiresKey) {
    return { ok: false, error: "请先填写 API Key" };
  }

  const type: SearchProviderType = input.type ?? preset?.type ?? DEFAULT_SEARCH_PROVIDER_PRESET.type;
  try {
    const outcome = await executeWebSearch(
      {
        type,
        baseUrl,
        apiKey
      },
      SEARCH_TEST_QUERY,
      { http: providerSearchHttpPort }
    );
    if (!outcome.results.length) {
      return { ok: false, error: "未返回结果" };
    }
    return { ok: true, message: `连接成功 · ${outcome.results.length} 条结果` };
  } catch (error) {
    const failure = classifySearchFailure(error);
    switch (failure) {
      case "quota":
        return { ok: false, error: "额度已用尽" };
      case "auth":
        return { ok: false, error: "Key 无效或无权限" };
      case "other": {
        const detail = error instanceof Error && error.message ? error.message : "未知错误";
        return { ok: false, error: `连接失败：${detail}` };
      }
      default: {
        const _exhaustive: never = failure;
        return _exhaustive;
      }
    }
  }
}
