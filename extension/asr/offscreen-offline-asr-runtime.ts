import {
  createOfflineAsrEngineRegistry,
  type OfflineAsrEngine,
  type OfflineAsrEngineRegistry
} from "./offline-asr-engine.js";
import {
  createOffscreenOfflineModelRuntime,
  type OffscreenOfflineModelRuntime
} from "./offscreen-offline-model.js";
import { SENSEVOICE_SMALL_INT8_MODEL_ID } from "./offline-model-registry.js";
import { createOfflineModelStore, type OfflineModelStore } from "./offline-model-store.js";
import {
  DEFAULT_ONNX_IDLE_TIMEOUT_MS,
  createOnnxRuntimeManager,
  type OnnxBackend,
  type OnnxRuntimeManager
} from "./onnx-runtime-manager.js";
import { createSenseVoiceEngine } from "./sensevoice-engine.js";

export interface OffscreenOfflineAsrRuntimeDeps {
  readonly withTask: <T>(run: () => Promise<T>, options?: { heavy?: boolean }) => Promise<T>;
  readonly onIdleHoldChanged?: (active: boolean) => void;
  readonly store?: OfflineModelStore;
  readonly runtimeManager?: OnnxRuntimeManager;
  readonly idleTimeoutMs?: number;
}

export interface OffscreenOfflineAsrRuntime {
  readonly modelRuntime: OffscreenOfflineModelRuntime;
  readonly engineRegistry: OfflineAsrEngineRegistry;
  resolveEngine(modelId?: string): OfflineAsrEngine | null;
  syncForceWasm(forceWasm: boolean, modelId?: string): Promise<void>;
  notifyBackendUsed(modelId: string, backend: OnnxBackend): void;
}

export function createOffscreenOfflineAsrRuntime(
  deps: OffscreenOfflineAsrRuntimeDeps
): OffscreenOfflineAsrRuntime {
  const store = deps.store ?? createOfflineModelStore();
  let forceWasm = false;
  let modelRuntimeRef: OffscreenOfflineModelRuntime | null = null;

  const runtimeManager =
    deps.runtimeManager ??
    createOnnxRuntimeManager({
      defaultIdleTimeoutMs: deps.idleTimeoutMs ?? DEFAULT_ONNX_IDLE_TIMEOUT_MS,
      onActiveSessionsChanged: (hasActive) => {
        deps.onIdleHoldChanged?.(hasActive);
      }
    });

  const senseVoiceEngine = createSenseVoiceEngine({
    store,
    runtimeManager,
    idleTimeoutMs: deps.idleTimeoutMs ?? DEFAULT_ONNX_IDLE_TIMEOUT_MS,
    getPreferredBackend: () => (forceWasm ? "wasm" : "auto"),
    onBackendUsed: () => {
      void modelRuntimeRef?.notifyStatusUpdated(SENSEVOICE_SMALL_INT8_MODEL_ID);
    }
  });

  const engineRegistry = createOfflineAsrEngineRegistry([senseVoiceEngine]);

  async function releaseIfBackendMismatches(modelId: string, nextForceWasm: boolean): Promise<void> {
    const engine = engineRegistry.getByModelId(modelId) ?? engineRegistry.get(SENSEVOICE_SMALL_INT8_MODEL_ID);
    if (!engine) {
      return;
    }
    const active = engine.getActiveBackend();
    const shouldRelease = nextForceWasm ? active !== null && active !== "wasm" : active === "wasm";
    engine.resetObservedBackend?.();
    if (shouldRelease) {
      await engine.release();
    }
  }

  const modelRuntime = createOffscreenOfflineModelRuntime({
    withTask: deps.withTask,
    store,
    getActiveBackend: (modelId) => {
      const engine = engineRegistry.getByModelId(modelId);
      if (!engine) return null;
      return engine.getActiveBackend() ?? engine.getLastBackend();
    },
    onDeleteModel: async (modelId) => {
      const engine = engineRegistry.getByModelId(modelId);
      if (engine) {
        engine.resetObservedBackend?.();
        await engine.release();
      }
    },
    onForceWasmChanged: async (modelId, nextForceWasm) => {
      forceWasm = nextForceWasm;
      await releaseIfBackendMismatches(modelId, nextForceWasm);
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

    async syncForceWasm(nextForceWasm: boolean, modelId?: string): Promise<void> {
      const normalized = Boolean(nextForceWasm);
      if (forceWasm === normalized) {
        return;
      }
      forceWasm = normalized;
      modelRuntime.setForceWasmState(normalized);
      await releaseIfBackendMismatches(modelId ?? SENSEVOICE_SMALL_INT8_MODEL_ID, normalized);
      await modelRuntime.notifyStatusUpdated(modelId ?? SENSEVOICE_SMALL_INT8_MODEL_ID);
    },

    notifyBackendUsed(modelId: string, _backend: OnnxBackend): void {
      void modelRuntime.notifyStatusUpdated(modelId);
    }
  };
}
