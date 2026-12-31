import type { BackgroundBatchPart, BatchDirectoryHost, BatchSummaryConfig, BatchSummarySnapshot } from "@biliscript/core/ai/batch-summary";
import type { CollectionsQueryInput } from "@biliscript/core/bilibili/collections-api";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import {
  BACKGROUND_BATCH_KEY, BACKGROUND_BATCH_PORT, partKey, isBatchEvent, type BatchCommand, type BatchResult,
  type CollectionExportFormat, type CollectionExportResult
} from "../../chat/background-batch-protocol.js";
import { sendRuntimeMessagePromise } from "../../shared/messaging.js";
import { watchStorageKeys } from "../../shared/watch-storage-keys.js";
import { openOffscreenPort, type OffscreenPortConnection } from "../../core/offscreen-port-client.js";

interface ClientOptions {
  getBatchVideo: BatchDirectoryHost["getBatchVideo"];
  model(): { providerId: string; model: string };
  render(snapshot: BatchSummarySnapshot | null): void;
  notice(text: string): void;
}

type MonitorOptions = Pick<ClientOptions, "render" | "notice">;

function createBatchConnection(options: MonitorOptions) {
  let opening: Promise<OffscreenPortConnection> | undefined;
  let generation = 0;
  let seq = 0;
  let latest: BatchSummarySnapshot | null = null;
  const pending = new Map<number, {
    resolve(result?: BatchResult): void;
    chunks?: string[][];
    reject(error: Error): void;
  }>();

  function receive(event: unknown): void {
    if (!isBatchEvent(event)) return;
    if (event.type === "snapshot") {
      latest = event.snapshot;
      options.render(latest);
      return;
    }
    const request = pending.get(event.requestId);
    if (!request) return;
    if (event.type === "file") {
      if (request.chunks) (request.chunks[event.index] ??= []).push(event.content);
      return;
    }
    pending.delete(event.requestId);
    if (event.error) request.reject(new Error(event.error));
    else request.resolve(event.result);
  }

  function close(): void {
    generation++;
    const previous = opening;
    opening = undefined;
    void previous?.then(port => port.close(), () => {});
    for (const request of pending.values()) request.reject(new Error("批量任务连接已断开，请重新打开文摘查看进度。"));
    pending.clear();
    latest = null;
  }

  function connect(): Promise<OffscreenPortConnection> {
    if (opening) return opening;
    const epoch = generation;
    opening = openOffscreenPort({ name: BACKGROUND_BATCH_PORT, policy: "stateful" }).then(port => {
      if (epoch !== generation) {
        port.close();
        throw new Error("批量任务视图已关闭。");
      }
      port.onMessage(receive);
      port.onDisconnect(() => {
        if (epoch !== generation) return;
        const interrupted = latest?.status === "running" || latest?.status === "paused";
        close();
        options.render(null);
        if (interrupted) options.notice("后台连接已断开，请重新打开文摘核对进度。");
      });
      const requestId = ++seq;
      pending.set(requestId, { resolve() {}, reject: error => {
        if (epoch === generation) options.notice(error.message);
      } });
      port.postMessage({ action: "watch", requestId });
      return port;
    }).catch((error: unknown) => {
      if (epoch === generation) opening = undefined;
      throw error;
    });
    return opening;
  }

  async function request(command: BatchCommand, signal?: AbortSignal, chunks?: string[][]): Promise<BatchResult | undefined> {
    const port = await connect();
    signal?.throwIfAborted();
    const requestId = ++seq;
    const cancel = () => {
      port.postMessage({ action: "cancel", target: requestId, requestId: ++seq });
      pending.get(requestId)?.reject(new DOMException("已取消", "AbortError"));
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await new Promise<BatchResult | undefined>((resolve, reject) => {
        pending.set(requestId, { resolve, reject, ...(chunks ? { chunks } : {}) });
        if (!port.postMessage({ ...command, requestId })) reject(new Error("无法连接后台，请重新打开文摘。"));
      });
    } finally {
      pending.delete(requestId);
      signal?.removeEventListener("abort", cancel);
    }
  }

  function control(action: "stop" | "dismiss" | "pause" | "resume" | "retry", indices?: number[]): void {
    const background = latest?.background;
    if (!background) return;
    const { id, confirmation } = background;
    const operation: BatchCommand = action === "retry" ? { action, id, indices: indices ?? [] }
      : action === "resume" && confirmation ? { action, id, confirmation } : { action, id };
    void request(operation).catch(error => options.notice(getErrorMessage(error)));
  }

  function subscribe(): () => void {
    const epoch = generation;
    const watch = () => void connect().catch(() => options.notice("后台连接失败，请重新打开文摘核对进度。"));
    const unwatch = watchStorageKeys(changes => {
      if (changes[BACKGROUND_BATCH_KEY]?.newValue) watch();
    }, { local: [BACKGROUND_BATCH_KEY] });
    void sendRuntimeMessagePromise({ type: "subtitle-cache", op: "get-store-meta", key: BACKGROUND_BATCH_KEY })
      .then(response => {
        if (epoch === generation && response?.ok && "metaValue" in response && response.metaValue) watch();
      }).catch(() => {});
    return () => {
      unwatch();
      close();
    };
  }

  return { request, monitor: { subscribe, control, snapshot: () => latest } };
}

export function createBackgroundBatchMonitor(options: MonitorOptions) {
  return createBatchConnection(options).monitor;
}

export function createBackgroundBatchClient(options: ClientOptions) {
  const { request, monitor } = createBatchConnection(options);

  async function queryCollections(input: CollectionsQueryInput, signal: AbortSignal) {
    const result = await request({ action: "collections", input }, signal);
    if (!result || !("collections" in result)) throw new Error("读取片单失败，请重试。");
    return result.collections;
  }

  async function loadParts(command: Extract<BatchCommand, { action: "directory" | "selection" }>, signal: AbortSignal) {
    const result = await request(command, signal);
    if (!result || !("parts" in result)) throw new Error("读取视频目录失败，请重试。");
    return result;
  }

  function loadSelection(bvids: string[], signal: AbortSignal) {
    return loadParts({ action: "selection", bvids }, signal);
  }

  async function exportSelection(
    keys: string[], format: CollectionExportFormat, signal: AbortSignal
  ): Promise<CollectionExportResult> {
    const chunks: string[][] = [];
    const result = await request({ action: "export", keys, format }, signal, chunks);
    if (!result || !("exported" in result)) throw new Error("导出失败，请重试。");
    const files = result.exported.map(({ name, length }, index) => {
      const content = chunks[index]?.join("") ?? "";
      if (content.length !== length) throw new Error("未收到完整的导出文件，请重试。");
      return { name, content };
    });
    return { files, failures: result.failures };
  }

  async function startSelection(
    config: BatchSummaryConfig, parts: BackgroundBatchPart[], { providerId, model }: ReturnType<ClientOptions["model"]>
  ) {
    await request({ action: "start", config, keys: parts.map(partKey), providerId, model });
  }

  const directory: BatchDirectoryHost = {
    getBatchVideo: options.getBatchVideo,
    async loadDirectory(source, signal) {
      return (await loadParts({ action: "directory", source }, signal)).parts;
    },
    onStartBackground: (config, parts) => startSelection(config, parts, options.model())
  };

  return { directory, queryCollections, loadSelection, startSelection, exportSelection, ...monitor };
}
