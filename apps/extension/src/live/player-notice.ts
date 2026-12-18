import { getFullscreenHost } from "../bilibili/fullscreen.js";
import {
  VIDEO_PLAYER_CONTAINER_SELECTOR,
  findVideoPlayerContainer
} from "../bilibili/host-selectors.js";
import { state } from "@biliscript/reader/state/page-state";
import { prefersActiveReducedMotion } from "@biliscript/reader/shared/cross-doc";
import { detectActiveSite } from "@biliscript/reader/shared/site";
import { ensureInterpretSubtitleStyles } from "../shared/style-injector.js";
import { findYoutubePlayerHost } from "../youtube/host-adapter.js";

export const VIDEO_PLAYER_HOST_SELECTOR = VIDEO_PLAYER_CONTAINER_SELECTOR;

export type PlayerNoticeConsumer = (message: string, autoHideMs?: number) => void;

export interface PlayerNoticeHost {
  show(message: string, autoHideMs?: number): void;
  dispose(): void;
}

export function findVideoPlayerHost(): HTMLElement | null {
  if (state.clip.site === "youtube" || detectActiveSite() === "youtube") {
    return findYoutubePlayerHost(document);
  }
  return findVideoPlayerContainer();
}

export function createPlayerNoticeHost(
  getHost: () => HTMLElement | null = () => getFullscreenHost() || findVideoPlayerHost()
): PlayerNoticeHost {
  let noticeEl: HTMLElement | null = null;
  let noticeTimer: ReturnType<typeof setTimeout> | null = null;
  let exitAnim: Animation | null = null;

  function cancelExit(): void {
    try {
      exitAnim?.cancel();
    } catch {}
    exitAnim = null;
  }

  function removeNotice(el: HTMLElement): void {
    cancelExit();
    if (!prefersActiveReducedMotion(el) && typeof el.animate === "function") {
      try {
        const anim = el.animate(
          [
            { opacity: 1, transform: "translate(-50%, 0)" },
            { opacity: 0, transform: "translate(-50%, 4px)" }
          ],
          { duration: 110, easing: "ease-out", fill: "forwards" }
        );
        exitAnim = anim;
        anim.addEventListener(
          "finish",
          () => {
            if (exitAnim !== anim) return;
            exitAnim = null;
            el.remove();
            if (noticeEl === el) noticeEl = null;
          },
          { once: true }
        );
        return;
      } catch {}
    }
    el.remove();
    if (noticeEl === el) noticeEl = null;
  }

  function show(message: string, autoHideMs = 6000): void {
    const host = getHost();
    if (!host) return;
    ensureInterpretSubtitleStyles();
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = null;
    cancelExit();
    if (!noticeEl) {
      noticeEl = document.createElement("div");
      noticeEl.className = "biliscript-interpret-notice";
      noticeEl.setAttribute("data-biliscript-extension-node", "interpret-notice");
      noticeEl.setAttribute("role", "status");
    }
    if (noticeEl.parentElement !== host) host.appendChild(noticeEl);
    noticeEl.textContent = message;
    if (autoHideMs > 0) {
      noticeTimer = setTimeout(() => {
        noticeTimer = null;
        if (noticeEl) removeNotice(noticeEl);
      }, autoHideMs);
    }
  }

  function dispose(): void {
    if (noticeTimer !== null) clearTimeout(noticeTimer);
    noticeTimer = null;
    cancelExit();
    noticeEl?.remove();
    noticeEl = null;
  }

  return { show, dispose };
}

export const sharedPlayerNotice: PlayerNoticeHost = createPlayerNoticeHost();
let noticeConsumer: PlayerNoticeConsumer | null = null;

export function setPlayerNoticeConsumer(handler: PlayerNoticeConsumer | null): void {
  noticeConsumer = handler;
}

export function showPlayerToast(message: string, autoHideMs?: number): void {
  sharedPlayerNotice.show(message, autoHideMs);
}

export function notifyPlayerOrConsumer(message: string, autoHideMs?: number): void {
  if (noticeConsumer) {
    noticeConsumer(message, autoHideMs);
    return;
  }
  sharedPlayerNotice.show(message, autoHideMs);
}

export function disposePlayerToast(): void {
  sharedPlayerNotice.dispose();
}
