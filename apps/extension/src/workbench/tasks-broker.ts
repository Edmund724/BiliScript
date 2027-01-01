import { isSupportedPage } from "@biliscript/core/bilibili/video-id-shared";
import { isRecord } from "@biliscript/core/shared/record";
import { WORKBENCH_PATH } from "../shared/general-panel.js";
import { safePostMessage } from "../shared/messaging.js";
import { SIDE_PANEL_PAGE_PATH } from "../shared/side-panel-protocol.js";
import { PAGE_TASK_PORT, TASK_FEED_PORT, isPageTask, type PageTask } from "./tasks-protocol.js";

function taskSource({ sender, name }: chrome.runtime.Port) {
  if (!sender || sender.id !== chrome.runtime.id || sender.tab?.incognito) return;
  const url = sender.url?.split(/[?#]/, 1)[0];
  if (url === chrome.runtime.getURL(SIDE_PANEL_PAGE_PATH)) return "panel";
  if (sender.frameId !== 0) return;
  if (name === TASK_FEED_PORT && url === chrome.runtime.getURL(WORKBENCH_PATH)) return "workbench";
  return isSupportedPage(sender.url) ? sender.tab?.id : undefined;
}

async function focusVideo(task: PageTask | undefined) {
  const tabId = task?.tabId;
  if (!tabId) throw new Error("任务已结束。");
  const tab = await chrome.tabs.get(tabId);
  if (tab.incognito || !isSupportedPage(tab.url)) throw new Error("视频页已关闭或切换。");
  await chrome.tabs.update(tabId, { active: true });
  if (tab.windowId) await chrome.windows.update(tab.windowId, { focused: true });
}

export function createTaskBroker() {
  const tasks = new Map<string, PageTask>();
  const subscribers = new Set<chrome.runtime.Port>();
  function update(id: string, task: PageTask | null) {
    if (task?.status === "running") tasks.set(id, task);
    else tasks.delete(id);
    for (const port of subscribers) safePostMessage(port, { id, task });
  }
  return function attach(port: chrome.runtime.Port) {
    if (port.name !== PAGE_TASK_PORT && port.name !== TASK_FEED_PORT) return false;
    const source = taskSource(port);
    if (!source) {
      port.disconnect();
      return true;
    }
    if (port.name === TASK_FEED_PORT) {
      subscribers.add(port);
      port.onDisconnect.addListener(() => subscribers.delete(port));
      port.onMessage.addListener(message => {
        if (!isRecord(message) || typeof message.focus !== "string") return;
        void focusVideo(tasks.get(message.focus)).catch(() => safePostMessage(port, "focus-error"));
      });
      safePostMessage(port, "ready");
      for (const [id, task] of tasks) safePostMessage(port, { id, task });
      return true;
    }
    const id = crypto.randomUUID();
    port.onDisconnect.addListener(() => {
      if (tasks.has(id)) update(id, null);
    });
    port.onMessage.addListener(task => {
      if (!isPageTask(task)) return;
      update(id, typeof source === "number" ? { ...task, tabId: source } : task);
      if (task.status !== "running") safePostMessage(port, "finished");
    });
    safePostMessage(port, "ready");
    return true;
  };
}
