import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import type { DisposableContext } from "@biliscript/core/shared/typed-event-bus";
import { CHAT_MARKDOWN_OPTIONS } from "../chat/render/token-stream.js";
import type { ReaderSnapshot } from "../host/contracts.js";
import type { ReaderClient } from "../host/session.js";
import { buildNoteDrawerHtml, chatElement } from "../reader/chat-template.js";
import { closeQuoteShareModal, isQuoteShareModalOpen, openReaderQuote } from "../reader/quote-share-modal.js";
import { ids } from "../shared/dom-ids.js";
import { createFocusScope, isolateHostSiblings, type FocusScope } from "../ui/focus-scope.js";
import { hydrateMarkdownContent, renderMarkdownStripped } from "../ui/markdown.js";
import { attachSegmentedControl } from "../ui/segmented-control.js";
import { linkifyAssistantTimestamps } from "../ui/timestamp-nav.js";
import { exportReaderNote } from "./export-actions.js";
import { countVideoNoteDraftChars, MAX_VIDEO_NOTE_DRAFT_CHARS, mergeAppendedDraftMarkdown, normMd } from "./note-draft-store.js";
import { readerTimestamps } from "../chat/timestamps.js";

export function mountNoteDrawer(
  root: HTMLElement,
  client: ReaderClient,
  clipKey: string,
  snapshot: ReaderSnapshot,
  session: DisposableContext,
  supportsExport: boolean
) {
  const { signal } = session;
  root.classList.add("biliscript-reading-chat", "reader-notes");
  root.innerHTML = buildNoteDrawerHtml("save");
  const drawer = chatElement(root, ".chat-note-draft-drawer");
  const editor = chatElement<HTMLTextAreaElement>(root, ".chat-note-draft-editor");
  const preview = chatElement(root, ".chat-note-draft-preview");
  const count = chatElement(root, ".chat-note-draft-count");
  const back = chatElement<HTMLButtonElement>(root, `#${ids.readingChatNoteDraftBackBtn}`);
  const save = chatElement<HTMLButtonElement>(root, "[data-reader-action='note-save']");
  const quote = chatElement<HTMLButtonElement>(root, "[data-reader-action='note-quote']");
  const copy = chatElement<HTMLButtonElement>(root, `#${ids.readingChatNoteDraftCopyBtn}`);
  const download = chatElement<HTMLButtonElement>(root, `#${ids.readingChatNoteDraftExportBtn}`);
  const tablist = chatElement(root, ".chat-note-draft-mode-group");
  const tabs = Array.from(tablist.querySelectorAll<HTMLButtonElement>("[role=tab]"));
  const status = root.ownerDocument.createElement("div");
  status.setAttribute("role", "status");
  status.className = "reader-conversation-status";
  chatElement(drawer, ".chat-note-draft-footer").before(status);
  back.setAttribute("aria-label", "关闭笔记");
  back.title = "关闭笔记";
  editor.dataset.readerAction = "note-input";
  editor.setAttribute("aria-label", "笔记草稿");
  editor.maxLength = MAX_VIDEO_NOTE_DRAFT_CHARS;
  editor.value = snapshot.noteDraft;
  download.dataset.readerAction = "note-export";
  quote.hidden = download.hidden = !supportsExport;
  let saved = editor.value;
  let pending: Promise<void> | undefined;
  let timer = 0;
  let selected = 1;
  let scope: FocusScope | undefined;
  let restoreSiblings: (() => void) | undefined;

  function notice(message: string): void {
    if (!session.disposed) status.textContent = message;
  }

  function sync(): void {
    const size = countVideoNoteDraftChars(editor.value);
    count.textContent = `${size} 字`;
    quote.disabled = !size;
    copy.disabled = !size;
    download.disabled = !size;
    save.disabled = saved === editor.value || Boolean(pending);
  }

  async function persist(): Promise<void> {
    session.clearTimeout(timer);
    if (pending) return pending;
    if (saved === editor.value) return;
    const drain = async () => {
      while (saved !== editor.value) {
        const value = editor.value;
        await client.host.saveNoteDraft(clipKey, normMd(value).markdown);
        saved = value;
      }
      notice("笔记已保存");
    };
    save.setAttribute("aria-busy", "true");
    pending = drain().catch((error: unknown) => {
      notice(`笔记保存失败，请重试。${readErrorMessage(error, "")}`);
    }).finally(() => {
      pending = undefined;
      if (session.disposed) return;
      save.removeAttribute("aria-busy");
      sync();
    });
    sync();
    return pending;
  }

  function select(index: number, moveFocus: boolean): void {
    selected = index;
    tablist.dataset.mode = index ? "edit" : "preview";
    tabs.forEach((tab, i) => {
      tab.classList.toggle("is-active", i === index);
      tab.setAttribute("aria-selected", String(i === index));
      tab.tabIndex = index === i ? 0 : -1;
    });
    editor.hidden = index === 0;
    preview.hidden = index !== 0;
    if (!preview.hidden) {
      preview.innerHTML = renderMarkdownStripped(normMd(editor.value).markdown, CHAT_MARKDOWN_OPTIONS);
      if (!preview.textContent) preview.textContent = "暂无笔记草稿";
      hydrateMarkdownContent(preview);
      linkifyAssistantTimestamps(
        preview,
        readerTimestamps(client, clipKey, snapshot, session, notice, { tooltipContainer: preview })
      );
    }
    mode.sync();
    if (moveFocus) tabs[index]?.focus();
  }

  const mode = attachSegmentedControl({
    tablist,
    getTabs: () => tabs,
    getActiveIndex: () => selected,
    onSelect: (index, event) => select(index, event.moveFocus)
  });
  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => select(index, false), { signal });
  });

  function close(restoreFocus = true): void {
    if (saved !== editor.value) void persist();
    restoreSiblings?.();
    restoreSiblings = undefined;
    scope?.dispose(restoreFocus);
    scope = undefined;
    drawer.hidden = true;
    root.hidden = true;
  }

  function open(): void {
    if (session.disposed || scope) return;
    root.hidden = false;
    drawer.hidden = false;
    restoreSiblings = isolateHostSiblings(root);
    select(selected, false);
    sync();
    scope = createFocusScope(drawer, {
      initialFocus: back,
      isActive: () => !isQuoteShareModalOpen(),
      onEscape: () => close()
    });
  }

  editor.addEventListener("input", () => {
    notice("");
    sync();
    session.clearTimeout(timer);
    timer = session.setTimeout(() => void persist(), 400);
  }, { signal });
  back.addEventListener("click", () => close(), { signal });
  save.addEventListener("click", () => void persist(), { signal });
  quote.addEventListener("click", () => {
    const selection = editor.hidden ? "" : editor.value.slice(editor.selectionStart, editor.selectionEnd).trim();
    openReaderQuote(selection || editor.value, client, clipKey, quote);
  }, { signal });
  for (const button of [copy, download]) {
    button.addEventListener("click", async () => {
      if (button.ariaBusy === "true") return;
      button.setAttribute("aria-busy", "true");
      try {
        const mode = button === copy ? "clipboard" : "download";
        const result = await exportReaderNote(client.host, clipKey, snapshot, editor.value, mode, signal);
        notice(result.ok ? (button === copy ? "笔记已复制" : "笔记已导出") : result.error);
      } catch (error) {
        notice(`笔记导出失败，请重试。${readErrorMessage(error, "")}`);
      } finally {
        button.removeAttribute("aria-busy");
      }
    }, { signal });
  }
  session.track(() => {
    closeQuoteShareModal({ restoreFocus: false });
    close(false);
    mode.destroy();
  });
  async function append(markdown: string) {
    const next = mergeAppendedDraftMarkdown(editor.value, markdown);
    if (next.truncated) return { ok: false, error: "笔记已超出字数上限，请精简草稿后再追加。" };
    editor.value = next.markdown;
    sync();
    await persist();
    return saved === editor.value ? { ok: true } : { ok: false, error: "笔记保存失败，请打开笔记重试。" };
  }
  return { open, append };
}
