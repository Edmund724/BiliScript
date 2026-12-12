import { onActiveHostChange, registerDetachedDocumentCleanup } from "../shared/active-host.js";
import { resolveNodeDocument, resolveNodeWindow } from "../shared/cross-doc.js";

export interface ViewportHydrator {
  observe(block: Element): void;
  schedule(blocks: Iterable<Element>): void;
  reset(): void;
}

export function resolveIntersectionObserver(
  node?: Node | null
): typeof IntersectionObserver | undefined {
  const win = resolveNodeWindow(node) as Window & {
    IntersectionObserver?: typeof IntersectionObserver;
  };
  const globalObs =
    typeof IntersectionObserver === "function" ? IntersectionObserver : undefined;
  return win?.IntersectionObserver ?? globalObs;
}

export function isElementInViewport(block: Element): boolean {
  if (!block.isConnected) {
    return true;
  }
  const rect = block.getBoundingClientRect();
  return (
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom >= 0 &&
    rect.top <= resolveNodeWindow(block).innerHeight
  );
}

export function createViewportHydrator(
  onVisible: (block: Element) => void
): ViewportHydrator {
  let visibilityObserver: IntersectionObserver | null = null;
  let observerDoc: Document | null = null;
  let stopHostWatch: (() => void) | undefined;
  let stopDocumentWatch: (() => void) | undefined;

  function reset(): void {
    stopHostWatch?.();
    stopHostWatch = undefined;
    stopDocumentWatch?.();
    stopDocumentWatch = undefined;
    try {
      visibilityObserver?.disconnect();
    } catch {
    }
    visibilityObserver = null;
    observerDoc = null;
  }

  function observe(block: Element): void {
    const doc = resolveNodeDocument(block);
    if (visibilityObserver && observerDoc !== doc) {
      reset();
    }
    if (!visibilityObserver) {
      const Obs = resolveIntersectionObserver(block);
      if (typeof Obs !== "function") {
        onVisible(block);
        return;
      }
      observerDoc = doc;
      stopHostWatch = onActiveHostChange(reset);
      stopDocumentWatch = registerDetachedDocumentCleanup((targetDoc) => {
        if (targetDoc === doc) reset();
      });
      const observer = new Obs((entries) => {
        if (visibilityObserver !== observer) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          observer.unobserve(entry.target);
          onVisible(entry.target);
        }
      });
      visibilityObserver = observer;
    }
    visibilityObserver.observe(block);
  }

  function schedule(blocks: Iterable<Element>): void {
    for (const block of blocks) {
      if (isElementInViewport(block)) {
        onVisible(block);
      } else {
        observe(block);
      }
    }
  }

  return {
    observe,
    schedule,
    reset
  };
}
