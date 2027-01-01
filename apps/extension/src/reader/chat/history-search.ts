import { doesConversationMatchCurrentContext } from "@biliscript/core/ai/conversation";
import { findConversationExcerpt, matchConversationMetadata, messageText } from "@biliscript/core/ai/conversation-search";
import { GENERAL_MAIN_STREAM_ID, type ConversationSummaryItem } from "@biliscript/core/ai/conversation-types";
import { generalSegmentTitle, getMessageSegmentId } from "@biliscript/core/ai/general-stream";
import type { ConversationId } from "@biliscript/core/shared/brand";
import { chatSessionState } from "@biliscript/reader/chat/chat-state";
import type { PersistedConversationMessage } from "../../subtitle/idb-leaf.js";
import { resolveActiveSubtitleStore } from "../../subtitle/store-client.js";

const SEARCH_BATCH_SIZE = 64;

interface SegmentHistory {
  segmentId: string;
  title: string;
  updatedAt: number;
  messages: PersistedConversationMessage[];
}

export type HistoryItem = ConversationSummaryItem | Omit<SegmentHistory, "messages"> & { excerpt: string | null };

interface SegmentSnapshot {
  updatedAt: number;
  rows: SegmentHistory[];
  status: string;
}

async function readSegments(fallbackTime: number): Promise<SegmentHistory[]> {
  const stream = await resolveActiveSubtitleStore().getConversation(GENERAL_MAIN_STREAM_ID);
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
  return Array.from(segments.values(), item => ({
    ...item, title: item.title || "新聊天", updatedAt: item.updatedAt || fallbackTime
  }));
}

interface SearchRequest {
  query: string;
  source: readonly ConversationSummaryItem[];
  videoKey: string;
  excerpts: Map<ConversationId, string>;
  status: "pending" | "ready" | "error";
}

export function createHistorySearch(toolbar: HTMLElement | null, render: () => void, onSegmentsLoaded: () => void) {
  const input = toolbar?.querySelector<HTMLInputElement>("input");
  const clear = toolbar?.querySelector<HTMLButtonElement>(".biliscript-reading-search-clear");
  const scope = toolbar?.querySelector<HTMLElement>(".chat-history-scope");
  const all = scope?.querySelector<HTMLButtonElement>('[data-scope="all"]');
  const video = scope?.querySelector<HTMLButtonElement>('[data-scope="video"]');
  let videoOnly = false;
  let request: SearchRequest | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let segments: SegmentSnapshot | undefined;

  function cancel() {
    clearTimeout(timer);
    request = null;
  }

  function reset() {
    cancel();
    segments = undefined;
    if (input) input.value = "";
    videoOnly = false;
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

  function select(inDetail: boolean, showSegments: boolean) {
    const { savedConversations: source, liveContextData, liveContextKey } = chatSessionState;
    if (!source.length) reset();
    if (toolbar) toolbar.hidden = inDetail || !source.length;
    if (clear) clear.hidden = !input?.value;
    const hasVideo = liveContextData && liveContextData.isVideoContext !== false && liveContextKey;
    if (!hasVideo) videoOnly = false;
    if (scope) scope.hidden = !hasVideo;
    all?.setAttribute("aria-pressed", String(!videoOnly));
    video?.setAttribute("aria-pressed", String(videoOnly));
    const videoKey = videoOnly ? liveContextKey : "";
    const main = showSegments && !videoOnly && source.find(item => item.id === GENERAL_MAIN_STREAM_ID);
    if (!main) {
      segments = undefined;
    } else if (!inDetail && segments?.updatedAt !== main.updatedAt) {
      const current: SegmentSnapshot = { updatedAt: main.updatedAt, rows: [], status: "正在读取聊天记录…" };
      segments = current;
      void readSegments(main.createdAt).then(rows => {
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
    const items = source.filter(item => item.id !== GENERAL_MAIN_STREAM_ID &&
      (!videoOnly || (item.isVideoContext && doesConversationMatchCurrentContext(item, liveContextData, videoKey))));
    const query = input?.value.trim() ?? "";
    function mergeSegments(conversations: ConversationSummaryItem[]): HistoryItem[] {
      if (!segments?.rows.length) return conversations;
      const rows: HistoryItem[] = [...conversations];
      const needle = query.toLowerCase();
      for (const { segmentId, title, updatedAt, messages } of segments.rows) {
        const excerpt = query ? findConversationExcerpt(messages, query) : null;
        if (needle && !excerpt && !title.toLowerCase().includes(needle)) continue;
        rows.push({ segmentId, title, updatedAt, excerpt });
      }
      return rows.sort((a, b) => b.updatedAt - a.updatedAt);
    }
    if (!query) {
      cancel();
      return { items: mergeSegments(items), filtered: videoOnly, status: segments?.status ?? "", excerpts: null };
    }
    if (!request || request.query !== query || request.source !== source || request.videoKey !== videoKey) {
      cancel();
      const ids = items.filter(item => item.kind === "chat").map(item => item.id);
      const current: SearchRequest = {
        query, source, videoKey, excerpts: new Map(), status: ids.length ? "pending" : "ready"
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

  function showAll() {
    videoOnly = false;
    render();
  }

  function showVideo() {
    videoOnly = true;
    render();
  }

  input?.addEventListener("input", render);
  clear?.addEventListener("click", clearQuery);
  all?.addEventListener("click", showAll);
  video?.addEventListener("click", showVideo);
  return {
    select,
    reset,
    dispose() {
      reset();
      input?.removeEventListener("input", render);
      clear?.removeEventListener("click", clearQuery);
      all?.removeEventListener("click", showAll);
      video?.removeEventListener("click", showVideo);
    }
  };
}
