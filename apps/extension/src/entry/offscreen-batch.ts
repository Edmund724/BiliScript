import {
  expandBiliDirectoryEntry, fetchBiliPartDirectory, withPartTransport, type BiliDirectorySource
} from "@biliscript/core/bilibili/part-directory";
import { validateBatchSummaryConfig, type BackgroundBatchPart } from "@biliscript/core/ai/batch-summary";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { isRecord } from "@biliscript/core/shared/record";
import { bgFetchJson } from "../bilibili/bg-transport.js";
import { BACKGROUND_BATCH_KEY as JOB_KEY, partKey, type BatchEvent, type BatchRequest } from "../chat/background-batch-protocol.js";
import type { OffscreenPortContext } from "../core/offscreen-port-protocol.js";
import { sendRuntimeMessagePromise } from "../shared/messaging.js";
import { createBackgroundBatchQueue, type BatchCheckpoint } from "./background-batch-queue.js";
import type { AttachOffscreenChatPortDeps } from "./offscreen-chat-port.js";
import type { LinkedVideoTranscriber } from "./offscreen-linked-video.js";
import type { OffscreenLifetime } from "./offscreen-lifecycle.js";

function isCheckpoint(value: unknown): value is BatchCheckpoint {
  return isRecord(value) && typeof value.id === "string" && isRecord(value.config) &&
    typeof value.providerId === "string" && typeof value.model === "string" &&
    Array.isArray(value.parts) && Array.isArray(value.items) && Array.isArray(value.remaining) &&
    ["paused", "running", "completed", "stopped"].includes(String(value.status));
}

async function loadDirectory(source: BiliDirectorySource, signal: AbortSignal): Promise<BackgroundBatchPart[]> {
  if (!source || !["video", "season", "series"].includes(source.kind)) throw new Error("请选择有效的视频目录。");
  const { entries } = await fetchBiliPartDirectory(bgFetchJson, source, signal);
  const parts = new Map<string, BackgroundBatchPart>();
  await withPartTransport(bgFetchJson, signal, async get => {
    for (const entry of entries) {
      signal.throwIfAborted();
      if (entry.blocked && !("cid" in entry)) continue;
      for (const part of await expandBiliDirectoryEntry(get, entry)) {
        parts.set(partKey(part), { ...part, title: part.title.slice(0, 200) });
      }
    }
  });
  if (!parts.size) throw new Error("目录里没有可处理的视频，请检查访问权限。");
  const all = Array.from(parts.values());
  const { findBatchSummaries } = await import("./offscreen-batch-item.js");
  const existing = await findBatchSummaries(all, signal);
  return all.map(part => {
    const id = existing.get(partKey(part));
    return id ? { ...part, existingSummaryId: id } : part;
  });
}

export function createBatchHost(
  lifetime: OffscreenLifetime,
  chat: AttachOffscreenChatPortDeps,
  transcribe: LinkedVideoTranscriber
) {
  const clients = new Set<OffscreenPortContext<unknown>>();
  const queue = createBackgroundBatchQueue({
    async load() {
      const response = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "get-store-meta", key: JOB_KEY });
      if (!response?.ok || !("metaValue" in response)) throw new Error("无法读取后台任务，请重新打开文摘。");
      return isCheckpoint(response.metaValue) ? response.metaValue : null;
    },
    async save(job) {
      const response = await sendRuntimeMessagePromise(job
        ? { type: "subtitle-cache", op: "put-store-meta", key: JOB_KEY, metaValue: job }
        : { type: "subtitle-cache", op: "delete-store-meta", key: JOB_KEY });
      if (!response?.ok) throw new Error("无法保存后台任务，请检查本机存储空间。");
    },
    async saved(id) {
      const response = await sendRuntimeMessagePromise({ type: "subtitle-cache", op: "get-conversation", id });
      if (!response?.ok || !("conversation" in response)) throw new Error("无法核对总结，请重新打开文摘。");
      return response.conversation?.id === id;
    },
    async execute(work) {
      const { runBackgroundItem } = await import("./offscreen-batch-item.js");
      return runBackgroundItem({ ...work, chat, transcribe });
    },
    hold: run => lifetime.withTask(run, { keepalive: true }),
    publish(snapshot) {
      for (const client of clients) client.post({ type: "snapshot", snapshot } satisfies BatchEvent);
    }
  });

  function connect(ctx: OffscreenPortContext<unknown>) {
    let directory: BackgroundBatchPart[] = [];
    let fetch: AbortController | null = null;
    const post = (event: BatchEvent) => ctx.post(event);
    ctx.onCleanup(() => {
      clients.delete(ctx);
      fetch?.abort();
    });
    async function handle(request: BatchRequest): Promise<BackgroundBatchPart[] | undefined> {
      switch (request.action) {
        case "watch":
          clients.add(ctx);
          post({ type: "snapshot", snapshot: await queue.read() });
          break;
        case "directory": {
          fetch?.abort();
          directory = [];
          fetch = new AbortController();
          const { signal } = fetch;
          const parts = await loadDirectory(request.source, signal);
          signal.throwIfAborted();
          directory = parts;
          return parts;
        }
        case "cancel-directory":
          fetch?.abort();
          break;
        case "start": {
          const { providerId, model } = request;
          if (!providerId?.trim() || !model?.trim()) throw new Error("请先在对话中选择可用的模型。");
          const result = validateBatchSummaryConfig({ ...request.config, maxCount: null, stopBvid: null });
          if (!result.ok) throw new Error(result.error);
          const selection = new Set(request.keys);
          const selected = directory.filter(part => !part.blocked && selection.has(partKey(part)));
          if (!selection.size || selected.length !== selection.size) throw new Error("视频目录已变更，请重新选择。");
          await queue.submit({ providerId, model, config: result.config }, selected);
          break;
        }
        case "pause": case "resume": case "stop": case "dismiss": case "retry":
          await queue.control(request);
          break;
        default: request satisfies never;
      }
      return undefined;
    }
    return (request: BatchRequest) => {
      const { requestId } = request;
      void handle(request).then(parts => post({ type: "reply", requestId, ...(parts ? { parts } : {}) }),
        error => post({ type: "reply", requestId, error: getErrorMessage(error) }));
    };
  }
  return { connect, setForeground: queue.setForeground };
}
