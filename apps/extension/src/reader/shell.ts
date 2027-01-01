import { SCROLL_AREAS } from "@biliscript/reader/views/scroll-areas";
import { getRuntimeCapabilities, isNativeSidePanelHost } from "../shared/runtime-capabilities.js";
import { suppressUntil } from "../ai/player-ai-state.js";
import { buildReaderModeUrl, replaceReaderModeUrl } from "../bilibili/reader-url.js";
import { isBrowserSidePanelModeEnabled } from "../shared/side-panel-page-state.js";
import {
  isReaderMode,
  stripReaderModeUrl,
  supportsReaderModeUrlSync
} from "../bilibili/video-id-shared.js";
import { ensureReaderChatTab } from "./chat/lazy-tab.js";
import { generalPanel, isWorkbenchVideoReader } from "../general/panel-link.js";
import { loadReaderScriptTab } from "./script-tab-persistence.js";
import { activateScriptTab } from "./script-tab-activation.js";
import { createSerialQueue } from "../shared/serial-queue.js";
import { ensureUiReady } from "../ui/lazy-ui.js";
import { SCROLL_TOP_ACTIVE_ATTR, syncScrollTopRecedeState } from "@biliscript/reader/ui/spring-motion";
import { loadPlayerAi, isPlayerAiLoaded } from "../ai/lazy-player-ai.js";
import { ensureReaderDomain } from "./lazy-reader.js";
import {
  clearMirroredStyles,
  ensureReaderStyles,
  removeReaderStyles,
  syncStylesToDocument
} from "../shared/style-injector.js";
import { applyPrePaintReaderTheme } from "../shared/host-theme.js";
import { logWarn, logWarnAlways } from "@biliscript/core/shared/logging";
import { contentEventBus } from "../shared/content-event-bus.js";
import {
  activeById,
  getActiveReaderDocument,
  getOpenerDocument,
  getOpenerWindow,
  isReaderDetached,
  registerDetachedModeSwitchHandler
} from "@biliscript/reader/shared/active-host";
import {
  clampDetachedWindowBounds,
  loadDetachedWindowBounds,
  resolveInitialDetachedWindowBounds,
  saveDetachedWindowBounds,
  type DetachedWindowBounds
} from "../core/detached-bounds-store.js";
import { normalizeDetachedWindowMode } from "@biliscript/core/settings/validators";
import { clipState, getReaderShellState, isReaderViewOpen, state, transitionReaderShell } from "@biliscript/reader/state/page-state";
import { getReaderActiveScriptTab } from "@biliscript/reader/state/tab-state";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { clearAutoOpenSuppression } from "./auto-open-suppression.js";
import { rememberClosedCollection } from "./auto-open-collection.js";
import { isReaderShellIntact } from "./shell-intact.js";
import { requestUiCommand } from "./event-bus.js";
import type { LiveSettingsTarget } from "../live/fullscreen-live-overlay.js";
import {
  closeDetachedWindowHost,
  focusDetachedWindowHost,
  formatDetachedWindowTitle,
  getDetachedWindowHost,
  getMountedDetachedDocument,
  hasDetachedHostState,
  isDetachedWindowClosed,
  mountViewInDetachedHost,
  openDetachedWindowHost,
  switchDetachedWindowHostMode,
  teardownDetachedViewHost,
  type DetachedWindowMode
} from "./window/detached.js";
import { closeScriptHost, openScriptHost } from "./script-host.js";
import type { PlayerAiActionMode } from "@biliscript/core/settings/defaults";
import { detectActiveSite, extractYoutubeVideoId } from "@biliscript/reader/shared/site";
import {
  YOUTUBE_BROADCAST_RESTRICTED_MESSAGE,
  isYoutubeBroadcastRestricted,
  resolveYoutubeBroadcastPhase
} from "../youtube/broadcast-phase.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import {
  UNSUPPORTED_PAGE_TOAST_DURATION_MS,
  renderUnsupportedPageToast
} from "../shared/page-toast.js";
import { prefersActiveReducedMotion } from "@biliscript/reader/shared/cross-doc";
import {
  clearReaderUndoCapsule,
  ensureReaderUndoCapsule,
  resetReaderUndoControllerForTests
} from "./undo-controller.js";

export { isReaderShellIntact };
export {
  applyReaderMigrationSnapshot,
  captureReaderMigrationSnapshot,
  closeOverlayForSidePanelMigration
} from "./window/side-panel-migration.js";

export type ReaderShellIntent = "open" | "restore" | "chat" | "overview";

export type ReaderShellExitReason = "manual" | "navigation" | "migration";

export interface ExitReaderShellOptions {
  skipTransition?: boolean;
  reason?: ReaderShellExitReason;
}

export interface EnterReaderShellOptions {
  readerUrl: string;
  intent: ReaderShellIntent;
  prompt?: string;
  chatMode?: PlayerAiActionMode;
  chatTurnKind?: "player-ai" | "video-note";
  settingsTarget?: LiveSettingsTarget;
}

function isYoutubeSiteActive(): boolean {
  return state.clip.site === "youtube" || detectActiveSite() === "youtube";
}

export async function checkYoutubeBroadcastRestricted(): Promise<string | null> {
  if (!isYoutubeSiteActive()) {
    return null;
  }
  if (isNativeSidePanelHost()) {
    if (isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)) {
      renderUnsupportedPageToast(
        YOUTUBE_BROADCAST_RESTRICTED_MESSAGE,
        UNSUPPORTED_PAGE_TOAST_DURATION_MS
      );
      return YOUTUBE_BROADCAST_RESTRICTED_MESSAGE;
    }
    return null;
  }
  const targetId = extractYoutubeVideoId(location.href);
  try {
    const resp = await sendRuntimeMessage({ type: "youtube-page-snapshot" });
    if (resp?.ok && resp.snapshot) {
      const snapId = String(resp.snapshot.videoId || "").trim();
      if (!targetId || !snapId || snapId === targetId) {
        const phase = resolveYoutubeBroadcastPhase(resp.snapshot);
        clipState.setYoutubeBroadcastPhase(phase);
        clipState.setYoutubeIsLiveNow(phase === "live-now");
        if (isYoutubeBroadcastRestricted(phase)) {
          renderUnsupportedPageToast(
            YOUTUBE_BROADCAST_RESTRICTED_MESSAGE,
            UNSUPPORTED_PAGE_TOAST_DURATION_MS
          );
          return YOUTUBE_BROADCAST_RESTRICTED_MESSAGE;
        }
        return null;
      }
    }
  } catch {
  }
  if (isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)) {
    renderUnsupportedPageToast(
      YOUTUBE_BROADCAST_RESTRICTED_MESSAGE,
      UNSUPPORTED_PAGE_TOAST_DURATION_MS
    );
    return YOUTUBE_BROADCAST_RESTRICTED_MESSAGE;
  }
  return null;
}

function shouldSyncReaderModeUrl(url: string = location.href): boolean {
  return (
    !isNativeSidePanelHost() &&
    !isBrowserSidePanelModeEnabled() &&
    !isYoutubeSiteActive() &&
    supportsReaderModeUrlSync(url)
  );
}

function resolveDetachedWindowTitle(): string {
  return formatDetachedWindowTitle(state.clip.title, getOpenerDocument().title);
}

function resolveReaderEntryUrl(readerUrl: string): string {
  if (readerUrl || isReaderViewOpen()) {
    return readerUrl;
  }
  return buildReaderModeUrl(location.href);
}

interface ReaderEntrySequenceOptions {
  readerUrl: string;
  intent?: ReaderShellIntent;
  beforeEntry?: () => Promise<void>;
}

const shellTransactionQueue = createSerialQueue();

function runReaderEntryExclusive(run: () => Promise<void>): Promise<void> {
  return shellTransactionQueue.enqueue(run);
}

function runReaderShellEnterTransaction(
  run: () => Promise<void>,
  onEnterFailed: (error: unknown) => void
): Promise<void> {
  return runReaderEntryExclusive(async () => {
    if (getReaderShellState() === "closed") {
      transitionReaderShell("entering");
    }
    await run();
  }).catch((error) => {
    if (getReaderShellState() === "entering") {
      transitionReaderShell("closed");
      logWarnAlways("[BILISCRIPT] reading shell enter transaction failed, state rolled back to closed", error);
    }
    onEnterFailed(error);
    throw error;
  });
}

async function runReaderEntrySequence(options: ReaderEntrySequenceOptions): Promise<void> {
  pendingDetachedExitFocusRestore = false;
  const opening = !isReaderViewOpen();
  const [restoredTab] = await Promise.all([
    opening && options.intent === "restore" && !generalPanel() && !isWorkbenchVideoReader()
      ? loadReaderScriptTab()
      : undefined,
    opening ? ensureReaderStyles() : undefined,
    ensureUiReady()
  ]);
  await options.beforeEntry?.();
  if (isReaderViewOpen() && !options.intent) {
    return;
  }
  const syncUrl = shouldSyncReaderModeUrl();
  const readerUrl = syncUrl ? resolveReaderEntryUrl(options.readerUrl) : "";
  if ((!syncUrl && !isReaderViewOpen()) || (syncUrl && readerUrl)) {
    if (syncUrl && readerUrl) {
      replaceReaderModeUrl(readerUrl);
    }
    if (!opening) await ensureReaderStyles();
    applyPrePaintReaderTheme(state.settings);
    document.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    document.body.setAttribute("data-biliscript-reader-mode", "1");
    const readingView = document.getElementById(ids.readingView);
    if (readingView) {
      void window.getComputedStyle(readingView).display;
    }
  }
  if (!isReaderViewOpen()) {
    const reader = await ensureReaderDomain();
    const firstTab = options.intent === "overview" || options.intent === "chat" ? options.intent : restoredTab;
    await reader.enterReaderMode(options.intent === "restore" ? "restore" : "open", firstTab);
  } else if (options.intent === "open") {
    const reader = await ensureReaderDomain();
    reader.focusReadingView();
  }
  ensureReaderUndoCapsule();
}

interface ReaderExitDomain {
  beginClosingReadingView: (options?: { preserveFocusRestore?: boolean }) => boolean;
  closeReadingView: () => void;
  restoreReadingViewFocus: () => void;
}

function waitForReaderExitTransition(readingView: HTMLElement): Promise<void> {
  if (prefersActiveReducedMotion(readingView)) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let timeout = 0;
    const finish = () => {
      window.clearTimeout(timeout);
      readingView.removeEventListener("transitionend", onTransitionEnd);
      resolve();
    };
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === readingView && event.propertyName === "translate") {
        finish();
      }
    };
    readingView.addEventListener("transitionend", onTransitionEnd);
    timeout = window.setTimeout(finish, 400);
  });
}

const DETACHED_NOTICE_ID = "biliscript-reading-detached-notice";
const DETACHED_NOTICE_DURATION_MS = 6000;

let detachedNoticeTimer = 0;
let pendingDetachedExternalClose = false;
let pendingDetachedExitFocusRestore = false;

interface ScrollSnapshotEntry {
  element: HTMLElement;
  top: number;
  left: number;
}

const SCROLL_CONTAINERS = [
  SCROLL_AREAS,
  `[${SCROLL_TOP_ACTIVE_ATTR}]`,
  "input, pre, table, .chat-input-backdrop, .chat-msg-edit-backdrop"
].join(", ");

function captureScrollPositions(readingView: HTMLElement | null): ScrollSnapshotEntry[] {
  if (!readingView) {
    return [];
  }
  const entries: ScrollSnapshotEntry[] = [];
  const capture = (element: HTMLElement) => {
    const { scrollTop: top, scrollLeft: left } = element;
    if (top !== 0 || left !== 0 || element.hasAttribute(SCROLL_TOP_ACTIVE_ATTR)) {
      entries.push({ element, top, left });
    }
  };
  capture(readingView);
  readingView.querySelectorAll<HTMLElement>(SCROLL_CONTAINERS).forEach(capture);
  return entries;
}

function restoreScrollPositions(entries: ScrollSnapshotEntry[], targetWin: Window): void {
  if (entries.length === 0) {
    return;
  }
  const apply = () => {
    for (const { element, top, left } of entries) {
      if (!element.isConnected) {
        continue;
      }
      element.scrollTop = top;
      element.scrollLeft = left;
      if (element.hasAttribute(SCROLL_TOP_ACTIVE_ATTR)) {
        syncScrollTopRecedeState(element);
      }
    }
  };
  apply();
  if (typeof targetWin.requestAnimationFrame === "function") {
    targetWin.requestAnimationFrame(apply);
  }
}

function findReadingViewAcrossHosts(): HTMLElement | null {
  return (
    activeById(ids.readingView) ??
    getMountedDetachedDocument()?.getElementById(ids.readingView) ??
    getOpenerDocument().getElementById(ids.readingView)
  );
}

function clearDetachedNotice(readingView?: HTMLElement | null): void {
  if (detachedNoticeTimer) {
    getOpenerWindow().clearTimeout(detachedNoticeTimer);
    detachedNoticeTimer = 0;
  }
  const view = readingView ?? findReadingViewAcrossHosts();
  const notice =
    view?.querySelector<HTMLElement>(`#${DETACHED_NOTICE_ID}`) ??
    activeById(DETACHED_NOTICE_ID) ??
    getOpenerDocument().getElementById(DETACHED_NOTICE_ID);
  if (!notice) {
    return;
  }
  notice.textContent = "";
  notice.hidden = true;
}

function showDetachedNotice(readingView: HTMLElement | null, text: string): void {
  clearDetachedNotice(readingView);
  const view = readingView ?? findReadingViewAcrossHosts();
  if (!view) {
    return;
  }
  let notice =
    view.querySelector<HTMLElement>(`#${DETACHED_NOTICE_ID}`) ??
    activeById(DETACHED_NOTICE_ID);
  if (!notice) {
    const ownerDoc = view.ownerDocument || getActiveReaderDocument();
    notice = ownerDoc.createElement("p");
    notice.id = DETACHED_NOTICE_ID;
    notice.className = "biliscript-reading-detached-notice";
    notice.setAttribute("role", "status");
    notice.setAttribute("aria-live", "polite");
    const hostPanel =
      view.querySelector<HTMLElement>(`#${ids.readingScriptPanel}`) ?? view;
    hostPanel.appendChild(notice);
  }
  notice.textContent = text;
  notice.hidden = false;
  detachedNoticeTimer = getOpenerWindow().setTimeout(() => {
    clearDetachedNotice();
  }, DETACHED_NOTICE_DURATION_MS);
}

function syncReaderDetachedMode(mode: DetachedWindowMode | null): void {
  state.reader.setDetachedMode(mode);
}

function reclaimDetachedReadingViewToOpener(
  options: { closeWindow?: boolean; blurFocus?: boolean } = {}
): HTMLElement | null {
  const readingView = findReadingViewAcrossHosts();
  clearDetachedNotice(readingView);
  const result = teardownDetachedViewHost({
    readingView,
    rootId: ids.root,
    closeWindow: options.closeWindow ?? false,
    blurFocus: options.blurFocus ?? false,
    onDetachedModeChange: syncReaderDetachedMode
  });
  if (result.blurredFocus) {
    pendingDetachedExitFocusRestore = true;
  }
  return result.readingView;
}

function restoreOpenerInPageReadingView(readingView: HTMLElement | null): void {
  const openerDoc = getOpenerDocument();
  openerDoc.documentElement.setAttribute("data-biliscript-reader-mode", "1");
  openerDoc.body.setAttribute("data-biliscript-reader-mode", "1");
  openerDoc.body.setAttribute("data-biliscript-reading-active", "1");
  if (readingView) {
    readingView.setAttribute("data-biliscript-reader-restore", "1");
    readingView.hidden = false;
    readingView.classList.remove("closing");
    readingView.classList.add("open", "reader-page");
    readingView.setAttribute("aria-hidden", "false");
    void readingView.getBoundingClientRect();
    const openerWin = getOpenerWindow();
    if (typeof openerWin?.requestAnimationFrame === "function") {
      openerWin.requestAnimationFrame(() => {
        readingView.removeAttribute("data-biliscript-reader-restore");
      });
    } else {
      readingView.removeAttribute("data-biliscript-reader-restore");
    }
  }
  openScriptHost();
}

async function finalizeRedockToOpener(
  presentation: typeof import("./presentation.js"),
  scrollSnapshot: ScrollSnapshotEntry[]
): Promise<void> {
  presentation.applyReadingViewPresentation();
  restoreScrollPositions(scrollSnapshot, getOpenerWindow());
  const reader = await ensureReaderDomain();
  if (
    isReaderViewOpen() &&
    !isReaderDetached() &&
    !getOpenerDocument()
      .getElementById(ids.readingView)
      ?.querySelector('[data-panel-modal-host="1"]:not([data-biliscript-closing="1"])')
  ) {
    reader.focusReadingView();
  }
}

function handleDetachedExternalClose(): void {
  const scrollSnapshot = captureScrollPositions(findReadingViewAcrossHosts());
  if (!isReaderViewOpen()) {
    reclaimDetachedReadingViewToOpener();
    return;
  }
  pendingDetachedExternalClose = true;
  pendingDetachedExitFocusRestore = false;
  const readingView = reclaimDetachedReadingViewToOpener();
  if (readingView) {
    restoreOpenerInPageReadingView(readingView);
  }
  void shellTransactionQueue
    .enqueue(async () => {
      if (!pendingDetachedExternalClose) {
        return;
      }
      pendingDetachedExternalClose = false;
      if (!isReaderViewOpen() || isReaderDetached()) {
        return;
      }
      const presentation = await import("./presentation.js");
      if (!isReaderViewOpen() || isReaderDetached()) {
        return;
      }
      await finalizeRedockToOpener(presentation, scrollSnapshot);
    })
    .catch((error) => {
      pendingDetachedExternalClose = false;
      logWarn("[BILISCRIPT] detached external redock failed", error);
    });
}

registerDetachedModeSwitchHandler((mode) => switchDetachedWindowMode(mode));

async function resolveDetachedBoundsForOpen(): Promise<DetachedWindowBounds> {
  const saved = await loadDetachedWindowBounds();
  return resolveInitialDetachedWindowBounds({
    saved,
    customPanelWidthEnabled: state.settings?.customPanelWidthEnabled === true,
    customPanelWidth: state.settings?.customPanelWidth,
    availHeight: getOpenerWindow().screen?.availHeight
  });
}

async function closeReaderViewAfterTransition(
  reader: ReaderExitDomain,
  options: { skipTransition?: boolean; preserveFocusRestore?: boolean } = {}
): Promise<void> {
  const readingView =
    activeById(ids.readingView) ?? getOpenerDocument().getElementById(ids.readingView);
  const shouldWait = reader.beginClosingReadingView(
    options.preserveFocusRestore ? { preserveFocusRestore: true } : undefined
  );
  if (!options.skipTransition && shouldWait && readingView) {
    await waitForReaderExitTransition(readingView);
  }
  reader.closeReadingView();
}

async function restoreSelfHealBeforeEntry(
  options: { skipTransition?: boolean } = {}
): Promise<void> {
  if (!isReaderViewOpen() || isReaderShellIntact()) {
    return;
  }
  const wasDetached =
    pendingDetachedExternalClose || hasDetachedHostState(state.reader.readingDetached);
  pendingDetachedExternalClose = false;
  if (wasDetached) {
    reclaimDetachedReadingViewToOpener({ closeWindow: true, blurFocus: true });
  }
  pendingDetachedExitFocusRestore = false;
  try {
    const reader = await ensureReaderDomain();
    await closeReaderViewAfterTransition(reader, {
      skipTransition: options.skipTransition || wasDetached
    });
  } catch (error) {
    logWarn("[BILISCRIPT] reading view restore: close failed", error);
  }
}

async function syncPlayerAiQuickButton(action: "remove" | "restore"): Promise<void> {
  try {
    const playerAi = await loadPlayerAi();
    if (action === "restore") playerAi.schedulePlayerAiQuickActionSync(0);
    else playerAi.removePlayerAiQuickActionButton();
  } catch {
  }
}

async function dispatchChatEntryIntent(options: {
  chatMode?: PlayerAiActionMode;
  prompt: string;
  chatTurnKind?: "player-ai" | "video-note";
}): Promise<void> {
  if (options.chatMode === "note") {
    const chat = await ensureReaderChatTab();
    await chat.runVideoNotePrompt();
    return;
  }
  if (options.prompt) {
    const chat = await ensureReaderChatTab();
    if (options.chatTurnKind) {
      await chat.runQuickActionPrompt(options.prompt, { turnKind: options.chatTurnKind });
    } else {
      await chat.runQuickActionPrompt(options.prompt);
    }
    return;
  }
  if (getReaderActiveScriptTab() !== "chat" || state.reader.readingSettingsExpanded) {
    await activateScriptTab("chat", { consumeIntent: false });
  }
}

async function dispatchOverviewEntryIntent(): Promise<void> {
  if (getReaderActiveScriptTab() !== "overview" || state.reader.readingSettingsExpanded) {
    await activateScriptTab("overview", { consumeIntent: false });
  }
  const reader = await ensureReaderDomain();
  void reader.triggerReaderOverviewGeneration({ manual: true });
}

export async function selectPageReaderView(action: import("../general/panel-link.js").PageReaderAction): Promise<void> {
  if (action === "new") {
    const chat = await ensureReaderChatTab();
    await chat.startNewChatConversation();
    return;
  }
  await activateScriptTab(action, { consumeIntent: false, persist: false });
}

export function enterReaderShell(options: EnterReaderShellOptions): Promise<void> {
  const { intent, chatMode, chatTurnKind } = options;
  const readerUrl = String(options.readerUrl || "").trim();
  const prompt = String(options.prompt || "").trim();
  const onFailed = (error: unknown): void => {
    logWarn(
      intent === "open"
        ? "[BILISCRIPT] reading mode trigger failed"
        : intent === "restore"
          ? "[BILISCRIPT] reading view restore failed"
          : intent === "overview"
            ? "[BILISCRIPT] reading overview trigger failed"
            : "[BILISCRIPT] reading chat trigger failed",
      error
    );
  };

  const alreadyDetached = isReaderViewOpen() && isReaderDetached();

  clearAutoOpenSuppression();
  suppressUntil(Date.now() + 2500);

  if (
    intent !== "restore" &&
    !alreadyDetached &&
    (isPlayerAiLoaded() || Boolean(document.getElementById("biliscript-player-ai-quick-action")))
  ) {
    void syncPlayerAiQuickButton("remove");
  }
  return runReaderShellEnterTransaction(async () => {
    if (intent !== "restore") {
      const restricted = await checkYoutubeBroadcastRestricted();
      if (restricted) {
        throw new Error(restricted);
      }
    }
    if (isReaderViewOpen() && isReaderDetached()) {
      if (intent === "restore") {
        if (isReaderShellIntact()) {
          return;
        }
        await restoreSelfHealBeforeEntry({ skipTransition: true });
        if (getReaderShellState() === "closed") {
          transitionReaderShell("entering");
        }
      } else {
        focusDetachedWindowHost();
        if (intent === "open") {
          const reader = await ensureReaderDomain();
          reader.focusReadingView();
        } else if (intent === "chat") {
          await dispatchChatEntryIntent({
            ...(chatMode !== undefined ? { chatMode } : {}),
            prompt,
            ...(chatTurnKind !== undefined ? { chatTurnKind } : {})
          });
        } else if (intent === "overview") {
          await dispatchOverviewEntryIntent();
        }
        if (options.settingsTarget) {
          requestUiCommand("open-settings", { target: options.settingsTarget });
        }
        return;
      }
    }
    await runReaderEntrySequence({
      readerUrl,
      intent,
      ...(intent === "restore" ? { beforeEntry: restoreSelfHealBeforeEntry } : {})
    });
    if (intent === "chat") {
      await dispatchChatEntryIntent({
        ...(chatMode !== undefined ? { chatMode } : {}),
        prompt,
        ...(chatTurnKind !== undefined ? { chatTurnKind } : {})
      });
    } else if (intent === "overview") {
      await dispatchOverviewEntryIntent();
    }
    if (options.settingsTarget) {
      requestUiCommand("open-settings", { target: options.settingsTarget });
    }
  }, onFailed);
}

export interface EnterReaderShellOnUrlNavigationOptions {
  readerUrl: string;
  onEnterFailed?: (error: unknown) => void;
}

export function enterReaderShellOnUrlNavigation(
  options: EnterReaderShellOnUrlNavigationOptions
): Promise<void> {
  const onEnterFailed = (error: unknown): void => {
    if (options.onEnterFailed) {
      options.onEnterFailed(error);
    } else {
      logWarn("[BILISCRIPT] reading view start failed", error);
    }
  };
  return runReaderShellEnterTransaction(async () => {
    await runReaderEntrySequence({ readerUrl: options.readerUrl });
  }, onEnterFailed);
}

export function detachReaderShell(): Promise<boolean> {
  if (!getRuntimeCapabilities().supportsDetachedWindow) return Promise.resolve(false);
  return shellTransactionQueue.enqueue(async () => {
    registerDetachedModeSwitchHandler((mode) => switchDetachedWindowMode(mode));
    if (pendingDetachedExternalClose || !isReaderViewOpen()) {
      return false;
    }
    if (isReaderDetached() && getDetachedWindowHost()) {
      focusDetachedWindowHost();
      return true;
    }
    const openerDoc = getOpenerDocument();
    const readingView = openerDoc.getElementById(ids.readingView) ?? findReadingViewAcrossHosts();
    if (!readingView) {
      return false;
    }
    const [bounds, presentation] = await Promise.all([
      resolveDetachedBoundsForOpen(),
      import("./presentation.js")
    ]);
    if (pendingDetachedExternalClose || !isReaderViewOpen()) {
      return false;
    }
    if (isReaderDetached() && getDetachedWindowHost()) {
      focusDetachedWindowHost();
      return true;
    }
    const mode = normalizeDetachedWindowMode(state.settings?.detachedWindowMode);
    const opened = await openDetachedWindowHost({
      mode,
      bounds,
      onExternalClose: handleDetachedExternalClose,
      onResizeBounds: (nextBounds) => {
        void saveDetachedWindowBounds(nextBounds);
      }
    });
    if (!opened.ok) {
      if (pendingDetachedExternalClose || !isReaderViewOpen()) {
        return false;
      }
      showDetachedNotice(readingView, "浏览器阻止了独立窗口弹出，请允许弹窗后重试。");
      return false;
    }
    if (pendingDetachedExternalClose || !isReaderViewOpen()) {
      closeDetachedWindowHost(true);
      return false;
    }
    clearDetachedNotice(readingView);
    const scrollSnapshot = captureScrollPositions(readingView);
    await syncStylesToDocument(opened.document);
    if (
      pendingDetachedExternalClose ||
      !isReaderViewOpen() ||
      isDetachedWindowClosed(opened.window)
    ) {
      clearMirroredStyles(opened.document);
      closeDetachedWindowHost(true);
      return false;
    }
    closeScriptHost();
    mountViewInDetachedHost(readingView, opened, {
      title: resolveDetachedWindowTitle(),
      onDetachedModeChange: syncReaderDetachedMode,
      onMounted: () => presentation.applyReadingViewPresentation()
    });
    restoreScrollPositions(scrollSnapshot, opened.window);
    focusDetachedWindowHost();
    return true;
  });
}

export function redockReaderShell(): Promise<boolean> {
  return shellTransactionQueue.enqueue(async () => {
    const wasDetached = hasDetachedHostState(state.reader.readingDetached);
    if (pendingDetachedExternalClose || !isReaderViewOpen()) {
      return false;
    }
    if (!wasDetached) {
      return true;
    }
    const presentation = await import("./presentation.js");
    if (
      pendingDetachedExternalClose ||
      !isReaderViewOpen() ||
      !hasDetachedHostState(state.reader.readingDetached)
    ) {
      return false;
    }
    const readingViewBefore = findReadingViewAcrossHosts();
    const scrollSnapshot = captureScrollPositions(readingViewBefore);
    pendingDetachedExitFocusRestore = false;
    const readingView = reclaimDetachedReadingViewToOpener({ closeWindow: true });
    restoreOpenerInPageReadingView(readingView);
    await finalizeRedockToOpener(presentation, scrollSnapshot);
    return true;
  });
}

export function switchDetachedWindowMode(nextMode: DetachedWindowMode): Promise<boolean> {
  return shellTransactionQueue.enqueue(async () => {
    if (pendingDetachedExternalClose || !isReaderViewOpen() || !isReaderDetached()) {
      return false;
    }
    const currentHost = getDetachedWindowHost();
    if (!currentHost || isDetachedWindowClosed(currentHost.window)) {
      return false;
    }
    if (currentHost.actualMode === nextMode) {
      focusDetachedWindowHost();
      return true;
    }
    const previousDoc = currentHost.document;
    const previousWin = currentHost.window;
    const previousMode = currentHost.actualMode;
    const w = Number(previousWin.innerWidth);
    const h = Number(previousWin.innerHeight);
    const bounds =
      Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0
        ? clampDetachedWindowBounds({ width: w, height: h })
        : await resolveDetachedBoundsForOpen();
    const presentation = await import("./presentation.js");
    if (
      pendingDetachedExternalClose ||
      !isReaderViewOpen() ||
      !isReaderDetached() ||
      getDetachedWindowHost()?.window !== previousWin ||
      isDetachedWindowClosed(previousWin)
    ) {
      return false;
    }
    const readingView = findReadingViewAcrossHosts();
    if (!readingView) {
      return false;
    }
    let scrollSnapshot: ScrollSnapshotEntry[] = [];
    let migratedView: HTMLElement = readingView;
    const switched = await switchDetachedWindowHostMode({
      mode: nextMode,
      bounds,
      onExternalClose: handleDetachedExternalClose,
      onResizeBounds: (nextBounds) => {
        void saveDetachedWindowBounds(nextBounds);
      },
      beforeClosePrevious: async (next) => {
        if (
          pendingDetachedExternalClose ||
          !isReaderViewOpen() ||
          isDetachedWindowClosed(previousWin) ||
          isDetachedWindowClosed(next.window)
        ) {
          throw new Error("Detached host closed");
        }
        await syncStylesToDocument(next.document);
        if (
          pendingDetachedExternalClose ||
          !isReaderViewOpen() ||
          isDetachedWindowClosed(previousWin) ||
          isDetachedWindowClosed(next.window)
        ) {
          clearMirroredStyles(next.document);
          throw new Error("Detached host closed");
        }
        scrollSnapshot = captureScrollPositions(readingView);
        migratedView = mountViewInDetachedHost(readingView, next, {
          title: resolveDetachedWindowTitle(),
          previousDocument: previousDoc,
          onDetachedModeChange: syncReaderDetachedMode,
          onMounted: () => presentation.applyReadingViewPresentation()
        });
      }
    });
    if (!switched.ok) {
      if (
        pendingDetachedExternalClose ||
        !isReaderViewOpen() ||
        isDetachedWindowClosed(previousWin)
      ) {
        if (migratedView.ownerDocument !== getOpenerDocument()) {
          reclaimDetachedReadingViewToOpener({ blurFocus: true });
        }
        return false;
      }
      if (migratedView.ownerDocument !== previousDoc) {
        const failedDoc = migratedView.ownerDocument;
        await syncStylesToDocument(previousDoc);
        migratedView = mountViewInDetachedHost(
          migratedView,
          { window: previousWin, document: previousDoc, actualMode: previousMode },
          {
            title: resolveDetachedWindowTitle(),
            previousDocument: failedDoc,
            onDetachedModeChange: syncReaderDetachedMode,
            onMounted: () => presentation.applyReadingViewPresentation()
          }
        );
      }
      showDetachedNotice(
        migratedView,
        "浏览器阻止了模式切换，已保留当前窗口；下次弹出时生效。"
      );
      return false;
    }
    clearDetachedNotice(migratedView);
    restoreScrollPositions(scrollSnapshot, switched.window);
    focusDetachedWindowHost();
    return true;
  });
}

export function exitReaderShell(options: ExitReaderShellOptions = {}): Promise<void> {
  const exitReason: ReaderShellExitReason = options.reason ?? "manual";
  const exitUrl = location.href;
  return runReaderEntryExclusive(async () => {
    if (getReaderShellState() !== "closed") {
      transitionReaderShell("exiting");
    }
    const wasDetached =
    pendingDetachedExternalClose || hasDetachedHostState(state.reader.readingDetached);
    pendingDetachedExternalClose = false;
    clearDetachedNotice();
    clearReaderUndoCapsule();
    if (wasDetached) {
      reclaimDetachedReadingViewToOpener({ closeWindow: true, blurFocus: true });
    }
    const preserveFocusRestore = pendingDetachedExitFocusRestore;
    pendingDetachedExitFocusRestore = false;
    if (!isNativeSidePanelHost() && !isYoutubeSiteActive() && isReaderMode()) {
      replaceReaderModeUrl(stripReaderModeUrl(location.href));
    }
    const reader = await ensureReaderDomain();
    await closeReaderViewAfterTransition(reader, {
      skipTransition: wasDetached || Boolean(options.skipTransition),
      preserveFocusRestore
    });
    removeReaderStyles();
    if (exitReason === "manual" && !isNativeSidePanelHost()) {
      rememberClosedCollection(exitUrl);
      suppressUntil(0);
      if (isPlayerAiLoaded()) void syncPlayerAiQuickButton("restore");
    }
    contentEventBus.emit("reader:closed");
    if (exitReason !== "migration") {
      reader.restoreReadingViewFocus();
    }
  }).catch((error) => {
    if (getReaderShellState() === "exiting") {
      transitionReaderShell("open");
      logWarnAlways("[BILISCRIPT] reading shell exit transaction failed, state rolled back to open", error);
    }
    throw error;
  });
}

export function resetDetachedShellStateForTests(): void {
  if (detachedNoticeTimer) {
    getOpenerWindow().clearTimeout(detachedNoticeTimer);
    detachedNoticeTimer = 0;
  }
  pendingDetachedExternalClose = false;
  pendingDetachedExitFocusRestore = false;
  closeDetachedWindowHost(true);
  resetReaderUndoControllerForTests();
  registerDetachedModeSwitchHandler((mode) => switchDetachedWindowMode(mode));
}
