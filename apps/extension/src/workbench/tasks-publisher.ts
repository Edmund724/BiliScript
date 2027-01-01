import { getSidePanelBridgeRuntime } from "../shared/side-panel-runtime-hooks.js";
import { connectTaskPort } from "./tasks-client.js";
import { PAGE_TASK_PORT, type PageTask, type PageTaskResult } from "./tasks-protocol.js";

export type { PageTaskResult } from "./tasks-protocol.js";

export function publishPageTask(kind: PageTask["kind"], clip: Pick<PageTask, "title" | "pageIndex">) {
  if (!globalThis.chrome?.runtime?.id || chrome.extension?.inIncognitoContext) return;
  const tabId = getSidePanelBridgeRuntime()?.tabId;
  const task: PageTask = {
    kind, title: clip.title, pageIndex: clip.pageIndex, ...(tabId ? { tabId } : {}),
    done: 0, total: 0, failed: 0, status: "running"
  };
  const channel = connectTaskPort(PAGE_TASK_PORT, message => {
    if (message === "ready") channel.send(task);
    if (message === "finished") channel.dispose();
  });
  return {
    progress(done: number, total: number, failed: number) {
      Object.assign(task, { done, total, failed });
      channel.send(task);
    },
    finish(status: PageTaskResult) {
      task.status = status;
      channel.send(task);
    }
  };
}
