import type { GeneralSegmentCard } from "@biliscript/core/ai/general-stream";
import { formatConversationTimestamp } from "@biliscript/core/ai/conversation";
import { renderUiIcon, type UiIconName } from "@biliscript/reader/ui/icon-registry";
import { renderSidebarRecentItemsHtml, type SidebarRecentItem } from "@biliscript/reader/views/sidebar";
import { element } from "./controls.js";
import type { RecentVideoChat } from "./library.js";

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

export function renderRecent(
  segments: readonly GeneralSegmentCard[],
  videos: readonly RecentVideoChat[],
  current: { segmentId: string | null } | { conversationId: string },
  actions: { select(id: string): void; selectVideo(id: string): void; remove(id: string): void }
): void {
  const ordered = [...segments, ...videos].sort((a, b) => b.updatedAt - a.updatedAt);
  const items: SidebarRecentItem[] = ordered.map(card => {
    const { title } = card;
    if ("conversationId" in card) {
      return {
        kind: "conversation",
        id: card.conversationId,
        title,
        titleMain: title,
        meta: formatConversationTimestamp(card.updatedAt),
        active: "conversationId" in current && current.conversationId === card.conversationId,
        removable: false,
        removeLabel: `删除「${title}」`
      };
    }
    return {
      kind: "segment",
      id: card.segmentId,
      title,
      titleMain: title,
      meta: formatConversationTimestamp(card.updatedAt),
      active: "segmentId" in current && current.segmentId === card.segmentId,
      removeLabel: `删除「${title}」`,
      removeTitle: "删除这段对话"
    };
  });
  const list = element("recent");
  list.innerHTML = renderSidebarRecentItemsHtml(items);
  for (const row of list.querySelectorAll<HTMLElement>(".biliscript-sidebar-recent-item")) {
    row.addEventListener("click", event => {
      if (event.target instanceof Element && event.target.closest(".remove-segment")) return;
      if (row.dataset.segmentId) actions.select(row.dataset.segmentId);
      else if (row.dataset.id) actions.selectVideo(row.dataset.id);
    });
  }
  for (const remove of list.querySelectorAll<HTMLButtonElement>(".remove-segment")) {
    remove.addEventListener("click", event => {
      event.stopPropagation();
      if (remove.dataset.segmentId) actions.remove(remove.dataset.segmentId);
    });
  }
  element("recent-section").hidden = !ordered.length;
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
    if (event.target === drawer || (event.target instanceof Element && event.target.closest("button"))) drawer.close();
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
