import { doesConversationMatchCurrentContext } from "@biliscript/core/ai/conversation";
import { matchConversationMetadata } from "@biliscript/core/ai/conversation-search";
import type { ConversationSummaryItem } from "@biliscript/core/ai/conversation-types";
import type { ConversationId } from "@biliscript/core/shared/brand";
import { chatSessionState } from "@biliscript/reader/chat/chat-state";
import { resolveActiveSubtitleStore } from "../../subtitle/store-client.js";

const SEARCH_BATCH_SIZE = 64;

interface SearchRequest {
  query: string;
  source: readonly ConversationSummaryItem[];
  videoKey: string;
  excerpts: Map<ConversationId, string>;
  status: "pending" | "ready" | "error";
}

export function createHistorySearch(toolbar: HTMLElement | null, render: () => void) {
  const input = toolbar?.querySelector<HTMLInputElement>("input");
  const clear = toolbar?.querySelector<HTMLButtonElement>(".biliscript-reading-search-clear");
  const scope = toolbar?.querySelector<HTMLElement>(".chat-history-scope");
  const all = scope?.querySelector<HTMLButtonElement>('[data-scope="all"]');
  const video = scope?.querySelector<HTMLButtonElement>('[data-scope="video"]');
  let videoOnly = false;
  let request: SearchRequest | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function cancel() {
    clearTimeout(timer);
    request = null;
  }

  function reset() {
    cancel();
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

  function select(inDetail: boolean) {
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
    const items = videoOnly
      ? source.filter(item => item.isVideoContext && doesConversationMatchCurrentContext(item, liveContextData, videoKey))
      : source;
    const query = input?.value.trim() ?? "";
    if (!query) {
      cancel();
      return { items, filtered: videoOnly, status: "", excerpts: null };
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
      items: items.filter(item => excerpts.has(item.id) || matchConversationMetadata(item, query)),
      filtered: true,
      status: status === "pending" ? "正在搜索正文…" : status === "error" ? "正文搜索失败，请重新输入关键词重试。" : "",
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
      cancel();
      input?.removeEventListener("input", render);
      clear?.removeEventListener("click", clearQuery);
      all?.removeEventListener("click", showAll);
      video?.removeEventListener("click", showVideo);
    }
  };
}
