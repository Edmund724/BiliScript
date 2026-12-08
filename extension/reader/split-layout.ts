import { isPlayerFullscreen } from "../bilibili/fullscreen.js";
import { isSupportedBilibiliPage } from "../bilibili/video-id-shared.js";
import { CUSTOM_PANEL_WIDTH_STORAGE_MIN } from "../core/validators.js";
import { detectSiteFromUrl } from "../shared/site.js";
import {
  isYoutubeSplitFullscreen,
  isYoutubeSplitLayoutEligible
} from "../youtube/split-layout.js";

export const SPLIT_PANEL_DEFAULT_WIDTH = 420;
export const SPLIT_PANEL_MIN_WIDTH = CUSTOM_PANEL_WIDTH_STORAGE_MIN;
export const SPLIT_PANEL_MAX_WIDTH = 900;
export const SPLIT_PAGE_MIN_WIDTH = 860;
export const SPLIT_VIEWPORT_MIN_WIDTH = SPLIT_PAGE_MIN_WIDTH + SPLIT_PANEL_MIN_WIDTH;
export const SPLIT_PAGE_COMPACT_MAX_WIDTH = 1366;
export const SPLIT_PAGE_TIGHT_MAX_WIDTH = 1279;
export const SPLIT_PAGE_NARROW_MAX_WIDTH = 1059;

export const SPLIT_ROOT_ATTR = "data-biliscript-split-layout";
export const SPLIT_SITE_ATTR = "data-biliscript-split-site";
export const SPLIT_PAGE_TIER_ATTR = "data-biliscript-split-page-tier";
export const SPLIT_VIEW_ATTR = "data-biliscript-script-split";
export const SPLIT_WIDTH_VAR = "--biliscript-split-width";
export const SPLIT_SCROLLBAR_WIDTH_VAR = "--biliscript-split-scrollbar-width";

export type SplitLayoutSite = "bilibili" | "youtube";
export type SplitPageTier = "compact" | "tight" | "narrow";

export interface SplitLayoutWidthSettings {
  customPanelWidthEnabled?: boolean;
  customPanelWidth?: number;
}

export interface SplitLayoutEvaluationContext {
  enabled: boolean;
  viewportWidth: number;
  url: string;
  detached: boolean;
  open: boolean;
  doc?: Document;
}

export interface SplitLayoutResolution {
  active: boolean;
  site: SplitLayoutSite | null;
  width: number;
  maxWidth: number;
}

export interface SplitLayoutApplyOptions {
  notifyResize?: boolean;
  doc?: Document;
}

let dispatchingSyntheticResize = false;

function defaultDocument(): Document | undefined {
  return typeof document !== "undefined" ? document : undefined;
}

function defaultHref(): string {
  return typeof location !== "undefined" ? location.href : "";
}

export function resolveSplitLayoutSite(url: string = defaultHref()): SplitLayoutSite | null {
  if (detectSiteFromUrl(url) === "youtube") {
    return isYoutubeSplitLayoutEligible(url) ? "youtube" : null;
  }
  return isSupportedBilibiliPage(url) ? "bilibili" : null;
}

export function isSplitLayoutFullscreen(
  site: SplitLayoutSite,
  doc: Document | undefined = defaultDocument()
): boolean {
  if (!doc) {
    return false;
  }
  if (site === "youtube") {
    return isYoutubeSplitFullscreen(doc);
  }
  if (doc.fullscreenElement) {
    return true;
  }
  return isPlayerFullscreen();
}

export function getSplitPanelMaxWidth(viewportWidth: number): number {
  const available = Math.round(viewportWidth - SPLIT_PAGE_MIN_WIDTH);
  return Math.max(SPLIT_PANEL_MIN_WIDTH, Math.min(SPLIT_PANEL_MAX_WIDTH, available));
}

export function clampSplitPanelWidth(rawWidth: number, viewportWidth: number): number {
  const maxWidth = getSplitPanelMaxWidth(viewportWidth);
  return Math.max(SPLIT_PANEL_MIN_WIDTH, Math.min(maxWidth, Math.round(rawWidth)));
}

export function resolveSplitPanelWidth(
  viewportWidth: number,
  settings?: SplitLayoutWidthSettings | null
): number {
  const customEnabled = settings?.customPanelWidthEnabled === true;
  const customRaw = Number(settings?.customPanelWidth);
  const desired =
    customEnabled && Number.isFinite(customRaw) && customRaw > 0
      ? customRaw
      : SPLIT_PANEL_DEFAULT_WIDTH;
  return clampSplitPanelWidth(desired, viewportWidth);
}

export function evaluateSplitLayout(
  ctx: SplitLayoutEvaluationContext,
  settings?: SplitLayoutWidthSettings | null
): SplitLayoutResolution {
  const maxWidth = getSplitPanelMaxWidth(ctx.viewportWidth);
  if (!ctx.enabled || !ctx.open || ctx.detached || ctx.viewportWidth < SPLIT_VIEWPORT_MIN_WIDTH) {
    return { active: false, site: null, width: 0, maxWidth };
  }
  const site = resolveSplitLayoutSite(ctx.url);
  if (!site || isSplitLayoutFullscreen(site, ctx.doc ?? defaultDocument())) {
    return { active: false, site: null, width: 0, maxWidth };
  }
  return {
    active: true,
    site,
    width: resolveSplitPanelWidth(ctx.viewportWidth, settings),
    maxWidth
  };
}

export function isSplitLayoutApplied(doc: Document | undefined = defaultDocument()): boolean {
  return doc?.documentElement?.getAttribute(SPLIT_ROOT_ATTR) === "1";
}

export function isSyntheticSplitResize(): boolean {
  return dispatchingSyntheticResize;
}

export function dispatchSplitLayoutResize(): void {
  if (typeof window === "undefined" || dispatchingSyntheticResize) {
    return;
  }
  dispatchingSyntheticResize = true;
  try {
    window.dispatchEvent(new Event("resize"));
  } finally {
    dispatchingSyntheticResize = false;
  }
}

export function resolveSplitPageTier(pageWidth: number): SplitPageTier | null {
  if (!Number.isFinite(pageWidth) || pageWidth <= 0) {
    return null;
  }
  if (pageWidth <= SPLIT_PAGE_NARROW_MAX_WIDTH) {
    return "narrow";
  }
  if (pageWidth <= SPLIT_PAGE_TIGHT_MAX_WIDTH) {
    return "tight";
  }
  if (pageWidth <= SPLIT_PAGE_COMPACT_MAX_WIDTH) {
    return "compact";
  }
  return null;
}

function resolveSplitPageWidth(root: HTMLElement, splitWidth: number): number | null {
  const win = root.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  const viewportWidth = root.clientWidth || win?.innerWidth || 0;
  if (viewportWidth > splitWidth) {
    return Math.round(viewportWidth - splitWidth);
  }
  return null;
}

function resolveSplitScrollbarWidth(root: HTMLElement): number {
  const win = root.ownerDocument?.defaultView ?? (typeof window !== "undefined" ? window : null);
  if (!win || root.clientWidth <= 0) {
    return 0;
  }
  const diff = win.innerWidth - root.clientWidth;
  return Number.isFinite(diff) && diff > 0 ? Math.round(diff) : 0;
}

function syncSplitPageTierAttr(root: HTMLElement, pageWidth: number | null): boolean {
  const nextTier = pageWidth === null ? null : resolveSplitPageTier(pageWidth);
  const prevTier = root.getAttribute(SPLIT_PAGE_TIER_ATTR);
  if (nextTier) {
    if (prevTier !== nextTier) {
      root.setAttribute(SPLIT_PAGE_TIER_ATTR, nextTier);
      return true;
    }
    return false;
  }
  if (prevTier !== null) {
    root.removeAttribute(SPLIT_PAGE_TIER_ATTR);
    return true;
  }
  return false;
}

export function syncSplitPageWidthPreview(
  width: number,
  doc: Document | undefined = defaultDocument()
): void {
  const root = doc?.documentElement;
  if (!root || root.getAttribute(SPLIT_ROOT_ATTR) !== "1" || !Number.isFinite(width)) {
    return;
  }
  const rounded = Math.max(0, Math.round(width));
  root.style.setProperty(SPLIT_WIDTH_VAR, `${rounded}px`);
  root.style.setProperty(SPLIT_SCROLLBAR_WIDTH_VAR, `${resolveSplitScrollbarWidth(root)}px`);
  const pageWidth = resolveSplitPageWidth(root, rounded);
  syncSplitPageTierAttr(root, pageWidth);
}

export function applySplitLayout(
  readingView: HTMLElement,
  width: number,
  site: SplitLayoutSite,
  options: SplitLayoutApplyOptions = {}
): boolean {
  const doc = options.doc ?? readingView.ownerDocument ?? defaultDocument();
  const root = doc?.documentElement;
  if (!root) {
    return false;
  }
  const rounded = Math.max(SPLIT_PANEL_MIN_WIDTH, Math.round(width));
  const widthCss = `${rounded}px`;
  const scrollbarWidthCss = `${resolveSplitScrollbarWidth(root)}px`;
  const pageWidth = resolveSplitPageWidth(root, rounded);
  const wasActive = root.getAttribute(SPLIT_ROOT_ATTR) === "1";
  const prevSite = root.getAttribute(SPLIT_SITE_ATTR);
  const prevWidth = root.style.getPropertyValue(SPLIT_WIDTH_VAR);
  const prevScrollbarWidth = root.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR);
  const prevViewAttr = readingView.getAttribute(SPLIT_VIEW_ATTR);

  if (!wasActive) {
    root.setAttribute(SPLIT_ROOT_ATTR, "1");
  }
  if (prevSite !== site) {
    root.setAttribute(SPLIT_SITE_ATTR, site);
  }
  if (prevWidth !== widthCss) {
    root.style.setProperty(SPLIT_WIDTH_VAR, widthCss);
  }
  if (prevScrollbarWidth !== scrollbarWidthCss) {
    root.style.setProperty(SPLIT_SCROLLBAR_WIDTH_VAR, scrollbarWidthCss);
  }
  const tierChanged = syncSplitPageTierAttr(root, pageWidth);
  if (prevViewAttr !== "1") {
    readingView.setAttribute(SPLIT_VIEW_ATTR, "1");
  }

  if (!wasActive && options.notifyResize !== false) {
    dispatchSplitLayoutResize();
  }
  return (
    !wasActive ||
    prevSite !== site ||
    prevWidth !== widthCss ||
    prevScrollbarWidth !== scrollbarWidthCss ||
    tierChanged ||
    prevViewAttr !== "1"
  );
}

export function releaseSplitPageSqueeze(
  doc: Document | undefined = defaultDocument(),
  options: SplitLayoutApplyOptions = {}
): boolean {
  const root = doc?.documentElement;
  if (!root) {
    return false;
  }
  const wasActive = root.getAttribute(SPLIT_ROOT_ATTR) === "1";
  root.removeAttribute(SPLIT_ROOT_ATTR);
  root.removeAttribute(SPLIT_SITE_ATTR);
  root.removeAttribute(SPLIT_PAGE_TIER_ATTR);
  root.style.removeProperty(SPLIT_WIDTH_VAR);
  root.style.removeProperty(SPLIT_SCROLLBAR_WIDTH_VAR);
  if (wasActive && options.notifyResize !== false) {
    dispatchSplitLayoutResize();
  }
  return wasActive;
}

export function clearSplitLayout(
  readingView?: HTMLElement | null,
  options: SplitLayoutApplyOptions = {}
): boolean {
  readingView?.removeAttribute(SPLIT_VIEW_ATTR);
  const doc = options.doc ?? readingView?.ownerDocument ?? defaultDocument();
  return releaseSplitPageSqueeze(doc, options);
}
