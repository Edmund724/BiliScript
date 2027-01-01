import {
  buildGeneralSegmentCards,
  filterGeneralSegmentCards,
  getMessageSegmentId,
  groupGeneralSegmentCardsByDate,
  type GeneralSegmentCard
} from "@biliscript/core/ai/general-stream";
import type { ChatSessionMessage } from "@biliscript/core/ai/conversation-types";
import { renderUiIcon } from "../ui/icon-registry.js";

export interface GeneralStreamViewDeps {
  onRequestReplay: () => void;
  onDeleteSegment: (segmentId: string) => Promise<void> | void;
  onSelectSegment?: (segmentId: string | null) => void;
}

export interface GeneralStreamViewController {
  getSelectedSegmentId(): string | null;
  selectSegment(segmentId: string | null): void;
  getExpandedSegmentIds(): ReadonlySet<string>;
  markSegmentExpanded(segmentId: string | undefined): void;
  collapseAllHistorySegments(activeSegmentId?: string): void;
  getPendingDividerLabel(): string | null;
  setPendingDivider(label: string | null): void;
  getSearchQuery(): string;
  setSearchQuery(query: string): void;
  renderTimelineHeader(container: HTMLElement, history: readonly ChatSessionMessage[]): {
    mode: "detail" | "stream";
    visibleIndices: number[];
  };
  appendPendingDividerIfNeeded(container: HTMLElement): void;
}

function createDividerNode(doc: Document, label: string): HTMLDivElement {
  const divider = doc.createElement("div");
  divider.className = "chat-segment-divider chat-segment-divider--pending";
  divider.setAttribute("role", "separator");
  divider.dataset.pendingSegmentDivider = "1";
  const span = doc.createElement("span");
  span.textContent = label;
  divider.appendChild(span);
  return divider;
}

export function createGeneralStreamView(deps: GeneralStreamViewDeps): GeneralStreamViewController {
  let selectedSegmentId: string | null = null;
  const expandedSegmentIds = new Set<string>();
  let pendingDividerLabel: string | null = null;
  let searchQuery = "";

  function selectSegment(segmentId: string | null): void {
    const normalized = segmentId?.trim() || null;
    if (selectedSegmentId === normalized) return;
    selectedSegmentId = normalized;
    if (normalized) {
      pendingDividerLabel = null;
    }
    deps.onSelectSegment?.(selectedSegmentId);
    deps.onRequestReplay();
  }

  function renderCardElement(doc: Document, card: GeneralSegmentCard): HTMLElement {
    const item = doc.createElement("div");
    item.className = "chat-general-card";
    item.dataset.segmentId = card.segmentId;

    const openBtn = doc.createElement("button");
    openBtn.type = "button";
    openBtn.className = "chat-general-card-main";
    openBtn.addEventListener("click", () => selectSegment(card.segmentId));

    const body = doc.createElement("div");
    body.className = "chat-general-card-body";

    const title = doc.createElement("div");
    title.className = "chat-general-card-title";
    title.textContent = card.title;
    body.appendChild(title);

    if (card.summary) {
      const summary = doc.createElement("div");
      summary.className = "chat-general-card-summary";
      summary.textContent = card.summary;
      body.appendChild(summary);
    }

    openBtn.appendChild(body);

    if (card.thumbnailDataUrl) {
      const thumb = doc.createElement("img");
      thumb.className = "chat-general-card-thumb";
      thumb.src = card.thumbnailDataUrl;
      thumb.alt = "";
      thumb.loading = "lazy";
      openBtn.appendChild(thumb);
    }

    const delBtn = doc.createElement("button");
    delBtn.type = "button";
    delBtn.className = "chat-general-card-delete";
    delBtn.title = "删除该段对话";
    delBtn.setAttribute("aria-label", `删除「${card.title}」`);
    delBtn.insertAdjacentHTML("afterbegin", renderUiIcon("trash", { size: 14 }));
    delBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      void deps.onDeleteSegment(card.segmentId);
    });

    item.append(openBtn, delBtn);
    return item;
  }

  function renderTimelineHeader(
    container: HTMLElement,
    history: readonly ChatSessionMessage[]
  ): { mode: "detail" | "stream"; visibleIndices: number[] } {
    const doc = container.ownerDocument;
    if (selectedSegmentId) {
      const segmentIndices: number[] = [];
      for (let i = 0; i < history.length; i += 1) {
        const msg = history[i];
        if (msg && getMessageSegmentId(msg) === selectedSegmentId) {
          segmentIndices.push(i);
        }
      }
      if (!segmentIndices.length) {
        selectedSegmentId = null;
        deps.onSelectSegment?.(null);
      } else {
        const cards = buildGeneralSegmentCards(history);
        const currentCard = cards.find((c) => c.segmentId === selectedSegmentId);
        const header = doc.createElement("div");
        header.className = "chat-general-detail-header";

        const backBtn = doc.createElement("button");
        backBtn.type = "button";
        backBtn.className = "chat-general-detail-back";
        backBtn.title = "返回主对话";
        backBtn.setAttribute("aria-label", "返回主对话");
        backBtn.insertAdjacentHTML("afterbegin", renderUiIcon("chevronLeft", { size: 16 }));
        backBtn.addEventListener("click", () => selectSegment(null));

        const title = doc.createElement("span");
        title.className = "chat-general-detail-title";
        title.textContent = currentCard?.title || "通用对话";

        const delBtn = doc.createElement("button");
        delBtn.type = "button";
        delBtn.className = "chat-general-detail-delete";
        delBtn.title = "删除该段对话";
        delBtn.setAttribute("aria-label", "删除该段对话");
        delBtn.insertAdjacentHTML("afterbegin", renderUiIcon("trash", { size: 15 }));
        const targetId = selectedSegmentId;
        delBtn.addEventListener("click", () => {
          void deps.onDeleteSegment(targetId);
        });

        header.append(backBtn, title, delBtn);
        container.appendChild(header);
        return { mode: "detail", visibleIndices: segmentIndices };
      }
    }

    const allCards = buildGeneralSegmentCards(history, {
      excludeSegmentIds: expandedSegmentIds
    });

    if (allCards.length > 0) {
      const section = doc.createElement("section");
      section.className = "chat-general-history-stream";
      section.setAttribute("aria-label", "历史对话记录");

      const searchWrap = doc.createElement("div");
      searchWrap.className = "chat-general-search-bar";
      const searchIcon = doc.createElement("span");
      searchIcon.className = "chat-general-search-icon";
      searchIcon.setAttribute("aria-hidden", "true");
      searchIcon.insertAdjacentHTML("afterbegin", renderUiIcon("search", { size: 14 }));

      const searchInput = doc.createElement("input");
      searchInput.type = "search";
      searchInput.className = "chat-general-search-input";
      searchInput.placeholder = "搜索历史对话…";
      searchInput.setAttribute("aria-label", "搜索历史对话");
      searchInput.value = searchQuery;

      const listContainer = doc.createElement("div");
      listContainer.className = "chat-general-card-groups";

      const renderFilteredGroups = (q: string) => {
        listContainer.replaceChildren();
        const filtered = filterGeneralSegmentCards(allCards, q);
        if (!filtered.length) {
          const empty = doc.createElement("div");
          empty.className = "chat-general-search-empty";
          empty.textContent = "没有匹配的历史对话";
          listContainer.appendChild(empty);
          return;
        }
        for (const group of groupGeneralSegmentCardsByDate(filtered)) {
          const groupEl = doc.createElement("div");
          groupEl.className = "chat-general-date-group";
          const dateEl = doc.createElement("div");
          dateEl.className = "chat-general-date-label";
          dateEl.textContent = group.dateLabel;
          groupEl.appendChild(dateEl);
          for (const card of group.cards) {
            groupEl.appendChild(renderCardElement(doc, card));
          }
          listContainer.appendChild(groupEl);
        }
      };

      searchInput.addEventListener("input", () => {
        searchQuery = searchInput.value;
        renderFilteredGroups(searchQuery);
      });

      searchWrap.append(searchIcon, searchInput);
      section.append(searchWrap, listContainer);
      renderFilteredGroups(searchQuery);
      container.appendChild(section);
    }

    const visibleIndices: number[] = [];
    for (let i = 0; i < history.length; i += 1) {
      const msg = history[i];
      if (msg && expandedSegmentIds.has(getMessageSegmentId(msg))) {
        visibleIndices.push(i);
      }
    }
    return { mode: "stream", visibleIndices };
  }

  function appendPendingDividerIfNeeded(container: HTMLElement): void {
    container.querySelectorAll('[data-pending-segment-divider="1"]').forEach((el) => el.remove());
    if (!pendingDividerLabel || selectedSegmentId) return;
    container.appendChild(createDividerNode(container.ownerDocument, pendingDividerLabel));
  }

  return {
    getSelectedSegmentId: () => selectedSegmentId,
    selectSegment,
    getExpandedSegmentIds: () => expandedSegmentIds,
    markSegmentExpanded(segmentId) {
      const clean = segmentId?.trim();
      if (clean) expandedSegmentIds.add(clean);
    },
    collapseAllHistorySegments(activeSegmentId) {
      expandedSegmentIds.clear();
      const clean = activeSegmentId?.trim();
      if (clean) expandedSegmentIds.add(clean);
    },
    getPendingDividerLabel: () => pendingDividerLabel,
    setPendingDivider(label) {
      pendingDividerLabel = label?.trim() || null;
    },
    getSearchQuery: () => searchQuery,
    setSearchQuery(query) {
      searchQuery = query;
    },
    renderTimelineHeader,
    appendPendingDividerIfNeeded
  };
}
