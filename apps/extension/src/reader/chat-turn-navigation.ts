import { dispatchCrossDocEvent, isHtmlElement, isNode } from "@biliscript/reader/shared/cross-doc";
import { SCROLLBAR_START } from "@biliscript/reader/ui/overlay-scrollbar";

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
  const win = doc.defaultView;
  if (!win?.ResizeObserver || !messages.parentElement) return () => {};
  const controller = new win.AbortController();
  const { signal } = controller;
  const nav = doc.createElement("nav");
  nav.className = "chat-turns";
  nav.setAttribute("aria-label", "对话轮次");
  const list = doc.createElement("div");
  list.className = "chat-turn-list";
  nav.append(list);
  messages.after(nav);

  let turns: HTMLElement[] = [];
  let current = -1;

  function markCurrent(): void {
    if (!turns.length) return;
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
  }

  function close(): void {
    if (!turns.length) return;
    nav.removeAttribute("data-open");
    nav.removeAttribute("data-near");
    nav.tabIndex = 0;
    turns = [];
    current = -1;
    list.replaceChildren();
  }

  function show(): void {
    if (turns.length || nav.hidden) return;
    turns = Array.from(messages.querySelectorAll<HTMLElement>(":scope > .chat-msg-user"));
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
        dispatchCrossDocEvent(messages, SCROLLBAR_START);
        messages.scrollTo({ top: turn.offsetTop - 12, behavior: "instant" });
        if (keyboard) focusTarget(turn);
        close();
      });
      return button;
    });
    list.replaceChildren(...items);
    nav.setAttribute("data-near", "");
    markCurrent();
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
    list.scrollTop = item.offsetTop - (list.clientHeight - item.offsetHeight) / 2;
    if (focus) {
      nav.tabIndex = -1;
      item.focus({ preventScroll: true });
    }
  }

  function layout(): void {
    nav.hidden = !messages.querySelector(":scope > .chat-msg-user") || !messages.clientHeight;
    nav.style.left = `${messages.offsetLeft + messages.clientWidth - 12}px`;
    nav.style.top = `${messages.offsetTop + messages.clientHeight / 2}px`;
    nav.style.maxWidth = `${Math.max(0, messages.clientWidth - 20)}px`;
    list.style.maxHeight = `${Math.max(0, messages.clientHeight - 36)}px`;
    if (nav.hidden) close();
  }

  nav.tabIndex = 0;
  const resize = new win.ResizeObserver(layout);
  resize.observe(messages);
  const mutations = new win.MutationObserver(() => {
    close();
    layout();
  });
  mutations.observe(messages, { childList: true });
  layout();

  messages.addEventListener("pointermove", (event) => {
    if (event.pointerType !== "mouse" || event.buttons || nav.contains(doc.activeElement)) return;
    if (messages.getBoundingClientRect().right - event.clientX <= 52) show();
    else close();
  }, { signal });
  messages.addEventListener("scroll", markCurrent, { passive: true, signal });
  messages.addEventListener(SCROLLBAR_START, close, { signal });
  nav.addEventListener("pointerenter", (event) => {
    if (event.pointerType === "mouse") reveal(current, false);
  }, { signal });
  function leave(event: PointerEvent): void {
    if (nav.contains(doc.activeElement)) return;
    const to = event.relatedTarget;
    if (isNode(to) && nav.contains(to)) return;
    close();
  }
  messages.addEventListener("pointerleave", leave, { signal });
  nav.addEventListener("pointerleave", leave, { signal });
  nav.addEventListener("focus", () => {
    show();
    reveal(current, true);
  }, { signal });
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
    controller.abort();
    mutations.disconnect();
    resize.disconnect();
    nav.remove();
  };
}
