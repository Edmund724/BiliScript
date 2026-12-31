import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import {
  isElementNode,
  isNode,
  isTextNode,
  resolveCreationDocument,
  resolveNodeDocument,
  resolveNodeWindow,
  scheduleActiveAnimationFrame,
  type ActiveAnimationFrameHandle
} from "@biliscript/reader/shared/cross-doc";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerAnimations,
  cancelTriggerExit
} from "@biliscript/reader/ui/trigger-motion";

export function computeSelectionPopPosition(params: {
  containerRect: { left: number; top: number; width: number; height: number };
  selectionRect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  popWidth: number;
  popHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  margin?: number;
  gap?: number;
}): { left: number; top: number; placedAbove: boolean; originX: number; originY: number } {
  const margin = params.margin ?? 8;
  const gap = params.gap ?? 8;
  const { containerRect, selectionRect, popWidth, popHeight, viewportWidth, viewportHeight } = params;

  const selectionCenter = Math.round(selectionRect.left + selectionRect.width / 2 - containerRect.left);
  const containerMaxLeft = Math.max(margin, Math.round(containerRect.width) - popWidth - margin);

  const viewportMinLeft = Math.max(margin, Math.round(margin - containerRect.left));
  const viewportMaxLeft =
    viewportWidth > 0
      ? Math.min(containerMaxLeft, Math.round(viewportWidth - margin - popWidth - containerRect.left))
      : containerMaxLeft;
  const minLeft = Math.min(viewportMinLeft, containerMaxLeft);
  const maxLeft = Math.max(minLeft, viewportMaxLeft);
  const left = Math.min(Math.max(minLeft, selectionCenter - Math.round(popWidth / 2)), maxLeft);

  const aboveTop = selectionRect.top - containerRect.top - popHeight - gap;
  const belowTop = selectionRect.bottom - containerRect.top + gap;
  const containerMaxTop = Math.max(margin, Math.round(containerRect.height) - popHeight - margin);

  const aboveInContainer = aboveTop >= margin;
  const aboveInViewport = selectionRect.top - popHeight - gap >= margin;
  const belowInContainer = belowTop + popHeight <= containerRect.height - margin;
  const belowInViewport =
    viewportHeight <= 0 || selectionRect.bottom + gap + popHeight <= viewportHeight - margin;

  let top: number;
  let placedAbove: boolean;
  if (aboveInContainer && aboveInViewport) {
    top = aboveTop;
    placedAbove = true;
  } else if (belowInContainer && belowInViewport) {
    top = Math.max(margin, belowTop);
    placedAbove = false;
  } else if (aboveInContainer) {
    top = aboveTop;
    placedAbove = true;
  } else {
    top = Math.min(Math.max(margin, belowTop), containerMaxTop);
    placedAbove = false;
  }

  const originX = Math.max(-24, Math.min(popWidth + 24, selectionCenter - left));
  const originY = placedAbove
    ? Math.round(selectionRect.top - containerRect.top) - top
    : Math.round(selectionRect.bottom - containerRect.top) - top;

  return { left, top, placedAbove, originX, originY };
}

export function elementFromNode(node: Node | null | undefined): Element | null {
  if (!node) {
    return null;
  }
  return isTextNode(node) ? node.parentElement : isElementNode(node) ? node : null;
}

interface SelectionTarget {
  anchorEl: HTMLElement;
  range: Range;
}

interface SelectionPopoverOptions<T extends SelectionTarget> {
  pop: HTMLElement;
  container: HTMLElement;
  fallbackWidth: number;
  scrollTargets: (HTMLElement | null)[];
  resolveTarget: (selection: Selection | null) => T | null;
  prepare?: (target: T) => void;
  onHide?: () => void;
  onHidden?: () => void;
}

export function createSelectionPopover<T extends SelectionTarget>(options: SelectionPopoverOptions<T>) {
  const { pop, container } = options;
  let pending: T | null = null;
  let current: T | null = null;
  let frame: ActiveAnimationFrameHandle | null = null;
  let anchorRect: DOMRect | null = null;
  let bindings: AbortController | null = null;
  let hostBindings: AbortController | null = null;

  function hide({ immediate = false } = {}): void {
    frame?.cancel();
    frame = null;
    pending = null;
    if (pop.hidden && !current && !immediate) return;
    const fallbackOrigin = pop.dataset.placement === "below" ? "top center" : "bottom center";
    const trigger = anchorRect;
    anchorRect = null;
    current = null;
    delete pop.dataset.placement;
    options.onHide?.();
    if (immediate) {
      cancelTriggerAnimations(pop);
      cancelTriggerExit(pop);
      pop.hidden = true;
      options.onHidden?.();
      return;
    }
    if (pop.hidden) return;
    pop.hidden = true;
    animateTriggerExit({
      target: pop,
      trigger,
      fallbackOrigin,
      onFinish: () => options.onHidden?.()
    });
  }

  function place(): void {
    frame = null;
    const target = pending;
    pending = null;
    if (!target) return;

    const entering = pop.hidden || pop.hasAttribute("data-biliscript-closing");
    const win = resolveNodeWindow(pop);
    options.prepare?.(target);
    pop.style.visibility = "hidden";
    pop.style.left = "0px";
    pop.hidden = false;
    const rangeRect = target.range.getBoundingClientRect?.();
    const rect = rangeRect && (rangeRect.width || rangeRect.height || rangeRect.top || rangeRect.left)
      ? rangeRect
      : target.anchorEl.getBoundingClientRect();
    const placed = computeSelectionPopPosition({
      containerRect: container.getBoundingClientRect(),
      selectionRect: rect,
      popWidth: pop.offsetWidth || options.fallbackWidth,
      popHeight: pop.offsetHeight || 34,
      viewportWidth: win.innerWidth,
      viewportHeight: win.innerHeight
    });

    current = target;
    anchorRect = rect;
    pop.dataset.placement = placed.placedAbove ? "above" : "below";
    pop.style.left = `${placed.left - container.clientLeft}px`;
    pop.style.top = `${placed.top - container.clientTop}px`;
    pop.style.visibility = "";
    if (entering) {
      animateTriggerEnter({
        target: pop,
        trigger: rect,
        fallbackOrigin: placed.placedAbove ? "bottom center" : "top center"
      });
    }
    pop.style.transformOrigin = `${Math.round(placed.originX)}px ${Math.round(placed.originY)}px`;
  }

  function syncSelection(): void {
    const target = options.resolveTarget(resolveNodeWindow(pop).getSelection?.() ?? null);
    if (!target) {
      hide();
      return;
    }
    pending = { ...target, range: target.range.cloneRange() };
    if (frame) return;
    const handle = scheduleActiveAnimationFrame(place, resolveNodeWindow(pop));
    if (pending) frame = handle;
  }

  function bindHost(doc: Document, win: Window): void {
    hostBindings = new (doc.defaultView?.AbortController ?? AbortController)();
    const { signal } = hostBindings;
    doc.addEventListener("selectionchange", syncSelection, { signal });
    doc.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !pop.hidden) {
        event.preventDefault();
        hide();
      }
    }, { signal });
    doc.addEventListener("pointerdown", (event) => {
      if (isNode(event.target) && pop.contains(event.target)) return;
      hide();
    }, { signal });
    win.addEventListener("resize", () => hide(), { signal });
  }

  function bind(): AbortSignal {
    if (bindings) return bindings.signal;
    const doc = resolveNodeDocument(pop);
    bindings = new (resolveCreationDocument(pop).defaultView?.AbortController ?? AbortController)();
    const { signal } = bindings;
    pop.addEventListener("mousedown", (event) => event.preventDefault(), { signal });
    for (const el of options.scrollTargets) {
      el?.addEventListener("scroll", () => hide(), { passive: true, signal });
    }
    bindHost(doc, resolveNodeWindow(pop));
    onActiveHostChange((ctx) => {
      hostBindings?.abort();
      hostBindings = null;
      hide({ immediate: true });
      if (pop.isConnected) bindHost(ctx.doc, ctx.win);
    }, { signal });
    return signal;
  }

  function unbind(): void {
    if (!bindings) return;
    bindings.abort();
    bindings = null;
    hostBindings?.abort();
    hostBindings = null;
    hide({ immediate: true });
  }

  return { bind, unbind, hide, getTarget: () => current };
}
