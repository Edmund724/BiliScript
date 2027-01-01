import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { renderBrandMark, renderUiIcon } from "../ui/icon-registry.js";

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
  const collapseLabel = options.collapseLabel ?? "收起侧栏";
  const collapseExpanded = options.collapseExpanded !== undefined ? ` aria-expanded="${options.collapseExpanded}"` : "";
  const collapseControls = options.collapseControls ? ` aria-controls="${options.collapseControls}"` : "";
  const searchControls = ids.searchPanel ? ` data-history-search aria-controls="${ids.searchPanel}" aria-expanded="false"` : "";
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
  return `<${rootTag} id="${ids.root}" class="${rootClass}"${options.rootAttributes ? ` ${options.rootAttributes}` : ""}>
    <header class="biliscript-sidebar-header sidebar-header">
      <div class="biliscript-sidebar-brand brand">
        ${renderBrandMark("sidebar")}
        <span class="biliscript-sidebar-brand-name brand-name">BiliScript</span>
      </div>
      <div class="biliscript-sidebar-actions sidebar-actions">
        <button id="${ids.search}" type="button" class="biliscript-sidebar-action" aria-label="搜索对话" title="搜索对话"${searchControls}>${renderUiIcon("search", { size: 18 })}</button>
        <button id="${ids.collapse}" type="button" class="biliscript-sidebar-action" aria-label="${escapeHtml(collapseLabel)}" title="${escapeHtml(collapseLabel)}"${collapseControls}${collapseExpanded}>${renderUiIcon(collapseIcon, { size: 18 })}</button>
      </div>
    </header>
    <button id="${ids.newChat}" type="button" class="biliscript-sidebar-new general-sidebar-new" aria-label="新聊天" title="新聊天"${newChatDisabled}>${renderUiIcon("newChat", { size: 18 })}<span class="label">新聊天</span></button>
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
