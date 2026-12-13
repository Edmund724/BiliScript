import { isPlayerFullscreen } from "../bilibili/fullscreen.js";
import { isSupportedBilibiliPage } from "../bilibili/video-id-shared.js";
import { CUSTOM_PANEL_WIDTH_STORAGE_MIN } from "@biliscript/core/settings/validators";
import { detectSiteFromUrl } from "@biliscript/reader/shared/site";
import {
  isYoutubeSplitFullscreen,
  isYoutubeSplitLayoutEligible
} from "../youtube/split-layout.js";
import type {
  PanelResizePreviewState,
  PanelResizeSessionEndKind
} from "./panel-resize.js";

export const SPLIT_PANEL_DEFAULT_WIDTH = 420;
const SPLIT_PANEL_MIN_WIDTH = CUSTOM_PANEL_WIDTH_STORAGE_MIN;
const SPLIT_PANEL_MAX_WIDTH = 900;
const SPLIT_PAGE_MIN_WIDTH = 860;
const SPLIT_VIEWPORT_MIN_WIDTH = SPLIT_PAGE_MIN_WIDTH + SPLIT_PANEL_MIN_WIDTH;
const SPLIT_PAGE_COMPACT_MAX_WIDTH = 1366;
const SPLIT_PAGE_TIGHT_MAX_WIDTH = 1279;
const SPLIT_PAGE_NARROW_MAX_WIDTH = 1059;

export const SPLIT_ROOT_ATTR = "data-biliscript-split-layout";
export const SPLIT_SITE_ATTR = "data-biliscript-split-site";
export const SPLIT_PAGE_TIER_ATTR = "data-biliscript-split-page-tier";
export const SPLIT_VIEW_ATTR = "data-biliscript-script-split";
export const SPLIT_WIDTH_VAR = "--biliscript-split-width";
export const SPLIT_SCROLLBAR_WIDTH_VAR = "--biliscript-split-scrollbar-width";

export type SplitLayoutSite = "bilibili" | "youtube";
type SplitPageTier = "compact" | "tight" | "narrow";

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
  doc?: Document | undefined;
}

export interface SplitLayoutResolution {
  active: boolean;
  site: SplitLayoutSite | null;
  width: number;
  maxWidth: number;
}

export interface SplitLayoutApplyOptions {
  notifyResize?: boolean | undefined;
  doc?: Document | undefined;
  beforeApply?: ((resolution: SplitLayoutResolution) => void) | undefined;
}

export interface SplitLayoutResizeConstraints {
  minWidth: number;
  maxWidth: number;
  snapWidth: number | null;
}

export interface SplitLayoutController {
  sync(
    ctx: SplitLayoutEvaluationContext,
    settings: SplitLayoutWidthSettings | null | undefined,
    readingView: HTMLElement | null,
    options?: SplitLayoutApplyOptions
  ): SplitLayoutResolution;
  getResizeConstraints(ctx: SplitLayoutEvaluationContext): SplitLayoutResizeConstraints | null;
  previewDrag(
    ctx: SplitLayoutEvaluationContext,
    settings: SplitLayoutWidthSettings | null | undefined,
    readingView: HTMLElement | null,
    preview: PanelResizePreviewState
  ): boolean;
  endDrag(
    ctx: SplitLayoutEvaluationContext,
    settings: SplitLayoutWidthSettings | null | undefined,
    readingView: HTMLElement | null,
    kind: PanelResizeSessionEndKind,
    moved: boolean
  ): boolean;
  clear(readingView?: HTMLElement | null, options?: SplitLayoutApplyOptions): boolean;
}

let dispatchingSyntheticResize = false;

function defaultDocument(): Document | undefined {
  return typeof document !== "undefined" ? document : undefined;
}

function defaultHref(): string {
  return typeof location !== "undefined" ? location.href : "";
}

function resolveSplitLayoutSite(url: string = defaultHref()): SplitLayoutSite | null {
  if (detectSiteFromUrl(url) === "youtube") {
    return isYoutubeSplitLayoutEligible(url) ? "youtube" : null;
  }
  return isSupportedBilibiliPage(url) ? "bilibili" : null;
}

function isSplitLayoutFullscreen(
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

function getSplitPanelMaxWidth(viewportWidth: number): number {
  const available = Math.round(viewportWidth - SPLIT_PAGE_MIN_WIDTH);
  return Math.max(SPLIT_PANEL_MIN_WIDTH, Math.min(SPLIT_PANEL_MAX_WIDTH, available));
}

function clampSplitPanelWidth(rawWidth: number, viewportWidth: number): number {
  const maxWidth = getSplitPanelMaxWidth(viewportWidth);
  return Math.max(SPLIT_PANEL_MIN_WIDTH, Math.min(maxWidth, Math.round(rawWidth)));
}

function resolveSplitPanelWidth(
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

function evaluateSplitLayout(
  ctx: SplitLayoutEvaluationContext,
  settings?: SplitLayoutWidthSettings | null,
  docOverride?: Document
): SplitLayoutResolution {
  const maxWidth = getSplitPanelMaxWidth(ctx.viewportWidth);
  if (!ctx.enabled || !ctx.open || ctx.detached || ctx.viewportWidth < SPLIT_VIEWPORT_MIN_WIDTH) {
    return { active: false, site: null, width: 0, maxWidth };
  }
  const site = resolveSplitLayoutSite(ctx.url);
  if (!site || isSplitLayoutFullscreen(site, docOverride ?? ctx.doc ?? defaultDocument())) {
    return { active: false, site: null, width: 0, maxWidth };
  }
  return {
    active: true,
    site,
    width: resolveSplitPanelWidth(ctx.viewportWidth, settings),
    maxWidth
  };
}

export function isSyntheticSplitResize(): boolean {
  return dispatchingSyntheticResize;
}

function dispatchSplitLayoutResize(doc?: Document): void {
  const win = doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
  if (!win || dispatchingSyntheticResize) {
    return;
  }
  dispatchingSyntheticResize = true;
  try {
    win.dispatchEvent(new Event("resize"));
  } finally {
    dispatchingSyntheticResize = false;
  }
}

function resolveSplitPageTier(pageWidth: number): SplitPageTier | null {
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

function syncSplitPageTierAttr(root: HTMLElement, pageWidth: number | null): void {
  const nextTier = pageWidth === null ? null : resolveSplitPageTier(pageWidth);
  const prevTier = root.getAttribute(SPLIT_PAGE_TIER_ATTR);
  if (nextTier) {
    if (prevTier !== nextTier) {
      root.setAttribute(SPLIT_PAGE_TIER_ATTR, nextTier);
    }
    return;
  }
  if (prevTier !== null) {
    root.removeAttribute(SPLIT_PAGE_TIER_ATTR);
  }
}

function applySplitDom(
  readingView: HTMLElement,
  width: number,
  site: SplitLayoutSite,
  options: SplitLayoutApplyOptions & { allowSubMinWidth?: boolean } = {}
): void {
  const doc = options.doc ?? readingView.ownerDocument ?? defaultDocument();
  const root = doc?.documentElement;
  if (!root || !Number.isFinite(width)) {
    return;
  }
  const minWidth = options.allowSubMinWidth ? 0 : SPLIT_PANEL_MIN_WIDTH;
  const rounded = Math.max(minWidth, Math.round(width));
  const widthCss = `${rounded}px`;
  const scrollbarWidthCss = `${resolveSplitScrollbarWidth(root)}px`;
  const pageWidth = resolveSplitPageWidth(root, rounded);
  const wasActive = root.getAttribute(SPLIT_ROOT_ATTR) === "1";

  if (!wasActive) {
    root.setAttribute(SPLIT_ROOT_ATTR, "1");
  }
  if (root.getAttribute(SPLIT_SITE_ATTR) !== site) {
    root.setAttribute(SPLIT_SITE_ATTR, site);
  }
  if (root.style.getPropertyValue(SPLIT_WIDTH_VAR) !== widthCss) {
    root.style.setProperty(SPLIT_WIDTH_VAR, widthCss);
  }
  if (root.style.getPropertyValue(SPLIT_SCROLLBAR_WIDTH_VAR) !== scrollbarWidthCss) {
    root.style.setProperty(SPLIT_SCROLLBAR_WIDTH_VAR, scrollbarWidthCss);
  }
  syncSplitPageTierAttr(root, pageWidth);
  if (readingView.getAttribute(SPLIT_VIEW_ATTR) !== "1") {
    readingView.setAttribute(SPLIT_VIEW_ATTR, "1");
  }

  if (!wasActive && options.notifyResize !== false) {
    dispatchSplitLayoutResize(doc);
  }
}

function releasePageSqueeze(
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
    dispatchSplitLayoutResize(doc);
  }
  return wasActive;
}

export function createSplitLayoutController(): SplitLayoutController {
  let dragPreview: PanelResizePreviewState | null = null;
  let pendingDragClose = false;

  const clear = (
    readingView?: HTMLElement | null,
    options: SplitLayoutApplyOptions = {}
  ): boolean => {
    dragPreview = null;
    pendingDragClose = false;
    readingView?.removeAttribute(SPLIT_VIEW_ATTR);
    const doc = options.doc ?? readingView?.ownerDocument ?? defaultDocument();
    return releasePageSqueeze(doc, options);
  };

  return {
    sync(ctx, settings, readingView, options = {}) {
      const doc = options.doc ?? ctx.doc ?? readingView?.ownerDocument ?? defaultDocument();
      const resolution = evaluateSplitLayout(ctx, settings, doc);
      if (!resolution.active || !resolution.site) {
        clear(readingView, { ...options, doc });
        return resolution;
      }
      if (!readingView) {
        return resolution;
      }
      options.beforeApply?.(resolution);
      if (pendingDragClose || dragPreview?.collapsed) {
        if (readingView.getAttribute(SPLIT_VIEW_ATTR) !== "1") {
          readingView.setAttribute(SPLIT_VIEW_ATTR, "1");
        }
        return resolution;
      }
      if (dragPreview) {
        const previewWidth = Math.max(0, resolution.width - dragPreview.shiftPx);
        applySplitDom(readingView, previewWidth, resolution.site, {
          ...options,
          doc,
          notifyResize: false,
          allowSubMinWidth: true
        });
        return resolution;
      }
      applySplitDom(readingView, resolution.width, resolution.site, {
        ...options,
        doc
      });
      return resolution;
    },

    getResizeConstraints(ctx) {
      const resolution = evaluateSplitLayout(ctx);
      if (!resolution.active) {
        return null;
      }
      return {
        minWidth: SPLIT_PANEL_MIN_WIDTH,
        maxWidth: resolution.maxWidth,
        snapWidth:
          SPLIT_PANEL_DEFAULT_WIDTH <= resolution.maxWidth ? SPLIT_PANEL_DEFAULT_WIDTH : null
      };
    },

    previewDrag(ctx, settings, readingView, preview) {
      const doc = ctx.doc ?? readingView?.ownerDocument ?? defaultDocument();
      const resolution = evaluateSplitLayout(ctx, settings, doc);
      if (!resolution.active || !resolution.site) {
        if (dragPreview) {
          clear(readingView, { doc });
        }
        return false;
      }
      if (!readingView) {
        return false;
      }
      dragPreview = preview;
      if (preview.collapsed) {
        releasePageSqueeze(doc, { notifyResize: false });
        return true;
      }
      const effectiveWidth = preview.width - preview.shiftPx;
      applySplitDom(readingView, effectiveWidth, resolution.site, {
        doc,
        notifyResize: false,
        allowSubMinWidth: true
      });
      return true;
    },

    endDrag(ctx, settings, readingView, kind, moved) {
      const wasSplitDrag = dragPreview !== null;
      dragPreview = null;
      if (!wasSplitDrag) {
        return false;
      }
      const doc = ctx.doc ?? readingView?.ownerDocument ?? defaultDocument();
      if (kind === "close") {
        pendingDragClose = true;
        releasePageSqueeze(doc, { notifyResize: false });
        if (moved) {
          dispatchSplitLayoutResize(doc);
        }
        return true;
      }
      if (!moved) {
        return true;
      }
      const resolution = evaluateSplitLayout(ctx, settings, doc);
      if (readingView && resolution.active && resolution.site) {
        applySplitDom(readingView, resolution.width, resolution.site, {
          doc,
          notifyResize: false
        });
      } else {
        clear(readingView, { doc, notifyResize: false });
      }
      dispatchSplitLayoutResize(doc);
      return true;
    },

    clear
  };
}
