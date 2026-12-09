import { hasHostPermissionFromOffscreen } from "../core/host-permissions.js";
import { consumeRuntimeLastError, safePostMessage } from "../shared/messaging.js";
import {
  createOfflineModelDownloader,
  type OfflineModelDownloader
} from "./offline-model-downloader.js";
import {
  resolveOfflineModelId,
  type OfflineAsrModelPortEvent,
  type OfflineAsrModelResponse,
  type OffscreenOfflineAsrModelMessage
} from "./offline-model-protocol.js";
import {
  getOfflineModelSourcePermissionOrigins,
  type OfflineModelSourceId,
  type OfflineModelSpec
} from "./offline-model-registry.js";
import { createOfflineModelStore } from "./offline-model-store.js";

export interface OffscreenOfflineModelRuntimeDeps {
  readonly withTask: <T>(run: () => Promise<T>, options?: { heavy?: boolean }) => Promise<T>;
  readonly downloader?: OfflineModelDownloader;
}

export interface OffscreenOfflineModelRuntime {
  handleMessage(message: OffscreenOfflineAsrModelMessage): Promise<OfflineAsrModelResponse>;
  attachProgressPort(port: chrome.runtime.Port): void;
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
      store: createOfflineModelStore(),
      hasSourcePermission: checkAllSourceOriginsGranted
    });

  const progressPorts = new Set<chrome.runtime.Port>();

  downloader.subscribe((status) => {
    const payload: OfflineAsrModelPortEvent = { type: "status", status };
    for (const port of progressPorts) {
      safePostMessage(port, payload);
    }
  });

  return {
    async handleMessage(message: OffscreenOfflineAsrModelMessage): Promise<OfflineAsrModelResponse> {
      const modelId = resolveOfflineModelId(message.modelId);
      switch (message.op) {
        case "status": {
          const status = await downloader.getStatus(modelId);
          return { ok: true, status };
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
          return { ok: true, status: started.initialStatus };
        }
        case "cancel": {
          const status = await downloader.cancel(modelId);
          return { ok: true, status };
        }
        case "delete": {
          const status = await downloader.deleteModel(modelId);
          return { ok: true, status };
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
            safePostMessage(port, { type: "status", status });
          }
        })
        .catch(() => {});
    }
  };
}
