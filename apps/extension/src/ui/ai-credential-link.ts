import {
  AI_CREDENTIAL_LINK_PROFILES,
  type AiCredentialLinkTarget,
  type AiCredentialPlan
} from "@biliscript/reader/ui/ai-credential-link";
import type {
  ProviderEditorDelete,
  ProviderEditorDraftStash,
  ProviderEditorSave
} from "./provider-editor.js";
import type { ProviderRowPreset } from "@biliscript/reader/ui/provider-row";

export * from "@biliscript/reader/ui/ai-credential-link";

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
