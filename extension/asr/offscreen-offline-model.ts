import { hasHostPermissionFromOffscreen } from "../core/host-permissions.js";
import { consumeRuntimeLastError, safePostMessage } from "../shared/messaging.js";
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
  type OfflineModelSourceId,
  type OfflineModelSpec
} from "./offline-model-registry.js";
import { createOfflineModelStore, type OfflineModelStore } from "./offline-model-store.js";

export interface OffscreenOfflineModelRuntimeDeps {
  readonly withTask: <T>(run: () => Promise<T>, options?: { heavy?: boolean }) => Promise<T>;
  readonly store?: OfflineModelStore;
  readonly downloader?: OfflineModelDownloader;
  readonly getActiveBackend?: (modelId: string) => OfflineAsrBackend | null;
  readonly onDeleteModel?: (modelId: string) => Promise<void> | void;
  readonly onForceWasmChanged?: (modelId: string, forceWasm: boolean) => Promise<void> | void;
  readonly initialForceWasm?: boolean;
}

export interface OffscreenOfflineModelRuntime {
  handleMessage(message: OffscreenOfflineAsrModelMessage): Promise<OfflineAsrModelResponse>;
  attachProgressPort(port: chrome.runtime.Port): void;
  getForceWasm(): boolean;
  setForceWasmState(forceWasm: boolean): void;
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

  const progressPorts = new Set<chrome.runtime.Port>();
  let forceWasm = Boolean(deps.initialForceWasm);

  function decorateSnapshot(snapshot: OfflineModelStatusSnapshot): OfflineModelStatusSnapshot {
    const activeBackend = deps.getActiveBackend ? deps.getActiveBackend(snapshot.modelId) : null;
    return {
      ...snapshot,
      activeBackend,
      forceWasm
    };
  }

  function broadcastSnapshot(snapshot: OfflineModelStatusSnapshot): void {
    const payload: OfflineAsrModelPortEvent = {
      type: "status",
      status: decorateSnapshot(snapshot)
    };
    for (const port of progressPorts) {
      safePostMessage(port, payload);
    }
  }

  downloader.subscribe((status) => {
    broadcastSnapshot(status);
  });

  async function syncForceWasm(modelId: string, nextForceWasm: boolean): Promise<void> {
    if (forceWasm === nextForceWasm) {
      return;
    }
    forceWasm = nextForceWasm;
    if (deps.onForceWasmChanged) {
      await deps.onForceWasmChanged(modelId, nextForceWasm);
    }
  }

  return {
    async handleMessage(message: OffscreenOfflineAsrModelMessage): Promise<OfflineAsrModelResponse> {
      const modelId = resolveOfflineModelId(message.modelId);
      if (message.forceWasm !== undefined && message.op !== "set-force-wasm") {
        await syncForceWasm(modelId, message.forceWasm);
      }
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
          }, { heavy: true });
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
        case "set-force-wasm": {
          const nextForceWasm = Boolean(message.forceWasm);
          forceWasm = nextForceWasm;
          if (deps.onForceWasmChanged) {
            await deps.onForceWasmChanged(modelId, nextForceWasm);
          }
          const status = await downloader.getStatus(modelId);
          const decorated = decorateSnapshot(status);
          broadcastSnapshot(status);
          return { ok: true, status: decorated };
        }
        default: {
          const _exhaustive: never = message.op;
          return { ok: false, error: `不支持的离线模型操作：${String(_exhaustive)}` };
        }
      }
    },

    attachProgressPort(port: chrome.runtime.Port): void {
      progressPorts.add(port);
      port.onDisconnect.addListener(() => {
        consumeRuntimeLastError();
        progressPorts.delete(port);
      });
      void downloader
        .getStatus()
        .then((status) => {
          if (progressPorts.has(port)) {
            safePostMessage(port, { type: "status", status: decorateSnapshot(status) });
          }
        })
        .catch(() => {});
    },

    getForceWasm(): boolean {
      return forceWasm;
    },

    setForceWasmState(nextForceWasm: boolean): void {
      forceWasm = Boolean(nextForceWasm);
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
