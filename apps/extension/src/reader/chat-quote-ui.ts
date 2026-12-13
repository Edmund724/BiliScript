import {
  formatChatQuoteSingleLine,
  normalizeChatMessageQuote,
  quotesEqual,
  type ChatMessageQuote,
  type ChatMessageQuoteSourceRole
} from "@biliscript/reader/chat/message-quote";
import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import {
  isElementNode,
  isNode,
  isTextNode,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
  scheduleActiveAnimationFrame,
  type ActiveAnimationFrameHandle
} from "@biliscript/reader/shared/cross-doc";
import {
  createComposerStripMotion,
  type ComposerStripMotion
} from "@biliscript/reader/ui/composer-strip-motion";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerAnimations,
  cancelTriggerExit
} from "@biliscript/reader/ui/trigger-motion";
import { computeSelectionPopPosition } from "./explain-pop-ui.js";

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

const POP_WIDTH_FALLBACK = 104;
const POP_HEIGHT_FALLBACK = 34;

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

function elementFromNode(node: Node | null | undefined): Element | null {
  if (!node) {
    return null;
  }
  return isTextNode(node) ? node.parentElement : isElementNode(node) ? node : null;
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
  const popContainer = selectionPop?.parentElement ?? root;
  const quoteStripMotion: ComposerStripMotion | null = quoteBar
    ? createComposerStripMotion(quoteBar)
    : null;

  let attachedQuote: ChatMessageQuote | null = null;
  let pendingQuote: ChatMessageQuote | null = null;
  let pendingTarget: ChatSelectionTarget | null = null;
  let lastPlacedTarget: ChatSelectionTarget | null = null;
  let showFrameHandle: ActiveAnimationFrameHandle | null = null;
  let measureFrameHandle: ActiveAnimationFrameHandle | null = null;
  let popWidth = POP_WIDTH_FALLBACK;
  let popHeight = POP_HEIGHT_FALLBACK;
  let popSizeMeasured = false;
  let lastSelectionRect: DOMRect | null = null;
  let lastFallbackOrigin = "bottom center";
  let bound = false;
  let boundDoc: Document | null = null;
  let boundWin: Window | null = null;
  let stopHostWatch: (() => void) | null = null;

  const cancelPopFrames = (): void => {
    if (showFrameHandle) {
      showFrameHandle.cancel();
      showFrameHandle = null;
    }
    if (measureFrameHandle) {
      measureFrameHandle.cancel();
      measureFrameHandle = null;
    }
    pendingTarget = null;
  };

  const hidePop = (options?: { immediate?: boolean }): void => {
    cancelPopFrames();
    popSizeMeasured = false;
    lastPlacedTarget = null;
    if (!selectionPop) {
      pendingQuote = null;
      lastSelectionRect = null;
      return;
    }
    const immediate = Boolean(options?.immediate);
    if (immediate) {
      delete selectionPop.dataset.placement;
      pendingQuote = null;
      lastSelectionRect = null;
      cancelTriggerAnimations(selectionPop);
      cancelTriggerExit(selectionPop);
      selectionPop.hidden = true;
      return;
    }
    if (selectionPop.hidden && !pendingQuote) {
      return;
    }
    const savedFallbackOrigin =
      selectionPop.dataset.placement === "below" ? "top center" : lastFallbackOrigin;
    delete selectionPop.dataset.placement;
    pendingQuote = null;
    const savedRect = lastSelectionRect;
    lastSelectionRect = null;
    if (selectionPop.hidden) {
      return;
    }
    selectionPop.hidden = true;
    animateTriggerExit({
      target: selectionPop,
      trigger: savedRect,
      fallbackOrigin: savedFallbackOrigin,
      onFinish: () => {
        selectionPop.hidden = true;
      }
    });
  };

  const anchorRectForRange = (range: Range, fallbackEl: HTMLElement): DOMRect => {
    const rect = typeof range.getBoundingClientRect === "function" ? range.getBoundingClientRect() : null;
    if (rect && (rect.width || rect.height || rect.top || rect.left)) {
      return rect;
    }
    return fallbackEl.getBoundingClientRect();
  };

  const placeSelectionPop = (target: ChatSelectionTarget): void => {
    if (!selectionPop) {
      return;
    }
    const containerRect = popContainer.getBoundingClientRect();
    const rect = anchorRectForRange(target.range, target.anchorEl);
    const width = popWidth || POP_WIDTH_FALLBACK;
    const height = popHeight || POP_HEIGHT_FALLBACK;
    const activeWin = resolveNodeWindow(selectionPop);
    const placed = computeSelectionPopPosition({
      containerRect,
      selectionRect: rect,
      popWidth: width,
      popHeight: height,
      viewportWidth: activeWin ? activeWin.innerWidth : 0,
      viewportHeight: activeWin ? activeWin.innerHeight : 0
    });

    const wasHidden = selectionPop.hidden || selectionPop.hasAttribute("data-biliscript-closing");
    const fallbackOrigin = placed.placedAbove ? "bottom center" : "top center";
    lastFallbackOrigin = fallbackOrigin;
    lastSelectionRect = rect;
    pendingQuote = target.quote;
    lastPlacedTarget = target;
    selectionPop.dataset.placement = placed.placedAbove ? "above" : "below";
    selectionPop.style.left = `${placed.left}px`;
    selectionPop.style.top = `${placed.top}px`;
    selectionPop.hidden = false;
    if (wasHidden) {
      animateTriggerEnter({
        target: selectionPop,
        trigger: rect,
        fallbackOrigin
      });
    }
    selectionPop.style.transformOrigin = `${Math.round(placed.originX)}px ${Math.round(placed.originY)}px`;
  };

  const runPopFrame = (): void => {
    showFrameHandle = null;
    const target = pendingTarget;
    pendingTarget = null;
    if (!target || !selectionPop) {
      return;
    }
    placeSelectionPop(target);
    if (!popSizeMeasured && !measureFrameHandle) {
      measureFrameHandle = scheduleActiveAnimationFrame(() => {
        measureFrameHandle = null;
        if (!selectionPop || selectionPop.hidden) {
          return;
        }
        const prevWidth = popWidth;
        const prevHeight = popHeight;
        popWidth = selectionPop.offsetWidth || POP_WIDTH_FALLBACK;
        popHeight = selectionPop.offsetHeight || POP_HEIGHT_FALLBACK;
        popSizeMeasured = true;
        if ((popWidth !== prevWidth || popHeight !== prevHeight) && lastPlacedTarget) {
          placeSelectionPop(lastPlacedTarget);
        }
      }, resolveNodeWindow(selectionPop));
    }
  };

  const showPopForTarget = (target: ChatSelectionTarget): void => {
    if (!selectionPop) {
      return;
    }
    pendingTarget = {
      anchorEl: target.anchorEl,
      range: target.range.cloneRange(),
      quote: target.quote
    };
    if (!showFrameHandle) {
      let ranSynchronously = false;
      const handle = scheduleActiveAnimationFrame(() => {
        ranSynchronously = true;
        runPopFrame();
      }, resolveNodeWindow(selectionPop));
      if (!ranSynchronously) {
        showFrameHandle = handle;
      }
    }
  };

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

  const syncPopWithSelection = (): void => {
    if (!selectionPop) {
      return;
    }
    if (
      deps.isSelectionAllowed?.() === false ||
      root.closest("[hidden]") ||
      messages.closest("[hidden]")
    ) {
      hidePop();
      return;
    }
    const selection = resolveNodeWindow(selectionPop).getSelection?.();
    const target = resolveChatSelectionTarget(messages, selection);
    if (!target) {
      hidePop();
      return;
    }
    showPopForTarget(target);
  };

  const onDocumentKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && selectionPop && !selectionPop.hidden) {
      event.preventDefault();
      hidePop();
    }
  };

  const onDocumentPointerDown = (event: PointerEvent): void => {
    if (!selectionPop || selectionPop.hidden) {
      return;
    }
    if (isNode(event.target) && selectionPop.contains(event.target)) {
      return;
    }
    hidePop();
  };

  const onWindowResize = (): void => {
    if (selectionPop && !selectionPop.hidden) {
      hidePop();
    }
  };

  const onMessagesScroll = (): void => {
    hidePop();
  };

  const onPopMouseDown = (event: MouseEvent): void => {
    event.preventDefault();
  };

  const onPopClick = (event: MouseEvent): void => {
    const btn = isElementNode(event.target)
      ? event.target.closest<HTMLButtonElement>('[data-chat-quote-action="quote"]')
      : null;
    if (!btn) {
      return;
    }
    const snapshot = pendingQuote;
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

  const unbindHostListeners = (): void => {
    safeRemoveListener(boundDoc, "selectionchange", syncPopWithSelection);
    safeRemoveListener(boundDoc, "keydown", onDocumentKeyDown);
    safeRemoveListener(boundDoc, "pointerdown", onDocumentPointerDown);
    safeRemoveListener(boundWin, "resize", onWindowResize);
    boundDoc = null;
    boundWin = null;
  };

  const bindHostListeners = (doc: Document, win: Window): void => {
    unbindHostListeners();
    boundDoc = doc;
    boundWin = win;
    doc.addEventListener("selectionchange", syncPopWithSelection);
    doc.addEventListener("keydown", onDocumentKeyDown);
    doc.addEventListener("pointerdown", onDocumentPointerDown);
    win.addEventListener("resize", onWindowResize);
  };

  const bind = (): void => {
    if (bound) {
      return;
    }
    bound = true;
    messages.addEventListener("scroll", onMessagesScroll, { passive: true });
    if (selectionPop) {
      selectionPop.addEventListener("mousedown", onPopMouseDown);
      selectionPop.addEventListener("click", onPopClick);
      bindHostListeners(resolveNodeDocument(selectionPop), resolveNodeWindow(selectionPop));
      stopHostWatch = onActiveHostChange((ctx) => {
        cancelPopFrames();
        hidePop({ immediate: true });
        let connected = false;
        try {
          connected = Boolean(selectionPop.isConnected);
        } catch {
          connected = false;
        }
        if (connected) {
          bindHostListeners(ctx.doc, ctx.win);
        } else {
          unbindHostListeners();
        }
      });
    }
  };

  const unbind = (): void => {
    if (!bound) {
      return;
    }
    bound = false;
    messages.removeEventListener("scroll", onMessagesScroll);
    if (selectionPop) {
      selectionPop.removeEventListener("mousedown", onPopMouseDown);
      selectionPop.removeEventListener("click", onPopClick);
    }
    stopHostWatch?.();
    stopHostWatch = null;
    unbindHostListeners();
    hidePop({ immediate: true });
  };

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
