import { normalizeSettingField } from "@biliscript/core/settings/schema";
import { dispatchCrossDocEvent, isHtmlElement, isNode } from "@biliscript/reader/shared/cross-doc";
import { state } from "@biliscript/reader/state/page-state";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { SCROLLBAR_START } from "@biliscript/reader/ui/overlay-scrollbar";
import { prefersReducedMotion } from "@biliscript/reader/ui/spring-motion";
import { watchStorageKeys } from "../../shared/watch-storage-keys.js";
import { persistReaderSettingsThroughSeam } from "../event-bus.js";
import { CHAT_TIMELINE_KEYS } from "../presentation-fields.js";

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
  if (!doc.defaultView?.ResizeObserver || !messages.parentElement) return () => {};
  const win = doc.defaultView;
  const controller = new win.AbortController();
  const { signal } = controller;
  const nav = doc.createElement("nav");
  nav.className = "chat-turns";
  nav.setAttribute("aria-label", "对话轮次");
  const list = doc.createElement("div");
  list.className = "chat-turn-list";
  const header = doc.createElement("div");
  header.className = "chat-turn-header";
  const progress = doc.createElement("span");
  const compact = doc.createElement("button");
  compact.type = "button";
  compact.textContent = "紧凑索引";
  const side = doc.createElement("button");
  side.type = "button";
  side.innerHTML = renderUiIcon("arrowLeft", { size: 24 });
  header.append(progress, compact, side);
  const counter = doc.createElement("div");
  counter.className = "chat-turn-counter";
  const number = doc.createElement("strong");
  const total = doc.createElement("span");
  counter.append(number, total);
  nav.append(counter, list, header);
  messages.after(nav);

  let turns: HTMLElement[] = [];
  let current = -1;
  let motion: AbortController | undefined;

  function center(index: number): void {
    const item = list.children[index];
    if (isHtmlElement(item)) list.scrollTop = item.offsetTop - (list.clientHeight - item.offsetHeight) / 2;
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
    current = index;
    list.children[index]?.setAttribute("aria-current", "true");
    number.textContent = String(current + 1);
    progress.textContent = `${current + 1} / ${turns.length}`;
    if (!nav.hasAttribute("data-open")) center(current);
  }

  function close(): void {
    nav.removeAttribute("data-open");
    nav.tabIndex = 0;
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
    total.textContent = String(turns.length);
    current = -1;
    const items = turns.map((turn, index) => {
      const button = doc.createElement("button");
      button.type = "button";
      button.tabIndex = -1;
      const title = question(turn);
      button.setAttribute("aria-label", `第 ${index + 1} 轮，${title}`);
      const text = doc.createElement("span");
      text.textContent = title;
      button.append(text);
      button.addEventListener("click", () => {
        if (!messages.contains(turn)) return;
        const keyboard = button.matches(":focus-visible");
        jump(turn);
        if (keyboard) focusTarget(turn);
        else button.blur();
      });
      return button;
    });
    list.replaceChildren(...items);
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
    nav.setAttribute("data-open", "");
    if (focus || state.settings.chatTimelineCompact) center(index);
    if (!focus) return;
    nav.tabIndex = -1;
    item.focus({ preventScroll: true });
  }

  function layout(): void {
    nav.hidden = !state.settings.showChatTimeline || turns.length < 2 || !messages.clientHeight;
    if (nav.hidden) {
      close();
      return;
    }
    nav.style.top = `${messages.offsetTop + Math.max(60, messages.clientHeight / 2)}px`;
    nav.style.maxWidth = `${Math.min(264, Math.max(0, messages.clientWidth - 24))}px`;
    list.style.maxHeight = `${Math.max(36, messages.clientHeight - 96)}px`;
    markCurrent();
    if (!nav.hasAttribute("data-open")) center(current);
  }

  function applyPreferences(): void {
    const { chatTimelineRight, chatTimelineCompact } = state.settings;
    nav.toggleAttribute("data-right", chatTimelineRight);
    nav.toggleAttribute("data-compact", chatTimelineCompact);
    compact.setAttribute("aria-pressed", String(chatTimelineCompact));
    compact.title = chatTimelineCompact ? "切换为节点" : "切换为紧凑索引";
    side.title = chatTimelineRight ? "将时间线移到左侧" : "将时间线移到右侧";
    side.setAttribute("aria-label", side.title);
    layout();
  }

  function toggle(key: "chatTimelineRight" | "chatTimelineCompact"): void {
    const patch = { [key]: !state.settings[key] };
    state.patchSettings(patch);
    applyPreferences();
    close();
    void persistReaderSettingsThroughSeam(patch);
  }

  compact.addEventListener("click", () => toggle("chatTimelineCompact"));
  side.addEventListener("click", () => toggle("chatTimelineRight"));
  const unwatch = watchStorageKeys(changes => {
    for (const key of CHAT_TIMELINE_KEYS) {
      if (key in changes) state.patchSettings({ [key]: normalizeSettingField(key, changes[key]?.newValue) });
    }
    applyPreferences();
  }, { sync: CHAT_TIMELINE_KEYS });

  function refresh(): void {
    syncTurns();
    layout();
  }

  const resize = new win.ResizeObserver(layout);
  resize.observe(messages);
  const mutations = new win.MutationObserver(refresh);
  mutations.observe(messages, { childList: true });
  syncTurns();
  applyPreferences();

  messages.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse" || event.buttons || nav.hidden || nav.hasAttribute("data-open")) return;
    const { left, right, top, bottom } = nav.getBoundingClientRect();
    if (event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom) {
      reveal(current, false);
    }
  }, { signal });
  messages.addEventListener("scroll", markCurrent, { passive: true, signal });
  messages.addEventListener(SCROLLBAR_START, () => {
    stopJump();
    close();
  }, { signal });
  nav.addEventListener("pointerleave", () => {
    if (!doc.activeElement?.matches(":focus-visible") || !nav.contains(doc.activeElement)) close();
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
    stopJump();
    unwatch();
    controller.abort();
    mutations.disconnect();
    resize.disconnect();
    nav.remove();
  };
}
