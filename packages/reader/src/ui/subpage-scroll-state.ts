import { registerDetachedDocumentCleanup } from "../shared/active-host.js";
import { isHtmlElement, safeRemoveListener } from "../shared/cross-doc.js";

export interface SubpageScrollStateOptions {
  target?: HTMLElement;
  attribute?: string;
  extraAttributes?: readonly string[];
  threshold?: number;
}

export interface SubpageScrollStateController {
  sync(): void;
  reset(): void;
  destroy(): void;
}

const DEFAULT_SCROLL_ATTRIBUTE = "data-biliscript-scrolled";
const SCROLL_LISTENER_OPTIONS: AddEventListenerOptions = { passive: true };

function resolveAttributes(options?: SubpageScrollStateOptions): readonly string[] {
  const primary = options?.attribute?.trim() || DEFAULT_SCROLL_ATTRIBUTE;
  const extras = options?.extraAttributes ?? [];
  const seen = new Set<string>([primary]);
  const attrs: string[] = [primary];
  for (const raw of extras) {
    const attr = raw.trim();
    if (!attr || seen.has(attr)) {
      continue;
    }
    seen.add(attr);
    attrs.push(attr);
  }
  return attrs;
}

function readScrollOffset(source: HTMLElement | Window): number {
  try {
    if (isHtmlElement(source)) {
      return Number.isFinite(source.scrollTop) ? source.scrollTop : 0;
    }
    if (typeof source.scrollY === "number" && Number.isFinite(source.scrollY)) {
      return source.scrollY;
    }
    if (typeof source.pageYOffset === "number" && Number.isFinite(source.pageYOffset)) {
      return source.pageYOffset;
    }
    const docEl = source.document?.documentElement;
    if (docEl && typeof docEl.scrollTop === "number" && Number.isFinite(docEl.scrollTop)) {
      return docEl.scrollTop;
    }
  } catch {
  }
  return 0;
}

function resolveDefaultTarget(source: HTMLElement | Window): HTMLElement | null {
  if (isHtmlElement(source)) {
    return source;
  }
  try {
    const docEl = source.document?.documentElement;
    return isHtmlElement(docEl) ? docEl : null;
  } catch {
    return null;
  }
}

function belongsToDocument(
  source: HTMLElement | Window | null,
  target: HTMLElement | null,
  doc: Document
): boolean {
  try {
    if (source) {
      if (isHtmlElement(source)) {
        if (source.ownerDocument === doc) {
          return true;
        }
      } else if (source.document === doc) {
        return true;
      }
    }
  } catch {
    return true;
  }
  try {
    if (target && target.ownerDocument === doc) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

export function bindSubpageScrollState(
  scrollSource: HTMLElement | Window,
  options?: SubpageScrollStateOptions
): SubpageScrollStateController {
  const attributes = resolveAttributes(options);
  const threshold =
    typeof options?.threshold === "number" && Number.isFinite(options.threshold) && options.threshold >= 0
      ? options.threshold
      : 0;

  let sourceRef: HTMLElement | Window | null = scrollSource;
  let targetRef: HTMLElement | null = options?.target ?? resolveDefaultTarget(scrollSource);
  let lastScrolled: boolean | null = null;
  let destroyed = false;

  const applyScrolled = (nextScrolled: boolean): void => {
    if (destroyed || !targetRef) {
      return;
    }
    if (lastScrolled === nextScrolled) {
      return;
    }
    lastScrolled = nextScrolled;
    for (const attr of attributes) {
      try {
        if (nextScrolled) {
          if (targetRef.getAttribute(attr) !== "1") {
            targetRef.setAttribute(attr, "1");
          }
        } else if (targetRef.hasAttribute(attr)) {
          targetRef.removeAttribute(attr);
        }
      } catch {
      }
    }
  };

  const sync = (): void => {
    if (destroyed || !sourceRef) {
      return;
    }
    const nextScrolled = readScrollOffset(sourceRef) > threshold;
    applyScrolled(nextScrolled);
  };

  const reset = (): void => {
    if (destroyed) {
      return;
    }
    applyScrolled(false);
  };

  const onScroll = (): void => {
    sync();
  };

  let stopDocCleanup: (() => void) | null = null;

  const destroy = (): void => {
    if (destroyed) {
      return;
    }
    applyScrolled(false);
    destroyed = true;
    const source = sourceRef;
    sourceRef = null;
    targetRef = null;
    lastScrolled = null;
    safeRemoveListener(source, "scroll", onScroll, SCROLL_LISTENER_OPTIONS);
    stopDocCleanup?.();
    stopDocCleanup = null;
  };

  try {
    sourceRef.addEventListener("scroll", onScroll, SCROLL_LISTENER_OPTIONS);
  } catch {
  }

  stopDocCleanup = registerDetachedDocumentCleanup((targetDoc) => {
    if (destroyed) {
      return;
    }
    if (belongsToDocument(sourceRef, targetRef, targetDoc)) {
      destroy();
    }
  });

  sync();

  return {
    sync,
    reset,
    destroy
  };
}
