import type { PlayerAdvanceResult } from "@biliscript/reader";
import type { SiteId } from "@biliscript/reader/shared/site";
import { BILI_HOST_SELECTORS } from "../bilibili/host-selectors.js";

const BILI_NEXT_BUTTON_SELECTORS = [
  ...BILI_HOST_SELECTORS.playerNextButtons,
  `${BILI_HOST_SELECTORS.playerControlWrap} [aria-label="下一个"]`
] as const;

const YOUTUBE_NEXT_BUTTON_SELECTORS = [
  ".ytp-next-button"
] as const;

function isUsableNextButton(element: HTMLElement, site: SiteId): boolean {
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

export function findNextVideoButton(doc: Document | null, site: SiteId = "bilibili"): HTMLElement | null {
  if (!doc) {
    return null;
  }
  if (site === "youtube") {
    for (const selector of YOUTUBE_NEXT_BUTTON_SELECTORS) {
      const candidates = Array.from(doc.querySelectorAll<HTMLElement>(selector));
      for (const candidate of candidates) {
        if (isUsableNextButton(candidate, site)) {
          return candidate;
        }
      }
    }
    return null;
  }

  const roots: ParentNode[] = [];
  for (const rootSelector of BILI_HOST_SELECTORS.playerContainers) {
    const host = doc.querySelector(rootSelector);
    if (host) {
      roots.push(host);
    }
  }
  roots.push(doc);

  for (const root of roots) {
    for (const selector of BILI_NEXT_BUTTON_SELECTORS) {
      const candidates = Array.from(root.querySelectorAll<HTMLElement>(selector));
      for (const candidate of candidates) {
        if (isUsableNextButton(candidate, site)) {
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
