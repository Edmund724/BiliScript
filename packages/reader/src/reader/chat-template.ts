import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { ids } from "./state.js";
import { READING_CHEVRON_DOWN_ICON } from "../ui/reading-icons.js";
import { renderUiIcon } from "../ui/icon-registry.js";

export function chatElement<T extends HTMLElement = HTMLElement>(root: HTMLElement, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`缺少对话面板元素 ${selector}`);
  return element;
}

export function buildChatHistoryHtml(showClearAll: boolean): string {
  const navVariantClass = showClearAll
    ? "biliscript-subpage-nav-bar--trailing-auto"
    : "biliscript-subpage-nav-bar--s0";
  return `
    <section id="${ids.readingChatHistoryPopover}" class="chat-history-popover" hidden>
      <div class="chat-history-popover-head biliscript-subpage-nav-bar ${navVariantClass}">
        <button id="${ids.readingChatHistoryBackBtn}" type="button" class="biliscript-subpage-nav-btn biliscript-subpage-nav-leading" title="返回对话" aria-label="返回对话">
          ${renderUiIcon("arrowLeft")}
        </button>
        <span class="chat-history-popover-title biliscript-subpage-nav-title">历史记录</span>
        ${showClearAll ? `<button id="${ids.readingChatHistoryClearBtn}" type="button" class="chat-history-clear-btn">清空全部</button>` : ""}
      </div>
      <div id="${ids.readingChatHistoryList}" class="chat-history-list biliscript-subpage-scroll-host"></div>
    </section>
  `;
}

export function buildNoteDrawerHtml(actions: "clear" | "save"): string {
  return `
    <section id="${ids.readingChatNoteDraftDrawer}" class="chat-note-draft-drawer" role="region" aria-label="笔记草稿" hidden>
      <div class="chat-note-draft-head biliscript-subpage-nav-bar biliscript-subpage-nav-bar--s0">
        <button id="${ids.readingChatNoteDraftBackBtn}" type="button" class="biliscript-subpage-nav-btn biliscript-subpage-nav-leading" title="返回对话" aria-label="返回对话">
          ${renderUiIcon("arrowLeft")}
        </button>
        <span class="chat-note-draft-title biliscript-subpage-nav-title">笔记草稿</span>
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

export function buildChatSendHtml(liveEnabled: boolean, showLiveIcon: boolean): string {
  return `
    <button id="${ids.readingChatSendBtn}" type="button" class="${liveEnabled ? "chat-send-btn is-live" : "chat-send-btn"}" aria-label="${liveEnabled ? "开启实时伴看" : "发送"}"${liveEnabled ? ' title="开启实时伴看"' : " disabled"}>
      ${renderUiIcon("arrowUp", { className: "chat-send-icon" })}
      ${renderUiIcon("stop", { className: "chat-stop-icon", fill: "currentColor" })}
      ${showLiveIcon ? renderUiIcon("mic", { className: "chat-live-icon" }) : ""}
      <svg class="chat-spinner-icon" viewBox="0 0 24 24" focusable="false" aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2.5" stroke-dasharray="40 16" stroke-linecap="round"></circle>
      </svg>
    </button>
  `;
}
