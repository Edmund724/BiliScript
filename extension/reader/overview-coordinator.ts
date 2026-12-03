import { buildSubtitleSignature } from "../subtitle/signature.js";
import { resolveChapterSource, type ChapterSource } from "../shared/chapter-outline.js";
import {
  DEFAULT_OVERVIEW_GENERATION_CONFIG,
  hasAnyOverviewAiSection,
  normalizeOverviewAiSections,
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
import {
  fromLegacyVideoStoragePair,
  toLegacyVideoStoragePair,
  type VideoRef
} from "../shared/video-ref.js";
import type { OverviewAnalysis } from "../ai/analysis.js";
import { formatNativeVideoRuntimeError } from "../ai/native-video-error.js";
import type { NativeVideoContextPayload } from "../ai/youtube-native-video.js";
import type { AiContext, AiProvider, ChapterItem, HotComment } from "../ai/types.js";
import type { ConfirmDialogOptions } from "../ui/confirm-dialog.js";
import type { NoSubtitleReason, SubtitleBodyItem, SubtitleFetchState } from "../core/state.js";
import { classifyOverviewSetupError, type OverviewSetupErrorClass } from "../core/overview-setup-error.js";
import {
  checkHostPermissionViaBackground,
  getHostPermissionGateStatus,
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT,
  permissionDeniedErrorMessage,
  requestProviderOriginsViaBackground,
  toPermissionMatchPattern,
  type HostPermissionResult,
  type ProviderOriginsProxyResult
} from "../core/host-permissions.js";
import { getActiveReaderDocument, onActiveHostChange } from "../shared/active-host.js";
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
  description: string;
  hotComments: HotComment[];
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
  let waitTicker: ReturnType<typeof setInterval> | null = null;
  let cancelRequested = false;
  let pendingManualOverview = false;
  let taskEpoch = 0;
  const changeListeners = new Set<() => void>();
  let lastNotifiedSignature = "";
  let visibilityDoc: Document | null = null;
  let activeHostUnsubscribe: (() => void) | null = null;
  let disposed = false;

  function defaultGetActiveDocument(): Document | null {
    return typeof document !== "undefined" ? getActiveReaderDocument() : null;
  }

  function defaultOnActiveDocumentChange(listener: () => void): () => void {
    return onActiveHostChange(() => {
      listener();
    });
  }

  function handleVisibilityChange(): void {
    if (disposed || !visibilityDoc) {
      return;
    }
    if (visibilityDoc.visibilityState !== "visible" || visibilityDoc.hidden === true) {
      return;
    }
    void recheckOverviewPermission();
  }

  function detachPermissionVisibilityListener(): void {
    if (visibilityDoc) {
      visibilityDoc.removeEventListener("visibilitychange", handleVisibilityChange);
      visibilityDoc = null;
    }
    if (activeHostUnsubscribe) {
      activeHostUnsubscribe();
      activeHostUnsubscribe = null;
    }
  }

  function syncPermissionVisibilityListener(): void {
    const shouldListen =
      !disposed &&
      deps.isReadingViewOpen() &&
      overview.phase === "error" &&
      Boolean(overview.permissionOrigin);
    if (!shouldListen) {
      detachPermissionVisibilityListener();
      return;
    }
    const nextDoc = deps.getActiveDocument ? deps.getActiveDocument() : defaultGetActiveDocument();
    if (!nextDoc) {
      detachPermissionVisibilityListener();
      return;
    }
    if (visibilityDoc !== nextDoc) {
      if (visibilityDoc) {
        visibilityDoc.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      visibilityDoc = nextDoc;
      visibilityDoc.addEventListener("visibilitychange", handleVisibilityChange);
    }
    if (!activeHostUnsubscribe) {
      const subscribeHost = deps.onActiveDocumentChange ?? defaultOnActiveDocumentChange;
      activeHostUnsubscribe = subscribeHost(() => {
        syncPermissionVisibilityListener();
      });
    }
  }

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
    syncPermissionVisibilityListener();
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
        sections: { ...DEFAULT_OVERVIEW_GENERATION_CONFIG.sections }
      };
    }
    return {
      autoGenerate: raw.autoGenerate !== false,
      sections: normalizeOverviewAiSections(raw.sections)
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
    const { bvid, cid } = resolveOverviewStoragePair(clip);
    const chapterSource = currentChapterSource();
    const config = currentOverviewConfig();
    const signature = buildSubtitleSignature({
      lang: clip.selectedSubtitleLang,
      subtitleId: clip.selectedSubtitleId,
      subtitleUrl: clip.selectedSubtitleUrl,
      body: getClipBody(),
      chapters: chapterSource.signatureChapters,
      chapterOutline: chapterSource.chapters
    });
    return `${bvid}|${cid}|${signature}${overviewSectionsCacheSuffix(config.sections)}`;
  }

  function buildOverviewContext(): AiContext {
    const clip = deps.getClip();
    const { bvid, cid, site } = resolveOverviewStoragePair(clip);
    const supportsHotComments = getSiteCapabilities(site).supportsHotComments;
    const nativeVideoPayload = deps.nativeVideo?.getActivePayload() ?? null;
    const resolvedUrl = nativeVideoPayload?.videoUrl || clip.currentUrl || "";
    return {
      site,
      ...(resolvedUrl ? { url: resolvedUrl } : {}),
      bvid,
      cid,
      aid: clip.aid,
      title: clip.title,
      author: clip.author,
      videoDescription: clip.description,
      hotComments: supportsHotComments && Array.isArray(clip.hotComments) ? clip.hotComments : [],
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
    syncPermissionVisibilityListener();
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
    syncPermissionVisibilityListener();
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
  ): Promise<void> {
    try {
      const analysisMod = await deps.loadAnalysis();
      if (typeof analysisMod.loadCachedOverviewAnalysis !== "function") {
        return;
      }
      const cached = await analysisMod.loadCachedOverviewAnalysis(buildOverviewContext(), sections);
      if (!cached || currentOverviewKey() !== clipKey || overview.phase === "generating") {
        return;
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
    } catch {
    }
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
        return hydrateCachedOverviewIfAvailable(clipKey, config.sections);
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
      return hydrateCachedOverviewIfAvailable(clipKey, config.sections);
    }

    let slot = inflightAbort;
    if (!slot || slot.key !== clipKey || slot.controller.signal.aborted) {
      slot = { key: clipKey, controller: new AbortController(), startedAt: deps.now(), lastActivityAt: 0 };
      inflightAbort = slot;
    }
    cancelRequested = false;
    taskEpoch += 1;
    overview = {
      phase: "generating",
      analysis: overview.analysis,
      aiChapters: config.sections.chapters && currentChapterSource().kind === "auto",
      progressText: "",
      generatedFor: clipKey,
      inflight: null
    };
    startWaitTicker();
    renderIfOpen();
    notifyOverviewChanged();

    const run = startOverviewRun(clipKey, forceRefresh, slot, config.sections);
    if (overview.phase === "generating") {
      overview.inflight = run;
    }
    const cleanup = () => {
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

  async function startOverviewRun(
    clipKey: string,
    forceRefresh: boolean,
    slot: ReaderOverviewInflightAbort,
    sections: OverviewAiSections
  ): Promise<void> {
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
      renderIfOpen();
      notifyOverviewChanged();
    }
  }

  function grantOverviewPermission(): void {
    if (overview.phase !== "error" || !overview.permissionOrigin || overview.grantingPermission) {
      return;
    }
    const origin = overview.permissionOrigin;
    const snapshotKey = currentOverviewKey();
    const snapshotEpoch = taskEpoch;
    const requestPromise = (deps.requestHostPermissions ?? requestProviderOriginsViaBackground)([origin]);
    overview = {
      ...overview,
      grantingPermission: true
    };
    renderIfOpen();
    notifyOverviewChanged();

    void requestPromise.then(
      (result) => {
        if (
          !deps.isReadingViewOpen() ||
          currentOverviewKey() !== snapshotKey ||
          taskEpoch !== snapshotEpoch ||
          overview.phase !== "error"
        ) {
          return;
        }
        if (result?.ok) {
          void triggerReaderOverviewGeneration({ forceRefresh: true });
          return;
        }
        overview = {
          ...overview,
          grantingPermission: false,
          permissionOrigin: origin,
          errorText: result?.error || permissionDeniedErrorMessage([origin])
        };
        renderIfOpen();
        notifyOverviewChanged();
      },
      () => {
        if (
          !deps.isReadingViewOpen() ||
          currentOverviewKey() !== snapshotKey ||
          taskEpoch !== snapshotEpoch ||
          overview.phase !== "error"
        ) {
          return;
        }
        const { permissionOrigin: _omitOrigin, grantingPermission: _omitGranting, ...rest } = overview;
        overview = {
          ...rest,
          errorText: HOST_IPC_ERROR_HINT
        };
        renderIfOpen();
        notifyOverviewChanged();
      }
    );
  }

  async function recheckOverviewPermission(): Promise<void> {
    if (disposed || !deps.isReadingViewOpen()) {
      return;
    }
    if (overview.phase !== "error" || !overview.permissionOrigin) {
      return;
    }
    if (overview.grantingPermission) {
      return;
    }
    const snapshotKey = currentOverviewKey();
    const snapshotEpoch = taskEpoch;
    const prevOrigin = overview.permissionOrigin;

    const isStillCurrent = (): boolean =>
      !disposed &&
      deps.isReadingViewOpen() &&
      currentOverviewKey() === snapshotKey &&
      taskEpoch === snapshotEpoch &&
      overview.phase === "error" &&
      Boolean(overview.permissionOrigin) &&
      !overview.grantingPermission;

    const resumeOrResetIdle = (): void => {
      if (Boolean(deps.isOverviewTabActive?.()) || currentOverviewConfig().autoGenerate) {
        void triggerReaderOverviewGeneration({ forceRefresh: true });
        return;
      }
      dropOverviewProduct();
      renderIfOpen();
      notifyOverviewChanged();
    };

    let resolvedOrigin: string | null = null;
    let providerResolved = false;
    try {
      const provider = await deps.resolveProvider();
      resolvedOrigin = toPermissionMatchPattern(provider?.baseUrl);
      providerResolved = true;
    } catch {
      providerResolved = false;
    }

    if (!isStillCurrent()) {
      return;
    }

    if (!providerResolved) {
      resumeOrResetIdle();
      return;
    }

    const checkPermission = deps.checkHostPermission ?? checkHostPermissionViaBackground;
    const permission = await checkPermission(resolvedOrigin ?? "");

    if (!isStillCurrent()) {
      return;
    }

    if (permission.granted) {
      resumeOrResetIdle();
      return;
    }

    if (permission.status === "ipc-error") {
      const { permissionOrigin: _omitOrigin, grantingPermission: _omitGranting, ...rest } = overview;
      overview = {
        ...rest,
        errorText: HOST_IPC_ERROR_HINT
      };
      renderIfOpen();
      notifyOverviewChanged();
      return;
    }

    if (permission.status === "invalid-origin") {
      const { permissionOrigin: _omitOrigin, grantingPermission: _omitGranting, ...rest } = overview;
      overview = {
        ...rest,
        errorText: HOST_INVALID_ORIGIN_HINT
      };
      renderIfOpen();
      notifyOverviewChanged();
      return;
    }

    if (resolvedOrigin && resolvedOrigin !== prevOrigin) {
      overview = {
        ...overview,
        permissionOrigin: resolvedOrigin,
        grantingPermission: false,
        errorText: HOST_PERMISSION_HINT
      };
      renderIfOpen();
      notifyOverviewChanged();
    }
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
    taskEpoch += 1;
    stopWaitTicker();
    detachPermissionVisibilityListener();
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
    stopWaitTicker();
    detachPermissionVisibilityListener();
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
