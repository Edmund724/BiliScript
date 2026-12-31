import { normalizeSettingField } from "@biliscript/core/settings/schema";
import { dispatchCrossDocEvent, isHtmlElement, isNode } from "@biliscript/reader/shared/cross-doc";
import { state } from "@biliscript/reader/state/page-state";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { SCROLLBAR_START } from "@biliscript/reader/ui/overlay-scrollbar";
import { prefersReducedMotion } from "@biliscript/reader/ui/spring-motion";
import { watchStorageKeys } from "../../shared/watch-storage-keys.js";
import { CHAT_TIMELINE_KEYS } from "../presentation-fields.js";

const MIN_TIMELINE_CONTAINER_WIDTH = 340;
const PREVIEW_MAX_WIDTH = 248;
const PREVIEW_EDGE_GAP = 8;

function question(turn: HTMLElement): string {
  const body = turn.querySelector(".chat-msg-user-body");
  const text = body?.classList.contains("has-quote")
    ? body.querySelector(".chat-msg-user-content,.chat-msg-user-text")
    : body;
  const label = text?.textContent?.trim().replace(/\s+/g, " ");
  if (label) return label.slice(0, 160);
  return turn.querySelector(".chat-msg-user-images") ? "图片" : "附件";
}

export function bindTurnNavigation(messages: HTMLElement, followThreshold: number): () => void {
  const doc = messages.ownerDocument;
  const parent = messages.parentElement;
  if (!doc.defaultView?.ResizeObserver || !parent) return () => {};
  const container: HTMLElement = parent;
  const win = doc.defaultView;
  const controller = new win.AbortController();
  const { signal } = controller;
  const nav = doc.createElement("nav");
  nav.className = "chat-turns";
  nav.setAttribute("aria-label", "对话轮次");
  const ticks = doc.createElement("div");
  ticks.className = "chat-turn-ticks";
  ticks.setAttribute("aria-hidden", "true");
  const list = doc.createElement("div");
  list.className = "chat-turn-list";
  const toggleMenu = doc.createElement("button");
  toggleMenu.type = "button";
  toggleMenu.className = "chat-turn-toggle";
  toggleMenu.title = "全部轮次";
  toggleMenu.setAttribute("aria-label", "全部轮次");
  toggleMenu.setAttribute("aria-expanded", "false");
  toggleMenu.innerHTML = renderUiIcon("moreVertical", { size: 16 });
  const preview = doc.createElement("div");
  preview.className = "chat-turn-preview";
  preview.setAttribute("aria-hidden", "true");
  preview.hidden = true;
  const previewIndex = doc.createElement("span");
  previewIndex.className = "chat-turn-preview-index";
  const previewText = doc.createElement("span");
  previewText.className = "chat-turn-preview-text";
  preview.append(previewIndex, previewText);
  nav.append(list, ticks, toggleMenu, preview);
  messages.after(nav);

  let turns: HTMLElement[] = [];
  let titles: string[] = [];
  let current = -1;
  let previewScrollTop = 0;
  let closeTimer: number | undefined;
  let motion: AbortController | undefined;

  function clearCloseTimer(): void {
    if (closeTimer !== undefined) {
      win.clearTimeout(closeTimer);
      closeTimer = undefined;
    }
  }

  function scheduleCompactClose(): void {
    if (!state.settings.chatTimelineCompact || !nav.hasAttribute("data-open")) return;
    if (doc.activeElement?.matches(":focus-visible") && nav.contains(doc.activeElement)) return;
    clearCloseTimer();
    closeTimer = win.setTimeout(() => {
      closeTimer = undefined;
      if (!nav.matches(":hover") && !ticks.matches(":hover") && !list.matches(":hover")) close();
    }, 100);
  }

  function center(index: number): void {
    const item = list.children[index];
    if (isHtmlElement(item)) list.scrollTop = item.offsetTop - (list.clientHeight - item.offsetHeight) / 2;
    const tick = ticks.children[index];
    if (isHtmlElement(tick)) ticks.scrollTop = tick.offsetTop - (ticks.clientHeight - tick.offsetHeight) / 2;
  }

  function hidePreview(): void {
    preview.hidden = true;
  }

  function showPreview(index: number, anchor: HTMLElement): void {
    const title = titles[index];
    if (nav.hidden || nav.hasAttribute("data-open") || !title) {
      hidePreview();
      return;
    }
    const maxWidth = Math.min(PREVIEW_MAX_WIDTH, Math.max(120, container.clientWidth - 48));
    preview.style.maxWidth = `${maxWidth}px`;
    previewIndex.textContent = String(index + 1).padStart(2, "0");
    previewText.textContent = title;
    previewScrollTop = messages.scrollTop;
    preview.hidden = false;
    const navRect = nav.getBoundingClientRect();
    const anchorRect = anchor.getBoundingClientRect();
    const msgRect = messages.getBoundingClientRect();
    const half = preview.offsetHeight / 2;
    const minCenter = msgRect.top + PREVIEW_EDGE_GAP + half;
    const maxCenter = msgRect.bottom - PREVIEW_EDGE_GAP - half;
    const rawCenter = anchorRect.top + anchorRect.height / 2;
    const targetCenter = minCenter <= maxCenter
      ? Math.max(minCenter, Math.min(maxCenter, rawCenter))
      : msgRect.top + msgRect.height / 2;
    preview.style.top = `${Math.round(targetCenter - navRect.top)}px`;
  }

  function syncExpanded(open: boolean): void {
    toggleMenu.setAttribute("aria-expanded", String(open));
  }

  function markCurrent(): void {
    if (nav.hidden || !turns.length) return;
    const top = messages.scrollTop;
    let index = turns.length - 1;
    if (top + messages.clientHeight < messages.scrollHeight - followThreshold) {
      let start = 0;
      while (start < index) {
        const mid = Math.ceil((start + index) / 2);
        const turn = turns[mid];
        if (turn && turn.offsetTop <= top + 16) start = mid;
        else index = mid - 1;
      }
    }
    if (index === current) return;
    list.children[current]?.removeAttribute("aria-current");
    ticks.children[current]?.removeAttribute("aria-current");
    current = index;
    list.children[index]?.setAttribute("aria-current", "true");
    ticks.children[index]?.setAttribute("aria-current", "true");
    if (!nav.hasAttribute("data-open")) center(current);
  }

  function close(): void {
    clearCloseTimer();
    hidePreview();
    nav.removeAttribute("data-open");
    nav.tabIndex = 0;
    syncExpanded(false);
    center(current);
  }

  function stopJump(): void {
    motion?.abort();
    motion = undefined;
  }

  function jump(turn: HTMLElement): void {
    dispatchCrossDocEvent(messages, SCROLLBAR_START);
    const start = messages.scrollTop;
    const readTargetTop = () => Math.max(0, Math.min(turn.offsetTop - 12, messages.scrollHeight - messages.clientHeight));
    const distance = readTargetTop() - start;
    if (prefersReducedMotion(messages) || Math.abs(distance) < 2) {
      messages.scrollTo({ top: readTargetTop(), behavior: "instant" });
      markCurrent();
      return;
    }
    const duration = Math.min(280, 140 + Math.abs(distance) / 10);
    const began = win.performance.now();
    motion = new win.AbortController();
    for (const type of ["wheel", "pointerdown", "keydown", "touchstart"]) {
      doc.addEventListener(type, stopJump, { signal: motion.signal, capture: true, passive: true });
    }
    function step(now: number): void {
      const t = Math.max(0, Math.min(1, (now - began) / duration));
      messages.scrollTo({ top: start + (readTargetTop() - start) * (1 - (1 - t) ** 3), behavior: "instant" });
      if (t < 1) frame = win.requestAnimationFrame(step);
      else stopJump();
    }
    let frame = win.requestAnimationFrame(step);
    motion.signal.addEventListener("abort", () => win.cancelAnimationFrame(frame), { once: true });
  }

  function syncTurns(): void {
    const next = Array.from(messages.querySelectorAll<HTMLElement>(":scope > .chat-msg-user"));
    if (next.length === turns.length && next.every((turn, i) => turn === turns[i])) return;
    stopJump();
    close();
    turns = next;
    titles = turns.map(question);
    current = -1;
    const items = turns.map((turn, index) => {
      const button = doc.createElement("button");
      button.type = "button";
      button.tabIndex = -1;
      const title = titles[index] ?? "";
      button.setAttribute("aria-label", `第 ${index + 1} 轮，${title}`);
      const text = doc.createElement("span");
      text.textContent = title;
      button.append(text);
      button.addEventListener("pointerenter", (event) => {
        clearCloseTimer();
        if (state.settings.chatTimelineCompact || event.pointerType !== "mouse" || event.buttons) return;
        showPreview(index, button);
      });
      button.addEventListener("pointerleave", hidePreview);
      button.addEventListener("click", () => {
        if (!messages.contains(turn)) return;
        const keyboard = button.matches(":focus-visible");
        hidePreview();
        jump(turn);
        if (keyboard) focusTarget(turn);
        else {
          button.blur();
          close();
        }
      });
      return button;
    });
    const bars = turns.map(() => {
      const bar = doc.createElement("span");
      bar.className = "chat-turn-tick";
      return bar;
    });
    list.replaceChildren(...items);
    ticks.replaceChildren(...bars);
  }

  function focusTarget(target: HTMLElement): void {
    const temporary = !target.hasAttribute("tabindex");
    if (temporary) target.tabIndex = -1;
    target.focus({ preventScroll: true });
    if (temporary) target.removeAttribute("tabindex");
  }

  function reveal(index: number, focus: boolean): void {
    const item = list.children[index];
    if (!isHtmlElement(item)) return;
    clearCloseTimer();
    hidePreview();
    nav.setAttribute("data-open", "");
    syncExpanded(true);
    center(index);
    if (!focus) return;
    nav.tabIndex = -1;
    item.focus({ preventScroll: true });
  }

  function toggleMenuOpen(trigger: HTMLButtonElement): void {
    if (nav.hasAttribute("data-open")) {
      close();
      return;
    }
    const keyboard = trigger.matches(":focus-visible");
    if (!keyboard && doc.activeElement === trigger) trigger.blur();
    reveal(Math.max(0, current), keyboard);
  }

  function layout(): void {
    const narrow = container.clientWidth < MIN_TIMELINE_CONTAINER_WIDTH;
    nav.hidden = !state.settings.showChatTimeline || turns.length < 2 || !messages.clientHeight || narrow;
    if (nav.hidden) {
      close();
      return;
    }
    nav.style.top = `${messages.offsetTop + Math.max(60, messages.clientHeight / 2)}px`;
    nav.style.maxWidth = `${Math.min(264, Math.max(0, container.clientWidth - 24))}px`;
    list.style.maxWidth = `${Math.min(264, Math.max(0, container.clientWidth - 48))}px`;
    list.style.maxHeight = `${Math.max(36, messages.clientHeight - 80)}px`;
    ticks.style.maxHeight = `${Math.max(36, messages.clientHeight - 80)}px`;
    markCurrent();
    if (!nav.hasAttribute("data-open")) center(current);
  }

  function applyPreferences(): void {
    const { chatTimelineRight, chatTimelineCompact } = state.settings;
    nav.toggleAttribute("data-right", chatTimelineRight);
    nav.toggleAttribute("data-compact", chatTimelineCompact);
    layout();
  }

  function openCompactOnHover(event: PointerEvent): void {
    clearCloseTimer();
    if (!state.settings.chatTimelineCompact || event.pointerType !== "mouse" || event.buttons) return;
    if (!nav.hasAttribute("data-open")) reveal(Math.max(0, current), false);
  }

  toggleMenu.addEventListener("click", () => toggleMenuOpen(toggleMenu));
  ticks.addEventListener("pointerenter", openCompactOnHover);
  ticks.addEventListener("pointermove", openCompactOnHover);
  ticks.addEventListener("pointerleave", scheduleCompactClose);
  ticks.addEventListener("click", () => {
    if (!state.settings.chatTimelineCompact) return;
    if (nav.hasAttribute("data-open")) close();
    else reveal(Math.max(0, current), false);
  });
  list.addEventListener("pointerenter", clearCloseTimer);
  list.addEventListener("pointerleave", scheduleCompactClose);
  const unwatch = watchStorageKeys(changes => {
    for (const key of CHAT_TIMELINE_KEYS) {
      if (key in changes) state.patchSettings({ [key]: normalizeSettingField(key, changes[key]?.newValue) });
    }
    applyPreferences();
    if ("chatTimelineRight" in changes || "chatTimelineCompact" in changes) close();
  }, { sync: CHAT_TIMELINE_KEYS });

  function refresh(): void {
    syncTurns();
    layout();
  }

  const resize = new win.ResizeObserver(layout);
  resize.observe(messages);
  resize.observe(container);
  const mutations = new win.MutationObserver(refresh);
  mutations.observe(messages, { childList: true });
  syncTurns();
  applyPreferences();

  messages.addEventListener("scroll", () => {
    if (!preview.hidden && Math.abs(messages.scrollTop - previewScrollTop) > 1) hidePreview();
    markCurrent();
  }, { passive: true, signal });
  messages.addEventListener(SCROLLBAR_START, () => {
    stopJump();
    close();
  }, { signal });
  doc.addEventListener("pointerdown", (event) => {
    if (!nav.hasAttribute("data-open")) return;
    if (!isNode(event.target) || !nav.contains(event.target)) close();
  }, { signal, capture: true });
  doc.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !preview.hidden) hidePreview();
  }, { signal });
  nav.addEventListener("focus", () => reveal(current, true), { signal });
  nav.addEventListener("focusout", (event) => {
    if (!isNode(event.relatedTarget) || !nav.contains(event.relatedTarget)) close();
  }, { signal });
  nav.addEventListener("keydown", (event) => {
    const index = Array.from(list.children).findIndex(item => item === doc.activeElement);
    let next = index;
    switch (event.key) {
      case "ArrowDown": next = Math.min(turns.length - 1, index + 1); break;
      case "ArrowUp": next = Math.max(0, index - 1); break;
      case "Home": next = 0; break;
      case "End": next = turns.length - 1; break;
      case "Escape":
        focusTarget(messages);
        close();
        break;
      default: return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.key !== "Escape") reveal(next, true);
  }, { signal });

  return () => {
    clearCloseTimer();
    stopJump();
    unwatch();
    controller.abort();
    mutations.disconnect();
    resize.disconnect();
    nav.remove();
  };
}
