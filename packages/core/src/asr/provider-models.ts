import type { HttpStreamPort } from "../ports/http-stream.js";
import { normalizeBaseUrl } from "../settings/presets.js";

export interface ProbeAsrModelsInput {
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly http: HttpStreamPort;
  readonly signal?: AbortSignal;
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

async function formatHttpError(response: { status: number; text: () => Promise<string> }): Promise<string> {
  const { status } = response;
  if (status === 401 || status === 403) {
    return `HTTP ${status}: API Key 无效或未授权`;
  }
  const raw = await response.text().catch(() => "");
  const trimmed = raw.trim();
  if (trimmed) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      let candidate = "";
      if (parsed && typeof parsed === "object") {
        const rawError = "error" in parsed ? parsed.error : undefined;
        const rawMessage = "message" in parsed ? parsed.message : undefined;
        if (typeof rawError === "string") {
          candidate = rawError;
        } else if (
          rawError &&
          typeof rawError === "object" &&
          "message" in rawError &&
          typeof rawError.message === "string"
        ) {
          candidate = rawError.message;
        } else if (typeof rawMessage === "string") {
          candidate = rawMessage;
        }
      }
      if (candidate.trim()) {
        return `HTTP ${status}: ${candidate.trim().slice(0, 200)}`;
      }
    } catch {
    }
    return `HTTP ${status}: ${trimmed.slice(0, 200)}`;
  }
  return `HTTP ${status}`;
}

export async function probeAsrModels({
  baseUrl,
  apiKey,
  http,
  signal
}: ProbeAsrModelsInput): Promise<ListAsrModelsResult> {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  if (!normalizedBaseUrl) {
    return { ok: false, error: "请先填写 baseUrl" };
  }

  const headers: Record<string, string> = { Accept: "application/json" };
  const resolvedApiKey = String(apiKey || "").trim();
  if (resolvedApiKey) {
    headers.Authorization = `Bearer ${resolvedApiKey}`;
  }

  try {
    const resp = await http.request({
      url: `${normalizedBaseUrl}/models?sub_type=speech-to-text`,
      headers,
      method: "GET",
      ...(signal ? { signal } : {})
    });
    if (!resp.ok) {
      return { ok: false, error: await formatHttpError(resp) };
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
