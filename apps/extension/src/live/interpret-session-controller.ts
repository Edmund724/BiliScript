import { getRuntimeVideoElement } from "../bilibili/video-probe.js";
import { computeCurrentClipSignature } from "../bilibili/video-id-shared.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { getSiteCapabilities, type SiteId } from "@biliscript/reader/shared/site";
import { isYoutubeShortsPage } from "../youtube/broadcast-phase.js";
import { createDisposableContext } from "../shared/disposable-context.js";
import { getYoutubeTranslationLanguages } from "@biliscript/core/subtitle/youtube-tlang";
import { DEFAULT_SETTINGS, type KnownSettings } from "@biliscript/core/settings/defaults";
import { normalizeSubtitleSegmentationStrategy } from "@biliscript/core/settings/validators";
import { getSettings } from "../core/runtime.js";
import { state, clipState, registerSubtitleSessionBoundaryHooks } from "@biliscript/reader/state/page-state";
import type { SubtitleBodyItem } from "@biliscript/reader/state/page-state";
import { findActiveSubtitleIndexInItems } from "../subtitle/core.js";
import { acceptSubtitle } from "../subtitle/commit.js";
import {
  clearTranslatedSubtitleCache,
  flushSubtitleCache,
  loadSubtitleFromCache,
  persistAsrSubtitleToCache,
  saveSubtitleToCache
} from "../subtitle/cache.js";
import type { TrackIdentity } from "@biliscript/core/subtitle/source-key";
import { ensureSummarizeChain } from "../subtitle/lazy.js";
import {
  buildBilingualVideoKey,
  formatYoutubeOfficialFallbackNotice,
  resolveBilingualPlan,
  resolveMainTrackSourceLan,
  resolveNativeSecondaryPartner
} from "@biliscript/core/subtitle/bilingual-policy";
import { segmentSubtitles } from "@biliscript/core/subtitle/segmentation";
import {
  ASR_SUBTITLE_TRACK_ID,
  canUseNativeBilingualPair,
  createAsrPseudoTrack,
  findManualForeignTrackForAiRefine,
  findTrackByRef,
  getLangFamily,
  isAsrSubtitleTrack,
  isLoadableNativeTrack,
  isPlatformAutoTrack,
  isSameLangFamily,
  resolveAsrTrackLan,
  resolveTargetLang,
  resolveTrackTarget,
  sortSubtitleBodyByFrom,
  upsertAsrPseudoTrack
} from "@biliscript/core/subtitle/selection";
import {
  TRANSLATION_CHUNK_SEC,
  createTranslatedTrackSession,
  resolveTranslatedTrackSource,
  type TranslatedTrackSession,
  type TranslatedTrackSourceSpec
} from "../subtitle/translated-track-session.js";
import {
  normalizeInterpretDisplayMode,
  normalizeLiveInterpretTargetLang,
  type InterpretSubtitleDisplayMode,
  type LiveInterpretTargetLang
} from "@biliscript/core/settings/interpret-subtitle-preferences";
import type { RunAsrPipelineArgs } from "../asr/pipeline.js";
import { normalizeAsrVideoMetadata } from "../asr/protocol.js";
import { incompleteAsrNotice } from "../asr/partial.js";
import {
  buildChunkPlan,
  estimateChunkIndexAtTime,
  type AudioChunkPlan
} from "@biliscript/core/asr/chunker";
import { loadActiveAsrFallback } from "../asr/active-fallback.js";
import { confirmSiliconFlowManualTranscribeIfNeeded } from "../asr/asr-trigger.js";
import { resolveActiveAsrRuntimeState, type AsrProviderListEntry } from "../asr/asr-setup.js";
import { shouldAutoTranscribeOnDemand } from "@biliscript/core/settings/validators";
import { prepareSiteAsrTarget, type YoutubeAudioTrackProber } from "../asr/site-session.js";
import { buildAsrSubtitleLabel, resolveSubtitleTrackLabel } from "@biliscript/core/subtitle/labels";
import type { translateSubtitleTrack } from "../ai/subtitle-translate.js";
import { readCachedL1VideoIndex } from "../ai/subtitle-context.js";
import type { L1VideoIndexCacheRecord } from "@biliscript/core/ai/long-video-hybrid-types";
import {
  isChromeTranslatorProvider,
  resolveSubtitleTranslateProvider,
  type SubtitleTranslateProviderResolution
} from "../ai/subtitle-translate-config.js";
import type { RuntimeSubtitleFallbackController } from "../ai/subtitle-translate-fallback.js";
import { createLazyLoader } from "@biliscript/reader/shared/lazy-import";
import {
  createSubtitleChunkScheduler,
  PAUSE_TIMEOUT_MS,
  type SubtitleChunkRunMeta,
  type SubtitleChunkScheduler
} from "../subtitle/chunk-scheduler.js";
import { confirmDialog, type ConfirmDialogOptions } from "@biliscript/reader/ui/confirm-dialog";

const asrPipelineLoader = createLazyLoader(() => import("../asr/pipeline.js"));
const subtitleTranslateLoader = createLazyLoader(() => import("../ai/subtitle-translate.js"));

export type InterpretSessionState = "idle" | "connecting" | "connected";
export type InterpretSessionKind = "idle" | "asr" | "native-pair" | "native-single" | "cc-translate";
export type InterpretAvailability = { ok: true } | { ok: false; error: string };
export type InterpretAiRefineMode = "off" | "manual-refine" | "foreign-refine";

export interface InterpretNativeTrackOption {
  id: string;
  lan: string;
  label: string;
  isAuto: boolean;
}

export type InterpretModeIntent =
  | "off"
  | "native-bilingual"
  | { kind: "asr-single" }
  | { kind: "native-single"; trackId?: string }
  | { kind: "native-bilingual"; primaryTrackId?: string; secondaryTrackId?: string }
  | { kind: "ai-refine"; refineMode: "manual-refine" | "foreign-refine" }
  | {
      kind: "translate";
      displayMode: InterpretSubtitleDisplayMode;
      targetLang: LiveInterpretTargetLang;
      sourceTrackId?: string;
    };

export interface InterpretSessionSnapshot {
  state: InterpretSessionState;
  sessionKind: InterpretSessionKind;
  availability: InterpretAvailability;
  aiRefineMode: InterpretAiRefineMode;
  generation: number;
  sourceLan: string;
  targetLang: LiveInterpretTargetLang;
  displayMode: InterpretSubtitleDisplayMode;
  translationSkipped?: boolean;
  ocrTrackId?: string;
  nativePairAvailable: boolean;
  youtubeOfficialAvailable?: boolean;
  youtubeOfficialKind?: "none" | "native" | "tlang";
  foreignRefineAvailable: boolean;
  hasNativeTracks: boolean;
  activeNativePrimaryId: string;
  activeNativeSecondaryId: string;
  nativeTracks: ReadonlyArray<InterpretNativeTrackOption>;
  versions: { acquisitionVersion: number; processingVersion: number };
}

export interface InterpretVideoPort {
  getElement: () => HTMLVideoElement | null;
}

export interface InterpretOverlayPort {
  setSubtitle: (original: string, translation: string, expectedGeneration?: number) => void;
  clear: () => void;
  clearForSeek?: () => void;
  showNotice?: (message: string, autoHideMs?: number) => void;
  confirmDialog?: (options: ConfirmDialogOptions) => Promise<boolean>;
  syncAppearance?: () => void;
  setSessionGeneration?: (generation: number) => void;
  onStateChange?: (snapshot: InterpretSessionSnapshot) => void;
  onAvailabilityChange?: (availability: InterpretAvailability) => void;
  onTrackSync?: () => void;
}

export type InterpretSettingsPatch = Partial<
  Pick<
    KnownSettings,
    "liveInterpretTargetLang" | "liveInterpretDisplayMode" | "asrSiliconFlowPaidConfirmed"
  >
>;

export interface InterpretStoragePort {
  loadCache?: typeof loadSubtitleFromCache;
  saveCache?: typeof saveSubtitleToCache;
  clearTranslatedCache?: typeof clearTranslatedSubtitleCache;
  saveSettings?: (patch: InterpretSettingsPatch) => Promise<unknown> | void;
}

export interface InterpretMediaPort {
  runAsr?: (args: RunAsrPipelineArgs) => Promise<unknown>;
  translateTrack?: typeof translateSubtitleTrack;
  resolveTranslateProvider?: typeof resolveSubtitleTranslateProvider;
  loadAsrProviders?: () => Promise<readonly AsrProviderListEntry[]>;
  probeYoutubeAudioTrack?: YoutubeAudioTrackProber;
  loadNativePrimaryTrack?: (track: { id: string; url: string; lang: string }) => Promise<void>;
  loadNativeSecondaryTrack?: (track: {
    id: string;
    url: string;
    lang: string;
  }) => Promise<readonly SubtitleBodyItem[] | void>;
}

export interface InterpretSessionControllerPorts {
  video?: InterpretVideoPort;
  overlay?: InterpretOverlayPort;
  storage?: InterpretStoragePort;
  media?: InterpretMediaPort;
}

export interface InterpretSessionController {
  applyMode(intent: InterpretModeIntent): Promise<boolean>;
  getSnapshot(): InterpretSessionSnapshot;
  getActivePrimaryItems?(): readonly SubtitleBodyItem[];
  getActiveSecondaryItems?(): readonly SubtitleBodyItem[];
  refreshAvailability(): Promise<InterpretAvailability>;
  flush(): Promise<void>;
  dispose(): void;
  start(): Promise<boolean>;
  stop(): Promise<void>;
  getState(): InterpretSessionState;
}

export const CHUNK_DURATION_SEC = TRANSLATION_CHUNK_SEC;
export { PAUSE_TIMEOUT_MS };

export function createInterpretSessionController(
  ports: InterpretSessionControllerPorts = {}
): InterpretSessionController {
  const getVideoElement = ports.video?.getElement ?? getRuntimeVideoElement;
  const overlay = ports.overlay;
  const setSubtitle: (original: string, translation: string, expectedGeneration?: number) => void =
    overlay?.setSubtitle ?? (() => {});
  const clearSubtitles = overlay?.clear ?? (() => {});
  const clearSubtitlesOnSeek = overlay?.clearForSeek ?? clearSubtitles;
  const showNotice = overlay?.showNotice ?? (() => {});
  const confirmModal = overlay?.confirmDialog ?? confirmDialog;
  const syncAppearance = overlay?.syncAppearance ?? (() => {});

  const loadCache = ports.storage?.loadCache ?? loadSubtitleFromCache;
  const saveCache = ports.storage?.saveCache ?? saveSubtitleToCache;
  const clearTranslatedCache = ports.storage?.clearTranslatedCache ?? clearTranslatedSubtitleCache;
  const hasCustomSaveSettings = Boolean(ports.storage?.saveSettings);
  const saveSettings =
    ports.storage?.saveSettings ??
    ((patch: InterpretSettingsPatch) =>
      sendRuntimeMessage({ type: "save-settings", settings: patch }).catch(() => null));
  const hasCustomLoadCache = Boolean(ports.storage?.loadCache);
  const hasCustomSaveCache = Boolean(ports.storage?.saveCache);
  const hasCustomClearTranslatedCache = Boolean(ports.storage?.clearTranslatedCache);

  const customRunAsr = ports.media?.runAsr;
  const customTranslateTrack = ports.media?.translateTrack;
  const resolveTranslateProvider =
    ports.media?.resolveTranslateProvider ?? resolveSubtitleTranslateProvider;
  const loadAsrProviders = ports.media?.loadAsrProviders;
  const probeYoutubeAudioTrack = ports.media?.probeYoutubeAudioTrack;
  const hasCustomLoadNativePrimary = Boolean(ports.media?.loadNativePrimaryTrack);
  const hasCustomLoadNativeSecondary = Boolean(ports.media?.loadNativeSecondaryTrack);
  const loadNativePrimaryTrack =
    ports.media?.loadNativePrimaryTrack ??
    (async (target) => {
      const chain = await ensureSummarizeChain();
      const isYoutube = state.clip.site === "youtube";
      await chain.loadSubtitle({
        url: target.url,
        lang: target.lang,
        runId: clipState.fetchRunId,
        subtitleId: target.id,
        forceRefresh: false,
        ...(isYoutube ? { preferTimedtextPot: true } : {})
      });
    });
  const loadNativeSecondaryTrack =
    ports.media?.loadNativeSecondaryTrack ??
    (async (target) => {
      const chain = await ensureSummarizeChain();
      if (!chain.fetchSubtitleTrackBody) {
        return [];
      }
      return chain.fetchSubtitleTrackBody({
        url: target.url,
        lang: target.lang,
        runId: clipState.fetchRunId,
        subtitleId: target.id
      });
    });

  let stateVal: InterpretSessionState = "idle";
  let generation = 0;
  let aiRefineMode: InterpretAiRefineMode = "off";
  let aiRefineVideoKey = "";
  let sessionAcquisitionVersion = clipState.acquisitionVersion;
  let sessionProcessingVersion = clipState.processingVersion;
  let activeClipSignature = "";
  let activeSite: SiteId = "bilibili";
  let activeBvid = "";
  let activeCid = "";
  let boundVideo: HTMLVideoElement | null = null;
  let availability: InterpretAvailability = { ok: false, error: "正在检查平台配置..." };
  let availabilityGeneration = 0;
  let acquisitionAbortController: AbortController | null = null;
  let processingAbortController: AbortController | null = null;
  let scheduler: SubtitleChunkScheduler<void> | null = null;

  const activeChunkPromises = new Map<number, Promise<void>>();
  const isAsrDoneChunk = new Set<number>();
  const chunkTimeRanges = new Map<number, { startSec: number; endSec: number }>();
  const rawAsrChunkItems = new Map<number, SubtitleBodyItem[]>();
  const segmentedAsrChunkItems = new Map<number, SubtitleBodyItem[]>();
  let activeChunkPlan: AudioChunkPlan = {
    firstChunkSeconds: CHUNK_DURATION_SEC,
    chunkSeconds: CHUNK_DURATION_SEC
  };
  let activeTrackSession: TranslatedTrackSession | null = null;
  let primaryCacheKey = "";
  let primaryAsrIdentity: TrackIdentity | null = null;
  let activeSessionKind: "asr" | "native-pair" | "native-single" | "cc-translate" = "asr";
  let activeSessionTargetLang: LiveInterpretTargetLang | "" = "";
  let requestedMode: "auto" | "native-single" | "native-pair" | "translate" | "asr-single" = "auto";
  let preferredNativePrimaryId = "";
  let preferredNativeSecondaryId = "";
  let activeAsrLabel = buildAsrSubtitleLabel(undefined);
  let activeAsrConfiguredLang = "auto";
  let activeAsrTrackLan = "asr-auto";
  let asrTranslationSkipped = false;
  let asrStreamInFlight = false;
  let asrUpgradeInFlight = false;
  let activeProviderRes: SubtitleTranslateProviderResolution | undefined;
  let activeFallbackController: RuntimeSubtitleFallbackController | null = null;
  let activeTrackSourceSpec: TranslatedTrackSourceSpec | null = null;
  let activeL1Index: L1VideoIndexCacheRecord | null = null;
  let lastTranslatingNoticeAt = -Infinity;
  let needsTranslatedCacheInvalidation = false;
  let lastOverlayOriginal: string | null = null;
  let lastOverlayTranslation: string | null = null;
  let playerSecondarySlot: {
    state: "idle" | "loading" | "ready" | "error";
    id: string;
    url: string;
    body: SubtitleBodyItem[];
  } = { state: "idle", id: "", url: "", body: [] };

  function setPlayerSecondarySlot(
    nextState: "idle" | "loading" | "ready" | "error",
    id = "",
    url = "",
    body: readonly SubtitleBodyItem[] = []
  ): void {
    playerSecondarySlot = { state: nextState, id, url, body: body.slice() };
  }

  function clearPlayerSecondarySlot(): void {
    setPlayerSecondarySlot("idle");
  }

  function applyPlayerSecondarySlot(params: {
    id: string;
    url: string;
    body: readonly SubtitleBodyItem[];
  }): void {
    setPlayerSecondarySlot(params.body.length > 0 ? "ready" : "idle", params.id, params.url, params.body);
  }

  async function ensurePlayerNativeSecondaryLoaded(
    target: { id: string; url: string; lang: string },
    currentGeneration: number
  ): Promise<boolean> {
    const matchesReady = (
      slot: { state: string; id?: unknown; url?: unknown; body: readonly SubtitleBodyItem[] },
      checkUrl: boolean
    ): boolean =>
      slot.state === "ready" &&
      String(slot.id || "") === target.id &&
      (!checkUrl || String(slot.url || "") === target.url) &&
      slot.body.length > 0;

    if (matchesReady(playerSecondarySlot, true)) return true;
    const clipSec = state.clip.secondarySubtitle;
    if (!hasCustomLoadNativeSecondary && matchesReady(clipSec, true)) {
      applyPlayerSecondarySlot({ id: target.id, url: target.url, body: clipSec.body });
      return true;
    }
    setPlayerSecondarySlot("loading", target.id, target.url);
    const loaded = await loadNativeSecondaryTrack(target);
    if (isSessionStale(currentGeneration)) return false;
    const body =
      Array.isArray(loaded) && loaded.length > 0
        ? loaded
        : loaded === undefined && matchesReady(state.clip.secondarySubtitle, false)
          ? state.clip.secondarySubtitle.body
          : null;
    if (body) {
      applyPlayerSecondarySlot({ id: target.id, url: target.url, body });
      return true;
    }
    setPlayerSecondarySlot("error", target.id, target.url);
    return false;
  }

  function currentVideoKey(): string {
    return buildBilingualVideoKey(state.clip.site, state.clip.bvid, state.clip.cid);
  }

  function getAiRefineMode(): InterpretAiRefineMode {
    const key = currentVideoKey();
    if (aiRefineVideoKey !== key) {
      aiRefineVideoKey = key;
      aiRefineMode = "off";
    }
    return aiRefineMode;
  }

  function setAiRefineMode(mode: InterpretAiRefineMode): void {
    aiRefineVideoKey = currentVideoKey();
    aiRefineMode = mode;
  }

  function currentNativeTracks() {
    return (state.clip.subtitles || []).filter((track) => isLoadableNativeTrack(track));
  }

  function selectedOcrTrack() {
    return state.clip.subtitles.find(track => track.origin === "ocr" && track.id === state.clip.selectedSubtitleId);
  }

  function findNativeTrackById(
    nativeTracks: ReturnType<typeof currentNativeTracks>,
    trackId: string
  ) {
    if (!trackId) return null;
    return (
      nativeTracks.find((track) => resolveTrackTarget(track, nativeTracks).id === trackId) ??
      nativeTracks.find((track) => String(track.id || "") === trackId) ??
      null
    );
  }

  function buildNativeTrackOptions(
    nativeTracks: ReturnType<typeof currentNativeTracks>
  ): InterpretNativeTrackOption[] {
    return nativeTracks.map((track) => {
      const target = resolveTrackTarget(track, nativeTracks);
      return {
        id: target.id,
        lan: String(track.lan || ""),
        label: resolveSubtitleTrackLabel(track) || target.lang || target.id,
        isAuto: isPlatformAutoTrack(track)
      };
    });
  }

  function resolveCurrentSourceLan(): string {
    return resolveMainTrackSourceLan({
      tracks: state.clip.subtitles,
      selectedSubtitleId: state.clip.selectedSubtitleId,
      selectedSubtitleUrl: state.clip.selectedSubtitleUrl,
      asrLanguage: state.settings?.asrLanguage,
      ...(activeSessionKind === "asr" && stateVal !== "idle"
        ? { detectedAsrTrackLan: activeAsrTrackLan }
        : {}),
      subtitleBody: state.clip.subtitleBody
    });
  }

  let shortsSessionTargetLang: LiveInterpretTargetLang | null = null;
  let shortsSessionDisplayMode: InterpretSubtitleDisplayMode | null = null;

  function isOnShortsSurface(): boolean {
    return isYoutubeShortsPage(typeof location !== "undefined" ? location.href : "");
  }

  function resolveConfiguredTargetLang(): string {
    if (isOnShortsSurface() && shortsSessionTargetLang) {
      return shortsSessionTargetLang;
    }
    return String(state.settings?.liveInterpretTargetLang || "zh");
  }

  function resolveConfiguredDisplayMode(ocrSelected: boolean): InterpretSubtitleDisplayMode {
    if (isOnShortsSurface() && shortsSessionDisplayMode) {
      return shortsSessionDisplayMode;
    }
    const mode = normalizeInterpretDisplayMode(state.settings?.liveInterpretDisplayMode);
    return ocrSelected && mode === "auto" ? "translation" : mode;
  }

  function resolveCurrentTargetLang(): LiveInterpretTargetLang {
    const configured = resolveConfiguredTargetLang();
    const sourceLan = resolveCurrentSourceLan();
    return normalizeLiveInterpretTargetLang(
      sourceLan ? resolveTargetLang(sourceLan, configured) : configured
    );
  }

  function resolveCurrentBilingualPlan(options?: {
    mainTrack?: ReturnType<typeof currentNativeTracks>[number] | null;
    targetLangOverride?: LiveInterpretTargetLang;
    aiRefineActive?: boolean;
  }) {
    const translationLanguages =
      state.clip.site === "youtube" ? getYoutubeTranslationLanguages(state.clip.bvid) : undefined;
    return resolveBilingualPlan({
      site: state.clip.site,
      bvid: state.clip.bvid,
      cid: state.clip.cid,
      tracks: state.clip.subtitles,
      selectedSubtitleId: state.clip.selectedSubtitleId,
      selectedSubtitleUrl: state.clip.selectedSubtitleUrl,
      ...(options?.mainTrack !== undefined ? { mainTrack: options.mainTrack } : {}),
      asrLanguage: state.settings?.asrLanguage,
      ...(activeSessionKind === "asr" && stateVal !== "idle"
        ? { detectedAsrTrackLan: activeAsrTrackLan }
        : {}),
      subtitleBody: state.clip.subtitleBody,
      configuredTargetLang: resolveConfiguredTargetLang(),
      ...(options?.targetLangOverride !== undefined
        ? { targetLangOverride: options.targetLangOverride }
        : {}),
      secondarySubtitleLang:
        state.settings?.secondarySubtitleLang || DEFAULT_SETTINGS.secondarySubtitleLang,
      preferredNativeSecondaryId,
      fallbackToDifferentFamily: true,
      aiRefineActive: options?.aiRefineActive ?? getAiRefineMode() !== "off",
      ...(translationLanguages !== undefined ? { translationLanguages } : {})
    });
  }

  function getSnapshot(): InterpretSessionSnapshot {
    const nativeTracks = currentNativeTracks();
    const isYoutube = state.clip.site === "youtube";
    const plan = resolveCurrentBilingualPlan();
    const youtubeOfficial = isYoutube ? plan.youtubeOfficialCandidate : null;
    const ocr = selectedOcrTrack();
    return {
      state: stateVal,
      sessionKind: stateVal === "idle" ? "idle" : activeSessionKind,
      availability,
      aiRefineMode: getAiRefineMode(),
      generation,
      sourceLan: plan.sourceLan,
      targetLang: normalizeLiveInterpretTargetLang(plan.targetLang),
      displayMode: resolveConfiguredDisplayMode(Boolean(ocr)),
      ...(ocr ? { ocrTrackId: ocr.id } : {}),
      translationSkipped: stateVal !== "idle" && asrTranslationSkipped,
      nativePairAvailable: !isYoutube && plan.canNativePair,
      youtubeOfficialAvailable: Boolean(youtubeOfficial),
      youtubeOfficialKind: youtubeOfficial ? youtubeOfficial.kind : "none",
      foreignRefineAvailable: Boolean(plan.foreignRefineTrack),
      hasNativeTracks: nativeTracks.length > 0,
      activeNativePrimaryId: stateVal === "idle" ? "" : preferredNativePrimaryId,
      activeNativeSecondaryId: stateVal === "idle" ? "" : preferredNativeSecondaryId,
      nativeTracks: buildNativeTrackOptions(nativeTracks),
      versions: {
        acquisitionVersion: sessionAcquisitionVersion,
        processingVersion: sessionProcessingVersion
      }
    };
  }

  function initSessionAbortControllers(): void {
    const nextAcq = new AbortController();
    const nextProc = new AbortController();
    nextAcq.signal.addEventListener("abort", () => nextProc.abort(), { once: true });
    acquisitionAbortController = nextAcq;
    processingAbortController = nextProc;
  }

  function abortSessionControllers(scope: "both" | "processing" = "both"): void {
    scheduler?.stop();
    scheduler = null;
    if (scope === "both") {
      acquisitionAbortController?.abort();
      acquisitionAbortController = null;
    }
    processingAbortController?.abort();
    processingAbortController = null;
  }

  function isSessionStale(expectedGeneration = generation): boolean {
    return (
      expectedGeneration !== generation ||
      sessionAcquisitionVersion !== clipState.acquisitionVersion
    );
  }

  async function flush(): Promise<void> {
    const snapBvid = activeBvid || state.clip.bvid;
    const snapCid = activeCid || state.clip.cid;
    if (activeTrackSession) {
      await activeTrackSession.flush();
      return;
    }
    await flushSubtitleCache(snapBvid && snapCid ? { bvid: snapBvid, cid: snapCid } : undefined);
  }

  function collectSegmentedAsrItems(): SubtitleBodyItem[] {
    if (segmentedAsrChunkItems.size === 0) {
      return [];
    }
    const combined: SubtitleBodyItem[] = [];
    const orderedChunks = Array.from(segmentedAsrChunkItems.entries()).sort(([a], [b]) => a - b);
    for (const [, chunkList] of orderedChunks) {
      combined.push(...chunkList);
    }
    const sorted = sortSubtitleBodyByFrom(combined);
    return Array.isArray(sorted) ? sorted : [];
  }

  function getActivePrimaryItems(): readonly SubtitleBodyItem[] {
    if (activeSessionKind === "asr" && segmentedAsrChunkItems.size > 0) {
      return collectSegmentedAsrItems();
    }
    if (activeTrackSession) {
      const items = activeTrackSession.getPrimaryItems();
      if (items.length > 0) {
        return items;
      }
    }
    return Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [];
  }

  function getActiveSecondaryItems(): readonly SubtitleBodyItem[] {
    if (stateVal === "idle" || activeSessionKind === "native-single" || asrTranslationSkipped) {
      return [];
    }
    if (activeSessionKind === "native-pair") {
      return playerSecondarySlot.body;
    }
    if (activeTrackSession) {
      return activeTrackSession.getSecondaryItems();
    }
    return playerSecondarySlot.body;
  }

  function updateState(next: InterpretSessionState): void {
    stateVal = next;
    overlay?.onStateChange?.(getSnapshot());
  }

  function updateAvailability(next: InterpretAvailability): InterpretAvailability {
    availability = next;
    overlay?.onAvailabilityChange?.(next);
    return availability;
  }

  function isZeroTokenNativePairScenario(): boolean {
    const nativeTracks = currentNativeTracks();
    if (requestedMode === "native-single" && nativeTracks.length > 0) {
      return true;
    }
    const plan = resolveCurrentBilingualPlan();
    if (getAiRefineMode() !== "off") {
      return false;
    }
    if (state.clip.site === "youtube") {
      return plan.kind === "youtube-official";
    }
    if (requestedMode === "translate") {
      return false;
    }
    return plan.canNativePair;
  }

  function hasPrimaryReadyInMemoryOrCache(): boolean {
    if (currentNativeTracks().length > 0) {
      return true;
    }
    if (
      state.clip.subtitleFetchState === "ready" &&
      Array.isArray(state.clip.subtitleBody) &&
      state.clip.subtitleBody.length > 0
    ) {
      return true;
    }
    return false;
  }

  function hasReadyAsrTrack(): boolean {
    return (
      state.clip.selectedSubtitleId === ASR_SUBTITLE_TRACK_ID &&
      state.clip.subtitleFetchState === "ready" &&
      state.clip.subtitleBody.length > 0
    );
  }

  async function refreshAvailability(startingSession?: number): Promise<InterpretAvailability> {
    const currentGeneration = ++availabilityGeneration;
    try {
      if (requestedMode === "asr-single") {
        return updateAvailability(
          hasReadyAsrTrack()
            ? { ok: true }
            : { ok: false, error: "当前视频还没有可用的转写字幕。" }
        );
      }
      if (isZeroTokenNativePairScenario()) {
        return updateAvailability({ ok: true });
      }

      try {
        await resolveTranslateProvider();
      } catch (aiError) {
        if (currentGeneration !== availabilityGeneration) return availability;
        return updateAvailability({
          ok: false,
          error:
            readErrorMessage(aiError) || "未配置字幕翻译 AI 平台，请先在设置中配置并填写 API Key"
        });
      }

      if (!hasPrimaryReadyInMemoryOrCache()) {
        if (state.clip.site === "bilibili" && state.clip.contentKind === "ugc") {
          if (startingSession !== undefined) {
            const { beforeSpeech } = await import("../ocr/task.js");
            if (isSessionStale(startingSession)) return availability;
            const outcome = await beforeSpeech("on-demand");
            if (isSessionStale(startingSession)) return availability;
            if (outcome === "skip") {
              return updateAvailability({ ok: false, error: "画面字幕尚未就绪，请到字幕页查看识别状态。" });
            }
            if (outcome === "done") return updateAvailability({ ok: true });
          } else if (state.settings?.ocrEnabled && !state.clip.isPreview) {
            return updateAvailability({ ok: true });
          }
        }
        if (!getSiteCapabilities(state.clip.site).supportsAsr) {
          return updateAvailability({
            ok: false,
            error: "当前视频暂无可用字幕"
          });
        }
        const { activeProvider: activeAsr, setupState } = await resolveActiveAsrRuntimeState(
          loadAsrProviders !== undefined ? { loadProviders: loadAsrProviders } : {}
        );

        if (currentGeneration !== availabilityGeneration) return availability;
        if (!activeAsr || activeAsr.enabled === false) {
          return updateAvailability({
            ok: false,
            error: "未配置语音识别 (ASR) 平台，请先在设置中添加平台并填写 API Key"
          });
        }
        if (setupState.providerStatus === "missing-key") {
          return updateAvailability({
            ok: false,
            error: "未配置语音识别 (ASR) 密钥，请先在设置中填写 API Key"
          });
        }
      }

      return updateAvailability({ ok: true });
    } catch (error) {
      if (currentGeneration !== availabilityGeneration) return availability;
      return updateAvailability({
        ok: false,
        error: `平台配置检查失败：${readErrorMessage(error) || String(error)}`
      });
    }
  }

  function handlePause(): void {
    if (!boundVideo?.paused || stateVal !== "connected") {
      scheduler?.notifyPlay();
      return;
    }
    scheduler?.notifyPause();
  }

  function handlePlay(): void {
    scheduler?.notifyPlay();
  }

  function emitSubtitleIfChanged(original: string, translation: string, expectedGeneration = generation): void {
    if (lastOverlayOriginal === original && lastOverlayTranslation === translation) {
      return;
    }
    lastOverlayOriginal = original;
    lastOverlayTranslation = translation;
    setSubtitle(original, translation, expectedGeneration);
  }

  function doesRangeHitActivePlayback(rangeFrom: number, rangeTo: number, currentTime: number): boolean {
    if (!(rangeTo > rangeFrom)) {
      return false;
    }
    const body = getActivePrimaryItems();
    const activeIdx = findActiveSubtitleIndexInItems(body, currentTime);
    if (activeIdx >= 0 && activeIdx < body.length) {
      const activeItem = body[activeIdx];
      if (activeItem) {
        return Math.min(rangeTo, activeItem.to) > Math.max(rangeFrom, activeItem.from);
      }
    }
    return rangeFrom <= currentTime && currentTime < rangeTo;
  }

  function resolveSessionChunkPlan(providerType?: string): AudioChunkPlan {
    if (providerType) {
      const plan = buildChunkPlan(providerType);
      if (plan.chunkSeconds > 0) {
        return plan;
      }
    }
    return {
      firstChunkSeconds: CHUNK_DURATION_SEC,
      chunkSeconds: CHUNK_DURATION_SEC
    };
  }

  function estimateChunkRangeByIndex(
    chunkIndex: number,
    plan: AudioChunkPlan = activeChunkPlan
  ): { startSec: number; endSec: number } {
    const idx = Math.max(0, Math.floor(chunkIndex));
    const stepSec = plan.chunkSeconds > 0 ? plan.chunkSeconds : CHUNK_DURATION_SEC;
    const firstSec = plan.firstChunkSeconds > 0 ? plan.firstChunkSeconds : stepSec;
    if (idx === 0) {
      return { startSec: 0, endSec: firstSec };
    }
    const startSec = firstSec + (idx - 1) * stepSec;
    return { startSec, endSec: startSec + stepSec };
  }

  function resolveChunkRange(chunkIndex: number): { startSec: number; endSec: number } {
    return chunkTimeRanges.get(chunkIndex) ?? estimateChunkRangeByIndex(chunkIndex, activeChunkPlan);
  }

  function resolveChunkIndexAtTime(timeSec: number): number {
    const safeTime = Number.isFinite(timeSec) && timeSec > 0 ? timeSec : 0;
    const sortedRanges = Array.from(chunkTimeRanges.entries()).sort(([a], [b]) => a - b);
    for (const [index, range] of sortedRanges) {
      if (range.endSec > range.startSec && range.startSec <= safeTime && safeTime < range.endSec) {
        return index;
      }
    }
    return estimateChunkIndexAtTime(safeTime, activeChunkPlan);
  }

  function handleSeek(): void {
    clearSubtitlesOnSeek();
    lastOverlayOriginal = null;
    lastOverlayTranslation = null;
    setSubtitle("", "", generation);
    const video = boundVideo || getVideoElement();
    if (!video) return;
    const currentTime = video.currentTime;
    if (activeSessionKind === "native-pair" || activeSessionKind === "native-single" || requestedMode === "asr-single") {
      syncCurrentSubtitles(currentTime, generation);
      return;
    }
    const currentChunkIndex = resolveChunkIndexAtTime(currentTime);
    if (activeSessionKind === "asr" && asrTranslationSkipped) {
      if (isAsrDoneChunk.has(currentChunkIndex)) {
        syncCurrentSubtitles(currentTime, generation);
      } else {
        showNotice("正在转写字幕...", 2000);
      }
      return;
    }
    if (activeTrackSession?.isChunkDone(currentChunkIndex)) {
      syncCurrentSubtitles(currentTime, generation);
    } else {
      showNotice(
        activeSessionKind === "cc-translate" ? "正在翻译字幕..." : "正在转写并翻译字幕...",
        2000
      );
    }
    scheduler?.seek(currentTime);
  }

  function handleTimeUpdate(): void {
    const video = boundVideo || getVideoElement();
    if (!video) return;
    const currentTime = video.currentTime;
    syncCurrentSubtitles(currentTime, generation);
    scheduler?.updatePlaybackTime(currentTime);
  }

  function unbindVideoLifecycle(): void {
    scheduler?.notifyPlay();
    if (boundVideo) {
      boundVideo.removeEventListener("pause", handlePause);
      boundVideo.removeEventListener("play", handlePlay);
      boundVideo.removeEventListener("seeking", handleSeek);
      boundVideo.removeEventListener("timeupdate", handleTimeUpdate);
      boundVideo = null;
    }
  }

  function bindVideoLifecycle(): void {
    unbindVideoLifecycle();
    boundVideo = getVideoElement();
    if (boundVideo) {
      boundVideo.addEventListener("pause", handlePause);
      boundVideo.addEventListener("play", handlePlay);
      boundVideo.addEventListener("seeking", handleSeek);
      boundVideo.addEventListener("timeupdate", handleTimeUpdate);
      handlePause();
    }
  }

  function syncCurrentSubtitles(currentTime: number, expectedGeneration = generation): void {
    if (isSessionStale(expectedGeneration) || stateVal !== "connected") {
      return;
    }
    const primaryBody = getActivePrimaryItems();
    const primaryIdx = findActiveSubtitleIndexInItems(primaryBody, currentTime);
    const activePrimary =
      primaryIdx >= 0 && primaryIdx < primaryBody.length ? primaryBody[primaryIdx] : null;
    const originalText = activePrimary ? String(activePrimary.content || "").trim() : "";

    let translationText = "";
    if (activeSessionKind === "native-single" || asrTranslationSkipped) {
      translationText = "";
    } else if (activeSessionKind === "native-pair") {
      const secondaryBody = playerSecondarySlot.body;
      const secondaryIdx = findActiveSubtitleIndexInItems(secondaryBody, currentTime);
      translationText =
        secondaryIdx >= 0 && secondaryIdx < secondaryBody.length
          ? String(secondaryBody[secondaryIdx]?.content || "").trim()
          : "";
    } else if (activeTrackSession) {
      translationText = activeTrackSession.querySecondaryLine(
        currentTime,
        activePrimary ? { from: activePrimary.from, to: activePrimary.to } : null
      );
    }

    if (originalText || translationText) {
      emitSubtitleIfChanged(originalText, translationText, expectedGeneration);
      return;
    }

    const currentChunk = resolveChunkIndexAtTime(currentTime);
    if (activeSessionKind === "asr" && !isAsrDoneChunk.has(currentChunk) && primaryBody.length === 0) {
      const now = Date.now();
      if (now - lastTranslatingNoticeAt > 2000) {
        lastTranslatingNoticeAt = now;
        showNotice(asrTranslationSkipped ? "正在转写字幕..." : "正在转写并翻译字幕...", 2000);
      }
    }
    emitSubtitleIfChanged("", "", expectedGeneration);
  }

  function syncAsrPseudoTrack(label = activeAsrLabel, trackLan = activeAsrTrackLan): void {
    const existing = state.clip.subtitles || [];
    const currentAsr = existing.find((t) => isAsrSubtitleTrack(t));
    if (currentAsr && currentAsr.lan === trackLan && currentAsr.lanDoc === label) {
      return;
    }
    clipState.setSubtitles(
      upsertAsrPseudoTrack(existing, { ...createAsrPseudoTrack(label, trackLan) })
    );
  }

  function convergeAsrTrackLan(): boolean {
    if (getLangFamily(activeAsrTrackLan)) {
      return false;
    }
    const nextLan = resolveAsrTrackLan({
      configuredLanguage: activeAsrConfiguredLang,
      trackLan: activeAsrTrackLan,
      items: collectRawAsrItems()
    });
    if (nextLan === activeAsrTrackLan) {
      return false;
    }
    activeAsrTrackLan = nextLan;
    if (getLangFamily(activeAsrTrackLan)) {
      syncAsrPseudoTrack(activeAsrLabel, activeAsrTrackLan);
    }
    overlay?.onStateChange?.(getSnapshot());
    return true;
  }

  function enterAsrSameLanguageShortCircuit(): void {
    asrTranslationSkipped = true;
    activeTrackSession = null;
    activeTrackSourceSpec = null;
    activeFallbackController = null;
    scheduler?.stop();
    scheduler = null;
    processingAbortController?.abort();
    processingAbortController = null;
    activeChunkPromises.clear();
    clearPlayerSecondarySlot();
    syncAsrPseudoTrack(activeAsrLabel, activeAsrTrackLan);
    overlay?.onStateChange?.(getSnapshot());
  }

  function segmentAsrItemsForSession(items: readonly SubtitleBodyItem[]): SubtitleBodyItem[] {
    if (!Array.isArray(items) || items.length === 0) {
      return [];
    }
    const sortedInput = sortSubtitleBodyByFrom(items) ?? [];
    if (sortedInput.length === 0) {
      return [];
    }
    const strategy = normalizeSubtitleSegmentationStrategy(state.settings?.subtitleSegmentationStrategy);
    const segmented = segmentSubtitles(sortedInput, {
      strategy,
      selectedSubtitleId: "asr",
      selectedSubtitleLang: activeAsrLabel,
      trackLan: activeAsrTrackLan,
      origin: "asr"
    });
    const sorted = sortSubtitleBodyByFrom(segmented);
    return Array.isArray(sorted) ? sorted : [];
  }

  function collectRawAsrItems(): SubtitleBodyItem[] {
    if (rawAsrChunkItems.size === 0) {
      return [];
    }
    const combined: SubtitleBodyItem[] = [];
    const orderedChunks = Array.from(rawAsrChunkItems.entries()).sort(([a], [b]) => a - b);
    for (const [, chunkList] of orderedChunks) {
      combined.push(...chunkList);
    }
    const sorted = sortSubtitleBodyByFrom(combined);
    return Array.isArray(sorted) ? sorted : [];
  }

  async function persistPrimaryIfAsr(currentGeneration: number): Promise<void> {
    if (activeSessionKind !== "asr" || isSessionStale(currentGeneration)) {
      return;
    }
    const rawPrimary = collectRawAsrItems();
    const persistItems =
      rawPrimary.length > 0
        ? rawPrimary
        : Array.isArray(state.clip.rawSubtitleBody) && state.clip.rawSubtitleBody.length > 0
          ? state.clip.rawSubtitleBody
          : (activeTrackSession?.getPrimaryItems() ?? []);
    if (persistItems.length === 0) {
      return;
    }
    syncAsrPseudoTrack(activeAsrLabel, activeAsrTrackLan);
    await acceptSubtitle({
      body: persistItems,
      selectedSubtitleId: "asr",
      selectedSubtitleUrl: "",
      selectedSubtitleLang: activeAsrLabel,
      skipSegmentedCache: asrStreamInFlight,
      skipHotComments: true
    });
    if (isSessionStale(currentGeneration)) {
      return;
    }
    if (!primaryCacheKey || asrStreamInFlight || state.clip.asrPartial || state.clip.isPreview) {
      return;
    }
    if (
      !hasCustomSaveCache &&
      !hasCustomClearTranslatedCache &&
      primaryAsrIdentity &&
      activeBvid &&
      activeCid
    ) {
      if (needsTranslatedCacheInvalidation) {
        const saveResult = await persistAsrSubtitleToCache({
          bvid: activeBvid,
          cid: activeCid,
          site: activeSite,
          identity: primaryAsrIdentity,
          body: persistItems
        });
        if (saveResult?.ok !== false) {
          needsTranslatedCacheInvalidation = false;
        }
        return;
      }
      await saveCache(primaryCacheKey, persistItems);
      return;
    }
    const saveResult = await saveCache(primaryCacheKey, persistItems);
    if (saveResult?.ok !== false && needsTranslatedCacheInvalidation && activeBvid && activeCid) {
      needsTranslatedCacheInvalidation = false;
      await clearTranslatedCache({
        bvid: activeBvid,
        cid: activeCid,
        site: activeSite,
        sourceTrackKey: "asr"
      });
    }
  }

  function createControllerTrackSession(params: {
    currentGeneration: number;
    bvid: string;
    cid: string;
    source: TranslatedTrackSourceSpec;
    primaryItems?: readonly SubtitleBodyItem[];
    protocolProbeItems?: readonly SubtitleBodyItem[];
  }): TranslatedTrackSession {
    const { currentGeneration, bvid, cid } = params;
    activeTrackSourceSpec = params.source;
    activeFallbackController = null;
    return createTranslatedTrackSession(
      {
        bvid,
        cid,
        ...(activeProviderRes?.model !== undefined ? { model: activeProviderRes.model } : {}),
        ...(params.primaryItems !== undefined ? { primaryItems: params.primaryItems } : {}),
        ...(params.protocolProbeItems !== undefined
          ? { protocolProbeItems: params.protocolProbeItems }
          : {}),
        source: params.source,
        isStale: () =>
          isSessionStale(currentGeneration) ||
          stateVal === "idle" ||
          processingAbortController?.signal.aborted === true ||
          state.clip.bvid !== bvid ||
          state.clip.cid !== cid
      },
      {
        ...(customTranslateTrack ? { translateTrack: customTranslateTrack } : {}),
        ...(hasCustomLoadCache ? { loadCustomCache: loadCache } : {}),
        ...(hasCustomSaveCache ? { saveCustomCache: saveCache } : {}),
        acceptSecondary: ({ body, subtitleId, subtitleUrl }) => {
          if (isSessionStale(currentGeneration)) {
            return;
          }
          applyPlayerSecondarySlot({
            id: subtitleId,
            url: subtitleUrl,
            body
          });
        },
        onStreamingUpdate: ({ cue }) => {
          overlay?.onTrackSync?.();
          const video = boundVideo || getVideoElement();
          if (video && doesRangeHitActivePlayback(cue.from, cue.to, video.currentTime)) {
            syncCurrentSubtitles(video.currentTime, currentGeneration);
          }
        },
        onAfterStreamingAccept: () => {
          if (!isSessionStale(currentGeneration) && stateVal === "connected") {
            overlay?.onTrackSync?.();
          }
        },
        onBeforePersistChunk: () => persistPrimaryIfAsr(currentGeneration),
        onAfterPersistChunk: ({ chunkIndex, updatedRange }) => {
          overlay?.onTrackSync?.();
          const video = boundVideo || getVideoElement();
          if (!video) {
            return;
          }
          const shouldSync =
            chunkIndex === -1 ||
            (updatedRange !== undefined &&
              doesRangeHitActivePlayback(updatedRange.from, updatedRange.to, video.currentTime));
          if (shouldSync) {
            syncCurrentSubtitles(video.currentTime, currentGeneration);
          }
        }
      }
    );
  }

  function buildLoadTranslator(protocolItems?: readonly SubtitleBodyItem[]) {
    if (customTranslateTrack) {
      return undefined;
    }
    return async () => {
      const translateMod = await subtitleTranslateLoader.load();
      return {
        ...(activeProviderRes && isChromeTranslatorProvider(activeProviderRes.provider)
          ? { protocolMode: "cc-json" as const }
          : {}),
        ...(typeof translateMod.resolveSubtitleTranslateProtocolMode === "function"
          ? { resolveProtocolMode: translateMod.resolveSubtitleTranslateProtocolMode }
          : {}),
        translateTrack: translateMod.translateSubtitleTrack,
        ...(protocolItems !== undefined ? { protocolItems } : {})
      };
    };
  }

  async function translateChunk(
    chunkIndex: number,
    currentGeneration: number,
    meta?: SubtitleChunkRunMeta
  ): Promise<void> {
    const session = activeTrackSession;
    if (!session || isSessionStale(currentGeneration) || session.isChunkDone(chunkIndex)) {
      return;
    }

    const taskPromise = (async () => {
      for (;;) {
        if (isSessionStale(currentGeneration) || processingAbortController?.signal.aborted) {
          return;
        }
        if (session.isChunkDone(chunkIndex)) {
          return;
        }
        const currentProvider = activeFallbackController?.getActiveProvider() ?? activeProviderRes;
        try {
          const signal = processingAbortController?.signal;
          const chunkRange = resolveChunkRange(chunkIndex);
          await session.translateChunk({
            chunkIndex,
            chunkFromSec: chunkRange.startSec,
            chunkToSec: chunkRange.endSec,
            l1Index: activeL1Index,
            ...(currentProvider !== undefined ? { providerResolution: currentProvider } : {}),
            ...(signal !== undefined ? { signal } : {})
          });
          return;
        } catch (err) {
          const signal = processingAbortController?.signal;
          if (isSessionStale(currentGeneration) || signal?.aborted) {
            return;
          }
          const translateMod = await subtitleTranslateLoader.load();
          if (translateMod.isAbortLikeError(err, signal)) {
            return;
          }
          if (
            meta &&
            translateMod.isHttp429Error(err) &&
            meta.rateLimitAttempts < meta.maxRateLimitRetries
          ) {
            throw err;
          }
          if (!currentProvider || !activeTrackSourceSpec) {
            throw err;
          }
          if (!activeFallbackController) {
            activeFallbackController = translateMod.createRuntimeSubtitleFallbackController({
              initialProvider: currentProvider,
              onNotice: (text) => {
                if (!isSessionStale(currentGeneration)) {
                  showNotice(text, 3500);
                }
              }
            });
          }
          const chunkItems =
            session.getPrimaryChunks().find((c) => c.index === chunkIndex)?.items ??
            session.getPrimaryItems();
          const nextProvider = await activeFallbackController.handleChunkError({
            error: err,
            failedProvider: currentProvider,
            hasPrimaryCommittedCues: session.hasCommittedSecondaryCues(),
            items: chunkItems,
            targetLang: activeTrackSourceSpec.targetLang,
            ...(activeTrackSourceSpec.isAsrSource
              ? { trackLan: activeAsrTrackLan }
              : {
                  ...(activeTrackSourceSpec.trackLan !== undefined
                    ? { trackLan: activeTrackSourceSpec.trackLan }
                    : {}),
                  ...(activeTrackSourceSpec.selectedSubtitleLang
                    ? { selectedSubtitleLang: activeTrackSourceSpec.selectedSubtitleLang }
                    : {})
                }),
            ...(signal !== undefined ? { signal } : {}),
            onSwitch: async ({ toProvider, isMidTrack }) => {
              activeProviderRes = toProvider;
              if (isMidTrack) {
                session.lockPersistenceForMixedFallback();
              } else {
                const switched = await session.switchToFullTrackFallback({
                  model: toProvider.model,
                  ...(isChromeTranslatorProvider(toProvider.provider)
                    ? { protocolMode: "cc-json" as const }
                    : {}),
                  protocolItems: session.getPrimaryItems(),
                  acceptOnHit: true
                });
                if (switched.cacheHit) {
                  overlay?.onTrackSync?.();
                  const video = boundVideo || getVideoElement();
                  if (video) {
                    syncCurrentSubtitles(video.currentTime, currentGeneration);
                  }
                }
              }
            }
          });
          if (nextProvider) {
            continue;
          }
          throw err;
        }
      }
    })();

    activeChunkPromises.set(chunkIndex, taskPromise);
    try {
      await taskPromise;
    } finally {
      if (activeChunkPromises.get(chunkIndex) === taskPromise) {
        activeChunkPromises.delete(chunkIndex);
      }
    }
  }

  function createSessionScheduler(
    currentGeneration: number,
    initialTimeSec: number,
    initialChunks: Array<{ index: number; startSec: number; endSec: number; status?: "pending" | "done" }>
  ): SubtitleChunkScheduler<void> {
    const signal = processingAbortController?.signal;
    return createSubtitleChunkScheduler<void>({
      chunks: initialChunks,
      preloadWindowSec: 180,
      maxConcurrency: 2,
      firstScreenSolo: false,
      fillBackground: false,
      failureCooldownMs: 4_000,
      maxFailureCooldownMs: 15_000,
      maxRateLimitRetries: 2,
      rateLimitBaseDelayMs: 1_000,
      rateLimitMaxDelayMs: 8_000,
      pauseTimeoutMs: PAUSE_TIMEOUT_MS,
      initialTimeSec,
      getCurrentTimeSec: () => (boundVideo || getVideoElement())?.currentTime ?? initialTimeSec,
      ...(signal !== undefined ? { signal } : {}),
      runChunk: async (chunk, _signal, meta) => {
        await translateChunk(chunk.index, currentGeneration, meta);
      },
      onChunkError: () => {
        if (isSessionStale(currentGeneration) || processingAbortController?.signal.aborted) {
          return;
        }
        showNotice("当前片段字幕翻译失败，将保留原文", 3000);
      },
      onPauseTimeout: () => {
        if (isSessionStale(currentGeneration)) {
          return;
        }
        void stopInternal();
        showNotice("视频暂停超过 5 分钟，实时翻译已自动关闭", 6000);
      }
    });
  }

  function startScheduledTranslation(
    currentGeneration: number,
    session: TranslatedTrackSession,
    syncInitialOverlay = true
  ): void {
    updateState("connected");
    bindVideoLifecycle();
    const video = boundVideo || getVideoElement();
    const initialTime = video?.currentTime ?? 0;
    const initialChunks = session.getPrimaryChunks().map((chunk) => {
      const recordedRange = chunkTimeRanges.get(chunk.index);
      const startSec = recordedRange ? recordedRange.startSec : chunk.startSec;
      const endSec = recordedRange ? recordedRange.endSec : chunk.endSec;
      if (!recordedRange && endSec > startSec) {
        chunkTimeRanges.set(chunk.index, {
          startSec,
          endSec
        });
      }
      return {
        index: chunk.index,
        startSec,
        endSec,
        status: session.isChunkDone(chunk.index) ? ("done" as const) : ("pending" as const)
      };
    });
    scheduler = createSessionScheduler(currentGeneration, initialTime, initialChunks);
    scheduler.start();
    if (boundVideo?.paused) {
      scheduler.notifyPause();
    }
    if (syncInitialOverlay && video) {
      syncCurrentSubtitles(video.currentTime, currentGeneration);
    }
    overlay?.onTrackSync?.();
  }

  function markPrimaryChunksReadyInAsr(items: readonly SubtitleBodyItem[]): void {
    for (const item of items) {
      isAsrDoneChunk.add(resolveChunkIndexAtTime(Number(item.from) || 0));
    }
  }

  function resetBuffers(): void {
    activeTrackSession = null;
    activeFallbackController = null;
    activeTrackSourceSpec = null;
    activeChunkPromises.clear();
    isAsrDoneChunk.clear();
    chunkTimeRanges.clear();
    rawAsrChunkItems.clear();
    segmentedAsrChunkItems.clear();
    activeChunkPlan = {
      firstChunkSeconds: CHUNK_DURATION_SEC,
      chunkSeconds: CHUNK_DURATION_SEC
    };
    primaryCacheKey = "";
    primaryAsrIdentity = null;
    activeSessionKind = "asr";
    activeSessionTargetLang = "";
    lastTranslatingNoticeAt = -Infinity;
    needsTranslatedCacheInvalidation = false;
    activeL1Index = null;
    activeAsrLabel = buildAsrSubtitleLabel(undefined);
    activeAsrConfiguredLang = "auto";
    activeAsrTrackLan = "asr-auto";
    asrTranslationSkipped = false;
    asrStreamInFlight = false;
    asrUpgradeInFlight = false;
    lastOverlayOriginal = null;
    lastOverlayTranslation = null;
    clearPlayerSecondarySlot();
  }

  function abortAndResetSynchronously(scope: "both" | "processing" = "both"): void {
    generation += 1;
    overlay?.setSessionGeneration?.(generation);
    abortSessionControllers(scope);
    unbindVideoLifecycle();
    clearSubtitles();
    lastOverlayOriginal = null;
    lastOverlayTranslation = null;
    setSubtitle("", "", generation);
    resetBuffers();
    updateState("idle");
  }

  async function stopInternal(): Promise<void> {
    const flushPromise = flush();
    abortAndResetSynchronously("both");
    await flushPromise;
  }

  async function startInternal(): Promise<boolean> {
    if (stateVal === "connecting" || stateVal === "connected") return true;

    sessionAcquisitionVersion = clipState.acquisitionVersion;
    sessionProcessingVersion = clipState.processingVersion;
    generation += 1;
    const currentGeneration = generation;
    overlay?.setSessionGeneration?.(currentGeneration);
    initSessionAbortControllers();
    if (selectedOcrTrack()) activeSessionKind = "cc-translate";
    updateState("connecting");

    try {
      const avail = await refreshAvailability(currentGeneration);
      if (isSessionStale(currentGeneration)) return false;
      if (!avail.ok) {
        showNotice(avail.error, 6000);
        await stopInternal();
        return false;
      }

      activeClipSignature = computeCurrentClipSignature();
      const site = state.clip.site;
      const bvid = state.clip.bvid;
      const cid = state.clip.cid;
      activeSite = site;
      activeBvid = bvid;
      activeCid = cid;

      const nativeTracks = currentNativeTracks();
      const refineMode = getAiRefineMode();
      const ocr = selectedOcrTrack();

      if (requestedMode === "asr-single") {
        activeSessionKind = "asr";
        asrTranslationSkipped = true;
        updateState("connected");
        bindVideoLifecycle();
        handleTimeUpdate();
        overlay?.onTrackSync?.();
        return true;
      }

      if (requestedMode === "native-single") {
        const selectedNative =
          findNativeTrackById(nativeTracks, preferredNativePrimaryId) ??
          findTrackByRef(nativeTracks, {
            id: state.clip.selectedSubtitleId,
            url: state.clip.selectedSubtitleUrl
          }) ??
          nativeTracks[0] ??
          null;
        if (!selectedNative) {
          showNotice("当前视频暂无原生字幕", 3500);
          await stopInternal();
          return false;
        }
        activeSessionKind = "native-single";
        const target = resolveTrackTarget(selectedNative, nativeTracks);
        preferredNativePrimaryId = target.id;
        preferredNativeSecondaryId = "";
        if (
          !Array.isArray(state.clip.subtitleBody) ||
          state.clip.subtitleBody.length === 0 ||
          String(state.clip.selectedSubtitleId || "") !== target.id
        ) {
          await loadNativePrimaryTrack(target);
          if (isSessionStale(currentGeneration)) return false;
        }
        updateState("connected");
        bindVideoLifecycle();
        const video = boundVideo || getVideoElement();
        if (video) syncCurrentSubtitles(video.currentTime, currentGeneration);
        overlay?.onTrackSync?.();
        return true;
      }

      if (
        state.clip.site !== "youtube" &&
        refineMode === "off" &&
        (requestedMode === "native-pair" ||
          (requestedMode === "auto" && !ocr && canUseNativeBilingualPair(nativeTracks, state.clip.site))) &&
        nativeTracks.length > 0
      ) {
        activeSessionKind = "native-pair";
        const mainRef =
          findNativeTrackById(nativeTracks, preferredNativePrimaryId) ??
          findTrackByRef(nativeTracks, {
            id: state.clip.selectedSubtitleId,
            url: state.clip.selectedSubtitleUrl
          }) ??
          nativeTracks[0];
        if (!mainRef) return false;
        const mainTarget = resolveTrackTarget(mainRef, nativeTracks);
        preferredNativePrimaryId = mainTarget.id;
        if (
          !Array.isArray(state.clip.subtitleBody) ||
          state.clip.subtitleBody.length === 0 ||
          String(state.clip.selectedSubtitleId || "") !== mainTarget.id
        ) {
          await loadNativePrimaryTrack(mainTarget);
          if (isSessionStale(currentGeneration)) return false;
        }
        const pick = String(
          state.settings?.secondarySubtitleLang || DEFAULT_SETTINGS.secondarySubtitleLang
        ).trim();
        const partnerResolution = resolveNativeSecondaryPartner({
          tracks: nativeTracks,
          mainTrack: mainRef,
          mainTrackId: mainTarget.id,
          preferredTrackId: preferredNativeSecondaryId,
          preferredLang: pick,
          fallbackToDifferentFamily: true
        });
        if (partnerResolution.kind === "target") {
          const secondaryTarget = partnerResolution.target;
          preferredNativeSecondaryId = secondaryTarget.id;
          await ensurePlayerNativeSecondaryLoaded(secondaryTarget, currentGeneration);
          if (isSessionStale(currentGeneration)) return false;
        } else {
          preferredNativeSecondaryId = "";
          clearPlayerSecondarySlot();
        }
        updateState("connected");
        bindVideoLifecycle();
        const video = boundVideo || getVideoElement();
        if (video) syncCurrentSubtitles(video.currentTime, currentGeneration);
        overlay?.onTrackSync?.();
        return true;
      }

      if (ocr || nativeTracks.length > 0) {
        activeSessionKind = "cc-translate";
        const foreignSource =
          refineMode === "foreign-refine" ? findManualForeignTrackForAiRefine(nativeTracks) : null;
        const sourceTrack =
          foreignSource ??
          findNativeTrackById(nativeTracks, preferredNativePrimaryId) ??
          ocr ??
          findTrackByRef(nativeTracks, {
            id: state.clip.selectedSubtitleId,
            url: state.clip.selectedSubtitleUrl
          }) ??
          nativeTracks[0];
        if (!sourceTrack) return false;
        const sourceTarget = resolveTrackTarget(sourceTrack, nativeTracks);
        preferredNativePrimaryId = sourceTrack.origin === "ocr" ? "" : sourceTarget.id;
        preferredNativeSecondaryId = "";
        let shouldUpgradeYoutubeCoarse = false;
        if (state.clip.site === "youtube" && !hasCustomLoadNativePrimary) {
          const chain = await ensureSummarizeChain();
          shouldUpgradeYoutubeCoarse =
            (await chain.isYoutubeCoarseTranscriptLoaded?.(state.clip.bvid, sourceTarget.url)) ??
            false;
        }
        if (
          !Array.isArray(state.clip.subtitleBody) ||
          state.clip.subtitleBody.length === 0 ||
          (sourceTarget.id && String(state.clip.selectedSubtitleId || "") !== sourceTarget.id) ||
          shouldUpgradeYoutubeCoarse
        ) {
          if (sourceTrack.origin === "ocr") throw new Error("画面字幕尚未就绪，请到字幕页重新识别。");
          try {
            await loadNativePrimaryTrack(sourceTarget);
          } catch (upgradeErr) {
            if (!shouldUpgradeYoutubeCoarse || !Array.isArray(state.clip.subtitleBody) || state.clip.subtitleBody.length === 0) {
              throw upgradeErr;
            }
          }
          if (isSessionStale(currentGeneration)) return false;
        }

        const sourceTrackId = String(state.clip.selectedSubtitleId || sourceTarget.id || "");
        const sourceTrackLang = String(state.clip.selectedSubtitleLang || sourceTarget.lang || "");
        const sourceTrackLan = String(sourceTrack.lan || "");
        const targetLang = foreignSource
          ? "zh"
          : resolveTargetLang(sourceTrackLan, resolveCurrentTargetLang());
        activeSessionTargetLang = targetLang;
        primaryCacheKey = "";

        if (state.clip.site === "youtube" && refineMode === "off") {
          const officialPlan = resolveCurrentBilingualPlan({
            mainTrack: sourceTrack,
            targetLangOverride: targetLang,
            aiRefineActive: false
          });
          const official =
            officialPlan.kind === "youtube-official" ? officialPlan.official : null;
          if (official) {
            let officialReady = false;
            try {
              officialReady = await ensurePlayerNativeSecondaryLoaded(
                official.target,
                currentGeneration
              );
              if (isSessionStale(currentGeneration)) return false;
            } catch (officialErr) {
              if (isSessionStale(currentGeneration)) return false;
              clearPlayerSecondarySlot();
              logWarn(
                "[BILISCRIPT] YouTube official secondary subtitle failed, falling back to AI translation",
                officialErr
              );
              officialReady = false;
            }
            if (officialReady) {
              activeSessionKind = "native-pair";
              updateState("connected");
              bindVideoLifecycle();
              const video = boundVideo || getVideoElement();
              if (video) syncCurrentSubtitles(video.currentTime, currentGeneration);
              overlay?.onTrackSync?.();
              return true;
            }
            showNotice(formatYoutubeOfficialFallbackNotice(official.kind), 3500);
          }
        }

        activeProviderRes = await resolveTranslateProvider();
        if (isSessionStale(currentGeneration)) return false;

        const primaryItems = [...(state.clip.subtitleBody || [])];
        markPrimaryChunksReadyInAsr(primaryItems);
        const session = createControllerTrackSession({
          currentGeneration,
          bvid,
          cid,
          source: resolveTranslatedTrackSource(
            {
              track: sourceTrack,
              selectedSubtitleId: sourceTrackId,
              selectedSubtitleUrl: state.clip.selectedSubtitleUrl || sourceTarget.url,
              selectedSubtitleLang: sourceTrackLang
            },
            targetLang
          ),
          primaryItems
        });
        activeTrackSession = session;

        activeL1Index = await readCachedL1VideoIndex(state.clip);
        if (isSessionStale(currentGeneration)) return false;

        const loadTranslator = buildLoadTranslator(primaryItems);
        const hydrated = await session.hydrate({
          mode: "translate",
          ...(loadTranslator !== undefined ? { loadTranslator } : {}),
          acceptOnHit: true,
          protocolItems: primaryItems
        });
        if (hydrated.status === "aborted" || isSessionStale(currentGeneration)) return false;
        if (hydrated.secondaryItems.length === 0) {
          clearPlayerSecondarySlot();
        }

        startScheduledTranslation(currentGeneration, session);
        return true;
      }

      if (!getSiteCapabilities(state.clip.site).supportsAsr) {
        showNotice("当前视频暂无可用字幕", 5000);
        await stopInternal();
        return false;
      }

      activeSessionKind = "asr";
      const targetLang = normalizeLiveInterpretTargetLang(resolveConfiguredTargetLang());
      activeSessionTargetLang = targetLang;

      const asrSettings = await getSettings();
      if (isSessionStale(currentGeneration)) return false;

      const asrTarget = await prepareSiteAsrTarget({
        site,
        bvid,
        cid,
        deps: {
          getSettings: async () => asrSettings,
          ...(loadAsrProviders !== undefined ? { loadProviders: loadAsrProviders } : {}),
          ...(probeYoutubeAudioTrack !== undefined ? { probeYoutubeAudioTrack } : {})
        }
      });
      if (isSessionStale(currentGeneration)) return false;
      activeAsrLabel = asrTarget.sourceLabel;
      activeAsrConfiguredLang = asrTarget.runtime.asrLanguage;
      const existingAsrTrack = (state.clip.subtitles || []).find((track) => isAsrSubtitleTrack(track));
      activeAsrTrackLan = resolveAsrTrackLan({
        configuredLanguage: activeAsrConfiguredLang,
        trackLan: existingAsrTrack?.lan
      });
      primaryAsrIdentity = asrTarget.identity;
      primaryCacheKey = asrTarget.cacheKey;

      let primaryItems: SubtitleBodyItem[] | null = null;
      let rawPrimaryForAccept: SubtitleBodyItem[] | null = null;
      const hasReadyPrimaryInMemory =
        state.clip.subtitleFetchState === "ready" && Boolean(state.clip.subtitleBody?.length);
      if (hasReadyPrimaryInMemory) {
        primaryItems = [...state.clip.subtitleBody];
        rawPrimaryForAccept =
          Array.isArray(state.clip.rawSubtitleBody) && state.clip.rawSubtitleBody.length > 0
            ? [...state.clip.rawSubtitleBody]
            : primaryItems;
      } else {
        const cached = await loadCache(primaryCacheKey);
        if (isSessionStale(currentGeneration)) return false;
        if (Array.isArray(cached) && cached.length > 0) {
          rawPrimaryForAccept = cached;
          primaryItems = cached;
        }
      }

      if (primaryItems && primaryItems.length > 0) {
        activeAsrTrackLan = resolveAsrTrackLan({
          configuredLanguage: activeAsrConfiguredLang,
          trackLan: activeAsrTrackLan,
          items: primaryItems
        });
        syncAsrPseudoTrack(activeAsrLabel, activeAsrTrackLan);
        const acceptedPrimary = await acceptSubtitle({
          body: rawPrimaryForAccept ?? primaryItems,
          selectedSubtitleId: "asr",
          selectedSubtitleUrl: "",
          selectedSubtitleLang: activeAsrLabel,
          skipHotComments: true
        });
        if (isSessionStale(currentGeneration)) return false;
        const resolvedPrimaryItems =
          acceptedPrimary.length > 0
            ? acceptedPrimary
            : hasReadyPrimaryInMemory
              ? primaryItems
              : segmentAsrItemsForSession(rawPrimaryForAccept ?? primaryItems);
        markPrimaryChunksReadyInAsr(resolvedPrimaryItems);

        if (isSameLangFamily(activeAsrTrackLan, targetLang)) {
          asrTranslationSkipped = true;
          activeTrackSession = null;
          clearPlayerSecondarySlot();
          updateState("connected");
          bindVideoLifecycle();
          const video = boundVideo || getVideoElement();
          if (video) {
            syncCurrentSubtitles(video.currentTime, currentGeneration);
          }
          overlay?.onTrackSync?.();
          return true;
        }

        activeProviderRes = await resolveTranslateProvider();
        if (isSessionStale(currentGeneration)) return false;

        const session = createControllerTrackSession({
          currentGeneration,
          bvid,
          cid,
          source: resolveTranslatedTrackSource(
            { isAsrSource: true, trackLan: activeAsrTrackLan },
            targetLang
          ),
          primaryItems: resolvedPrimaryItems,
          protocolProbeItems: resolvedPrimaryItems
        });
        activeTrackSession = session;

        activeL1Index = await readCachedL1VideoIndex(state.clip);
        if (isSessionStale(currentGeneration)) return false;

        const cachedLoadTranslator = buildLoadTranslator(resolvedPrimaryItems);
        const hydrated = await session.hydrate({
          mode: "translate",
          ...(cachedLoadTranslator !== undefined ? { loadTranslator: cachedLoadTranslator } : {}),
          acceptOnHit: true,
          protocolItems: resolvedPrimaryItems
        });
        if (hydrated.status === "aborted" || isSessionStale(currentGeneration)) return false;

        startScheduledTranslation(currentGeneration, session);
        return true;
      }

      const activeFallback = await loadActiveAsrFallback().catch(() => null);
      if (isSessionStale(currentGeneration)) return false;
      if (activeFallback?.hasActiveAsrTranscribe({ bvid, cid })) {
        showNotice("后台语音识别正在进行中，请稍候完成后再试", 4000);
        await stopInternal();
        return false;
      }

      if (!shouldAutoTranscribeOnDemand(asrSettings.asrAutoFallback)) {
        showNotice(
          "当前视频无字幕且已设为「从不自动」转写，请在文摘面板点击「使用语音转写」手动触发",
          6000
        );
        await stopInternal();
        return false;
      }

      const confirmOutcome = await confirmSiliconFlowManualTranscribeIfNeeded({
        activeProvider: asrTarget.runtime.activeProvider,
        settings: asrSettings,
        allowHostPortal: true,
        isStillActive: () => !isSessionStale(currentGeneration),
        deps: {
          confirm: confirmModal,
          ...(hasCustomSaveSettings ? { saveSettings } : {})
        }
      });
      if (confirmOutcome === "stale") return false;
      if (confirmOutcome === "cancelled") {
        await stopInternal();
        return false;
      }

      const runAsr = customRunAsr ?? (await asrPipelineLoader.load()).runAsrPipeline;
      if (isSessionStale(currentGeneration)) return false;

      const initiallySameLang = isSameLangFamily(activeAsrTrackLan, targetLang);
      activeChunkPlan = resolveSessionChunkPlan(asrTarget.runtime.activeProvider?.type);
      needsTranslatedCacheInvalidation = true;

      if (initiallySameLang) {
        asrTranslationSkipped = true;
        activeTrackSession = null;
        processingAbortController?.abort();
        processingAbortController = null;
        syncAsrPseudoTrack(activeAsrLabel, activeAsrTrackLan);
        showNotice("正在转写字幕...", 3000);
        updateState("connected");
        bindVideoLifecycle();
        overlay?.onTrackSync?.();
      } else {
        activeProviderRes = await resolveTranslateProvider();
        if (isSessionStale(currentGeneration)) return false;

        const probeItems = [{ from: 0, to: 1, content: "probe" }];
        const session = createControllerTrackSession({
          currentGeneration,
          bvid,
          cid,
          source: resolveTranslatedTrackSource(
            { isAsrSource: true, trackLan: activeAsrTrackLan },
            targetLang
          ),
          protocolProbeItems: probeItems
        });
        activeTrackSession = session;

        const probeLoadTranslator = buildLoadTranslator(probeItems);
        const hydrated = await session.hydrate({
          mode: "translate",
          ...(probeLoadTranslator !== undefined ? { loadTranslator: probeLoadTranslator } : {}),
          acceptOnHit: false,
          protocolItems: probeItems
        });
        if (hydrated.status === "aborted" || isSessionStale(currentGeneration)) return false;

        showNotice("正在转写并翻译字幕...", 3000);
        startScheduledTranslation(currentGeneration, session, false);
      }

      const asrSignal = acquisitionAbortController?.signal;
      asrStreamInFlight = true;
      const isCurrentStream = () =>
        !asrSignal?.aborted && acquisitionAbortController?.signal === asrSignal &&
        sessionAcquisitionVersion === clipState.acquisitionVersion && stateVal !== "idle";
      const videoMeta = normalizeAsrVideoMetadata({
        title: state.clip.title,
        description: state.clip.description
      });
      void runAsr({
        bvid,
        cid,
        site,
        trigger: "on-demand",
        ...(videoMeta !== undefined ? { videoMeta } : {}),
        ...(asrSignal !== undefined ? { signal: asrSignal } : {}),
        onAttemptOutcome: (outcome) => {
          if (!isCurrentStream()) return;
          const partial = incompleteAsrNotice(outcome, primaryCacheKey);
          clipState.setAsrPartial(partial);
          if (partial) showNotice(partial.message, 6000);
        },
        onStreamEvent: async (event) => {
          if (event.type !== "chunk-result" || !isCurrentStream()) return;
          const { record, items = [], snapshot } = event;
          const activeGen = generation;
          const chunkIdx = record.index;
          if (
            Number.isFinite(record.startSec) &&
            record.startSec >= 0 &&
            Number.isFinite(record.durationSec) &&
            record.durationSec > 0
          ) {
            chunkTimeRanges.set(chunkIdx, {
              startSec: record.startSec,
              endSec: record.startSec + record.durationSec
            });
          }

          if (!snapshot) {
            rawAsrChunkItems.set(chunkIdx, items);
            convergeAsrTrackLan();
            if (!asrTranslationSkipped && isSameLangFamily(activeAsrTrackLan, activeSessionTargetLang)) {
              enterAsrSameLanguageShortCircuit();
            }
            const segmentedItems = segmentAsrItemsForSession(items);
            segmentedAsrChunkItems.set(chunkIdx, segmentedItems);
            isAsrDoneChunk.add(chunkIdx);

            if (asrTranslationSkipped || asrUpgradeInFlight) {
              await persistPrimaryIfAsr(activeGen);
              overlay?.onTrackSync?.();
              const video = boundVideo || getVideoElement();
              if (video) {
                syncCurrentSubtitles(video.currentTime, activeGen);
              }
              return;
            }

            const currentSession = activeTrackSession;
            currentSession?.setPrimaryChunk(chunkIdx, segmentedItems);
            currentSession?.setSourceTrackLan(activeAsrTrackLan);
            overlay?.onTrackSync?.();

            const range = resolveChunkRange(chunkIdx);
            scheduler?.upsertChunk(
              {
                index: chunkIdx,
                startSec: range.startSec,
                endSec: range.endSec
              },
              { resetStatus: true }
            );
            const activePromise = activeChunkPromises.get(chunkIdx);
            if (scheduler?.getChunkStatus(chunkIdx) === "running" && activePromise) {
              await activePromise;
            }
            return;
          }

          const changedIndices = Array.from(
            new Set<number>([chunkIdx, ...snapshot.updatedChunkIndices])
          ).sort((a, b) => a - b);
          for (const idx of changedIndices) {
            const rawNextItems = snapshot.chunkItems.get(idx) ?? (idx === chunkIdx ? items : []);
            rawAsrChunkItems.set(idx, rawNextItems);
          }
          convergeAsrTrackLan();
          if (!asrTranslationSkipped && isSameLangFamily(activeAsrTrackLan, activeSessionTargetLang)) {
            enterAsrSameLanguageShortCircuit();
          }

          let hasUnwindowedUpdate = false;
          const currentSession = asrTranslationSkipped || asrUpgradeInFlight ? null : activeTrackSession;
          for (const idx of changedIndices) {
            const rawNextItems = rawAsrChunkItems.get(idx) ?? [];
            const segmentedNextItems = segmentAsrItemsForSession(rawNextItems);
            segmentedAsrChunkItems.set(idx, segmentedNextItems);
            isAsrDoneChunk.add(idx);
            if (currentSession) {
              if (idx !== chunkIdx) {
                currentSession.invalidateChunk(idx);
                hasUnwindowedUpdate = true;
              }
              currentSession.setPrimaryChunk(idx, segmentedNextItems);
            }
          }
          currentSession?.setSourceTrackLan(activeAsrTrackLan);

          if (asrTranslationSkipped || asrUpgradeInFlight) {
            await persistPrimaryIfAsr(activeGen);
            overlay?.onTrackSync?.();
            const video = boundVideo || getVideoElement();
            if (video) {
              syncCurrentSubtitles(video.currentTime, activeGen);
            }
            return;
          }

          for (const idx of changedIndices) {
            const range = resolveChunkRange(idx);
            scheduler?.upsertChunk(
              {
                index: idx,
                startSec: range.startSec,
                endSec: range.endSec
              },
              { resetStatus: true }
            );
          }

          overlay?.onTrackSync?.();

          const runningPromises: Promise<void>[] = [];
          for (const idx of changedIndices) {
            if (scheduler?.getChunkStatus(idx) !== "running") continue;
            const promise = activeChunkPromises.get(idx);
            if (promise) {
              runningPromises.push(promise);
            }
          }
          if (runningPromises.length > 0) {
            await Promise.all(runningPromises);
          } else if (hasUnwindowedUpdate) {
            await currentSession?.persistCurrent();
          }
        }
      })
        .then(async () => {
          if (!isCurrentStream()) return;
          asrStreamInFlight = false;
          if (rawAsrChunkItems.size) await persistPrimaryIfAsr(generation);
        })
        .catch((error) => {
          if (!isCurrentStream()) return;
          showNotice(`字幕生成失败：${readErrorMessage(error) || String(error)}`, 6000);
          void stopInternal();
        })
        .finally(() => {
          if (acquisitionAbortController?.signal === asrSignal) {
            asrStreamInFlight = false;
          }
        });

      return true;
    } catch (err) {
      if (!isSessionStale(currentGeneration)) {
        showNotice(readErrorMessage(err) || String(err), 6000);
        await stopInternal();
      }
      return false;
    }
  }

  async function upgradeShortCircuitedLiveAsrToTranslation(
    targetLang: LiveInterpretTargetLang
  ): Promise<boolean> {
    if (
      !acquisitionAbortController ||
      acquisitionAbortController.signal.aborted ||
      !activeBvid ||
      !activeCid
    ) {
      await stopInternal();
      return startInternal();
    }
    generation += 1;
    const currentGeneration = generation;
    overlay?.setSessionGeneration?.(currentGeneration);

    asrUpgradeInFlight = true;
    try {
      scheduler?.stop();
      scheduler = null;
      processingAbortController?.abort();
      const nextProc = new AbortController();
      acquisitionAbortController.signal.addEventListener("abort", () => nextProc.abort(), {
        once: true
      });
      processingAbortController = nextProc;
      activeChunkPromises.clear();
      activeTrackSession = null;
      activeTrackSourceSpec = null;
      activeFallbackController = null;
      clearPlayerSecondarySlot();

      asrTranslationSkipped = false;
      activeSessionTargetLang = targetLang;
      overlay?.onStateChange?.(getSnapshot());

      activeProviderRes = activeProviderRes ?? (await resolveTranslateProvider());
      if (isSessionStale(currentGeneration)) return false;

      const probeItems = [{ from: 0, to: 1, content: "probe" }];
      const session = createControllerTrackSession({
        currentGeneration,
        bvid: activeBvid,
        cid: activeCid,
        source: resolveTranslatedTrackSource(
          { isAsrSource: true, trackLan: activeAsrTrackLan },
          targetLang
        ),
        protocolProbeItems: probeItems
      });

      const reconcileRawChunksToSession = (): void => {
        const orderedRawChunks = Array.from(rawAsrChunkItems.entries()).sort(([a], [b]) => a - b);
        for (const [idx, chunkRawItems] of orderedRawChunks) {
          const segmented = segmentedAsrChunkItems.get(idx) ?? segmentAsrItemsForSession(chunkRawItems);
          segmentedAsrChunkItems.set(idx, segmented);
          session.setPrimaryChunk(idx, segmented);
          isAsrDoneChunk.add(idx);
        }
      };

      reconcileRawChunksToSession();

      const existingPrimary = session.getPrimaryItems();
      const protocolItems = existingPrimary.length > 0 ? existingPrimary : probeItems;
      const loadTranslator = buildLoadTranslator(protocolItems);
      const hydrated = await session.hydrate({
        mode: "translate",
        ...(loadTranslator !== undefined ? { loadTranslator } : {}),
        acceptOnHit: existingPrimary.length > 0,
        protocolItems
      });
      if (hydrated.status === "aborted" || isSessionStale(currentGeneration)) return false;

      reconcileRawChunksToSession();
      session.setSourceTrackLan(activeAsrTrackLan);
      activeTrackSession = session;
      asrUpgradeInFlight = false;

      startScheduledTranslation(currentGeneration, session, true);
      return true;
    } catch (err) {
      if (!isSessionStale(currentGeneration)) {
        showNotice(readErrorMessage(err) || String(err), 6000);
        await stopInternal();
      }
      return false;
    } finally {
      if (generation === currentGeneration) {
        asrUpgradeInFlight = false;
      }
    }
  }

  async function applyMode(intent: InterpretModeIntent): Promise<boolean> {
    if (intent === "off") {
      requestedMode = "auto";
      setAiRefineMode("off");
      await stopInternal();
      return true;
    }

    if (typeof intent === "object" && intent.kind === "asr-single") {
      if (stateVal !== "idle") return true;
      setAiRefineMode("off");
      requestedMode = intent.kind;
      return startInternal();
    }

    if (typeof intent === "object" && intent.kind === "native-single") {
      setAiRefineMode("off");
      requestedMode = "native-single";
      const nextTrackId = intent.trackId ?? "";
      const trackChanged = nextTrackId !== "" && nextTrackId !== preferredNativePrimaryId;
      if (nextTrackId) {
        preferredNativePrimaryId = nextTrackId;
      }
      preferredNativeSecondaryId = "";
      if (stateVal !== "idle") {
        if (activeSessionKind === "native-single" && !trackChanged) {
          syncAppearance();
          return true;
        }
        await stopInternal();
      }
      return startInternal();
    }

    if (intent === "native-bilingual" || (typeof intent === "object" && intent.kind === "native-bilingual")) {
      setAiRefineMode("off");
      requestedMode = "native-pair";
      if (typeof intent === "object") {
        if (intent.primaryTrackId !== undefined) {
          preferredNativePrimaryId = intent.primaryTrackId;
        }
        if (intent.secondaryTrackId !== undefined) {
          preferredNativeSecondaryId = intent.secondaryTrackId;
        }
      }
      if (state.clip.site !== "youtube") {
        const patch = { liveInterpretDisplayMode: "bilingual" as const };
        state.patchSettings(patch);
        void Promise.resolve(saveSettings(patch)).catch(() => null);
      }
      if (stateVal !== "idle") {
        await stopInternal();
      }
      return startInternal();
    }

    if (intent.kind === "ai-refine") {
      requestedMode = "translate";
      setAiRefineMode(intent.refineMode);
      const sourceLan =
        intent.refineMode === "foreign-refine"
          ? (findManualForeignTrackForAiRefine(state.clip.subtitles)?.lan ?? resolveCurrentSourceLan())
          : resolveCurrentSourceLan();
      const resolvedLang: LiveInterpretTargetLang =
        intent.refineMode === "foreign-refine"
          ? "zh"
          : normalizeLiveInterpretTargetLang(
              resolveTargetLang(sourceLan, resolveConfiguredTargetLang())
            );
      const onShorts = isOnShortsSurface();
      const patch = {
        liveInterpretTargetLang: resolvedLang,
        liveInterpretDisplayMode: "bilingual" as const
      } satisfies InterpretSettingsPatch;
      if (onShorts) {
        shortsSessionTargetLang = resolvedLang;
        shortsSessionDisplayMode = "bilingual";
      } else {
        state.patchSettings(patch);
        void Promise.resolve(saveSettings(patch)).catch(() => null);
      }
      if (stateVal !== "idle") {
        await stopInternal();
      }
      return startInternal();
    }

    const sourceTrackChanged =
      Boolean(intent.sourceTrackId) && intent.sourceTrackId !== preferredNativePrimaryId;
    if (intent.sourceTrackId) {
      preferredNativePrimaryId = intent.sourceTrackId;
    }
    const hasNativeOrOcrTrack = Boolean(selectedOcrTrack()) || currentNativeTracks().length > 0;
    const resolvedLang = hasNativeOrOcrTrack
      ? normalizeLiveInterpretTargetLang(
          resolveTargetLang(resolveCurrentSourceLan(), intent.targetLang),
          intent.targetLang
        )
      : normalizeLiveInterpretTargetLang(intent.targetLang);
    requestedMode =
      !hasNativeOrOcrTrack && hasReadyAsrTrack() && isSameLangFamily(resolveCurrentSourceLan(), resolvedLang)
        ? "asr-single"
        : "translate";
    const prevLang = resolveConfiguredTargetLang();
    const langChanged =
      resolvedLang !== prevLang ||
      (stateVal !== "idle" &&
        activeSessionTargetLang !== "" &&
        resolvedLang !== activeSessionTargetLang);
    const modeKindChanged =
      stateVal !== "idle" &&
      (activeSessionKind === "native-single" ||
        asrTranslationSkipped ||
        (activeSessionKind === "native-pair" && state.clip.site !== "youtube"));
    const onShorts = isOnShortsSurface();
    const patch = {
      liveInterpretTargetLang: resolvedLang,
      liveInterpretDisplayMode: intent.displayMode
    } satisfies InterpretSettingsPatch;
    if (onShorts) {
      shortsSessionTargetLang = resolvedLang;
      shortsSessionDisplayMode = intent.displayMode;
    } else {
      state.patchSettings(patch);
      void Promise.resolve(saveSettings(patch)).catch(() => null);
    }

    if (stateVal === "idle") {
      return startInternal();
    }
    if (
      activeSessionKind === "asr" &&
      (asrTranslationSkipped || asrUpgradeInFlight) &&
      asrStreamInFlight &&
      !isSameLangFamily(activeAsrTrackLan, resolvedLang)
    ) {
      return upgradeShortCircuitedLiveAsrToTranslation(resolvedLang);
    }
    if (langChanged || sourceTrackChanged || modeKindChanged) {
      await stopInternal();
      return startInternal();
    }
    syncAppearance();
    return true;
  }

  function handleUrlChange(): void {
    const clipChanged =
      computeCurrentClipSignature() !== activeClipSignature ||
      state.clip.bvid !== activeBvid ||
      state.clip.cid !== activeCid;
    if (clipChanged) {
      if (!isOnShortsSurface()) {
        shortsSessionTargetLang = null;
        shortsSessionDisplayMode = null;
      }
      setAiRefineMode("off");
      requestedMode = "auto";
      preferredNativePrimaryId = "";
      preferredNativeSecondaryId = "";
    }
    if ((stateVal === "connecting" || stateVal === "connected") && clipChanged) {
      void stopInternal();
    }
  }

  function handlePageHide(): void {
    void flush();
  }

  function handleVisibilityChange(): void {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      void flush();
    }
  }

  const unregisterBoundaryHooks = registerSubtitleSessionBoundaryHooks({
    flush: (reason) => (reason === "processing-switch" ? undefined : flush()),
    onAbortAndClear: (snapshot) => {
      sessionAcquisitionVersion = snapshot.acquisitionVersion;
      sessionProcessingVersion = snapshot.processingVersion;
      if (snapshot.reason === "processing-switch") {
        return;
      }
      setAiRefineMode("off");
      preferredNativePrimaryId = "";
      preferredNativeSecondaryId = "";
      if (stateVal === "connecting" || stateVal === "connected") {
        abortAndResetSynchronously("both");
      } else {
        abortSessionControllers("both");
        clearPlayerSecondarySlot();
        clearSubtitles();
        lastOverlayOriginal = null;
        lastOverlayTranslation = null;
        setSubtitle("", "", generation);
      }
    }
  });

  const lifecycleScope = createDisposableContext();
  contentEventBus.on("host:url-change", handleUrlChange, { signal: lifecycleScope.signal });
  if (typeof window !== "undefined") {
    lifecycleScope.addListener(window, "pagehide", handlePageHide);
  }
  if (typeof document !== "undefined") {
    lifecycleScope.addListener(document, "visibilitychange", handleVisibilityChange);
  }

  function dispose(): void {
    unregisterBoundaryHooks();
    lifecycleScope.dispose();
    setAiRefineMode("off");
    void stopInternal();
  }

  return {
    applyMode,
    getSnapshot,
    getActivePrimaryItems,
    getActiveSecondaryItems,
    refreshAvailability,
    flush,
    dispose,
    start: startInternal,
    stop: stopInternal,
    getState: () => stateVal
  };
}
