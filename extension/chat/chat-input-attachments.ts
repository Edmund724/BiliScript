import { resolveNodeDocument } from "../shared/cross-doc.js";
import {
  TEXT_ATTACHMENT_MAX_COUNT,
  formatAttachmentByteSize,
  type TextAttachmentPart
} from "../shared/text-attachments.js";
import {
  TextAttachmentRejectError,
  formatTextAttachmentRejectMessage,
  isLikelyImageFile,
  readTextAttachmentFile
} from "./text-attachment-reader.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import type { ChatInputImages, PasteEventLike } from "./chat-input-images.js";
import { createChatTextViewer } from "./chat-text-viewer.js";

const FILE_ICON = renderUiIcon("fileText", { size: 14 });

export const TEXT_ATTACHMENT_STREAMING_REJECT_MESSAGE = "正在生成回答，暂不支持添加文件";

export interface ChatInputTextAttachmentsDeps {
  strip: HTMLElement | null;
  readFile?: (file: File) => Promise<TextAttachmentPart>;
  isStreaming?: () => boolean;
  onReject: (message: string) => void;
  onPendingChange?: (pending: boolean) => void;
  onChange?: () => void;
  focusInput?: () => void;
}

export interface ChatInputTextAttachments {
  addFiles(files: readonly File[]): void;
  restoreAttachments(parts: readonly TextAttachmentPart[]): void;
  closeViewer(restoreFocus?: boolean): void;
  removeAt(index: number): void;
  clear(): void;
  getAttachments(): TextAttachmentPart[];
  takeAttachments(snapshot?: TextAttachmentPart[]): TextAttachmentPart[];
  count(): number;
  isPending(): boolean;
}

interface PendingTextAttachmentEntry {
  id: number;
  name: string;
  size: number;
  part: TextAttachmentPart | null;
}

export function createChatInputTextAttachments(
  deps: ChatInputTextAttachmentsDeps
): ChatInputTextAttachments {
  const readFile = deps.readFile || readTextAttachmentFile;
  const viewer = createChatTextViewer();
  let entries: PendingTextAttachmentEntry[] = [];
  let generation = 0;
  let nextId = 1;
  let pendingUi = false;

  function isPending(): boolean {
    return entries.some((item) => item.part === null);
  }

  function syncState(): void {
    const pending = isPending();
    if (pending !== pendingUi) {
      pendingUi = pending;
      deps.onPendingChange?.(pending);
    }
    deps.onChange?.();
  }

  function render(): void {
    const strip = deps.strip;
    if (!strip) {
      return;
    }
    strip.innerHTML = "";
    strip.hidden = entries.length === 0;
    strip.setAttribute("aria-busy", String(isPending()));
    const doc = resolveNodeDocument(strip);

    entries.forEach((item, index) => {
      const chip = doc.createElement("div");
      chip.className = item.part ? "chat-file-chip" : "chat-file-chip is-pending";
      chip.dataset.chatFileId = String(item.id);

      const openBtn = doc.createElement("button");
      openBtn.type = "button";
      openBtn.className = "chat-file-chip-open";
      openBtn.dataset.chatFileId = String(item.id);
      if (item.part) {
        const part = item.part;
        openBtn.title = `预览 ${part.name}`;
        openBtn.setAttribute("aria-label", `预览附件 ${part.name}`);
        openBtn.addEventListener("click", () => viewer.open(part, openBtn));
      } else {
        openBtn.disabled = true;
        openBtn.setAttribute("aria-label", `正在读取 ${item.name}`);
      }

      const icon = doc.createElement("span");
      icon.className = "chat-file-chip-icon";
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = FILE_ICON;

      const nameEl = doc.createElement("span");
      nameEl.className = "chat-file-chip-name";
      nameEl.textContent = item.part ? item.part.name : item.name;

      const sizeEl = doc.createElement("span");
      sizeEl.className = "chat-file-chip-size";
      sizeEl.textContent = item.part
        ? formatAttachmentByteSize(item.part.byteLength)
        : formatAttachmentByteSize(item.size);

      openBtn.append(icon, nameEl, sizeEl);

      const removeBtn = doc.createElement("button");
      removeBtn.type = "button";
      removeBtn.className = "chat-file-chip-remove";
      removeBtn.dataset.chatFileRemove = String(index);
      removeBtn.dataset.chatFileId = String(item.id);
      removeBtn.title = `移除 ${item.part ? item.part.name : item.name}`;
      removeBtn.setAttribute("aria-label", removeBtn.title);
      removeBtn.textContent = "×";

      chip.append(openBtn, removeBtn);
      strip.appendChild(chip);
    });
  }

  async function loadEntry(
    entry: PendingTextAttachmentEntry,
    file: File,
    currentGeneration: number
  ): Promise<void> {
    try {
      const part = await readFile(file);
      if (currentGeneration !== generation || !entries.includes(entry)) {
        return;
      }
      entry.part = part;
      entry.name = part.name;
      entry.size = part.byteLength;
      render();
    } catch (error) {
      if (currentGeneration !== generation || !entries.includes(entry)) {
        return;
      }
      const index = entries.indexOf(entry);
      if (index >= 0) {
        entries.splice(index, 1);
      }
      render();
      if (error instanceof TextAttachmentRejectError) {
        deps.onReject(error.message);
      } else {
        deps.onReject(formatTextAttachmentRejectMessage(file.name, "read-failed"));
      }
    } finally {
      syncState();
    }
  }

  function addFiles(files: readonly File[]): void {
    if (!files.length) {
      return;
    }
    if (deps.isStreaming?.()) {
      deps.onReject(TEXT_ATTACHMENT_STREAMING_REJECT_MESSAGE);
      return;
    }
    const available = Math.max(0, TEXT_ATTACHMENT_MAX_COUNT - entries.length);
    const accepted = files.slice(0, available).map((file) => {
      const entry: PendingTextAttachmentEntry = {
        id: nextId++,
        name: file.name || "untitled.txt",
        size: file.size || 0,
        part: null
      };
      entries.push(entry);
      return { entry, file, generation };
    });
    render();
    syncState();
    if (files.length > available) {
      deps.onReject(formatTextAttachmentRejectMessage("", "too-many"));
    }
    for (const item of accepted) {
      void loadEntry(item.entry, item.file, item.generation);
    }
  }

  function restoreAttachments(parts: readonly TextAttachmentPart[]): void {
    if (entries.length > 0 || isPending() || !parts.length) {
      return;
    }
    entries = parts.slice(0, TEXT_ATTACHMENT_MAX_COUNT).map((part) => {
      const copy: TextAttachmentPart = {
        name: part.name,
        mime: part.mime,
        content: part.content,
        byteLength: part.byteLength
      };
      return {
        id: nextId++,
        name: copy.name,
        size: copy.byteLength,
        part: copy
      };
    });
    render();
    syncState();
  }

  function closeViewer(restoreFocus = true): void {
    viewer.close(restoreFocus);
  }

  function clear(): void {
    viewer.close(false);
    generation += 1;
    entries = [];
    render();
    syncState();
  }

  function removeAt(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= entries.length) {
      return;
    }
    viewer.close(false);
    entries.splice(index, 1);
    render();
    syncState();
    const items = deps.strip?.querySelectorAll<HTMLElement>(".chat-file-chip");
    const adjacent = items?.[Math.min(index, items.length - 1)];
    const focusTarget = adjacent?.querySelector<HTMLButtonElement>(
      ".chat-file-chip-open:not(:disabled), .chat-file-chip-remove"
    );
    if (focusTarget) {
      focusTarget.focus({ preventScroll: true });
    } else {
      deps.focusInput?.();
    }
  }

  function getAttachments(): TextAttachmentPart[] {
    return entries.flatMap((item) => (item.part ? [item.part] : []));
  }

  function takeAttachments(snapshot?: TextAttachmentPart[]): TextAttachmentPart[] {
    if (snapshot) {
      const consumed = new Set(snapshot);
      const removedIds = new Set(
        entries.filter((item) => item.part && consumed.has(item.part)).map((item) => item.id)
      );
      if (removedIds.size > 0) {
        viewer.close(false);
      }
      entries = entries.filter((item) => !removedIds.has(item.id));
      render();
      syncState();
      return snapshot;
    }
    const parts = getAttachments();
    clear();
    return parts;
  }

  return {
    addFiles,
    restoreAttachments,
    closeViewer,
    removeAt,
    clear,
    getAttachments,
    takeAttachments,
    count: () => entries.length,
    isPending
  };
}

export interface ChatInputFileIntakeDeps {
  inputCard: HTMLElement | null;
  attachBtn: HTMLButtonElement | null;
  fileInput: HTMLInputElement | null;
  inputImages: Pick<ChatInputImages, "addFiles">;
  inputTextFiles: Pick<ChatInputTextAttachments, "addFiles" | "removeAt">;
}

export interface ChatInputFileIntake {
  handlePaste(event: PasteEventLike & { clipboardData: (PasteEventLike["clipboardData"] & { files?: ArrayLike<File> }) | null }): void;
  addMixedFiles(files: readonly File[]): void;
  bind(): void;
}

function collectClipboardFiles(
  clipboardData: (PasteEventLike["clipboardData"] & { files?: ArrayLike<File> }) | null
): File[] {
  if (!clipboardData) {
    return [];
  }
  const files: File[] = [];
  const items = clipboardData.items;
  if (items) {
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (!item || item.kind !== "file") {
        continue;
      }
      const file = item.getAsFile();
      if (file) {
        files.push(file);
      }
    }
  }
  if (files.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
    for (let index = 0; index < clipboardData.files.length; index += 1) {
      const file = clipboardData.files[index];
      if (file) {
        files.push(file);
      }
    }
  }
  return files;
}

export function createChatInputFileIntake(deps: ChatInputFileIntakeDeps): ChatInputFileIntake {
  function addMixedFiles(files: readonly File[]): void {
    if (!files.length) {
      return;
    }
    const imageFiles: File[] = [];
    const textCandidateFiles: File[] = [];
    for (const file of files) {
      if (isLikelyImageFile(file)) {
        imageFiles.push(file);
      } else {
        textCandidateFiles.push(file);
      }
    }
    if (imageFiles.length > 0) {
      deps.inputImages.addFiles(imageFiles);
    }
    if (textCandidateFiles.length > 0) {
      deps.inputTextFiles.addFiles(textCandidateFiles);
    }
  }

  function handlePaste(
    event: PasteEventLike & { clipboardData: (PasteEventLike["clipboardData"] & { files?: ArrayLike<File> }) | null }
  ): void {
    const files = collectClipboardFiles(event.clipboardData);
    if (!files.length) {
      return;
    }
    event.preventDefault();
    addMixedFiles(files);
  }

  function bind(): void {
    const { attachBtn, fileInput, inputCard } = deps;
    if (attachBtn && fileInput) {
      attachBtn.addEventListener("click", () => {
        fileInput.value = "";
        fileInput.click();
      });
      fileInput.addEventListener("change", () => {
        const files = Array.from(fileInput.files ?? []);
        fileInput.value = "";
        if (files.length > 0) {
          addMixedFiles(files);
        }
      });
    }

    if (inputCard) {
      let dragDepth = 0;
      const hasDraggedFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes("Files");
      const clearDragState = () => {
        dragDepth = 0;
        inputCard.classList.remove("is-drag-over");
      };
      inputCard.addEventListener("dragenter", (event) => {
        if (!hasDraggedFiles(event)) {
          return;
        }
        event.preventDefault();
        dragDepth += 1;
        inputCard.classList.add("is-drag-over");
      });
      inputCard.addEventListener("dragover", (event) => {
        if (!hasDraggedFiles(event)) {
          return;
        }
        event.preventDefault();
        inputCard.classList.add("is-drag-over");
      });
      inputCard.addEventListener("dragleave", () => {
        if (dragDepth > 0) {
          dragDepth -= 1;
        }
        if (dragDepth === 0) {
          inputCard.classList.remove("is-drag-over");
        }
      });
      inputCard.addEventListener("drop", (event) => {
        clearDragState();
        if (!hasDraggedFiles(event)) {
          return;
        }
        event.preventDefault();
        const files = Array.from(event.dataTransfer?.files ?? []);
        if (!files.length) {
          return;
        }
        addMixedFiles(files);
      });
    }
  }

  return {
    handlePaste,
    addMixedFiles,
    bind
  };
}
