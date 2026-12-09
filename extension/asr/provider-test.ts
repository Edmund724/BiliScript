import { getAiCredentialStatusText, queryAiCredentialKey } from "../core/ai-credential-reference.js";
import { normalizeAsrLanguage } from "../core/presets.js";
import { withTimeout } from "../shared/error-helpers.js";
import { supportsBuiltinOfflineAsr } from "../shared/runtime-capabilities.js";
import { normalizeAsrProviderFields } from "./asr-provider-normalize.js";
import { asrProviderStore } from "./asr-provider-store.js";
import { OFFLINE_ASR_FORCE_WASM_STORAGE_KEY } from "./offline-model-protocol.js";
import { probeAsrProviderViaOffscreen, type AsrProbeResult } from "./offscreen-bridge.page.js";
import { mergeTencentCredentials } from "./tencent-credentials.js";

export type { AsrProbeResult };

export async function testAsrConnection(provider: unknown): Promise<AsrProbeResult> {
  const normalized = normalizeAsrProviderFields(provider);
  if (!normalized) {
    return { ok: false, error: "平台配置不完整或 type 非法" };
  }
  if (
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    normalized.type === "builtin-offline"
  ) {
    if (!supportsBuiltinOfflineAsr()) {
      return { ok: false, error: "当前浏览器不支持内置离线语音模型" };
    }
    let language = "auto";
    let forceWasm = false;
    try {
      const [syncSettings, localSettings] = await Promise.all([
        withTimeout(
          chrome.storage.sync.get({ asrLanguage: "auto" }),
          5000,
          new Error("storage timeout")
        ).catch((): Record<string, unknown> => ({})),
        withTimeout(
          chrome.storage.local.get({ [OFFLINE_ASR_FORCE_WASM_STORAGE_KEY]: false }),
          5000,
          new Error("storage timeout")
        ).catch((): Record<string, unknown> => ({}))
      ]);
      language = normalizeAsrLanguage(syncSettings?.asrLanguage);
      forceWasm = Boolean(localSettings?.[OFFLINE_ASR_FORCE_WASM_STORAGE_KEY]);
    } catch {
    }
    return probeAsrProviderViaOffscreen({
      presetId: normalized.presetId,
      type: normalized.type,
      baseUrl: "",
      model: normalized.model,
      language,
      forceWasm
    });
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
    if (normalized.type === "tencent-asr") {
      const rawSecretId =
        rawObj && "secretId" in rawObj && typeof rawObj.secretId === "string"
          ? rawObj.secretId
          : undefined;
      const rawSecretKey =
        rawObj && "secretKey" in rawObj && typeof rawObj.secretKey === "string"
          ? rawObj.secretKey
          : undefined;
      let savedRaw = "";
      if (rawId) {
        try {
          savedRaw = await asrProviderStore.getKey(rawId);
        } catch {
          savedRaw = "";
        }
      }
      apiKey =
        rawSecretId !== undefined || rawSecretKey !== undefined
          ? mergeTencentCredentials(
              {
                ...(rawSecretId !== undefined ? { secretId: rawSecretId } : {}),
                ...(rawSecretKey !== undefined ? { secretKey: rawSecretKey } : {})
              },
              savedRaw
            )
          : mergeTencentCredentials(rawApiKey, savedRaw);
    } else {
      apiKey = await asrProviderStore.resolveDraftApiKey(rawApiKey, rawId);
    }
  }

  let language = "";
  try {
    const syncSettings = await withTimeout(
      chrome.storage.sync.get({ asrLanguage: "auto" }),
      5000,
      new Error("storage timeout")
    ).catch((): Record<string, unknown> => ({}));
    language = normalizeAsrLanguage(syncSettings?.asrLanguage);
  } catch {
  }

  return probeAsrProviderViaOffscreen({
    presetId: normalized.presetId,
    type: normalized.type,
    baseUrl: normalized.baseUrl,
    model: normalized.model,
    apiKey,
    language
  });
}
