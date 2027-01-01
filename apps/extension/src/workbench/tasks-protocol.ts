import { isRecord } from "@biliscript/core/shared/record";

export const PAGE_TASK_PORT = "page-task";
export const TASK_FEED_PORT = "task-feed";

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

export function isPageTask(input: unknown): input is PageTask {
  if (!isRecord(input) || (input.kind !== "translation" && input.kind !== "transcription")) return false;
  return typeof input.title === "string" && Number.isSafeInteger(input.pageIndex) &&
    (input.tabId === undefined || Number.isSafeInteger(input.tabId)) &&
    [input.done, input.total, input.failed].every(v => typeof v === "number" && Number.isSafeInteger(v) && v >= 0) &&
    (input.status === "running" || input.status === "completed" || input.status === "partial" ||
      input.status === "failed" || input.status === "stopped");
}
