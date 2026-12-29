import { bindOverlayScrollbars } from "@biliscript/reader/ui/overlay-scrollbar";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { normalizeAsrAutoFallback } from "@biliscript/core/settings/validators";
import { state } from "@biliscript/reader/state/page-state";
import { getSettings } from "../core/runtime.js";
import { getFullscreenHost } from "../bilibili/fullscreen.js";
import { getRuntimeVideoElement } from "../bilibili/video-probe.js";
import {
  BILI_HOST_SELECTORS,
  PLAYER_CONTROL_BAR_SELECTOR,
  biliHostAdapter,
  findVideoPlayerContainer,
  resolveBpxPlayerContainer,
  type HostObserverHandle
} from "../bilibili/host-adapter.js";
import { contentEventBus } from "../shared/content-event-bus.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { detectActiveSite, getSiteCapabilities } from "@biliscript/reader/shared/site";
import { isYoutubeBroadcastRestricted, isYoutubeShortsPage } from "../youtube/broadcast-phase.js";
import { ensureSummarizeChain } from "../subtitle/lazy.js";
import { findYoutubePlayerHost, getYoutubeVideoElement } from "../youtube/host-adapter.js";
import { createDisposableContext, type DisposableContext } from "../shared/disposable-context.js";
import { sendRuntimeMessage } from "../shared/messaging.js";
import { ensureInterpretSubtitleStyles } from "../shared/style-injector.js";
import { watchStorageKeys } from "../shared/watch-storage-keys.js";
import { subscribeReaderPresenter } from "../reader/event-bus.js";
import {
  INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT,
  INTERPRET_SUBTITLE_BG_OPACITY_MAX,
  INTERPRET_SUBTITLE_BG_OPACITY_MIN,
  INTERPRET_SUBTITLE_COLOR_DEFAULT,
  INTERPRET_SUBTITLE_COLOR_OPTIONS,
  INTERPRET_SUBTITLE_POSITION_DEFAULT,
  INTERPRET_SUBTITLE_POSITION_OPTIONS,
  INTERPRET_SUBTITLE_SCALE_DEFAULT,
  INTERPRET_SUBTITLE_SCALE_PRESETS,
  INTERPRET_SUBTITLE_STROKE_DEFAULT,
  INTERPRET_SUBTITLE_STROKE_OPTIONS,
  LIVE_INTERPRET_TARGET_LANG_OPTIONS,
  normalizeInterpretBgOpacity,
  normalizeInterpretDisplayMode,
  normalizeInterpretFontScale,
  normalizeInterpretPositionPreset,
  normalizeInterpretStrokeStyle,
  normalizeInterpretTextColor,
  normalizeLiveInterpretTargetLang,
  type BilingualDisplayOrder,
  type InterpretSubtitleDisplayMode,
  type InterpretSubtitlePositionPreset,
  type InterpretSubtitleStrokeStyle,
  type InterpretSubtitleTextColor,
  type LiveInterpretTargetLang
} from "@biliscript/core/settings/interpret-subtitle-preferences";
import {
  resolveInterpretSubtitleLines,
  type InterpretSubtitleLines
} from "./interpret-subtitle-lines.js";
import {
  createVideoPipSubtitleCoordinator,
  type VideoPipSubtitleCoordinator
} from "./video-pip-subtitle-track.js";
import {
  getAvailableTargetLangOptions,
  isLoadableNativeTrack,
  resolveTargetLang
} from "@biliscript/core/subtitle/selection";
import {
  createInterpretSessionController,
  type InterpretAiRefineMode,
  type InterpretNativeTrackOption,
  type InterpretSessionController,
  type InterpretSessionKind
} from "./interpret-session-controller.js";
import {
  createPlayerNoticeHost,
  findVideoPlayerHost,
  notifyPlayerOrConsumer,
  setPlayerNoticeConsumer,
  sharedPlayerNotice,
  showPlayerToast,
  type PlayerNoticeHost
} from "./player-notice.js";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerExit
} from "@biliscript/reader/ui/trigger-motion";
import {
  CHROME_TRANSLATOR_PROVIDER_ID,
  INDEX_TRANSLATE_PROVIDER_ID,
  SILICONFLOW_TRANSLATE_KEY_STORAGE,
  SILICONFLOW_TRANSLATE_PROVIDER_ID
} from "../ai/subtitle-translate-config.js";
import { isConfirmDialogOpen } from "@biliscript/reader/ui/confirm-dialog";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";

ensureInterpretSubtitleStyles();

function getActiveTranslateProviderRole(): { usesCustomAi: boolean; usesSiliconFlow: boolean } {
  const id = String(state.settings?.subtitleTranslateProviderId || "").trim();
  return {
    usesCustomAi:
      id !== "" &&
      id !== INDEX_TRANSLATE_PROVIDER_ID &&
      id !== CHROME_TRANSLATOR_PROVIDER_ID &&
      id !== SILICONFLOW_TRANSLATE_PROVIDER_ID,
    usesSiliconFlow: id === SILICONFLOW_TRANSLATE_PROVIDER_ID
  };
}

export type { InterpretSubtitleDisplayMode } from "@biliscript/core/settings/interpret-subtitle-preferences";

const INTERPRET_SUBTITLE_POSITION_RATIO_KEY = "interpretSubtitlePositionRatio";
const INTERPRET_POSITION_RATIO_MIN = 0.04;
const INTERPRET_POSITION_RATIO_MAX = 0.85;

function clampInterpretPositionRatio(
  value: unknown,
  fallback: number | null = null
): number | null {
  if (value === null || value === undefined || value === "") {
    return fallback;
  }
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(
    INTERPRET_POSITION_RATIO_MAX,
    Math.max(INTERPRET_POSITION_RATIO_MIN, parsed)
  );
}

function storageLocal(): chrome.storage.StorageArea | undefined {
  try {
    return globalThis.chrome?.storage?.local;
  } catch {
    return undefined;
  }
}

async function loadInterpretPositionRatio(): Promise<number | null> {
  const area = storageLocal();
  if (!area) {
    return null;
  }
  try {
    const stored = (await area.get(INTERPRET_SUBTITLE_POSITION_RATIO_KEY)) as
      | Record<string, unknown>
      | undefined;
    return clampInterpretPositionRatio(stored?.[INTERPRET_SUBTITLE_POSITION_RATIO_KEY], null);
  } catch (error) {
    logWarn("[BILISCRIPT] interpret position ratio load failed", error);
    return null;
  }
}

function saveInterpretPositionRatio(ratio: number): void {
  const clamped = clampInterpretPositionRatio(ratio, null);
  if (clamped === null) {
    return;
  }
  const area = storageLocal();
  if (!area) {
    return;
  }
  try {
    void Promise.resolve(
      area.set({ [INTERPRET_SUBTITLE_POSITION_RATIO_KEY]: clamped })
    ).catch((error) => {
      logWarn("[BILISCRIPT] interpret position ratio save failed", error);
    });
  } catch (error) {
    logWarn("[BILISCRIPT] interpret position ratio save failed", error);
  }
}

function clearInterpretPositionRatio(): void {
  const area = storageLocal();
  if (!area) {
    return;
  }
  try {
    void Promise.resolve(area.remove(INTERPRET_SUBTITLE_POSITION_RATIO_KEY)).catch(() => null);
  } catch {
  }
}

export { resolveInterpretSubtitleLines, type InterpretSubtitleLines };

export interface InterpretSubtitleOverlayDeps {
  getPlayerHost: () => HTMLElement | null;
  getSourceLan?: () => string;
  getTargetLang: () => LiveInterpretTargetLang;
  getDisplayMode: () => InterpretSubtitleDisplayMode;
  getSessionKind?: () => InterpretSessionKind;
  isTranslationSkipped?: () => boolean;
  getDisplayOrder?: () => BilingualDisplayOrder;
  getFontScale?: () => number;
  getBlurSecondary?: () => boolean;
  getTextColor?: () => InterpretSubtitleTextColor;
  getStrokeStyle?: () => InterpretSubtitleStrokeStyle;
  getBgOpacity?: () => number;
  getPositionPreset?: () => InterpretSubtitlePositionPreset;
  getProportionalScale?: () => boolean;
  getFadeTransition?: () => boolean;
  loadPositionRatio?: () => Promise<number | null>;
  savePositionRatio?: (ratio: number) => void;
  clearPositionRatio?: () => void;
  noticeHost?: PlayerNoticeHost;
  isShortsSurface?: () => boolean;
  isSuppressed?: () => boolean;
}

export const DEFAULT_INTERPRET_SUBTITLE_BOTTOM_PX = 40;
export const DEFAULT_CONTROL_BAR_CLEARANCE_PX = 68;
export const SHORTS_OVERLAY_BOTTOM_CLEARANCE_PX = 160;
export const SHORTS_OVERLAY_CLASS = "biliscript-interpret-subtitle-overlay--shorts";
export const INTERPRET_DRAG_THRESHOLD_PX = 4;

export interface InterpretOverlayVerticalPositionInput {
  playerClientHeight: number;
  windowHeight?: number;
  positionRatio: number | null;
  controlsVisible: boolean;
  controlBarHeight?: number;
  isHovered?: boolean;
  frozenBottomPx?: number | null;
  minBottomPx?: number;
}

export function computeInterpretSubtitleBottomPx(
  input: InterpretOverlayVerticalPositionInput
): number {
  if (
    input.isHovered &&
    input.frozenBottomPx !== null &&
    input.frozenBottomPx !== undefined &&
    Number.isFinite(input.frozenBottomPx)
  ) {
    return input.frozenBottomPx;
  }

  const hostHeight =
    Number.isFinite(input.playerClientHeight) && input.playerClientHeight > 0
      ? input.playerClientHeight
      : 0;
  const clampedRatio = clampInterpretPositionRatio(input.positionRatio, null);
  const baseBottom =
    clampedRatio !== null && hostHeight > 0
      ? clampedRatio * hostHeight
      : DEFAULT_INTERPRET_SUBTITLE_BOTTOM_PX;
  const clearance =
    typeof input.controlBarHeight === "number" &&
    Number.isFinite(input.controlBarHeight) &&
    input.controlBarHeight > 0
      ? Math.ceil(input.controlBarHeight) + 16
      : DEFAULT_CONTROL_BAR_CLEARANCE_PX;
  const floorBottom =
    typeof input.minBottomPx === "number" && Number.isFinite(input.minBottomPx) && input.minBottomPx > 0
      ? Math.round(input.minBottomPx)
      : 0;
  const targetBottom = Math.max(
    floorBottom,
    input.controlsVisible ? Math.max(baseBottom, clearance) : baseBottom
  );

  if (hostHeight <= 0) {
    return Math.max(12, Math.round(targetBottom));
  }

  const minBottom = Math.round(hostHeight * INTERPRET_POSITION_RATIO_MIN);
  const ratioMaxBottom = Math.round(hostHeight * INTERPRET_POSITION_RATIO_MAX);
  const windowHeight =
    typeof input.windowHeight === "number" &&
    Number.isFinite(input.windowHeight) &&
    input.windowHeight > 0
      ? input.windowHeight
      : 0;
  const maxBottom = Math.max(
    minBottom,
    windowHeight > 0 ? Math.min(ratioMaxBottom, hostHeight - windowHeight - 8) : ratioMaxBottom
  );
  return Math.round(Math.min(maxBottom, Math.max(minBottom, targetBottom)));
}

export function computeInterpretPositionRatio(
  bottomPx: number,
  playerClientHeight: number
): number | null {
  if (!Number.isFinite(bottomPx) || !Number.isFinite(playerClientHeight) || playerClientHeight <= 0) {
    return null;
  }
  return clampInterpretPositionRatio(bottomPx / playerClientHeight, null);
}

const YOUTUBE_CONTROL_BAR_SELECTOR = ".ytp-chrome-bottom";

function isYoutubeActiveSite(): boolean {
  return state.clip.site === "youtube" || detectActiveSite() === "youtube";
}

function isYoutubePlayerContainer(element: Element | null): boolean {
  if (!element) return false;
  return (
    element.id === "movie_player" ||
    element.id === "shorts-player" ||
    element.classList.contains("html5-video-player") ||
    Boolean(element.querySelector(YOUTUBE_CONTROL_BAR_SELECTOR))
  );
}

export function detectPlayerControlBarState(playerContainer: Element | null): {
  visible: boolean;
  height: number;
} {
  if (!playerContainer) {
    return { visible: false, height: 0 };
  }
  if (isYoutubePlayerContainer(playerContainer)) {
    const hiddenByYoutube =
      playerContainer.classList.contains("ytp-autohide") ||
      playerContainer.classList.contains("ytp-autohide-active") ||
      playerContainer.classList.contains("ytp-hide-controls");
    const ytControlEl = playerContainer.querySelector<HTMLElement>(YOUTUBE_CONTROL_BAR_SELECTOR);
    if (ytControlEl) {
      if (
        hiddenByYoutube ||
        ytControlEl.hidden ||
        ytControlEl.getAttribute("aria-hidden") === "true"
      ) {
        return { visible: false, height: 0 };
      }
      const measuredHeight =
        ytControlEl.getBoundingClientRect?.().height || ytControlEl.clientHeight || 48;
      return { visible: true, height: measuredHeight };
    }
    return { visible: false, height: 0 };
  }
  const hiddenByContainer =
    playerContainer.classList.contains("bpx-state-no-cursor") ||
    playerContainer.getAttribute("data-ctrl-hidden") === "true";
  const controlEl = playerContainer.querySelector<HTMLElement>(
    ".bpx-player-control-wrap, .bpx-player-control-entity, .bpx-player-control-bottom"
  );
  if (controlEl) {
    if (
      hiddenByContainer ||
      controlEl.hidden ||
      controlEl.getAttribute("aria-hidden") === "true" ||
      controlEl.classList.contains("is-hidden")
    ) {
      return { visible: false, height: 0 };
    }
    const measuredHeight =
      controlEl.getBoundingClientRect?.().height || controlEl.clientHeight || 0;
    return { visible: true, height: measuredHeight };
  }
  if (!hiddenByContainer && playerContainer.getAttribute("data-ctrl-hidden") === "false") {
    return { visible: true, height: 0 };
  }
  return { visible: false, height: 0 };
}

const NATIVE_SUBTITLE_TAKEOVER_ATTR = "data-biliscript-subtitle-takeover";

export function syncNativePlayerSubtitleTakeover(
  active: boolean,
  explicitHost?: HTMLElement | null
): void {
  if (!active) {
    document
      .querySelectorAll<HTMLElement>(`[${NATIVE_SUBTITLE_TAKEOVER_ATTR}]`)
      .forEach((node) => node.removeAttribute(NATIVE_SUBTITLE_TAKEOVER_ATTR));
    return;
  }
  const hosts = [
    explicitHost ?? null,
    getFullscreenHost(),
    findVideoPlayerHost(),
    findVideoPlayerContainer()
  ].filter((node): node is HTMLElement => node instanceof HTMLElement);
  for (const host of hosts) {
    if (host.getAttribute(NATIVE_SUBTITLE_TAKEOVER_ATTR) !== "true") {
      host.setAttribute(NATIVE_SUBTITLE_TAKEOVER_ATTR, "true");
    }
  }
}

export interface InterpretSubtitleOverlay {
  clear(): void;
  clearForSeek(): void;
  unmount(): void;
  showNotice(message: string, autoHideMs?: number): void;
  setSubtitleCue(cueKey: string | null): void;
  setSubtitle(original: string, translation: string, expectedGeneration?: number): void;
  setSessionGeneration(generation: number): void;
  syncAppearance(): void;
  syncPosition(): void;
  resetPosition(): void;
  isHovered(): boolean;
  getPositionRatio(): number | null;
  getContainerElement(): HTMLElement | null;
  getElement(): HTMLElement | null;
  dispose(): void;
}

export function createInterpretSubtitleOverlay(
  deps: InterpretSubtitleOverlayDeps
): InterpretSubtitleOverlay {
  const loadRatio = deps.loadPositionRatio ?? loadInterpretPositionRatio;
  const saveRatio = deps.savePositionRatio ?? saveInterpretPositionRatio;
  const clearRatio = deps.clearPositionRatio ?? clearInterpretPositionRatio;

  let containerEl: HTMLElement | null = null;
  let rootEl: HTMLElement | null = null;
  let originalEl: HTMLElement | null = null;
  let translationEl: HTMLElement | null = null;
  const noticeHost =
    deps.noticeHost ?? createPlayerNoticeHost(() => getFullscreenHost() || deps.getPlayerHost());

  let activeSessionGeneration = 0;
  let lastOriginal = "";
  let lastTranslation = "";
  let pendingCueKey: string | null | undefined;
  let activeCueKey: string | null = null;
  let cueFadePending = false;
  let savedPositionRatio: number | null = null;
  let positionRatioLoaded = false;
  let positionRatioRequested = false;
  let hasUserDragged = false;
  let hovered = false;
  let frozenBottomPx: number | null = null;
  let currentBottomPx = DEFAULT_INTERPRET_SUBTITLE_BOTTOM_PX;

  let controlObserverHandles: HostObserverHandle[] = [];
  let observedContainer: HTMLElement | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let observedWrap: HTMLElement | null = null;
  let observerScope: DisposableContext | null = null;

  let activePointerId: number | null = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartBottomPx = DEFAULT_INTERPRET_SUBTITLE_BOTTOM_PX;
  let dragMoved = false;
  let suppressClickHandler: ((event: MouseEvent) => void) | null = null;
  let suppressClickTimer: ReturnType<typeof setTimeout> | null = null;

  function resolvePlayerContainer(): HTMLElement | null {
    const base = getFullscreenHost() || deps.getPlayerHost();
    if (isYoutubeActiveSite() || isYoutubePlayerContainer(base)) {
      if (!base) {
        return findYoutubePlayerHost(document);
      }
      if (
        base.id === "movie_player" ||
        base.id === "shorts-player" ||
        base.classList.contains("html5-video-player")
      ) {
        return base;
      }
      return (
        base.querySelector<HTMLElement>("#movie_player, #shorts-player") ||
        base.closest<HTMLElement>("#movie_player, #shorts-player") ||
        findYoutubePlayerHost(document) ||
        base
      );
    }
    return resolveBpxPlayerContainer(base, { checkClosest: true });
  }

  function getMountHost(): HTMLElement | null {
    const base = getFullscreenHost() || deps.getPlayerHost();
    if (!base) return null;
    if (isYoutubeActiveSite() || isYoutubePlayerContainer(base)) {
      return resolvePlayerContainer() || base;
    }
    if (base.matches?.(BILI_HOST_SELECTORS.playerVideoWrap)) {
      return base;
    }
    return base.querySelector<HTMLElement>(BILI_HOST_SELECTORS.playerVideoWrap) || base;
  }

  function measureHostHeight(): number {
    const host = containerEl?.parentElement || getMountHost();
    if (!host) return 0;
    return host.clientHeight || host.getBoundingClientRect?.().height || 0;
  }

  function measureWindowHeight(): number {
    if (!rootEl) return 0;
    return rootEl.getBoundingClientRect?.().height || rootEl.clientHeight || 0;
  }

  function clearClickSuppression(): void {
    if (suppressClickHandler) {
      document.removeEventListener("click", suppressClickHandler, true);
      suppressClickHandler = null;
    }
    if (suppressClickTimer !== null) {
      clearTimeout(suppressClickTimer);
      suppressClickTimer = null;
    }
  }

  function suppressNextClick(): void {
    clearClickSuppression();
    suppressClickHandler = (event: MouseEvent) => {
      clearClickSuppression();
      const target = event.target;
      if (target instanceof Node && rootEl?.contains(target)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    document.addEventListener("click", suppressClickHandler, true);
    suppressClickTimer = setTimeout(clearClickSuppression, 0);
  }

  function stopDragListeners(): void {
    activePointerId = null;
    if (typeof window !== "undefined") {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
    }
  }

  function cancelDrag(): void {
    stopDragListeners();
    dragMoved = false;
    rootEl?.classList.remove("is-dragging");
    clearClickSuppression();
  }

  function clampBottomInContainer(rawBottomPx: number): number {
    const hostHeight = measureHostHeight();
    if (hostHeight <= 0) {
      return Math.max(12, Math.round(rawBottomPx));
    }
    const minBottom = Math.round(hostHeight * INTERPRET_POSITION_RATIO_MIN);
    const ratioMaxBottom = Math.round(hostHeight * INTERPRET_POSITION_RATIO_MAX);
    const windowHeight = measureWindowHeight();
    const maxBottom = Math.max(
      minBottom,
      windowHeight > 0 ? Math.min(ratioMaxBottom, hostHeight - windowHeight - 8) : ratioMaxBottom
    );
    return Math.round(Math.min(maxBottom, Math.max(minBottom, rawBottomPx)));
  }

  function syncPosition(): void {
    if (!rootEl) return;
    const onShorts = Boolean(deps.isShortsSurface?.());
    rootEl.classList.toggle(SHORTS_OVERLAY_CLASS, onShorts);
    if (onShorts) {
      rootEl.setAttribute("data-youtube-surface", "shorts");
      containerEl?.setAttribute("data-youtube-surface", "shorts");
    } else {
      rootEl.removeAttribute("data-youtube-surface");
      containerEl?.removeAttribute("data-youtube-surface");
    }
    const positionPreset = normalizeInterpretPositionPreset(
      deps.getPositionPreset?.() ?? INTERPRET_SUBTITLE_POSITION_DEFAULT
    );
    if (rootEl.getAttribute("data-position-preset") !== positionPreset) {
      rootEl.setAttribute("data-position-preset", positionPreset);
    }
    if (positionPreset === "top-center" && savedPositionRatio === null) {
      rootEl.setAttribute("data-vertical-anchor", "top");
      rootEl.style.bottom = "";
      if (rootEl.style.top !== "24px") {
        rootEl.style.top = "24px";
      }
      return;
    }
    rootEl.setAttribute("data-vertical-anchor", "bottom");
    if (rootEl.style.top) {
      rootEl.style.top = "";
    }
    const playerContainer = resolvePlayerContainer();
    const controlState = detectPlayerControlBarState(playerContainer);
    const hostHeight = measureHostHeight();
    const shortsMinBottom = onShorts
      ? Math.max(SHORTS_OVERLAY_BOTTOM_CLEARANCE_PX, Math.round(hostHeight * 0.28))
      : 0;
    const nextBottomPx = computeInterpretSubtitleBottomPx({
      playerClientHeight: hostHeight,
      windowHeight: measureWindowHeight(),
      positionRatio: onShorts && !hasUserDragged ? null : savedPositionRatio,
      controlsVisible: controlState.visible,
      controlBarHeight: controlState.height,
      isHovered: hovered,
      frozenBottomPx,
      ...(shortsMinBottom > 0 ? { minBottomPx: shortsMinBottom } : {})
    });
    currentBottomPx = nextBottomPx;
    const nextBottomCss = `${nextBottomPx}px`;
    if (rootEl.style.bottom !== nextBottomCss) {
      rootEl.style.bottom = nextBottomCss;
    }
  }

  function onPointerEnter(): void {
    if (hovered) return;
    hovered = true;
    frozenBottomPx = currentBottomPx;
    rootEl?.classList.add("is-hovered");
  }

  function onPointerLeave(): void {
    if (!hovered) return;
    hovered = false;
    frozenBottomPx = null;
    rootEl?.classList.remove("is-hovered");
    syncPosition();
  }

  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0 || activePointerId !== null || !rootEl) return;
    activePointerId = event.pointerId;
    dragStartX = event.clientX;
    dragStartY = event.clientY;
    if (rootEl.getAttribute("data-vertical-anchor") === "top" || rootEl.style.top) {
      const hostEl = containerEl?.parentElement || getMountHost();
      const hostRect = hostEl?.getBoundingClientRect?.();
      const rootRect = rootEl.getBoundingClientRect?.();
      if (hostRect && rootRect && hostRect.height > 0 && rootRect.height > 0) {
        dragStartBottomPx = clampBottomInContainer(hostRect.bottom - rootRect.bottom);
      } else {
        const hostHeight = measureHostHeight();
        const windowHeight = measureWindowHeight();
        const topPx = Number.parseFloat(rootEl.style.top) || 0;
        dragStartBottomPx = clampBottomInContainer(hostHeight - topPx - windowHeight);
      }
    } else {
      dragStartBottomPx = currentBottomPx;
    }
    dragMoved = false;
    if (typeof window !== "undefined") {
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", onPointerUp);
      window.addEventListener("pointercancel", onPointerCancel);
    }
  }

  function onPointerMove(event: PointerEvent): void {
    if (activePointerId === null || event.pointerId !== activePointerId || !rootEl) return;
    const dx = event.clientX - dragStartX;
    const dy = event.clientY - dragStartY;
    if (!dragMoved && Math.hypot(dx, dy) <= INTERPRET_DRAG_THRESHOLD_PX) {
      return;
    }
    if (!dragMoved) {
      dragMoved = true;
      rootEl.classList.add("is-dragging");
      rootEl.style.top = "";
      rootEl.setAttribute("data-vertical-anchor", "bottom");
      currentBottomPx = dragStartBottomPx;
    }
    const nextBottomPx = clampBottomInContainer(dragStartBottomPx - dy);
    currentBottomPx = nextBottomPx;
    if (hovered) {
      frozenBottomPx = nextBottomPx;
    }
    rootEl.style.bottom = `${nextBottomPx}px`;
  }

  function finishDrag(event: PointerEvent | null, shouldPersist: boolean): void {
    if (activePointerId === null) return;
    if (event && event.pointerId !== activePointerId) return;
    const wasMoved = dragMoved;
    stopDragListeners();
    dragMoved = false;
    rootEl?.classList.remove("is-dragging");
    if (!wasMoved || !shouldPersist) {
      return;
    }
    hasUserDragged = true;
    if (hovered) {
      frozenBottomPx = currentBottomPx;
    }
    const ratio = computeInterpretPositionRatio(currentBottomPx, measureHostHeight());
    if (ratio !== null) {
      savedPositionRatio = ratio;
      positionRatioLoaded = true;
      saveRatio(ratio);
    }
    suppressNextClick();
  }

  function onPointerUp(event: PointerEvent): void {
    finishDrag(event, true);
  }

  function onPointerCancel(event: PointerEvent): void {
    finishDrag(event, false);
  }

  function onWindowResize(): void {
    if (containerEl?.isConnected) {
      syncPosition();
    }
  }

  function bindObservers(host: HTMLElement): void {
    const isNewScope = !observerScope || observerScope.isDisposed();
    let scope = observerScope;
    if (!scope || isNewScope) {
      scope = createDisposableContext();
      observerScope = scope;
    }
    if (isNewScope && typeof window !== "undefined") {
      scope.addListener(window, "resize", onWindowResize);
    }
    const playerContainer = resolvePlayerContainer();
    if (observedContainer !== playerContainer) {
      for (const handle of controlObserverHandles) {
        handle.disconnect();
      }
      controlObserverHandles = [];
      observedContainer = playerContainer;
      if (playerContainer && typeof MutationObserver !== "undefined") {
        controlObserverHandles.push(
          biliHostAdapter.observeElement(playerContainer, {
            observeOptions: {
              attributes: true,
              attributeFilter: ["class", "data-ctrl-hidden", "data-screen", "hidden", "aria-hidden"]
            },
            signal: scope.signal,
            onMutations: () => {
              syncPosition();
            }
          })
        );
        const controlEl = playerContainer.querySelector<HTMLElement>(
          `${PLAYER_CONTROL_BAR_SELECTOR}, ${YOUTUBE_CONTROL_BAR_SELECTOR}`
        );
        if (controlEl) {
          controlObserverHandles.push(
            biliHostAdapter.observeElement(controlEl, {
              observeOptions: {
                attributes: true,
                attributeFilter: ["class", "hidden", "aria-hidden", "data-state"]
              },
              signal: scope.signal,
              onMutations: () => {
                syncPosition();
              }
            })
          );
        }
      }
    }

    if (observedWrap !== host) {
      resizeObserver?.disconnect();
      resizeObserver = null;
      observedWrap = host;
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(() => {
          syncPosition();
        });
        resizeObserver.observe(host);
      }
    }
  }

  function disconnectObservers(): void {
    for (const handle of controlObserverHandles) {
      handle.disconnect();
    }
    controlObserverHandles = [];
    observedContainer = null;
    resizeObserver?.disconnect();
    resizeObserver = null;
    observedWrap = null;
    observerScope?.dispose();
    observerScope = null;
  }

  function ensurePositionRatioLoaded(): void {
    if (positionRatioLoaded || positionRatioRequested) return;
    positionRatioRequested = true;
    void Promise.resolve(loadRatio())
      .then((ratio) => {
        positionRatioLoaded = true;
        if (!hasUserDragged && ratio !== null) {
          savedPositionRatio = clampInterpretPositionRatio(ratio, null);
          if (containerEl?.isConnected) {
            syncPosition();
          }
        }
      })
      .catch(() => {
        positionRatioLoaded = true;
      });
  }

  function ensureMounted(): HTMLElement | null {
    const host = getMountHost();
    if (!host) return null;
    ensurePositionRatioLoaded();

    if (containerEl?.isConnected && rootEl?.isConnected) {
      if (containerEl.parentElement !== host) host.appendChild(containerEl);
      bindObservers(host);
      return rootEl;
    }

    const container = document.createElement("div");
    container.className = "biliscript-interpret-subtitle-container";
    container.setAttribute("data-biliscript-extension-node", "interpret-subtitle-container");
    container.hidden = true;

    const root = document.createElement("div");
    root.id = "biliscript-interpret-subtitle-overlay";
    root.className = "biliscript-interpret-subtitle-overlay";
    root.setAttribute("data-biliscript-extension-node", "interpret-subtitle-overlay");
    root.setAttribute("aria-live", "off");
    root.hidden = true;

    originalEl = document.createElement("div");
    originalEl.className = "biliscript-interpret-subtitle-original";
    translationEl = document.createElement("div");
    translationEl.className = "biliscript-interpret-subtitle-translation";
    root.append(originalEl, translationEl);
    container.appendChild(root);
    host.appendChild(container);

    root.addEventListener("pointerenter", onPointerEnter);
    root.addEventListener("pointerleave", onPointerLeave);
    root.addEventListener("pointerdown", onPointerDown);

    containerEl = container;
    rootEl = root;
    bindObservers(host);
    syncPosition();
    return root;
  }

  function applySubtitlePresentation(
    original: string,
    translation: string,
    cueKey?: string | null
  ): void {
    if (!containerEl || !rootEl || !originalEl || !translationEl) return;
    const order = deps.getDisplayOrder?.() || "original-first";
    const expectedFirst = order === "translation-first" ? translationEl : originalEl;
    const expectedSecond = order === "translation-first" ? originalEl : translationEl;
    if (rootEl.firstElementChild !== expectedFirst) {
      rootEl.insertBefore(expectedFirst, expectedSecond);
    }

    const isSourceOnly =
      deps.getSessionKind?.() === "native-single" || deps.isTranslationSkipped?.() === true;
    const lines = isSourceOnly
      ? { showOriginal: true, showTranslation: false }
      : resolveInterpretSubtitleLines(
          deps.getSourceLan?.() || "",
          deps.getTargetLang(),
          deps.getDisplayMode()
        );
    const showOriginal = lines.showOriginal && Boolean(original.trim());
    const showTranslation = lines.showTranslation && Boolean(translation.trim());
    const nextRootHidden = !showOriginal && !showTranslation;

    const isBilingualLineMode = lines.showOriginal && lines.showTranslation;
    const blurSecondary = Boolean(deps.getBlurSecondary?.());
    originalEl.setAttribute("data-subtitle-role", "primary");
    translationEl.setAttribute(
      "data-subtitle-role",
      isBilingualLineMode ? "secondary" : "primary"
    );
    const nextBlurAttr = isBilingualLineMode && blurSecondary ? "true" : "false";
    if (rootEl.getAttribute("data-blur-secondary") !== nextBlurAttr) {
      rootEl.setAttribute("data-blur-secondary", nextBlurAttr);
    }

    const scale = normalizeInterpretFontScale(deps.getFontScale?.() ?? INTERPRET_SUBTITLE_SCALE_DEFAULT);
    const scaleValue = String(scale / 100);
    if (containerEl.style.getPropertyValue("--biliscript-interpret-font-scale") !== scaleValue) {
      containerEl.style.setProperty("--biliscript-interpret-font-scale", scaleValue);
    }

    const textColor = normalizeInterpretTextColor(
      deps.getTextColor?.() ?? INTERPRET_SUBTITLE_COLOR_DEFAULT
    );
    if (containerEl.style.getPropertyValue("--biliscript-interpret-text-color") !== textColor) {
      containerEl.style.setProperty("--biliscript-interpret-text-color", textColor);
    }

    const bgOpacity = normalizeInterpretBgOpacity(
      deps.getBgOpacity?.() ?? INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT
    );
    const bgAlpha = (bgOpacity / 100).toFixed(2);
    if (containerEl.style.getPropertyValue("--biliscript-interpret-bg-alpha") !== bgAlpha) {
      containerEl.style.setProperty("--biliscript-interpret-bg-alpha", bgAlpha);
    }

    const strokeStyle = normalizeInterpretStrokeStyle(
      deps.getStrokeStyle?.() ?? INTERPRET_SUBTITLE_STROKE_DEFAULT
    );
    if (rootEl.getAttribute("data-stroke-style") !== strokeStyle) {
      rootEl.setAttribute("data-stroke-style", strokeStyle);
    }

    const proportionalAttr = deps.getProportionalScale?.() === false ? "false" : "true";
    if (containerEl.getAttribute("data-proportional-scale") !== proportionalAttr) {
      containerEl.setAttribute("data-proportional-scale", proportionalAttr);
    }

    const fadeAttr = deps.getFadeTransition?.() === true ? "true" : "false";
    if (rootEl.getAttribute("data-fade-transition") !== fadeAttr) {
      rootEl.setAttribute("data-fade-transition", fadeAttr);
    }

    if (originalEl.textContent !== original) originalEl.textContent = original;
    if (translationEl.textContent !== translation) translationEl.textContent = translation;
    if (originalEl.hidden !== !showOriginal) originalEl.hidden = !showOriginal;
    if (translationEl.hidden !== !showTranslation) translationEl.hidden = !showTranslation;
    if (rootEl.hidden !== nextRootHidden) rootEl.hidden = nextRootHidden;
    if (containerEl.hidden !== nextRootHidden) containerEl.hidden = nextRootHidden;

    let shouldFade = false;
    if (cueKey !== undefined) {
      const cueChanged = cueKey !== activeCueKey;
      activeCueKey = cueKey;
      if (fadeAttr !== "true") {
        cueFadePending = false;
      } else if (cueChanged) {
        if (!nextRootHidden) {
          shouldFade = true;
          cueFadePending = false;
        } else {
          cueFadePending = cueKey !== null;
        }
      } else if (cueFadePending && !nextRootHidden) {
        shouldFade = true;
        cueFadePending = false;
      }
    } else if (!nextRootHidden) {
      cueFadePending = false;
    }

    if (shouldFade) {
      rootEl.classList.remove("is-fading-in");
      void rootEl.offsetWidth;
      rootEl.classList.add("is-fading-in");
    }
  }

  function clearCurrent(): void {
    lastOriginal = "";
    lastTranslation = "";
    pendingCueKey = undefined;
    activeCueKey = null;
    cueFadePending = false;
    if (originalEl && originalEl.textContent !== "") originalEl.textContent = "";
    if (translationEl && translationEl.textContent !== "") translationEl.textContent = "";
    if (originalEl && !originalEl.hidden) originalEl.hidden = true;
    if (translationEl && !translationEl.hidden) translationEl.hidden = true;
    if (rootEl && !rootEl.hidden) rootEl.hidden = true;
    if (containerEl && !containerEl.hidden) containerEl.hidden = true;
    rootEl?.classList.remove("is-fading-in");
  }

  function clear(): void {
    clearCurrent();
  }

  function clearForSeek(): void {
    clearCurrent();
  }

  function unmount(): void {
    cancelDrag();
    disconnectObservers();
    hovered = false;
    frozenBottomPx = null;
    lastOriginal = "";
    lastTranslation = "";
    pendingCueKey = undefined;
    activeCueKey = null;
    cueFadePending = false;
    if (rootEl) {
      rootEl.removeEventListener("pointerenter", onPointerEnter);
      rootEl.removeEventListener("pointerleave", onPointerLeave);
      rootEl.removeEventListener("pointerdown", onPointerDown);
    }
    containerEl?.remove();
    containerEl = null;
    rootEl = null;
    originalEl = null;
    translationEl = null;
  }

  function showNotice(message: string, autoHideMs = 6000): void {
    noticeHost.show(message, autoHideMs);
  }

  function setSubtitleCue(cueKey: string | null): void {
    pendingCueKey = cueKey;
  }

  function setSubtitle(
    original: string,
    translation: string,
    expectedGeneration?: number
  ): void {
    const cueKey = pendingCueKey;
    pendingCueKey = undefined;
    if (expectedGeneration !== undefined && expectedGeneration !== activeSessionGeneration) {
      return;
    }
    if (deps.isSuppressed?.()) {
      unmount();
      return;
    }
    lastOriginal = original;
    lastTranslation = translation;
    if (!original.trim() && !translation.trim() && (!containerEl || !containerEl.isConnected)) {
      return;
    }
    const root = ensureMounted();
    if (!root || !originalEl || !translationEl) return;
    applySubtitlePresentation(original, translation, cueKey);
    syncPosition();
  }

  function setSessionGeneration(generation: number): void {
    if (activeSessionGeneration === generation) return;
    activeSessionGeneration = generation;
    pendingCueKey = undefined;
    activeCueKey = null;
    cueFadePending = false;
  }

  function syncAppearance(): void {
    if (!containerEl?.isConnected || !rootEl) return;
    applySubtitlePresentation(lastOriginal, lastTranslation);
    syncPosition();
  }

  function resetPosition(): void {
    savedPositionRatio = null;
    hasUserDragged = false;
    positionRatioLoaded = true;
    clearRatio();
    syncPosition();
  }

  function dispose(): void {
    noticeHost.dispose();
    unmount();
  }

  return {
    clear,
    clearForSeek,
    unmount,
    showNotice,
    setSubtitleCue,
    setSubtitle,
    setSessionGeneration,
    syncAppearance,
    syncPosition,
    resetPosition,
    isHovered: () => hovered,
    getPositionRatio: () => savedPositionRatio,
    getContainerElement: () => containerEl,
    getElement: () => rootEl,
    dispose
  };
}

export type InterpretSubtitleMenuSessionState = "idle" | "connecting" | "connected";

export type InterpretSubtitleMenuChoice =
  | { kind: "off" }
  | { kind: "asr-single" }
  | { kind: "native-single"; trackId: string }
  | { kind: "native-bilingual"; primaryTrackId?: string; secondaryTrackId?: string }
  | { kind: "ai-refine"; refineMode: "manual-refine" | "foreign-refine" }
  | { kind: "translation"; targetLang: LiveInterpretTargetLang }
  | { kind: "bilingual"; targetLang: LiveInterpretTargetLang; sourceTrackId?: string }
  | { kind: "set-font-scale"; fontScale: number }
  | { kind: "set-text-color"; textColor: InterpretSubtitleTextColor }
  | { kind: "set-stroke-style"; strokeStyle: InterpretSubtitleStrokeStyle }
  | { kind: "set-bg-opacity"; bgOpacity: number }
  | { kind: "set-position-preset"; positionPreset: InterpretSubtitlePositionPreset }
  | { kind: "toggle-proportional-scale"; proportionalScale: boolean }
  | { kind: "toggle-fade-transition"; fadeTransition: boolean }
  | { kind: "toggle-blur-secondary"; blurSecondary: boolean }
  | { kind: "reset-style" };

export interface InterpretSubtitleMenuPreferences {
  targetLang: string;
  displayMode: string;
  localTrackLabel?: string;
  asrTrackLabel?: string;
  sessionKind?: InterpretSessionKind;
  translationSkipped?: boolean;
  sourceLan?: string;
  nativeTracks?: ReadonlyArray<InterpretNativeTrackOption>;
  activeNativePrimaryId?: string;
  activeNativeSecondaryId?: string;
  nativePairAvailable?: boolean;
  youtubeOfficialAvailable?: boolean;
  youtubeOfficialKind?: "none" | "native" | "tlang";
  foreignRefineAvailable?: boolean;
  aiRefineMode?: InterpretAiRefineMode;
  fontScale?: number;
  blurSecondary?: boolean;
  textColor?: InterpretSubtitleTextColor;
  strokeStyle?: InterpretSubtitleStrokeStyle;
  bgOpacity?: number;
  positionPreset?: InterpretSubtitlePositionPreset;
  proportionalScale?: boolean;
  fadeTransition?: boolean;
}

export interface InterpretSubtitleMenuDeps {
  getSessionState: () => InterpretSubtitleMenuSessionState;
  getPreferences: () => Promise<InterpretSubtitleMenuPreferences>;
  applyChoice: (choice: InterpretSubtitleMenuChoice) => Promise<void> | void;
}

const MENU_LANG_LABELS: Record<string, string> = {
  zh: "中文",
  en: "English",
  ja: "日本語",
  ko: "한국어",
  de: "Deutsch",
  fr: "Français",
  es: "Español",
  ru: "Русский",
  it: "Italiano",
  pt: "Português",
  tr: "Türkçe",
  el: "Ελληνικά",
  id: "Bahasa Indonesia",
  ms: "Bahasa Melayu"
};

const MENU_ID = "biliscript-interpret-menu";
const MENU_EDGE_GAP_PX = 8;
const MENU_BOUNDARY_SELECTOR = ".bpx-player-container, #movie_player, #shorts-player, .html5-video-player";

let menuEl: HTMLElement | null = null;
let disposeScrollbars: (() => void) | undefined;
let anchorEl: HTMLElement | null = null;
let triggerEl: HTMLElement | null = null;
let activeDeps: InterpretSubtitleMenuDeps | null = null;
let openGeneration = 0;
let menuView: "main" | "settings" = "main";
let openDropdownKey: string | null = null;
let isDraggingRange = false;

function buildNativeTrackItem(
  track: InterpretNativeTrackOption,
  selected: boolean
): HTMLButtonElement {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "biliscript-interpret-menu-item";
  item.dataset.nativeTrackId = track.id;
  item.setAttribute("role", "menuitemradio");
  item.setAttribute("aria-checked", selected ? "true" : "false");
  const label = document.createElement("span");
  label.className = "biliscript-interpret-menu-item-label";
  label.textContent = track.label;
  item.appendChild(label);
  if (selected) item.classList.add("is-selected");
  return item;
}

function formatScalePresetLabel(scale: number): string {
  const matched = INTERPRET_SUBTITLE_SCALE_PRESETS.find((preset) => preset.value === scale);
  return matched ? matched.label : `${scale}%`;
}

function buildSettingsDropdown<T extends string | number>(params: {
  key: string;
  title: string;
  currentValue: T;
  currentLabel: string;
  swatchColor?: string;
  options: ReadonlyArray<{ value: T; label: string; swatchColor?: string }>;
  onSelect: (value: T) => void;
}): HTMLElement {
  const field = document.createElement("div");
  field.className = "biliscript-interpret-settings-field";

  const label = document.createElement("div");
  label.className = "biliscript-interpret-settings-label";
  label.textContent = params.title;

  const dropdown = document.createElement("div");
  dropdown.className = "biliscript-interpret-dropdown";
  dropdown.dataset.settingDropdown = params.key;
  const isOpen = openDropdownKey === params.key;
  if (isOpen) {
    dropdown.classList.add("is-open");
  }

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "biliscript-interpret-dropdown-trigger";
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", isOpen ? "true" : "false");
  trigger.setAttribute("aria-label", params.title);

  const valueWrap = document.createElement("span");
  valueWrap.className = "biliscript-interpret-dropdown-value";
  if (params.swatchColor) {
    const swatch = document.createElement("span");
    swatch.className = "biliscript-interpret-color-swatch";
    swatch.style.backgroundColor = params.swatchColor;
    valueWrap.appendChild(swatch);
  }
  const valueText = document.createElement("span");
  valueText.textContent = params.currentLabel;
  valueWrap.appendChild(valueText);

  const caret = document.createElement("span");
  caret.className = "biliscript-interpret-dropdown-caret";
  caret.setAttribute("aria-hidden", "true");
  caret.textContent = "▾";

  trigger.append(valueWrap, caret);
  trigger.addEventListener("click", (event) => {
    event.stopPropagation();
    openDropdownKey = openDropdownKey === params.key ? null : params.key;
    void renderMenu();
  });

  dropdown.appendChild(trigger);

  if (isOpen) {
    const list = document.createElement("div");
    list.className = "biliscript-interpret-dropdown-list";
    list.setAttribute("role", "listbox");
    for (const option of params.options) {
      const optBtn = document.createElement("button");
      optBtn.type = "button";
      optBtn.className = "biliscript-interpret-dropdown-option";
      optBtn.dataset.optionValue = String(option.value);
      optBtn.setAttribute("role", "option");
      const selected = option.value === params.currentValue;
      optBtn.setAttribute("aria-selected", selected ? "true" : "false");
      if (selected) {
        optBtn.classList.add("is-selected");
      }
      if (option.swatchColor) {
        const swatch = document.createElement("span");
        swatch.className = "biliscript-interpret-color-swatch";
        swatch.style.backgroundColor = option.swatchColor;
        optBtn.appendChild(swatch);
      }
      const text = document.createElement("span");
      text.textContent = option.label;
      optBtn.appendChild(text);
      optBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        openDropdownKey = null;
        params.onSelect(option.value);
      });
      list.appendChild(optBtn);
    }
    dropdown.appendChild(list);
  }

  field.append(label, dropdown);
  return field;
}

function renderSettingsView(prefs: InterpretSubtitleMenuPreferences): void {
  if (!menuEl) return;
  const currentScale = normalizeInterpretFontScale(prefs.fontScale ?? INTERPRET_SUBTITLE_SCALE_DEFAULT);
  const currentColor = normalizeInterpretTextColor(prefs.textColor ?? INTERPRET_SUBTITLE_COLOR_DEFAULT);
  const currentStroke = normalizeInterpretStrokeStyle(prefs.strokeStyle ?? INTERPRET_SUBTITLE_STROKE_DEFAULT);
  const currentPos = normalizeInterpretPositionPreset(
    prefs.positionPreset ?? INTERPRET_SUBTITLE_POSITION_DEFAULT
  );
  const currentBgOpacity = normalizeInterpretBgOpacity(
    prefs.bgOpacity ?? INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT
  );
  const proportionalScale = prefs.proportionalScale !== false;
  const fadeTransition = prefs.fadeTransition === true;
  const blurSecondary = prefs.blurSecondary === true;

  menuEl.classList.add("is-settings-view");
  menuEl.replaceChildren();

  const header = document.createElement("div");
  header.className = "biliscript-interpret-settings-header";
  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "biliscript-interpret-menu-settings-back";
  backBtn.dataset.action = "back-main";
  backBtn.setAttribute("aria-label", "返回字幕菜单");
  backBtn.innerHTML = renderUiIcon("chevronLeft", { className: "biliscript-interpret-menu-chevron", size: 14 });
  const backLabel = document.createElement("span");
  backLabel.textContent = "字幕设置";
  backBtn.append(backLabel);
  backBtn.addEventListener("click", () => {
    openDropdownKey = null;
    menuView = "main";
    void renderMenu();
  });
  header.appendChild(backBtn);
  menuEl.appendChild(header);

  const body = document.createElement("div");
  body.className = "biliscript-interpret-settings-body";
  body.addEventListener("click", () => {
    if (openDropdownKey !== null) {
      openDropdownKey = null;
      void renderMenu();
    }
  });

  const grid = document.createElement("div");
  grid.className = "biliscript-interpret-settings-grid";

  grid.appendChild(
    buildSettingsDropdown({
      key: "font-scale",
      title: "字幕大小",
      currentValue: currentScale,
      currentLabel: formatScalePresetLabel(currentScale),
      options: INTERPRET_SUBTITLE_SCALE_PRESETS.map((preset) => ({
        value: preset.value,
        label: `${preset.label} (${preset.value}%)`
      })),
      onSelect: (fontScale) => void choose({ kind: "set-font-scale", fontScale })
    })
  );

  const colorObj =
    INTERPRET_SUBTITLE_COLOR_OPTIONS.find((opt) => opt.value === currentColor) ??
    INTERPRET_SUBTITLE_COLOR_OPTIONS[0];
  grid.appendChild(
    buildSettingsDropdown({
      key: "text-color",
      title: "字幕颜色",
      currentValue: currentColor,
      currentLabel: colorObj.label,
      swatchColor: colorObj.value,
      options: INTERPRET_SUBTITLE_COLOR_OPTIONS.map((opt) => ({
        value: opt.value,
        label: opt.label,
        swatchColor: opt.value
      })),
      onSelect: (textColor) => void choose({ kind: "set-text-color", textColor })
    })
  );

  const strokeObj =
    INTERPRET_SUBTITLE_STROKE_OPTIONS.find((opt) => opt.value === currentStroke) ??
    INTERPRET_SUBTITLE_STROKE_OPTIONS[2];
  grid.appendChild(
    buildSettingsDropdown({
      key: "stroke-style",
      title: "描边方式",
      currentValue: currentStroke,
      currentLabel: strokeObj.label,
      options: INTERPRET_SUBTITLE_STROKE_OPTIONS.map((opt) => ({
        value: opt.value,
        label: opt.label
      })),
      onSelect: (strokeStyle) => void choose({ kind: "set-stroke-style", strokeStyle })
    })
  );

  const posObj =
    INTERPRET_SUBTITLE_POSITION_OPTIONS.find((opt) => opt.value === currentPos) ??
    INTERPRET_SUBTITLE_POSITION_OPTIONS[0];
  grid.appendChild(
    buildSettingsDropdown({
      key: "position-preset",
      title: "默认位置",
      currentValue: currentPos,
      currentLabel: posObj.label,
      options: INTERPRET_SUBTITLE_POSITION_OPTIONS.map((opt) => ({
        value: opt.value,
        label: opt.label
      })),
      onSelect: (positionPreset) => void choose({ kind: "set-position-preset", positionPreset })
    })
  );

  body.appendChild(grid);

  const opacitySection = document.createElement("div");
  opacitySection.className = "biliscript-interpret-settings-slider-section";
  const opacityHeader = document.createElement("div");
  opacityHeader.className = "biliscript-interpret-settings-slider-head";
  const opacityLabel = document.createElement("span");
  opacityLabel.className = "biliscript-interpret-settings-label";
  opacityLabel.textContent = "背景不透明度";
  const opacityValue = document.createElement("span");
  opacityValue.className = "biliscript-interpret-settings-slider-value";
  opacityValue.textContent = `${currentBgOpacity}%`;
  opacityHeader.append(opacityLabel, opacityValue);

  const slider = document.createElement("input");
  slider.type = "range";
  slider.className = "biliscript-interpret-settings-range";
  slider.dataset.action = "set-bg-opacity";
  slider.min = String(INTERPRET_SUBTITLE_BG_OPACITY_MIN);
  slider.max = String(INTERPRET_SUBTITLE_BG_OPACITY_MAX);
  slider.step = "5";
  slider.value = String(currentBgOpacity);
  slider.setAttribute("aria-label", "背景不透明度");
  slider.style.setProperty("--slider-progress", `${currentBgOpacity}%`);
  slider.addEventListener("pointerdown", () => {
    isDraggingRange = true;
  });
  const endDrag = () => {
    isDraggingRange = false;
  };
  slider.addEventListener("pointerup", endDrag);
  slider.addEventListener("pointercancel", endDrag);
  slider.addEventListener("blur", endDrag);
  slider.addEventListener("input", () => {
    const nextOpacity = normalizeInterpretBgOpacity(slider.value);
    opacityValue.textContent = `${nextOpacity}%`;
    slider.style.setProperty("--slider-progress", `${nextOpacity}%`);
    void activeDeps?.applyChoice({ kind: "set-bg-opacity", bgOpacity: nextOpacity });
  });
  opacitySection.append(opacityHeader, slider);
  body.appendChild(opacitySection);

  const otherSection = document.createElement("div");
  otherSection.className = "biliscript-interpret-settings-other";
  const otherTitle = document.createElement("div");
  otherTitle.className = "biliscript-interpret-settings-label";
  otherTitle.textContent = "其它设置";
  const otherChecks = document.createElement("div");
  otherChecks.className = "biliscript-interpret-settings-checks";

  const addCheckbox = (
    action: string,
    labelText: string,
    checked: boolean,
    onChange: (next: boolean) => void
  ) => {
    const labelEl = document.createElement("label");
    labelEl.className = "biliscript-interpret-settings-check";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.className = "biliscript-interpret-settings-checkbox";
    input.dataset.action = action;
    input.checked = checked;
    input.addEventListener("change", () => onChange(input.checked));
    const span = document.createElement("span");
    span.textContent = labelText;
    labelEl.append(input, span);
    otherChecks.appendChild(labelEl);
  };

  addCheckbox("toggle-proportional-scale", "等比缩放", proportionalScale, (next) => {
    void choose({ kind: "toggle-proportional-scale", proportionalScale: next });
  });
  addCheckbox("toggle-fade-transition", "淡入淡出", fadeTransition, (next) => {
    void choose({ kind: "toggle-fade-transition", fadeTransition: next });
  });
  addCheckbox("toggle-blur-secondary", "模糊副字幕", blurSecondary, (next) => {
    void choose({ kind: "toggle-blur-secondary", blurSecondary: next });
  });

  otherSection.append(otherTitle, otherChecks);
  body.appendChild(otherSection);

  const resetBtn = document.createElement("button");
  resetBtn.type = "button";
  resetBtn.className = "biliscript-interpret-settings-reset";
  resetBtn.dataset.action = "reset-style";
  resetBtn.textContent = "恢复默认设置";
  resetBtn.addEventListener("click", () => {
    openDropdownKey = null;
    void choose({ kind: "reset-style" });
  });
  body.appendChild(resetBtn);

  menuEl.appendChild(body);
}

function langLabel(value: string): string {
  return MENU_LANG_LABELS[value] || value;
}

function normalizeTargetLang(value: string): LiveInterpretTargetLang {
  const found = LIVE_INTERPRET_TARGET_LANG_OPTIONS.find((option) => option.value === value);
  return found ? found.value : "zh";
}

function buildAiBadge(): HTMLElement {
  const badge = document.createElement("span");
  badge.className = "biliscript-interpret-menu-ai";
  badge.textContent = "AI";
  return badge;
}

function buildLangItem(
  targetLang: LiveInterpretTargetLang,
  selected: boolean,
  showAiBadge = true
): HTMLButtonElement {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "biliscript-interpret-menu-item";
  item.dataset.lang = targetLang;
  item.setAttribute("role", "menuitemradio");
  item.setAttribute("aria-checked", selected ? "true" : "false");
  const label = document.createElement("span");
  label.className = "biliscript-interpret-menu-item-label";
  label.textContent = langLabel(targetLang);
  if (showAiBadge) {
    item.append(label, buildAiBadge());
  } else {
    item.append(label);
  }
  if (selected) item.classList.add("is-selected");
  return item;
}

function buildAsrTrackItem(label: string, selected: boolean): HTMLButtonElement {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "biliscript-interpret-menu-item";
  item.dataset.action = "asr-single";
  item.setAttribute("role", "menuitemradio");
  item.setAttribute("aria-checked", selected ? "true" : "false");
  const labelEl = document.createElement("span");
  labelEl.className = "biliscript-interpret-menu-item-label";
  labelEl.textContent = label;
  item.appendChild(labelEl);
  if (selected) item.classList.add("is-selected");
  return item;
}

function buildMenuShell(): HTMLElement {
  const menu = document.createElement("div");
  menu.id = MENU_ID;
  menu.className = "biliscript-interpret-menu";
  menu.setAttribute("data-biliscript-extension-node", "interpret-subtitle-menu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "字幕");
  return menu;
}

function syncInterpretMenuHorizontalPosition(): void {
  if (!menuEl || !anchorEl) return;
  const anchorRect = anchorEl.getBoundingClientRect();
  const menuRect = menuEl.getBoundingClientRect();
  const menuWidth = menuEl.offsetWidth > 0 ? menuEl.offsetWidth : menuRect.width;
  if (anchorRect.width <= 0 || menuWidth <= 0) {
    menuEl.style.removeProperty("--biliscript-interpret-menu-shift-x");
    return;
  }

  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 0;
  const boundaryEl = anchorEl.closest<HTMLElement>(MENU_BOUNDARY_SELECTOR);
  const boundaryRect = boundaryEl?.getBoundingClientRect();
  let boundaryLeft = 0;
  let boundaryRight = viewportWidth;

  if (boundaryRect && boundaryRect.width > 0) {
    boundaryLeft = viewportWidth > 0 ? Math.max(0, boundaryRect.left) : boundaryRect.left;
    boundaryRight = viewportWidth > 0 ? Math.min(viewportWidth, boundaryRect.right) : boundaryRect.right;
  }

  if (boundaryRight - boundaryLeft <= MENU_EDGE_GAP_PX * 2) {
    menuEl.style.removeProperty("--biliscript-interpret-menu-shift-x");
    return;
  }

  const anchorCenterX = anchorRect.left + anchorRect.width / 2;
  const centeredLeft = anchorCenterX - menuWidth / 2;
  const centeredRight = anchorCenterX + menuWidth / 2;
  const minLeft = boundaryLeft + MENU_EDGE_GAP_PX;
  const maxRight = boundaryRight - MENU_EDGE_GAP_PX;

  let shiftX = 0;
  if (centeredRight > maxRight) {
    shiftX = maxRight - centeredRight;
  }
  if (centeredLeft + shiftX < minLeft) {
    shiftX = minLeft - centeredLeft;
  }

  const roundedShift = Math.round(shiftX);
  if (roundedShift === 0) {
    menuEl.style.removeProperty("--biliscript-interpret-menu-shift-x");
  } else {
    menuEl.style.setProperty("--biliscript-interpret-menu-shift-x", `${roundedShift}px`);
  }
}

function handleWindowResize(): void {
  syncInterpretMenuHorizontalPosition();
}

function escapeSelectorValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

function captureMenuFocusKey(menu: HTMLElement): string | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !menu.contains(active)) {
    return null;
  }
  const optionVal = active.dataset.optionValue;
  const dropdownEl = active.closest<HTMLElement>("[data-setting-dropdown]");
  const dropdownKey = dropdownEl?.dataset.settingDropdown;
  if (dropdownKey) {
    if (optionVal !== undefined) {
      return `[data-setting-dropdown="${escapeSelectorValue(dropdownKey)}"] [data-option-value="${escapeSelectorValue(optionVal)}"]`;
    }
    return `[data-setting-dropdown="${escapeSelectorValue(dropdownKey)}"] .biliscript-interpret-dropdown-trigger`;
  }
  if (active.dataset.action) {
    return `[data-action="${escapeSelectorValue(active.dataset.action)}"]`;
  }
  if (active.dataset.lang) {
    return `[data-lang="${escapeSelectorValue(active.dataset.lang)}"]`;
  }
  if (active.dataset.nativeTrackId) {
    return `[data-native-track-id="${escapeSelectorValue(active.dataset.nativeTrackId)}"]`;
  }
  if (active.getAttribute("role") === "switch") {
    return '.biliscript-interpret-menu-switch[role="switch"]';
  }
  return null;
}

function restoreMenuFocus(menu: HTMLElement, selector: string | null): void {
  if (!selector || !menu.isConnected) return;
  const active = document.activeElement;
  if (active instanceof HTMLElement && menu.contains(active)) {
    return;
  }
  let target = menu.querySelector<HTMLElement>(selector);
  if (!target && selector.includes("data-option-value")) {
    const match = selector.match(/^(\[data-setting-dropdown="[^"]+"\])/);
    if (match) {
      target = menu.querySelector<HTMLElement>(`${match[1]} .biliscript-interpret-dropdown-trigger`);
    }
  }
  target?.focus({ preventScroll: true });
}

async function renderMenu(): Promise<void> {
  const deps = activeDeps;
  if (!menuEl || !deps) return;
  const focusKey = captureMenuFocusKey(menuEl);
  const generation = ++openGeneration;
  const prefs = await deps.getPreferences();
  if (generation !== openGeneration || !menuEl || activeDeps !== deps) return;
  const sessionState = deps.getSessionState();

  if (menuView === "settings") {
    renderSettingsView(prefs);
    syncInterpretMenuHorizontalPosition();
    restoreMenuFocus(menuEl, focusKey);
    return;
  }

  menuEl.classList.remove("is-settings-view");

  const {
    targetLang,
    displayMode,
    sessionKind = "idle",
    translationSkipped = false,
    sourceLan = "",
    nativeTracks = [],
    localTrackLabel,
    asrTrackLabel,
    activeNativePrimaryId = "",
    activeNativeSecondaryId = "",
    nativePairAvailable = false,
    youtubeOfficialAvailable = false,
    youtubeOfficialKind = "none",
    foreignRefineAvailable = false,
    aiRefineMode = "off"
  } = prefs;
  const running = sessionState === "connected" || sessionState === "connecting";
  const isNativeSingle = running && sessionKind === "native-single";
  const isSourceOnly = isNativeSingle || (running && translationSkipped === true);
  const isNativePair = running && sessionKind === "native-pair";
  const bilingualOn = running && !isSourceOnly && (isNativePair || displayMode !== "translation");
  const availableOptions = getAvailableTargetLangOptions(sourceLan);
  const currentLang = sourceLan
    ? resolveTargetLang(sourceLan, targetLang)
    : normalizeTargetLang(targetLang);
  const inNativePairMode = nativePairAvailable && aiRefineMode === "off";
  const inYoutubeOfficialMode = youtubeOfficialAvailable && aiRefineMode === "off";
  const showAiBadges = !inYoutubeOfficialMode;

  menuEl.replaceChildren();

  const title = document.createElement("div");
  title.className = "biliscript-interpret-menu-title";
  title.textContent = "字幕";
  menuEl.appendChild(title);

  const offItem = document.createElement("button");
  offItem.type = "button";
  offItem.className = "biliscript-interpret-menu-item";
  offItem.dataset.action = "off";
  offItem.setAttribute("role", "menuitemradio");
  offItem.setAttribute("aria-checked", running ? "false" : "true");
  const offLabel = document.createElement("span");
  offLabel.className = "biliscript-interpret-menu-item-label";
  offLabel.textContent = "关闭";
  offItem.appendChild(offLabel);
  if (!running) offItem.classList.add("is-selected");
  offItem.addEventListener("click", () => void choose({ kind: "off" }));
  menuEl.appendChild(offItem);

  if (!bilingualOn) {
    const list = document.createElement("div");
    list.className = "biliscript-interpret-menu-langs";
    let selectedItem: HTMLButtonElement | null = null;
    for (const track of nativeTracks) {
      const selected = isNativeSingle && activeNativePrimaryId === track.id;
      const item = buildNativeTrackItem(track, selected);
      item.addEventListener("click", () =>
        void choose({ kind: "native-single", trackId: track.id })
      );
      list.appendChild(item);
      if (selected) selectedItem = item;
    }
    if (asrTrackLabel) {
      const selected = running && sessionKind === "asr" && translationSkipped === true;
      const item = buildAsrTrackItem(asrTrackLabel, selected);
      item.addEventListener("click", () => void choose({ kind: "asr-single" }));
      list.appendChild(item);
      if (selected) selectedItem = item;
    }
    for (const option of availableOptions) {
      const selected = running && !isSourceOnly && !isNativePair && option.value === currentLang;
      const item = buildLangItem(option.value, selected, showAiBadges);
      item.addEventListener("click", () =>
        void choose({ kind: "translation", targetLang: option.value })
      );
      list.appendChild(item);
      if (selected) selectedItem = item;
    }
    menuEl.appendChild(list);
    if (selectedItem && typeof selectedItem.scrollIntoView === "function") {
      selectedItem.scrollIntoView({ block: "nearest" });
    }
  } else {
    const gridDivider = document.createElement("div");
    gridDivider.className = "biliscript-interpret-menu-divider";
    menuEl.appendChild(gridDivider);

    const grid = document.createElement("div");
    grid.className = "biliscript-interpret-menu-grid";

    const primaryCol = document.createElement("div");
    primaryCol.className = "biliscript-interpret-menu-grid-col";
    const primaryTitle = document.createElement("div");
    primaryTitle.className = "biliscript-interpret-menu-grid-title";
    primaryTitle.textContent = "主字幕";
    const primaryList = document.createElement("div");
    primaryList.className = "biliscript-interpret-menu-grid-list";
    let selectedPrimaryItem: HTMLButtonElement | null = null;

    if (nativeTracks.length >= 2) {
      for (const track of nativeTracks) {
        const selected = isNativePair && activeNativePrimaryId === track.id;
        const item = buildNativeTrackItem(track, selected);
        item.addEventListener("click", () => {
          const nextSecondary =
            activeNativeSecondaryId && activeNativeSecondaryId !== track.id
              ? activeNativeSecondaryId
              : nativeTracks.find((other) => other.id !== track.id)?.id;
          void choose({
            kind: "native-bilingual",
            primaryTrackId: track.id,
            ...(nextSecondary !== undefined ? { secondaryTrackId: nextSecondary } : {})
          });
        });
        primaryList.appendChild(item);
        if (selected) selectedPrimaryItem = item;
      }
    }
    for (const option of availableOptions) {
      const selected = !isNativePair && option.value === currentLang;
      const item = buildLangItem(option.value, selected, showAiBadges);
      item.addEventListener("click", () =>
        void choose({
          kind: "bilingual",
          targetLang: option.value,
          ...(activeNativePrimaryId ? { sourceTrackId: activeNativePrimaryId } : {})
        })
      );
      primaryList.appendChild(item);
      if (selected) selectedPrimaryItem = item;
    }
    primaryCol.append(primaryTitle, primaryList);

    const secondaryCol = document.createElement("div");
    secondaryCol.className = "biliscript-interpret-menu-grid-col";
    const secondaryTitle = document.createElement("div");
    secondaryTitle.className = "biliscript-interpret-menu-grid-title";
    secondaryTitle.textContent = "副字幕";
    secondaryCol.appendChild(secondaryTitle);

    if (nativeTracks.length > 0) {
      const secondaryList = document.createElement("div");
      secondaryList.className = "biliscript-interpret-menu-grid-list";
      const activeSecondaryId = isNativePair ? activeNativeSecondaryId : activeNativePrimaryId;
      for (const track of nativeTracks) {
        const selected = activeSecondaryId === track.id;
        const item = buildNativeTrackItem(track, selected);
        item.addEventListener("click", () => {
          if (isNativePair && nativeTracks.length >= 2) {
            const nextPrimary =
              activeNativePrimaryId && activeNativePrimaryId !== track.id
                ? activeNativePrimaryId
                : nativeTracks.find((other) => other.id !== track.id)?.id;
            void choose({
              kind: "native-bilingual",
              ...(nextPrimary !== undefined ? { primaryTrackId: nextPrimary } : {}),
              secondaryTrackId: track.id
            });
            return;
          }
          void choose({
            kind: "bilingual",
            targetLang: currentLang,
            sourceTrackId: track.id
          });
        });
        secondaryList.appendChild(item);
      }
      secondaryCol.appendChild(secondaryList);
    }
    if (localTrackLabel || asrTrackLabel || !nativeTracks.length) {
      const originalItem = document.createElement("div");
      originalItem.className = "biliscript-interpret-menu-item is-selected is-static";
      originalItem.setAttribute("aria-current", "true");
      const originalLabel = document.createElement("span");
      originalLabel.className = "biliscript-interpret-menu-item-label";
      originalLabel.textContent = localTrackLabel || asrTrackLabel || "原文";
      if (showAiBadges && !localTrackLabel && !asrTrackLabel) {
        originalItem.append(originalLabel, buildAiBadge());
      } else {
        originalItem.append(originalLabel);
      }
      secondaryCol.appendChild(originalItem);
    }

    grid.append(primaryCol, secondaryCol);
    menuEl.appendChild(grid);
    if (selectedPrimaryItem && typeof selectedPrimaryItem.scrollIntoView === "function") {
      selectedPrimaryItem.scrollIntoView({ block: "nearest" });
    }
  }

  const divider = document.createElement("div");
  divider.className = "biliscript-interpret-menu-divider";
  menuEl.appendChild(divider);

  const bilingualRow = document.createElement("div");
  bilingualRow.className = "biliscript-interpret-menu-bilingual-row";
  const bilingualLabel = document.createElement("span");
  bilingualLabel.className = "biliscript-interpret-menu-bilingual-label";
  bilingualLabel.textContent = "双语字幕";
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "biliscript-interpret-menu-switch";
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-checked", bilingualOn ? "true" : "false");
  toggle.setAttribute("aria-label", "双语字幕");
  toggle.appendChild(document.createElement("span"));
  if (bilingualOn) toggle.classList.add("is-on");
  toggle.addEventListener("click", () => {
    if (bilingualOn) {
      if (isNativePair && activeNativePrimaryId) {
        void choose({ kind: "native-single", trackId: activeNativePrimaryId });
        return;
      }
      if (inNativePairMode) {
        void choose({ kind: "off" });
        return;
      }
      void choose({ kind: "translation", targetLang: currentLang });
      return;
    }
    if (inNativePairMode) {
      void choose({
        kind: "native-bilingual",
        ...(activeNativePrimaryId ? { primaryTrackId: activeNativePrimaryId } : {})
      });
      return;
    }
    void choose({
      kind: "bilingual",
      targetLang: currentLang,
      ...(activeNativePrimaryId ? { sourceTrackId: activeNativePrimaryId } : {})
    });
  });
  bilingualRow.append(bilingualLabel, toggle);
  menuEl.appendChild(bilingualRow);

  if (nativePairAvailable || youtubeOfficialAvailable) {
    const refineItem = document.createElement("button");
    refineItem.type = "button";
    refineItem.className = "biliscript-interpret-menu-item biliscript-interpret-menu-refine-item";
    if (aiRefineMode !== "off") {
      refineItem.dataset.action = "native-bilingual";
      const label = document.createElement("span");
      label.className = "biliscript-interpret-menu-item-label";
      label.textContent = youtubeOfficialAvailable
        ? youtubeOfficialKind === "tlang"
          ? "返回 YouTube 自动翻译"
          : "返回原生副字幕"
        : "返回原生双轨配对";
      refineItem.appendChild(label);
      refineItem.addEventListener("click", () => void choose({ kind: "native-bilingual" }));
    } else {
      const mode = foreignRefineAvailable ? "foreign-refine" : "manual-refine";
      refineItem.dataset.action = mode;
      const label = document.createElement("span");
      label.className = "biliscript-interpret-menu-item-label";
      label.textContent = foreignRefineAvailable ? "基于原版外语轨 AI 精翻" : "改用 AI 重新精翻";
      refineItem.append(label, buildAiBadge());
      refineItem.addEventListener("click", () =>
        void choose({ kind: "ai-refine", refineMode: mode })
      );
    }
    menuEl.appendChild(refineItem);
  }

  const settingsEntry = document.createElement("button");
  settingsEntry.type = "button";
  settingsEntry.className = "biliscript-interpret-menu-item biliscript-interpret-menu-settings-entry";
  settingsEntry.dataset.action = "open-settings";
  const settingsLabel = document.createElement("span");
  settingsLabel.className = "biliscript-interpret-menu-item-label";
  settingsLabel.textContent = "字幕设置";
  settingsEntry.innerHTML = renderUiIcon("chevronRight", { className: "biliscript-interpret-menu-chevron", size: 14 });
  settingsEntry.prepend(settingsLabel);
  settingsEntry.addEventListener("click", () => {
    openDropdownKey = null;
    menuView = "settings";
    void renderMenu();
  });
  menuEl.appendChild(settingsEntry);
  syncInterpretMenuHorizontalPosition();
}

async function choose(choice: InterpretSubtitleMenuChoice): Promise<void> {
  const deps = activeDeps;
  if (!deps) return;
  await deps.applyChoice(choice);
  await renderMenu();
}

function handleDocumentPointerDown(event: PointerEvent): void {
  if (isConfirmDialogOpen()) return;
  if (!menuEl || !anchorEl) return;
  if (event.target instanceof Node && (menuEl.contains(event.target) || anchorEl.contains(event.target))) return;
  closeInterpretSubtitleMenu();
}

function handleDocumentKeyDown(event: KeyboardEvent): void {
  if (isConfirmDialogOpen()) return;
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    if (openDropdownKey !== null) {
      const dropdownKey = openDropdownKey;
      openDropdownKey = null;
      void renderMenu().then(() => {
        menuEl
          ?.querySelector<HTMLElement>(
            `[data-setting-dropdown="${dropdownKey}"] .biliscript-interpret-dropdown-trigger`
          )
          ?.focus({ preventScroll: true });
      });
      return;
    }
    closeInterpretSubtitleMenu(true);
  }
}

export function isInterpretSubtitleMenuOpen(): boolean {
  return Boolean(menuEl?.isConnected);
}

export function isInterpretSubtitleMenuInteracting(): boolean {
  return openDropdownKey !== null || isDraggingRange;
}

export function closeInterpretSubtitleMenu(restoreFocus = false): void {
  const closingMenu = menuEl;
  const disposeClosingScrollbars = disposeScrollbars;
  disposeScrollbars = undefined;
  const savedTrigger = triggerEl ?? anchorEl;
  const triggerToFocus = restoreFocus ? triggerEl : null;
  openGeneration += 1;
  menuView = "main";
  openDropdownKey = null;
  isDraggingRange = false;
  menuEl = null;
  anchorEl = null;
  triggerEl?.setAttribute("aria-expanded", "false");
  triggerEl = null;
  activeDeps = null;
  document.removeEventListener("pointerdown", handleDocumentPointerDown, true);
  document.removeEventListener("keydown", handleDocumentKeyDown, true);
  window.removeEventListener("resize", handleWindowResize);
  triggerToFocus?.focus();
  if (closingMenu) {
    const removeMenu = () => {
      closingMenu.remove();
      disposeClosingScrollbars?.();
    };
    if (closingMenu.style.opacity === "0") {
      removeMenu();
    } else {
      animateTriggerExit({
        target: closingMenu,
        trigger: savedTrigger,
        fallbackOrigin: "bottom center",
        toScale: 0.95,
        durationMs: 120,
        onFinish: removeMenu
      });
    }
  }
}

export const closePlayerInterpretMenu = closeInterpretSubtitleMenu;

export async function openInterpretSubtitleMenu(
  anchor: HTMLElement,
  deps: InterpretSubtitleMenuDeps
): Promise<void> {
  closeInterpretSubtitleMenu();
  cancelTriggerExit(document.getElementById(MENU_ID));
  menuView = "main";
  openDropdownKey = null;
  isDraggingRange = false;
  anchorEl = anchor;
  triggerEl =
    anchor.querySelector<HTMLElement>("#biliscript-player-interpret-quick-action, button") ?? anchor;
  triggerEl?.setAttribute("aria-expanded", "true");
  activeDeps = deps;
  const currentMenu = buildMenuShell();
  currentMenu.style.opacity = "0";
  menuEl = currentMenu;
  anchor.appendChild(currentMenu);
  const lists = ".biliscript-interpret-menu-langs,.biliscript-interpret-menu-grid-list,.biliscript-interpret-dropdown-list";
  disposeScrollbars = bindOverlayScrollbars(currentMenu, lists, lists);
  document.addEventListener("pointerdown", handleDocumentPointerDown, true);
  document.addEventListener("keydown", handleDocumentKeyDown, true);
  window.addEventListener("resize", handleWindowResize);
  await renderMenu();
  if (menuEl !== currentMenu || !currentMenu.isConnected) {
    return;
  }
  currentMenu.style.opacity = "";
  animateTriggerEnter({
    target: currentMenu,
    trigger: triggerEl ?? anchor,
    fallbackOrigin: "bottom center",
    fromScale: 0.93,
    durationMs: 160
  });
}

export async function toggleInterpretSubtitleMenu(
  anchor: HTMLElement,
  deps: InterpretSubtitleMenuDeps
): Promise<void> {
  if (isInterpretSubtitleMenuOpen() && anchorEl === anchor) {
    closeInterpretSubtitleMenu();
    return;
  }
  await openInterpretSubtitleMenu(anchor, deps);
}

export async function syncInterpretSubtitleMenu(): Promise<void> {
  if (!isInterpretSubtitleMenuOpen()) return;
  await renderMenu();
}

function syncEnhancedSubtitleHosts(controller: InterpretSessionController | null): void {
  const hosts = document.querySelectorAll<HTMLElement>('[data-biliscript-subtitle-enhanced="true"]');
  if (hosts.length === 0) return;
  const snapshot = controller?.getSnapshot();
  const interpretState = snapshot?.state ?? "idle";
  const isActive = interpretState === "connected";
  const isConnecting = interpretState === "connecting";
  const label = isConnecting ? "正在准备字幕..." : isActive ? "关闭字幕" : "字幕";
  hosts.forEach((host) => {
    host.setAttribute("data-biliscript-subtitle-active", isActive ? "true" : "false");
    host.setAttribute("data-biliscript-subtitle-connecting", isConnecting ? "true" : "false");
    host.setAttribute("aria-pressed", String(isActive));
    host.setAttribute("aria-busy", String(isConnecting));
    host.setAttribute("aria-label", label);
    if (host.classList.contains("biliscript-subtitle-fallback-host")) {
      host.querySelector(".bpx-player-ctrl-subtitle-close-switch")?.classList.toggle("bpx-state-active", !isActive && !isConnecting);
    }
    const resultEl = host.querySelector<HTMLElement>(".bpx-player-ctrl-subtitle-result");
    if (resultEl) {
      if (resultEl.textContent !== "字幕") {
        resultEl.textContent = "字幕";
      }
      resultEl.setAttribute("data-biliscript-subtitle-active", isActive ? "true" : "false");
    }
  });
}

export function syncPlayerInterpretQuickActionState(
  controller: InterpretSessionController | null,
  shouldShow: boolean
): void {
  syncEnhancedSubtitleHosts(controller);
  const button = document.getElementById("biliscript-player-interpret-quick-action");
  const wrap = document.getElementById("biliscript-player-interpret-quick-action-wrap");
  if (!(button instanceof HTMLButtonElement) || !wrap) return;
  wrap.hidden = !shouldShow;
  button.hidden = !shouldShow;
  if (!shouldShow || !controller) return;

  if (button.textContent !== "字幕") {
    button.textContent = "字幕";
  }

  const { state: interpretState, availability } = controller.getSnapshot();
  const active = interpretState === "connecting" || interpretState === "connected";
  const unavailable = !availability.ok && !active;
  button.classList.toggle("is-active", interpretState === "connected");
  button.classList.toggle("is-connecting", interpretState === "connecting");
  button.setAttribute("aria-pressed", String(interpretState === "connected"));
  button.setAttribute("aria-busy", String(interpretState === "connecting"));
  button.setAttribute("aria-disabled", String(unavailable));
  if (!availability.ok) {
    button.setAttribute("aria-description", availability.error);
  } else {
    button.removeAttribute("aria-description");
  }
  const label =
    interpretState === "connecting"
      ? "正在准备字幕..."
      : interpretState === "connected"
        ? "关闭字幕"
        : "字幕";
  button.title = unavailable && !availability.ok ? availability.error : label;
  button.setAttribute("aria-label", label);
}

let interpretController: InterpretSessionController | null = null;
let videoPipCoordinator: VideoPipSubtitleCoordinator | null = null;
let unsubscribePresenter: (() => void) | null = null;
let unsubscribeStorageWatcher: (() => void) | null = null;
let pageHideBound = false;
let pendingSyncSettingsPatch: Record<string, unknown> = {};
let syncSettingsSaveTimer: ReturnType<typeof setTimeout> | null = null;
let overlayCommandToken = 0;
let shortsOverlaySessionEnabled = false;
let unsubscribeShortsSurfaceWatch: (() => void) | null = null;

export function getShortsOverlaySessionEnabled(): boolean {
  return shortsOverlaySessionEnabled;
}

export function setShortsOverlaySessionEnabled(enabled: boolean): void {
  shortsOverlaySessionEnabled = Boolean(enabled);
  if (isShortsOverlaySuppressed()) {
    interpretSubtitleOverlay.unmount();
  } else {
    interpretSubtitleOverlay.syncAppearance();
  }
}

export function isShortsOverlaySuppressed(
  url: string = typeof location !== "undefined" ? location.href : ""
): boolean {
  return isYoutubeShortsPage(url) && !shortsOverlaySessionEnabled;
}

export async function toggleShortsOverlaySession(
  enabled: boolean = !shortsOverlaySessionEnabled
): Promise<boolean> {
  const next = Boolean(enabled);
  setShortsOverlaySessionEnabled(next);
  if (!next) {
    await applyInterpretMenuChoice({ kind: "off" });
    return false;
  }
  const targetLang = normalizeLiveInterpretTargetLang(
    state.settings?.liveInterpretTargetLang || "zh"
  );
  await applyInterpretMenuChoice({ kind: "bilingual", targetLang });
  return true;
}

const SYNC_SETTINGS_SAVE_DEBOUNCE_MS = 300;

function flushDebouncedSyncSettingsSave(): void {
  if (syncSettingsSaveTimer !== null) {
    clearTimeout(syncSettingsSaveTimer);
    syncSettingsSaveTimer = null;
  }
  const patch = pendingSyncSettingsPatch;
  if (Object.keys(patch).length === 0) {
    return;
  }
  pendingSyncSettingsPatch = {};
  void sendRuntimeMessage({ type: "save-settings", settings: patch }).catch(() => null);
}

function scheduleDebouncedSyncSettingsSave(patch: Record<string, unknown>): void {
  pendingSyncSettingsPatch = { ...pendingSyncSettingsPatch, ...patch };
  if (syncSettingsSaveTimer !== null) {
    clearTimeout(syncSettingsSaveTimer);
  }
  syncSettingsSaveTimer = setTimeout(() => {
    syncSettingsSaveTimer = null;
    flushDebouncedSyncSettingsSave();
  }, SYNC_SETTINGS_SAVE_DEBOUNCE_MS);
}

function getSelectedTrackSourceLan(): string {
  const selectedId = String(state.clip.selectedSubtitleId || "").trim();
  const selectedUrl = String(state.clip.selectedSubtitleUrl || "").trim();
  if (!selectedId && !selectedUrl) return "";
  const track = (state.clip.subtitles || []).find((item) => {
    if (selectedId && String(item?.id || "") === selectedId) return true;
    return Boolean(selectedUrl && String(item?.subtitleUrl || "") === selectedUrl);
  });
  return String(track?.lan || "").trim();
}

function resolveInterpretSourceLan(): string {
  const snapshotSourceLan = String(interpretController?.getSnapshot().sourceLan || "").trim();
  return snapshotSourceLan || getSelectedTrackSourceLan();
}

function shouldShowInterpret(): boolean {
  if (state.settings?.enableEnhancedPlayerSubtitles === false) {
    return false;
  }
  if (!getSiteCapabilities(state.clip.site).supportsAsr) {
    return (
      state.clip.subtitleFetchState === "ready" ||
      (state.clip.subtitles || []).some((track) => isLoadableNativeTrack(track))
    );
  }
  return state.clip.subtitleFetchState === "empty" || state.clip.subtitleFetchState === "ready";
}

const interpretSubtitleOverlay = createInterpretSubtitleOverlay({
  getPlayerHost: findVideoPlayerHost,
  noticeHost: sharedPlayerNotice,
  getSourceLan: resolveInterpretSourceLan,
  getTargetLang: () =>
    interpretController?.getSnapshot().targetLang || state.settings?.liveInterpretTargetLang || "zh",
  getDisplayMode: () =>
    interpretController?.getSnapshot().displayMode || state.settings?.liveInterpretDisplayMode || "auto",
  getSessionKind: () => interpretController?.getSnapshot().sessionKind ?? "idle",
  isTranslationSkipped: () => interpretController?.getSnapshot().translationSkipped === true,
  getDisplayOrder: () => state.settings?.bilingualDisplayOrder || "original-first",
  getFontScale: () =>
    normalizeInterpretFontScale(state.settings?.liveInterpretFontScale ?? INTERPRET_SUBTITLE_SCALE_DEFAULT),
  getBlurSecondary: () => state.settings?.liveInterpretBlurSecondary === true,
  getTextColor: () =>
    normalizeInterpretTextColor(state.settings?.liveInterpretTextColor ?? INTERPRET_SUBTITLE_COLOR_DEFAULT),
  getStrokeStyle: () =>
    normalizeInterpretStrokeStyle(state.settings?.liveInterpretStrokeStyle ?? INTERPRET_SUBTITLE_STROKE_DEFAULT),
  getBgOpacity: () =>
    normalizeInterpretBgOpacity(state.settings?.liveInterpretBgOpacity ?? INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT),
  getPositionPreset: () =>
    normalizeInterpretPositionPreset(
      state.settings?.liveInterpretPositionPreset ?? INTERPRET_SUBTITLE_POSITION_DEFAULT
    ),
  getProportionalScale: () => state.settings?.liveInterpretProportionalScale !== false,
  getFadeTransition: () => state.settings?.liveInterpretFadeTransition === true,
  isShortsSurface: () => isYoutubeShortsPage(typeof location !== "undefined" ? location.href : ""),
  isSuppressed: () => isShortsOverlaySuppressed()
});

export function showPlayerInterpretNotice(message: string, autoHideMs?: number): void {
  showPlayerToast(message, autoHideMs);
}

export function setPlayerInterpretNoticeConsumer(
  handler: ((message: string, autoHideMs?: number) => void) | null
): void {
  setPlayerNoticeConsumer(handler);
}

function onWindowPageHide(): void {
  disposePlayerInterpret();
}

function getActivePlayerVideoElement(): HTMLVideoElement | null {
  return isYoutubeActiveSite() ? getYoutubeVideoElement(document) : getRuntimeVideoElement();
}

function ensureVideoPipCoordinator(): VideoPipSubtitleCoordinator {
  if (!videoPipCoordinator) {
    videoPipCoordinator = createVideoPipSubtitleCoordinator({
      getVideoElement: getActivePlayerVideoElement,
      getInterpretSnapshot: () => interpretController?.getSnapshot() ?? null,
      getActiveTrackItems: () => ({
        primaryItems: interpretController?.getActivePrimaryItems?.() ?? null,
        secondaryItems: interpretController?.getActiveSecondaryItems?.() ?? null
      }),
      getClipSubtitleState: () => ({
        subtitleFetchState: state.clip.subtitleFetchState,
        selectedSubtitleId: String(state.clip.selectedSubtitleId || "").trim(),
        selectedSubtitleLan: getSelectedTrackSourceLan(),
        subtitleBody: Array.isArray(state.clip.subtitleBody) ? state.clip.subtitleBody : [],
        secondarySubtitleBody: Array.isArray(state.clip.secondarySubtitle?.body)
          ? state.clip.secondarySubtitle.body
          : []
      }),
      getSettings: () => state.settings,
      canResumeInterpret: shouldShowInterpret,
      applyResumeChoice: applyInterpretMenuChoice
    });
  }
  return videoPipCoordinator;
}

function bindInterpretLifecycleListeners(): void {
  if (!unsubscribePresenter) {
    unsubscribePresenter = subscribeReaderPresenter((event) => {
      if (event.kind === "reset" || event.kind === "rerender" || event.kind === "subtitle-ready") {
        syncPlayerInterpretQuickAction();
        if (event.kind === "subtitle-ready" && shouldShowInterpret()) {
          void interpretController?.refreshAvailability();
        }
      }
      if (
        event.kind === "reset" ||
        event.kind === "rerender" ||
        event.kind === "subtitle-ready" ||
        event.kind === "secondary-subtitle-ready"
      ) {
        ensureVideoPipCoordinator().onPresenterEvent(event);
      }
    });
  }
  if (!unsubscribeShortsSurfaceWatch) {
    unsubscribeShortsSurfaceWatch = contentEventBus.on("host:url-change", () => {
      const currentHref = typeof location !== "undefined" ? location.href : "";
      if (!isYoutubeShortsPage(currentHref)) {
        if (shortsOverlaySessionEnabled) {
          shortsOverlaySessionEnabled = false;
        }
        interpretSubtitleOverlay.syncAppearance();
      } else if (!shortsOverlaySessionEnabled) {
        interpretSubtitleOverlay.unmount();
      }
    });
  }
  if (!unsubscribeStorageWatcher) {
    unsubscribeStorageWatcher = watchStorageKeys(
      (changes, areaName) => {
        const prevSnapshot = interpretController?.getSnapshot();
        const prevIsActiveSession =
          prevSnapshot?.state === "connecting" || prevSnapshot?.state === "connected";
        const prevExternalFollowState = videoPipCoordinator?.getExternalFollowState();
        const prevExternalFollow = !prevIsActiveSession && Boolean(prevExternalFollowState?.active);
        const prevSessionKind = prevIsActiveSession
          ? prevSnapshot.sessionKind
          : prevExternalFollow
            ? (prevExternalFollowState?.sessionKind ?? "idle")
            : "idle";
        const prevTargetLang = prevIsActiveSession
          ? prevSnapshot.targetLang
          : normalizeLiveInterpretTargetLang(state.settings?.liveInterpretTargetLang);

        let appearanceChanged = false;
        let translateConfigChanged = false;
        let nextTargetLang: LiveInterpretTargetLang | null = null;
        if (areaName === "sync") {
          if (changes.enableEnhancedPlayerSubtitles) {
            const raw = changes.enableEnhancedPlayerSubtitles.newValue;
            const enabled =
              raw === undefined ? DEFAULT_SETTINGS.enableEnhancedPlayerSubtitles : Boolean(raw);
            state.patchSettings({ enableEnhancedPlayerSubtitles: enabled });
            if (!enabled) {
              void stopPlayerInterpretSession().catch(() => {});
              syncPlayerInterpretQuickAction();
              return;
            }
            syncPlayerInterpretQuickAction();
          }
          const patch: Partial<typeof state.settings> = {};
          const setAppearance = <K extends keyof typeof state.settings>(
            key: K,
            value: (typeof state.settings)[K]
          ): void => {
            patch[key] = value;
            appearanceChanged = true;
          };
          if (changes.bilingualSubtitles) {
            setAppearance("bilingualSubtitles", changes.bilingualSubtitles.newValue === true);
          }
          if (changes.asrAutoFallback) {
            patch.asrAutoFallback = normalizeAsrAutoFallback(changes.asrAutoFallback.newValue);
          }
          if (changes.bilingualDisplayOrder && typeof changes.bilingualDisplayOrder.newValue === "string") {
            setAppearance(
              "bilingualDisplayOrder",
              changes.bilingualDisplayOrder.newValue === "translation-first"
                ? "translation-first"
                : "original-first"
            );
          }
          if (changes.liveInterpretDisplayMode && typeof changes.liveInterpretDisplayMode.newValue === "string") {
            setAppearance(
              "liveInterpretDisplayMode",
              normalizeInterpretDisplayMode(changes.liveInterpretDisplayMode.newValue)
            );
          }
          if (changes.liveInterpretTargetLang && typeof changes.liveInterpretTargetLang.newValue === "string") {
            nextTargetLang = normalizeLiveInterpretTargetLang(changes.liveInterpretTargetLang.newValue);
            setAppearance("liveInterpretTargetLang", nextTargetLang);
          }
          if (changes.secondarySubtitleLang && typeof changes.secondarySubtitleLang.newValue === "string") {
            setAppearance("secondarySubtitleLang", changes.secondarySubtitleLang.newValue);
          }
          if (changes.liveInterpretFontScale) {
            setAppearance("liveInterpretFontScale", normalizeInterpretFontScale(changes.liveInterpretFontScale.newValue));
          }
          if (changes.liveInterpretBlurSecondary) {
            setAppearance("liveInterpretBlurSecondary", changes.liveInterpretBlurSecondary.newValue === true);
          }
          if (changes.liveInterpretTextColor) {
            setAppearance("liveInterpretTextColor", normalizeInterpretTextColor(changes.liveInterpretTextColor.newValue));
          }
          if (changes.liveInterpretStrokeStyle) {
            setAppearance("liveInterpretStrokeStyle", normalizeInterpretStrokeStyle(changes.liveInterpretStrokeStyle.newValue));
          }
          if (changes.liveInterpretBgOpacity) {
            setAppearance("liveInterpretBgOpacity", normalizeInterpretBgOpacity(changes.liveInterpretBgOpacity.newValue));
          }
          if (changes.liveInterpretPositionPreset) {
            setAppearance(
              "liveInterpretPositionPreset",
              normalizeInterpretPositionPreset(changes.liveInterpretPositionPreset.newValue)
            );
          }
          if (changes.liveInterpretProportionalScale) {
            setAppearance("liveInterpretProportionalScale", changes.liveInterpretProportionalScale.newValue !== false);
          }
          if (changes.liveInterpretFadeTransition) {
            setAppearance("liveInterpretFadeTransition", changes.liveInterpretFadeTransition.newValue === true);
          }
          if (changes.subtitleTranslateProviderId) {
            patch.subtitleTranslateProviderId =
              typeof changes.subtitleTranslateProviderId.newValue === "string"
                ? changes.subtitleTranslateProviderId.newValue
                : DEFAULT_SETTINGS.subtitleTranslateProviderId;
          }
          if (changes.subtitleTranslateModel) {
            patch.subtitleTranslateModel =
              typeof changes.subtitleTranslateModel.newValue === "string"
                ? changes.subtitleTranslateModel.newValue
                : "";
          }
          if (changes.subtitleTranslateGlossary) {
            patch.subtitleTranslateGlossary =
              typeof changes.subtitleTranslateGlossary.newValue === "string"
                ? changes.subtitleTranslateGlossary.newValue
                : "";
          }
          if (changes.activeAiProviderId && typeof changes.activeAiProviderId.newValue === "string") {
            patch.activeAiProviderId = changes.activeAiProviderId.newValue;
          }
          if (changes.activeAsrProviderId && typeof changes.activeAsrProviderId.newValue === "string") {
            patch.activeAsrProviderId = changes.activeAsrProviderId.newValue;
          }
          if (Object.keys(patch).length > 0) {
            state.patchSettings(patch);
          }
          const { usesCustomAi, usesSiliconFlow } = getActiveTranslateProviderRole();
          if (
            changes.subtitleTranslateProviderId ||
            changes.subtitleTranslateModel ||
            changes.subtitleTranslateGlossary ||
            (usesCustomAi && changes.aiProviders) ||
            (usesSiliconFlow && (changes.asrProviders || changes.activeAsrProviderId))
          ) {
            translateConfigChanged = true;
          }
        } else if (areaName === "local") {
          const { usesCustomAi, usesSiliconFlow } = getActiveTranslateProviderRole();
          if (
            (usesSiliconFlow &&
              (changes[SILICONFLOW_TRANSLATE_KEY_STORAGE] || changes.asrProviderKeys)) ||
            (usesCustomAi && changes.aiProviderKeys)
          ) {
            translateConfigChanged = true;
          }
        }
        if (appearanceChanged) {
          interpretSubtitleOverlay.syncAppearance();
          ensureVideoPipCoordinator().sync();
          void syncInterpretSubtitleMenu();
        }
        const shouldReloadForLang =
          nextTargetLang !== null &&
          prevTargetLang !== nextTargetLang &&
          prevSessionKind !== "native-single";
        const shouldReloadForEngine =
          translateConfigChanged &&
          (prevSessionKind === "cc-translate" || prevSessionKind === "asr");
        if (
          interpretController &&
          !(prevSessionKind === "asr" && lastQuickSubtitleChoice?.kind === "asr-single") &&
          (prevIsActiveSession || prevExternalFollow) &&
          (shouldReloadForLang || shouldReloadForEngine)
        ) {
          const restartToken = ++overlayCommandToken;
          const effectiveLang = nextTargetLang ?? prevTargetLang;
          const effectiveMode = normalizeInterpretDisplayMode(
            state.settings?.liveInterpretDisplayMode ?? prevSnapshot?.displayMode
          );
          const selectedPrimaryId = String(state.clip.selectedSubtitleId || "").trim();
          const targetController = interpretController;
          void (async () => {
            if (shouldReloadForEngine && !shouldReloadForLang && prevIsActiveSession) {
              await targetController.stop();
            }
            if (
              restartToken !== overlayCommandToken ||
              interpretController !== targetController
            ) {
              return;
            }
            await targetController.applyMode({
              kind: "translate",
              displayMode: effectiveMode,
              targetLang: effectiveLang,
              ...(selectedPrimaryId ? { sourceTrackId: selectedPrimaryId } : {})
            });
          })().catch((error) => {
            logWarn("[BILISCRIPT] failed to restart interpret session after settings update", error);
          });
        }
        void interpretController?.refreshAvailability();
      },
      {
        sync: [
          "enableEnhancedPlayerSubtitles",
          "asrProviders",
          "activeAsrProviderId",
          "asrAutoFallback",
          "aiProviders",
          "activeAiProviderId",
          "subtitleTranslateProviderId",
          "subtitleTranslateModel",
          "subtitleTranslateGlossary",
          "bilingualSubtitles",
          "secondarySubtitleLang",
          "liveInterpretTargetLang",
          "liveInterpretDisplayMode",
          "bilingualDisplayOrder",
          "liveInterpretFontScale",
          "liveInterpretBlurSecondary",
          "liveInterpretTextColor",
          "liveInterpretStrokeStyle",
          "liveInterpretBgOpacity",
          "liveInterpretPositionPreset",
          "liveInterpretProportionalScale",
          "liveInterpretFadeTransition"
        ],
        local: ["asrProviderKeys", "aiProviderKeys", SILICONFLOW_TRANSLATE_KEY_STORAGE]
      }
    );
  }
  if (!pageHideBound && typeof window !== "undefined") {
    window.addEventListener("pagehide", onWindowPageHide);
    pageHideBound = true;
  }
}

function ensureInterpretController(): InterpretSessionController {
  if (!interpretController) {
    ensureVideoPipCoordinator();
    bindInterpretLifecycleListeners();
    interpretController = createInterpretSessionController({
      video: {
        getElement: getActivePlayerVideoElement
      },
      overlay: {
        setSubtitleCue: interpretSubtitleOverlay.setSubtitleCue,
        setSubtitle: (original, translation, expectedGeneration) =>
          interpretSubtitleOverlay.setSubtitle(original, translation, expectedGeneration),
        clear: interpretSubtitleOverlay.unmount,
        clearForSeek: interpretSubtitleOverlay.clearForSeek,
        showNotice: (message, autoHideMs) => {
          notifyPlayerOrConsumer(message, autoHideMs);
        },
        syncAppearance: () => {
          interpretSubtitleOverlay.syncAppearance();
          ensureVideoPipCoordinator().sync();
        },
        setSessionGeneration: interpretSubtitleOverlay.setSessionGeneration,
        onStateChange: (snapshot) => {
          const active = snapshot.state === "connecting" || snapshot.state === "connected";
          syncNativePlayerSubtitleTakeover(active, findVideoPlayerHost());
          if (!active) {
            interpretSubtitleOverlay.unmount();
          } else {
            interpretSubtitleOverlay.syncAppearance();
          }
          syncPlayerInterpretQuickAction();
          ensureVideoPipCoordinator().onInterpretStateChange(snapshot);
        },
        onAvailabilityChange: syncPlayerInterpretQuickAction,
        onTrackSync: () => {
          ensureVideoPipCoordinator().sync();
        }
      }
    });
    void interpretController.refreshAvailability();
  }
  return interpretController;
}

export function syncPlayerInterpretQuickAction(): void {
  bindInterpretLifecycleListeners();
  const shouldShow = shouldShowInterpret();
  const controller = shouldShow ? ensureInterpretController() : interpretController;
  syncPlayerInterpretQuickActionState(controller, shouldShow);
  if (!shouldShow) {
    closeInterpretSubtitleMenu();
  } else {
    void syncInterpretSubtitleMenu();
  }
}

export function getInterpretSessionState(): InterpretSubtitleMenuSessionState {
  return interpretController?.getSnapshot().state ?? "idle";
}

let lastQuickSubtitleChoice: InterpretSubtitleMenuChoice | null = null;

export async function applyInterpretMenuChoice(
  choice: InterpretSubtitleMenuChoice
): Promise<void> {
  if (choice.kind === "set-font-scale") {
    const fontScale = normalizeInterpretFontScale(choice.fontScale);
    state.patchSettings({ liveInterpretFontScale: fontScale });
    interpretSubtitleOverlay.syncAppearance();
    scheduleDebouncedSyncSettingsSave({ liveInterpretFontScale: fontScale });
    return;
  }

  if (choice.kind === "set-text-color") {
    const textColor = normalizeInterpretTextColor(choice.textColor);
    state.patchSettings({ liveInterpretTextColor: textColor });
    interpretSubtitleOverlay.syncAppearance();
    scheduleDebouncedSyncSettingsSave({ liveInterpretTextColor: textColor });
    return;
  }

  if (choice.kind === "set-stroke-style") {
    const strokeStyle = normalizeInterpretStrokeStyle(choice.strokeStyle);
    state.patchSettings({ liveInterpretStrokeStyle: strokeStyle });
    interpretSubtitleOverlay.syncAppearance();
    scheduleDebouncedSyncSettingsSave({ liveInterpretStrokeStyle: strokeStyle });
    return;
  }

  if (choice.kind === "set-bg-opacity") {
    const bgOpacity = normalizeInterpretBgOpacity(choice.bgOpacity);
    state.patchSettings({ liveInterpretBgOpacity: bgOpacity });
    interpretSubtitleOverlay.syncAppearance();
    scheduleDebouncedSyncSettingsSave({ liveInterpretBgOpacity: bgOpacity });
    return;
  }

  if (choice.kind === "set-position-preset") {
    const positionPreset = normalizeInterpretPositionPreset(choice.positionPreset);
    state.patchSettings({ liveInterpretPositionPreset: positionPreset });
    interpretSubtitleOverlay.resetPosition();
    interpretSubtitleOverlay.syncAppearance();
    scheduleDebouncedSyncSettingsSave({ liveInterpretPositionPreset: positionPreset });
    return;
  }

  if (choice.kind === "toggle-proportional-scale") {
    const proportionalScale = Boolean(choice.proportionalScale);
    state.patchSettings({ liveInterpretProportionalScale: proportionalScale });
    interpretSubtitleOverlay.syncAppearance();
    scheduleDebouncedSyncSettingsSave({ liveInterpretProportionalScale: proportionalScale });
    return;
  }

  if (choice.kind === "toggle-fade-transition") {
    const fadeTransition = Boolean(choice.fadeTransition);
    state.patchSettings({ liveInterpretFadeTransition: fadeTransition });
    interpretSubtitleOverlay.syncAppearance();
    scheduleDebouncedSyncSettingsSave({ liveInterpretFadeTransition: fadeTransition });
    return;
  }

  if (choice.kind === "toggle-blur-secondary") {
    const blurSecondary = Boolean(choice.blurSecondary);
    state.patchSettings({ liveInterpretBlurSecondary: blurSecondary });
    interpretSubtitleOverlay.syncAppearance();
    scheduleDebouncedSyncSettingsSave({ liveInterpretBlurSecondary: blurSecondary });
    return;
  }

  if (choice.kind === "reset-style") {
    const resetPatch = {
      liveInterpretFontScale: INTERPRET_SUBTITLE_SCALE_DEFAULT,
      liveInterpretTextColor: INTERPRET_SUBTITLE_COLOR_DEFAULT,
      liveInterpretStrokeStyle: INTERPRET_SUBTITLE_STROKE_DEFAULT,
      liveInterpretBgOpacity: INTERPRET_SUBTITLE_BG_OPACITY_DEFAULT,
      liveInterpretPositionPreset: INTERPRET_SUBTITLE_POSITION_DEFAULT,
      liveInterpretProportionalScale: true,
      liveInterpretFadeTransition: false,
      liveInterpretBlurSecondary: false
    };
    state.patchSettings(resetPatch);
    interpretSubtitleOverlay.resetPosition();
    interpretSubtitleOverlay.syncAppearance();
    scheduleDebouncedSyncSettingsSave(resetPatch);
    return;
  }

  const controller = ensureInterpretController();
  overlayCommandToken += 1;
  const onShortsSurface = isYoutubeShortsPage(typeof location !== "undefined" ? location.href : "");
  if (choice.kind === "off") {
    if (onShortsSurface) {
      shortsOverlaySessionEnabled = false;
    }
    videoPipCoordinator?.onOverlayStopped();
    await controller.applyMode("off");
    syncNativePlayerSubtitleTakeover(false);
    interpretSubtitleOverlay.unmount();
    videoPipCoordinator?.sync();
    return;
  }

  if (onShortsSurface) {
    shortsOverlaySessionEnabled = true;
  }
  ensureVideoPipCoordinator().onUserModeApplied(choice);
  lastQuickSubtitleChoice = choice;

  let applied = false;
  if (choice.kind === "native-single" || choice.kind === "asr-single") {
    applied = await controller.applyMode(choice);
  } else if (choice.kind === "native-bilingual") {
    applied = await controller.applyMode({
      kind: "native-bilingual",
      ...(choice.primaryTrackId !== undefined ? { primaryTrackId: choice.primaryTrackId } : {}),
      ...(choice.secondaryTrackId !== undefined ? { secondaryTrackId: choice.secondaryTrackId } : {})
    });
  } else if (choice.kind === "ai-refine") {
    applied = await controller.applyMode({ kind: "ai-refine", refineMode: choice.refineMode });
  } else {
    const sourceTrackId = choice.kind === "bilingual" ? choice.sourceTrackId : undefined;
    applied = await controller.applyMode({
      kind: "translate",
      displayMode: choice.kind === "bilingual" ? "bilingual" : "translation",
      targetLang: choice.targetLang,
      ...(sourceTrackId !== undefined ? { sourceTrackId } : {})
    });
  }
  if (!applied && controller.getSnapshot().state === "idle") {
    videoPipCoordinator?.onOverlayStopped();
  }
}

function buildPlayerInterpretMenuDeps(): InterpretSubtitleMenuDeps {
  return {
    getSessionState: getInterpretSessionState,
    getPreferences: async () => {
      const settings = await getSettings();
      const snapshot = ensureInterpretController().getSnapshot();
      return {
        targetLang: String(settings.liveInterpretTargetLang || "zh"),
        displayMode: snapshot.localTrackLabel ? snapshot.displayMode : String(settings.liveInterpretDisplayMode || "auto"),
        ...(snapshot.localTrackLabel ? { localTrackLabel: snapshot.localTrackLabel } : {}),
        ...(snapshot.asrTrackLabel ? { asrTrackLabel: snapshot.asrTrackLabel } : {}),
        sessionKind: snapshot.sessionKind,
        translationSkipped: snapshot.translationSkipped === true,
        sourceLan: snapshot.sourceLan,
        nativeTracks: snapshot.nativeTracks,
        activeNativePrimaryId: snapshot.activeNativePrimaryId,
        activeNativeSecondaryId: snapshot.activeNativeSecondaryId,
        nativePairAvailable: snapshot.nativePairAvailable,
        ...(snapshot.youtubeOfficialAvailable !== undefined
          ? { youtubeOfficialAvailable: snapshot.youtubeOfficialAvailable }
          : {}),
        ...(snapshot.youtubeOfficialKind !== undefined
          ? { youtubeOfficialKind: snapshot.youtubeOfficialKind }
          : {}),
        foreignRefineAvailable: snapshot.foreignRefineAvailable,
        aiRefineMode: snapshot.aiRefineMode,
        fontScale: normalizeInterpretFontScale(
          state.settings?.liveInterpretFontScale ?? settings.liveInterpretFontScale
        ),
        blurSecondary: Boolean(
          state.settings?.liveInterpretBlurSecondary ?? settings.liveInterpretBlurSecondary
        ),
        textColor: normalizeInterpretTextColor(
          state.settings?.liveInterpretTextColor ?? settings.liveInterpretTextColor
        ),
        strokeStyle: normalizeInterpretStrokeStyle(
          state.settings?.liveInterpretStrokeStyle ?? settings.liveInterpretStrokeStyle
        ),
        bgOpacity: normalizeInterpretBgOpacity(
          state.settings?.liveInterpretBgOpacity ?? settings.liveInterpretBgOpacity
        ),
        positionPreset: normalizeInterpretPositionPreset(
          state.settings?.liveInterpretPositionPreset ?? settings.liveInterpretPositionPreset
        ),
        proportionalScale:
          (state.settings?.liveInterpretProportionalScale ?? settings.liveInterpretProportionalScale) !==
          false,
        fadeTransition: Boolean(
          state.settings?.liveInterpretFadeTransition ?? settings.liveInterpretFadeTransition
        )
      };
    },
    applyChoice: applyInterpretMenuChoice
  };
}

async function ensureClipReadyForMenu(): Promise<void> {
  if (
    isYoutubeActiveSite() &&
    state.clip.subtitleFetchState === "idle" &&
    (state.clip.subtitles || []).length === 0
  ) {
    await ensureSummarizeChain()
      .then((chain) => chain.refreshClip())
      .catch(() => null);
  }
}

async function ensureClipReadyForSubtitleToggle(): Promise<void> {
  if (
    state.clip.subtitleFetchState === "idle" &&
    (state.clip.subtitles || []).length === 0
  ) {
    await ensureSummarizeChain()
      .then((chain) => chain.refreshClip())
      .catch(() => null);
  }
}

function findSubtitleShortcutAnchor(): HTMLElement | null {
  if (typeof document === "undefined") {
    return null;
  }
  if (isYoutubeActiveSite()) {
    return document.getElementById("biliscript-player-interpret-quick-action-wrap");
  }
  return document.querySelector<HTMLElement>('[data-biliscript-subtitle-enhanced="true"]');
}

export async function openPlayerInterpretMenu(anchor: HTMLElement): Promise<void> {
  await ensureClipReadyForMenu();
  if (isInterpretSubtitleMenuOpen() && anchorEl === anchor) {
    return;
  }
  await openInterpretSubtitleMenu(anchor, buildPlayerInterpretMenuDeps());
}

export async function togglePlayerInterpretMenu(anchor: HTMLElement): Promise<void> {
  await ensureClipReadyForMenu();
  await toggleInterpretSubtitleMenu(anchor, buildPlayerInterpretMenuDeps());
}

export async function quickTogglePlayerSubtitle(anchor?: HTMLElement | null): Promise<void> {
  const controller = ensureInterpretController();
  let snapshot = controller.getSnapshot();
  if (snapshot.state === "connecting" || snapshot.state === "connected") {
    await applyInterpretMenuChoice({ kind: "off" });
    void syncInterpretSubtitleMenu();
    return;
  }
  const needsClipFetch =
    state.clip.subtitleFetchState === "idle" && (state.clip.subtitles || []).length === 0;
  if (needsClipFetch) {
    await ensureClipReadyForSubtitleToggle();
    await controller.refreshAvailability();
    snapshot = controller.getSnapshot();
  }
  const lastChoice = lastQuickSubtitleChoice;
  if (snapshot.localTrackLabel) {
    if (!lastChoice || (lastChoice.kind !== "translation" && lastChoice.kind !== "bilingual")) {
      if (anchor) {
        await openPlayerInterpretMenu(anchor);
      } else {
        notifyPlayerOrConsumer("请在播放器字幕菜单中选择本地字幕显示模式");
      }
      return;
    }
    await applyInterpretMenuChoice({
      kind: snapshot.displayMode === "bilingual" ? "bilingual" : "translation",
      targetLang: snapshot.targetLang
    });
    void syncInterpretSubtitleMenu();
    return;
  }
  if (lastChoice) {
    if (lastChoice.kind === "native-single") {
      const stillPresent = snapshot.nativeTracks.some(
        (track) => track.id === lastChoice.trackId
      );
      if (stillPresent) {
        await applyInterpretMenuChoice(lastChoice);
        void syncInterpretSubtitleMenu();
        return;
      }
    } else if (lastChoice.kind === "asr-single") {
      if (state.clip.selectedSubtitleId === "asr" && state.clip.subtitleBody.length) {
        await applyInterpretMenuChoice(lastChoice);
        return;
      }
    } else if (lastChoice.kind === "native-bilingual") {
      if (snapshot.nativePairAvailable) {
        await applyInterpretMenuChoice(lastChoice);
        void syncInterpretSubtitleMenu();
        return;
      }
    } else {
      await applyInterpretMenuChoice(lastChoice);
      void syncInterpretSubtitleMenu();
      return;
    }
  }
  if (!needsClipFetch && snapshot.nativeTracks.length === 0 && (state.clip.subtitles || []).length > 0) {
    await controller.refreshAvailability();
    snapshot = controller.getSnapshot();
  }
  const firstNativeTrack = snapshot.nativeTracks[0];
  if (firstNativeTrack) {
    await applyInterpretMenuChoice({
      kind: "native-single",
      trackId: firstNativeTrack.id
    });
    void syncInterpretSubtitleMenu();
    return;
  }
  if (state.clip.selectedSubtitleId === "asr" && state.clip.subtitleBody.length) {
    await applyInterpretMenuChoice({ kind: "asr-single" });
    void syncInterpretSubtitleMenu();
    return;
  }
  if (anchor) {
    await openPlayerInterpretMenu(anchor);
    return;
  }
  notifyPlayerOrConsumer("当前视频暂无可用字幕");
}

export async function togglePlayerSubtitleFromShortcut(): Promise<{ ok: true; active: boolean }> {
  ensureInterpretSubtitleStyles();
  const activeSite = detectActiveSite();
  if (!getSiteCapabilities(activeSite).supportsPlayerInterpretOverlay) {
    notifyPlayerOrConsumer("当前页面暂不支持视频内字幕");
    return { ok: true, active: false };
  }
  if (isYoutubeActiveSite() && isYoutubeBroadcastRestricted(state.clip.youtubeBroadcastPhase)) {
    notifyPlayerOrConsumer("当前直播暂不支持视频内字幕");
    return { ok: true, active: false };
  }
  if (state.settings?.enableEnhancedPlayerSubtitles === false) {
    notifyPlayerOrConsumer("已关闭「视频内增强字幕」，可在设置中重新开启");
    return { ok: true, active: false };
  }

  const controller = ensureInterpretController();
  const currentState = controller.getSnapshot().state;
  const onShorts = isYoutubeActiveSite() && isYoutubeShortsPage(typeof location !== "undefined" ? location.href : "");
  if (currentState === "connecting" || currentState === "connected") {
    await applyInterpretMenuChoice({ kind: "off" });
    void syncInterpretSubtitleMenu();
    return { ok: true, active: false };
  }

  if (onShorts) {
    await ensureClipReadyForSubtitleToggle();
    await controller.refreshAvailability();
    if (lastQuickSubtitleChoice && lastQuickSubtitleChoice.kind !== "off") {
      await quickTogglePlayerSubtitle(null);
    } else {
      await toggleShortsOverlaySession(true);
    }
    const nextState = controller.getSnapshot().state;
    const active = nextState === "connecting" || nextState === "connected";
    if (!active) {
      notifyPlayerOrConsumer("当前视频暂无可用字幕");
    }
    return { ok: true, active };
  }

  const anchor = findSubtitleShortcutAnchor();
  await quickTogglePlayerSubtitle(anchor);
  const nextState = controller.getSnapshot().state;
  return { ok: true, active: nextState === "connecting" || nextState === "connected" };
}

export async function stopPlayerInterpretSession(): Promise<void> {
  closeInterpretSubtitleMenu();
  overlayCommandToken += 1;
  videoPipCoordinator?.onOverlayStopped();
  if (interpretController) {
    await interpretController.applyMode("off");
  }
  syncNativePlayerSubtitleTakeover(false);
  interpretSubtitleOverlay.unmount();
  videoPipCoordinator?.sync();
}

export function disposePlayerInterpret(): void {
  flushDebouncedSyncSettingsSave();
  overlayCommandToken += 1;
  unsubscribeStorageWatcher?.();
  unsubscribeStorageWatcher = null;
  unsubscribePresenter?.();
  unsubscribePresenter = null;
  unsubscribeShortsSurfaceWatch?.();
  unsubscribeShortsSurfaceWatch = null;
  shortsOverlaySessionEnabled = false;
  if (pageHideBound && typeof window !== "undefined") {
    window.removeEventListener("pagehide", onWindowPageHide);
    pageHideBound = false;
  }
  videoPipCoordinator?.dispose();
  videoPipCoordinator = null;
  syncNativePlayerSubtitleTakeover(false);
  interpretController?.dispose();
  interpretController = null;
  closeInterpretSubtitleMenu();
  interpretSubtitleOverlay.clear();
  interpretSubtitleOverlay.dispose();
}
