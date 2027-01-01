import type { ImagePart } from "@biliscript/core/ai/types";
import { TEXT_ATTACHMENT_MAX_COUNT, type TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import type { ChatInputImages } from "@biliscript/reader/chat/chat-input-images";
import type { ChatInputTextAttachments } from "@biliscript/reader/chat/chat-input-attachments";
import type { ChatMessageQuote } from "@biliscript/reader/chat/message-quote";
import type { AtMentionItem } from "./at-mentions.js";

export interface ComposerDraft {
  text: string;
  images: ImagePart[];
  attachments: TextAttachmentPart[];
  mentions: AtMentionItem[];
  quote?: ChatMessageQuote;
}

export interface ComposerDraftEditor {
  input: HTMLTextAreaElement;
  images: ChatInputImages;
  files: ChatInputTextAttachments;
  getMentions(): AtMentionItem[];
  setMentions(mentions: AtMentionItem[]): void;
  getQuote(): ChatMessageQuote | null;
  setQuote(quote: ChatMessageQuote | undefined): void;
  resize(): void;
}

export function createComposerDraft(editor: ComposerDraftEditor) {
  const { input, images, files } = editor;
  let restoring = false;
  let notify: (() => void) | undefined;

  function capture(): ComposerDraft {
    const quote = editor.getQuote();
    return {
      text: input.value,
      images: images.getImages(),
      attachments: files.getAttachments(),
      mentions: editor.getMentions(),
      ...(quote ? { quote } : {})
    };
  }

  function restore(draft?: ComposerDraft): void {
    restoring = true;
    try {
      input.value = draft?.text ?? "";
      images.clear();
      files.clear();
      if (draft) {
        images.restoreImages(draft.images);
        files.restoreAttachments(draft.attachments);
      }
      editor.setQuote(draft?.quote);
      editor.setMentions(draft?.mentions ?? []);
      editor.resize();
    } finally {
      restoring = false;
    }
  }

  function changed(): void {
    if (!restoring) notify?.();
  }

  function watch(publish: () => void): () => void {
    notify = publish;
    input.addEventListener("input", changed);
    return () => {
      notify = undefined;
      input.removeEventListener("input", changed);
    };
  }

  function addFile(file: File): void {
    files.addFiles([file]);
    input.focus();
  }

  return {
    capture, restore, changed, watch,
    attachMaterial(file: File): boolean {
      if (files.count() >= TEXT_ATTACHMENT_MAX_COUNT) return false;
      addFile(file);
      return true;
    },
    quote(text: string): void {
      addFile(new File([text], "网页选区.txt", { type: "text/plain" }));
    }
  };
}

export function imagesEqual(a: readonly ImagePart[], b: readonly ImagePart[]): boolean {
  return a.length === b.length && a.every((item, index) => item.mime === b[index]?.mime && item.data === b[index]?.data);
}
