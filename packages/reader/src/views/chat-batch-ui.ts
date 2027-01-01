import {
  BATCH_OUTCOME_LABELS,
  formatBatchCounts,
  formatBatchProgress,
  formatBatchStage,
  formatBatchStopLabel,
  resolveBatchActionLabel,
  validateBatchSummaryConfig,
  type BatchDirectoryHost,
  type BatchSummaryItem,
  type BatchSummarySnapshot
} from "@biliscript/core/ai/batch-summary";
import { isWatchlaterPage } from "@biliscript/core/bilibili/video-id-shared";
import { decodeBiliEpisodeStorageKey } from "@biliscript/core/shared/site";
import { ids } from "../shared/dom-ids.js";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { isElementNode } from "../shared/cross-doc.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import { initCustomSelect, setCustomSelectValue } from "../ui/custom-select.js";
import { createFocusScope, type FocusScope } from "../ui/focus-scope.js";
import {
  createCollapsibleController,
  type CollapsibleController
} from "../ui/collapsible-motion.js";
import type { ChatSurfaceStack } from "./chat-popovers.js";
import { createBatchDirectory } from "./batch-directory.js";

export function buildChatBatchMenuItemHtml(): string {
  return `
                    <button id="${ids.readingChatBatchBtn}" type="button" class="biliscript-reading-chat-more-item chat-batch-trigger" aria-haspopup="dialog" aria-controls="${ids.readingChatBatchPopover}" aria-expanded="false">
                      ${renderUiIcon("batchSummary")}
                      <span>批量总结</span>
                      <span class="chat-batch-trigger-dot" aria-hidden="true"></span>
                    </button>`;
}

export function buildChatBatchPopoverHtml(): string {
  return `
    <div id="${ids.readingChatBatchPopover}" class="biliscript-reading-chat-batch-popover" role="dialog" aria-modal="true" aria-label="批量总结配置" tabindex="-1" hidden>
      <div class="chat-batch-popover-head">
        <span class="chat-batch-popover-title">批量总结</span>
        <button type="button" class="biliscript-reading-icon-btn chat-batch-popover-close" data-batch-form-action="close" title="关闭" aria-label="关闭批量总结配置">
          ${renderUiIcon("close", { size: 15 })}
        </button>
      </div>
      <form class="chat-batch-form" novalidate>
        <div class="chat-batch-directory" hidden></div>
        <button type="button" data-batch-form-action="prompt" class="chat-batch-btn-secondary" aria-expanded="false">自定义提示词</button>
        <label class="chat-batch-field chat-batch-prompt" hidden>
          <span class="chat-batch-label">本次提示词</span>
          <textarea class="chat-batch-textarea" data-batch-field="prompt" rows="3" placeholder="输入本次批量总结提示词（不影响全局设置）"></textarea>
        </label>
        <div class="chat-batch-field">
          <span class="chat-batch-label">已有总结时</span>
          <select class="chat-batch-input" data-batch-field="existingSummaryPolicy" aria-label="已有总结时">
            <option value="skip">跳过</option>
            <option value="regenerate">重新生成（保留旧对话）</option>
            <option value="overwrite">覆盖旧总结（保留追问对话）</option>
          </select>
        </div>
        <div class="chat-batch-options">
          <label class="chat-batch-check">
            <input type="checkbox" data-batch-field="skipNoSubtitle" />
            <span>跳过无字幕视频</span>
          </label>
        </div>
        <div class="chat-batch-error" role="alert" hidden></div>
        <div class="chat-batch-actions">
          <button type="button" class="chat-batch-btn-secondary" data-batch-form-action="reset">重置默认</button>
          <button type="submit" class="chat-batch-btn-primary" data-batch-form-action="start">开始批量总结</button>
        </div>
      </form>
    </div>
  `;
}

export function buildChatBatchBarHtml(): string {
  return `<section id="${ids.readingChatBatchBar}" class="chat-batch-bar" aria-label="批量总结进度" hidden></section>`;
}

export interface CreateChatBatchUiDeps {
  triggerBtn: HTMLButtonElement | null;
  exitFocusTarget?: HTMLElement | null;
  popoverEl: HTMLElement | null;
  barEl: HTMLElement | null;
  surfaceStack?: ChatSurfaceStack;
  getDefaultPrompt: () => string;
  background: BatchDirectoryHost;
  onPickCollection?: (source: "folders" | "watchlater") => void;
  onRetry: (indices: readonly number[]) => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onDismissSummary: () => void;
  onSelectItem: (item: BatchSummaryItem) => void;
}

export interface ChatBatchUiHandle {
  bind(): void;
  dispose(): void;
  render(snapshot: BatchSummarySnapshot | null): void;
  togglePopover(event?: Event): void;
  closePopover(opts?: { restoreFocus?: boolean }): void;
}

function buildRunningRowHtml(snapshot: BatchSummarySnapshot, expanded: boolean): string {
  const isPaused = snapshot.status === "paused";
  const { background, currentItem } = snapshot;
  const stage = formatBatchStage(snapshot);
  const progress = formatBatchProgress(snapshot);
  const title = escapeHtml(currentItem?.title ?? "");
  const dotClass = background.confirmation ? "is-warning" : isPaused ? "is-paused" : "is-running";
  return `
    <div class="chat-batch-bar-row">
      <span class="chat-batch-dot ${dotClass}" aria-hidden="true"></span>
      <button type="button" class="chat-batch-bar-info" data-batch-bar-action="details" aria-expanded="${expanded}" title="${title}">
        <span class="chat-batch-bar-count" role="status">${progress} · ${stage}</span>
        ${title ? `<span class="chat-batch-bar-detail">${title}</span>` : ""}
      </button>
      <div class="chat-batch-bar-actions">
        <button type="button" class="chat-batch-bar-btn${background.confirmation ? " is-retry" : ""}" data-batch-bar-action="${isPaused || background.confirmation ? "resume" : "pause"}">${resolveBatchActionLabel(snapshot)}</button>
        <button type="button" class="chat-batch-bar-btn is-danger" data-batch-bar-action="stop">停止</button>
      </div>
    </div>
  `;
}

function buildPendingItemsHtml(snapshot: BatchSummarySnapshot): string {
  return snapshot.background.waiting.map(name =>
    `<div class="chat-batch-summary-item" role="listitem"><span class="chat-batch-dot"></span><span class="chat-batch-summary-badge">等待</span><span class="chat-batch-summary-title">${escapeHtml(name)}</span></div>`
  ).join("");
}

function buildItemList(snapshot: BatchSummarySnapshot, allowRetry: boolean, pending: string) {
  return snapshot.items.length || pending
      ? `<div class="chat-batch-summary-list" role="list">${snapshot.items
          .map((item, index) => {
            const title = item.title;
            const reasonHtml = item.reason
              ? `<span class="chat-batch-summary-reason">${escapeHtml(item.reason)}</span>`
              : "";
            return `
              <div class="chat-batch-summary-entry" role="listitem">
                <button type="button" class="chat-batch-summary-item" data-batch-item-index="${index}" title="${escapeHtml(title)}" ${!item.conversationId ? "disabled" : ""}>
                  <span class="chat-batch-dot is-${item.outcome}" aria-hidden="true"></span>
                  <span class="chat-batch-summary-badge is-${item.outcome}">${BATCH_OUTCOME_LABELS[item.outcome]}</span>
                  <span class="chat-batch-summary-item-body">
                    <span class="chat-batch-summary-title">${escapeHtml(title)}</span>
                    ${reasonHtml}
                  </span>
                </button>
                ${allowRetry && item.outcome === "failed" ? `<button type="button" class="chat-batch-bar-btn is-retry" data-batch-retry="${index}" aria-label="重试 ${escapeHtml(title)}">重试</button>` : ""}
              </div>
            `;
          })
          .join("")}${pending}</div>`
      : `<div class="chat-batch-summary-empty">本次未处理任何视频</div>`;
}

function buildSummaryRowHtml(snapshot: BatchSummarySnapshot, expanded: boolean): string {
  const stopLabel = formatBatchStopLabel(snapshot);
  const stats = formatBatchCounts(snapshot);

  return `
    <div class="chat-batch-bar-row">
      <button type="button" class="chat-batch-bar-info" data-batch-bar-action="details" aria-expanded="${expanded}">
        <span class="chat-batch-bar-count" role="status">${escapeHtml(stopLabel)}</span>
        <span class="chat-batch-bar-detail">${stats}</span>
      </button>
      <div class="chat-batch-bar-actions">
        ${snapshot.failedCount > 1 ? `<button type="button" class="chat-batch-bar-btn is-retry" data-batch-retry="all">重试失败项 (${snapshot.failedCount})</button>` : ""}
        <button type="button" class="chat-batch-bar-btn" data-batch-bar-action="dismiss">关闭</button>
      </div>
    </div>
  `;
}

type PendingBarConfirm = { kind: "stop" } | { kind: "retry"; indices: number[] } | null;

function buildBarConfirmHtml(confirm: PendingBarConfirm): string {
  if (!confirm) return "";
  const isStop = confirm.kind === "stop";
  const text = isStop
    ? "停止批量总结？已保存的总结会保留，在途请求可能已计费。"
    : `重试 ${confirm.indices.length} 个失败项？将沿用原模型、提示词和覆盖策略，转写或总结可能再次计费。`;
  return `
    <div class="chat-batch-confirm${isStop ? " is-danger" : ""}" role="region" aria-label="${isStop ? "确认停止批量总结" : "确认重试失败项"}">
      <span class="chat-batch-confirm-text">${text}</span>
      <div class="chat-batch-confirm-actions">
        <button type="button" class="chat-batch-bar-btn" data-batch-bar-action="confirm-cancel">取消</button>
        <button type="button" class="chat-batch-bar-btn ${isStop ? "is-confirm-danger" : "is-confirm-accent"}" data-batch-bar-action="confirm-ok">${isStop ? "确认停止" : "确认重试"}</button>
      </div>
    </div>
  `;
}

export function createChatBatchUi(deps: CreateChatBatchUiDeps): ChatBatchUiHandle {
  let bound = false;
  let promptDirty = false;
  let currentSnapshot: BatchSummarySnapshot | null = null;
  let expanded = false;
  let pendingConfirm: PendingBarConfirm = null;
  let detailsCollapsible: CollapsibleController | null = null;
  let directory: ReturnType<typeof createBatchDirectory> | null = null;
  let boundsObserver: ResizeObserver | undefined;
  let submitting = false;
  let popoverFocusScope: FocusScope | null = null;
  const abortController = new AbortController();

  function getField<T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(name: string): T | null {
    return deps.popoverEl?.querySelector<T>(`[data-batch-field="${name}"]`) ?? null;
  }

  function getErrorEl(): HTMLElement | null {
    return deps.popoverEl?.querySelector<HTMLElement>(".chat-batch-error") ?? null;
  }

  function setError(message: string | null): void {
    const el = getErrorEl();
    if (!el) return;
    if (!message) {
      el.textContent = "";
      el.hidden = true;
      return;
    }
    el.textContent = message;
    el.hidden = false;
  }

  function syncStartButtonState(): void {
    const startBtn = deps.popoverEl?.querySelector<HTMLButtonElement>('[data-batch-form-action="start"]');
    if (!startBtn) return;
    const isBatchRunning =
      currentSnapshot?.status === "running" || currentSnapshot?.status === "paused";
    const selected = directory?.selected() ?? [];
    const skip = getField<HTMLSelectElement>("existingSummaryPolicy")?.value === "skip";
    const remaining = selected.filter(part => !skip || !part.existingSummaryId).length;
    startBtn.disabled = isBatchRunning || submitting || remaining === 0;
    startBtn.textContent = isBatchRunning ? "批量总结运行中" : submitting ? "正在提交…"
      : directory && remaining ? `后台总结 ${remaining} ${directory.unit}` : selected.length ? "所选视频均有总结" : "请选择视频";
  }

  function disposeDirectory(): void {
    boundsObserver?.disconnect();
    boundsObserver = undefined;
    deps.popoverEl?.style.removeProperty("--batch-available-height");
    directory?.dispose();
    directory = null;
  }

  function openDirectory(): void {
    disposeDirectory();
    const host = deps.background;
    const video = host.getBatchVideo();
    const root = deps.popoverEl?.querySelector<HTMLElement>(".chat-batch-directory");
    if (!root) return;
    if (video) {
      const popover = deps.popoverEl;
      const reader = popover?.closest("#" + ids.readingView);
      const anchor = popover?.parentElement;
      const Observer = popover?.ownerDocument.defaultView?.ResizeObserver;
      if (popover && reader && anchor && Observer) {
        const syncBounds = () => {
          const height = reader.getBoundingClientRect().bottom - anchor.getBoundingClientRect().top - 16;
          popover.style.setProperty("--batch-available-height", Math.max(120, height) + "px");
        };
        boundsObserver = new Observer(syncBounds);
        boundsObserver.observe(reader);
        boundsObserver.observe(anchor);
        syncBounds();
        popover.scrollTop = 0;
      }
      const pick = deps.onPickCollection;
      directory = createBatchDirectory(root, host, video, () => {
        setError(null);
        syncStartButtonState();
      }, pick && (source => {
        closePopover({ restoreFocus: false });
        pick(source);
      }));
      directory.reset();
    }
    root.hidden = !directory;
    const toggle = deps.popoverEl?.querySelector<HTMLButtonElement>('[data-batch-form-action="prompt"]');
    toggle?.setAttribute("aria-expanded", String(promptDirty));
    const prompt = deps.popoverEl?.querySelector<HTMLElement>(".chat-batch-prompt");
    if (prompt) prompt.hidden = !promptDirty;
  }

  function initialFocus() {
    return deps.popoverEl?.querySelector<HTMLElement>('[data-batch-source][aria-pressed="true"], [data-batch-form-action="prompt"]');
  }

  function disposePopoverFocusScope(restoreFocus = false): void {
    popoverFocusScope?.dispose(restoreFocus);
    popoverFocusScope = null;
  }

  function activatePopoverFocusScope(handleEscape: boolean): void {
    disposePopoverFocusScope(false);
    if (!deps.popoverEl) return;
    const popoverEl = deps.popoverEl;
    popoverFocusScope = createFocusScope(popoverEl, {
      initialFocus: initialFocus() ?? popoverEl,
      returnFocus: deps.exitFocusTarget ?? deps.triggerBtn,
      isActive: () => !popoverEl.hidden,
      ...(handleEscape ? { onEscape: () => closePopoverFallback(true) } : {})
    });
  }

  function syncFormDefaultsIfPristine(): void {
    const promptEl = getField<HTMLTextAreaElement>("prompt");
    if (promptEl && (!promptDirty || !promptEl.value.trim())) {
      promptEl.value = deps.getDefaultPrompt();
      promptDirty = false;
    }
    openDirectory();
    setError(null);
    syncStartButtonState();
  }

  function resetForm(): void {
    promptDirty = false;
    const promptEl = getField<HTMLTextAreaElement>("prompt");
    const existingSummaryPolicyEl = getField<HTMLSelectElement>("existingSummaryPolicy");
    const skipNoSubtitleEl = getField<HTMLInputElement>("skipNoSubtitle");
    if (promptEl) promptEl.value = deps.getDefaultPrompt();
    if (existingSummaryPolicyEl) setCustomSelectValue(existingSummaryPolicyEl, "skip");
    if (skipNoSubtitleEl) skipNoSubtitleEl.checked = false;
    directory?.reset();
    setError(null);
  }

  function openPopoverFallback(): void {
    if (!deps.popoverEl) return;
    syncFormDefaultsIfPristine();
    deps.popoverEl.hidden = false;
    deps.triggerBtn?.classList.add("is-active");
    deps.triggerBtn?.setAttribute("aria-expanded", "true");
    activatePopoverFocusScope(true);
  }

  function closePopoverFallback(restoreFocus = false): void {
    if (!deps.popoverEl) return;
    disposeDirectory();
    disposePopoverFocusScope(false);
    deps.popoverEl.hidden = true;
    deps.triggerBtn?.classList.remove("is-active");
    deps.triggerBtn?.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      (deps.exitFocusTarget ?? deps.triggerBtn)?.focus({ preventScroll: true });
    }
  }

  function openWatchlaterDirectly(): boolean {
    const video = deps.background.getBatchVideo();
    if (!video || !deps.onPickCollection) return false;
    if (decodeBiliEpisodeStorageKey(video.bvid)?.kind === "cheese") return false;
    if (!isWatchlaterPage(video.url)) return false;
    if (deps.surfaceStack) {
      deps.surfaceStack.close("more", { restoreFocus: false, animate: false });
      deps.surfaceStack.close("batch", { restoreFocus: false, animate: false });
    } else {
      closePopoverFallback(false);
    }
    deps.onPickCollection("watchlater");
    return true;
  }

  function togglePopover(event?: Event): void {
    if (openWatchlaterDirectly()) return;
    if (deps.surfaceStack) {
      deps.surfaceStack.toggle("batch", event);
      return;
    }
    if (deps.popoverEl?.hidden) {
      openPopoverFallback();
    } else {
      closePopoverFallback(true);
    }
  }

  function closePopover(opts?: { restoreFocus?: boolean }): void {
    if (deps.surfaceStack) {
      deps.surfaceStack.close("batch", { restoreFocus: Boolean(opts?.restoreFocus) });
      return;
    }
    closePopoverFallback(Boolean(opts?.restoreFocus));
  }

  async function handleFormSubmit(event: Event): Promise<void> {
    event.preventDefault();
    if (submitting || !directory) return;
    if (currentSnapshot?.status === "running" || currentSnapshot?.status === "paused") {
      setError("批量任务运行中，请先停止。");
      return;
    }
    const config = validateBatchSummaryConfig({
      prompt: getField<HTMLTextAreaElement>("prompt")?.value,
      existingSummaryPolicy: getField<HTMLSelectElement>("existingSummaryPolicy")?.value,
      skipNoSubtitle: getField<HTMLInputElement>("skipNoSubtitle")?.checked
    }, deps.getDefaultPrompt());
    const source = directory;
    const parts = source.selected();
    if (!parts.length || (config.existingSummaryPolicy === "skip" && parts.every(p => p.existingSummaryId))) return;
    setError(null);
    submitting = true;
    syncStartButtonState();
    try {
      await deps.background.onStartBackground(config, parts);
      if (source === directory) closePopover({ restoreFocus: false });
    } catch (error) {
      if (source === directory) setError(error instanceof Error ? error.message : "提交失败，请重试。");
    } finally {
      submitting = false;
      syncStartButtonState();
    }
  }

  function bind(): void {
    if (bound) return;
    bound = true;
    render(currentSnapshot);
    const { signal } = abortController;

    if (deps.surfaceStack && deps.popoverEl) {
      deps.surfaceStack.register({
        id: "batch",
        kind: "popover",
        element: deps.popoverEl,
        trigger: deps.triggerBtn,
        exitFocusTarget: deps.exitFocusTarget ?? deps.triggerBtn,
        triggerActiveClass: "is-active",
        fallbackOrigin: "top right",
        escPriority: 20,
        openFocusTarget: initialFocus,
        onOpen: () => {
          syncFormDefaultsIfPristine();
          activatePopoverFocusScope(false);
        },
        onClose: () => {
          disposeDirectory();
          disposePopoverFocusScope(false);
        }
      });
    }

    deps.triggerBtn?.addEventListener(
      "click",
      (event) => {
        event.stopPropagation();
        togglePopover(event);
      },
      { signal }
    );

    const form = deps.popoverEl?.querySelector<HTMLFormElement>(".chat-batch-form");
    form?.addEventListener("submit", handleFormSubmit, { signal });
    form?.addEventListener("change", syncStartButtonState, { signal });

    const existingSummaryPolicyEl = getField<HTMLSelectElement>("existingSummaryPolicy");
    if (existingSummaryPolicyEl) initCustomSelect(existingSummaryPolicyEl, "custom-select-wrapper");

    const promptEl = getField<HTMLTextAreaElement>("prompt");
    promptEl?.addEventListener(
      "input",
      () => {
        promptDirty = true;
        setError(null);
      },
      { signal }
    );

    deps.popoverEl?.addEventListener(
      "input",
      (event) => {
        if (isElementNode(event.target) && event.target.matches("[data-batch-field]")) {
          setError(null);
        }
      },
      { signal }
    );

    deps.popoverEl?.addEventListener(
      "click",
      (event) => {
        if (!isElementNode(event.target)) return;
        const actionEl = event.target.closest<HTMLElement>("[data-batch-form-action]");
        const action = actionEl?.dataset.batchFormAction;
        if (action === "close") {
          closePopover({ restoreFocus: true });
        } else if (action === "reset") {
          resetForm();
        } else if (action === "prompt") {
          const wrapper = deps.popoverEl?.querySelector<HTMLElement>(".chat-batch-prompt");
          if (!wrapper) return;
          wrapper.hidden = !wrapper.hidden;
          actionEl?.setAttribute("aria-expanded", String(!wrapper.hidden));
          if (!wrapper.hidden) getField<HTMLTextAreaElement>("prompt")?.focus();
        }
      },
      { signal }
    );

    deps.barEl?.addEventListener(
      "click",
      (event) => {
        if (!isElementNode(event.target)) return;
        const barAction = event.target.closest<HTMLElement>("[data-batch-bar-action]")?.dataset
          .batchBarAction;
        if (barAction === "details") {
          expanded = !expanded;
          detailsCollapsible?.setExpanded(expanded);
          const detailsBtn = deps.barEl?.querySelector<HTMLButtonElement>('[data-batch-bar-action="details"]');
          detailsBtn?.setAttribute("aria-expanded", String(expanded));
          detailsBtn?.focus({ preventScroll: true });
          return;
        }
        if (barAction === "pause") {
          deps.onPause();
          return;
        }
        if (barAction === "resume") {
          deps.onResume();
          return;
        }
        if (barAction === "stop") {
          pendingConfirm = { kind: "stop" };
          render(currentSnapshot);
          return;
        }
        if (barAction === "confirm-cancel") {
          pendingConfirm = null;
          render(currentSnapshot);
          return;
        }
        if (barAction === "confirm-ok") {
          const confirm = pendingConfirm;
          pendingConfirm = null;
          render(currentSnapshot);
          if (confirm?.kind === "stop") deps.onStop();
          else if (confirm?.kind === "retry" && confirm.indices.length) deps.onRetry(confirm.indices);
          return;
        }
        if (barAction === "dismiss") {
          pendingConfirm = null;
          deps.onDismissSummary();
          return;
        }
        const retry = event.target.closest<HTMLElement>("[data-batch-retry]")?.dataset.batchRetry;
        if (retry && currentSnapshot) {
          const indices = currentSnapshot.items.flatMap((item, index) =>
            item.outcome === "failed" && (retry === "all" || retry === String(index)) ? [index] : []
          );
          if (indices.length) {
            pendingConfirm = { kind: "retry", indices };
            render(currentSnapshot);
          }
          return;
        }
        const itemBtn = event.target.closest<HTMLElement>("[data-batch-item-index]");
        if (itemBtn && currentSnapshot) {
          const index = Number(itemBtn.dataset.batchItemIndex);
          const item = Number.isInteger(index) ? currentSnapshot.items[index] : undefined;
          if (item) {
            deps.onSelectItem(item);
          }
        }
      },
      { signal }
    );
  }

  function ensureBarSkeleton(): HTMLElement | null {
    if (!deps.barEl) return null;
    if (!deps.barEl.querySelector(".chat-batch-bar-details")) {
      deps.barEl.innerHTML = `
        <div class="chat-batch-bar-row-host"></div>
        <div class="chat-batch-bar-confirm-host"></div>
        <div class="chat-batch-bar-details" data-expanded="false" data-collapsible-state="collapsed">
          <div class="chat-batch-bar-details-inner"><div class="chat-batch-bar-list-host"></div></div>
        </div>
        <div class="chat-batch-bar-notices-host"></div>
      `;
    }
    const details = deps.barEl.querySelector<HTMLElement>(".chat-batch-bar-details");
    if (details && !detailsCollapsible) {
      detailsCollapsible = createCollapsibleController({
        body: details,
        initialExpanded: expanded
      });
    }
    return details;
  }

  function render(snapshot: BatchSummarySnapshot | null): void {
    const resetExpanded = currentSnapshot?.background.id !== snapshot?.background.id;
    if (resetExpanded) {
      expanded = false;
      pendingConfirm = null;
    }
    currentSnapshot = snapshot;
    syncStartButtonState();
    const isActive = snapshot?.status === "running" || snapshot?.status === "paused";
    if (pendingConfirm?.kind === "stop" && !isActive) pendingConfirm = null;
    if (pendingConfirm?.kind === "retry" && (isActive || !snapshot?.failedCount)) pendingConfirm = null;
    if (deps.triggerBtn) {
      deps.triggerBtn.hidden = !deps.background.getBatchVideo();
      deps.triggerBtn.classList.toggle("is-batch-active", isActive);
      deps.triggerBtn.dataset.batchStatus = snapshot?.status ?? "idle";
    }
    if (!deps.barEl) {
      return;
    }
    if (!snapshot) {
      detailsCollapsible?.destroy();
      detailsCollapsible = null;
      deps.barEl.hidden = true;
      deps.barEl.innerHTML = "";
      deps.barEl.dataset.state = "idle";
      delete deps.barEl.dataset.stage;
      return;
    }
    deps.barEl.hidden = false;
    deps.barEl.dataset.state = snapshot.status;
    if (isActive && snapshot.currentItem) {
      deps.barEl.dataset.stage = snapshot.currentItem.stage;
    } else {
      delete deps.barEl.dataset.stage;
    }
    ensureBarSkeleton();
    if (resetExpanded) {
      detailsCollapsible?.setExpanded(false, { immediate: true });
    }
    const rowHost = deps.barEl.querySelector<HTMLElement>(".chat-batch-bar-row-host");
    if (rowHost) {
      rowHost.innerHTML = isActive
        ? buildRunningRowHtml(snapshot, expanded)
        : buildSummaryRowHtml(snapshot, expanded);
    }
    const confirmHost = deps.barEl.querySelector<HTMLElement>(".chat-batch-bar-confirm-host");
    if (confirmHost) {
      confirmHost.innerHTML = buildBarConfirmHtml(pendingConfirm);
    }
    const listHost = deps.barEl.querySelector<HTMLElement>(".chat-batch-bar-list-host");
    if (listHost) {
      const top = listHost.querySelector(".chat-batch-summary-list")?.scrollTop ?? 0;
      listHost.innerHTML = isActive
        ? buildItemList(snapshot, false, buildPendingItemsHtml(snapshot))
        : buildItemList(snapshot, true, "");
      const list = listHost.querySelector(".chat-batch-summary-list");
      if (list) list.scrollTop = top;
    }
    const noticesHost = deps.barEl.querySelector<HTMLElement>(".chat-batch-bar-notices-host");
    if (noticesHost) {
      noticesHost.innerHTML = [snapshot.background.confirmation, snapshot.background.notice]
        .filter(Boolean).map(text => `<div class="chat-batch-label" role="status">${escapeHtml(text)}</div>`).join("");
    }
  }

  function dispose(): void {
    detailsCollapsible?.destroy();
    detailsCollapsible = null;
    disposeDirectory();
    disposePopoverFocusScope(false);
    abortController.abort();
    bound = false;
  }

  return {
    bind,
    dispose,
    render,
    togglePopover,
    closePopover
  };
}
