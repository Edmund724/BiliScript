import {
  DEFAULT_ONNX_IDLE_TIMEOUT_MS,
  createOnnxRuntimeManager,
  type OnnxFeeds,
  type OnnxOutputs,
  type OnnxRuntimeManager,
  type OnnxSessionHandle,
  type OnnxTensorLike
} from "./onnx-runtime-manager.js";
import type { VadFrameScorer } from "@biliscript/core/asr/energy-vad";
import { VAD_FRAME_SAMPLES, VAD_SAMPLE_RATE } from "@biliscript/core/asr/vad-segmenter";

export const SILERO_VAD_MODEL_ID = "silero-vad-v5" as const;
export const SILERO_VAD_MODEL_REL_PATH = "entry/ort/silero_vad.onnx" as const;
export const SILERO_VAD_CONTEXT_SAMPLES = 64;
export const SILERO_VAD_INPUT_SAMPLES = VAD_FRAME_SAMPLES + SILERO_VAD_CONTEXT_SAMPLES;
export const SILERO_VAD_STATE_DIMS = [2, 1, 128] as const;
export const SILERO_VAD_STATE_SIZE = 2 * 1 * 128;

export interface SileroVadRunnerDeps {
  readonly runtimeManager?: OnnxRuntimeManager;
  readonly loadModelBytes?: () => Promise<Uint8Array>;
  readonly getModelUrl?: () => string;
  readonly idleTimeoutMs?: number;
}

export interface SileroVadRunner {
  createScorer(options?: { signal?: AbortSignal | null }): Promise<VadFrameScorer>;
  release(): Promise<void>;
}

function defaultGetSileroVadModelUrl(): string {
  return typeof chrome !== "undefined" && typeof chrome.runtime?.getURL === "function"
    ? chrome.runtime.getURL(SILERO_VAD_MODEL_REL_PATH)
    : SILERO_VAD_MODEL_REL_PATH;
}

async function defaultLoadSileroVadModelBytes(getModelUrl: () => string): Promise<Uint8Array> {
  if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
    throw new Error("当前浏览器不支持 Silero VAD ONNX 运行时");
  }
  const url = getModelUrl();
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`加载 Silero VAD 模型失败：HTTP ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

function disposeTensorMap(map: OnnxFeeds | OnnxOutputs): void {
  for (const key of Object.keys(map)) {
    const tensor = map[key];
    if (tensor && "dispose" in tensor && typeof tensor.dispose === "function") {
      try {
        tensor.dispose();
      } catch {
      }
    }
  }
}

function readProbability(tensor: OnnxTensorLike | undefined): number {
  if (!tensor) {
    throw new Error("Silero VAD 输出缺少 output 张量");
  }
  const data = tensor.data;
  const first: unknown = Array.isArray(data) ? data[0] : Reflect.get(data, 0);
  const value = typeof first === "number" ? first : Number(first);
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}

function copyStateTensor(tensor: OnnxTensorLike | undefined, target: Float32Array): void {
  if (!tensor) {
    throw new Error("Silero VAD 输出缺少 stateN 张量");
  }
  const data = tensor.data;
  if (data instanceof Float32Array) {
    target.set(data.subarray(0, Math.min(data.length, target.length)));
    return;
  }
  if (data instanceof Float64Array || Array.isArray(data)) {
    const len = Math.min(data.length, target.length);
    for (let i = 0; i < len; i += 1) {
      target[i] = Number(data[i]) || 0;
    }
    return;
  }
  throw new Error("Silero VAD stateN 张量类型异常");
}

function makeAbortError(): Error {
  const err = new Error("VAD 语音切分已取消");
  err.name = "AbortError";
  return err;
}

export function createSileroVadRunner(deps: SileroVadRunnerDeps = {}): SileroVadRunner {
  const runtimeManager = deps.runtimeManager ?? createOnnxRuntimeManager();
  const getModelUrl = deps.getModelUrl ?? defaultGetSileroVadModelUrl;
  const loadModelBytes = deps.loadModelBytes ?? (() => defaultLoadSileroVadModelBytes(getModelUrl));
  const idleTimeoutMs = deps.idleTimeoutMs ?? DEFAULT_ONNX_IDLE_TIMEOUT_MS;

  let currentSession: OnnxSessionHandle | null = null;
  let currentBindings = resolveSessionBindings({ inputNames: [], outputNames: [] });
  let serialChain: Promise<unknown> = Promise.resolve();

  function runSerial<T>(task: () => Promise<T>): Promise<T> {
    const next = serialChain.then(task, task);
    serialChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  function resolveSessionBindings(handle: Pick<OnnxSessionHandle, "inputNames" | "outputNames">) {
    return {
      inputName: handle.inputNames.includes("input") ? "input" : (handle.inputNames[0] ?? "input"),
      stateName: handle.inputNames.includes("state") ? "state" : (handle.inputNames[1] ?? "state"),
      srName: handle.inputNames.includes("sr") ? "sr" : (handle.inputNames[2] ?? "sr"),
      outputName: handle.outputNames.includes("output") ? "output" : (handle.outputNames[0] ?? "output"),
      nextStateName: handle.outputNames.includes("stateN") ? "stateN" : (handle.outputNames[1] ?? "stateN")
    };
  }

  async function ensureSession(): Promise<OnnxSessionHandle> {
    if (typeof __BILISCRIPT_TARGET__ === "string" && __BILISCRIPT_TARGET__ === "firefox") {
      throw new Error("当前浏览器不支持 Silero VAD ONNX 运行时");
    }
    if (currentSession && runtimeManager.hasActiveSession(SILERO_VAD_MODEL_ID)) {
      return currentSession;
    }
    const modelSource = runtimeManager.hasActiveSession(SILERO_VAD_MODEL_ID)
      ? new Uint8Array(0)
      : await loadModelBytes();
    const handle = await runtimeManager.acquireSession({
      modelId: SILERO_VAD_MODEL_ID,
      modelSource,
      idleTimeoutMs,
      sessionOptions: {
        intraOpNumThreads: 1,
        interOpNumThreads: 1
      }
    });
    currentSession = handle;
    currentBindings = resolveSessionBindings(handle);
    return handle;
  }

  return {
    async createScorer(options: { signal?: AbortSignal | null } = {}): Promise<VadFrameScorer> {
      const signal = options.signal ?? null;
      if (signal?.aborted) {
        throw makeAbortError();
      }
      await ensureSession();
      if (signal?.aborted) {
        throw makeAbortError();
      }

      const context = new Float32Array(SILERO_VAD_CONTEXT_SAMPLES);
      const stateData = new Float32Array(SILERO_VAD_STATE_SIZE);
      const combined = new Float32Array(SILERO_VAD_INPUT_SAMPLES);
      const srData = BigInt64Array.from([BigInt(VAD_SAMPLE_RATE)]);
      let srTensor: OnnxTensorLike | null = null;
      let inFlight = 0;

      const fillCombinedInput = (src: Float32Array, take: number): void => {
        combined.set(context, 0);
        combined.set(src.subarray(0, take), SILERO_VAD_CONTEXT_SAMPLES);
        if (take < VAD_FRAME_SAMPLES) {
          combined.fill(0, SILERO_VAD_CONTEXT_SAMPLES + take);
        }
        context.set(
          combined.subarray(
            SILERO_VAD_INPUT_SAMPLES - SILERO_VAD_CONTEXT_SAMPLES,
            SILERO_VAD_INPUT_SAMPLES
          )
        );
      };

      const disposeSrTensor = (): void => {
        if (!srTensor) {
          return;
        }
        disposeTensorMap({ sr: srTensor });
        srTensor = null;
      };

      return {
        kind: "silero",

        async scoreFrame(frame: Float32Array): Promise<number> {
          if (signal?.aborted) {
            throw makeAbortError();
          }
          const take = Math.min(frame.length, VAD_FRAME_SAMPLES);
          const queuedCopy = inFlight > 0 ? frame.subarray(0, take).slice() : null;
          if (!queuedCopy) {
            fillCombinedInput(frame, take);
          }
          inFlight += 1;

          return runSerial(async () => {
            try {
              if (signal?.aborted) {
                throw makeAbortError();
              }
              if (queuedCopy) {
                fillCombinedInput(queuedCopy, take);
              }

              const activeSession = await ensureSession();
              const bindings = currentBindings;
              if (!srTensor) {
                srTensor = await runtimeManager.createTensor("int64", srData, [1]);
              }
              const perFrameFeeds: OnnxFeeds = {
                [bindings.inputName]: await runtimeManager.createTensor("float32", combined, [1, SILERO_VAD_INPUT_SAMPLES]),
                [bindings.stateName]: await runtimeManager.createTensor(
                  "float32",
                  stateData,
                  [...SILERO_VAD_STATE_DIMS]
                )
              };
              const feeds: OnnxFeeds = {
                ...perFrameFeeds,
                [bindings.srName]: srTensor
              };
              let outputs: OnnxOutputs = {};
              try {
                outputs = await activeSession.run(feeds);
                const prob = readProbability(outputs[bindings.outputName]);
                copyStateTensor(outputs[bindings.nextStateName], stateData);
                return prob;
              } finally {
                disposeTensorMap(perFrameFeeds);
                disposeTensorMap(outputs);
              }
            } finally {
              inFlight -= 1;
            }
          });
        },

        reset(): void {
          context.fill(0);
          stateData.fill(0);
        },

        dispose(): void {
          disposeSrTensor();
          context.fill(0);
          stateData.fill(0);
          combined.fill(0);
        }
      };
    },

    async release(): Promise<void> {
      currentSession = null;
      await runtimeManager.releaseSession(SILERO_VAD_MODEL_ID);
    }
  };
}
