import { probeAsrModels, type ListAsrModelsResult } from "@biliscript/core/asr/provider-models";
import { queryAiCredential } from "@biliscript/core/settings/ai-credential-reference";
import { backgroundProviderHttp } from "../core/provider-http.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { asrProviderStore } from "./asr-provider-store.js";
import { resolveAsrCredentialTarget } from "./linked-credential.js";

export type { ListAsrModelsResult };

export interface ListAsrModelsInput {
  baseUrl?: string;
  apiKey?: string;
  providerId?: string;
  presetId?: string;
  type?: string;
}

export async function listAsrModels({
  baseUrl,
  apiKey,
  providerId,
  presetId
}: ListAsrModelsInput): Promise<ListAsrModelsResult> {
  let normalizedBaseUrl = typeof baseUrl === "string" ? baseUrl.trim() : "";
  let resolvedApiKey = await asrProviderStore.resolveDraftApiKey(apiKey, providerId);
  const linkedTarget = resolveAsrCredentialTarget(presetId ? { presetId } : null);
  if (linkedTarget) {
    const credential = await queryAiCredential(linkedTarget, (message) => sendRuntimeMessage(message));
    if (credential.status === "ok") {
      normalizedBaseUrl = credential.baseUrl || normalizedBaseUrl;
      resolvedApiKey = credential.key;
    }
  }
  if (!normalizedBaseUrl) {
    return { ok: false, error: "请先填写 baseUrl" };
  }
  return probeAsrModels({
    baseUrl: normalizedBaseUrl,
    apiKey: resolvedApiKey,
    http: backgroundProviderHttp
  });
}
