import { getActiveReaderWindow } from "../shared/active-host.js";
import { isEditableTarget, isNode, scheduleMigratingFrame } from "../shared/cross-doc.js";
import { isScrollbarPointerEvent } from "../chat/render/smooth-scroll-follow.js";

export const DEFAULT_FOLLOW_THRESHOLD_PX = 40;
export const DEFAULT_BUTTON_THRESHOLD_PX = 120;

export interface ChatScrollFollowDeps {
  messages: Pick<HTMLElement, "addEventListener" | "removeEventListener" | "scrollTop" | "scrollHeight" | "clientHeight"> &
    Partial<Pick<HTMLElement, "clientWidth" | "getBoundingClientRect">>;
  scrollBottomBtn: Pick<HTMLElement, "hidden"> &
    Partial<Pick<HTMLElement, "addEventListener" | "removeEventListener">>;
  setAutoScroll: (autoScroll: boolean) => void;
  scrollToBottom: (smooth?: boolean) => void;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (handle: number) => void;
  followThresholdPx?: number;
  buttonThresholdPx?: number;
}

export interface ChatScrollFollowController {
  notifyScrolled: () => void;
  scrollBottomClicked: () => void;
  reset: () => void;
  bind: () => void;
  destroy: () => void;
  isHolding: () => boolean;
}

export function createScrollFollowController(deps: ChatScrollFollowDeps): ChatScrollFollowController {
  const followThreshold = deps.followThresholdPx ?? DEFAULT_FOLLOW_THRESHOLD_PX;
  const buttonThreshold = deps.buttonThresholdPx ?? DEFAULT_BUTTON_THRESHOLD_PX;

  const scheduleCustomFrame: ((cb: () => void) => () => void) | null = deps.requestFrame
    ? (cb) => {
        const handle = deps.requestFrame!(cb);
        return () => {
          const activeWin = getActiveReaderWindow();
          if (deps.cancelFrame) {
            deps.cancelFrame(handle);
          } else if (typeof activeWin?.cancelAnimationFrame === "function") {
            try {
              activeWin.cancelAnimationFrame(handle);
            } catch {
            }
          } else if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
            window.cancelAnimationFrame(handle);
          } else if (typeof window !== "undefined") {
            window.clearTimeout(handle);
          } else {
            clearTimeout(handle);
          }
        };
      }
    : null;

  let cancelScheduledFrame: (() => void) | null = null;
  let scrollBottomHold = false;
  let userInterrupted = false;
  let lastObservedScrollTop = deps.messages.scrollTop;

  function computeDistances(): { nearBottom: boolean; showButton: boolean } {
    const { scrollTop, scrollHeight, clientHeight } = deps.messages;
    const offset = Math.max(0, scrollHeight - (scrollTop + clientHeight));
    return {
      nearBottom: offset <= followThreshold,
      showButton: offset > buttonThreshold
    };
  }

  function setScrollBottomVisible(visible: boolean): void {
    deps.scrollBottomBtn.hidden = !visible;
  }

  function releaseScrollBottomHold(): void {
    if (!scrollBottomHold) {
      return;
    }
    scrollBottomHold = false;
    deps.messages.removeEventListener("wheel", releaseScrollBottomHold);
    deps.messages.removeEventListener("touchstart", releaseScrollBottomHold);
    deps.messages.removeEventListener("keydown", releaseScrollBottomHold);
  }

  function holdScrollBottom(): void {
    if (scrollBottomHold) {
      return;
    }
    scrollBottomHold = true;
    deps.messages.addEventListener("wheel", releaseScrollBottomHold, { passive: true });
    deps.messages.addEventListener("touchstart", releaseScrollBottomHold, { passive: true });
    deps.messages.addEventListener("keydown", releaseScrollBottomHold);
  }

  function cancelPendingFrame(): void {
    if (cancelScheduledFrame !== null) {
      const cancel = cancelScheduledFrame;
      cancelScheduledFrame = null;
      try {
        cancel();
      } catch {
      }
    }
  }

  function flushScrollAutoScrollSync(): void {
    cancelScheduledFrame = null;
    const currentTop = deps.messages.scrollTop;
    const { nearBottom, showButton } = computeDistances();
    if (!nearBottom && scrollBottomHold) {
      lastObservedScrollTop = currentTop;
      deps.setAutoScroll(true);
      return;
    }
    releaseScrollBottomHold();
    if (userInterrupted) {
      if (!nearBottom || currentTop > lastObservedScrollTop) {
        userInterrupted = false;
      } else {
        lastObservedScrollTop = currentTop;
        deps.setAutoScroll(false);
        setScrollBottomVisible(showButton);
        return;
      }
    }
    lastObservedScrollTop = currentTop;
    deps.setAutoScroll(nearBottom);
    setScrollBottomVisible(showButton);
  }

  function schedulePendingFrame(): void {
    let fired = false;
    const onFrame = () => {
      fired = true;
      flushScrollAutoScrollSync();
    };
    const cancel = scheduleCustomFrame
      ? scheduleCustomFrame(onFrame)
      : (() => {
          const handle = scheduleMigratingFrame(onFrame, {
            targetNode: isNode(deps.messages) ? deps.messages : null
          });
          return () => handle.cancel();
        })();
    if (!fired) {
      cancelScheduledFrame = cancel;
    }
  }

  function notifyScrolled(): void {
    if (cancelScheduledFrame !== null) {
      return;
    }
    schedulePendingFrame();
  }

  function interruptAutoScroll(): void {
    userInterrupted = true;
    lastObservedScrollTop = deps.messages.scrollTop;
    cancelPendingFrame();
    releaseScrollBottomHold();
    deps.setAutoScroll(false);
    setScrollBottomVisible(computeDistances().showButton);
  }

  function onWheel(e: Event): void {
    const wheelEvent = e as WheelEvent;
    if (wheelEvent.deltaY < 0) {
      interruptAutoScroll();
    }
  }

  function onTouchMove(): void {
    interruptAutoScroll();
  }

  function onKeydown(e: KeyboardEvent): void {
    const target = e.target;
    if (isEditableTarget(target)) {
      return;
    }
    if (e.key === "ArrowUp" || e.key === "PageUp" || e.key === "Home") {
      interruptAutoScroll();
    }
  }

  function onPointerDown(e: Event): void {
    if (isScrollbarPointerEvent(e, deps.messages)) {
      interruptAutoScroll();
    }
  }

  function scrollBottomClicked(): void {
    userInterrupted = false;
    lastObservedScrollTop = deps.messages.scrollTop;
    holdScrollBottom();
    deps.setAutoScroll(true);
    setScrollBottomVisible(false);
    deps.scrollToBottom(true);
  }

  function reset(): void {
    userInterrupted = false;
    lastObservedScrollTop = deps.messages.scrollTop;
    cancelPendingFrame();
    releaseScrollBottomHold();
    setScrollBottomVisible(false);
  }

  function bind(): void {
    deps.messages.addEventListener("scroll", notifyScrolled);
    deps.messages.addEventListener("wheel", onWheel, { passive: true });
    deps.messages.addEventListener("touchmove", onTouchMove, { passive: true });
    deps.messages.addEventListener("pointerdown", onPointerDown, { passive: true });
    deps.messages.addEventListener("keydown", onKeydown);
    if ("addEventListener" in deps.scrollBottomBtn && typeof deps.scrollBottomBtn.addEventListener === "function") {
      deps.scrollBottomBtn.addEventListener("click", scrollBottomClicked);
    }
  }

  function destroy(): void {
    reset();
    deps.messages.removeEventListener("scroll", notifyScrolled);
    deps.messages.removeEventListener("wheel", onWheel);
    deps.messages.removeEventListener("touchmove", onTouchMove);
    deps.messages.removeEventListener("pointerdown", onPointerDown);
    deps.messages.removeEventListener("keydown", onKeydown);
    if ("removeEventListener" in deps.scrollBottomBtn && typeof deps.scrollBottomBtn.removeEventListener === "function") {
      deps.scrollBottomBtn.removeEventListener("click", scrollBottomClicked);
    }
  }

  return {
    notifyScrolled,
    scrollBottomClicked,
    reset,
    bind,
    destroy,
    isHolding: () => scrollBottomHold
  };
}
