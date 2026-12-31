import {
  createBatchSummaryStateMachine, type BackgroundBatchPart, type BatchItemStage,
  type BatchSummaryItem, type BatchSummarySnapshot
} from "@biliscript/core/ai/batch-summary";
import { generateConversationId } from "@biliscript/core/ai/conversation";
import { buildCanonicalVideoUrl } from "@biliscript/core/bilibili/video-id-shared";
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

function describePart(part: BackgroundBatchPart) {
  return { ...part, url: buildCanonicalVideoUrl(part.bvid, part.pageIndex, "bilibili") };
}

function createRun(job: BatchCheckpoint) {
  const machine = createBatchSummaryStateMachine(job.config, job.items.length ? {
    items: job.items, indices: job.retry ? [...job.remaining] : []
  } : undefined);
  if (job.status === "paused") machine.pause();
  if (job.status === "completed") machine.finish(job.retry ? "retry-complete" : "queue-complete");
  if (job.status === "stopped") machine.finish("user-stopped");
  return { job, machine, abort: new AbortController() };
}

type Run = ReturnType<typeof createRun>;

function record(run: Run, result: Outcome): void {
  const { job, machine } = run;
  const index = job.remaining.shift();
  const part = index === undefined ? undefined : job.parts[index];
  if (!part) throw new Error("批量任务缺少对应的分 P。");
  machine.recordOutcome({ ...result, video: describePart(part) });
  delete job.active;
  if (!job.remaining.length) machine.finish(job.retry ? "retry-complete" : "queue-complete");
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
    const { machine, job } = current;
    const state = machine.getSnapshot();
    const waiting = job.remaining.slice(job.active ? 1 : 0).map(i => job.parts[i]?.title ?? "");
    return {
      ...state,
      config: { ...state.config, prompt: "" },
      currentItem: job.active ? state.currentItem : null,
      background: {
        id: job.id, total: job.parts.length, waiting,
        ...(approval ? { confirmation: approval.message } : {}),
        ...(notice ? { notice } : foreground && !job.active && state.status === "running"
          ? { notice: "前台对话结束后继续" } : {})
      }
    };
  }

  async function persist(restoring = false): Promise<void> {
    const view = snapshot();
    if (current && view) {
      if (!restoring || !current.job.updatedAt) current.job.updatedAt = Date.now();
      current.job.items = view.items;
      current.job.status = view.status;
    }
    await effects.save(current?.job ?? null);
    effects.publish(view);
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
        record(current, saved ? { outcome: "success", conversationId: active.conversationId } : {
          outcome: "failed", reason: "处理时中断，可能已经计费。请核对后手动重试。"
        });
      }
      delete job.active;
      if (job.remaining.length) {
        current.machine.pause();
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
      run.machine.finish("user-stopped");
      run.job.status = "stopped";
      notice = "保存任务进度失败，已停止。请检查本机存储空间后再试。";
      effects.publish(snapshot());
    }).finally(() => {
      worker = null;
      wake();
    });
  }

  async function processNext(run: Run): Promise<void> {
    const { job, machine } = run;
    const signal = run.abort.signal;
    const part = job.parts[job.remaining[0] ?? -1];
    if (!part) throw new Error("批量任务目录不完整。");
    const conversationId = generateConversationId();
    const started = await transaction(async () => {
      if (foreground || signal.aborted || run !== current || job.status !== "running") return false;
      job.active = { conversationId, stage: "loading-context" };
      machine.beginVideo(describePart(part));
      await persist();
      return true;
    });
    if (!started) return;
    const stage = (value: BatchItemStage) => transaction(async () => {
      signal.throwIfAborted();
      job.active = { conversationId, stage: value };
      machine.setStage(value);
      await persist();
    });
    const approve = async (message: string) => {
      return new Promise<boolean>((settle, reject) => {
        void transaction(async () => {
          signal.throwIfAborted();
          machine.pause();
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
      record(run, outcome);
      if (signal.aborted) machine.finish("user-stopped");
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
      const { job, machine, abort } = current;
      const pending = approval;
      const active = job.status === "running" || job.status === "paused";
      switch (command.action) {
        case "stop":
          if (!active) return;
          abort.abort();
          approval?.settle(false);
          approval = undefined;
          if (job.active) {
            machine.pause();
            notice = "正在停止…";
          } else {
            machine.finish("user-stopped");
            notice = "";
          }
          break;
        case "pause":
          if (!machine.pause()) return;
          notice = job.active ? "当前项处理完成后暂停" : "";
          break;
        case "resume":
          if (abort.signal.aborted || job.status !== "paused") return;
          if (command.confirmation !== approval?.message) throw new Error("费用提示已变更，请重新确认。");
          machine.resume();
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
          machine.pause();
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
