import type { AtMentionItem } from "../chat/at-mentions.js";
import type { ImagePart } from "@biliscript/core/ai/types";
import { TEXT_ATTACHMENT_MAX_COUNT, type TextAttachmentPart } from "@biliscript/core/shared/text-attachments";
import type { ChatMessageQuote } from "@biliscript/reader/chat/message-quote";
import type { ChatInputImages } from "@biliscript/reader/chat/chat-input-images";
import type { ChatInputTextAttachments } from "@biliscript/reader/chat/chat-input-attachments";
import { createGeneralPages } from "./pages.js";
import type { GeneralChatView, GeneralPanelLink } from "./panel-link.js";
import type { GeneralPageOptions } from "./pages.js";

interface GeneralDraft {
  text: string;
  images: ImagePart[];
  attachments: TextAttachmentPart[];
  mentions: AtMentionItem[];
  quote?: ChatMessageQuote;
}

interface GeneralEditor extends Pick<GeneralChatView, "followLatest" | "selectSegment" | "deleteSegment"> {
  newSegment(): void;
  cancelDictation(): void;
  openCollection: GeneralChatView["openCollection"];
  pickCollection: NonNullable<GeneralPageOptions["pickCollection"]>;
  input: HTMLTextAreaElement;
  images: ChatInputImages;
  files: ChatInputTextAttachments;
  getMentions(): AtMentionItem[];
  setMentions(mentions: AtMentionItem[]): void;
  getQuote(): ChatMessageQuote | null;
  setQuote(quote: ChatMessageQuote | undefined): void;
  openSettings(): void;
  resize(): void;
  notice(text: string): void;
}

let editor: GeneralEditor;
let pages: ReturnType<typeof createGeneralPages>;
let notify: (() => void) | undefined;
let restoring = false;

export function initGeneralComposer(link: GeneralPanelLink, ui: GeneralEditor) {
  editor = ui;
  const root = document.createElement("div");
  ui.input.closest(".chat-input-card")?.prepend(root);
  pages = createGeneralPages({
    root, input: ui.input, notice: ui.notice,
    pickCollection: ui.pickCollection,
    onChange: link.pagesChanged,
    addImage: file => ui.images.addFiles([file])
  });
  window.addEventListener("pagehide", () => pages.dispose(), { once: true });
  return { openPagePicker: pages.openPicker };
}

export function connectGeneralComposer(link: GeneralPanelLink): void {
  link.connect({
    newSegment() {
      editor.newSegment();
      editor.input.focus();
    },
    followLatest: editor.followLatest,
    selectSegment: editor.selectSegment,
    deleteSegment: editor.deleteSegment,
    cancelDictation: editor.cancelDictation,
    openCollection: editor.openCollection,
    setPages: next => pages.setPages(next),
    onActiveTabChanged: tabId => void pages.followTab(tabId, false),
    attachMaterial(file) {
      if (editor.files.count() >= TEXT_ATTACHMENT_MAX_COUNT) return false;
      editor.files.addFiles([file]);
      editor.input.focus();
      return true;
    },
    quote(text) {
      editor.files.addFiles([new File([text], "网页选区.txt", { type: "text/plain" })]);
      editor.input.focus();
    },
    openSettings: editor.openSettings
  });
  const share = Number(new URLSearchParams(location.search).get("share"));
  const tabId = link.currentTab();
  if (!link.collection && (link.followActiveTab ?? !link.workbench)) {
    void pages.followTab(tabId, tabId === share).catch(() => editor.notice("当前页无法共享，请用 @ 重新选择网页。"));
  }
}

export function setGeneralBrowserLocked(locked: boolean): void {
  pages?.setBrowserLocked(locked);
}

export function getGeneralPageSelection(): string {
  return pages.selectionKey();
}

export function getGeneralPrimaryPageAnchor() {
  return pages?.getPrimaryPageAnchor();
}

export function prepareGeneralTurn(browser: boolean, links: readonly string[]) {
  return pages.prepare(browser, links);
}

export function captureGeneralScreenshot() {
  return pages.screenshot();
}

export function getGeneralDraft(): GeneralDraft {
  const quote = editor.getQuote();
  return {
    text: editor.input.value, images: editor.images.getImages(), attachments: editor.files.getAttachments(),
    mentions: editor.getMentions(),
    ...(quote ? { quote } : {})
  };
}

export function restoreGeneralDraft(draft: GeneralDraft): void {
  restoring = true;
  try {
    editor.input.value = draft.text;
    editor.images.clear();
    editor.files.clear();
    editor.images.restoreImages(draft.images);
    editor.files.restoreAttachments(draft.attachments);
    editor.setQuote(draft.quote);
    editor.setMentions(draft.mentions);
    editor.resize();
  } finally {
    restoring = false;
  }
}

export function generalDraftChanged(): void {
  if (!restoring) notify?.();
}

export function watchGeneralDraft(publish: () => void): () => void {
  notify = publish;
  editor.input.addEventListener("input", generalDraftChanged);
  return () => {
    notify = undefined;
    editor.input.removeEventListener("input", generalDraftChanged);
  };
}
