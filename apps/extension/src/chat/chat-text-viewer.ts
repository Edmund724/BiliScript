import { formatAttachmentByteSize, type TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { resolveNodeDocument, resolveNodeWindow, safeRemoveListener, writeActiveClipboardText } from "@biliscript/reader/shared/cross-doc";
import { flashCopyFailure, flashCopySuccess } from "@biliscript/reader/ui/copy-feedback";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerExit
} from "@biliscript/reader/ui/trigger-motion";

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
    if (!dialog) return;
    overlay = null;
    const target = returnFocus;
    returnFocus = null;
    stopHostWatch?.();
    stopHostWatch = null;
    safeRemoveListener(boundKeyDownDoc, "keydown", onKeydown, true);
    boundKeyDownDoc = null;
    const card = dialog.querySelector<HTMLElement>(".chat-text-viewer-card");
    const finish = () => {
      try {
        if (dialog.isConnected && dialog.open && typeof dialog.close === "function") dialog.close();
        dialog.removeAttribute("open");
        dialog.remove();
        if (restoreFocus && !overlay && target?.isConnected) target.focus({ preventScroll: true });
      } catch {}
    };
    if (card) {
      animateTriggerExit({
        target: card,
        host: dialog,
        trigger: target,
        fallbackOrigin: "bottom right",
        toScale: 0.9,
        durationMs: 130,
        onFinish: finish
      });
    } else {
      finish();
    }
  }

  function onKeydown(event: KeyboardEvent): void {
    if (!overlay?.isConnected || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close(true);
  }

  function open(attachment: TextAttachmentPart, trigger: HTMLElement): void {
    close(false);
    returnFocus = trigger;
    const doc = resolveNodeDocument(trigger);
    const dialog = doc.createElement("dialog");
    dialog.className = "chat-text-viewer";
    dialog.setAttribute("aria-label", `预览附件：${attachment.name}`);
    dialog.innerHTML =
      `<div class="chat-text-viewer-card"><div class="chat-text-viewer-head"><div class="chat-text-viewer-title-group"><span class="chat-text-viewer-icon" aria-hidden="true">${FILE_ICON}</span><span class="chat-text-viewer-name"></span><span class="chat-text-viewer-meta"></span></div><div class="chat-text-viewer-actions"><button type="button" class="chat-text-viewer-action-btn" aria-label="复制附件原文" title="复制原文">${COPY_ICON}</button><button type="button" class="chat-text-viewer-action-btn chat-text-viewer-close" aria-label="关闭附件预览" title="关闭">${CLOSE_ICON}</button></div></div><pre class="chat-text-viewer-body" tabindex="0"><code></code></pre></div>`;

    const nameEl = dialog.querySelector<HTMLElement>(".chat-text-viewer-name")!;
    nameEl.textContent = nameEl.title = attachment.name;
    dialog.querySelector<HTMLElement>(".chat-text-viewer-meta")!.textContent = formatAttachmentByteSize(attachment.byteLength);
    dialog.querySelector("code")!.textContent = attachment.content;

    const copyBtn = dialog.querySelector<HTMLButtonElement>(".chat-text-viewer-action-btn")!;
    copyBtn.addEventListener("click", async () => {
      try {
        await writeActiveClipboardText(attachment.content, resolveNodeWindow(copyBtn));
        flashCopySuccess(copyBtn, { originalSvg: COPY_ICON, originalLabel: "复制附件原文" });
      } catch {
        flashCopyFailure(copyBtn, { originalLabel: "复制附件原文", failedLabel: "复制失败" });
      }
    });

    const closeBtn = dialog.querySelector<HTMLButtonElement>(".chat-text-viewer-close")!;
    closeBtn.addEventListener("click", () => close(true));
    dialog.addEventListener("cancel", (e) => { e.preventDefault(); e.stopPropagation(); close(true); });
    dialog.addEventListener("close", () => close(true));
    dialog.addEventListener("click", (e) => { if (e.target === dialog) close(true); });

    const host = trigger.closest<HTMLElement>("#biliscript-reading-view") || doc.body;
    host.querySelectorAll<HTMLElement>('.chat-text-viewer[data-biliscript-closing="1"]').forEach((el) => {
      cancelTriggerExit(el);
    });
    host.appendChild(dialog);
    overlay = dialog;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    const card = dialog.querySelector<HTMLElement>(".chat-text-viewer-card");
    if (card) {
      animateTriggerEnter({
        target: card,
        trigger,
        fallbackOrigin: "bottom right",
        fromScale: 0.9,
        durationMs: 190
      });
    }
    boundKeyDownDoc = doc;
    doc.addEventListener("keydown", onKeydown, true);
    stopHostWatch = onActiveHostChange(() => close(false));
    closeBtn.focus({ preventScroll: true });
  }

  return { open, close };
}
