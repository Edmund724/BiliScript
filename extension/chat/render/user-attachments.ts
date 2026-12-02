import {
  formatAttachmentByteSize,
  type TextAttachmentPart
} from "../../shared/text-attachments.js";
import { renderUiIcon } from "../../ui/icon-registry.js";
import type { ChatTextViewer } from "../chat-text-viewer.js";

const FILE_ICON = renderUiIcon("fileText", { size: 14 });

export function createUserTextAttachmentsStrip(
  attachments: readonly TextAttachmentPart[],
  viewer: ChatTextViewer,
  doc: Document
): HTMLDivElement {
  const strip = doc.createElement("div");
  strip.className = "chat-file-strip chat-msg-user-files";
  attachments.forEach((attachment) => {
    const chip = doc.createElement("div");
    chip.className = "chat-file-chip";

    const openBtn = doc.createElement("button");
    openBtn.type = "button";
    openBtn.className = "chat-file-chip-open";
    openBtn.title = `查看 ${attachment.name}`;
    openBtn.setAttribute("aria-label", `查看附件 ${attachment.name}`);

    const icon = doc.createElement("span");
    icon.className = "chat-file-chip-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = FILE_ICON;

    const nameEl = doc.createElement("span");
    nameEl.className = "chat-file-chip-name";
    nameEl.textContent = attachment.name;

    const sizeEl = doc.createElement("span");
    sizeEl.className = "chat-file-chip-size";
    sizeEl.textContent = formatAttachmentByteSize(attachment.byteLength);

    openBtn.append(icon, nameEl, sizeEl);
    openBtn.addEventListener("click", () => viewer.open(attachment, openBtn));
    chip.appendChild(openBtn);
    strip.appendChild(chip);
  });
  return strip;
}
