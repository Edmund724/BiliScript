import {
  SILICONFLOW_MANUAL_CONFIRM_MESSAGE,
  SILICONFLOW_MANUAL_CONFIRM_TITLE,
  shouldRequireSiliconFlowManualConfirm
} from "@biliscript/core/asr/siliconflow-billing-guard";
import {
  canTriggerOnDemandAsrReason,
  createAsrNotConfiguredError,
  formatAsrFailureNoticeMessage,
  isAsrNotConfiguredError
} from "@biliscript/core/settings/asr-failure-notice";
import type { AsrAutoFallbackMode, Settings } from "@biliscript/core/settings/defaults";
import {
  normalizeAsrAutoFallback,
  shouldAutoTranscribeOnDemand
} from "@biliscript/core/settings/validators";
import {
  ensureRunActive,
  getErrorMessage,
  isStaleRunError,
  makeStaleRunError
} from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { ASR_SUBTITLE_TRACK_ID } from "@biliscript/core/subtitle/selection";
import { isReaderTranscribing } from "@biliscript/reader/state/transcribing";
import {
  clipState,
  state,
  triggerSubtitleSessionBoundary,
  type NoSubtitleReason
} from "@biliscript/reader/state/page-state";
import { getSiteCapabilities, type SiteId } from "@biliscript/reader/shared/site";
import { confirmDialog, type ConfirmDialogOptions } from "@biliscript/reader/ui/confirm-dialog";
import { getSettings } from "../core/runtime.js";
import { setStatus } from "../core/ui-status.js";
import { beginReaderAsrSetupFlow } from "../reader/setup-resume.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { beforeSpeech, cancelOcr } from "../ocr/task.js";
import {
  getSidePanelBridgeRuntime,
  type SidePanelBridgeRuntime
} from "../shared/side-panel-runtime-hooks.js";
import {
  resolveActiveAsrRuntimeState,
  type ActiveAsrRuntimeState,
  type AsrProviderListEntry,
  type ResolveActiveAsrRuntimeDeps
} from "./asr-setup.js";
import type { AsrFallbackOutcome, AsrTrackFailureInfo } from "./fallback.js";

export type SiliconFlowManualConfirmOutcome = "allowed" | "cancelled" | "stale";

export interface ConfirmSiliconFlowManualTranscribeDeps {
  readSettings?: () => Promise<Partial<Settings>>;
  resolveRuntime?: (deps?: ResolveActiveAsrRuntimeDeps) => Promise<ActiveAsrRuntimeState>;
  confirm?: (options: ConfirmDialogOptions) => Promise<boolean>;
  persistPaidConfirmed?: () => Promise<void>;
  saveSettings?: (patch: { asrSiliconFlowPaidConfirmed: true }) => Promise<unknown> | void;
  now?: () => number;
}

export interface ConfirmSiliconFlowManualTranscribeOptions {
  activeProvider?: AsrProviderListEntry | null;
  settings?: Partial<Settings>;
  allowHostPortal?: boolean;
  isStillActive?: () => boolean;
  deps?: ConfirmSiliconFlowManualTranscribeDeps;
}

export interface LoadAsrSubtitleOptions {
  runId?: number;
  resumeId?: string;
  retryId?: string;
  sourceLabel?: string;
  allowTranscribe?: boolean;
  force?: boolean;
  signal?: AbortSignal;
}

export type LoadReaderAsrSubtitleOptions = LoadAsrSubtitleOptions;

export interface RunOnDemandAsrOptions {
  runId?: number;
  signal?: AbortSignal;
}

export type EnsureOnDemandAsrResult =
  | { ok: true; status: "already-ready" | "transcribed" }
  | {
      ok: false;
      status: "manual-only" | "ineligible" | "skipped" | "empty" | "error" | "stale";
      reason: NoSubtitleReason;
    };

export interface EnsureOnDemandAsrDeps {
  readSettings?: () => Promise<Partial<Settings>>;
  runOnDemandAsr?: (options: RunOnDemandAsrOptions) => Promise<AsrFallbackOutcome>;
  isTranscribing?: () => boolean;
}

export interface EnsureOnDemandAsrOptions {
  runId?: number;
  isStillActive?: () => boolean;
  signal?: AbortSignal;
  deps?: EnsureOnDemandAsrDeps;
}

export type RunWithOnDemandAsrResult<T> =
  | { ok: true; value: T; asr: Extract<EnsureOnDemandAsrResult, { ok: true }> }
  | { ok: false; asr: Extract<EnsureOnDemandAsrResult, { ok: false }> };

export type RequestReaderManualAsrOutcome =
  | "started"
  | "blocked"
  | "cancelled"
  | "needs-setup"
  | "error";

export interface RequestReaderManualAsrDeps extends ConfirmSiliconFlowManualTranscribeDeps {
  loadAsrSubtitle?: (options: LoadAsrSubtitleOptions) => Promise<void>;
}

export interface RequestReaderManualAsrOptions {
  runId?: number;
  resumeId?: string;
  retryId?: string;
  sourceLabel?: string;
  isStillActive?: () => boolean;
  onNotConfigured?: () => void;
  onError?: (message: string, error: unknown) => void;
  deps?: RequestReaderManualAsrDeps;
}

type BridgedSubtitlesSnapshot = Awaited<ReturnType<SidePanelBridgeRuntime["fetchSubtitles"]>>;

interface AsrExecutionAdapter {
  loadManualTrack(args: {
    runId: number;
    resumeId?: string;
    retryId?: string;
    sourceLabel: string;
    allowTranscribe: boolean;
    force: boolean;
    signal?: AbortSignal;
  }): Promise<void>;
  runOnDemand(args: {
    runId: number;
    signal?: AbortSignal;
    policyVerified: boolean;
  }): Promise<AsrFallbackOutcome>;
}

let manualAsrInFlight = false;
let bridgedAsrRequestSeq = 0;

function nextBridgedAsrRequestId(): string {
  bridgedAsrRequestSeq += 1;
  return `sp-asr-${Date.now()}-${bridgedAsrRequestSeq}`;
}

function hasReadySubtitles(): boolean {
  return Array.isArray(state.clip.subtitleBody) && state.clip.subtitleBody.length > 0;
}

function supportsSiteAsr(site: SiteId): boolean {
  return getSiteCapabilities(site).supportsAsr;
}

function isAsrOnDemandSkipReason(reason: NoSubtitleReason | undefined): boolean {
  return (
    reason === "asr-offline-model-required" ||
    reason === "asr-siliconflow-paid-blocked" ||
    reason === "asr-disabled" ||
    reason === "no-asr-config"
  );
}

function mapBridgedOnDemandOutcome(bridged: BridgedSubtitlesSnapshot): AsrFallbackOutcome {
  if (bridged && bridged.subtitleBody.length > 0) {
    return "done";
  }
  if (isAsrOnDemandSkipReason(bridged?.noSubtitleReason)) {
    return "skip";
  }
  if (bridged?.noSubtitleReason === "asr-empty") {
    return "empty";
  }
  return "error";
}

function mapOnDemandOutcomeToResult(
  outcome: AsrFallbackOutcome,
  hasSubtitles: boolean,
  reason: NoSubtitleReason
): EnsureOnDemandAsrResult {
  if (outcome === "done" && hasSubtitles) {
    return { ok: true, status: "transcribed" };
  }
  if (outcome === "skip") {
    return { ok: false, status: "skipped", reason };
  }
  if (outcome === "empty") {
    return { ok: false, status: "empty", reason };
  }
  return { ok: false, status: "error", reason };
}

function createManualAsrFailureError({
  reason,
  detail,
  outcome
}: {
  reason: NoSubtitleReason;
  detail: string;
  outcome: "empty" | "error";
}): Error {
  if (reason && reason !== "asr-empty") {
    return new Error(formatAsrFailureNoticeMessage(reason, detail));
  }
  if (outcome === "empty") {
    return new Error("语音转写未识别到有效字幕内容。");
  }
  return new Error("语音转写字幕加载失败。");
}

function runBridgedAsrFetch(
  sidePanelBridge: SidePanelBridgeRuntime,
  options: { manualAsr?: true; onDemandAsr?: true; retryAsrId?: string; resumeAsrId?: string },
  signal?: AbortSignal
): Promise<BridgedSubtitlesSnapshot> {
  if (signal?.aborted) {
    return Promise.resolve(null);
  }
  const requestId = nextBridgedAsrRequestId();
  return new Promise<BridgedSubtitlesSnapshot>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      void sidePanelBridge.cancelAsr(requestId).catch(() => {});
      resolve(null);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    sidePanelBridge
      .fetchSubtitles({
        ...options,
        requestId,
        ...(signal ? { signal } : {})
      })
      .then(
        (result) => {
          signal?.removeEventListener("abort", onAbort);
          if (settled) {
            return;
          }
          settled = true;
          resolve(result);
        },
        (error) => {
          signal?.removeEventListener("abort", onAbort);
          if (settled) {
            return;
          }
          settled = true;
          if (signal?.aborted) {
            resolve(null);
            return;
          }
          reject(error);
        }
      );
  });
}

function createYoutubeSidePanelAsrAdapter(
  sidePanelBridge: SidePanelBridgeRuntime
): AsrExecutionAdapter {
  return {
    async loadManualTrack({ runId, signal }) {
      if (signal?.aborted) {
        throw makeStaleRunError();
      }
      const bridged = await runBridgedAsrFetch(sidePanelBridge, { manualAsr: true }, signal);
      ensureRunActive(runId, state.clip.fetchRunId);
      if (signal?.aborted) {
        throw makeStaleRunError();
      }
      if (bridged && bridged.subtitleBody.length > 0) {
        return;
      }
      if (bridged?.noSubtitleReason === "asr-offline-model-required") {
        return;
      }
      throw createManualAsrFailureError({
        reason: bridged?.noSubtitleReason ?? null,
        detail: bridged?.noSubtitleDetail || "",
        outcome: "empty"
      });
    },
    async runOnDemand({ runId, signal, policyVerified }) {
      if (!policyVerified) {
        const settings = state.settings || (await getSettings());
        ensureRunActive(runId, state.clip.fetchRunId);
        if (signal?.aborted || !shouldAutoTranscribeOnDemand(settings.asrAutoFallback)) {
          return "skip";
        }
      }
      const bridged = await runBridgedAsrFetch(sidePanelBridge, { onDemandAsr: true }, signal);
      ensureRunActive(runId, state.clip.fetchRunId);
      if (signal?.aborted) {
        return "skip";
      }
      return mapBridgedOnDemandOutcome(bridged);
    }
  };
}

const localAsrExecutionAdapter: AsrExecutionAdapter = {
  async loadManualTrack({ runId, retryId, resumeId, sourceLabel, allowTranscribe, force, signal }) {
    cancelOcr();
    if (signal?.aborted) {
      throw makeStaleRunError();
    }
    ensureRunActive(runId, state.clip.fetchRunId);
    const prevId = String(state.clip.selectedSubtitleId || "");
    const isDifferentTrack =
      state.clip.subtitleFetchState === "ready" &&
      Boolean(state.clip.bvid && state.clip.cid) &&
      prevId !== ASR_SUBTITLE_TRACK_ID;
    if (isDifferentTrack) {
      await triggerSubtitleSessionBoundary("source-track-switch");
      ensureRunActive(runId, state.clip.fetchRunId);
      if (signal?.aborted) {
        throw makeStaleRunError();
      }
    }
    const [{ ensureCommitUi }, { loadActiveAsrFallback }] = await Promise.all([
      import("../subtitle/commit.js"),
      import("./active-fallback.js")
    ]);
    ensureCommitUi({ setStatus });
    const asrFallback = await loadActiveAsrFallback();
    const failureBox: { current: AsrTrackFailureInfo | null } = { current: null };
    const result = await asrFallback.loadAsrTrack({
      runId,
      ...(resumeId ? { resumeId } : {}),
      ...(retryId !== undefined ? { retryId } : {}),
      sourceLabel,
      allowTranscribe,
      force,
      ...(signal ? { signal } : {}),
      onFailure: (failure) => {
        failureBox.current = failure;
      }
    });
    ensureRunActive(runId, state.clip.fetchRunId);
    if (result === "done") {
      return;
    }
    if (result === "skip") {
      if (state.clip.noSubtitleReason === "asr-offline-model-required") {
        return;
      }
      throw createAsrNotConfiguredError(
        "未配置语音转写服务且无本地缓存，无法切换到语音转写字幕。"
      );
    }
    const failure = failureBox.current;
    throw createManualAsrFailureError({
      reason: failure?.reason ?? null,
      detail: failure?.detail ?? "",
      outcome: result
    });
  },
  async runOnDemand({ runId, signal }) {
    const { loadActiveAsrFallback } = await import("./active-fallback.js");
    const asrFallback = await loadActiveAsrFallback();
    ensureRunActive(runId, state.clip.fetchRunId);
    if (signal?.aborted) {
      return "skip";
    }
    if (asrFallback.hasActiveAsrTranscribe({ bvid: state.clip.bvid, cid: state.clip.cid })) {
      await asrFallback.awaitActiveAsrTranscribe({
        runId,
        bvid: state.clip.bvid,
        cid: state.clip.cid,
        ...(signal ? { signal } : {})
      });
      ensureRunActive(runId, state.clip.fetchRunId);
      return hasReadySubtitles() ? "done" : "empty";
    }
    const previousReason = state.clip.noSubtitleReason;
    const result = await asrFallback.maybeRunAsrFallback({
      runId,
      trigger: "on-demand",
      ...(signal ? { signal } : {})
    });
    ensureRunActive(runId, state.clip.fetchRunId);
    if (result === "done") {
      return "done";
    }
    if (result === "empty") {
      const { commitNoSubtitle, ensureCommitUi } = await import("../subtitle/commit.js");
      ensureCommitUi({ setStatus });
      clipState.setSubtitles([]);
      await commitNoSubtitle({ noSubtitleReason: clipState.noSubtitleReason, runId });
      return "empty";
    }
    if (result === "skip") {
      const nextReason = clipState.noSubtitleReason;
      if (
        nextReason !== previousReason &&
        nextReason !== "asr-siliconflow-paid-blocked" &&
        nextReason !== "asr-offline-model-required"
      ) {
        const { commitNoSubtitle, ensureCommitUi } = await import("../subtitle/commit.js");
        ensureCommitUi({ setStatus });
        clipState.setSubtitles([]);
        await commitNoSubtitle({ noSubtitleReason: nextReason, runId });
      }
    }
    return result;
  }
};

function selectAsrExecutionAdapter(allowYoutubeBridge: boolean): AsrExecutionAdapter {
  const sidePanelBridge = getSidePanelBridgeRuntime();
  if (allowYoutubeBridge && sidePanelBridge && state.clip.site === "youtube") {
    return createYoutubeSidePanelAsrAdapter(sidePanelBridge);
  }
  return localAsrExecutionAdapter;
}

export async function confirmSiliconFlowManualTranscribeIfNeeded(
  options: ConfirmSiliconFlowManualTranscribeOptions = {}
): Promise<SiliconFlowManualConfirmOutcome> {
  const deps = options.deps ?? {};
  const isStale = (): boolean => Boolean(options.isStillActive && !options.isStillActive());
  const readSettings = deps.readSettings ?? (() => getSettings().catch(() => state.settings));
  const settings = options.settings !== undefined ? options.settings : await readSettings();
  if (isStale()) {
    return "stale";
  }

  let activeProvider: AsrProviderListEntry | null;
  if (options.activeProvider !== undefined) {
    activeProvider = options.activeProvider;
  } else {
    const resolveRuntime = deps.resolveRuntime ?? resolveActiveAsrRuntimeState;
    const runtime = await resolveRuntime({
      getSettings: async () => settings
    });
    if (isStale()) {
      return "stale";
    }
    activeProvider = runtime.activeProvider;
  }

  const now = deps.now ?? Date.now;
  if (!shouldRequireSiliconFlowManualConfirm(activeProvider, settings, now())) {
    return "allowed";
  }

  const confirm = deps.confirm ?? confirmDialog;
  const confirmed = await confirm({
    title: SILICONFLOW_MANUAL_CONFIRM_TITLE,
    message: SILICONFLOW_MANUAL_CONFIRM_MESSAGE,
    confirmText: "确认继续转写",
    cancelText: "取消",
    danger: true,
    ...(options.allowHostPortal ? { allowHostPortal: true } : {})
  });
  if (isStale()) {
    return "stale";
  }
  if (!confirmed) {
    return "cancelled";
  }

  if (deps.persistPaidConfirmed) {
    await deps.persistPaidConfirmed();
    return isStale() ? "stale" : "allowed";
  }

  const saveResp = deps.saveSettings
    ? await deps.saveSettings({ asrSiliconFlowPaidConfirmed: true })
    : await sendRuntimeMessage({
        type: "save-settings",
        settings: { asrSiliconFlowPaidConfirmed: true }
      });
  if (isStale()) {
    return "stale";
  }
  const respObj = saveResp && typeof saveResp === "object" ? saveResp : null;
  const failed = deps.saveSettings
    ? Boolean(respObj && "ok" in respObj && respObj.ok === false)
    : !respObj || !("ok" in respObj) || !respObj.ok;
  if (failed) {
    const errMsg =
      respObj && "error" in respObj && typeof respObj.error === "string" && respObj.error
        ? respObj.error
        : "保存按量计费确认状态失败";
    throw new Error(errMsg);
  }
  state.patchSettings({ asrSiliconFlowPaidConfirmed: true });
  return "allowed";
}

export async function loadAsrSubtitle({
  runId = state.clip.fetchRunId,
  retryId,
  resumeId,
  sourceLabel = "",
  allowTranscribe = true,
  force = false,
  signal
}: LoadAsrSubtitleOptions = {}): Promise<void> {
  if (!supportsSiteAsr(state.clip.site)) {
    throw new Error("当前站点不支持语音转写字幕。");
  }
  if (resumeId !== undefined) {
    ensureRunActive(runId, state.clip.fetchRunId);
    if (!resumeId || retryId || state.clip.isPreview) throw new Error("请在原视频中继续转写。");
    const bridge = getSidePanelBridgeRuntime();
    if (bridge && state.clip.site === "youtube") {
      const result = await runBridgedAsrFetch(bridge, { resumeAsrId: resumeId }, signal);
      ensureRunActive(runId, state.clip.fetchRunId);
      if (!result) throw new Error("无法连接视频页，请重新打开字幕页。");
      if (result.retryAsrError) throw new Error(result.retryAsrError);
      return;
    }
  }
  if (retryId !== undefined) {
    ensureRunActive(runId, state.clip.fetchRunId);
    if (!retryId || retryId !== state.clip.asrPartial?.retryId) {
      throw new Error("原转写任务已过期，请重新打开字幕面板。");
    }
    const bridge = getSidePanelBridgeRuntime();
    if (bridge && !state.clip.asrPartial.local) {
      const result = await runBridgedAsrFetch(bridge, { retryAsrId: retryId }, signal);
      ensureRunActive(runId, state.clip.fetchRunId);
      if (!result) throw new Error("无法连接视频页，已保留原字幕。请稍后重试。");
      if (result.retryAsrError) throw new Error(result.retryAsrError);
      return;
    }
  }
  const adapter = retryId !== undefined ? localAsrExecutionAdapter : selectAsrExecutionAdapter(allowTranscribe);
  await adapter.loadManualTrack({
    runId,
    ...(resumeId ? { resumeId } : {}),
    ...(retryId !== undefined ? { retryId } : {}),
    sourceLabel,
    allowTranscribe,
    force,
    ...(signal ? { signal } : {})
  });
}

function executeOnDemandAsrInternal({
  runId,
  signal,
  policyVerified
}: {
  runId: number;
  signal?: AbortSignal;
  policyVerified: boolean;
}): Promise<AsrFallbackOutcome> {
  const adapter = selectAsrExecutionAdapter(true);
  return adapter.runOnDemand({
    runId,
    ...(signal ? { signal } : {}),
    policyVerified
  });
}

export async function runOnDemandAsr({
  runId = state.clip.fetchRunId,
  signal
}: RunOnDemandAsrOptions = {}): Promise<AsrFallbackOutcome> {
  if (!supportsSiteAsr(state.clip.site) || signal?.aborted) {
    return "skip";
  }
  ensureRunActive(runId, state.clip.fetchRunId);
  return executeOnDemandAsrInternal({
    runId,
    ...(signal ? { signal } : {}),
    policyVerified: false
  });
}

export async function ensureOnDemandAsrSubtitle(
  options: EnsureOnDemandAsrOptions = {}
): Promise<EnsureOnDemandAsrResult> {
  const isInactive = (): boolean =>
    Boolean(options.signal?.aborted) || Boolean(options.isStillActive && !options.isStillActive());
  if (isInactive()) {
    return { ok: false, status: "stale", reason: state.clip.noSubtitleReason };
  }
  if (hasReadySubtitles()) {
    return { ok: true, status: "already-ready" };
  }
  if (!supportsSiteAsr(state.clip.site)) {
    return { ok: false, status: "ineligible", reason: state.clip.noSubtitleReason };
  }

  const expectedRunId = options.runId ?? state.clip.fetchRunId;
  const checkTranscribing = options.deps?.isTranscribing ?? isReaderTranscribing;
  const transcribingAlready = checkTranscribing();

  if (!transcribingAlready) {
    if (
      state.clip.subtitleFetchState !== "empty" ||
      !canTriggerOnDemandAsrReason(state.clip.noSubtitleReason)
    ) {
      return { ok: false, status: "ineligible", reason: state.clip.noSubtitleReason };
    }
    const readSettings =
      options.deps?.readSettings ?? (() => getSettings().catch(() => state.settings));
    const settings = await readSettings();
    if (isInactive() || expectedRunId !== state.clip.fetchRunId) {
      return { ok: false, status: "stale", reason: state.clip.noSubtitleReason };
    }
    const mode: AsrAutoFallbackMode = normalizeAsrAutoFallback(settings.asrAutoFallback);
    if (state.settings.asrAutoFallback !== mode) {
      state.patchSettings({ asrAutoFallback: mode });
    }
    if (!shouldAutoTranscribeOnDemand(mode)) {
      const ocr = await beforeSpeech("on-demand");
      if (ocr === "done" && hasReadySubtitles() && !isInactive() && expectedRunId === state.clip.fetchRunId) {
        return { ok: true, status: "transcribed" };
      }
      return {
        ok: false,
        status: "manual-only",
        reason: state.clip.noSubtitleReason ?? "asr-disabled"
      };
    }
  }

  try {
    const outcome = options.deps?.runOnDemandAsr
      ? await options.deps.runOnDemandAsr({
          runId: expectedRunId,
          ...(options.signal ? { signal: options.signal } : {})
        })
      : await executeOnDemandAsrInternal({
          runId: expectedRunId,
          ...(options.signal ? { signal: options.signal } : {}),
          policyVerified: !transcribingAlready
        });
    if (isInactive() || expectedRunId !== state.clip.fetchRunId) {
      return { ok: false, status: "stale", reason: state.clip.noSubtitleReason };
    }
    return mapOnDemandOutcomeToResult(outcome, hasReadySubtitles(), state.clip.noSubtitleReason);
  } catch (error) {
    if (isStaleRunError(error) || isInactive()) {
      return { ok: false, status: "stale", reason: state.clip.noSubtitleReason };
    }
    return { ok: false, status: "error", reason: state.clip.noSubtitleReason };
  }
}

export async function runWithOnDemandAsr<T>(
  action: () => Promise<T> | T,
  options: EnsureOnDemandAsrOptions = {}
): Promise<RunWithOnDemandAsrResult<T>> {
  const asr = await ensureOnDemandAsrSubtitle(options);
  if (!asr.ok) {
    return { ok: false, asr };
  }
  if (options.isStillActive && !options.isStillActive()) {
    return {
      ok: false,
      asr: { ok: false, status: "stale", reason: state.clip.noSubtitleReason }
    };
  }
  return { ok: true, value: await action(), asr };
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
    const confirmOutcome = await confirmSiliconFlowManualTranscribeIfNeeded({
      ...(options.isStillActive ? { isStillActive: options.isStillActive } : {}),
      ...(options.deps ? { deps: options.deps } : {})
    });
    if (confirmOutcome !== "allowed" || (options.isStillActive && !options.isStillActive())) {
      return "cancelled";
    }
    if (isReaderTranscribing()) {
      return "blocked";
    }
    const runLoadAsr = options.deps?.loadAsrSubtitle ?? loadAsrSubtitle;
    await runLoadAsr({
      runId: expectedRunId,
      ...(options.resumeId !== undefined ? { resumeId: options.resumeId } : {}),
      ...(options.retryId !== undefined ? { retryId: options.retryId } : {}),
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
