import { safePostMessage } from "../shared/messaging.js";
import { WORKBENCH_PATH } from "../shared/general-panel.js";
import { isRecord } from "@biliscript/core/shared/record";
import { getSidePanelBridgeRuntime } from "../shared/side-panel-runtime-hooks.js";

export const PAGE_TASK_QUERY = "workbench-tasks-query";
export const PAGE_TASK_READY = "workbench-task-ready";

export type PageTaskResult = "completed" | "partial" | "stopped" | "failed";

export interface PageTask {
  kind: "translation" | "transcription";
  title: string;
  pageIndex: number;
  tabId?: number;
  done: number;
  total: number;
  failed: number;
  status: "running" | PageTaskResult;
}

function fromWorkbench(sender?: chrome.runtime.MessageSender): boolean {
  return sender?.id === chrome.runtime.id && sender?.frameId === 0 && !sender.tab?.incognito &&
    sender.url?.split(/[?#]/, 1)[0] === chrome.runtime.getURL(WORKBENCH_PATH);
}

export function publishPageTask(kind: PageTask["kind"], clip: Pick<PageTask, "title" | "pageIndex">) {
  const runtime = globalThis.chrome?.runtime;
  if (!runtime?.id || !runtime.onConnect || !runtime.onMessage || chrome.extension?.inIncognitoContext) return;
  const name = PAGE_TASK_READY + ":" + crypto.randomUUID();
  const tabId = getSidePanelBridgeRuntime()?.tabId;
  const task: PageTask = {
    kind, title: clip.title, pageIndex: clip.pageIndex, ...(tabId ? { tabId } : {}),
    done: 0, total: 0, failed: 0, status: "running"
  };
  const ports = new Set<chrome.runtime.Port>();
  const announce = async () => runtime.sendMessage({ type: PAGE_TASK_READY, name });
  const query = (message: unknown, sender: chrome.runtime.MessageSender) => {
    if (isRecord(message) && message.type === PAGE_TASK_QUERY && fromWorkbench(sender)) void announce().catch(() => {});
  };
  const connect = (port: chrome.runtime.Port) => {
    if (port.name !== name || !fromWorkbench(port.sender)) return;
    ports.add(port);
    port.onDisconnect.addListener(() => ports.delete(port));
    safePostMessage(port, task);
  };
  runtime.onMessage.addListener(query);
  runtime.onConnect.addListener(connect);
  void announce().catch(() => {});

  return {
    progress(done: number, total: number, failed: number) {
      Object.assign(task, { done, total, failed });
      for (const port of ports) safePostMessage(port, task);
    },
    finish(status: PageTaskResult) {
      runtime.onMessage.removeListener(query);
      runtime.onConnect.removeListener(connect);
      for (const port of ports) safePostMessage(port, { ...task, status });
      ports.clear();
    }
  };
}
