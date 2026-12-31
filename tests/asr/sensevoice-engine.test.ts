// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InferenceSession, Tensor } from "onnxruntime-web";
import { createOfflineAsrEngineRegistry } from "../../apps/extension/src/asr/offline-asr-engine.js";
import { SENSEVOICE_SMALL_INT8_MODEL_ID, SENSEVOICE_SMALL_INT8_SPEC } from "../../apps/extension/src/asr/offline-model-registry.js";
import type { OfflineModelStore } from "../../apps/extension/src/asr/offline-model-store.js";
import {
  DEFAULT_ONNX_IDLE_TIMEOUT_MS,
  createOnnxRuntimeManager,
  type OnnxInferenceSessionLike,
  type OnnxRuntimeModuleLike
} from "../../apps/extension/src/asr/onnx-runtime-manager.js";
import {
  OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR,
  SENSEVOICE_LANGUAGE_IDS,
  SENSEVOICE_TEXTNORM_WITH_ITN,
  createSenseVoiceEngine,
  resolveSenseVoiceLanguageId
} from "../../apps/extension/src/asr/sensevoice-engine.js";

function makeFakeTensor(type: Tensor.Type, data: Tensor.DataType, dims?: readonly number[]): Tensor {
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

function makeFakeStore(installed: boolean): OfflineModelStore {
  const mvnText = [
    "<Nnet>",
    "<AddShift> 560 560",
    `<LearnRateCoef> 0 [ ${new Array(560).fill("0").join(" ")} ]`,
    "<Rescale> 560 560",
    `<LearnRateCoef> 0 [ ${new Array(560).fill("1").join(" ")} ]`,
    "</Nnet>"
  ].join("\n");
  const tokensText = JSON.stringify(["<blank>", "<|zh|>", "▁你", "好", "。"]);
  return {
    getStatus: vi.fn(async (spec) => ({
      modelId: spec.id,
      installed,
      installedBytes: installed ? spec.totalBytes : 0,
      totalBytes: spec.totalBytes,
      ...(installed ? { sourceId: "modelscope" as const, installedAt: 1000 } : {})
    })),
    openPartWriter: vi.fn(),
    commitPartFile: vi.fn(),
    removePartFile: vi.fn(),
    cleanupPartFiles: vi.fn(),
    writeManifest: vi.fn(),
    verifyIntegrity: vi.fn(async () => installed),
    readFileBytes: vi.fn(async () => new Uint8Array([1, 2, 3, 4])),
    readFileText: vi.fn(async (_modelId, name) => (name === "tokens.json" ? tokensText : mvnText)),
    deleteModel: vi.fn(async () => {})
  };
}

function makeCtcOutput(vocabSize = 5): InferenceSession.ReturnType {
  const frameIds = [1, 1, 1, 1, 2, 3, 4];
  const logits = new Float32Array(frameIds.length * vocabSize);
  logits.fill(-5);
  frameIds.forEach((id, t) => {
    logits[t * vocabSize + id] = 5;
  });
  return {
    ctc_logits: makeFakeTensor("float32", logits, [1, frameIds.length, vocabSize]),
    encoder_out_lens: makeFakeTensor("int32", new Int32Array([frameIds.length]), [1])
  };
}

function makeFakeOrt(options: {
  onRun?: (ep: string, feeds: InferenceSession.FeedsType) => void;
  onOutputCreated?: (output: InferenceSession.ReturnType) => void;
} = {}) {
  const createdEps: string[] = [];
  const releasedEps: string[] = [];
  const recordedFeeds: Array<{ ep: string; feeds: InferenceSession.FeedsType }> = [];

  class FakeTensor {
    constructor(type: Tensor.Type, data: Tensor.DataType, dims?: readonly number[]) {
      return makeFakeTensor(type, data, dims);
    }
  }

  const ort: OnnxRuntimeModuleLike = {
    env: { wasm: {} },
    InferenceSession: {
      create: vi.fn(async (_source, sessionOptions) => {
        const firstEp = sessionOptions?.executionProviders?.[0];
        const ep = typeof firstEp === "string" ? firstEp : (firstEp?.name ?? "wasm");
        createdEps.push(ep);
        const session: OnnxInferenceSessionLike = {
          inputNames: ["speech", "speech_lengths", "language", "textnorm"],
          outputNames: ["ctc_logits", "encoder_out_lens"],
          run: vi.fn(async (feeds) => {
            recordedFeeds.push({ ep, feeds });
            options.onRun?.(ep, feeds);
            const output = makeCtcOutput();
            options.onOutputCreated?.(output);
            return output;
          }),
          release: vi.fn(async () => {
            releasedEps.push(ep);
          })
        };
        return session;
      })
    },
    Tensor: FakeTensor as unknown as OnnxRuntimeModuleLike["Tensor"]
  };

  return { ort, createdEps, releasedEps, recordedFeeds };
}

function makePcm1s(): Float32Array {
  const pcm = new Float32Array(16000);
  for (let i = 0; i < pcm.length; i += 1) {
    pcm[i] = 0.2 * Math.sin((2 * Math.PI * 440 * i) / 16000);
  }
  return pcm;
}

describe("SenseVoice 离线引擎与可插拔注册表（asr/sensevoice-engine）", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("严格按官方 ONNX 签名构造 4 路输入张量并映射语种 ID", async () => {
    expect(resolveSenseVoiceLanguageId("auto")).toBe(SENSEVOICE_LANGUAGE_IDS.auto);
    expect(resolveSenseVoiceLanguageId("zh-CN")).toBe(SENSEVOICE_LANGUAGE_IDS.zh);
    expect(resolveSenseVoiceLanguageId("en-US")).toBe(SENSEVOICE_LANGUAGE_IDS.en);
    expect(resolveSenseVoiceLanguageId("zh-HK")).toBe(SENSEVOICE_LANGUAGE_IDS.yue);
    expect(resolveSenseVoiceLanguageId("ja")).toBe(SENSEVOICE_LANGUAGE_IDS.ja);
    expect(resolveSenseVoiceLanguageId("ko")).toBe(SENSEVOICE_LANGUAGE_IDS.ko);

    const fake = makeFakeOrt();
    const runtimeManager = createOnnxRuntimeManager({
      ortLoader: async () => fake.ort,
      isCrossOriginIsolated: () => true,
      getHardwareConcurrency: () => 8,
      defaultIdleTimeoutMs: DEFAULT_ONNX_IDLE_TIMEOUT_MS
    });
    const engine = createSenseVoiceEngine({
      store: makeFakeStore(true),
      runtimeManager
    });
    const registry = createOfflineAsrEngineRegistry([engine]);
    expect(registry.getByModelId(SENSEVOICE_SMALL_INT8_MODEL_ID)).toBe(engine);

    const res = await engine.transcribeChunk(makePcm1s(), { language: "zh", chunkOffsetSec: 12 });
    expect(res.backend).toBe("wasm");
    expect(res.text).toBe("你好。");
    expect(res.segments).toHaveLength(1);
    expect(res.segments[0]?.from).toBe(12);
    expect(res.segments[0]?.content).toBe("你好。");

    const call = fake.recordedFeeds[0]!;
    expect(call.ep).toBe("wasm");
    expect(call.feeds.speech?.dims).toEqual([1, 17, 560]);
    expect(Array.from(call.feeds.speech_lengths?.data as Int32Array)).toEqual([17]);
    expect(Array.from(call.feeds.language?.data as Int32Array)).toEqual([3]);
    expect(Array.from(call.feeds.textnorm?.data as Int32Array)).toEqual([SENSEVOICE_TEXTNORM_WITH_ITN]);
  });

  it("warmUp 并发预热与后续转写复用同一会话及词表，且在 dispose 输出张量前零拷贝解码", async () => {
    const outputsCreated: InferenceSession.ReturnType[] = [];
    const fake = makeFakeOrt({
      onOutputCreated: (output) => {
        outputsCreated.push(output);
      }
    });
    const store = makeFakeStore(true);
    const runtimeManager = createOnnxRuntimeManager({
      ortLoader: async () => fake.ort,
      isCrossOriginIsolated: () => true,
      getHardwareConcurrency: () => 8
    });
    const engine = createSenseVoiceEngine({ store, runtimeManager });

    await Promise.all([engine.warmUp?.(), engine.transcribeChunk(makePcm1s(), { language: "auto" })]);
    expect(fake.createdEps).toEqual(["wasm"]);
    expect(store.readFileBytes).toHaveBeenCalledTimes(1);
    expect(store.readFileText).toHaveBeenCalledTimes(2);
    expect(outputsCreated[0]?.ctc_logits?.dispose).toHaveBeenCalledTimes(1);

    const missingStore = makeFakeStore(false);
    const missingEngine = createSenseVoiceEngine({ store: missingStore, runtimeManager });
    await missingEngine.warmUp?.();
    expect(missingStore.readFileBytes).not.toHaveBeenCalled();
  });

  it("空闲 3 分钟自动释放推理会话并保留 OPFS 文件，下次调用自动重新加载", async () => {
    vi.useFakeTimers();
    const activeTransitions: boolean[] = [];
    const localLoaded: Array<[string, string]> = [];
    const fake = makeFakeOrt();
    const store = makeFakeStore(true);
    const runtimeManager = createOnnxRuntimeManager({
      ortLoader: async () => fake.ort,
      isCrossOriginIsolated: () => true,
      getHardwareConcurrency: () => 8,
      defaultIdleTimeoutMs: DEFAULT_ONNX_IDLE_TIMEOUT_MS,
      onActiveSessionsChanged: (hasActive) => activeTransitions.push(hasActive),
      onLocalResourceLoaded: (modelId, backend) => localLoaded.push([modelId, backend])
    });
    const engine = createSenseVoiceEngine({ store, runtimeManager });

    await engine.transcribeChunk(makePcm1s());
    expect(engine.getActiveBackend()).toBe("wasm");
    expect(activeTransitions).toEqual([true]);
    expect(localLoaded).toEqual([[SENSEVOICE_SMALL_INT8_MODEL_ID, "wasm"]]);

    await vi.advanceTimersByTimeAsync(179_999);
    expect(engine.getActiveBackend()).toBe("wasm");
    expect(fake.releasedEps).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(1);
    expect(engine.getActiveBackend()).toBeNull();
    expect(fake.releasedEps).toEqual(["wasm"]);
    expect(activeTransitions).toEqual([true, false]);
    expect(store.deleteModel).not.toHaveBeenCalled();

    const second = await engine.transcribeChunk(makePcm1s());
    expect(second.backend).toBe("wasm");
    expect(fake.createdEps).toEqual(["wasm", "wasm"]);
    expect(localLoaded).toEqual([
      [SENSEVOICE_SMALL_INT8_MODEL_ID, "wasm"],
      [SENSEVOICE_SMALL_INT8_MODEL_ID, "wasm"]
    ]);
  });

  it("未下载模型时 selfTest 直接拒绝且不触发任何写入；已下载时跑 1 秒音频自检回显 WASM 线程数", async () => {
    const missingStore = makeFakeStore(false);
    const missingEngine = createSenseVoiceEngine({ store: missingStore });
    await expect(missingEngine.selfTest()).rejects.toThrow(OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR);
    expect(missingStore.openPartWriter).not.toHaveBeenCalled();

    const fake = makeFakeOrt();
    const runtimeManager = createOnnxRuntimeManager({
      ortLoader: async () => fake.ort,
      isCrossOriginIsolated: () => true,
      getHardwareConcurrency: () => 16
    });
    const readyEngine = createSenseVoiceEngine({
      store: makeFakeStore(true),
      runtimeManager
    });
    const testRes = await readyEngine.selfTest();
    expect(testRes.ok).toBe(true);
    expect(testRes.backend).toBe("wasm");
    expect(testRes.threads).toBe(8);
    expect(fake.createdEps).toEqual(["wasm"]);
    expect(SENSEVOICE_SMALL_INT8_SPEC.id).toBe(SENSEVOICE_SMALL_INT8_MODEL_ID);
  });
});
