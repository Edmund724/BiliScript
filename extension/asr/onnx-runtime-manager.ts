import type { InferenceSession, Tensor } from "onnxruntime-web";
import { getErrorMessage } from "../shared/error-helpers.js";
import { logWarn } from "../shared/logging.js";

export type OnnxBackend = "webgpu" | "wasm";
export type OnnxBackendPreference = "auto" | "wasm";

export const DEFAULT_ONNX_IDLE_TIMEOUT_MS = 180_000;
export const ORT_WASM_DIR_PATH = "entry/ort/" as const;

export type OnnxTensorType = Tensor.Type;
export type OnnxTensorData = Tensor.DataType;
export type OnnxTensorLike = InferenceSession.OnnxValueMapType[string];
export type OnnxFeeds = Record<string, OnnxTensorLike>;
export type OnnxOutputs = Record<string, OnnxTensorLike>;

export interface OnnxInferenceSessionLike {
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: InferenceSession.FeedsType): Promise<InferenceSession.ReturnType>;
  release(): Promise<void>;
}

export interface OnnxRuntimeEnvWasmLike {
  wasmPaths?: string | { wasm?: URL | string; mjs?: URL | string };
  proxy?: boolean;
  numThreads?: number;
}

export interface OnnxRuntimeModuleLike {
  readonly env: {
    readonly wasm: OnnxRuntimeEnvWasmLike;
  };
  readonly InferenceSession: {
    create(
      source: Uint8Array | ArrayBuffer | string,
      options?: InferenceSession.SessionOptions
    ): Promise<OnnxInferenceSessionLike>;
  };
  readonly Tensor: new <T extends OnnxTensorType>(
    type: T,
    data: Tensor.DataTypeMap[T],
    dims?: readonly number[]
  ) => Tensor;
}

export interface OnnxSessionConfig {
  readonly modelId: string;
  readonly modelSource: Uint8Array | ArrayBuffer | string;
  readonly preferredBackend?: OnnxBackendPreference;
  readonly idleTimeoutMs?: number;
  readonly sessionOptions?: Readonly<InferenceSession.SessionOptions>;
}

export interface OnnxSessionHandle {
  readonly modelId: string;
  readonly backend: OnnxBackend;
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: OnnxFeeds): Promise<OnnxOutputs>;
  release(): Promise<void>;
}

export interface OnnxRuntimeManagerDeps {
  readonly ortLoader?: () => Promise<OnnxRuntimeModuleLike>;
  readonly getWasmPaths?: () => string;
  readonly hasWebGpu?: () => boolean;
  readonly isCrossOriginIsolated?: () => boolean;
  readonly defaultIdleTimeoutMs?: number;
  readonly setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}

export interface OnnxRuntimeManager {
  acquireSession(config: OnnxSessionConfig): Promise<OnnxSessionHandle>;
  createTensor<T extends OnnxTensorType>(
    type: T,
    data: Tensor.DataTypeMap[T],
    dims?: readonly number[]
  ): Promise<Tensor>;
  getSessionBackend(modelId: string): OnnxBackend | null;
  hasActiveSession(modelId: string): boolean;
  releaseSession(modelId: string): Promise<void>;
  releaseAll(): Promise<void>;
}

interface ManagedSessionEntry {
  readonly modelId: string;
  readonly backend: OnnxBackend;
  readonly session: OnnxInferenceSessionLike;
  idleTimeoutMs: number;
  activeCalls: number;
  disposed: boolean;
  pendingDispose: boolean;
  idleTimer: ReturnType<typeof setTimeout> | null;
  disposePromise: Promise<void> | null;
}

function defaultGetWasmPaths(): string {
  if (typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function") {
    return chrome.runtime.getURL(ORT_WASM_DIR_PATH);
  }
  return ORT_WASM_DIR_PATH;
}

function defaultHasWebGpu(): boolean {
  if (typeof navigator === "undefined") {
    return false;
  }
  return "gpu" in navigator && Boolean(navigator.gpu);
}

function defaultIsCrossOriginIsolated(): boolean {
  return typeof globalThis !== "undefined" && globalThis.crossOriginIsolated === true;
}

async function defaultOrtLoader(): Promise<OnnxRuntimeModuleLike> {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    throw new Error("当前浏览器不支持内置离线语音运行时");
  }
  const ort = await import("onnxruntime-web/webgpu");
  return ort;
}

function normalizeIdleTimeoutMs(value: number | undefined, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return fallback;
}

function toSessionSource(source: Uint8Array | ArrayBuffer | string): Uint8Array | string {
  if (source instanceof ArrayBuffer) {
    return new Uint8Array(source);
  }
  return source;
}

export function createOnnxRuntimeManager(deps: OnnxRuntimeManagerDeps = {}): OnnxRuntimeManager {
  const ortLoader = deps.ortLoader ?? defaultOrtLoader;
  const getWasmPaths = deps.getWasmPaths ?? defaultGetWasmPaths;
  const hasWebGpu = deps.hasWebGpu ?? defaultHasWebGpu;
  const isCrossOriginIsolated = deps.isCrossOriginIsolated ?? defaultIsCrossOriginIsolated;
  const defaultIdleTimeoutMs = normalizeIdleTimeoutMs(
    deps.defaultIdleTimeoutMs,
    DEFAULT_ONNX_IDLE_TIMEOUT_MS
  );
  const setTimer = deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer));

  let ortPromise: Promise<OnnxRuntimeModuleLike> | null = null;
  const sessions = new Map<string, ManagedSessionEntry>();
  const pendingCreates = new Map<string, Promise<ManagedSessionEntry>>();

  async function loadConfiguredOrt(): Promise<OnnxRuntimeModuleLike> {
    if (!ortPromise) {
      ortPromise = (async () => {
        const ort = await ortLoader();
        ort.env.wasm.wasmPaths = getWasmPaths();
        ort.env.wasm.proxy = false;
        if (!isCrossOriginIsolated()) {
          ort.env.wasm.numThreads = 1;
        }
        return ort;
      })().catch((error) => {
        ortPromise = null;
        throw error;
      });
    }
    return ortPromise;
  }

  function clearIdleTimer(entry: ManagedSessionEntry): void {
    if (entry.idleTimer !== null) {
      clearTimer(entry.idleTimer);
      entry.idleTimer = null;
    }
  }

  function disposeEntryNow(entry: ManagedSessionEntry): Promise<void> {
    if (entry.disposePromise) {
      return entry.disposePromise;
    }
    clearIdleTimer(entry);
    entry.disposed = true;
    entry.pendingDispose = false;
    if (sessions.get(entry.modelId) === entry) {
      sessions.delete(entry.modelId);
    }
    entry.disposePromise = Promise.resolve(entry.session.release()).catch((error) => {
      logWarn("[BILISCRIPT] ONNX session release failed", {
        modelId: entry.modelId,
        error: getErrorMessage(error)
      });
    });
    return entry.disposePromise;
  }

  function scheduleIdleTimer(entry: ManagedSessionEntry): void {
    clearIdleTimer(entry);
    if (entry.disposed || entry.pendingDispose || entry.activeCalls > 0) {
      return;
    }
    if (entry.idleTimeoutMs <= 0) {
      return;
    }
    entry.idleTimer = setTimer(() => {
      entry.idleTimer = null;
      if (!entry.disposed && entry.activeCalls === 0) {
        void disposeEntryNow(entry);
      }
    }, entry.idleTimeoutMs);
  }

  async function requestDisposeEntry(entry: ManagedSessionEntry): Promise<void> {
    clearIdleTimer(entry);
    if (entry.disposed) {
      await entry.disposePromise;
      return;
    }
    if (entry.activeCalls > 0) {
      entry.pendingDispose = true;
      if (sessions.get(entry.modelId) === entry) {
        sessions.delete(entry.modelId);
      }
      return;
    }
    await disposeEntryNow(entry);
  }

  async function createSessionWithFallback(
    ort: OnnxRuntimeModuleLike,
    config: OnnxSessionConfig
  ): Promise<{ backend: OnnxBackend; session: OnnxInferenceSessionLike }> {
    const preference: OnnxBackendPreference = config.preferredBackend ?? "auto";
    const source = toSessionSource(config.modelSource);
    const baseOptions: InferenceSession.SessionOptions = config.sessionOptions
      ? { ...config.sessionOptions }
      : {};

    if (preference === "auto" && hasWebGpu()) {
      try {
        const webgpuSession = await ort.InferenceSession.create(source, {
          ...baseOptions,
          executionProviders: ["webgpu"]
        });
        return { backend: "webgpu", session: webgpuSession };
      } catch (error) {
        logWarn("[BILISCRIPT] ONNX WebGPU session init failed, falling back to WASM", {
          modelId: config.modelId,
          error: getErrorMessage(error)
        });
      }
    }

    const wasmSession = await ort.InferenceSession.create(source, {
      ...baseOptions,
      executionProviders: ["wasm"]
    });
    return { backend: "wasm", session: wasmSession };
  }

  function createHandle(entry: ManagedSessionEntry): OnnxSessionHandle {
    return {
      modelId: entry.modelId,
      backend: entry.backend,
      inputNames: entry.session.inputNames,
      outputNames: entry.session.outputNames,
      async run(feeds: OnnxFeeds): Promise<OnnxOutputs> {
        if (entry.disposed) {
          throw new Error(`ONNX 会话已释放：${entry.modelId}`);
        }
        clearIdleTimer(entry);
        entry.activeCalls += 1;
        try {
          const outputs = await entry.session.run(feeds);
          const result: OnnxOutputs = {};
          for (const key of Object.keys(outputs)) {
            const value = outputs[key];
            if (value !== undefined) {
              result[key] = value;
            }
          }
          return result;
        } finally {
          entry.activeCalls -= 1;
          if (entry.activeCalls === 0) {
            if (entry.pendingDispose) {
              void disposeEntryNow(entry);
            } else {
              scheduleIdleTimer(entry);
            }
          }
        }
      },
      async release(): Promise<void> {
        await requestDisposeEntry(entry);
      }
    };
  }

  function isReusableForPreference(
    entry: ManagedSessionEntry,
    preference: OnnxBackendPreference
  ): boolean {
    if (entry.disposed || entry.pendingDispose) {
      return false;
    }
    if (preference === "wasm") {
      return entry.backend === "wasm";
    }
    return true;
  }

  async function acquireEntry(config: OnnxSessionConfig): Promise<ManagedSessionEntry> {
    const preference: OnnxBackendPreference = config.preferredBackend ?? "auto";
    const idleTimeoutMs = normalizeIdleTimeoutMs(config.idleTimeoutMs, defaultIdleTimeoutMs);

    const existing = sessions.get(config.modelId);
    if (existing) {
      if (isReusableForPreference(existing, preference)) {
        existing.idleTimeoutMs = idleTimeoutMs;
        scheduleIdleTimer(existing);
        return existing;
      }
      await requestDisposeEntry(existing);
    }

    const pending = pendingCreates.get(config.modelId);
    if (pending) {
      const awaited = await pending;
      if (isReusableForPreference(awaited, preference)) {
        awaited.idleTimeoutMs = idleTimeoutMs;
        scheduleIdleTimer(awaited);
        return awaited;
      }
      await requestDisposeEntry(awaited);
    }

    const createTask = (async (): Promise<ManagedSessionEntry> => {
      const ort = await loadConfiguredOrt();
      const { backend, session } = await createSessionWithFallback(ort, config);
      const entry: ManagedSessionEntry = {
        modelId: config.modelId,
        backend,
        session,
        idleTimeoutMs,
        activeCalls: 0,
        disposed: false,
        pendingDispose: false,
        idleTimer: null,
        disposePromise: null
      };
      sessions.set(config.modelId, entry);
      scheduleIdleTimer(entry);
      return entry;
    })();

    pendingCreates.set(config.modelId, createTask);
    try {
      return await createTask;
    } finally {
      if (pendingCreates.get(config.modelId) === createTask) {
        pendingCreates.delete(config.modelId);
      }
    }
  }

  return {
    async acquireSession(config: OnnxSessionConfig): Promise<OnnxSessionHandle> {
      const entry = await acquireEntry(config);
      return createHandle(entry);
    },

    async createTensor<T extends OnnxTensorType>(
      type: T,
      data: Tensor.DataTypeMap[T],
      dims?: readonly number[]
    ): Promise<Tensor> {
      const ort = await loadConfiguredOrt();
      return dims !== undefined ? new ort.Tensor(type, data, dims) : new ort.Tensor(type, data);
    },

    getSessionBackend(modelId: string): OnnxBackend | null {
      const entry = sessions.get(modelId);
      if (!entry || entry.disposed || entry.pendingDispose) {
        return null;
      }
      return entry.backend;
    },

    hasActiveSession(modelId: string): boolean {
      const entry = sessions.get(modelId);
      return Boolean(entry && !entry.disposed && !entry.pendingDispose);
    },

    async releaseSession(modelId: string): Promise<void> {
      const entry = sessions.get(modelId);
      if (entry) {
        await requestDisposeEntry(entry);
        return;
      }
      const pending = pendingCreates.get(modelId);
      if (pending) {
        try {
          const created = await pending;
          await requestDisposeEntry(created);
        } catch {
        }
      }
    },

    async releaseAll(): Promise<void> {
      const allIds = new Set<string>([...sessions.keys(), ...pendingCreates.keys()]);
      await Promise.all([...allIds].map((id) => this.releaseSession(id)));
    }
  };
}
