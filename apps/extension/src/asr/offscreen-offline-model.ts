import { hasHostPermissionFromOffscreen } from "../core/host-permissions.js";
import {
  resolveOffscreenPortContext,
  type OffscreenPortContextInput
} from "../core/offscreen-port-context.js";
import type { OffscreenPortContext } from "../core/offscreen-port-protocol.js";
import {
  createOfflineModelDownloader,
  type OfflineModelDownloader
} from "./offline-model-downloader.js";
import {
  resolveOfflineModelId,
  type OfflineAsrBackend,
  type OfflineAsrModelPortEvent,
  type OfflineAsrModelResponse,
  type OfflineModelStatusSnapshot,
  type OffscreenOfflineAsrModelMessage
} from "./offline-model-protocol.js";
import {
  getOfflineModelSourcePermissionOrigins,
  listOfflineModelSpecs,
  type OfflineModelSourceId,
  type OfflineModelSpec
} from "./offline-model-registry.js";
import { createOfflineModelStore, type OfflineModelStore } from "./offline-model-store.js";

export interface OffscreenOfflineModelRuntimeDeps {
  readonly withTask: <T>(run: () => Promise<T>, options?: { keepalive?: boolean }) => Promise<T>;
  readonly store?: OfflineModelStore;
  readonly downloader?: OfflineModelDownloader;
  readonly getActiveBackend?: (modelId: string) => OfflineAsrBackend | null;
  readonly getRuntimeInfo?: (modelId: string) => { threads: number; crossOriginIsolated: boolean } | null;
  readonly onDeleteModel?: (modelId: string) => Promise<void> | void;
}

export interface OffscreenOfflineModelRuntime {
  handleMessage(message: OffscreenOfflineAsrModelMessage): Promise<OfflineAsrModelResponse>;
  attachProgressPort(input: OffscreenPortContextInput): void;
  notifyStatusUpdated(modelId?: string): Promise<void>;
}

async function checkAllSourceOriginsGranted(
  spec: OfflineModelSpec,
  sourceId: OfflineModelSourceId
): Promise<boolean> {
  const origins = getOfflineModelSourcePermissionOrigins(spec, sourceId);
  for (const origin of origins) {
    const granted = await hasHostPermissionFromOffscreen(origin);
    if (!granted) {
      return false;
    }
  }
  return true;
}

export function createOffscreenOfflineModelRuntime(
  deps: OffscreenOfflineModelRuntimeDeps
): OffscreenOfflineModelRuntime {
  const downloader =
    deps.downloader ??
    createOfflineModelDownloader({
      store: deps.store ?? createOfflineModelStore(),
      hasSourcePermission: checkAllSourceOriginsGranted
    });

  const progressPorts = new Map<chrome.runtime.Port, OffscreenPortContext<unknown>>();

  function decorateSnapshot(snapshot: OfflineModelStatusSnapshot): OfflineModelStatusSnapshot {
    const activeBackend = deps.getActiveBackend ? deps.getActiveBackend(snapshot.modelId) : null;
    const runtimeInfo = deps.getRuntimeInfo ? deps.getRuntimeInfo(snapshot.modelId) : null;
    return {
      ...snapshot,
      activeBackend,
      ...(runtimeInfo
        ? {
            wasmThreads: runtimeInfo.threads,
            crossOriginIsolated: runtimeInfo.crossOriginIsolated
          }
        : {})
    };
  }

  function broadcastSnapshot(snapshot: OfflineModelStatusSnapshot): void {
    const payload: OfflineAsrModelPortEvent = {
      type: "status",
      status: decorateSnapshot(snapshot)
    };
    for (const ctx of [...progressPorts.values()]) {
      ctx.post(payload);
    }
  }

  downloader.subscribe((status) => {
    broadcastSnapshot(status);
  });

  return {
    async handleMessage(message: OffscreenOfflineAsrModelMessage): Promise<OfflineAsrModelResponse> {
      const modelId = resolveOfflineModelId(message.modelId);
      switch (message.op) {
        case "status": {
          const status = await downloader.getStatus(modelId);
          return { ok: true, status: decorateSnapshot(status) };
        }
        case "download": {
          const started = downloader.startDownload({
            modelId,
            ...(message.sourceId !== undefined ? { sourceId: message.sourceId } : {}),
            ...(message.allowFallback !== undefined ? { allowFallback: message.allowFallback } : {})
          });
          void deps.withTask(async () => {
            await started.done;
          }, { keepalive: true });
          return { ok: true, status: decorateSnapshot(started.initialStatus) };
        }
        case "cancel": {
          const status = await downloader.cancel(modelId);
          return { ok: true, status: decorateSnapshot(status) };
        }
        case "delete": {
          if (deps.onDeleteModel) {
            await deps.onDeleteModel(modelId);
          }
          const status = await downloader.deleteModel(modelId);
          return { ok: true, status: decorateSnapshot(status) };
        }
        default: {
          const _exhaustive: never = message.op;
          return { ok: false, error: `不支持的离线模型操作：${String(_exhaustive)}` };
        }
      }
    },

    attachProgressPort(input: OffscreenPortContextInput): void {
      const ctx = resolveOffscreenPortContext(input);
      const { port } = ctx;
      progressPorts.set(port, ctx);
      ctx.onCleanup(() => {
        if (progressPorts.get(port) === ctx) {
          progressPorts.delete(port);
        }
      });
      for (const { id } of listOfflineModelSpecs()) {
        void downloader.getStatus(id).then((status) => {
          if (progressPorts.get(port) === ctx && ctx.isConnected()) {
            ctx.post({ type: "status", status: decorateSnapshot(status) });
          }
        }).catch(() => {});
      }
    },

    async notifyStatusUpdated(modelId?: string): Promise<void> {
      try {
        const status = await downloader.getStatus(resolveOfflineModelId(modelId));
        broadcastSnapshot(status);
      } catch {
      }
    }
  };
}
