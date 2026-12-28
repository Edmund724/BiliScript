import type { AiProvider, ResolvedAiProvider } from "@biliscript/core/ai/types";
import { normalizeBaseUrl } from "@biliscript/core/settings/presets";
import { normalizeProviderModels } from "@biliscript/core/shared/selected-provider";
import { makeAbortedError } from "@biliscript/core/shared/error-helpers";
import { checkHostPermissionFromOffscreen } from "../core/host-permissions.js";
import type { AiFallbackTarget } from "../core/ai-fallback-prefs.js";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import { chatCompletion, type ChatCompletionInput } from "./completion.js";

async function resolveTarget(target: AiFallbackTarget): Promise<ResolvedAiProvider | null> {
  const response = await sendRuntimeMessagePromise({ type: "resolve-ai-provider", providerId: target.providerId });
  if (!response.ok) return null;
  const { provider, apiKey } = response;
  if (provider.id !== target.providerId || provider.enabled === false ||
      normalizeBaseUrl(provider.baseUrl) !== target.baseUrl ||
      !normalizeProviderModels(provider).includes(target.model) ||
      !(await checkHostPermissionFromOffscreen(target.baseUrl)).granted) return null;
  return { ...provider, apiKey, model: target.model, baseUrl: target.baseUrl };
}

function switchProvider(input: ChatCompletionInput, provider: ResolvedAiProvider): ChatCompletionInput {
  const { nativeWebSearch, onNativeSearch, tools, ...options } = input;
  const bindings = input.bindProviderTools?.(provider) ?? (tools ? { tools } : {});
  return { ...options, ...bindings, provider };
}

export function createTurnCompletion(primary: AiProvider, notify: ((message: string) => void) | undefined): typeof chatCompletion {
  const attempted = new Set<string>();
  let active: ResolvedAiProvider | undefined;
  return async input => {
    if (input.probe || input.messages.some(message => message.role === "user" && message.parts?.some(part => "fileData" in part))) {
      return chatCompletion(input);
    }
    let emittedText = false;
    for (;;) {
      if (input.signal?.aborted) throw makeAbortedError();
      const current = active;
      const request = current ? switchProvider(input, current) : input;
      let targets: AiFallbackTarget[] = [];
      try {
        return await chatCompletion({
          ...request,
          ...(input.onEvent ? { onEvent: event => {
            if (event.type === "token" && event.data.trim()) emittedText = true;
            input.onEvent?.(event);
          } } : {}),
          shouldRetryRateLimit: async () => {
            const response = await sendRuntimeMessagePromise({ type: "get-ai-fallback-prefs" }).catch(() => null);
            if (!response?.ok || !response.prefs.enabled || !response.prefs.targets.length) return true;
            targets = response.prefs.targets.filter(target =>
              target.providerId !== primary.id || target.model !== input.provider.model
            );
            if (!targets.length && !current) return true;
            return false;
          }
        });
      } catch (error) {
        if (input.signal?.aborted) throw makeAbortedError();
        if (!targets.length || emittedText) throw error;
        if (current !== active) continue;
        for (const target of targets) {
          if (input.signal?.aborted) throw makeAbortedError();
          const key = JSON.stringify([target.providerId, target.model]);
          if (attempted.has(key)) continue;
          attempted.add(key);
          const next = await resolveTarget(target).catch(() => null);
          if (!next) continue;
          if (input.signal?.aborted) throw makeAbortedError();
          active = { ...next, ...(input.provider.sessionId ? { sessionId: input.provider.sessionId } : {}) };
          notify?.(`模型请求被限流（HTTP 429），已切换至 ${next.name || "备用平台"} / ${next.model}`);
          break;
        }
        if (current === active) throw error;
      }
    }
  };
}
