import type { FrameReader } from "./engine.js";
import type { OcrModel } from "./engine-recognizer.js";
import type { Reading, Region } from "@biliscript/core/subtitle/ocr-region";

export interface OcrFrame {
  frame: VideoFrame;
  area: Region | null;
  change: boolean;
}

interface PendingFrame extends OcrFrame {
  receive: (lines: Reading[]) => void;
  timer: number;
}

export function createOcrWorkers(
  model: OcrModel,
  signal: AbortSignal,
  serial: FrameReader,
  onWorkerCreated?: () => void
) {
  const workers = new Set<Worker>();
  const pending = new Map<Worker, PendingFrame>();
  let wake: (() => void) | undefined;

  function stop() {
    for (const worker of workers) worker.terminate();
    workers.clear();
    for (const job of pending.values()) clearTimeout(job.timer);
    wake?.();
  }

  function dispose() {
    signal.removeEventListener("abort", dispose);
    stop();
    for (const job of pending.values()) job.frame.close();
    pending.clear();
  }

  function start() {
    const worker = new Worker(chrome.runtime.getURL("entry/ocr-worker.js"), { type: "module" });
    workers.add(worker);
    worker.onerror = worker.onmessageerror = stop;
    worker.onmessage = ({ data }: MessageEvent<Reading[] | null>) => {
      const job = pending.get(worker);
      if (!workers.has(worker)) return;
      if (!job || !data) return stop();
      clearTimeout(job.timer);
      pending.delete(worker);
      job.frame.close();
      job.receive(data);
      wake?.();
    };
    worker.postMessage(model);
    try {
      onWorkerCreated?.();
    } catch {
    }
  }

  signal.addEventListener("abort", dispose, { once: true });
  try {
    start();
    if (__BILISCRIPT_TARGET__ === "firefox") start();
  } catch {
    stop();
  }

  async function waitForCapacity(limit: number) {
    while (workers.size && pending.size >= limit) {
      await new Promise<void>(resolve => { wake = resolve; });
      wake = undefined;
    }
    signal.throwIfAborted();
  }

  async function flush() {
    await waitForCapacity(1);
    for (const [worker, job] of pending) {
      pending.delete(worker);
      try {
        await serial(job.frame, job.area, job.change, job.receive);
      } finally {
        job.frame.close();
      }
    }
  }

  const submit: FrameReader = async (frame, area, change, receive) => {
    await waitForCapacity(workers.size);
    for (const worker of workers) {
      if (pending.has(worker)) continue;
      let copy: VideoFrame | undefined;
      let backup: VideoFrame | undefined;
      try {
        copy = frame.clone();
        backup = frame.clone();
        worker.postMessage({ frame: copy, area, change } satisfies OcrFrame, [copy]);
        pending.set(worker, { frame: backup, area, change, receive, timer: window.setTimeout(stop, 30_000) });
        return;
      } catch {
        copy?.close();
        backup?.close();
        stop();
        break;
      }
    }
    await flush();
    await serial(frame, area, change, receive);
  };

  return { submit, flush, dispose };
}
