import { state, clipState } from "@biliscript/reader/state/page-state";
import type { L1VideoIndexCacheRecord } from "@biliscript/core/ai/long-video-hybrid-types";
import type { ProbeChromeTranslatorAvailabilityFn } from "../ai/subtitle-translate-fallback.js";
import type { SubtitleTranslateProviderResolution } from "../ai/subtitle-translate-config.js";
import { getSiteRuntimeVideoElement } from "../core/site-video-probe.js";
import { getSidePanelBridgeRuntime } from "../shared/side-panel-runtime-hooks.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { trackDiagnostic } from "../shared/diagnostics.js";
import { createSubtitleChunkScheduler } from "./chunk-scheduler.js";
import { clearTranslatedSubtitleCache } from "./cache.js";
import { slot } from "./slot.js";
import {
  readCachedL1VideoIndex,
  resolveRuntimeSubtitleContext,
  type SubtitleTranslatePromptContext
} from "../ai/subtitle-context.js";
import {
  createTranslatedTrackSession,
  isUsableSubtitleItem,
  resolveTranslatedTrackSource,
  type ResolveTranslationProtocolFn,
  type TranslateTrackFn,
  type TranslatedTrackPrimaryChunk
} from "./translated-track-session.js";

export interface AsrTranslationProgress {
  total: number;
  done: number;
  failed: number;
}

export interface AsrTranslationDeps {
  resolveProvider?: () => Promise<SubtitleTranslateProviderResolution>;
  translateTrack?: TranslateTrackFn;
  resolveProtocolMode?: ResolveTranslationProtocolFn;
  probeChromeAvailability?: ProbeChromeTranslatorAvailabilityFn;
  rateLimitBaseDelayMs?: number;
  backgroundJitterRangeMs?: readonly [number, number];
}

export interface AsrTranslationArgs {
  mode: "cache-only" | "translate";
  targetLang: string;
  forceRefresh?: boolean;
  runId?: number;
  signal?: AbortSignal | null;
  onProgress?: (progress: AsrTranslationProgress) => void;
  onNotice?: (text: string) => void;
  isStale?: () => boolean;
  deps?: AsrTranslationDeps;
}

export interface AsrTranslationResult {
  kind: "done" | "pending" | "aborted";
  total: number;
  done: number;
  failed: number;
}

function markSecondaryTranslationFailed(trackId: string): void {
  slot.markSecondaryError({ id: trackId, url: "" });
}

export async function ensureAsrSecondarySubtitle(
  args: AsrTranslationArgs
): Promise<AsrTranslationResult> {
  const diagnostic = trackDiagnostic("translation", "model");
  try {
    return await translate(args, diagnostic);
  } catch (error) {
    if (args.mode === "translate" && !args.signal?.aborted && !args.isStale?.()) diagnostic.finish("failed", error);
    throw error;
  }
}

async function translate(
  args: AsrTranslationArgs,
  diagnostic: ReturnType<typeof trackDiagnostic>
): Promise<AsrTranslationResult> {
  const targetLang = String(args.targetLang || "").trim();
  const runId = args.runId;
  const initialAcquisitionVersion = clipState.acquisitionVersion;
  const initialProcessingVersion = clipState.processingVersion;
  const body = state.clip.subtitleBody || [];
  const usableBody = body.filter(isUsableSubtitleItem);

  const selectedId = String(state.clip.selectedSubtitleId || "").trim();
  const selectedUrl = String(state.clip.selectedSubtitleUrl || "").trim();
  const selectedLang = String(state.clip.selectedSubtitleLang || "").trim();
  const bvid = state.clip.bvid;
  const cid = state.clip.cid;

  const isStale = () =>
    args.signal?.aborted === true ||
    (runId !== undefined && runId !== clipState.fetchRunId) ||
    clipState.acquisitionVersion !== initialAcquisitionVersion ||
    clipState.processingVersion !== initialProcessingVersion ||
    state.clip.bvid !== bvid ||
    state.clip.cid !== cid ||
    String(state.clip.selectedSubtitleId || "").trim() !== selectedId ||
    String(state.clip.selectedSubtitleUrl || "").trim() !== selectedUrl ||
    args.isStale?.() === true;

  const sourceSpec = resolveTranslatedTrackSource(
    {
      tracks: state.clip.subtitles,
      selectedSubtitleId: selectedId,
      selectedSubtitleUrl: selectedUrl,
      selectedSubtitleLang: selectedLang
    },
    targetLang
  );

  const session = createTranslatedTrackSession({
    bvid,
    cid,
    ...(runId !== undefined ? { runId } : {}),
    primaryItems: usableBody,
    source: sourceSpec,
    isStale
  }, { onRetry: diagnostic.onRetry });

  const chunks = session.getPrimaryChunks();
  if (chunks.length === 0) {
    return { kind: "done", total: 0, done: 0, failed: 0 };
  }

  if (args.forceRefresh) {
    await clearTranslatedSubtitleCache({
      bvid,
      cid,
      sourceTrackKey: session.sourceKey,
      targetLang: session.canonicalTargetLang,
      site: state.clip.site
    });
    if (isStale()) {
      return { kind: "aborted", total: chunks.length, done: 0, failed: 0 };
    }
  }

  let l1Index: L1VideoIndexCacheRecord | null = null;
  let baseContext: SubtitleTranslatePromptContext | undefined;
  let primaryProviderRes: SubtitleTranslateProviderResolution | null = null;
  let loadedTranslateModule: typeof import("../ai/subtitle-translate.js") | null = null;

  const hydrated = await session.hydrate({
    mode: args.mode,
    acceptOnHit: true,
    ...(args.forceRefresh ? { forceRefresh: true } : {}),
    protocolItems: body,
    loadTranslator: async () => {
      const [translateModule, cachedL1] = await Promise.all([
        import("../ai/subtitle-translate.js"),
        readCachedL1VideoIndex(state.clip)
      ]);
      loadedTranslateModule = translateModule;
      l1Index = cachedL1;
      baseContext = await resolveRuntimeSubtitleContext({ l1Index: cachedL1 });
      const resolveProvider = args.deps?.resolveProvider ?? translateModule.resolveSubtitleTranslateProvider;
      primaryProviderRes = await resolveProvider().catch(() => null);
      if (primaryProviderRes) diagnostic.useProvider(primaryProviderRes);
      const glossary = baseContext?.glossary ?? state.settings?.subtitleTranslateGlossary;
      const isChromePrimary =
        primaryProviderRes !== null && translateModule.isChromeTranslatorProvider(primaryProviderRes.provider);
      return {
        ...(primaryProviderRes?.model !== undefined ? { model: primaryProviderRes.model } : {}),
        ...(isChromePrimary ? { protocolMode: "cc-json" as const } : {}),
        ...(glossary !== undefined ? { glossary } : {}),
        resolveProtocolMode:
          args.deps?.resolveProtocolMode ?? translateModule.resolveSubtitleTranslateProtocolMode,
        translateTrack: args.deps?.translateTrack ?? translateModule.translateSubtitleTrack,
        protocolItems: body
      };
    }
  });

  const report = (done: number, failed: number) =>
    args.onProgress?.({ total: chunks.length, done, failed });

  if (hydrated.status === "aborted") {
    return { kind: "aborted", total: chunks.length, done: hydrated.doneChunks, failed: 0 };
  }
  if (hydrated.status === "ready") {
    report(chunks.length, 0);
    return { kind: "done", total: chunks.length, done: chunks.length, failed: 0 };
  }
  if (args.mode === "cache-only") {
    report(hydrated.doneChunks, 0);
    return {
      kind: "pending",
      total: chunks.length,
      done: hydrated.doneChunks,
      failed: 0
    };
  }

  const translateHelpers = loadedTranslateModule ?? (await import("../ai/subtitle-translate.js"));
  const fallbackController = primaryProviderRes
    ? translateHelpers.createRuntimeSubtitleFallbackController({
        initialProvider: primaryProviderRes,
        ...(args.onNotice !== undefined ? { onNotice: args.onNotice } : {}),
        ...(args.deps?.probeChromeAvailability !== undefined
          ? { probeChromeAvailability: args.deps.probeChromeAvailability }
          : {})
      })
    : null;

  let done = hydrated.doneChunks;
  let failed = 0;
  let firstFatalError: unknown = null;
  let failure: unknown;
  report(done, failed);

  const bridge = getSidePanelBridgeRuntime();
  const runtimeVideo = bridge ? null : getSiteRuntimeVideoElement();
  const scheduler = createSubtitleChunkScheduler<TranslatedTrackPrimaryChunk>({
    chunks: hydrated.pendingChunks.map((chunk) => ({
      index: chunk.index,
      startSec: chunk.startSec,
      endSec: chunk.endSec,
      payload: chunk
    })),
    video: runtimeVideo,
    getCurrentTimeSec: () => {
      const activeBridge = getSidePanelBridgeRuntime();
      if (activeBridge) {
        return activeBridge.getPlaybackState().currentTime;
      }
      return getSiteRuntimeVideoElement()?.currentTime ?? 0;
    },
    preloadWindowSec: 90,
    maxConcurrency: 2,
    firstScreenSolo: true,
    fillBackground: true,
    backgroundJitterRangeMs: args.deps?.backgroundJitterRangeMs ?? [300, 600],
    maxRateLimitRetries: 2,
    rateLimitBaseDelayMs: args.deps?.rateLimitBaseDelayMs ?? 250,
    pauseTimeoutMs: 0,
    ...(args.signal !== undefined ? { signal: args.signal } : {}),
    runChunk: async (scheduled, chunkSignal, meta) => {
      if (meta.rateLimitAttempts > 0) diagnostic.onRetry(429);
      const chunk = scheduled.payload;
      if (!chunk) {
        return;
      }
      for (;;) {
        if (isStale()) {
          scheduler.stop();
          return;
        }
        if (session.isChunkDone(chunk.index)) {
          return;
        }
        const activeProvider = fallbackController?.getActiveProvider();
        try {
          const res = await session.translateChunk({
            chunkIndex: chunk.index,
            chunkFromSec: chunk.startSec,
            chunkToSec: chunk.endSec,
            items: chunk.items,
            l1Index,
            ...(baseContext !== undefined ? { baseContext } : {}),
            ...(activeProvider !== undefined ? { providerResolution: activeProvider } : {}),
            signal: chunkSignal
          });
          if (res.status === "aborted") {
            scheduler.stop();
            return;
          }
          if (res.status === "incomplete") {
            failed += 1;
            report(done, failed);
            return;
          }
          if (res.items.length > 0) {
            done += 1;
          }
          report(done, failed);
          return;
        } catch (error) {
          if (isStale() || translateHelpers.isAbortLikeError(error, chunkSignal)) {
            throw error;
          }
          if (
            translateHelpers.isHttp429Error(error) &&
            meta.rateLimitAttempts < meta.maxRateLimitRetries
          ) {
            throw error;
          }
          if (!fallbackController || !activeProvider) {
            throw error;
          }
          const nextProvider = await fallbackController.handleChunkError({
            error,
            failedProvider: activeProvider,
            hasPrimaryCommittedCues: session.hasCommittedSecondaryCues(),
            items: chunk.items,
            targetLang,
            ...(!sourceSpec.isAsrSource
              ? {
                  ...(sourceSpec.trackLan !== undefined ? { trackLan: sourceSpec.trackLan } : {}),
                  ...(sourceSpec.selectedSubtitleLang
                    ? { selectedSubtitleLang: sourceSpec.selectedSubtitleLang }
                    : {})
                }
              : {}),
            signal: chunkSignal,
            onSwitch: async ({ toProvider, isMidTrack }) => {
              if (isMidTrack) {
                session.lockPersistenceForMixedFallback();
              } else {
                const switched = await session.switchToFullTrackFallback({
                  model: toProvider.model,
                  ...(translateHelpers.isChromeTranslatorProvider(toProvider.provider)
                    ? { protocolMode: "cc-json" as const }
                    : {}),
                  protocolItems: body,
                  acceptOnHit: true
                });
                if (switched.cacheHit) {
                  done = Math.max(done, switched.doneChunks);
                  report(done, failed);
                }
              }
            }
          });
          if (nextProvider) {
            diagnostic.onRetry(error);
            continue;
          }
          throw error;
        }
      }
    },
    onChunkError: (scheduled, error) => {
      if (isStale()) {
        scheduler.stop();
        return;
      }
      failed += 1;
      failure = error;
      const hasCommitted = session.hasCommittedSecondaryCues();
      const activeProvider = fallbackController?.getActiveProvider() ?? primaryProviderRes;
      if (activeProvider) diagnostic.useProvider(activeProvider);
      const isTerminalFailure =
        translateHelpers.isFatalSubtitleTranslateConfigError(error, hasCommitted) ||
        (!hasCommitted &&
          activeProvider !== null &&
          translateHelpers.isIndexTranslateProvider(activeProvider.provider));
      if (isTerminalFailure) {
        if (firstFatalError === null) {
          firstFatalError = error;
        }
        scheduler.stop();
      }
      logWarn("[BILISCRIPT] failed to translate subtitle chunk", {
        bvid,
        cid,
        targetLang,
        start: scheduled.payload?.startSec ?? scheduled.startSec,
        error
      });
      report(done, failed);
    }
  });

  scheduler.start();
  await scheduler.waitForIdle();
  await session.flush();

  if (isStale()) {
    return { kind: "aborted", total: chunks.length, done, failed };
  }

  const hasTranslation = session.getSecondaryItems().length > 0;
  if (failed) diagnostic.finish(hasTranslation ? "partial" : "failed", firstFatalError ?? failure);
  else diagnostic.finish("done");
  if (!hasTranslation) {
    markSecondaryTranslationFailed(session.slotId);
    if (firstFatalError !== null) {
      throw firstFatalError;
    }
  }
  return { kind: "done", total: chunks.length, done, failed };
}
