import { SCROLLBAR_START } from "../../ui/overlay-scrollbar.js";
import {
  isEditableTarget,
  safeRemoveListener,
  scheduleMigratingFrame,
  type MigratingFrameHandle
} from "../../shared/cross-doc.js";
import { isPanelResizing, prefersReducedMotion } from "../../ui/spring-motion.js";

export const SMOOTH_FOLLOW_TAU_MS = 60;
export const SMOOTH_FOLLOW_SNAP_EPSILON_PX = 0.75;

const MIN_STEP_PX = 1;
const FIRST_FRAME_DT_MS = 1000 / 60;
const MIN_FRAME_DT_MS = 4;
const MAX_FRAME_DT_MS = 50;

export interface SmoothScrollFollowerOptions {
  element: HTMLElement;
  onUserInterrupt?: () => void;
}

export interface SmoothScrollFollower {
  follow: () => void;
  snapInstant: (useScrollHeight?: boolean) => void;
  cancel: () => void;
  isActive: () => boolean;
  destroy: () => void;
}

function computeMaxScrollTop(el: HTMLElement): number {
  return Math.max(0, el.scrollHeight - el.clientHeight);
}

function applyInstantScrollTop(el: HTMLElement, top: number): void {
  if (typeof el.scrollTo === "function") {
    el.scrollTo({ top, behavior: "instant" });
  } else {
    el.scrollTop = top;
  }
}

export interface ScrollbarPointerTarget {
  clientWidth?: number;
  clientHeight: number;
  getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
}

export function isScrollbarPointerEvent(event: Event, el: ScrollbarPointerTarget): boolean {
  if (!Object.is(event.target, el)) {
    return false;
  }
  if (typeof el.clientWidth !== "number" || typeof el.getBoundingClientRect !== "function") {
    return false;
  }
  if (
    !("clientX" in event) ||
    typeof event.clientX !== "number" ||
    !("clientY" in event) ||
    typeof event.clientY !== "number"
  ) {
    return false;
  }
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  const overVerticalScrollbar = rect.width > el.clientWidth && event.clientX >= rect.left + el.clientWidth;
  const overHorizontalScrollbar = rect.height > el.clientHeight && event.clientY >= rect.top + el.clientHeight;
  return overVerticalScrollbar || overHorizontalScrollbar;
}

export function createSmoothScrollFollower(options: SmoothScrollFollowerOptions): SmoothScrollFollower {
  const { element } = options;
  let frameHandle: MigratingFrameHandle | null = null;
  let active = false;
  let lastFrameTime = 0;
  let firstFrame = false;
  let lastWrittenTop = 0;
  let hasWritten = false;
  let listenersAttached = false;
  let destroyed = false;

  function interruptFromUser(): void {
    if (!active && frameHandle === null && !listenersAttached) {
      return;
    }
    cancel();
    options.onUserInterrupt?.();
  }

  function checkAndHandleUserInterrupt(currentTop: number, maxScrollTop: number): boolean {
    if (!hasWritten) {
      return false;
    }
    if (maxScrollTop < lastWrittenTop || maxScrollTop - currentTop <= 1) {
      if (currentTop < lastWrittenTop) {
        lastWrittenTop = currentTop;
      }
      return false;
    }
    if (currentTop < lastWrittenTop - 1) {
      interruptFromUser();
      return true;
    }
    return false;
  }

  function onWheel(event: Event): void {
    if ("deltaY" in event && typeof event.deltaY === "number" && event.deltaY < 0) {
      interruptFromUser();
    }
  }

  function onTouchMove(): void {
    interruptFromUser();
  }

  function onPointerDown(event: Event): void {
    if (isScrollbarPointerEvent(event, element)) {
      interruptFromUser();
    }
  }

  function onKeyDown(event: Event): void {
    if (isEditableTarget(event.target)) {
      return;
    }
    if (
      "key" in event &&
      typeof event.key === "string" &&
      (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home")
    ) {
      interruptFromUser();
    }
  }

  function onScroll(): void {
    if (!hasWritten) {
      return;
    }
    const maxScrollTop = computeMaxScrollTop(element);
    const currentTop = element.scrollTop;
    checkAndHandleUserInterrupt(currentTop, maxScrollTop);
  }

  function attachInterruptListeners(): void {
    if (listenersAttached) {
      return;
    }
    listenersAttached = true;
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("touchmove", onTouchMove, { passive: true });
    element.addEventListener("pointerdown", onPointerDown, { passive: true });
    element.addEventListener(SCROLLBAR_START, interruptFromUser);
    element.addEventListener("keydown", onKeyDown);
    element.addEventListener("scroll", onScroll, { passive: true });
  }

  function detachInterruptListeners(): void {
    if (!listenersAttached) {
      return;
    }
    listenersAttached = false;
    safeRemoveListener(element, "wheel", onWheel);
    safeRemoveListener(element, "touchmove", onTouchMove);
    safeRemoveListener(element, "pointerdown", onPointerDown);
    safeRemoveListener(element, SCROLLBAR_START, interruptFromUser);
    safeRemoveListener(element, "keydown", onKeyDown);
    safeRemoveListener(element, "scroll", onScroll);
  }

  function cancel(): void {
    active = false;
    if (frameHandle !== null) {
      const handle = frameHandle;
      frameHandle = null;
      try {
        handle.cancel();
      } catch {
      }
    }
    lastFrameTime = 0;
    firstFrame = false;
    hasWritten = false;
    detachInterruptListeners();
  }

  function snapInstant(useScrollHeight = false): void {
    cancel();
    if (destroyed) {
      return;
    }
    const target = useScrollHeight ? element.scrollHeight : computeMaxScrollTop(element);
    applyInstantScrollTop(element, target);
  }

  function onAnimationFrame(now: number): void {
    if (destroyed) {
      detachInterruptListeners();
      return;
    }

    const maxScrollTop = computeMaxScrollTop(element);
    const currentTop = element.scrollTop;

    if (checkAndHandleUserInterrupt(currentTop, maxScrollTop)) {
      return;
    }

    if (prefersReducedMotion(element) || isPanelResizing(element)) {
      lastWrittenTop = maxScrollTop;
      hasWritten = true;
      applyInstantScrollTop(element, maxScrollTop);
      cancel();
      return;
    }

    const remaining = maxScrollTop - currentTop;
    if (remaining <= SMOOTH_FOLLOW_SNAP_EPSILON_PX) {
      lastWrittenTop = maxScrollTop;
      hasWritten = true;
      applyInstantScrollTop(element, maxScrollTop);
      cancel();
      return;
    }

    let dtMs: number;
    if (firstFrame) {
      dtMs = FIRST_FRAME_DT_MS;
      firstFrame = false;
    } else {
      const rawDt = now - lastFrameTime;
      dtMs =
        Number.isFinite(rawDt) && rawDt > 0
          ? Math.max(MIN_FRAME_DT_MS, Math.min(MAX_FRAME_DT_MS, rawDt))
          : FIRST_FRAME_DT_MS;
    }
    lastFrameTime = now;

    const alpha = 1 - Math.exp(-dtMs / SMOOTH_FOLLOW_TAU_MS);
    const step = Math.max(remaining * alpha, Math.min(remaining, MIN_STEP_PX));
    const nextTop = currentTop + step;

    if (maxScrollTop - nextTop <= SMOOTH_FOLLOW_SNAP_EPSILON_PX) {
      lastWrittenTop = maxScrollTop;
      hasWritten = true;
      applyInstantScrollTop(element, maxScrollTop);
      cancel();
      return;
    }

    lastWrittenTop = nextTop;
    hasWritten = true;
    applyInstantScrollTop(element, nextTop);
    if (!active || destroyed) {
      return;
    }
    const actualTop = element.scrollTop;
    if (actualTop <= currentTop) {
      lastWrittenTop = maxScrollTop;
      applyInstantScrollTop(element, maxScrollTop);
      cancel();
      return;
    }
    lastWrittenTop = actualTop;
    scheduleNextTick();
  }

  function scheduleNextTick(): void {
    if (destroyed) {
      cancel();
      return;
    }
    let fired = false;
    const handle = scheduleMigratingFrame(
      (now: number) => {
        fired = true;
        frameHandle = null;
        onAnimationFrame(now);
      },
      { targetNode: element }
    );
    if (!fired && !destroyed && listenersAttached) {
      frameHandle = handle;
    }
  }

  function follow(): void {
    if (destroyed) {
      return;
    }
    const maxScrollTop = computeMaxScrollTop(element);
    const currentTop = element.scrollTop;
    const remaining = maxScrollTop - currentTop;

    if (remaining <= SMOOTH_FOLLOW_SNAP_EPSILON_PX) {
      snapInstant(false);
      return;
    }

    if (prefersReducedMotion(element) || isPanelResizing(element)) {
      snapInstant(false);
      return;
    }

    if (active || frameHandle !== null) {
      return;
    }

    active = true;
    attachInterruptListeners();
    lastWrittenTop = currentTop;
    hasWritten = true;
    firstFrame = true;
    lastFrameTime = 0;
    scheduleNextTick();
  }

  function destroy(): void {
    destroyed = true;
    cancel();
  }

  return {
    follow,
    snapInstant,
    cancel,
    isActive: () => active,
    destroy
  };
}
