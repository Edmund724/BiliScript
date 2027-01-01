import {
  BATCH_OUTCOME_LABELS,
  BATCH_STATUS_LABELS,
  formatBatchCounts,
  formatBatchProgress,
  formatBatchStage,
  formatBatchStopLabel,
  resolveBatchActionLabel,
  type BatchSummarySnapshot
} from "@biliscript/core/ai/batch-summary";
import { buildCanonicalVideoUrl, buildReaderModeUrl, isSupportedPage } from "@biliscript/core/bilibili/video-id-shared";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { renderUiIcon } from "@biliscript/reader/ui/icon-registry";
import { listAsrRecoveries, watchAsrRecoveries, type AsrRecoveryTask } from "../asr/recovery.js";
import { createBackgroundBatchMonitor } from "../reader/chat/background-batch-client.js";
import { watchPageTasks } from "./tasks-feed.js";
import type { PageTask } from "./tasks-protocol.js";

type TaskDotTone = "running" | "warning" | "success" | "failed" | "idle";
type BatchConfirmState = "stop" | "retry" | null;

const pageStatus = {
  running: "进行中", completed: "已完成", stopped: "已停止", partial: "部分完成", failed: "失败"
};

const pageTone: Record<PageTask["status"], TaskDotTone> = {
  running: "running", completed: "success", stopped: "idle", partial: "warning", failed: "failed"
};

function node<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function button(label: string, click: () => void, className = "wb-task-btn") {
  const el = node("button", className, label);
  el.type = "button";
  el.onclick = click;
  return el;
}

function dot(tone: TaskDotTone) {
  const el = node("span", `wb-task-dot is-${tone}`);
  el.setAttribute("aria-hidden", "true");
  return el;
}

function iconNode(svg: string, className: string) {
  const wrap = node("span", className);
  wrap.setAttribute("aria-hidden", "true");
  wrap.innerHTML = svg;
  return wrap;
}

function readerLink(title: string, url: string, className = "") {
  if (!isSupportedPage(url)) return node("span", className, title);
  const link = node("a", className, title);
  link.href = buildReaderModeUrl(url);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function progressBar(label: string) {
  const track = node("div", "wb-task-progress");
  track.setAttribute("role", "progressbar");
  track.setAttribute("aria-label", label);
  track.setAttribute("aria-valuemin", "0");
  track.hidden = true;
  const fill = node("span", "wb-task-progress-fill");
  track.append(fill);
  const update = (value: number, total: number, tone: TaskDotTone = "running") => {
    track.hidden = total <= 0;
    if (total <= 0) return;
    const clamped = Math.max(0, Math.min(value, total));
    track.setAttribute("aria-valuemax", String(total));
    track.setAttribute("aria-valuenow", String(clamped));
    fill.style.width = `${Math.round((clamped / total) * 100)}%`;
    track.dataset.tone = tone;
  };
  return { track, update };
}

function taskRow(title: string, initialTone: TaskDotTone = "idle") {
  const row = node("article", "wb-task-card");
  const header = node("header", "wb-task-head");
  const titleGroup = node("div", "wb-task-title-group");
  const statusDot = dot(initialTone);
  const status = node("span", "wb-task-status");
  const counter = node("span", "wb-task-counter");
  const detail = node("p", "wb-task-detail");
  const progress = progressBar(title);
  const foot = node("footer", "wb-task-foot");
  const actions = node("div", "wb-task-actions");
  titleGroup.append(statusDot, node("strong", "wb-task-name", title), status);
  header.append(titleGroup, counter);
  foot.append(actions);
  row.append(header, detail, progress.track, foot);
  const setTone = (tone: TaskDotTone) => {
    statusDot.className = `wb-task-dot is-${tone}`;
  };
  return { row, status, counter, detail, progress, foot, actions, setTone };
}

function batchDotTone(snapshot: BatchSummarySnapshot): TaskDotTone {
  if (snapshot.background.confirmation) return "warning";
  if (snapshot.status === "running") return "running";
  if (snapshot.status === "paused") return "idle";
  if (snapshot.failedCount > 0 || snapshot.status === "stopped") return "failed";
  return "success";
}

function buildConfirmStrip(
  kind: Exclude<BatchConfirmState, null>,
  failedCount: number,
  onCancel: () => void,
  onConfirm: () => void
) {
  const isStop = kind === "stop";
  const strip = node("div", isStop ? "wb-task-confirm is-danger" : "wb-task-confirm");
  strip.setAttribute("role", "region");
  strip.setAttribute("aria-label", isStop ? "确认停止批量总结" : "确认重试失败项");
  const message = node(
    "p",
    "wb-task-confirm-text",
    isStop
      ? "停止批量总结？已保存的总结会保留，在途请求可能已计费。"
      : `重试 ${failedCount} 个失败项？将沿用原模型、提示词和覆盖策略，转写或总结可能再次计费。`
  );
  const btns = node("div", "wb-task-confirm-actions");
  btns.append(
    button("取消", onCancel),
    button(isStop ? "确认停止" : "确认重试", onConfirm, isStop ? "wb-task-btn is-confirm-danger" : "wb-task-btn is-confirm-accent")
  );
  strip.append(message, btns);
  return strip;
}

function batchRow(
  snapshot: BatchSummarySnapshot,
  expanded: boolean,
  pendingConfirm: BatchConfirmState,
  callbacks: {
    control: ReturnType<typeof createBackgroundBatchMonitor>["control"];
    openConversation: (conversationId: string) => void;
    onToggleDetails: (next: boolean) => void;
    onConfirmChange: (next: BatchConfirmState) => void;
  }
) {
  const { status, currentItem, background, retryRemaining } = snapshot;
  const active = status === "running" || status === "paused";
  const tone = batchDotTone(snapshot);
  const { row, status: stage, counter, detail, progress, foot, actions } = taskRow("批量总结", tone);
  stage.textContent = background.confirmation ? "等待确认" : BATCH_STATUS_LABELS[status];
  counter.textContent = formatBatchProgress(snapshot);

  detail.remove();
  const body = node("div", "wb-task-body");
  const stageText = active ? formatBatchStage(snapshot) : formatBatchStopLabel(snapshot);
  const stageLine = node("div", tone === "warning" ? "wb-task-stage is-warning" : "wb-task-stage", stageText);
  body.append(stageLine);
  if (active && currentItem?.title) {
    body.append(node("p", "wb-task-video", currentItem.title));
  }
  row.insertBefore(body, progress.track);

  if (background.notice) {
    const notice = node("p", "wb-task-notice", background.notice);
    notice.setAttribute("role", "status");
    row.insertBefore(notice, progress.track);
  }
  if (background.confirmation) {
    const confirmNote = node("p", "wb-task-notice is-warning", background.confirmation);
    confirmNote.setAttribute("role", "status");
    row.insertBefore(confirmNote, progress.track);
  }

  if (!retryRemaining) {
    progress.update(snapshot.processedCount, background.total, tone);
  }

  const toggle = node("button", "wb-task-summary-toggle");
  toggle.type = "button";
  toggle.setAttribute("aria-expanded", String(expanded));
  const summaryLabel = node("span", "", formatBatchCounts(snapshot, true));
  const chevron = iconNode(renderUiIcon("chevronDown", { size: 14 }), expanded ? "wb-task-chevron is-open" : "wb-task-chevron");
  toggle.append(summaryLabel, chevron);
  foot.insertBefore(toggle, actions);

  if (active) {
    const actionLabel = resolveBatchActionLabel(snapshot);
    actions.append(button(
      actionLabel,
      () => callbacks.control(status === "running" ? "pause" : "resume"),
      background.confirmation ? "wb-task-btn is-accent" : "wb-task-btn"
    ));
    actions.append(button("停止", () => callbacks.onConfirmChange("stop"), "wb-task-btn is-danger"));
  } else {
    if (snapshot.failedCount) {
      actions.append(button("重试失败项", () => callbacks.onConfirmChange("retry"), "wb-task-btn is-accent"));
    }
    actions.append(button("移除记录", () => callbacks.control("dismiss")));
  }

  const validConfirm = pendingConfirm === "stop" && active
    ? "stop"
    : pendingConfirm === "retry" && !active && snapshot.failedCount > 0
      ? "retry"
      : null;

  if (validConfirm) {
    const failedIndices = snapshot.items.flatMap((item, i) => item.outcome === "failed" ? [i] : []);
    row.append(buildConfirmStrip(
      validConfirm,
      failedIndices.length,
      () => callbacks.onConfirmChange(null),
      () => {
        callbacks.onConfirmChange(null);
        if (validConfirm === "stop") callbacks.control("stop");
        else if (failedIndices.length) callbacks.control("retry", failedIndices);
      }
    ));
  }

  const listWrap = node("div", "wb-task-details");
  listWrap.hidden = !expanded;
  const list = node("ol", "wb-task-items");
  for (const item of snapshot.items) {
    const line = node("li", "wb-task-item");
    const itemBody = node("div", "wb-task-item-body");
    itemBody.append(readerLink(item.title, item.url, "wb-task-item-title"));
    if (item.reason) {
      itemBody.append(node("span", "wb-task-item-reason", item.reason));
    }
    const outcomeTone: TaskDotTone = item.outcome === "skipped" ? "idle" : item.outcome;
    line.append(dot(outcomeTone), node("span", `wb-task-item-badge is-${item.outcome}`, BATCH_OUTCOME_LABELS[item.outcome]), itemBody);
    if (item.conversationId) {
      const conversationId = item.conversationId;
      line.append(button("查看总结", () => callbacks.openConversation(conversationId), "wb-task-btn is-inline"));
    }
    list.append(line);
  }
  for (const title of background.waiting) {
    const line = node("li", "wb-task-item is-waiting");
    const itemBody = node("div", "wb-task-item-body");
    itemBody.append(node("span", "wb-task-item-title", title));
    line.append(dot("idle"), node("span", "wb-task-item-badge", "排队"), itemBody);
    list.append(line);
  }
  if (!list.childElementCount) {
    listWrap.append(node("p", "wb-task-empty-items", "本次未处理任何视频"));
  } else {
    listWrap.append(list);
  }
  row.append(listWrap);

  toggle.onclick = () => {
    const next = Boolean(listWrap.hidden);
    listWrap.hidden = !next;
    toggle.setAttribute("aria-expanded", String(next));
    chevron.classList.toggle("is-open", next);
    callbacks.onToggleDetails(next);
  };

  return row;
}

function partTitle({ title, pageIndex }: Pick<PageTask, "title" | "pageIndex">) {
  return (title || "未命名视频") + (pageIndex > 1 ? " · P" + pageIndex : "");
}

function recoveryRow(task: AsrRecoveryTask) {
  const { row, status, detail, actions } = taskRow("语音转写", "warning");
  status.textContent = "未完成";
  detail.textContent = partTitle(task) + " · 已保存 " + task.completedChunks + " 片";
  actions.append(readerLink("去字幕页处理", buildCanonicalVideoUrl(task.bvid, task.pageIndex, task.site), "wb-task-btn is-accent"));
  return row;
}

export function mountTasks(
  root: HTMLElement,
  onCount: (count: number) => void,
  openConversation: (conversationId: string) => void
): () => void {
  const view = node("div", "wb-tasks");
  const notice = node("p", "wb-tasks-notice");
  notice.setAttribute("role", "status");
  const batch = node("section", "wb-tasks-section");
  const running = node("section", "wb-tasks-section");
  const unfinished = node("section", "wb-tasks-section");
  const finished = node("section", "wb-tasks-section");
  const empty = node("p", "wb-tasks-empty", "暂无任务");
  view.append(notice, batch, running, unfinished, finished, empty);
  root.replaceChildren(view);
  let disposed = false;
  let activeBatch = false;
  let batchId: string | undefined;
  let batchExpanded = false;
  let batchConfirm: BatchConfirmState = null;
  let latestBatchSnapshot: BatchSummarySnapshot | null = null;
  let recheck: number | undefined;
  let version = 0;

  function refresh() {
    const count = running.childElementCount + Number(activeBatch);
    empty.hidden = Boolean(batch.childElementCount || running.childElementCount || unfinished.childElementCount ||
      finished.childElementCount || notice.textContent);
    onCount(count);
  }
  function warn(message: string) {
    if (disposed) return;
    notice.textContent = message;
    refresh();
  }
  function renderBatch(snapshot: BatchSummarySnapshot | null) {
    if (disposed) return;
    const nextId = snapshot?.background.id;
    if (batchId !== nextId) {
      batchExpanded = false;
      batchConfirm = null;
    }
    latestBatchSnapshot = snapshot;
    batchId = nextId;
    activeBatch = snapshot?.status === "running" || snapshot?.status === "paused";
    if (batchConfirm === "stop" && !activeBatch) batchConfirm = null;
    if (batchConfirm === "retry" && (activeBatch || !snapshot?.failedCount)) batchConfirm = null;
    batch.replaceChildren();
    if (snapshot) {
      const item = batchRow(snapshot, batchExpanded, batchConfirm, {
        control: (action, indices) => {
          if (!disposed && monitor.snapshot() === snapshot) monitor.control(action, indices);
        },
        openConversation,
        onToggleDetails: next => { batchExpanded = next; },
        onConfirmChange: next => {
          batchConfirm = next;
          renderBatch(latestBatchSnapshot);
        }
      });
      batch.append(item);
    }
    notice.textContent = "";
    refresh();
  }

  const monitor = createBackgroundBatchMonitor({
    render: renderBatch,
    notice: warn
  });
  const unsubscribe = monitor.subscribe();
  const pages = new Map<string, ReturnType<typeof taskRow>>();
  const feed = watchPageTasks((id, task) => {
    const previous = pages.get(id);
    if (!task) {
      previous?.row.remove();
      pages.delete(id);
      refresh();
      return;
    }
    const { done, total, failed, status, tabId } = task;
    const tone = pageTone[status];
    const item = previous ?? taskRow(task.kind === "translation" ? "字幕翻译" : "语音转写", tone);
    if (!previous) {
      pages.set(id, item);
      running.append(item.row);
      if (tabId) item.actions.append(button("返回视频", () => feed.focus(id)));
    }
    item.setTone(tone);
    item.status.textContent = pageStatus[status];
    item.counter.textContent = total ? `${done} / ${total}` : "";
    item.detail.textContent = partTitle(task) + (total ? " · " + done + " / " + total + " 片" : done ? " · 已处理 " + done + " 片" : "") +
      (failed ? " · 失败 " + failed + " 片" : "");
    item.progress.update(done + failed, total, tone);
    if (status !== "running") {
      pages.delete(id);
      item.actions.replaceChildren(button("移除记录", () => {
        item.row.remove();
        refresh();
      }));
      finished.prepend(item.row);
    }
    refresh();
  }, () => warn("无法切换到原视频，请检查标签页是否仍然打开。"));
  async function readRecoveries() {
    const ticket = ++version;
    window.clearTimeout(recheck);
    try {
      const tasks = await listAsrRecoveries({ pagesOnly: true });
      if (disposed || ticket !== version) return;
      unfinished.replaceChildren(...tasks.filter(task => !task.busy).map(recoveryRow));
      if (tasks.some(task => task.busy)) recheck = window.setTimeout(readRecoveries, 90_000);
      refresh();
    } catch (error) {
      if (ticket === version) warn(getErrorMessage(error, "无法读取转写进度，请重新打开任务页。"));
    }
  }
  const unwatch = watchAsrRecoveries(readRecoveries);
  void readRecoveries();
  refresh();
  return () => {
    disposed = true;
    window.clearTimeout(recheck);
    unsubscribe();
    unwatch();
    feed.dispose();
    view.remove();
  };
}
