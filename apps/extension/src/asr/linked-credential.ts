import {
  resolveAiCredentialEndpointBaseUrl,
  resolveAiCredentialKey,
  resolveAiCredentialReference,
  resolveAiCredentialTargetForConsumer,
  type AiCredentialRecordLike,
  type AiCredentialReferenceTarget,
  type AiCredentialStatus
} from "@biliscript/core/settings/ai-credential-reference";
import { isDeepSeekAsrProvider } from "@biliscript/core/asr/asr-provider-normalize";

export interface LinkedAsrProviderLike {
  id?: string;
  presetId?: string;
  type?: string;
  baseUrl?: string;
  hasSavedKey?: boolean;
}

export interface LinkedAsrAiStore {
  providers: readonly AiCredentialRecordLike[];
  keys: Readonly<Record<string, string>>;
}

export interface LinkedAsrCredentialResolution {
  target: AiCredentialReferenceTarget;
  status: AiCredentialStatus;
  record: AiCredentialRecordLike | null;
  key: string;
  baseUrl: string;
}

export function resolveAsrCredentialTarget(
  provider: LinkedAsrProviderLike | null | undefined
): AiCredentialReferenceTarget | null {
  if (!provider) return null;
  const presetId = typeof provider.presetId === "string" ? provider.presetId.trim() : "";
  const byPreset = resolveAiCredentialTargetForConsumer("asr", presetId);
  if (byPreset) return byPreset;
  return isDeepSeekAsrProvider(provider) ? "deepseek-asr" : null;
}

export function resolveLinkedAsrCredential(
  target: AiCredentialReferenceTarget,
  aiProviders: readonly AiCredentialRecordLike[] | null | undefined,
  aiKeys: Readonly<Record<string, string>> | null | undefined
): LinkedAsrCredentialResolution {
  const resolution = resolveAiCredentialReference(target, aiProviders);
  const keyResult = resolveAiCredentialKey(target, aiProviders, aiKeys ?? undefined);
  return {
    target,
    status: keyResult.status,
    record: resolution.record,
    key: keyResult.key,
    baseUrl: resolveAiCredentialEndpointBaseUrl(target, resolution.record)
  };
}

export function applyLinkedAsrCredential<T extends LinkedAsrProviderLike>(
  provider: T,
  aiStore: LinkedAsrAiStore | null | undefined
): T {
  const target = resolveAsrCredentialTarget(provider);
  if (!target) return provider;
  const credential = resolveLinkedAsrCredential(target, aiStore?.providers, aiStore?.keys);
  return {
    ...provider,
    baseUrl: credential.baseUrl || String(provider.baseUrl || ""),
    hasSavedKey:
      target === "deepseek-asr" ? credential.status === "ok" : Boolean(credential.key)
  };
}
