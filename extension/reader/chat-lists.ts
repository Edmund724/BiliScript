import {
  doesConversationMatchCurrentContext,
  doesTabMatchContextUrl,
  formatConversationTimestamp,
  buildConversationTitleDisplay
} from "../ai/conversation.js";
import { onActiveHostChange } from "../shared/active-host.js";
import { parseConversationId, type ConversationId } from "../shared/brand.js";
import { isElementNode, isHtmlButton, prefersActiveReducedMotion } from "../shared/cross-doc.js";
import {
  animateFlipEnter,
  animateFlipExit,
  cancelFlipAnimations,
  cancelFlipExitGhosts,
  captureKeyedFlipSnapshot
} from "../ui/flip-motion.js";
import { animateNavFadeIn, NAV_ENTER_EASING, supportsWebAnimations } from "../ui/nav-motion.js";
import { isPanelResizing } from "../ui/spring-motion.js";
import { escapeHtml } from "../shared/string-utils.js";
import { chatSessionState } from "../chat/chat-state.js";
import { readConversationById } from "../chat/conversation-storage.js";
import { isLiveTextToolSummary, type ConversationSummaryItem } from "../chat/conversation-types.js";
import { detectSiteFromUrl, normalizeSiteId, type SiteId } from "../shared/site.js";
import { isLiveTextToolHistoryEntry, type LiveTextToolHistoryEntry } from "../live/live-text-tool-history.js";
import type { LiveTextToolRecord } from "../live/live-text-tool-records.js";
import { renderLiveTextToolRecordHtml } from "./chat-live-text-records.js";
import { hydrateMarkdownContent } from "../ui/markdown.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import type { ConversationDeletion } from "../chat/conversation-store.js";

const HISTORY_LINK_ARROW_ICON = renderUiIcon("arrowUpRight", {
  className: "chat-history-site-arrow",
  size: 11,
  strokeWidth: 2
});
const HISTORY_REMOVE_ICON = renderUiIcon("trash", { size: 15 });

export interface CreateReaderChatListsDeps {
  historyList: HTMLElement;
  historyClearBtn: HTMLButtonElement | null;
  applyById: (id: ConversationId) => Promise<boolean | void> | boolean | void;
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
    const candidates: string[] = [
      String(conversation.contextUrl || "").trim(),
      String(conversation.contextRef?.url || "").trim()
    ];
    const bvid = String(conversation.bvid || "").trim();
    if (site === "bilibili" && bvid) {
      candidates.push(`https://www.bilibili.com/video/${encodeURIComponent(bvid)}`);
    }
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

  let openLiveHistoryId: ConversationId | null = null;
  let openLiveHistoryRecords: LiveTextToolRecord[] | null = null;
  let liveDetailSeq = 0;
  let liveHistoryReturnScrollTop = 0;
  let pendingSwitchId: ConversationId | null = null;
  let switchSeq = 0;
  let pendingDeletion: { id: ConversationId; undo: () => Promise<void>; timer: number } | null = null;
  let deletionSeq = 0;
  let lastCurrentId: ConversationId | "" = "";
  let hasRenderedConversationList = false;

  function focusHistoryOpen(id: ConversationId): void {
    historyList.querySelectorAll<HTMLButtonElement>(".chat-history-open").forEach((button) => {
      if (button.dataset.id === id) button.focus({ preventScroll: true });
    });
  }

  function settlePendingDeletion(): void {
    deletionSeq += 1;
    if (!pendingDeletion) {
      return;
    }
    window.clearTimeout(pendingDeletion.timer);
    pendingDeletion = null;
    renderHistoryList();
  }

  function undoHtml(): string {
    if (!pendingDeletion) {
      return "";
    }
    return `<div class="chat-history-undo" role="status">
      <span>已删除历史记录</span>
      <button type="button" class="chat-history-undo-button">撤销</button>
    </div>`;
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
    if (!openLiveHistoryId && openLiveHistoryRecords === null) {
      return;
    }
    clearOpenLiveHistoryState();
    liveHistoryReturnScrollTop = 0;
    renderHistoryList();
  }

  const stopHostWatch = onActiveHostChange(() => {
    cancelListMotion();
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
      const seq = ++liveDetailSeq;
      renderHistoryList();
      historyList.scrollTop = 0;
      animateHistoryListNavigation("forward");
      historyList.querySelector<HTMLButtonElement>(".chat-live-history-back")?.focus({ preventScroll: true });
      void Promise.resolve(loadLiveHistoryById(id))
        .then((hydrated) => {
          if (seq !== liveDetailSeq || openLiveHistoryId !== id) {
            return;
          }
          openLiveHistoryRecords = hydrated && isLiveTextToolHistoryEntry(hydrated) ? hydrated.records : [];
          renderHistoryList();
          historyList.scrollTop = 0;
          historyList.querySelector<HTMLButtonElement>(".chat-live-history-back")?.focus({ preventScroll: true });
        })
        .catch(() => {
          if (seq !== liveDetailSeq || openLiveHistoryId !== id) {
            return;
          }
          openLiveHistoryRecords = [];
          renderHistoryList();
        });
      return;
    }
    if (!conversation) {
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
    if (pendingSwitchId) {
      return;
    }
    if (id === chatSessionState.currentConversationId && deps.isTurnActive()) {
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
    const nextFocusId = ids[index + 1] ?? ids[index - 1] ?? "";
    clearOpenLiveHistoryState();
    settlePendingDeletion();
    const seq = ++deletionSeq;
    const deletion = await deps.deleteById(id);
    if (!deletion || seq !== deletionSeq) {
      return;
    }
    const record = {
      id,
      undo: deletion.undo,
      timer: 0
    };
    record.timer = window.setTimeout(() => {
      if (pendingDeletion !== record) return;
      pendingDeletion = null;
      renderHistoryList();
    }, 6000);
    pendingDeletion = record;
    renderHistoryList();
    if (nextFocusId) {
      focusHistoryOpen(nextFocusId);
    } else {
      historyList.querySelector<HTMLButtonElement>(".chat-history-undo-button, .chat-history-start-new")?.focus({ preventScroll: true });
    }
  }

  function bindHistoryActions(): void {
    historyList.querySelectorAll<HTMLElement>(".chat-history-item").forEach((item) => {
      item.addEventListener("click", (event) => {
        if (isElementNode(event.target) && event.target.closest(".chat-history-remove, .chat-history-site-link")) return;
        event.stopPropagation();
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
        const id = parseConversationId(button.dataset.id);
        if (id) {
          void deleteConversation(id);
        }
      });
    });
    historyList.querySelector<HTMLButtonElement>(".chat-history-undo-button")?.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (pendingSwitchId) return;
      const record = pendingDeletion;
      if (!record) return;
      window.clearTimeout(record.timer);
      pendingDeletion = null;
      if (isHtmlButton(event.currentTarget)) {
        event.currentTarget.disabled = true;
      }
      clearOpenLiveHistoryState();
      await record.undo();
      renderHistoryList();
      focusHistoryOpen(record.id);
    });
    historyList.querySelector<HTMLButtonElement>(".chat-history-start-new")?.addEventListener("click", async (event) => {
      event.stopPropagation();
      settlePendingDeletion();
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
    if (historyClearBtn) {
      historyClearBtn.hidden = chatSessionState.savedConversations.length === 0 || inLiveDetail;
      historyClearBtn.disabled = Boolean(pendingSwitchId);
    }
    if (pendingSwitchId) {
      historyList.setAttribute("aria-busy", "true");
    } else {
      historyList.removeAttribute("aria-busy");
    }
    const existingItems = Array.from(historyList.querySelectorAll<HTMLElement>(".chat-history-item"));
    const existingEntries: Array<readonly [string, HTMLElement]> = [];
    const existingIds = new Set<string>();
    for (const el of existingItems) {
      const id = el.dataset.id || "";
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
      </div>${undoHtml()}`;
      bindHistoryActions();
      return;
    }

    if (inLiveDetail && isLiveTextToolSummary(selected)) {
      cancelFlipAnimations(existingItems);
      cancelFlipExitGhosts(historyList);
      hasRenderedConversationList = false;
      const records = openLiveHistoryRecords;
      const count = records !== null ? records.length : selected.recordCount;
      const metaText = `${formatConversationTimestamp(selected.updatedAt || selected.createdAt)} · ${count} 条记录`;
      const bodyHtml =
        records === null
          ? '<div class="chat-history-empty">正在加载伴看记录…</div>'
          : records.map((record) => renderLiveTextToolRecordHtml(record, { readOnly: true })).join("");
      historyList.innerHTML = `
        <section class="chat-live-history-detail" aria-label="伴看记录">
          <button type="button" class="chat-live-history-back">返回历史列表</button>
          <div class="chat-live-history-heading">
            <span class="chat-live-history-title">${escapeHtml(selected.title)}</span>
            <span class="chat-live-history-meta">${escapeHtml(metaText)}</span>
          </div>
          <div class="chat-live-history-records">
            ${bodyHtml}
          </div>
        </section>${undoHtml()}`;
      if (records !== null) {
        hydrateMarkdownContent(historyList);
      }
      historyList.querySelector(".chat-live-history-back")?.addEventListener("click", (event) => {
        event.stopPropagation();
        exitLiveHistoryDetail();
      });
      bindHistoryActions();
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

    const snapshot = existingEntries.length > 0 ? captureKeyedFlipSnapshot(existingEntries) : null;
    const nextIds = new Set<string>(chatSessionState.savedConversations.map((conversation) => conversation.id));
    if (snapshot) {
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

    historyList.innerHTML = chatSessionState.savedConversations
      .map((conversation) => {
        const liveEntry = isLiveTextToolSummary(conversation) ? conversation : null;
        const isActive = !liveEntry && conversation.id === chatSessionState.currentConversationId;
        const isLiveMatch = Boolean(
          !liveEntry &&
          !isActive &&
          canHighlightLiveMatches &&
          doesConversationMatchCurrentContext(conversation, liveVideoRef, chatSessionState.liveContextKey)
        );
        const isSwitching = conversation.id === pendingSwitchId;
        const timestamp = formatConversationTimestamp(conversation.updatedAt || conversation.createdAt);
        const metaText = isSwitching ? "正在保存当前回答…" : liveEntry ? `${timestamp} · ${liveEntry.recordCount} 条记录` : timestamp;
        const site = resolveConversationSite(conversation);
        const siteLabel = formatSiteBadgeLabel(site);
        const videoUrl = resolveConversationVideoUrl(conversation, site);
        const siteHtml = videoUrl
          ? `<a class="chat-history-site chat-history-site-link" data-site="${escapeHtml(site)}" href="${escapeHtml(videoUrl)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(`在新标签页打开原视频：${videoUrl}`)}" aria-label="${escapeHtml(`在新标签页打开 ${siteLabel} 原视频`)}">${escapeHtml(siteLabel)}${HISTORY_LINK_ARROW_ICON}</a>`
          : `<span class="chat-history-site" data-site="${escapeHtml(site)}">${escapeHtml(siteLabel)}</span>`;
        const titleDisplay = buildConversationTitleDisplay(conversation.title, 30);
        return `
          <div class="chat-history-item ${isActive ? "is-active" : ""} ${isLiveMatch ? "is-live-match" : ""} ${isSwitching ? "is-switching" : ""}" data-id="${escapeHtml(conversation.id)}" ${isSwitching ? 'aria-busy="true"' : ""}>
            <div class="chat-history-main">
              <button type="button" class="chat-history-open" data-id="${escapeHtml(conversation.id)}" ${isActive ? 'aria-current="true"' : ""} ${pendingSwitchId ? 'aria-disabled="true"' : ""}>
                <span class="chat-history-title" title="${escapeHtml(conversation.title)}">
                  ${isActive ? '<span class="chat-history-current">当前</span>' : ""}
                  ${liveEntry ? '<span class="chat-history-kind">伴看记录</span>' : ""}
                  <span class="chat-history-title-main">${escapeHtml(titleDisplay.main)}</span>
                  ${titleDisplay.suffix ? `<span class="chat-history-title-suffix">${escapeHtml(titleDisplay.suffix)}</span>` : ""}
                </span>
              </button>
              <div class="chat-history-meta-row">
                <span class="chat-history-meta" title="${escapeHtml(metaText)}">${escapeHtml(metaText)}</span>
                ${siteHtml}
              </div>
            </div>
            <button type="button" class="chat-history-remove" data-id="${escapeHtml(conversation.id)}" aria-label="${liveEntry ? "删除伴看记录" : "删除历史对话"}" ${pendingSwitchId ? 'aria-disabled="true"' : ""}>${HISTORY_REMOVE_ICON}</button>
          </div>
        `;
      })
      .join("") + undoHtml();
    bindHistoryActions();
    const nextItems = Array.from(historyList.querySelectorAll<HTMLElement>(".chat-history-item"));
    if (snapshot) {
      const nextEntries = nextItems.map((el): readonly [string, HTMLElement] => [el.dataset.id || "", el]);
      snapshot.play(nextEntries, { spring: "crisp", axis: "y" });
      if (hasRenderedConversationList) {
        const added = nextItems.filter((el) => {
          const id = el.dataset.id || "";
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
      historyList.querySelector<HTMLElement>(".chat-history-item.is-active .chat-history-open")?.scrollIntoView({ block: "nearest" });
    }
  }

  return {
    renderHistoryList,
    settlePendingDeletion,
    cancelPendingSwitch,
    exitLiveHistoryDetail,
    resetLiveHistoryDetail,
    dispose: () => {
      stopHostWatch();
      cancelListMotion();
    }
  };
}
