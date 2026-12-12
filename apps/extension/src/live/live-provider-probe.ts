import {
  getAiCredentialStatusText,
  queryAiCredentialKey,
  type AiCredentialMessageSender
} from "@biliscript/core/settings/ai-credential-reference";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { normalizeBaseUrl } from "@biliscript/core/settings/presets";
import { providerFetchViaBackground } from "../core/provider-http.js";
import { formatProbeHttpError } from "../core/provider-store.js";
import {
  DEFAULT_LIVE_MODEL,
  GEMINI_LIVE_FALLBACK_MODELS,
  isGeminiLiveProvider,
  liveProviderStore,
  type LiveProvider,
  type LiveVoice
} from "./live-provider-store.js";

export const LIVE_VOICES_PAGE_SIZE = 150;
const LIVE_VOICES_MAX_PAGES = 20;

export interface ListLiveVoicesOptions {
  baseUrl?: string;
  apiKey?: string;
  providerId?: string;
}

export type ListLiveVoicesResult =
  | { ok: true; voices: LiveVoice[] }
  | { ok: false; error: string };

function readNetworkErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === "object" && error !== null && "message" in error) {
    return String(error.message);
  }
  return String(error);
}

export function resolveLiveModelsUrl(baseUrl: string, type?: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return "";
  if (type === "gemini-live") {
    if (/\/v1beta\/models$/i.test(normalized)) return normalized;
    if (/\/v1beta$/i.test(normalized)) return `${normalized}/models`;
    return `${normalized}/v1beta/models`;
  }
  if (/\/v1\/realtime$/i.test(normalized)) {
    return normalized.replace(/\/v1\/realtime$/i, "/v1/models");
  }
  if (/\/realtime$/i.test(normalized)) {
    return normalized.replace(/\/realtime$/i, "/v1/models");
  }
  if (/\/v1$/i.test(normalized)) {
    return `${normalized}/models`;
  }
  return `${normalized}/v1/models`;
}

export function resolveLiveVoicesUrl(baseUrl: string): string {
  const normalized = normalizeBaseUrl(baseUrl);
  if (!normalized) return "";
  if (/\/v1\/audio\/voices$/i.test(normalized)) return normalized;
  if (/\/audio\/voices$/i.test(normalized)) return normalized;
  if (/\/v1\/realtime$/i.test(normalized)) {
    return normalized.replace(/\/v1\/realtime$/i, "/v1/audio/voices");
  }
  if (/\/realtime$/i.test(normalized)) {
    return normalized.replace(/\/realtime$/i, "/v1/audio/voices");
  }
  if (/\/v1$/i.test(normalized)) return `${normalized}/audio/voices`;
  return `${normalized}/v1/audio/voices`;
}

export async function listLiveVoices({
  baseUrl,
  apiKey,
  providerId
}: ListLiveVoicesOptions = {}): Promise<ListLiveVoicesResult> {
  const voicesUrl = resolveLiveVoicesUrl(baseUrl || "");
  if (!voicesUrl) return { ok: false, error: "请先填写 baseUrl" };

  const resolvedApiKey = await liveProviderStore.resolveDraftApiKey(apiKey, providerId);
  if (!resolvedApiKey) return { ok: false, error: "请先填写 API Key" };

  const headers = { Accept: "application/json", Authorization: `Bearer ${resolvedApiKey}` };
  const voices: LiveVoice[] = [];
  const seen = new Set<string>();
  let cursor = "";

  for (let page = 0; page < LIVE_VOICES_MAX_PAGES; page += 1) {
    const pageUrl = `${voicesUrl}?limit=${LIVE_VOICES_PAGE_SIZE}${
      cursor ? `&after=${encodeURIComponent(cursor)}` : ""
    }`;
    let resp: Response;
    try {
      resp = await providerFetchViaBackground(pageUrl, { method: "GET", headers });
    } catch (error) {
      return { ok: false, error: `网络错误: ${readNetworkErrorMessage(error)}` };
    }
    if (!resp.ok) return { ok: false, error: await formatProbeHttpError(resp) };

    let data: {
      data?: Array<{ id?: unknown; name?: unknown }>;
      has_more?: unknown;
      next_cursor?: unknown;
    } | null;
    try {
      data = await resp.json();
    } catch {
      return { ok: false, error: "返回内容不是合法 JSON" };
    }

    for (const item of Array.isArray(data?.data) ? data.data : []) {
      const id = String(item?.id || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      voices.push({ id, name: String(item?.name || "").trim() || id });
    }

    const nextCursor = typeof data?.next_cursor === "string" ? data.next_cursor.trim() : "";
    if (!nextCursor || nextCursor === cursor) break;
    cursor = nextCursor;
  }

  return { ok: true, voices };
}

export interface ListLiveModelsOptions {
  baseUrl?: string;
  apiKey?: string;
  providerId?: string;
  type?: string;
  presetId?: string;
}

export type ListLiveModelsResult =
  | { ok: true; models: string[] }
  | { ok: false; error: string };

export async function listLiveModels({
  baseUrl,
  apiKey,
  providerId,
  type,
  presetId
}: ListLiveModelsOptions = {}): Promise<ListLiveModelsResult> {
  const gemini = isGeminiLiveProvider({ type, presetId });
  const modelsUrl = resolveLiveModelsUrl(baseUrl || "", gemini ? "gemini-live" : type);
  if (!modelsUrl) return { ok: false, error: "请先填写 baseUrl" };

  let headers: Record<string, string>;
  if (gemini) {
    const sendCredentialMessage: AiCredentialMessageSender = (message) =>
      message.type === "ai-providers-list"
        ? sendRuntimeMessage(message)
        : sendRuntimeMessage(message);
    const credential = await queryAiCredentialKey("gemini-live", sendCredentialMessage);
    if (!credential.key) {
      return { ok: false, error: getAiCredentialStatusText("gemini-live", credential.status) };
    }
    headers = { Accept: "application/json", "x-goog-api-key": credential.key };
  } else {
    const resolvedApiKey = await liveProviderStore.resolveDraftApiKey(apiKey, providerId);
    if (!resolvedApiKey) return { ok: false, error: "请先填写 API Key" };
    headers = { Accept: "application/json", Authorization: `Bearer ${resolvedApiKey}` };
  }

  let resp: Response;
  try {
    resp = await providerFetchViaBackground(modelsUrl, { method: "GET", headers });
  } catch (error) {
    return { ok: false, error: `网络错误: ${readNetworkErrorMessage(error)}` };
  }

  if (!resp.ok) return { ok: false, error: await formatProbeHttpError(resp) };

  let data: {
    data?: Array<{ id?: string }>;
    models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
  } | null;
  try {
    data = await resp.json();
  } catch {
    return { ok: false, error: "返回内容不是合法 JSON" };
  }

  if (gemini) {
    const fetched = (Array.isArray(data?.models) ? data.models : [])
      .filter((item) => item?.supportedGenerationMethods?.includes("bidiGenerateContent"))
      .map((item) => String(item?.name || "").trim().replace(/^models\//, ""))
      .filter(Boolean);
    return { ok: true, models: [...new Set([...GEMINI_LIVE_FALLBACK_MODELS, ...fetched])] };
  }

  const fetched = (Array.isArray(data?.data) ? data.data : [])
    .map((item) => String(item?.id || "").trim())
    .filter(Boolean);
  return {
    ok: true,
    models: fetched.includes(DEFAULT_LIVE_MODEL) ? fetched : [DEFAULT_LIVE_MODEL, ...fetched]
  };
}

export type LiveConnectionTestInput = Omit<Partial<LiveProvider>, "type"> & {
  type?: string;
  apiKey?: string;
};

export type LiveConnectionTestResult =
  | { ok: true }
  | { ok: false; error: string };

export async function testLiveConnection(
  provider?: LiveConnectionTestInput | null
): Promise<LiveConnectionTestResult> {
  const baseUrl = String(provider?.baseUrl || "").trim();
  const model = String(provider?.model || "").trim();
  if (!baseUrl) return { ok: false, error: "请填写 API 地址" };
  if (!model) return { ok: false, error: "请填写模型名" };
  const res = await listLiveModels({
    baseUrl,
    ...(provider?.apiKey !== undefined ? { apiKey: provider.apiKey } : {}),
    ...(provider?.id !== undefined ? { providerId: provider.id } : {}),
    ...(provider?.type !== undefined ? { type: provider.type } : {}),
    ...(provider?.presetId !== undefined ? { presetId: provider.presetId } : {})
  });
  return res.ok ? { ok: true } : { ok: false, error: res.error || "连接失败" };
}
