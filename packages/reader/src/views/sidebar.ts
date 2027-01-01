import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { renderUiIcon } from "../ui/icon-registry.js";

export interface SidebarTemplateIds {
  root: string;
  collapse: string;
  search: string;
  searchPanel?: string;
  searchInput?: string;
  searchClear?: string;
  newChat: string;
  chat: string;
  library: string;
  tasks: string;
  taskCount?: string;
  recentSection: string;
  recentTitle: string;
  recentList: string;
  clearAll?: string;
  openWorkbench: string;
  settings: string;
}

export interface SidebarTemplateOptions {
  variant: "workbench" | "drawer";
  ids: SidebarTemplateIds;
  rootAttributes?: string;
  activeNav?: "chat" | "library" | "tasks";
  collapseLabel?: string;
  collapseControls?: string;
  collapseExpanded?: string;
  searchLabel?: string;
  searchControls?: string;
  searchExpanded?: string;
  newChatAttributes?: string;
  newChatDisabled?: boolean;
  recentTitle?: string;
  recentSectionHidden?: boolean;
  showClearAll?: boolean;
  openWorkbenchHidden?: boolean;
  settingsDisabled?: boolean;
}

export interface SidebarRecentItem {
  kind: "segment" | "conversation";
  id: string;
  title: string;
  titleMain?: string;
  titleSuffix?: string;
  kindLabel?: string;
  meta?: string;
  excerpt?: string | null;
  siteHtml?: string;
  active?: boolean;
  liveMatch?: boolean;
  switching?: boolean;
  disabled?: boolean;
  removable?: boolean;
  removeLabel: string;
  removeTitle?: string;
  removeDisabled?: boolean;
}

let brandSequence = 0;

function renderBrandMark(): string {
  const prefix = `biliscript-sidebar-brand-${++brandSequence}-`;
  return `<svg class="biliscript-sidebar-logo brand-logo" xmlns="http://www.w3.org/2000/svg" width="26" height="22" viewBox="38 51 180 152" aria-hidden="true" focusable="false"><defs><linearGradient id="${prefix}left" x2="0" y2="1"><stop offset="0" stop-color="#80C3FF"/><stop offset="1" stop-color="#53A5FC"/></linearGradient><linearGradient id="${prefix}right" x2="0" y2="1"><stop offset="0" stop-color="#49A3FF"/><stop offset="1" stop-color="#247FF1"/></linearGradient><clipPath id="${prefix}fold"><rect x="128" width="128" height="256"/></clipPath><path id="${prefix}book" fill-rule="evenodd" d="M36.9898 71.8771C36.9898 62.4622 41.6973 56.9702 51.1121 55.4011C78.5721 50.6937 106.032 57.7548 128 73.4462C149.968 57.7548 177.4279 50.6937 204.8879 55.4011C214.3027 56.9702 219.0102 62.4622 219.0102 71.8771V168.3792C219.0102 180.9324 212.7336 187.2089 200.1805 186.4243C175.0742 184.8552 156.2445 188.7781 138.1994 198.9775C130.9814 203.0572 125.0186 203.0572 117.8006 198.9775C99.7555 188.7781 80.9258 184.8552 55.8195 186.4243C43.2664 187.2089 36.9898 180.9324 36.9898 168.3792ZM98.406 104.7349C98.406 91.7424 107.0677 85.968 118.6165 91.7424C138.1053 101.4868 148.9323 107.6221 166.2556 119.171C176.3609 125.9026 176.3609 135.5371 166.2556 142.2687C148.9323 153.8176 138.1053 159.9529 118.6165 169.6973C107.0677 175.4717 98.406 169.6973 98.406 156.7048Z"/></defs><g transform="translate(128 128) scale(0.9375) translate(-128 -128)"><use href="#${prefix}book" fill="url(#${prefix}left)"/><use href="#${prefix}book" fill="url(#${prefix}right)" clip-path="url(#${prefix}fold)"/></g></svg>`;
}

function navButton(
  id: string,
  icon: "messageSquare" | "bookMarked" | "batchSummary",
  label: string,
  active: boolean,
  trailing = ""
): string {
  return `<button id="${id}" type="button"${active ? ' aria-current="page"' : ""} title="${label}">${renderUiIcon(icon, { size: 18 })}<span class="label">${label}</span>${trailing}</button>`;
}

export function buildSidebarTemplateHtml(options: SidebarTemplateOptions): string {
  const { variant, ids } = options;
  const rootTag = variant === "drawer" ? "section" : "aside";
  const rootClass = variant === "drawer"
    ? "biliscript-sidebar biliscript-sidebar-drawer chat-history-popover"
    : "biliscript-sidebar";
  const collapseLabel = options.collapseLabel ?? (variant === "drawer" ? "收起侧栏" : "收起侧栏");
  const searchLabel = options.searchLabel ?? "搜索资料";
  const collapseExpanded = options.collapseExpanded !== undefined ? ` aria-expanded="${options.collapseExpanded}"` : "";
  const collapseControls = options.collapseControls ? ` aria-controls="${options.collapseControls}"` : "";
  const searchExpanded = options.searchExpanded !== undefined ? ` aria-expanded="${options.searchExpanded}"` : "";
  const searchControls = options.searchControls ? ` aria-controls="${options.searchControls}"` : "";
  const collapseIcon = options.collapseExpanded === "false" ? "panelLeftOpen" : "panelLeftClose";
  const searchPanel = ids.searchPanel
    ? `<div id="${ids.searchPanel}" class="biliscript-sidebar-search" hidden>
        <div class="biliscript-sidebar-search-row chat-history-filters">
          <div class="biliscript-reading-search">
            ${renderUiIcon("search", { size: 16 })}
            <input id="${ids.searchInput ?? `${ids.searchPanel}-input`}" class="biliscript-reading-search-input" type="text" role="searchbox" placeholder="搜索标题或正文" aria-label="搜索历史对话" aria-controls="${ids.recentList}" autocomplete="off" spellcheck="false" enterkeyhint="search" />
            <button id="${ids.searchClear ?? `${ids.searchPanel}-clear`}" class="biliscript-reading-search-clear" type="button" aria-label="清空对话搜索" hidden>${renderUiIcon("close", { size: 14 })}</button>
          </div>
        </div>
      </div>`
    : "";
  const clearAll = options.showClearAll && ids.clearAll
    ? `<button id="${ids.clearAll}" type="button" class="biliscript-sidebar-clear-btn chat-history-clear-btn" hidden>清空全部</button>`
    : "";
  const taskCount = ids.taskCount
    ? `<span id="${ids.taskCount}" class="biliscript-sidebar-count"></span>`
    : "";
  const recentTitle = options.recentTitle ?? "最近";
  const recentTitleClass = variant === "drawer"
    ? "biliscript-sidebar-section-title chat-history-popover-title"
    : "biliscript-sidebar-section-title";
  const recentListClass = variant === "drawer"
    ? "biliscript-sidebar-recent-list chat-history-list biliscript-subpage-scroll-host"
    : "biliscript-sidebar-recent-list";
  const newChatDisabled = options.newChatDisabled ? " disabled" : "";
  const newChatAttributes = options.newChatAttributes ? ` ${options.newChatAttributes}` : "";
  return `<${rootTag} id="${ids.root}" class="${rootClass}"${options.rootAttributes ? ` ${options.rootAttributes}` : ""}>
    <header class="biliscript-sidebar-header sidebar-header">
      <div class="biliscript-sidebar-brand brand">
        ${renderBrandMark()}
        <span class="biliscript-sidebar-brand-name brand-name">BiliScript</span>
      </div>
      <div class="biliscript-sidebar-actions sidebar-actions">
        <button id="${ids.search}" type="button" class="biliscript-sidebar-action" aria-label="${escapeHtml(searchLabel)}" title="${escapeHtml(searchLabel)}"${searchControls}${searchExpanded}>${renderUiIcon("search", { size: 18 })}</button>
        <button id="${ids.collapse}" type="button" class="biliscript-sidebar-action" aria-label="${escapeHtml(collapseLabel)}" title="${escapeHtml(collapseLabel)}"${collapseControls}${collapseExpanded}>${renderUiIcon(collapseIcon, { size: 18 })}</button>
      </div>
    </header>
    <button id="${ids.newChat}" type="button" class="biliscript-sidebar-new general-sidebar-new" aria-label="新聊天" title="新聊天"${newChatAttributes}${newChatDisabled}>${renderUiIcon("newChat", { size: 18 })}<span class="label">新聊天</span></button>
    ${searchPanel}
    <nav class="biliscript-sidebar-nav" aria-label="工作台">
      ${navButton(ids.chat, "messageSquare", "主对话", options.activeNav === "chat")}
      ${navButton(ids.library, "bookMarked", "我的资料", options.activeNav === "library")}
      ${navButton(ids.tasks, "batchSummary", "任务", options.activeNav === "tasks", taskCount)}
    </nav>
    <div class="biliscript-sidebar-shortcuts shortcuts">
      <section id="${ids.recentSection}" class="biliscript-sidebar-section"${options.recentSectionHidden ? " hidden" : ""}>
        <header class="biliscript-sidebar-section-header">
          <h2 id="${ids.recentTitle}" class="${recentTitleClass}">${escapeHtml(recentTitle)}</h2>
          ${clearAll}
        </header>
        <div id="${ids.recentList}" class="${recentListClass}"></div>
      </section>
    </div>
    <div class="biliscript-sidebar-footer sidebar-footer">
      <button id="${ids.openWorkbench}" type="button" class="biliscript-sidebar-footer-button" aria-label="在标签页打开" title="在标签页打开"${options.openWorkbenchHidden ? " hidden" : ""}>${renderUiIcon("externalLink", { size: 18 })}<span class="label">在标签页打开</span></button>
      <button id="${ids.settings}" type="button" class="biliscript-sidebar-footer-button" aria-label="设置" title="设置"${options.settingsDisabled ? " disabled" : ""}>${renderUiIcon("settings", { size: 18 })}<span class="label">设置</span></button>
    </div>
  </${rootTag}>`;
}

export function buildSidebarRecentItemHtml(item: SidebarRecentItem): string {
  const id = escapeHtml(item.id);
  const identity = item.kind === "segment" ? `data-segment-id="${id}"` : `data-id="${id}"`;
  const conversationAttr = item.kind === "conversation" ? ` data-conversation-id="${id}"` : "";
  const stateClass = [
    "biliscript-sidebar-recent-item",
    "chat-history-item",
    item.active ? "is-active" : "",
    item.liveMatch ? "is-live-match" : "",
    item.switching ? "is-switching" : ""
  ].filter(Boolean).join(" ");
  const removeLabel = escapeHtml(item.removeLabel);
  const removeTitle = escapeHtml(item.removeTitle ?? item.removeLabel);
  const title = escapeHtml(item.title);
  const titleMain = escapeHtml(item.titleMain ?? item.title);
  const titleHtml = `<span class="biliscript-sidebar-recent-title chat-history-title" title="${title}">${item.kindLabel ? `<span class="biliscript-sidebar-recent-kind chat-history-kind">${escapeHtml(item.kindLabel)}</span>` : ""}<span class="biliscript-sidebar-recent-title-main chat-history-title-main">${titleMain}</span>${item.titleSuffix ? `<span class="biliscript-sidebar-recent-title-suffix chat-history-title-suffix">${escapeHtml(item.titleSuffix)}</span>` : ""}</span>`;
  const excerpt = item.excerpt
    ? `<span class="biliscript-sidebar-recent-excerpt chat-history-excerpt">${escapeHtml(item.excerpt)}</span>`
    : "";
  const metaRow = item.meta || item.siteHtml
    ? `<div class="biliscript-sidebar-recent-meta-row chat-history-meta-row"><span class="biliscript-sidebar-recent-meta chat-history-meta" title="${escapeHtml(item.meta ?? "")}">${escapeHtml(item.meta ?? "")}</span>${item.siteHtml ?? ""}</div>`
    : "";
  const remove = item.removable === false
    ? ""
    : `<button type="button" class="biliscript-sidebar-recent-remove remove-segment chat-history-remove" ${identity} aria-label="${removeLabel}" title="${removeTitle}"${item.removeDisabled ? ' aria-disabled="true"' : ""}>${renderUiIcon("trash", { size: 18 })}</button>`;
  return `<div class="${stateClass}" ${identity}${item.switching ? ' aria-busy="true"' : ""}><button type="button" class="biliscript-sidebar-recent-open chat-history-open" ${identity}${conversationAttr}${item.active ? ' aria-current="true"' : ""}${item.disabled ? ' aria-disabled="true"' : ""}>${titleHtml}${excerpt}</button>${metaRow}${remove}</div>`;
}

export function renderSidebarRecentItemsHtml(items: readonly SidebarRecentItem[]): string {
  return items.map(buildSidebarRecentItemHtml).join("");
}
