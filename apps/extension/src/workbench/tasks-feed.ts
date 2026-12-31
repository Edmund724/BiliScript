import { isSupportedPage } from "@biliscript/core/bilibili/video-id-shared";
import { isRecord } from "@biliscript/core/shared/record";
import { consumeRuntimeLastError } from "../shared/messaging.js";
import { SIDE_PANEL_PAGE_PATH } from "../shared/side-panel-protocol.js";
import { PAGE_TASK_QUERY, PAGE_TASK_READY, type PageTask } from "./tasks-publisher.js";

function isPageTask(input: unknown): input is PageTask {
  if (!isRecord(input) || (input.kind !== "translation" && input.kind !== "transcription")) return false;
  return typeof input.title === "string" && Number.isSafeInteger(input.pageIndex) &&
    (input.tabId === undefined || Number.isSafeInteger(input.tabId)) &&
    [input.done, input.total, input.failed].every(v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0) &&
    (input.status === "running" || input.status === "completed" || input.status === "partial" ||
      input.status === "failed" || input.status === "stopped");
}

export function watchPageTasks(update: (id: string, task: PageTask | null) => void) {
  const subscriptions = new Map<string, () => void>();
  let disposed = false;
  function subscribe(message: unknown, sender: chrome.runtime.MessageSender) {
    if (sender.id !== chrome.runtime.id || sender.tab?.incognito || !isRecord(message) || message.type !== PAGE_TASK_READY) return;
    const name = message.name;
    if (typeof name !== "string" || !name.startsWith(PAGE_TASK_READY + ":") || subscriptions.has(name)) return;
    const url = sender.url ?? "";
    const panel = url.split(/[?#]/, 1)[0] === chrome.runtime.getURL(SIDE_PANEL_PAGE_PATH);
    const tabId = sender.tab?.id;
    let port: chrome.runtime.Port;
    if (panel) port = chrome.runtime.connect({ name });
    else if (tabId && sender.frameId === 0 && isSupportedPage(url)) port = chrome.tabs.connect(tabId, { name, frameId: 0 });
    else return;
    const close = () => {
      clearTimeout(timeout);
      subscriptions.delete(name);
      port.disconnect();
    };
    const timeout = setTimeout(close, 2000);
    subscriptions.set(name, close);
    port.onMessage.addListener(raw => {
      if (disposed || !subscriptions.has(name) || !isPageTask(raw)) return;
      clearTimeout(timeout);
      if (raw.status !== "running") close();
      update(name, panel || !tabId ? raw : { ...raw, tabId });
    });
    port.onDisconnect.addListener(() => {
      consumeRuntimeLastError();
      clearTimeout(timeout);
      if (subscriptions.delete(name)) update(name, null);
    });
  }
  chrome.runtime.onMessage.addListener(subscribe);
  void chrome.runtime.sendMessage({ type: PAGE_TASK_QUERY }).catch(() => {});
  void chrome.tabs.query({ url: ["https://www.bilibili.com/*", "https://www.youtube.com/*"] }).then(tabs => {
    if (disposed) return;
    for (const tab of tabs) {
      if (tab.id && !tab.incognito && isSupportedPage(tab.url)) {
        void chrome.tabs.sendMessage(tab.id, { type: PAGE_TASK_QUERY }, { frameId: 0 }).catch(() => {});
      }
    }
  });
  return () => {
    disposed = true;
    chrome.runtime.onMessage.removeListener(subscribe);
    for (const close of subscriptions.values()) close();
  };
}
