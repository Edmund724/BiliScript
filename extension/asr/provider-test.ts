import { getAiCredentialStatusText, queryAiCredentialKey } from "../core/ai-credential-reference.js";
import { normalizeAsrProviderFields } from "./asr-provider-normalize.js";
import { getMergedSettings } from "../core/settings-store.js";
import { asrProviderStore } from "./asr-provider-store.js";
import { probeAsrProviderViaOffscreen, type AsrProbeResult } from "./offscreen-bridge.page.js";

export type { AsrProbeResult };

export async function testAsrConnection(provider: unknown): Promise<AsrProbeResult> {
  const normalized = normalizeAsrProviderFields(provider);
  if (!normalized) {
    return { ok: false, error: "平台配置不完整或 type 非法" };
  }
  if (!normalized.baseUrl) {
    return { ok: false, error: "请填写 baseUrl" };
  }
  const isDeepSeek = normalized.type === "deepseek-asr";
  if (!isDeepSeek && !normalized.model) {
    return { ok: false, error: "请填写模型名" };
  }

  let apiKey = "";
  if (isDeepSeek) {
    const credential = await queryAiCredentialKey("deepseek-asr");
    if (!credential.key) {
      return { ok: false, error: getAiCredentialStatusText("deepseek-asr", credential.status) };
    }
    apiKey = credential.key;
  } else {
    const rawObj = typeof provider === "object" && provider !== null ? provider : null;
    const rawApiKey =
      rawObj && "apiKey" in rawObj && typeof rawObj.apiKey === "string" ? rawObj.apiKey : undefined;
    const rawId =
      rawObj && "id" in rawObj && typeof rawObj.id === "string" ? rawObj.id.trim() : "";
    apiKey = await asrProviderStore.resolveDraftApiKey(rawApiKey, rawId);
  }

  let language = "";
  try {
    const settings = await getMergedSettings();
    language = typeof settings?.asrLanguage === "string" ? settings.asrLanguage : "";
  } catch {
  }

  return probeAsrProviderViaOffscreen({
    type: normalized.type,
    baseUrl: normalized.baseUrl,
    model: normalized.model,
    apiKey,
    language
  });
}
