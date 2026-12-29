import { getRuntimeCapabilities, isNativeSidePanelHost } from "../shared/runtime-capabilities.js";
import { BILI_HOST_SELECTORS } from "../bilibili/host-selectors.js";
import { isFestivalPage } from "../bilibili/video-id-shared.js";
import { findReaderPlayerHost } from "../bilibili/video-probe.js";
import { state } from "@biliscript/reader/state/page-state";
import {
  CUSTOM_PANEL_WIDTH_MAX,
  CUSTOM_PANEL_WIDTH_MIN,
  CUSTOM_PANEL_WIDTH_STORAGE_MIN
} from "@biliscript/core/settings/validators";
import { activeById, getOpenerDocument, isReaderDetached } from "@biliscript/reader/shared/active-host";
import { detectActiveSite, parseYoutubeRouteSurface } from "@biliscript/reader/shared/site";
import { isYoutubeShortsPage } from "../youtube/broadcast-phase.js";
import { createDisposableContext, type DisposableContext } from "../shared/disposable-context.js";
import {
  findYoutubePlayerHost,
  findYoutubeScriptAnchor,
  getYoutubeWatchFlexy
} from "../youtube/host-adapter.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { ensureReaderShell } from "./lazy-shell.js";
import { bindHostYieldController } from "./host-yield.js";
import {
  bindPanelResizeHandle,
  clearPanelResizeVisualState
} from "./window/panel-resize.js";
import { ids } from "@biliscript/reader/shared/dom-ids";

const ANCHOR_SELECTORS = BILI_HOST_SELECTORS.rightColumnAnchors;
const TOP_HEADER_SELECTORS = BILI_HOST_SELECTORS.topHeaderBars;
const YOUTUBE_TOP_HEADER_SELECTORS = ["#masthead-container", "ytd-masthead"] as const;
const FESTIVAL_HEADER_GAP = 8;
const DRAWER_HEADER_GAP = 8;
const TOP_HEADER_MAX_BOTTOM = 160;

const ANCHOR_MIN_WIDTH = 280;
const ANCHOR_MIN_VISIBLE_WIDTH = 120;
const ANCHOR_BELOW_PLAYER_TOLERANCE = 16;
const PANEL_MIN_WIDTH = 300;
const DEFAULT_BILI_WIDE_PANEL_WIDTH = 420;
export const MIN_PINNED_VIEWPORT_GUTTER = 320;
export const BELOW_PLAYER_MIN_HEIGHT = 260;
const BELOW_PLAYER_GAP = 8;
const BELOW_PLAYER_GUTTER = 12;
export const NARROW_DRAWER_MIN_WIDTH = 320;
const NARROW_DRAWER_DEFAULT_MAX_WIDTH = 380;
const NARROW_DRAWER_RATIO = 0.4;
const NARROW_DRAWER_VIEWPORT_GUTTER = 16;

export function getMaxPinnedPanelWidth(viewportRight = getViewportRightBound()): number {
  const maxByViewport = Math.round(viewportRight - MIN_PINNED_VIEWPORT_GUTTER);
  return Math.max(CUSTOM_PANEL_WIDTH_MIN, Math.min(CUSTOM_PANEL_WIDTH_MAX, maxByViewport));
}

export function getMaxNarrowDrawerWidth(viewportRight = getViewportRightBound()): number {
  const viewportLimit = Math.max(0, Math.round(viewportRight - NARROW_DRAWER_VIEWPORT_GUTTER));
  const gutterLimit = Math.round(viewportRight - MIN_PINNED_VIEWPORT_GUTTER);
  const preferredMax = Math.max(
    Math.min(NARROW_DRAWER_DEFAULT_MAX_WIDTH, viewportLimit),
    gutterLimit
  );
  return Math.min(CUSTOM_PANEL_WIDTH_MAX, viewportLimit, preferredMax);
}

function getDefaultNarrowDrawerWidth(viewportRight = getViewportRightBound()): number {
  const maxWidth = getMaxNarrowDrawerWidth(viewportRight);
  const preferred = Math.max(
    NARROW_DRAWER_MIN_WIDTH,
    Math.min(NARROW_DRAWER_DEFAULT_MAX_WIDTH, Math.round(viewportRight * NARROW_DRAWER_RATIO))
  );
  return Math.min(preferred, maxWidth);
}

function getCustomPanelWidth(minWidth = CUSTOM_PANEL_WIDTH_MIN): number | null {
  if (state.settings?.customPanelWidthEnabled !== true) {
    return null;
  }
  const custom = Number(state.settings?.customPanelWidth);
  if (Number.isFinite(custom) && custom > 0) {
    return Math.max(minWidth, Math.min(CUSTOM_PANEL_WIDTH_MAX, Math.round(custom)));
  }
  return null;
}

const PLAYER_GAP = 12;
const PINNED_MIN_HEIGHT = 240;
export const PINNED_VIEWPORT_MIN_WIDTH = 1000;
const REANCHOR_INTERVAL_MS = 2000;

function isYoutubeSite(): boolean {
  return state.clip.site === "youtube" || detectActiveSite() === "youtube";
}

function canPinInViewport(viewportWidth = window.innerWidth): boolean {
  return viewportWidth >= PINNED_VIEWPORT_MIN_WIDTH;
}

const SCRIPT_VAR_PREFIX = "--biliscript-script-";
const SCRIPT_VARS = ["left", "top", "width", "height"] as const;
export const SCRIPT_DOCK_ATTR = "data-biliscript-script-dock";
export const BILI_WIDE_DOCK_ROOT_ATTR = "data-biliscript-bili-wide-dock";
export const BILI_WIDE_AREA_WIDTH_VAR = "--biliscript-bili-wide-area-width";
export const HOST_FULLSCREEN_ATTR = "data-biliscript-host-fullscreen";
const YOUTUBE_SURFACE_ATTR = "data-biliscript-youtube-surface";
const SCROLLING_ATTR = "data-biliscript-script-scrolling";

type ScriptDockMode = "pinned" | "below" | "drawer";
const SCROLL_IDLE_TIMEOUT_MS = 150;
const YOUTUBE_FLEXY_OBSERVED_ATTRS = [
  "theater",
  "full-bleed-player",
  "fullscreen",
  "is-two-columns_",
  "class",
  "style"
];

const BILI_PLAYER_OBSERVED_ATTRS = ["data-screen", "class"];

let hostScope: DisposableContext | null = null;
let resizeObserver: ResizeObserver | null = null;
let rootResizeObserver: ResizeObserver | null = null;
let lastObservedViewportWidth = 0;
let lastObservedInnerWidth = 0;
let observedAnchor: Element | null = null;
let pinnedAnchor: { left: number; width: number; rightBound: number; custom: number | null } | null = null;
let recheckHostYield: (() => void) | null = null;
let bewlyHeaderHeight: number | null = null;
let observedYoutubePlayer: Element | null = null;
let youtubePlayerObserver: MutationObserver | null = null;
let observedYoutubeFlexy: Element | null = null;
let youtubeFlexyObserver: MutationObserver | null = null;
let observedBiliPlayer: Element | null = null;
let biliPlayerObserver: MutationObserver | null = null;
let bodyClassObserver: MutationObserver | null = null;
let lastBiliWideState = false;
let lastHostFullscreenState = false;
let miniPlayerShift: { panelLeft: number; offset: number; translate: string } | null = null;
let layoutRafId = 0;
let scrollIdleTimer = 0;
let lastSnapshot: { mode: ScriptDockMode; values: string[] } | null = null;
let wideDragCollapsed = false;

let anchorWaitTimer = 0;

function getBiliPlayerElement(): Element | null {
  if (observedBiliPlayer?.isConnected) {
    return observedBiliPlayer;
  }
  return document.getElementsByClassName("bpx-player-container")[0] ?? null;
}

function isBiliPlayerElementFullscreen(player: Element | null): boolean {
  if (!player) {
    return false;
  }
  const screen = player.getAttribute("data-screen");
  return (
    screen === "web" ||
    screen === "full" ||
    screen === "fullscreen" ||
    player.classList.contains("bpx-state-web-fullscreen") ||
    player.classList.contains("bpx-state-fullscreen")
  );
}

function hasDocumentFullscreenElement(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  if (document.fullscreenElement) {
    return true;
  }
  return "webkitFullscreenElement" in document && Boolean(document.webkitFullscreenElement);
}

function isBiliHostFullscreen(): boolean {
  if (hasDocumentFullscreenElement()) {
    return true;
  }
  if (
    document.body?.classList.contains("player-mode-webfullscreen") ||
    document.body?.classList.contains("player-full-win")
  ) {
    return true;
  }
  return isBiliPlayerElementFullscreen(getBiliPlayerElement());
}

function isYoutubeHostFullscreen(): boolean {
  if (hasDocumentFullscreenElement()) {
    return true;
  }
  const flexy = observedYoutubeFlexy?.isConnected ? observedYoutubeFlexy : getYoutubeWatchFlexy(document);
  if (flexy) {
    const fs = flexy.getAttribute("fullscreen");
    if (fs !== null && fs !== "false" && fs !== "0") {
      return true;
    }
  }
  const moviePlayer = document.getElementById("movie_player");
  if (moviePlayer?.classList.contains("ytp-fullscreen")) {
    return true;
  }
  if (observedYoutubePlayer?.isConnected && observedYoutubePlayer.classList.contains("ytp-fullscreen")) {
    return true;
  }
  return Boolean(document.querySelector(".html5-video-player.ytp-fullscreen"));
}

function syncHostFullscreenState(youtubeSite: boolean): boolean {
  const active = youtubeSite ? isYoutubeHostFullscreen() : isBiliHostFullscreen();
  lastHostFullscreenState = active;
  const body = document.body;
  if (body) {
    if (active) {
      if (body.getAttribute(HOST_FULLSCREEN_ATTR) !== "1") {
        body.setAttribute(HOST_FULLSCREEN_ATTR, "1");
      }
    } else if (body.hasAttribute(HOST_FULLSCREEN_ATTR)) {
      body.removeAttribute(HOST_FULLSCREEN_ATTR);
    }
  }
  return active;
}

function clearHostFullscreenState(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined
): void {
  lastHostFullscreenState = false;
  doc?.body?.removeAttribute(HOST_FULLSCREEN_ATTR);
}

function isBiliPlayerElementWide(player: Element | null): boolean {
  if (!player) {
    return false;
  }
  const screen = player.getAttribute("data-screen");
  if (screen === "mini") return player === observedBiliPlayer && lastBiliWideState;
  return screen === "wide" || player.classList.contains("bpx-state-wide");
}

function isBiliWidescreenMode(): boolean {
  if (isYoutubeSite()) {
    return false;
  }
  return document.body.classList.contains("bewly-widescreen-active") || isBiliPlayerElementWide(getBiliPlayerElement());
}

function clearBiliMiniOffset(): void {
  const player = observedBiliPlayer;
  if (miniPlayerShift && player instanceof HTMLElement && player.style.translate === miniPlayerShift.translate) {
    player.style.removeProperty("translate");
  }
  miniPlayerShift = null;
}

function syncBiliMiniOffset(left: number, top: number, mode: ScriptDockMode): void {
  const player = observedBiliPlayer;
  if (mode === "below" || !(player instanceof HTMLElement) || player.dataset.screen !== "mini") {
    clearBiliMiniOffset();
    return;
  }
  const nativeLeft = player.offsetLeft;
  const panelLeft = Math.round(left);
  const overlap = nativeLeft + player.offsetWidth - panelLeft;
  const retained = miniPlayerShift?.panelLeft === panelLeft ? miniPlayerShift.offset : 0;
  const offset = Math.min(nativeLeft, Math.max(retained, overlap > 0 ? overlap + PLAYER_GAP : 0));
  if (offset <= 0 || player.offsetTop + player.offsetHeight <= top) {
    clearBiliMiniOffset();
    return;
  }
  if (player.style.translate && player.style.translate !== miniPlayerShift?.translate) return;
  const translate = `-${offset}px`;
  miniPlayerShift = { panelLeft, offset, translate };
  if (player.style.translate !== translate) player.style.translate = translate;
}

function clearBiliWideDockLayout(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined
): void {
  const root = doc?.documentElement;
  if (!root) {
    return;
  }
  root.removeAttribute(BILI_WIDE_DOCK_ROOT_ATTR);
  root.style.removeProperty(BILI_WIDE_AREA_WIDTH_VAR);
}

export function beginClosingScriptHost(
  doc: Document | undefined = getOpenerDocument()
): void {
  clearBiliWideDockLayout(doc);
}

function syncBiliWideDockLayout(areaWidth: number, doc: Document = document): void {
  const root = doc.documentElement;
  if (!root || !Number.isFinite(areaWidth) || areaWidth <= 0) {
    clearBiliWideDockLayout(doc);
    return;
  }
  if (root.getAttribute(BILI_WIDE_DOCK_ROOT_ATTR) !== "1") {
    root.setAttribute(BILI_WIDE_DOCK_ROOT_ATTR, "1");
  }
  const nextCss = `${Math.round(areaWidth)}px`;
  if (root.style.getPropertyValue(BILI_WIDE_AREA_WIDTH_VAR) !== nextCss) {
    root.style.setProperty(BILI_WIDE_AREA_WIDTH_VAR, nextCss);
  }
}

export function hasScriptAnchor(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  if (isYoutubeSite()) {
    return Boolean(findScriptAnchor());
  }
  return Boolean(findScriptAnchor() || getPlayerRect());
}

export function waitForScriptAnchor(timeoutMs = 2000): Promise<boolean> {
  if (typeof window === "undefined" || isNativeSidePanelHost() || !canPinInViewport()) {
    return Promise.resolve(true);
  }
  if (isYoutubeSite()) {
    const initial = findYoutubeScriptAnchor(document, window.innerWidth);
    if (initial.reason !== "missing") {
      return Promise.resolve(initial.reason === "ok");
    }
  }
  if (hasScriptAnchor()) {
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    const start = Date.now();
    if (anchorWaitTimer) {
      window.clearInterval(anchorWaitTimer);
    }
    anchorWaitTimer = window.setInterval(() => {
      if (isYoutubeSite()) {
        const result = findYoutubeScriptAnchor(document, window.innerWidth);
        if (result.reason !== "missing" || Date.now() - start >= timeoutMs) {
          if (anchorWaitTimer) {
            window.clearInterval(anchorWaitTimer);
            anchorWaitTimer = 0;
          }
          resolve(result.reason === "ok");
        }
        return;
      }
      if (hasScriptAnchor() || Date.now() - start >= timeoutMs) {
        if (anchorWaitTimer) {
          window.clearInterval(anchorWaitTimer);
          anchorWaitTimer = 0;
        }
        resolve(hasScriptAnchor());
      }
    }, 50);
  });
}

export function openScriptHost(): void {
  if (isReaderDetached() || isNativeSidePanelHost()) {
    return;
  }
  if (hostScope && !hostScope.isDisposed()) {
    return;
  }
  const scope = createDisposableContext();
  hostScope = scope;
  applyScriptRect();
  bindScriptHostListeners(scope);
  scope.setInterval(checkReanchor, REANCHOR_INTERVAL_MS);
  if (!getRuntimeCapabilities().supportsPanelResize) return;
  bindPanelResizeHandle(scope, {
    getMinWidth: () => {
      if (document.getElementById(ids.readingView)?.getAttribute(SCRIPT_DOCK_ATTR) === "drawer") {
        return CUSTOM_PANEL_WIDTH_STORAGE_MIN;
      }
      return CUSTOM_PANEL_WIDTH_MIN;
    },
    getMaxWidth: () => {
      if (document.getElementById(ids.readingView)?.getAttribute(SCRIPT_DOCK_ATTR) === "drawer") {
        return getMaxNarrowDrawerWidth();
      }
      return getMaxPinnedPanelWidth();
    },
    getSnapWidth: () => {
      if (document.getElementById(ids.readingView)?.getAttribute(SCRIPT_DOCK_ATTR) === "drawer") {
        return getDefaultNarrowDrawerWidth();
      }
      return getDefaultPinnedPanelWidth();
    },
    applyLayout: () => applyScriptRect(),
    onPreview: (preview) => {
      const readingView = document.getElementById(ids.readingView);
      if (!readingView) {
        return;
      }
      if (isBiliWidescreenMode()) {
        wideDragCollapsed = preview.collapsed;
        if (preview.collapsed) {
          clearBiliWideDockLayout(document);
        } else {
          const visibleWidth = Math.max(0, preview.width - preview.shiftPx);
          syncBiliWideDockLayout(Math.max(0, getViewportRightBound() - visibleWidth), document);
        }
      }
    },
    onSessionEnd: (kind) => {
      wideDragCollapsed = false;
      if (kind === "close") {
        clearBiliWideDockLayout(document);
      }
    },
    onDragClose: () => {
      void ensureReaderShell()
        .then((shell) => shell.exitReaderShell({ skipTransition: true, reason: "manual" }))
        .catch((error) => {
          logWarn("[BILISCRIPT] drag close reading view failed", error);
        });
    }
  });
}

export function relayoutScriptHost(): void {
  if (isReaderDetached() || isNativeSidePanelHost()) {
    return;
  }
  scheduleScriptLayout();
}

export function closeScriptHost(): void {
  if (anchorWaitTimer) {
    window.clearInterval(anchorWaitTimer);
    anchorWaitTimer = 0;
  }
  hostScope?.dispose();
  hostScope = null;
  resizeObserver = null;
  rootResizeObserver = null;
  lastObservedViewportWidth = 0;
  lastObservedInnerWidth = 0;
  observedAnchor = null;
  pinnedAnchor = null;
  recheckHostYield = null;
  bewlyHeaderHeight = null;
  observedYoutubePlayer = null;
  youtubePlayerObserver = null;
  observedYoutubeFlexy = null;
  youtubeFlexyObserver = null;
  bodyClassObserver = null;
  disconnectBiliPlayerObserver();
  clearHostFullscreenState(typeof document !== "undefined" ? document : undefined);
  clearHostFullscreenState(getOpenerDocument());
  layoutRafId = 0;
  scrollIdleTimer = 0;
  endScriptScroll();
  lastSnapshot = null;
  wideDragCollapsed = false;
  const readingView = activeById(ids.readingView) ?? getOpenerDocument().getElementById(ids.readingView);
  clearBiliWideDockLayout(getOpenerDocument());
  if (!readingView) {
    return;
  }
  for (const name of SCRIPT_VARS) {
    readingView.style.removeProperty(SCRIPT_VAR_PREFIX + name);
  }
  readingView.removeAttribute(SCRIPT_DOCK_ATTR);
  readingView.removeAttribute(YOUTUBE_SURFACE_ATTR);
  clearPanelResizeVisualState(readingView);
}

function bindYoutubeWatchFlexyObserver(scope: DisposableContext): void {
  if (typeof MutationObserver === "undefined" || isYoutubeShortsPage(location.href)) {
    return;
  }
  const flexy = getYoutubeWatchFlexy(document);
  if (!flexy) {
    return;
  }
  if (flexy === observedYoutubeFlexy && youtubeFlexyObserver) {
    return;
  }
  if (!youtubeFlexyObserver) {
    youtubeFlexyObserver = new MutationObserver(() => {
      syncHostFullscreenState(true);
      scheduleScriptLayout();
    });
    scope.track(youtubeFlexyObserver);
  } else {
    youtubeFlexyObserver.disconnect();
  }
  observedYoutubeFlexy = flexy;
  youtubeFlexyObserver.observe(flexy, {
    attributes: true,
    attributeFilter: YOUTUBE_FLEXY_OBSERVED_ATTRS
  });
}

function bindYoutubePlayerClassObserver(scope: DisposableContext, player: Element | null): void {
  if (typeof MutationObserver === "undefined") {
    return;
  }
  if (!youtubePlayerObserver) {
    youtubePlayerObserver = new MutationObserver(() => {
      syncHostFullscreenState(true);
    });
    scope.track(youtubePlayerObserver);
  } else {
    youtubePlayerObserver.disconnect();
  }
  const target = document.getElementById("movie_player") ?? player;
  if (target) {
    youtubePlayerObserver.observe(target, {
      attributes: true,
      attributeFilter: ["class"]
    });
  }
}

function bindBodyClassObserver(scope: DisposableContext): void {
  if (typeof MutationObserver === "undefined" || !document.body || bodyClassObserver) {
    return;
  }
  const observer = new MutationObserver(() => {
    const prevFs = lastHostFullscreenState;
    const nextFs = syncHostFullscreenState(false);
    const nextWide = isBiliWidescreenMode();
    if (nextFs !== prevFs || nextWide !== document.documentElement.hasAttribute(BILI_WIDE_DOCK_ROOT_ATTR)) {
      applyScriptRect();
    }
  });
  bodyClassObserver = observer;
  scope.track(observer);
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: ["class"]
  });
}

function disconnectBiliPlayerObserver(): void {
  clearBiliMiniOffset();
  biliPlayerObserver?.disconnect();
  biliPlayerObserver = null;
  observedBiliPlayer = null;
  lastBiliWideState = false;
}

function bindBiliPlayerObserver(scope: DisposableContext): void {
  if (typeof MutationObserver === "undefined" || isYoutubeSite()) {
    return;
  }
  if (biliPlayerObserver && observedBiliPlayer?.isConnected) {
    return;
  }
  const player = getBiliPlayerElement();
  if (biliPlayerObserver && player === observedBiliPlayer) {
    return;
  }
  lastBiliWideState = isBiliPlayerElementWide(player);
  if (!biliPlayerObserver) {
    biliPlayerObserver = new MutationObserver((records) => {
      const prevFs = lastHostFullscreenState;
      const nextFs = syncHostFullscreenState(false);
      const nextWide = isBiliPlayerElementWide(observedBiliPlayer);
      if (nextFs !== prevFs || nextWide !== lastBiliWideState) {
        lastBiliWideState = nextWide;
        applyScriptRect();
      } else if (records.some((record) => record.attributeName === "data-screen")) {
        scheduleScriptLayout();
      }
    });
    scope.track(biliPlayerObserver);
  } else {
    biliPlayerObserver.disconnect();
  }
  clearBiliMiniOffset();
  observedBiliPlayer = player;
  if (player) {
    biliPlayerObserver.observe(player, {
      attributes: true,
      attributeFilter: BILI_PLAYER_OBSERVED_ATTRS
    });
  }
}

function onFullscreenChange(): void {
  applyScriptRect();
}

function bindScriptHostListeners(scope: DisposableContext): void {
  const youtubeSite = isYoutubeSite();
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(() => {
      if (resizeObserver !== observer) {
        return;
      }
      scheduleScriptLayout();
    });
    resizeObserver = observer;
    scope.track(observer);
    if (observedAnchor) {
      resizeObserver.observe(observedAnchor);
    }
    if (youtubeSite) {
      syncYoutubePlayerObservation(findYoutubePlayerHost(document));
    }
    if (document.documentElement) {
      lastObservedViewportWidth = getViewportRightBound();
      lastObservedInnerWidth = typeof window !== "undefined" ? window.innerWidth : 0;
      const rootObserver = new ResizeObserver(() => {
        if (rootResizeObserver !== rootObserver) {
          return;
        }
        const nextClientWidth = getViewportRightBound();
        const nextInnerWidth = typeof window !== "undefined" ? window.innerWidth : 0;
        if (
          nextClientWidth !== lastObservedViewportWidth ||
          nextInnerWidth !== lastObservedInnerWidth
        ) {
          lastObservedViewportWidth = nextClientWidth;
          lastObservedInnerWidth = nextInnerWidth;
          scheduleScriptLayout();
        }
      });
      rootResizeObserver = rootObserver;
      scope.track(rootObserver);
      rootObserver.observe(document.documentElement);
    }
  }
  if (youtubeSite) {
    bindYoutubeWatchFlexyObserver(scope);
    bindYoutubePlayerClassObserver(scope, observedYoutubePlayer);
  } else {
    bindBiliPlayerObserver(scope);
    bindBodyClassObserver(scope);
    recheckHostYield = bindHostYieldController(scope, height => {
      if (height === bewlyHeaderHeight) return;
      bewlyHeaderHeight = height;
      scheduleScriptLayout();
    });
    scope.addListener(document.getElementById(ids.readingView), "scroll", markScriptScrolling, { capture: true, passive: true });
  }
  scope.addListener(document, "fullscreenchange", onFullscreenChange);
  scope.addListener(document, "webkitfullscreenchange", onFullscreenChange);
  scope.addListener(window, "resize", requestScriptLayout);
  if (typeof window !== "undefined" && window.visualViewport) {
    scope.addListener(window.visualViewport, "resize", requestScriptLayout);
  }
  scope.addListener(window, "scroll", onScriptScroll, { passive: true });
  scope.addListener(document, "scrollend", endScriptScroll);
}

function requestScriptLayout(): void {
  scheduleScriptLayout();
}

function onScriptScroll(event: Event): void {
  if (event.target instanceof Element) return;
  const stable = layoutRafId || (lastSnapshot?.values[1] === `${bewlyHeaderHeight ?? 0}px` && stablePinnedAnchor());
  markScriptScrolling();
  if (!stable) requestScriptLayout();
}

function stablePinnedAnchor(): boolean {
  if (!pinnedAnchor || !observedAnchor?.isConnected || lastSnapshot?.mode !== "pinned" ||
      !canPinInViewport() || isBiliWidescreenMode() || isFestivalPage()) return false;
  const rect = observedAnchor.getBoundingClientRect();
  const top = clampPinnedTop(rect.top);
  return rect.left === pinnedAnchor.left && rect.width === pinnedAnchor.width &&
    getViewportRightBound() === pinnedAnchor.rightBound && getCustomPanelWidth() === pinnedAnchor.custom &&
    lastSnapshot.values[1] === `${Math.round(top)}px` &&
    lastSnapshot.values[3] === `${Math.round(window.innerHeight - top)}px`;
}

function markScriptScrolling(): void {
  const readingView = document.getElementById(ids.readingView);
  if (!readingView) {
    return;
  }
  if (readingView.getAttribute(SCROLLING_ATTR) !== "1") {
    readingView.setAttribute(SCROLLING_ATTR, "1");
  }
  if (scrollIdleTimer) {
    if (hostScope) {
      hostScope.clearTimeout(scrollIdleTimer);
    } else {
      window.clearTimeout(scrollIdleTimer);
    }
  }
  scrollIdleTimer = hostScope
    ? hostScope.setTimeout(endScriptScroll, SCROLL_IDLE_TIMEOUT_MS)
    : window.setTimeout(endScriptScroll, SCROLL_IDLE_TIMEOUT_MS);
}

function endScriptScroll(): void {
  if (scrollIdleTimer) {
    if (hostScope) {
      hostScope.clearTimeout(scrollIdleTimer);
    } else {
      window.clearTimeout(scrollIdleTimer);
    }
    scrollIdleTimer = 0;
  }
  (activeById(ids.readingView) ?? getOpenerDocument().getElementById(ids.readingView))?.removeAttribute(
    SCROLLING_ATTR
  );
}

function scheduleScriptLayout(): void {
  if (isReaderDetached()) {
    return;
  }
  if (layoutRafId) {
    return;
  }
  let finished = false;
  const run = () => {
    finished = true;
    runScriptLayout();
  };
  const rafId = hostScope
    ? hostScope.requestAnimationFrame(run)
    : window.requestAnimationFrame(run);
  layoutRafId = finished ? 0 : rafId;
}

function runScriptLayout(): void {
  layoutRafId = 0;
  if (isReaderDetached() || !document.getElementById(ids.readingView)) {
    return;
  }
  applyScriptRect();
}

function checkReanchor(): void {
  if (!hostScope || hostScope.isDisposed()) {
    return;
  }
  if (isYoutubeSite()) {
    bindYoutubeWatchFlexyObserver(hostScope);
    bindYoutubePlayerClassObserver(hostScope, observedYoutubePlayer);
    syncHostFullscreenState(true);
  } else {
    recheckHostYield?.();
    const previous = observedBiliPlayer;
    bindBiliPlayerObserver(hostScope);
    const hostFullscreen = syncHostFullscreenState(false);
    if (previous === observedBiliPlayer && !hostFullscreen && (stablePinnedAnchor() ||
        (isBiliWidescreenMode() && document.documentElement.hasAttribute(BILI_WIDE_DOCK_ROOT_ATTR)))) return;
  }
  scheduleScriptLayout();
}

type AnchorFinding = { anchor: Element; rect: DOMRect; playerRect?: DOMRect | null } | null;

const ANCHOR_BELOW_PLAYER_CHECK_MIN_TOP = 200;

function findScriptAnchor(): AnchorFinding {
  if (isYoutubeSite()) {
    const found = findYoutubeScriptAnchor(document, getViewportRightBound());
    if (found.anchor && found.rect) {
      return { anchor: found.anchor, rect: found.rect };
    }
    return null;
  }
  const viewportRight = getViewportRightBound();
  let playerRect: DOMRect | null | undefined;
  const resolvePlayerRect = (): DOMRect | null => {
    if (playerRect === undefined) {
      playerRect = getPlayerRect();
    }
    return playerRect;
  };
  const scrollY = Math.max(0, Number(window.scrollY) || 0);
  function inspect(candidate: Element): AnchorFinding {
    const rect = candidate.getBoundingClientRect();
    if (rect.width < ANCHOR_MIN_WIDTH) {
      return null;
    }
    if (rect.left < 0 || viewportRight - rect.left < ANCHOR_MIN_VISIBLE_WIDTH) {
      return null;
    }
    const needsPlayerCheck =
      rect.right > viewportRight ||
      rect.top >= ANCHOR_BELOW_PLAYER_CHECK_MIN_TOP ||
      (scrollY > 0 && (candidate !== observedAnchor || rect.top > 0));
    if (needsPlayerCheck) {
      const activePlayer = resolvePlayerRect();
      if (activePlayer && rect.top >= activePlayer.bottom - ANCHOR_BELOW_PLAYER_TOLERANCE) {
        return null;
      }
    }
    return {
      anchor: candidate,
      rect,
      ...(playerRect !== undefined ? { playerRect } : {})
    };
  }
  if (observedAnchor?.isConnected) {
    const cached = inspect(observedAnchor);
    if (cached) return cached;
  }
  for (const selector of ANCHOR_SELECTORS) {
    const candidate = document.querySelector(selector);
    if (!candidate || candidate === observedAnchor) continue;
    const found = inspect(candidate);
    if (found) return found;
  }
  return null;
}

function syncYoutubePlayerObservation(player: Element | null): void {
  if (player === observedYoutubePlayer) {
    return;
  }
  if (resizeObserver && observedYoutubePlayer) {
    resizeObserver.unobserve(observedYoutubePlayer);
  }
  observedYoutubePlayer = player;
  if (resizeObserver && player) {
    resizeObserver.observe(player);
  }
  if (hostScope && !hostScope.isDisposed()) {
    bindYoutubePlayerClassObserver(hostScope, player);
  }
}

function observeScriptAnchor(anchor: Element | null): void {
  if (resizeObserver && observedAnchor) {
    resizeObserver.unobserve(observedAnchor);
  }
  observedAnchor = anchor;
  if (resizeObserver && anchor) {
    resizeObserver.observe(anchor);
  }
}

function applyScriptRect(): void {
  if (isReaderDetached()) {
    return;
  }
  const readingView = document.getElementById(ids.readingView);
  if (!readingView || readingView.classList.contains("closing")) {
    return;
  }
  lastObservedViewportWidth = getViewportRightBound();
  lastObservedInnerWidth = typeof window !== "undefined" ? window.innerWidth : 0;
  pinnedAnchor = null;

  const youtubeSite = isYoutubeSite();
  if (youtubeSite) {
    const surface = parseYoutubeRouteSurface(location.href)?.surface;
    if (surface) {
      readingView.setAttribute(YOUTUBE_SURFACE_ATTR, surface);
    } else {
      readingView.removeAttribute(YOUTUBE_SURFACE_ATTR);
    }
    syncYoutubePlayerObservation(findYoutubePlayerHost(document));
  } else {
    readingView.removeAttribute(YOUTUBE_SURFACE_ATTR);
    if (observedYoutubePlayer) {
      syncYoutubePlayerObservation(null);
    }
  }

  if (!youtubeSite && hostScope && !hostScope.isDisposed()) {
    bindBiliPlayerObserver(hostScope);
  }

  const hostFullscreen = syncHostFullscreenState(youtubeSite);

  if (!youtubeSite && !hostFullscreen && isBiliWidescreenMode()) {
    if (observedAnchor) {
      observeScriptAnchor(null);
    }
    if (canPinInViewport()) {
      const rect = resolveBiliWidePinnedRect();
      applyDockedRect(readingView, rect, "pinned");
      if (wideDragCollapsed) {
        clearBiliWideDockLayout(document);
      } else {
        syncBiliWideDockLayout(rect.left, document);
      }
      return;
    }
    const belowRect = resolveBelowPlayerRect(false);
    if (belowRect) {
      clearBiliWideDockLayout(document);
      applyDockedRect(readingView, belowRect, "below");
      return;
    }
    const drawerRect = resolveNarrowDrawerRect(false);
    applyDockedRect(readingView, drawerRect, "drawer");
    if (wideDragCollapsed) {
      clearBiliWideDockLayout(document);
    } else {
      syncBiliWideDockLayout(drawerRect.left, document);
    }
    return;
  }
  clearBiliWideDockLayout(document);

  const found = findScriptAnchor();
  const anchor = found?.anchor ?? null;
  if (anchor !== observedAnchor) {
    observeScriptAnchor(anchor);
  }

  const anchorRect = found?.rect;
  const canPin = canPinInViewport();
  if (anchorRect && canPin) {
    const rect = clampAnchorRect(anchorRect, found?.playerRect);
    if (!youtubeSite) {
      pinnedAnchor = {
        left: anchorRect.left, width: anchorRect.width, rightBound: lastObservedViewportWidth, custom: getCustomPanelWidth()
      };
    }
    applyDockedRect(readingView, rect, "pinned");
    return;
  }

  if (canPin && !youtubeSite) {
    const playerRect = getPlayerRect();
    if (playerRect) {
      const right = getViewportRightBound();
      const available = right - (playerRect.right + PLAYER_GAP);
      if (available >= PANEL_MIN_WIDTH) {
        const custom = getCustomPanelWidth();
        const width =
          custom == null ? available : Math.min(custom, getMaxPinnedPanelWidth(right));
        const left = right - width;
        const top = resolvePinnedTop(playerRect.top);
        applyDockedRect(
          readingView,
          {
            left,
            top,
            width,
            height: window.innerHeight - top
          },
          "pinned"
        );
        return;
      }
    }
  }

  const belowRect = resolveBelowPlayerRect(youtubeSite);
  if (belowRect) {
    applyDockedRect(readingView, belowRect, "below");
    return;
  }

  applyDockedRect(readingView, resolveNarrowDrawerRect(youtubeSite), "drawer");
}

function getViewportRightBound(): number {
  return document.documentElement.clientWidth || window.innerWidth;
}

function clampTopIntoViewport(rawTop: number): number {
  return Math.max(
    0,
    Math.min(Math.max(rawTop, 0), window.innerHeight - PINNED_MIN_HEIGHT)
  );
}

function resolveTopBelowHeader(youtubeSite: boolean): number {
  if (!youtubeSite && bewlyHeaderHeight !== null) return clampTopIntoViewport(bewlyHeaderHeight);
  const selectors = youtubeSite ? YOUTUBE_TOP_HEADER_SELECTORS : TOP_HEADER_SELECTORS;
  for (const selector of selectors) {
    const candidate = document.querySelector(selector);
    if (!candidate) {
      continue;
    }
    const rect = candidate.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.bottom <= TOP_HEADER_MAX_BOTTOM) {
      return clampTopIntoViewport(Math.round(rect.bottom) + DRAWER_HEADER_GAP);
    }
  }
  return 0;
}

function findFestivalHeaderBottom(): number | null {
  if (!isFestivalPage()) {
    return null;
  }
  for (const selector of TOP_HEADER_SELECTORS) {
    const candidate = document.querySelector(selector);
    if (!candidate) {
      continue;
    }
    const rect = candidate.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return rect.bottom;
    }
  }
  return null;
}

function clampPinnedTop(rawTop: number): number {
  return clampTopIntoViewport(Math.max(rawTop, bewlyHeaderHeight ?? 0));
}

function resolvePinnedTop(rawTop: number): number {
  const headerBottom = findFestivalHeaderBottom();
  const effectiveTop =
    headerBottom === null ? rawTop : Math.min(rawTop, headerBottom + FESTIVAL_HEADER_GAP);
  return clampPinnedTop(effectiveTop);
}

function resolveDefaultAnchorLeft(
  rect: DOMRect,
  right: number,
  getPlayer: () => DOMRect | null
): number {
  const minLeftForFloor = right - CUSTOM_PANEL_WIDTH_MIN;
  let left = Math.min(rect.left, minLeftForFloor);
  if (rect.left > minLeftForFloor) {
    const playerRect = getPlayer();
    if (playerRect && playerRect.right + PLAYER_GAP > left) {
      const clearLeft = Math.min(
        rect.left,
        Math.max(minLeftForFloor, playerRect.right + PLAYER_GAP)
      );
      if (right - clearLeft >= PANEL_MIN_WIDTH) {
        left = clearLeft;
      }
    }
  }
  return left;
}

function getDefaultBiliWidePanelWidth(right = getViewportRightBound()): number {
  return Math.min(DEFAULT_BILI_WIDE_PANEL_WIDTH, getMaxPinnedPanelWidth(right));
}

function resolveBiliWidePinnedRect(): { left: number; top: number; width: number; height: number } {
  const right = getViewportRightBound();
  const custom = getCustomPanelWidth();
  const width =
    custom == null
      ? getDefaultBiliWidePanelWidth(right)
      : Math.min(custom, getMaxPinnedPanelWidth(right));
  const top = resolveTopBelowHeader(false);
  return {
    left: Math.max(0, right - width),
    top,
    width,
    height: Math.max(PINNED_MIN_HEIGHT, window.innerHeight - top)
  };
}

function getDefaultPinnedPanelWidth(): number | null {
  if (!canPinInViewport()) {
    return null;
  }
  const right = getViewportRightBound();
  if (isBiliWidescreenMode()) {
    return getDefaultBiliWidePanelWidth(right);
  }
  const found = findScriptAnchor();
  if (found?.rect) {
    const left = resolveDefaultAnchorLeft(found.rect, right, () =>
      isYoutubeSite() ? null : found.playerRect !== undefined ? found.playerRect : getPlayerRect()
    );
    return Math.round(right - left);
  }
  if (!isYoutubeSite()) {
    const playerRect = getPlayerRect();
    if (playerRect) {
      const available = right - (playerRect.right + PLAYER_GAP);
      if (available >= PANEL_MIN_WIDTH) {
        return Math.round(available);
      }
    }
  }
  return null;
}

function clampAnchorRect(
  rect: DOMRect,
  cachedPlayerRect?: DOMRect | null
): { left: number; top: number; width: number; height: number } {
  const right = getViewportRightBound();
  const custom = getCustomPanelWidth();
  const top = resolvePinnedTop(rect.top);
  if (isYoutubeSite() && isYoutubeShortsPage(location.href)) {
    const rightGutter = 16;
    const effectiveRight = Math.max(CUSTOM_PANEL_WIDTH_MIN, right - rightGutter);
    const availableWidth = Math.max(CUSTOM_PANEL_WIDTH_MIN, effectiveRight - rect.left);
    const width =
      custom != null
        ? Math.min(custom, availableWidth, getMaxPinnedPanelWidth(effectiveRight))
        : Math.min(rect.width, availableWidth);
    const left = Math.max(rect.left, effectiveRight - width);
    return {
      left,
      top,
      width: Math.max(CUSTOM_PANEL_WIDTH_MIN, Math.round(width)),
      height: Math.max(PINNED_MIN_HEIGHT, window.innerHeight - top - rightGutter)
    };
  }
  if (custom != null) {
    const width = Math.min(custom, getMaxPinnedPanelWidth(right));
    return { left: right - width, top, width, height: window.innerHeight - top };
  }
  const left = resolveDefaultAnchorLeft(rect, right, () =>
    isYoutubeSite() ? null : cachedPlayerRect !== undefined ? cachedPlayerRect : getPlayerRect()
  );
  return { left, top, width: right - left, height: window.innerHeight - top };
}

function getActivePlayerRect(youtubeSite: boolean): DOMRect | null {
  if (youtubeSite) {
    const host = findYoutubePlayerHost(document);
    if (!host) {
      return null;
    }
    const rect = host.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    return rect;
  }
  return getPlayerRect();
}

function resolveBelowPlayerRect(
  youtubeSite: boolean
): { left: number; top: number; width: number; height: number } | null {
  if (youtubeSite && isYoutubeShortsPage(location.href)) {
    return null;
  }
  const playerRect = getActivePlayerRect(youtubeSite);
  if (!playerRect) {
    return null;
  }
  const scrollY = Math.max(0, Number(window.scrollY) || 0);
  const restingBottom = playerRect.bottom + scrollY;
  const restingAvailableBelow =
    window.innerHeight - (restingBottom + BELOW_PLAYER_GAP + BELOW_PLAYER_GUTTER);
  if (restingAvailableBelow < BELOW_PLAYER_MIN_HEIGHT) {
    return null;
  }
  const right = getViewportRightBound();
  const rawTop = Math.round(playerRect.bottom + BELOW_PLAYER_GAP);
  const maxTop = Math.max(
    BELOW_PLAYER_GUTTER,
    window.innerHeight - PINNED_MIN_HEIGHT - BELOW_PLAYER_GUTTER
  );
  const top = Math.max(BELOW_PLAYER_GUTTER, Math.min(rawTop, maxTop));
  const height = Math.max(PINNED_MIN_HEIGHT, window.innerHeight - top - BELOW_PLAYER_GUTTER);
  const left = Math.min(
    BELOW_PLAYER_GUTTER,
    Math.max(0, Math.floor((right - PANEL_MIN_WIDTH) / 2))
  );
  const width = Math.max(0, right - left * 2);
  return { left, top, width, height };
}

function resolveNarrowDrawerRect(
  youtubeSite: boolean
): { left: number; top: number; width: number; height: number } {
  const right = getViewportRightBound();
  const maxWidth = getMaxNarrowDrawerWidth(right);
  const custom = getCustomPanelWidth(CUSTOM_PANEL_WIDTH_STORAGE_MIN);
  const width =
    custom == null ? getDefaultNarrowDrawerWidth(right) : Math.min(custom, maxWidth);
  const top = resolveTopBelowHeader(youtubeSite);
  return {
    left: Math.max(0, right - width),
    top,
    width,
    height: Math.max(PINNED_MIN_HEIGHT, window.innerHeight - top)
  };
}

function getPlayerRect(): DOMRect | null {
  const video = document.querySelector("video");
  const host = findReaderPlayerHost(video);
  if (!host) {
    return null;
  }
  const anchor = host.getAttribute("data-screen") === "mini"
    ? host.closest("#playerWrap, .player-wrap") ?? host
    : host;
  const rect = anchor.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  return rect;
}

function applyDockedRect(
  readingView: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
  mode: ScriptDockMode
): void {
  syncBiliMiniOffset(rect.left, rect.top, mode);
  const values = [
    `${Math.round(rect.left)}px`,
    `${Math.round(rect.top)}px`,
    `${Math.round(rect.width)}px`,
    `${Math.round(rect.height)}px`
  ];
  if (lastSnapshot?.mode === mode && lastSnapshot.values.join() === values.join()) {
    return;
  }
  const previous = lastSnapshot;
  lastSnapshot = { mode, values };
  if (previous?.mode !== mode) {
    if (mode === "pinned") readingView.removeAttribute(SCRIPT_DOCK_ATTR);
    else readingView.setAttribute(SCRIPT_DOCK_ATTR, mode);
  }
  SCRIPT_VARS.forEach((name, index) => {
    const value = values[index];
    if (value !== undefined && previous?.values[index] !== value) {
      readingView.style.setProperty(SCRIPT_VAR_PREFIX + name, value);
    }
  });
}
