import { buildSubtitleSignature } from "../subtitle/signature.js";
import { resolveChapterSource, type ChapterSource } from "../shared/chapter-outline.js";
import {
  extractDanmakuErrorReason,
  extractHotCommentsErrorReason
} from "../shared/community-notice.js";
import {
  DEFAULT_OVERVIEW_GENERATION_CONFIG,
  hasAnyOverviewAiSection,
  normalizeOverviewAiSections,
  overviewCommunityCacheSuffix,
  overviewSectionsCacheSuffix,
  type OverviewAiSections,
  type OverviewGenerationConfig
} from "../shared/overview-sections.js";
import {
  extractYoutubeVideoId,
  getSiteCapabilities,
  normalizeSiteId,
  resolveVideoStorageKey,
  type SiteId
} from "../shared/site.js";
import { isYoutubeShortsPage } from "../youtube/broadcast-phase.js";
import {
  shortsSwipeCoordinator,
  type ShortsSwipeCoordinator
} from "../youtube/shorts-swipe-coordinator.js";
import {
  fromLegacyVideoStoragePair,
  toLegacyVideoStoragePair,
  type VideoRef
} from "../shared/video-ref.js";
import type { OverviewAnalysis } from "../ai/analysis.js";
import { formatNativeVideoRuntimeError } from "../ai/native-video-error.js";
import type { NativeVideoContextPayload } from "../ai/youtube-native-video.js";
import type {
  AiContext,
  AiProvider,
  ChapterItem,
  DanmakuDigest,
  DanmakuStatus,
  HotComment,
  HotCommentsStatus
} from "../ai/types.js";
import type { ConfirmDialogOptions } from "../ui/confirm-dialog.js";
import type { NoSubtitleReason, SubtitleBodyItem, SubtitleFetchState } from "../core/state.js";
import { classifyOverviewSetupError, type OverviewSetupErrorClass } from "../core/overview-setup-error.js";
import {
  getHostPermissionGateStatus,
  toPermissionMatchPattern,
  type HostPermissionResult,
  type ProviderOriginsProxyResult
} from "../core/host-permissions.js";
import { createHostPermissionRecovery } from "./host-permission-recovery.js";
import { onReaderSettingsClosed } from "./settings-mode.js";
import {
  getErrorMessage,
  isAbortedMarkerError,
  isAbortNamedError,
  isCancelledError
} from "../shared/error-helpers.js";
import type { NativeVideoStateSnapshot } from "./native-video-state.js";
import {
  renderReadingOverview,
  updateGeneratingStripText,
  type OverviewUiActions
} from "./overview-ui.js";

export type ReaderOverviewPhase =
  | "idle"
  | "generating"
  | "ready"
  | "partial"
  | "error"
  | "empty"
  | "cancelled";

interface ReaderOverviewSnapshotBase {
  readonly aiChapters: boolean;
  readonly generatedFor: string;
  readonly autoGenerate?: boolean;
  readonly sections?: OverviewAiSections;
  readonly nativeVideo?: NativeVideoStateSnapshot;
  readonly nativeVideoFailed?: boolean;
}

export type ReaderOverviewSnapshot =
  | (ReaderOverviewSnapshotBase & {
      readonly phase: "idle";
      readonly analysis: null;
    })
  | (ReaderOverviewSnapshotBase & {
      readonly phase: "empty";
      readonly analysis: null;
      readonly switchedFromNativeVideo?: boolean;
      readonly subtitleFetchState?: SubtitleFetchState;
      readonly noSubtitleReason?: NoSubtitleReason;
    })
  | (ReaderOverviewSnapshotBase & {
      readonly phase: "generating";
      readonly analysis: OverviewAnalysis | null;
      readonly progressText: string;
      readonly stripText: string;
    })
  | (ReaderOverviewSnapshotBase & {
      readonly phase: "ready";
      readonly analysis: OverviewAnalysis;
    })
  | (ReaderOverviewSnapshotBase & {
      readonly phase: "partial";
      readonly analysis: OverviewAnalysis;
    })
  | (ReaderOverviewSnapshotBase & {
      readonly phase: "error";
      readonly analysis: OverviewAnalysis | null;
      readonly errorText: string;
      readonly nativeVideoFailed?: boolean;
      readonly permissionOrigin?: string;
      readonly grantingPermission?: boolean;
    })
  | (ReaderOverviewSnapshotBase & {
      readonly phase: "cancelled";
      readonly analysis: OverviewAnalysis | null;
      readonly errorText: string;
    });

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
  subtitleBody: SubtitleBodyItem[];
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

export interface CreateOverviewCoordinatorDeps {
  getClip(): OverviewClipSource;
  getOverviewConfig?(): OverviewGenerationConfig;
  nativeVideo?: NativeVideoCoordinatorPort;
  ensureSubtitleFetch?: () => Promise<void> | void;
  ensureHotComments?: () => Promise<void>;
  ensureDanmaku?: () => Promise<void>;
  isReadingViewOpen(): boolean;
  resolveProvider(): Promise<AiProvider>;
  loadAnalysis(): Promise<typeof import("../ai/analysis.js")>;
  confirm(options: ConfirmDialogOptions): Promise<boolean>;
  registerUiActions(actions: OverviewUiActions): void;
  setupResume?: {
    begin(request: OverviewSetupRequest): void;
  };
  openTranscribeSettings?: () => void;
  openOverviewSettings?: () => void;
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
    return resolveClipSite(deps.getClip()) === "youtube" && isYoutubeShortsPage(currentClipUrl());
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
    const body = deps.getClip().subtitleBody;
    return Array.isArray(body) ? body : [];
  }

  function resolveClipVideoRef(clip: OverviewClipSource): VideoRef | null {
    return fromLegacyVideoStoragePair({
      ...(clip.site !== undefined ? { site: clip.site } : {}),
      bvid: clip.bvid,
      cid: clip.cid
    });
  }

  function resolveClipSite(clip: OverviewClipSource): SiteId {
    const ref = resolveClipVideoRef(clip);
    if (ref) {
      switch (ref.site) {
        case "bilibili":
          return "bilibili";
        case "youtube":
          return "youtube";
        default: {
          const _exhaustive: never = ref;
          return _exhaustive;
        }
      }
    }
    return normalizeSiteId(clip.site);
  }

  function currentChapterSource(): ChapterSource {
    const clip = deps.getClip();
    const supportsHotComments = getSiteCapabilities(resolveClipSite(clip)).supportsHotComments;
    return resolveChapterSource(clip.description, supportsHotComments ? clip.hotComments : [], clip.chapters);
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

  function resolveOverviewStoragePair(clip: OverviewClipSource): { bvid: string; cid: string; site: SiteId } {
    const ref = resolveClipVideoRef(clip);
    const pair = ref ? toLegacyVideoStoragePair(ref) : null;
    const site = resolveClipSite(clip);
    let bvid = pair ? pair.bvid : clip.bvid;
    let cid = pair ? pair.cid : clip.cid;
    if ((!bvid || !cid) && site === "youtube") {
      const nativePayload = deps.nativeVideo?.getActivePayload();
      const ytId =
        extractYoutubeVideoId(nativePayload?.videoUrl) ||
        extractYoutubeVideoId(clip.currentUrl);
      if (ytId) {
        const storageKey = resolveVideoStorageKey("youtube", ytId);
        bvid = storageKey.bvid;
        cid = storageKey.cid;
      }
    }
    return { bvid, cid, site };
  }

  function currentClipIdentityKey(): string {
    const { bvid, cid } = resolveOverviewStoragePair(deps.getClip());
    return `${bvid}|${cid}`;
  }

  function currentOverviewKey(): string {
    const clip = deps.getClip();
    const { bvid, cid, site } = resolveOverviewStoragePair(clip);
    const chapterSource = currentChapterSource();
    const config = currentOverviewConfig();
    const caps = getSiteCapabilities(site);
    const signature = buildSubtitleSignature({
      lang: clip.selectedSubtitleLang,
      subtitleId: clip.selectedSubtitleId,
      subtitleUrl: clip.selectedSubtitleUrl,
      body: getClipBody(),
      chapters: chapterSource.signatureChapters,
      chapterOutline: chapterSource.chapters
    });
    const communitySuffix = overviewCommunityCacheSuffix({
      includeComments: config.includeComments === true && caps.supportsHotComments,
      includeDanmaku: config.includeDanmaku === true && caps.supportsDanmaku
    });
    return `${bvid}|${cid}|${signature}${communitySuffix}${overviewSectionsCacheSuffix(config.sections)}`;
  }

  function buildOverviewContext(): AiContext {
    const clip = deps.getClip();
    const config = currentOverviewConfig();
    const { bvid, cid, site } = resolveOverviewStoragePair(clip);
    const caps = getSiteCapabilities(site);
    const supportsHotComments = caps.supportsHotComments;
    const supportsDanmaku = caps.supportsDanmaku;
    const includeComments = supportsHotComments && config.includeComments === true;
    const includeDanmaku = supportsDanmaku && config.includeDanmaku === true;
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
    pendingManualOverview = false;
    clearPendingShortsDwell();
    if (overview.phase !== "generating") {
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
      const phase =
        (Array.isArray(cached.failedRanges) && cached.failedRanges.length > 0) || cached.summaryFailed
          ? "partial"
          : "ready";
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
    if (getClipBody().length === 0 && !nativeActive) {
      const clipKey = currentOverviewKey();
      const hasExistingNativeResult =
        overview.analysis?.source === "native-media" &&
        overview.generatedFor === clipKey &&
        (overview.phase === "ready" || overview.phase === "partial");
      if (hasExistingNativeResult && !forceRefresh) {
        return Promise.resolve();
      }
      if (manual) {
        pendingManualOverview = true;
      }
      markEmptyPhase();
      renderIfOpen();
      notifyOverviewChanged();
      const { bvid, cid, site } = resolveOverviewStoragePair(deps.getClip());
      if (site === "youtube" && bvid && cid && hasAnyOverviewAiSection(config.sections)) {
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

    if (!hasAnyOverviewAiSection(config.sections)) {
      renderIfOpen();
      notifyOverviewChanged();
      return Promise.resolve();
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
    const preSite = resolveClipSite(preClip);
    const preConfig = currentOverviewConfig();
    const preCaps = getSiteCapabilities(preSite);
    const ensureHotComments = deps.ensureHotComments;
    const ensureDanmaku = deps.ensureDanmaku;
    const needHotComments =
      preConfig.includeComments === true &&
      preCaps.supportsHotComments &&
      typeof ensureHotComments === "function" &&
      (forceRefresh ||
        !Array.isArray(preClip.hotComments) ||
        preClip.hotComments.length === 0 ||
        preClip.hotCommentsStatus !== "present");
    const needDanmaku =
      preConfig.includeDanmaku === true &&
      preCaps.supportsDanmaku &&
      typeof ensureDanmaku === "function" &&
      (forceRefresh || preClip.danmakuDigest == null || preClip.danmakuStatus !== "present");
    if (needHotComments || needDanmaku) {
      await Promise.all([
        needHotComments ? ensureHotComments().catch(() => undefined) : Promise.resolve(),
        needDanmaku ? ensureDanmaku().catch(() => undefined) : Promise.resolve()
      ]);
      if (inflightAbort !== slot || overview.generatedFor !== clipKey) {
        return;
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
          thinkingLevel: "off",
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
      const phase =
        (Array.isArray(analysis.failedRanges) && analysis.failedRanges.length > 0) || analysis.summaryFailed
          ? "partial"
          : "ready";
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
