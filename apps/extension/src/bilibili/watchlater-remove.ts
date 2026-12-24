import {
  extractBiliCsrfFromCookie,
  normalizeWatchLaterAid,
  removeFromBiliWatchLater
} from "@biliscript/core/bilibili/watchlater-api";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { createDisposableContext, type DisposableContext } from "../shared/disposable-context.js";
import { state } from "@biliscript/reader/state/page-state";
import { renderPlayerIcon } from "@biliscript/reader/ui/icon-svg";
import { findNextVideoButton } from "../reader/player-next-video.js";
import { createBrowserHttpStreamPort } from "../shared/browser-http-stream.js";
import {
  findActivePlayerHost,
  getActivePlayerSiteCapabilities,
  releasePlayerAiStyles,
  retainPlayerAiStyles
} from "../ui/player-host-probe.js";
import { BILI_HOST_SELECTORS, biliHostAdapter, isPlayerHostElement } from "./host-adapter.js";
import { observePlayerControls } from "./player-control-mount.js";
import {
  WATCHLATER_REMOVE_SETTING_KEY,
  avToBvid,
  bvidToAid,
  extractAid,
  extractBvid,
  isWatchlaterPage
} from "./video-id-shared.js";

export const WATCHLATER_REMOVE_BUTTON_ID = "biliscript-watchlater-remove-btn" as const;
export const WATCHLATER_REMOVE_WRAP_CLASS = "biliscript-watchlater-remove-wrap" as const;
export { WATCHLATER_REMOVE_SETTING_KEY };

const STYLE_OWNER = "watchlater-remove";
const DEFAULT_BUTTON_LABEL = "从稍后再看移除当前视频";
const REMOVED_BUTTON_LABEL = "当前视频已从稍后再看移除";
const CURSOR_IDLE_HIDE_MS = 1900;
const NATIVE_REMOVE_TIMEOUT_MS = 5000;
const FRAME_RETRY_BUDGET = 20;
const ACTIVE_CLASS_RE = /(?:^|[\s_-])(?:active|playing)(?:$|[\s_-])|\bon\b/i;
const DELETE_ACTION_RE = /delete|remove|del|移除|删除/i;

interface CursorSync {
  host: HTMLElement;
  wrap: HTMLElement;
  scope: DisposableContext;
  hideTimer: number;
}

interface WatchLaterPlaylistContext {
  readonly hasPlaylist: boolean;
  readonly activeIndex: number;
  readonly nextItem: HTMLElement | null;
}

let observerScope: DisposableContext | null = null;
let layoutScope: DisposableContext | null = null;
let cursorSync: CursorSync | null = null;
let mountedWrap: HTMLElement | null = null;
let mountedHost: HTMLElement | null = null;
let syncTimerHandle = 0;
let retryCount = 0;
let frameRetriesLeft = FRAME_RETRY_BUDGET;
let submitting = false;
let sessionGeneration = 0;
let lastSyncedAid = "";
const removedAids = new Set<string>();

function shouldMountWatchLaterRemoveButton(): boolean {
  return (
    getActivePlayerSiteCapabilities().supportsWatchLaterRemoveButton &&
    Boolean(state.settings?.enableWatchLaterRemoveButton) &&
    isWatchlaterPage(location.href)
  );
}

function getFullscreenPlayerHost(): HTMLElement | null {
  const fsElement =
    document.fullscreenElement instanceof HTMLElement
      ? document.fullscreenElement
      : null;
  if (fsElement && isPlayerHostElement(fsElement)) {
    return fsElement;
  }
  return null;
}

function resolveWatchLaterPlayerHost(): HTMLElement | null {
  return getFullscreenPlayerHost() ?? findActivePlayerHost();
}

function isMountedStable(): boolean {
  const wrap = mountedWrap;
  const host = mountedHost;
  const button = wrap?.firstElementChild;
  if (!(wrap instanceof HTMLElement) || !(host instanceof HTMLElement) || !(button instanceof HTMLButtonElement)) {
    return false;
  }
  return wrap.isConnected && host.isConnected && wrap.parentElement === host && resolveWatchLaterPlayerHost() === host;
}

function clearMountRecord(): void {
  mountedWrap = null;
  mountedHost = null;
}

function resetRetryCount(): void {
  retryCount = 0;
  frameRetriesLeft = FRAME_RETRY_BUDGET;
}

function cancelScheduledSync(): void {
  if (!syncTimerHandle) {
    return;
  }
  if (syncTimerHandle < 0) {
    window.cancelAnimationFrame(-syncTimerHandle);
  } else {
    window.clearTimeout(syncTimerHandle);
  }
  syncTimerHandle = 0;
}

function scheduleRetry(): void {
  if (frameRetriesLeft > 0) {
    frameRetriesLeft -= 1;
    syncWatchLaterRemoveButton(0);
    return;
  }
  const delay = Math.min(100 * (retryCount + 1), 1000);
  retryCount += 1;
  syncWatchLaterRemoveButton(delay);
}

function clearCursorHideTimer(sync: CursorSync): void {
  if (sync.hideTimer) {
    window.clearTimeout(sync.hideTimer);
    sync.hideTimer = 0;
  }
}

function unbindCursorSync(): void {
  if (!cursorSync) {
    return;
  }
  clearCursorHideTimer(cursorSync);
  cursorSync.scope.dispose();
  cursorSync = null;
}

function bindCursorSync(wrap: HTMLElement): void {
  const host = wrap.parentElement instanceof HTMLElement ? wrap.parentElement : null;
  if (!host) {
    return;
  }
  if (cursorSync && cursorSync.host === host && cursorSync.wrap === wrap) {
    return;
  }
  unbindCursorSync();
  const scope = createDisposableContext();
  const sync: CursorSync = {
    host,
    wrap,
    scope,
    hideTimer: 0
  };
  const hideForIdle = (): void => {
    sync.hideTimer = 0;
    wrap.classList.remove("is-active");
  };
  const showForCursorActivity = (): void => {
    if (!wrap.isConnected) {
      wrap.classList.remove("is-active");
      return;
    }
    wrap.classList.add("is-active");
    clearCursorHideTimer(sync);
    sync.hideTimer = window.setTimeout(hideForIdle, CURSOR_IDLE_HIDE_MS);
  };
  const hideImmediately = (): void => {
    clearCursorHideTimer(sync);
    wrap.classList.remove("is-active");
  };
  scope.addListener(host, "mousemove", showForCursorActivity, { passive: true });
  scope.addListener(host, "mouseenter", showForCursorActivity, { passive: true });
  scope.addListener(host, "pointerdown", showForCursorActivity, { passive: true });
  scope.addListener(host, "touchstart", showForCursorActivity, { passive: true });
  scope.addListener(host, "mouseleave", hideImmediately, { passive: true });
  scope.addListener(wrap, "focusin", showForCursorActivity, { passive: true });
  scope.addListener(wrap, "focusout", hideImmediately, { passive: true });
  cursorSync = sync;
}

function isControlDisabled(el: HTMLElement): boolean {
  if (!el.isConnected || el.hidden) {
    return true;
  }
  if (el instanceof HTMLButtonElement && el.disabled) {
    return true;
  }
  return (
    el.getAttribute("aria-disabled") === "true" ||
    el.getAttribute("data-disabled") === "true" ||
    el.classList.contains("bpx-state-disabled") ||
    el.classList.contains("bpx-state-hide") ||
    el.classList.contains("disabled") ||
    el.classList.contains("is-disabled")
  );
}

function resolveHrefToBiliUrl(rawHref: string | null): string {
  const trimmed = (rawHref || "").trim();
  if (!trimmed) {
    return "";
  }
  try {
    return new URL(trimmed, "https://www.bilibili.com").toString();
  } catch {
    return "";
  }
}

function isBiliVideoHref(resolvedUrl: string): boolean {
  if (!resolvedUrl) {
    return false;
  }
  try {
    const parsed = new URL(resolvedUrl);
    if (parsed.hostname !== "www.bilibili.com") {
      return false;
    }
  } catch {
    return false;
  }
  return isWatchlaterPage(resolvedUrl) || Boolean(extractBvid(resolvedUrl) || extractAid(resolvedUrl));
}

function extractAidFromUrlPreferBvid(url: string): string {
  const bvid = extractBvid(url);
  if (bvid) {
    const fromBvid = bvidToAid(bvid);
    if (fromBvid) {
      return fromBvid;
    }
  }
  return extractAid(url);
}

function extractAidFromPlaylistItem(item: HTMLElement): string {
  const attrTargets = [
    item,
    ...Array.from(item.querySelectorAll<HTMLElement>("[data-aid], [data-bvid], [data-key], [data-oid]"))
  ];
  for (const el of attrTargets) {
    const directAid = normalizeWatchLaterAid(el.getAttribute("data-aid"));
    if (directAid) {
      return directAid;
    }
  }
  for (const el of attrTargets) {
    const rawBv = (el.getAttribute("data-bvid") || el.getAttribute("data-key") || "").trim();
    if (rawBv) {
      const fromBv = bvidToAid(rawBv);
      if (fromBv) {
        return fromBv;
      }
    }
  }
  const links = Array.from(item.querySelectorAll<HTMLAnchorElement>("a[href]"));
  for (const link of links) {
    const resolved = resolveHrefToBiliUrl(link.getAttribute("href"));
    if (!isBiliVideoHref(resolved)) {
      continue;
    }
    const linkBvid = extractBvid(resolved);
    if (linkBvid) {
      const converted = bvidToAid(linkBvid);
      if (converted) {
        return converted;
      }
    }
  }
  for (const link of links) {
    const resolved = resolveHrefToBiliUrl(link.getAttribute("href"));
    if (!isBiliVideoHref(resolved)) {
      continue;
    }
    const linkAid = extractAid(resolved);
    if (linkAid) {
      return linkAid;
    }
  }
  for (const el of attrTargets) {
    const fallbackOid = normalizeWatchLaterAid(
      el.getAttribute("data-oid") || el.getAttribute("data-key")
    );
    if (fallbackOid) {
      return fallbackOid;
    }
  }
  return "";
}

function isPlaylistItemMarkedActive(item: HTMLElement): boolean {
  if (
    item.getAttribute("aria-current") === "true" ||
    item.getAttribute("data-active") === "true" ||
    ACTIVE_CLASS_RE.test(item.className || "")
  ) {
    return true;
  }
  return Boolean(
    item.querySelector("[aria-current='true'], [data-active='true'], .action-list-item-active, .player-auxiliary-playlist-item-active")
  );
}

function collectWatchLaterPlaylistItems(): HTMLElement[] {
  for (const selector of BILI_HOST_SELECTORS.watchLaterPlaylistItems) {
    const matches = Array.from(document.querySelectorAll<HTMLElement>(selector)).filter(
      (node) => node.isConnected && !node.closest("[data-biliscript-extension-node]")
    );
    if (matches.length > 0) {
      return matches;
    }
  }
  return [];
}

function removeViaPlaylist(aid: string): Promise<boolean> | null {
  const bvid = avToBvid(aid);
  if (!bvid) return null;
  const item = collectWatchLaterPlaylistItems().find((row) => row.dataset.key === bvid);
  const list = item?.parentElement;
  const control = item?.querySelector<HTMLElement>(BILI_HOST_SELECTORS.watchLaterDeleteButton);
  if (!item || !list || !control || isControlDisabled(control)) return null;

  const scope = createDisposableContext(observerScope?.signal);
  let removed = false;
  return new Promise<boolean>((resolve) => {
    scope.track(() => resolve(removed));
    biliHostAdapter.observeElement(list, {
      signal: scope.signal,
      observeOptions: { childList: true },
      onMutations: () => {
        if (list.contains(item)) return;
        if (list.isConnected && !list.querySelector(`[data-key="${bvid}"]`)) {
          removedAids.add(aid);
          removed = true;
        }
        scope.dispose();
      }
    });
    scope.setTimeout(scope.dispose, NATIVE_REMOVE_TIMEOUT_MS);
    control.click();
  });
}

function findWatchLaterPlaylistContext(currentAid: string): WatchLaterPlaylistContext {
  const items = collectWatchLaterPlaylistItems();
  if (items.length === 0) {
    return { hasPlaylist: false, activeIndex: -1, nextItem: null };
  }
  let activeIndex = items.findIndex((item) => isPlaylistItemMarkedActive(item));
  if (activeIndex < 0 && currentAid) {
    activeIndex = items.findIndex((item) => extractAidFromPlaylistItem(item) === currentAid);
  }
  if (activeIndex < 0) {
    return { hasPlaylist: true, activeIndex: -1, nextItem: null };
  }
  let nextItem: HTMLElement | null = null;
  for (let i = activeIndex + 1; i < items.length; i += 1) {
    const candidate = items[i];
    if (!candidate || isControlDisabled(candidate)) {
      continue;
    }
    const candidateAid = extractAidFromPlaylistItem(candidate);
    if (candidateAid && (candidateAid === currentAid || removedAids.has(candidateAid))) {
      continue;
    }
    nextItem = candidate;
    break;
  }
  return { hasPlaylist: true, activeIndex, nextItem };
}

function resolveCurrentWatchLaterAid(): string {
  const href = location.href;
  const urlBvid = extractBvid(href);
  const urlAid = extractAidFromUrlPreferBvid(href);
  if (urlAid) {
    return urlAid;
  }
  const items = collectWatchLaterPlaylistItems();
  const activeItem = items.find((item) => isPlaylistItemMarkedActive(item));
  if (activeItem) {
    const domAid = extractAidFromPlaylistItem(activeItem);
    if (domAid) {
      return domAid;
    }
  }
  const clipAid = normalizeWatchLaterAid(state.clip.aid);
  if (clipAid && (!urlBvid || state.clip.bvid === urlBvid)) {
    return clipAid;
  }
  if (state.clip.bvid && (!urlBvid || state.clip.bvid === urlBvid)) {
    const clipBvidAid = bvidToAid(state.clip.bvid);
    if (clipBvidAid) {
      return clipBvidAid;
    }
  }
  if (typeof window !== "undefined") {
    try {
      const initialAid = normalizeWatchLaterAid(window.__INITIAL_STATE__?.aid);
      if (initialAid && !urlBvid) {
        return initialAid;
      }
    } catch {
    }
  }
  return "";
}

function findNativeNextEpisodeButton(host: HTMLElement | null): HTMLElement | null {
  return findNextVideoButton(document, "bilibili", { preferredHost: host });
}

function isDeleteControlNode(el: Element): boolean {
  const descriptor = [
    el.getAttribute("aria-label"),
    el.getAttribute("title"),
    typeof el.className === "string" ? el.className : ""
  ]
    .filter(Boolean)
    .join(" ");
  return DELETE_ACTION_RE.test(descriptor);
}

function isWatchLaterVideoLink(anchor: HTMLAnchorElement): boolean {
  if (isControlDisabled(anchor) || isDeleteControlNode(anchor)) {
    return false;
  }
  if ((anchor.getAttribute("target") || "").trim().toLowerCase() === "_blank") {
    return false;
  }
  const resolved = resolveHrefToBiliUrl(anchor.getAttribute("href"));
  return isBiliVideoHref(resolved);
}

function findPlaylistItemClickTarget(item: HTMLElement): HTMLElement {
  const links = Array.from(item.querySelectorAll<HTMLAnchorElement>("a[href]"));
  for (const link of links) {
    if (isWatchLaterVideoLink(link)) {
      return link;
    }
  }
  const controls = Array.from(item.querySelectorAll<HTMLElement>("[role='button'], button"));
  for (const control of controls) {
    if (isControlDisabled(control) || isDeleteControlNode(control) || control.closest("a[href]")) {
      continue;
    }
    return control;
  }
  return item;
}

function advanceWatchLaterAfterRemove(
  host: HTMLElement | null,
  currentAid: string
): { readonly advanced: boolean; readonly isLast: boolean } {
  const playlist = findWatchLaterPlaylistContext(currentAid);
  if (playlist.hasPlaylist && playlist.activeIndex >= 0) {
    if (!playlist.nextItem) {
      return { advanced: false, isLast: true };
    }
    const nativeNext = findNativeNextEpisodeButton(host);
    if (nativeNext) {
      nativeNext.click();
      return { advanced: true, isLast: false };
    }
    findPlaylistItemClickTarget(playlist.nextItem).click();
    return { advanced: true, isLast: false };
  }
  const nativeNext = findNativeNextEpisodeButton(host);
  if (nativeNext) {
    nativeNext.click();
    return { advanced: true, isLast: false };
  }
  return { advanced: false, isLast: true };
}

function syncButtonActionState(button: HTMLButtonElement): void {
  if (submitting) {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    return;
  }
  button.removeAttribute("aria-busy");
  const currentAid = resolveCurrentWatchLaterAid();
  if (currentAid !== lastSyncedAid) {
    lastSyncedAid = currentAid;
    button.classList.remove("is-error");
  }
  if (currentAid && removedAids.has(currentAid)) {
    button.disabled = true;
    button.dataset.watchlaterRemoved = "true";
    button.classList.remove("is-error");
    button.title = REMOVED_BUTTON_LABEL;
    button.setAttribute("aria-label", REMOVED_BUTTON_LABEL);
    return;
  }
  button.disabled = false;
  delete button.dataset.watchlaterRemoved;
  if (!button.classList.contains("is-error")) {
    button.title = DEFAULT_BUTTON_LABEL;
    button.setAttribute("aria-label", DEFAULT_BUTTON_LABEL);
  }
}

function stopButtonPropagation(event: Event): void {
  event.preventDefault();
  event.stopPropagation();
}

function showWatchLaterErrorNotice(wrap: HTMLElement | null | undefined, message: string): void {
  if (!wrap?.isConnected) return;
  const existing = wrap.querySelector<HTMLElement>(".biliscript-watchlater-error-notice");
  const notice = existing ?? document.createElement("div");
  notice.className = "biliscript-watchlater-error-notice";
  notice.setAttribute("role", "alert");
  notice.textContent = message;
  notice.style.cssText =
    "position:absolute;right:calc(100% + 8px);top:50%;transform:translateY(-50%);" +
    "max-width:240px;padding:6px 10px;border-radius:8px;font-size:12px;line-height:1.4;" +
    "background:rgba(28,28,30,0.92);color:#fff;white-space:normal;pointer-events:none;z-index:20;";
  if (!existing) {
    wrap.appendChild(notice);
  }
  const prevTimer = Number(notice.dataset.hideTimer || 0);
  if (prevTimer) window.clearTimeout(prevTimer);
  const timer = window.setTimeout(() => {
    notice.remove();
  }, 3500);
  notice.dataset.hideTimer = String(timer);
}

async function handleWatchLaterRemoveClick(event: MouseEvent): Promise<void> {
  event.preventDefault();
  event.stopPropagation();
  if (submitting || !shouldMountWatchLaterRemoveButton()) {
    return;
  }
  const button = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : null;
  if (!button || button.disabled) {
    return;
  }
  const aid = resolveCurrentWatchLaterAid();
  if (!aid) {
    const message = "移除失败：未识别到当前视频编号";
    button.classList.add("is-error");
    button.title = message;
    button.setAttribute("aria-label", message);
    mountedWrap?.classList.add("is-active");
    showWatchLaterErrorNotice(mountedWrap, message);
    return;
  }
  if (removedAids.has(aid)) {
    syncButtonActionState(button);
    return;
  }
  submitting = true;
  const activeGeneration = sessionGeneration;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  button.classList.remove("is-error");
  mountedWrap?.querySelector(".biliscript-watchlater-error-notice")?.remove();
  const host = mountedHost ?? resolveWatchLaterPlayerHost();

  try {
    const nativeRemoval = removeViaPlaylist(aid);
    if (nativeRemoval) {
      const removed = await nativeRemoval;
      if (!removed) {
        if (activeGeneration !== sessionGeneration) {
          return;
        }
        throw new Error("未确认原生列表移除完成，请检查稍后再看列表后重试");
      }
      return;
    }
    const csrf = extractBiliCsrfFromCookie(document.cookie);
    if (!csrf) {
      throw new Error("未检测到 B 站登录凭据（bili_jct），请登录后重试");
    }
    const http = createBrowserHttpStreamPort({ cache: "no-store" });
    await removeFromBiliWatchLater({ aid, csrf }, { http });
    if (activeGeneration !== sessionGeneration) {
      return;
    }
    removedAids.add(aid);
    button.classList.remove("is-error");
    if (shouldMountWatchLaterRemoveButton() && resolveCurrentWatchLaterAid() === aid) {
      advanceWatchLaterAfterRemove(host, aid);
    }
  } catch (error) {
    if (activeGeneration !== sessionGeneration) {
      return;
    }
    const message = `移除失败：${getErrorMessage(error)}`;
    if (button.isConnected) {
      button.classList.add("is-error");
      button.title = message;
      button.setAttribute("aria-label", message);
      mountedWrap?.classList.add("is-active");
      showWatchLaterErrorNotice(mountedWrap, message);
    }
  } finally {
    if (activeGeneration === sessionGeneration) {
      submitting = false;
      if (button.isConnected) {
        syncButtonActionState(button);
      }
    }
  }
}

function mountButtonToHost(playerHost: HTMLElement): void {
  retainPlayerAiStyles(STYLE_OWNER);
  const existing = document.getElementById(WATCHLATER_REMOVE_BUTTON_ID);
  const existingWrap = existing?.closest(`.${WATCHLATER_REMOVE_WRAP_CLASS}`);

  let button: HTMLButtonElement | null = existing instanceof HTMLButtonElement ? existing : null;
  let wrap = existingWrap instanceof HTMLElement ? existingWrap : null;
  if (!wrap) {
    wrap = document.createElement("div");
    wrap.className = WATCHLATER_REMOVE_WRAP_CLASS;
    wrap.setAttribute("data-biliscript-extension-node", "watchlater-remove");
  }
  if (!button) {
    button = document.createElement("button");
    button.id = WATCHLATER_REMOVE_BUTTON_ID;
    button.type = "button";
    button.className = "biliscript-watchlater-remove-btn";
    button.title = DEFAULT_BUTTON_LABEL;
    button.setAttribute("aria-label", DEFAULT_BUTTON_LABEL);
    button.innerHTML = renderPlayerIcon("trash", { size: 24, strokeWidth: 2 });
    button.addEventListener("click", handleWatchLaterRemoveClick, true);
    button.addEventListener("dblclick", stopButtonPropagation, true);
  }

  if (button.parentElement !== wrap) {
    wrap.replaceChildren(button);
  }
  if (wrap.parentElement !== playerHost) {
    playerHost.appendChild(wrap);
  }
  bindCursorSync(wrap);
  syncButtonActionState(button);

  mountedWrap = wrap;
  mountedHost = playerHost;
  resetRetryCount();
}

export function removeWatchLaterRemoveButton(): void {
  clearMountRecord();
  unbindCursorSync();
  document
    .getElementById(WATCHLATER_REMOVE_BUTTON_ID)
    ?.closest(`.${WATCHLATER_REMOVE_WRAP_CLASS}`)
    ?.remove();
}

function performSync(): void {
  if (!shouldMountWatchLaterRemoveButton()) {
    removeWatchLaterRemoveButton();
    resetRetryCount();
    return;
  }

  if (isMountedStable()) {
    const button = mountedWrap?.firstElementChild;
    if (button instanceof HTMLButtonElement) {
      syncButtonActionState(button);
    }
    resetRetryCount();
    return;
  }

  const host = resolveWatchLaterPlayerHost();
  if (!host) {
    removeWatchLaterRemoveButton();
    scheduleRetry();
    return;
  }

  mountButtonToHost(host);
}

export function syncWatchLaterRemoveButton(delayMs = 0): void {
  cancelScheduledSync();
  if (delayMs <= 0) {
    const rafId = window.requestAnimationFrame(() => {
      syncTimerHandle = 0;
      performSync();
    });
    syncTimerHandle = -rafId;
    return;
  }
  syncTimerHandle = window.setTimeout(() => {
    syncTimerHandle = 0;
    performSync();
  }, delayMs);
}

function startObserver(): void {
  if (observerScope || !document.body) {
    return;
  }
  const scope = createDisposableContext();
  observerScope = scope;
  observePlayerControls({
    floatingAction: "watchlater-remove",
    signal: scope.signal,
    onMutations: () => {
      syncWatchLaterRemoveButton(0);
    }
  });
}

function bindLayoutEvents(): void {
  if (layoutScope) {
    return;
  }
  const scope = createDisposableContext();
  layoutScope = scope;
  const schedule = () => syncWatchLaterRemoveButton(80);
  scope.addListener(window, "resize", schedule, { passive: true });
  scope.addListener(window, "scroll", schedule, { passive: true });
  scope.addListener(window, "pageshow", schedule, { passive: true });
  scope.addListener(document, "fullscreenchange", () => syncWatchLaterRemoveButton(0));
  scope.addListener(document, "webkitfullscreenchange", () => syncWatchLaterRemoveButton(0));
  scope.addListener(window.visualViewport, "resize", schedule, { passive: true });
}

export function startWatchLaterRemoveButton(): void {
  if (!shouldMountWatchLaterRemoveButton()) {
    removeWatchLaterRemoveButton();
    return;
  }
  retainPlayerAiStyles(STYLE_OWNER);
  bindLayoutEvents();
  startObserver();
  syncWatchLaterRemoveButton(0);
}

export function stopWatchLaterRemoveButton(): void {
  if (observerScope) {
    observerScope.dispose();
    observerScope = null;
  }
  if (layoutScope) {
    layoutScope.dispose();
    layoutScope = null;
  }
  cancelScheduledSync();
  resetRetryCount();
  sessionGeneration += 1;
  submitting = false;
  lastSyncedAid = "";
  removedAids.clear();
  removeWatchLaterRemoveButton();
  releasePlayerAiStyles(STYLE_OWNER);
}
