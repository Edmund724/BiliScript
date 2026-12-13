import type { SendTurnOptions, SendVerdict } from "../chat/send-options.js";
import type { InteractionAnchorHint } from "@biliscript/core/ai/chat-hybrid-retrieval";
import { onActiveHostChange } from "../shared/active-host.js";
import {
  dispatchCrossDocEvent,
  resolveNodeDocument,
  resolveNodeWindow
} from "../shared/cross-doc.js";
import {
  createComposerStripMotion,
  type ComposerStripMotion
} from "../ui/composer-strip-motion.js";
import {
  getSpringLinearPreset,
  isPanelResizing,
  prefersReducedMotion
} from "../ui/spring-motion.js";

export const INPUT_MAX_HEIGHT = 320;
export const EDITOR_SHRINK_DURATION_MS = 180;
const EDITOR_SHRINK_FALLBACK_BUFFER_MS = 80;
const EDITOR_SHRINK_MIN_DELTA_PX = 2;
const EDITOR_SHRINK_ATTR = "data-biliscript-shrinking";
export const SUBTITLE_WAIT_NOTICE = "正在等待字幕，完成后自动发送";
export const IMAGE_PROCESSING_NOTICE = "图片处理中…";
export const IMAGE_TEXT_REQUIRED_NOTICE = "图片需随文字一起发送";
export const ATTACHMENT_PROCESSING_NOTICE = "文件读取中…";
export const ATTACHMENT_TEXT_REQUIRED_NOTICE = "附件需随文字一起发送";
export const QUOTE_TEXT_REQUIRED_NOTICE = "引用需随提问文字一起发送";

export interface ReaderChatComposerEls {
  input: HTMLTextAreaElement;
  sendBtn: HTMLButtonElement;
}

export interface ReaderChatComposerRuntime {
  sendTurn: (text: string, options?: SendTurnOptions) => Promise<SendVerdict | string>;
  isTurnActive: () => boolean;
  stopActiveStream: () => void;
}

export interface SendViaInputBoxOptions {
  preserveDraft?: boolean;
  restoreOnReject?: boolean;
  interactionAnchor?: InteractionAnchorHint;
}

export type ReaderChatComposerControls =
  | { els: ReaderChatComposerEls; input?: never; sendBtn?: never }
  | { els?: never; input: HTMLTextAreaElement; sendBtn: HTMLButtonElement };

export type ReaderChatComposerLiveProps =
  | {
      getLiveState: () => "idle" | "connecting" | "connected" | "failure";
      onStartLive: () => void;
      canStartLive?: () => boolean;
    }
  | {
      getLiveState?: never;
      onStartLive?: never;
      canStartLive?: never;
    };

export interface ReaderChatComposerBaseDeps {
  chatRuntime: ReaderChatComposerRuntime;
  signal?: AbortSignal;
  supportsShortcuts?: boolean;
  onPasteImage?: (event: ClipboardEvent) => void;
  onCancelSubtitleWait?: () => void;
  onNotice?: (message: string, autoHideMs?: number) => void;
  isImageProcessing?: () => boolean;
  hasInputImages?: () => boolean;
  hasAttachedSkill?: () => boolean;
  onInputKeyDown?: (event: KeyboardEvent) => boolean;
  isAttachmentProcessing?: () => boolean;
  hasInputAttachments?: () => boolean;
  hasInputQuote?: () => boolean;
  prepareManualPrompt?: (text: string) => string;
  prepareManualSend?: (text: string) => { text: string; options?: SendTurnOptions } | null;
  getManualPromptAnchor?: () => InteractionAnchorHint | undefined;
  onManualPromptAccepted?: () => void;
}

export type ReaderChatComposerDeps = ReaderChatComposerBaseDeps &
  ReaderChatComposerControls &
  ReaderChatComposerLiveProps;

export interface ReaderChatComposer {
  bind: () => void;
  autosizeInput: () => void;
  cancelAnimations: () => void;
  updateSendBtnState: () => void;
  syncSendState: () => void;
  setStreamingUiState: (isStreaming: boolean, options?: { stopping?: boolean }) => void;
  setSubtitleWaitUi: (active: boolean) => void;
  sendViaInputBox: (text: string, options?: SendViaInputBoxOptions) => Promise<boolean>;
  sendDetachedPrompt: (text: string, options?: SendTurnOptions) => Promise<boolean>;
}

function scheduleEditorTimeout(node: Node, callback: () => void, delayMs: number): () => void {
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

function isEditorDocClosed(node: Node): boolean {
  const doc = resolveNodeDocument(node);
  try {
    return doc.defaultView?.closed === true;
  } catch {
    return true;
  }
}

export function createReaderChatComposer(deps: ReaderChatComposerDeps): ReaderChatComposer {
  const { input, sendBtn } = deps.els ? deps.els : deps;
  const { chatRuntime, onPasteImage } = deps;
  const inputCard = input.closest(".chat-input-card");
  const editorWrap = input.closest<HTMLElement>(".chat-input-editor");
  const waitCard = inputCard?.querySelector<HTMLElement>(".chat-subtitle-wait") ?? null;
  const waitText = waitCard?.querySelector<HTMLElement>(".chat-subtitle-wait-text") ?? null;
  const waitCancel = waitCard?.querySelector<HTMLButtonElement>(".chat-subtitle-wait-cancel") ?? null;
  const waitStripMotion: ComposerStripMotion | null = waitCard ? createComposerStripMotion(waitCard) : null;

  let stopInFlight = false;
  let subtitleWaitActive = false;
  let cancelRequested = false;
  let lastObservedEditorHeight = 0;
  let activeShrinkAnim: Animation | null = null;
  let cancelShrinkFallback: (() => void) | null = null;
  let stopShrinkHostWatch: (() => void) | null = null;
  let shrinkToken = 0;

  function updateSendBtnState(): void {
    const isStreaming = sendBtn.classList.contains("is-stop");
    const hasText = Boolean(input.value.trim());
    const hasSkill = deps.hasAttachedSkill?.() ?? false;
    const canSend = hasText || hasSkill;
    const hasImages = deps.hasInputImages?.() ?? false;
    const hasAttachments = deps.hasInputAttachments?.() ?? false;
    const hasQuote = deps.hasInputQuote?.() ?? false;
    const imageProcessing = deps.isImageProcessing?.() ?? false;
    const attachmentProcessing = deps.isAttachmentProcessing?.() ?? false;
    const anyMedia = hasImages || hasAttachments || hasQuote;
    const anyProcessing = imageProcessing || attachmentProcessing;
    const liveState = deps.getLiveState?.() ?? "idle";

    sendBtn.classList.remove("is-live", "is-connecting");
    sendBtn.removeAttribute("aria-busy");

    if (isStreaming) {
      sendBtn.disabled = stopInFlight;
      if (stopInFlight) {
        sendBtn.setAttribute("aria-busy", "true");
      }
      sendBtn.setAttribute("aria-label", stopInFlight ? "正在停止…" : "停止");
      sendBtn.setAttribute("title", stopInFlight ? "正在停止…" : "停止生成");
      return;
    }

    if (!canSend && !anyMedia && !anyProcessing && liveState === "connecting") {
      sendBtn.classList.add("is-connecting");
      sendBtn.disabled = true;
      sendBtn.setAttribute("aria-busy", "true");
      sendBtn.setAttribute("aria-label", "正在连接伴看…");
      sendBtn.setAttribute("title", "正在连接伴看…");
      return;
    }

    const canStartLive = Boolean(deps.onStartLive) && (deps.canStartLive ? deps.canStartLive() : true);
    if (!canSend && !anyMedia && !anyProcessing && liveState === "idle" && canStartLive) {
      sendBtn.classList.add("is-live");
      sendBtn.disabled = subtitleWaitActive;
      sendBtn.setAttribute("aria-label", "开启实时伴看");
      sendBtn.setAttribute("title", "开启实时伴看");
      return;
    }

    sendBtn.setAttribute("aria-label", "发送");
    if (imageProcessing) {
      sendBtn.disabled = true;
      sendBtn.setAttribute("title", IMAGE_PROCESSING_NOTICE);
    } else if (attachmentProcessing) {
      sendBtn.disabled = true;
      sendBtn.setAttribute("title", ATTACHMENT_PROCESSING_NOTICE);
    } else if (canSend) {
      sendBtn.disabled = subtitleWaitActive;
      sendBtn.setAttribute("title", "发送");
    } else {
      sendBtn.disabled = true;
      if (hasImages && !hasAttachments && !hasQuote) {
        sendBtn.setAttribute("title", IMAGE_TEXT_REQUIRED_NOTICE);
      } else if (hasQuote && !hasImages && !hasAttachments) {
        sendBtn.setAttribute("title", QUOTE_TEXT_REQUIRED_NOTICE);
      } else if (anyMedia) {
        sendBtn.setAttribute("title", ATTACHMENT_TEXT_REQUIRED_NOTICE);
      } else {
        sendBtn.removeAttribute("title");
      }
    }
  }

  function setSubtitleWaitUi(active: boolean): void {
    subtitleWaitActive = active;
    if (waitCard) {
      waitCard.hidden = !active;
      waitStripMotion?.syncExpanded(active);
    }
    if (active && waitText) {
      waitText.textContent = SUBTITLE_WAIT_NOTICE;
    }
    if (!active && cancelRequested) {
      cancelRequested = false;
      const hasDraft =
        Boolean(input.value.trim()) ||
        Boolean(deps.hasInputImages?.()) ||
        Boolean(deps.hasInputAttachments?.()) ||
        Boolean(deps.hasInputQuote?.());
      deps.onNotice?.(hasDraft ? "已取消等待，草稿与图片已保留" : "已取消等待", 3000);
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    }
    updateSendBtnState();
  }

  function setStreamingUiState(isStreaming: boolean, { stopping = false }: { stopping?: boolean } = {}): void {
    stopInFlight = stopping;
    sendBtn.classList.toggle("is-stop", isStreaming);
    updateSendBtnState();
  }

  function supportsFieldSizing(): boolean {
    return (
      typeof CSS !== "undefined" &&
      typeof CSS.supports === "function" &&
      CSS.supports("field-sizing", "content")
    );
  }

  function measureEditorHeight(): number {
    if (!editorWrap) {
      return 0;
    }
    if (typeof editorWrap.getBoundingClientRect === "function") {
      try {
        const height = editorWrap.getBoundingClientRect().height;
        if (Number.isFinite(height) && height > 0) {
          return height;
        }
      } catch {
      }
    }
    const offsetHeight = editorWrap.offsetHeight;
    return Number.isFinite(offsetHeight) && offsetHeight > 0 ? offsetHeight : 0;
  }

  function clearEditorShrink(cancelAnim: boolean): void {
    shrinkToken += 1;
    const cancelFallback = cancelShrinkFallback;
    cancelShrinkFallback = null;
    if (cancelFallback) {
      cancelFallback();
    }
    const stopHost = stopShrinkHostWatch;
    stopShrinkHostWatch = null;
    if (stopHost) {
      stopHost();
    }
    const anim = activeShrinkAnim;
    activeShrinkAnim = null;
    if (cancelAnim && anim) {
      try {
        anim.cancel();
      } catch {
      }
    }
    editorWrap?.removeAttribute(EDITOR_SHRINK_ATTR);
  }

  function animateEditorShrink(fromHeight: number, toHeight: number): void {
    if (
      !editorWrap ||
      !editorWrap.isConnected ||
      isEditorDocClosed(editorWrap) ||
      prefersReducedMotion(editorWrap) ||
      isPanelResizing(editorWrap) ||
      typeof editorWrap.animate !== "function"
    ) {
      return;
    }
    if (toHeight <= 0 || fromHeight - toHeight <= EDITOR_SHRINK_MIN_DELTA_PX) {
      return;
    }
    clearEditorShrink(true);
    const token = shrinkToken;
    editorWrap.setAttribute(EDITOR_SHRINK_ATTR, "1");
    let anim: Animation | undefined;
    try {
      anim = editorWrap.animate(
        [
          { height: `${Math.round(fromHeight * 100) / 100}px` },
          { height: `${Math.round(toHeight * 100) / 100}px` }
        ],
        {
          duration: EDITOR_SHRINK_DURATION_MS,
          easing: getSpringLinearPreset("crisp").easing,
          fill: "none"
        }
      );
    } catch {
      editorWrap.removeAttribute(EDITOR_SHRINK_ATTR);
      return;
    }
    if (!anim) {
      editorWrap.removeAttribute(EDITOR_SHRINK_ATTR);
      return;
    }
    activeShrinkAnim = anim;
    const settle = () => {
      if (shrinkToken !== token) {
        return;
      }
      clearEditorShrink(false);
    };
    if (typeof anim.addEventListener === "function") {
      anim.addEventListener("finish", settle, { once: true });
      anim.addEventListener("cancel", settle, { once: true });
    }
    if (anim.finished && typeof anim.finished.then === "function") {
      anim.finished.then(settle, settle);
    }
    cancelShrinkFallback = scheduleEditorTimeout(
      editorWrap,
      settle,
      EDITOR_SHRINK_DURATION_MS + EDITOR_SHRINK_FALLBACK_BUFFER_MS
    );
    stopShrinkHostWatch = onActiveHostChange(() => {
      if (shrinkToken !== token) {
        return;
      }
      clearEditorShrink(true);
    });
  }

  function snapshotEditorHeight(): void {
    const height = measureEditorHeight();
    if (height > lastObservedEditorHeight) {
      lastObservedEditorHeight = height;
    }
  }

  function autosizeInputInternal(source: "user" | "sync" | "programmatic"): void {
    if (source === "user" || input.value !== "") {
      clearEditorShrink(true);
    }
    const prevHeight = lastObservedEditorHeight;
    if (!supportsFieldSizing()) {
      input.style.height = "";
      input.style.overflowY = "hidden";
      if (input.value !== "") {
        const naturalHeight = input.scrollHeight;
        if (naturalHeight > 0) {
          input.style.height = `${Math.min(naturalHeight, INPUT_MAX_HEIGHT)}px`;
          input.style.overflowY = naturalHeight > INPUT_MAX_HEIGHT ? "auto" : "hidden";
        }
      }
    }
    const nextHeight = measureEditorHeight();
    if (source === "programmatic" && input.value === "") {
      if (prevHeight > 0 && nextHeight > 0 && prevHeight - nextHeight > EDITOR_SHRINK_MIN_DELTA_PX) {
        lastObservedEditorHeight = nextHeight;
        animateEditorShrink(prevHeight, nextHeight);
      } else if (!activeShrinkAnim) {
        lastObservedEditorHeight = nextHeight;
      }
    } else if (!activeShrinkAnim) {
      lastObservedEditorHeight = nextHeight;
    }
    updateSendBtnState();
  }

  function autosizeInput(): void {
    autosizeInputInternal("programmatic");
  }

  function cancelAnimations(): void {
    clearEditorShrink(true);
    waitStripMotion?.cancelAnimations();
  }

  function imageSendBlockReason(text: string): string | null {
    if (deps.isImageProcessing?.()) {
      return IMAGE_PROCESSING_NOTICE;
    }
    if (deps.isAttachmentProcessing?.()) {
      return ATTACHMENT_PROCESSING_NOTICE;
    }
    if (!text.trim() && !(deps.hasAttachedSkill?.() ?? false)) {
      const hasImages = Boolean(deps.hasInputImages?.());
      const hasAttachments = Boolean(deps.hasInputAttachments?.());
      const hasQuote = Boolean(deps.hasInputQuote?.());
      if (hasImages && !hasAttachments && !hasQuote) {
        return IMAGE_TEXT_REQUIRED_NOTICE;
      }
      if (hasQuote && !hasImages && !hasAttachments) {
        return QUOTE_TEXT_REQUIRED_NOTICE;
      }
      if (hasImages || hasAttachments || hasQuote) {
        return ATTACHMENT_TEXT_REQUIRED_NOTICE;
      }
    }
    return null;
  }

  async function sendViaInputBox(text: string, options: SendViaInputBoxOptions = {}): Promise<boolean> {
    const prevValue = input.value;
    const hasDraft =
      Boolean(prevValue.trim()) ||
      Boolean(deps.hasInputImages?.()) ||
      Boolean(deps.hasInputAttachments?.()) ||
      Boolean(deps.hasInputQuote?.());
    if (options.preserveDraft && hasDraft) {
      deps.onNotice?.("已保留未发送草稿，本次未自动发送。", 4000);
      input.focus?.();
      return false;
    }
    input.value = text;
    autosizeInputInternal("sync");
    const blockReason = imageSendBlockReason(text);
    if (blockReason) {
      if (options.restoreOnReject) {
        input.value = prevValue;
        autosizeInputInternal("sync");
        updateSendBtnState();
        dispatchCrossDocEvent(input, "input", { bubbles: true });
      }
      deps.onNotice?.(blockReason, 3000);
      return false;
    }
    snapshotEditorHeight();
    const verdict = options.interactionAnchor
      ? await chatRuntime.sendTurn(text, { interactionAnchor: options.interactionAnchor })
      : await chatRuntime.sendTurn(text);
    if (verdict !== "accepted") {
      if (options.restoreOnReject) {
        input.value = prevValue;
        autosizeInputInternal("sync");
        updateSendBtnState();
        dispatchCrossDocEvent(input, "input", { bubbles: true });
      }
      return false;
    }
    return true;
  }

  async function sendDetachedPrompt(text: string, options?: SendTurnOptions): Promise<boolean> {
    const verdict = await chatRuntime.sendTurn(text, { ...options, preserveInputDraft: true });
    return verdict === "accepted";
  }

  async function sendFromUi(): Promise<void> {
    const blockReason = imageSendBlockReason(input.value);
    if (blockReason) {
      deps.onNotice?.(blockReason, 3000);
      return;
    }
    const hasSkill = deps.hasAttachedSkill?.() ?? false;
    if (!input.value.trim() && !hasSkill) {
      return;
    }
    const interactionAnchor = deps.getManualPromptAnchor?.();
    const prepared = deps.prepareManualSend?.(input.value);
    const outgoing = prepared
      ? prepared.text
      : deps.prepareManualPrompt
        ? deps.prepareManualPrompt(input.value)
        : input.value;
    const sendOptions: SendTurnOptions | undefined =
      prepared?.options || interactionAnchor
        ? {
            ...(prepared?.options ?? {}),
            ...(interactionAnchor ? { interactionAnchor } : {})
          }
        : undefined;
    snapshotEditorHeight();
    const verdict = sendOptions
      ? await chatRuntime.sendTurn(outgoing, sendOptions)
      : await chatRuntime.sendTurn(outgoing);
    if (verdict === "accepted") {
      deps.onManualPromptAccepted?.();
    } else if (verdict === "ignored" && subtitleWaitActive) {
      deps.onNotice?.(SUBTITLE_WAIT_NOTICE, 3000);
    }
  }

  function bind(): void {
    const options = deps.signal ? { signal: deps.signal } : undefined;
    waitCancel?.addEventListener("click", () => {
      if (!subtitleWaitActive) {
        return;
      }
      cancelRequested = true;
      deps.onCancelSubtitleWait?.();
    }, options);
    if (deps.supportsShortcuts !== false) {
      input.addEventListener("keydown", (e) => {
        if (deps.onInputKeyDown?.(e)) {
          return;
        }
        if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          void sendFromUi();
        }
      }, options);
    }
    input.addEventListener("paste", (e) => {
      onPasteImage?.(e);
    }, options);
    input.addEventListener("input", () => {
      autosizeInputInternal("user");
      updateSendBtnState();
    }, options);
    input.addEventListener("focus", () => {
      autosizeInputInternal("sync");
    }, options);
    input.addEventListener("blur", () => {
      autosizeInputInternal("sync");
    }, options);

    sendBtn.addEventListener("click", () => {
      if (sendBtn.classList.contains("is-stop")) {
        chatRuntime.stopActiveStream();
        return;
      }
      if (sendBtn.classList.contains("is-live")) {
        deps.onStartLive?.();
        return;
      }
      void sendFromUi();
    }, options);
  }

  return {
    bind,
    autosizeInput,
    cancelAnimations,
    updateSendBtnState,
    syncSendState: updateSendBtnState,
    setStreamingUiState,
    setSubtitleWaitUi,
    sendViaInputBox,
    sendDetachedPrompt
  };
}
