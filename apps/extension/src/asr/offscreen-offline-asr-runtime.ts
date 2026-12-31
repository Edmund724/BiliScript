import {
  createOfflineAsrEngineRegistry,
  type OfflineAsrEngine,
  type OfflineAsrEngineRegistry
} from "./offline-asr-engine.js";
import {
  createOffscreenOfflineModelRuntime,
  type OffscreenOfflineModelRuntime
} from "./offscreen-offline-model.js";
import {
  OCR_DETECTOR_ID, OCR_MODEL_ID, OCR_RECOGNIZER_ID,
  SENSEVOICE_SMALL_INT8_MODEL_ID
} from "./offline-model-registry.js";
import { createOfflineModelStore, type OfflineModelStore } from "./offline-model-store.js";
import {
  DEFAULT_ONNX_IDLE_TIMEOUT_MS,
  createOnnxRuntimeManager,
  type OnnxBackend,
  type OnnxRuntimeManager
} from "./onnx-runtime-manager.js";
import { createSenseVoiceEngine } from "./sensevoice-engine.js";

export interface OffscreenOfflineAsrRuntimeDeps {
  readonly withTask: <T>(run: () => Promise<T>, options?: { keepalive?: boolean }) => Promise<T>;
  readonly onIdleHoldChanged?: (active: boolean) => void;
  readonly onLocalResourceLoaded?: (modelId: string, backend: OnnxBackend) => void;
  readonly store?: OfflineModelStore;
  readonly runtimeManager?: OnnxRuntimeManager;
  readonly idleTimeoutMs?: number;
}

export interface OffscreenOfflineAsrRuntime {
  readonly modelRuntime: OffscreenOfflineModelRuntime;
  readonly engineRegistry: OfflineAsrEngineRegistry;
  resolveEngine(modelId?: string): OfflineAsrEngine | null;
  notifyBackendUsed(modelId: string, backend: OnnxBackend): void;
}

export function createOffscreenOfflineAsrRuntime(
  deps: OffscreenOfflineAsrRuntimeDeps
): OffscreenOfflineAsrRuntime {
  const store = deps.store ?? createOfflineModelStore();
  let modelRuntimeRef: OffscreenOfflineModelRuntime | null = null;

  const runtimeManager =
    deps.runtimeManager ??
    createOnnxRuntimeManager({
      defaultIdleTimeoutMs: deps.idleTimeoutMs ?? DEFAULT_ONNX_IDLE_TIMEOUT_MS,
      onActiveSessionsChanged: (hasActive) => {
        deps.onIdleHoldChanged?.(hasActive);
      },
      onLocalResourceLoaded: (modelId, backend) => {
        deps.onLocalResourceLoaded?.(modelId, backend);
      }
    });

  const senseVoiceEngine = createSenseVoiceEngine({
    store,
    runtimeManager,
    idleTimeoutMs: deps.idleTimeoutMs ?? DEFAULT_ONNX_IDLE_TIMEOUT_MS,
    onBackendUsed: () => {
      void modelRuntimeRef?.notifyStatusUpdated(SENSEVOICE_SMALL_INT8_MODEL_ID);
    }
  });

  const engineRegistry = createOfflineAsrEngineRegistry([senseVoiceEngine]);

  const modelRuntime = createOffscreenOfflineModelRuntime({
    withTask: deps.withTask,
    store,
    getActiveBackend: (modelId) => {
      if (modelId === OCR_MODEL_ID) return runtimeManager.getSessionBackend(OCR_RECOGNIZER_ID);
      const engine = engineRegistry.getByModelId(modelId);
      if (!engine) return null;
      return engine.getActiveBackend() ?? engine.getLastBackend();
    },
    getRuntimeInfo: (modelId) => {
      const engine = engineRegistry.getByModelId(modelId);
      return engine?.getRuntimeInfo?.() ?? runtimeManager.getWasmRuntimeInfo();
    },
    onDeleteModel: async (modelId) => {
      if (modelId === OCR_MODEL_ID) {
        await Promise.all([
          runtimeManager.releaseSession(OCR_DETECTOR_ID),
          runtimeManager.releaseSession(OCR_RECOGNIZER_ID)
        ]);
        return;
      }
      const engine = engineRegistry.getByModelId(modelId);
      if (engine) {
        engine.resetObservedBackend?.();
        await engine.release();
      }
    }
  });

  modelRuntimeRef = modelRuntime;

  return {
    modelRuntime,
    engineRegistry,

    resolveEngine(modelId?: string): OfflineAsrEngine | null {
      const targetId = (modelId ?? "").trim() || SENSEVOICE_SMALL_INT8_MODEL_ID;
      return engineRegistry.getByModelId(targetId) ?? engineRegistry.get(SENSEVOICE_SMALL_INT8_MODEL_ID);
    },

    notifyBackendUsed(modelId: string, _backend: OnnxBackend): void {
      void modelRuntime.notifyStatusUpdated(modelId);
    }
  };
}
