import {
  BATCH_STAGE_LABELS,
  BATCH_STOP_REASON_LABELS,
  getBatchConsumedCount,
  validateBatchSummaryConfig,
  type BatchSummaryAdvanceMode,
  type BatchSummaryConfig,
  type BatchSummaryItem,
  type BatchSummarySnapshot
} from "@biliscript/core/ai/batch-summary";
import { normalizeBatchSummaryAdvanceMode } from "@biliscript/core/settings/validators";
import { ids } from "../shared/dom-ids.js";
import { escapeHtml } from "@biliscript/core/shared/string-utils";
import { isElementNode } from "../shared/cross-doc.js";
import { renderUiIcon } from "../ui/icon-registry.js";
import type { ChatSurfaceStack } from "./chat-popovers.js";

export function buildChatBatchMenuItemHtml(): string {
  return `
                    <button id="${ids.readingChatBatchBtn}" type="button" class="biliscript-reading-chat-more-item chat-batch-trigger" aria-haspopup="dialog" aria-controls="${ids.readingChatBatchPopover}" aria-expanded="false">
                      ${renderUiIcon("sparkle")}
                      <span>批量总结</span>
                      <span class="chat-batch-trigger-dot" aria-hidden="true"></span>
                    </button>`;
}

export function buildChatBatchPopoverHtml(): string {
  return `
    <div id="${ids.readingChatBatchPopover}" class="biliscript-reading-chat-batch-popover" role="dialog" aria-label="批量总结配置" hidden>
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
          <span class="chat-batch-label" id="${ids.readingChatBatchPopover}-advance-label">切换方式</span>
          <div class="chat-batch-segmented" role="radiogroup" aria-labelledby="${ids.readingChatBatchPopover}-advance-label">
            <button type="button" class="chat-batch-segment is-active" role="radio" aria-checked="true" tabindex="0" data-batch-advance-mode="manual">手动切换</button>
            <button type="button" class="chat-batch-segment" role="radio" aria-checked="false" tabindex="-1" data-batch-advance-mode="auto">自动切换</button>
          </div>
        </div>
        <div class="chat-batch-options">
          <label class="chat-batch-check">
            <input type="checkbox" data-batch-field="overwriteExisting" />
            <span>覆盖已有总结</span>
          </label>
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
  getAdvanceMode?: () => BatchSummaryAdvanceMode;
  onAdvanceModeChange?: (mode: BatchSummaryAdvanceMode) => void;
  isBusy?: () => boolean;
  onStart: (config: BatchSummaryConfig) => void;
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
  syncAdvanceMode(): void;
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
  const countText = hasMaxCount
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
  const counts = metaParts.join(" · ");
  const switching = current?.stage === "waiting-next" || current?.stage === "advancing";
  const info = switching
    ? buildBarInfoHtml(`${countText} · ${stageLabel}`, counts, true)
    : buildBarInfoHtml(counts, current?.title ? `${stageLabel} · ${current.title}` : stageLabel);

  return `
    <div class="chat-batch-bar-row">
      <span class="chat-batch-dot ${isPaused ? "is-paused" : "is-running"}" aria-hidden="true"></span>
      ${info}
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
              <button type="button" class="chat-batch-summary-item" role="listitem" data-batch-item-index="${index}" title="${escapeHtml(title)}">
                <span class="chat-batch-dot is-${item.outcome}" aria-hidden="true"></span>
                <span class="chat-batch-summary-badge is-${item.outcome}">${OUTCOME_LABELS[item.outcome]}</span>
                <span class="chat-batch-summary-item-body">
                  <span class="chat-batch-summary-title">${escapeHtml(title)}</span>
                  ${reasonHtml}
                </span>
              </button>
            `;
          })
          .join("")}</div>`
      : `<div class="chat-batch-summary-empty">本次未处理任何视频</div>`;

  return `
    <div class="chat-batch-bar-row">
      ${buildBarInfoHtml(stopLabel, stats)}
      <div class="chat-batch-bar-actions">
        <button type="button" class="chat-batch-bar-btn" data-batch-bar-action="dismiss">关闭</button>
      </div>
    </div>
    ${itemsHtml}
  `;
}

export function createChatBatchUi(deps: CreateChatBatchUiDeps): ChatBatchUiHandle {
  let bound = false;
  let promptDirty = false;
  let selectedAdvanceMode: BatchSummaryAdvanceMode = normalizeBatchSummaryAdvanceMode(
    deps.getAdvanceMode?.()
  );
  let currentSnapshot: BatchSummarySnapshot | null = null;
  const abortController = new AbortController();

  function getField<T extends HTMLInputElement | HTMLTextAreaElement>(name: string): T | null {
    return deps.popoverEl?.querySelector<T>(`[data-batch-field="${name}"]`) ?? null;
  }

  function renderAdvanceMode(mode: BatchSummaryAdvanceMode): void {
    const buttons = deps.popoverEl?.querySelectorAll<HTMLButtonElement>("[data-batch-advance-mode]");
    if (!buttons) return;
    for (const btn of buttons) {
      const isSelected = btn.dataset.batchAdvanceMode === mode;
      btn.classList.toggle("is-active", isSelected);
      btn.setAttribute("aria-checked", isSelected ? "true" : "false");
      btn.tabIndex = isSelected ? 0 : -1;
    }
  }

  function setAdvanceMode(
    rawMode: unknown,
    opts: { persist: boolean }
  ): BatchSummaryAdvanceMode {
    const mode = normalizeBatchSummaryAdvanceMode(rawMode);
    selectedAdvanceMode = mode;
    renderAdvanceMode(mode);
    if (opts.persist) {
      deps.onAdvanceModeChange?.(mode);
    }
    return mode;
  }

  function syncAdvanceMode(): void {
    setAdvanceMode(deps.getAdvanceMode?.(), { persist: false });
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

  function syncFormDefaultsIfPristine(): void {
    const promptEl = getField<HTMLTextAreaElement>("prompt");
    if (promptEl && (!promptDirty || !promptEl.value.trim())) {
      promptEl.value = deps.getDefaultPrompt();
      promptDirty = false;
    }
    syncAdvanceMode();
    setError(null);
    const startBtn = deps.popoverEl?.querySelector<HTMLButtonElement>('[data-batch-form-action="start"]');
    if (startBtn) {
      const busy =
        Boolean(deps.isBusy?.()) ||
        currentSnapshot?.status === "running" ||
        currentSnapshot?.status === "paused";
      startBtn.disabled = busy;
      startBtn.textContent =
        currentSnapshot?.status === "running" || currentSnapshot?.status === "paused"
          ? "批量总结运行中"
          : "开始批量总结";
    }
  }

  function resetForm(): void {
    promptDirty = false;
    const promptEl = getField<HTMLTextAreaElement>("prompt");
    const maxCountEl = getField<HTMLInputElement>("maxCount");
    const stopBvidEl = getField<HTMLInputElement>("stopBvid");
    const overwriteEl = getField<HTMLInputElement>("overwriteExisting");
    const skipNoSubtitleEl = getField<HTMLInputElement>("skipNoSubtitle");
    if (promptEl) promptEl.value = deps.getDefaultPrompt();
    if (maxCountEl) maxCountEl.value = "";
    if (stopBvidEl) stopBvidEl.value = "";
    if (overwriteEl) overwriteEl.checked = false;
    if (skipNoSubtitleEl) skipNoSubtitleEl.checked = false;
    setAdvanceMode("manual", { persist: true });
    setError(null);
  }

  function openPopoverFallback(): void {
    if (!deps.popoverEl) return;
    syncFormDefaultsIfPristine();
    deps.popoverEl.hidden = false;
    deps.triggerBtn?.classList.add("is-active");
    deps.triggerBtn?.setAttribute("aria-expanded", "true");
    getField<HTMLTextAreaElement>("prompt")?.focus({ preventScroll: true });
  }

  function closePopoverFallback(restoreFocus = false): void {
    if (!deps.popoverEl) return;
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
      setError("已有批量总结任务运行中，请先停止当前批次。");
      return;
    }
    if (deps.isBusy?.()) {
      setError("当前对话正在生成中，请等待完成或停止后再启动批量总结。");
      return;
    }
    const validation = validateBatchSummaryConfig(
      {
        prompt: getField<HTMLTextAreaElement>("prompt")?.value ?? "",
        maxCount: getField<HTMLInputElement>("maxCount")?.value ?? "",
        stopBvid: getField<HTMLInputElement>("stopBvid")?.value ?? "",
        overwriteExisting: getField<HTMLInputElement>("overwriteExisting")?.checked ?? false,
        skipNoSubtitle: getField<HTMLInputElement>("skipNoSubtitle")?.checked ?? false,
        advanceMode: selectedAdvanceMode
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
        const modeEl = event.target.closest<HTMLButtonElement>("[data-batch-advance-mode]");
        if (modeEl) {
          setAdvanceMode(modeEl.dataset.batchAdvanceMode, { persist: true });
          setError(null);
          return;
        }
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

    deps.popoverEl?.addEventListener(
      "keydown",
      (event) => {
        if (
          event.key !== "ArrowLeft" &&
          event.key !== "ArrowRight" &&
          event.key !== "ArrowUp" &&
          event.key !== "ArrowDown"
        ) {
          return;
        }
        if (!isElementNode(event.target)) return;
        const currentBtn = event.target.closest<HTMLButtonElement>("[data-batch-advance-mode]");
        if (!currentBtn) return;
        event.preventDefault();
        const nextMode: BatchSummaryAdvanceMode =
          selectedAdvanceMode === "manual" ? "auto" : "manual";
        setAdvanceMode(nextMode, { persist: true });
        setError(null);
        deps.popoverEl
          ?.querySelector<HTMLButtonElement>(`[data-batch-advance-mode="${nextMode}"]`)
          ?.focus({ preventScroll: true });
      },
      { signal }
    );

    syncAdvanceMode();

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
    abortController.abort();
    bound = false;
  }

  return {
    bind,
    dispose,
    render,
    syncAdvanceMode,
    togglePopover,
    closePopover
  };
}
