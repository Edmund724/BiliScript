import type { BackgroundBatchPart, BatchDirectoryHost, BatchSummarySnapshot } from "@biliscript/core/ai/batch-summary";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { BACKGROUND_BATCH_KEY, BACKGROUND_BATCH_PORT, partKey, isBatchEvent, type BatchCommand } from "../../chat/background-batch-protocol.js";
import { sendRuntimeMessagePromise } from "../../shared/messaging.js";
import { watchStorageKeys } from "../../shared/watch-storage-keys.js";
import { openOffscreenPort, type OffscreenPortConnection } from "../../core/offscreen-port-client.js";

interface ClientOptions {
  getBatchVideo: BatchDirectoryHost["getBatchVideo"];
  model(): { providerId: string; model: string };
  render(snapshot: BatchSummarySnapshot | null): void;
  notice(text: string): void;
}

export function createBackgroundBatchClient(options: ClientOptions) {
  let opening: Promise<OffscreenPortConnection> | undefined;
  let generation = 0;
  let seq = 0;
  let latest: BatchSummarySnapshot | null = null;
  const pending = new Map<number, {
    resolve(parts?: BackgroundBatchPart[]): void;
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
    pending.delete(event.requestId);
    if (event.error) request.reject(new Error(event.error));
    else request.resolve(event.parts);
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

  async function request(command: BatchCommand, signal?: AbortSignal): Promise<BackgroundBatchPart[] | undefined> {
    const port = await connect();
    signal?.throwIfAborted();
    const requestId = ++seq;
    const cancel = () => {
      port.postMessage({ action: "cancel-directory", requestId: ++seq });
      pending.get(requestId)?.reject(new DOMException("已取消", "AbortError"));
    };
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      return await new Promise<BackgroundBatchPart[] | undefined>((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
        if (!port.postMessage({ ...command, requestId })) reject(new Error("无法连接后台，请重新打开文摘。"));
      });
    } finally {
      pending.delete(requestId);
      signal?.removeEventListener("abort", cancel);
    }
  }

  const directory: BatchDirectoryHost = {
    getBatchVideo: options.getBatchVideo,
    async loadDirectory(source, signal) {
      return await request({ action: "directory", source }, signal) ?? [];
    },
    async onStartBackground(config, parts) {
      const { providerId, model } = options.model();
      await request({ action: "start", config, keys: parts.map(partKey), providerId, model });
    }
  };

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

  return { directory, subscribe, control, snapshot: () => latest };
}
