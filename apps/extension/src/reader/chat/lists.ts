import {
  doesConversationMatchCurrentContext,
  doesTabMatchContextUrl,
  formatConversationTimestamp,
  buildConversationTitleDisplay
} from "@biliscript/core/ai/conversation";
import { onActiveHostChange } from "@biliscript/reader/shared/active-host";
import { parseConversationId, type ConversationId } from "@biliscript/core/shared/brand";
import { isElementNode, isHtmlButton, prefersActiveReducedMotion, resolveNodeDocument } from "@biliscript/reader/shared/cross-doc";
import {
  animateFlipEnter,
  animateFlipExit,
  cancelFlipAnimations,
  cancelFlipExitGhosts,
  captureKeyedFlipSnapshot
} from "@biliscript/reader/ui/flip-motion";
import { animateNavFadeIn, NAV_ENTER_EASING, supportsWebAnimations } from "@biliscript/reader/ui/nav-motion";
import { isPanelResizing } from "@biliscript/reader/ui/spring-motion";
import { bindSubpageScrollState, type SubpageScrollStateController } from "@biliscript/reader/ui/subpage-scroll-state";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { chatSessionState } from "@biliscript/reader/chat/chat-state";
import { state } from "@biliscript/reader/state/page-state";
import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import { deleteGeneralSegmentEntry, readConversationById, resolveBiliHistoryUrl } from "../../chat/conversation-storage.js";
import { isLiveTextToolSummary, type ConversationSummaryItem } from "@biliscript/reader/chat/conversation-types";
import { detectSiteFromUrl, normalizeSiteId, type SiteId } from "@biliscript/reader/shared/site";
import { isLiveTextToolHistoryEntry, type LiveTextToolHistoryEntry } from "@biliscript/core/settings/live-text-tool-history";
import type { LiveTextToolRecord } from "../../live/live-text-tool-records.js";
import { renderLiveTextToolRecordHtml } from "./live-text-records.js";
import { createHistorySearch, type HistoryItem } from "./history-search.js";
import { hydrateMarkdownContent } from "@biliscript/reader/ui/markdown";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { generalPanel } from "../../general/panel-link.js";
import type { ConversationDeletion } from "../../chat/conversation-store.js";
import {
  invalidateReaderUndoAction,
  pushReaderUndoAction
} from "../undo-controller.js";

const HISTORY_LINK_ARROW_ICON = renderUiIcon("arrowUpRight", {
  className: "chat-history-site-arrow",
  size: 11,
  strokeWidth: 2
});
const HISTORY_REMOVE_ICON = renderUiIcon("trash", { size: 15 });

function historyKey(item: HistoryItem): string {
  return "segmentId" in item ? "segment:" + item.segmentId : item.id;
}

function rowKey(el: HTMLElement): string {
  return el.dataset.segmentId ? "segment:" + el.dataset.segmentId : el.dataset.id || "";
}

export interface CreateReaderChatListsDeps {
  historyPopover?: HTMLElement | null;
  historyList: HTMLElement;
  historyClearBtn: HTMLButtonElement | null;
  historyBackBtn?: HTMLButtonElement | null;
  historyTitle?: HTMLElement | null;
  applyById: (id: ConversationId) => Promise<boolean | void> | boolean | void;
  openGeneralSegment?: (segmentId: string) => Promise<void>;
  deleteById: (id: ConversationId) => Promise<ConversationDeletion | null>;
  isTurnActive: () => boolean;
  confirmDeleteCurrent: (message: string) => boolean | Promise<boolean>;
  startNewConversation: () => Promise<boolean> | boolean;
  hideHistoryPopover: () => void;
  settleTurn?: () => Promise<void> | undefined;
  loadLiveHistoryById?: (id: ConversationId) => Promise<LiveTextToolHistoryEntry | null>;
}

export interface ReaderChatLists {
  renderHistoryList: (options?: { revealCurrent?: boolean }) => void;
  settlePendingDeletion: () => void;
  cancelPendingSwitch: () => void;
  exitLiveHistoryDetail: () => boolean;
  resetLiveHistoryDetail: () => void;
  resetSearch: () => void;
  syncScrollState: () => void;
  resetScrollState: (options?: { resetScrollTop?: boolean }) => void;
  dispose: () => void;
}

export function createReaderChatLists(deps: CreateReaderChatListsDeps): ReaderChatLists {
  const { historyList, historyClearBtn } = deps;
  const loadLiveHistoryById =
    deps.loadLiveHistoryById ??
    (async (id: string): Promise<LiveTextToolHistoryEntry | null> => {
      const full = await readConversationById(id);
      return full && isLiveTextToolHistoryEntry(full) ? full : null;
    });

  function resolveConversationSite(conversation: ConversationSummaryItem): SiteId {
    if (conversation.site) {
      return normalizeSiteId(conversation.site);
    }
    if (!isLiveTextToolSummary(conversation) && conversation.contextRef?.site) {
      return normalizeSiteId(conversation.contextRef.site);
    }
    const contextKey = String(conversation.contextKey || "").trim();
    if (contextKey.startsWith("video:youtube:")) {
      return "youtube";
    }
    const rawUrl =
      (!isLiveTextToolSummary(conversation) ? conversation.contextRef?.url : "") ||
      conversation.contextUrl;
    return normalizeSiteId(detectSiteFromUrl(rawUrl));
  }

  function formatSiteBadgeLabel(site: SiteId): string {
    return site === "youtube" ? "YouTube" : "B 站";
  }

  function resolveConversationVideoUrl(conversation: ConversationSummaryItem, site: SiteId): string {
    if (!conversation.isVideoContext) {
      return "";
    }
    if (site === "bilibili") {
      const directUrl = resolveBiliHistoryUrl(conversation);
      if (directUrl) return directUrl;
    }
    const candidates: string[] = [
      String(conversation.contextUrl || "").trim(),
      String(conversation.contextRef?.url || "").trim()
    ];
    const contextKey = String(conversation.contextKey || "").trim();
    if (contextKey.startsWith("video:youtube:")) {
      const videoId = contextKey.slice("video:youtube:".length).split("|")[0]?.trim() || "";
      if (videoId) {
        candidates.push(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`);
      }
    }
    for (const raw of candidates) {
      if (!raw) continue;
      try {
        const parsed = new URL(raw);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          return parsed.href;
        }
      } catch {
        continue;
      }
    }
    return "";
  }

  function historySiteHtml(conversation: ConversationSummaryItem): string {
    const site = resolveConversationSite(conversation);
    const siteLabel = formatSiteBadgeLabel(site);
    const videoUrl = resolveConversationVideoUrl(conversation, site);
    return videoUrl
      ? `<a class="chat-history-site chat-history-site-link" data-site="${escapeHtml(site)}" href="${escapeHtml(videoUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`在新标签页打开原视频：${videoUrl}`)}" aria-label="${escapeHtml(`在新标签页打开 ${siteLabel} 原视频`)}">${escapeHtml(siteLabel)}${HISTORY_LINK_ARROW_ICON}</a>`
      : `<span class="chat-history-site" data-site="${escapeHtml(site)}">${escapeHtml(siteLabel)}</span>`;
  }

  let openLiveHistoryId: ConversationId | null = null;
  let openLiveHistoryRecords: LiveTextToolRecord[] | null = null;
  let openLiveHistoryError: string | null = null;
  let liveDetailSeq = 0;
  let liveHistoryReturnScrollTop = 0;
  let pendingSwitchId: ConversationId | null = null;
  let switchSeq = 0;
  let deletionSeq = 0;
  let lastCurrentId: ConversationId | "" = "";
  let hasRenderedConversationList = false;
  let disposed = false;
  let scrollStateController: SubpageScrollStateController | null = null;
  let scrollStateDoc: Document | null = null;
  let scrollStateTarget: HTMLElement | null = null;

  function resolveHistoryPopover(): HTMLElement | null {
    return deps.historyPopover ?? historyList.closest<HTMLElement>(".chat-history-popover");
  }

  function resolveHistoryHead(): HTMLElement | null {
    return resolveHistoryPopover()?.querySelector<HTMLElement>(".chat-history-popover-head") ?? null;
  }

  function resolveHistoryBackBtn(): HTMLButtonElement | null {
    return (
      deps.historyBackBtn ??
      resolveHistoryPopover()?.querySelector<HTMLButtonElement>(".chat-history-popover-head .biliscript-subpage-nav-btn") ??
      null
    );
  }

  function resolveHistoryTitle(): HTMLElement | null {
    return (
      deps.historyTitle ??
      resolveHistoryPopover()?.querySelector<HTMLElement>(".chat-history-popover-title") ??
      null
    );
  }

  function resolveScrollTarget(): HTMLElement {
    return resolveHistoryPopover() ?? historyList;
  }

  function mountScrollState(): SubpageScrollStateController {
    scrollStateController?.destroy();
    const target = resolveScrollTarget();
    scrollStateTarget = target;
    scrollStateDoc = resolveNodeDocument(historyList);
    scrollStateController = bindSubpageScrollState(historyList, { target });
    return scrollStateController;
  }

  function ensureScrollStateCurrent(): SubpageScrollStateController | null {
    if (disposed) {
      return null;
    }
    const doc = resolveNodeDocument(historyList);
    const target = resolveScrollTarget();
    if (!scrollStateController || scrollStateDoc !== doc || scrollStateTarget !== target) {
      return mountScrollState();
    }
    return scrollStateController;
  }

  function syncScrollState(): void {
    ensureScrollStateCurrent()?.sync();
  }

  function resetScrollState(options?: { resetScrollTop?: boolean }): void {
    if (options?.resetScrollTop) {
      historyList.scrollTop = 0;
    }
    ensureScrollStateCurrent()?.reset();
  }

  function syncHistoryHeaderState(inLiveDetail: boolean): void {
    const hasClearBtn = Boolean(historyClearBtn && !historyClearBtn.hidden);
    const titleEl = resolveHistoryTitle();
    if (titleEl) {
      titleEl.textContent = inLiveDetail ? "伴看记录" : "全部对话";
    }
    const backBtn = resolveHistoryBackBtn();
    if (backBtn) {
      const label = inLiveDetail ? "返回历史列表" : "返回对话";
      backBtn.title = label;
      backBtn.setAttribute("aria-label", label);
    }
    const headEl = resolveHistoryHead();
    if (headEl) {
      headEl.classList.toggle("biliscript-subpage-nav-bar--trailing-auto", hasClearBtn);
      headEl.classList.toggle("biliscript-subpage-nav-bar--s0", !hasClearBtn);
    }
  }

  mountScrollState();
  const search = createHistorySearch(resolveHistoryPopover()?.querySelector(".chat-history-filters") ?? null, () => {
    historyList.scrollTop = 0;
    renderHistoryList();
  }, () => renderHistoryList({ revealCurrent: !historyList.scrollTop }));

  function focusHistoryOpen(id: ConversationId): void {
    historyList.querySelectorAll<HTMLButtonElement>(".chat-history-open").forEach((button) => {
      if (button.dataset.id === id) button.focus({ preventScroll: true });
    });
  }

  function settlePendingDeletion(): void {
    deletionSeq += 1;
    invalidateReaderUndoAction({ kind: "chat-session" });
  }

  function cancelPendingSwitch(): void {
    switchSeq += 1;
    if (historyClearBtn) {
      historyClearBtn.disabled = false;
    }
    if (!pendingSwitchId) {
      return;
    }
    pendingSwitchId = null;
    renderHistoryList();
  }

  function clearOpenLiveHistoryState(): void {
    liveDetailSeq += 1;
    openLiveHistoryId = null;
    openLiveHistoryRecords = null;
    openLiveHistoryError = null;
  }

  let activeListTransition: Animation | null = null;

  function animateHistoryListNavigation(direction: "forward" | "backward"): void {
    try {
      activeListTransition?.cancel();
    } catch {}
    activeListTransition = null;
    if (!supportsWebAnimations(historyList) || isPanelResizing(historyList)) {
      return;
    }
    if (prefersActiveReducedMotion(historyList)) {
      activeListTransition = animateNavFadeIn(historyList, 120);
      return;
    }
    const fromX = direction === "forward" ? 14 : -14;
    try {
      activeListTransition = historyList.animate(
        [
          { opacity: 0, transform: `translateX(${fromX}px)` },
          { opacity: 1, transform: "translateX(0)" }
        ],
        { duration: 180, easing: NAV_ENTER_EASING }
      );
    } catch {
      activeListTransition = null;
    }
  }

  function exitLiveHistoryDetail(): boolean {
    if (!openLiveHistoryId) {
      return false;
    }
    const returnId = openLiveHistoryId;
    clearOpenLiveHistoryState();
    renderHistoryList();
    historyList.scrollTop = liveHistoryReturnScrollTop;
    syncScrollState();
    animateHistoryListNavigation("backward");
    focusHistoryOpen(returnId);
    return true;
  }

  function cancelListMotion(): void {
    try {
      activeListTransition?.cancel();
    } catch {}
    activeListTransition = null;
    cancelFlipExitGhosts(historyList);
    cancelFlipAnimations(historyList.querySelectorAll(".chat-history-item"));
  }

  function resetLiveHistoryDetail(): void {
    cancelListMotion();
    liveHistoryReturnScrollTop = 0;
    historyList.scrollTop = 0;
    resetScrollState();
    if (!openLiveHistoryId && openLiveHistoryRecords === null) {
      return;
    }
    clearOpenLiveHistoryState();
    renderHistoryList();
  }

  const stopHostWatch = onActiveHostChange(() => {
    cancelListMotion();
    if (!disposed) {
      mountScrollState();
    }
  });

  function openConversation(id: ConversationId): void {
    if (pendingSwitchId) {
      return;
    }
    const conversation = chatSessionState.savedConversations.find((item) => item.id === id);
    if (isLiveTextToolSummary(conversation)) {
      liveHistoryReturnScrollTop = historyList.scrollTop;
      openLiveHistoryId = id;
      openLiveHistoryRecords = null;
      openLiveHistoryError = null;
      const seq = ++liveDetailSeq;
      historyList.scrollTop = 0;
      renderHistoryList();
      syncScrollState();
      animateHistoryListNavigation("forward");
      resolveHistoryBackBtn()?.focus({ preventScroll: true });
      void Promise.resolve(loadLiveHistoryById(id))
        .then((hydrated) => {
          if (seq !== liveDetailSeq || openLiveHistoryId !== id) {
            return;
          }
          openLiveHistoryRecords = hydrated && isLiveTextToolHistoryEntry(hydrated) ? hydrated.records : [];
          openLiveHistoryError = null;
          historyList.scrollTop = 0;
          renderHistoryList();
          syncScrollState();
        })
        .catch(() => {
          if (seq !== liveDetailSeq || openLiveHistoryId !== id) {
            return;
          }
          openLiveHistoryRecords = null;
          openLiveHistoryError = "伴看记录加载失败，请重试";
          renderHistoryList();
          syncScrollState();
        });
      return;
    }
    if (!conversation) {
      return;
    }
    if (generalPanel() && conversation.isVideoContext) {
      const url = resolveConversationVideoUrl(conversation, resolveConversationSite(conversation));
      if (url) window.open(url, "_blank", "noopener,noreferrer");
      return;
    }
    clearOpenLiveHistoryState();
    pendingSwitchId = id;
    const seq = ++switchSeq;
    if (historyClearBtn) {
      historyClearBtn.disabled = true;
    }
    const completeSwitch = () => {
      if (seq !== switchSeq || pendingSwitchId !== id) {
        return;
      }
      pendingSwitchId = null;
      if (historyClearBtn) {
        historyClearBtn.disabled = false;
      }
      renderHistoryList();
      deps.hideHistoryPopover();
    };
    const abortSwitch = () => {
      if (seq !== switchSeq || pendingSwitchId !== id) {
        return;
      }
      pendingSwitchId = null;
      if (historyClearBtn) {
        historyClearBtn.disabled = false;
      }
      renderHistoryList();
      focusHistoryOpen(id);
    };
    const isPromiseLike = (v: unknown): v is PromiseLike<unknown> =>
      Boolean(v && (typeof v === "object" || typeof v === "function") && "then" in v && typeof v.then === "function");
    const settling = deps.settleTurn?.();
    if (settling) {
      renderHistoryList();
      focusHistoryOpen(id);
      settling.then(
        () => {
          if (seq !== switchSeq || pendingSwitchId !== id) {
            return;
          }
          const switching = deps.applyById(id);
          if (!isPromiseLike(switching)) {
            completeSwitch();
            return;
          }
          switching.then(completeSwitch, abortSwitch);
        },
        abortSwitch
      );
      return;
    }
    const switching = deps.applyById(id);
    if (!isPromiseLike(switching)) {
      pendingSwitchId = null;
      if (historyClearBtn) {
        historyClearBtn.disabled = false;
      }
      renderHistoryList();
      deps.hideHistoryPopover();
      return;
    }
    renderHistoryList();
    focusHistoryOpen(id);
    switching.then(completeSwitch, abortSwitch);
  }

  async function deleteConversation(id: ConversationId): Promise<void> {
    if (pendingSwitchId || id === GENERAL_MAIN_STREAM_ID) {
      return;
    }
    const wasStreamingCurrent = id === chatSessionState.currentConversationId && deps.isTurnActive();
    if (wasStreamingCurrent) {
      const confirmed = await deps.confirmDeleteCurrent("正在生成的回答将被丢弃。确定删除当前会话吗？");
      if (!confirmed) {
        return;
      }
    }
    const ids = chatSessionState.savedConversations.map((item) => item.id);
    const index = ids.indexOf(id);
    if (index < 0) {
      return;
    }
    const summarySnapshot = chatSessionState.savedConversations[index];
    const nextFocusId = ids[index + 1] ?? ids[index - 1] ?? "";
    clearOpenLiveHistoryState();
    const seq = ++deletionSeq;
    const deletion = await deps.deleteById(id);
    if (!deletion || seq !== deletionSeq) {
      return;
    }
    renderHistoryList();
    if (wasStreamingCurrent) {
      invalidateReaderUndoAction({ kind: "chat-session", targetKey: id });
    } else {
      const label = isLiveTextToolSummary(summarySnapshot) ? "已删除伴看记录" : "已删除历史记录";
      const undoVideoKey =
        deletion.contextKey ||
        summarySnapshot?.contextKey ||
        chatSessionState.liveContextKey ||
        chatSessionState.currentContextKey ||
        "";
      pushReaderUndoAction({
        label,
        kind: "chat-session",
        ...(undoVideoKey ? { videoKey: undoVideoKey } : {}),
        targetKey: id,
        onUndo: async () => {
          if (pendingSwitchId) {
            return;
          }
          clearOpenLiveHistoryState();
          await deletion.undo();
          renderHistoryList();
          if (historyList.isConnected && !historyList.closest("[hidden], [inert]")) {
            focusHistoryOpen(id);
          }
        }
      });
    }
    if (nextFocusId) {
      focusHistoryOpen(nextFocusId);
    } else {
      historyList.querySelector<HTMLButtonElement>(".chat-history-start-new")?.focus({ preventScroll: true });
    }
  }

  async function deleteSegment(segmentId: string): Promise<void> {
    if (!await deps.confirmDeleteCurrent("确定删除这段聊天吗？删除后无法恢复。")) return;
    if (disposed || pendingSwitchId) return;
    try {
      await deleteGeneralSegmentEntry(segmentId);
    } catch {
      if (!disposed) {
        const error = historyList.ownerDocument.createElement("div");
        error.className = "chat-history-search-status";
        error.setAttribute("role", "alert");
        error.textContent = "删除聊天失败，请重试。";
        historyList.prepend(error);
      }
      return;
    }
    if (!disposed) renderHistoryList();
  }

  function bindHistoryActions(): void {
    historyList.querySelectorAll<HTMLElement>(".chat-history-item").forEach((item) => {
      item.addEventListener("click", (event) => {
        if (isElementNode(event.target) && event.target.closest(".chat-history-remove, .chat-history-site-link")) return;
        event.stopPropagation();
        if (item.dataset.segmentId) {
          if (!pendingSwitchId && deps.openGeneralSegment) {
            void deps.openGeneralSegment(item.dataset.segmentId);
            deps.hideHistoryPopover();
          }
          return;
        }
        const id = parseConversationId(item.dataset.id);
        if (id) {
          openConversation(id);
        }
      });
    });
    historyList.querySelectorAll<HTMLAnchorElement>(".chat-history-site-link").forEach((link) => {
      link.addEventListener("click", (event) => {
        event.stopPropagation();
      });
    });
    historyList.querySelectorAll<HTMLElement>(".chat-history-remove").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        if (button.dataset.segmentId) {
          if (!pendingSwitchId) void deleteSegment(button.dataset.segmentId);
          return;
        }
        const id = parseConversationId(button.dataset.id);
        if (id) {
          void deleteConversation(id);
        }
      });
    });
    historyList.querySelector<HTMLButtonElement>(".chat-history-start-new")?.addEventListener("click", async (event) => {
      event.stopPropagation();
      const target = isHtmlButton(event.currentTarget) ? event.currentTarget : null;
      if (target?.classList.contains("chat-live-history-retry")) {
        const id = parseConversationId(target.dataset.id);
        if (id) {
          openConversation(id);
        }
        return;
      }
      if ((await deps.startNewConversation()) === false) {
        return;
      }
      deps.hideHistoryPopover();
    });
  }

  function renderHistoryList({ revealCurrent = false }: { revealCurrent?: boolean } = {}): void {
    const currentId = chatSessionState.currentConversationId || "";
    const currentAppeared = Boolean(currentId) && currentId !== lastCurrentId;
    lastCurrentId = currentId;
    const selected = chatSessionState.savedConversations.find((item) => item.id === openLiveHistoryId);
    const inLiveDetail = isLiveTextToolSummary(selected);
    const showSegments = !!deps.openGeneralSegment && !resolveHistoryPopover()?.hidden &&
      state.settings?.generalChatMode !== "off";
    const { items, filtered, status, excerpts } = search.select(inLiveDetail, showSegments);
    if (historyClearBtn) {
      historyClearBtn.hidden = !items.length || inLiveDetail || filtered;
      historyClearBtn.disabled = Boolean(pendingSwitchId);
    }
    syncHistoryHeaderState(inLiveDetail);
    if (pendingSwitchId) {
      historyList.setAttribute("aria-busy", "true");
    } else {
      historyList.removeAttribute("aria-busy");
    }
    const existingItems = Array.from(historyList.querySelectorAll<HTMLElement>(".chat-history-item"));
    const existingEntries: Array<readonly [string, HTMLElement]> = [];
    const existingIds = new Set<string>();
    for (const el of existingItems) {
      const id = rowKey(el);
      if (!id) continue;
      existingEntries.push([id, el]);
      existingIds.add(id);
    }

    if (!chatSessionState.savedConversations.length) {
      clearOpenLiveHistoryState();
      if (existingEntries.length > 0 && existingEntries.length <= 3) {
        for (const [, oldEl] of existingEntries) {
          animateFlipExit(oldEl, {
            host: historyList.parentElement,
            scope: historyList,
            guardTarget: historyList
          });
        }
      } else if (existingItems.length > 0) {
        cancelFlipAnimations(existingItems);
      }
      hasRenderedConversationList = false;
      historyList.innerHTML = `<div class="chat-history-empty-state">
        <span class="chat-history-empty">还没有历史记录</span>
        <button type="button" class="chat-history-start-new">开始新会话</button>
      </div>`;
      bindHistoryActions();
      historyList.scrollTop = 0;
      syncScrollState();
      return;
    }

    if (inLiveDetail && isLiveTextToolSummary(selected)) {
      cancelFlipAnimations(existingItems);
      cancelFlipExitGhosts(historyList);
      hasRenderedConversationList = false;
      const records = openLiveHistoryRecords;
      const errorText = openLiveHistoryError;
      const timestamp = formatConversationTimestamp(selected.updatedAt || selected.createdAt);
      const count = records !== null ? records.length : selected.recordCount;
      const metaText = errorText ? `${timestamp} · 加载失败` : `${timestamp} · ${count} 条记录`;
      const bodyHtml = errorText
        ? `<div class="chat-history-empty-state">
            <span class="chat-history-empty" role="alert">${escapeHtml(errorText)}</span>
            <button type="button" class="chat-history-start-new chat-live-history-retry" data-id="${escapeHtml(selected.id)}">重试</button>
          </div>`
        : records === null
          ? '<div class="chat-history-empty">正在加载伴看记录…</div>'
          : records.length === 0
            ? '<div class="chat-history-empty">暂无伴看记录</div>'
            : records.map((record) => renderLiveTextToolRecordHtml(record, { readOnly: true })).join("");
      historyList.innerHTML = `
        <section class="chat-live-history-detail" aria-label="伴看记录">
          <div class="chat-live-history-heading">
            <span class="chat-live-history-title">${escapeHtml(selected.title)}</span>
            <span class="chat-live-history-meta">${escapeHtml(metaText)}</span>
          </div>
          <div class="chat-live-history-records">
            ${bodyHtml}
          </div>
        </section>`;
      if (records !== null && records.length > 0 && !errorText) {
        hydrateMarkdownContent(historyList);
      }
      bindHistoryActions();
      syncScrollState();
      return;
    }
    if (openLiveHistoryId !== null || openLiveHistoryRecords !== null) {
      clearOpenLiveHistoryState();
    }

    const liveVideoRef = chatSessionState.liveContextData?.isVideoContext ? chatSessionState.liveContextData : null;
    const canHighlightLiveMatches = Boolean(
      liveVideoRef &&
      chatSessionState.currentConversationMeta?.pinnedContext &&
      chatSessionState.currentConversationMeta?.contextUrl &&
      !doesTabMatchContextUrl(liveVideoRef.url || chatSessionState.liveTabUrl, chatSessionState.currentConversationMeta.contextUrl || "")
    );

    const snapshot = !filtered && existingEntries.length > 0 ? captureKeyedFlipSnapshot(existingEntries) : null;
    if (snapshot) {
      const nextIds = new Set(items.map(historyKey));
      const removed = existingEntries.filter(([oldId]) => !nextIds.has(oldId));
      if (removed.length > 0 && removed.length <= 4) {
        for (const [oldId, oldEl] of removed) {
          animateFlipExit(oldEl, {
            host: historyList.parentElement,
            scope: historyList,
            guardTarget: historyList,
            rect: snapshot.getRect(oldId)
          });
        }
      }
    }

    const notice = status || (!items.length ? "没有匹配的历史对话" : "");
    historyList.innerHTML = items
      .map((entry) => {
        const conversation = "segmentId" in entry ? null : entry;
        const liveEntry = isLiveTextToolSummary(conversation) ? conversation : null;
        const isActive = !liveEntry && conversation?.id === chatSessionState.currentConversationId;
        const isLiveMatch = Boolean(
          conversation &&
          !liveEntry &&
          !isActive &&
          canHighlightLiveMatches &&
          doesConversationMatchCurrentContext(conversation, liveVideoRef, chatSessionState.liveContextKey)
        );
        const isSwitching = conversation?.id === pendingSwitchId;
        const timestamp = formatConversationTimestamp(entry.updatedAt || conversation?.createdAt || 0);
        const metaText = isSwitching ? "正在保存当前回答…" : liveEntry ? `${timestamp} · ${liveEntry.recordCount} 条记录` : timestamp;
        const siteHtml = conversation?.isVideoContext ? historySiteHtml(conversation) : "";
        const titleDisplay = buildConversationTitleDisplay(entry.title, 30);
        const excerpt = "segmentId" in entry ? entry.excerpt : excerpts?.get(entry.id);
        const identity = "segmentId" in entry
          ? `data-segment-id="${escapeHtml(entry.segmentId)}"`
          : `data-id="${escapeHtml(entry.id)}"`;
        return `
          <div class="chat-history-item ${isActive ? "is-active" : ""} ${isLiveMatch ? "is-live-match" : ""} ${isSwitching ? "is-switching" : ""}" ${identity} ${isSwitching ? 'aria-busy="true"' : ""}>
            <div class="chat-history-main">
              <button type="button" class="chat-history-open" ${identity} ${isActive ? 'aria-current="true"' : ""} ${pendingSwitchId ? 'aria-disabled="true"' : ""}>
                <span class="chat-history-title" title="${escapeHtml(entry.title)}">
                  ${liveEntry ? '<span class="chat-history-kind">伴看记录</span>' : ""}
                  <span class="chat-history-title-main">${escapeHtml(titleDisplay.main)}</span>
                  ${titleDisplay.suffix ? `<span class="chat-history-title-suffix">${escapeHtml(titleDisplay.suffix)}</span>` : ""}
                </span>
                ${excerpt ? `<span class="chat-history-excerpt">${escapeHtml(excerpt)}</span>` : ""}
              </button>
              <div class="chat-history-meta-row">
                <span class="chat-history-meta" title="${escapeHtml(metaText)}">${escapeHtml(metaText)}</span>
                ${siteHtml}
              </div>
            </div>
            <button type="button" class="chat-history-remove" ${identity} aria-label="${liveEntry ? "删除伴看记录" : "删除历史对话"}" ${pendingSwitchId ? 'aria-disabled="true"' : ""}>${HISTORY_REMOVE_ICON}</button>
          </div>
        `;
      })
      .join("") + (notice ? `<div class="chat-history-search-status" role="status">${escapeHtml(notice)}</div>` : "");
    bindHistoryActions();
    const nextItems = Array.from(historyList.querySelectorAll<HTMLElement>(".chat-history-item"));
    if (snapshot) {
      const nextEntries = nextItems.map((el): readonly [string, HTMLElement] => [rowKey(el), el]);
      snapshot.play(nextEntries, { spring: "crisp", axis: "y" });
      if (hasRenderedConversationList) {
        const added = nextItems.filter((el) => {
          const id = rowKey(el);
          return Boolean(id) && !existingIds.has(id);
        });
        if (added.length > 0 && added.length <= 4) {
          for (const el of added) {
            animateFlipEnter(el, { spring: "crisp", offsetY: -6, scaleFrom: 0.98 });
          }
        }
      }
    }
    hasRenderedConversationList = true;
    if ((revealCurrent || currentAppeared) && !historyList.closest("[hidden], [inert]")) {
      historyList.querySelector<HTMLElement>(".chat-history-item.is-active .chat-history-open")?.scrollIntoView?.({ block: "nearest" });
    }
    syncScrollState();
  }

  return {
    renderHistoryList,
    settlePendingDeletion,
    cancelPendingSwitch,
    exitLiveHistoryDetail,
    resetLiveHistoryDetail,
    resetSearch: search.reset,
    syncScrollState,
    resetScrollState,
    dispose: () => {
      disposed = true;
      search.dispose();
      stopHostWatch();
      cancelListMotion();
      scrollStateController?.destroy();
      scrollStateController = null;
      scrollStateDoc = null;
      scrollStateTarget = null;
    }
  };
}
