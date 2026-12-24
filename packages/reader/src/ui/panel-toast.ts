import {
  activeById,
  getActiveReaderDocument,
  getActiveReaderWindow,
  onActiveHostChange,
  registerDetachedDocumentCleanup
} from "../shared/active-host.js";
import { ids } from "../shared/dom-ids.js";
import { state } from "../state/page-state.js";

const PANEL_TOAST_ID = "biliscript-panel-toast";
const PANEL_TOAST_EXIT_MS = 220;
const ENTER_SPRING =
  "linear(0, 0.0688, 0.2105, 0.3661, 0.5088, 0.6289, 0.7248, 0.7989, 0.8547, 0.896, 0.9261, 0.9479, 0.9634, 0.9745, 0.9822, 0.9877, 0.9915, 0.9942, 0.996, 0.9973, 0.9981, 0.9987, 0.9991, 0.9994, 1)";
const ENTER_TRANSITION =
  "transform 320ms " +
  ENTER_SPRING +
  ", opacity 180ms cubic-bezier(0, 0, 0.2, 1), filter 180ms cubic-bezier(0, 0, 0.2, 1)";
const EXIT_TRANSITION =
  "transform 220ms cubic-bezier(0.32, 0, 0.67, 0), opacity 180ms cubic-bezier(0.4, 0, 1, 1), filter 180ms cubic-bezier(0.4, 0, 1, 1)";

interface PanelToastSlot {
  el: HTMLElement;
  doc: Document;
  timer: ReturnType<typeof setTimeout> | null;
  exitTimer: ReturnType<typeof setTimeout> | null;
  state: "open" | "exiting";
  pulseAnim: Animation | null;
}

let activeSlot: PanelToastSlot | null = null;
let cleanupWired = false;

function cancelSlotTimers(slot: PanelToastSlot): void {
  if (slot.timer !== null) {
    clearTimeout(slot.timer);
    slot.timer = null;
  }
  if (slot.exitTimer !== null) {
    clearTimeout(slot.exitTimer);
    slot.exitTimer = null;
  }
  if (slot.pulseAnim) {
    try {
      slot.pulseAnim.cancel();
    } catch {
    }
    slot.pulseAnim = null;
  }
}

function clearSlot(slot: PanelToastSlot, removeNode = false): void {
  cancelSlotTimers(slot);
  if (removeNode) {
    try {
      slot.el.remove();
    } catch {
    }
  }
  if (activeSlot === slot) {
    activeSlot = null;
  }
}

function ensureCleanupWired(): void {
  if (cleanupWired) return;
  cleanupWired = true;
  registerDetachedDocumentCleanup((targetDoc) => {
    if (activeSlot && activeSlot.doc === targetDoc) {
      clearSlot(activeSlot, true);
    }
  });
  onActiveHostChange((ctx) => {
    if (activeSlot && activeSlot.doc !== ctx.doc) {
      clearSlot(activeSlot, true);
    }
  });
}

function queryMediaMatch(win: Window | null, query: string): boolean {
  try {
    return typeof win?.matchMedia === "function" && Boolean(win.matchMedia(query)?.matches);
  } catch {
    return false;
  }
}

function isReduceTransparencyActive(win: Window | null): boolean {
  if (state.settings?.reduceTransparency === true) {
    return true;
  }
  if (activeById(ids.readingView)?.getAttribute("data-biliscript-reduce-transparency") === "1") {
    return true;
  }
  return queryMediaMatch(win, "(prefers-reduced-transparency: reduce)");
}

export function dismissPanelToast(): void {
  if (activeSlot) {
    clearSlot(activeSlot, true);
  }
}

export function showPanelToast(message: string, durationMs = 4000): void {
  ensureCleanupWired();
  const doc = getActiveReaderDocument();
  const parent = doc.body || doc.documentElement;
  if (!parent) return;
  const win = doc.defaultView ?? getActiveReaderWindow();

  const reducedMotion = queryMediaMatch(win, "(prefers-reduced-motion: reduce)");
  const reducedTransparency = isReduceTransparencyActive(win);
  const forcedColors = queryMediaMatch(win, "(forced-colors: active)");
  const useBlur = !reducedMotion && !forcedColors;

  const applySurfaceStyle = (el: HTMLElement): void => {
    if (reducedTransparency) {
      el.dataset.reducedTransparency = "1";
    } else {
      delete el.dataset.reducedTransparency;
    }
    if (forcedColors) {
      el.style.background = "Canvas";
      el.style.color = "CanvasText";
      el.style.border = "1px solid CanvasText";
      el.style.boxShadow = "none";
    } else {
      el.style.background = reducedTransparency ? "rgb(24,25,28)" : "rgba(24,25,28,0.92)";
      el.style.color = "#ffffff";
      el.style.border = "0";
      el.style.boxShadow = "0 4px 16px rgba(0,0,0,0.25)";
    }
  };

  const applyOpenVisual = (el: HTMLElement, animate: boolean): void => {
    el.dataset.toastState = "open";
    el.style.transition = animate ? ENTER_TRANSITION : "none";
    el.style.opacity = "1";
    el.style.transform = animate
      ? "translateX(-50%) translateY(0) scale(1)"
      : "translateX(-50%)";
    el.style.filter = "none";
  };

  const scheduleDismiss = (slot: PanelToastSlot): void => {
    const delay = Math.max(0, Number(durationMs) || 0);
    slot.timer = setTimeout(() => {
      slot.timer = null;
      if (slot.state !== "open" || !slot.el.isConnected) {
        clearSlot(slot);
        return;
      }
      if (reducedMotion) {
        clearSlot(slot, true);
        return;
      }
      slot.state = "exiting";
      slot.el.dataset.toastState = "exiting";
      slot.el.style.transition = EXIT_TRANSITION;
      slot.el.style.opacity = "0";
      slot.el.style.transform = "translateX(-50%) translateY(-8px) scale(0.94)";
      slot.el.style.filter = useBlur ? "blur(3px)" : "none";
      slot.exitTimer = setTimeout(() => {
        if (slot.state !== "exiting") {
          return;
        }
        slot.exitTimer = null;
        clearSlot(slot, true);
      }, PANEL_TOAST_EXIT_MS);
    }, delay);
  };

  const previous = activeSlot;
  if (previous) {
    if (previous.doc === doc && previous.el.isConnected) {
      cancelSlotTimers(previous);
      const wasExiting = previous.state === "exiting";
      previous.state = "open";
      previous.el.textContent = message;
      applySurfaceStyle(previous.el);
      if (wasExiting) {
        applyOpenVisual(previous.el, !reducedMotion);
      } else {
        previous.el.dataset.toastState = "open";
        if (!reducedMotion && typeof previous.el.animate === "function") {
          try {
            previous.pulseAnim = previous.el.animate(
              [
                { transform: "translateX(-50%) translateY(0) scale(1)" },
                { transform: "translateX(-50%) translateY(-2px) scale(1.025)" },
                { transform: "translateX(-50%) translateY(0) scale(1)" }
              ],
              { duration: 220, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
            );
          } catch {
            previous.pulseAnim = null;
          }
        }
      }
      scheduleDismiss(previous);
      return;
    }
    clearSlot(previous, true);
  }

  doc.getElementById(PANEL_TOAST_ID)?.remove();
  const el = doc.createElement("div");
  el.id = PANEL_TOAST_ID;
  el.setAttribute("role", "status");
  el.setAttribute("aria-live", "polite");
  el.setAttribute("data-biliscript-extension-node", "panel-toast");
  el.textContent = message;
  el.style.cssText = [
    "position:fixed",
    "top:16px",
    "left:50%",
    "z-index:2147483000",
    "box-sizing:border-box",
    "max-width:80vw",
    "padding:var(--biliscript-space-sm, 8px) var(--biliscript-space-lg, 16px)",
    "border-radius:8px",
    "corner-shape:superellipse(1.25)",
    "font:14px/1.6 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
    "pointer-events:none",
    "will-change:transform,opacity,filter"
  ].join(";");
  applySurfaceStyle(el);

  if (reducedMotion) {
    applyOpenVisual(el, false);
    parent.appendChild(el);
  } else {
    el.style.opacity = "0";
    el.style.transform = "translateX(-50%) translateY(-10px) scale(0.92)";
    el.style.filter = useBlur ? "blur(4px)" : "none";
    parent.appendChild(el);
    void el.offsetWidth;
    applyOpenVisual(el, true);
  }

  const slot: PanelToastSlot = {
    el,
    doc,
    timer: null,
    exitTimer: null,
    state: "open",
    pulseAnim: null
  };
  activeSlot = slot;
  scheduleDismiss(slot);
}
