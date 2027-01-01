import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { ids } from "../shared/dom-ids.js";
import { READING_CHEVRON_DOWN_ICON } from "../ui/reading-icons.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import { speechButton } from "../ui/speech-button.js";

export function buildChatHistoryHtml(showClearAll: boolean): string {
  const navVariantClass = showClearAll
    ? "biliscript-subpage-nav-bar--trailing-auto"
    : "biliscript-subpage-nav-bar--s0";
  return `
    <section id="${ids.readingChatHistoryPopover}" class="chat-history-popover" role="dialog" aria-modal="true" aria-label="全部对话" tabindex="-1" hidden>
      <div class="chat-history-popover-head biliscript-subpage-nav-bar ${navVariantClass}">
        <button id="${ids.readingChatHistoryBackBtn}" type="button" class="biliscript-subpage-nav-btn biliscript-subpage-nav-leading" title="返回对话" aria-label="返回对话">
          ${renderUiIcon("arrowLeft")}
        </button>
        <span class="chat-history-popover-title biliscript-subpage-nav-title">全部对话</span>
        ${showClearAll ? `<button id="${ids.readingChatHistoryClearBtn}" type="button" class="chat-history-clear-btn">清空全部</button>` : ""}
      </div>
      <button type="button" class="chat-history-action" data-chat-new-general>${renderUiIcon("newChat", { size: 18 })}<span>新聊天</span></button>
      <div id="${ids.readingMeta}" class="biliscript-reading-meta" hidden></div>
      <div class="chat-history-filters" hidden>
        <div class="biliscript-reading-search">
          ${renderUiIcon("search", { size: 16 })}
          <input class="biliscript-reading-search-input" type="text" role="searchbox" placeholder="搜索标题或正文" aria-label="搜索历史对话" aria-controls="${ids.readingChatHistoryList}" autocomplete="off" spellcheck="false" enterkeyhint="search" />
          <button class="biliscript-reading-search-clear" type="button" aria-label="清空对话搜索" hidden>${renderUiIcon("close", { size: 14 })}</button>
        </div>
        <div class="chat-history-scope" role="group" aria-label="对话范围" hidden>
          <button type="button" data-scope="all" aria-pressed="true">全部</button>
          <button type="button" data-scope="video" aria-pressed="false">当前视频</button>
        </div>
      </div>
      <div id="${ids.readingChatHistoryList}" class="chat-history-list biliscript-subpage-scroll-host"></div>
      <button id="${ids.readingSettingsBtn}" type="button" class="chat-history-action chat-history-settings" aria-label="设置">
        ${renderUiIcon("settings", { size: 18 })}<span>设置</span>
      </button>
    </section>
  `;
}

export function buildNoteDrawerHtml(actions: "clear" | "save"): string {
  return `
    <section id="${ids.readingChatNoteDraftDrawer}" class="chat-note-draft-drawer" role="region" aria-label="笔记草稿" hidden>
      <div class="chat-note-draft-head biliscript-subpage-nav-bar">
        <button id="${ids.readingChatNoteDraftBackBtn}" type="button" class="biliscript-subpage-nav-btn biliscript-subpage-nav-leading" title="返回对话" aria-label="返回对话">
          ${renderUiIcon("arrowLeft")}
        </button>
        <span class="chat-note-draft-title biliscript-subpage-nav-title">笔记草稿</span>
        ${speechButton("note", "biliscript-subpage-nav-btn")}
      </div>
      <div class="chat-note-draft-toolbar">
        <span id="${ids.readingChatNoteDraftCount}" class="chat-note-draft-count"></span>
        <div class="chat-note-draft-mode-group" role="tablist" aria-label="草稿视图" data-mode="preview" data-segment-count="2" data-active-index="0">
          <button id="${ids.readingChatNoteDraftModePreviewBtn}" type="button" class="chat-note-draft-mode-btn is-active" role="tab" aria-selected="true" tabindex="0">预览</button>
          <button id="${ids.readingChatNoteDraftModeEditBtn}" type="button" class="chat-note-draft-mode-btn" role="tab" aria-selected="false" tabindex="-1">编辑</button>
        </div>
      </div>
      <div class="chat-note-draft-body">
        <div id="${ids.readingChatNoteDraftPreview}" class="chat-note-draft-preview markdown-body"></div>
        <textarea id="${ids.readingChatNoteDraftEditor}" class="chat-note-draft-editor" placeholder="输入或微调当前视频笔记草稿…" autocomplete="off" hidden></textarea>
      </div>
      <div class="chat-note-draft-footer">
        ${actions === "clear" ? `<button id="${ids.readingChatNoteDraftClearBtn}" type="button" class="chat-note-draft-btn chat-note-draft-btn-danger" disabled>清空</button>` : `<button type="button" class="chat-note-draft-btn" data-reader-action="note-quote">金句图</button>
        <button type="button" class="chat-note-draft-btn" data-reader-action="note-save">保存</button>`}
        <div class="chat-note-draft-footer-right">
          <button id="${ids.readingChatNoteDraftCopyBtn}" type="button" class="chat-note-draft-btn" disabled>复制</button>
          <button id="${ids.readingChatNoteDraftExportBtn}" type="button" class="chat-note-draft-btn chat-note-draft-btn-primary" disabled>导出 .md</button>
        </div>
      </div>
    </section>
  `;
}

export function buildChatMessagesHtml(): string {
  return `
    <main class="chat-messages" id="${ids.readingChatMessages}">
      <div class="chat-suggestions" id="${ids.readingChatSuggestions}"></div>
    </main>
  `;
}

export function buildChatEditorHtml(placeholder: string): string {
  return `
    <div class="chat-input-editor">
      <div class="chat-input-backdrop" aria-hidden="true"></div>
      <textarea
        id="${ids.readingChatInput}"
        rows="1"
        placeholder="${escapeHtml(placeholder)}"
        autocomplete="off"
      ></textarea>
    </div>
  `;
}

export function buildChatSendHtml(): string {
  return `
    <button id="${ids.readingChatSendBtn}" type="button" class="chat-send-btn" aria-label="发送" disabled>
      ${renderUiIcon("arrowUp", { className: "chat-send-icon" })}
      ${renderUiIcon("stop", { className: "chat-stop-icon", fill: "currentColor" })}
    </button>
  `;
}
