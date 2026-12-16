import { probeAsrModels, type ListAsrModelsResult } from "@biliscript/core/asr/provider-models";
import { backgroundProviderHttp } from "../core/provider-http.js";
import { asrProviderStore } from "./asr-provider-store.js";

export type { ListAsrModelsResult };

export interface ListAsrModelsInput {
  baseUrl?: string;
  apiKey?: string;
  providerId?: string;
}

export async function listAsrModels({
  baseUrl,
  apiKey,
  providerId
}: ListAsrModelsInput): Promise<ListAsrModelsResult> {
  const normalizedBaseUrl = typeof baseUrl === "string" ? baseUrl.trim() : "";
  if (!normalizedBaseUrl) {
    return { ok: false, error: "请先填写 baseUrl" };
  }
  const resolvedApiKey = await asrProviderStore.resolveDraftApiKey(apiKey, providerId);
  return probeAsrModels({
    baseUrl: normalizedBaseUrl,
    apiKey: resolvedApiKey,
    http: backgroundProviderHttp
  });
}
