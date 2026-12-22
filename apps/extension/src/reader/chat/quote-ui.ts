import {
  formatChatQuoteSingleLine,
  normalizeChatMessageQuote,
  quotesEqual,
  type ChatMessageQuote,
  type ChatMessageQuoteSourceRole
} from "@biliscript/reader/chat/message-quote";
import {
  isElementNode,
  resolveNodeDocument,
  resolveNodeWindow
} from "@biliscript/reader/shared/cross-doc";
import {
  createComposerStripMotion,
  type ComposerStripMotion
} from "@biliscript/reader/ui/composer-strip-motion";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { createSelectionPopover, elementFromNode } from "../selection-popover.js";
import { stopReadingSpeech, toggleReadingSpeech } from "../speech.js";

const DISALLOWED_SELECTION_SELECTOR = [
  ".chat-thought-chain",
  ".chat-thinking",
  ".chat-search-preview",
  ".chat-msg-actions",
  ".chat-msg-error",
  ".chat-msg-stopped",
  ".chat-msg-truncated",
  ".chat-msg-user-images",
  ".chat-file-strip",
  ".chat-msg-user-quote",
  ".chat-stream-stable",
  ".chat-stream-tail",
  ".chat-msg-cursor"
].join(", ");

export interface ChatSelectionTarget {
  anchorEl: HTMLElement;
  range: Range;
  quote: ChatMessageQuote;
}

export interface CreateChatQuoteUiDeps {
  root: HTMLElement;
  messages: HTMLElement;
  selectionPop: HTMLElement | null;
  quoteBar: HTMLElement | null;
  input: HTMLTextAreaElement;
  isSelectionAllowed?: () => boolean;
  onQuoteChange?: () => void;
}

export interface ChatQuoteUi {
  bind: () => void;
  unbind: () => void;
  hidePop: (options?: { immediate?: boolean }) => void;
  setQuote: (quote: ChatMessageQuote, options?: { focusInput?: boolean }) => void;
  getQuote: () => ChatMessageQuote | null;
  hasQuote: () => boolean;
  clearQuote: (options?: { focusInput?: boolean; immediate?: boolean }) => void;
  consumeQuote: (expected?: ChatMessageQuote) => boolean;
  restoreQuote: (quote: ChatMessageQuote) => void;
  handleInputKeyDown: (event: KeyboardEvent) => boolean;
  cancelAnimations: () => void;
}

function rangeIntersectsDisallowed(range: Range, msgEl: HTMLElement): boolean {
  if (typeof range.intersectsNode !== "function") {
    return false;
  }
  const disallowedNodes = msgEl.querySelectorAll(DISALLOWED_SELECTION_SELECTOR);
  for (const disallowedNode of disallowedNodes) {
    try {
      if (range.intersectsNode(disallowedNode)) {
        return true;
      }
    } catch {
    }
  }
  return false;
}

export function resolveChatSelectionTarget(
  messages: HTMLElement,
  selection: Selection | null | undefined
): ChatSelectionTarget | null {
  if (!selection || selection.rangeCount === 0) {
    return null;
  }
  const rawText = selection.toString();
  if (!rawText.trim()) {
    return null;
  }
  const range = selection.getRangeAt(0);
  const startEl = elementFromNode(range.startContainer);
  const endEl = elementFromNode(range.endContainer);
  if (!startEl || !endEl || !messages.contains(startEl) || !messages.contains(endEl)) {
    return null;
  }

  const startMsg = startEl.closest<HTMLElement>(".chat-msg");
  const endMsg = endEl.closest<HTMLElement>(".chat-msg");
  if (!startMsg || !endMsg || startMsg !== endMsg || !messages.contains(startMsg)) {
    return null;
  }

  if (
    startEl.closest(DISALLOWED_SELECTION_SELECTOR) ||
    endEl.closest(DISALLOWED_SELECTION_SELECTOR) ||
    rangeIntersectsDisallowed(range, startMsg)
  ) {
    return null;
  }

  let sourceRole: ChatMessageQuoteSourceRole | null = null;
  let bodyEl: HTMLElement | null = null;

  if (startMsg.classList.contains("chat-msg-assistant")) {
    if (startMsg.querySelector(".chat-msg-cursor, .chat-stream-stable, .chat-stream-tail")) {
      return null;
    }
    bodyEl = startMsg.querySelector<HTMLElement>(".chat-msg-assistant-body");
    if (!bodyEl || !bodyEl.contains(startEl) || !bodyEl.contains(endEl)) {
      return null;
    }
    sourceRole = "assistant";
  } else if (startMsg.classList.contains("chat-msg-user")) {
    if (
      startMsg.classList.contains("is-editing") ||
      startMsg.dataset.uncommittedFailedTurn === "1"
    ) {
      return null;
    }
    bodyEl = startMsg.querySelector<HTMLElement>(".chat-msg-user-body");
    if (!bodyEl || !bodyEl.contains(startEl) || !bodyEl.contains(endEl)) {
      return null;
    }
    sourceRole = "user";
  } else {
    return null;
  }

  const quote = normalizeChatMessageQuote({ text: rawText, sourceRole });
  if (!quote) {
    return null;
  }

  return {
    anchorEl: bodyEl,
    range,
    quote
  };
}

export function createChatQuoteUi(deps: CreateChatQuoteUiDeps): ChatQuoteUi {
  const { root, messages, selectionPop, quoteBar, input } = deps;
  const quoteStripMotion: ComposerStripMotion | null = quoteBar
    ? createComposerStripMotion(quoteBar)
    : null;

  let attachedQuote: ChatMessageQuote | null = null;
  const popover = selectionPop
    ? createSelectionPopover({
        pop: selectionPop,
        container: selectionPop.parentElement ?? root,
        fallbackWidth: 144,
        onHide: () => stopReadingSpeech(selectionPop),
        scrollTargets: [messages],
        resolveTarget(selection) {
          if (
            deps.isSelectionAllowed?.() === false ||
            root.closest("[hidden]") ||
            messages.closest("[hidden]")
          ) return null;
          return resolveChatSelectionTarget(messages, selection);
        }
      })
    : null;
  const hidePop: ChatQuoteUi["hidePop"] = (options) => popover?.hide(options);

  const renderQuoteBar = (options?: { immediate?: boolean }): void => {
    if (!quoteBar) {
      return;
    }
    const immediate = Boolean(options?.immediate);
    if (!attachedQuote) {
      const collapseHeightPx = !immediate && !quoteBar.hidden
        ? quoteBar.getBoundingClientRect().height
        : 0;
      if (immediate) {
        quoteStripMotion?.cancelAnimations();
      }
      quoteBar.hidden = true;
      quoteBar.innerHTML = "";
      delete quoteBar.dataset.sourceRole;
      quoteStripMotion?.syncExpanded(
        false,
        immediate
          ? { immediate: true }
          : collapseHeightPx > 0
            ? { collapseHeightPx }
            : undefined
      );
      return;
    }

    const doc = resolveNodeDocument(quoteBar);
    const previewText = formatChatQuoteSingleLine(attachedQuote.text);
    quoteBar.innerHTML = "";
    quoteBar.dataset.sourceRole = attachedQuote.sourceRole;

    const icon = doc.createElement("span");
    icon.className = "chat-quote-bar-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = renderUiIcon("cornerDownRight", { size: 14 });

    const textEl = doc.createElement("span");
    textEl.className = "chat-quote-bar-text";
    textEl.textContent = previewText;
    textEl.title = previewText;

    const removeBtn = doc.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "chat-quote-bar-remove";
    removeBtn.setAttribute("aria-label", "清除引用");
    removeBtn.setAttribute("title", "清除引用");
    removeBtn.innerHTML = renderUiIcon("close", { size: 12 });
    removeBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      clearQuote({ focusInput: true });
    });

    quoteBar.append(icon, textEl, removeBtn);
    quoteBar.hidden = false;
    quoteStripMotion?.syncExpanded(true, immediate ? { immediate: true } : undefined);
  };

  const setQuote = (quote: ChatMessageQuote, options?: { focusInput?: boolean }): void => {
    const normalized = normalizeChatMessageQuote(quote);
    if (!normalized) {
      return;
    }
    attachedQuote = normalized;
    renderQuoteBar();
    deps.onQuoteChange?.();
    if (options?.focusInput) {
      input.focus({ preventScroll: true });
    }
  };

  const clearQuote = (options?: { focusInput?: boolean; immediate?: boolean }): void => {
    const hadQuote = attachedQuote !== null;
    attachedQuote = null;
    renderQuoteBar({ immediate: Boolean(options?.immediate) });
    if (hadQuote) {
      deps.onQuoteChange?.();
    }
    if (options?.focusInput) {
      input.focus({ preventScroll: true });
    }
  };

  const consumeQuote = (expected?: ChatMessageQuote): boolean => {
    if (!attachedQuote) {
      return false;
    }
    if (expected && !quotesEqual(attachedQuote, expected)) {
      return false;
    }
    clearQuote();
    return true;
  };

  const restoreQuote = (quote: ChatMessageQuote): void => {
    if (attachedQuote) {
      return;
    }
    setQuote(quote);
  };

  const handleInputKeyDown = (event: KeyboardEvent): boolean => {
    if (!attachedQuote) {
      return false;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      clearQuote({ focusInput: true });
      return true;
    }
    if (
      event.key === "Backspace" &&
      input.value === "" &&
      input.selectionStart === 0 &&
      input.selectionEnd === 0
    ) {
      event.preventDefault();
      clearQuote({ focusInput: true });
      return true;
    }
    return false;
  };

  const onPopClick = (event: MouseEvent): void => {
    const speech = isElementNode(event.target)
      ? event.target.closest<HTMLButtonElement>('button[data-speech-action="selection"]')
      : null;
    if (speech) {
      const selection = popover?.getTarget()?.range.toString();
      if (selection) toggleReadingSpeech(speech, selection);
      return;
    }
    const btn = isElementNode(event.target)
      ? event.target.closest<HTMLButtonElement>('[data-chat-quote-action="quote"]')
      : null;
    if (!btn) {
      return;
    }
    const snapshot = popover?.getTarget()?.quote;
    if (!snapshot) {
      hidePop();
      return;
    }
    if (selectionPop) {
      resolveNodeWindow(selectionPop).getSelection?.()?.removeAllRanges();
    }
    hidePop();
    setQuote(snapshot, { focusInput: true });
  };

  const bind = (): void => {
    if (popover && selectionPop) {
      selectionPop.addEventListener("click", onPopClick, { signal: popover.bind() });
    }
  };

  const unbind = (): void => popover?.unbind();

  const cancelAnimations = (): void => {
    hidePop({ immediate: true });
    quoteStripMotion?.cancelAnimations();
  };

  return {
    bind,
    unbind,
    hidePop,
    setQuote,
    getQuote: () => (attachedQuote ? { ...attachedQuote } : null),
    hasQuote: () => attachedQuote !== null,
    clearQuote,
    consumeQuote,
    restoreQuote,
    handleInputKeyDown,
    cancelAnimations
  };
}
