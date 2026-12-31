import {
  BATCH_STAGE_LABELS,
  BATCH_STOP_REASON_LABELS,
  getBatchConsumedCount,
  validateBatchSummaryConfig,
  type BatchSummaryConfig,
  type BatchSummaryItem,
  type BatchSummarySnapshot
} from "@biliscript/core/ai/batch-summary";
import { ids } from "../shared/dom-ids.js";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { isElementNode } from "../shared/cross-doc.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import { initCustomSelect, setCustomSelectValue } from "../ui/custom-select.js";
import { createFocusScope, type FocusScope } from "../ui/focus-scope.js";
import type { ChatSurfaceStack } from "./chat-popovers.js";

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
        <label class="chat-batch-field">
          <span class="chat-batch-label">本次提示词</span>
          <textarea class="chat-batch-textarea" data-batch-field="prompt" rows="3" placeholder="输入本次批量总结提示词（不影响全局设置）"></textarea>
        </label>
        <div class="chat-batch-grid">
          <label class="chat-batch-field">
            <span class="chat-batch-label">次数上限</span>
            <input class="chat-batch-input" data-batch-field="maxCount" type="number" min="1" max="9999" step="1" inputmode="numeric" placeholder="不限" />
          </label>
          <label class="chat-batch-field">
            <span class="chat-batch-label">截止 BV 号（含）</span>
            <input class="chat-batch-input chat-batch-input-mono" data-batch-field="stopBvid" type="text" autocomplete="off" spellcheck="false" placeholder="留空跑完列表" />
          </label>
        </div>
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
  isBusy?: () => boolean;
  onStart: (config: BatchSummaryConfig) => void;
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

const OUTCOME_LABELS: Readonly<Record<BatchSummaryItem["outcome"], string>> = {
  success: "成功",
  skipped: "跳过",
  failed: "失败"
};

function formatItemTitle(item: BatchSummaryItem): string {
  const base = item.title || item.bvid || item.videoKey;
  if (item.pageIndex > 1 && !/P\d+/i.test(base)) {
    return `${base} · P${item.pageIndex}`;
  }
  return base;
}

function buildBarInfoHtml(label: string, detail: string, compact = false): string {
  const escapedDetail = escapeHtml(detail);
  return `<div class="chat-batch-bar-info" role="status" title="${escapedDetail}">
    <span class="chat-batch-bar-count">${escapeHtml(label)}</span>
    ${compact ? "" : `<span class="chat-batch-bar-detail">${escapedDetail}</span>`}
  </div>`;
}

function buildRunningBarHtml(snapshot: BatchSummarySnapshot): string {
  const isPaused = snapshot.status === "paused";
  const hasMaxCount = snapshot.config.maxCount !== null;
  const consumedCount = getBatchConsumedCount(snapshot);
  const countText = snapshot.retryRemaining !== undefined
    ? `重试剩余 ${snapshot.retryRemaining} 项`
    : hasMaxCount
    ? `已完成 ${consumedCount}/${snapshot.config.maxCount}`
    : `已完成 ${snapshot.successCount}`;
  const metaParts = [countText];
  if (hasMaxCount && snapshot.failedCount > 0) {
    metaParts.push(`成功 ${snapshot.successCount}`);
  }
  if (snapshot.skippedCount > 0) {
    metaParts.push(`跳过 ${snapshot.skippedCount}`);
  }
  if (snapshot.failedCount > 0) {
    metaParts.push(`失败 ${snapshot.failedCount}`);
  }
  const current = snapshot.currentItem;
  const stageLabel = isPaused
    ? "已暂停"
    : current
      ? BATCH_STAGE_LABELS[current.stage]
      : "准备中";

  return `
    <div class="chat-batch-bar-row">
      <span class="chat-batch-dot ${isPaused ? "is-paused" : "is-running"}" aria-hidden="true"></span>
      ${buildBarInfoHtml(`${countText} · ${stageLabel}`, metaParts.join(" · "), true)}
      <div class="chat-batch-bar-actions">
        <button type="button" class="chat-batch-bar-btn" data-batch-bar-action="${isPaused ? "resume" : "pause"}">${isPaused ? "继续" : "暂停"}</button>
        <button type="button" class="chat-batch-bar-btn is-danger" data-batch-bar-action="stop">停止</button>
      </div>
    </div>
  `;
}

function buildSummaryBarHtml(snapshot: BatchSummarySnapshot): string {
  const stopLabel = snapshot.stopReason
    ? BATCH_STOP_REASON_LABELS[snapshot.stopReason]
    : snapshot.status === "stopped"
      ? "已停止"
      : "批量总结已完成";
  const stats = `成功 ${snapshot.successCount} · 跳过 ${snapshot.skippedCount} · 失败 ${snapshot.failedCount}`;
  const itemsHtml =
    snapshot.items.length > 0
      ? `<div class="chat-batch-summary-list" role="list">${snapshot.items
          .map((item, index) => {
            const title = formatItemTitle(item);
            const reasonHtml = item.reason
              ? `<span class="chat-batch-summary-reason">${escapeHtml(item.reason)}</span>`
              : "";
            return `
              <div class="chat-batch-summary-entry" role="listitem">
                <button type="button" class="chat-batch-summary-item" data-batch-item-index="${index}" title="${escapeHtml(title)}">
                  <span class="chat-batch-dot is-${item.outcome}" aria-hidden="true"></span>
                  <span class="chat-batch-summary-badge is-${item.outcome}">${OUTCOME_LABELS[item.outcome]}</span>
                  <span class="chat-batch-summary-item-body">
                    <span class="chat-batch-summary-title">${escapeHtml(title)}</span>
                    ${reasonHtml}
                  </span>
                </button>
                ${item.outcome === "failed" ? `<button type="button" class="chat-batch-bar-btn is-retry" data-batch-retry="${index}" aria-label="重试 ${escapeHtml(title)}">重试</button>` : ""}
              </div>
            `;
          })
          .join("")}</div>`
      : `<div class="chat-batch-summary-empty">本次未处理任何视频</div>`;

  return `
    <div class="chat-batch-bar-row">
      ${buildBarInfoHtml(stopLabel, stats)}
      <div class="chat-batch-bar-actions">
        ${snapshot.failedCount > 1 ? `<button type="button" class="chat-batch-bar-btn is-retry" data-batch-retry="all">重试失败项 (${snapshot.failedCount})</button>` : ""}
        <button type="button" class="chat-batch-bar-btn" data-batch-bar-action="dismiss">关闭</button>
      </div>
    </div>
    ${itemsHtml}
  `;
}

export function createChatBatchUi(deps: CreateChatBatchUiDeps): ChatBatchUiHandle {
  let bound = false;
  let promptDirty = false;
  let currentSnapshot: BatchSummarySnapshot | null = null;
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
    const busy = Boolean(deps.isBusy?.()) || isBatchRunning;
    startBtn.disabled = busy;
    startBtn.textContent = isBatchRunning ? "批量总结运行中" : "开始批量总结";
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
      initialFocus: getField<HTMLTextAreaElement>("prompt") ?? popoverEl,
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
    setError(null);
    syncStartButtonState();
  }

  function resetForm(): void {
    promptDirty = false;
    const promptEl = getField<HTMLTextAreaElement>("prompt");
    const maxCountEl = getField<HTMLInputElement>("maxCount");
    const stopBvidEl = getField<HTMLInputElement>("stopBvid");
    const existingSummaryPolicyEl = getField<HTMLSelectElement>("existingSummaryPolicy");
    const skipNoSubtitleEl = getField<HTMLInputElement>("skipNoSubtitle");
    if (promptEl) promptEl.value = deps.getDefaultPrompt();
    if (maxCountEl) maxCountEl.value = "";
    if (stopBvidEl) stopBvidEl.value = "";
    if (existingSummaryPolicyEl) setCustomSelectValue(existingSummaryPolicyEl, "skip");
    if (skipNoSubtitleEl) skipNoSubtitleEl.checked = false;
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
    disposePopoverFocusScope(false);
    deps.popoverEl.hidden = true;
    deps.triggerBtn?.classList.remove("is-active");
    deps.triggerBtn?.setAttribute("aria-expanded", "false");
    if (restoreFocus) {
      (deps.exitFocusTarget ?? deps.triggerBtn)?.focus({ preventScroll: true });
    }
  }

  function togglePopover(event?: Event): void {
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

  function handleFormSubmit(event: Event): void {
    event.preventDefault();
    if (currentSnapshot?.status === "running" || currentSnapshot?.status === "paused") {
      setError("批量任务运行中，请先停止。");
      return;
    }
    if (deps.isBusy?.()) {
      setError("对话生成中，请稍后再启动批量总结。");
      return;
    }
    const validation = validateBatchSummaryConfig(
      {
        prompt: getField<HTMLTextAreaElement>("prompt")?.value ?? "",
        maxCount: getField<HTMLInputElement>("maxCount")?.value ?? "",
        stopBvid: getField<HTMLInputElement>("stopBvid")?.value ?? "",
        existingSummaryPolicy: getField<HTMLSelectElement>("existingSummaryPolicy")?.value ?? "skip",
        skipNoSubtitle: getField<HTMLInputElement>("skipNoSubtitle")?.checked ?? false
      },
      deps.getDefaultPrompt()
    );
    if (!validation.ok) {
      setError(validation.error);
      return;
    }
    setError(null);
    closePopover({ restoreFocus: false });
    deps.onStart(validation.config);
  }

  function bind(): void {
    if (bound) return;
    bound = true;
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
        openFocusTarget: () => getField<HTMLTextAreaElement>("prompt"),
        onOpen: () => {
          syncFormDefaultsIfPristine();
          activatePopoverFocusScope(false);
        },
        onClose: () => {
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
        if (barAction === "pause") {
          deps.onPause();
          return;
        }
        if (barAction === "resume") {
          deps.onResume();
          return;
        }
        if (barAction === "stop") {
          deps.onStop();
          return;
        }
        if (barAction === "dismiss") {
          deps.onDismissSummary();
          return;
        }
        const retry = event.target.closest<HTMLElement>("[data-batch-retry]")?.dataset.batchRetry;
        if (retry && currentSnapshot) {
          const indices = currentSnapshot.items.flatMap((item, index) =>
            item.outcome === "failed" && (retry === "all" || retry === String(index)) ? [index] : []
          );
          if (indices.length) deps.onRetry(indices);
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

  function render(snapshot: BatchSummarySnapshot | null): void {
    currentSnapshot = snapshot;
    syncStartButtonState();
    const isActive = snapshot?.status === "running" || snapshot?.status === "paused";
    if (deps.triggerBtn) {
      deps.triggerBtn.classList.toggle("is-batch-active", isActive);
      deps.triggerBtn.dataset.batchStatus = snapshot?.status ?? "idle";
    }
    if (!deps.barEl) {
      return;
    }
    if (!snapshot || snapshot.status === "idle") {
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
    deps.barEl.innerHTML = isActive
      ? buildRunningBarHtml(snapshot)
      : buildSummaryBarHtml(snapshot);
  }

  function dispose(): void {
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
