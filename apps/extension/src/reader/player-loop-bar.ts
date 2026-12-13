import {
  resolveNodeDocument,
  setInnerHtmlPreservingOpenerRealm
} from "@biliscript/reader/shared/cross-doc";
import {
  animateBannerTextCrossFade,
  cancelBannerCrossFade,
  cancelBannerMotion,
  collapseBanner,
  expandBanner,
  isBannerVisuallyOpen
} from "@biliscript/reader/ui/banner-motion";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import type { VideoPlayerRangeSessionState } from "./video-player-controller.js";

const LOOP_ICON_SVG = renderUiIcon("reset", { size: 14 });
const PLAY_ICON_SVG = renderUiIcon("play", { size: 14 });

export interface CreatePlayerLoopBarOptions {
  host: HTMLElement;
  before?: HTMLElement | null;
  onExit: () => void;
}

export interface PlayerLoopBarHandle {
  sync(state: VideoPlayerRangeSessionState): void;
  hide(): void;
  getElement(): HTMLElement | null;
  dispose(): void;
}

export function formatPlayerLoopBarText(state: Exclude<VideoPlayerRangeSessionState, { mode: "idle" }>): string {
  if (state.mode === "ab-loop") {
    return state.label
      ? `AB 复读中 ${state.rangeLabel} · ${state.label}`
      : `AB 复读中 ${state.rangeLabel}`;
  }
  const progress = `${state.activeIndex + 1}/${state.segments.length}`;
  return state.label
    ? `连播中 ${progress} · ${state.rangeLabel} · ${state.label}`
    : `连播中 ${progress} · ${state.rangeLabel}`;
}

export function createPlayerLoopBar({
  host,
  before = null,
  onExit
}: CreatePlayerLoopBarOptions): PlayerLoopBarHandle {
  let root: HTMLElement | null = null;
  let iconEl: HTMLSpanElement | null = null;
  let textEl: HTMLSpanElement | null = null;
  let exitBtn: HTMLButtonElement | null = null;
  let lastMode: "ab-loop" | "sequence" | null = null;

  const handleExitClick = (): void => {
    onExit();
  };

  function ensureMounted(): void {
    const doc = resolveNodeDocument(host);
    if (root && root.ownerDocument === doc) {
      if (!root.isConnected || root.parentElement !== host) {
        if (before && before.parentElement === host) {
          host.insertBefore(root, before);
        } else {
          host.prepend(root);
        }
      }
      return;
    }
    if (root) {
      cancelBannerMotion(root);
      cancelBannerCrossFade(textEl);
      exitBtn?.removeEventListener("click", handleExitClick);
      root.remove();
    }

    const section = doc.createElement("section");
    section.className = "chat-player-loop-bar";
    section.setAttribute("role", "status");
    section.setAttribute("aria-live", "polite");
    section.hidden = true;

    const inner = doc.createElement("div");
    inner.className = "chat-player-loop-inner";

    const pill = doc.createElement("div");
    pill.className = "chat-player-loop-pill";

    const icon = doc.createElement("span");
    icon.className = "chat-player-loop-icon";
    icon.setAttribute("aria-hidden", "true");
    setInnerHtmlPreservingOpenerRealm(icon, LOOP_ICON_SVG);

    const text = doc.createElement("span");
    text.className = "chat-player-loop-text";

    const sep = doc.createElement("span");
    sep.className = "chat-player-loop-sep";
    sep.setAttribute("aria-hidden", "true");
    sep.textContent = "·";

    const exit = doc.createElement("button");
    exit.type = "button";
    exit.className = "chat-player-loop-exit";
    exit.textContent = "退出";
    exit.setAttribute("aria-label", "退出 AB 复读");
    exit.addEventListener("click", handleExitClick);

    pill.append(icon, text, sep, exit);
    inner.appendChild(pill);
    section.appendChild(inner);

    if (before && before.parentElement === host) {
      host.insertBefore(section, before);
    } else {
      host.prepend(section);
    }

    root = section;
    iconEl = icon;
    textEl = text;
    exitBtn = exit;
    lastMode = null;
  }

  function hide(): void {
    if (!root) {
      return;
    }
    const target = root;
    collapseBanner(target, {
      onCollapsed: () => {
        delete target.dataset.loopMode;
      }
    });
  }

  function sync(state: VideoPlayerRangeSessionState): void {
    if (state.mode === "idle") {
      hide();
      return;
    }
    ensureMounted();
    if (!root || !iconEl || !textEl || !exitBtn) {
      return;
    }
    const wasOpen = isBannerVisuallyOpen(root);
    const prevText = textEl.textContent ?? "";
    if (lastMode !== state.mode) {
      setInnerHtmlPreservingOpenerRealm(iconEl, state.mode === "ab-loop" ? LOOP_ICON_SVG : PLAY_ICON_SVG);
      exitBtn.setAttribute("aria-label", state.mode === "ab-loop" ? "退出 AB 复读" : "退出连播");
      root.setAttribute("aria-label", state.mode === "ab-loop" ? "AB 复读状态" : "看点连播状态");
      lastMode = state.mode;
    }
    root.dataset.loopMode = state.mode;
    const nextText = formatPlayerLoopBarText(state);
    textEl.textContent = nextText;
    if (wasOpen) {
      if (prevText !== nextText) {
        animateBannerTextCrossFade(textEl);
      }
    } else {
      expandBanner(root);
    }
  }

  function dispose(): void {
    cancelBannerMotion(root);
    cancelBannerCrossFade(textEl);
    exitBtn?.removeEventListener("click", handleExitClick);
    root?.remove();
    root = null;
    iconEl = null;
    textEl = null;
    exitBtn = null;
    lastMode = null;
  }

  return {
    sync,
    hide,
    getElement: () => root,
    dispose
  };
}
