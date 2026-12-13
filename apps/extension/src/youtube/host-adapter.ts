import {
  extractYoutubeVideoId,
  isYoutubeWatchPage
} from "@biliscript/reader/shared/site";
import { isYoutubeLivePage, isYoutubeShortsPage } from "./broadcast-phase.js";
import { formatLocalDate } from "@biliscript/core/shared/utils";
import type { SitePageMetadata } from "@biliscript/core/shared/video-dto";

export const YOUTUBE_WATCH_FLEXY_SELECTOR = "ytd-watch-flexy";

export const YOUTUBE_SHORTS_ACTIVE_REEL_SELECTOR = "ytd-reel-video-renderer[is-active]";

export const YOUTUBE_SHORTS_ACTION_HOST_SELECTORS = [
  "ytd-reel-video-renderer[is-active] #actions",
  "ytd-reel-video-renderer[is-active] ytd-reel-player-overlay-renderer #actions",
  "ytd-reel-player-overlay-renderer #actions",
  "ytd-shorts #actions"
] as const;

export const YOUTUBE_SHORTS_PLAYER_SELECTORS = [
  "ytd-reel-video-renderer[is-active] #shorts-player",
  "ytd-reel-video-renderer[is-active] .html5-video-player",
  "ytd-shorts #shorts-player",
  "#shorts-player"
] as const;

export const YOUTUBE_ACTION_HOST_SELECTORS = [
  "ytd-watch-flexy #above-the-fold #actions #top-level-buttons-computed",
  "ytd-watch-flexy #actions #top-level-buttons-computed",
  "#above-the-fold #actions #top-level-buttons-computed",
  "#actions #top-level-buttons-computed",
  "ytd-watch-flexy #above-the-fold #actions-inner",
  "ytd-watch-flexy #above-the-fold #actions",
  "ytd-watch-flexy #actions",
  "#above-the-fold #actions-inner",
  "#above-the-fold #actions",
  "ytd-watch-metadata #actions #top-level-buttons-computed",
  "ytd-watch-metadata #actions",
  "#actions",
  "#top-level-buttons-computed"
] as const;

export const YOUTUBE_SECONDARY_SELECTORS = [
  "ytd-watch-flexy #columns #secondary",
  "ytd-watch-flexy #secondary",
  "#columns #secondary",
  "#secondary"
] as const;

export const YOUTUBE_PLAYER_SELECTORS = [
  "ytd-watch-flexy #movie_player",
  "#movie_player",
  "ytd-watch-flexy ytd-player#ytd-player",
  "ytd-watch-flexy ytd-player",
  "ytd-player#ytd-player",
  "ytd-player"
] as const;

export const YOUTUBE_MAIN_VIDEO_SELECTORS = [
  "ytd-watch-flexy #movie_player video.html5-main-video",
  "#movie_player video.html5-main-video",
  "ytd-watch-flexy #movie_player video",
  "#movie_player video",
  "ytd-watch-flexy ytd-player video.html5-main-video",
  "ytd-watch-flexy video.html5-main-video",
  "ytd-watch-flexy video"
] as const;

const YOUTUBE_IGNORED_ANCESTOR_SELECTOR = [
  "ytd-miniplayer",
  ".ytp-miniplayer-ui",
  "ytd-video-preview",
  "#video-preview-container",
  "ytd-thumbnail",
  "ytd-rich-item-renderer",
  "ytd-compact-video-renderer",
  "ytd-grid-video-renderer",
  "ytd-playlist-panel-video-renderer",
  "ytd-reel-video-renderer",
  "ytd-shorts",
  "#shorts-container",
  "[data-biliscript-historical-frame]"
].join(", ");

const YOUTUBE_SHORTS_IGNORED_ANCESTOR_SELECTOR = [
  "ytd-miniplayer",
  ".ytp-miniplayer-ui",
  "ytd-video-preview",
  "#video-preview-container",
  "ytd-thumbnail",
  "ytd-rich-item-renderer",
  "ytd-compact-video-renderer",
  "ytd-grid-video-renderer",
  "ytd-playlist-panel-video-renderer",
  "[data-biliscript-historical-frame]"
].join(", ");

const MIN_YOUTUBE_SECONDARY_WIDTH = 280;
const SHORTS_PANEL_MAX_DEFAULT_WIDTH = 420;
const SHORTS_PANEL_CONTENT_GAP = 16;
const SHORTS_PANEL_RIGHT_GUTTER = 16;
const SHORTS_PANEL_TOP_MIN = 56;
const SHORTS_PANEL_TOP_MAX = 80;

export type YoutubeAnchorSkipReason =
  | "ok"
  | "missing"
  | "hidden"
  | "theater-or-full-bleed"
  | "below-player"
  | "narrow"
  | "out-of-viewport";

export interface YoutubeScriptAnchorResult {
  anchor: HTMLElement | null;
  rect: DOMRect | null;
  reason: YoutubeAnchorSkipReason;
}

export interface RectLike {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

function hasTruthyHtmlAttr(el: Element | null, attr: string): boolean {
  if (!el || !el.hasAttribute(attr)) {
    return false;
  }
  const raw = String(el.getAttribute(attr) ?? "").trim().toLowerCase();
  return raw !== "false" && raw !== "0";
}

function isHiddenOrIgnoredHost(el: HTMLElement, allowMiniplayerCheck = true): boolean {
  if (!el.isConnected) {
    return true;
  }
  if (el.closest("[hidden]")) {
    return true;
  }
  if (
    allowMiniplayerCheck &&
    el.closest(
      "ytd-miniplayer, .ytp-miniplayer-ui, ytd-video-preview, #video-preview-container, ytd-reel-video-renderer, ytd-shorts, #shorts-container"
    )
  ) {
    return true;
  }
  return false;
}

function isElementDisplayed(el: HTMLElement): boolean {
  const view = el.ownerDocument?.defaultView || globalThis.window;
  if (!view || typeof view.getComputedStyle !== "function") {
    return true;
  }
  const style = view.getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden";
}

function queryFirstUsableElement(
  doc: Document,
  selectors: readonly string[],
  requireDisplayed = false
): HTMLElement | null {
  for (const selector of selectors) {
    const matches = Array.from(doc.querySelectorAll<HTMLElement>(selector));
    for (const candidate of matches) {
      if (isHiddenOrIgnoredHost(candidate)) {
        continue;
      }
      if (requireDisplayed && !isElementDisplayed(candidate)) {
        continue;
      }
      return candidate;
    }
  }
  return null;
}

function getDocHref(doc: Document = document): string {
  return String(doc?.location?.href || globalThis.location?.href || "");
}

export function isYoutubeWatchDocument(doc: Document = document): boolean {
  return isYoutubeWatchPage(getDocHref(doc));
}

export function isYoutubeShortsDocument(doc: Document = document): boolean {
  return isYoutubeShortsPage(getDocHref(doc));
}

export function isYoutubeLiveDocument(doc: Document = document): boolean {
  return isYoutubeLivePage(getDocHref(doc));
}

export function findActiveYoutubeShortsReel(doc: Document = document): HTMLElement | null {
  if (!doc) {
    return null;
  }
  const activeReels = Array.from(doc.querySelectorAll<HTMLElement>(YOUTUBE_SHORTS_ACTIVE_REEL_SELECTOR));
  for (const reel of activeReels) {
    if (!reel.isConnected || reel.closest("[hidden]")) {
      continue;
    }
    return reel;
  }

  const targetVideoId = extractYoutubeVideoId(getDocHref(doc));
  const reels = Array.from(doc.querySelectorAll<HTMLElement>("ytd-reel-video-renderer"));
  if (targetVideoId) {
    for (const reel of reels) {
      if (!reel.isConnected || reel.closest("[hidden]")) {
        continue;
      }
      const player = reel.querySelector<HTMLElement & { getVideoData?: () => { video_id?: unknown } | null }>(
        "#shorts-player"
      );
      try {
        if (String(player?.getVideoData?.()?.video_id || "").trim() === targetVideoId) {
          return reel;
        }
      } catch {
      }
    }
  }
  for (const reel of reels) {
    if (!reel.isConnected || reel.closest("[hidden]") || !isElementDisplayed(reel)) {
      continue;
    }
    if (reel.querySelector("#shorts-player")) {
      return reel;
    }
  }
  return null;
}

export function getYoutubeWatchFlexy(doc: Document = document): HTMLElement | null {
  return doc.querySelector<HTMLElement>(YOUTUBE_WATCH_FLEXY_SELECTOR);
}

export function findYoutubeActionHost(doc: Document = document): HTMLElement | null {
  if (!doc) {
    return null;
  }
  if (isYoutubeShortsDocument(doc)) {
    const activeReel = findActiveYoutubeShortsReel(doc);
    if (activeReel) {
      const reelAction = activeReel.querySelector<HTMLElement>("#actions");
      if (reelAction && reelAction.isConnected && !reelAction.closest("[hidden]")) {
        return reelAction;
      }
    }
    for (const selector of YOUTUBE_SHORTS_ACTION_HOST_SELECTORS) {
      const candidate = doc.querySelector<HTMLElement>(selector);
      if (candidate && candidate.isConnected && !candidate.closest("[hidden]")) {
        return candidate;
      }
    }
    return null;
  }
  return queryFirstUsableElement(doc, YOUTUBE_ACTION_HOST_SELECTORS, false);
}

export function findYoutubeSecondaryColumn(doc: Document = document): HTMLElement | null {
  if (!doc || isYoutubeShortsDocument(doc)) {
    return null;
  }
  return queryFirstUsableElement(doc, YOUTUBE_SECONDARY_SELECTORS, false);
}

export function findYoutubePlayerHost(doc: Document = document): HTMLElement | null {
  if (!doc) {
    return null;
  }
  if (isYoutubeShortsDocument(doc)) {
    const activeReel = findActiveYoutubeShortsReel(doc);
    if (activeReel) {
      const player =
        activeReel.querySelector<HTMLElement>("#shorts-player") ||
        activeReel.querySelector<HTMLElement>(".html5-video-player");
      if (player && player.isConnected && !player.closest("[hidden]")) {
        return player;
      }
    }
    for (const selector of YOUTUBE_SHORTS_PLAYER_SELECTORS) {
      const candidate = doc.querySelector<HTMLElement>(selector);
      if (candidate && candidate.isConnected && !candidate.closest("[hidden]")) {
        return candidate;
      }
    }
    return null;
  }
  return queryFirstUsableElement(doc, YOUTUBE_PLAYER_SELECTORS, false);
}

export function isYoutubeTheaterOrFullBleed(doc: Document = document): boolean {
  const flexy = getYoutubeWatchFlexy(doc);
  if (
    hasTruthyHtmlAttr(flexy, "theater") ||
    hasTruthyHtmlAttr(flexy, "full-bleed-player") ||
    hasTruthyHtmlAttr(flexy, "fullscreen")
  ) {
    return true;
  }
  if (doc.fullscreenElement) {
    return true;
  }
  const player = findYoutubePlayerHost(doc);
  return Boolean(player?.classList.contains("ytp-fullscreen"));
}

export function isYoutubeSecondaryBelowPlayer(
  secondaryRect: RectLike | null | undefined,
  playerRect: RectLike | null | undefined
): boolean {
  if (!secondaryRect || !playerRect) {
    return false;
  }
  if (playerRect.height <= 0 || playerRect.bottom <= 0) {
    return false;
  }
  return secondaryRect.top >= playerRect.bottom;
}

function makeSyntheticDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top })
  };
}

export function findYoutubeScriptAnchor(
  doc: Document = document,
  viewportWidth?: number
): YoutubeScriptAnchorResult {
  if (!doc) {
    return { anchor: null, rect: null, reason: "missing" };
  }
  if (isYoutubeTheaterOrFullBleed(doc)) {
    return { anchor: null, rect: null, reason: "theater-or-full-bleed" };
  }

  const resolvedViewportWidth =
    typeof viewportWidth === "number" && Number.isFinite(viewportWidth)
      ? viewportWidth
      : Number(doc.defaultView?.innerWidth || globalThis.innerWidth || 0);

  if (isYoutubeShortsDocument(doc)) {
    const player = findYoutubePlayerHost(doc);
    const actions = findYoutubeActionHost(doc);
    const anchor = findActiveYoutubeShortsReel(doc) ?? player ?? actions;
    if (!anchor) {
      return { anchor: null, rect: null, reason: "missing" };
    }
    const playerRect = player?.getBoundingClientRect() ?? null;
    const actionsRect = actions?.getBoundingClientRect() ?? null;
    const contentRight = Math.max(
      playerRect && playerRect.width > 0 ? playerRect.right : 0,
      actionsRect && actionsRect.width > 0 ? actionsRect.right : 0
    );
    if (contentRight <= 0) {
      return { anchor: null, rect: null, reason: "hidden" };
    }
    const availableRight =
      resolvedViewportWidth - contentRight - SHORTS_PANEL_CONTENT_GAP - SHORTS_PANEL_RIGHT_GUTTER;
    if (availableRight < MIN_YOUTUBE_SECONDARY_WIDTH) {
      return { anchor: null, rect: null, reason: "narrow" };
    }
    const width = Math.min(availableRight, SHORTS_PANEL_MAX_DEFAULT_WIDTH);
    const left = Math.max(
      contentRight + SHORTS_PANEL_CONTENT_GAP,
      resolvedViewportWidth - SHORTS_PANEL_RIGHT_GUTTER - width
    );
    const viewportHeight = Number(doc.defaultView?.innerHeight || globalThis.innerHeight || 900);
    const rawTop = playerRect && playerRect.top > 0 ? playerRect.top : SHORTS_PANEL_TOP_MIN;
    const top = Math.max(SHORTS_PANEL_TOP_MIN, Math.min(SHORTS_PANEL_TOP_MAX, Math.round(rawTop)));
    const height = Math.max(240, viewportHeight - top - SHORTS_PANEL_RIGHT_GUTTER);
    return {
      anchor,
      rect: makeSyntheticDomRect(left, top, width, height),
      reason: "ok"
    };
  }

  const secondary = findYoutubeSecondaryColumn(doc);
  if (!secondary) {
    return { anchor: null, rect: null, reason: "missing" };
  }
  if (!isElementDisplayed(secondary)) {
    return { anchor: null, rect: null, reason: "hidden" };
  }

  const rect = secondary.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { anchor: null, rect: null, reason: "hidden" };
  }

  const player = findYoutubePlayerHost(doc);
  const playerRect = player ? player.getBoundingClientRect() : null;
  if (isYoutubeSecondaryBelowPlayer(rect, playerRect)) {
    return { anchor: null, rect: null, reason: "below-player" };
  }

  if (rect.width < MIN_YOUTUBE_SECONDARY_WIDTH) {
    return { anchor: null, rect: null, reason: "narrow" };
  }

  const minVisibleWidth = 120;
  if (rect.left < 0 || resolvedViewportWidth - rect.left < minVisibleWidth) {
    return { anchor: null, rect: null, reason: "out-of-viewport" };
  }

  return { anchor: secondary, rect, reason: "ok" };
}

export function isIgnoredYoutubeVideoCandidate(
  video: Element | null | undefined,
  doc: Document = video?.ownerDocument ?? document
): boolean {
  if (!video || String(video.tagName || "").toUpperCase() !== "VIDEO") {
    return true;
  }
  if (video.hasAttribute("data-biliscript-historical-frame")) {
    return true;
  }
  if (video.closest("[hidden]")) {
    return true;
  }
  if (isYoutubeShortsDocument(doc)) {
    if (video.closest(YOUTUBE_SHORTS_IGNORED_ANCESTOR_SELECTOR)) {
      return true;
    }
    const activeReel = findActiveYoutubeShortsReel(doc);
    const parentReel = video.closest("ytd-reel-video-renderer");
    if (activeReel) {
      return parentReel !== activeReel;
    }
    return !video.closest("#shorts-player");
  }
  if (video.closest(YOUTUBE_IGNORED_ANCESTOR_SELECTOR)) {
    return true;
  }
  return false;
}

function scoreYoutubeVideoCandidate(video: HTMLVideoElement): number {
  let score = 0;
  if (video.closest("#movie_player")) {
    score += 1000;
  }
  if (video.closest(YOUTUBE_WATCH_FLEXY_SELECTOR)) {
    score += 400;
  }
  if (video.classList.contains("html5-main-video")) {
    score += 200;
  }
  if (video.readyState > 0) {
    score += 50 + Math.min(video.readyState, 4) * 5;
  }
  if (!video.paused) {
    score += 20;
  }
  const rect = typeof video.getBoundingClientRect === "function" ? video.getBoundingClientRect() : null;
  if (rect && rect.width > 0 && rect.height > 0) {
    score += Math.min(Math.round((rect.width * rect.height) / 1000), 500);
  }
  return score;
}

export function getYoutubeVideoElement(doc: Document = document): HTMLVideoElement | null {
  if (!doc) {
    return null;
  }
  if (isYoutubeShortsDocument(doc)) {
    const player = findYoutubePlayerHost(doc);
    if (player) {
      const preferred = [
        ...Array.from(player.querySelectorAll<HTMLVideoElement>("video.html5-main-video")),
        ...Array.from(player.querySelectorAll<HTMLVideoElement>("video"))
      ];
      for (const candidate of preferred) {
        if (isIgnoredYoutubeVideoCandidate(candidate, doc)) {
          continue;
        }
        if (!isElementDisplayed(candidate)) {
          continue;
        }
        return candidate;
      }
    }
    const activeReel = findActiveYoutubeShortsReel(doc);
    if (activeReel) {
      const reelVideos = Array.from(activeReel.querySelectorAll<HTMLVideoElement>("video"));
      for (const candidate of reelVideos) {
        if (isIgnoredYoutubeVideoCandidate(candidate, doc) || !isElementDisplayed(candidate)) {
          continue;
        }
        return candidate;
      }
    }
    return null;
  }
  for (const selector of YOUTUBE_MAIN_VIDEO_SELECTORS) {
    const matches = Array.from(doc.querySelectorAll<HTMLVideoElement>(selector));
    for (const candidate of matches) {
      if (isIgnoredYoutubeVideoCandidate(candidate, doc)) {
        continue;
      }
      if (!isElementDisplayed(candidate)) {
        continue;
      }
      return candidate;
    }
  }

  const allVideos = Array.from(doc.querySelectorAll<HTMLVideoElement>("video"));
  let best: HTMLVideoElement | null = null;
  let bestScore = -1;
  for (const candidate of allVideos) {
    if (isIgnoredYoutubeVideoCandidate(candidate, doc) || !isElementDisplayed(candidate)) {
      continue;
    }
    const score = scoreYoutubeVideoCandidate(candidate);
    if (score > bestScore) {
      bestScore = score;
      best = candidate;
    }
  }
  return best;
}

const YOUTUBE_TITLE_SELECTORS = [
  "ytd-watch-metadata h1 yt-formatted-string",
  "#title h1 yt-formatted-string",
  "h1.ytd-watch-metadata yt-formatted-string",
  "ytd-reel-video-renderer[is-active] h2.title yt-formatted-string",
  "ytd-reel-video-renderer[is-active] h2.title",
  "ytd-reel-video-renderer[is-active] .ytShortsVideoTitleViewModelShortsVideoTitle"
] as const;

const YOUTUBE_AUTHOR_SELECTORS = [
  "ytd-watch-metadata #channel-name a",
  "#owner #channel-name a",
  "ytd-reel-video-renderer[is-active] #channel-name a",
  "ytd-channel-name a"
] as const;

const YOUTUBE_DESCRIPTION_SELECTORS = [
  "ytd-text-inline-expander #plain-snippet-text",
  "ytd-watch-metadata #description-inline-expander"
] as const;

function queryFirstNonEmptyText(doc: Document, selectors: readonly string[]): string {
  for (const selector of selectors) {
    const node = doc.querySelector(selector);
    const text = node?.textContent?.trim();
    if (text) {
      return text;
    }
  }
  return "";
}

export function readYoutubePageMetadata(doc: Document = document): SitePageMetadata {
  const domTitle = queryFirstNonEmptyText(doc, YOUTUBE_TITLE_SELECTORS);
  const metaTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute("content")?.trim() || "";
  const title = domTitle || metaTitle || doc.title.replace(/\s*-\s*YouTube$/i, "").trim();

  const domAuthor = queryFirstNonEmptyText(doc, YOUTUBE_AUTHOR_SELECTORS);
  const metaAuthor =
    doc.querySelector('meta[name="author"], link[itemprop="name"]')?.getAttribute("content")?.trim() || "";
  const author = domAuthor || metaAuthor;

  const rawDate =
    doc.querySelector('meta[itemprop="datePublished"]')?.getAttribute("content")?.trim() ||
    doc.querySelector('meta[itemprop="uploadDate"]')?.getAttribute("content")?.trim() ||
    "";
  const isoMatch = rawDate.match(/^(\d{4}-\d{2}-\d{2})/);
  const uploadDate = isoMatch?.[1] || rawDate || formatLocalDate();

  const domDesc = queryFirstNonEmptyText(doc, YOUTUBE_DESCRIPTION_SELECTORS);
  const description =
    domDesc || doc.querySelector('meta[name="description"]')?.getAttribute("content")?.trim() || "";

  return { title, author, uploadDate, description };
}
