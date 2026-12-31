import type {
  BackgroundBatchPart, BatchItemStage, BatchSummaryItem, BatchSummarySnapshot
} from "@biliscript/core/ai/batch-summary";
import { generateConversationId } from "@biliscript/core/ai/conversation";
import { buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
import { formatBiliStorageDisplayId } from "@biliscript/core/shared/site";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import type { BatchControl, BatchSelection } from "../chat/background-batch-protocol.js";
import { RECOVERY_RETENTION_MS } from "../asr/recovery-protocol.js";

type Outcome = Pick<BatchSummaryItem, "outcome" | "reason" | "conversationId">;
interface BatchWork extends BatchSelection {
  retry: boolean;
  part: BackgroundBatchPart;
  conversationId: string;
  signal: AbortSignal;
  stage(stage: BatchItemStage): Promise<void>;
  approve(message: string): Promise<boolean>;
}

export interface BatchCheckpoint extends BatchSelection {
  updatedAt?: number;
  id: string;
  parts: BackgroundBatchPart[];
  items: readonly BatchSummaryItem[];
  remaining: number[];
  retry: boolean;
  status: BatchSummarySnapshot["status"];
  active?: { conversationId: string; stage: BatchItemStage };
}

export interface QueueEffects {
  load(): Promise<BatchCheckpoint | null>;
  save(job: BatchCheckpoint | null): Promise<void>;
  saved(id: string): Promise<boolean>;
  execute(work: BatchWork): Promise<Outcome>;
  hold(run: () => Promise<void>): Promise<void>;
  publish(snapshot: BatchSummarySnapshot | null): void;
}

function partTitle(part: BackgroundBatchPart) {
  return part.title.trim() || formatBiliStorageDisplayId(part.bvid);
}

function describePart(part: BackgroundBatchPart) {
  return { title: partTitle(part), url: buildCanonicalVideoUrl(part.bvid, part.pageIndex, "bilibili") };
}

function createRun(job: BatchCheckpoint) {
  return { job, abort: new AbortController() };
}

type Run = ReturnType<typeof createRun>;

function record(job: BatchCheckpoint, result: Outcome): void {
  const index = job.remaining.shift();
  if (index === undefined || !job.parts[index]) throw new Error("批量任务缺少对应的视频。");
  const items = [...job.items];
  items[index] = { ...describePart(job.parts[index]), ...result };
  job.items = items;
  delete job.active;
  if (!job.remaining.length) job.status = "completed";
}

export function createBackgroundBatchQueue(effects: QueueEffects) {
  let current: Run | null = null;
  let worker: Run | null = null;
  let approval: { message: string; settle(value: boolean): void } | undefined;
  let notice = "";
  let loaded = false;
  let foreground = false;
  let serial = Promise.resolve();

  function snapshot(): BatchSummarySnapshot | null {
    if (!current) return null;
    const { job } = current;
    const { items, status, active, remaining } = job;
    const part = active ? job.parts[remaining[0] ?? -1] : undefined;
    const waiting = remaining.slice(active ? 1 : 0).map(i => job.parts[i] ? partTitle(job.parts[i]) : "");
    const counts = { success: 0, skipped: 0, failed: 0 };
    for (const item of items) counts[item.outcome]++;
    return {
      status, items, processedCount: items.length,
      successCount: counts.success, skippedCount: counts.skipped, failedCount: counts.failed,
      currentItem: part && active ? { ...describePart(part), stage: active.stage } : null,
      stopReason: status === "stopped" ? "user-stopped" : status === "completed"
        ? job.retry ? "retry-complete" : "queue-complete" : null,
      ...(job.retry ? { retryRemaining: remaining.length } : {}),
      background: {
        id: job.id, total: job.parts.length, waiting,
        ...(approval ? { confirmation: approval.message } : {}),
        ...(notice ? { notice } : foreground && !job.active && status === "running"
          ? { notice: "前台对话结束后继续" } : {})
      }
    };
  }

  async function persist(restoring = false): Promise<void> {
    if (current && (!restoring || !current.job.updatedAt)) current.job.updatedAt = Date.now();
    await effects.save(current?.job ?? null);
    effects.publish(snapshot());
  }

  async function restore(): Promise<void> {
    if (loaded) return;
    const job = await effects.load();
    notice = "";
    current = job ? createRun(job) : null;
    if (job && current && (job.status === "running" || job.status === "paused")) {
      if (job.updatedAt && Date.now() - job.updatedAt >= RECOVERY_RETENTION_MS) {
        current = null;
        await persist();
        loaded = true;
        return;
      }
      const active = job.active;
      if (active && active.stage !== "loading-context") {
        const saved = active.stage === "saving" && await effects.saved(active.conversationId);
        record(job, saved ? { outcome: "success", conversationId: active.conversationId } : {
          outcome: "failed", reason: "处理时中断，可能已经计费。请核对后手动重试。"
        });
      }
      delete job.active;
      if (job.remaining.length) {
        job.status = "paused";
        notice = "上次任务已暂停，继续将处理剩余视频。";
      }
      await persist(true);
    }
    loaded = true;
  }

  function transaction<T>(work: () => Promise<T>): Promise<T> {
    const next = serial.then(restore).then(work);
    serial = next.then(() => {}, () => {});
    return next;
  }

  function wake(): void {
    const run = current;
    if (foreground || worker || !run || run.job.status !== "running") return;
    worker = run;
    void effects.hold(() => processNext(run)).catch(() => {
      run.abort.abort();
      if (run !== current) return;
      delete run.job.active;
      run.job.status = "stopped";
      notice = "保存任务进度失败，已停止。请检查本机存储空间后再试。";
      effects.publish(snapshot());
    }).finally(() => {
      worker = null;
      wake();
    });
  }

  async function processNext(run: Run): Promise<void> {
    const { job } = run;
    const signal = run.abort.signal;
    const part = job.parts[job.remaining[0] ?? -1];
    if (!part) throw new Error("批量任务目录不完整。");
    const conversationId = generateConversationId();
    const started = await transaction(async () => {
      if (foreground || signal.aborted || run !== current || job.status !== "running") return false;
      job.active = { conversationId, stage: "loading-context" };
      await persist();
      return true;
    });
    if (!started) return;
    const stage = (value: BatchItemStage) => transaction(async () => {
      signal.throwIfAborted();
      job.active = { conversationId, stage: value };
      await persist();
    });
    const approve = async (message: string) => {
      return new Promise<boolean>((settle, reject) => {
        void transaction(async () => {
          signal.throwIfAborted();
          job.status = "paused";
          approval = { message, settle };
          await persist();
        }).catch(reject);
      });
    };
    const outcome = await effects.execute({
      part, config: job.config, providerId: job.providerId, model: job.model,
      conversationId, stage, approve, signal, retry: job.retry
    }).catch((error: unknown): Outcome => ({
      outcome: "failed", reason: signal.aborted ? "已停止" : getErrorMessage(error, "总结失败")
    }));
    await transaction(async () => {
      if (run !== current) return;
      approval = undefined;
      record(job, outcome);
      if (signal.aborted) job.status = "stopped";
      notice = "";
      await persist();
    });
  }

  function submit(selection: BatchSelection, parts: BackgroundBatchPart[]): Promise<void> {
    return transaction(async () => {
      if (worker || current?.job.status === "running" || current?.job.status === "paused") {
        throw new Error("已有后台批量任务，请先完成或停止。");
      }
      if (!parts.length) throw new Error("请先选择要总结的视频。");
      current = createRun({
        ...selection, id: crypto.randomUUID(), parts, items: [], retry: false,
        remaining: parts.map((_, i) => i), status: "running"
      });
      notice = "";
      try {
        await persist();
      } catch (error) {
        current = null;
        loaded = false;
        throw error;
      }
      wake();
    });
  }

  function control(command: BatchControl): Promise<void> {
    return transaction(async () => {
      if (!current || current.job.id !== command.id) throw new Error("批量任务已变更，请查看最新进度。");
      const { job, abort } = current;
      const pending = approval;
      const active = job.status === "running" || job.status === "paused";
      switch (command.action) {
        case "stop":
          if (!active) return;
          abort.abort();
          approval?.settle(false);
          approval = undefined;
          if (job.active) {
            job.status = "paused";
            notice = "正在停止…";
          } else {
            job.status = "stopped";
            notice = "";
          }
          break;
        case "pause":
          if (job.status !== "running") return;
          job.status = "paused";
          notice = job.active ? "当前项处理完成后暂停" : "";
          break;
        case "resume":
          if (abort.signal.aborted || job.status !== "paused") return;
          if (command.confirmation !== approval?.message) throw new Error("费用提示已变更，请重新确认。");
          job.status = "running";
          notice = "";
          approval = undefined;
          break;
        case "dismiss":
          if (active) return;
          current = null;
          break;
        case "retry": {
          if (active || worker) throw new Error("请在当前批量任务结束后重试。");
          const indices = Array.from(new Set(command.indices)).sort((a, b) => a - b);
          if (!indices.length || indices.some(i => !Number.isSafeInteger(i) || job.items[i]?.outcome !== "failed")) {
            throw new Error("失败项已更新，请重新选择。");
          }
          current = createRun({ ...job, id: crypto.randomUUID(), status: "running", retry: true, remaining: indices });
          notice = "";
          break;
        }
        default: command satisfies never;
      }
      try {
        await persist();
      } catch (error) {
        if (command.action === "resume") {
          job.status = "paused";
          approval = pending;
        } else if (!worker) {
          current = null;
          loaded = false;
        } else {
          effects.publish(snapshot());
        }
        throw error;
      }
      if (command.action === "resume") pending?.settle(true);
      wake();
    });
  }

  function setForeground(busy: boolean): void {
    foreground = busy;
    if (current?.job.status === "running" && !current.job.active) {
      effects.publish(snapshot());
      wake();
    }
  }

  return { submit, control, setForeground, read: () => transaction(async () => snapshot()) };
}
