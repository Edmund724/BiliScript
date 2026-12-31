// @vitest-environment node
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Tensor } from "onnxruntime-web";
import {
  createOnnxRuntimeManager,
  type OnnxInferenceSessionLike,
  type OnnxRuntimeModuleLike
} from "../../apps/extension/src/asr/onnx-runtime-manager.js";
import {
  SILERO_VAD_CONTEXT_SAMPLES,
  SILERO_VAD_INPUT_SAMPLES,
  SILERO_VAD_MODEL_ID,
  SILERO_VAD_STATE_SIZE,
  createSileroVadRunner
} from "../../apps/extension/src/asr/silero-vad.js";
import { VAD_FRAME_SAMPLES } from "@biliscript/core/asr/vad-segmenter";

const ROOT = process.cwd();

function toFileUrl(absPath: string): string {
  const posix = absPath.replace(/\\/g, "/");
  return new URL(posix.startsWith("/") ? `file://${posix}` : `file:///${posix}`).href;
}

function createMockTensor(
  type: Tensor.Type,
  data: Tensor.DataType,
  dims: readonly number[],
  disposeSpy: ReturnType<typeof vi.fn>
): Tensor {
  return {
    type,
    data,
    dims,
    location: "cpu",
    size: data.length,
    dispose: disposeSpy,
    getData: vi.fn(async () => data),
    reshape: vi.fn(),
    toDataURL: vi.fn(),
    toImageData: vi.fn()
  } as unknown as Tensor;
}

describe("Chromium Silero VAD v5 ONNX 推理封装（asr/silero-vad）", () => {
  it("复用 OnnxRuntimeManager WASM 会话、维护 64 采样滚动上下文与 LSTM 状态并释放张量", async () => {
    const capturedCalls: Array<{
      input: Float32Array;
      state: Float32Array;
      sr: BigInt64Array;
    }> = [];
    const disposeSpy = vi.fn();
    const createSpy = vi.fn();

    class FakeTensor {
      constructor(type: Tensor.Type, data: Tensor.DataType, dims?: readonly number[]) {
        return createMockTensor(type, data, dims ?? [data.length], disposeSpy);
      }
    }

    let step = 0;
    const ort: OnnxRuntimeModuleLike = {
      env: { wasm: {} },
      InferenceSession: {
        create: vi.fn(async (_source, options) => {
          createSpy(options);
          const session: OnnxInferenceSessionLike = {
            inputNames: ["input", "state", "sr"],
            outputNames: ["output", "stateN"],
            run: vi.fn(async (feeds) => {
              step += 1;
              const inputTensor = feeds.input;
              const stateTensor = feeds.state;
              const srTensor = feeds.sr;
              capturedCalls.push({
                input: new Float32Array(inputTensor?.data as Float32Array),
                state: new Float32Array(stateTensor?.data as Float32Array),
                sr: new BigInt64Array(srTensor?.data as BigInt64Array)
              });
              const nextState = new Float32Array(SILERO_VAD_STATE_SIZE).fill(step * 0.25);
              return {
                output: createMockTensor("float32", new Float32Array([step === 1 ? 0.12 : 0.87]), [1, 1], disposeSpy),
                stateN: createMockTensor("float32", nextState, [2, 1, 128], disposeSpy)
              };
            }),
            release: vi.fn(async () => {})
          };
          return session;
        })
      },
      Tensor: FakeTensor as unknown as OnnxRuntimeModuleLike["Tensor"]
    };

    const localLoaded = vi.fn();
    const runtimeManager = createOnnxRuntimeManager({
      ortLoader: async () => ort,
      isCrossOriginIsolated: () => false,
      onLocalResourceLoaded: localLoaded
    });
    const loadModelBytes = vi.fn(async () => new Uint8Array([1, 2, 3, 4]));
    const runner = createSileroVadRunner({ runtimeManager, loadModelBytes });

    const scorer = await runner.createScorer();
    expect(scorer.kind).toBe("silero");
    expect(localLoaded).toHaveBeenCalledTimes(1);
    expect(localLoaded).toHaveBeenCalledWith(SILERO_VAD_MODEL_ID, "wasm");
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        executionProviders: ["wasm"],
        intraOpNumThreads: 1,
        interOpNumThreads: 1
      })
    );
    expect(runtimeManager.hasActiveSession(SILERO_VAD_MODEL_ID)).toBe(true);

    const frame1 = new Float32Array(VAD_FRAME_SAMPLES).fill(0.5);
    const frame2 = new Float32Array(VAD_FRAME_SAMPLES).fill(0.25);

    const p1 = await scorer.scoreFrame(frame1);
    const p2 = await scorer.scoreFrame(frame2);

    expect(p1).toBeCloseTo(0.12, 5);
    expect(p2).toBeCloseTo(0.87, 5);
    expect(capturedCalls).toHaveLength(2);
    expect(capturedCalls[0]?.input.length).toBe(SILERO_VAD_INPUT_SAMPLES);
    expect(capturedCalls[0]?.input[0]).toBe(0);
    expect(capturedCalls[0]?.input[SILERO_VAD_CONTEXT_SAMPLES]).toBe(0.5);
    expect(capturedCalls[0]?.sr[0]).toBe(16000n);
    expect(capturedCalls[0]?.state[0]).toBe(0);

    expect(capturedCalls[1]?.input[0]).toBe(0.5);
    expect(capturedCalls[1]?.input[SILERO_VAD_CONTEXT_SAMPLES - 1]).toBe(0.5);
    expect(capturedCalls[1]?.input[SILERO_VAD_CONTEXT_SAMPLES]).toBe(0.25);
    expect(capturedCalls[1]?.state[0]).toBeCloseTo(0.25, 5);
    expect(disposeSpy).toHaveBeenCalledTimes(8);

    const scorer2 = await runner.createScorer();
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(loadModelBytes).toHaveBeenCalledTimes(1);
    expect(localLoaded).toHaveBeenCalledTimes(1);
    await scorer2.dispose();
    await scorer.dispose();
    expect(disposeSpy).toHaveBeenCalledTimes(9);
    await runner.release();
    expect(runtimeManager.hasActiveSession(SILERO_VAD_MODEL_ID)).toBe(false);
  });

  it("空闲释放后后续多帧推理自动重建并更新会话句柄，不触发已释放句柄报错", async () => {
    const disposeSpy = vi.fn();
    class FakeTensor {
      constructor(type: Tensor.Type, data: Tensor.DataType, dims?: readonly number[]) {
        return createMockTensor(type, data, dims ?? [data.length], disposeSpy);
      }
    }

    let createdCount = 0;
    const ort: OnnxRuntimeModuleLike = {
      env: { wasm: {} },
      InferenceSession: {
        create: vi.fn(async () => {
          createdCount += 1;
          const id = createdCount;
          let released = false;
          const session: OnnxInferenceSessionLike = {
            inputNames: ["input", "state", "sr"],
            outputNames: ["output", "stateN"],
            run: vi.fn(async () => {
              if (released) {
                throw new Error(`stale session #${id}`);
              }
              return {
                output: createMockTensor("float32", new Float32Array([id === 1 ? 0.2 : 0.8]), [1, 1], disposeSpy),
                stateN: createMockTensor("float32", new Float32Array(SILERO_VAD_STATE_SIZE), [2, 1, 128], disposeSpy)
              };
            }),
            release: vi.fn(async () => {
              released = true;
            })
          };
          return session;
        })
      },
      Tensor: FakeTensor as unknown as OnnxRuntimeModuleLike["Tensor"]
    };

    const runtimeManager = createOnnxRuntimeManager({
      ortLoader: async () => ort,
      isCrossOriginIsolated: () => false
    });
    const loadModelBytes = vi.fn(async () => new Uint8Array([9, 8, 7, 6]));
    const runner = createSileroVadRunner({ runtimeManager, loadModelBytes });

    const scorer = await runner.createScorer();
    const frame = new Float32Array(VAD_FRAME_SAMPLES).fill(0.1);
    expect(await scorer.scoreFrame(frame)).toBeCloseTo(0.2, 5);

    await runtimeManager.releaseSession(SILERO_VAD_MODEL_ID);
    expect(runtimeManager.hasActiveSession(SILERO_VAD_MODEL_ID)).toBe(false);

    expect(await scorer.scoreFrame(frame)).toBeCloseTo(0.8, 5);
    expect(await scorer.scoreFrame(frame)).toBeCloseTo(0.8, 5);
    expect(createdCount).toBe(2);
    expect(loadModelBytes).toHaveBeenCalledTimes(2);
    await scorer.dispose();
    await runner.release();
  });

  it("真实 vendor/silero_vad.onnx 模型在 onnxruntime-web WASM 下可执行推理并区分静音与有声信号", async () => {
    const modelPath = resolve(ROOT, "vendor/silero_vad.onnx");
    expect(existsSync(modelPath)).toBe(true);
    const modelBytes = new Uint8Array(readFileSync(modelPath));
    expect(modelBytes.byteLength).toBeGreaterThan(1_500_000);
    expect(modelBytes.byteLength).toBeLessThan(3_000_000);

    const ortDir = resolve(ROOT, "apps/extension/node_modules/onnxruntime-web/dist");
    const ortUrl = toFileUrl(resolve(ortDir, "ort.wasm.bundle.min.mjs"));
    const wasmDirUrl = `${toFileUrl(ortDir)}/`;

    const runtimeManager = createOnnxRuntimeManager({
      ortLoader: async () => (await import(ortUrl)) as unknown as OnnxRuntimeModuleLike,
      getWasmPaths: () => wasmDirUrl,
      isCrossOriginIsolated: () => false
    });
    const runner = createSileroVadRunner({
      runtimeManager,
      loadModelBytes: async () => modelBytes
    });

    const scorer = await runner.createScorer();
    try {
      const silenceProb = await scorer.scoreFrame(new Float32Array(VAD_FRAME_SAMPLES));
      expect(silenceProb).toBeGreaterThanOrEqual(0);
      expect(silenceProb).toBeLessThan(0.15);

      let maxVoicedProb = 0;
      for (let frameIdx = 0; frameIdx < 24; frameIdx += 1) {
        const voiced = new Float32Array(VAD_FRAME_SAMPLES);
        for (let i = 0; i < VAD_FRAME_SAMPLES; i += 1) {
          const sampleIndex = frameIdx * VAD_FRAME_SAMPLES + i;
          const t = sampleIndex / 16000;
          const syllabicEnv = 0.65 + 0.35 * Math.sin(2 * Math.PI * 4.2 * t);
          const f0 = 135 + 25 * Math.sin(2 * Math.PI * 2.1 * t);
          const signal =
            0.45 * Math.sin(2 * Math.PI * f0 * t) +
            0.35 * Math.sin(2 * Math.PI * (f0 * 3) * t) +
            0.25 * Math.sin(2 * Math.PI * (f0 * 6) * t) +
            0.15 * Math.sin(2 * Math.PI * (f0 * 10) * t);
          voiced[i] = 0.35 * syllabicEnv * signal;
        }
        const prob = await scorer.scoreFrame(voiced);
        if (prob > maxVoicedProb) {
          maxVoicedProb = prob;
        }
      }
      expect(maxVoicedProb).toBeGreaterThan(silenceProb);
      expect(maxVoicedProb).toBeGreaterThan(0.05);
    } finally {
      await scorer.dispose();
      await runner.release();
    }
  });

  it("Firefox 语音包允许 Silero VAD 与许可证，拒绝随包分发 SenseVoice 和其他模型", async () => {
    const buildJs = (await import(toFileUrl(resolve(ROOT, "scripts/build.js")))) as {
      findFirefoxWasmViolations: (files: string[]) => string[];
    };

    expect(
      buildJs.findFirefoxWasmViolations([
        "entry/background.js",
        "entry\\ort\\silero_vad.onnx",
        "entry/ort/silero_vad.LICENSE.md",
        "entry/ort/onnxruntime-web.THIRD_PARTY_NOTICES.txt",
        "entry/ort/model_quant.onnx",
        "assets/custom.onnx"
      ])
    ).toEqual([
      "entry/ort/model_quant.onnx",
      "assets/custom.onnx"
    ]);
  });
});
