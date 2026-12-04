import { ensureRunActive, isStaleRunError, getErrorMessage, makeStaleRunError } from "../shared/error-helpers.js";
import { logInfo, logWarn } from "../shared/logging.js";
import { state, clipState, registerSubtitleSessionBoundaryHooks } from "../core/state.js";
import type { NoSubtitleReason, SubtitleBodyItem } from "../core/state.js";
import { buildAsrPreviewClipKey } from "../core/reader-transcribing.js";
import { getAsrFailureNotice, reasonFromFailureKind, buildAsrNoSubtitleMessage } from "../core/asr-failure-notice.js";
import { isPlayurlRestrictedError } from "./audio-source.js";
import { notifyReaderPresenter } from "../reader/reader-bus.js";
import { buildChunkPlan, type AudioChunkPlan } from "./chunker.js";
import { createAsrPreviewSessionController } from "./preview-session.js";
import type { AsrProgressiveMergeSnapshot } from "./pipeline.js";
import type { AsrChunkQueuedMeta, AsrChunkRecord } from "./port-session.js";
import { readAsrFailureSummary } from "./protocol.js";
import type { AsrAttemptOutcome, AsrTriggerMode } from "./protocol.js";
import type { AudioStreamSource } from "./offscreen-bridge.page.js";
import { prepareSiteAsrTarget, type YoutubeAudioTrackProber } from "./site-session.js";
import type { BiliContentKind, SiteId } from "../shared/site.js";
import {
  loadSubtitleFromCache,
  findCachedAsrSubtitleTrack,
  clearSubtitleCacheByKey,
  persistAsrSubtitleToCache
} from "../subtitle/cache.js";
import type { TrackIdentity } from "../subtitle/source-key.js";
import {
  ASR_SUBTITLE_TRACK_ID,
  createAsrPseudoTrack,
  upsertAsrPseudoTrack
} from "../subtitle/selection.js";
import { validateSubtitleByDuration } from "../subtitle/duration-validation.js";
import { buildAsrSubtitleLabel } from "../subtitle/labels.js";
import { sleep } from "../shared/utils.js";

const ASR_RUN_RETRIES = 1;
const ASR_RETRY_DELAY_MS = 2000;
const ASR_RETRY_MAX_ELAPSED_MS = 60000;

function isAsrSkipError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "asr-skip";
}

function readErrorFailureKind(error: unknown): unknown {
  return typeof error === "object" && error !== null && "kind" in error ? error.kind : undefined;
}

function noSubtitleReasonFromAsrSkipError(error: unknown): NoSubtitleReason {
  if (typeof error !== "object" || error === null || !("reason" in error)) {
    return null;
  }
  if (error.reason === "asr-disabled" || error.reason === "no-asr-config") {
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

function seedAsrPseudoTrack(sourceLabel: string): void {
  clipState.setSubtitles(
    upsertAsrPseudoTrack(state.clip.subtitles || [], { ...createAsrPseudoTrack(sourceLabel) })
  );
}

export interface AsrSettings {
  asrAutoFallback?: boolean;
  activeAsrProviderId?: string;
  asrLanguage?: string;
}

export interface AsrProviderMeta {
  id: string;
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

export interface AsrPipelineArgs {
  bvid: string;
  cid: string;
  contentKind?: BiliContentKind;
  aid?: string;
  epId?: string;
  expectedDurationSec?: number;
  isPreviewHint?: boolean;
  site?: SiteId;
  trigger?: AsrTriggerMode;
  streamSource?: AudioStreamSource;
  onProgress?: (message: string) => void;
  onChunkPlan?: (plan: AudioChunkPlan) => void;
  onChunkQueued?: (chunk: AsrChunkQueuedMeta) => void;
  onSlicingDone?: (info: { totalChunks: number }) => void;
  onChunkResult?: (
    record: AsrChunkRecord,
    items: SubtitleItem[],
    snapshot?: AsrProgressiveMergeSnapshot
  ) => void;
  signal?: AbortSignal | null;
  onEmptyDiagnostic?: (diagText: string) => void;
  onAttemptOutcome?: (outcome: AsrAttemptOutcome) => void;
}

export interface AsrSharedTranscribeResult {
  body: SubtitleItem[];
  outcome: AsrAttemptOutcome;
}

export interface CreateAsrFallbackDeps {
  getSettings: () => Promise<AsrSettings>;
  loadProviders: () => Promise<AsrProviderMeta[]>;
  setStatus: (message: string) => void;
  acceptSubtitle: (args: AcceptSubtitleArgs) => Promise<unknown>;
  commitNoSubtitle: (args: CommitNoSubtitleArgs) => Promise<unknown>;
  runAsrPipeline: (args: AsrPipelineArgs) => Promise<SubtitleItem[]>;
  broadcastSubtitleStatus: (status: string) => void;
  probeYoutubeAudioTrack?: YoutubeAudioTrackProber;
  sleepFor?: (ms: number) => Promise<void>;
}

export interface ActiveAsrTranscribe {
  promise: Promise<AsrSharedTranscribeResult>;
  sourceLabel: string;
  videoKey: string;
}

export type AsrFallbackOutcome = "skip" | "done" | "empty" | "error";

export interface LoadAsrTrackOptions {
  runId: number;
  allowTranscribe?: boolean;
  force?: boolean;
  sourceLabel?: string;
  fallbackBody?: SubtitleItem[];
}

export interface AsrFallback {
  maybeRunAsrFallback: (args: { runId: number }) => Promise<AsrFallbackOutcome>;
  loadAsrTrack: (args: LoadAsrTrackOptions) => Promise<AsrFallbackOutcome>;
  awaitActiveAsrTranscribe: (args: { runId: number; bvid: string; cid: string }) => Promise<void>;
  hasActiveAsrTranscribe: (args: { bvid: string; cid: string }) => boolean;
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
    sleepFor = sleep
  } = deps;

  const activeAsrTranscribes = new Map<string, ActiveAsrTranscribe>();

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
    videoKey,
    cacheKey,
    identity,
    sourceLabel,
    providerType,
    isStale,
    statusMessage,
    recordNoSubtitleReason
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
    videoKey: string;
    cacheKey: string;
    identity: TrackIdentity;
    sourceLabel: string;
    providerType?: string;
    isStale: () => boolean;
    statusMessage: string;
    recordNoSubtitleReason: boolean;
  }): Promise<"done" | "empty"> {
    setStatus(statusMessage);
    broadcastSubtitleStatus("asr-transcribing");

    const active = activeAsrTranscribes.get(cacheKey);
    if (active) {
      const shared = await active.promise;
      const sharedBody = shared.body;
      if (!Array.isArray(sharedBody) || sharedBody.length === 0) {
        if (isStale()) {
          throw makeStaleRunError();
        }
        if (recordNoSubtitleReason) {
          const { reason, detail } = classifyEmptyOutcome(shared.outcome);
          setNoSubtitleReasonWithDetail(reason, detail);
        }
        return "empty";
      }
      return finishAsrFallback({ runId, body: sharedBody, sourceLabel });
    }

    let emptyDiag = "";
    const clipKey = buildAsrPreviewClipKey({ site, bvid, cid });
    const initialPlan = providerType ? buildChunkPlan(providerType) : undefined;
    const isRunCurrent = (): boolean => !isStale() && state.clip.fetchRunId === runId;

    const runAttempt = async (): Promise<{ body: SubtitleItem[]; outcome: AsrAttemptOutcome }> => {
      emptyDiag = "";
      let outcome: AsrAttemptOutcome = { totalChunks: 0, failedChunks: 0, elapsedMs: 0 };
      const previewDetachController = new AbortController();
      const previewController = createAsrPreviewSessionController({
        runId,
        clipKey,
        ...(initialPlan !== undefined ? { plan: initialPlan } : {}),
        sourceLabel,
        signal: previewDetachController.signal,
        isActive: isRunCurrent,
        onUpdate: () => {
          notifyReaderPresenter({ kind: "asr-preview-updated" });
        }
      });
      const unbindBoundary = registerSubtitleSessionBoundaryHooks({
        onAbortAndClear: (snapshot) => {
          if (snapshot.reason === "processing-switch") {
            return;
          }
          previewDetachController.abort();
          previewController.clearIfCurrent();
        }
      });
      const onProgress = (msg: string) => {
        if (!previewDetachController.signal.aborted && isRunCurrent()) {
          setStatus(msg);
        }
      };
      try {
        const rawBody = await runAsrPipeline({
          bvid,
          cid,
          ...(contentKind !== undefined ? { contentKind } : {}),
          ...(aid ? { aid } : {}),
          ...(epId ? { epId } : {}),
          ...(expectedDurationSec && expectedDurationSec > 0 ? { expectedDurationSec } : {}),
          ...(isPreviewHint ? { isPreviewHint: true } : {}),
          site,
          trigger,
          onProgress,
          onChunkPlan: previewController.onChunkPlan,
          onChunkQueued: previewController.onChunkQueued,
          onSlicingDone: previewController.onSlicingDone,
          onChunkResult: previewController.onChunkResult,
          onEmptyDiagnostic: (diagText) => {
            emptyDiag = diagText;
          },
          onAttemptOutcome: (o) => {
            outcome = o;
          }
        });
        const body = Array.isArray(rawBody) ? rawBody : [];
        if (body.length === 0) {
          previewController.clearIfCurrent();
        } else if (!isPreviewHint) {
          const saveResult = await persistAsrSubtitleToCache({ bvid, cid, site, identity, body });
          if (saveResult && saveResult.ok === false) {
            logWarn("[BILISCRIPT] 语音识别结果已生成，但本地缓存写入失败（已自动清理旧缓存仍失败），仅本次会话有效。");
          }
        }
        return { body, outcome };
      } catch (error) {
        previewController.clearIfCurrent();
        throw error;
      } finally {
        unbindBoundary();
      }
    };

    const transcribePromise = (async () => {
      try {
        let outcome: AsrAttemptOutcome = { totalChunks: 0, failedChunks: 0, elapsedMs: 0 };
        let body: SubtitleItem[] = [];
        for (let attemptNo = 0; attemptNo <= ASR_RUN_RETRIES; attemptNo += 1) {
          const attempt = await runAttempt();
          body = attempt.body;
          outcome = attempt.outcome;
          const canRetry =
            body.length === 0 &&
            Number(outcome.failedChunks) > 0 &&
            Number(outcome.elapsedMs) < ASR_RETRY_MAX_ELAPSED_MS &&
            !isStale() &&
            attemptNo < ASR_RUN_RETRIES;
          if (!canRetry) {
            break;
          }
          setStatus("语音识别失败，正在自动重试…");
          await sleepFor(ASR_RETRY_DELAY_MS);
        }
        return { body, outcome };
      } finally {
        activeAsrTranscribes.delete(cacheKey);
      }
    })();
    activeAsrTranscribes.set(cacheKey, { promise: transcribePromise, sourceLabel, videoKey });

    const { body, outcome } = await transcribePromise;

    if (!Array.isArray(body) || body.length === 0) {
      if (isStale()) {
        logInfo("[BILISCRIPT] asr transcribe finished empty after video switch; terminal broadcast only", {
          bvid,
          cid,
          ...(emptyDiag ? { diagnostic: emptyDiag } : {})
        });
        broadcastSubtitleStatus("asr-done");
        throw makeStaleRunError();
      }
      if (recordNoSubtitleReason) {
        const { reason, detail } = classifyEmptyOutcome(outcome);
        setNoSubtitleReasonWithDetail(reason, detail);
      }
      broadcastSubtitleStatus("asr-done");
      return "empty";
    }

    if (isStale()) {
      logInfo("[BILISCRIPT] asr transcribe finished after video switch; result cached, UI deferred", {
        bvid,
        cid,
        itemCount: body.length
      });
      broadcastSubtitleStatus("asr-done");
      return "done";
    }

    return finishAsrFallback({ runId, body, sourceLabel });
  }

  async function maybeRunAsrFallback({ runId }: { runId: number }): Promise<AsrFallbackOutcome> {
    let bvid = "";
    let cid = "";
    let isStale: () => boolean = () => false;
    try {
      ensureRunActive(runId, state.clip.fetchRunId);

      const settings = state.settings || (await getSettings());
      const enabled = settings.asrAutoFallback === true;
      if (!enabled) {
        setNoSubtitleReasonWithDetail("asr-disabled", "");
        return "skip";
      }

      const site = state.clip.site;
      bvid = state.clip.bvid;
      cid = state.clip.cid;
      const videoKey = `${bvid}|${cid}`;
      isStale = () => `${state.clip.bvid}|${state.clip.cid}` !== videoKey;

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
      ensureRunActive(runId, state.clip.fetchRunId);
      if (!target.runtime.activeProvider || !target.identity || !target.cacheKey) {
        setNoSubtitleReasonWithDetail("no-asr-config", "");
        return "skip";
      }
      const { identity, cacheKey, sourceLabel } = target;

      const cachedBody = await loadSubtitleFromCache(cacheKey);
      ensureRunActive(runId, state.clip.fetchRunId);
      if (cachedBody && Array.isArray(cachedBody) && cachedBody.length > 0) {
        const cachedCheck = validateSubtitleByDuration(cachedBody, state.clip.videoDuration);
        if (cachedCheck.ok) {
          seedAsrPseudoTrack(sourceLabel);
          await acceptSubtitle({
            body: cachedBody,
            selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
            selectedSubtitleUrl: "",
            selectedSubtitleLang: sourceLabel
          });
          setStatus("语音识别完成（缓存命中）。");
          return "done";
        }
        logWarn("[BILISCRIPT] cached asr subtitle duration mismatch, clearing cache", {
          cacheKey,
          reason: cachedCheck.reason
        });
        await clearSubtitleCacheByKey(cacheKey);
        ensureRunActive(runId, state.clip.fetchRunId);
      }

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
        trigger: "auto",
        videoKey,
        cacheKey,
        identity,
        sourceLabel,
        ...(target.runtime.activeProvider.type ? { providerType: target.runtime.activeProvider.type } : {}),
        isStale,
        statusMessage: "无字幕轨，正在使用语音转写生成字幕…",
        recordNoSubtitleReason: true
      });
    } catch (error) {
      if (isStaleRunError(error)) {
        throw error;
      }
      if (isStale()) {
        const phase = isAsrSkipError(error) ? "asr-done" : "asr-failed";
        logWarn("[BILISCRIPT] asr transcribe failed after video switch; terminal broadcast only", {
          bvid,
          cid,
          phase,
          message: getErrorMessage(error)
        });
        broadcastSubtitleStatus(phase);
        throw makeStaleRunError();
      }
      if (isAsrSkipError(error)) {
        broadcastSubtitleStatus("asr-done");
        setNoSubtitleReasonWithDetail(noSubtitleReasonFromAsrSkipError(error), "");
        return "skip";
      }
      if (isPlayurlRestrictedError(error)) {
        const reason = error.noSubtitleReason;
        logWarn("[BILISCRIPT] asr fallback blocked by playurl access restriction", {
          bvid,
          cid,
          reason,
          restriction: error.reason,
          message: getErrorMessage(error)
        });
        setNoSubtitleReasonWithDetail(reason, "");
        broadcastSubtitleStatus("asr-failed");
        await commitNoSubtitle({ noSubtitleReason: reason });
        return "error";
      }
      const failureKind = readErrorFailureKind(error);
      const reason = reasonFromFailureKind(failureKind);
      logWarn("[BILISCRIPT] asr fallback failed", {
        bvid,
        cid,
        reason,
        kind: failureKind,
        message: getErrorMessage(error)
      });
      setNoSubtitleReasonWithDetail(reason, "");
      broadcastSubtitleStatus("asr-failed");
      await commitNoSubtitle({ noSubtitleReason: reason });
      return "error";
    }
  }

  async function loadAsrTrack({
    runId,
    allowTranscribe = true,
    force = false,
    sourceLabel: requestedLabel,
    fallbackBody
  }: LoadAsrTrackOptions): Promise<AsrFallbackOutcome> {
    let bvid = "";
    let cid = "";
    let isStale: () => boolean = () => false;
    try {
      ensureRunActive(runId, state.clip.fetchRunId);

      const settings = state.settings || (await getSettings());
      ensureRunActive(runId, state.clip.fetchRunId);

      const site = state.clip.site;
      bvid = state.clip.bvid;
      cid = state.clip.cid;
      const videoKey = `${bvid}|${cid}`;
      isStale = () => `${state.clip.bvid}|${state.clip.cid}` !== videoKey;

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
      ensureRunActive(runId, state.clip.fetchRunId);

      const activeProvider = target.runtime.activeProvider;
      const language = target.runtime.asrLanguage;
      const defaultLabel = String(requestedLabel || "").trim() || target.sourceLabel;
      const audioTrackId = target.audioTrackId;
      const preferredIdentity = target.identity;
      const preferredCacheKey = target.cacheKey || undefined;

      const cachedRecord = force
        ? null
        : await findCachedAsrSubtitleTrack({
            bvid,
            cid,
            site,
            ...(preferredCacheKey !== undefined ? { preferredCacheKey } : {}),
            ...(audioTrackId ? { audioTrackId } : {})
          });
      ensureRunActive(runId, state.clip.fetchRunId);
      if (cachedRecord && cachedRecord.body.length > 0) {
        const cachedCheck = validateSubtitleByDuration(cachedRecord.body, state.clip.videoDuration);
        if (cachedCheck.ok) {
          const label =
            String(requestedLabel || "").trim() ||
            buildAsrSubtitleLabel(cachedRecord.lang || language);
          seedAsrPseudoTrack(label);
          await acceptSubtitle({
            body: cachedRecord.body,
            selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
            selectedSubtitleUrl: "",
            selectedSubtitleLang: label
          });
          setStatus("语音识别完成（缓存命中）。");
          return "done";
        }
        logWarn("[BILISCRIPT] cached asr subtitle duration mismatch, clearing cache", {
          cacheKey: cachedRecord.cacheKey,
          reason: cachedCheck.reason
        });
        await clearSubtitleCacheByKey(cachedRecord.cacheKey);
        ensureRunActive(runId, state.clip.fetchRunId);
      }

      if (!force && Array.isArray(fallbackBody) && fallbackBody.length > 0) {
        const fallbackCheck = validateSubtitleByDuration(fallbackBody, state.clip.videoDuration);
        if (fallbackCheck.ok) {
          seedAsrPseudoTrack(defaultLabel);
          await acceptSubtitle({
            body: fallbackBody,
            selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
            selectedSubtitleUrl: "",
            selectedSubtitleLang: defaultLabel
          });
          return "done";
        }
      }

      if (!allowTranscribe || !activeProvider || !preferredIdentity || !preferredCacheKey) {
        return "skip";
      }

      if (force && Array.isArray(state.clip.subtitleBody) && state.clip.subtitleBody.length > 0) {
        clipState.setSubtitleBody([]);
      }
      if (force) {
        clipState.setAsrPreviewSession(null);
      }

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
        videoKey,
        cacheKey: preferredCacheKey,
        identity: preferredIdentity,
        sourceLabel: defaultLabel,
        ...(activeProvider.type ? { providerType: activeProvider.type } : {}),
        isStale,
        statusMessage: "正在使用语音转写生成字幕…",
        recordNoSubtitleReason: force
      });
      if (force && outcome === "empty" && !isStale()) {
        await commitNoSubtitle({ noSubtitleReason: clipState.noSubtitleReason });
      }
      return outcome;
    } catch (error) {
      if (isStaleRunError(error)) {
        throw error;
      }
      if (isStale()) {
        const phase = isAsrSkipError(error) ? "asr-done" : "asr-failed";
        logWarn("[BILISCRIPT] asr track load failed after video switch; terminal broadcast only", {
          bvid,
          cid,
          phase,
          message: getErrorMessage(error)
        });
        broadcastSubtitleStatus(phase);
        throw makeStaleRunError();
      }
      if (isAsrSkipError(error)) {
        if (force) {
          const skipReason = noSubtitleReasonFromAsrSkipError(error);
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
        logWarn("[BILISCRIPT] asr track load blocked by playurl access restriction", {
          bvid,
          cid,
          reason,
          restriction: error.reason,
          message: getErrorMessage(error)
        });
        setNoSubtitleReasonWithDetail(reason, "");
        broadcastSubtitleStatus("asr-failed");
        return "error";
      }
      const failureKind = readErrorFailureKind(error);
      const reason = reasonFromFailureKind(failureKind);
      logWarn("[BILISCRIPT] asr track load failed", {
        bvid,
        cid,
        reason,
        kind: failureKind,
        message: getErrorMessage(error)
      });
      if (force) {
        setNoSubtitleReasonWithDetail(reason, "");
        broadcastSubtitleStatus("asr-failed");
        await commitNoSubtitle({ noSubtitleReason: reason });
      } else {
        broadcastSubtitleStatus("asr-failed");
      }
      return "error";
    }
  }

  async function awaitActiveAsrTranscribe({ runId, bvid, cid }: { runId: number; bvid: string; cid: string }): Promise<void> {
    const videoKey = `${bvid}|${cid}`;
    let active: ActiveAsrTranscribe | null = null;
    for (const entry of activeAsrTranscribes.values()) {
      if (entry.videoKey === videoKey) {
        active = entry;
        break;
      }
    }
    if (!active) {
      return;
    }
    try {
      const shared = await active.promise;
      const sharedBody = shared.body;
      if (!Array.isArray(sharedBody) || sharedBody.length === 0) {
        const { reason, detail } = classifyEmptyOutcome(shared.outcome);
        setNoSubtitleReasonWithDetail(reason, detail);
        const failure = readAsrFailureSummary(shared.outcome);
        setStatus(buildAsrNoSubtitleMessage("status-line", reason, {
          ...(failure?.status !== undefined ? { status: failure.status } : {}),
          ...(failure?.detail !== undefined ? { detail: failure.detail } : {})
        }));
        broadcastSubtitleStatus("asr-done");
        return;
      }
      await finishAsrFallback({ runId, body: sharedBody, sourceLabel: active.sourceLabel });
    } catch {
    }
  }

  async function finishAsrFallback({ runId, body, sourceLabel }: { runId: number; body: SubtitleItem[]; sourceLabel: string }): Promise<"done"> {
    ensureRunActive(runId, state.clip.fetchRunId);
    seedAsrPseudoTrack(sourceLabel);
    await acceptSubtitle({
      body,
      selectedSubtitleId: ASR_SUBTITLE_TRACK_ID,
      selectedSubtitleUrl: "",
      selectedSubtitleLang: sourceLabel
    });
    setStatus(`语音识别完成，已生成 ${body.length} 条字幕。`);
    broadcastSubtitleStatus("asr-done");
    return "done";
  }

  function hasActiveAsrTranscribe({ bvid, cid }: { bvid: string; cid: string }): boolean {
    const videoKey = `${bvid}|${cid}`;
    for (const entry of activeAsrTranscribes.values()) {
      if (entry.videoKey === videoKey) {
        return true;
      }
    }
    return false;
  }

  return { maybeRunAsrFallback, loadAsrTrack, awaitActiveAsrTranscribe, hasActiveAsrTranscribe };
}
