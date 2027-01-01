import { isRecord } from "@biliscript/core/shared/record";
import { connectTaskPort } from "./tasks-client.js";
import { TASK_FEED_PORT, isPageTask, type PageTask } from "./tasks-protocol.js";

export function watchPageTasks(update: (id: string, task: PageTask | null) => void, focusFailed: () => void) {
  const running = new Set<string>();
  const channel = connectTaskPort(TASK_FEED_PORT, message => {
    if (message === "focus-error") return focusFailed();
    if (!isRecord(message) || typeof message.id !== "string") return;
    const { id, task } = message;
    if (task !== null && !isPageTask(task)) return;
    if (task?.status === "running") running.add(id);
    else running.delete(id);
    update(id, task);
  }, () => {
    for (const id of running) update(id, null);
    running.clear();
  });
  return {
    focus: (id: string) => channel.send({ focus: id }),
    dispose: channel.dispose
  };
}
