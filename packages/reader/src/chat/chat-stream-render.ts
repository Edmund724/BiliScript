import type { NoteExportTarget } from "@biliscript/core/settings/defaults";
import type { TimestampNavDeps } from "../ui/timestamp-nav.js";
import type { ImagePart } from "@biliscript/core/ai/types";
import type { ToolApprovalDecision, ToolApprovalRequest } from "@biliscript/core/ai/tool-registry";
import type { TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import { createChatImageViewer } from "./chat-image-viewer.js";
import { createChatTextViewer } from "./chat-text-viewer.js";
import type { ChatMessageQuote, SlashSkillMeta } from "./conversation-types.js";
import type { ChatToolStatusEvent } from "@biliscript/core/ai/chat-protocol";
import type { BrowserSource } from "@biliscript/core/ai/browser-receipt";
import type { WebSource } from "@biliscript/core/ai/conversation-types";
import type { ChatSearchSource, HistorySearchTurn } from "./search-sources.js";
import { createInPlaceTurnController } from "./render/in-place-turn.js";
import {
  createMessageActionsController,
  type RenderAssistantMessageOptions,
  type RetryActionBarOptions,
  type SaveNoteActionResult
} from "./render/message-actions.js";
import { createSmoothScrollFollower } from "./render/smooth-scroll-follow.js";
import { bindScrollTopRecede, syncScrollTopRecedeState } from "../ui/spring-motion.js";
import { collectNumberedPages, createSourceSheet } from "./render/source-sheet.js";
import { createSourcePreviewController } from "./render/source-preview.js";
import { createThinkingBufferController } from "./render/thinking-buffer.js";
import { createThoughtChainController } from "./render/thought-chain.js";
import { createTokenStreamController } from "./render/token-stream.js";

export interface ChatStreamRendererDeps {
  messages: HTMLElement;
  getTimestampNavDeps: () => TimestampNavDeps;
  smoothStream?: boolean;
  onEditUserMessage?: (historyIndex: number, node: HTMLDivElement) => void;
  onRegenerate?: (historyIndex: number, node: HTMLDivElement) => void;
  onContinue?: (historyIndex: number, node: HTMLDivElement) => void;
  onSaveNote?: (
    historyIndex: number,
    raw: string,
    button: HTMLButtonElement
  ) => Promise<SaveNoteActionResult | boolean | void> | SaveNoteActionResult | boolean | void;
  onAppendToNote?: (
    historyIndex: number,
    raw: string,
    button: HTMLButtonElement
  ) => Promise<SaveNoteActionResult | boolean | void> | SaveNoteActionResult | boolean | void;
  getNoteExportTarget?: () => NoteExportTarget;
  onSpeak?: (messageId: string, button: HTMLButtonElement, content: HTMLElement) => Promise<void> | void;
  onClear?: () => void;
  isRegenerationDisabled?: () => boolean;
  onNotice?: (message: string) => void;
  onAutoScrollReset?: () => void;
}

export type ChatMessageSource = "live" | "replay";

export interface ChatInPlaceSession {
  turn: ChatAssistantTurn;
  commit: () => void;
  restore: () => void;
}

export interface BeginInPlaceTurnOptions {
  mode: "replace" | "continue";
  initialRaw?: string;
  thinking?: string;
}

export interface AppendUserMessageOptions {
  source?: ChatMessageSource;
  messageId?: string;
  images?: ImagePart[];
  attachments?: TextAttachmentPart[];
  slashSkill?: SlashSkillMeta;
  userInput?: string;
  quote?: ChatMessageQuote;
  historyIndex?: number;
}

export interface ChatMessageArea {
  appendUserMessage: (text: string, opts?: AppendUserMessageOptions) => HTMLDivElement | void;
  prependLoadEarlierButton?: (remainingCount: number, onLoadEarlier: () => void) => void;
  setPendingSegmentDivider?: (label: string | null) => void;
  getContainer?: () => HTMLElement;
  markUserMessageCommitted?: (node: HTMLDivElement, historyIndex: number) => void;
  removeMessagesFrom?: (node: HTMLDivElement) => void;
  appendAssistantMessage: (opts?: { source?: ChatMessageSource; runId?: string; messageId?: string }) => ChatAssistantTurn;
  beginInPlaceTurn: (node: HTMLDivElement, options: BeginInPlaceTurnOptions) => ChatInPlaceSession;
  setRegenerationDisabled: (disabled: boolean) => void;
  clearUncommittedFailedTurns?: () => void;
  closeImageViewer?: (opts?: { restoreFocus?: boolean }) => void;
  clear: () => void;
}

interface FinishOptions extends RenderAssistantMessageOptions {
  raw?: unknown;
  webSources?: WebSource[];
  browserSources?: BrowserSource[];
}

function mergeCitationSources(
  results: readonly ChatSearchSource[],
  pages: ReadonlyMap<number, WebSource>
): ChatSearchSource[] {
  if (!pages.size) return [...results];
  const merged = [...results];
  for (const [index, page] of pages) {
    if (index < 1) continue;
    merged[index - 1] = { title: page.title, url: page.url, snippet: "" };
  }
  return merged;
}

interface FailureOptions extends RetryActionBarOptions {
  searchStatus?: "failed" | "cancelled";
}

export interface ChatAssistantTurn {
  node?: HTMLDivElement;
  setSubtitleContextCount?: (count: number) => void;
  appendToken: (token: unknown) => void;
  appendThinking: (text: unknown) => void;
  getThinking?: () => string;
  getElapsedMs?: () => number | undefined;
  restoreElapsedMs?: (elapsedMs: number) => void;
  getSegmentThinking?: () => string;
  consumeSegmentThinking?: () => string;
  reset: () => void;
  discard: () => void;
  finish: (opts?: FinishOptions) => string;
  fail: (text: string, opts?: FailureOptions) => void;
  updateFailure?: (text: string, opts?: RetryActionBarOptions) => void;
  stop: (reason: string, opts?: Pick<FinishOptions, "userPrompt" | "historyIndex" | "webSources">) => { raw: string; body: boolean };
  markTruncated: (text: string) => void;
  applySearchStatus: (msg: ChatToolStatusEvent) => void;
  showToolApproval?: (request: ToolApprovalRequest, onDecision: (decision: ToolApprovalDecision) => void) => void;
  cancelToolApproval?: (requestId?: string) => void;
  attachSearchTimelineCard: (turn: HistorySearchTurn) => void;
  setStatusNotice?: (text: string | null) => void;
}

export interface ChatStreamRenderer {
  scrollToBottom: (force?: boolean, opts?: { instant?: boolean; smoothFollow?: boolean }) => void;
  setAutoScroll: (value: boolean) => void;
  cancelScrollFollow: () => void;
  isScrollFollowActive: () => boolean;
  messageArea: ChatMessageArea;
}

export function createChatStreamRenderer(deps: ChatStreamRendererDeps): ChatStreamRenderer {
  const imageViewer = createChatImageViewer();
  const textViewer = createChatTextViewer();
  let shouldAutoScrollMessages = true;
  let pendingLayout: ResizeObserver | undefined;
  let streamLayout: ResizeObserver | undefined;

  const smoothScrollFollower = createSmoothScrollFollower({
    element: deps.messages,
    onUserInterrupt: () => {
      setAutoScroll(false);
    }
  });

  function cancelScrollFollow(): void {
    pendingLayout?.disconnect();
    pendingLayout = undefined;
    smoothScrollFollower.cancel();
  }

  function isScrollFollowActive(): boolean {
    return Boolean(pendingLayout) || smoothScrollFollower.isActive();
  }

  function stopWatchingStream(observer: ResizeObserver | undefined): void {
    if (!observer || observer !== streamLayout) return;
    observer.disconnect();
    streamLayout = undefined;
  }

  function watchStreamLayout(node: HTMLDivElement): ResizeObserver | undefined {
    const { messages } = deps;
    const Observer = messages.ownerDocument.defaultView?.ResizeObserver;
    if (!Observer || !node.classList.contains("chat-msg-streaming")) return;
    streamLayout?.disconnect();
    streamLayout = new Observer(() => {
      if (!node.isConnected || !messages.clientHeight || smoothScrollFollower.isActive()) return;
      scrollToBottom(false, { smoothFollow: true });
    });
    streamLayout.observe(node);
    streamLayout.observe(messages);
    return streamLayout;
  }

  function alignBottomAfterLayout(): void {
    const { messages } = deps;
    const Observer = messages.ownerDocument.defaultView?.ResizeObserver;
    if (pendingLayout || !Observer || !messages.isConnected) return;
    pendingLayout = new Observer((_, observer) => {
      observer.disconnect();
      pendingLayout = undefined;
      if (!shouldAutoScrollMessages || !messages.isConnected) return;
      smoothScrollFollower.snapInstant(true);
      syncScrollTopRecedeState(messages);
    });
    pendingLayout.observe(messages);
  }

  function resetAutoScrollToBottom(): void {
    setAutoScroll(true);
    scrollToBottom(true, { instant: true });
    deps.onAutoScrollReset?.();
  }

  function scrollToBottom(
    force = false,
    { instant = false, smoothFollow = false }: { instant?: boolean; smoothFollow?: boolean } = {}
  ): void {
    if (!force && !shouldAutoScrollMessages) {
      return;
    }
    if (smoothFollow && !instant) {
      smoothScrollFollower.follow();
      return;
    }
    if (instant) {
      smoothScrollFollower.snapInstant(true);
      alignBottomAfterLayout();
    } else {
      cancelScrollFollow();
      deps.messages.scrollTop = deps.messages.scrollHeight;
    }
    syncScrollTopRecedeState(deps.messages);
  }

  function setAutoScroll(value: boolean): void {
    shouldAutoScrollMessages = Boolean(value);
    if (!shouldAutoScrollMessages) {
      cancelScrollFollow();
    }
  }

  bindScrollTopRecede(deps.messages);
  const sourcePreview = createSourcePreviewController({ messages: deps.messages });
  const sourceSheet = createSourceSheet(deps.messages, sourcePreview);
  const thinkingBuffer = createThinkingBufferController({ scrollToBottom });
  const thoughtChain = createThoughtChainController({
    messages: deps.messages,
    imageViewer,
    thinkingBuffer,
    sourcePreview
  });
  const tokenStream = createTokenStreamController({
    isSmoothStream: () => Boolean(deps.smoothStream),
    scrollToBottom,
    onBodyStart: (node) => thoughtChain.collapseOnBodyStart(node),
    getTimestampNavDeps: deps.getTimestampNavDeps
  });
  const messageActions = createMessageActionsController({
    messages: deps.messages,
    imageViewer,
    textViewer,
    getTimestampNavDeps: deps.getTimestampNavDeps,
    ...(deps.onEditUserMessage !== undefined ? { onEditUserMessage: deps.onEditUserMessage } : {}),
    ...(deps.onRegenerate !== undefined ? { onRegenerate: deps.onRegenerate } : {}),
    ...(deps.onContinue !== undefined ? { onContinue: deps.onContinue } : {}),
    ...(deps.onSaveNote !== undefined ? { onSaveNote: deps.onSaveNote } : {}),
    ...(deps.onAppendToNote !== undefined ? { onAppendToNote: deps.onAppendToNote } : {}),
    ...(deps.getNoteExportTarget !== undefined ? { getNoteExportTarget: deps.getNoteExportTarget } : {}),
    ...(deps.onSpeak !== undefined ? { onSpeak: deps.onSpeak } : {}),
    ...(deps.isRegenerationDisabled !== undefined ? { isRegenerationDisabled: deps.isRegenerationDisabled } : {}),
    ...(deps.onNotice !== undefined ? { onNotice: deps.onNotice } : {}),
    onLiveAppend: resetAutoScrollToBottom,
    tokenStream,
    sourcePreview,
    thoughtChain
  });

  function createTurnHandle(node: HTMLDivElement, opts?: { initialThinking?: string }): ChatAssistantTurn {
    const layout = watchStreamLayout(node);
    const syncSources = sourceSheet.bindTurn(node);
    function syncToolSources(): void {
      syncSources(thoughtChain.takeSearchSources(node), collectNumberedPages([], thoughtChain.takeBrowserSources(node)));
    }
    if (node.querySelector(".chat-thought-chain")) syncToolSources();
    let thinkingEnded = false;
    let accumulatedThinking = opts?.initialThinking || "";
    let segmentThinking = opts?.initialThinking || "";
    let terminalHistoryIndex: number | undefined;
    let statusNotice: string | null = null;
    let statusNoticeEl: HTMLDivElement | null = null;

    function syncStatusNotice(): void {
      if (!statusNotice) {
        statusNoticeEl?.remove();
        statusNoticeEl = null;
        delete node.dataset.hasStreamStatus;
        return;
      }
      if (!statusNoticeEl) {
        const doc = node.ownerDocument;
        statusNoticeEl = doc.createElement("div");
        statusNoticeEl.className = "chat-stream-status";
        statusNoticeEl.setAttribute("role", "status");
        statusNoticeEl.setAttribute("aria-live", "polite");
      }
      statusNoticeEl.textContent = statusNotice;
      const chainRoot = node.querySelector(":scope > .chat-thought-chain");
      const anchor = chainRoot ? chainRoot.nextSibling : node.firstChild;
      if (statusNoticeEl.parentNode !== node || statusNoticeEl.previousSibling !== chainRoot) {
        node.insertBefore(statusNoticeEl, anchor);
      }
      node.dataset.hasStreamStatus = "1";
    }

    function setStatusNotice(text: string | null): void {
      const normalized = typeof text === "string" ? text.trim() : "";
      statusNotice = normalized || null;
      syncStatusNotice();
    }

    function setSubtitleContextCount(count: number): void {
      thoughtChain.setSubtitleContextCount(node, count);
    }

    function appendToken(token: unknown): void {
      setStatusNotice(null);
      thinkingEnded = true;
      tokenStream.appendToken(node, token);
    }

    function appendThinking(text: unknown): void {
      setStatusNotice(null);
      const chunk = String(text ?? "");
      accumulatedThinking += chunk;
      segmentThinking += chunk;
      const forceNewStep = thinkingEnded;
      if (thinkingEnded) {
        thinkingEnded = false;
      }
      thoughtChain.appendThinkingStep(node, text, forceNewStep);
    }

    function getThinking(): string {
      return accumulatedThinking;
    }

    function getSegmentThinking(): string {
      return segmentThinking;
    }

    function consumeSegmentThinking(): string {
      const current = segmentThinking;
      segmentThinking = "";
      return current;
    }

    function reset(): void {
      accumulatedThinking = "";
      segmentThinking = "";
      tokenStream.cancelFlush();
      thoughtChain.clearThoughtChain(node);
      syncSources([], new Map());
      tokenStream.resetStreamPreservingCursor(node);
      thinkingEnded = false;
      syncStatusNotice();
    }

    function settleStream(status: "finished" | "failed" | "cancelled"): void {
      setStatusNotice(null);
      stopWatchingStream(layout);
      thoughtChain.flushPendingThinking(node);
      tokenStream.cancelFlush();
      tokenStream.clearTailReveal(node);
      if (status === "finished") thoughtChain.completeVideoNavigation(node);
      thoughtChain.settleTools(node, status === "finished" ? "cancelled" : status);
    }

    function renderAnswer(options: FinishOptions, liveStopReason?: string): string {
      const { raw, thinking, userPrompt = "", sources, historyIndex } = options;
      const liveStop = liveStopReason !== undefined;
      const stopped = liveStop || options.stopped === true;
      terminalHistoryIndex = historyIndex;
      settleStream(stopped ? "cancelled" : "finished");
      const text = raw === undefined ? tokenStream.getRaw(node) : String(raw ?? "");
      const results = sources ?? thoughtChain.takeSearchSources(node);
      const pages = collectNumberedPages(options.webSources ?? [], options.browserSources ?? thoughtChain.takeBrowserSources(node));
      const finalThinking = typeof thinking === "string" && thinking.trim() ? thinking : accumulatedThinking;
      const history = historyIndex !== undefined ? { historyIndex } : {};
      const label = liveStopReason || "已停止生成";
      if (stopped && !text.trim()) {
        if (liveStop) {
          thoughtChain.cancelAllThinkingFrames(node);
          const keptRoot = thoughtChain.applyTerminalThinkingFallback(node, {
            mode: "stopped-without-body",
            createIfMissing: false
          });
          if (!keptRoot) {
            node.innerHTML = "";
            messageActions.appendBadge(node, "chat-msg-stopped", label);
            return text;
          }
          tokenStream.detachStreamDom(node);
        } else {
          node.innerHTML = "";
          const chainRoot = thoughtChain.applyTerminalThinkingFallback(node, {
            mode: "stopped-without-body",
            thinking: finalThinking,
            createIfMissing: true
          });
          if (chainRoot) node.appendChild(chainRoot);
        }
        node.appendChild(messageActions.createActionBar(node, { ...history, stopped: true }));
      } else {
        messageActions.renderAssistantMessage(node, text, {
          ...history,
          userPrompt,
          sources: mergeCitationSources(results, pages),
          stopped,
          thinking: finalThinking
        });
      }
      if (stopped) messageActions.appendBadge(node, "chat-msg-stopped", label);
      syncSources(results, pages);
      return text;
    }

    function fail(text: string, options?: FailureOptions): void {
      settleStream(options?.searchStatus ?? "failed");
      thoughtChain.cancelAllThinkingFrames(node);
      const keptChainRoot = thoughtChain.applyTerminalThinkingFallback(node, { mode: "failed" });
      node.innerHTML = "";
      if (keptChainRoot) node.appendChild(keptChainRoot);
      updateFailure(text, options);
    }

    function updateFailure(text: string, options?: RetryActionBarOptions): void {
      const errorEl = node.querySelector<HTMLElement>(":scope > .chat-msg-error");
      if (errorEl) {
        errorEl.textContent = text;
      } else {
        messageActions.appendBadge(node, "chat-msg-error", text);
      }
      node.querySelectorAll(":scope > .chat-msg-actions").forEach((el) => el.remove());
      if (options?.onRetry || options?.onRetryWithSubtitle || options?.onGrantPermission) {
        node.appendChild(messageActions.createRetryActionBar({ ...options }));
      }
      syncToolSources();
    }

    function markTruncated(text: string): void {
      messageActions.markTruncated(node, text, terminalHistoryIndex);
    }

    function applySearchStatus(msg: ChatToolStatusEvent): void {
      if (msg.status === "searching") {
        setStatusNotice(null);
      }
      thoughtChain.applySearchStatus(node, msg);
      if (msg.status === "done") syncToolSources();
      scrollToBottom(false, { smoothFollow: true });
    }

    function showToolApproval(
      request: ToolApprovalRequest,
      onDecision: (decision: ToolApprovalDecision) => void
    ): void {
      setStatusNotice(null);
      thoughtChain.showToolApproval(node, request, onDecision);
      scrollToBottom(false, { smoothFollow: true });
    }

    function cancelToolApproval(requestId?: string): void {
      thoughtChain.cancelToolApproval(node, requestId);
    }

    function attachSearchTimelineCard(turn: HistorySearchTurn): void {
      thoughtChain.attachHistorySearchToThoughtChain(node, turn);
    }

    function discard(): void {
      setStatusNotice(null);
      stopWatchingStream(layout);
      tokenStream.cancelFlush();
      cancelScrollFollow();
      thoughtChain.settleTools(node, "cancelled");
      thoughtChain.cancelAllThinkingFrames(node);
      tokenStream.resetState(node);
    }

    return {
      node,
      setSubtitleContextCount,
      appendToken,
      appendThinking,
      getThinking,
      getElapsedMs: () => thoughtChain.getElapsedMs(node),
      restoreElapsedMs: (elapsedMs) => thoughtChain.restoreElapsedMs(node, elapsedMs),
      getSegmentThinking,
      consumeSegmentThinking,
      reset,
      discard,
      finish: (options) => renderAnswer(options ?? {}),
      fail,
      updateFailure,
      stop(reason, options = {}) {
        const raw = renderAnswer(options, reason);
        return { raw, body: Boolean(raw.trim()) };
      },
      markTruncated,
      applySearchStatus,
      showToolApproval,
      cancelToolApproval,
      attachSearchTimelineCard,
      setStatusNotice
    };
  }

  const inPlaceTurn = createInPlaceTurnController({
    messages: deps.messages,
    setAutoScroll,
    scrollToBottom,
    ...(deps.onAutoScrollReset !== undefined ? { onAutoScrollReset: deps.onAutoScrollReset } : {}),
    tokenStream,
    thoughtChain,
    createTurnHandle
  });

  const messageArea: ChatMessageArea = {
    appendUserMessage(
      text,
      { source = "live", messageId, images = [], attachments = [], slashSkill, userInput, quote, historyIndex } = {}
    ) {
      deps.messages.querySelectorAll('[data-pending-segment-divider="1"]').forEach((el) => el.remove());
      return messageActions.appendUserMessageNode(text, source, messageId, images, {
        ...(attachments.length ? { attachments } : {}),
        ...(slashSkill ? { slashSkill } : {}),
        ...(userInput !== undefined ? { userInput } : {}),
        ...(quote ? { quote } : {}),
        ...(historyIndex !== undefined ? { historyIndex } : {})
      });
    },
    setPendingSegmentDivider(label) {
      deps.messages.querySelectorAll('[data-pending-segment-divider="1"]').forEach((el) => el.remove());
      const clean = label?.trim();
      if (!clean) return;
      const doc = deps.messages.ownerDocument;
      const divider = doc.createElement("div");
      divider.className = "chat-segment-divider chat-segment-divider--pending";
      divider.setAttribute("role", "separator");
      divider.dataset.pendingSegmentDivider = "1";
      const span = doc.createElement("span");
      span.textContent = clean;
      divider.appendChild(span);
      deps.messages.appendChild(divider);
      syncScrollTopRecedeState(deps.messages);
    },
    getContainer() {
      return deps.messages;
    },
    prependLoadEarlierButton(remainingCount, onLoadEarlier) {
      if (remainingCount <= 0) return;
      const doc = deps.messages.ownerDocument;
      const wrap = doc.createElement("div");
      wrap.className = "chat-load-earlier-wrap";
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "chat-load-earlier-btn";
      btn.textContent = `加载更早记录（剩余 ${remainingCount} 条）`;
      btn.addEventListener("click", onLoadEarlier, { once: true });
      wrap.appendChild(btn);
      deps.messages.prepend(wrap);
    },
    markUserMessageCommitted(node, historyIndex) {
      messageActions.markUserMessageCommitted(node, historyIndex);
    },
    removeMessagesFrom(node) {
      if (node.parentNode !== deps.messages) {
        return;
      }
      let cursor: Element | null = node;
      while (cursor) {
        const next: Element | null = cursor.nextElementSibling;
        cursor.remove();
        cursor = next;
      }
      syncScrollTopRecedeState(deps.messages);
    },
    appendAssistantMessage({ source = "live", runId, messageId } = {}) {
      return createTurnHandle(messageActions.appendAssistantMessageNode(source, runId, messageId));
    },
    beginInPlaceTurn: inPlaceTurn.beginInPlaceTurn,
    setRegenerationDisabled(disabled) {
      deps.messages
        .querySelectorAll<HTMLButtonElement>(
          ".chat-msg-regenerate-btn, .chat-msg-continue-btn, .chat-msg-retry-btn, .chat-msg-retry-subtitle-btn, .chat-msg-grant-permission-btn"
        )
        .forEach((button) => {
          button.disabled = disabled || button.dataset.granting === "1";
        });
    },
    clearUncommittedFailedTurns() {
      deps.messages.querySelectorAll('[data-uncommitted-failed-turn="1"]').forEach((el) => el.remove());
      syncScrollTopRecedeState(deps.messages);
    },
    closeImageViewer(opts) {
      sourceSheet.close(opts?.restoreFocus);
      imageViewer.close(opts?.restoreFocus);
      textViewer.close(opts?.restoreFocus);
    },
    clear() {
      stopWatchingStream(streamLayout);
      tokenStream.cancelFlush();
      cancelScrollFollow();
      messageActions.cancelLiveEnterAnimations();
      thoughtChain.cancelAllMotion();
      deps.onClear?.();
      sourceSheet.close(false);
      imageViewer.close(false);
      textViewer.close(false);
      deps.messages.innerHTML = "";
      deps.messages.scrollTop = 0;
      syncScrollTopRecedeState(deps.messages);
    }
  };

  return {
    scrollToBottom,
    setAutoScroll,
    cancelScrollFollow,
    isScrollFollowActive,
    messageArea
  };
}
