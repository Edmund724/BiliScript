import { getActiveReaderWindow, onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { isEditableTarget, isHtmlElement, isNode, scheduleMigratingFrame } from "@biliscript/reader/shared/cross-doc";
import { isScrollbarPointerEvent } from "@biliscript/reader/chat/render/smooth-scroll-follow";
import { SCROLLBAR_START } from "@biliscript/reader/ui/overlay-scrollbar";
import { isPanelResizing, prefersReducedMotion, syncScrollTopRecedeState } from "@biliscript/reader/ui/spring-motion";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerAnimations,
  cancelTriggerExit
} from "@biliscript/reader/ui/trigger-motion";
import { syncReaderUndoCapsuleLayout } from "../undo-controller.js";
import { bindTurnNavigation } from "./turn-navigation.js";

export const DEFAULT_FOLLOW_THRESHOLD_PX = 40;
export const DEFAULT_BUTTON_THRESHOLD_PX = 120;

export interface ChatScrollFollowDeps {
  messages: Pick<HTMLElement, "addEventListener" | "removeEventListener" | "scrollTop" | "scrollHeight" | "clientHeight"> &
    Partial<Pick<HTMLElement, "clientWidth" | "getBoundingClientRect">>;
  scrollBottomBtn: Pick<HTMLElement, "hidden"> &
    Partial<Pick<HTMLElement, "addEventListener" | "removeEventListener">>;
  setAutoScroll: (autoScroll: boolean) => void;
  scrollToBottom: (smooth?: boolean) => void;
  isProgrammaticFollowActive?: () => boolean;
  requestFrame?: (cb: () => void) => number;
  cancelFrame?: (handle: number) => void;
  followThresholdPx?: number;
  buttonThresholdPx?: number;
  showTurnNavigation?: boolean;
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
  let stopHostWatch: (() => void) | null = null;
  let disposeNavigation: (() => void) | undefined;
  let scrollBottomHold = false;
  let userInterrupted = false;
  let lastObservedScrollTop = deps.messages.scrollTop;
  let bottomAtScroll: number | undefined;

  function computeDistances(): { nearBottom: boolean; showButton: boolean } {
    const { scrollTop, scrollHeight, clientHeight } = deps.messages;
    const offset = Math.max(0, scrollHeight - (scrollTop + clientHeight));
    return {
      nearBottom: offset <= followThreshold,
      showButton: offset > buttonThreshold
    };
  }

  function cancelScrollBottomMotion(): void {
    if (!isHtmlElement(deps.scrollBottomBtn)) {
      return;
    }
    cancelTriggerExit(deps.scrollBottomBtn);
    cancelTriggerAnimations(deps.scrollBottomBtn);
  }

  function setScrollBottomVisible(visible: boolean, immediate = false): void {
    if (!isHtmlElement(deps.scrollBottomBtn)) {
      deps.scrollBottomBtn.hidden = !visible;
      return;
    }
    const btn = deps.scrollBottomBtn;
    const wasHidden = btn.hidden;
    const wasClosing = btn.getAttribute("data-biliscript-closing") === "1";

    if (visible) {
      if (!wasHidden && !wasClosing) {
        return;
      }
      btn.hidden = false;
      if (
        immediate ||
        !btn.isConnected ||
        prefersReducedMotion(btn) ||
        isPanelResizing(btn) ||
        typeof btn.animate !== "function"
      ) {
        cancelScrollBottomMotion();
      } else {
        animateTriggerEnter({
          target: btn,
          fallbackOrigin: "bottom center",
          fromScale: 0.9,
          offsetPx: 8,
          transientBlur: true
        });
      }
      syncReaderUndoCapsuleLayout();
      return;
    }

    btn.hidden = true;
    if (
      immediate ||
      wasHidden ||
      !btn.isConnected ||
      prefersReducedMotion(btn) ||
      isPanelResizing(btn) ||
      typeof btn.animate !== "function"
    ) {
      cancelScrollBottomMotion();
      if (!wasHidden || wasClosing) {
        syncReaderUndoCapsuleLayout();
      }
      return;
    }

    animateTriggerExit({
      target: btn,
      fallbackOrigin: "bottom center",
      toScale: 0.9,
      offsetPx: 8,
      transientBlur: true,
      onFinish: () => {
        btn.hidden = true;
      }
    });
    syncReaderUndoCapsuleLayout();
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
    const wasAtBottom = bottomAtScroll === currentTop;
    bottomAtScroll = undefined;
    const { nearBottom, showButton } = wasAtBottom ? { nearBottom: true, showButton: false } : computeDistances();
    const programmaticFollow = Boolean(deps.isProgrammaticFollowActive?.());
    if (!nearBottom && (scrollBottomHold || programmaticFollow)) {
      lastObservedScrollTop = currentTop;
      deps.setAutoScroll(true);
      setScrollBottomVisible(false);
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
    syncScrollTopRecedeState(deps.messages);
    const { scrollTop, clientHeight, scrollHeight } = deps.messages;
    bottomAtScroll = clientHeight > 0 && Math.abs(scrollTop + clientHeight - scrollHeight) <= 1 ? scrollTop : undefined;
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
    syncScrollTopRecedeState(deps.messages);
    cancelPendingFrame();
    releaseScrollBottomHold();
    setScrollBottomVisible(false, true);
  }

  function bindNavigation(): void {
    disposeNavigation?.();
    disposeNavigation = undefined;
    if (deps.showTurnNavigation !== false && isHtmlElement(deps.messages)) {
      disposeNavigation = bindTurnNavigation(deps.messages, followThreshold);
    }
  }

  function bind(): void {
    syncScrollTopRecedeState(deps.messages);
    deps.messages.addEventListener("scroll", notifyScrolled);
    deps.messages.addEventListener("wheel", onWheel, { passive: true });
    deps.messages.addEventListener("touchmove", onTouchMove, { passive: true });
    deps.messages.addEventListener("pointerdown", onPointerDown, { passive: true });
    deps.messages.addEventListener(SCROLLBAR_START, interruptAutoScroll);
    deps.messages.addEventListener("keydown", onKeydown);
    if ("addEventListener" in deps.scrollBottomBtn && typeof deps.scrollBottomBtn.addEventListener === "function") {
      deps.scrollBottomBtn.addEventListener("click", scrollBottomClicked);
    }
    stopHostWatch?.();
    bindNavigation();
    stopHostWatch = onActiveHostChange(() => {
      bindNavigation();
      cancelScrollBottomMotion();
    });
  }

  function destroy(): void {
    disposeNavigation?.();
    disposeNavigation = undefined;
    stopHostWatch?.();
    stopHostWatch = null;
    reset();
    deps.messages.removeEventListener("scroll", notifyScrolled);
    deps.messages.removeEventListener("wheel", onWheel);
    deps.messages.removeEventListener("touchmove", onTouchMove);
    deps.messages.removeEventListener("pointerdown", onPointerDown);
    deps.messages.removeEventListener(SCROLLBAR_START, interruptAutoScroll);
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
