import { resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import { TEXT_ATTACHMENT_MAX_COUNT, type TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import {
  createComposerStripMotion,
  type ComposerStripMotion
} from "@biliscript/reader/ui/composer-strip-motion";
import {
  TextAttachmentRejectError,
  formatTextAttachmentRejectMessage,
  isLikelyImageFile,
  readTextAttachmentFile
} from "./text-attachment-reader.js";
import type { ChatInputImages, PasteEventLike } from "./chat-input-images.js";
import { createChatTextViewer } from "./chat-text-viewer.js";
import { createTextAttachmentChip } from "./render/user-attachments.js";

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
  cancelAnimations(): void;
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

export function createChatInputTextAttachments(deps: ChatInputTextAttachmentsDeps): ChatInputTextAttachments {
  const readFile = deps.readFile || readTextAttachmentFile;
  const viewer = createChatTextViewer();
  const stripMotion: ComposerStripMotion | null = deps.strip ? createComposerStripMotion(deps.strip) : null;
  let entries: PendingTextAttachmentEntry[] = [];
  let generation = 0;
  let nextId = 1;
  let pendingUi = false;

  const isPending = (): boolean => entries.some((item) => item.part === null);

  function syncState(): void {
    const pending = isPending();
    if (pending !== pendingUi) {
      pendingUi = pending;
      deps.onPendingChange?.(pending);
    }
    deps.onChange?.();
  }

  function render(options: { animate?: boolean } = {}): void {
    const strip = deps.strip;
    if (!strip) return;
    const renderDom = () => {
      strip.innerHTML = "";
      strip.hidden = entries.length === 0;
      strip.setAttribute("aria-busy", String(isPending()));
      const doc = resolveNodeDocument(strip);

      entries.forEach((item, index) => {
        const part = item.part;
        const displayName = part ? part.name : item.name;
        const { chip, openBtn } = createTextAttachmentChip(doc, {
          name: displayName,
          byteLength: part ? part.byteLength : item.size,
          labelPrefix: "预览",
          pending: !part,
          ...(part ? { onOpen: (btn) => viewer.open(part, btn) } : {})
        });
        chip.dataset.chatFileId = openBtn.dataset.chatFileId = String(item.id);

        const removeBtn = doc.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "chat-file-chip-remove";
        removeBtn.dataset.chatFileRemove = String(index);
        removeBtn.dataset.chatFileId = String(item.id);
        removeBtn.title = `移除 ${displayName}`;
        removeBtn.setAttribute("aria-label", removeBtn.title);
        removeBtn.textContent = "×";

        chip.appendChild(removeBtn);
        strip.appendChild(chip);
      });
    };
    if (!stripMotion) {
      renderDom();
      return;
    }
    stripMotion.renderKeyedChips({
      itemSelector: ".chat-file-chip",
      getKey: (el) => el.dataset.chatFileId || "",
      nextVisible: entries.length > 0,
      animate: options.animate !== false,
      enterOffsetY: 4,
      enterScaleFrom: 0.94,
      renderDom
    });
  }

  async function loadEntry(entry: PendingTextAttachmentEntry, file: File, gen: number): Promise<void> {
    try {
      const part = await readFile(file);
      if (gen !== generation || !entries.includes(entry)) return;
      entry.part = part;
      entry.name = part.name;
      entry.size = part.byteLength;
      render();
    } catch (error) {
      if (gen !== generation || !entries.includes(entry)) return;
      const index = entries.indexOf(entry);
      if (index >= 0) entries.splice(index, 1);
      render();
      deps.onReject(
        error instanceof TextAttachmentRejectError
          ? error.message
          : formatTextAttachmentRejectMessage(file.name, "read-failed")
      );
    } finally {
      syncState();
    }
  }

  function addFiles(files: readonly File[]): void {
    if (!files.length) return;
    if (deps.isStreaming?.()) {
      deps.onReject(TEXT_ATTACHMENT_STREAMING_REJECT_MESSAGE);
      return;
    }
    const available = Math.max(0, TEXT_ATTACHMENT_MAX_COUNT - entries.length);
    const accepted = files.slice(0, available).map((file) => {
      const entry: PendingTextAttachmentEntry = { id: nextId++, name: file.name || "untitled.txt", size: file.size || 0, part: null };
      entries.push(entry);
      return { entry, file, gen: generation };
    });
    render();
    syncState();
    if (files.length > available) deps.onReject(formatTextAttachmentRejectMessage("", "too-many"));
    for (const item of accepted) void loadEntry(item.entry, item.file, item.gen);
  }

  function restoreAttachments(parts: readonly TextAttachmentPart[]): void {
    if (entries.length > 0 || isPending() || !parts.length) return;
    entries = parts.slice(0, TEXT_ATTACHMENT_MAX_COUNT).map((part) => {
      const copy: TextAttachmentPart = { name: part.name, mime: part.mime, content: part.content, byteLength: part.byteLength };
      return { id: nextId++, name: copy.name, size: copy.byteLength, part: copy };
    });
    render({ animate: false });
    syncState();
  }

  function clear(): void {
    viewer.close(false);
    generation += 1;
    entries = [];
    render({ animate: false });
    syncState();
  }

  function removeAt(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= entries.length) return;
    viewer.close(false);
    entries.splice(index, 1);
    render();
    syncState();
    const items = deps.strip?.querySelectorAll<HTMLElement>(".chat-file-chip");
    const target = items?.[Math.min(index, items.length - 1)]?.querySelector<HTMLButtonElement>(
      ".chat-file-chip-open:not(:disabled), .chat-file-chip-remove"
    );
    if (target) target.focus({ preventScroll: true });
    else deps.focusInput?.();
  }

  const getAttachments = (): TextAttachmentPart[] => entries.flatMap((item) => (item.part ? [item.part] : []));

  function takeAttachments(snapshot?: TextAttachmentPart[]): TextAttachmentPart[] {
    if (!snapshot) {
      const parts = getAttachments();
      clear();
      return parts;
    }
    const consumed = new Set(snapshot);
    const kept = entries.filter((item) => !(item.part && consumed.has(item.part)));
    if (kept.length !== entries.length) viewer.close(false);
    entries = kept;
    render();
    syncState();
    return snapshot;
  }

  return {
    addFiles,
    restoreAttachments,
    closeViewer: (restoreFocus = true) => viewer.close(restoreFocus),
    cancelAnimations: () => stripMotion?.cancelAnimations(),
    removeAt,
    clear,
    getAttachments,
    takeAttachments,
    count: () => entries.length,
    isPending
  };
}

type PasteEventWithFiles = PasteEventLike & {
  clipboardData: (PasteEventLike["clipboardData"] & { files?: ArrayLike<File> }) | null;
};

export interface ChatInputFileIntakeDeps {
  inputCard: HTMLElement | null;
  attachBtn: HTMLButtonElement | null;
  fileInput: HTMLInputElement | null;
  inputImages: Pick<ChatInputImages, "addFiles">;
  inputTextFiles: Pick<ChatInputTextAttachments, "addFiles" | "removeAt">;
  onAttachClick?: () => void;
}

export interface ChatInputFileIntake {
  handlePaste(event: PasteEventWithFiles): void;
  addMixedFiles(files: readonly File[]): void;
  bind(): void;
}

export function createChatInputFileIntake(deps: ChatInputFileIntakeDeps): ChatInputFileIntake {
  function addMixedFiles(files: readonly File[]): void {
    if (!files.length) return;
    const imgs: File[] = [];
    const texts: File[] = [];
    for (const f of files) (isLikelyImageFile(f) ? imgs : texts).push(f);
    if (imgs.length) deps.inputImages.addFiles(imgs);
    if (texts.length) deps.inputTextFiles.addFiles(texts);
  }

  function handlePaste(event: PasteEventWithFiles): void {
    const cd = event.clipboardData;
    if (!cd) return;
    const files: File[] = [];
    for (const item of Array.from(cd.items ?? [])) {
      if (item.kind === "file") {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (!files.length && cd.files?.length) files.push(...Array.from(cd.files));
    if (!files.length) return;
    event.preventDefault();
    addMixedFiles(files);
  }

  function bind(): void {
    const { attachBtn, fileInput, inputCard } = deps;
    if (attachBtn && fileInput) {
      attachBtn.addEventListener("click", () => {
        deps.onAttachClick?.();
        fileInput.value = "";
        fileInput.click();
      });
      fileInput.addEventListener("change", () => {
        const files = Array.from(fileInput.files ?? []);
        fileInput.value = "";
        addMixedFiles(files);
      });
    }
    if (!inputCard) return;
    let dragDepth = 0;
    const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes("Files");
    inputCard.addEventListener("dragenter", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepth += 1;
      inputCard.classList.add("is-drag-over");
    });
    inputCard.addEventListener("dragover", (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      inputCard.classList.add("is-drag-over");
    });
    inputCard.addEventListener("dragleave", () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) inputCard.classList.remove("is-drag-over");
    });
    inputCard.addEventListener("drop", (e) => {
      dragDepth = 0;
      inputCard.classList.remove("is-drag-over");
      if (!hasFiles(e)) return;
      e.preventDefault();
      addMixedFiles(Array.from(e.dataTransfer?.files ?? []));
    });
  }

  return { handlePaste, addMixedFiles, bind };
}
