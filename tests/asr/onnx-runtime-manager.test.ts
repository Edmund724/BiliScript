// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InferenceSession, Tensor } from "onnxruntime-web";
import {
  MAX_ONNX_WASM_THREADS,
  createOnnxRuntimeManager,
  isOnnxRuntimeModuleLike,
  resolveOnnxWasmThreads,
  type OnnxInferenceSessionLike,
  type OnnxRuntimeModuleLike
} from "../../apps/extension/src/asr/onnx-runtime-manager.js";

function createFakeTensor(type: Tensor.Type, data: Tensor.DataType, dims?: readonly number[]): Tensor {
  return {
    type,
    data,
    dims: dims ?? [data.length],
    location: "cpu",
    size: data.length,
    dispose: vi.fn(),
    getData: vi.fn(async () => data),
    reshape: vi.fn(),
    toDataURL: vi.fn(),
    toImageData: vi.fn()
  } as unknown as Tensor;
}

function createFakeOrt(options: {
  onCreate?: (
    ep: string,
    source: Uint8Array | ArrayBuffer | string,
    sessionOptions?: InferenceSession.SessionOptions
  ) => void;
  runImpl?: (feeds: InferenceSession.FeedsType) => Promise<InferenceSession.ReturnType>;
} = {}) {
  const releasedSessions: Array<{ ep: string }> = [];
  const createdSessions: Array<{ ep: string; release: ReturnType<typeof vi.fn> }> = [];
  const env: OnnxRuntimeModuleLike["env"] = {
    wasm: {}
  };

  class FakeTensor {
    constructor(type: Tensor.Type, data: Tensor.DataType, dims?: readonly number[]) {
      return createFakeTensor(type, data, dims);
    }
  }

  const ort: OnnxRuntimeModuleLike = {
    env,
    InferenceSession: {
      create: vi.fn(async (source, sessionOptions) => {
        const firstEp = sessionOptions?.executionProviders?.[0];
        const ep = typeof firstEp === "string" ? firstEp : (firstEp?.name ?? "wasm");
        options.onCreate?.(ep, source, sessionOptions);
        const release = vi.fn(async () => {
          releasedSessions.push({ ep });
        });
        createdSessions.push({ ep, release });
        const session: OnnxInferenceSessionLike = {
          inputNames: ["speech", "speech_lengths"],
          outputNames: ["ctc_logits"],
          run: vi.fn(async (feeds) => {
            if (options.runImpl) {
              return options.runImpl(feeds);
            }
            return {
              ctc_logits: createFakeTensor("float32", new Float32Array([1, 2, 3]), [1, 1, 3])
            };
          }),
          release
        };
        return session;
      })
    },
    Tensor: FakeTensor as unknown as OnnxRuntimeModuleLike["Tensor"]
  };

  return { ort, env, createdSessions, releasedSessions };
}

describe("离屏 ONNX 运行时与会话生命周期管理（asr/onnx-runtime-manager）", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("按扩展路径配置 wasmPaths、proxy=false，非 crossOriginIsolated 时固定 numThreads=1，并静默 warning 级日志", async () => {
    const capturedOptions: Array<InferenceSession.SessionOptions | undefined> = [];
    const fake = createFakeOrt({
      onCreate: (_ep, _source, sessionOptions) => {
        capturedOptions.push(sessionOptions);
      }
    });
    const manager = createOnnxRuntimeManager({
      ortLoader: async () => fake.ort,
      getWasmPaths: () => "chrome-extension://ext-id/entry/ort/",
      isCrossOriginIsolated: () => false,
      getHardwareConcurrency: () => 16
    });

    const handle = await manager.acquireSession({
      modelId: "sensevoice-small-int8",
      modelSource: new Uint8Array([1, 2, 3])
    });

    expect(fake.env.logLevel).toBe("error");
    expect(fake.env.wasm.wasmPaths).toBe("chrome-extension://ext-id/entry/ort/");
    expect(fake.env.wasm.proxy).toBe(false);
    expect(fake.env.wasm.numThreads).toBe(1);
    expect(capturedOptions[0]?.logSeverityLevel).toBe(3);
    expect(capturedOptions[0]?.executionProviders).toEqual(["wasm"]);
    expect(handle.backend).toBe("wasm");
    expect(handle.threads).toBe(1);
    expect(manager.getWasmRuntimeInfo()).toEqual({
      backend: "wasm",
      threads: 1,
      crossOriginIsolated: false
    });
    expect(handle.inputNames).toEqual(["speech", "speech_lengths"]);
    expect(handle.outputNames).toEqual(["ctc_logits"]);
  });

  it("crossOriginIsolated 为 true 时启用多线程 WASM（上限 8 线程）并固定走 wasm EP", async () => {
    expect(resolveOnnxWasmThreads(false, 16)).toBe(1);
    expect(resolveOnnxWasmThreads(true, 16)).toBe(MAX_ONNX_WASM_THREADS);
    expect(resolveOnnxWasmThreads(true, 4)).toBe(4);
    expect(resolveOnnxWasmThreads(true, 1)).toBe(1);
    expect(resolveOnnxWasmThreads(true, 0)).toBe(4);

    const attempted: string[] = [];
    const fake = createFakeOrt({
      onCreate: (ep) => attempted.push(ep)
    });
    const manager = createOnnxRuntimeManager({
      ortLoader: async () => fake.ort,
      isCrossOriginIsolated: () => true,
      getHardwareConcurrency: () => 16
    });

    const handle = await manager.acquireSession({
      modelId: "sensevoice-small-int8",
      modelSource: new ArrayBuffer(8)
    });
    expect(attempted).toEqual(["wasm"]);
    expect(fake.env.wasm.proxy).toBe(false);
    expect(fake.env.wasm.numThreads).toBe(8);
    expect(handle.backend).toBe("wasm");
    expect(handle.threads).toBe(8);
    expect(manager.getSessionBackend("sensevoice-small-int8")).toBe("wasm");
    expect(manager.getWasmRuntimeInfo()).toEqual({
      backend: "wasm",
      threads: 8,
      crossOriginIsolated: true
    });
  });

  it("同模型并发 acquireSession 去重复用同一会话，且空闲超时后自动释放", async () => {
    vi.useFakeTimers();
    const fake = createFakeOrt();
    const manager = createOnnxRuntimeManager({
      ortLoader: async () => fake.ort,
      isCrossOriginIsolated: () => true,
      getHardwareConcurrency: () => 8,
      defaultIdleTimeoutMs: 180_000
    });

    const [h1, h2] = await Promise.all([
      manager.acquireSession({ modelId: "silero-vad", modelSource: new Uint8Array([1]) }),
      manager.acquireSession({ modelId: "silero-vad", modelSource: new Uint8Array([1]) })
    ]);

    expect(fake.createdSessions).toHaveLength(1);
    expect(h1.backend).toBe("wasm");
    expect(h2.backend).toBe("wasm");
    expect(manager.hasActiveSession("silero-vad")).toBe(true);

    await vi.advanceTimersByTimeAsync(179_999);
    expect(manager.hasActiveSession("silero-vad")).toBe(true);
    expect(fake.releasedSessions).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(manager.hasActiveSession("silero-vad")).toBe(false);
    expect(fake.releasedSessions).toHaveLength(1);
  });

  it("活跃 run() 期间延迟释放，待调用结束后再真正 release 底层会话", async () => {
    vi.useFakeTimers();
    const deferred: { resolve?: (value: InferenceSession.ReturnType) => void } = {};
    const fake = createFakeOrt({
      runImpl: () =>
        new Promise((resolve) => {
          deferred.resolve = resolve;
        })
    });
    const manager = createOnnxRuntimeManager({
      ortLoader: async () => fake.ort,
      isCrossOriginIsolated: () => false,
      defaultIdleTimeoutMs: 1_000
    });

    const handle = await manager.acquireSession({
      modelId: "sensevoice-small-int8",
      modelSource: new Uint8Array([1]),
      idleTimeoutMs: 1_000
    });
    const tensor = await manager.createTensor("float32", new Float32Array([0.5]), [1]);
    const runPromise = handle.run({ speech: tensor });

    await vi.advanceTimersByTimeAsync(5_000);
    expect(fake.releasedSessions).toHaveLength(0);

    await manager.releaseSession("sensevoice-small-int8");
    expect(fake.releasedSessions).toHaveLength(0);

    deferred.resolve?.({ ctc_logits: tensor });
    const outputs = await runPromise;
    expect(outputs.ctc_logits).toBe(tensor);

    await Promise.resolve();
    expect(fake.releasedSessions).toHaveLength(1);
    await expect(handle.run({ speech: tensor })).rejects.toThrow(/已释放/);
  });

  it("本地 WASM 会话创建成功才触发 onLocalResourceLoaded，失败与缓存复用不重复触发", async () => {
    const loaded: Array<[string, string]> = [];
    const fake = createFakeOrt();
    const manager = createOnnxRuntimeManager({
      ortLoader: async () => fake.ort,
      isCrossOriginIsolated: () => false,
      onLocalResourceLoaded: (modelId, backend) => loaded.push([modelId, backend])
    });

    await manager.acquireSession({ modelId: "m1", modelSource: new Uint8Array([1]) });
    await manager.acquireSession({ modelId: "m1", modelSource: new Uint8Array([1]) });
    expect(loaded).toEqual([["m1", "wasm"]]);

    const createFailLoaded = vi.fn();
    const createFailed = createOnnxRuntimeManager({
      ortLoader: async () => ({
        env: { wasm: {} },
        InferenceSession: {
          create: vi.fn(async () => {
            throw new Error("session create failed");
          })
        },
        Tensor: class {} as unknown as OnnxRuntimeModuleLike["Tensor"]
      }),
      onLocalResourceLoaded: createFailLoaded
    });
    await expect(
      createFailed.acquireSession({ modelId: "m2", modelSource: new Uint8Array([1]) })
    ).rejects.toThrow("session create failed");
    expect(createFailLoaded).not.toHaveBeenCalled();

    const loaderFailLoaded = vi.fn();
    const loaderFailed = createOnnxRuntimeManager({
      ortLoader: async () => {
        throw new Error("ort load failed");
      },
      onLocalResourceLoaded: loaderFailLoaded
    });
    await expect(
      loaderFailed.acquireSession({ modelId: "m3", modelSource: new Uint8Array([1]) })
    ).rejects.toThrow("ort load failed");
    expect(loaderFailLoaded).not.toHaveBeenCalled();
  });

  it("releaseAll 释放所有已缓存会话", async () => {
    const fake = createFakeOrt();
    const manager = createOnnxRuntimeManager({
      ortLoader: async () => fake.ort,
      isCrossOriginIsolated: () => false,
      defaultIdleTimeoutMs: 0
    });

    await manager.acquireSession({ modelId: "m1", modelSource: new Uint8Array([1]) });
    await manager.acquireSession({ modelId: "m2", modelSource: new Uint8Array([2]) });
    expect(manager.hasActiveSession("m1")).toBe(true);
    expect(manager.hasActiveSession("m2")).toBe(true);

    await manager.releaseAll();
    expect(manager.hasActiveSession("m1")).toBe(false);
    expect(manager.hasActiveSession("m2")).toBe(false);
    expect(fake.releasedSessions).toHaveLength(2);
  });

  it("真实 onnxruntime-web 纯 WASM ESM 产物（InferenceSession 为 class/function）通过 isOnnxRuntimeModuleLike 校验", async () => {
    const bundleUrl = new URL(
      "../../apps/extension/node_modules/onnxruntime-web/dist/ort.wasm.bundle.min.mjs",
      import.meta.url
    ).href;
    const ortModule: Record<string, unknown> = await import(bundleUrl);
    expect(typeof ortModule.InferenceSession).toBe("function");
    expect(isOnnxRuntimeModuleLike(ortModule)).toBe(true);
    expect(isOnnxRuntimeModuleLike(ortModule.default)).toBe(true);
  });
});
