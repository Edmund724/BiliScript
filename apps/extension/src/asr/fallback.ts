import { ensureRunActive, isStaleRunError, getErrorMessage, makeStaleRunError } from "@biliscript/core/shared/error-helpers";
import { logInfo, logWarn } from "@biliscript/core/shared/logging";
import { state, clipState, registerSubtitleSessionBoundaryHooks, triggerSubtitleSessionBoundary } from "@biliscript/reader/state/page-state";
import type { AsrRetryData, NoSubtitleReason, SubtitleBodyItem } from "@biliscript/reader/state/page-state";
import { buildAsrPreviewClipKey } from "@biliscript/reader/state/transcribing";
import { getAsrFailureNotice, reasonFromFailureKind, buildAsrNoSubtitleMessage } from "@biliscript/core/settings/asr-failure-notice";
import { isPlayurlRestrictedError } from "./playurl-restriction.js";
import { beforeSpeech } from "../ocr/task.js";
import { notifyReaderPresenter } from "../reader/event-bus.js";
import { prepareAsrTrack } from "@biliscript/core/asr/spacing";
import { buildChunkPlan } from "@biliscript/core/asr/chunker";
import {
  createAsrPreviewSessionController,
  createThrottledPreviewNotifier
} from "./preview-session.js";
import type { AsrPipelineOutcome, RunAsrPipelineArgs } from "./pipeline.js";
import { incompleteAsrNotice } from "./partial.js";
import type { beginAsrRecovery } from "./recovery.js";
import { normalizeAsrVideoMetadata, readAsrFailureSummary } from "./protocol.js";
import type { AsrAttemptOutcome, AsrTriggerMode, AsrVideoMetadata } from "./protocol.js";
import { prepareSiteAsrTarget, type YoutubeAudioTrackProber } from "./site-session.js";
import { shouldBlockSiliconFlowAutoFallback } from "@biliscript/core/asr/siliconflow-billing-guard";
import type { BiliContentKind, SiteId } from "@biliscript/reader/shared/site";
import {
  loadSubtitleFromCache,
  findCachedAsrSubtitleTrack,
  clearSubtitleCacheByKey,
  persistAsrSubtitleToCache
} from "../subtitle/cache.js";
import type { TrackIdentity } from "@biliscript/core/subtitle/source-key";
import {
  ASR_SUBTITLE_TRACK_ID,
  createAsrPseudoTrack,
  resolveAsrTrackLan,
  upsertAsrPseudoTrack
} from "@biliscript/core/subtitle/selection";
import { validateSubtitleByDuration } from "@biliscript/core/subtitle/duration-validation";
import { buildAsrSubtitleLabel } from "@biliscript/core/subtitle/labels";
import { BUILTIN_OFFLINE_ASR_MODEL_ID } from "@biliscript/core/settings/presets";
import type { AsrAutoFallbackMode } from "@biliscript/core/settings/defaults";
import {
  shouldAutoTranscribeOnDemand,
  shouldAutoTranscribeOnVideoOpen
} from "@biliscript/core/settings/validators";
import { sleep } from "@biliscript/core/shared/utils";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { trackDiagnostic } from "../shared/diagnostics.js";
import { publishPageTask, type PageTaskResult } from "../workbench/tasks-publisher.js";
import { isBuiltinOfflineAsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import {
  isOfflineModelStatusSnapshot,
  type OfflineModelStatusSnapshot
} from "./offline-model-protocol.js";

const ASR_RUN_RETRIES = 1;
const ASR_RETRY_DELAY_MS = 2000;
const ASR_RETRY_MAX_ELAPSED_MS = 60000;
const NON_RETRYABLE_FAILURE_KINDS = new Set(["asr-auth", "no-asr-config", "asr-quota"]);

function isAsrSkipError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "asr-skip";
}

function isActiveAsrProviderMissingRequiredKey(target: {
  runtime: {
    activeProvider: { hasSavedKey?: boolean; presetId?: string } | null;
    setupState: { providerStatus: string };
  };
}): boolean {
  const activeProvider = target.runtime.activeProvider;
  return Boolean(
    activeProvider &&
      activeProvider.hasSavedKey === false &&
      target.runtime.setupState.providerStatus === "missing-key"
  );
}

function readErrorFailureKind(error: unknown): unknown {
  return typeof error === "object" && error !== null && "kind" in error ? error.kind : undefined;
}

function noSubtitleReasonFromAsrSkipError(error: unknown): NoSubtitleReason {
  if (typeof error !== "object" || error === null || !("reason" in error)) {
    return null;
  }
  if (
    error.reason === "asr-disabled" ||
    error.reason === "no-asr-config" ||
    error.reason === "asr-siliconflow-paid-blocked" ||
    error.reason === "asr-offline-model-required"
  ) {
    return error.reason;
  }
  return null;
}

function classifyEmptyOutcome(outcome?: AsrAttemptOutcome | null): { reason: NoSubtitleReason; detail: string } {
  const failed = Number(outcome?.failedChunks) || 0;
  const failure = readAsrFailureSummary(outcome);
  const reason: NoSubtitleReason = failed > 0 ? reasonFromFailureKind(failure?.kind) : "asr-empty";
  const detail = getAsrFailureNotice(reason, {
    ...(failure?.status !== undefined ? { status: failure.status } : {}),
    ...(failure?.detail !== undefined ? { detail: failure.detail } : {})
  }).detail;
  return { reason, detail };
}

function setNoSubtitleReasonWithDetail(reason: NoSubtitleReason, detail: string): void {
  clipState.setNoSubtitleReason(reason);
  clipState.setNoSubtitleDetail(detail);
}

function recordEmptyAttempt(outcome: AsrPipelineOutcome, cacheKey: string, failure: AsrTrackFailureInfo): void {
  setNoSubtitleReasonWithDetail(failure.reason, failure.detail);
  clipState.setAsrPartial(outcome.retry ? incompleteAsrNotice(outcome, cacheKey) : null);
}

function seedAsrPseudoTrack(sourceLabel: string, trackLan?: string): void {
  clipState.setSubtitles(
    upsertAsrPseudoTrack(state.clip.subtitles || [], {
      ...createAsrPseudoTrack(sourceLabel, trackLan)
    })
  );
}

export interface AsrSettings {
  asrAutoFallback?: AsrAutoFallbackMode | boolean;
  activeAsrProviderId?: string;
  asrLanguage?: string;
  asrSiliconFlowPreBillingDismissed?: boolean;
  asrSiliconFlowPaidConfirmed?: boolean;
}

export interface AsrProviderMeta {
  id: string;
  presetId?: string;
  baseUrl?: string;
  name?: string;
  model?: string;
  type?: string;
}

export type SubtitleItem = SubtitleBodyItem;

export interface AcceptSubtitleArgs {
  body: SubtitleItem[];
  selectedSubtitleId: string;
  selectedSubtitleUrl: string;
  selectedSubtitleLang: string;
}

export interface CommitNoSubtitleArgs {
  noSubtitleReason: NoSubtitleReason;
}

export interface AsrSharedTranscribeResult {
  body: SubtitleItem[];
  outcome: AsrPipelineOutcome;
}

export interface CreateAsrFallbackDeps {
  beginAsrRecovery?: typeof beginAsrRecovery;
  getSettings: () => Promise<AsrSettings>;
  loadProviders: () => Promise<AsrProviderMeta[]>;
  setStatus: (message: string) => void;
  acceptSubtitle: (args: AcceptSubtitleArgs) => Promise<unknown>;
  commitNoSubtitle: (args: CommitNoSubtitleArgs) => Promise<unknown>;
  runAsrPipeline: (args: RunAsrPipelineArgs) => Promise<SubtitleItem[]>;
  broadcastSubtitleStatus: (status: string) => void;
  probeYoutubeAudioTrack?: YoutubeAudioTrackProber;
  queryOfflineModelStatus?: (modelId: string) => Promise<OfflineModelStatusSnapshot | null>;
  sleepFor?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface ActiveAsrTranscribe {
  promise: Promise<AsrSharedTranscribeResult>;
  sourceLabel: string;
  configuredLanguage?: string;
  videoKey: string;
  abortController: AbortController;
  activeWaiterCount: number;
  creatorAborted: boolean;
  emitTerminalStatus: (phase: "asr-done" | "asr-failed") => void;
  claimTerminalBroadcast: () => boolean;
}

export type AsrFallbackOutcome = "skip" | "done" | "empty" | "error";

export interface AsrTrackFailureInfo {
  reason: NoSubtitleReason;
  detail: string;
}

export interface LoadAsrTrackOptions {
  runId: number;
  resumeId?: string;
  retryId?: string;
  allowTranscribe?: boolean;
  force?: boolean;
  sourceLabel?: string;
  fallbackBody?: SubtitleItem[];
  onFailure?: (failure: AsrTrackFailureInfo) => void;
  signal?: AbortSignal;
}

export interface AsrFallback {
  maybeRunAsrFallback: (args: {
    runId: number;
    manual?: boolean;
    trigger?: AsrTriggerMode;
    signal?: AbortSignal;
  }) => Promise<AsrFallbackOutcome>;
  loadAsrTrack: (args: LoadAsrTrackOptions) => Promise<AsrFallbackOutcome>;
  awaitActiveAsrTranscribe: (args: {
    runId: number;
    bvid: string;
    cid: string;
    signal?: AbortSignal;
  }) => Promise<void>;
  hasActiveAsrTranscribe: (args: { bvid: string; cid: string }) => boolean;
  cancelActiveAsrTranscribe: (args: { bvid: string; cid: string }) => boolean;
}

export function createAsrFallback(deps: CreateAsrFallbackDeps): AsrFallback {
  const {
    getSettings,
    loadProviders,
    setStatus,
    acceptSubtitle,
    commitNoSubtitle,
    runAsrPipeline,
    broadcastSubtitleStatus,
    probeYoutubeAudioTrack,
    queryOfflineModelStatus,
    sleepFor = sleep,
    now = Date.now
  } = deps;

  const activeAsrTranscribes = new Map<string, ActiveAsrTranscribe>();

  function awaitSharedPromiseWithAbort(
    promise: Promise<AsrSharedTranscribeResult>,
    signal?: AbortSignal
  ): Promise<AsrSharedTranscribeResult> {
    if (!signal) {
      return promise;
    }
    if (signal.aborted) {
      return Promise.reject(makeStaleRunError());
    }
    return new Promise<AsrSharedTranscribeResult>((resolve, reject) => {
      let settled = false;
      const onAbort = (): void => {
        if (settled) {
          return;
        }
        settled = true;
        reject(makeStaleRunError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (result) => {
          signal.removeEventListener("abort", onAbort);
          if (settled) {
            return;
          }
          settled = true;
          resolve(result);
        },
        (error) => {
          signal.removeEventListener("abort", onAbort);
          if (settled) {
            return;
          }
          settled = true;
          reject(error);
        }
      );
    });
  }

  function releaseSharedTranscribeWaiter(
    cacheKey: string,
    entry: ActiveAsrTranscribe,
    abortIfLast: boolean
  ): void {
    entry.activeWaiterCount = Math.max(0, entry.activeWaiterCount - 1);
    if (abortIfLast && entry.activeWaiterCount === 0) {
      if (activeAsrTranscribes.get(cacheKey) === entry) {
        activeAsrTranscribes.delete(cacheKey);
      }
      entry.abortController.abort();
    }
  }

  async function runOrJoinAsrTranscribe({
    runId,
    bvid,
    cid,
    contentKind,
    aid,
    epId,
    expectedDurationSec,
    isPreviewHint,
    site,
    trigger,
    videoMeta,
    videoKey,
    cacheKey,
    retry,
    resumeId,
    identity,
    sourceLabel,
    configuredLanguage,
    provider,
    isStale,
    statusMessage,
    recordNoSubtitleReason,
    onFailure,
    signal
  }: {
    runId: number;
    bvid: string;
    cid: string;
    contentKind?: BiliContentKind;
    aid?: string;
    epId?: string;
    expectedDurationSec?: number;
    isPreviewHint?: boolean;
    site: SiteId;
    trigger: AsrTriggerMode;
    videoMeta?: AsrVideoMetadata;
    videoKey: string;
    cacheKey: string;
    retry?: AsrRetryData;
    resumeId?: string;
    identity: TrackIdentity;
    sourceLabel: string;
    configuredLanguage?: string;
    provider: AsrProviderMeta;
    isStale: () => boolean;
    statusMessage: string;
    recordNoSubtitleReason: boolean;
    onFailure?: (failure: AsrTrackFailureInfo) => void;
    signal?: AbortSignal;
  }): Promise<"done" | "empty"> {
    if (signal?.aborted) {
      throw makeStaleRunError();
    }
    setStatus(statusMessage);
    broadcastSubtitleStatus("asr-transcribing");

    const existing = activeAsrTranscribes.get(cacheKey);
    const active = existing && !existing.abortController.signal.aborted ? existing : undefined;
    if (active) {
      active.activeWaiterCount += 1;
      let waiterReleased = false;
      const releaseWaiter = (abortIfLast: boolean): void => {
        if (waiterReleased) {
          return;
        }
        waiterReleased = true;
        releaseSharedTranscribeWaiter(cacheKey, active, abortIfLast);
      };
      const onJoinAbort = (): void => {
        releaseWaiter(true);
      };
      signal?.addEventListener("abort", onJoinAbort, { once: true });
      let shared: AsrSharedTranscribeResult;
      try {
        shared = await awaitSharedPromiseWithAbort(active.promise, signal);
      } catch (error) {
        releaseWaiter(false);
        if (
          (signal?.aborted || isStaleRunError(error)) &&
          active.creatorAborted &&
          active.activeWaiterCount === 0
        ) {
          active.emitTerminalStatus("asr-done");
        }
        throw error;
      } finally {
        signal?.removeEventListener("abort", onJoinAbort);
        releaseWaiter(false);
      }
      if (signal?.aborted) {
        if (active.creatorAborted && active.activeWaiterCount === 0) {
          active.emitTerminalStatus("asr-done");
        }
        throw makeStaleRunError();
      }
      const sharedBody = shared.body;
      if (!Array.isArray(sharedBody) || sharedBody.length === 0) {
        if (isStale()) {
          if (active.creatorAborted) {
            active.emitTerminalStatus("asr-done");
          }
          throw makeStaleRunError();
        }
        const classified = classifyEmptyOutcome(shared.outcome);
        if (recordNoSubtitleReason) {
          recordEmptyAttempt(shared.outcome, cacheKey, classified);
        }
        if (classified.reason !== "asr-empty") {
          onFailure?.(classified);
        }
        if (active.creatorAborted) {
          active.emitTerminalStatus("asr-done");
        }
        return "empty";
      }
      try {
        const result = await finishAsrFallback({
          runId,
          body: sharedBody,
          outcome: shared.outcome,
          cacheKey,
          sourceLabel,
          ...(configuredLanguage !== undefined
            ? { configuredLanguage }
            : active.configuredLanguage !== undefined
              ? { configuredLanguage: active.configuredLanguage }
              : {})
        });
        active.claimTerminalBroadcast();
        return result;
      } catch (error) {
        if (isStaleRunError(error) && active.creatorAborted) {
          active.emitTerminalStatus("asr-done");
        }
        throw error;
      }
    }

    let emptyDiag = "";
    const clipKey = buildAsrPreviewClipKey({ site, bvid, cid });
    const diagnostic = trackDiagnostic("asr", "transcription");
    diagnostic.useProvider(provider);
    const initialPlan = provider.type ? buildChunkPlan(provider.type) : undefined;
    const transcribeAbortController = new AbortController();
    let recovery: Awaited<ReturnType<typeof beginAsrRecovery>> | undefined;
    let task: ReturnType<typeof publishPageTask>;
    let taskResult: PageTaskResult = "failed";
    let completed = false;
    const isRunCurrent = (): boolean =>
      !transcribeAbortController.signal.aborted && !isStale() && state.clip.fetchRunId === runId;

    const runAttempt = async (): Promise<AsrSharedTranscribeResult> => {
      emptyDiag = "";
      const chunks = new Set<number>();
      let total = 0;
      let outcome: AsrPipelineOutcome = { totalChunks: 0, failedChunks: 0, elapsedMs: 0 };
      const previewDetachController = new AbortController();
      const previewNotifier = createThrottledPreviewNotifier(() => {
        notifyReaderPresenter({ kind: "asr-preview-updated" });
      });
      const previewController = createAsrPreviewSessionController({
        runId,
        clipKey,
        ...(initialPlan !== undefined ? { plan: initialPlan } : {}),
        sourceLabel,
        ...(configuredLanguage !== undefined ? { configuredLanguage } : {}),
        signal: previewDetachController.signal,
        isActive: isRunCurrent,
        onUpdate: previewNotifier.schedule
      });
      const clearPreviewImmediately = (): void => {
        previewController.clearIfCurrent();
        previewNotifier.flush();
      };
      const onTranscribeAbort = (): void => {
        previewDetachController.abort();
        clearPreviewImmediately();
      };
      transcribeAbortController.signal.addEventListener("abort", onTranscribeAbort, { once: true });
      const unbindBoundary = registerSubtitleSessionBoundaryHooks({
        onAbortAndClear: (snapshot) => {
          if (snapshot.reason === "processing-switch") {
            return;
          }
          if (retry) transcribeAbortController.abort();
          previewDetachController.abort();
          clearPreviewImmediately();
        }
      });
      const onProgress = (msg: string) => {
        if (!previewDetachController.signal.aborted && isRunCurrent()) {
          setStatus(msg);
        }
      };
      try {
        if (transcribeAbortController.signal.aborted) {
          throw makeStaleRunError();
        }
        const rawBody = await runAsrPipeline({
          bvid,
          cid,
          ...(recovery ? { recoveryId: recovery.id } : {}),
          ...(contentKind !== undefined ? { contentKind } : {}),
          ...(aid ? { aid } : {}),
          ...(epId ? { epId } : {}),
          ...(expectedDurationSec && expectedDurationSec > 0 ? { expectedDurationSec } : {}),
          ...(isPreviewHint ? { isPreviewHint: true } : {}),
          site,
          trigger,
          ...(retry ? { retry } : {}),
          ...(videoMeta !== undefined ? { videoMeta } : {}),
          onProgress,
          onStreamEvent: (event) => {
            previewController.handleStreamEvent(event);
            if (event.type === "slicing-done") {
              total = event.totalChunks;
              previewNotifier.flush();
            } else if (event.type === "chunk-result") chunks.add(event.record.index);
            else return;
            task?.progress(chunks.size, total, 0);
          },
          onEmptyDiagnostic: (diagText) => {
            emptyDiag = diagText;
          },
          onAttemptOutcome: (o) => {
            outcome = o;
          },
          signal: transcribeAbortController.signal
        });
        const body = Array.isArray(rawBody) ? prepareAsrTrack(rawBody) : [];
        if (body.length === 0) {
          clearPreviewImmediately();
        } else if (!outcome.failedChunks && !outcome.skippedSegments && !isPreviewHint && !transcribeAbortController.signal.aborted) {
          const saveResult = await persistAsrSubtitleToCache({ bvid, cid, site, identity, body });
          completed = saveResult.ok;
          if (saveResult && saveResult.ok === false) {
            logWarn("[BILISCRIPT] 语音识别结果已生成，但本地缓存写入失败（已自动清理旧缓存仍失败），仅本次会话有效。");
          }
        }
        return { body, outcome };
      } catch (error) {
        clearPreviewImmediately();
        throw error;
      } finally {
        previewNotifier.cancel();
        transcribeAbortController.signal.removeEventListener("abort", onTranscribeAbort);
        unbindBoundary();
      }
    };

    let activeEntry!: ActiveAsrTranscribe;
    let terminalBroadcasted = false;
    const claimTerminalBroadcast = (): boolean => {
      if (terminalBroadcasted) {
        return false;
      }
      terminalBroadcasted = true;
      return true;
    };
    const emitTerminalStatus = (phase: "asr-done" | "asr-failed"): void => {
      if (hasActiveAsrTranscribe({ bvid, cid })) {
        return;
      }
      if (!claimTerminalBroadcast()) {
        return;
      }
      broadcastSubtitleStatus(phase);
    };
    let settledWithError = false;
    const transcribePromise = (async () => {
      try {
        if (deps.beginAsrRecovery && !isPreviewHint) {
          recovery = await deps.beginAsrRecovery({
            site, bvid, cid, title: state.clip.title, pageIndex: state.clip.pageIndex,
            durationSec: expectedDurationSec ?? 0,
            audioTrackId: identity.kind === "asr" ? String(identity.audioTrackId ?? "") : ""
          }, Boolean(retry), resumeId);
        }
        task = publishPageTask("transcription", state.clip);
        let outcome: AsrPipelineOutcome = { totalChunks: 0, failedChunks: 0, elapsedMs: 0 };
        let body: SubtitleItem[] = [];
        for (let attemptNo = 0; attemptNo <= ASR_RUN_RETRIES; attemptNo += 1) {
          if (transcribeAbortController.signal.aborted) {
            throw makeStaleRunError();
          }
          if (attemptNo > 0) diagnostic.onRetry(readAsrFailureSummary(outcome));
          const attempt = await runAttempt();
          body = attempt.body;
          outcome = attempt.outcome;
          if (outcome.retries) {
            const code = outcome.retryCode;
            diagnostic.onRetry(typeof code === "string" ? { kind: code } : code ?? readAsrFailureSummary(outcome), outcome.retries);
          }
          const failedKind = readAsrFailureSummary(outcome)?.kind;
          const canRetry =
            !retry &&
            !outcome.retry &&
            !outcome.skippedSegments &&
            body.length === 0 &&
            outcome.failedChunks > 0 && outcome.failedChunks === outcome.totalChunks &&
            !(failedKind !== undefined && NON_RETRYABLE_FAILURE_KINDS.has(failedKind)) &&
            Number(outcome.elapsedMs) < ASR_RETRY_MAX_ELAPSED_MS &&
            !transcribeAbortController.signal.aborted &&
            !isStale() &&
            attemptNo < ASR_RUN_RETRIES;
          if (!canRetry) {
            break;
          }
          setStatus("语音识别失败，正在自动重试…");
          await sleepFor(ASR_RETRY_DELAY_MS);
        }
        if (!transcribeAbortController.signal.aborted) {
          const gaps = outcome.failedChunks || outcome.skippedSegments;
          if (body.length) taskResult = gaps ? "partial" : "completed";
          if (gaps) diagnostic.finish(body.length ? "partial" : "failed", readAsrFailureSummary(outcome) ?? "media");
          else if (body.length) diagnostic.finish("done");
        }
        return { body, outcome };
      } catch (error) {
        settledWithError = !isStaleRunError(error) && !isAsrSkipError(error);
        if (settledWithError && !transcribeAbortController.signal.aborted) {
          if (error instanceof Error && "retries" in error && typeof error.retries === "number") {
            diagnostic.onRetry(error, error.retries);
          }
          diagnostic.finish("failed", error);
        }
        throw error;
      } finally {
        task?.finish(transcribeAbortController.signal.aborted ? "stopped" : taskResult);
        await recovery?.finish(completed).catch(() => {
          logWarn("[BILISCRIPT] 无法更新本机转写进度，请重新打开字幕页核对。");
        });
        if (activeAsrTranscribes.get(cacheKey) === activeEntry) {
          activeAsrTranscribes.delete(cacheKey);
        }
        if (transcribeAbortController.signal.aborted) {
          emitTerminalStatus("asr-done");
        } else if (activeEntry.activeWaiterCount === 0) {
          emitTerminalStatus(settledWithError ? "asr-failed" : "asr-done");
        }
      }
    })();
    void transcribePromise.catch(() => {});
    activeEntry = {
      promise: transcribePromise,
      sourceLabel,
      ...(configuredLanguage !== undefined ? { configuredLanguage } : {}),
      videoKey,
      abortController: transcribeAbortController,
      activeWaiterCount: 1,
      creatorAborted: false,
      emitTerminalStatus,
      claimTerminalBroadcast
    };
    activeAsrTranscribes.set(cacheKey, activeEntry);

    let creatorReleased = false;
    const releaseCreator = (abortIfLast: boolean): void => {
      if (creatorReleased) {
        return;
      }
      creatorReleased = true;
      releaseSharedTranscribeWaiter(cacheKey, activeEntry, abortIfLast);
    };
    const onCallerAbort = (): void => {
      activeEntry.creatorAborted = true;
      releaseCreator(true);
    };
    signal?.addEventListener("abort", onCallerAbort, { once: true });

    let body: SubtitleItem[];
    let outcome: AsrPipelineOutcome;
    try {
      const settled = await awaitSharedPromiseWithAbort(transcribePromise, signal);
      body = settled.body;
      outcome = settled.outcome;
    } finally {
      signal?.removeEventListener("abort", onCallerAbort);
      releaseCreator(false);
    }

    if (signal?.aborted) {
      throw makeStaleRunError();
    }

    if (!Array.isArray(body) || body.length === 0) {
      if (isStale()) {
        logInfo("[BILISCRIPT] asr transcribe finished empty after video switch; terminal broadcast only", {
          bvid,
          cid,
          ...(emptyDiag ? { diagnostic: emptyDiag } : {})
        });
        emitTerminalStatus("asr-done");
        throw makeStaleRunError();
      }
      const classified = classifyEmptyOutcome(outcome);
      if (recordNoSubtitleReason) {
        recordEmptyAttempt(outcome, cacheKey, classified);
      }
      if (classified.reason !== "asr-empty") {
        onFailure?.(classified);
      }
      emitTerminalStatus("asr-done");
      return "empty";
    }

    if (isStale()) {
      logInfo("[BILISCRIPT] asr transcribe finished after video switch; UI deferred", {
        bvid,
        cid,
        itemCount: body.length
      });
      emitTerminalStatus("asr-done");
      return "done";
    }

    const finished = await finishAsrFallback({
      runId,
      body,
      cacheKey,
      sourceLabel,
      ...(configuredLanguage !== undefined ? { configuredLanguage } : {}),
      outcome
    });
    claimTerminalBroadcast();
    return finished;
  }

  async function tryAcceptCachedAsr({
    runId,
    cacheKey,
    body,
    sourceLabel,
    configuredLanguage,
    signal
  }: {
    runId: number;
    cacheKey: string;
    body: SubtitleItem[] | null | undefined;
    sourceLabel: string;
    configuredLanguage?: string;
    signal?: AbortSignal;
  }): Promise<boolean> {
    if (signal?.aborted) {
      throw makeStaleRunError();
    }
    if (!Array.isArray(body) || body.length === 0) {
      return false;
    }
    const cachedCheck = validateSubtitleByDuration(body, state.clip.videoDuration);
    if (cachedCheck.ok) {
      clipState.setAsrPartial(null);
      const trackLan = resolveAsrTrackLan({ configuredLanguage, items: body });
      seedAsrPseudoTrack(sourceLabel, trackLan);
      await acceptSubtitle({
        body,
        selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
        selectedSubtitleUrl: "",
        selectedSubtitleLang: sourceLabel
      });
      setStatus("语音识别完成（缓存命中）。");
      return true;
    }
    logWarn("[BILISCRIPT] cached asr subtitle duration mismatch, clearing cache", {
      cacheKey,
      reason: cachedCheck.reason
    });
    await clearSubtitleCacheByKey(cacheKey);
    if (signal?.aborted) {
      throw makeStaleRunError();
    }
    ensureRunActive(runId, state.clip.fetchRunId);
    return false;
  }

  async function handleAsrRunError({
    error,
    bvid,
    cid,
    isStale,
    mode,
    force = false,
    commitEmptyState = false,
    onFailure
  }: {
    error: unknown;
    bvid: string;
    cid: string;
    isStale: () => boolean;
    mode: "fallback" | "track-load";
    force?: boolean;
    commitEmptyState?: boolean;
    onFailure?: (failure: AsrTrackFailureInfo) => void;
  }): Promise<AsrFallbackOutcome> {
    if (isStaleRunError(error)) {
      throw error;
    }
    const isFallback = mode === "fallback";
    const label = isFallback ? "asr fallback" : "asr track load";
    if (isStale()) {
      const phase = isAsrSkipError(error) ? "asr-done" : "asr-failed";
      logWarn(
        `[BILISCRIPT] ${isFallback ? "asr transcribe" : "asr track load"} failed after video switch; terminal broadcast only`,
        {
          bvid,
          cid,
          phase,
          message: getErrorMessage(error)
        }
      );
      broadcastSubtitleStatus(phase);
      throw makeStaleRunError();
    }
    if (isAsrSkipError(error)) {
      const skipReason = noSubtitleReasonFromAsrSkipError(error);
      if (isFallback) {
        broadcastSubtitleStatus("asr-done");
        setNoSubtitleReasonWithDetail(skipReason, "");
      } else if (force) {
        setNoSubtitleReasonWithDetail(skipReason, "");
        broadcastSubtitleStatus("asr-done");
        await commitNoSubtitle({ noSubtitleReason: skipReason });
      } else {
        broadcastSubtitleStatus("asr-done");
      }
      return "skip";
    }
    if (isPlayurlRestrictedError(error)) {
      const reason = error.noSubtitleReason;
      logWarn(`[BILISCRIPT] ${label} blocked by playurl access restriction`, {
        bvid,
        cid,
        reason,
        restriction: error.reason,
        message: getErrorMessage(error)
      });
      setNoSubtitleReasonWithDetail(reason, "");
      onFailure?.({ reason, detail: "" });
      broadcastSubtitleStatus("asr-failed");
      if (isFallback || commitEmptyState) {
        await commitNoSubtitle({ noSubtitleReason: reason });
      }
      return "error";
    }
    const failureKind = readErrorFailureKind(error);
    const reason = reasonFromFailureKind(failureKind);
    const errStatus =
      typeof error === "object" && error !== null && "status" in error ? Number(error.status) : undefined;
    const errDetail =
      typeof error === "object" && error !== null && "detail" in error && typeof error.detail === "string"
        ? error.detail
        : undefined;
    const detail =
      failureKind !== undefined
        ? getAsrFailureNotice(reason, {
            ...(errStatus !== undefined && Number.isFinite(errStatus) ? { status: errStatus } : {}),
            ...(errDetail !== undefined ? { detail: errDetail } : {})
          }).detail
        : "";
    logWarn(`[BILISCRIPT] ${label} failed`, {
      bvid,
      cid,
      reason,
      kind: failureKind,
      message: getErrorMessage(error)
    });
    onFailure?.({ reason, detail });
    if (isFallback || commitEmptyState) {
      setNoSubtitleReasonWithDetail(reason, detail);
      broadcastSubtitleStatus("asr-failed");
      await commitNoSubtitle({ noSubtitleReason: reason });
    } else {
      broadcastSubtitleStatus("asr-failed");
    }
    return "error";
  }

  async function ensureOfflineModelReadyOrSkip({
    runId,
    bvid,
    cid,
    activeProvider,
    preserveSubtitle = false,
    signal
  }: {
    runId: number;
    bvid: string;
    cid: string;
    activeProvider: AsrProviderMeta;
    preserveSubtitle?: boolean;
    signal?: AbortSignal;
  }): Promise<"ready" | "skip" | "error"> {
    if (signal?.aborted) {
      throw makeStaleRunError();
    }
    if (!isBuiltinOfflineAsrProvider(activeProvider)) {
      return "ready";
    }
    const modelId = String(activeProvider.model || "").trim() || BUILTIN_OFFLINE_ASR_MODEL_ID;
    let status: OfflineModelStatusSnapshot | null = null;
    let ipcError = "";
    try {
      if (queryOfflineModelStatus) {
        const queried = await queryOfflineModelStatus(modelId);
        if (isOfflineModelStatusSnapshot(queried)) {
          status = queried;
        } else {
          ipcError = "offline model status unavailable";
        }
      } else {
        const resp = await sendRuntimeMessage({ type: "offline-asr-model", op: "status", modelId });
        if (resp?.ok && isOfflineModelStatusSnapshot(resp.status)) {
          status = resp.status;
        } else {
          ipcError = (!resp?.ok ? resp?.error : undefined) || "offline model status unavailable";
        }
      }
    } catch (error) {
      ipcError = getErrorMessage(error);
    }
    if (signal?.aborted) {
      throw makeStaleRunError();
    }
    ensureRunActive(runId, state.clip.fetchRunId);
    if (!status) {
      logWarn("[BILISCRIPT] offline ASR model status check failed", {
        bvid,
        cid,
        modelId,
        error: ipcError
      });
      return "error";
    }
    if (status.phase !== "ready") {
      if (preserveSubtitle) throw new Error("离线语音模型未就绪，请在设置中下载模型后再重试。");
      setNoSubtitleReasonWithDetail("asr-offline-model-required", "");
      await commitNoSubtitle({ noSubtitleReason: "asr-offline-model-required" });
      return "skip";
    }
    return "ready";
  }

  async function maybeRunAsrFallback({
    runId,
    manual = false,
    trigger,
    signal
  }: {
    runId: number;
    manual?: boolean;
    trigger?: AsrTriggerMode;
    signal?: AbortSignal;
  }): Promise<AsrFallbackOutcome> {
    let bvid = "";
    let cid = "";
    let isStale: () => boolean = () => Boolean(signal?.aborted);
    try {
      const ensureStillActive = (): void => {
        if (signal?.aborted) {
          throw makeStaleRunError();
        }
        ensureRunActive(runId, state.clip.fetchRunId);
      };
      ensureStillActive();

      const effectiveTrigger: AsrTriggerMode = trigger ?? (manual ? "manual" : "auto");
      const settings = state.settings || (await getSettings());
      ensureStillActive();
      if (effectiveTrigger === "auto" || effectiveTrigger === "on-demand") {
        const ocr = await beforeSpeech(effectiveTrigger);
        ensureStillActive();
        if (ocr !== "pass") return ocr;
      }
      const enabled =
        effectiveTrigger === "manual"
          ? true
          : effectiveTrigger === "on-demand"
            ? shouldAutoTranscribeOnDemand(settings.asrAutoFallback)
            : shouldAutoTranscribeOnVideoOpen(settings.asrAutoFallback);
      if (!enabled) {
        setNoSubtitleReasonWithDetail("asr-disabled", "");
        return "skip";
      }

      const site = state.clip.site;
      bvid = state.clip.bvid;
      cid = state.clip.cid;
      const videoKey = `${bvid}|${cid}`;
      isStale = () => Boolean(signal?.aborted) || `${state.clip.bvid}|${state.clip.cid}` !== videoKey;

      const target = await prepareSiteAsrTarget({
        site,
        bvid,
        cid,
        deps: {
          getSettings: async () => settings,
          loadProviders,
          ...(probeYoutubeAudioTrack !== undefined ? { probeYoutubeAudioTrack } : {})
        }
      });
      ensureStillActive();
      if (!target.runtime.activeProvider || !target.identity || !target.cacheKey) {
        setNoSubtitleReasonWithDetail("no-asr-config", "");
        return "skip";
      }
      const { identity, cacheKey, sourceLabel } = target;

      const cachedBody = await loadSubtitleFromCache(cacheKey);
      ensureStillActive();
      if (
        await tryAcceptCachedAsr({
          runId,
          cacheKey,
          body: cachedBody,
          sourceLabel,
          configuredLanguage: target.runtime.asrLanguage,
          ...(signal ? { signal } : {})
        })
      ) {
        return "done";
      }

      if (isActiveAsrProviderMissingRequiredKey(target)) {
        setNoSubtitleReasonWithDetail("no-asr-config", "");
        return "skip";
      }

      if (shouldBlockSiliconFlowAutoFallback(target.runtime.activeProvider, settings, now())) {
        setNoSubtitleReasonWithDetail("asr-siliconflow-paid-blocked", "");
        await commitNoSubtitle({ noSubtitleReason: "asr-siliconflow-paid-blocked" });
        return "skip";
      }

      const offlineReady = await ensureOfflineModelReadyOrSkip({
        runId,
        bvid,
        cid,
        activeProvider: target.runtime.activeProvider,
        ...(signal ? { signal } : {})
      });
      ensureStillActive();
      if (offlineReady !== "ready") {
        return offlineReady;
      }

      const videoMeta = normalizeAsrVideoMetadata({
        title: state.clip.title,
        description: state.clip.description
      });

      return await runOrJoinAsrTranscribe({
        runId,
        bvid,
        cid,
        contentKind: state.clip.contentKind,
        aid: state.clip.aid,
        epId: state.clip.epId,
        expectedDurationSec: state.clip.videoDuration,
        isPreviewHint: state.clip.isPreview,
        site,
        trigger: effectiveTrigger,
        ...(videoMeta !== undefined ? { videoMeta } : {}),
        videoKey,
        cacheKey,
        identity,
        sourceLabel,
        configuredLanguage: target.runtime.asrLanguage,
        provider: target.runtime.activeProvider,
        isStale,
        statusMessage:
          effectiveTrigger === "auto"
            ? "无字幕轨，正在使用语音转写生成字幕…"
            : "正在使用语音转写生成字幕…",
        recordNoSubtitleReason: true,
        ...(signal !== undefined ? { signal } : {})
      });
    } catch (error) {
      return handleAsrRunError({ error, bvid, cid, isStale, mode: "fallback" });
    }
  }

  async function loadAsrTrack({
    runId,
    retryId,
    resumeId,
    allowTranscribe = true,
    force = false,
    sourceLabel: requestedLabel,
    fallbackBody,
    onFailure,
    signal
  }: LoadAsrTrackOptions): Promise<AsrFallbackOutcome> {
    let bvid = "";
    let cid = "";
    let isStale: () => boolean = () => Boolean(signal?.aborted);
    const shouldCommitNoSubtitle = (force && retryId === undefined) || state.clip.subtitleFetchState !== "ready";
    try {
      const ensureStillActive = (): void => {
        if (signal?.aborted) {
          throw makeStaleRunError();
        }
        ensureRunActive(runId, state.clip.fetchRunId);
      };
      ensureStillActive();

      const settings = state.settings || (await getSettings());
      ensureStillActive();

      const site = state.clip.site;
      bvid = state.clip.bvid;
      cid = state.clip.cid;
      const videoKey = `${bvid}|${cid}`;
      isStale = () => Boolean(signal?.aborted) || `${state.clip.bvid}|${state.clip.cid}` !== videoKey;

      const target = await prepareSiteAsrTarget({
        site,
        bvid,
        cid,
        probeWithoutProvider: true,
        deps: {
          getSettings: async () => settings,
          loadProviders: () => loadProviders().catch(() => []),
          ...(probeYoutubeAudioTrack !== undefined ? { probeYoutubeAudioTrack } : {})
        }
      });
      ensureStillActive();

      const activeProvider = target.runtime.activeProvider;
      const language = target.runtime.asrLanguage;
      const defaultLabel = String(requestedLabel || "").trim() || target.sourceLabel;
      const audioTrackId = target.audioTrackId;
      const preferredIdentity = target.identity;
      const preferredCacheKey = target.cacheKey || undefined;

      const partial = state.clip.asrPartial;
      const retry = retryId !== undefined ? partial?.local : undefined;
      const hasAsr = state.clip.subtitleFetchState === "ready" && state.clip.selectedSubtitleId === ASR_SUBTITLE_TRACK_ID;
      if (retryId !== undefined && (!retry || partial?.retryId !== retryId || retry.cacheKey !== preferredCacheKey ||
          (!hasAsr && state.clip.subtitleFetchState !== "empty"))) {
        throw new Error("原转写任务已变更，请切回原视频、音轨和转写配置后重试。");
      }
      const cachedRecord = force || retry || resumeId
        ? null
        : await findCachedAsrSubtitleTrack({
            bvid,
            cid,
            site,
            ...(preferredCacheKey !== undefined ? { preferredCacheKey } : {}),
            ...(audioTrackId ? { audioTrackId } : {})
          });
      ensureStillActive();
      if (cachedRecord) {
        const label =
          String(requestedLabel || "").trim() ||
          buildAsrSubtitleLabel(cachedRecord.lang || language);
        if (
          await tryAcceptCachedAsr({
            runId,
            cacheKey: cachedRecord.cacheKey,
            body: cachedRecord.body,
            sourceLabel: label,
            configuredLanguage: cachedRecord.lang || language,
            ...(signal ? { signal } : {})
          })
        ) {
          return "done";
        }
      }

      if (!force && !retry && !resumeId && Array.isArray(fallbackBody) && fallbackBody.length > 0) {
        const fallbackCheck = validateSubtitleByDuration(fallbackBody, state.clip.videoDuration);
        if (fallbackCheck.ok) {
          const trackLan = resolveAsrTrackLan({ configuredLanguage: language, items: fallbackBody });
          seedAsrPseudoTrack(defaultLabel, trackLan);
          await acceptSubtitle({
            body: fallbackBody,
            selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
            selectedSubtitleUrl: "",
            selectedSubtitleLang: defaultLabel
          });
          return "done";
        }
      }

      if (
        !allowTranscribe ||
        !activeProvider ||
        isActiveAsrProviderMissingRequiredKey(target) ||
        !preferredIdentity ||
        !preferredCacheKey
      ) {
        if (retry) throw new Error("转写配置不可用，请检查原转写平台和密钥后重试。");
        return "skip";
      }

      const offlineReady = await ensureOfflineModelReadyOrSkip({
        runId,
        bvid,
        cid,
        activeProvider,
        preserveSubtitle: Boolean(retry || resumeId),
        ...(signal ? { signal } : {})
      });
      ensureStillActive();
      if (offlineReady !== "ready") {
        return offlineReady;
      }

      if (force && !retry && Array.isArray(state.clip.subtitleBody) && state.clip.subtitleBody.length > 0) {
        clipState.setRawSubtitleBody([]);
        clipState.setSubtitleBody([]);
        clipState.setAiSubtitleBody([]);
      }
      if (force) {
        clipState.setAsrPreviewSession(null);
      }

      const videoMeta = normalizeAsrVideoMetadata({
        title: state.clip.title,
        description: state.clip.description
      });

      const outcome = await runOrJoinAsrTranscribe({
        runId,
        bvid,
        cid,
        contentKind: state.clip.contentKind,
        aid: state.clip.aid,
        epId: state.clip.epId,
        expectedDurationSec: state.clip.videoDuration,
        isPreviewHint: state.clip.isPreview,
        site,
        trigger: "manual",
        ...(videoMeta !== undefined ? { videoMeta } : {}),
        videoKey,
        cacheKey: preferredCacheKey,
        ...(resumeId ? { resumeId } : {}),
        ...(retry ? { retry } : {}),
        identity: preferredIdentity,
        sourceLabel: defaultLabel,
        configuredLanguage: language,
        provider: activeProvider,
        isStale,
        statusMessage: retry ? `正在重试失败的 ${retry.chunks.length} 片…` : "正在使用语音转写生成字幕…",
        recordNoSubtitleReason: shouldCommitNoSubtitle,
        ...(onFailure !== undefined ? { onFailure } : {}),
        ...(signal !== undefined ? { signal } : {})
      });
      if (shouldCommitNoSubtitle && outcome === "empty" && !isStale()) {
        await commitNoSubtitle({ noSubtitleReason: clipState.noSubtitleReason });
      }
      return outcome;
    } catch (error) {
      if (retryId !== undefined || resumeId !== undefined) {
        if (!isStale() && !isStaleRunError(error)) broadcastSubtitleStatus("asr-failed");
        throw error;
      }
      return handleAsrRunError({
        error,
        bvid,
        cid,
        isStale,
        mode: "track-load",
        force,
        commitEmptyState: shouldCommitNoSubtitle,
        ...(onFailure !== undefined ? { onFailure } : {})
      });
    }
  }

  async function awaitActiveAsrTranscribe({
    runId,
    bvid,
    cid,
    signal
  }: {
    runId: number;
    bvid: string;
    cid: string;
    signal?: AbortSignal;
  }): Promise<void> {
    const videoKey = `${bvid}|${cid}`;
    let activeKey = "";
    let active: ActiveAsrTranscribe | null = null;
    for (const [key, entry] of activeAsrTranscribes.entries()) {
      if (entry.videoKey === videoKey && !entry.abortController.signal.aborted) {
        activeKey = key;
        active = entry;
        break;
      }
    }
    if (!active) {
      return;
    }
    if (signal?.aborted) {
      throw makeStaleRunError();
    }
    active.activeWaiterCount += 1;
    let waiterReleased = false;
    const releaseWaiter = (abortIfLast: boolean): void => {
      if (waiterReleased) {
        return;
      }
      waiterReleased = true;
      releaseSharedTranscribeWaiter(activeKey, active, abortIfLast);
    };
    const onAbort = (): void => {
      releaseWaiter(true);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const shared = await awaitSharedPromiseWithAbort(active.promise, signal);
      if (signal?.aborted) {
        throw makeStaleRunError();
      }
      const sharedBody = shared.body;
      if (!Array.isArray(sharedBody) || sharedBody.length === 0) {
        const classified = classifyEmptyOutcome(shared.outcome);
        const { reason } = classified;
        recordEmptyAttempt(shared.outcome, activeKey, classified);
        const failure = readAsrFailureSummary(shared.outcome);
        setStatus(buildAsrNoSubtitleMessage("status-line", reason, {
          ...(failure?.status !== undefined ? { status: failure.status } : {}),
          ...(failure?.detail !== undefined ? { detail: failure.detail } : {})
        }));
        active.emitTerminalStatus("asr-done");
        return;
      }
      await finishAsrFallback({
        runId,
        body: sharedBody,
        cacheKey: activeKey,
        sourceLabel: active.sourceLabel,
        ...(active.configuredLanguage !== undefined
          ? { configuredLanguage: active.configuredLanguage }
          : {}),
        outcome: shared.outcome
      });
      active.claimTerminalBroadcast();
    } catch (error) {
      releaseWaiter(false);
      if (signal?.aborted || isStaleRunError(error)) {
        if (active.creatorAborted && active.activeWaiterCount === 0) {
          active.emitTerminalStatus("asr-done");
        }
        throw makeStaleRunError();
      }
      if (active.creatorAborted && active.claimTerminalBroadcast()) {
        await handleAsrRunError({
          error,
          bvid,
          cid,
          isStale: () => Boolean(signal?.aborted) || `${state.clip.bvid}|${state.clip.cid}` !== videoKey,
          mode: "fallback"
        });
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
      releaseWaiter(false);
    }
  }

  async function finishAsrFallback({
    runId,
    body,
    cacheKey,
    sourceLabel,
    configuredLanguage,
    outcome
  }: {
    runId: number;
    body: SubtitleItem[];
    cacheKey: string;
    sourceLabel: string;
    configuredLanguage?: string;
    outcome: AsrPipelineOutcome;
  }): Promise<"done"> {
    ensureRunActive(runId, state.clip.fetchRunId);
    if (state.clip.asrPartial && state.clip.subtitleFetchState === "ready") {
      await triggerSubtitleSessionBoundary("source-track-switch");
      ensureRunActive(runId, state.clip.fetchRunId);
      clipState.clearSecondarySubtitle();
    }
    const partial = incompleteAsrNotice(outcome, cacheKey);
    clipState.setAsrPartial(partial);
    const trackLan = resolveAsrTrackLan({ configuredLanguage, items: body });
    seedAsrPseudoTrack(sourceLabel, trackLan);
    await acceptSubtitle({
      body,
      selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
      selectedSubtitleUrl: "",
      selectedSubtitleLang: sourceLabel
    });
    setStatus(partial?.message ?? `语音识别完成，已生成 ${body.length} 条字幕。`);
    broadcastSubtitleStatus("asr-done");
    return "done";
  }

  function hasActiveAsrTranscribe({ bvid, cid }: { bvid: string; cid: string }): boolean {
    const videoKey = `${bvid}|${cid}`;
    for (const entry of activeAsrTranscribes.values()) {
      if (entry.videoKey === videoKey && !entry.abortController.signal.aborted) {
        return true;
      }
    }
    return false;
  }

  function cancelActiveAsrTranscribe({ bvid, cid }: { bvid: string; cid: string }): boolean {
    const videoKey = `${bvid}|${cid}`;
    let cancelled = false;
    for (const [key, entry] of [...activeAsrTranscribes.entries()]) {
      if (entry.videoKey === videoKey) {
        activeAsrTranscribes.delete(key);
        entry.abortController.abort();
        cancelled = true;
      }
    }
    return cancelled;
  }

  return {
    maybeRunAsrFallback,
    loadAsrTrack,
    awaitActiveAsrTranscribe,
    hasActiveAsrTranscribe,
    cancelActiveAsrTranscribe
  };
}
