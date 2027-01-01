import { normalizeVideoQuestions } from "@biliscript/core/ai/video-questions";
import { DEFAULT_INITIAL_QUICK_PROMPTS } from "@biliscript/core/settings/current-default-prompts";
import { extractVideoId, parseBiliUrlTarget } from "../../bilibili/video-id-shared.js";
import { chatSessionState } from "@biliscript/reader/chat/chat-state";
import { getReaderOverviewSource } from "../overview/live-source.js";
import { state } from "@biliscript/reader/state/page-state";
import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import {
  isHtmlElement,
  resolveCreationDocument,
  resolveNodeDocument,
  scheduleNodeTimeout,
  setInnerHtmlPreservingOpenerRealm
} from "@biliscript/reader/shared/cross-doc";
import { decodeBiliEpisodeStorageKey } from "@biliscript/reader/shared/site";
import { isPanelResizing, prefersReducedMotion } from "@biliscript/reader/ui/spring-motion";
import { pinOpenerRealmWrappers } from "../window/detached.js";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { resolveActiveVideoUrl } from "../../shared/side-panel-runtime-hooks.js";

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

const HERO_ICON_SVG =
  '<svg viewBox="0 0 256 256" focusable="false" aria-hidden="true"><defs><linearGradient id="biliscript-hero-g" x1="0" y1="0" x2="1" y2="1"><stop class="chat-hero-stop-start" offset="0"/><stop class="chat-hero-stop-mid" offset=".52"/><stop class="chat-hero-stop-end" offset="1"/></linearGradient></defs><path fill="url(#biliscript-hero-g)" fill-rule="evenodd" d="M36.9898 71.8771C36.9898 62.4622 41.6973 56.9702 51.1121 55.4011C78.5721 50.6937 106.032 57.7548 128 73.4462C149.968 57.7548 177.4279 50.6937 204.8879 55.4011C214.3027 56.9702 219.0102 62.4622 219.0102 71.8771V168.3792C219.0102 180.9324 212.7336 187.2089 200.1805 186.4243C175.0742 184.8552 156.2445 188.7781 138.1994 198.9775C130.9814 203.0572 125.0186 203.0572 117.8006 198.9775C99.7555 188.7781 80.9258 184.8552 55.8195 186.4243C43.2664 187.2089 36.9898 180.9324 36.9898 168.3792ZM98.406 104.7349C98.406 91.7424 107.0677 85.968 118.6165 91.7424C138.1053 101.4868 148.9323 107.6221 166.2556 119.171C176.3609 125.9026 176.3609 135.5371 166.2556 142.2687C148.9323 153.8176 138.1053 159.9529 118.6165 169.6973C107.0677 175.4717 98.406 169.6973 98.406 156.7048Z"/></svg>';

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

function resolveSuggestionsForCurrentView(): string[] {
  if (
    !chatSessionState.contextData
    || chatSessionState.videoContextRemoved
    || !chatSessionState.providers.length
    || chatSessionState.contextData.isVideoContext === false
  ) {
    return [];
  }
  const enabled = state.settings.autoGenerateQuestions;
  const last = chatSessionState.chatHistory.at(-1);
  if (last) {
    return enabled && last.role === "assistant" && !last.stopped && !last.tool_calls?.length && last.turnKind !== "video-note"
      ? last.questions ?? []
      : [];
  }
  if (!enabled || !state.clip.bvid || !isClipMatchingCurrentLocation(state.clip.bvid)) {
    return DEFAULT_INITIAL_QUICK_PROMPTS;
  }
  const overview = getReaderOverviewSource();
  const questions = overview?.phase === "ready" || overview?.phase === "partial"
    ? normalizeVideoQuestions(overview.analysis?.questions)
    : [];
  return questions.length ? questions : DEFAULT_INITIAL_QUICK_PROMPTS;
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
    const followUp = chatSessionState.chatHistory.length > 0;
    target.classList.toggle("chat-suggestions-follow-up", followUp);
    if (!prompts.length) {
      target.innerHTML = "";
      return;
    }
    const chips = prompts
      .map((prompt) => `<button type="button" class="chat-chip">${escapeHtml(prompt)}</button>`)
      .join("");
    const html = followUp ? chips :
      `<div class="chat-hero">` +
      `<span class="chat-hero-icon">${HERO_ICON_SVG}</span>` +
      `<p class="chat-hero-title">围绕这期视频，问点什么</p>` +
      `<div class="chat-hero-sugs">${chips}</div></div>`;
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
