import type { GeneralSegmentBoundary } from "@biliscript/core/ai/conversation-types";
import { formatSegmentBoundaryLabel } from "@biliscript/core/ai/general-stream";
import type { ImagePart } from "@biliscript/core/ai/types";
import type { TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import type { NoteExportTarget } from "@biliscript/core/settings/defaults";
import { state } from "../../state/page-state.js";
import { normalizeNoteExportTarget } from "@biliscript/core/settings/validators";
import { getActiveReaderDocument, onActiveHostChange } from "../../shared/active-host.js";
import {
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
  writeActiveClipboardText,
} from "../../shared/cross-doc.js";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import {
  canUseTransientBlur,
  isPanelResizing,
  prefersReducedMotion
} from "../../ui/spring-motion.js";
import { flashCopyFailure, flashCopySuccess } from "../../ui/copy-feedback.js";
import { hydrateMarkdownContent, renderMarkdownStripped, stripThinkBlocks } from "../../ui/markdown.js";
import { reuseNativeWidgets } from "../../ui/native-widget-render.js";
import {
  getNoteExportActionVisual,
  syncNoteExportIconButton,
  type NoteExportActionVisual
} from "../../ui/note-export-visual.js";
import { renderUiIcon } from "../../ui/icon-registry.js";
import {
  READING_EDIT_ICON,
  READING_PLAY_ICON,
  READING_RESET_ICON,
  READING_SPEAKER_ICON
} from "../../ui/reading-icons.js";
import { linkifyAssistantTimestamps, type TimestampNavDeps } from "../../ui/timestamp-nav.js";
import { createChatImageViewButton, type ChatImageViewer } from "../chat-image-viewer.js";
import type { ChatMessageQuote, SlashSkillMeta } from "../conversation-types.js";
import { formatChatQuoteSingleLine } from "../message-quote.js";
import type { ChatTextViewer } from "../chat-text-viewer.js";
import { createUserTextAttachmentsStrip } from "./user-attachments.js";
import type { ChatSearchSource } from "../search-sources.js";
import type { SourcePreviewController } from "./source-preview.js";
import type { ThoughtChainController } from "./thought-chain.js";
import { CHAT_MARKDOWN_OPTIONS, type TokenStreamController } from "./token-stream.js";

export type MessageSource = "live" | "replay";

export interface SaveNoteActionResult {
  ok: boolean;
  error?: string;
  label?: string;
}

export type SaveNoteActionVisual = NoteExportActionVisual;

export function getSaveNoteActionVisual(target?: unknown): SaveNoteActionVisual {
  return getNoteExportActionVisual(target);
}

export function syncSaveNoteButtons(container: ParentNode | null | undefined, target?: unknown): void {
  if (!container) {
    return;
  }
  const resolvedTarget = target ?? state.settings?.noteExportTarget;
  container.querySelectorAll<HTMLButtonElement>(".chat-msg-save-note-btn").forEach((button) => {
    syncNoteExportIconButton(button, resolvedTarget);
  });
}

export interface CreateActionBarOptions {
  stopped?: boolean;
  historyIndex?: number;
  content?: HTMLElement;
  hasSpeakableContent?: boolean;
  cleanedRaw?: string;
}

export interface RenderAssistantMessageOptions {
  userPrompt?: string;
  sources?: ChatSearchSource[];
  historyIndex?: number;
  stopped?: boolean;
  thinking?: string;
}

export interface MessageActionsDeps {
  messages: HTMLElement;
  imageViewer: ChatImageViewer;
  textViewer?: ChatTextViewer;
  getTimestampNavDeps: () => TimestampNavDeps;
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
  isRegenerationDisabled?: () => boolean;
  onNotice?: (message: string) => void;
  onLiveAppend: () => void;
  tokenStream: TokenStreamController;
  sourcePreview: SourcePreviewController;
  thoughtChain: ThoughtChainController;
}

export interface RetryActionBarOptions {
  onRetry?: () => void;
  onRetryWithSubtitle?: () => void;
  onGrantPermission?: () => void;
  grantingPermission?: boolean;
}

export interface AppendUserMessageNodeExtra {
  attachments?: TextAttachmentPart[];
  slashSkill?: SlashSkillMeta;
  userInput?: string;
  quote?: ChatMessageQuote;
  historyIndex?: number;
  segmentBoundary?: GeneralSegmentBoundary;
}

export interface MessageActionsController {
  appendUserMessageNode: (
    text: string,
    source: MessageSource,
    messageId?: string,
    images?: ImagePart[],
    extra?: AppendUserMessageNodeExtra
  ) => HTMLDivElement;
  markUserMessageCommitted: (node: HTMLDivElement, historyIndex: number) => void;
  appendAssistantMessageNode: (
    source: MessageSource,
    runId?: string,
    messageId?: string
  ) => HTMLDivElement;
  createActionBar: (node: HTMLDivElement, opts?: CreateActionBarOptions) => HTMLDivElement;
  createRetryActionBar: (options: (() => void) | RetryActionBarOptions) => HTMLDivElement;
  renderAssistantMessage: (
    node: HTMLDivElement | null,
    raw: unknown,
    opts?: RenderAssistantMessageOptions
  ) => void;
  markTruncated: (node: HTMLDivElement, text: string, historyIndex?: number) => void;
  appendBadge: (node: HTMLElement, className: string, text: string) => void;
  cancelLiveEnterAnimations: () => void;
}

function createActionButton(
  className: string,
  label: string,
  icon: string,
  doc: Document = getActiveReaderDocument()
): HTMLButtonElement {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = `chat-msg-action-btn ${className}`;
  button.setAttribute("aria-label", label);
  button.setAttribute("title", label);
  button.innerHTML = icon.trim();
  return button;
}

function appendBadge(node: HTMLElement, className: string, text: string): void {
  const badge = resolveNodeDocument(node).createElement("div");
  badge.className = className;
  badge.textContent = text;
  node.appendChild(badge);
}

export function createMessageActionsController(deps: MessageActionsDeps): MessageActionsController {
  let nextMessageId = 0;

  function allocateMessageId(explicit?: string): string {
    return explicit || `chat-message-${++nextMessageId}`;
  }

  function createCopyButton(label: string, getRaw: () => string, doc?: Document): HTMLButtonElement {
    const copyIcon = renderUiIcon("copy");
    const button = createActionButton("chat-msg-copy-btn", label, copyIcon, doc);
    button.disabled = !getRaw().trim();
    button.addEventListener("click", async () => {
      try {
        await writeActiveClipboardText(getRaw(), resolveNodeWindow(button));
        flashCopySuccess(button, { originalSvg: copyIcon, originalLabel: label });
      } catch {
        deps.onNotice?.("复制失败，请检查浏览器剪贴板权限后重试");
      }
    });
    return button;
  }

  function resolveNoteExportTarget(): NoteExportTarget {
    return normalizeNoteExportTarget(
      deps.getNoteExportTarget ? deps.getNoteExportTarget() : state.settings?.noteExportTarget
    );
  }

  function createAsyncNoteActionButton(opts: {
    className: string;
    historyIndex: number | undefined;
    getRaw: () => string;
    doc: Document;
    handler: MessageActionsDeps["onSaveNote"];
    getVisual: () => { icon: string; label: string; successLabel: string; failedLabel: string; target?: string };
    errorPrefix: string;
  }): HTMLButtonElement {
    const init = opts.getVisual();
    const button = createActionButton(opts.className, init.label, init.icon, opts.doc);
    if (init.target) button.dataset.noteTarget = init.target;
    const isDisabled = () => opts.historyIndex === undefined || !opts.getRaw().trim() || !opts.handler;
    button.disabled = isDisabled();
    let busy = false;
    button.addEventListener("click", async () => {
      if (busy || opts.historyIndex === undefined || !opts.handler) return;
      const raw = opts.getRaw();
      if (!raw.trim()) return;
      busy = true;
      const visual = opts.getVisual();
      if (visual.target) button.dataset.noteTarget = visual.target;
      button.disabled = true;
      button.classList.add("is-loading");
      button.setAttribute("aria-busy", "true");
      try {
        const result = await opts.handler(opts.historyIndex, raw, button);
        const ok = typeof result === "boolean" ? result : result ? result.ok : true;
        const customLabel = typeof result === "object" && result?.label ? result.label : undefined;
        const errorText = typeof result === "object" && result?.error ? result.error : "";
        if (ok) {
          flashCopySuccess(button, {
            originalSvg: visual.icon,
            originalLabel: visual.label,
            copiedLabel: customLabel || visual.successLabel
          });
        } else {
          button.innerHTML = visual.icon.trim();
          flashCopyFailure(button, { originalLabel: visual.label, failedLabel: customLabel || visual.failedLabel });
          if (errorText) deps.onNotice?.(errorText);
        }
      } catch (error) {
        button.innerHTML = visual.icon.trim();
        flashCopyFailure(button, { originalLabel: visual.label, failedLabel: visual.failedLabel });
        deps.onNotice?.(`${opts.errorPrefix}：${getErrorMessage(error)}`);
      } finally {
        busy = false;
        button.classList.remove("is-loading");
        button.removeAttribute("aria-busy");
        button.disabled = isDisabled();
      }
    });
    return button;
  }

  function createSaveNoteButton(
    historyIndex: number | undefined,
    getRaw: () => string,
    doc: Document
  ): HTMLButtonElement {
    return createAsyncNoteActionButton({
      className: "chat-msg-save-note-btn",
      historyIndex,
      getRaw,
      doc,
      handler: deps.onSaveNote,
      getVisual: () => getSaveNoteActionVisual(resolveNoteExportTarget()),
      errorPrefix: "存为笔记失败"
    });
  }

  function createContinueButton(node: HTMLDivElement, historyIndex?: number): HTMLButtonElement {
    const button = createActionButton(
      "chat-msg-continue-btn",
      "继续生成",
      READING_PLAY_ICON,
      resolveNodeDocument(node)
    );
    button.disabled = historyIndex === undefined || Boolean(deps.isRegenerationDisabled?.());
    button.addEventListener("click", () => {
      if (historyIndex !== undefined && !deps.isRegenerationDisabled?.()) {
        deps.onContinue?.(historyIndex, node);
      }
    });
    return button;
  }

  function createAppendToNoteButton(
    historyIndex: number | undefined,
    getRaw: () => string,
    doc: Document
  ): HTMLButtonElement {
    const visual = {
      icon: renderUiIcon("notebookPen"),
      label: "追加至笔记",
      successLabel: "已追加至笔记",
      failedLabel: "追加失败"
    };
    return createAsyncNoteActionButton({
      className: "chat-msg-append-note-btn",
      historyIndex,
      getRaw,
      doc,
      handler: deps.onAppendToNote,
      getVisual: () => visual,
      errorPrefix: "追加至笔记失败"
    });
  }

  function createActionBar(
    node: HTMLDivElement,
    {
      stopped = false,
      historyIndex,
      content,
      hasSpeakableContent = false,
      cleanedRaw = ""
    }: CreateActionBarOptions = {}
  ): HTMLDivElement {
    const doc = resolveNodeDocument(node);
    const actions = doc.createElement("div");
    actions.className = "chat-msg-actions";

    const regenerateBtn = createActionButton(
      "chat-msg-regenerate-btn",
      "重新生成",
      READING_RESET_ICON,
      doc
    );
    regenerateBtn.disabled = historyIndex === undefined || Boolean(deps.isRegenerationDisabled?.());
    regenerateBtn.addEventListener("click", () => {
      if (historyIndex !== undefined && !deps.isRegenerationDisabled?.()) {
        deps.onRegenerate?.(historyIndex, node);
      }
    });

    if (stopped && !content) {
      if (deps.onRegenerate) actions.appendChild(regenerateBtn);
      if (deps.onContinue) actions.appendChild(createContinueButton(node, historyIndex));
      return actions;
    }

    actions.appendChild(createCopyButton("复制回复", () => cleanedRaw, doc));
    if (deps.onAppendToNote) {
      actions.appendChild(createAppendToNoteButton(historyIndex, () => cleanedRaw, doc));
    }
    actions.appendChild(createSaveNoteButton(historyIndex, () => cleanedRaw, doc));

    if (deps.onSpeak) {
      const speakBtn = createActionButton("chat-msg-speak-btn", "朗读回答", READING_SPEAKER_ICON, doc);
      speakBtn.disabled = !hasSpeakableContent || !deps.onSpeak;
      speakBtn.setAttribute("aria-pressed", "false");
      speakBtn.addEventListener("click", () => {
        if (content) {
          void deps.onSpeak?.(node.dataset.messageId || "", speakBtn, content);
        }
      });
      actions.appendChild(speakBtn);
    }
    if (deps.onRegenerate) actions.appendChild(regenerateBtn);

    if (stopped && deps.onContinue) {
      actions.appendChild(createContinueButton(node, historyIndex));
    }

    return actions;
  }

  function createRetryActionBar(options: (() => void) | RetryActionBarOptions): HTMLDivElement {
    const resolved: RetryActionBarOptions =
      typeof options === "function" ? { onRetry: options } : options;
    const doc = resolveNodeDocument(deps.messages);
    const actions = doc.createElement("div");
    actions.className = "chat-msg-actions";
    if (resolved.onGrantPermission) {
      const grantBtn = doc.createElement("button");
      grantBtn.type = "button";
      grantBtn.className = "chat-msg-grant-permission-btn";
      grantBtn.dataset.action = "grant-permission";
      const granting = Boolean(resolved.grantingPermission);
      if (granting) {
        grantBtn.dataset.granting = "1";
        grantBtn.setAttribute("aria-busy", "true");
      }
      grantBtn.textContent = granting ? "等待授权…" : "允许权限并重试";
      grantBtn.disabled = granting || Boolean(deps.isRegenerationDisabled?.());
      grantBtn.addEventListener("click", () => {
        if (!grantBtn.disabled && !deps.isRegenerationDisabled?.()) {
          resolved.onGrantPermission?.();
        }
      });
      actions.appendChild(grantBtn);
    }
    if (resolved.onRetryWithSubtitle) {
      const retrySubtitleBtn = doc.createElement("button");
      retrySubtitleBtn.type = "button";
      retrySubtitleBtn.className = "chat-msg-retry-subtitle-btn";
      retrySubtitleBtn.dataset.action = "retry-with-subtitle";
      retrySubtitleBtn.textContent = "改用字幕重试";
      retrySubtitleBtn.disabled = Boolean(deps.isRegenerationDisabled?.());
      retrySubtitleBtn.addEventListener("click", () => {
        if (!deps.isRegenerationDisabled?.()) {
          resolved.onRetryWithSubtitle?.();
        }
      });
      actions.appendChild(retrySubtitleBtn);
    }
    if (resolved.onRetry) {
      const retryBtn = createActionButton("chat-msg-retry-btn", "重试", READING_RESET_ICON, doc);
      retryBtn.disabled = Boolean(deps.isRegenerationDisabled?.());
      retryBtn.addEventListener("click", () => {
        if (!deps.isRegenerationDisabled?.()) {
          resolved.onRetry?.();
        }
      });
      actions.appendChild(retryBtn);
    }
    return actions;
  }

  function createEditUserMessageButton(node: HTMLDivElement, historyIndex: number, doc: Document): HTMLButtonElement {
    const button = createActionButton("chat-msg-edit-btn", "编辑消息", READING_EDIT_ICON, doc);
    button.dataset.historyIndex = String(historyIndex);
    button.addEventListener("click", () => {
      const idx = Number(node.dataset.historyIndex);
      if (Number.isInteger(idx) && idx >= 0) {
        deps.onEditUserMessage?.(idx, node);
      }
    });
    return button;
  }

  function markUserMessageCommitted(node: HTMLDivElement, historyIndex: number): void {
    node.dataset.historyIndex = String(historyIndex);
    if (!deps.onEditUserMessage) {
      return;
    }
    const actions = node.querySelector<HTMLElement>(".chat-msg-actions");
    if (!actions) {
      return;
    }
    const existing = actions.querySelector<HTMLButtonElement>(".chat-msg-edit-btn");
    if (existing) {
      existing.dataset.historyIndex = String(historyIndex);
      return;
    }
    actions.insertBefore(
      createEditUserMessageButton(node, historyIndex, resolveNodeDocument(node)),
      actions.firstChild
    );
  }

  const LIVE_ENTER_FALLBACK_MS = 420;
  const activeLiveEnterCleanups = new Set<() => void>();
  let stopLiveEnterHostWatch: (() => void) | null = null;

  function syncLiveEnterHostWatch(): void {
    if (activeLiveEnterCleanups.size > 0 && !stopLiveEnterHostWatch) {
      stopLiveEnterHostWatch = onActiveHostChange(() => {
        cancelLiveEnterAnimations();
      });
    } else if (activeLiveEnterCleanups.size === 0 && stopLiveEnterHostWatch) {
      const stop = stopLiveEnterHostWatch;
      stopLiveEnterHostWatch = null;
      stop();
    }
  }

  function cancelLiveEnterAnimations(): void {
    const pending = Array.from(activeLiveEnterCleanups);
    activeLiveEnterCleanups.clear();
    for (const cleanup of pending) {
      cleanup();
    }
    syncLiveEnterHostWatch();
  }

  function scheduleLiveUserEnterCleanup(node: HTMLDivElement): void {
    const win = resolveNodeWindow(node);
    let settled = false;
    let winTimer: number | null = null;
    let globalTimer: ReturnType<typeof setTimeout> | null = null;
    let timerWin: Window | null = null;

    const cleanup = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      activeLiveEnterCleanups.delete(cleanup);
      safeRemoveListener(node, "animationend", onAnimDone);
      safeRemoveListener(node, "animationcancel", onAnimDone);
      const targetWin = timerWin;
      const targetWinTimer = winTimer;
      const targetGlobalTimer = globalTimer;
      timerWin = null;
      winTimer = null;
      globalTimer = null;
      if (targetWinTimer !== null && targetWin) {
        try {
          targetWin.clearTimeout(targetWinTimer);
        } catch {
        }
      } else {
        try {
          if (targetGlobalTimer !== null) {
            clearTimeout(targetGlobalTimer);
          } else if (targetWinTimer !== null) {
            clearTimeout(targetWinTimer);
          }
        } catch {
        }
      }
      delete node.dataset.liveEnter;
      delete node.dataset.softBlur;
      syncLiveEnterHostWatch();
    };

    const onAnimDone = (event: Event): void => {
      if (event.target !== node) {
        return;
      }
      cleanup();
    };

    node.addEventListener("animationend", onAnimDone);
    node.addEventListener("animationcancel", onAnimDone);

    try {
      if (win && win.closed !== true && typeof win.setTimeout === "function") {
        timerWin = win;
        winTimer = win.setTimeout(cleanup, LIVE_ENTER_FALLBACK_MS);
      } else {
        globalTimer = setTimeout(cleanup, LIVE_ENTER_FALLBACK_MS);
      }
    } catch {
      timerWin = null;
      winTimer = null;
      globalTimer = setTimeout(cleanup, LIVE_ENTER_FALLBACK_MS);
    }

    activeLiveEnterCleanups.add(cleanup);
    syncLiveEnterHostWatch();
  }

  function appendUserMessageNode(
    text: string,
    source: MessageSource,
    messageId?: string,
    images: ImagePart[] = [],
    extra: AppendUserMessageNodeExtra = {}
  ): HTMLDivElement {
    const attachments = extra.attachments ?? [];
    const doc = resolveNodeDocument(deps.messages);
    const node = doc.createElement("div");
    node.className = "chat-msg chat-msg-user";
    node.setAttribute("data-message-id", allocateMessageId(messageId));
    if (extra.historyIndex !== undefined) {
      node.dataset.historyIndex = String(extra.historyIndex);
    }
    if (images.length) {
      const imageStrip = doc.createElement("div");
      imageStrip.className = "chat-image-strip chat-msg-user-images";
      images.forEach((image) => {
        const item = doc.createElement("div");
        item.className = "chat-image-item";
        item.appendChild(createChatImageViewButton(image, deps.imageViewer, "已发送的图片"));
        imageStrip.appendChild(item);
      });
      node.appendChild(imageStrip);
    }
    if (attachments.length && deps.textViewer) {
      node.appendChild(createUserTextAttachmentsStrip(attachments, deps.textViewer, doc));
    }
    const body = doc.createElement("div");
    body.className = "chat-msg-user-body";
    if (extra.quote) {
      body.classList.add("has-quote");
      const quoteBlock = doc.createElement("div");
      quoteBlock.className = "chat-msg-user-quote";
      quoteBlock.setAttribute(
        "aria-label",
        extra.quote.sourceRole === "user" ? "引用用户历史消息" : "引用 AI 回复"
      );
      const quoteIcon = doc.createElement("span");
      quoteIcon.className = "chat-msg-user-quote-icon";
      quoteIcon.setAttribute("aria-hidden", "true");
      quoteIcon.innerHTML = renderUiIcon("cornerDownRight", { size: 14 });
      const quoteText = doc.createElement("span");
      quoteText.className = "chat-msg-user-quote-text";
      quoteText.textContent = formatChatQuoteSingleLine(extra.quote.text);
      quoteBlock.append(quoteIcon, quoteText);
      body.appendChild(quoteBlock);
    }
    if (extra.slashSkill) {
      body.classList.add("has-slash-skill");
      const contentHost = extra.quote ? doc.createElement("div") : body;
      if (extra.quote) {
        contentHost.className = "chat-msg-user-content";
      }
      const cmd = doc.createElement("span");
      cmd.className = "chat-msg-user-skill-cmd";
      cmd.dataset.slashSkillId = extra.slashSkill.id;
      cmd.dataset.slashCommand = extra.slashSkill.command;
      cmd.textContent = `/${extra.slashSkill.command}`;
      contentHost.appendChild(cmd);

      const supplement = String(extra.userInput ?? "").trim();
      if (supplement) {
        contentHost.appendChild(doc.createTextNode(" "));
        const textNode = doc.createElement("span");
        textNode.className = "chat-msg-user-text";
        textNode.textContent = supplement;
        contentHost.appendChild(textNode);
      }
      if (extra.quote) {
        body.appendChild(contentHost);
      }
    } else if (extra.quote) {
      const textNode = doc.createElement("div");
      textNode.className = "chat-msg-user-text";
      textNode.textContent = text;
      body.appendChild(textNode);
    } else {
      body.textContent = text;
    }
    node.appendChild(body);
    const actions = doc.createElement("div");
    actions.className = "chat-msg-actions";
    if (deps.onEditUserMessage && extra.historyIndex !== undefined) {
      actions.appendChild(createEditUserMessageButton(node, extra.historyIndex, doc));
    }
    actions.appendChild(createCopyButton("复制消息", () => text, doc));
    node.appendChild(actions);
    const shouldAnimateLiveEnter =
      source === "live" &&
      doc.defaultView?.closed !== true &&
      !prefersReducedMotion(deps.messages) &&
      !isPanelResizing(deps.messages);
    if (shouldAnimateLiveEnter) {
      node.dataset.liveEnter = "1";
      if (canUseTransientBlur(deps.messages)) {
        node.dataset.softBlur = "1";
      }
    }
    if (extra.segmentBoundary) {
      const label = formatSegmentBoundaryLabel(extra.segmentBoundary);
      if (label) {
        const divider = doc.createElement("div");
        divider.className = "chat-segment-divider";
        divider.setAttribute("role", "separator");
        divider.dataset.reason = extra.segmentBoundary.reason;
        const span = doc.createElement("span");
        span.textContent = label;
        divider.appendChild(span);
        deps.messages.appendChild(divider);
      }
    }
    deps.messages.appendChild(node);
    if (shouldAnimateLiveEnter) {
      scheduleLiveUserEnterCleanup(node);
    }
    if (source === "live") {
      deps.onLiveAppend();
    }
    return node;
  }

  function appendAssistantMessageNode(
    source: MessageSource,
    runId?: string,
    messageId?: string
  ): HTMLDivElement {
    const doc = resolveNodeDocument(deps.messages);
    if (source === "replay") {
      const replayed = doc.createElement("div");
      replayed.className = "chat-msg chat-msg-assistant";
      if (runId) replayed.setAttribute("data-run-id", runId);
      replayed.setAttribute("data-message-id", allocateMessageId(messageId));
      deps.messages.appendChild(replayed);
      return replayed;
    }
    deps.messages
      .querySelectorAll<HTMLElement>(".chat-msg-assistant.chat-msg-streaming")
      .forEach((el) => {
        const height = el.offsetHeight;
        if (height > 0) el.style.containIntrinsicBlockSize = `auto ${height}px`;
        el.classList.remove("chat-msg-streaming");
      });
    const node = doc.createElement("div");
    node.className = "chat-msg chat-msg-assistant chat-msg-streaming";
    if (runId) node.setAttribute("data-run-id", runId);
    node.setAttribute("data-message-id", allocateMessageId(messageId));
    deps.tokenStream.initNodeCursor(node);
    deps.messages.appendChild(node);
    deps.onLiveAppend();
    return node;
  }

  function renderAssistantMessage(
    node: HTMLDivElement | null,
    raw: unknown,
    { sources = [], historyIndex, stopped = false, thinking }: RenderAssistantMessageOptions = {}
  ): void {
    if (!node) {
      return;
    }
    const cleanedRaw = stripThinkBlocks(raw);
    const content = resolveNodeDocument(node).createElement("div");
    content.className = "chat-msg-assistant-body markdown-body";
    content.innerHTML = renderMarkdownStripped(cleanedRaw, CHAT_MARKDOWN_OPTIONS);
    linkifyAssistantTimestamps(content, deps.getTimestampNavDeps());
    const hasSpeakableContent = Boolean(content.textContent?.trim() || content.querySelector("pre, img[alt]"));
    reuseNativeWidgets(node, content);

    const chainRoot = deps.thoughtChain.applyTerminalThinkingFallback(node, {
      mode: "message",
      ...(thinking !== undefined ? { thinking } : {})
    });

    node.innerHTML = "";
    if (chainRoot) {
      node.appendChild(chainRoot);
    }
    node.appendChild(content);
    hydrateMarkdownContent(content);
    if (sources.length) {
      deps.sourcePreview.renderCitations(content, sources);
    }

    const actions = createActionBar(node, {
      stopped,
      ...(historyIndex !== undefined ? { historyIndex } : {}),
      content,
      hasSpeakableContent,
      cleanedRaw
    });
    node.appendChild(actions);
  }

  function markTruncated(node: HTMLDivElement, text: string, historyIndex?: number): void {
    const actions = node.querySelector(".chat-msg-actions");
    if (actions && deps.onContinue && !actions.querySelector(".chat-msg-continue-btn")) {
      actions.appendChild(createContinueButton(node, historyIndex));
    }
    appendBadge(node, "chat-msg-truncated", text);
  }

  return {
    appendUserMessageNode,
    markUserMessageCommitted,
    appendAssistantMessageNode,
    createActionBar,
    createRetryActionBar,
    renderAssistantMessage,
    markTruncated,
    appendBadge,
    cancelLiveEnterAnimations
  };
}
