import { normalizeBaseUrl } from "../core/presets.js";
import { providerFetchViaBackground } from "../core/provider-http.js";
import { formatProbeHttpError } from "../core/provider-store.js";
import { asrProviderStore } from "./asr-provider-store.js";

export interface ListAsrModelsInput {
  baseUrl?: string;
  apiKey?: string;
  providerId?: string;
}

export type ListAsrModelsResult =
  | { ok: true; models: string[] }
  | { ok: false; error: string };

export async function listAsrModels({ baseUrl, apiKey, providerId }: ListAsrModelsInput): Promise<ListAsrModelsResult> {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  if (!normalizedBaseUrl) {
    return { ok: false, error: "请先填写 baseUrl" };
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  const resolvedApiKey = await asrProviderStore.resolveDraftApiKey(apiKey, providerId);
  if (resolvedApiKey) {
    headers.Authorization = `Bearer ${resolvedApiKey}`;
  }

  try {
    const resp = await providerFetchViaBackground(`${normalizedBaseUrl}/models?sub_type=speech-to-text`, {
      headers,
      method: "GET"
    });
    if (!resp.ok) {
      return { ok: false, error: await formatProbeHttpError(resp) };
    }
    const data: unknown = await resp.json();
    const models: string[] = [];
    if (typeof data === "object" && data !== null && "data" in data && Array.isArray(data.data)) {
      for (const item of data.data) {
        if (typeof item === "object" && item !== null && "id" in item && item.id) {
          models.push(String(item.id));
        }
      }
    }
    return { ok: true, models };
  } catch (error) {
    if (error instanceof SyntaxError) {
      return { ok: false, error: "无法解析模型列表" };
    }
    const message = error instanceof Error && error.message ? error.message : String(error);
    return { ok: false, error: message };
  }
}
