import { normalizeBaseUrl } from "@biliscript/core/settings/presets";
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

const SERVER_SIDE_ASR_FILTER_HOSTS = new Set(["api.siliconflow.cn"]);
const MIXED_CATALOG_HOSTS = new Set(["api.groq.com", "openrouter.ai", "api.openai.com"]);

const ASR_MODEL_ID_PATTERN =
  /(?:whisper|transcrib|sensevoice|paraformer|parakeet|canary|voxtral|speech[-_]?to[-_]?text|speech2text|speech[-_]?recognition|telespeech|conformer|wav2vec|hubert|funasr|fireredasr|(?:^|[-_/.:])(?:asr|stt)(?:$|[-_/.:\d])|[a-z]asr(?:$|[-_/.:\d]))/i;
const NON_ASR_MODEL_ID_PATTERN =
  /(?:^|[-_/.:])(?:tts|text[-_]?to[-_]?speech|embedding|embed|rerank|moderation|guard)(?:$|[-_/.:\d])/i;
const EXPLICIT_ASR_TYPE_PATTERN = /^(?:speech[-_]?to[-_]?text|asr|stt|transcription|audio[-_]?transcription)$/i;

function readHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isLikelyAsrModel(item: Record<string, unknown>, id: string): boolean {
  const subType = typeof item.sub_type === "string" ? item.sub_type.trim() : "";
  const type = typeof item.type === "string" ? item.type.trim() : "";
  if (EXPLICIT_ASR_TYPE_PATTERN.test(subType) || EXPLICIT_ASR_TYPE_PATTERN.test(type)) {
    return true;
  }
  return ASR_MODEL_ID_PATTERN.test(id) && !NON_ASR_MODEL_ID_PATTERN.test(id);
}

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
    const allModels: string[] = [];
    const asrModels: string[] = [];
    const seenAll = new Set<string>();
    const seenAsr = new Set<string>();
    if (typeof data === "object" && data !== null && "data" in data && Array.isArray(data.data)) {
      for (const rawItem of data.data) {
        if (!isRecord(rawItem) || !rawItem.id) {
          continue;
        }
        if (rawItem.active === false) {
          continue;
        }
        const id = String(rawItem.id);
        if (!seenAll.has(id)) {
          seenAll.add(id);
          allModels.push(id);
        }
        if (!seenAsr.has(id) && isLikelyAsrModel(rawItem, id)) {
          seenAsr.add(id);
          asrModels.push(id);
        }
      }
    }

    const hostname = readHostname(normalizedBaseUrl);
    if (SERVER_SIDE_ASR_FILTER_HOSTS.has(hostname)) {
      return { ok: true, models: allModels };
    }
    if (asrModels.length > 0) {
      return { ok: true, models: asrModels };
    }
    if (MIXED_CATALOG_HOSTS.has(hostname)) {
      return { ok: true, models: [] };
    }
    return { ok: true, models: allModels };
  } catch (error) {
    if (error instanceof SyntaxError) {
      return { ok: false, error: "无法解析模型列表" };
    }
    const message = error instanceof Error && error.message ? error.message : String(error);
    return { ok: false, error: message };
  }
}
