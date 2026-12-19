import { isReusableDanmakuDigest } from "@biliscript/core/shared/danmaku-digest";
import { OVERVIEW_THINKING_LEVEL } from "@biliscript/core/settings/thinking-levels";
import type { ChapterSource } from "@biliscript/core/shared/chapter-outline";
import {
  extractDanmakuErrorReason,
  extractHotCommentsErrorReason
} from "@biliscript/core/shared/community-notice";
import {
  DEFAULT_OVERVIEW_GENERATION_CONFIG,
  hasAnyOverviewAiSection,
  normalizeOverviewAiSections,
  type OverviewAiSections,
  type OverviewGenerationConfig
} from "@biliscript/core/shared/overview-sections";
import {
  resolveOverviewClipIdentity,
  type OverviewClipIdentity
} from "@biliscript/core/ai/overview-identity";
import {
  extractYoutubeVideoId,
  getSiteCapabilities,
  type SiteId
} from "@biliscript/reader/shared/site";
import { isYoutubeShortsPage } from "../../youtube/broadcast-phase.js";
import {
  shortsSwipeCoordinator,
  type ShortsSwipeCoordinator
} from "../../youtube/shorts-swipe-coordinator.js";
import type { OverviewAnalysis } from "../../ai/analysis.js";
import { formatNativeVideoRuntimeError } from "@biliscript/core/ai/native-video-error";
import type { NativeVideoContextPayload } from "@biliscript/core/ai/youtube-native-video";
import type {
  AiContext,
  AiProvider,
  ChapterItem,
  DanmakuDigest,
  DanmakuStatus,
  HotComment,
  HotCommentsStatus
} from "@biliscript/core/ai/types";
import type { ConfirmDialogOptions } from "@biliscript/reader/ui/confirm-dialog";
import type { NoSubtitleReason, SubtitleBodyItem, SubtitleFetchState } from "@biliscript/reader/state/page-state";
import { classifyOverviewSetupError, type OverviewSetupErrorClass } from "@biliscript/core/settings/overview-setup-error";
import { canTriggerOnDemandAsrReason } from "@biliscript/core/settings/asr-failure-notice";
import type { EnsureOnDemandAsrResult } from "../../asr/asr-trigger.js";
import {
  getHostPermissionGateStatus,
  toPermissionMatchPattern,
  type HostPermissionResult,
  type ProviderOriginsProxyResult
} from "../../core/host-permissions.js";
import { createHostPermissionRecovery } from "../host-permission-recovery.js";
import { onReaderSettingsClosed } from "../settings-mode.js";
import {
  getErrorMessage,
  isAbortedMarkerError,
  isAbortNamedError,
  isCancelledError
} from "@biliscript/core/shared/error-helpers";
import type { NativeVideoStateSnapshot } from "../native-video-state.js";
import {
  renderReadingOverview,
  updateGeneratingStripText,
  type OverviewUiActions
} from "./ui.js";

import {
  overviewResultPhase,
  type ReaderOverviewPhase,
  type ReaderOverviewSnapshot as OverviewSnapshot
} from "@biliscript/reader/views/overview-coordinator";

export type { ReaderOverviewPhase };
export type ReaderOverviewSnapshot = OverviewSnapshot<NativeVideoStateSnapshot>;

export interface ReaderOverviewCoordinator {
  trigger(options?: { forceRefresh?: boolean; manual?: boolean }): Promise<void>;
  retryWithSubtitle(): Promise<void>;
  recheckPermission(): Promise<void>;
  cancel(): void;
  subscribe(listener: () => void): () => void;
  reset(): void;
  dispose(): void;
  getPhase(): ReaderOverviewPhase;
  getSnapshot(): ReaderOverviewSnapshot;
  render(): void;
  ensureTab(): void;
}

export interface OverviewSetupRequest {
  errorClass: OverviewSetupErrorClass;
  isStillValid: () => boolean;
  onResume: () => Promise<void>;
}

interface OverviewClipSource {
  site?: SiteId;
  currentUrl?: string;
  bvid: string;
  cid: string;
  aid: string;
  title: string;
  author: string;
  authorMid?: string;
  description: string;
  hotComments: HotComment[];
  hotCommentsStatus?: HotCommentsStatus;
  hotCommentsNotice?: string;
  danmakuDigest?: DanmakuDigest | null;
  danmakuStatus?: DanmakuStatus;
  danmakuNotice?: string;
  videoDuration: number;
  selectedSubtitleLang: string;
  selectedSubtitleId: string;
  selectedSubtitleUrl: string;
  rawSubtitleBody?: SubtitleBodyItem[];
  subtitleBody: SubtitleBodyItem[];
  aiSubtitleBody?: SubtitleBodyItem[];
  subtitleFetchState?: SubtitleFetchState;
  noSubtitleReason?: NoSubtitleReason;
  chapters: ChapterItem[];
}

export interface NativeVideoCoordinatorPort {
  getState(): NativeVideoStateSnapshot;
  isActive(): boolean;
  getActivePayload(): NativeVideoContextPayload | null;
  setEnabled(next: boolean, scope?: "overview" | "chat"): boolean;
  toggle(scope?: "overview" | "chat"): boolean;
}

export interface EnsureOverviewCommunitySignalsOptions {
  site: SiteId;
  videoId?: string;
  cid?: string;
  durationSeconds?: number;
  authorMid?: string;
  includeComments: boolean;
  includeDanmaku: boolean;
  refresh: boolean;
}

export interface CreateOverviewCoordinatorDeps {
  getClip(): OverviewClipSource;
  getOverviewConfig?(): OverviewGenerationConfig;
  nativeVideo?: NativeVideoCoordinatorPort;
  ensureSubtitleFetch?: () => Promise<void> | void;
  ensureOnDemandAsr?: () => Promise<EnsureOnDemandAsrResult>;
  ensureCommunitySignals?: (options: EnsureOverviewCommunitySignalsOptions) => Promise<void>;
  isReadingViewOpen(): boolean;
  resolveProvider(): Promise<AiProvider>;
  loadAnalysis(): Promise<typeof import("../../ai/analysis.js")>;
  confirm(options: ConfirmDialogOptions): Promise<boolean>;
  registerUiActions(actions: OverviewUiActions): void;
  setupResume?: {
    begin(request: OverviewSetupRequest): void;
  };
  openTranscribeSettings?: () => void;
  openOverviewSettings?: () => void;
  onAllAiSectionsDisabled?: () => void;
  isOverviewTabActive?: () => boolean;
  requestHostPermissions?: (origins: string[]) => Promise<ProviderOriginsProxyResult>;
  checkHostPermission?: (origin: string) => Promise<HostPermissionResult>;
  getActiveDocument?: () => Document | null;
  onActiveDocumentChange?: (listener: () => void) => () => void;
  onSettingsClosed?: (listener: () => void) => () => void;
  shortsCoordinator?: ShortsSwipeCoordinator;
  now(): number;
  setInterval: typeof setInterval;
  clearInterval: typeof clearInterval;
}

type ReaderOverviewInternalState =
  | {
      phase: "idle";
      analysis: null;
      aiChapters: boolean;
      generatedFor: "";
    }
  | {
      phase: "empty";
      analysis: null;
      aiChapters: boolean;
      generatedFor: "";
      switchedFromNativeVideo?: boolean;
    }
  | {
      phase: "generating";
      analysis: OverviewAnalysis | null;
      aiChapters: boolean;
      progressText: string;
      generatedFor: string;
      inflight: Promise<void> | null;
    }
  | {
      phase: "ready";
      analysis: OverviewAnalysis;
      aiChapters: boolean;
      generatedFor: string;
    }
  | {
      phase: "partial";
      analysis: OverviewAnalysis;
      aiChapters: boolean;
      generatedFor: string;
    }
  | {
      phase: "error";
      analysis: OverviewAnalysis | null;
      aiChapters: boolean;
      errorText: string;
      nativeVideoFailed?: boolean;
      permissionOrigin?: string;
      grantingPermission?: boolean;
      generatedFor: string;
    }
  | {
      phase: "cancelled";
      analysis: OverviewAnalysis | null;
      aiChapters: boolean;
      errorText: string;
      generatedFor: string;
    };

interface ReaderOverviewInflightAbort {
  key: string;
  controller: AbortController;
  startedAt: number;
  lastActivityAt: number;
}

const WAIT_NOTE_THRESHOLD_MS = 10_000;

export function createOverviewCoordinator(
  deps: CreateOverviewCoordinatorDeps
): ReaderOverviewCoordinator {
  let overview: ReaderOverviewInternalState = {
    phase: "idle",
    analysis: null,
    aiChapters: false,
    generatedFor: ""
  };

  let inflightAbort: ReaderOverviewInflightAbort | null = null;
  let cancelPendingShortsDwell: (() => void) | null = null;
  let waitTicker: ReturnType<typeof setInterval> | null = null;
  let cancelRequested = false;
  let pendingManualOverview = false;
  let onDemandAsrInFlight: Promise<void> | null = null;
  let onDemandAsrAttemptedKey = "";
  let taskEpoch = 0;
  const changeListeners = new Set<() => void>();
  let lastNotifiedSignature = "";
  let disposed = false;
  const shortsCoordinator = deps.shortsCoordinator ?? shortsSwipeCoordinator;

  function clearPendingShortsDwell(): void {
    cancelPendingShortsDwell?.();
    cancelPendingShortsDwell = null;
  }

  function currentClipUrl(): string {
    return String(deps.getClip().currentUrl || (typeof location !== "undefined" ? location.href : "")).trim();
  }

  function isCurrentClipOnShorts(): boolean {
    return currentClipIdentity().site === "youtube" && isYoutubeShortsPage(currentClipUrl());
  }

  interface OverviewPermissionToken {
    key: string;
    epoch: number;
  }

  function resumeOrResetIdleAfterPermission(): void {
    if (Boolean(deps.isOverviewTabActive?.()) || currentOverviewConfig().autoGenerate) {
      void triggerReaderOverviewGeneration({ forceRefresh: true });
      return;
    }
    dropOverviewProduct();
    renderIfOpen();
    notifyOverviewChanged();
  }

  const permissionRecovery = createHostPermissionRecovery<OverviewPermissionToken>({
    isCurrent: (token) =>
      !disposed &&
      deps.isReadingViewOpen() &&
      currentOverviewKey() === token.key &&
      taskEpoch === token.epoch &&
      overview.phase === "error",
    resolveCurrentOrigin: async () => {
      const provider = await deps.resolveProvider();
      return toPermissionMatchPattern(provider?.baseUrl);
    },
    onGrantStart: () => {
      if (overview.phase !== "error") {
        return;
      }
      overview = {
        ...overview,
        grantingPermission: true
      };
      renderIfOpen();
      notifyOverviewChanged();
    },
    onGranted: (_token, { trigger }) => {
      if (trigger === "grant") {
        void triggerReaderOverviewGeneration({ forceRefresh: true });
        return;
      }
      resumeOrResetIdleAfterPermission();
    },
    onGrantDenied: (_token, { origin, errorText }) => {
      if (overview.phase !== "error") {
        return;
      }
      overview = {
        ...overview,
        grantingPermission: false,
        permissionOrigin: origin,
        errorText
      };
      renderIfOpen();
      notifyOverviewChanged();
    },
    onOriginChanged: (_token, { origin, errorText }) => {
      if (overview.phase !== "error") {
        return;
      }
      overview = {
        ...overview,
        permissionOrigin: origin,
        grantingPermission: false,
        errorText
      };
      renderIfOpen();
      notifyOverviewChanged();
    },
    onTerminalError: (_token, { errorText }) => {
      if (overview.phase !== "error") {
        return;
      }
      const { permissionOrigin: _omitOrigin, grantingPermission: _omitGranting, ...rest } = overview;
      overview = {
        ...rest,
        errorText
      };
      renderIfOpen();
      notifyOverviewChanged();
    },
    onOriginUnresolved: () => {
      resumeOrResetIdleAfterPermission();
    },
    ...(deps.requestHostPermissions ? { requestHostPermissions: deps.requestHostPermissions } : {}),
    ...(deps.checkHostPermission ? { checkHostPermission: deps.checkHostPermission } : {}),
    ...(deps.getActiveDocument ? { getActiveDocument: deps.getActiveDocument } : {}),
    ...(deps.onActiveDocumentChange ? { onActiveDocumentChange: deps.onActiveDocumentChange } : {}),
    onSettingsClosed: deps.onSettingsClosed ?? onReaderSettingsClosed
  });

  function overviewChangeSignature(): string {
    return JSON.stringify({
      phase: overview.phase,
      analysis: overview.analysis,
      errorText: overview.phase === "error" || overview.phase === "cancelled" ? overview.errorText : "",
      nativeVideoFailed: overview.phase === "error" ? Boolean(overview.nativeVideoFailed) : false,
      permissionOrigin: overview.phase === "error" ? (overview.permissionOrigin ?? "") : "",
      grantingPermission: overview.phase === "error" ? Boolean(overview.grantingPermission) : false,
      switchedFromNativeVideo: overview.phase === "empty" ? Boolean(overview.switchedFromNativeVideo) : false
    });
  }

  function notifyOverviewChanged(): void {
    const signature = overviewChangeSignature();
    if (signature === lastNotifiedSignature) return;
    lastNotifiedSignature = signature;
    for (const listener of [...changeListeners]) {
      try {
        listener();
      } catch {
      }
    }
  }

  function subscribeOverviewChanges(listener: () => void): () => void {
    if (typeof listener !== "function") {
      return () => {};
    }
    changeListeners.add(listener);
    return () => {
      changeListeners.delete(listener);
    };
  }

  function getClipBody(): { from: number; to: number; content: string }[] {
    const clip = deps.getClip();
    const body =
      Array.isArray(clip.aiSubtitleBody) && clip.aiSubtitleBody.length > 0
        ? clip.aiSubtitleBody
        : clip.subtitleBody;
    return Array.isArray(body) ? body : [];
  }

  function getClipRawBody(): { from: number; to: number; content: string }[] {
    const clip = deps.getClip();
    const raw =
      Array.isArray(clip.rawSubtitleBody) && clip.rawSubtitleBody.length > 0
        ? clip.rawSubtitleBody
        : clip.subtitleBody;
    return Array.isArray(raw) ? raw : [];
  }

  function currentOverviewConfig(): OverviewGenerationConfig {
    const raw = deps.getOverviewConfig?.();
    if (!raw) {
      return {
        autoGenerate: DEFAULT_OVERVIEW_GENERATION_CONFIG.autoGenerate,
        sections: { ...DEFAULT_OVERVIEW_GENERATION_CONFIG.sections },
        includeComments: false,
        includeDanmaku: false
      };
    }
    return {
      autoGenerate: raw.autoGenerate !== false,
      sections: normalizeOverviewAiSections(raw.sections),
      includeComments: raw.includeComments === true,
      includeDanmaku: raw.includeDanmaku === true
    };
  }

  function isNativeVideoActive(): boolean {
    return Boolean(deps.nativeVideo?.isActive());
  }

  function currentClipIdentity(clip: OverviewClipSource = deps.getClip()): OverviewClipIdentity {
    const config = currentOverviewConfig();
    const nativeVideo = deps.nativeVideo?.getActivePayload() ?? null;
    return resolveOverviewClipIdentity(
      {
        ...clip,
        ...(nativeVideo ? { nativeVideo } : {})
      },
      config.sections
    );
  }

  function currentChapterSource(): ChapterSource {
    return currentClipIdentity().chapterSource;
  }

  function currentClipIdentityKey(): string {
    return currentClipIdentity().clipIdentityKey;
  }

  function currentOverviewKey(): string {
    return currentClipIdentity().coordinatorKey;
  }

  function buildOverviewContext(): AiContext {
    const clip = deps.getClip();
    const { externalBvid: bvid, cid, site } = currentClipIdentity(clip);
    const caps = getSiteCapabilities(site);
    const supportsHotComments = caps.supportsHotComments;
    const supportsDanmaku = caps.supportsDanmaku;
    const includeComments = supportsHotComments;
    const includeDanmaku = supportsDanmaku;
    const nativeVideoPayload = deps.nativeVideo?.getActivePayload() ?? null;
    const resolvedUrl = nativeVideoPayload?.videoUrl || clip.currentUrl || "";
    const hotCommentsError =
      supportsHotComments && clip.hotCommentsStatus === "fetch_failed"
        ? extractHotCommentsErrorReason(clip.hotCommentsNotice)
        : "";
    const danmakuError =
      supportsDanmaku && clip.danmakuStatus === "fetch_failed"
        ? extractDanmakuErrorReason(clip.danmakuNotice)
        : "";
    return {
      site,
      ...(resolvedUrl ? { url: resolvedUrl } : {}),
      bvid,
      cid,
      aid: clip.aid,
      title: clip.title,
      author: clip.author,
      ...(clip.authorMid ? { authorMid: clip.authorMid } : {}),
      videoDescription: clip.description,
      hotComments: supportsHotComments && Array.isArray(clip.hotComments) ? clip.hotComments : [],
      ...(supportsHotComments && clip.hotCommentsStatus ? { hotCommentsStatus: clip.hotCommentsStatus } : {}),
      ...(hotCommentsError ? { hotCommentsError } : {}),
      summaryIncludeComments: includeComments,
      ...(supportsDanmaku && clip.danmakuDigest !== undefined ? { danmakuDigest: clip.danmakuDigest } : {}),
      ...(supportsDanmaku && clip.danmakuStatus ? { danmakuStatus: clip.danmakuStatus } : {}),
      ...(danmakuError ? { danmakuError } : {}),
      summaryIncludeDanmaku: includeDanmaku,
      videoDuration: clip.videoDuration,
      subtitleLang: clip.selectedSubtitleLang,
      selectedSubtitleId: clip.selectedSubtitleId,
      selectedSubtitleUrl: clip.selectedSubtitleUrl,
      rawSubtitleBody: getClipRawBody(),
      subtitleBody: getClipBody(),
      chapters: Array.isArray(clip.chapters) ? clip.chapters : [],
      ...(nativeVideoPayload ? { nativeVideo: nativeVideoPayload } : {})
    };
  }

  function renderReadingOverviewNow(): void {
    renderReadingOverview(getReaderOverviewSnapshot());
  }

  function renderIfOpen(): void {
    if (deps.isReadingViewOpen()) {
      renderReadingOverviewNow();
    }
  }

  function clearOverviewProduct(
    phase: "empty" | "idle",
    opts?: { switchedFromNativeVideo?: boolean }
  ): void {
    stopWaitTicker();
    permissionRecovery.invalidate();
    if (phase === "empty") {
      overview = {
        phase: "empty",
        analysis: null,
        aiChapters: overview.aiChapters,
        generatedFor: "",
        ...(opts?.switchedFromNativeVideo ? { switchedFromNativeVideo: true } : {})
      };
      return;
    }
    overview = {
      phase: "idle",
      analysis: null,
      aiChapters: overview.aiChapters,
      generatedFor: ""
    };
  }

  function clearOverviewToCancelled(errorText = ""): void {
    stopWaitTicker();
    permissionRecovery.invalidate();
    overview = {
      phase: "cancelled",
      analysis: overview.analysis,
      aiChapters: overview.aiChapters,
      errorText,
      generatedFor: overview.generatedFor
    };
  }

  function markEmptyPhase(opts?: { switchedFromNativeVideo?: boolean }): void {
    clearOverviewProduct("empty", opts);
  }

  function dropOverviewProduct(): void {
    clearOverviewProduct("idle");
  }

  function syncOverviewPhaseToClip(): void {
    const hasSubtitles = getClipBody().length > 0;
    const nativeActive = isNativeVideoActive();
    const hasNativeResult =
      overview.analysis?.source === "native-media" &&
      Boolean(overview.generatedFor) &&
      overview.generatedFor === currentOverviewKey();
    if (overview.phase === "error" && overview.nativeVideoFailed && !nativeActive) {
      if (hasSubtitles) {
        dropOverviewProduct();
      } else {
        markEmptyPhase();
      }
      return;
    }
    if (!hasSubtitles && !nativeActive && !hasNativeResult) {
      if (overview.phase !== "empty") {
        markEmptyPhase();
      }
      return;
    }
    if (overview.phase === "empty") {
      dropOverviewProduct();
      return;
    }
    if (overview.generatedFor && overview.generatedFor !== currentOverviewKey()) {
      dropOverviewProduct();
    }
  }

  function waitingNoteText(): string {
    const slot = inflightAbort;
    if (!slot || slot.lastActivityAt) {
      return "";
    }
    const waitedMs = deps.now() - slot.startedAt;
    if (waitedMs < WAIT_NOTE_THRESHOLD_MS) {
      return "";
    }
    return `正在等待平台响应…（已等待 ${Math.floor(waitedMs / 1000)} 秒）`;
  }

  function generatingStripText(progressText: string): string {
    return progressText || waitingNoteText();
  }

  function stopWaitTicker(): void {
    if (waitTicker !== null) {
      deps.clearInterval(waitTicker);
      waitTicker = null;
    }
  }

  function renderGeneratingProgressIfOpen(): void {
    if (!deps.isReadingViewOpen() || overview.phase !== "generating") {
      return;
    }
    const text = generatingStripText(overview.progressText);
    if (!updateGeneratingStripText(text)) {
      renderReadingOverviewNow();
    }
  }

  function tickWaitNote(): void {
    if (overview.phase !== "generating") {
      stopWaitTicker();
      return;
    }
    renderGeneratingProgressIfOpen();
  }

  function startWaitTicker(): void {
    stopWaitTicker();
    waitTicker = deps.setInterval(tickWaitNote, 1000);
  }

  function cancelReaderOverview(): void {
    const hadPendingOnDemand = pendingManualOverview || Boolean(onDemandAsrInFlight);
    pendingManualOverview = false;
    clearPendingShortsDwell();
    if (onDemandAsrInFlight) {
      taskEpoch += 1;
      onDemandAsrInFlight = null;
      onDemandAsrAttemptedKey = "";
    }
    if (overview.phase !== "generating") {
      if (hadPendingOnDemand) {
        renderIfOpen();
        notifyOverviewChanged();
      }
      return;
    }
    cancelRequested = true;
    inflightAbort?.controller.abort();
    clearOverviewToCancelled();
    renderIfOpen();
    notifyOverviewChanged();
  }

  async function hydrateCachedOverviewIfAvailable(
    clipKey: string,
    sections: OverviewAiSections
  ): Promise<boolean> {
    try {
      const analysisMod = await deps.loadAnalysis();
      if (typeof analysisMod.loadCachedOverviewAnalysis !== "function") {
        return false;
      }
      const cached = await analysisMod.loadCachedOverviewAnalysis(buildOverviewContext(), sections);
      if (!cached || currentOverviewKey() !== clipKey || overview.phase === "generating") {
        return false;
      }
      const phase = overviewResultPhase(cached);
      overview = {
        phase,
        analysis: cached,
        aiChapters: sections.chapters && currentChapterSource().kind === "auto",
        generatedFor: clipKey
      };
      renderIfOpen();
      notifyOverviewChanged();
      return true;
    } catch {
      return false;
    }
  }

  function launchOverviewRun(
    clipKey: string,
    forceRefresh: boolean,
    sections: OverviewAiSections,
    externalAbortSignal?: AbortSignal
  ): Promise<void> {
    let slot = inflightAbort;
    if (!slot || slot.key !== clipKey || slot.controller.signal.aborted) {
      slot = { key: clipKey, controller: new AbortController(), startedAt: deps.now(), lastActivityAt: 0 };
      inflightAbort = slot;
    }
    const targetSlot = slot;
    let removeExternalAbortListener: (() => void) | null = null;
    if (externalAbortSignal) {
      if (externalAbortSignal.aborted) {
        targetSlot.controller.abort();
        return Promise.resolve();
      }
      const onExternalAbort = () => {
        if (inflightAbort === targetSlot && !targetSlot.controller.signal.aborted) {
          targetSlot.controller.abort();
        }
      };
      externalAbortSignal.addEventListener("abort", onExternalAbort, { once: true });
      removeExternalAbortListener = () => externalAbortSignal.removeEventListener("abort", onExternalAbort);
    }

    cancelRequested = false;
    taskEpoch += 1;
    permissionRecovery.invalidate();
    overview = {
      phase: "generating",
      analysis: overview.analysis,
      aiChapters: sections.chapters && currentChapterSource().kind === "auto",
      progressText: "",
      generatedFor: clipKey,
      inflight: null
    };
    startWaitTicker();
    renderIfOpen();
    notifyOverviewChanged();

    const run = startOverviewRun(clipKey, forceRefresh, targetSlot, sections);
    if (overview.phase === "generating") {
      overview.inflight = run;
    }
    const cleanup = () => {
      removeExternalAbortListener?.();
      removeExternalAbortListener = null;
      if (overview.phase === "generating" && overview.inflight === run) {
        overview.inflight = null;
      }
      stopWaitTicker();
    };
    void (async () => {
      try {
        await run;
      } catch {
      } finally {
        cleanup();
      }
    })();
    return run;
  }

  function triggerReaderOverviewGeneration(
    { forceRefresh = false, manual = false }: { forceRefresh?: boolean; manual?: boolean } = {}
  ): Promise<void> {
    const config = currentOverviewConfig();
    const nativeActive = isNativeVideoActive();
    if (
      overview.phase === "generating" &&
      overview.inflight &&
      overview.generatedFor === currentOverviewKey()
    ) {
      return overview.inflight;
    }
    if (!hasAnyOverviewAiSection(config.sections)) {
      pendingManualOverview = false;
      if (getClipBody().length === 0 && !nativeActive) {
        markEmptyPhase();
      } else if (overview.phase !== "idle") {
        dropOverviewProduct();
      }
      renderIfOpen();
      notifyOverviewChanged();
      if (manual) {
        deps.onAllAiSectionsDisabled?.();
      }
      return Promise.resolve();
    }
    if (manual) {
      onDemandAsrAttemptedKey = "";
    }
    if (getClipBody().length === 0 && !nativeActive) {
      const identity = currentClipIdentity();
      const clipKey = identity.coordinatorKey;
      const hasExistingNativeResult =
        overview.analysis?.source === "native-media" &&
        overview.generatedFor === clipKey &&
        (overview.phase === "ready" || overview.phase === "partial");
      if (hasExistingNativeResult && !forceRefresh) {
        return Promise.resolve();
      }
      const effectiveManual = manual || pendingManualOverview;
      if (manual) {
        pendingManualOverview = true;
      }
      markEmptyPhase();
      renderIfOpen();
      notifyOverviewChanged();
      if (effectiveManual) {
        if (onDemandAsrInFlight) {
          return onDemandAsrInFlight;
        }
        const clip = deps.getClip();
        const fetchState = clip.subtitleFetchState;
        if (fetchState === "idle" && deps.ensureSubtitleFetch) {
          void deps.ensureSubtitleFetch();
          return Promise.resolve();
        }
        if (fetchState === "loading") {
          return Promise.resolve();
        }
        if (
          fetchState === "empty" &&
          deps.ensureOnDemandAsr &&
          canTriggerOnDemandAsrReason(clip.noSubtitleReason ?? null) &&
          onDemandAsrAttemptedKey !== clipKey
        ) {
          onDemandAsrAttemptedKey = clipKey;
          const startEpoch = taskEpoch;
          const startClipKey = currentClipIdentityKey();
          const requestedForceRefresh = forceRefresh;
          const ensureOnDemandAsr = deps.ensureOnDemandAsr;
          let run: Promise<void> | null = null;
          run = (async () => {
            try {
              const result = await ensureOnDemandAsr();
              if (
                disposed ||
                taskEpoch !== startEpoch ||
                currentClipIdentityKey() !== startClipKey ||
                !pendingManualOverview
              ) {
                return;
              }
              if (result.ok && getClipBody().length > 0) {
                await triggerReaderOverviewGeneration({
                  forceRefresh: requestedForceRefresh,
                  manual: true
                });
                return;
              }
              if (!result.ok && result.status !== "manual-only") {
                pendingManualOverview = false;
              }
              markEmptyPhase();
              renderIfOpen();
              notifyOverviewChanged();
            } finally {
              if (onDemandAsrInFlight === run) {
                onDemandAsrInFlight = null;
              }
            }
          })();
          onDemandAsrInFlight = run;
          return run;
        }
      }
      if (identity.site === "youtube" && identity.bvid && identity.cid && hasAnyOverviewAiSection(config.sections)) {
        return hydrateCachedOverviewIfAvailable(clipKey, config.sections).then(() => undefined);
      }
      return Promise.resolve();
    }
    const effectiveManual = manual || pendingManualOverview;
    pendingManualOverview = false;
    const clipKey = currentOverviewKey();
    const shouldUpgradeToNativeMedia =
      nativeActive &&
      effectiveManual &&
      (overview.phase === "ready" || overview.phase === "partial") &&
      overview.analysis.source !== "native-media";
    if (
      !forceRefresh &&
      !shouldUpgradeToNativeMedia &&
      overview.generatedFor === clipKey &&
      (overview.phase === "ready" ||
        overview.phase === "partial" ||
        (!effectiveManual && (overview.phase === "error" || overview.phase === "cancelled")))
    ) {
      return Promise.resolve();
    }
    if (overview.generatedFor !== clipKey) {
      dropOverviewProduct();
    }

    if (!effectiveManual && !forceRefresh && !config.autoGenerate) {
      renderIfOpen();
      return hydrateCachedOverviewIfAvailable(clipKey, config.sections).then(() => undefined);
    }

    clearPendingShortsDwell();

    if (!effectiveManual && !forceRefresh && isCurrentClipOnShorts()) {
      const startEpoch = taskEpoch;
      const shortsVideoId = extractYoutubeVideoId(currentClipUrl());
      return (async () => {
        const hitCache = await hydrateCachedOverviewIfAvailable(clipKey, config.sections);
        if (
          hitCache ||
          disposed ||
          taskEpoch !== startEpoch ||
          currentOverviewKey() !== clipKey ||
          !deps.isReadingViewOpen()
        ) {
          return;
        }
        const scheduled = shortsCoordinator.schedulePaidWork({
          videoId: shortsVideoId,
          manual: false,
          onStart: (shortsSignal) => {
            if (
              shortsSignal.aborted ||
              disposed ||
              taskEpoch !== startEpoch ||
              currentOverviewKey() !== clipKey ||
              !deps.isReadingViewOpen()
            ) {
              return;
            }
            void launchOverviewRun(clipKey, forceRefresh, config.sections, shortsSignal);
          }
        });
        cancelPendingShortsDwell = scheduled.cancel;
      })();
    }

    return launchOverviewRun(clipKey, forceRefresh, config.sections);
  }

  async function startOverviewRun(
    clipKey: string,
    forceRefresh: boolean,
    slot: ReaderOverviewInflightAbort,
    sections: OverviewAiSections
  ): Promise<void> {
    const preClip = deps.getClip();
    const preSite = currentClipIdentity(preClip).site;
    if (typeof deps.ensureCommunitySignals === "function") {
      const preCaps = getSiteCapabilities(preSite);
      const needHotComments =
        preCaps.supportsHotComments &&
        (forceRefresh ||
          !Array.isArray(preClip.hotComments) ||
          preClip.hotComments.length === 0 ||
          preClip.hotCommentsStatus !== "present");
      const needDanmaku =
        preCaps.supportsDanmaku &&
        (forceRefresh || !isReusableDanmakuDigest(preClip.danmakuDigest) || preClip.danmakuStatus !== "present");
      if (needHotComments || needDanmaku) {
        await deps
          .ensureCommunitySignals({
            site: preSite,
            videoId: preClip.bvid,
            cid: preClip.cid,
            durationSeconds: preClip.videoDuration,
            ...(preClip.authorMid ? { authorMid: preClip.authorMid } : {}),
            includeComments: needHotComments,
            includeDanmaku: needDanmaku,
            refresh: forceRefresh
          })
          .catch(() => undefined);
        if (inflightAbort !== slot || overview.generatedFor !== clipKey) {
          return;
        }
      }
    }
    const context = buildOverviewContext();
    const wasNativeVideoRun = Boolean(context.nativeVideo?.enabled);
    let resolvedPermissionOrigin: string | null = null;
    try {
      const { runOverviewAnalysis } = await deps.loadAnalysis();
      const provider = await deps.resolveProvider();
      resolvedPermissionOrigin = toPermissionMatchPattern(provider?.baseUrl);
      const analysis = await runOverviewAnalysis(
        {
          provider,
          context,
          forceRefresh,
          sections,
          thinkingLevel: OVERVIEW_THINKING_LEVEL,
          signal: slot.controller.signal
        },
        {
          onProgress: (notice) => {
            if (inflightAbort !== slot || overview.generatedFor !== clipKey || overview.phase !== "generating") {
              return;
            }
            overview.progressText = String(notice || "");
            slot.lastActivityAt = deps.now();
            renderGeneratingProgressIfOpen();
          },
          askCostGuard: (message) =>
            deps.confirm({ title: "确认生成全片概览", message, confirmText: "继续" })
        }
      );
      if (inflightAbort !== slot || overview.generatedFor !== clipKey) {
        return;
      }
      stopWaitTicker();
      permissionRecovery.invalidate();
      const phase = overviewResultPhase(analysis);
      overview = {
        phase,
        analysis,
        aiChapters: overview.aiChapters,
        generatedFor: clipKey
      };
      renderIfOpen();
      notifyOverviewChanged();
    } catch (error) {
      if (inflightAbort !== slot || overview.generatedFor !== clipKey) {
        return;
      }
      if (isCancelledError(error) || isAbortedMarkerError(error) || isAbortNamedError(error)) {
        if (cancelRequested || isCancelledError(error)) {
          clearOverviewToCancelled(
            isCancelledError(error) && !cancelRequested ? "费用确认已取消，未生成全片概览" : ""
          );
          renderIfOpen();
          notifyOverviewChanged();
          return;
        }
        dropOverviewProduct();
        renderIfOpen();
        notifyOverviewChanged();
        return;
      }
      stopWaitTicker();
      const rawErrorText = getErrorMessage(error, "概览生成失败");
      const isSetupError = classifyOverviewSetupError(rawErrorText) !== null;
      const permissionDenied =
        !isSetupError &&
        Boolean(resolvedPermissionOrigin) &&
        getHostPermissionGateStatus(error) === "denied";
      const nativeVideoFailed = wasNativeVideoRun && !isSetupError && !permissionDenied;
      overview = {
        phase: "error",
        analysis: overview.analysis,
        aiChapters: overview.aiChapters,
        errorText: nativeVideoFailed ? formatNativeVideoRuntimeError(error) : rawErrorText,
        ...(nativeVideoFailed ? { nativeVideoFailed: true } : {}),
        ...(permissionDenied && resolvedPermissionOrigin
          ? { permissionOrigin: resolvedPermissionOrigin, grantingPermission: false }
          : {}),
        generatedFor: overview.generatedFor
      };
      if (permissionDenied && resolvedPermissionOrigin) {
        permissionRecovery.arm(resolvedPermissionOrigin, { key: clipKey, epoch: taskEpoch });
      } else {
        permissionRecovery.invalidate();
      }
      renderIfOpen();
      notifyOverviewChanged();
    }
  }

  function grantOverviewPermission(): void {
    permissionRecovery.grant();
  }

  function recheckOverviewPermission(): Promise<void> {
    return permissionRecovery.recheck();
  }

  async function retryOverviewWithSubtitle(): Promise<void> {
    if (overview.phase === "generating") {
      return;
    }
    deps.nativeVideo?.setEnabled(false);
    if (overview.phase === "error" && overview.nativeVideoFailed) {
      dropOverviewProduct();
    }
    if (getClipBody().length > 0) {
      await triggerReaderOverviewGeneration({ forceRefresh: true, manual: true });
      return;
    }
    const fetchState = deps.getClip().subtitleFetchState;
    if (fetchState === "loading" || fetchState === "idle") {
      pendingManualOverview = true;
      markEmptyPhase({ switchedFromNativeVideo: true });
      renderIfOpen();
      notifyOverviewChanged();
      if (fetchState === "idle" && deps.ensureSubtitleFetch) {
        const startEpoch = taskEpoch;
        const startClipKey = currentClipIdentityKey();
        await deps.ensureSubtitleFetch();
        if (startEpoch !== taskEpoch || currentClipIdentityKey() !== startClipKey) {
          return;
        }
        if (getClipBody().length > 0 && overview.phase === "empty") {
          await triggerReaderOverviewGeneration({ forceRefresh: true, manual: true });
          return;
        }
        const afterFetchState = deps.getClip().subtitleFetchState;
        if (afterFetchState === "empty" || afterFetchState === "error") {
          pendingManualOverview = false;
        }
        renderIfOpen();
        notifyOverviewChanged();
      }
      return;
    }
    pendingManualOverview = false;
    markEmptyPhase({ switchedFromNativeVideo: true });
    renderIfOpen();
    notifyOverviewChanged();
  }

  function resetReaderOverviewState(): void {
    clearPendingShortsDwell();
    taskEpoch += 1;
    stopWaitTicker();
    permissionRecovery.invalidate();
    cancelRequested = false;
    pendingManualOverview = false;
    onDemandAsrInFlight = null;
    onDemandAsrAttemptedKey = "";
    overview = {
      phase: "idle",
      analysis: null,
      aiChapters: false,
      generatedFor: ""
    };
    notifyOverviewChanged();
  }

  function disposeOverviewCoordinator(): void {
    disposed = true;
    clearPendingShortsDwell();
    if (inflightAbort && !inflightAbort.controller.signal.aborted) {
      inflightAbort.controller.abort();
    }
    inflightAbort = null;
    stopWaitTicker();
    permissionRecovery.dispose();
    changeListeners.clear();
  }

  function getReaderOverviewPhase(): ReaderOverviewPhase {
    syncOverviewPhaseToClip();
    return overview.phase;
  }

  function getReaderOverviewSnapshot(): ReaderOverviewSnapshot {
    syncOverviewPhaseToClip();
    const clip = deps.getClip();
    const config = currentOverviewConfig();
    const nativeVideo = deps.nativeVideo?.getState();
    const base = {
      aiChapters: overview.aiChapters,
      generatedFor: overview.generatedFor,
      autoGenerate: config.autoGenerate,
      sections: config.sections,
      ...(nativeVideo !== undefined ? { nativeVideo } : {})
    };
    switch (overview.phase) {
      case "idle":
        return { ...base, phase: "idle", analysis: null };
      case "empty":
        return {
          ...base,
          phase: "empty",
          analysis: null,
          ...(overview.switchedFromNativeVideo ? { switchedFromNativeVideo: true } : {}),
          ...(pendingManualOverview ? { pendingManualOverview: true } : {}),
          ...(clip.subtitleFetchState !== undefined ? { subtitleFetchState: clip.subtitleFetchState } : {}),
          ...(clip.noSubtitleReason !== undefined ? { noSubtitleReason: clip.noSubtitleReason } : {})
        };
      case "generating":
        return {
          ...base,
          phase: "generating",
          analysis: overview.analysis,
          progressText: overview.progressText,
          stripText: generatingStripText(overview.progressText)
        };
      case "ready":
        return { ...base, phase: "ready", analysis: overview.analysis };
      case "partial":
        return { ...base, phase: "partial", analysis: overview.analysis };
      case "error":
        return {
          ...base,
          phase: "error",
          analysis: overview.analysis,
          errorText: overview.errorText,
          ...(overview.nativeVideoFailed ? { nativeVideoFailed: true } : {}),
          ...(overview.permissionOrigin
            ? {
                permissionOrigin: overview.permissionOrigin,
                grantingPermission: Boolean(overview.grantingPermission)
              }
            : {})
        };
      case "cancelled":
        return {
          ...base,
          phase: "cancelled",
          analysis: overview.analysis,
          errorText: overview.errorText
        };
      default: {
        const _exhaustive: never = overview;
        return _exhaustive;
      }
    }
  }

  function ensureReaderOverviewTab(): void {
    renderReadingOverviewNow();
    void triggerReaderOverviewGeneration();
  }

  deps.registerUiActions({
    generate: () => {
      void triggerReaderOverviewGeneration({ manual: true });
    },
    retry: () => {
      void triggerReaderOverviewGeneration({ forceRefresh: true, manual: true });
    },
    grantPermission: () => {
      grantOverviewPermission();
    },
    retryWithSubtitle: () => {
      void retryOverviewWithSubtitle();
    },
    cancel: () => {
      cancelReaderOverview();
    },
    setup: (errorClass: OverviewSetupErrorClass) => {
      const snapshotKey = currentOverviewKey();
      const snapshotEpoch = taskEpoch;
      deps.setupResume?.begin({
        errorClass,
        isStillValid: () =>
          (getClipBody().length > 0 || isNativeVideoActive()) &&
          snapshotKey === currentOverviewKey() &&
          snapshotEpoch === taskEpoch,
        onResume: () => triggerReaderOverviewGeneration({ forceRefresh: true, manual: true })
      });
    },
    openTranscribeSettings: () => {
      deps.openTranscribeSettings?.();
    },
    openOverviewSettings: () => {
      deps.openOverviewSettings?.();
    },
    toggleNativeVideo: () => {
      if (!deps.nativeVideo) {
        return;
      }
      const nextEnabled = deps.nativeVideo.toggle("overview");
      if (overview.phase === "error" && overview.nativeVideoFailed) {
        dropOverviewProduct();
      }
      syncOverviewPhaseToClip();
      renderIfOpen();
      notifyOverviewChanged();
      if (nextEnabled) {
        const alreadyShowingNative =
          (overview.phase === "ready" || overview.phase === "partial") &&
          overview.generatedFor === currentOverviewKey() &&
          overview.analysis.source === "native-media";
        if (!alreadyShowingNative && overview.phase !== "generating") {
          void triggerReaderOverviewGeneration({ forceRefresh: false, manual: true });
        }
      }
    }
  });

  return {
    trigger: triggerReaderOverviewGeneration,
    retryWithSubtitle: retryOverviewWithSubtitle,
    recheckPermission: recheckOverviewPermission,
    cancel: cancelReaderOverview,
    subscribe: subscribeOverviewChanges,
    reset: resetReaderOverviewState,
    dispose: disposeOverviewCoordinator,
    getPhase: getReaderOverviewPhase,
    getSnapshot: getReaderOverviewSnapshot,
    render: renderReadingOverviewNow,
    ensureTab: ensureReaderOverviewTab
  };
}
