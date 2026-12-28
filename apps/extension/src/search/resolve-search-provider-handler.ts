import { SEARCH_PROVIDER_PRESETS } from "@biliscript/core/settings/presets";
import { normalizeWebSearchMaxToolCalls, resolveSearchMode } from "@biliscript/core/settings/search-mode";
import { resolveSearchChain } from "@biliscript/core/search/search-chain-resolve";
import type { SearchProvider } from "@biliscript/core/search/search-provider-normalize";
import { EXTENSION_SEARCH_PROVIDER_PRESETS } from "./search-presets.js";
import type { SearchHealthMap } from "./search-health.js";
import { cooldownUntilByPresetId } from "./search-health.js";
import type { AiCredentialRecordLike } from "@biliscript/core/settings/ai-credential-reference";
import { withOkResponse } from "../core/provider-handlers.js";
import type { ResolveSearchProviderResponse } from "../shared/messaging-protocol.js";

export interface ResolveSearchProviderHandlerDeps {
  getSettings: () => Promise<{
    activeSearchProviderId?: unknown;
    allowPaidSearchProviders?: unknown;
    enableAgentBridge?: boolean;
    webSearchMaxToolCalls?: number;
  }>;
  getSearchStore: () => Promise<{
    providers: ReadonlyArray<SearchProvider>;
    keys: Record<string, string> | null | undefined;
  }>;
  getAiStore?: () => Promise<{
    providers: ReadonlyArray<AiCredentialRecordLike>;
    keys: Record<string, string> | null | undefined;
  }>;
  getOrder: () => Promise<readonly string[] | null | undefined>;
  getHealth: () => Promise<SearchHealthMap>;
  now?: () => number;
}

export function createResolveSearchProviderHandler({
  getSettings,
  getSearchStore,
  getOrder,
  getHealth,
  now
}: ResolveSearchProviderHandlerDeps): (
  message: unknown,
  sender: unknown,
  sendResponse: (response: ResolveSearchProviderResponse) => void
) => void {
  return function handleResolveSearchProvider(_message: unknown, _sender: unknown, sendResponse: (response: ResolveSearchProviderResponse) => void): void {
    withOkResponse(
      (async (): Promise<ResolveSearchProviderResponse> => {
        const settings = await getSettings();
        const { providers, keys } = await getSearchStore();
        const order = await getOrder();
        const activeId = String(settings.activeSearchProviderId || "").trim();
        const at = now ? now() : Date.now();
        const cooldownUntil = cooldownUntilByPresetId(await getHealth(), at);
        const mode = resolveSearchMode(activeId);
        const mcpOnly = mode === "single" && providers.some((item) => item.id === activeId && item.type === "mcp");
        const resolved = resolveSearchChain({
          providers,
          keys,
          activeId,
          presets: settings.enableAgentBridge === true ? EXTENSION_SEARCH_PROVIDER_PRESETS : SEARCH_PROVIDER_PRESETS,
          mode,
          ...(order !== undefined ? { order } : {}),
          cooldownUntil,
          now: at,
          allowPaid: settings.allowPaidSearchProviders === true
        });
        const maxToolCalls = normalizeWebSearchMaxToolCalls(settings.webSearchMaxToolCalls);
        if (resolved.chain.length === 0) {
          if (mcpOnly) return { ok: true, mcpOnly, maxToolCalls };
          return resolved.emptyCause === "cooldown"
            ? { ok: true, chainEmptyReason: "cooldown", maxToolCalls }
            : { ok: true, maxToolCalls };
        }
        return {
          ok: true,
          chain: resolved.chain,
          ...(mcpOnly ? { mcpOnly } : {}),
          maxToolCalls
        };
      })(),
      sendResponse,
      (error) => {
        const message =
          error instanceof Error
            ? error.message
            : typeof error === "object" && error !== null && "message" in error && typeof error.message === "string"
              ? error.message
              : "";
        return message || String(error);
      }
    );
  };
}
