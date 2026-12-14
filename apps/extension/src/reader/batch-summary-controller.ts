import {
  buildBatchVideoKey,
  createBatchSummaryStateMachine,
  shouldSkipNoSubtitleInBatch,
  type BatchSummaryConfig,
  type BatchSummarySnapshot,
  type BatchSummaryStateMachine,
  type BatchVideoDescriptor
} from "@biliscript/core/ai/batch-summary";
import {
  canTriggerOnDemandAsrReason,
  getAsrFailureNotice
} from "@biliscript/core/settings/asr-failure-notice";
import type { Settings } from "@biliscript/core/settings/defaults";
import type { PlayerBridge } from "../shared/player-bridge.js";
import type { NoSubtitleReason, SubtitleFetchState } from "@biliscript/reader/core/state";
import type { EnsureOnDemandAsrResult } from "./on-demand-asr.js";

const DEFAULT_ADVANCE_TIMEOUT_MS = 12_000;
const DEFAULT_CONTEXT_READY_TIMEOUT_MS = 30_000;

export interface BatchCurrentVideoState extends BatchVideoDescriptor {
  readonly signature: string;
  readonly contextKey: string;
  readonly subtitleFetchState: SubtitleFetchState;
  readonly noSubtitleReason: NoSubtitleReason;
  readonly hasSubtitles: boolean;
}

export type BatchSummaryTurnResult =
  | { readonly ok: true; readonly stopped?: boolean; readonly conversationId?: string }
  | { readonly ok: false; readonly error: string };

export interface BatchPreviousVideoIdentity {
  readonly signature: string;
  readonly bvid: string;
  readonly cid: string;
  readonly pageIndex: number;
}

export interface CreateBatchSummaryControllerDeps {
  player: Pick<PlayerBridge, "canAdvanceToNextVideo" | "advanceToNextVideo">;
  getCurrentVideo: () => BatchCurrentVideoState;
  readSettings: () => Promise<Partial<Settings>>;
  ensureContextReady: (opts: {
    isCancelled: () => boolean;
    timeoutMs: number;
    signal?: AbortSignal;
    previousVideo?: BatchPreviousVideoIdentity;
  }) => Promise<boolean>;
  reloadContext: () => Promise<boolean>;
  findExistingSummary: (video: BatchCurrentVideoState) => Promise<string | null>;
  ensureOnDemandAsr: (opts: {
    isStillActive: () => boolean;
    signal?: AbortSignal;
  }) => Promise<EnsureOnDemandAsrResult>;
  startFreshConversation: () => Promise<void>;
  runSummaryTurn: (opts: {
    prompt: string;
    expectedClipSignature: string;
    isCancelled: () => boolean;
  }) => Promise<BatchSummaryTurnResult>;
  stopActiveTurn: () => Promise<void> | void;
  waitForVideoSwitch: (opts: {
    previousSignature: string;
    timeoutMs: number;
    isCancelled: () => boolean;
    signal?: AbortSignal;
  }) => Promise<boolean>;
  onSnapshot: (snapshot: BatchSummarySnapshot | null) => void;
  onSuppressAutoAsrChange?: (suppressed: boolean) => void;
  advanceTimeoutMs?: number;
  contextReadyTimeoutMs?: number;
}

export interface BatchSummaryController {
  start(config: BatchSummaryConfig): boolean;
  pause(): void;
  resume(): void;
  stop(): Promise<void>;
  dismiss(): void;
  isActive(): boolean;
  isAdvancing(): boolean;
  getSnapshot(): BatchSummarySnapshot | null;
}

function resolveFailureReasonText(reason: NoSubtitleReason, fallback: string): string {
  const notice = getAsrFailureNotice(reason);
  const cause = String(notice.cause || "").replace(/。+$/, "").trim();
  return cause || fallback;
}

function isSkippableNoSubtitleReason(reason: NoSubtitleReason): boolean {
  if (canTriggerOnDemandAsrReason(reason)) {
    return true;
  }
  return typeof reason === "string" && reason.startsWith("asr-");
}

export function createBatchSummaryController(
  deps: CreateBatchSummaryControllerDeps
): BatchSummaryController {
  const advanceTimeoutMs = deps.advanceTimeoutMs ?? DEFAULT_ADVANCE_TIMEOUT_MS;
  const contextReadyTimeoutMs = deps.contextReadyTimeoutMs ?? DEFAULT_CONTEXT_READY_TIMEOUT_MS;

  let runId = 0;
  let machine: BatchSummaryStateMachine | null = null;
  let snapshot: BatchSummarySnapshot | null = null;
  let advancing = false;
  let pauseResolvers: Array<() => void> = [];
  let runAbortController: AbortController | null = null;
  let suppressAutoAsrActive = false;

  function syncAutoAsrSuppression(next: boolean): void {
    if (suppressAutoAsrActive === next) {
      return;
    }
    suppressAutoAsrActive = next;
    deps.onSuppressAutoAsrChange?.(next);
  }

  function emit(next: BatchSummarySnapshot | null): void {
    snapshot = next;
    const isRunningOrPaused = next?.status === "running" || next?.status === "paused";
    if (!isRunningOrPaused) {
      syncAutoAsrSuppression(false);
    }
    deps.onSnapshot(next);
  }

  function wakePauseWaiters(): void {
    if (!pauseResolvers.length) return;
    const waiters = pauseResolvers;
    pauseResolvers = [];
    for (const resolve of waiters) {
      resolve();
    }
  }

  function isRunActive(expectedRunId: number): boolean {
    if (expectedRunId !== runId || !machine) {
      return false;
    }
    const status = machine.getSnapshot().status;
    return status === "running" || status === "paused";
  }

  async function waitWhilePaused(expectedRunId: number): Promise<boolean> {
    while (expectedRunId === runId && machine && machine.getSnapshot().status === "paused") {
      await new Promise<void>((resolve) => {
        pauseResolvers.push(resolve);
      });
    }
    return isRunActive(expectedRunId);
  }

  async function runLoop(expectedRunId: number, config: BatchSummaryConfig): Promise<void> {
    let previousProcessedVideo: BatchPreviousVideoIdentity | undefined;
    const toPreviousIdentity = (video: BatchCurrentVideoState): BatchPreviousVideoIdentity => ({
      signature: String(video.signature || ""),
      bvid: String(video.bvid || ""),
      cid: String(video.cid || ""),
      pageIndex: video.pageIndex || 1
    });

    while (await waitWhilePaused(expectedRunId)) {
      if (!machine || expectedRunId !== runId) return;

      const initialVideo = deps.getCurrentVideo();
      machine.previewLoadingVideo(initialVideo);
      emit(machine.getSnapshot());

      const contextReady = await deps.ensureContextReady({
        isCancelled: () => !isRunActive(expectedRunId),
        timeoutMs: contextReadyTimeoutMs,
        ...(runAbortController ? { signal: runAbortController.signal } : {}),
        ...(previousProcessedVideo ? { previousVideo: previousProcessedVideo } : {})
      });
      if (!isRunActive(expectedRunId) || !machine) return;

      let current = deps.getCurrentVideo();
      const resolvedKey = buildBatchVideoKey(current);
      if (machine.hasVisited(resolvedKey)) {
        emit(machine.finish("loop-detected"));
        return;
      }

      if (!contextReady) {
        machine.recordOutcome({
          outcome: "failed",
          reason: "等待视频字幕与上下文超时",
          video: current
        });
        emit(machine.getSnapshot());
        previousProcessedVideo = toPreviousIdentity(current);
        const shouldContinue = await maybeAdvanceToNext(expectedRunId, current.signature);
        if (!shouldContinue) return;
        continue;
      }

      machine.beginVideo(current, "loading-context");
      emit(machine.getSnapshot());

      if (!config.overwriteExisting) {
        const existingId = await deps.findExistingSummary(current).catch(() => null);
        if (!isRunActive(expectedRunId) || !machine) return;
        if (existingId) {
          machine.recordOutcome({
            outcome: "skipped",
            reason: "已有历史总结",
            conversationId: existingId,
            video: current
          });
          emit(machine.getSnapshot());
          previousProcessedVideo = toPreviousIdentity(current);
          const shouldContinue = await maybeAdvanceToNext(expectedRunId, current.signature);
          if (!shouldContinue) return;
          continue;
        }
      }

      if (!current.hasSubtitles) {
        if (current.subtitleFetchState === "error") {
          machine.recordOutcome({
            outcome: "failed",
            reason: "字幕抓取失败",
            video: current
          });
          emit(machine.getSnapshot());
          previousProcessedVideo = toPreviousIdentity(current);
          const shouldContinue = await maybeAdvanceToNext(expectedRunId, current.signature);
          if (!shouldContinue) return;
          continue;
        }
        if (config.skipNoSubtitle && isSkippableNoSubtitleReason(current.noSubtitleReason)) {
          machine.recordOutcome({
            outcome: "skipped",
            reason: "无字幕已跳过",
            video: current
          });
          emit(machine.getSnapshot());
          previousProcessedVideo = toPreviousIdentity(current);
          const shouldContinue = await maybeAdvanceToNext(expectedRunId, current.signature);
          if (!shouldContinue) return;
          continue;
        }
        if (!canTriggerOnDemandAsrReason(current.noSubtitleReason)) {
          machine.recordOutcome({
            outcome: "failed",
            reason: resolveFailureReasonText(current.noSubtitleReason, "当前视频无可用字幕"),
            video: current
          });
          emit(machine.getSnapshot());
          previousProcessedVideo = toPreviousIdentity(current);
          const shouldContinue = await maybeAdvanceToNext(expectedRunId, current.signature);
          if (!shouldContinue) return;
          continue;
        }
        const settings: Partial<Settings> = await deps.readSettings().catch(() => ({}));
        if (!isRunActive(expectedRunId) || !machine) return;
        const skipDecision = shouldSkipNoSubtitleInBatch({
          skipNoSubtitle: config.skipNoSubtitle,
          asrAutoFallback: settings.asrAutoFallback
        });
        if (skipDecision.skip) {
          machine.recordOutcome({
            outcome: "skipped",
            reason:
              skipDecision.reason === "no-subtitle-skipped"
                ? "无字幕已跳过"
                : "手动转写策略，已跳过",
            video: current
          });
          emit(machine.getSnapshot());
          previousProcessedVideo = toPreviousIdentity(current);
          const shouldContinue = await maybeAdvanceToNext(expectedRunId, current.signature);
          if (!shouldContinue) return;
          continue;
        }

        machine.setStage("transcribing");
        emit(machine.getSnapshot());
        const asrResult = await deps.ensureOnDemandAsr({
          isStillActive: () => isRunActive(expectedRunId),
          ...(runAbortController ? { signal: runAbortController.signal } : {})
        });
        if (!isRunActive(expectedRunId) || !machine) return;
        if (!asrResult.ok) {
          if (asrResult.status === "manual-only") {
            machine.recordOutcome({
              outcome: "skipped",
              reason: "手动转写策略，已跳过",
              video: current
            });
          } else {
            machine.recordOutcome({
              outcome: "failed",
              reason: resolveFailureReasonText(asrResult.reason, "语音转写失败"),
              video: current
            });
          }
          emit(machine.getSnapshot());
          previousProcessedVideo = toPreviousIdentity(current);
          const shouldContinue = await maybeAdvanceToNext(expectedRunId, current.signature);
          if (!shouldContinue) return;
          continue;
        }
        const preAsrSignature = current.signature;
        await deps.reloadContext().catch(() => false);
        if (!isRunActive(expectedRunId) || !machine) return;
        current = deps.getCurrentVideo();
        if (preAsrSignature && current.signature && current.signature !== preAsrSignature) {
          continue;
        }
        if (!current.hasSubtitles) {
          machine.recordOutcome({
            outcome: "failed",
            reason: "转写未生成有效字幕",
            video: current
          });
          emit(machine.getSnapshot());
          previousProcessedVideo = toPreviousIdentity(current);
          const shouldContinue = await maybeAdvanceToNext(expectedRunId, current.signature);
          if (!shouldContinue) return;
          continue;
        }
      }

      if (!(await waitWhilePaused(expectedRunId))) return;
      if (!machine) return;

      machine.setStage("summarizing");
      emit(machine.getSnapshot());

      await deps.startFreshConversation();
      if (!isRunActive(expectedRunId) || !machine) return;

      const turnResult = await deps.runSummaryTurn({
        prompt: config.prompt,
        expectedClipSignature: current.signature,
        isCancelled: () => !isRunActive(expectedRunId)
      });
      if (!isRunActive(expectedRunId) || !machine) return;

      if (turnResult.ok) {
        if (!turnResult.stopped) {
          machine.recordOutcome({
            outcome: "success",
            ...(turnResult.conversationId ? { conversationId: turnResult.conversationId } : {}),
            video: current
          });
        } else {
          machine.recordOutcome({
            outcome: "failed",
            reason: "总结生成被中断",
            video: current
          });
        }
      } else {
        machine.recordOutcome({
          outcome: "failed",
          reason: turnResult.error || "总结生成失败",
          video: current
        });
      }
      emit(machine.getSnapshot());

      previousProcessedVideo = toPreviousIdentity(current);
      const shouldContinue = await maybeAdvanceToNext(expectedRunId, current.signature);
      if (!shouldContinue) return;
    }
  }

  async function maybeAdvanceToNext(
    expectedRunId: number,
    previousSignature: string
  ): Promise<boolean> {
    if (!machine || !isRunActive(expectedRunId)) {
      return false;
    }
    const stopAfter = machine.shouldStopAfterLastItem();
    if (stopAfter) {
      emit(machine.finish(stopAfter));
      return false;
    }
    if (!(await waitWhilePaused(expectedRunId))) {
      return false;
    }
    if (!machine) return false;

    const liveVideo = deps.getCurrentVideo();
    if (previousSignature && liveVideo.signature && liveVideo.signature !== previousSignature) {
      return true;
    }

    const advanceFn = deps.player.advanceToNextVideo;
    if (!advanceFn) {
      emit(machine.finish("no-next-video"));
      return false;
    }

    machine.setStage("advancing");
    emit(machine.getSnapshot());
    advancing = true;
    try {
      const advanceResult = await advanceFn();
      if (!isRunActive(expectedRunId) || !machine) {
        return false;
      }
      if (!advanceResult.triggered) {
        emit(machine.finish("no-next-video"));
        return false;
      }
      const switched = await deps.waitForVideoSwitch({
        previousSignature,
        timeoutMs: advanceTimeoutMs,
        isCancelled: () => !isRunActive(expectedRunId),
        ...(runAbortController ? { signal: runAbortController.signal } : {})
      });
      if (!isRunActive(expectedRunId) || !machine) {
        return false;
      }
      if (!switched) {
        emit(machine.finish("advance-timeout"));
        return false;
      }
      return true;
    } finally {
      advancing = false;
    }
  }

  function start(config: BatchSummaryConfig): boolean {
    if (snapshot?.status === "running" || snapshot?.status === "paused") {
      return false;
    }
    runId += 1;
    const currentRunId = runId;
    runAbortController?.abort();
    runAbortController = new AbortController();
    syncAutoAsrSuppression(config.skipNoSubtitle);
    machine = createBatchSummaryStateMachine(config);
    emit(machine.getSnapshot());
    void runLoop(currentRunId, config)
      .catch((error) => {
        if (currentRunId !== runId || !machine) return;
        machine.recordOutcome({
          outcome: "failed",
          reason: error instanceof Error ? error.message : String(error || "批量总结异常")
        });
        emit(machine.finish("user-stopped"));
      })
      .finally(() => {
        if (currentRunId === runId) {
          syncAutoAsrSuppression(false);
        }
      });
    return true;
  }

  function pause(): void {
    if (!machine || !machine.pause()) {
      return;
    }
    emit(machine.getSnapshot());
  }

  function resume(): void {
    if (!machine || !machine.resume()) {
      return;
    }
    emit(machine.getSnapshot());
    wakePauseWaiters();
  }

  async function stop(): Promise<void> {
    if (!machine) {
      return;
    }
    const status = machine.getSnapshot().status;
    if (status !== "running" && status !== "paused") {
      return;
    }
    runId += 1;
    advancing = false;
    syncAutoAsrSuppression(false);
    const abortCtrl = runAbortController;
    runAbortController = null;
    abortCtrl?.abort();
    const finalSnapshot = machine.finish("user-stopped");
    emit(finalSnapshot);
    wakePauseWaiters();
    await Promise.resolve(deps.stopActiveTurn()).catch(() => {});
  }

  function dismiss(): void {
    if (snapshot?.status === "running" || snapshot?.status === "paused") {
      return;
    }
    machine = null;
    emit(null);
  }

  function isActive(): boolean {
    return snapshot?.status === "running" || snapshot?.status === "paused";
  }

  return {
    start,
    pause,
    resume,
    stop,
    dismiss,
    isActive,
    isAdvancing: () => advancing,
    getSnapshot: () => snapshot
  };
}
