import { onActiveHostChange, registerDetachedDocumentCleanup } from "../shared/active-host.js";
import { isElementNode, resolveNodeDocument, resolveNodeWindow } from "../shared/cross-doc.js";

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

function isElementInViewport(block: Element): boolean {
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

export function createBlockViewportHydrator(
  attribute: string,
  render: (root: ParentNode, force: boolean) => void
) {
  const selector = `[${attribute}]`;
  let observer: IntersectionObserver | null = null;
  let observerDoc: Document | null = null;
  let stopDocumentWatch: (() => void) | undefined;

  function disconnect(): void {
    stopDocumentWatch?.();
    stopDocumentWatch = undefined;
    try {
      observer?.disconnect();
    } catch {
    }
    observer = null;
    observerDoc = null;
  }

  function observe(block: Element, Obs: typeof IntersectionObserver): void {
    const doc = resolveNodeDocument(block);
    if (observer && observerDoc !== doc) disconnect();
    if (!observer) {
      observerDoc = doc;
      stopDocumentWatch = registerDetachedDocumentCleanup((targetDoc) => {
        if (targetDoc === doc) disconnect();
      });
      const current = new Obs((entries) => {
        if (observer !== current) return;
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          current.unobserve(entry.target);
          if (entry.target.isConnected && entry.target.ownerDocument === doc && entry.target.getAttribute(attribute) === "pending") {
            render(entry.target, false);
          }
        }
      }, { rootMargin: "120px 0px" });
      observer = current;
    }
    observer.observe(block);
  }

  function hydrate(root: ParentNode | null | undefined, { force = false }: { force?: boolean } = {}): void {
    if (!root) return;
    const rootBlock = isElementNode(root) && root.matches(selector) ? root : null;
    const blocks = root.querySelectorAll(selector);
    if (!rootBlock && !blocks.length) return;

    const Obs = resolveIntersectionObserver(root);
    if (force || typeof Obs !== "function") {
      render(root, force);
      return;
    }

    const visible: Element[] = [];
    const schedule = (block: Element) => {
      if (block.getAttribute(attribute) !== "pending") return;
      if (isElementInViewport(block)) visible.push(block);
      else observe(block, Obs);
    };
    if (rootBlock) schedule(rootBlock);
    blocks.forEach(schedule);
    for (const block of visible) render(block, false);
  }

  function onHostChange({ doc }: { doc: Document }): void {
    disconnect();
    hydrate(doc);
  }
  let stopHostWatch = onActiveHostChange(onHostChange);
  function reset(): void {
    disconnect();
    stopHostWatch();
    stopHostWatch = onActiveHostChange(onHostChange);
  }

  return { hydrate, reset };
}
