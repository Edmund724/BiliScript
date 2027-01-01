import {
  buildGeneralSegmentCards,
  filterGeneralSegmentCards,
  findLatestSegmentId,
  getMessageSegmentId,
  groupGeneralSegmentCardsByDate,
  type GeneralSegmentCard
} from "@biliscript/core/ai/general-stream";
import type { ChatSessionMessage } from "@biliscript/core/ai/conversation-types";
import { ids } from "../shared/dom-ids.js";
import { renderUiIcon } from "../ui/icon-registry.js";

interface GeneralStreamViewDeps {
  activeSegmentId: string;
  parallel: boolean;
  onRequestReplay(): void;
  onSegmentChanged(id: string): void;
  onHistoryChanged(cards: readonly GeneralSegmentCard[], currentId: string | null, pending: boolean): void;
}

export type GeneralStreamViewController = ReturnType<typeof createGeneralStreamView>;

export function createGeneralStreamView(deps: GeneralStreamViewDeps) {
  let current = deps.activeSegmentId;
  let parallel = deps.parallel;
  let explicit = false;
  let pending = false;

  function activate(id: string) {
    if (current !== id || parallel) deps.onSegmentChanged(id);
    current = id;
    parallel = false;
    pending = false;
  }

  function refresh(history: readonly ChatSessionMessage[]) {
    const cards = buildGeneralSegmentCards(history).sort((a, b) => b.updatedAt - a.updatedAt);
    if (!pending && !parallel && !cards.some(card => card.segmentId === current)) {
      explicit = false;
      activate(findLatestSegmentId(history) ?? "");
    }
    deps.onHistoryChanged(cards, pending || parallel ? null : current || null, pending);
  }

  return {
    refresh,
    get pending() { return pending; },
    get selectedId() { return explicit ? current : null; },
    newSegment() {
      pending = true;
      explicit = false;
      deps.onRequestReplay();
    },
    selectSegment(id: string) {
      activate(id);
      explicit = true;
      deps.onRequestReplay();
    },
    beginTurn(id: string) {
      const changed = current !== id || pending || parallel;
      activate(id);
      return changed;
    },
    visibleIndices(history: readonly ChatSessionMessage[]) {
      refresh(history);
      const indices: number[] = [];
      if (!pending && !parallel && current) {
        history.forEach((message, index) => {
          if (getMessageSegmentId(message) === current) indices.push(index);
        });
      }
      return indices;
    }
  };
}

interface SidebarActions {
  newSegment(): void;
  selectSegment(id: string): void;
  deleteSegment(id: string): void;
}

export function mountGeneralSidebar(root: HTMLElement, toggle: HTMLButtonElement, actions: SidebarActions) {
  const doc = root.ownerDocument;
  const panel = doc.createElement("dialog");
  panel.className = "general-sidebar";
  panel.id = "general-sidebar";
  panel.setAttribute("aria-label", "聊天历史");
  toggle.setAttribute("aria-controls", panel.id);
  panel.innerHTML = `
    <div class="general-sidebar-actions">
      <button type="button" class="general-sidebar-new">${renderUiIcon("newChat", { size: 20 })}新聊天</button>
      <button type="button" class="biliscript-reading-icon-btn general-sidebar-close" aria-label="收起侧栏" title="收起侧栏">${renderUiIcon("panelLeftClose")}</button>
    </div>
    <label class="general-sidebar-search">${renderUiIcon("search", { size: 20 })}
      <input type="search" aria-label="搜索历史对话" placeholder="搜索聊天" autocomplete="off">
    </label>
    <nav aria-label="按日期分组的聊天"></nav>`;
  root.prepend(panel);
  const search = panel.querySelector("input");
  const list = panel.querySelector("nav");
  if (!search || !list) throw new Error("聊天侧栏缺少搜索框或历史列表");
  let cards: readonly GeneralSegmentCard[] = [];
  let selected: string | null = null;
  let wide = false;
  let collapsed = false;
  let instantFrame = 0;

  function scheduleClearInstant() {
    const view = doc.defaultView;
    if (!view || typeof view.requestAnimationFrame !== "function") {
      delete panel.dataset.sidebarInstant;
      return;
    }
    if (instantFrame) view.cancelAnimationFrame(instantFrame);
    instantFrame = view.requestAnimationFrame(() => {
      instantFrame = 0;
      delete panel.dataset.sidebarInstant;
    });
  }

  function applyInstant(action: () => void) {
    panel.dataset.sidebarInstant = "1";
    action();
    scheduleClearInstant();
  }

  function clearInstant() {
    if (instantFrame) {
      doc.defaultView?.cancelAnimationFrame(instantFrame);
      instantFrame = 0;
    }
    delete panel.dataset.sidebarInstant;
  }

  function syncToggle() {
    toggle.setAttribute("aria-expanded", String(panel.open));
    toggle.title = panel.open ? "收起侧栏" : "展开侧栏";
    toggle.setAttribute("aria-label", toggle.title);
    toggle.innerHTML = renderUiIcon(panel.open ? "panelLeftClose" : "panelLeftOpen");
  }

  function closeDrawer() {
    clearInstant();
    if (!wide && panel.open) panel.close();
    syncToggle();
  }

  let initialized = false;
  function layout() {
    const next = root.clientWidth >= 720;
    if (!initialized || wide !== next) {
      initialized = true;
      wide = next;
      applyInstant(() => {
        if (panel.open) panel.close();
        panel.dataset.sidebarMode = wide ? "inline" : "drawer";
        if (wide && !collapsed) panel.open = true;
      });
    }
    syncToggle();
  }

  const open = () => {
    clearInstant();
    if (!panel.open) {
      panel.dataset.sidebarMode = wide ? "inline" : "drawer";
      if (wide) {
        collapsed = false;
        panel.show();
      } else panel.showModal();
      syncToggle();
    }
    search.focus();
  };

  toggle.onclick = () => {
    if (!panel.open) return open();
    clearInstant();
    if (wide) collapsed = true;
    panel.close();
    syncToggle();
  };
  panel.onclose = syncToggle;
  panel.onclick = event => {
    if (event.target === panel && event.clientX >= panel.getBoundingClientRect().right) closeDrawer();
  };
  panel.querySelector(".general-sidebar-close")?.addEventListener("click", closeDrawer);
  panel.querySelector(".general-sidebar-new")?.addEventListener("click", () => {
    closeDrawer();
    actions.newSegment();
  });
  const settings = root.querySelector<HTMLButtonElement>(`#${ids.readingSettingsBtn}`);
  if (settings) {
    settings.className = "general-sidebar-settings";
    settings.append("设置");
    settings.addEventListener("click", closeDrawer, { capture: true });
    panel.append(settings);
  }
  const observer = new ResizeObserver(layout);
  observer.observe(root);
  doc.defaultView?.addEventListener("pagehide", () => {
    observer.disconnect();
    if (instantFrame) {
      doc.defaultView?.cancelAnimationFrame(instantFrame);
      instantFrame = 0;
    }
  }, { once: true });
  layout();

  const render = () => {
    const filtered = filterGeneralSegmentCards(cards, search.value);
    list.replaceChildren();
    if (!filtered.length) {
      const empty = doc.createElement("p");
      empty.textContent = search.value.trim() ? "没有匹配的聊天" : "暂无聊天";
      list.append(empty);
      return;
    }
    for (const group of groupGeneralSegmentCardsByDate(filtered.sort((a, b) => b.createdAt - a.createdAt))) {
      const label = doc.createElement("h3");
      label.textContent = group.dateLabel;
      list.append(label);
      for (const card of group.cards) {
        const row = doc.createElement("div");
        row.dataset.segmentId = card.segmentId;
        const select = doc.createElement("button");
        select.type = "button";
        select.className = "general-segment-title";
        select.title = select.textContent = card.title;
        if (card.segmentId === selected) select.setAttribute("aria-current", "true");
        select.onclick = () => {
          closeDrawer();
          actions.selectSegment(card.segmentId);
        };
        const remove = doc.createElement("button");
        remove.type = "button";
        remove.className = "biliscript-reading-icon-btn general-segment-delete";
        remove.setAttribute("aria-label", `删除「${card.title}」`);
        remove.innerHTML = renderUiIcon("trash");
        remove.onclick = () => {
          closeDrawer();
          actions.deleteSegment(card.segmentId);
        };
        row.append(select, remove);
        list.append(row);
      }
    }
  };
  search.oninput = render;
  return {
    open,
    update(next: readonly GeneralSegmentCard[], current: string | null) {
      cards = next;
      selected = current;
      render();
    }
  };
}
