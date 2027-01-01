import { createComposerDraft, type ComposerDraft, type ComposerDraftEditor } from "../chat/composer-draft.js";
import { createGeneralPages } from "./pages.js";
import type { GeneralChatView, GeneralPanelLink, WorkspaceChatView } from "./panel-link.js";
import type { GeneralPageOptions } from "./pages.js";

interface ChatEditor extends ComposerDraftEditor, Omit<WorkspaceChatView, "attachMaterial"> {
  pickCollection: NonNullable<GeneralPageOptions["pickCollection"]>;
  notice(text: string): void;
}

type GeneralEditor = ChatEditor & Pick<GeneralChatView,
  "newSegment" | "followLatest" | "selectSegment" | "openCollection">;

let editor: GeneralEditor;
let pages: ReturnType<typeof createGeneralPages>;
let draft: ReturnType<typeof createComposerDraft>;

export function initChatPages(ui: ChatEditor, link?: GeneralPanelLink) {
  const root = document.createElement("div");
  ui.input.closest(".chat-input-card")?.prepend(root);
  pages = createGeneralPages({
    root, input: ui.input, notice: ui.notice,
    pickCollection: ui.pickCollection,
    manualOnly: !link,
    ...(link ? { onChange: link.pagesChanged } : {}),
    addImage: file => ui.images.addFiles([file])
  });
  const current = pages;
  window.addEventListener("pagehide", current.dispose, { once: true });
  return { openPagePicker: current.openPicker };
}

export function bindChatDraft(sharedDraft: ReturnType<typeof createComposerDraft>) {
  draft = sharedDraft;
}

export function initGeneralComposer(link: GeneralPanelLink, ui: GeneralEditor, sharedDraft = createComposerDraft(ui)) {
  editor = ui;
  bindChatDraft(sharedDraft);
  return initChatPages(ui, link);
}

export function clearSharedPages() {
  pages?.setPages([]);
}

export function connectGeneralComposer(link: GeneralPanelLink): void {
  link.connect({
    newSegment: editor.newSegment,
    followLatest: editor.followLatest,
    selectSegment: editor.selectSegment,
    deleteSegment: editor.deleteSegment,
    deleteVideo: editor.deleteVideo,
    cancelDictation: editor.cancelDictation,
    openCollection: editor.openCollection,
    setPages: next => pages.setPages(next),
    onActiveTabChanged: tabId => void pages.followTab(tabId, false),
    attachMaterial: draft.attachMaterial,
    quote: draft.quote,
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

export function getPageSelection(): string | undefined {
  return pages?.selectionKey();
}

export function getGeneralPrimaryPageAnchor() {
  return pages?.getPrimaryPageAnchor();
}

export function prepareSharedPages(browser: boolean, links: readonly string[]) {
  return pages?.prepare(browser, links);
}

export function captureGeneralScreenshot() {
  return pages.screenshot();
}

export function getChatDraft(): ComposerDraft {
  return draft.capture();
}

export function restoreChatDraft(next: ComposerDraft): void {
  draft.restore(next);
}

export function chatDraftChanged(): void {
  draft?.changed();
}

export function watchChatDraft(publish: () => void): () => void {
  return draft.watch(publish);
}
