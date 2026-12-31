import {
  expandBiliDirectoryEntry, fetchBiliPartDirectory, withPartTransport, type BiliDirectorySource
} from "@biliscript/core/bilibili/part-directory";
import { queryBiliCollections } from "@biliscript/core/bilibili/collections-api";
import { validateBatchSummaryConfig, type BackgroundBatchPart } from "@biliscript/core/ai/batch-summary";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { isBiliEpisodeStorageKey } from "@biliscript/core/shared/site";
import { isRecord } from "@biliscript/core/shared/record";
import { bgFetchJson } from "../bilibili/bg-transport.js";
import {
  BACKGROUND_BATCH_KEY as JOB_KEY, partKey, type BatchEvent, type BatchRequest, type BatchResult,
  type CollectionSelection
} from "../chat/background-batch-protocol.js";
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

type DirectoryRequest = Extract<BatchRequest, { action: "directory" | "selection" }>;

async function loadDirectory(request: DirectoryRequest, signal: AbortSignal): Promise<CollectionSelection> {
  const parts = new Map<string, BackgroundBatchPart>();
  const failures: CollectionSelection["failures"] = [];
  await withPartTransport(bgFetchJson, signal, async get => {
    async function append(source: BiliDirectorySource) {
      const { entries, videoTitle } = await fetchBiliPartDirectory(get, source);
      for (const entry of entries) {
        signal.throwIfAborted();
        if (entry.blocked && !("cid" in entry)) continue;
        for (const part of await expandBiliDirectoryEntry(get, entry)) {
          parts.set(partKey(part), {
            ...part, title: part.title.slice(0, 200),
            ...(videoTitle ? { videoTitle: videoTitle.slice(0, 200) } : {})
          });
        }
      }
    }
    if (request.action === "directory") {
      await append(request.source);
      if (!parts.size) throw new Error("目录里没有可处理的视频，请检查访问权限。");
      return;
    }
    for (const bvid of new Set(request.bvids)) {
      try {
        await append({ kind: "video", bvid });
      } catch (error) {
        signal.throwIfAborted();
        failures.push({ bvid, reason: getErrorMessage(error) });
      }
    }
  });
  const all = Array.from(parts.values());
  if (!all.length) return { parts: [], failures };
  const { findBatchSummaries } = await import("./offscreen-batch-item.js");
  const existing = await findBatchSummaries(all, signal);
  return {
    parts: all.map(part => {
      const id = existing.get(partKey(part));
      return id ? { ...part, existingSummaryId: id } : part;
    }),
    failures
  };
}

function selectParts(directory: BackgroundBatchPart[], keys: string[]) {
  const selection = new Set(keys);
  const selected = directory.filter(part => !part.blocked && selection.has(partKey(part)));
  if (!selection.size || selected.length !== selection.size) throw new Error("视频目录已变更，请重新选择。");
  return selected;
}

const EXPORT_CHUNK_CHARS = 512 * 1024;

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
    const active = new Map<number, AbortController>();
    let directoryRequest: number | undefined;
    const post = (event: BatchEvent) => ctx.post(event);
    ctx.onCleanup(() => {
      clients.delete(ctx);
      for (const controller of active.values()) controller.abort();
      active.clear();
    });

    function run(requestId: number, work: (signal: AbortSignal) => Promise<BatchResult>) {
      const controller = new AbortController();
      active.set(requestId, controller);
      return lifetime.withTask(() => work(controller.signal), { keepalive: true })
        .finally(() => active.delete(requestId));
    }

    async function handle(request: BatchRequest): Promise<BatchResult | undefined> {
      switch (request.action) {
        case "watch":
          clients.add(ctx);
          post({ type: "snapshot", snapshot: await queue.read() });
          break;
        case "collections":
          return run(request.requestId, async signal => ({
            collections: await withPartTransport(bgFetchJson, signal, get => queryBiliCollections(get, request.input))
          }));
        case "directory": case "selection":
          if (directoryRequest !== undefined) active.get(directoryRequest)?.abort();
          directoryRequest = request.requestId;
          directory = [];
          return run(request.requestId, async signal => {
            const result = await loadDirectory(request, signal);
            signal.throwIfAborted();
            directory = result.parts;
            return result;
          });
        case "cancel":
          active.get(request.target)?.abort();
          break;
        case "export": {
          const selected = selectParts(directory, request.keys);
          if (selected.some(part => isBiliEpisodeStorageKey(part.bvid))) throw new Error("课程不支持片单导出。");
          return run(request.requestId, async signal => {
            const { exportCollectionParts } = await import("./offscreen-collection-export.js");
            const { files, failures } = await exportCollectionParts(selected, request.format, signal);
            signal.throwIfAborted();
            const exported = files.map(({ name, content }, index) => {
              for (let offset = 0; offset < content.length; offset += EXPORT_CHUNK_CHARS) {
                if (!post({
                  type: "file", requestId: request.requestId, index,
                  content: content.slice(offset, offset + EXPORT_CHUNK_CHARS)
                })) throw new Error("导出文件传输中断，请重试。");
              }
              return { name, length: content.length };
            });
            return { exported, failures };
          });
        }
        case "start": {
          const { providerId, model } = request;
          if (!providerId?.trim() || !model?.trim()) throw new Error("请先在对话中选择可用的模型。");
          const config = validateBatchSummaryConfig(request.config);
          const selected = selectParts(directory, request.keys);
          await queue.submit({ providerId, model, config }, selected);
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
      void handle(request).then(result => post({ type: "reply", requestId, ...(result ? { result } : {}) }),
        error => post({ type: "reply", requestId, error: getErrorMessage(error) }));
    };
  }
  return { connect, setForeground: queue.setForeground };
}
