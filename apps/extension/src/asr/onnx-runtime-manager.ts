import type { InferenceSession, Tensor } from "onnxruntime-web";
import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import { logWarn } from "@biliscript/core/shared/logging";

export type OnnxBackend = "wasm";

export const DEFAULT_ONNX_IDLE_TIMEOUT_MS = 180_000;
export const MAX_ONNX_WASM_THREADS = 8 as const;
export const ORT_WASM_DIR_PATH = "entry/ort/" as const;
export const ORT_WASM_BUNDLE_PATH = "entry/ort/ort.wasm.bundle.min.mjs" as const;

export interface OnnxWasmRuntimeInfo {
  readonly backend: OnnxBackend;
  readonly threads: number;
  readonly crossOriginIsolated: boolean;
}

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

export type OnnxLogLevel = "verbose" | "info" | "warning" | "error" | "fatal";

export const DEFAULT_ONNX_LOG_LEVEL: OnnxLogLevel = "error";
export const DEFAULT_ONNX_LOG_SEVERITY_LEVEL = 3 as const;

export interface OnnxRuntimeModuleLike {
  readonly env: {
    readonly wasm: OnnxRuntimeEnvWasmLike;
    logLevel?: OnnxLogLevel;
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
  readonly idleTimeoutMs?: number;
  readonly sessionOptions?: Readonly<InferenceSession.SessionOptions>;
}

export interface OnnxSessionHandle {
  readonly modelId: string;
  readonly backend: OnnxBackend;
  readonly threads: number;
  readonly inputNames: readonly string[];
  readonly outputNames: readonly string[];
  run(feeds: OnnxFeeds): Promise<OnnxOutputs>;
  release(): Promise<void>;
}

export interface OnnxRuntimeManagerDeps {
  readonly ortLoader?: () => Promise<OnnxRuntimeModuleLike>;
  readonly getWasmPaths?: () => string;
  readonly isCrossOriginIsolated?: () => boolean;
  readonly getHardwareConcurrency?: () => number;
  readonly defaultIdleTimeoutMs?: number;
  readonly setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
  readonly onActiveSessionsChanged?: (hasActiveSessions: boolean) => void;
  readonly onSessionDisposed?: (modelId: string, backend: OnnxBackend) => void;
  readonly onLocalResourceLoaded?: (modelId: string, backend: OnnxBackend) => void;
}

export interface OnnxRuntimeManager {
  acquireSession(config: OnnxSessionConfig): Promise<OnnxSessionHandle>;
  createTensor<T extends OnnxTensorType>(
    type: T,
    data: Tensor.DataTypeMap[T],
    dims?: readonly number[]
  ): Promise<Tensor>;
  getWasmRuntimeInfo(): OnnxWasmRuntimeInfo;
  getSessionBackend(modelId: string): OnnxBackend | null;
  hasActiveSession(modelId: string): boolean;
  hasAnyActiveSession(): boolean;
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

function defaultGetOrtUrl(relPath: string): string {
  return typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function"
    ? chrome.runtime.getURL(relPath)
    : relPath;
}

function defaultGetWasmPaths(): string {
  return defaultGetOrtUrl(ORT_WASM_DIR_PATH);
}

function defaultIsCrossOriginIsolated(): boolean {
  return typeof globalThis !== "undefined" && globalThis.crossOriginIsolated === true;
}

function defaultGetHardwareConcurrency(): number {
  return typeof navigator !== "undefined" && typeof navigator.hardwareConcurrency === "number"
    ? navigator.hardwareConcurrency
    : 4;
}

export function resolveOnnxWasmThreads(
  crossOriginIsolated: boolean,
  hardwareConcurrency?: number
): number {
  if (!crossOriginIsolated) {
    return 1;
  }
  const raw =
    typeof hardwareConcurrency === "number" && Number.isFinite(hardwareConcurrency) && hardwareConcurrency > 0
      ? hardwareConcurrency
      : 4;
  return Math.min(Math.max(1, Math.floor(raw)), MAX_ONNX_WASM_THREADS);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isObjectOrFunction(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === "object" || typeof value === "function");
}

export function isOnnxRuntimeModuleLike(value: unknown): value is OnnxRuntimeModuleLike {
  return (
    isRecord(value) &&
    isRecord(value.env) &&
    isRecord(value.env.wasm) &&
    isObjectOrFunction(value.InferenceSession) &&
    typeof value.InferenceSession.create === "function" &&
    typeof value.Tensor === "function"
  );
}

async function defaultOrtLoader(): Promise<OnnxRuntimeModuleLike> {
  const loaded: unknown = await import(defaultGetOrtUrl(ORT_WASM_BUNDLE_PATH));
  if (isOnnxRuntimeModuleLike(loaded)) return loaded;
  if (isRecord(loaded) && isOnnxRuntimeModuleLike(loaded.default)) return loaded.default;
  throw new Error("ONNX Runtime 模块格式异常");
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
  const isCrossOriginIsolated = deps.isCrossOriginIsolated ?? defaultIsCrossOriginIsolated;
  const getHardwareConcurrency = deps.getHardwareConcurrency ?? defaultGetHardwareConcurrency;
  const defaultIdleTimeoutMs = normalizeIdleTimeoutMs(
    deps.defaultIdleTimeoutMs,
    DEFAULT_ONNX_IDLE_TIMEOUT_MS
  );
  const setTimer = deps.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
  const clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer));
  const onActiveSessionsChanged = deps.onActiveSessionsChanged;
  const onSessionDisposed = deps.onSessionDisposed;
  const onLocalResourceLoaded = deps.onLocalResourceLoaded;

  let ortPromise: Promise<OnnxRuntimeModuleLike> | null = null;
  const sessions = new Map<string, ManagedSessionEntry>();
  const pendingCreates = new Map<string, Promise<ManagedSessionEntry>>();
  let lastReportedHasActive = false;

  function resolveWasmRuntimeInfo(): OnnxWasmRuntimeInfo {
    const isolated = isCrossOriginIsolated();
    const threads = resolveOnnxWasmThreads(isolated, getHardwareConcurrency());
    return {
      backend: "wasm",
      threads,
      crossOriginIsolated: isolated
    };
  }

  function computeHasAnyActiveSession(): boolean {
    for (const entry of sessions.values()) {
      if (!entry.disposed && !entry.pendingDispose) {
        return true;
      }
    }
    return false;
  }

  function syncActiveSessionsState(): void {
    const hasActive = computeHasAnyActiveSession();
    if (hasActive === lastReportedHasActive) {
      return;
    }
    lastReportedHasActive = hasActive;
    try {
      onActiveSessionsChanged?.(hasActive);
    } catch {
    }
  }

  async function loadConfiguredOrt(): Promise<OnnxRuntimeModuleLike> {
    if (!ortPromise) {
      ortPromise = (async () => {
        const ort = await ortLoader();
        const runtimeInfo = resolveWasmRuntimeInfo();
        ort.env.logLevel = DEFAULT_ONNX_LOG_LEVEL;
        ort.env.wasm.wasmPaths = getWasmPaths();
        ort.env.wasm.proxy = false;
        ort.env.wasm.numThreads = runtimeInfo.threads;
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
    syncActiveSessionsState();
    try {
      onSessionDisposed?.(entry.modelId, entry.backend);
    } catch {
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
      syncActiveSessionsState();
      return;
    }
    await disposeEntryNow(entry);
  }

  async function createWasmSession(
    ort: OnnxRuntimeModuleLike,
    config: OnnxSessionConfig
  ): Promise<{ backend: OnnxBackend; session: OnnxInferenceSessionLike }> {
    const source = toSessionSource(config.modelSource);
    const baseOptions: InferenceSession.SessionOptions = {
      logSeverityLevel: DEFAULT_ONNX_LOG_SEVERITY_LEVEL,
      ...(config.sessionOptions ?? {})
    };

    const wasmSession = await ort.InferenceSession.create(source, {
      ...baseOptions,
      executionProviders: ["wasm"]
    });
    return { backend: "wasm", session: wasmSession };
  }

  function createHandle(entry: ManagedSessionEntry): OnnxSessionHandle {
    const { threads } = resolveWasmRuntimeInfo();
    return {
      modelId: entry.modelId,
      backend: entry.backend,
      threads,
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

  function isReusableEntry(entry: ManagedSessionEntry): boolean {
    return !entry.disposed && !entry.pendingDispose;
  }

  async function acquireEntry(config: OnnxSessionConfig): Promise<ManagedSessionEntry> {
    const idleTimeoutMs = normalizeIdleTimeoutMs(config.idleTimeoutMs, defaultIdleTimeoutMs);

    const existing = sessions.get(config.modelId);
    if (existing) {
      if (isReusableEntry(existing)) {
        existing.idleTimeoutMs = idleTimeoutMs;
        scheduleIdleTimer(existing);
        return existing;
      }
      await requestDisposeEntry(existing);
    }

    const pending = pendingCreates.get(config.modelId);
    if (pending) {
      const awaited = await pending;
      if (isReusableEntry(awaited)) {
        awaited.idleTimeoutMs = idleTimeoutMs;
        scheduleIdleTimer(awaited);
        return awaited;
      }
      await requestDisposeEntry(awaited);
    }

    const createTask = (async (): Promise<ManagedSessionEntry> => {
      const ort = await loadConfiguredOrt();
      const { backend, session } = await createWasmSession(ort, config);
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
      syncActiveSessionsState();
      try {
        onLocalResourceLoaded?.(config.modelId, backend);
      } catch {
      }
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

    getWasmRuntimeInfo(): OnnxWasmRuntimeInfo {
      return resolveWasmRuntimeInfo();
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

    hasAnyActiveSession(): boolean {
      return computeHasAnyActiveSession();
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
