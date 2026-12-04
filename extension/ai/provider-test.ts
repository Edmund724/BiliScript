import { chatCompletion } from "./completion.js";
import { resolveAdapter } from "./protocol-adapter.js";
import { providerFetchViaBackground } from "../core/provider-http.js";
import { formatProbeConnectionError } from "../core/provider-store.js";
import { aiProviderStore } from "../core/ai-provider-store.js";
import { logWarn } from "../shared/logging.js";
import { isOverflowError } from "./output-budget.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stripNetworkErrorPrefix(message: string): string {
  return message.replace(/^网络错误[：:]\s*/, "").trim();
}

function formatProbeSeamError(error: unknown): string {
  if (isPlainObject(error) || error instanceof Error) {
    const status = "status" in error ? error.status : undefined;
    const overflow = isOverflowError(error);
    const cause = "cause" in error ? error.cause : undefined;
    const message = "message" in error ? String(error.message || "") : "";
    if (status != null || overflow) {
      return message;
    }
    if (cause) {
      return formatProbeConnectionError(cause);
    }
    return stripNetworkErrorPrefix(message);
  }
  return "";
}

export interface TestAiConnectionInput {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  presetId?: string;
  protocol?: string;
}

export type TestAiConnectionResult =
  | { ok: true }
  | { ok: false; error: string };

export async function testAiConnection({ baseUrl, apiKey, model, presetId, protocol }: TestAiConnectionInput): Promise<TestAiConnectionResult> {
  const normalizedBaseUrl = String(baseUrl || "").trim().replace(/\/+$/, "");
  const normalizedModel = String(model || "").trim();
  if (!normalizedBaseUrl) {
    return { ok: false, error: "请填写 baseUrl" };
  }
  if (!normalizedModel) {
    return { ok: false, error: "请填写模型名" };
  }

  return probeAiChatCompletion({
    baseUrl: normalizedBaseUrl,
    ...(apiKey !== undefined ? { apiKey } : {}),
    model: normalizedModel,
    ...(presetId !== undefined ? { presetId } : {}),
    ...(protocol !== undefined ? { protocol } : {}),
    headers: { Accept: "application/json" }
  });
}

interface ProbeAiChatCompletionInput {
  baseUrl?: string;
  apiKey?: string;
  model?: string;
  presetId?: string;
  protocol?: string;
  headers?: Record<string, string>;
}

export async function probeAiChatCompletion({ baseUrl, apiKey, model, presetId, protocol, headers }: ProbeAiChatCompletionInput): Promise<TestAiConnectionResult> {
  const requestHeaders: Record<string, string> = { ...(headers || { Accept: "application/json" }) };

  try {
    await chatCompletion({
      provider: {
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(apiKey !== undefined ? { apiKey } : {}),
        ...(model !== undefined ? { model } : {}),
        ...(presetId !== undefined ? { presetId } : {}),
        protocol: resolveAdapter(protocol).protocol
      },
      messages: [{ role: "user", content: "ping" }],
      probe: true,
      headers: requestHeaders,
      retries: 0,
      fetchImpl: providerFetchViaBackground
    });
    return { ok: true };
  } catch (error) {
    return { ok: false, error: formatProbeSeamError(error) };
  }
}

export async function testAiProviderConnection({ providerId, baseUrl, apiKey, model, protocol, presetId }: { providerId?: string; baseUrl?: string; apiKey?: string; model?: string; protocol?: string; presetId?: string }): Promise<TestAiConnectionResult> {
  let resolvedPresetId = String(presetId || "").trim();
  let resolvedProtocol = String(protocol || "").trim();
  if (providerId) {
    try {
      const record = (await aiProviderStore.loadProviders()).find((item) => item.id === providerId);
      if (!resolvedPresetId) {
        resolvedPresetId = String(record?.presetId || "");
      }
      if (!resolvedProtocol) {
        resolvedProtocol = String(record?.protocol || "");
      }
    } catch (error) {
      logWarn("[BILISCRIPT] 读取已存平台 presetId/protocol 失败，按无 presetId 继续", error);
    }
  }
  const resolvedApiKey = await aiProviderStore.resolveDraftApiKey(apiKey, providerId);
  return testAiConnection({
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    apiKey: resolvedApiKey,
    ...(model !== undefined ? { model } : {}),
    presetId: resolvedPresetId,
    protocol: resolvedProtocol
  });
}
