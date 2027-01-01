import { installDesktopReaderWidgets } from "../ui/desktop-widgets.js";
import type { KnownSettings, Settings } from "@biliscript/core/settings/defaults";
import { getReaderShellState, state, transitionReaderShell } from "@biliscript/reader/state/page-state";
import { contentEventBus, getCurrentClipScope } from "../shared/content-event-bus.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { bindReadingFont } from "./reading-font.js";
import { createDisposableContext, type DisposableContext } from "../shared/disposable-context.js";
import {
  activeById,
  getOpenerDocument,
  isReaderDetached
} from "@biliscript/reader/shared/active-host";
import {
  blurActiveFocusInside,
  formatDetachedWindowTitle,
  syncDetachedWindowHostTitle,
  teardownDetachedViewHost
} from "./window/detached.js";
import { normalizeReaderTheme } from "@biliscript/core/settings/validators";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { requestSubtitleRefresh, persistReaderSettingsThroughSeam, subscribeReaderPresenter, notifyReaderPresenter, registerReaderPorts, readerPorts } from "./event-bus.js";
import type { ReaderPresenterEvent } from "./event-bus.js";
import { logWarn } from "@biliscript/core/shared/logging";
import {
  ensureSecondarySubtitleForCurrentClip,
  refreshSecondaryForSegmentationChange
} from "./subtitle/secondary-track.js";

import {
  hydrateReaderStateFromSettings,
  applyReadingViewPresentation,
  syncReaderExternalTheme
} from "./presentation.js";
import {
  resolveEffectiveTheme,
  watchExternalThemeChanges,
  writeThemeSnapshot
} from "../shared/host-theme.js";
import { READER_CLOSE_ATTRS, READER_READY_ATTR } from "./presentation-fields.js";
import { clearSubtitleNotice, showSubtitleNotice } from "./subtitle/notice.js";
import { cancelAllPanelOverlapTransitions } from "@biliscript/reader/ui/panel-switch-motion";

import { ids } from "@biliscript/reader/shared/dom-ids";
import { getReaderActiveScriptTab, type ReaderScriptTab } from "@biliscript/reader/state/tab-state";
import { persistReaderReloadRestoreState } from "./page-guard.js";
import {
  beginClosingScriptHost,
  closeScriptHost,
  openScriptHost,
  relayoutScriptHost,
  waitForScriptAnchor
} from "./script-host.js";

import { loadReaderScriptTab } from "./script-tab-persistence.js";
import { activateScriptTab } from "./script-tab-activation.js";
import {
  projectReaderSettingsMode,
  openReaderSettingsMode,
  closeReaderSettingsMode,
  focusWithoutScroll
} from "./settings-mode.js";
import { showPanelToast } from "@biliscript/reader/ui/panel-toast";
import { resolveOverviewConfigFromSettings } from "@biliscript/core/shared/overview-sections";
import { SETTINGS_PANEL_DOM_IDS } from "@biliscript/reader/ui/settings/dom-ids";
import { ensureReaderChatTab, isReaderChatTabLoaded } from "./chat/lazy-tab.js";
import { countVideoNoteDraftChars, loadVideoNoteDraft } from "../notes/note-draft-store.js";
import { syncNoteDraftHeaderUi } from "./chat/note-draft-header-ui.js";
import {
  cancelReadingSubtitleAppend,
  ensureReadingSubtitleRenderedUpTo,
  setReadingSubtitleBatchHook
} from "@biliscript/reader/views/batched-render";
import { createSubtitleSearch } from "./subtitle/search.js";
import {
  bindTranscribeStatusBus,
  clearSubtitleListSurface,
  handleAsrPreviewUpdated,
  projectSubtitleList,
  syncTranscribeStatus
} from "./subtitle/transcribe-banner.js";
import {
  clearPartSearch,
  createSubtitleToolbar,
  type SubtitleToolbar
} from "./subtitle/tab-ui.js";
import { clearPendingExplainIntent } from "./explain-intent.js";
import { applySubtitleHighlightsToRange } from "./subtitle/highlights-ui.js";
import {
  beginReaderAiSetupFlow,
  beginReaderAsrSetupFlow,
  invalidateReaderSetupFlows
} from "./setup-resume.js";
import { closeReaderExplainCard } from "./explain-card.js";
import { unbindReadingExplainEvents } from "./explain-pop-ui.js";
import { stopReadingSpeech } from "./speech.js";
import { closeQuoteShareModal } from "@biliscript/reader/views/quote-share-modal";
import { closeCommandPalette } from "./command-palette.js";
import {
  disposeReaderPlayerSession,
  ensureReaderPlayerSession
} from "./player-session.js";
import {
  createOverviewCoordinator,
  type ReaderOverviewCoordinator,
  type ReaderOverviewPhase,
  type ReaderOverviewSnapshot
} from "./overview/coordinator.js";
import {
  registerOverviewUiActions,
  renderReadingOverview as renderReadingOverviewUi
} from "./overview/ui.js";
import { ensureOnDemandAsrSubtitle } from "../asr/asr-trigger.js";
import { nativeVideoState } from "./native-video-state.js";
import { registerReaderOverviewSource } from "./overview/live-source.js";
import { resolveActiveProvider } from "../ai/active-provider.js";
import { confirmDialog, dismissConfirmDialog } from "@biliscript/reader/ui/confirm-dialog";
import {
  createViewRender,
  getRenderableSubtitleItems,
  renderReaderPanels
} from "./view-render.js";
import { clearTurnCapturedFrameCache } from "@biliscript/reader/notes/turn-frame-cache";
import { extractYoutubeVideoId } from "@biliscript/reader/shared/site";
import { isYoutubeShortsPage } from "../youtube/broadcast-phase.js";
import { shortsSwipeCoordinator } from "../youtube/shorts-swipe-coordinator.js";
import { disposeAllWidgets } from "../ui/lazy-widget.js";
import { isNativeSidePanelHost } from "../shared/runtime-capabilities.js";
import { generalPanel, isWorkbenchVideoReader } from "../general/panel-link.js";

installDesktopReaderWidgets();
registerReaderPorts({
  syncReadingViewPlayback,
  noteManualReaderInteraction,
  flushReadingSubtitleToIndex: ensureReadingSubtitleRenderedUpTo
});

subscribeReaderPresenter(handleReaderPresenterNotification);

setReadingSubtitleBatchHook((fromIndex, toIndex) => {
  subtitleSearch.handleRangeAppended(fromIndex, toIndex);
  applySubtitleHighlightsToRange(activeById(ids.readingSubtitleList), fromIndex, toIndex);
}
);
bindTranscribeStatusBus();
export const subtitleToolbar: SubtitleToolbar = createSubtitleToolbar({
  onNotice: (text) => notifyReaderPresenter({ kind: "notice", text })
});
subtitleToolbar.bindEvents();

const subtitleSearch = createSubtitleSearch({
  getSearchInput: () => activeById(ids.readingSearchInput, "input"),
  getSubtitleList: () => activeById(ids.readingSubtitleList),
  flushReadingSubtitleToIndex: (itemIndex) => readerPorts.flushReadingSubtitleToIndex(itemIndex),
  noteManualReaderInteraction: () => noteManualReaderInteraction(),
  projectTranscribeSearchList: (searchQuery) => projectSubtitleList({ searchQuery })
});

export function refreshReadingSubtitleSearch(
  options: { preserveIndex?: boolean; scroll?: boolean } = {}
): void {
  subtitleSearch.refresh(options);
}

export function moveReadingSubtitleSearch(direction: 1 | -1): void {
  subtitleSearch.move(direction);
}

export function clearReadingSubtitleSearch(): void {
  clearPartSearch();
  subtitleSearch.clear();
}

const overviewCoordinator: ReaderOverviewCoordinator = createOverviewCoordinator({
  getClip: () => state.clip,
  getOverviewConfig: () => resolveOverviewConfigFromSettings(state.settings),
  shouldShowChapterHotspots: () => state.settings?.overviewDanmakuHotspots === true,
  loadChapterDanmaku: async ({ bvid, cid, videoDuration, authorMid }) => {
    const { fetchSiteDanmakuWithLedger, createEphemeralCommunityLedger } = await import("../subtitle/fetcher.js");
    const { digest } = await fetchSiteDanmakuWithLedger({
      site: "bilibili", videoId: bvid, cid, durationSeconds: videoDuration,
      ...(authorMid ? { authorMid } : {})
    }, { clipState: createEphemeralCommunityLedger() });
    return digest;
  },
  nativeVideo: nativeVideoState,
  ensureSubtitleFetch: () => maybeRefreshReaderSubtitleInBackground(),
  ensureOnDemandAsr: () => ensureOnDemandAsrSubtitle(),
  ensureCommunitySignals: (opts) =>
    import("../subtitle/fetcher.js").then((mod) =>
      mod
        .ensureSiteCommunitySignals({
          ...opts,
          includeHighLikedReplies: true,
          notifyPresenter: true
        })
        .then(() => undefined)
    ),
  isReadingViewOpen: () => state.reader.readingViewOpen,
  isOverviewTabActive: () => getReaderActiveScriptTab() === "overview",
  resolveProvider: () => resolveActiveProvider(),
  getChatThinkingLevel: () => state.settings?.chatThinkingLevel,
  shouldSuggestQuestions: () => state.settings.autoGenerateQuestions,
  loadAnalysis: () => import("../ai/analysis.js"),
  confirm: (options) =>
    state.settings?.enableCostGuard === true
      ? confirmDialog({ ...options, allowHostPortal: true })
      : Promise.resolve(true),
  registerUiActions: (actions) => registerOverviewUiActions(actions),
  setupResume: {
    begin: (request) => {
      void beginReaderAiSetupFlow({
        scope: "overview",
        errorClass: request.errorClass,
        isStillValid: request.isStillValid,
        onResume: () => {
          const resumePromise = request.onResume();
          closeReaderSettingsMode({ restoreFocus: false });
          void resumePromise.then(() => {
            const overviewBody = activeById(ids.readingOverviewBody);
            if (overviewBody) {
              if (overviewBody.tabIndex < 0) overviewBody.tabIndex = -1;
              focusWithoutScroll(overviewBody);
              return;
            }
            focusWithoutScroll(activeById(ids.readingTabOverview));
          });
        },
        onCancel: (reason) => {
          if (reason === "stale") {
            closeReaderSettingsMode({ restoreFocus: false });
            focusWithoutScroll(activeById(ids.readingTabOverview));
          }
        }
      });
    }
  },
  openTranscribeSettings: () => {
    void beginReaderAsrSetupFlow();
  },
  openOverviewSettings: () => {
    openReaderSettingsMode();
    activeById(SETTINGS_PANEL_DOM_IDS.openAiPromptBtn, "button")?.click();
  },
  onAllAiSectionsDisabled: () => {
    showPanelToast("已关闭全部 AI 概览内容，请前往设置开启", 4000);
  },
  now: () => Date.now(),
  setInterval: (...args) => setInterval(...args),
  clearInterval: (...args) => clearInterval(...args)
});
export { overviewCoordinator };

nativeVideoState.subscribe(() => {
  if (state.reader.readingViewOpen) {
    renderReadingOverview();
  }
});

contentEventBus.on("clip:switch-start", (event) => {
  if (isYoutubeShortsPage(event.url)) {
    shortsSwipeCoordinator.onVideoSwitch(extractYoutubeVideoId(event.url));
  } else {
    shortsSwipeCoordinator.abortInflightPaidRequests();
  }
  nativeVideoState.resetForClipSwitch(event.signature);
  void nativeVideoState.refresh(() => state.clip);
});

watchStorageKeys(() => {
  void nativeVideoState.refresh(() => state.clip);
}, {
  sync: ["aiProviders", "defaultModel", "defaultAiModel"],
  local: ["aiProviderKeys"]
});

registerReaderOverviewSource({
  getSnapshot: () => overviewCoordinator.getSnapshot(),
  subscribe: (listener) => overviewCoordinator.subscribe(listener),
  ensureOverview: async (options) => {
    await overviewCoordinator.trigger({ ...options, manual: true });
    return overviewCoordinator.getSnapshot();
  },
  cancel: () => overviewCoordinator.cancel()
});

export const triggerReaderOverviewGeneration = (
  options?: { forceRefresh?: boolean; manual?: boolean; deep?: boolean }
): Promise<void> => overviewCoordinator.trigger(options);
export const cancelReaderOverview = (): void => overviewCoordinator.cancel();
export const resetReaderOverviewState = (): void => overviewCoordinator.reset();
export const getReaderOverviewPhase = (): ReaderOverviewPhase => overviewCoordinator.getPhase();
export const getReaderOverviewSnapshot = (): ReaderOverviewSnapshot =>
  overviewCoordinator.getSnapshot();
export const ensureReaderOverviewTab = (): void => {
  void nativeVideoState.refresh(() => state.clip);
  overviewCoordinator.ensureTab();
};

export function renderReadingOverview(snapshot?: ReaderOverviewSnapshot): void {
  if (snapshot) {
    renderReadingOverviewUi(snapshot);
  } else {
    overviewCoordinator.render();
  }
}

const viewRender = createViewRender({
  sessionProjections: [
    { id: "subtitle-search", project: () => subtitleSearch.refresh({ scroll: false }) },
    { id: "transcribe-banner", project: syncTranscribeStatus },
    { id: "overview", project: () => renderReadingOverview() },
    { id: "subtitle-toolbar", project: () => subtitleToolbar.render() }
  ]
});
export const renderReadingView = viewRender.render;
export const READER_VIEW_PROJECTIONS = viewRender.projections;

import {
  startReadingViewSync,
  stopReadingViewSync,
  syncReadingViewPlayback,
  noteManualReaderInteraction,
  resetReaderScrollFollow,
  updateReaderFollowState
} from "./sync.js";

import { kickSubtitleFetch } from "../subtitle/kick-subtitle-fetch.js";
import { onSubtitlePanelOpen } from "../ocr/task.js";

let subtitleReadyNotificationSeq = 0;

async function maybeRefreshReaderSubtitleInBackground() {
  const notifiedBeforeKick = subtitleReadyNotificationSeq;
  const syncIfNotAlreadyNotified = () => {
    if (subtitleReadyNotificationSeq !== notifiedBeforeKick) {
      return;
    }
    syncReaderWithCurrentClipState();
  };
  await kickSubtitleFetch(() => requestSubtitleRefresh(), {
    skipIfInHandOrInFlight: true,
    awaitVideoMetadata: true,
    recheckAfterVideoMetadata: true,
    signal: getCurrentClipScope().signal,
    onChainLoadFailed: (error) =>
      logWarn("[BILISCRIPT] subtitle refresh (summarize chain load) failed", { error }),
    continueAfterChainLoadFailed: true,
    onRefreshFailed: (error) => logWarn("[BILISCRIPT] subtitle refresh failed", { error }),
    onInHandOrInFlight: syncIfNotAlreadyNotified,
    afterRefreshSettled: syncIfNotAlreadyNotified
  });
}

export interface ReaderSubtitleReadyOptions {
  syncPlayback?: boolean;
  ensureSecondarySubtitle?: boolean;
  triggerMode?: "always" | "if-subtitles-present";
}

export function onReaderSubtitleReady(options: ReaderSubtitleReadyOptions = {}) {
  const {
    syncPlayback = false,
    ensureSecondarySubtitle = false,
    triggerMode = "always"
  } = options;

  if (state.reader.readingViewOpen) {
    if (isReaderDetached()) {
      applyReadingViewPresentation();
      const clipTitle = String(state.clip.title || "").trim();
      if (clipTitle) {
        syncDetachedWindowHostTitle(formatDetachedWindowTitle(clipTitle));
      }
    } else {
      relayoutScriptHost();
    }
    renderReadingView();

    if (syncPlayback) {
      startReadingViewSync();
      state.reader.setNextScrollBehavior("auto");
      syncReadingViewPlayback(true);
    }

    const shouldTrigger = triggerMode === "always" || state.clip.subtitleBody.length > 0;
    if (shouldTrigger) {
      triggerReaderOverviewGeneration();
    }
  }

  if (ensureSecondarySubtitle) {
    ensureSecondarySubtitleForCurrentClip();
  }
}

function syncReaderWithCurrentClipState() {
  if (!state.reader.readingViewOpen) {
    return;
  }
  onReaderSubtitleReady({
    ensureSecondarySubtitle: true,
    triggerMode: "if-subtitles-present"
  });
}

export function handleReaderPresenterNotification(event: ReaderPresenterEvent): void {
  switch (event.kind) {
    case "reset":
      stopReadingSpeech();
      clearSubtitleNotice();
      stopReadingViewSync();
      resetReaderScrollFollow();
      closeReaderExplainCard();
      closeQuoteShareModal({ restoreFocus: false });
      closeCommandPalette();
      clearPendingExplainIntent();
      clearTurnCapturedFrameCache();
      disposeAllWidgets();
      invalidateReaderSetupFlows("all");
      nativeVideoState.resetForClipSwitch(state.clip.currentClipSignature);
      resetReaderOverviewState();
      if (state.reader.readingViewOpen && isReaderDetached()) {
        syncDetachedWindowHostTitle("文摘");
      }
      return;
    case "subtitle-ready":
      subtitleReadyNotificationSeq += 1;
      nativeVideoState.syncClip(() => state.clip, { ensureProvider: true });
      onReaderSubtitleReady({
        syncPlayback: true,
        ensureSecondarySubtitle: true,
        triggerMode: "always"
      });
      return;
    case "rerender":
      nativeVideoState.syncClip(() => state.clip, { ensureProvider: true });
      if (state.reader.readingViewOpen) {
        if (isReaderDetached()) {
          const clipTitle = String(state.clip.title || "").trim();
          if (clipTitle) {
            syncDetachedWindowHostTitle(formatDetachedWindowTitle(clipTitle));
          }
        }
        renderReadingView();
        void syncNoteDraftTriggerIndicator();
        if (getRenderableSubtitleItems().length > 0) {
          state.reader.setNextScrollBehavior("auto");
          syncReadingViewPlayback(true);
        }
      }
      return;
    case "secondary-subtitle-ready":
      if (state.reader.readingViewOpen) {
        renderReadingView();
        void syncNoteDraftTriggerIndicator();
        if (getRenderableSubtitleItems().length > 0) {
          state.reader.setNextScrollBehavior("auto");
          syncReadingViewPlayback(true);
        }
      }
      return;
    case "segmentation-updated":
      refreshSecondaryForSegmentationChange();
      if (state.reader.readingViewOpen) {
        renderReadingView();
        if (getRenderableSubtitleItems().length > 0) {
          state.reader.setNextScrollBehavior("auto");
          syncReadingViewPlayback(true);
        }
      }
      return;
    case "asr-preview-updated":
      if (state.reader.readingViewOpen) {
        handleAsrPreviewUpdated(() => {
          subtitleSearch.refresh({ preserveIndex: true, scroll: false });
          syncReadingViewPlayback();
        });
      }
      return;
    case "notice":
      showSubtitleNotice(event.text);
      return;
    default: {
      const _exhaustive: never = event;
      return _exhaustive;
    }
  }
}

const READER_TAB_BUTTON_IDS = {
  subtitle: ids.readingTabSubtitle,
  overview: ids.readingTabOverview,
  chat: ids.readingTabChat
} as const;

let readerReturnFocus: HTMLElement | null = null;
let restoreReaderFocusOnClose = false;
let readerFocusRestorePending = false;
let readerPanelScope: DisposableContext | null = null;

export function getReaderPanelSignal(): AbortSignal | undefined {
  return readerPanelScope?.signal;
}

function findReadingView(): HTMLElement | null {
  return activeById(ids.readingView) ?? getOpenerDocument().getElementById(ids.readingView);
}

function requireReadingView(): HTMLElement {
  const readingView = findReadingView();
  if (!readingView) {
    throw new Error(`Missing node: ${ids.readingView}`);
  }
  return readingView;
}

export function focusReadingView(): void {
  const tabId = READER_TAB_BUTTON_IDS[getReaderActiveScriptTab()];
  focusWithoutScroll(activeById(tabId) ?? activeById(ids.readingCloseBtn));
}

function captureReaderReturnFocus(readingView: HTMLElement): void {
  const openerDoc = getOpenerDocument();
  const active = openerDoc.activeElement;
  readerFocusRestorePending = false;
  restoreReaderFocusOnClose = false;
  readerReturnFocus = active instanceof HTMLElement &&
    active !== openerDoc.body &&
    active !== openerDoc.documentElement &&
    !readingView.contains(active)
    ? active
    : null;
}

function isReaderFocusTargetAvailable(target: HTMLElement | null, readingView: HTMLElement | null): target is HTMLElement {
  return Boolean(
    target?.isConnected &&
    (!readingView || !readingView.contains(target)) &&
    !target.closest("[hidden], [aria-hidden='true']") &&
    !(target instanceof HTMLButtonElement && target.disabled)
  );
}

export function restoreReadingViewFocus(): void {
  if (!readerFocusRestorePending) return;
  readerFocusRestorePending = false;
  const returnFocus = readerReturnFocus;
  readerReturnFocus = null;
  if (state.reader.readingViewOpen) return;
  const openerDoc = getOpenerDocument();
  const readingView =
    activeById(ids.readingView) ?? openerDoc.getElementById(ids.readingView);
  const active = openerDoc.activeElement;
  if (
    active instanceof Node &&
    active !== openerDoc.body &&
    active !== openerDoc.documentElement &&
    (!readingView || !readingView.contains(active))
  ) {
    return;
  }
  const scriptButton = openerDoc.getElementById("biliscript-script-button");
  const target = isReaderFocusTargetAvailable(returnFocus, readingView)
    ? returnFocus
    : isReaderFocusTargetAvailable(scriptButton, readingView)
      ? scriptButton
      : null;
  if (target) {
    focusWithoutScroll(target);
    return;
  }
  const root = openerDoc.getElementById(ids.root);
  if (root) {
    root.tabIndex = -1;
    focusWithoutScroll(root);
  }
}

let reloadRestoreBound = false;

function bindReloadRestoreOnPageHide(): void {
  if (reloadRestoreBound) {
    return;
  }
  reloadRestoreBound = true;
  window.addEventListener("pagehide", () => {
    const s = getReaderShellState();
    persistReaderReloadRestoreState(s === "open" || s === "entering");
  });
}

export async function enterReaderMode(
  mode: "open" | "restore" = "open",
  restoredTab?: ReaderScriptTab
) {
  if (!isNativeSidePanelHost()) {
    persistReaderReloadRestoreState(false);
    bindReloadRestoreOnPageHide();
  }
  const readingView = requireReadingView();
  captureReaderReturnFocus(readingView);
  readerPanelScope?.dispose();
  readerPanelScope = createDisposableContext();
  bindReadingFont(readingView, readerPanelScope);
  transitionReaderShell("open");
  if (!isReaderDetached()) {
    document.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    document.body.setAttribute("data-biliscript-reader-mode", "1");
  }
  document.body.setAttribute("data-biliscript-reading-active", "1");
  hydrateReaderStateFromSettings(state.settings);
  applyReadingViewPresentation();
  watchExternalThemeChanges(
    () => {
      syncReaderExternalTheme();
    },
    { signal: readerPanelScope.signal }
  );
  if (generalPanel() || isWorkbenchVideoReader()) {
    openReaderViewShell(readingView, mode);
    await activateScriptTab("chat", { persist: false, consumeIntent: false });
    return;
  }
  const restoredScriptTab = restoredTab ?? await loadReaderScriptTab();
  await activateScriptTab(restoredScriptTab, { persist: false });
  await waitForScriptAnchor();
  openScriptHost();
  openReaderViewShell(readingView, mode);
  onSubtitlePanelOpen();
  ensureReaderPlayerSession();
  onReaderSubtitleReady({
    syncPlayback: true,
    ensureSecondarySubtitle: true,
    triggerMode: "always"
  });
  void nativeVideoState.refresh(() => state.clip);
  void maybeRefreshReaderSubtitleInBackground();
  void syncNoteDraftTriggerIndicator();
}

let noteDraftIndicatorSeq = 0;

async function syncNoteDraftTriggerIndicator(): Promise<void> {
  if (isReaderChatTabLoaded()) {
    const chat = await ensureReaderChatTab().catch(() => null);
    await chat?.refreshNoteDraftIndicator();
    return;
  }
  const btn = activeById(ids.readingChatNoteDraftBtn, "button");
  const badge = activeById(ids.readingChatNoteDraftBadge);
  const moreBtn = activeById(ids.readingChatMoreBtn, "button");
  const moreNoteDraftBtn = activeById(ids.readingChatMoreNoteDraftBtn, "button");
  if (!btn && !moreBtn && !moreNoteDraftBtn) return;
  const seq = ++noteDraftIndicatorSeq;
  const bvid = String(state.clip.bvid || "").trim();
  const url = String(state.clip.currentUrl || (typeof location !== "undefined" ? location.href : "")).trim();
  const rec = bvid || url
    ? await loadVideoNoteDraft({ site: state.clip.site, bvid, cid: String(state.clip.cid || "").trim(), url }).catch(() => null)
    : null;
  if (seq !== noteDraftIndicatorSeq || isReaderChatTabLoaded()) return;
  syncNoteDraftHeaderUi(
    {
      triggerBtn: btn,
      triggerBadge: badge,
      moreBtn,
      moreNoteDraftBtn
    },
    countVideoNoteDraftChars(rec?.markdown ?? "")
  );
}

function setReadingViewInert(readingView: HTMLElement, inert: boolean): void {
  readingView.inert = inert;
  readingView.toggleAttribute("inert", inert);
}

function openReaderViewShell(
  readingView = requireReadingView(),
  mode: "open" | "restore" = "open"
) {
  if (!readingView) {
    return;
  }
  if (mode === "restore") {
    readingView.setAttribute("data-biliscript-reader-restore", "1");
    requestAnimationFrame(() => {
      readingView.removeAttribute("data-biliscript-reader-restore");
    });
  }
  readingView.hidden = false;
  setReadingViewInert(readingView, false);
  readingView.classList.remove("closing");
  readingView.classList.add("open", "reader-page");
  readingView.setAttribute("aria-hidden", "false");
  setReadingViewReady(true);
  focusReadingView();
}

export function beginClosingReadingView(
  options: { preserveFocusRestore?: boolean } = {}
): boolean {
  const readingView = findReadingView();
  if (!readingView) {
    restoreReaderFocusOnClose = Boolean(options.preserveFocusRestore);
    if (isReaderChatTabLoaded()) {
      void closeChatSessionQuietly();
    }
    return false;
  }
  const wasOpen = readingView.classList.contains("open");
  restoreReaderFocusOnClose =
    Boolean(options.preserveFocusRestore) || blurActiveFocusInside(readingView);
  setReadingViewInert(readingView, true);
  readingView.classList.remove("open");
  readingView.classList.add("closing");
  readingView.setAttribute("aria-hidden", "true");
  beginClosingScriptHost(getOpenerDocument());
  if (isReaderChatTabLoaded()) {
    void closeChatSessionQuietly();
  }
  disposeReaderPlayerSession("panel-close");
  return wasOpen;
}

export function closeReadingView() {
  stopReadingSpeech();
  disposeReaderPlayerSession("panel-close");
  const openerDoc = getOpenerDocument();
  let readingView = findReadingView();
  const hadFocusInside = readingView ? blurActiveFocusInside(readingView) : false;
  readerFocusRestorePending = restoreReaderFocusOnClose || hadFocusInside;
  restoreReaderFocusOnClose = false;
  if (!readerFocusRestorePending) {
    readerReturnFocus = null;
  }
  const teardown = teardownDetachedViewHost({
    readingView,
    rootId: ids.root,
    closeWindow: true,
    onDetachedModeChange: (mode) => state.reader.setDetachedMode(mode)
  });
  readingView = teardown.readingView;
  cancelAllPanelOverlapTransitions();
  transitionReaderShell("closed");
  state.reader.setViewReady(false);
  state.reader.setSettingsExpanded(false);
  projectReaderSettingsMode();
  state.reader.setNextScrollBehavior("smooth");
  resetReaderScrollFollow();

  if (readingView) {
    readingView.classList.remove("open", "closing", "reader-page");
    readingView.hidden = true;
    setReadingViewInert(readingView, false);
    readingView.getAnimations?.().forEach((animation) => animation.cancel());
    readingView.setAttribute("aria-hidden", "true");
    readingView.setAttribute(READER_READY_ATTR, "0");
    readingView.removeAttribute("data-biliscript-reader-restore");
    readingView.removeAttribute("data-biliscript-detached");
    readingView.removeAttribute("data-biliscript-script-dock");
    for (const attr of READER_CLOSE_ATTRS.readingView) {
      readingView.removeAttribute(attr);
    }
  }
  for (const attr of READER_CLOSE_ATTRS.body) {
    openerDoc.body.removeAttribute(attr);
  }
  for (const attr of READER_CLOSE_ATTRS.html) {
    openerDoc.documentElement.removeAttribute(attr);
  }
  cancelReadingSubtitleAppend();
  clearReadingSubtitleSearch();
  clearPendingExplainIntent();
  invalidateReaderSetupFlows("all");
  dismissConfirmDialog();
  closeReaderExplainCard();
  closeQuoteShareModal({ restoreFocus: false });
  closeCommandPalette();
  disposeAllWidgets();
  unbindReadingExplainEvents();
  if (isReaderChatTabLoaded()) {
    void closeChatSessionQuietly();
  }
  resetReaderOverviewState();
  stopReadingViewSync();
  closeScriptHost();
  if (readingView) {
    clearSubtitleListSurface(readingView.querySelector<HTMLElement>(`#${ids.readingSubtitleList}`));
    const overviewBody = readingView.querySelector<HTMLElement>(`#${ids.readingOverviewBody}`);
    if (overviewBody) {
      overviewBody.textContent = "";
    }
    const chatHistoryList = readingView.querySelector<HTMLElement>(`#${ids.readingChatHistoryList}`);
    if (chatHistoryList) {
      chatHistoryList.textContent = "";
    }
    readingView
      .querySelectorAll<HTMLElement>('[data-panel-modal-host="1"]')
      .forEach((node) => node.remove());
  }
  readerPanelScope?.dispose();
  readerPanelScope = null;
}

async function closeChatSessionQuietly(): Promise<void> {
  try {
    const chat = await ensureReaderChatTab();
    await chat.closeChatSession();
  } catch {
  }
}

export function updateReaderPreferences(next: Partial<Settings>, { persist = true } = {}) {
  const mode = normalizeReaderTheme(next.readerTheme ?? state.reader.readingThemeMode);
  const resolved = resolveEffectiveTheme(mode, getOpenerDocument());
  state.reader.setThemeMode(mode);
  state.reader.setTheme(resolved);
  const patch: Partial<KnownSettings> = {
    readerTheme: mode,
    readerThemeUserSet: true
  };
  state.patchSettings(patch);
  writeThemeSnapshot({
    mode,
    palette: state.reader.readingPalette || "flyme",
    resolved
  });
  applyReadingViewPresentation();
  renderReaderPanels();
  if (persist) {
    persistReaderSettingsThroughSeam(patch);
  }
}

function setReadingViewReady(ready: boolean) {
  state.reader.setViewReady(Boolean(ready));
  const readingView =
    activeById(ids.readingView) ?? getOpenerDocument().getElementById(ids.readingView);
  if (!readingView) {
    return;
  }
  readingView.setAttribute(READER_READY_ATTR, state.reader.readingViewReady ? "1" : "0");
  readingView.setAttribute("aria-busy", state.reader.readingViewReady ? "false" : "true");
}

