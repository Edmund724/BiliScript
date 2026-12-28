import { aiProviderStore } from "../core/ai-provider-store.js";
import { backgroundProviderHttp } from "../core/provider-http.js";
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
  if (preset && "id" in preset && preset.id === "magpie") protocol = "openai";
  const { baseUrl: normalizedBaseUrl } = resolveAiModelListTarget({
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(protocol !== undefined ? { protocol } : {}),
    ...(preset !== undefined ? { preset } : {})
  });
  if (!normalizedBaseUrl) {
    return { ok: false, error: "请填写 baseUrl" };
  }
  const resolvedApiKey = await aiProviderStore.resolveDraftApiKey(apiKey, providerId);
  return await listProviderModels({
    baseUrl: normalizedBaseUrl,
    apiKey: resolvedApiKey,
    ...(protocol !== undefined ? { protocol } : {}),
    ...(preset !== undefined ? { preset } : {}),
    http: backgroundProviderHttp
  });
}
