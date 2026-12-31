import { BILI_HOST_SELECTORS } from "../bilibili/host-selectors.js";

function isUsableNextVideoButton(element: HTMLElement): boolean {
  if (!element.isConnected || element.hidden || element.closest("[data-biliscript-extension-node]")) {
    return false;
  }
  if (element.style.display === "none") {
    return false;
  }
  const view = element.ownerDocument?.defaultView;
  if (view && typeof view.getComputedStyle === "function") {
    const style = view.getComputedStyle(element);
    if (style.display === "none") {
      return false;
    }
  }
  if (
    element.hasAttribute("disabled") ||
    element.getAttribute("aria-disabled") === "true" ||
    element.getAttribute("data-disabled") === "true" ||
    element.classList.contains("bpx-state-disabled") ||
    element.classList.contains("bpx-state-hide") ||
    element.classList.contains("disabled") ||
    element.classList.contains("is-disabled")
  ) {
    return false;
  }
  return true;
}

export function findNextVideoButton(
  doc: Document,
  preferredHost?: HTMLElement | null
): HTMLElement | null {
  const roots: ParentNode[] = [];
  const pushUnique = (node: ParentNode | null | undefined): void => {
    if (node && !roots.includes(node)) {
      roots.push(node);
    }
  };
  const fullscreenEl = doc.fullscreenElement;
  if (fullscreenEl instanceof HTMLElement) {
    pushUnique(fullscreenEl);
  }
  pushUnique(preferredHost);
  for (const rootSelector of BILI_HOST_SELECTORS.playerContainers) {
    pushUnique(doc.querySelector(rootSelector));
  }
  pushUnique(doc);

  for (const root of roots) {
    for (const selector of BILI_HOST_SELECTORS.playerNextButtons) {
      const candidates = Array.from(root.querySelectorAll<HTMLElement>(selector));
      for (const candidate of candidates) {
        if (isUsableNextVideoButton(candidate)) {
          return candidate;
        }
      }
    }
  }
  return null;
}
