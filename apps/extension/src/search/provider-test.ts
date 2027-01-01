import {
  DEFAULT_SEARCH_PROVIDER_PRESET,
  searchRequiresKey,
  type SearchProviderType
} from "@biliscript/core/settings/presets";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { executeMcpSearch } from "./mcp-search.js";
import { EXTENSION_SEARCH_PROVIDER_PRESETS } from "./search-presets.js";
import { backgroundProviderHttp } from "../core/provider-http.js";
import { classifySearchFailure } from "./search-chain.js";
import { executeWebSearch } from "@biliscript/core/search/search-executor";
import { searchProviderStore } from "./search-provider-store.js";

export const SEARCH_TEST_QUERY = "联网搜索测试";

export function parseSearchProviderType(value: unknown): SearchProviderType | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return EXTENSION_SEARCH_PROVIDER_PRESETS.find((preset) => preset.type === trimmed)?.type;
}

export interface SearchConnectionTestInput {
  id?: string;
  presetId?: string;
  type?: SearchProviderType;
  baseUrl: string;
  mcpServerName?: string;
  mcpToolName?: string;
  apiKey?: string;
  requiresKey?: boolean;
}

export type SearchConnectionTestResult =
  | { ok: true; message: string }
  | { ok: false; error: string };

export async function testSearchConnection(
  input: SearchConnectionTestInput
): Promise<SearchConnectionTestResult> {
  const presetId = String(input.presetId || "").trim();
  const preset = EXTENSION_SEARCH_PROVIDER_PRESETS.find((item) => item.id === presetId) ?? null;
  const type: SearchProviderType = input.type ?? preset?.type ?? DEFAULT_SEARCH_PROVIDER_PRESET.type;
  if (type === "mcp") {
    try {
      const results = await executeMcpSearch(input, SEARCH_TEST_QUERY);
      return { ok: true, message: `连接成功 · ${results.length} 条结果` };
    } catch (error) {
      return { ok: false, error: readErrorMessage(error, "MCP 搜索失败，请检查本机 Bridge 连接") };
    }
  }
  const baseUrl = String(input.baseUrl || "").trim();
  if (!baseUrl) {
    return { ok: false, error: "请填写 API 地址" };
  }

  const requiresKey = input.requiresKey ?? searchRequiresKey(preset?.access);

  const apiKey = preset?.credentialMode === "none" ? "" : await searchProviderStore.resolveDraftApiKey(input.apiKey, input.id);

  if (!apiKey && requiresKey) {
    return { ok: false, error: "请先填写 API Key" };
  }
  const keylessRequest = preset?.credentialMode === "none" || (preset?.access === "keyless" && !apiKey);

  try {
    const outcome = await executeWebSearch(
      {
        type,
        baseUrl,
        apiKey
      },
      SEARCH_TEST_QUERY,
      { http: backgroundProviderHttp }
    );
    if (!outcome.results.length) {
      return { ok: false, error: "未返回结果" };
    }
    return { ok: true, message: `连接成功 · ${outcome.results.length} 条结果` };
  } catch (error) {
    const failure = classifySearchFailure(error);
    switch (failure) {
      case "quota":
        if (keylessRequest) return { ok: false, error: "免 Key 搜索已限流或额度用尽，请稍后重试或换用其他平台" };
        return { ok: false, error: "额度已用尽" };
      case "auth":
        if (type === "searxng") return { ok: false, error: "SearXNG 拒绝了请求，请检查实例访问权限和 JSON 搜索设置" };
        if (keylessRequest) return { ok: false, error: "该平台拒绝了免 Key 搜索，请检查服务地址或更换平台" };
        return { ok: false, error: "Key 无效或无权限" };
      case "other":
        return { ok: false, error: "暂时无法连接搜索平台，请检查网络和接口地址后重试" };
      default: {
        const _exhaustive: never = failure;
        return _exhaustive;
      }
    }
  }
}
