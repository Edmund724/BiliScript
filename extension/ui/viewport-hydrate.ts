import { registerDetachedDocumentCleanup } from "../reader/detached-window.js";
import { onActiveHostChange } from "../shared/active-host.js";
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

  function reset(): void {
    if (!visibilityObserver) {
      observerDoc = null;
      return;
    }
    try {
      visibilityObserver.disconnect();
    } catch {
    }
    visibilityObserver = null;
    observerDoc = null;
  }

  const handleHostChange = (): void => {
    reset();
  };

  onActiveHostChange(handleHostChange);

  registerDetachedDocumentCleanup((targetDoc) => {
    if (observerDoc === targetDoc) {
      reset();
    }
  });

  function observe(block: Element): void {
    onActiveHostChange(handleHostChange);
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
      visibilityObserver = new Obs((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          visibilityObserver?.unobserve(entry.target);
          onVisible(entry.target);
        }
      });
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
