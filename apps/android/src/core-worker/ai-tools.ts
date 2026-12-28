import type { WebSearchRuntime } from "@biliscript/core/ai/ladder";
import { canAttemptNativeWebSearch } from "@biliscript/core/ai/native-web-search";
import type { AiContext, ResolvedAiProvider } from "@biliscript/core/ai/types";
import { fetchBiliDanmakuResult } from "@biliscript/core/bilibili/danmaku";
import { fetchHotCommentsResultJson } from "@biliscript/core/bilibili/hot-comments";
import type { HttpStreamPort } from "@biliscript/core/ports/http-stream";
import { resolveSearchChain } from "@biliscript/core/search/search-chain-resolve";
import { executeWebSearch } from "@biliscript/core/search/search-executor";
import type { SearchProvider } from "@biliscript/core/search/search-provider-normalize";
import type { KnownSettings } from "@biliscript/core/settings/defaults";
import { SEARCH_PROVIDER_PRESETS } from "@biliscript/core/settings/presets";
import { LocalNetworkFailure } from "./http";

export type SearchConfig = SearchProvider & { apiKey?: string };

const compatiblePresets = SEARCH_PROVIDER_PRESETS.filter(preset =>
  preset.access === "keyless" || preset.access === "free-quota"
);

// 旧编辑器切换搜索协议后仍保留初始预设。仅为本轮搜索匹配实际协议，保留原地址和账户。
function searchChainRecord(item: SearchConfig): SearchConfig {
  if (item.presetId !== "custom") {
    const original = compatiblePresets.find(preset => preset.id === item.presetId);
    if (!original || original.type === item.type) return item;
  }
  const current = compatiblePresets.find(preset => preset.type === item.type);
  return current ? { ...item, presetId: current.id } : item;
}

function responseTransport(http: HttpStreamPort, signal: AbortSignal): HttpStreamPort {
  return {
    supportsStreaming: http.supportsStreaming,
    async request(request) {
      const response = await http.request({ ...request, signal });
      if (!response.ok) await response.cancel();
      return response;
    }
  };
}

export function communityTools(http: HttpStreamPort, clip: AiContext, signal: AbortSignal) {
  const transport = responseTransport(http, signal);
  const author = clip.authorMid ? { authorMid: clip.authorMid } : {};
  return {
    fetchHotComments: () => fetchHotCommentsResultJson(transport, clip.aid ?? "", undefined, {
      ...author,
      includeHighLikedReplies: true
    }),
    fetchDanmakuSummary: () => fetchBiliDanmakuResult({
      ...author,
      cid: clip.cid ?? "",
      durationSeconds: clip.videoDuration ?? 0,
      signal
    }, { http: transport })
  };
}

export async function loadCommunity(this: { http: HttpStreamPort }, clip: AiContext) {
  const tools = communityTools(this.http, clip, new AbortController().signal);
  const [comments, danmaku] = await Promise.all([tools.fetchHotComments(), tools.fetchDanmakuSummary()]);
  return { comments, danmaku };
}

export function webSearch(
  http: HttpStreamPort,
  signal: AbortSignal,
  settings: KnownSettings,
  provider: ResolvedAiProvider,
  providers: SearchConfig[],
  onLocalFailure: (message: string) => void
): WebSearchRuntime | undefined {
  if (!settings.webSearchEnabled) return;
  const activeId = settings.activeSearchProviderId;
  const { chain } = resolveSearchChain({
    providers: providers.map(searchChainRecord),
    keys: Object.fromEntries(providers.map(item => [item.id, item.apiKey ?? ""])),
    presets: SEARCH_PROVIDER_PRESETS,
    mode: activeId ? "single" : "smart",
    activeId,
    allowPaid: settings.allowPaidSearchProviders
  });
  if (!chain.length && !canAttemptNativeWebSearch(provider)) return;
  const transport = responseTransport(http, signal);
  return {
    maxToolCalls: settings.webSearchMaxToolCalls,
    nativeOnly: !chain.length,
    async executeSearch(query) {
      let local: LocalNetworkFailure | undefined;
      for (const candidate of chain) {
        signal.throwIfAborted();
        try {
          return await executeWebSearch({ ...candidate.provider, apiKey: candidate.apiKey }, query, { http: transport }, signal);
        } catch (error) {
          signal.throwIfAborted();
          if (error instanceof LocalNetworkFailure) local = error;
        }
      }
      if (local) onLocalFailure(local.notice("搜索服务"));
      throw new Error("搜索平台不可用，请检查搜索设置和平台额度。");
    }
  };
}
