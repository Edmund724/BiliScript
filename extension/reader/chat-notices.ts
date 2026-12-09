import { resolveCreationDocument } from "../shared/cross-doc.js";

export interface ChatNoticeAction {
  label: string;
  onClick: () => void;
  actionId?: string;
  kind?: "link" | "button";
  primary?: boolean;
}

export interface ChatNoticeOptions {
  openSettingsAction?: boolean;
  openSettingsLabel?: string;
  spinner?: boolean;
  action?: ChatNoticeAction;
  leadingActions?: ChatNoticeAction[];
  settingsTarget?: "asr";
  tone?: "default" | "success";
  dismissible?: boolean;
  tag?: string;
}

export interface ChatNoticeSlot {
  show: (message: string, autoHideMs?: number, options?: ChatNoticeOptions) => void;
  clear: (tag?: string) => void;
  getActiveTag?: () => string | undefined;
  hasActive?: () => boolean;
}

export interface CreateReaderChatFeedbackDeps {
  messages: HTMLElement;
  inputCard?: HTMLElement | null;
  setTimer: (fn: () => void, ms: number) => number;
  clearTimer: (handle: number) => void;
  scrollToBottom: () => void;
  onOpenSettings: (settingsTarget?: "asr") => void;
}

export interface ReaderChatFeedback {
  messagesNotice: ChatNoticeSlot;
  inputNotice: ChatNoticeSlot;
  clearAllNotices: () => void;
  showConversationContextError: (message: string) => void;
  removeCenteredState: () => void;
}

export function createReaderChatFeedback({
  messages,
  inputCard,
  setTimer,
  clearTimer,
  scrollToBottom,
  onOpenSettings
}: CreateReaderChatFeedbackDeps): ReaderChatFeedback {
  function createSlot(targetParent: HTMLElement, role: "status" | "alert"): ChatNoticeSlot {
    let timer = 0;
    let activeNode: HTMLElement | null = null;
    let activeTag: string | undefined;

    function clear(tag?: string): void {
      if (tag !== undefined && activeTag !== tag) {
        return;
      }
      if (timer) {
        clearTimer(timer);
        timer = 0;
      }
      activeTag = undefined;
      activeNode?.remove();
      activeNode = null;
    }

    function show(
      message: string,
      autoHideMs = 0,
      {
        openSettingsAction = false,
        openSettingsLabel,
        spinner = false,
        action,
        leadingActions,
        settingsTarget,
        tone = "default",
        dismissible = false,
        tag
      }: ChatNoticeOptions = {}
    ): void {
      clear();
      const doc = resolveCreationDocument(targetParent);
      const notice = doc.createElement("div");
      notice.className = "chat-context-notice";
      if (tone === "success") {
        notice.classList.add("is-success");
      }
      notice.setAttribute("role", role);
      const actions: ChatNoticeAction[] = [
        ...(Array.isArray(leadingActions) ? leadingActions : []),
        ...(action ? [action] : []),
        ...(openSettingsAction
          ? [
              {
                label: openSettingsLabel || "前往设置",
                actionId: "open-settings",
                onClick: () => onOpenSettings(settingsTarget)
              }
            ]
          : [])
      ];
      const useActionBar = actions.some((descriptor) => descriptor.kind === "button");
      const trimmedMessage = String(message || "").trim();
      const createActionControl = (descriptor: ChatNoticeAction): HTMLElement => {
        let control: HTMLElement;
        if (descriptor.kind === "button") {
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = `biliscript-reading-mini-btn chat-notice-action-btn${descriptor.primary ? " is-primary" : ""}`;
          control = btn;
        } else {
          const link = doc.createElement("a");
          link.href = "#";
          if (useActionBar) {
            link.className = "chat-notice-secondary-link";
          }
          control = link;
        }
        if (descriptor.actionId) {
          control.dataset.chatNoticeAction = descriptor.actionId;
        }
        control.textContent = descriptor.label;
        control.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          descriptor.onClick();
        });
        return control;
      };

      if (useActionBar) {
        notice.classList.add("has-action-bar");
        const textEl = doc.createElement("div");
        textEl.className = "chat-notice-text";
        if (spinner) {
          const indicator = doc.createElement("span");
          indicator.className = "chat-notice-spinner";
          indicator.setAttribute("aria-hidden", "true");
          textEl.appendChild(indicator);
        }
        textEl.appendChild(doc.createTextNode(trimmedMessage));
        notice.appendChild(textEl);

        const actionsBar = doc.createElement("div");
        actionsBar.className = "chat-notice-actions";
        const secondaryActions = actions.filter((descriptor) => descriptor.kind !== "button");
        const primaryActions = actions.filter((descriptor) => descriptor.kind === "button");
        if (secondaryActions.length > 0) {
          const secondaryGroup = doc.createElement("div");
          secondaryGroup.className = "chat-notice-secondary-actions";
          for (const descriptor of secondaryActions) {
            secondaryGroup.appendChild(createActionControl(descriptor));
          }
          actionsBar.appendChild(secondaryGroup);
        }
        if (primaryActions.length > 0) {
          const primaryGroup = doc.createElement("div");
          primaryGroup.className = "chat-notice-primary-actions";
          for (const descriptor of primaryActions) {
            primaryGroup.appendChild(createActionControl(descriptor));
          }
          actionsBar.appendChild(primaryGroup);
        }
        if (dismissible) {
          const closeBtn = doc.createElement("button");
          closeBtn.type = "button";
          closeBtn.className = "chat-notice-close";
          closeBtn.setAttribute("aria-label", "关闭提示");
          closeBtn.title = "关闭";
          closeBtn.textContent = "×";
          closeBtn.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            clear();
          });
          actionsBar.appendChild(closeBtn);
        }
        notice.appendChild(actionsBar);
      } else {
        notice.textContent = trimmedMessage;
        if (spinner) {
          const indicator = doc.createElement("span");
          indicator.className = "chat-notice-spinner";
          indicator.setAttribute("aria-hidden", "true");
          notice.insertBefore(indicator, notice.firstChild);
        }
        for (const descriptor of actions) {
          notice.appendChild(doc.createTextNode(" "));
          notice.appendChild(createActionControl(descriptor));
        }
        if (dismissible) {
          const closeBtn = doc.createElement("button");
          closeBtn.type = "button";
          closeBtn.className = "chat-notice-close";
          closeBtn.setAttribute("aria-label", "关闭提示");
          closeBtn.title = "关闭";
          closeBtn.textContent = "×";
          closeBtn.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            clear();
          });
          notice.appendChild(doc.createTextNode(" "));
          notice.appendChild(closeBtn);
        }
      }
      targetParent.prepend(notice);
      activeNode = notice;
      activeTag = tag;
      if (autoHideMs > 0) {
        timer = setTimer(() => {
          clear();
        }, autoHideMs);
      }
    }

    return {
      show,
      clear,
      getActiveTag: () => activeTag,
      hasActive: () => activeNode !== null && activeNode.isConnected
    };
  }

  const messagesNotice = createSlot(messages, "status");
  const inputNotice = createSlot(inputCard ?? messages, "alert");

  function clearAllNotices(): void {
    messagesNotice.clear();
    inputNotice.clear();
  }

  function showConversationContextError(message: string): void {
    if (!String(message || "").trim()) {
      return;
    }
    clearAllNotices();
    removeCenteredState();
    const stateNode = resolveCreationDocument(messages).createElement("div");
    stateNode.className = "chat-center-error";
    stateNode.textContent = String(message);
    messages.appendChild(stateNode);
    scrollToBottom();
  }

  function removeCenteredState(): void {
    messages.querySelectorAll(".chat-center-error").forEach((node) => node.remove());
  }

  return {
    messagesNotice,
    inputNotice,
    clearAllNotices,
    showConversationContextError,
    removeCenteredState
  };
}
