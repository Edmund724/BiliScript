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

const DEFAULT_ATTR = "data-biliscript-scrolled";
const PASSIVE: AddEventListenerOptions = { passive: true };

function readScrollOffset(source: HTMLElement | Window): number {
  try {
    const val = isHtmlElement(source)
      ? source.scrollTop
      : typeof source.scrollY === "number" && Number.isFinite(source.scrollY)
        ? source.scrollY
        : typeof source.pageYOffset === "number" && Number.isFinite(source.pageYOffset)
          ? source.pageYOffset
          : source.document?.documentElement?.scrollTop;
    return typeof val === "number" && Number.isFinite(val) ? val : 0;
  } catch {
    return 0;
  }
}

function belongsToDocument(
  source: HTMLElement | Window | null,
  target: HTMLElement | null,
  doc: Document
): boolean {
  try {
    if (source && (isHtmlElement(source) ? source.ownerDocument === doc : source.document === doc)) {
      return true;
    }
  } catch {
    return true;
  }
  try {
    return Boolean(target && target.ownerDocument === doc);
  } catch {
    return true;
  }
}

export function bindSubpageScrollState(
  scrollSource: HTMLElement | Window,
  options?: SubpageScrollStateOptions
): SubpageScrollStateController {
  const primary = options?.attribute?.trim() || DEFAULT_ATTR;
  const attrs = [primary];
  for (const raw of options?.extraAttributes ?? []) {
    const attr = raw.trim();
    if (attr && !attrs.includes(attr)) attrs.push(attr);
  }
  const threshold =
    typeof options?.threshold === "number" && Number.isFinite(options.threshold) && options.threshold >= 0
      ? options.threshold
      : 0;

  let sourceRef: HTMLElement | Window | null = scrollSource;
  let targetRef: HTMLElement | null = null;
  if (options?.target) {
    targetRef = options.target;
  } else if (isHtmlElement(scrollSource)) {
    targetRef = scrollSource;
  } else {
    try {
      const docEl = scrollSource.document?.documentElement;
      targetRef = isHtmlElement(docEl) ? docEl : null;
    } catch {
      targetRef = null;
    }
  }
  let lastScrolled: boolean | null = null;
  let destroyed = false;

  const applyScrolled = (next: boolean): void => {
    if (destroyed || !targetRef || lastScrolled === next) return;
    lastScrolled = next;
    for (const attr of attrs) {
      try {
        if (next) {
          if (targetRef.getAttribute(attr) !== "1") targetRef.setAttribute(attr, "1");
        } else if (targetRef.hasAttribute(attr)) {
          targetRef.removeAttribute(attr);
        }
      } catch {}
    }
  };

  const sync = (): void => {
    if (!destroyed && sourceRef) applyScrolled(readScrollOffset(sourceRef) > threshold);
  };

  const reset = (): void => {
    if (!destroyed) applyScrolled(false);
  };

  let stopDocCleanup: (() => void) | null = null;

  const destroy = (): void => {
    if (destroyed) return;
    applyScrolled(false);
    destroyed = true;
    const source = sourceRef;
    sourceRef = null;
    targetRef = null;
    lastScrolled = null;
    safeRemoveListener(source, "scroll", sync, PASSIVE);
    stopDocCleanup?.();
    stopDocCleanup = null;
  };

  try {
    sourceRef.addEventListener("scroll", sync, PASSIVE);
  } catch {}

  stopDocCleanup = registerDetachedDocumentCleanup((targetDoc) => {
    if (!destroyed && belongsToDocument(sourceRef, targetRef, targetDoc)) destroy();
  });

  sync();
  return { sync, reset, destroy };
}
