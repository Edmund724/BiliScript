import { bindRecentActions, type RecentActions } from "./navigation.js";
import type { HistorySearchResult } from "../reader/chat/history-search.js";
import { resolveConversationSite, resolveConversationVideoUrl } from "../chat/history-video.js";
import { isLiveTextToolSummary, type ConversationSummaryItem } from "@biliscript/core/ai/conversation-types";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { buildConversationTitleDisplay, formatConversationTimestamp } from "@biliscript/core/ai/conversation";
import { renderUiIcon, type UiIconName } from "@biliscript/reader/ui/icon-registry";
import { renderSidebarRecentItemsHtml, type SidebarRecentItem } from "@biliscript/reader/views/sidebar";
import { element } from "./controls.js";

const WIDTH_STORAGE_KEY = "biliscript.workbench.sidebarWidth";
const COLLAPSED_STORAGE_KEY = "biliscript.workbench.sidebarCollapsed";
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 420;
const SIDEBAR_DEFAULT_WIDTH = 256;
const KEYBOARD_STEP = 16;
const WIDTH_PROPERTY = "--wb-sidebar-user-width";

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
  }
}

export function clampSidebarWidth(width: number): number {
  return Math.round(Math.max(SIDEBAR_MIN_WIDTH, Math.min(SIDEBAR_MAX_WIDTH, width)));
}

function renderToggleIcon(button: HTMLButtonElement, collapsed: boolean): void {
  const icon: UiIconName = collapsed ? "panelLeftOpen" : "panelLeftClose";
  button.replaceChildren();
  button.insertAdjacentHTML("afterbegin", renderUiIcon(icon, { size: 18 }));
}

const HISTORY_LINK_ARROW_ICON = renderUiIcon("arrowUpRight", {
  className: "chat-history-site-arrow",
  size: 11,
  strokeWidth: 2
});

function historySiteHtml(conversation: ConversationSummaryItem): string {
  const site = resolveConversationSite(conversation);
  const siteLabel = site === "youtube" ? "YouTube" : "B 站";
  const videoUrl = resolveConversationVideoUrl(conversation, site);
  return videoUrl
    ? `<a class="chat-history-site chat-history-site-link" data-site="${escapeHtml(site)}" href="${escapeHtml(videoUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`在新标签页打开原视频：${videoUrl}`)}" aria-label="${escapeHtml(`在新标签页打开 ${siteLabel} 原视频`)}">${escapeHtml(siteLabel)}${HISTORY_LINK_ARROW_ICON}</a>`
    : `<span class="chat-history-site" data-site="${escapeHtml(site)}">${escapeHtml(siteLabel)}</span>`;
}

type ActiveHistory = { segmentId: string | null } | { conversationId: string };

export function renderHistoryRows(
  { items, status, excerpts }: HistorySearchResult,
  current: ActiveHistory | null,
  video?: {
    pendingSwitchId: string | null;
    matchesVideo(conversation: ConversationSummaryItem): boolean;
  }
): string {
  const pending = Boolean(video?.pendingSwitchId);
  const rows: SidebarRecentItem[] = items.map(entry => {
    const segment = "segmentId" in entry;
    const conversation = segment ? null : entry;
    const live = isLiveTextToolSummary(conversation) ? conversation : null;
    const active = current
      ? segment
        ? "segmentId" in current && current.segmentId === entry.segmentId
        : !live && "conversationId" in current && current.conversationId === entry.id
      : false;
    const switching = Boolean(pending && conversation?.id === video?.pendingSwitchId);
    const timestamp = formatConversationTimestamp(entry.updatedAt || conversation?.createdAt || 0);
    const title = buildConversationTitleDisplay(entry.title, 30);
    return {
      kind: segment ? "segment" : "conversation",
      id: segment ? entry.segmentId : entry.id,
      title: entry.title,
      titleMain: title.main,
      ...(title.suffix ? { titleSuffix: title.suffix } : {}),
      ...(live ? { kindLabel: "伴看记录" } : {}),
      meta: switching ? "正在打开对话…" : live ? `${timestamp} · ${live.recordCount} 条记录` : timestamp,
      excerpt: segment ? entry.excerpt : excerpts?.get(entry.id) ?? null,
      ...(conversation?.isVideoContext ? { siteHtml: historySiteHtml(conversation) } : {}),
      active,
      liveMatch: Boolean(conversation && !live && !active && video?.matchesVideo(conversation)),
      switching,
      disabled: pending,
      removeLabel: `删除「${entry.title}」`,
      removeTitle: live ? "删除伴看记录" : segment ? "删除这段对话" : "删除历史对话",
      removeDisabled: pending
    };
  });
  const notice = status || (!items.length ? "没有匹配的历史对话" : "");
  return renderSidebarRecentItemsHtml(rows) +
    (notice ? `<div class="chat-history-search-status" role="status">${escapeHtml(notice)}</div>` : "");
}

export function renderRecent(result: HistorySearchResult, current: ActiveHistory | null, actions: RecentActions): void {
  const list = element("recent");
  const hidden = !result.items.length && !result.filtered;
  element("recent-section").hidden = hidden;
  list.innerHTML = hidden ? "" : renderHistoryRows(result, current);
  bindRecentActions(list, actions);
}

export function mountSidebar() {
  const body = document.body;
  const sidebar = element("sidebar");
  const resizer = element("sidebar-resizer");
  const collapse = element<HTMLButtonElement>("collapse");
  const drawer = element<HTMLDialogElement>("sidebar-drawer");
  const narrow = window.matchMedia?.("(width < 720px)");

  function renderedWidth(): number {
    const rect = sidebar.getBoundingClientRect().width;
    if (rect > 0) return Math.round(rect);
    const inline = Number.parseFloat(body.style.getPropertyValue(WIDTH_PROPERTY));
    if (Number.isFinite(inline) && inline > 0) return Math.round(inline);
    return SIDEBAR_DEFAULT_WIDTH;
  }

  function applyWidth(width: number, persist: boolean): number {
    const clamped = clampSidebarWidth(width);
    body.style.setProperty(WIDTH_PROPERTY, clamped + "px");
    resizer.setAttribute("aria-valuenow", String(clamped));
    if (persist) writeStored(WIDTH_STORAGE_KEY, String(clamped));
    return clamped;
  }

  function syncToggle(collapsed: boolean): void {
    const label = collapsed ? "展开侧栏" : "收起侧栏";
    collapse.setAttribute("aria-label", label);
    collapse.title = label;
    collapse.setAttribute("aria-expanded", String(!collapsed));
    renderToggleIcon(collapse, collapsed);
  }

  function setCollapsed(collapsed: boolean, persist: boolean): void {
    if (collapsed) body.dataset.sidebarCollapsed = "1";
    else delete body.dataset.sidebarCollapsed;
    syncToggle(collapsed);
    if (persist) writeStored(COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  }

  let session: { pointerId: number; startX: number; startWidth: number } | null = null;

  function endDrag(event: PointerEvent, persist: boolean): void {
    if (!session || event.pointerId !== session.pointerId) return;
    const width = persist ? renderedWidth() : session.startWidth;
    const current = applyWidth(width, persist);
    session = null;
    delete body.dataset.sidebarResizing;
    try {
      resizer.releasePointerCapture(event.pointerId);
    } catch {
    }
    resizer.setAttribute("aria-valuenow", String(current));
  }

  resizer.addEventListener("pointerdown", event => {
    if (event.button !== 0 || body.dataset.sidebarCollapsed === "1") return;
    if (narrow?.matches) return;
    session = { pointerId: event.pointerId, startX: event.clientX, startWidth: renderedWidth() };
    body.dataset.sidebarResizing = "1";
    try {
      resizer.setPointerCapture(event.pointerId);
    } catch {
    }
    event.preventDefault();
  });

  window.addEventListener("pointermove", event => {
    if (!session || event.pointerId !== session.pointerId) return;
    applyWidth(session.startWidth + event.clientX - session.startX, false);
    event.preventDefault();
  });

  window.addEventListener("pointerup", event => endDrag(event, true));
  window.addEventListener("pointercancel", event => endDrag(event, true));

  resizer.addEventListener("keydown", event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? KEYBOARD_STEP : -KEYBOARD_STEP;
    applyWidth(renderedWidth() + delta, true);
  });

  let instantFrame = 0;
  function scheduleClearInstant(): void {
    if (typeof window.requestAnimationFrame !== "function") {
      delete body.dataset.sidebarInstant;
      return;
    }
    if (instantFrame) window.cancelAnimationFrame(instantFrame);
    instantFrame = window.requestAnimationFrame(() => {
      instantFrame = 0;
      delete body.dataset.sidebarInstant;
    });
  }

  function clearInstant(): void {
    if (instantFrame) {
      window.cancelAnimationFrame(instantFrame);
      instantFrame = 0;
    }
    delete body.dataset.sidebarInstant;
  }

  let restoreToken = 0;
  function restoreSidebar(): void {
    if (sidebar.parentElement === drawer) drawer.after(sidebar);
    syncToggle(body.dataset.sidebarCollapsed === "1");
  }

  const openDrawer = () => {
    restoreToken++;
    clearInstant();
    if (sidebar.parentElement !== drawer) drawer.append(sidebar);
    syncToggle(false);
    if (!drawer.open) drawer.showModal();
  };
  const closeDrawer = () => {
    if (drawer.open) drawer.close();
  };
  drawer.onclose = () => {
    if (narrow && !narrow.matches) {
      restoreSidebar();
      return;
    }
    const token = ++restoreToken;
    const animations = typeof drawer.getAnimations === "function" ? drawer.getAnimations() : [];
    if (!animations.length) {
      restoreSidebar();
      return;
    }
    Promise.allSettled(animations.map(a => a.finished)).then(() => {
      if (token === restoreToken && !drawer.open) restoreSidebar();
    });
  };
  drawer.addEventListener("click", event => {
    if (event.target === drawer) return drawer.close();
    if (!(event.target instanceof Element) || event.target.closest("[data-history-search], .biliscript-sidebar-search")) return;
    if (event.target.closest("button")) drawer.close();
  }, true);
  narrow?.addEventListener("change", () => {
    restoreToken++;
    body.dataset.sidebarInstant = "1";
    if (drawer.open) drawer.close();
    restoreSidebar();
    scheduleClearInstant();
  });
  collapse.onclick = () => {
    if (narrow?.matches) return;
    clearInstant();
    setCollapsed(body.dataset.sidebarCollapsed !== "1", true);
  };

  body.dataset.sidebarInstant = "1";
  const storedWidth = Number(readStored(WIDTH_STORAGE_KEY));
  if (Number.isFinite(storedWidth) && storedWidth > 0) applyWidth(storedWidth, false);
  setCollapsed(readStored(COLLAPSED_STORAGE_KEY) === "1", false);
  resizer.setAttribute("aria-valuenow", String(renderedWidth()));
  scheduleClearInstant();
  window.addEventListener("pagehide", () => {
    if (instantFrame) {
      window.cancelAnimationFrame(instantFrame);
      instantFrame = 0;
    }
  }, { once: true });
  return { openDrawer, closeDrawer };
}
