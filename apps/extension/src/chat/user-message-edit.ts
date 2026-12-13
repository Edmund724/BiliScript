import {
  shouldInvalidateSummaryAnchor,
  type SummaryAnchorLike
} from "@biliscript/core/ai/compaction";
import type { ImagePart } from "@biliscript/core/ai/types";
import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { isElementNode, isHtmlElement, resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import {
  captureFlipSnapshot,
  FLIP_MIN_DELTA_PX,
  type FlipRect
} from "@biliscript/reader/ui/flip-motion";
import {
  getSpringLinearPreset,
  isPanelResizing,
  prefersReducedMotion
} from "@biliscript/reader/ui/spring-motion";
import {
  createSuggestionMenuMotion,
  type SuggestionNavSource
} from "@biliscript/reader/ui/suggestion-menu-motion";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import type {
  ChatMessageQuote,
  ChatSessionMessage,
  ChatSessionUserMessage,
  SlashSkillMeta
} from "./conversation-types.js";
import { formatChatQuoteSingleLine } from "./message-quote.js";
import {
  detectLeadingSlashQuery,
  filterSlashSkills,
  matchLeadingSlashSkill,
  stripLeadingSlashToken,
  toSlashSkillMeta,
  type MatchedLeadingSlashSkill,
  type SlashSkillDefinition
} from "./slash-skills.js";

export interface UserMessageTruncatePlan {
  truncatedHistory: ChatSessionMessage[];
  shouldClearSummaryAnchor: boolean;
}

export function planUserMessageTruncate(
  history: readonly ChatSessionMessage[],
  summaryAnchor: SummaryAnchorLike | null | undefined,
  targetUserIndex: number
): UserMessageTruncatePlan | null {
  if (
    !Number.isInteger(targetUserIndex) ||
    targetUserIndex < 0 ||
    targetUserIndex >= history.length
  ) {
    return null;
  }
  if (history[targetUserIndex]?.role !== "user") {
    return null;
  }
  const truncatedHistory = history.slice(0, targetUserIndex);
  const shouldClearSummaryAnchor = shouldInvalidateSummaryAnchor(
    summaryAnchor,
    targetUserIndex,
    truncatedHistory
  );
  return {
    truncatedHistory,
    shouldClearSummaryAnchor
  };
}

export interface UserMessageEditSubmitPayload {
  historyIndex: number;
  node: HTMLDivElement;
  text: string;
  slashSkill: SlashSkillMeta | null;
  quote: ChatMessageQuote | null;
  images: ImagePart[];
}

export interface CreateUserMessageEditControllerDeps {
  getHistoryMessage: (historyIndex: number) => ChatSessionUserMessage | null;
  getAvailableSkills?: () => SlashSkillDefinition[];
  onSubmit: (payload: UserMessageEditSubmitPayload) => Promise<boolean> | boolean;
}

export interface UserMessageEditController {
  open: (historyIndex: number, node: HTMLDivElement) => boolean;
  cancel: (opts?: { restoreFocus?: boolean }) => boolean;
  isOpen: () => boolean;
  handleEscapeKey: (event: KeyboardEvent) => boolean;
}

interface ActiveEditSession {
  historyIndex: number;
  node: HTMLDivElement;
  originalChildren: ChildNode[];
  triggerBtn: HTMLButtonElement | null;
  submitting: boolean;
  cleanup: () => void;
  restoreDom: () => void;
  handleEscapeKey: (event: KeyboardEvent) => boolean;
}

const MAX_EDIT_FLIP_SIBLINGS = 16;
const EDIT_FLIP_VIEWPORT_BUFFER_PX = 120;
const EDIT_FLIP_STOP_BUFFER_PX = 240;
const EDIT_ACTIONS_FADE_DURATION_MS = 180;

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

function safeReadRect(el: Element | null | undefined): FlipRect | null {
  if (!el || typeof el.getBoundingClientRect !== "function") {
    return null;
  }
  try {
    const rect = el.getBoundingClientRect();
    if (
      !rect ||
      !Number.isFinite(rect.left) ||
      !Number.isFinite(rect.top) ||
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height)
    ) {
      return null;
    }
    return {
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height
    };
  } catch {
    return null;
  }
}

function formatPx(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${Object.is(rounded, -0) ? 0 : rounded}px`;
}

function formatScale(value: number): string {
  const rounded = Math.round(value * 10000) / 10000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

function safeCancelAnim(anim: Animation): void {
  try {
    if (typeof anim.cancel === "function") {
      anim.cancel();
    }
  } catch {
  }
}

function onAnimDone(anim: Animation, cleanup: () => void): void {
  if (typeof anim.addEventListener === "function") {
    try {
      anim.addEventListener("finish", cleanup, { once: true });
      anim.addEventListener("cancel", cleanup, { once: true });
      return;
    } catch {
    }
  }
  const prevFinish = anim.onfinish;
  anim.onfinish = function handleFinish(this: Animation, event: AnimationPlaybackEvent): void {
    cleanup();
    if (typeof prevFinish === "function") {
      prevFinish.call(this, event);
    }
  };
  const prevCancel = anim.oncancel;
  anim.oncancel = function handleCancel(this: Animation, event: AnimationPlaybackEvent): void {
    cleanup();
    if (typeof prevCancel === "function") {
      prevCancel.call(this, event);
    }
  };
}

function collectVisibleFollowingSiblings(node: HTMLDivElement): HTMLElement[] {
  const parent = node.parentElement;
  const hostRect = parent ? safeReadRect(parent) : null;
  const hasHostBounds = Boolean(hostRect && hostRect.height > 0);
  const siblings: HTMLElement[] = [];
  let cursor: Element | null = node.nextElementSibling;
  while (cursor && siblings.length < MAX_EDIT_FLIP_SIBLINGS) {
    if (isHtmlElement(cursor) && !cursor.hidden) {
      if (hasHostBounds && hostRect) {
        const rect = safeReadRect(cursor);
        if (rect) {
          const hostBottom = hostRect.top + hostRect.height;
          const rectBottom = rect.top + rect.height;
          if (rect.top > hostBottom + EDIT_FLIP_STOP_BUFFER_PX) {
            break;
          }
          if (
            rectBottom >= hostRect.top - EDIT_FLIP_VIEWPORT_BUFFER_PX &&
            rect.top <= hostBottom + EDIT_FLIP_VIEWPORT_BUFFER_PX
          ) {
            siblings.push(cursor);
          }
        }
      } else {
        siblings.push(cursor);
      }
    }
    cursor = cursor.nextElementSibling;
  }
  return siblings;
}

export function createUserMessageEditController(
  deps: CreateUserMessageEditControllerDeps
): UserMessageEditController {
  let activeSession: ActiveEditSession | null = null;
  let slashMenuSeq = 0;
  const activeFlipCleanups = new Set<() => void>();
  let stopFlipHostWatch: (() => void) | null = null;

  function syncFlipHostWatch(): void {
    if (activeFlipCleanups.size > 0 && !stopFlipHostWatch) {
      stopFlipHostWatch = onActiveHostChange(() => {
        cancelActiveEditFlip();
      });
    } else if (activeFlipCleanups.size === 0 && stopFlipHostWatch) {
      const stop = stopFlipHostWatch;
      stopFlipHostWatch = null;
      stop();
    }
  }

  function cancelActiveEditFlip(): void {
    const cleanups = Array.from(activeFlipCleanups);
    activeFlipCleanups.clear();
    for (const cleanup of cleanups) {
      cleanup();
    }
    syncFlipHostWatch();
  }

  function trackFlipAnimation(anim: Animation, animatedNode?: HTMLElement | null): void {
    let cleaned = false;
    if (animatedNode) {
      animatedNode.dataset.motionAnimating = "1";
    }
    const cleanup = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      activeFlipCleanups.delete(cleanup);
      safeCancelAnim(anim);
      if (animatedNode) {
        delete animatedNode.dataset.motionAnimating;
      }
      syncFlipHostWatch();
    };
    activeFlipCleanups.add(cleanup);
    syncFlipHostWatch();
    onAnimDone(anim, () => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      activeFlipCleanups.delete(cleanup);
      if (animatedNode) {
        delete animatedNode.dataset.motionAnimating;
      }
      syncFlipHostWatch();
    });
  }

  function captureEditFlip(node: HTMLDivElement): (() => void) | null {
    cancelActiveEditFlip();
    if (
      !node.isConnected ||
      isDocumentClosed(node.ownerDocument) ||
      prefersReducedMotion(node) ||
      isPanelResizing(node)
    ) {
      return null;
    }
    const capturedDoc = node.ownerDocument;
    const prevBubble = node.querySelector<HTMLElement>(".chat-msg-user-body");
    const prevBubbleRect = safeReadRect(prevBubble);
    const visibleSiblings = collectVisibleFollowingSiblings(node);
    const siblingsSnapshot = captureFlipSnapshot(visibleSiblings);

    return () => {
      if (
        !node.isConnected ||
        node.ownerDocument !== capturedDoc ||
        isDocumentClosed(capturedDoc) ||
        prefersReducedMotion(node) ||
        isPanelResizing(node)
      ) {
        siblingsSnapshot.cancel();
        return;
      }

      const siblingAnims = siblingsSnapshot.play({ spring: "crisp", axis: "y" });
      for (const anim of siblingAnims) {
        const effect = anim.effect;
        const target =
          effect && "target" in effect && isHtmlElement(effect.target) ? effect.target : null;
        trackFlipAnimation(anim, target);
      }

      const crisp = getSpringLinearPreset("crisp");
      const nextBubble = node.querySelector<HTMLElement>(".chat-msg-user-body");
      const nextBubbleRect = safeReadRect(nextBubble);
      if (
        prevBubbleRect &&
        nextBubble &&
        nextBubbleRect &&
        typeof nextBubble.animate === "function"
      ) {
        const dx = prevBubbleRect.left - nextBubbleRect.left;
        const dy = prevBubbleRect.top - nextBubbleRect.top;
        const dw = Math.abs(prevBubbleRect.width - nextBubbleRect.width);
        const dh = Math.abs(prevBubbleRect.height - nextBubbleRect.height);
        if (
          Math.hypot(dx, dy) >= FLIP_MIN_DELTA_PX ||
          dw >= FLIP_MIN_DELTA_PX ||
          dh >= FLIP_MIN_DELTA_PX
        ) {
          const sx =
            prevBubbleRect.width > 0 && nextBubbleRect.width > 0
              ? prevBubbleRect.width / nextBubbleRect.width
              : 1;
          const sy =
            prevBubbleRect.height > 0 && nextBubbleRect.height > 0
              ? prevBubbleRect.height / nextBubbleRect.height
              : 1;
          try {
            const bubbleAnim = nextBubble.animate(
              [
                {
                  transformOrigin: "0 0",
                  transform: `translate3d(${formatPx(dx)}, ${formatPx(dy)}, 0) scale(${formatScale(sx)}, ${formatScale(sy)})`
                },
                {
                  transformOrigin: "0 0",
                  transform: "translate3d(0px, 0px, 0) scale(1, 1)"
                }
              ],
              {
                duration: crisp.durationMs,
                easing: crisp.easing,
                fill: "none"
              }
            );
            if (bubbleAnim) {
              trackFlipAnimation(bubbleAnim, node);
            }
          } catch {
          }
        }
      }

      const actionsEl = node.querySelector<HTMLElement>(".chat-msg-edit-actions, .chat-msg-actions");
      if (actionsEl && typeof actionsEl.animate === "function") {
        try {
          const actionsAnim = actionsEl.animate(
            [
              { opacity: 0, transform: "translate3d(0px, -4px, 0)" },
              { opacity: 1, transform: "translate3d(0px, 0px, 0)" }
            ],
            {
              duration: EDIT_ACTIONS_FADE_DURATION_MS,
              easing: crisp.easing,
              fill: "none"
            }
          );
          if (actionsAnim) {
            trackFlipAnimation(actionsAnim);
          }
        } catch {
        }
      }
    };
  }

  function cancelInternal(
    { restoreFocus = false, immediate = false }: { restoreFocus?: boolean; immediate?: boolean } = {}
  ): boolean {
    const session = activeSession;
    if (!session || session.submitting) {
      return false;
    }
    activeSession = null;
    const playFlip = immediate ? null : captureEditFlip(session.node);
    if (immediate) {
      cancelActiveEditFlip();
    }
    session.cleanup();
    session.restoreDom();
    playFlip?.();
    if (restoreFocus && session.triggerBtn?.isConnected) {
      session.triggerBtn.focus({ preventScroll: true });
    }
    return true;
  }

  function cancel({ restoreFocus = false }: { restoreFocus?: boolean } = {}): boolean {
    return cancelInternal({ restoreFocus, immediate: false });
  }

  function open(historyIndex: number, node: HTMLDivElement): boolean {
    if (activeSession?.node === node) {
      return true;
    }
    if (activeSession) {
      if (activeSession.submitting) {
        return false;
      }
      cancelInternal({ restoreFocus: false, immediate: true });
    }

    const message = deps.getHistoryMessage(historyIndex);
    if (!message || message.role !== "user") {
      return false;
    }

    const doc = resolveNodeDocument(node);
    const triggerBtn = node.querySelector<HTMLButtonElement>(".chat-msg-edit-btn");
    const originalChildren = Array.from(node.childNodes);

    const availableSkills = deps.getAvailableSkills?.() ?? [];
    const matchableSkills: SlashSkillDefinition[] = availableSkills.slice();
    if (
      message.slashSkill &&
      !matchableSkills.some(
        (item) =>
          item.id === message.slashSkill?.id ||
          item.command.toLowerCase() === message.slashSkill?.command.toLowerCase()
      )
    ) {
      matchableSkills.push({
        id: message.slashSkill.id,
        command: message.slashSkill.command,
        name: message.slashSkill.name,
        description: "",
        source: message.slashSkill.source
      });
    }

    let draftImages: ImagePart[] = Array.isArray(message.images)
      ? message.images.map((img) => ({ ...img }))
      : [];
    let draftQuote: ChatMessageQuote | null = message.quote ? { ...message.quote } : null;
    const initialText = message.slashSkill
      ? (() => {
          const supplement = String(message.userInput ?? "");
          return supplement
            ? `/${message.slashSkill.command} ${supplement}`
            : `/${message.slashSkill.command}`;
        })()
      : String(message.content ?? "");

    const restoreDom = (): void => {
      node.classList.remove("is-editing");
      node.innerHTML = "";
      originalChildren.forEach((child) => node.appendChild(child));
    };

    const imageRow = doc.createElement("div");
    imageRow.className = "chat-image-strip chat-msg-user-images chat-msg-edit-images";

    const bubble = doc.createElement("div");
    bubble.className = "chat-msg-user-body chat-msg-edit-bubble";
    bubble.setAttribute("role", "region");
    bubble.setAttribute("aria-label", "编辑消息");

    const quoteRow = doc.createElement("div");
    quoteRow.className = "chat-msg-edit-quote";
    quoteRow.hidden = true;

    const editor = doc.createElement("div");
    editor.className = "chat-input-editor chat-msg-edit-editor";

    const backdrop = doc.createElement("div");
    backdrop.className = "chat-input-backdrop chat-msg-edit-backdrop";
    backdrop.setAttribute("aria-hidden", "true");

    const textarea = doc.createElement("textarea");
    textarea.className = "chat-msg-edit-textarea";
    textarea.rows = 1;
    textarea.value = initialText;
    textarea.placeholder = "修改提问内容…";
    textarea.setAttribute("aria-label", "编辑提问内容");

    editor.append(backdrop, textarea);
    bubble.append(quoteRow, editor);

    const slashMenuId = `biliscript-chat-msg-edit-slash-menu-${++slashMenuSeq}`;
    const slashMenu = doc.createElement("div");
    slashMenu.id = slashMenuId;
    slashMenu.className = "chat-slash-menu chat-msg-edit-slash-menu";
    slashMenu.setAttribute("role", "listbox");
    slashMenu.hidden = true;
    bubble.appendChild(slashMenu);
    const slashMenuMotion = createSuggestionMenuMotion({
      menu: slashMenu,
      trigger: textarea,
      fallbackOrigin: () => (slashMenu.classList.contains("is-below") ? "top center" : "bottom center"),
      activeItemSelector: ".chat-slash-item"
    });

    const actions = doc.createElement("div");
    actions.className = "chat-msg-edit-actions";

    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "chat-msg-edit-cancel-btn";
    cancelBtn.textContent = "取消";

    const submitBtn = doc.createElement("button");
    submitBtn.type = "button";
    submitBtn.className = "chat-msg-edit-submit-btn";
    submitBtn.textContent = "重新发送";

    actions.append(cancelBtn, submitBtn);

    let menuOpen = false;
    let filteredSkills: SlashSkillDefinition[] = [];
    let activeIndex = 0;
    let activeTriggerEnd = 0;
    let dismissedValue: string | null = null;

    const optionIdFor = (index: number): string => `${slashMenuId}-opt-${index}`;

    const syncInputAria = (): void => {
      if (!availableSkills.length) {
        return;
      }
      textarea.setAttribute("aria-autocomplete", "list");
      textarea.setAttribute("aria-controls", slashMenuId);
      textarea.setAttribute("aria-expanded", menuOpen ? "true" : "false");
      if (
        menuOpen &&
        filteredSkills.length > 0 &&
        activeIndex >= 0 &&
        activeIndex < filteredSkills.length
      ) {
        textarea.setAttribute("aria-activedescendant", optionIdFor(activeIndex));
      } else {
        textarea.removeAttribute("aria-activedescendant");
      }
    };

    const syncBackdropScroll = (): void => {
      backdrop.scrollTop = textarea.scrollTop;
      backdrop.scrollLeft = textarea.scrollLeft;
    };

    const renderBackdrop = (matched: MatchedLeadingSlashSkill | null): void => {
      const shouldHighlight = Boolean(matched && !menuOpen);
      if (!shouldHighlight || !matched) {
        backdrop.innerHTML = "";
        editor.classList.remove("has-slash-highlight");
        return;
      }
      backdrop.innerHTML = "";
      const tokenText = textarea.value.slice(0, matched.tokenEnd);
      const restText = textarea.value.slice(matched.tokenEnd);

      const mark = doc.createElement("mark");
      mark.className = "chat-input-slash-token";
      mark.dataset.slashSkillId = matched.skill.id;
      mark.dataset.slashCommand = matched.skill.command;
      mark.textContent = tokenText;

      backdrop.appendChild(mark);
      if (restText) {
        backdrop.appendChild(
          doc.createTextNode(restText.endsWith("\n") ? `${restText}\u200b` : restText)
        );
      }
      editor.classList.add("has-slash-highlight");
      syncBackdropScroll();
    };

    const resolveDraft = (): {
      matched: MatchedLeadingSlashSkill | null;
      slashSkill: SlashSkillMeta | null;
      text: string;
    } => {
      const matched = matchLeadingSlashSkill(textarea.value, matchableSkills);
      if (matched) {
        return {
          matched,
          slashSkill: toSlashSkillMeta(matched.skill),
          text: matched.supplement.trim()
        };
      }
      return {
        matched: null,
        slashSkill: null,
        text: textarea.value.trim()
      };
    };

    const updateMenuPlacement = (): void => {
      const bubbleRect = bubble.getBoundingClientRect();
      const scrollHost = bubble.closest<HTMLElement>(".chat-messages");
      const hostRect = scrollHost?.getBoundingClientRect();
      const topLimit = hostRect ? hostRect.top : 0;
      const bottomLimit = hostRect
        ? hostRect.bottom
        : (doc.defaultView?.innerHeight ?? 0);
      if (bottomLimit <= topLimit && bubbleRect.height === 0) {
        slashMenu.classList.add("is-below");
        return;
      }
      const spaceAbove = Math.max(0, bubbleRect.top - topLimit);
      const spaceBelow = Math.max(0, bottomLimit - bubbleRect.bottom);
      const preferAbove = spaceBelow < 220 && spaceAbove > spaceBelow;
      slashMenu.classList.toggle("is-below", !preferAbove);
    };

    const closeSlashMenu = (immediate = false): void => {
      if (!menuOpen && slashMenu.hidden && !slashMenu.hasAttribute("data-biliscript-closing")) {
        syncInputAria();
        return;
      }
      menuOpen = false;
      filteredSkills = [];
      activeIndex = 0;
      activeTriggerEnd = 0;
      slashMenuMotion.close({
        immediate,
        onSettled: () => {
          if (!menuOpen) {
            slashMenu.innerHTML = "";
          }
        }
      });
      syncInputAria();
      renderBackdrop(resolveDraft().matched);
    };

    const setActiveIndex = (nextIndex: number, source: SuggestionNavSource = "keyboard"): void => {
      if (!filteredSkills.length) {
        return;
      }
      activeIndex =
        ((nextIndex % filteredSkills.length) + filteredSkills.length) %
        filteredSkills.length;
      const items = slashMenu.querySelectorAll<HTMLButtonElement>(".chat-slash-item");
      items.forEach((item, idx) => {
        const active = idx === activeIndex;
        item.classList.toggle("is-active", active);
        item.setAttribute("aria-selected", active ? "true" : "false");
        if (active && typeof item.scrollIntoView === "function") {
          item.scrollIntoView({ block: "nearest" });
        }
      });
      slashMenuMotion.syncActiveIndicator(source);
      syncInputAria();
    };

    const selectSkillFromMenu = (skill: SlashSkillDefinition): void => {
      const remaining = stripLeadingSlashToken(textarea.value, activeTriggerEnd);
      const prefix = `/${skill.command} `;
      dismissedValue = null;
      closeSlashMenu();
      textarea.value = remaining ? `${prefix}${remaining}` : prefix;
      syncControls();
      textarea.focus({ preventScroll: true });
      textarea.setSelectionRange(prefix.length, prefix.length);
    };

    const populateSlashMenuDom = (): void => {
      slashMenu.innerHTML = "";
      if (!filteredSkills.length) {
        const empty = doc.createElement("div");
        empty.className = "chat-slash-empty";
        empty.setAttribute("role", "status");
        empty.textContent = "未找到匹配的视频技能";
        slashMenu.appendChild(empty);
        return;
      }

      filteredSkills.forEach((skill, index) => {
        const isSelected = index === activeIndex;
        const item = doc.createElement("button");
        item.type = "button";
        item.id = optionIdFor(index);
        item.className = isSelected ? "chat-slash-item is-active" : "chat-slash-item";
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", isSelected ? "true" : "false");
        item.dataset.slashSkillId = skill.id;
        item.dataset.slashCommand = skill.command;

        const main = doc.createElement("span");
        main.className = "chat-slash-item-main";

        const cmd = doc.createElement("span");
        cmd.className = "chat-slash-item-cmd";
        cmd.textContent = `/${skill.command}`;

        const name = doc.createElement("span");
        name.className = "chat-slash-item-name";
        name.textContent = skill.name;

        main.append(cmd, name);
        item.appendChild(main);

        if (skill.description) {
          const desc = doc.createElement("span");
          desc.className = "chat-slash-item-desc";
          desc.textContent = skill.description;
          item.appendChild(desc);
        }

        item.addEventListener("mousedown", (event) => {
          event.preventDefault();
        });
        item.addEventListener("mousemove", () => {
          if (activeIndex !== index) {
            setActiveIndex(index, "pointer");
          }
        });
        item.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          selectSkillFromMenu(skill);
        });

        slashMenu.appendChild(item);
      });
    };

    const renderSlashMenu = (isOpening: boolean): void => {
      updateMenuPlacement();
      if (isOpening) {
        slashMenuMotion.open(populateSlashMenuDom);
      } else {
        slashMenuMotion.updateContent(populateSlashMenuDom);
      }
      syncInputAria();
    };

    const syncSlashMenuFromInput = (): void => {
      if (!availableSkills.length || session.submitting) {
        closeSlashMenu();
        return;
      }
      if (dismissedValue !== null && textarea.value === dismissedValue) {
        closeSlashMenu();
        return;
      }
      if (dismissedValue !== null && textarea.value !== dismissedValue) {
        dismissedValue = null;
      }
      const selectionStart =
        typeof textarea.selectionStart === "number"
          ? textarea.selectionStart
          : textarea.value.length;
      const match = detectLeadingSlashQuery(textarea.value, selectionStart);
      if (!match) {
        closeSlashMenu();
        return;
      }
      const wasOpen = menuOpen;
      filteredSkills = filterSlashSkills(availableSkills, match.query);
      activeTriggerEnd = match.triggerEnd;
      activeIndex = 0;
      menuOpen = true;
      renderSlashMenu(!wasOpen);
    };

    const onDocMouseDown = (event: Event): void => {
      if (!menuOpen) {
        return;
      }
      if (
        isElementNode(event.target) &&
        (slashMenu.contains(event.target) || textarea.contains(event.target))
      ) {
        return;
      }
      closeSlashMenu();
    };

    const cleanup = (): void => {
      doc.removeEventListener("mousedown", onDocMouseDown);
      closeSlashMenu(true);
      slashMenuMotion.destroy();
    };

    const session: ActiveEditSession = {
      historyIndex,
      node,
      originalChildren,
      triggerBtn,
      submitting: false,
      cleanup,
      restoreDom,
      handleEscapeKey: (event) => {
        if (menuOpen) {
          event.preventDefault();
          event.stopPropagation();
          dismissedValue = textarea.value;
          closeSlashMenu();
          textarea.focus({ preventScroll: true });
          return true;
        }
        event.preventDefault();
        event.stopPropagation();
        return cancel({ restoreFocus: true });
      }
    };

    const syncControls = (): void => {
      const { matched, slashSkill, text } = resolveDraft();
      renderBackdrop(matched);
      const canSubmit = !session.submitting && (Boolean(text) || Boolean(slashSkill));
      submitBtn.disabled = !canSubmit;
      if (session.submitting) {
        submitBtn.setAttribute("aria-busy", "true");
      } else {
        submitBtn.removeAttribute("aria-busy");
      }
      cancelBtn.disabled = session.submitting;
      textarea.disabled = session.submitting;
    };

    const renderQuoteRow = (): void => {
      quoteRow.innerHTML = "";
      if (!draftQuote) {
        quoteRow.hidden = true;
        return;
      }
      quoteRow.hidden = false;
      const icon = doc.createElement("span");
      icon.className = "chat-msg-edit-quote-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = renderUiIcon("cornerDownRight", { size: 14 });

      const textSpan = doc.createElement("span");
      textSpan.className = "chat-msg-edit-quote-text";
      textSpan.textContent = formatChatQuoteSingleLine(draftQuote.text);

      const removeBtn = doc.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "chat-msg-edit-quote-remove";
      removeBtn.setAttribute("aria-label", "移除引用");
      removeBtn.setAttribute("title", "移除引用");
      removeBtn.innerHTML = renderUiIcon("close", { size: 12 });
      removeBtn.addEventListener("click", () => {
        if (session.submitting) return;
        draftQuote = null;
        renderQuoteRow();
        textarea.focus({ preventScroll: true });
      });

      quoteRow.append(icon, textSpan, removeBtn);
    };

    const renderImageRow = (): void => {
      imageRow.innerHTML = "";
      if (!draftImages.length) {
        imageRow.hidden = true;
        return;
      }
      imageRow.hidden = false;
      draftImages.forEach((image, index) => {
        const item = doc.createElement("div");
        item.className = "chat-image-item";

        const img = doc.createElement("img");
        img.className = "chat-image-thumb";
        img.src = `data:${image.mime};base64,${image.data}`;
        img.alt = `附图 ${index + 1}`;

        const removeBtn = doc.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "chat-image-remove";
        removeBtn.setAttribute("aria-label", `移除图片 ${index + 1}`);
        removeBtn.setAttribute("title", "移除图片");
        removeBtn.textContent = "×";
        removeBtn.addEventListener("click", () => {
          if (session.submitting) return;
          draftImages = draftImages.filter((_, idx) => idx !== index);
          renderImageRow();
          textarea.focus({ preventScroll: true });
        });

        item.append(img, removeBtn);
        imageRow.appendChild(item);
      });
    };

    const submitEdit = async (): Promise<void> => {
      if (session.submitting || activeSession !== session) {
        return;
      }
      const { slashSkill, text } = resolveDraft();
      if (!text && !slashSkill) {
        return;
      }
      closeSlashMenu();
      session.submitting = true;
      syncControls();
      try {
        const accepted = await deps.onSubmit({
          historyIndex,
          node,
          text,
          slashSkill,
          quote: draftQuote ? { ...draftQuote } : null,
          images: draftImages.map((img) => ({ ...img }))
        });
        if (activeSession === session) {
          activeSession = null;
          const playRollbackFlip = !accepted && node.isConnected ? captureEditFlip(node) : null;
          if (!playRollbackFlip) {
            cancelActiveEditFlip();
          }
          cleanup();
          if (!accepted && node.isConnected) {
            restoreDom();
            playRollbackFlip?.();
          }
        }
      } catch {
        if (activeSession === session) {
          session.submitting = false;
          syncControls();
        }
      }
    };

    textarea.addEventListener("input", () => {
      syncSlashMenuFromInput();
      syncControls();
    });
    textarea.addEventListener("click", () => {
      if (textarea.value.startsWith("/")) {
        syncSlashMenuFromInput();
      }
    });
    textarea.addEventListener("keyup", (event) => {
      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (textarea.value.startsWith("/") || menuOpen) {
          syncSlashMenuFromInput();
        }
      }
    });
    textarea.addEventListener("scroll", syncBackdropScroll);
    textarea.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (menuOpen) {
        if (event.key === "ArrowDown" && filteredSkills.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(activeIndex + 1);
          return;
        }
        if (event.key === "ArrowUp" && filteredSkills.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(activeIndex - 1);
          return;
        }
        if (event.key === "Home" && filteredSkills.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(0);
          return;
        }
        if (event.key === "End" && filteredSkills.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          setActiveIndex(filteredSkills.length - 1);
          return;
        }
        if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
          const chosen = filteredSkills[activeIndex];
          if (chosen) {
            event.preventDefault();
            event.stopPropagation();
            selectSkillFromMenu(chosen);
            return;
          }
          closeSlashMenu();
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          dismissedValue = textarea.value;
          closeSlashMenu();
          return;
        }
      }

      if (
        !menuOpen &&
        event.key === "Backspace" &&
        textarea.selectionStart === textarea.selectionEnd
      ) {
        const caret =
          typeof textarea.selectionStart === "number"
            ? textarea.selectionStart
            : textarea.value.length;
        const matched = matchLeadingSlashSkill(textarea.value, matchableSkills);
        if (matched && (caret === matched.prefixEnd || caret === matched.tokenEnd)) {
          event.preventDefault();
          textarea.value = textarea.value.slice(matched.prefixEnd);
          textarea.setSelectionRange(0, 0);
          syncControls();
          return;
        }
      }

      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        cancel({ restoreFocus: true });
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        event.stopPropagation();
        void submitEdit();
      }
    });

    cancelBtn.addEventListener("click", () => {
      cancel({ restoreFocus: true });
    });

    submitBtn.addEventListener("click", () => {
      void submitEdit();
    });

    doc.addEventListener("mousedown", onDocMouseDown);

    renderQuoteRow();
    renderImageRow();
    syncInputAria();
    syncControls();

    const playEnterFlip = captureEditFlip(node);
    node.innerHTML = "";
    node.classList.add("is-editing");
    node.append(imageRow, bubble, actions);
    activeSession = session;
    playEnterFlip?.();

    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    return true;
  }

  function handleEscapeKey(event: KeyboardEvent): boolean {
    if (event.key !== "Escape" || !activeSession || activeSession.submitting) {
      return false;
    }
    return activeSession.handleEscapeKey(event);
  }

  return {
    open,
    cancel,
    isOpen: () => activeSession !== null,
    handleEscapeKey
  };
}
