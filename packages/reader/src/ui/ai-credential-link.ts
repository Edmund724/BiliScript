import {
  AI_CREDENTIAL_REFERENCE_SPECS,
  getAiCredentialSourceLabel,
  getAiCredentialStatusText,
  isOfficialAiCredentialEndpoint,
  resolveAiCredentialReference,
  type AiCredentialReferenceTarget,
  type AiCredentialStatus
} from "@biliscript/core/settings/ai-credential-reference";
import {
  DEEPSEEK_ASR_BASE_URL,
  DEEPSEEK_ASR_PRESET_ID,
  PRESETS,
  effectivePresetBaseUrl
} from "@biliscript/core/settings/presets";
import { isDeepSeekAsrProvider, resolveActiveAsrProviderId } from "@biliscript/core/asr/asr-provider-normalize";
import type {
  EditorDraftView,
  LinkedCredentialAction,
  LinkedCredentialActionContext,
  ProviderEditorDelete,
  ProviderEditorDraftStash,
  ProviderEditorKind,
  ProviderEditorSave
} from "./provider-editor.js";
import type { ProviderRowItem, ProviderRowPreset } from "./provider-row.js";

export type AiCredentialLinkTarget = AiCredentialReferenceTarget;

interface AiCredentialLinkProfile {
  consumerLabel: string;
  aiPresetId: string;
  actionLabels: Readonly<Record<Exclude<AiCredentialStatus, "ok">, string>>;
  showSource: boolean;
}

const AI_CREDENTIAL_LINK_PROFILES: Readonly<
  Record<AiCredentialLinkTarget, AiCredentialLinkProfile>
> = {
  "gemini-live": {
    consumerLabel: "伴看平台",
    aiPresetId: "gemini",
    actionLabels: {
      "no-record": "配置官方 Gemini Key",
      "no-key": "填写 AI Key",
      unofficial: "新建独立官方记录"
    },
    showSource: false
  },
  "deepseek-asr": {
    consumerLabel: "语音转写平台",
    aiPresetId: "deepseek",
    actionLabels: {
      "no-record": "配置官方 DeepSeek Key",
      "no-key": "填写 AI Key",
      unofficial: "新建独立官方记录"
    },
    showSource: false
  }
};

export interface AiCredentialPlan {
  status: AiCredentialStatus;
  record: ProviderRowItem | null;
}

export function matchesAiCredentialTarget(
  target: AiCredentialLinkTarget,
  candidate: { id?: unknown; presetId?: unknown; type?: unknown } | null | undefined
): boolean {
  if (!candidate) return false;
  const spec = AI_CREDENTIAL_REFERENCE_SPECS[target];
  return (
    candidate.type === target ||
    candidate.presetId === spec.consumerPresetId ||
    candidate.id === spec.consumerPresetId
  );
}

export function isDeepSeekAsrPreset(
  candidate: { id?: unknown; presetId?: unknown; type?: unknown } | null | undefined
): boolean {
  return isDeepSeekAsrProvider(candidate);
}

export function isGeminiLivePreset(
  candidate: { id?: unknown; presetId?: unknown; type?: unknown } | null | undefined
): boolean {
  return matchesAiCredentialTarget("gemini-live", candidate);
}

export function credentialTargetsForConsumerKind(
  kind: ProviderEditorKind
): AiCredentialLinkTarget[] {
  return Object.values(AI_CREDENTIAL_REFERENCE_SPECS)
    .filter((spec) => spec.consumerKind === kind)
    .map((spec) => spec.target);
}

export function linkedCredentialTargetForDraft(
  kind: "live" | "search" | "asr",
  draft: Pick<EditorDraftView, "presetId">
): AiCredentialLinkTarget | null {
  const presetId = String(draft?.presetId || "").trim();
  if (!presetId) return null;
  for (const spec of Object.values(AI_CREDENTIAL_REFERENCE_SPECS)) {
    if (spec.consumerKind === kind && spec.consumerPresetId === presetId) {
      return spec.target;
    }
  }
  return null;
}

export function resolveAiCredentialPlan(
  target: AiCredentialLinkTarget,
  aiProviders: readonly ProviderRowItem[] | null | undefined
): AiCredentialPlan {
  return resolveAiCredentialReference(target, aiProviders);
}

function aiCredentialActionLabel(
  target: AiCredentialLinkTarget,
  status: AiCredentialStatus
): string | null {
  if (status === "ok") return null;
  return AI_CREDENTIAL_LINK_PROFILES[target].actionLabels[status];
}

export function linkedCredentialFor(
  target: AiCredentialLinkTarget,
  plan: AiCredentialPlan,
  onAction: (ctx: LinkedCredentialActionContext) => Promise<void> | void
): LinkedCredentialAction {
  const profile = AI_CREDENTIAL_LINK_PROFILES[target];
  const statusText = getAiCredentialStatusText(target, plan.status);
  const source = profile.showSource && plan.status === "ok" && plan.record
    ? getAiCredentialSourceLabel(target, plan.record)
    : "";
  const label = aiCredentialActionLabel(target, plan.status);
  return {
    statusText: source ? `${statusText} · ${source}` : statusText,
    ...(label ? { actionLabel: label, onAction } : {})
  };
}

export interface EnterAiCredentialDeps {
  target: AiCredentialLinkTarget;
  plan: AiCredentialPlan;
  mountHost?: HTMLElement | null;
  aiPresets: readonly ProviderRowPreset[];
  onSave: ProviderEditorSave;
  onDelete?: ProviderEditorDelete;
  stash?: ProviderEditorDraftStash | null;
  reopenConsumerEditor?: (stash: ProviderEditorDraftStash, hint: string | null) => void;
}

export async function enterAiCredentialEditor(
  deps: EnterAiCredentialDeps
): Promise<typeof import("./provider-editor.js")> {
  const profile = AI_CREDENTIAL_LINK_PROFILES[deps.target];
  const editorModule = await import("./provider-editor.js");
  const { openProviderEditor } = editorModule;
  const editingRecord = deps.plan.status === "no-key" || deps.plan.status === "ok"
    ? deps.plan.record
    : null;
  const stash = deps.stash && deps.reopenConsumerEditor ? deps.stash : null;
  let saved = false;
  openProviderEditor({
    kind: "ai",
    item: editingRecord,
    ...(editingRecord ? {} : { presetId: profile.aiPresetId }),
    presets: deps.aiPresets,
    ...(deps.mountHost ? { mountHost: deps.mountHost } : {}),
    onSave: deps.onSave,
    ...(deps.onDelete !== undefined ? { onDelete: deps.onDelete } : {}),
    initialFocusField: "apiKey",
    ...(stash
      ? {
          submitLabel: `保存并返回${profile.consumerLabel}`,
          cancelLabel: `返回${profile.consumerLabel}`
        }
      : {}),
    onAfterSave: stash
      ? () => {
          saved = true;
        }
      : null,
    onSessionEnd: stash
      ? () => {
          deps.reopenConsumerEditor?.(
            stash,
            saved ? `AI Key 已保存，请继续保存${profile.consumerLabel}记录` : null
          );
        }
      : null
  });
  return editorModule;
}

export const DEEPSEEK_ASR_PAID_HINT =
  "DeepSeek 语音转写按秒付费（$0.116/小时，时间轴按分段估算），与上方官方 Key 共用";

export const DEEPSEEK_ASR_ACTIVE_TEXT =
  "已配置并选用 DeepSeek 语音转写（按秒付费，$0.116/小时）";

export function isOfficialDeepSeekAiDraft(
  draft: Pick<EditorDraftView, "presetId" | "baseUrl" | "protocol">,
  presets: readonly ProviderRowPreset[] = PRESETS
): boolean {
  if (String(draft?.presetId || "").trim() !== "deepseek") return false;
  const preset = presets.find((item) => item.id === "deepseek") ?? PRESETS.find((item) => item.id === "deepseek") ?? null;
  const effectiveUrl = effectivePresetBaseUrl(draft, preset);
  return isOfficialAiCredentialEndpoint("deepseek-asr", effectiveUrl);
}

export function findDeepSeekAsrProvider<T extends { id?: string; presetId?: string; type?: string }>(
  providers: readonly T[] | null | undefined
): T | null {
  const list = Array.isArray(providers) ? providers : [];
  return list.find((item) => isDeepSeekAsrProvider(item)) ?? null;
}

export function isDeepSeekAsrActive(
  providers: readonly { id?: string; presetId?: string; type?: string }[] | null | undefined,
  activeAsrId: string | null | undefined
): boolean {
  const deepSeek = findDeepSeekAsrProvider(providers);
  if (!deepSeek?.id) return false;
  return resolveActiveAsrProviderId(providers, activeAsrId) === String(deepSeek.id).trim();
}

export function buildDeepSeekAsrQuickUpsert(existing?: ProviderRowItem | null): ProviderRowItem {
  return {
    id: String(existing?.id || "").trim(),
    presetId: DEEPSEEK_ASR_PRESET_ID,
    name: String(existing?.name || "DeepSeek").trim() || "DeepSeek",
    type: "deepseek-asr",
    baseUrl: DEEPSEEK_ASR_BASE_URL,
    model: "",
    supportsTimestamps: false,
    enabled: true,
    apiKey: "",
    hasSavedKey: false
  };
}
