import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { state } from "@biliscript/reader/state/page-state";
import { CUSTOM_PANEL_WIDTH_MIN } from "@biliscript/core/settings/validators";
import { isReaderDetached } from "@biliscript/reader/shared/active-host";
import { isElementNode, prefersActiveReducedMotion } from "@biliscript/reader/shared/cross-doc";
import { logWarn } from "@biliscript/core/shared/logging";
import { sendRuntimeMessage } from "../../shared/messaging.js";
import type { DisposableContext } from "../../shared/disposable-context.js";
import { ids } from "@biliscript/reader/shared/dom-ids";

const RESIZING_VIEW_ATTR = "data-biliscript-script-resizing";
const SNAPPED_VIEW_ATTR = "data-biliscript-script-snapped";
const RESIZING_ROOT_ATTR = "data-biliscript-panel-resizing";
const DRAG_COLLAPSING_ATTR = "data-biliscript-script-drag-collapsing";
const DRAG_REOPENING_ATTR = "data-biliscript-script-drag-reopening";
const DRAG_CLOSE_ARMED_ATTR = "data-biliscript-script-drag-close-armed";
const DOCK_ATTR = "data-biliscript-script-dock";
const DETACHED_ATTR = "data-biliscript-detached";
const READY_ATTR = "data-biliscript-reader-ready";
const SCRIPT_WIDTH_VAR = "--biliscript-script-width";
const DRAG_SHIFT_VAR = "--biliscript-script-drag-shift";
const DRAG_CONTENT_OPACITY_VAR = "--biliscript-script-drag-content-opacity";

export const PANEL_RESIZE_SNAP_THRESHOLD_PX = 12;
export const PANEL_DRAG_CLOSE_THRESHOLD_PX = 160;
export const PANEL_DRAG_REOPEN_THRESHOLD_PX = 220;
export const PANEL_DRAG_CLOSE_DURATION_MS = 220;

const PANEL_DRAG_DAMPED_MAX_SHIFT_PX = 28;
const PANEL_DRAG_DAMPED_MIN_OPACITY = 0.72;
const PANEL_DRAG_ARMED_RATIO = 0.65;

export interface PanelResizePreviewState {
  width: number;
  shiftPx: number;
  collapsed: boolean;
}

export type PanelResizeSessionEndKind = "commit" | "close" | "cancel";

export interface PanelResizeBindingDeps {
  getMinWidth?: () => number;
  getMaxWidth: () => number;
  getSnapWidth?: () => number | null;
  applyLayout: () => void;
  onPreview?: (preview: PanelResizePreviewState) => void;
  onSessionEnd?: (kind: PanelResizeSessionEndKind, moved: boolean) => void;
  onDragClose?: () => void;
}

interface ResizeTarget {
  snapped: boolean;
  width: number;
  collapsed: boolean;
  reopenTriggered: boolean;
  dampedShiftPx: number;
  dampedContentOpacity: number;
  closeArmed: boolean;
}

interface ActiveResizeSession {
  pointerId: number;
  handle: HTMLElement;
  readingView: HTMLElement;
  startX: number;
  startWidth: number;
  minWidth: number;
  snapWidth: number | null;
  prevEnabled: boolean;
  prevWidth: number;
  currentWidth: number;
  snappedToDefault: boolean;
  collapsedPreview: boolean;
  collapsedAt: number;
  reopeningTimer: number;
  dampedShiftPx: number;
  dampedContentOpacity: number;
  closeArmed: boolean;
  pendingTarget: ResizeTarget | null;
  rafId: number;
  moved: boolean;
}

function resolveStartWidth(readingView: HTMLElement): number {
  const cssWidth = Number.parseFloat(readingView.style.getPropertyValue(SCRIPT_WIDTH_VAR));
  if (Number.isFinite(cssWidth) && cssWidth > 0) {
    return Math.round(cssWidth);
  }
  const rectWidth = readingView.getBoundingClientRect().width;
  if (Number.isFinite(rectWidth) && rectWidth > 0) {
    return Math.round(rectWidth);
  }
  if (state.settings?.customPanelWidthEnabled === true && Number.isFinite(state.settings.customPanelWidth)) {
    return Math.round(state.settings.customPanelWidth);
  }
  return DEFAULT_SETTINGS.customPanelWidth;
}

function canStartResize(readingView: HTMLElement): boolean {
  if (isReaderDetached() || readingView.hidden) {
    return false;
  }
  if (readingView.classList.contains("closing")) {
    return false;
  }
  if (readingView.getAttribute(DRAG_COLLAPSING_ATTR) === "1") {
    return false;
  }
  if (readingView.getAttribute(DOCK_ATTR) === "below") {
    return false;
  }
  if (readingView.getAttribute(DETACHED_ATTR) === "1") {
    return false;
  }
  if (readingView.getAttribute(READY_ATTR) === "0") {
    return false;
  }
  return true;
}

function clearDampedStyles(readingView?: HTMLElement | null): void {
  readingView?.style.removeProperty(DRAG_SHIFT_VAR);
  readingView?.style.removeProperty(DRAG_CONTENT_OPACITY_VAR);
  readingView?.removeAttribute(DRAG_CLOSE_ARMED_ATTR);
}

function clearResizingAttrs(
  readingView?: HTMLElement | null,
  options: { preserveCollapsing?: boolean; preserveReopening?: boolean } = {}
): void {
  readingView?.removeAttribute(RESIZING_VIEW_ATTR);
  readingView?.removeAttribute(SNAPPED_VIEW_ATTR);
  clearDampedStyles(readingView);
  if (!options.preserveCollapsing) {
    readingView?.removeAttribute(DRAG_COLLAPSING_ATTR);
  }
  if (!options.preserveReopening) {
    readingView?.removeAttribute(DRAG_REOPENING_ATTR);
  }
  document.documentElement?.removeAttribute(RESIZING_ROOT_ATTR);
}

export function clearPanelResizeVisualState(readingView?: HTMLElement | null): void {
  clearResizingAttrs(readingView);
}

export function bindPanelResizeHandle(
  scope: DisposableContext,
  deps: PanelResizeBindingDeps
): void {
  let session: ActiveResizeSession | null = null;
  let pendingCloseTimer = 0;
  let pendingCloseRestore: (() => void) | null = null;
  let postDragReopenTimer = 0;

  const clearPostDragReopenTimer = (readingView?: HTMLElement | null): void => {
    if (postDragReopenTimer) {
      scope.clearTimeout(postDragReopenTimer);
      postDragReopenTimer = 0;
    }
    readingView?.removeAttribute(DRAG_REOPENING_ATTR);
  };

  const clearSessionReopenTimer = (active: ActiveResizeSession): void => {
    if (active.reopeningTimer) {
      scope.clearTimeout(active.reopeningTimer);
      active.reopeningTimer = 0;
    }
  };

  const resolveMinWidth = (): number => {
    const raw = deps.getMinWidth?.();
    if (typeof raw === "number" && Number.isFinite(raw)) {
      return Math.max(PANEL_DRAG_CLOSE_THRESHOLD_PX + 1, Math.round(raw));
    }
    return CUSTOM_PANEL_WIDTH_MIN;
  };

  const clampWidth = (raw: number, minWidth: number): number => {
    const maxWidth = Math.max(minWidth, deps.getMaxWidth());
    return Math.max(minWidth, Math.min(maxWidth, Math.round(raw)));
  };

  const applyWidthSettings = (active: ActiveResizeSession, target: ResizeTarget): void => {
    if (target.snapped) {
      active.readingView.setAttribute(SNAPPED_VIEW_ATTR, "1");
      state.patchSettings({
        customPanelWidthEnabled: false
      });
    } else {
      active.readingView.removeAttribute(SNAPPED_VIEW_ATTR);
      state.patchSettings({
        customPanelWidthEnabled: true,
        customPanelWidth: target.width
      });
    }
    deps.applyLayout();
  };

  const applyTargetPreview = (active: ActiveResizeSession, target: ResizeTarget): void => {
    const view = active.readingView;
    const widthChanged =
      target.snapped !== active.snappedToDefault ||
      target.width !== active.currentWidth ||
      !active.moved;

    if (target.collapsed) {
      clearSessionReopenTimer(active);
      view.removeAttribute(DRAG_REOPENING_ATTR);
      clearDampedStyles(view);
      if (!active.collapsedPreview) {
        active.collapsedPreview = true;
        active.collapsedAt = Date.now();
      }
      view.setAttribute(DRAG_COLLAPSING_ATTR, "1");
      view.setAttribute(DRAG_CLOSE_ARMED_ATTR, "1");
      if (widthChanged) {
        active.snappedToDefault = target.snapped;
        active.currentWidth = target.width;
      }
      active.dampedShiftPx = 0;
      active.dampedContentOpacity = 1;
      active.closeArmed = true;
      active.moved = true;
      deps.onPreview?.({
        width: active.currentWidth,
        shiftPx: 0,
        collapsed: true
      });
      if (widthChanged) {
        applyWidthSettings(active, target);
      }
      return;
    }

    if (target.reopenTriggered || active.collapsedPreview) {
      active.collapsedPreview = false;
      active.collapsedAt = 0;
      view.removeAttribute(DRAG_COLLAPSING_ATTR);
      clearDampedStyles(view);
      clearSessionReopenTimer(active);
      if (!prefersActiveReducedMotion(view)) {
        view.setAttribute(DRAG_REOPENING_ATTR, "1");
        active.reopeningTimer = scope.setTimeout(() => {
          active.reopeningTimer = 0;
          if (session === active) {
            view.removeAttribute(DRAG_REOPENING_ATTR);
          }
        }, PANEL_DRAG_CLOSE_DURATION_MS);
      }
    }

    const preserveReopen = active.reopeningTimer !== 0;
    const shiftPx = preserveReopen ? 0 : target.dampedShiftPx;
    const opacity = preserveReopen ? 1 : target.dampedContentOpacity;
    const armed = preserveReopen ? false : target.closeArmed;

    if (shiftPx > 0) {
      view.style.setProperty(DRAG_SHIFT_VAR, `${shiftPx}px`);
    } else {
      view.style.removeProperty(DRAG_SHIFT_VAR);
    }
    if (opacity < 1) {
      view.style.setProperty(DRAG_CONTENT_OPACITY_VAR, String(opacity));
    } else {
      view.style.removeProperty(DRAG_CONTENT_OPACITY_VAR);
    }
    if (armed) {
      view.setAttribute(DRAG_CLOSE_ARMED_ATTR, "1");
    } else {
      view.removeAttribute(DRAG_CLOSE_ARMED_ATTR);
    }

    if (widthChanged) {
      active.snappedToDefault = target.snapped;
      active.currentWidth = target.width;
    }
    active.dampedShiftPx = shiftPx;
    active.dampedContentOpacity = opacity;
    active.closeArmed = armed;
    active.moved = true;
    deps.onPreview?.({
      width: active.currentWidth,
      shiftPx,
      collapsed: false
    });
    if (widthChanged) {
      applyWidthSettings(active, target);
    }
  };

  const flushPendingPreview = (active: ActiveResizeSession): void => {
    if (active.rafId) {
      scope.cancelAnimationFrame(active.rafId);
      active.rafId = 0;
    }
    if (!active.pendingTarget) {
      return;
    }
    const next = active.pendingTarget;
    active.pendingTarget = null;
    if (
      next.snapped !== active.snappedToDefault ||
      next.width !== active.currentWidth ||
      next.collapsed !== active.collapsedPreview ||
      next.reopenTriggered ||
      next.dampedShiftPx !== active.dampedShiftPx ||
      next.dampedContentOpacity !== active.dampedContentOpacity ||
      next.closeArmed !== active.closeArmed ||
      !active.moved
    ) {
      applyTargetPreview(active, next);
    }
  };

  const releaseCapture = (active: ActiveResizeSession): void => {
    if (typeof active.handle.releasePointerCapture === "function") {
      try {
        if (
          typeof active.handle.hasPointerCapture !== "function" ||
          active.handle.hasPointerCapture(active.pointerId)
        ) {
          active.handle.releasePointerCapture(active.pointerId);
        }
      } catch {
      }
    }
  };

  const completePendingDragClose = (): void => {
    if (pendingCloseTimer) {
      scope.clearTimeout(pendingCloseTimer);
      pendingCloseTimer = 0;
    }
    const restore = pendingCloseRestore;
    pendingCloseRestore = null;
    restore?.();
    deps.onDragClose?.();
  };

  const finishSession = (commit: boolean): void => {
    const active = session;
    if (!active) {
      return;
    }
    session = null;
    if (commit) {
      flushPendingPreview(active);
    } else if (active.rafId) {
      scope.cancelAnimationFrame(active.rafId);
      active.rafId = 0;
    }
    const hadSessionReopen = active.reopeningTimer !== 0;
    const hadDampedShift = active.dampedShiftPx > 0 || active.dampedContentOpacity < 1;
    clearSessionReopenTimer(active);
    releaseCapture(active);

    if (commit && active.collapsedPreview) {
      clearResizingAttrs(active.readingView, { preserveCollapsing: true });
      const prevEnabled = active.prevEnabled;
      const prevWidth = active.prevWidth;
      let restored = false;
      const restorePrevSettings = (): void => {
        if (restored) {
          return;
        }
        restored = true;
        state.patchSettings({
          customPanelWidthEnabled: prevEnabled,
          customPanelWidth: prevWidth
        });
      };
      pendingCloseRestore = restorePrevSettings;
      deps.onSessionEnd?.("close", active.moved);
      const elapsedMs = active.collapsedAt > 0 ? Date.now() - active.collapsedAt : PANEL_DRAG_CLOSE_DURATION_MS;
      const remainingMs = prefersActiveReducedMotion(active.readingView)
        ? 0
        : Math.max(0, PANEL_DRAG_CLOSE_DURATION_MS - elapsedMs);
      if (remainingMs <= 0) {
        completePendingDragClose();
      } else {
        pendingCloseTimer = scope.setTimeout(completePendingDragClose, remainingMs);
      }
      return;
    }

    const shouldSmoothRebound =
      commit && (hadSessionReopen || hadDampedShift) && !prefersActiveReducedMotion(active.readingView);
    if (shouldSmoothRebound) {
      active.readingView.setAttribute(DRAG_REOPENING_ATTR, "1");
      clearResizingAttrs(active.readingView, { preserveReopening: true });
      clearPostDragReopenTimer();
      postDragReopenTimer = scope.setTimeout(() => {
        postDragReopenTimer = 0;
        active.readingView.removeAttribute(DRAG_REOPENING_ATTR);
      }, PANEL_DRAG_CLOSE_DURATION_MS);
    } else {
      clearResizingAttrs(active.readingView);
    }

    if (!active.moved) {
      deps.onSessionEnd?.(commit ? "commit" : "cancel", false);
      return;
    }

    if (commit) {
      const settings = active.snappedToDefault
        ? {
            customPanelWidthEnabled: false,
            customPanelWidth: DEFAULT_SETTINGS.customPanelWidth
          }
        : {
            customPanelWidth: active.currentWidth,
            customPanelWidthEnabled: true
          };
      void sendRuntimeMessage({
        type: "save-settings",
        settings
      }).catch((error) => {
        logWarn("[BILISCRIPT] failed to save resized panel width", error);
      });
      deps.onSessionEnd?.("commit", true);
      return;
    }

    state.patchSettings({
      customPanelWidthEnabled: active.prevEnabled,
      customPanelWidth: active.prevWidth
    });
    deps.onSessionEnd?.("cancel", true);
    deps.applyLayout();
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || session) {
      return;
    }
    const handle = isElementNode(event.target)
      ? event.target.closest<HTMLElement>(`#${ids.readingResizeHandle}`)
      : null;
    if (!handle) {
      return;
    }
    const readingView = document.getElementById(ids.readingView);
    if (!readingView || !canStartResize(readingView)) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    clearPostDragReopenTimer(readingView);

    const startWidth = resolveStartWidth(readingView);
    const minWidth = resolveMinWidth();
    const snapWidth = deps.getSnapWidth?.() ?? null;
    const prevEnabled = state.settings?.customPanelWidthEnabled === true;
    const prevWidth = Number.isFinite(state.settings?.customPanelWidth)
      ? Math.round(state.settings.customPanelWidth)
      : DEFAULT_SETTINGS.customPanelWidth;

    session = {
      pointerId: event.pointerId,
      handle,
      readingView,
      startX: event.clientX,
      startWidth,
      minWidth,
      snapWidth,
      prevEnabled,
      prevWidth,
      currentWidth: startWidth,
      snappedToDefault: !prevEnabled && snapWidth !== null && startWidth === snapWidth,
      collapsedPreview: false,
      collapsedAt: 0,
      reopeningTimer: 0,
      dampedShiftPx: 0,
      dampedContentOpacity: 1,
      closeArmed: false,
      pendingTarget: null,
      rafId: 0,
      moved: false
    };

    if (typeof handle.setPointerCapture === "function") {
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
      }
    }

    readingView.setAttribute(RESIZING_VIEW_ATTR, "1");
    document.documentElement?.setAttribute(RESIZING_ROOT_ATTR, "1");
  };

  const computeTarget = (active: ActiveResizeSession, rawWidth: number): ResizeTarget => {
    const isCollapsed = active.pendingTarget ? active.pendingTarget.collapsed : active.collapsedPreview;
    const minWidth = active.minWidth;

    const snapWidth = active.snapWidth;
    if (isCollapsed) {
      if (rawWidth >= PANEL_DRAG_REOPEN_THRESHOLD_PX) {
        const snapped =
          rawWidth >= minWidth &&
          snapWidth !== null &&
          Math.abs(rawWidth - snapWidth) <= PANEL_RESIZE_SNAP_THRESHOLD_PX;
        return {
          snapped,
          width: snapped && snapWidth !== null ? snapWidth : clampWidth(rawWidth, minWidth),
          collapsed: false,
          reopenTriggered: true,
          dampedShiftPx: 0,
          dampedContentOpacity: 1,
          closeArmed: false
        };
      }
      return {
        snapped: false,
        width: minWidth,
        collapsed: true,
        reopenTriggered: false,
        dampedShiftPx: 0,
        dampedContentOpacity: 1,
        closeArmed: true
      };
    }

    if (rawWidth <= PANEL_DRAG_CLOSE_THRESHOLD_PX) {
      return {
        snapped: false,
        width: minWidth,
        collapsed: true,
        reopenTriggered: false,
        dampedShiftPx: 0,
        dampedContentOpacity: 1,
        closeArmed: true
      };
    }

    if (rawWidth < minWidth) {
      const span = Math.max(1, minWidth - PANEL_DRAG_CLOSE_THRESHOLD_PX);
      const ratio = Math.min(1, Math.max(0, (minWidth - rawWidth) / span));
      const dampedShiftPx = Math.round(Math.pow(ratio, 1.15) * PANEL_DRAG_DAMPED_MAX_SHIFT_PX);
      const dampedContentOpacity = Number((1 - ratio * (1 - PANEL_DRAG_DAMPED_MIN_OPACITY)).toFixed(3));
      return {
        snapped: false,
        width: minWidth,
        collapsed: false,
        reopenTriggered: false,
        dampedShiftPx,
        dampedContentOpacity,
        closeArmed: ratio > PANEL_DRAG_ARMED_RATIO
      };
    }

    const snapped =
      snapWidth !== null &&
      Math.abs(rawWidth - snapWidth) <= PANEL_RESIZE_SNAP_THRESHOLD_PX;
    return {
      snapped,
      width: snapped && snapWidth !== null ? snapWidth : clampWidth(rawWidth, minWidth),
      collapsed: false,
      reopenTriggered: false,
      dampedShiftPx: 0,
      dampedContentOpacity: 1,
      closeArmed: false
    };
  };

  const onPointerMove = (event: PointerEvent): void => {
    const active = session;
    if (!active || event.pointerId !== active.pointerId) {
      return;
    }
    const delta = active.startX - event.clientX;
    if (!active.moved && Math.abs(delta) < 1) {
      return;
    }
    const rawWidth = active.startWidth + delta;
    const next = computeTarget(active, rawWidth);

    if (
      !active.moved &&
      !next.collapsed &&
      !next.reopenTriggered &&
      next.dampedShiftPx === 0 &&
      next.snapped === active.snappedToDefault &&
      next.width === active.currentWidth
    ) {
      return;
    }
    active.pendingTarget = next;
    if (!active.rafId) {
      let ranSynchronously = false;
      const rafId = scope.requestAnimationFrame(() => {
        ranSynchronously = true;
        if (session === active) {
          active.rafId = 0;
          flushPendingPreview(active);
        }
      });
      active.rafId = ranSynchronously ? 0 : rafId;
    }
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (!session || event.pointerId !== session.pointerId) {
      return;
    }
    finishSession(true);
  };

  const onPointerCancel = (event: PointerEvent): void => {
    if (!session || event.pointerId !== session.pointerId) {
      return;
    }
    finishSession(false);
  };

  const onWindowBlur = (): void => {
    if (session) {
      finishSession(false);
    }
  };

  scope.addListener(document, "pointerdown", onPointerDown as EventListener);
  scope.addListener(window, "pointermove", onPointerMove as EventListener);
  scope.addListener(window, "pointerup", onPointerUp as EventListener);
  scope.addListener(window, "pointercancel", onPointerCancel as EventListener);
  scope.addListener(window, "blur", onWindowBlur);
  scope.track(() => {
    if (pendingCloseTimer) {
      scope.clearTimeout(pendingCloseTimer);
      pendingCloseTimer = 0;
    }
    if (pendingCloseRestore) {
      const restore = pendingCloseRestore;
      pendingCloseRestore = null;
      restore();
    }
    if (postDragReopenTimer) {
      scope.clearTimeout(postDragReopenTimer);
      postDragReopenTimer = 0;
    }
    if (session) {
      const active = session;
      session = null;
      if (active.rafId) {
        scope.cancelAnimationFrame(active.rafId);
        active.rafId = 0;
      }
      clearSessionReopenTimer(active);
      releaseCapture(active);
      clearResizingAttrs(active.readingView);
    } else {
      clearResizingAttrs(document.getElementById(ids.readingView));
    }
  });
}
