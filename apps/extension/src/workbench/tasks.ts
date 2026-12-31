import { BATCH_STAGE_LABELS, type BatchSummarySnapshot } from "@biliscript/core/ai/batch-summary";
import { buildCanonicalVideoUrl, buildReaderModeUrl, isSupportedPage } from "@biliscript/core/bilibili/video-id-shared";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { listAsrRecoveries, watchAsrRecoveries, type AsrRecoveryTask } from "../asr/recovery.js";
import { createBackgroundBatchMonitor } from "../reader/chat/background-batch-client.js";
import { watchPageTasks } from "./tasks-feed.js";
import type { PageTask } from "./tasks-publisher.js";

const pageStatus = {
  running: "进行中", completed: "已完成", stopped: "已停止", partial: "部分完成", failed: "失败"
};
const batchStatus = { running: "进行中", completed: "已完成", stopped: "已停止", paused: "已暂停" };

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = "") {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}

function button(label: string, click: () => void) {
  const el = node("button", label);
  el.type = "button";
  el.onclick = click;
  return el;
}

function readerLink(title: string, url: string) {
  if (!isSupportedPage(url)) return node("span", title);
  const link = node("a", title);
  link.href = buildReaderModeUrl(url);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function taskRow(title: string) {
  const row = node("article");
  const header = node("header");
  const status = node("span");
  const detail = node("p");
  const progress = node("progress");
  progress.hidden = true;
  progress.setAttribute("aria-label", title);
  const actions = node("footer");
  header.append(node("strong", title), status);
  row.append(header, detail, progress, actions);
  const showProgress = (value: number, total: number) => {
    progress.hidden = total <= 0;
    if (total > 0) {
      progress.max = total;
      progress.value = value;
    }
  };
  return { row, status, detail, showProgress, actions };
}

function batchRow(
  snapshot: BatchSummarySnapshot,
  control: ReturnType<typeof createBackgroundBatchMonitor>["control"],
  openConversation: (conversationId: string) => void
) {
  const { status, currentItem, background, retryRemaining } = snapshot;
  const { row, status: stage, detail, showProgress, actions } = taskRow("批量总结");
  stage.textContent = background.confirmation ? "等待确认" : batchStatus[status];
  const summary = retryRemaining ? "重试剩余 " + retryRemaining + " 项"
    : snapshot.processedCount + " / " + background.total + " 项";
  detail.textContent = currentItem ? summary + " · " + BATCH_STAGE_LABELS[currentItem.stage] + " · " + currentItem.title : summary;
  if (!retryRemaining) showProgress(snapshot.processedCount, background.total);
  if (background.notice) row.insertBefore(node("p", background.notice), actions);
  if (background.confirmation) row.insertBefore(node("p", background.confirmation), actions);
  if (status === "running" || status === "paused") {
    if (status === "running") actions.append(button("暂停", () => control("pause")));
    else actions.append(button(background.confirmation ? "确认费用并继续" : "继续", () => control("resume")));
    actions.append(button("停止", () => {
      if (window.confirm("停止批量总结？已保存的总结会保留，在途请求可能已计费。")) control("stop");
    }));
  } else {
    if (snapshot.failedCount) {
      const failed = snapshot.items.flatMap((item, i) => item.outcome === "failed" ? [i] : []);
      actions.append(button("重试失败项", () => {
        if (window.confirm("重试 " + failed.length + " 个失败项？请先核对用量，重复请求可能再次计费。")) control("retry", failed);
      }));
    }
    actions.append(button("移除记录", () => control("dismiss")));
  }
  const details = node("details");
  const receipts = "成功 " + snapshot.successCount + " · 跳过 " + snapshot.skippedCount + " · 失败 " + snapshot.failedCount;
  details.append(node("summary", receipts + " · 排队 " + background.waiting.length));
  const list = node("ol");
  for (const item of snapshot.items) {
    const label = { success: "成功", failed: "失败", skipped: "跳过" }[item.outcome];
    const line = node("li");
    const { conversationId } = item;
    line.append(readerLink(item.title, item.url), " · " + (item.reason || label));
    if (conversationId) line.append(button("查看总结", () => openConversation(conversationId)));
    list.append(line);
  }
  for (const title of background.waiting) list.append(node("li", title + " · 排队中"));
  details.append(list);
  row.append(details);
  return { row, details };
}

async function focusVideo(tabId: number) {
  const tab = await chrome.tabs.get(tabId);
  if (tab.incognito || !isSupportedPage(tab.url)) throw new Error("视频页已关闭或切换。");
  await chrome.tabs.update(tabId, { active: true });
  if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
}

function partTitle({ title, pageIndex }: Pick<PageTask, "title" | "pageIndex">) {
  return (title || "未命名视频") + (pageIndex > 1 ? " · P" + pageIndex : "");
}

function recoveryRow(task: AsrRecoveryTask) {
  const { row, status, detail, actions } = taskRow("语音转写");
  status.textContent = "未完成";
  detail.textContent = partTitle(task) + " · 已保存 " + task.completedChunks + " 片";
  actions.append(readerLink("去字幕页处理", buildCanonicalVideoUrl(task.bvid, task.pageIndex, task.site)));
  return row;
}

export function mountTasks(
  root: HTMLElement,
  onCount: (count: number) => void,
  openConversation: (conversationId: string) => void
): () => void {
  const view = node("div");
  view.className = "wb-tasks";
  const notice = node("p");
  notice.setAttribute("role", "status");
  const batch = node("section");
  const running = node("section");
  const unfinished = node("section");
  const finished = node("section");
  const empty = node("p", "暂无任务");
  view.append(notice, batch, running, unfinished, finished, empty);
  root.replaceChildren(view);
  let disposed = false;
  let activeBatch = false;
  let batchId: string | undefined;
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
  const monitor = createBackgroundBatchMonitor({
    render(snapshot) {
      if (disposed) return;
      const expanded = batchId === snapshot?.background.id && batch.querySelector("details")?.open;
      activeBatch = snapshot?.status === "running" || snapshot?.status === "paused";
      batchId = snapshot?.background.id;
      batch.replaceChildren();
      if (snapshot) {
        const item = batchRow(snapshot, (action, indices) => {
          if (!disposed && monitor.snapshot() === snapshot) monitor.control(action, indices);
        }, openConversation);
        item.details.open = Boolean(expanded);
        batch.append(item.row);
      }
      notice.textContent = "";
      refresh();
    },
    notice: warn
  });
  const unsubscribe = monitor.subscribe();
  const pages = new Map<string, ReturnType<typeof taskRow>>();
  const stopPages = watchPageTasks((id, task) => {
    const previous = pages.get(id);
    if (!task) {
      previous?.row.remove();
      pages.delete(id);
      refresh();
      return;
    }
    const { done, total, failed, status, tabId } = task;
    const item = previous ?? taskRow(task.kind === "translation" ? "字幕翻译" : "语音转写");
    if (!previous) {
      pages.set(id, item);
      running.append(item.row);
      if (tabId) item.actions.append(button("返回视频", () => {
        void focusVideo(tabId).catch(() => warn("无法切换到原视频，请检查标签页是否仍然打开。"));
      }));
    }
    item.status.textContent = pageStatus[status];
    item.detail.textContent = partTitle(task) + (total ? " · " + done + " / " + total + " 片" : done ? " · 已处理 " + done + " 片" : "") +
      (failed ? " · 失败 " + failed + " 片" : "");
    item.showProgress(done + failed, total);
    if (status !== "running") {
      pages.delete(id);
      item.actions.replaceChildren(button("移除记录", () => {
        item.row.remove();
        refresh();
      }));
      finished.prepend(item.row);
    }
    refresh();
  });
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
      if (ticket === version) warn(getErrorMessage(error, "无法读取转写进度，请重新打开工作台。"));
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
    stopPages();
    view.remove();
  };
}
