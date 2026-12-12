import { resolveAsrPermissionOrigins } from "../asr/asr-origins.js";
import {
  isBuiltinOfflineAsrProvider,
  isDeepSeekAsrProvider
} from "@biliscript/core/asr/asr-provider-normalize";
import { encodeTencentCredentialsDraft } from "@biliscript/core/asr/tencent-credentials";
import {
  AI_CREDENTIAL_REFERENCE_SPECS,
  usesAiCredentialReference
} from "@biliscript/core/settings/ai-credential-reference";
import {
  BUILTIN_OFFLINE_ASR_MODEL_ID,
  DEEPSEEK_ASR_BASE_URL,
  TENCENT_ASR_AUTO_ENGINE,
  TENCENT_ASR_FREE_ENGINES,
  TENCENT_ASR_PRESET_ID,
  type TencentAsrEngineSetting
} from "@biliscript/core/settings/presets";
import { resolveMossLivePermissionOrigins } from "../live/live-protocol-constants.js";

export type ProviderEditorKind = "ai" | "asr" | "search" | "live";

export type ProviderCredentialMode = "api-key" | "tencent-secret-pair" | "ai-reference" | "none";

export type ProviderModelMode = "editable" | "hidden" | "readonly-offline" | "tencent-engine";

export type ProviderLiveFeatures = "none" | "moss-voice" | "gemini-native-search";

export interface ProviderPresetDescriptor {
  readonly id?: string;
  readonly presetId?: string;
  readonly type?: string;
  readonly model?: string;
  readonly credentialMode?: string;
}

export interface ProviderPresetPolicy {
  readonly kind: ProviderEditorKind;
  readonly credentialMode: ProviderCredentialMode;
  readonly fixedBaseUrl: string | null;
  readonly modelMode: ProviderModelMode;
  readonly liveFeatures: ProviderLiveFeatures;
  readonly isBuiltinOffline: boolean;
  readonly showPresetNote: boolean;
  readonly normalizeModel: (model: string | null | undefined, options?: { trim?: boolean }) => string;
}

export interface ProviderCredentialDraftInput {
  readonly apiKey?: string;
  readonly secretId?: string;
  readonly secretKey?: string;
  readonly appId?: string;
}

export interface ProviderPermissionOriginTarget {
  readonly baseUrl: string;
  readonly model?: string;
  readonly presetId?: string;
  readonly type?: string;
  readonly includeTencentFlash?: boolean;
}

function isTencentAsrDescriptor(preset: ProviderPresetDescriptor | null | undefined): boolean {
  if (!preset) return false;
  return (
    preset.type === "tencent-asr" ||
    preset.id === TENCENT_ASR_PRESET_ID ||
    preset.presetId === TENCENT_ASR_PRESET_ID ||
    preset.credentialMode === "tencent-secret-pair"
  );
}

function isMossLiveDescriptor(preset: ProviderPresetDescriptor | null | undefined): boolean {
  return preset?.type === "moss-live" || preset?.id === "moss-live" || preset?.presetId === "moss-live";
}

function isGeminiLiveDescriptor(preset: ProviderPresetDescriptor | null | undefined): boolean {
  if (!preset) return false;
  const spec = AI_CREDENTIAL_REFERENCE_SPECS["gemini-live"];
  return (
    preset.type === "gemini-live" ||
    preset.presetId === spec.consumerPresetId ||
    preset.id === spec.consumerPresetId
  );
}

export function normalizeTencentFreeEngine(model: string | null | undefined): TencentAsrEngineSetting {
  const trimmed = String(model || "").trim();
  if (trimmed === TENCENT_ASR_AUTO_ENGINE) {
    return TENCENT_ASR_AUTO_ENGINE;
  }
  const matched = TENCENT_ASR_FREE_ENGINES.find((engine) => engine === trimmed);
  return matched ?? TENCENT_ASR_AUTO_ENGINE;
}

export function resolveProviderPresetPolicy(
  kind: ProviderEditorKind,
  preset: ProviderPresetDescriptor | null | undefined
): ProviderPresetPolicy {
  const presetId = preset?.id ?? preset?.presetId;
  const isBuiltinOffline =
    !(typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") &&
    kind === "asr" &&
    isBuiltinOfflineAsrProvider(preset);
  const isDeepSeekAsr = kind === "asr" && isDeepSeekAsrProvider(preset);
  const isTencentAsr = kind === "asr" && isTencentAsrDescriptor(preset);
  const isLinkedAiCredential = usesAiCredentialReference(kind, presetId) || isDeepSeekAsr;

  const credentialMode: ProviderCredentialMode = isBuiltinOffline
    ? "none"
    : isLinkedAiCredential
      ? "ai-reference"
      : isTencentAsr
        ? "tencent-secret-pair"
        : "api-key";

  const fixedBaseUrl: string | null = isBuiltinOffline
    ? ""
    : isDeepSeekAsr
      ? DEEPSEEK_ASR_BASE_URL
      : null;

  const modelMode: ProviderModelMode = isBuiltinOffline
    ? "readonly-offline"
    : isDeepSeekAsr
      ? "hidden"
      : isTencentAsr
        ? "tencent-engine"
        : "editable";

  const liveFeatures: ProviderLiveFeatures =
    kind !== "live"
      ? "none"
      : isGeminiLiveDescriptor(preset)
        ? "gemini-native-search"
        : isMossLiveDescriptor(preset)
          ? "moss-voice"
          : "none";

  const defaultOfflineModel = preset?.model || BUILTIN_OFFLINE_ASR_MODEL_ID;
  const normalizeModel = (model: string | null | undefined, options?: { trim?: boolean }): string => {
    if (modelMode === "hidden") return "";
    if (modelMode === "tencent-engine") return normalizeTencentFreeEngine(model);
    if (modelMode === "readonly-offline") return String(model || "").trim() || defaultOfflineModel;
    const raw = String(model ?? "");
    return options?.trim ? raw.trim() : raw;
  };

  return {
    kind,
    credentialMode,
    fixedBaseUrl,
    modelMode,
    liveFeatures,
    isBuiltinOffline,
    showPresetNote: isDeepSeekAsr || isBuiltinOffline,
    normalizeModel
  };
}

export function packProviderCredentialDraft(
  policy: Pick<ProviderPresetPolicy, "credentialMode">,
  draft: ProviderCredentialDraftInput,
  baselineAppId = ""
): string {
  if (policy.credentialMode === "ai-reference" || policy.credentialMode === "none") {
    return "";
  }
  if (policy.credentialMode === "tencent-secret-pair") {
    const secretId = String(draft.secretId || "").trim();
    const secretKey = String(draft.secretKey || "").trim();
    const appId = String(draft.appId || "").trim();
    const baseline = String(baselineAppId || "").trim();
    const appIdChanged = appId !== baseline;
    if (!secretId && !secretKey && !appIdChanged) {
      return "";
    }
    return encodeTencentCredentialsDraft({
      secretId,
      secretKey,
      ...(appId || appIdChanged ? { appId } : {})
    });
  }
  return String(draft.apiKey || "").trim();
}

export function resolveProviderPermissionOrigins(
  kind: ProviderEditorKind,
  target: ProviderPermissionOriginTarget
): string[] {
  switch (kind) {
    case "asr":
      return resolveAsrPermissionOrigins({
        baseUrl: target.baseUrl,
        ...(target.presetId !== undefined ? { presetId: target.presetId } : {}),
        ...(target.type !== undefined ? { type: target.type } : {}),
        ...(target.includeTencentFlash !== undefined
          ? { includeTencentFlash: target.includeTencentFlash }
          : {})
      });
    case "live":
      return resolveMossLivePermissionOrigins(target.baseUrl, target.model, target.type);
    case "ai":
    case "search":
      return [target.baseUrl];
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}
