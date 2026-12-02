import {
  shouldInvalidateSummaryAnchor,
  type SummaryAnchorLike
} from "../ai/compaction.js";
import type { ImagePart } from "../ai/types.js";
import { resolveNodeDocument } from "../shared/cross-doc.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import type {
  ChatSessionMessage,
  ChatSessionUserMessage,
  SlashSkillMeta
} from "./conversation-types.js";
import {
  toSlashSkillMeta,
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
  restoreDom: () => void;
}

export function createUserMessageEditController(
  deps: CreateUserMessageEditControllerDeps
): UserMessageEditController {
  let activeSession: ActiveEditSession | null = null;

  function cancel({ restoreFocus = false }: { restoreFocus?: boolean } = {}): boolean {
    const session = activeSession;
    if (!session || session.submitting) {
      return false;
    }
    activeSession = null;
    session.restoreDom();
    if (restoreFocus && session.triggerBtn?.isConnected) {
      session.triggerBtn.focus({ preventScroll: true });
    }
    return true;
  }

  function open(historyIndex: number, node: HTMLDivElement): boolean {
    if (activeSession?.node === node) {
      return true;
    }
    if (activeSession) {
      if (activeSession.submitting) {
        return false;
      }
      cancel({ restoreFocus: false });
    }

    const message = deps.getHistoryMessage(historyIndex);
    if (!message || message.role !== "user") {
      return false;
    }

    const doc = resolveNodeDocument(node);
    const triggerBtn = node.querySelector<HTMLButtonElement>(".chat-msg-edit-btn");
    const originalChildren = Array.from(node.childNodes);

    let draftSkill: SlashSkillMeta | null = message.slashSkill ? { ...message.slashSkill } : null;
    let draftImages: ImagePart[] = Array.isArray(message.images)
      ? message.images.map((img) => ({ ...img }))
      : [];
    const initialText = message.slashSkill
      ? String(message.userInput ?? "")
      : String(message.content ?? "");

    const restoreDom = (): void => {
      node.classList.remove("is-editing");
      node.innerHTML = "";
      originalChildren.forEach((child) => node.appendChild(child));
    };

    const form = doc.createElement("div");
    form.className = "chat-msg-edit-box";
    form.setAttribute("role", "region");
    form.setAttribute("aria-label", "编辑消息");

    const skillRow = doc.createElement("div");
    skillRow.className = "chat-msg-edit-skill-row";
    form.appendChild(skillRow);

    const imageRow = doc.createElement("div");
    imageRow.className = "chat-image-strip chat-msg-edit-images";
    form.appendChild(imageRow);

    const textarea = doc.createElement("textarea");
    textarea.className = "chat-msg-edit-textarea";
    textarea.rows = 2;
    textarea.value = initialText;
    textarea.placeholder = draftSkill ? "补充限定条件（可留空直接重发）" : "修改提问内容…";
    textarea.setAttribute("aria-label", "编辑提问内容");
    form.appendChild(textarea);

    const footer = doc.createElement("div");
    footer.className = "chat-msg-edit-footer";

    const availableSkills = deps.getAvailableSkills?.() ?? [];
    let skillSelect: HTMLSelectElement | null = null;
    if (availableSkills.length > 0) {
      skillSelect = doc.createElement("select");
      skillSelect.className = "chat-msg-edit-skill-select";
      skillSelect.setAttribute("aria-label", "选择视频技能");
      const noneOpt = doc.createElement("option");
      noneOpt.value = "";
      noneOpt.textContent = "无技能";
      skillSelect.appendChild(noneOpt);
      for (const skill of availableSkills) {
        const opt = doc.createElement("option");
        opt.value = skill.id;
        opt.textContent = `/${skill.command} ${skill.name}`;
        skillSelect.appendChild(opt);
      }
      if (draftSkill && !availableSkills.some((item) => item.id === draftSkill?.id)) {
        const customOpt = doc.createElement("option");
        customOpt.value = draftSkill.id;
        customOpt.textContent = `/${draftSkill.command} ${draftSkill.name}`;
        skillSelect.appendChild(customOpt);
      }
      skillSelect.value = draftSkill?.id ?? "";
      footer.appendChild(skillSelect);
    }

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
    footer.appendChild(actions);
    form.appendChild(footer);

    const session: ActiveEditSession = {
      historyIndex,
      node,
      originalChildren,
      triggerBtn,
      submitting: false,
      restoreDom
    };

    const syncControls = (): void => {
      const canSubmit = !session.submitting && (Boolean(textarea.value.trim()) || Boolean(draftSkill));
      submitBtn.disabled = !canSubmit;
      cancelBtn.disabled = session.submitting;
      textarea.disabled = session.submitting;
      if (skillSelect) {
        skillSelect.disabled = session.submitting;
      }
      textarea.placeholder = draftSkill ? "补充限定条件（可留空直接重发）" : "修改提问内容…";
    };

    const renderSkillRow = (): void => {
      skillRow.innerHTML = "";
      if (!draftSkill) {
        skillRow.hidden = true;
        return;
      }
      skillRow.hidden = false;
      const pill = doc.createElement("span");
      pill.className = "chat-skill-pill";
      pill.dataset.slashSkillId = draftSkill.id;
      pill.dataset.slashCommand = draftSkill.command;

      const cmd = doc.createElement("span");
      cmd.className = "chat-skill-pill-cmd";
      cmd.textContent = `/${draftSkill.command}`;

      const name = doc.createElement("span");
      name.className = "chat-skill-pill-name";
      name.textContent = draftSkill.name;

      const removeBtn = doc.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "chat-skill-pill-remove";
      removeBtn.setAttribute("aria-label", `移除技能 /${draftSkill.command}`);
      removeBtn.setAttribute("title", "移除技能");
      removeBtn.innerHTML = renderUiIcon("close", { size: 12 });
      removeBtn.addEventListener("click", () => {
        if (session.submitting) return;
        draftSkill = null;
        if (skillSelect) {
          skillSelect.value = "";
        }
        renderSkillRow();
        syncControls();
        textarea.focus({ preventScroll: true });
      });

      pill.append(cmd, name, removeBtn);
      skillRow.appendChild(pill);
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
      const text = textarea.value.trim();
      if (!text && !draftSkill) {
        return;
      }
      session.submitting = true;
      syncControls();
      try {
        const accepted = await deps.onSubmit({
          historyIndex,
          node,
          text,
          slashSkill: draftSkill ? { ...draftSkill } : null,
          images: draftImages.map((img) => ({ ...img }))
        });
        if (activeSession === session) {
          activeSession = null;
          if (!accepted && node.isConnected) {
            restoreDom();
          }
        }
      } catch {
        if (activeSession === session) {
          session.submitting = false;
          syncControls();
        }
      }
    };

    skillSelect?.addEventListener("change", () => {
      const selectedId = skillSelect?.value ?? "";
      if (!selectedId) {
        draftSkill = null;
      } else {
        const found = availableSkills.find((item) => item.id === selectedId);
        if (found) {
          draftSkill = toSlashSkillMeta(found);
        }
      }
      renderSkillRow();
      syncControls();
    });

    textarea.addEventListener("input", syncControls);
    textarea.addEventListener("keydown", (event) => {
      if (event.isComposing) {
        return;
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

    renderSkillRow();
    renderImageRow();
    syncControls();

    node.innerHTML = "";
    node.classList.add("is-editing");
    node.appendChild(form);
    activeSession = session;

    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    return true;
  }

  function handleEscapeKey(event: KeyboardEvent): boolean {
    if (event.key !== "Escape" || !activeSession || activeSession.submitting) {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return cancel({ restoreFocus: true });
  }

  return {
    open,
    cancel,
    isOpen: () => activeSession !== null,
    handleEscapeKey
  };
}
