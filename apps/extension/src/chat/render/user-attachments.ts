import { formatAttachmentByteSize, type TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import type { ChatTextViewer } from "../chat-text-viewer.js";

const FILE_ICON = renderUiIcon("fileText", { size: 14 });

export interface TextAttachmentChipOptions {
  name: string;
  byteLength: number;
  labelPrefix: string;
  pending?: boolean;
  onOpen?: (trigger: HTMLButtonElement) => void;
}

export function createTextAttachmentChip(
  doc: Document,
  options: TextAttachmentChipOptions
): { chip: HTMLDivElement; openBtn: HTMLButtonElement } {
  const chip = doc.createElement("div");
  chip.className = options.pending ? "chat-file-chip is-pending" : "chat-file-chip";
  chip.innerHTML = `<button type="button" class="chat-file-chip-open"><span class="chat-file-chip-icon" aria-hidden="true">${FILE_ICON}</span><span class="chat-file-chip-name"></span><span class="chat-file-chip-size"></span></button>`;
  const openBtn = chip.firstElementChild as HTMLButtonElement;
  chip.querySelector(".chat-file-chip-name")!.textContent = options.name;
  chip.querySelector(".chat-file-chip-size")!.textContent = formatAttachmentByteSize(options.byteLength);
  if (options.pending || !options.onOpen) {
    openBtn.disabled = true;
    if (options.pending) {
      openBtn.setAttribute("aria-busy", "true");
    }
    openBtn.setAttribute("aria-label", `正在读取 ${options.name}`);
  } else {
    openBtn.title = `${options.labelPrefix} ${options.name}`;
    openBtn.setAttribute("aria-label", `${options.labelPrefix}附件 ${options.name}`);
    const onOpen = options.onOpen;
    openBtn.addEventListener("click", () => onOpen(openBtn));
  }
  return { chip, openBtn };
}

export function createUserTextAttachmentsStrip(
  attachments: readonly TextAttachmentPart[],
  viewer: ChatTextViewer,
  doc: Document
): HTMLDivElement {
  const strip = doc.createElement("div");
  strip.className = "chat-file-strip chat-msg-user-files";
  for (const attachment of attachments) {
    strip.appendChild(
      createTextAttachmentChip(doc, {
        name: attachment.name,
        byteLength: attachment.byteLength,
        labelPrefix: "查看",
        onOpen: (btn) => viewer.open(attachment, btn)
      }).chip
    );
  }
  return strip;
}
