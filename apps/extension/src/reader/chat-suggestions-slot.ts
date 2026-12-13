import { buildContextKey } from "@biliscript/core/ai/conversation";
import { extractVideoId, parseBiliUrlTarget } from "../bilibili/video-id-shared.js";
import { chatSessionState } from "@biliscript/reader/chat/chat-state";
import { readCachedQuickPrompts } from "@biliscript/reader/chat/quick-prompt-cache";
import { resolveInitialQuickPrompts } from "@biliscript/reader/chat/quick-prompts";
import { state } from "@biliscript/reader/core/state";
import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import {
  isHtmlElement,
  resolveCreationDocument,
  resolveNodeDocument,
  resolveNodeWindow,
  setInnerHtmlPreservingOpenerRealm
} from "@biliscript/reader/shared/cross-doc";
import { decodeBiliEpisodeStorageKey } from "@biliscript/reader/shared/site";
import { isPanelResizing, prefersReducedMotion } from "@biliscript/reader/ui/spring-motion";
import { pinOpenerRealmWrappers } from "./detached-window.js";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { resolveActiveVideoUrl } from "../shared/side-panel-runtime-hooks.js";

export interface CreateChatSuggestionsSlotDeps {
  messages: HTMLElement;
  id: string;
  onPick: (prompt: string) => void;
}

export interface ChatSuggestionsClearOptions {
  animate?: boolean;
}

export interface ChatSuggestionsSlot {
  reset: () => void;
  refresh: () => void;
  clear: (opts?: ChatSuggestionsClearOptions) => void;
  isPresent: () => boolean;
}

const SUGGESTIONS_EXIT_DURATION_MS = 110;
const SUGGESTIONS_EXIT_FALLBACK_MS = 150;
const SUGGESTIONS_EXIT_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";

function isDocumentClosed(doc: Document | null): boolean {
  if (!doc) {
    return true;
  }
  try {
    return doc.defaultView?.closed === true;
  } catch {
    return true;
  }
}

function scheduleNodeTimeout(node: Node, callback: () => void, delayMs: number): () => void {
  const win = resolveNodeWindow(node);
  let active = true;
  let winTimer: number | null = null;
  let globalTimer: ReturnType<typeof setTimeout> | null = null;
  let timerWin: Window | null = null;

  const run = () => {
    if (!active) return;
    active = false;
    winTimer = null;
    globalTimer = null;
    timerWin = null;
    callback();
  };

  try {
    if (win && win.closed !== true && typeof win.setTimeout === "function") {
      timerWin = win;
      winTimer = win.setTimeout(run, delayMs);
    } else {
      globalTimer = setTimeout(run, delayMs);
    }
  } catch {
    timerWin = null;
    winTimer = null;
    globalTimer = setTimeout(run, delayMs);
  }

  return () => {
    if (!active) return;
    active = false;
    const targetWin = timerWin;
    const targetWinTimer = winTimer;
    const targetGlobalTimer = globalTimer;
    timerWin = null;
    winTimer = null;
    globalTimer = null;
    if (targetWinTimer !== null && targetWin) {
      try {
        targetWin.clearTimeout(targetWinTimer);
        return;
      } catch {
      }
    }
    try {
      if (targetGlobalTimer !== null) {
        clearTimeout(targetGlobalTimer);
      } else if (targetWinTimer !== null) {
        clearTimeout(targetWinTimer);
      }
    } catch {
    }
  };
}

const HERO_ICON_SVG =
  '<svg viewBox="0 0 24 24" focusable="false" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><defs><linearGradient id="biliscript-hero-g-light" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4285f4"/><stop offset=".3" stop-color="#9b72cb"/><stop offset=".68" stop-color="#d96570"/><stop offset="1" stop-color="#f49c46"/></linearGradient><linearGradient id="biliscript-hero-g-dark" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#669df6"/><stop offset=".3" stop-color="#b388ff"/><stop offset=".68" stop-color="#f28b82"/><stop offset="1" stop-color="#fdd663"/></linearGradient></defs><path d="M12 5.2l1.84 4.96 4.96 1.84-4.96 1.84L12 18.8l-1.84-4.96L5.2 12l4.96-1.84L12 5.2z"/></svg>';

function isClipMatchingCurrentLocation(bvid: string): boolean {
  const activeUrl = resolveActiveVideoUrl();
  const urlVideoId = extractVideoId(activeUrl);
  if (urlVideoId) {
    return bvid === urlVideoId;
  }
  const target = parseBiliUrlTarget(activeUrl);
  if (!target) {
    return false;
  }
  if (target.kind === "ugc-av") {
    return Boolean(state.clip.aid) && state.clip.aid === target.aid;
  }
  if ((target.kind === "bangumi" || target.kind === "cheese") && target.targetType === "ss") {
    if (state.clip.contentKind !== target.kind) {
      return false;
    }
    if (state.clip.seasonId && state.clip.seasonId !== target.id) {
      return false;
    }
    const decoded = decodeBiliEpisodeStorageKey(bvid);
    return decoded?.kind === target.kind && (!state.clip.epId || decoded.epId === state.clip.epId);
  }
  return false;
}

function currentPageVideoKey(): string {
  const clip = state.clip;
  if (!clip.subtitleBody?.length) {
    return "";
  }
  const bvid = String(clip.bvid || "").trim();
  if (!bvid || !isClipMatchingCurrentLocation(bvid)) {
    return "";
  }
  return buildContextKey({ site: clip.site, bvid, cid: clip.cid, aid: clip.aid, url: resolveActiveVideoUrl() });
}

function resolveSuggestionsForCurrentView(): string[] {
  if (
    !chatSessionState.contextData
    || !chatSessionState.providers.length
    || chatSessionState.chatHistory.length
    || chatSessionState.contextData.isVideoContext === false
  ) {
    return [];
  }
  return resolveInitialQuickPrompts(readCachedQuickPrompts(currentPageVideoKey()));
}

export function createChatSuggestionsSlot(deps: CreateChatSuggestionsSlotDeps): ChatSuggestionsSlot {
  let node: HTMLElement | null = null;
  let exitingNode: HTMLElement | null = null;
  let cleanupExit: (() => void) | null = null;

  function cancelExiting(): void {
    const clear = cleanupExit;
    cleanupExit = null;
    if (clear) {
      clear();
    }
    if (exitingNode) {
      exitingNode.remove();
      exitingNode = null;
    }
  }

  function ensureNode(): HTMLElement {
    if (!node || !node.isConnected) {
      node = resolveCreationDocument(deps.messages).createElement("div");
      node.className = "chat-suggestions";
      node.id = deps.id;
      pinOpenerRealmWrappers(node);
      deps.messages.appendChild(node);
    }
    return node;
  }

  function renderInto(target: HTMLElement, prompts: readonly string[]): void {
    if (!prompts.length) {
      target.innerHTML = "";
      return;
    }
    const html =
      `<div class="chat-hero">` +
      `<span class="chat-hero-icon">${HERO_ICON_SVG}</span>` +
      `<p class="chat-hero-title">围绕这期视频，问点什么</p>` +
      `<div class="chat-hero-sugs">` +
      prompts
        .map((prompt) => `<button type="button" class="chat-chip">${escapeHtml(prompt)}</button>`)
        .join("") +
      `</div></div>`;
    const wrapped = setInnerHtmlPreservingOpenerRealm(target, html);
    pinOpenerRealmWrappers(wrapped);

    target.querySelectorAll(".chat-chip").forEach((btn) => {
      btn.addEventListener("click", () => {
        deps.onPick(btn.textContent || "");
      });
    });
  }

  function isPresent(): boolean {
    return Boolean(node?.isConnected);
  }

  function reset(): void {
    cancelExiting();
    renderInto(ensureNode(), resolveSuggestionsForCurrentView());
  }

  function refresh(): void {
    const current = node;
    if (!current || !current.isConnected) {
      return;
    }
    renderInto(current, resolveSuggestionsForCurrentView());
  }

  function clear(opts?: ChatSuggestionsClearOptions): void {
    cancelExiting();
    const current = node;
    node = null;
    if (!current) {
      return;
    }
    const shouldAnimate =
      Boolean(opts?.animate) &&
      current.isConnected &&
      current.childElementCount > 0 &&
      !isDocumentClosed(current.ownerDocument) &&
      !prefersReducedMotion(current) &&
      !isPanelResizing(current);

    if (!shouldAnimate) {
      current.remove();
      return;
    }

    const ownerDoc = resolveNodeDocument(current);
    const activeEl = ownerDoc.activeElement;
    if (isHtmlElement(activeEl) && current.contains(activeEl)) {
      try {
        activeEl.blur();
      } catch {
      }
    }

    const hostRect = deps.messages.getBoundingClientRect();
    const rect = current.getBoundingClientRect();
    if (rect.width > 0 || rect.height > 0) {
      const top = Math.round((rect.top - hostRect.top + deps.messages.scrollTop) * 100) / 100;
      const left = Math.round((rect.left - hostRect.left + deps.messages.scrollLeft) * 100) / 100;
      const width = Math.round(rect.width * 100) / 100;
      current.style.top = `${top}px`;
      current.style.left = `${left}px`;
      current.style.width = `${width}px`;
    }

    current.removeAttribute("id");
    current.setAttribute("data-biliscript-closing", "1");
    current.setAttribute("aria-hidden", "true");
    current.setAttribute("inert", "");
    current.inert = true;

    exitingNode = current;
    let settled = false;
    let anim: Animation | null = null;

    const finish = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cancelFallback();
      stopHostWatch();
      if (anim) {
        try {
          if (typeof anim.cancel === "function") {
            anim.cancel();
          }
        } catch {
        }
        anim = null;
      }
      if (cleanupExit === finish) {
        cleanupExit = null;
      }
      if (exitingNode === current) {
        exitingNode = null;
      }
      current.remove();
    };

    const cancelFallback = scheduleNodeTimeout(current, finish, SUGGESTIONS_EXIT_FALLBACK_MS);
    const stopHostWatch = onActiveHostChange(finish);
    cleanupExit = finish;

    if (typeof current.animate === "function") {
      try {
        anim = current.animate(
          [
            { opacity: 1, transform: "scale(1)" },
            { opacity: 0, transform: "scale(0.96)" }
          ],
          {
            duration: SUGGESTIONS_EXIT_DURATION_MS,
            easing: SUGGESTIONS_EXIT_EASING,
            fill: "forwards"
          }
        );
      } catch {
        anim = null;
      }
      const activeAnim = anim;
      if (activeAnim) {
        if (typeof activeAnim.addEventListener === "function") {
          try {
            activeAnim.addEventListener("cancel", finish, { once: true });
            if (!settled) {
              activeAnim.addEventListener("finish", finish, { once: true });
            }
          } catch {
            if (!settled) {
              activeAnim.onfinish = finish;
              activeAnim.oncancel = finish;
            }
          }
        } else {
          activeAnim.onfinish = finish;
          activeAnim.oncancel = finish;
        }
      }
    }
  }

  return {
    reset,
    refresh,
    clear,
    isPresent
  };
}
