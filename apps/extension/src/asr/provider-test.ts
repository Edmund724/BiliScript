import {
  getAiCredentialStatusText,
  queryAiCredential,
  resolveAiCredentialEndpointBaseUrl,
  type AiCredentialMessageSender
} from "@biliscript/core/settings/ai-credential-reference";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { normalizeAsrLanguage } from "@biliscript/core/settings/presets";
import { withTimeout } from "@biliscript/core/shared/error-helpers";
import { normalizeAsrProviderFields } from "@biliscript/core/asr/asr-provider-normalize";
import { supportsStreamingAsrType } from "@biliscript/core/asr/streaming";
import { asrProviderStore } from "./asr-provider-store.js";
import { resolveAsrCredentialTarget } from "./linked-credential.js";
import { probeAsrProviderViaOffscreen, type AsrProbeResult } from "./offscreen-bridge.page.js";
import { mergeTencentCredentials } from "@biliscript/core/asr/tencent-credentials";
import { clearTencentFlashExhaustedMonth } from "./tencent-flash-quota.js";

export type { AsrProbeResult };

export async function testAsrConnection(provider: unknown): Promise<AsrProbeResult> {
  const rawObj = typeof provider === "object" && provider !== null ? provider : null;
  const streamingTest =
    rawObj !== null &&
    "streaming" in rawObj &&
    rawObj.streaming === true;
  const normalized = normalizeAsrProviderFields(provider);
  if (!normalized) {
    return { ok: false, error: "平台配置不完整或 type 非法" };
  }
  if (streamingTest) {
    if (!supportsStreamingAsrType(normalized.type)) {
      return { ok: false, error: "该平台不支持流式测试连接" };
    }
    const rawApiKey =
      rawObj && "apiKey" in rawObj && typeof rawObj.apiKey === "string" ? rawObj.apiKey : undefined;
    const rawId = rawObj && "id" in rawObj && typeof rawObj.id === "string" ? rawObj.id.trim() : "";
    let apiKey = "";
    if (normalized.type === "tencent-asr") {
      const rawSecretId =
        rawObj && "secretId" in rawObj && typeof rawObj.secretId === "string" ? rawObj.secretId : undefined;
      const rawSecretKey =
        rawObj && "secretKey" in rawObj && typeof rawObj.secretKey === "string" ? rawObj.secretKey : undefined;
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
    if (normalized.type === "tencent-asr") {
      await clearTencentFlashExhaustedMonth();
    }
    const streamingLanguage = normalized.streamingLanguage || "zh";
    return probeAsrProviderViaOffscreen({
      presetId: normalized.presetId,
      type: normalized.type,
      baseUrl: normalized.baseUrl,
      model: normalized.model,
      apiKey,
      language: streamingLanguage,
      streaming: true,
      streamingUrl: normalized.streamingUrl || "",
      streamingModel: normalized.streamingModel || "",
      streamingLanguage,
      streamingProtocol: normalized.streamingProtocol || ""
    });
  }
  if (normalized.type === "builtin-offline") {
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
  const linkedTarget = resolveAsrCredentialTarget(normalized);
  let baseUrl =
    normalized.baseUrl || (linkedTarget ? resolveAiCredentialEndpointBaseUrl(linkedTarget, null) : "");
  if (!baseUrl) {
    return { ok: false, error: "请填写 baseUrl" };
  }
  const isDeepSeek = normalized.type === "deepseek-asr";
  if (!isDeepSeek && !normalized.model) {
    return { ok: false, error: "请填写模型名" };
  }

  let apiKey = "";
  if (linkedTarget) {
    const sendCredentialMessage: AiCredentialMessageSender = (message) =>
      message.type === "ai-providers-list"
        ? sendRuntimeMessage(message)
        : sendRuntimeMessage(message);
    const credential = await queryAiCredential(linkedTarget, sendCredentialMessage);
    if (linkedTarget === "deepseek-asr") {
      if (!credential.key) {
        return { ok: false, error: getAiCredentialStatusText("deepseek-asr", credential.status) };
      }
      apiKey = credential.key;
      baseUrl = credential.baseUrl || baseUrl;
    } else {
      apiKey = credential.key;
      if (credential.status === "ok" && credential.baseUrl) {
        baseUrl = credential.baseUrl;
      }
    }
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
    baseUrl,
    model: normalized.model,
    apiKey,
    language
  });
}
