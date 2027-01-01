import { createComposerDraft, type ComposerDraft, type ComposerDraftEditor } from "../chat/composer-draft.js";
import { createGeneralPages } from "./pages.js";
import type { GeneralChatView, GeneralPanelLink } from "./panel-link.js";
import type { GeneralPageOptions } from "./pages.js";

interface GeneralEditor extends ComposerDraftEditor, Pick<GeneralChatView, "followLatest" | "selectSegment" | "deleteSegment" | "deleteVideo"> {
  newSegment(): void;
  cancelDictation(): void;
  openCollection: GeneralChatView["openCollection"];
  pickCollection: NonNullable<GeneralPageOptions["pickCollection"]>;
  openSettings(): void;
  notice(text: string): void;
}

let editor: GeneralEditor;
let pages: ReturnType<typeof createGeneralPages>;
let draft: ReturnType<typeof createComposerDraft>;

export function initGeneralComposer(link: GeneralPanelLink, ui: GeneralEditor, sharedDraft = createComposerDraft(ui)) {
  editor = ui;
  draft = sharedDraft;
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

export function getGeneralDraft(): ComposerDraft {
  return draft.capture();
}

export function restoreGeneralDraft(next: ComposerDraft): void {
  draft.restore(next);
}

export function generalDraftChanged(): void {
  draft?.changed();
}

export function watchGeneralDraft(publish: () => void): () => void {
  return draft.watch(publish);
}
