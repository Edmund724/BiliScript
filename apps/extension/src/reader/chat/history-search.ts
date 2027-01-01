import { findConversationExcerpt, matchConversationMetadata, messageText } from "@biliscript/core/ai/conversation-search";
import { GENERAL_MAIN_STREAM_ID, type ConversationSummaryItem } from "@biliscript/core/ai/conversation-types";
import { generalSegmentTitle, getMessageSegmentId, type GeneralSegmentCard } from "@biliscript/core/ai/general-stream";
import type { ConversationId } from "@biliscript/core/shared/brand";
import type { PersistedConversationMessage, SubtitleIdbStore } from "../../subtitle/idb-leaf.js";
import { resolveActiveSubtitleStore } from "../../subtitle/store-client.js";

const SEARCH_BATCH_SIZE = 64;

interface SegmentHistory {
  segmentId: string;
  title: string;
  updatedAt: number;
  messages: PersistedConversationMessage[];
}

export type HistoryItem = ConversationSummaryItem | Omit<SegmentHistory, "messages"> & { excerpt: string | null };

export interface HistorySearchResult {
  items: HistoryItem[];
  status: string;
  filtered: boolean;
  excerpts: ReadonlyMap<ConversationId, string> | null;
}

interface SegmentSnapshot {
  revision: number | readonly GeneralSegmentCard[];
  rows: Map<string, SegmentHistory>;
  status: string;
}

export async function readGeneralSegments(store: SubtitleIdbStore) {
  const stream = await store.getConversation(GENERAL_MAIN_STREAM_ID);
  const segments = new Map<string, SegmentHistory>();
  for (const message of stream?.messages ?? []) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    const segmentId = getMessageSegmentId(message);
    let segment = segments.get(segmentId);
    if (!segment) {
      segment = { segmentId, title: "", updatedAt: 0, messages: [] };
      segments.set(segmentId, segment);
    }
    if (message.role === "user" && !segment.title) {
      segment.title = generalSegmentTitle(messageText(message), message.pageAnchor);
    }
    segment.updatedAt = Math.max(segment.updatedAt, message.createdAt ?? 0);
    segment.messages.push(message);
  }
  return segments;
}

interface SearchRequest {
  query: string;
  source: readonly ConversationSummaryItem[];
  excerpts: Map<ConversationId, string>;
  status: "pending" | "ready" | "error";
}

export function createHistorySearch(root: HTMLElement | null, render: () => void, onSegmentsLoaded: () => void) {
  const toolbar = root?.querySelector<HTMLElement>(".chat-history-filters");
  const panel = root?.querySelector<HTMLElement>(".biliscript-sidebar-search");
  const toggle = root?.querySelector<HTMLButtonElement>("[data-history-search]");
  const input = toolbar?.querySelector<HTMLInputElement>("input");
  const clear = toolbar?.querySelector<HTMLButtonElement>(".biliscript-reading-search-clear");
  let request: SearchRequest | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let segments: SegmentSnapshot | undefined;

  function cancel() {
    clearTimeout(timer);
    request = null;
  }

  function setExpanded(expanded: boolean) {
    if (panel) panel.hidden = !expanded;
    toggle?.setAttribute("aria-expanded", String(expanded));
  }

  function reset() {
    setExpanded(false);
    cancel();
    segments = undefined;
    if (input) input.value = "";
    if (clear) clear.hidden = true;
  }

  function toggleSearch() {
    if (panel?.hidden) {
      setExpanded(true);
      input?.focus({ preventScroll: true });
      return;
    }
    reset();
    render();
  }

  async function searchMessages(current: SearchRequest, ids: ConversationId[]) {
    try {
      const store = resolveActiveSubtitleStore();
      for (let i = 0; i < ids.length; i += SEARCH_BATCH_SIZE) {
        const hits = await store.searchConversationMessages(ids.slice(i, i + SEARCH_BATCH_SIZE), current.query);
        if (request !== current) return;
        for (const hit of hits) current.excerpts.set(hit.id, hit.excerpt);
      }
      current.status = "ready";
    } catch {
      if (request !== current) return;
      current.status = "error";
    }
    render();
  }

  function select(
    source: readonly ConversationSummaryItem[],
    general: readonly GeneralSegmentCard[] | "stored" | null,
    inDetail: boolean
  ): HistorySearchResult {
    if (toggle) toggle.hidden = inDetail;
    if (toolbar) toolbar.hidden = inDetail;
    if (inDetail) reset();
    if (clear) clear.hidden = !input?.value;
    const query = input?.value.trim() ?? "";
    const main = source.find(item => item.id === GENERAL_MAIN_STREAM_ID);
    const cards = general === "stored" ? null : general;
    const revision = general === "stored" ? main?.updatedAt : query && cards?.length ? cards : undefined;
    if (revision === undefined) {
      segments = undefined;
    } else if (!inDetail && segments?.revision !== revision) {
      const current: SegmentSnapshot = { revision, rows: new Map(), status: "正在读取聊天记录…" };
      segments = current;
      void readGeneralSegments(resolveActiveSubtitleStore()).then(rows => {
        if (segments !== current) return;
        current.rows = rows;
        current.status = "";
        onSegmentsLoaded();
      }, () => {
        if (segments !== current) return;
        current.status = "部分聊天记录加载失败，请重新打开历史重试。";
        onSegmentsLoaded();
      });
    }
    const items = source.filter(item => item.id !== GENERAL_MAIN_STREAM_ID);
    function mergeSegments(conversations: ConversationSummaryItem[]): HistoryItem[] {
      const rows: HistoryItem[] = [...conversations];
      const needle = query.toLowerCase();
      const entries = cards ?? segments?.rows.values() ?? [];
      for (const entry of entries) {
        const { segmentId } = entry;
        const title = entry.title || "新聊天";
        const updatedAt = entry.updatedAt || main?.createdAt || 0;
        const excerpt = query ? findConversationExcerpt(segments?.rows.get(segmentId)?.messages, query) : null;
        if (needle && !excerpt && !title.toLowerCase().includes(needle)) continue;
        rows.push({ segmentId, title, updatedAt, excerpt });
      }
      return rows.sort((a, b) => b.updatedAt - a.updatedAt);
    }
    if (!query) {
      cancel();
      return { items: mergeSegments(items), filtered: false, status: segments?.status ?? "", excerpts: null };
    }
    if (!request || request.query !== query || request.source !== source) {
      cancel();
      const ids = items.filter(item => item.kind === "chat").map(item => item.id);
      const current: SearchRequest = {
        query, source, excerpts: new Map(), status: ids.length ? "pending" : "ready"
      };
      request = current;
      if (ids.length) timer = setTimeout(() => void searchMessages(current, ids), 180);
    }
    const { excerpts, status } = request;
    return {
      items: mergeSegments(items.filter(item => excerpts.has(item.id) || matchConversationMetadata(item, query))),
      filtered: true,
      status: status === "pending" ? "正在搜索正文…" : status === "error" ? "正文搜索失败，请重新输入关键词重试。" : segments?.status ?? "",
      excerpts
    };
  }

  function clearQuery() {
    if (!input) return;
    input.value = "";
    input.focus();
    render();
  }

  toggle?.addEventListener("click", toggleSearch);
  input?.addEventListener("input", render);
  clear?.addEventListener("click", clearQuery);
  return {
    select,
    reset,
    dispose() {
      reset();
      toggle?.removeEventListener("click", toggleSearch);
      input?.removeEventListener("input", render);
      clear?.removeEventListener("click", clearQuery);
    }
  };
}
