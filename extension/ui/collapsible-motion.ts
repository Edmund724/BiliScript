import {
  isHtmlElement,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener
} from "../shared/cross-doc.js";
import {
  canUseTransientBlur,
  isPanelResizing,
  prefersReducedMotion
} from "./spring-motion.js";

export type CollapsiblePhase = "collapsed" | "expanding" | "expanded" | "collapsing";

export interface CollapsibleControllerOptions {
  container?: HTMLElement | null;
  trigger?: HTMLElement | null;
  body: HTMLElement;
  initialExpanded?: boolean;
  fallbackDurationMs?: number;
  onStateChange?: (expanded: boolean, phase: CollapsiblePhase) => void;
}

export interface CollapsibleSetExpandedOptions {
  immediate?: boolean;
}

export interface CollapsibleController {
  isExpanded: () => boolean;
  getPhase: () => CollapsiblePhase;
  setExpanded: (expanded: boolean, options?: CollapsibleSetExpandedOptions) => void;
  toggle: (options?: CollapsibleSetExpandedOptions) => boolean;
  syncBlurCapability: () => void;
  destroy: () => void;
}

const DEFAULT_FALLBACK_DURATION_MS = 400;

export function setCollapsibleInert(el: HTMLElement, inert: boolean): void {
  if (inert) {
    el.setAttribute("inert", "");
    el.inert = true;
    el.setAttribute("aria-hidden", "true");
  } else {
    el.removeAttribute("inert");
    el.inert = false;
    el.removeAttribute("aria-hidden");
  }
}

function isGridRowsTransitionEvent(event: Event): boolean {
  if (!("propertyName" in event)) {
    return true;
  }
  const propertyName = event.propertyName;
  return typeof propertyName !== "string" || propertyName === "" || propertyName === "grid-template-rows";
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

function evictFocusedDescendant(body: HTMLElement): void {
  const doc = resolveNodeDocument(body);
  const active = doc.activeElement;
  if (isHtmlElement(active) && body.contains(active)) {
    try {
      active.blur();
    } catch {
    }
  }
}

export function createCollapsibleController(
  options: CollapsibleControllerOptions
): CollapsibleController {
  const container = options.container ?? null;
  const trigger = options.trigger ?? null;
  const body = options.body;
  const fallbackDurationMs =
    typeof options.fallbackDurationMs === "number" &&
    Number.isFinite(options.fallbackDurationMs) &&
    options.fallbackDurationMs >= 0
      ? Math.round(options.fallbackDurationMs)
      : DEFAULT_FALLBACK_DURATION_MS;

  let expanded = Boolean(options.initialExpanded);
  let phase: CollapsiblePhase = expanded ? "expanded" : "collapsed";
  let destroyed = false;
  let transitionEpoch = 0;
  let clearPendingWait: (() => void) | null = null;

  if (body.hidden) {
    body.hidden = false;
  }

  function syncBlurCapability(): void {
    if (destroyed) return;
    body.dataset.collapsibleBlur = canUseTransientBlur(body) ? "1" : "0";
  }

  function applyDomState(nextExpanded: boolean, nextPhase: CollapsiblePhase): void {
    const expandedStr = nextExpanded ? "true" : "false";
    if (trigger) {
      trigger.setAttribute("aria-expanded", expandedStr);
    }
    if (container) {
      container.dataset.expanded = expandedStr;
      container.dataset.collapsibleState = nextPhase;
    }
    body.dataset.expanded = expandedStr;
    body.dataset.collapsibleState = nextPhase;
    if (!nextExpanded) {
      evictFocusedDescendant(body);
    }
    setCollapsibleInert(body, !nextExpanded);
  }

  function cancelPendingTransition(): void {
    transitionEpoch += 1;
    const clear = clearPendingWait;
    clearPendingWait = null;
    if (clear) {
      clear();
    }
  }

  function settleTransition(epoch: number, targetExpanded: boolean): void {
    if (destroyed || epoch !== transitionEpoch) return;
    cancelPendingTransition();
    phase = targetExpanded ? "expanded" : "collapsed";
    applyDomState(targetExpanded, phase);
    options.onStateChange?.(expanded, phase);
  }

  function startTransitionWait(epoch: number, targetExpanded: boolean): void {
    const onTransitionDone = (event: Event) => {
      if (destroyed || epoch !== transitionEpoch) return;
      if (event.target !== body) return;
      if (!isGridRowsTransitionEvent(event)) return;
      settleTransition(epoch, targetExpanded);
    };

    body.addEventListener("transitionend", onTransitionDone);
    body.addEventListener("transitioncancel", onTransitionDone);

    const cancelFallback = scheduleNodeTimeout(
      body,
      () => {
        settleTransition(epoch, targetExpanded);
      },
      fallbackDurationMs
    );

    clearPendingWait = () => {
      safeRemoveListener(body, "transitionend", onTransitionDone);
      safeRemoveListener(body, "transitioncancel", onTransitionDone);
      cancelFallback();
    };
  }

  function setExpanded(
    nextExpanded: boolean,
    setOptions?: CollapsibleSetExpandedOptions
  ): void {
    if (destroyed) return;
    const immediate = Boolean(setOptions?.immediate);
    const settledPhase: CollapsiblePhase = nextExpanded ? "expanded" : "collapsed";

    syncBlurCapability();

    if (nextExpanded === expanded && phase === settledPhase) {
      applyDomState(expanded, phase);
      return;
    }

    cancelPendingTransition();
    expanded = nextExpanded;

    const skipMotion =
      immediate ||
      prefersReducedMotion(body) ||
      isPanelResizing(body) ||
      !body.isConnected;

    if (skipMotion) {
      phase = settledPhase;
      applyDomState(expanded, phase);
      options.onStateChange?.(expanded, phase);
      return;
    }

    const epoch = transitionEpoch;
    phase = expanded ? "expanding" : "collapsing";
    applyDomState(expanded, phase);
    options.onStateChange?.(expanded, phase);
    startTransitionWait(epoch, expanded);
  }

  function toggle(toggleOptions?: CollapsibleSetExpandedOptions): boolean {
    if (destroyed) return expanded;
    const next = !expanded;
    setExpanded(next, toggleOptions);
    return next;
  }

  function destroy(): void {
    if (destroyed) return;
    cancelPendingTransition();
    destroyed = true;
  }

  syncBlurCapability();
  applyDomState(expanded, phase);

  return {
    isExpanded: () => expanded,
    getPhase: () => phase,
    setExpanded,
    toggle,
    syncBlurCapability,
    destroy
  };
}
