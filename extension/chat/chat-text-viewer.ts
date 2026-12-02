import {
  formatAttachmentByteSize,
  type TextAttachmentPart
} from "../shared/text-attachments.js";
import { onActiveHostChange } from "../shared/active-host.js";
import {
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
  writeActiveClipboardText
} from "../shared/cross-doc.js";
import { flashCopyFailure, flashCopySuccess } from "../ui/copy-feedback.js";
import { renderUiIcon } from "../ui/icon-registry.js";

const CLOSE_ICON = renderUiIcon("close", { size: 16 });
const COPY_ICON = renderUiIcon("copy", { size: 14 });
const FILE_ICON = renderUiIcon("fileText", { size: 14 });

export interface ChatTextViewer {
  open(attachment: TextAttachmentPart, trigger: HTMLElement): void;
  close(restoreFocus?: boolean): void;
}

export function createChatTextViewer(): ChatTextViewer {
  let overlay: HTMLDialogElement | null = null;
  let returnFocus: HTMLElement | null = null;
  let boundKeyDownDoc: Document | null = null;
  let stopHostWatch: (() => void) | null = null;

  function close(restoreFocus = true): void {
    const dialog = overlay;
    if (!dialog) {
      return;
    }
    overlay = null;
    const target = returnFocus;
    returnFocus = null;
    stopHostWatch?.();
    stopHostWatch = null;
    safeRemoveListener(boundKeyDownDoc, "keydown", onKeydown, true);
    boundKeyDownDoc = null;
    try {
      if (dialog.isConnected && dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
    } catch {
    }
    try {
      dialog.removeAttribute("open");
      dialog.remove();
    } catch {
    }
    try {
      if (restoreFocus && !overlay && target?.isConnected) {
        target.focus({ preventScroll: true });
      }
    } catch {
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!overlay?.isConnected) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  }

  function open(attachment: TextAttachmentPart, trigger: HTMLElement): void {
    close(false);
    returnFocus = trigger;
    const doc = resolveNodeDocument(trigger);
    const dialog = doc.createElement("dialog");
    dialog.className = "chat-text-viewer";
    dialog.setAttribute("aria-label", `预览附件：${attachment.name}`);

    const card = doc.createElement("div");
    card.className = "chat-text-viewer-card";

    const header = doc.createElement("div");
    header.className = "chat-text-viewer-head";

    const titleGroup = doc.createElement("div");
    titleGroup.className = "chat-text-viewer-title-group";

    const icon = doc.createElement("span");
    icon.className = "chat-text-viewer-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = FILE_ICON;

    const nameEl = doc.createElement("span");
    nameEl.className = "chat-text-viewer-name";
    nameEl.textContent = attachment.name;
    nameEl.title = attachment.name;

    const metaEl = doc.createElement("span");
    metaEl.className = "chat-text-viewer-meta";
    metaEl.textContent = formatAttachmentByteSize(attachment.byteLength);

    titleGroup.append(icon, nameEl, metaEl);

    const actions = doc.createElement("div");
    actions.className = "chat-text-viewer-actions";

    const copyBtn = doc.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "chat-text-viewer-action-btn";
    copyBtn.setAttribute("aria-label", "复制附件原文");
    copyBtn.title = "复制原文";
    copyBtn.innerHTML = COPY_ICON;
    copyBtn.addEventListener("click", async () => {
      try {
        await writeActiveClipboardText(attachment.content, resolveNodeWindow(copyBtn));
        flashCopySuccess(copyBtn, { originalSvg: COPY_ICON, originalLabel: "复制附件原文" });
      } catch {
        flashCopyFailure(copyBtn, { originalLabel: "复制附件原文", failedLabel: "复制失败" });
      }
    });

    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "chat-text-viewer-action-btn chat-text-viewer-close";
    closeBtn.setAttribute("aria-label", "关闭附件预览");
    closeBtn.title = "关闭";
    closeBtn.innerHTML = CLOSE_ICON;
    closeBtn.addEventListener("click", () => close(true));

    actions.append(copyBtn, closeBtn);
    header.append(titleGroup, actions);

    const body = doc.createElement("pre");
    body.className = "chat-text-viewer-body";
    body.tabIndex = 0;
    const code = doc.createElement("code");
    code.textContent = attachment.content;
    body.appendChild(code);

    card.append(header, body);
    dialog.appendChild(card);

    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    });
    dialog.addEventListener("close", () => {
      close(true);
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) {
        close(true);
      }
    });

    const host = trigger.closest<HTMLElement>("#biliscript-reading-view") || doc.body;
    host.appendChild(dialog);
    overlay = dialog;
    if (typeof dialog.showModal === "function") {
      dialog.showModal();
    } else {
      dialog.setAttribute("open", "");
    }
    boundKeyDownDoc = doc;
    doc.addEventListener("keydown", onKeydown, true);
    stopHostWatch = onActiveHostChange(() => {
      close(false);
    });
    closeBtn.focus({ preventScroll: true });
  }

  return { open, close };
}
