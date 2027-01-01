import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { ids } from "../shared/dom-ids.js";
import { READING_CHEVRON_DOWN_ICON } from "../ui/reading-icons.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import { speechButton } from "../ui/speech-button.js";
import { buildSidebarTemplateHtml } from "./sidebar.js";

export function buildChatHistoryHtml(showClearAll: boolean): string {
  return buildSidebarTemplateHtml({
    variant: "drawer",
    ids: {
      root: ids.readingChatHistoryPopover,
      collapse: ids.readingChatHistoryBackBtn,
      search: ids.readingChatHistorySearchBtn,
      searchPanel: ids.readingChatHistorySearchPanel,
      searchInput: ids.readingChatHistorySearchInput,
      searchClear: ids.readingChatHistorySearchClearBtn,
      newChat: ids.readingChatHistoryNewBtn,
      chat: ids.readingChatHistoryMainBtn,
      library: ids.readingChatHistoryLibraryBtn,
      tasks: ids.readingChatHistoryTasksBtn,
      recentSection: ids.readingChatHistoryRecentSection,
      recentTitle: ids.readingChatHistoryRecentTitle,
      recentList: ids.readingChatHistoryList,
      clearAll: ids.readingChatHistoryClearBtn,
      openWorkbench: ids.readingChatHistoryOpenWorkbenchBtn,
      settings: ids.readingSettingsBtn
    },
    rootAttributes: `role="dialog" aria-modal="true" aria-label="全部对话" tabindex="-1" hidden`,
    collapseLabel: "收起侧栏",
    collapseControls: ids.readingChatHistoryPopover,
    searchLabel: "搜索对话",
    searchControls: ids.readingChatHistorySearchPanel,
    searchExpanded: "false",
    newChatAttributes: "data-chat-new-general",
    recentTitle: "最近",
    showClearAll
  });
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
