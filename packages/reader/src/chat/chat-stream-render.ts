import type { NoteExportTarget } from "@biliscript/core/settings/defaults";
import type { TimestampNavDeps } from "../ui/timestamp-nav.js";
import type { ImagePart } from "@biliscript/core/ai/types";
import type { ToolApprovalDecision, ToolApprovalRequest } from "@biliscript/core/ai/tool-registry";
import type { TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import { createChatImageViewer } from "./chat-image-viewer.js";
import { createChatTextViewer } from "./chat-text-viewer.js";
import type { ChatMessageQuote, SlashSkillMeta } from "./conversation-types.js";
import type { ChatToolStatusEvent } from "@biliscript/core/ai/chat-protocol";
import type { ChatSearchSource, HistorySearchTurn } from "./search-sources.js";
import { createInPlaceTurnController } from "./render/in-place-turn.js";
import { createMessageActionsController, type SaveNoteActionResult } from "./render/message-actions.js";
import { createSmoothScrollFollower } from "./render/smooth-scroll-follow.js";
import { bindScrollTopRecede, syncScrollTopRecedeState } from "../ui/spring-motion.js";
import { createSourceSheet } from "./render/source-sheet.js";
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
  markUserMessageCommitted?: (node: HTMLDivElement, historyIndex: number) => void;
  removeMessagesFrom?: (node: HTMLDivElement) => void;
  appendAssistantMessage: (opts?: { source?: ChatMessageSource; runId?: string; messageId?: string }) => ChatAssistantTurn;
  beginInPlaceTurn: (node: HTMLDivElement, options: BeginInPlaceTurnOptions) => ChatInPlaceSession;
  setRegenerationDisabled: (disabled: boolean) => void;
  clearUncommittedFailedTurns?: () => void;
  closeImageViewer?: (opts?: { restoreFocus?: boolean }) => void;
  clear: () => void;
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
  finish: (opts?: { raw?: unknown; thinking?: string; stopped?: boolean; userPrompt?: string; sources?: ChatSearchSource[]; historyIndex?: number }) => string;
  fail: (
    text: string,
    opts?: {
      onRetry?: () => void;
      onRetryWithSubtitle?: () => void;
      onGrantPermission?: () => void;
      grantingPermission?: boolean;
      searchStatus?: "failed" | "cancelled";
    }
  ) => void;
  updateFailure?: (
    text: string,
    opts?: {
      onRetry?: () => void;
      onRetryWithSubtitle?: () => void;
      onGrantPermission?: () => void;
      grantingPermission?: boolean;
    }
  ) => void;
  stop: (reason: string, opts?: { userPrompt?: string; historyIndex?: number }) => { raw: string; body: boolean };
  markTruncated: (text: string) => void;
  applySearchStatus: (msg: ChatToolStatusEvent) => void;
  showToolApproval?: (request: ToolApprovalRequest, onDecision: (decision: ToolApprovalDecision) => void) => void;
  cancelToolApproval?: (requestId?: string) => void;
  attachSearchTimelineCard: (turn: HistorySearchTurn) => void;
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

  const smoothScrollFollower = createSmoothScrollFollower({
    element: deps.messages,
    onUserInterrupt: () => {
      shouldAutoScrollMessages = false;
    }
  });

  function cancelScrollFollow(): void {
    smoothScrollFollower.cancel();
  }

  function isScrollFollowActive(): boolean {
    return smoothScrollFollower.isActive();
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
    smoothScrollFollower.cancel();
    const target = deps.messages.scrollHeight;
    if (instant && typeof deps.messages.scrollTo === "function") {
      deps.messages.scrollTo({ top: target, behavior: "instant" });
    } else {
      deps.messages.scrollTop = target;
    }
    syncScrollTopRecedeState(deps.messages);
  }

  function setAutoScroll(value: boolean): void {
    shouldAutoScrollMessages = Boolean(value);
    if (!shouldAutoScrollMessages) {
      smoothScrollFollower.cancel();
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
    const syncSources = sourceSheet.bindTurn(node);
    if (node.querySelector(".chat-thought-chain")) syncSources(thoughtChain.takeSearchSources(node));
    let thinkingEnded = false;
    let accumulatedThinking = opts?.initialThinking || "";
    let segmentThinking = opts?.initialThinking || "";
    let terminalHistoryIndex: number | undefined;

    function setSubtitleContextCount(count: number): void {
      thoughtChain.setSubtitleContextCount(node, count);
    }

    function appendToken(token: unknown): void {
      thinkingEnded = true;
      tokenStream.appendToken(node, token);
    }

    function appendThinking(text: unknown): void {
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
      syncSources([]);
      tokenStream.resetStreamPreservingCursor(node);
      thinkingEnded = false;
    }

    function finish({
      raw,
      thinking,
      stopped = false,
      userPrompt = "",
      sources,
      historyIndex
    }: {
      raw?: unknown;
      thinking?: string;
      stopped?: boolean;
      userPrompt?: string;
      sources?: ChatSearchSource[];
      historyIndex?: number;
    } = {}): string {
      terminalHistoryIndex = historyIndex;
      thoughtChain.flushPendingThinking(node);
      tokenStream.cancelFlush();
      tokenStream.clearTailReveal(node);
      if (!stopped) {
        thoughtChain.completeVideoNavigation(node);
      }
      thoughtChain.settleTools(node, "cancelled");
      const text = raw === undefined ? tokenStream.getRaw(node) : String(raw ?? "");
      const results = sources ?? thoughtChain.takeSearchSources(node);
      const finalThinking = typeof thinking === "string" && thinking.trim() ? thinking : accumulatedThinking;
      if (stopped) {
        const label = "已停止生成";
        if (text.trim()) {
          messageActions.renderAssistantMessage(node, text, {
            userPrompt,
            sources: results,
            ...(historyIndex !== undefined ? { historyIndex } : {}),
            stopped: true,
            thinking: finalThinking
          });
          messageActions.appendBadge(node, "chat-msg-stopped", label);
          syncSources(results);
          return text;
        }
        node.innerHTML = "";
        const chainRoot = thoughtChain.applyTerminalThinkingFallback(node, {
          mode: "stopped-without-body",
          thinking: finalThinking,
          createIfMissing: true
        });
        if (chainRoot) {
          node.appendChild(chainRoot);
        }
        node.appendChild(
          messageActions.createActionBar(node, {
            stopped: true,
            ...(historyIndex !== undefined ? { historyIndex } : {})
          })
        );
        messageActions.appendBadge(node, "chat-msg-stopped", label);
        syncSources(results);
        return text;
      }
      messageActions.renderAssistantMessage(node, text, {
        userPrompt,
        sources: results,
        ...(historyIndex !== undefined ? { historyIndex } : {}),
        thinking: finalThinking
      });
      syncSources(results);
      return text;
    }

    function fail(
      text: string,
      failOpts?: {
        onRetry?: () => void;
        onRetryWithSubtitle?: () => void;
        onGrantPermission?: () => void;
        grantingPermission?: boolean;
        searchStatus?: "failed" | "cancelled";
      }
    ): void {
      thoughtChain.flushPendingThinking(node);
      tokenStream.cancelFlush();
      tokenStream.clearTailReveal(node);
      thoughtChain.settleTools(node, failOpts?.searchStatus ?? "failed");
      thoughtChain.cancelAllThinkingFrames(node);
      const keptChainRoot = thoughtChain.applyTerminalThinkingFallback(node, { mode: "failed" });
      node.innerHTML = "";
      if (keptChainRoot) {
        node.appendChild(keptChainRoot);
      }
      messageActions.appendBadge(node, "chat-msg-error", text);
      if (failOpts?.onRetry || failOpts?.onRetryWithSubtitle || failOpts?.onGrantPermission) {
        node.appendChild(
          messageActions.createRetryActionBar({
            ...(failOpts.onRetry ? { onRetry: failOpts.onRetry } : {}),
            ...(failOpts.onRetryWithSubtitle ? { onRetryWithSubtitle: failOpts.onRetryWithSubtitle } : {}),
            ...(failOpts.onGrantPermission
              ? {
                  onGrantPermission: failOpts.onGrantPermission,
                  grantingPermission: Boolean(failOpts.grantingPermission)
                }
              : {})
          })
        );
      }
      syncSources(thoughtChain.takeSearchSources(node));
    }

    function updateFailure(
      text: string,
      updateOpts?: {
        onRetry?: () => void;
        onRetryWithSubtitle?: () => void;
        onGrantPermission?: () => void;
        grantingPermission?: boolean;
      }
    ): void {
      const errorEl = node.querySelector<HTMLElement>(":scope > .chat-msg-error");
      if (errorEl) {
        errorEl.textContent = text;
      } else {
        messageActions.appendBadge(node, "chat-msg-error", text);
      }
      node.querySelectorAll(":scope > .chat-msg-actions").forEach((el) => el.remove());
      if (updateOpts?.onRetry || updateOpts?.onRetryWithSubtitle || updateOpts?.onGrantPermission) {
        node.appendChild(
          messageActions.createRetryActionBar({
            ...(updateOpts.onRetry ? { onRetry: updateOpts.onRetry } : {}),
            ...(updateOpts.onRetryWithSubtitle ? { onRetryWithSubtitle: updateOpts.onRetryWithSubtitle } : {}),
            ...(updateOpts.onGrantPermission
              ? {
                  onGrantPermission: updateOpts.onGrantPermission,
                  grantingPermission: Boolean(updateOpts.grantingPermission)
                }
              : {})
          })
        );
      }
      syncSources(thoughtChain.takeSearchSources(node));
    }

    function stop(
      reason: string,
      { userPrompt = "", historyIndex }: { userPrompt?: string; historyIndex?: number } = {}
    ): { raw: string; body: boolean } {
      terminalHistoryIndex = historyIndex;
      thoughtChain.flushPendingThinking(node);
      tokenStream.cancelFlush();
      tokenStream.clearTailReveal(node);
      thoughtChain.settleTools(node, "cancelled");
      const text = tokenStream.getRaw(node);
      const results = thoughtChain.takeSearchSources(node);
      const label = reason || "已停止生成";
      if (text.trim()) {
        messageActions.renderAssistantMessage(node, text, {
          userPrompt,
          sources: results,
          ...(historyIndex !== undefined ? { historyIndex } : {}),
          stopped: true,
          thinking: accumulatedThinking
        });
        messageActions.appendBadge(node, "chat-msg-stopped", label);
        syncSources(results);
        return { raw: text, body: true };
      }
      thoughtChain.cancelAllThinkingFrames(node);
      const keptRoot = thoughtChain.applyTerminalThinkingFallback(node, {
        mode: "stopped-without-body",
        createIfMissing: false
      });
      if (keptRoot) {
        tokenStream.detachStreamDom(node);
        node.appendChild(
          messageActions.createActionBar(node, {
            stopped: true,
            ...(historyIndex !== undefined ? { historyIndex } : {})
          })
        );
        messageActions.appendBadge(node, "chat-msg-stopped", label);
        syncSources(results);
        return { raw: text, body: false };
      }
      node.innerHTML = "";
      messageActions.appendBadge(node, "chat-msg-stopped", label);
      return { raw: text, body: false };
    }

    function markTruncated(text: string): void {
      messageActions.markTruncated(node, text, terminalHistoryIndex);
    }

    function applySearchStatus(msg: ChatToolStatusEvent): void {
      thoughtChain.applySearchStatus(node, msg);
      if (msg.status === "done") syncSources(thoughtChain.takeSearchSources(node));
      scrollToBottom(false, { smoothFollow: true });
    }

    function showToolApproval(
      request: ToolApprovalRequest,
      onDecision: (decision: ToolApprovalDecision) => void
    ): void {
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
      tokenStream.cancelFlush();
      smoothScrollFollower.cancel();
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
      finish,
      fail,
      updateFailure,
      stop,
      markTruncated,
      applySearchStatus,
      showToolApproval,
      cancelToolApproval,
      attachSearchTimelineCard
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
      return messageActions.appendUserMessageNode(text, source, messageId, images, {
        ...(attachments.length ? { attachments } : {}),
        ...(slashSkill ? { slashSkill } : {}),
        ...(userInput !== undefined ? { userInput } : {}),
        ...(quote ? { quote } : {}),
        ...(historyIndex !== undefined ? { historyIndex } : {})
      });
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
      tokenStream.cancelFlush();
      smoothScrollFollower.cancel();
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
