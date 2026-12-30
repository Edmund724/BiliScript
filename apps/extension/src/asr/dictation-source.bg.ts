import { describeDictation, dictationFailure, resolveDictationProvider } from "@biliscript/core/asr/dictation";
import { resolveAiCredentialKey } from "@biliscript/core/settings/ai-credential-reference";
import { resolveAsrProviderPermissionOrigins, withOkResponse } from "../core/provider-handlers.js";
import { toPermissionMatchPattern } from "../core/host-permissions.js";
import { getProviderStore, getSettingsSnapshot, getTencentFlashExhaustedMonthSnapshot } from "../core/settings-snapshot.js";
import {
  resolveAsrCredentialTarget,
  resolveLinkedAsrCredential
} from "./linked-credential.js";
import type {
  BackgroundMessageHandler,
  DictationRuntimeResponse,
  DictationSourceResponse
} from "../shared/messaging-protocol.js";
import { requestOfflineAsrModel } from "./offscreen-bridge.bg.js";

const CONFIRMED_SOURCE = "dictationConfirmedSource";
const CHANGED = "语音识别服务已变更，请重新确认后录音。";
const NO_PERMISSION = "未获得语音识别服务的域名权限，请重新授权后录音。";

async function readSource() {
  const [settings, asr, ai, stored] = await Promise.all([
    getSettingsSnapshot(), getProviderStore("asr"), getProviderStore("ai"), chrome.storage.local.get(CONFIRMED_SOURCE)
  ]);
  const selected = asr.providers.find(row => row.enabled && row.id === settings.activeAsrProviderId);
  const deepSeekKey = resolveAiCredentialKey("deepseek-asr", ai.providers, ai.keys).key;
  const linkedTarget = selected ? resolveAsrCredentialTarget(selected) : null;
  const linked = linkedTarget
    ? resolveLinkedAsrCredential(linkedTarget, ai.providers, ai.keys)
    : null;
  const active = selected
    ? {
        ...selected,
        ...(linked
          ? { baseUrl: linked.baseUrl, apiKey: linked.key }
          : { apiKey: String(asr.keys[selected.id] ?? "").trim() })
      }
    : null;
  let offlineAvailable = false;
  if (active?.type === "builtin-offline") {
    const model = await requestOfflineAsrModel({ type: "offline-asr-model", op: "status", modelId: active.model });
    offlineAvailable = model.ok && model.status.phase === "ready";
  }
  const provider = resolveDictationProvider(active, deepSeekKey, offlineAvailable);
  const description = describeDictation(provider);
  const missingOrigins: string[] = [];
  if (provider.type !== "builtin-offline") {
    const origins = resolveAsrProviderPermissionOrigins(provider);
    if (!origins.length) throw new Error(NO_PERMISSION);
    for (const target of origins) {
      const pattern = toPermissionMatchPattern(target);
      if (!pattern) throw new Error(NO_PERMISSION);
      if (!await chrome.permissions.contains({ origins: [pattern] })) missingOrigins.push(pattern);
    }
  }
  return { description, provider, missingOrigins, confirmed: stored[CONFIRMED_SOURCE] === description.key && !missingOrigins.length };
}

async function prepare(confirmKey?: string): Promise<DictationSourceResponse> {
  const { description, missingOrigins, confirmed } = await readSource();
  if (confirmKey === undefined) return { ok: true, ...description, missingOrigins, confirmed };
  if (description.key !== confirmKey) return { ok: false, error: CHANGED };
  if (missingOrigins.length) return { ok: false, error: NO_PERMISSION };
  await chrome.storage.local.set({ [CONFIRMED_SOURCE]: description.key });
  return { ok: true, ...description, missingOrigins, confirmed: true };
}

async function runtime(key: string): Promise<DictationRuntimeResponse> {
  const { description, provider, missingOrigins, confirmed } = await readSource();
  if (description.key !== key) return { ok: false, error: CHANGED };
  if (missingOrigins.length) return { ok: false, error: NO_PERMISSION };
  if (!confirmed) return { ok: false, error: "请先确认语音识别服务，再重新录音。" };
  const tencentFlashExhaustedMonth = provider.type === "tencent-asr" ? await getTencentFlashExhaustedMonthSnapshot() : "";
  return { ok: true, provider, tencentFlashExhaustedMonth };
}

export const handleDictationSource: BackgroundMessageHandler<"dictation-source"> = (message, _sender, reply) =>
  withOkResponse<DictationSourceResponse>(prepare(message.confirmKey), reply, dictationFailure);

export const handleDictationRuntime: BackgroundMessageHandler<"dictation-runtime"> = (message, _sender, reply) =>
  withOkResponse<DictationRuntimeResponse>(runtime(message.key), reply, dictationFailure);
