import { onActiveHostChange } from "../shared/active-host.js";
import {
  resolveNodeWindow,
  safeRemoveListener
} from "../shared/cross-doc.js";
import { registerDetachedDocumentCleanup } from "../reader/detached-window.js";
import {
  isPanelResizing,
  prefersReducedMotion
} from "./spring-motion.js";

export type BannerMotionState = "collapsed" | "expanding" | "expanded" | "collapsing";

export interface BannerExpandOptions {
  immediate?: boolean;
  fallbackDurationMs?: number;
}

export interface BannerCollapseOptions {
  immediate?: boolean;
  fallbackDurationMs?: number;
  onCollapsed?: () => void;
}

interface ActiveBannerMotion {
  element: HTMLElement;
  direction: "expand" | "collapse";
  cancelWait: () => void;
  onCollapsed?: () => void;
}

const DEFAULT_BANNER_FALLBACK_MS = 400;
const TEXT_CROSS_FADE_DURATION_MS = 160;
const TEXT_CROSS_FADE_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";

const activeBannerMotions = new Map<HTMLElement, ActiveBannerMotion>();
const activeCrossFades = new Map<HTMLElement, Animation>();
let lifecycleHooksBound = false;

function parseDurationMs(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  const value = trimmed.endsWith("ms")
    ? Number.parseFloat(trimmed)
    : trimmed.endsWith("s")
      ? Number.parseFloat(trimmed) * 1000
      : 0;
  return Number.isFinite(value) && value > 0 ? value : 0;
}

export function hasBannerGridTransition(el: HTMLElement): boolean {
  const win = resolveNodeWindow(el);
  const style = win?.getComputedStyle?.(el);
  if (!style) return false;
  const durations = (style.transitionDuration || "").split(",");
  return durations.some((part) => parseDurationMs(part) > 0);
}

function isBannerRowsTransitionEvent(event: Event): boolean {
  if (!("propertyName" in event)) {
    return true;
  }
  const propertyName = event.propertyName;
  return (
    typeof propertyName !== "string" ||
    propertyName === "" ||
    propertyName === "grid-template-rows"
  );
}

function scheduleNodeTimeout(
  node: Node,
  callback: () => void,
  delayMs: number
): () => void {
  const win = resolveNodeWindow(node);
  let active = true;
  let winTimer: number | null = null;
  let globalTimer: ReturnType<typeof setTimeout> | null = null;
  let timerWin: Window | null = null;

  const run = () => {
    if (!active) return;
    active = false;
    winTimer = null;
    globalTimer = null;
    timerWin = null;
    callback();
  };

  try {
    if (win && win.closed !== true && typeof win.setTimeout === "function") {
      timerWin = win;
      winTimer = win.setTimeout(run, delayMs);
    } else {
      globalTimer = setTimeout(run, delayMs);
    }
  } catch {
    timerWin = null;
    winTimer = null;
    globalTimer = setTimeout(run, delayMs);
  }

  return () => {
    if (!active) return;
    active = false;
    const targetWin = timerWin;
    const targetWinTimer = winTimer;
    const targetGlobalTimer = globalTimer;
    timerWin = null;
    winTimer = null;
    globalTimer = null;
    if (targetWinTimer !== null && targetWin) {
      try {
        targetWin.clearTimeout(targetWinTimer);
        return;
      } catch {
      }
    }
    try {
      if (targetGlobalTimer !== null) {
        clearTimeout(targetGlobalTimer);
      } else if (targetWinTimer !== null) {
        clearTimeout(targetWinTimer);
      }
    } catch {
    }
  };
}

function clearClosingVisualState(el: HTMLElement): void {
  el.removeAttribute("data-biliscript-closing");
  el.inert = false;
  el.style.pointerEvents = "";
  if (el.getAttribute("aria-hidden") === "true") {
    el.removeAttribute("aria-hidden");
  }
}

function settleAllBannerMotions(docFilter?: Document | null): void {
  for (const [el, entry] of [...activeBannerMotions.entries()]) {
    if (docFilter && el.ownerDocument !== docFilter) {
      continue;
    }
    activeBannerMotions.delete(el);
    entry.cancelWait();
    clearClosingVisualState(el);
    if (entry.direction === "collapse") {
      el.hidden = true;
      el.dataset.bannerState = "collapsed";
      entry.onCollapsed?.();
    } else {
      el.dataset.bannerState = "expanded";
    }
  }
  for (const [el, anim] of [...activeCrossFades.entries()]) {
    if (docFilter && el.ownerDocument !== docFilter) {
      continue;
    }
    activeCrossFades.delete(el);
    try {
      anim.cancel();
    } catch {
    }
  }
}

function ensureLifecycleHooks(): void {
  if (lifecycleHooksBound) return;
  lifecycleHooksBound = true;
  onActiveHostChange(() => {
    settleAllBannerMotions();
  });
  registerDetachedDocumentCleanup((doc) => {
    settleAllBannerMotions(doc);
  });
}

export function isBannerVisuallyOpen(el: HTMLElement | null | undefined): boolean {
  if (!el || !el.isConnected) return false;
  return !el.hidden && el.getAttribute("data-biliscript-closing") !== "1";
}

export function cancelBannerMotion(
  el: HTMLElement | null | undefined,
  options: { invokeOnCollapsed?: boolean } = {}
): void {
  if (!el) return;
  const entry = activeBannerMotions.get(el);
  if (entry) {
    activeBannerMotions.delete(el);
    entry.cancelWait();
    clearClosingVisualState(el);
    if (entry.direction === "collapse" && options.invokeOnCollapsed) {
      el.hidden = true;
      el.dataset.bannerState = "collapsed";
      entry.onCollapsed?.();
    }
  } else if (el.getAttribute("data-biliscript-closing") === "1") {
    clearClosingVisualState(el);
  }
}

export function cancelBannerCrossFade(el: HTMLElement | null | undefined): void {
  if (!el) return;
  const anim = activeCrossFades.get(el);
  if (!anim) return;
  activeCrossFades.delete(el);
  try {
    anim.cancel();
  } catch {
  }
}

export function expandBanner(
  el: HTMLElement | null | undefined,
  options: BannerExpandOptions = {}
): void {
  if (!el) return;
  ensureLifecycleHooks();

  const wasCollapsing =
    activeBannerMotions.get(el)?.direction === "collapse" ||
    el.getAttribute("data-biliscript-closing") === "1";

  cancelBannerMotion(el, { invokeOnCollapsed: false });

  const skipMotion =
    Boolean(options.immediate) ||
    !el.isConnected ||
    prefersReducedMotion(el) ||
    isPanelResizing(el) ||
    !hasBannerGridTransition(el);

  if (skipMotion) {
    el.hidden = false;
    el.dataset.bannerState = "expanded";
    return;
  }

  if (!wasCollapsing) {
    el.dataset.bannerState = "collapsed";
    el.hidden = false;
    void el.offsetHeight;
  } else {
    el.hidden = false;
  }

  el.dataset.bannerState = "expanding";
  const fallbackMs =
    typeof options.fallbackDurationMs === "number" && Number.isFinite(options.fallbackDurationMs)
      ? Math.max(0, Math.round(options.fallbackDurationMs))
      : DEFAULT_BANNER_FALLBACK_MS;

  const finish = () => {
    const current = activeBannerMotions.get(el);
    if (!current || current.direction !== "expand") return;
    activeBannerMotions.delete(el);
    current.cancelWait();
    el.dataset.bannerState = "expanded";
  };

  const onTransitionDone = (event: Event) => {
    if (event.target !== el) return;
    if (!isBannerRowsTransitionEvent(event)) return;
    finish();
  };

  el.addEventListener("transitionend", onTransitionDone);
  el.addEventListener("transitioncancel", onTransitionDone);
  const cancelTimer = scheduleNodeTimeout(el, finish, fallbackMs);

  activeBannerMotions.set(el, {
    element: el,
    direction: "expand",
    cancelWait: () => {
      safeRemoveListener(el, "transitionend", onTransitionDone);
      safeRemoveListener(el, "transitioncancel", onTransitionDone);
      cancelTimer();
    }
  });
}

export function collapseBanner(
  el: HTMLElement | null | undefined,
  options: BannerCollapseOptions = {}
): void {
  if (!el) return;
  ensureLifecycleHooks();

  const wasHiddenAndSettled =
    el.hidden &&
    !activeBannerMotions.has(el) &&
    el.getAttribute("data-biliscript-closing") !== "1";

  cancelBannerMotion(el, { invokeOnCollapsed: false });

  el.hidden = true;

  const skipMotion =
    Boolean(options.immediate) ||
    wasHiddenAndSettled ||
    !el.isConnected ||
    prefersReducedMotion(el) ||
    isPanelResizing(el) ||
    !hasBannerGridTransition(el);

  if (skipMotion) {
    clearClosingVisualState(el);
    el.dataset.bannerState = "collapsed";
    options.onCollapsed?.();
    return;
  }

  el.setAttribute("data-biliscript-closing", "1");
  el.inert = true;
  el.style.pointerEvents = "none";
  el.setAttribute("aria-hidden", "true");
  void el.offsetHeight;
  el.dataset.bannerState = "collapsing";

  const fallbackMs =
    typeof options.fallbackDurationMs === "number" && Number.isFinite(options.fallbackDurationMs)
      ? Math.max(0, Math.round(options.fallbackDurationMs))
      : DEFAULT_BANNER_FALLBACK_MS;

  const finish = () => {
    const current = activeBannerMotions.get(el);
    if (!current || current.direction !== "collapse") return;
    activeBannerMotions.delete(el);
    current.cancelWait();
    clearClosingVisualState(el);
    el.hidden = true;
    el.dataset.bannerState = "collapsed";
    current.onCollapsed?.();
  };

  const onTransitionDone = (event: Event) => {
    if (event.target !== el) return;
    if (!isBannerRowsTransitionEvent(event)) return;
    finish();
  };

  el.addEventListener("transitionend", onTransitionDone);
  el.addEventListener("transitioncancel", onTransitionDone);
  const cancelTimer = scheduleNodeTimeout(el, finish, fallbackMs);

  activeBannerMotions.set(el, {
    element: el,
    direction: "collapse",
    cancelWait: () => {
      safeRemoveListener(el, "transitionend", onTransitionDone);
      safeRemoveListener(el, "transitioncancel", onTransitionDone);
      cancelTimer();
    },
    ...(options.onCollapsed ? { onCollapsed: options.onCollapsed } : {})
  });
}

export function animateBannerTextCrossFade(target: HTMLElement | null | undefined): boolean {
  if (!target || !target.isConnected) return false;
  ensureLifecycleHooks();
  cancelBannerCrossFade(target);
  if (
    prefersReducedMotion(target) ||
    isPanelResizing(target) ||
    typeof target.animate !== "function"
  ) {
    return false;
  }
  try {
    const anim = target.animate(
      [{ opacity: 0.25 }, { opacity: 1 }],
      {
        duration: TEXT_CROSS_FADE_DURATION_MS,
        easing: TEXT_CROSS_FADE_EASING,
        fill: "none"
      }
    );
    activeCrossFades.set(target, anim);
    const cleanup = () => {
      if (activeCrossFades.get(target) === anim) {
        activeCrossFades.delete(target);
      }
    };
    anim.addEventListener("finish", cleanup, { once: true });
    anim.addEventListener("cancel", cleanup, { once: true });
    return true;
  } catch {
    return false;
  }
}
