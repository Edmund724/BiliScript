import { onActiveHostChange } from "../shared/active-host.js";
import { isElementNode, resolveNodeDocument } from "../shared/cross-doc.js";
import {
  createCollapsibleController,
  type CollapsibleController,
  type CollapsiblePhase
} from "./collapsible-motion.js";
import {
  animateFlipEnter,
  animateFlipExit,
  cancelFlipAnimations,
  cancelFlipExitGhosts,
  captureKeyedFlipSnapshot
} from "./flip-motion.js";
import { isPanelResizing, prefersReducedMotion } from "./spring-motion.js";

const COLLAPSE_HEIGHT_VAR = "--biliscript-strip-collapse-height";
const DEFAULT_ENTER_OFFSET_Y = 4;
const DEFAULT_ENTER_SCALE = 0.92;
const DEFAULT_EXIT_DURATION_MS = 160;
const DEFAULT_EXIT_SCALE = 0.92;

export interface SyncComposerStripOptions {
  immediate?: boolean;
  collapseHeightPx?: number;
}

export interface RenderKeyedComposerChipsOptions {
  itemSelector: string;
  getKey: (el: HTMLElement) => string;
  renderDom: () => void;
  nextVisible: boolean;
  animate?: boolean;
  enterOffsetY?: number;
  enterScaleFrom?: number;
  exitDurationMs?: number;
  exitScaleTo?: number;
}

export interface ComposerStripMotion {
  syncExpanded: (expanded: boolean, options?: SyncComposerStripOptions) => void;
  renderKeyedChips: (options: RenderKeyedComposerChipsOptions) => void;
  cancelAnimations: () => void;
}

const stripControllers = new WeakMap<HTMLElement, ComposerStripMotion>();

function measureHeightPx(el: Element): number {
  if (typeof el.getBoundingClientRect !== "function") {
    return 0;
  }
  try {
    const height = el.getBoundingClientRect().height;
    return Number.isFinite(height) && height > 0 ? height : 0;
  } catch {
    return 0;
  }
}

function isHostDocumentClosed(el: Element): boolean {
  const doc = resolveNodeDocument(el);
  try {
    return doc.defaultView?.closed === true;
  } catch {
    return true;
  }
}

function shouldSkipStripMotion(el: HTMLElement, target: HTMLElement): boolean {
  return (
    !el.isConnected ||
    !target.isConnected ||
    isHostDocumentClosed(el) ||
    prefersReducedMotion(target) ||
    isPanelResizing(target)
  );
}

function resolveStripWrap(strip: HTMLElement): HTMLElement | null {
  return strip.closest<HTMLElement>(".chat-composer-strip");
}

function collectKeyedElements(
  strip: HTMLElement,
  itemSelector: string,
  getKey: (el: HTMLElement) => string
): Array<readonly [string, HTMLElement]> {
  const nodes = Array.from(strip.querySelectorAll<HTMLElement>(itemSelector));
  const entries: Array<readonly [string, HTMLElement]> = [];
  for (const node of nodes) {
    const key = getKey(node);
    if (key) {
      entries.push([key, node]);
    }
  }
  return entries;
}

export function createComposerStripMotion(strip: HTMLElement): ComposerStripMotion {
  const existing = stripControllers.get(strip);
  if (existing) {
    return existing;
  }

  let collapsible: CollapsibleController | null = null;
  let boundWrap: HTMLElement | null = null;
  let lastItemSelector = "";
  let stopHostWatch: (() => void) | null = null;
  const activeAnimations = new Set<Animation>();

  function clearCollapseHeight(): void {
    strip.style.removeProperty(COLLAPSE_HEIGHT_VAR);
  }

  function detachHostWatch(): void {
    const stop = stopHostWatch;
    stopHostWatch = null;
    if (stop) {
      stop();
    }
  }

  function ensureHostWatch(): void {
    if (stopHostWatch) {
      return;
    }
    stopHostWatch = onActiveHostChange(() => {
      cancelAnimations();
    });
  }

  function releaseAnimation(anim: Animation): void {
    if (!activeAnimations.delete(anim)) {
      return;
    }
    if (activeAnimations.size === 0) {
      detachHostWatch();
    }
  }

  function trackAnimation(anim: Animation | null): void {
    if (!anim) {
      return;
    }
    activeAnimations.add(anim);
    ensureHostWatch();
    const done = () => {
      releaseAnimation(anim);
    };
    if (typeof anim.addEventListener === "function") {
      anim.addEventListener("finish", done, { once: true });
      anim.addEventListener("cancel", done, { once: true });
    }
    if (anim.finished && typeof anim.finished.then === "function") {
      anim.finished.then(done, done);
    }
  }

  function ensureCollapsible(): CollapsibleController | null {
    const wrap = resolveStripWrap(strip);
    if (!wrap) {
      if (collapsible) {
        collapsible.destroy();
        collapsible = null;
        boundWrap = null;
      }
      return null;
    }
    if (collapsible && boundWrap === wrap) {
      return collapsible;
    }
    if (collapsible) {
      collapsible.destroy();
    }
    boundWrap = wrap;
    collapsible = createCollapsibleController({
      body: wrap,
      initialExpanded: !strip.hidden,
      onStateChange: (_expanded: boolean, phase: CollapsiblePhase) => {
        if (phase === "collapsed" || phase === "expanded") {
          clearCollapseHeight();
        }
      }
    });
    return collapsible;
  }

  function syncExpanded(expanded: boolean, options: SyncComposerStripOptions = {}): void {
    const ctrl = ensureCollapsible();
    if (!ctrl) {
      clearCollapseHeight();
      return;
    }
    const wrap = boundWrap ?? strip;
    const immediate = Boolean(options.immediate) || shouldSkipStripMotion(strip, wrap);
    if (expanded) {
      clearCollapseHeight();
      ctrl.setExpanded(true, { immediate });
      return;
    }
    if (!immediate && typeof options.collapseHeightPx === "number" && options.collapseHeightPx > 0) {
      strip.style.setProperty(COLLAPSE_HEIGHT_VAR, `${Math.round(options.collapseHeightPx * 100) / 100}px`);
    } else {
      clearCollapseHeight();
    }
    ctrl.setExpanded(false, { immediate });
  }

  function renderKeyedChips(options: RenderKeyedComposerChipsOptions): void {
    lastItemSelector = options.itemSelector;
    const animate = options.animate !== false;
    const existingEntries = collectKeyedElements(strip, options.itemSelector, options.getKey);
    const existingIds = new Set(existingEntries.map(([id]) => id));
    const wasVisible = existingEntries.length > 0 && !strip.hidden;
    const prevHeight = wasVisible ? measureHeightPx(strip) : 0;
    const wrap = resolveStripWrap(strip);
    const canAnimate = animate && !shouldSkipStripMotion(strip, wrap ?? strip);
    const snapshot = canAnimate && existingEntries.length > 0 ? captureKeyedFlipSnapshot(existingEntries) : null;

    if (!wasVisible && options.nextVisible) {
      cancelFlipExitGhosts(strip);
    }

    options.renderDom();

    const nextEntries = collectKeyedElements(strip, options.itemSelector, options.getKey);
    const nextIds = new Set(nextEntries.map(([id]) => id));

    if (snapshot && canAnimate) {
      const ghostHost = strip.parentElement;
      if (isElementNode(ghostHost) && ghostHost.isConnected) {
        for (const [oldId, oldEl] of existingEntries) {
          if (!nextIds.has(oldId)) {
            trackAnimation(
              animateFlipExit(oldEl, {
                host: ghostHost,
                scope: strip,
                guardTarget: wrap ?? strip,
                rect: snapshot.getRect(oldId),
                durationMs: options.exitDurationMs ?? DEFAULT_EXIT_DURATION_MS,
                scaleTo: options.exitScaleTo ?? DEFAULT_EXIT_SCALE
              })
            );
          }
        }
      }
    }

    syncExpanded(options.nextVisible, {
      immediate: !canAnimate,
      collapseHeightPx: options.nextVisible ? 0 : prevHeight
    });

    if (snapshot && canAnimate) {
      const played = snapshot.play(nextEntries, { spring: "crisp", axis: "both" });
      for (const anim of played) {
        trackAnimation(anim);
      }
    } else if (snapshot) {
      snapshot.cancel();
    }

    if (canAnimate && options.nextVisible) {
      for (const [id, el] of nextEntries) {
        if (!existingIds.has(id)) {
          trackAnimation(
            animateFlipEnter(el, {
              spring: "crisp",
              offsetY: options.enterOffsetY ?? DEFAULT_ENTER_OFFSET_Y,
              scaleFrom: options.enterScaleFrom ?? DEFAULT_ENTER_SCALE
            })
          );
        }
      }
    }
  }

  function cancelAnimations(): void {
    activeAnimations.clear();
    detachHostWatch();
    clearCollapseHeight();
    cancelFlipExitGhosts(strip);
    if (lastItemSelector) {
      cancelFlipAnimations(Array.from(strip.querySelectorAll(lastItemSelector)));
    }
    if (collapsible) {
      collapsible.setExpanded(collapsible.isExpanded(), { immediate: true });
    }
  }

  ensureCollapsible();

  const controller: ComposerStripMotion = {
    syncExpanded,
    renderKeyedChips,
    cancelAnimations
  };
  stripControllers.set(strip, controller);
  return controller;
}

export function cancelComposerStripMotion(strip: HTMLElement | null | undefined): void {
  if (!strip) {
    return;
  }
  const controller = stripControllers.get(strip);
  if (controller) {
    controller.cancelAnimations();
    return;
  }
  strip.style.removeProperty(COLLAPSE_HEIGHT_VAR);
  cancelFlipExitGhosts(strip);
}
