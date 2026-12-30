import { aiProviderStore } from "../core/ai-provider-store.js";
import { backgroundProviderHttp } from "../core/provider-http.js";
import { saveMagpieModelThinkingLevels } from "./magpie-thinking-levels.js";
import {
  listProviderModels,
  resolveAiModelListTarget,
  type AiModelListTarget,
  type FetchProviderModelsResult,
  type ModelListPresetLike,
  type ResolveAiModelListTargetInput
} from "@biliscript/core/ai/provider-models";

export {
  listProviderModels,
  resolveAiModelListTarget,
  type AiModelListTarget,
  type FetchProviderModelsResult,
  type ModelListPresetLike,
  type ResolveAiModelListTargetInput
};

export interface FetchProviderModelsInput {
  baseUrl?: string;
  apiKey?: string;
  providerId?: string;
  protocol?: string;
  preset?: ModelListPresetLike;
}

export async function fetchProviderModels({
  baseUrl,
  apiKey,
  providerId,
  protocol,
  preset
}: FetchProviderModelsInput): Promise<FetchProviderModelsResult> {
  const isMagpie = Boolean(preset && "id" in preset && preset.id === "magpie");
  if (isMagpie) protocol = "openai";
  const { baseUrl: normalizedBaseUrl } = resolveAiModelListTarget({
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(protocol !== undefined ? { protocol } : {}),
    ...(preset !== undefined ? { preset } : {})
  });
  if (!normalizedBaseUrl) {
    return { ok: false, error: "请填写 baseUrl" };
  }
  const resolvedApiKey = await aiProviderStore.resolveDraftApiKey(apiKey, providerId);
  const result = await listProviderModels({
    baseUrl: normalizedBaseUrl,
    apiKey: resolvedApiKey,
    ...(protocol !== undefined ? { protocol } : {}),
    ...(preset !== undefined ? { preset } : {}),
    http: backgroundProviderHttp
  });
  if (isMagpie && result.ok) {
    await saveMagpieModelThinkingLevels(normalizedBaseUrl, result.modelThinkingLevels);
  }
  return result;
}
