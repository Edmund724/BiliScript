import type { PlayerAdvanceResult } from "../shared/player-bridge.js";
import type { SiteId } from "@biliscript/reader/shared/site";
import { BILI_HOST_SELECTORS } from "../bilibili/host-selectors.js";

const YOUTUBE_NEXT_BUTTON_SELECTORS = [
  ".ytp-next-button"
] as const;

export interface FindNextVideoButtonOptions {
  readonly preferredHost?: HTMLElement | null;
}

export function isUsableNextVideoButton(element: HTMLElement, site: SiteId = "bilibili"): boolean {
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
  if (site === "youtube" && element.tagName.toUpperCase() === "A") {
    const href = (element.getAttribute("href") || "").trim();
    if (!href || href === "#") {
      return false;
    }
  }
  return true;
}

function hasPlayerContainer(doc: Document, site: SiteId): boolean {
  if (site === "youtube") {
    return Boolean(doc.querySelector("#movie_player, .html5-video-player"));
  }
  for (const selector of BILI_HOST_SELECTORS.playerContainers) {
    if (doc.querySelector(selector)) {
      return true;
    }
  }
  return false;
}

export function findNextVideoButton(
  doc: Document | null,
  site: SiteId = "bilibili",
  options?: FindNextVideoButtonOptions
): HTMLElement | null {
  if (!doc) {
    return null;
  }
  if (site === "youtube") {
    for (const selector of YOUTUBE_NEXT_BUTTON_SELECTORS) {
      const candidates = Array.from(doc.querySelectorAll<HTMLElement>(selector));
      for (const candidate of candidates) {
        if (isUsableNextVideoButton(candidate, site)) {
          return candidate;
        }
      }
    }
    return null;
  }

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
  pushUnique(options?.preferredHost);
  for (const rootSelector of BILI_HOST_SELECTORS.playerContainers) {
    pushUnique(doc.querySelector(rootSelector));
  }
  pushUnique(doc);

  for (const root of roots) {
    for (const selector of BILI_HOST_SELECTORS.playerNextButtons) {
      const candidates = Array.from(root.querySelectorAll<HTMLElement>(selector));
      for (const candidate of candidates) {
        if (isUsableNextVideoButton(candidate, site)) {
          return candidate;
        }
      }
    }
  }
  return null;
}

export function canAdvanceToNextVideo(doc: Document | null, site: SiteId = "bilibili"): boolean {
  return findNextVideoButton(doc, site) !== null;
}

export function advanceToNextVideo(
  doc: Document | null,
  site: SiteId = "bilibili"
): PlayerAdvanceResult {
  if (!doc) {
    return { triggered: false, reason: "player-unavailable" };
  }
  const button = findNextVideoButton(doc, site);
  if (!button) {
    return {
      triggered: false,
      reason: hasPlayerContainer(doc, site) ? "no-next-button" : "player-unavailable"
    };
  }
  button.click();
  return { triggered: true };
}
