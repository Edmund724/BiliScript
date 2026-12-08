import {
  resolveActiveAsrRuntimeState,
  type ActiveAsrRuntimeState,
  type ResolveActiveAsrRuntimeDeps
} from "../asr/asr-setup.js";
import {
  SILICONFLOW_MANUAL_CONFIRM_MESSAGE,
  SILICONFLOW_MANUAL_CONFIRM_TITLE,
  shouldRequireSiliconFlowManualConfirm
} from "../asr/siliconflow-billing-guard.js";
import type { Settings } from "../core/defaults.js";
import { getSettings } from "../core/runtime.js";
import { state } from "../core/state.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { confirmDialog, type ConfirmDialogOptions } from "../ui/confirm-dialog.js";

export interface ConfirmSiliconFlowManualTranscribeDeps {
  resolveRuntime?: (deps?: ResolveActiveAsrRuntimeDeps) => Promise<ActiveAsrRuntimeState>;
  readSettings?: () => Promise<Partial<Settings>>;
  confirm?: (options: ConfirmDialogOptions) => Promise<boolean>;
  persistPaidConfirmed?: () => Promise<void>;
  now?: () => number;
}

async function defaultPersistPaidConfirmed(): Promise<void> {
  const resp = await sendRuntimeMessage({
    type: "save-settings",
    settings: { asrSiliconFlowPaidConfirmed: true }
  });
  if (!resp?.ok) {
    const err =
      resp && typeof resp === "object" && "error" in resp && typeof resp.error === "string" && resp.error
        ? resp.error
        : "保存按量计费确认状态失败";
    throw new Error(err);
  }
  state.patchSettings({ asrSiliconFlowPaidConfirmed: true });
}

export async function persistSiliconFlowPreBillingDismissed(): Promise<void> {
  state.patchSettings({ asrSiliconFlowPreBillingDismissed: true });
  const resp = await sendRuntimeMessage({
    type: "save-settings",
    settings: { asrSiliconFlowPreBillingDismissed: true }
  });
  if (!resp?.ok) {
    const err =
      resp && typeof resp === "object" && "error" in resp && typeof resp.error === "string" && resp.error
        ? resp.error
        : "保存提醒关闭状态失败";
    throw new Error(err);
  }
}

export async function confirmSiliconFlowManualTranscribeIfNeeded(
  deps: ConfirmSiliconFlowManualTranscribeDeps = {}
): Promise<boolean> {
  const readSettings = deps.readSettings ?? (() => getSettings().catch(() => state.settings));
  const resolveRuntime = deps.resolveRuntime ?? resolveActiveAsrRuntimeState;
  const confirm = deps.confirm ?? confirmDialog;
  const persistPaidConfirmed = deps.persistPaidConfirmed ?? defaultPersistPaidConfirmed;
  const now = deps.now ?? Date.now;

  const settings = await readSettings();
  const runtime = await resolveRuntime({
    getSettings: async () => settings
  });
  if (!shouldRequireSiliconFlowManualConfirm(runtime.activeProvider, settings, now())) {
    return true;
  }
  const confirmed = await confirm({
    title: SILICONFLOW_MANUAL_CONFIRM_TITLE,
    message: SILICONFLOW_MANUAL_CONFIRM_MESSAGE,
    confirmText: "确认继续转写",
    cancelText: "取消",
    danger: true
  });
  if (!confirmed) {
    return false;
  }
  await persistPaidConfirmed();
  return true;
}
