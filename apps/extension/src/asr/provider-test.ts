import {
  getAiCredentialStatusText,
  queryAiCredentialKey,
  type AiCredentialMessageSender
} from "@biliscript/core/settings/ai-credential-reference";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { normalizeAsrLanguage } from "@biliscript/core/settings/presets";
import { withTimeout } from "@biliscript/core/shared/error-helpers";
import { supportsBuiltinOfflineAsr } from "../shared/runtime-capabilities.js";
import { normalizeAsrProviderFields } from "@biliscript/core/asr/asr-provider-normalize";
import { asrProviderStore } from "./asr-provider-store.js";
import { probeAsrProviderViaOffscreen, type AsrProbeResult } from "./offscreen-bridge.page.js";
import { mergeTencentCredentials } from "@biliscript/core/asr/tencent-credentials";
import { clearTencentFlashExhaustedMonth } from "./tencent-flash-quota.js";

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
      baseUrl: "",
      model: normalized.model,
      language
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
    const sendCredentialMessage: AiCredentialMessageSender = (message) =>
      message.type === "ai-providers-list"
        ? sendRuntimeMessage(message)
        : sendRuntimeMessage(message);
    const credential = await queryAiCredentialKey("deepseek-asr", sendCredentialMessage);
    if (!credential.key) {
      return { ok: false, error: getAiCredentialStatusText("deepseek-asr", credential.status) };
    }
    apiKey = credential.key;
  } else if (normalized.type !== "bcut-asr") {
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
      const rawAppId =
        rawObj && "appId" in rawObj && (typeof rawObj.appId === "string" || rawObj.appId === null)
          ? rawObj.appId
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
        rawSecretId !== undefined || rawSecretKey !== undefined || rawAppId !== undefined
          ? mergeTencentCredentials(
              {
                ...(rawSecretId !== undefined ? { secretId: rawSecretId } : {}),
                ...(rawSecretKey !== undefined ? { secretKey: rawSecretKey } : {}),
                ...(rawAppId !== undefined ? { appId: rawAppId } : {})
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

  if (normalized.type === "tencent-asr") {
    await clearTencentFlashExhaustedMonth();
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
