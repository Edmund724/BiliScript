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
import { isAsrNotConfiguredError } from "../core/asr-failure-notice.js";
import type { Settings } from "../core/defaults.js";
import { isReaderTranscribing } from "../core/reader-transcribing.js";
import { getSettings } from "../core/runtime.js";
import { state } from "../core/state.js";
import { getErrorMessage, isStaleRunError } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { ensureSummarizeChain } from "../subtitle/lazy.js";
import { confirmDialog, type ConfirmDialogOptions } from "../ui/confirm-dialog.js";
import { beginReaderAsrSetupFlow } from "./setup-resume.js";

export type RequestReaderManualAsrOutcome =
  | "started"
  | "blocked"
  | "cancelled"
  | "needs-setup"
  | "error";

export interface LoadReaderAsrSubtitleOptions {
  runId?: number;
  sourceLabel?: string;
  allowTranscribe?: boolean;
  force?: boolean;
}

export interface RequestReaderManualAsrDeps {
  resolveRuntime?: (deps?: ResolveActiveAsrRuntimeDeps) => Promise<ActiveAsrRuntimeState>;
  readSettings?: () => Promise<Partial<Settings>>;
  confirm?: (options: ConfirmDialogOptions) => Promise<boolean>;
  persistPaidConfirmed?: () => Promise<void>;
  now?: () => number;
  loadAsrSubtitle?: (options: LoadReaderAsrSubtitleOptions) => Promise<void>;
}

export interface RequestReaderManualAsrOptions {
  runId?: number;
  sourceLabel?: string;
  isStillActive?: () => boolean;
  onNotConfigured?: () => void;
  onError?: (message: string, error: unknown) => void;
  deps?: RequestReaderManualAsrDeps;
}

let manualAsrInFlight = false;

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

async function confirmSiliconFlowManualTranscribeIfNeeded(
  deps: RequestReaderManualAsrDeps = {}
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

export async function requestReaderManualAsr(
  options: RequestReaderManualAsrOptions = {}
): Promise<RequestReaderManualAsrOutcome> {
  if (manualAsrInFlight || isReaderTranscribing()) {
    return "blocked";
  }
  if (options.isStillActive && !options.isStillActive()) {
    return "cancelled";
  }

  manualAsrInFlight = true;
  const expectedRunId = options.runId ?? state.clip.fetchRunId;

  try {
    const allowed = await confirmSiliconFlowManualTranscribeIfNeeded(options.deps);
    if (!allowed || (options.isStillActive && !options.isStillActive())) {
      return "cancelled";
    }
    if (isReaderTranscribing()) {
      return "blocked";
    }
    const loadAsrSubtitle =
      options.deps?.loadAsrSubtitle ?? (await ensureSummarizeChain()).loadAsrSubtitle;
    if (options.isStillActive && !options.isStillActive()) {
      return "cancelled";
    }
    if (isReaderTranscribing()) {
      return "blocked";
    }
    await loadAsrSubtitle({
      runId: expectedRunId,
      ...(options.sourceLabel !== undefined ? { sourceLabel: options.sourceLabel } : {}),
      allowTranscribe: true
    });
    return "started";
  } catch (error) {
    if (options.isStillActive && !options.isStillActive()) {
      return "cancelled";
    }
    if (isStaleRunError(error)) {
      return "cancelled";
    }
    if (isAsrNotConfiguredError(error)) {
      if (options.onNotConfigured) {
        options.onNotConfigured();
      } else {
        void beginReaderAsrSetupFlow();
      }
      return "needs-setup";
    }
    const message = getErrorMessage(error);
    if (message) {
      options.onError?.(message, error);
    }
    logWarn("[BILISCRIPT] reader manual asr trigger failed", error);
    return "error";
  } finally {
    manualAsrInFlight = false;
  }
}
