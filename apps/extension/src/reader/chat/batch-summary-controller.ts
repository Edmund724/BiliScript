import {
  buildBatchVideoKey,
  createBatchSummaryStateMachine,
  doesBatchItemMatchVideo,
  hasIdentifiableBatchVideo,
  shouldSkipNoSubtitleInBatch,
  type BatchRetryPlan,
  type BatchSummaryConfig,
  type BatchSummaryItem,
  type BatchSummarySnapshot,
  type BatchSummaryStateMachine,
  type BatchVideoDescriptor
} from "@biliscript/core/ai/batch-summary";
import type { SummaryReplacementCandidate } from "@biliscript/core/ai/conversation-types";
import {
  canTriggerOnDemandAsrReason,
  getAsrFailureNotice
} from "@biliscript/core/settings/asr-failure-notice";
import type { Settings } from "@biliscript/core/settings/defaults";
import type { NoSubtitleReason, SubtitleFetchState } from "@biliscript/reader/state/page-state";
import { detectSiteFromUrl } from "@biliscript/reader/shared/site";
import {
  computeCurrentClipSignature,
  extractPageIndex,
  extractVideoId,
  resolveSafeVideoNavigationUrl
} from "../../bilibili/video-id-shared.js";
import type { PlayerBridge } from "../../shared/player-bridge.js";
import type { EnsureOnDemandAsrResult } from "../../asr/asr-trigger.js";

const DEFAULT_ADVANCE_TIMEOUT_MS = 12_000;
const DEFAULT_CONTEXT_READY_TIMEOUT_MS = 60_000;
const DEFAULT_POLL_INTERVAL_MS = 200;
const RETRY_DELAY_MS = 1_000;
const SWITCH_FETCH_GRACE_MS = 5_000;

type ContextResult = "ready" | "cancelled" | "subtitle-error" | "context-error" | "timeout";

export interface BatchCurrentVideoState extends BatchVideoDescriptor {
  readonly signature: string;
  readonly contextKey: string;
  readonly subtitleFetchState: SubtitleFetchState;
  readonly noSubtitleReason: NoSubtitleReason;
  readonly hasSubtitles: boolean;
}

export interface BatchHostClipSnapshot {
  readonly url: string;
  readonly preferClipSignature?: boolean;
  readonly bvid: string;
  readonly aid: string;
  readonly cid: string;
  readonly pageIndex: number;
  readonly title: string;
  readonly currentUrl: string;
  readonly currentClipSignature: string;
  readonly liveContextKey: string;
  readonly subtitleFetchState: SubtitleFetchState;
  readonly noSubtitleReason: NoSubtitleReason;
  readonly hasSubtitles: boolean;
  readonly isTranscribing: boolean;
  readonly sessionClosed: boolean;
}

export type BatchSummarySendVerdict = "accepted" | "blocked" | "busy" | "ignored";

export interface BatchSummaryTurnCommitInfo {
  readonly stopped: boolean;
  readonly conversationId?: string;
  readonly persistPromise?: Promise<void>;
}

export type BatchSummaryTurnResult =
  | { readonly ok: true; readonly stopped?: boolean; readonly conversationId?: string }
  | { readonly ok: false; readonly error: string };

export interface BatchHostEventHandlers {
  readonly onHostUrlChange: () => void;
  readonly onClipSwitchStart: (signature?: string) => void;
  readonly onClipSwitchSettled: (signature?: string) => void;
  readonly onSubtitleStateChange: () => void;
}

export interface CreateBatchSummaryControllerDeps {
  readonly player: Pick<PlayerBridge, "canAdvanceToNextVideo" | "advanceToNextVideo">;
  readonly readHostClip: () => BatchHostClipSnapshot;
  readonly readSettings: () => Promise<Partial<Settings>>;
  readonly startSubtitleFetch: () => Promise<unknown> | void;
  readonly syncContext: (opts: { forceRefresh: boolean }) => Promise<boolean>;
  readonly findExistingSummary: (video: BatchCurrentVideoState) => Promise<string | null>;
  readonly collectReplaceableSummaries: (video: BatchCurrentVideoState) => Promise<readonly SummaryReplacementCandidate[]>;
  readonly ensureOnDemandAsr: (opts: {
    isStillActive: () => boolean;
    signal?: AbortSignal;
  }) => Promise<EnsureOnDemandAsrResult>;
  readonly startFreshConversation: () => Promise<void>;
  readonly sendSummaryTurn: (opts: {
    prompt: string;
    expectedClipSignature: string;
    replaceSummaries?: readonly SummaryReplacementCandidate[];
    canReplaceSummaries?: () => boolean;
  }) => Promise<BatchSummarySendVerdict>;
  readonly stopActiveTurn: () => Promise<void> | void;
  readonly openConversation: (
    conversationId: string,
    verify: () => boolean
  ) => Promise<boolean>;
  readonly navigateToUrl: (safeUrl: string, retry?: BatchRetryPlan) => Promise<boolean>;
  readonly subscribeHostEvents?: (handlers: BatchHostEventHandlers) => () => void;
  readonly setAutoAsrSuppressed?: (suppressed: boolean) => void;
  readonly isAutoAsrSuppressed?: () => boolean;
  readonly onSnapshot: (snapshot: BatchSummarySnapshot | null) => void;
  readonly advanceTimeoutMs?: number;
  readonly contextReadyTimeoutMs?: number;
  readonly pollIntervalMs?: number;
}

export interface BatchSummaryController {
  start(config: BatchSummaryConfig): boolean;
  retry(indices: readonly number[]): boolean;
  resumeRetry(plan: BatchRetryPlan): boolean;
  pause(): void;
  resume(): void;
  stop(): Promise<void>;
  dismiss(): void;
  selectItem(item: BatchSummaryItem): void;
  clearPendingNavigation(): void;
  handleTurnCommitted(info: BatchSummaryTurnCommitInfo): void;
  handleTurnFailed(error: string): void;
  handleLiveContextSynced(): void;
  bindHostEvents(): () => void;
  closeSession(): void;
  isActive(): boolean;
  isAdvancing(): boolean;
  getSnapshot(): BatchSummarySnapshot | null;
}

interface PreviousVideoIdentity {
  readonly signature: string;
  readonly bvid: string;
  readonly cid: string;
  readonly pageIndex: number;
}

interface PendingBatchNavigation {
  readonly seq: number;
  readonly item: BatchSummaryItem;
  readonly originItem: Pick<BatchSummaryItem, "videoKey" | "bvid" | "pageIndex" | "url">;
  readonly conversationId: string;
  leftOrigin: boolean;
  contextSynced: boolean;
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

function resolveHostClipSignature(host: BatchHostClipSnapshot): string {
  if (host.preferClipSignature) {
    const clipUrl = String(host.currentUrl || "").trim();
    const clipSig = String(host.currentClipSignature || "").trim();
    if (clipSig && (!host.url || clipUrl === host.url)) {
      return clipSig;
    }
  }
  return computeCurrentClipSignature(host.url);
}

function resolveHostPageIndex(host: BatchHostClipSnapshot): number {
  const params = URL.canParse(host.url) ? new URL(host.url).searchParams : null;
  const oid = params?.get("oid");
  if (oid && !params?.has("p") && (oid === host.cid || oid === host.aid)) {
    return host.pageIndex;
  }
  return extractPageIndex(host.url);
}

function deriveCurrentVideoState(host: BatchHostClipSnapshot): BatchCurrentVideoState {
  const url = String(host.url || "");
  const site = detectSiteFromUrl(url);
  const signature = resolveHostClipSignature(host);
  const urlBvid = extractVideoId(url);
  const urlPageIndex = site === "bilibili" ? resolveHostPageIndex(host) : 1;
  const clipBvid = String(host.bvid || "").trim();
  const clipSig = String(host.currentClipSignature || "");
  const clipMatchesUrl =
    (!signature || clipSig === signature) &&
    (!urlBvid || clipBvid === urlBvid) &&
    (site !== "bilibili" || host.pageIndex === urlPageIndex);
  const bvid = urlBvid || (clipMatchesUrl ? clipBvid : "");
  return {
    site,
    bvid,
    aid: clipMatchesUrl ? String(host.aid || "") : "",
    cid: clipMatchesUrl ? String(host.cid || "") : "",
    pageIndex: urlPageIndex,
    title: clipMatchesUrl ? String(host.title || "").trim() : "",
    url,
    signature,
    contextKey: clipMatchesUrl ? String(host.liveContextKey || "").trim() : "",
    subtitleFetchState: clipMatchesUrl ? host.subtitleFetchState : "idle",
    noSubtitleReason: clipMatchesUrl ? host.noSubtitleReason : null,
    hasSubtitles: clipMatchesUrl && host.hasSubtitles
  };
}

export function createBatchSummaryController(
  deps: CreateBatchSummaryControllerDeps
): BatchSummaryController {
  const advanceTimeoutMs = deps.advanceTimeoutMs ?? DEFAULT_ADVANCE_TIMEOUT_MS;
  const contextReadyTimeoutMs = deps.contextReadyTimeoutMs ?? DEFAULT_CONTEXT_READY_TIMEOUT_MS;
  const pollIntervalMs = deps.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  let runId = 0;
  let machine: BatchSummaryStateMachine | null = null;
  let snapshot: BatchSummarySnapshot | null = null;
  let advancing = false;
  let pauseResolvers: Array<() => void> = [];
  let runAbortController: AbortController | null = null;
  let suppressAutoAsrActive = false;

  let pendingTurn: { resolve: (result: BatchSummaryTurnResult) => void } | null = null;
  let pendingClipSwitchSignature = "";
  let lastObservedSignature = "";
  let pendingNavigationSeq = 0;
  let pendingNavigation: PendingBatchNavigation | null = null;

  let unbindEvents: (() => void) | null = null;
  const contextWaiters = new Set<() => void>();
  const switchWaiters = new Set<() => void>();

  function getCurrentVideo(): BatchCurrentVideoState {
    return deriveCurrentVideoState(deps.readHostClip());
  }

  function wakeWaiters(waiters: ReadonlySet<() => void>): void {
    for (const check of [...waiters]) {
      check();
    }
  }

  function syncAutoAsrSuppression(next: boolean): void {
    if (suppressAutoAsrActive === next) {
      return;
    }
    suppressAutoAsrActive = next;
    deps.setAutoAsrSuppressed?.(next);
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

  function settlePendingTurn(result: BatchSummaryTurnResult): void {
    const waiter = pendingTurn;
    if (!waiter) return;
    pendingTurn = null;
    waiter.resolve(result);
  }

  function handleTurnCommitted(info: BatchSummaryTurnCommitInfo): void {
    const waiter = pendingTurn;
    if (!waiter) return;
    pendingTurn = null;
    const finish = () => {
      waiter.resolve({
        ok: true,
        stopped: info.stopped,
        ...(info.conversationId ? { conversationId: info.conversationId } : {})
      });
    };
    if (info.persistPromise) {
      void info.persistPromise.then(finish, () => {
        waiter.resolve({ ok: false, error: "总结未保存，请检查本地存储后重试" });
      });
      return;
    }
    finish();
  }

  function handleTurnFailed(error: string): void {
    settlePendingTurn({ ok: false, error: error || "总结生成失败" });
  }

  function clearPendingNavigation(): void {
    pendingNavigationSeq += 1;
    pendingNavigation = null;
  }

  async function tryFulfillPendingNavigation(): Promise<void> {
    const target = pendingNavigation;
    if (!target || deps.readHostClip().sessionClosed || isActive()) {
      return;
    }
    if (pendingClipSwitchSignature || !target.contextSynced) {
      return;
    }
    const current = getCurrentVideo();
    if (!doesBatchItemMatchVideo(target.item, current)) {
      if (!target.leftOrigin && doesBatchItemMatchVideo(target.originItem, current)) {
        return;
      }
      if (hasIdentifiableBatchVideo(current)) {
        clearPendingNavigation();
      }
      return;
    }
    const expectedSeq = target.seq;
    pendingNavigation = null;
    await deps.openConversation(
      target.conversationId,
      () =>
        !deps.readHostClip().sessionClosed &&
        !isActive() &&
        pendingNavigation === null &&
        pendingNavigationSeq === expectedSeq &&
        doesBatchItemMatchVideo(target.item, getCurrentVideo())
    );
  }

  function handleLiveContextSynced(): void {
    if (!pendingNavigation) {
      return;
    }
    const current = getCurrentVideo();
    if (
      !pendingNavigation.leftOrigin &&
      !doesBatchItemMatchVideo(pendingNavigation.item, current) &&
      doesBatchItemMatchVideo(pendingNavigation.originItem, current)
    ) {
      return;
    }
    pendingNavigation.leftOrigin = true;
    pendingNavigation.contextSynced = true;
    void tryFulfillPendingNavigation();
  }

  function handleHostUrlChange(): void {
    wakeWaiters(switchWaiters);
    const nextSignature = resolveHostClipSignature(deps.readHostClip());
    if (nextSignature === lastObservedSignature) {
      return;
    }
    lastObservedSignature = nextSignature;
    if (pendingNavigation) {
      const currentAfterSwitch = getCurrentVideo();
      if (doesBatchItemMatchVideo(pendingNavigation.item, currentAfterSwitch)) {
        pendingNavigation.contextSynced = false;
      } else if (hasIdentifiableBatchVideo(currentAfterSwitch)) {
        clearPendingNavigation();
      }
    }
    settlePendingTurn({ ok: false, error: "视频已切换，总结中止" });
  }

  function handleClipSwitchStart(signature?: string): void {
    pendingClipSwitchSignature = String(
      signature || resolveHostClipSignature(deps.readHostClip()) || ""
    );
    if (pendingNavigation) {
      pendingNavigation.leftOrigin = true;
    }
    wakeWaiters(switchWaiters);
  }

  function handleClipSwitchSettled(signature?: string): void {
    const settledSig = String(signature || "");
    if (!settledSig || !pendingClipSwitchSignature || settledSig === pendingClipSwitchSignature) {
      pendingClipSwitchSignature = "";
    }
    wakeWaiters(switchWaiters);
    wakeWaiters(contextWaiters);
    if (pendingNavigation && !pendingClipSwitchSignature) {
      const currentAfterSettled = getCurrentVideo();
      if (!doesBatchItemMatchVideo(pendingNavigation.item, currentAfterSettled)) {
        if (
          !pendingNavigation.leftOrigin &&
          doesBatchItemMatchVideo(pendingNavigation.originItem, currentAfterSettled)
        ) {
          return;
        }
        if (hasIdentifiableBatchVideo(currentAfterSettled)) {
          clearPendingNavigation();
        }
      } else if (pendingNavigation.contextSynced) {
        void tryFulfillPendingNavigation();
      }
    }
  }

  function handleSubtitleStateChange(): void {
    wakeWaiters(contextWaiters);
  }

  function unbindHostEventsInternal(): void {
    const dispose = unbindEvents;
    unbindEvents = null;
    dispose?.();
    pendingClipSwitchSignature = "";
  }

  function ensureHostEventsBound(): void {
    if (unbindEvents || !deps.subscribeHostEvents) {
      return;
    }
    lastObservedSignature = resolveHostClipSignature(deps.readHostClip());
    unbindEvents = deps.subscribeHostEvents({
      onHostUrlChange: handleHostUrlChange,
      onClipSwitchStart: handleClipSwitchStart,
      onClipSwitchSettled: handleClipSwitchSettled,
      onSubtitleStateChange: handleSubtitleStateChange
    });
  }

  function bindHostEvents(): () => void {
    ensureHostEventsBound();
    return () => {
      unbindHostEventsInternal();
    };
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

  function waitForContextReady(opts: {
    expectedRunId: number;
    signal?: AbortSignal;
    previousVideo?: PreviousVideoIdentity;
  }): Promise<ContextResult> {
    return new Promise<ContextResult>((resolve) => {
      let finished = false;
      let loading = false;
      let kickedFetch = false;
      let retriedFetch = false;
      let retriedSync = false;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let poll: ReturnType<typeof setInterval> | null = null;
      const onAbort = () => finish("cancelled");
      const cleanup = () => {
        if (timer !== null) clearTimeout(timer);
        if (retryTimer !== null) clearTimeout(retryTimer);
        if (poll !== null) clearInterval(poll);
        contextWaiters.delete(check);
        opts.signal?.removeEventListener("abort", onAbort);
      };
      const finish = (result: ContextResult) => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve(result);
      };
      const check = (allowFetch = false) => {
        if (finished || loading) return;
        const host = deps.readHostClip();
        if (!isRunActive(opts.expectedRunId) || opts.signal?.aborted || host.sessionClosed) {
          finish("cancelled");
          return;
        }
        const site = detectSiteFromUrl(host.url);
        const expectedSig = resolveHostClipSignature(host);
        if (pendingClipSwitchSignature && expectedSig && pendingClipSwitchSignature === expectedSig) {
          return;
        }
        const clipSig = String(host.currentClipSignature || "");
        if (expectedSig && clipSig !== expectedSig) {
          return;
        }
        const fetchState = host.subtitleFetchState;
        if (fetchState === "loading" || host.isTranscribing) {
          return;
        }
        if (fetchState === "idle" || fetchState === "error") {
          if (retriedFetch) {
            finish("subtitle-error");
            return;
          }
          const retry = kickedFetch || fetchState === "error";
          if (!allowFetch && (retry || opts.previousVideo)) {
            retryTimer ??= setTimeout(() => {
              retryTimer = null;
              check(true);
            }, retry ? RETRY_DELAY_MS : SWITCH_FETCH_GRACE_MS);
            return;
          }
          kickedFetch = true;
          retriedFetch = retry;
          loading = true;
          void Promise.resolve(deps.startSubtitleFetch()).catch(() => false).then(() => {
            loading = false;
            check();
          });
          return;
        }
        const urlBvid = extractVideoId(host.url);
        const clipBvid = String(host.bvid || "").trim();
        if (urlBvid && clipBvid !== urlBvid) {
          return;
        }
        if (site === "bilibili" && host.pageIndex !== resolveHostPageIndex(host)) {
          return;
        }
        if (
          opts.previousVideo &&
          opts.previousVideo.signature &&
          expectedSig &&
          opts.previousVideo.signature !== expectedSig
        ) {
          const clipCid = String(host.cid || "").trim();
          if (clipCid && opts.previousVideo.cid && clipCid === opts.previousVideo.cid) {
            return;
          }
          if (
            !urlBvid &&
            clipBvid &&
            opts.previousVideo.bvid &&
            clipBvid === opts.previousVideo.bvid &&
            (host.pageIndex || 1) === opts.previousVideo.pageIndex
          ) {
            return;
          }
        }
        loading = true;
        void deps
          .syncContext({ forceRefresh: retriedSync })
          .catch(() => false)
          .then((ok) => {
            if (finished) return;
            const latest = deps.readHostClip();
            if (latest.sessionClosed) {
              finish("cancelled");
              return;
            }
            if (resolveHostClipSignature(latest) !== expectedSig || latest.cid !== host.cid) {
              loading = false;
              check();
              return;
            }
            if (ok || retriedSync) {
              finish(ok ? "ready" : "context-error");
              return;
            }
            retriedSync = true;
            if (retryTimer !== null) clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
              retryTimer = null;
              loading = false;
              check();
            }, RETRY_DELAY_MS);
          });
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      contextWaiters.add(check);
      if (pollIntervalMs > 0) {
        poll = setInterval(check, pollIntervalMs);
      }
      timer = setTimeout(() => finish("timeout"), contextReadyTimeoutMs);
      check();
    });
  }

  function waitForVideoSwitch(opts: {
    expectedRunId: number;
    previousSignature: string;
    signal?: AbortSignal;
  }): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      if (!isRunActive(opts.expectedRunId) || opts.signal?.aborted || deps.readHostClip().sessionClosed) {
        resolve(false);
        return;
      }
      let finished = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let poll: ReturnType<typeof setInterval> | null = null;
      const onAbort = () => finish(false);
      const cleanup = () => {
        if (timer !== null) clearTimeout(timer);
        if (poll !== null) clearInterval(poll);
        switchWaiters.delete(check);
        opts.signal?.removeEventListener("abort", onAbort);
      };
      const finish = (switched: boolean) => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve(switched);
      };
      const check = () => {
        if (finished) return;
        const host = deps.readHostClip();
        if (!isRunActive(opts.expectedRunId) || opts.signal?.aborted || host.sessionClosed) {
          finish(false);
          return;
        }
        const nextSig = resolveHostClipSignature(host);
        if (nextSig && nextSig !== opts.previousSignature) {
          finish(true);
        }
      };
      opts.signal?.addEventListener("abort", onAbort, { once: true });
      switchWaiters.add(check);
      if (pollIntervalMs > 0) {
        poll = setInterval(check, pollIntervalMs);
      }
      timer = setTimeout(() => finish(false), advanceTimeoutMs);
      check();
    });
  }

  async function runSummaryTurn(opts: {
    expectedRunId: number;
    prompt: string;
    expectedClipSignature: string;
    replaceSummaries?: readonly SummaryReplacementCandidate[];
  }): Promise<BatchSummaryTurnResult> {
    const isCurrent = () => isRunActive(opts.expectedRunId) && !deps.readHostClip().sessionClosed &&
      getCurrentVideo().signature === opts.expectedClipSignature;
    if (!isCurrent()) {
      return { ok: false, error: "视频已切换或已停止" };
    }
    const outcomePromise = new Promise<BatchSummaryTurnResult>((resolve) => {
      pendingTurn = { resolve };
    });
    const verdict = await deps.sendSummaryTurn({
      prompt: opts.prompt,
      expectedClipSignature: opts.expectedClipSignature,
      ...(opts.replaceSummaries ? { replaceSummaries: opts.replaceSummaries, canReplaceSummaries: isCurrent } : {})
    });
    if (verdict !== "accepted") {
      settlePendingTurn({
        ok: false,
        error: verdict === "blocked" ? "当前视频无法发送总结请求" : "当前对话繁忙，已跳过"
      });
    }
    return outcomePromise;
  }

  async function runLoop(
    expectedRunId: number,
    config: BatchSummaryConfig,
    retry: boolean,
    transferred: boolean
  ): Promise<void> {
    let previousProcessedVideo: PreviousVideoIdentity | undefined;
    const toPreviousIdentity = (video: BatchCurrentVideoState): PreviousVideoIdentity => ({
      signature: String(video.signature || ""),
      bvid: String(video.bvid || ""),
      cid: String(video.cid || ""),
      pageIndex: video.pageIndex || 1
    });

    async function recordAndAdvance(
      video: BatchCurrentVideoState,
      result: Pick<BatchSummaryItem, "outcome" | "reason" | "conversationId">
    ): Promise<boolean> {
      if (!machine || !isRunActive(expectedRunId)) return false;
      const recorded = machine.recordOutcome({ ...result, video });
      emit(machine.getSnapshot());
      if (retry) return true;

      const existingId = recorded.outcome === "skipped" ? recorded.conversationId : undefined;
      const openNow = existingId && machine.shouldStopAfterLastItem() !== null;
      if (openNow) {
        await deps
          .openConversation(
            existingId,
            () =>
              !deps.readHostClip().sessionClosed &&
              isRunActive(expectedRunId) &&
              doesBatchItemMatchVideo(recorded, getCurrentVideo())
          )
          .catch(() => false);
        if (!isRunActive(expectedRunId) || !machine) return false;
      }
      previousProcessedVideo = toPreviousIdentity(video);
      return maybeAdvanceToNext(
        expectedRunId,
        video.signature,
        existingId && !openNow ? recorded : undefined
      );
    }

    while (await waitWhilePaused(expectedRunId)) {
      if (!machine || expectedRunId !== runId) return;

      const initialVideo = getCurrentVideo();
      const plan = machine.pendingRetry();
      const index = plan?.indices[0];
      const target = index === undefined ? undefined : plan?.items[index];
      if (retry && !target) {
        emit(machine.finish("retry-complete"));
        return;
      }
      if (plan && target && !transferred && !doesBatchItemMatchVideo(target, initialVideo)) {
        const safeUrl = resolveSafeVideoNavigationUrl(target.url);
        machine.previewLoadingVideo(target);
        emit(machine.getSnapshot());
        const navigated = safeUrl && await deps.navigateToUrl(safeUrl, plan).catch(() => false);
        if (!isRunActive(expectedRunId)) return;
        const switched = navigated && await waitForVideoSwitch({
          expectedRunId, previousSignature: initialVideo.signature,
          ...(runAbortController ? { signal: runAbortController.signal } : {})
        });
        if (!isRunActive(expectedRunId)) return;
        if (!switched) {
          await recordAndAdvance(initialVideo, { outcome: "failed", reason: "无法切换到目标视频，请打开该视频后重试" });
          continue;
        }
        previousProcessedVideo = toPreviousIdentity(initialVideo);
      }
      transferred = false;
      machine.previewLoadingVideo(target ?? initialVideo);
      emit(machine.getSnapshot());

      const context = await waitForContextReady({
        expectedRunId,
        ...(runAbortController ? { signal: runAbortController.signal } : {}),
        ...(previousProcessedVideo ? { previousVideo: previousProcessedVideo } : {})
      });
      if (!isRunActive(expectedRunId) || !machine || context === "cancelled") return;

      const current = getCurrentVideo();
      if (target && !doesBatchItemMatchVideo(target, current)) {
        await recordAndAdvance(current, { outcome: "failed", reason: "当前视频与重试目标不符，未发送总结请求" });
        continue;
      }
      const resolvedKey = buildBatchVideoKey(current);
      if (!retry && machine.hasVisited(resolvedKey)) {
        emit(machine.finish("loop-detected"));
        return;
      }

      if (context !== "ready") {
        const reasons = {
          "subtitle-error": "重试后仍无法抓取字幕，请打开视频重试",
          "context-error": "重试后仍无法读取对话上下文，请打开视频重试",
          timeout: "等待视频字幕与上下文超时，请打开视频重试"
        };
        if (!(await recordAndAdvance(current, { outcome: "failed", reason: reasons[context] }))) return;
        continue;
      }
      if (!(await processVideo(current))) return;
    }

    async function processVideo(current: BatchCurrentVideoState): Promise<boolean> {
      if (!machine) return false;

      machine.beginVideo(current, "loading-context");
      emit(machine.getSnapshot());

      const replaceSummaries = config.existingSummaryPolicy === "overwrite"
        ? await deps.collectReplaceableSummaries(current).catch(() => null)
        : undefined;
      if (!isRunActive(expectedRunId) || !machine) return false;
      if (replaceSummaries === null) {
        return recordAndAdvance(current, { outcome: "failed", reason: "无法核对旧总结，请重试" });
      }
      if (config.existingSummaryPolicy === "skip") {
        const existingId = await deps.findExistingSummary(current).catch(() => null);
        if (!isRunActive(expectedRunId) || !machine) return false;
        if (existingId) {
          return recordAndAdvance(current, {
            outcome: "skipped",
            reason: "已有总结已跳过",
            conversationId: existingId
          });
        }
      }

      if (getCurrentVideo().signature !== current.signature) {
        return recordAndAdvance(current, { outcome: "failed", reason: "视频已切换，未发送总结请求" });
      }
      if (!current.hasSubtitles) {
        if (current.subtitleFetchState === "error") {
          return recordAndAdvance(current, { outcome: "failed", reason: "字幕抓取失败" });
        }
        if (config.skipNoSubtitle && isSkippableNoSubtitleReason(current.noSubtitleReason)) {
          return recordAndAdvance(current, { outcome: "skipped", reason: "无字幕已跳过" });
        }
        if (!canTriggerOnDemandAsrReason(current.noSubtitleReason)) {
          return recordAndAdvance(current, {
            outcome: "failed",
            reason: resolveFailureReasonText(current.noSubtitleReason, "当前视频无可用字幕")
          });
        }
        const settings: Partial<Settings> = await deps.readSettings().catch(() => ({}));
        if (!isRunActive(expectedRunId) || !machine) return false;
        const skipDecision = shouldSkipNoSubtitleInBatch({
          skipNoSubtitle: config.skipNoSubtitle,
          asrAutoFallback: settings.asrAutoFallback
        });
        if (skipDecision.skip) {
          return recordAndAdvance(current, {
            outcome: "skipped",
            reason:
              skipDecision.reason === "no-subtitle-skipped"
                ? "无字幕已跳过"
                : "手动转写策略，已跳过"
          });
        }

        machine.setStage("transcribing");
        emit(machine.getSnapshot());
        const asrResult = await deps.ensureOnDemandAsr({
          isStillActive: () => isRunActive(expectedRunId),
          ...(runAbortController ? { signal: runAbortController.signal } : {})
        });
        if (!isRunActive(expectedRunId) || !machine) return false;
        if (!asrResult.ok) {
          if (asrResult.status === "manual-only") {
            return recordAndAdvance(current, { outcome: "skipped", reason: "手动转写策略，已跳过" });
          }
          return recordAndAdvance(current, {
            outcome: "failed",
            reason: resolveFailureReasonText(asrResult.reason, "语音转写失败")
          });
        }
        const preAsrSignature = current.signature;
        await deps.syncContext({ forceRefresh: true }).catch(() => false);
        if (!isRunActive(expectedRunId) || !machine) return false;
        current = getCurrentVideo();
        if (preAsrSignature && current.signature && current.signature !== preAsrSignature) {
          return retry ? recordAndAdvance(current, { outcome: "failed", reason: "转写时视频已切换，请重试" }) : true;
        }
        if (!current.hasSubtitles) {
          return recordAndAdvance(current, { outcome: "failed", reason: "转写未生成有效字幕" });
        }
      }

      if (!(await waitWhilePaused(expectedRunId))) return false;
      if (!machine) return false;

      if (getCurrentVideo().signature !== current.signature) {
        return recordAndAdvance(current, { outcome: "failed", reason: "视频已切换，未发送总结请求" });
      }
      machine.setStage("summarizing");
      emit(machine.getSnapshot());

      await deps.startFreshConversation();
      if (!isRunActive(expectedRunId) || !machine) return false;

      const turnResult = await runSummaryTurn({
        expectedRunId,
        prompt: config.prompt,
        ...(replaceSummaries ? { replaceSummaries } : {}),
        expectedClipSignature: current.signature
      });
      if (!isRunActive(expectedRunId) || !machine) return false;
      if (!turnResult.ok || turnResult.stopped) {
        return recordAndAdvance(current, {
          outcome: "failed",
          reason: turnResult.ok ? "总结生成被中断" : turnResult.error || "总结生成失败"
        });
      }
      return recordAndAdvance(current, {
        outcome: "success",
        ...(turnResult.conversationId ? { conversationId: turnResult.conversationId } : {})
      });
    }
  }

  async function maybeAdvanceToNext(
    expectedRunId: number,
    previousSignature: string,
    skippedItemToOpenOnStay?: BatchSummaryItem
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

    const liveVideo = getCurrentVideo();
    if (previousSignature && liveVideo.signature && liveVideo.signature !== previousSignature) {
      return true;
    }

    const openSkippedIfStaying = async (): Promise<void> => {
      if (!skippedItemToOpenOnStay?.conversationId) {
        return;
      }
      await deps
        .openConversation(
          skippedItemToOpenOnStay.conversationId,
          () =>
            !deps.readHostClip().sessionClosed &&
            doesBatchItemMatchVideo(skippedItemToOpenOnStay, getCurrentVideo())
        )
        .catch(() => false);
    };

    const advanceFn = deps.player.advanceToNextVideo;
    if (!advanceFn) {
      await openSkippedIfStaying();
      if (!isRunActive(expectedRunId) || !machine) {
        return false;
      }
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
        await openSkippedIfStaying();
        if (!isRunActive(expectedRunId) || !machine) {
          return false;
        }
        emit(machine.finish("no-next-video"));
        return false;
      }
      const switched = await waitForVideoSwitch({
        expectedRunId,
        previousSignature,
        ...(runAbortController ? { signal: runAbortController.signal } : {})
      });
      if (!isRunActive(expectedRunId) || !machine) {
        return false;
      }
      if (!switched) {
        await openSkippedIfStaying();
        if (!isRunActive(expectedRunId) || !machine) {
          return false;
        }
        emit(machine.finish("advance-timeout"));
        return false;
      }
      return true;
    } finally {
      advancing = false;
    }
  }

  function run(config: BatchSummaryConfig, retry?: BatchRetryPlan, transferred = false): boolean {
    if (snapshot?.status === "running" || snapshot?.status === "paused") {
      return false;
    }
    ensureHostEventsBound();
    clearPendingNavigation();
    runId += 1;
    const currentRunId = runId;
    runAbortController?.abort();
    runAbortController = new AbortController();
    syncAutoAsrSuppression(config.skipNoSubtitle);
    machine = createBatchSummaryStateMachine(config, retry);
    emit(machine.getSnapshot());
    void runLoop(currentRunId, config, Boolean(retry), transferred)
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

  function startRetry(plan: BatchRetryPlan, transferred: boolean): boolean {
    if (!plan.indices.length || plan.indices.some((index, i) =>
      plan.items[index]?.outcome !== "failed" || index <= (plan.indices[i - 1] ?? -1)
    )) return false;
    return run(plan.config, plan, transferred);
  }

  function retry(indices: readonly number[]): boolean {
    if (!snapshot) return false;
    return startRetry({ config: snapshot.config, items: snapshot.items, indices }, false);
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
    clearPendingNavigation();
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
    settlePendingTurn({ ok: false, error: "已手动停止" });
    const finalSnapshot = machine.finish("user-stopped");
    emit(finalSnapshot);
    wakePauseWaiters();
    await Promise.resolve(deps.stopActiveTurn()).catch(() => {});
  }

  function dismiss(): void {
    clearPendingNavigation();
    if (snapshot?.status === "running" || snapshot?.status === "paused") {
      return;
    }
    machine = null;
    emit(null);
  }

  function selectItem(item: BatchSummaryItem): void {
    ensureHostEventsBound();
    const currentVideo = getCurrentVideo();
    const sameVideo = doesBatchItemMatchVideo(item, currentVideo);
    if (sameVideo) {
      clearPendingNavigation();
      if (item.conversationId) {
        const expectedSeq = pendingNavigationSeq;
        void deps.openConversation(
          item.conversationId,
          () => !deps.readHostClip().sessionClosed && pendingNavigationSeq === expectedSeq
        );
      }
      return;
    }

    const safeUrl = resolveSafeVideoNavigationUrl(item.url);
    if (!safeUrl) {
      clearPendingNavigation();
      return;
    }

    let navSeq = 0;
    if (item.conversationId) {
      pendingNavigationSeq += 1;
      navSeq = pendingNavigationSeq;
      pendingNavigation = {
        seq: navSeq,
        item,
        originItem: {
          videoKey: buildBatchVideoKey(currentVideo),
          bvid: String(currentVideo.bvid || ""),
          pageIndex: currentVideo.pageIndex ?? 1,
          url: String(currentVideo.url || "")
        },
        conversationId: item.conversationId,
        leftOrigin: false,
        contextSynced: false
      };
    } else {
      clearPendingNavigation();
    }

    void Promise.resolve(deps.navigateToUrl(safeUrl))
      .then((ok) => {
        if (!ok && navSeq && pendingNavigation?.seq === navSeq) {
          clearPendingNavigation();
        }
      })
      .catch(() => {
        if (navSeq && pendingNavigation?.seq === navSeq) {
          clearPendingNavigation();
        }
      });
  }

  function closeSession(): void {
    clearPendingNavigation();
    void stop();
    dismiss();
    if (suppressAutoAsrActive || deps.isAutoAsrSuppressed?.()) {
      suppressAutoAsrActive = false;
      deps.setAutoAsrSuppressed?.(false);
    }
    unbindHostEventsInternal();
  }

  function isActive(): boolean {
    return snapshot?.status === "running" || snapshot?.status === "paused";
  }

  return {
    start: config => run(config),
    retry,
    resumeRetry: plan => startRetry(plan, true),
    pause,
    resume,
    stop,
    dismiss,
    selectItem,
    clearPendingNavigation,
    handleTurnCommitted,
    handleTurnFailed,
    handleLiveContextSynced,
    bindHostEvents,
    closeSession,
    isActive,
    isAdvancing: () => advancing,
    getSnapshot: () => snapshot
  };
}
