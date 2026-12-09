// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BUILTIN_OFFLINE_ASR_PRESET_ID,
  isAsrProviderType,
  isBuiltinOfflineAsrProvider,
  normalizeAsrProviderFields,
  resolveAsrConcurrency
} from "../../extension/asr/asr-provider-normalize.js";
import { buildChunkPlan, streamWavChunks } from "../../extension/asr/chunker.js";
import { createOfflineAsrEngineRegistry, type OfflineAsrEngine } from "../../extension/asr/offline-asr-engine.js";
import { mergeChunkResults } from "../../extension/asr/pipeline.js";
import { createOffscreenOfflineAsrRuntime } from "../../extension/asr/offscreen-offline-asr-runtime.js";
import { createOnnxRuntimeManager, DEFAULT_ONNX_IDLE_TIMEOUT_MS, type OnnxRuntimeModuleLike } from "../../extension/asr/onnx-runtime-manager.js";
import { createAsrDecodeHandler, createAsrProbeHandler } from "../../extension/entry/offscreen-asr.js";
import {
  DEFAULT_ASR_IDLE_GRACE_MS,
  createOffscreenLifetime
} from "../../extension/entry/offscreen-lifecycle.js";
import { testAsrConnection } from "../../extension/asr/provider-test.js";
import { OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR } from "../../extension/asr/sensevoice-engine.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { clearSharedSlots, setupEnvironment } from "../setup.js";

function createFakeAsrPort() {
  const posted: Array<Record<string, unknown>> = [];
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  return {
    posted,
    postMessage: vi.fn((msg: unknown) => {
      posted.push(msg as Record<string, unknown>);
    }),
    onMessage: {
      addListener: (fn: (msg: unknown) => void) => messageListeners.add(fn),
      removeListener: (fn: (msg: unknown) => void) => messageListeners.delete(fn)
    },
    onDisconnect: {
      addListener: (fn: () => void) => disconnectListeners.add(fn),
      removeListener: (fn: () => void) => disconnectListeners.delete(fn)
    }
  };
}

describe("builtin-offline 归一化、30-60s 串行切片与离屏生命周期协同", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("normalize 与 buildChunkPlan / resolveAsrConcurrency 返回 30-60s 短片和 1 并发", async () => {
    expect(isAsrProviderType("builtin-offline")).toBe(true);
    expect(isBuiltinOfflineAsrProvider({ type: "builtin-offline" })).toBe(true);
    expect(isBuiltinOfflineAsrProvider({ presetId: BUILTIN_OFFLINE_ASR_PRESET_ID })).toBe(true);
    expect(resolveAsrConcurrency({ type: "builtin-offline", presetId: BUILTIN_OFFLINE_ASR_PRESET_ID, baseUrl: "" })).toBe(1);

    const normalized = normalizeAsrProviderFields({ type: "builtin-offline" });
    expect(normalized).toEqual({
      presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
      name: "浏览器内置离线",
      type: "builtin-offline",
      baseUrl: "",
      model: "sensevoice-small-int8",
      supportsTimestamps: true,
      enabled: true
    });

    const plan = buildChunkPlan("builtin-offline");
    expect(plan.firstChunkSeconds).toBeGreaterThanOrEqual(30);
    expect(plan.firstChunkSeconds).toBeLessThanOrEqual(60);
    expect(plan.chunkSeconds).toBeGreaterThanOrEqual(30);
    expect(plan.chunkSeconds).toBeLessThanOrEqual(60);

    const wave = new Float32Array(16000 * 80);
    for (let i = 0; i < wave.length; i += 1) {
      wave[i] = 0.25 * Math.sin(i / 40);
    }
    const emitted: Array<{ startSec: number; durationSec: number; pcmLen: number }> = [];
    await streamWavChunks([wave], {
      chunkSeconds: plan.chunkSeconds,
      firstChunkSeconds: plan.firstChunkSeconds,
      skipWavEncode: true,
      decodeSegment: async (seg) => seg as Float32Array,
      onChunk: (chunk) => {
        emitted.push({
          startSec: chunk.startSec,
          durationSec: chunk.durationSec,
          pcmLen: chunk.pcm16k?.length ?? 0
        });
      }
    });
    expect(emitted.length).toBeGreaterThanOrEqual(2);
    expect(emitted.every((c) => c.pcmLen > 0)).toBe(true);
  });

  it("离屏离线 ASR 会话缓存期间暂缓 4 秒回收，3 分钟释放后再恢复正常离屏回收", async () => {
    vi.useFakeTimers();
    const closeRequests: Array<{ reason: string }> = [];
    const lifetime = createOffscreenLifetime({
      closeSelf: (req) => {
        closeRequests.push(req);
      }
    });

    const fakeOrt: OnnxRuntimeModuleLike = {
      env: { wasm: {} },
      InferenceSession: {
        create: vi.fn(async () => ({
          inputNames: ["speech"],
          outputNames: ["ctc_logits"],
          run: vi.fn(async () => ({})),
          release: vi.fn(async () => {})
        }))
      },
      Tensor: class {} as unknown as OnnxRuntimeModuleLike["Tensor"]
    };

    const manager = createOnnxRuntimeManager({
      ortLoader: async () => fakeOrt,
      hasWebGpu: () => false,
      defaultIdleTimeoutMs: DEFAULT_ONNX_IDLE_TIMEOUT_MS,
      onActiveSessionsChanged: (active) => lifetime.setIdleHold(active)
    });

    const port = { onDisconnect: { addListener: vi.fn() } };
    lifetime.trackAsrPort(port);
    await manager.acquireSession({
      modelId: "sensevoice-small-int8",
      modelSource: new Uint8Array([1])
    });
    lifetime.noteAsrTerminal(port);

    await vi.advanceTimersByTimeAsync(DEFAULT_ASR_IDLE_GRACE_MS + 10_000);
    expect(closeRequests).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(DEFAULT_ONNX_IDLE_TIMEOUT_MS);
    await vi.advanceTimersByTimeAsync(DEFAULT_ASR_IDLE_GRACE_MS);
    expect(closeRequests).toEqual([{ reason: "asr-idle" }]);
    lifetime.dispose();
  });

  it("offscreen-asr 探针：模型未下载返回明确提示且不下载；已下载执行 1 秒自检回显 WebGPU/WASM 后端", async () => {
    let installed = false;
    let activeBackend: "webgpu" | "wasm" = "webgpu";
    const syncedForceWasm: boolean[] = [];

    const fakeEngine: OfflineAsrEngine = {
      id: "sensevoice-small-int8",
      modelId: "sensevoice-small-int8",
      sampleRate: 16000,
      isModelInstalled: vi.fn(async () => installed),
      transcribeChunk: vi.fn(),
      selfTest: vi.fn(async (opts) => {
        if (!installed) {
          throw Object.assign(new Error(OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR), {
            kind: "no-asr-config"
          });
        }
        const backend: "webgpu" | "wasm" = opts?.preferredBackend === "wasm" ? "wasm" : activeBackend;
        return { ok: true as const, backend, elapsedMs: 12 };
      }),
      getActiveBackend: () => (installed ? activeBackend : null),
      getLastBackend: () => (installed ? activeBackend : null),
      release: vi.fn(async () => {})
    };

    const fakeRuntime = {
      modelRuntime: {} as never,
      engineRegistry: createOfflineAsrEngineRegistry([fakeEngine]),
      resolveEngine: () => fakeEngine,
      syncForceWasm: vi.fn(async (flag: boolean) => {
        syncedForceWasm.push(flag);
      }),
      notifyBackendUsed: vi.fn()
    };

    const probe = createAsrProbeHandler({
      onTaskTerminal: vi.fn(),
      loadOfflineRuntime: async () => fakeRuntime
    });

    const p1 = createFakeAsrPort();
    await probe({ type: "builtin-offline", model: "sensevoice-small-int8", language: "auto" }, p1);
    expect(p1.posted[0]).toEqual({
      type: "probe-result",
      ok: false,
      error: OFFLINE_MODEL_NOT_INSTALLED_TEST_ERROR,
      kind: "no-asr-config"
    });

    installed = true;
    const p2 = createFakeAsrPort();
    await probe(
      { type: "builtin-offline", model: "sensevoice-small-int8", language: "zh", forceWasm: false },
      p2
    );
    expect(p2.posted[0]).toEqual({
      type: "probe-result",
      ok: true,
      backend: "webgpu",
      message: "本地自检通过（后端：WebGPU）"
    });
    expect(fakeRuntime.notifyBackendUsed).toHaveBeenCalledWith("sensevoice-small-int8", "webgpu");

    const p3 = createFakeAsrPort();
    await probe(
      { type: "builtin-offline", model: "sensevoice-small-int8", language: "zh", forceWasm: true },
      p3
    );
    expect(p3.posted[0]).toEqual({
      type: "probe-result",
      ok: true,
      backend: "wasm",
      message: "本地自检通过（后端：WASM CPU）"
    });
    expect(syncedForceWasm).toEqual([false, true]);
  });

  it("testAsrConnection 针对 builtin-offline 跳过 baseUrl/Key 校验，透传 forceWasm 并回显自检后端", async () => {
    setupEnvironment();
    clearSharedSlots();
    const postedTasks: unknown[] = [];

    const connect = vi.fn(() => {
      const msgListeners: Array<(msg: unknown) => void> = [];
      return {
        name: "asr-decode",
        postMessage: vi.fn((msg: unknown) => {
          postedTasks.push(msg);
          queueMicrotask(() => {
            msgListeners.forEach((fn) =>
              fn({
                type: "probe-result",
                ok: true,
                backend: "wasm",
                message: "本地自检通过（后端：WASM CPU）"
              })
            );
          });
        }),
        onMessage: { addListener: (fn: (msg: unknown) => void) => msgListeners.push(fn) },
        onDisconnect: { addListener: vi.fn() },
        disconnect: vi.fn()
      };
    });

    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome.runtime,
        getURL: (p: string) => `chrome-extension://test-ext/${p}`,
        sendMessage: vi.fn((_msg: unknown, cb?: (resp: unknown) => void) => {
          cb?.({ ok: true });
          return undefined;
        }),
        connect
      },
      storage: {
        sync: {
          get: vi.fn(async () => ({ asrLanguage: "zh" }))
        },
        local: {
          get: vi.fn(async () => ({ offlineAsrForceWasm: true }))
        }
      }
    });

    const result = await testAsrConnection({
      type: "builtin-offline",
      presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
      baseUrl: "",
      model: ""
    });

    expect(result).toEqual({
      ok: true,
      backend: "wasm",
      message: "本地自检通过（后端：WASM CPU）"
    });
    expect(postedTasks).toEqual([
      {
        action: "asr-probe",
        task: {
          presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
          type: "builtin-offline",
          baseUrl: "",
          model: "sensevoice-small-int8",
          language: "zh",
          forceWasm: true
        }
      }
    ]);
  });

  it("切换强制 WASM 时立即释放不匹配的 WebGPU 会话", async () => {
    const released: string[] = [];
    const fakeOrt: OnnxRuntimeModuleLike = {
      env: { wasm: {} },
      InferenceSession: {
        create: vi.fn(async (_src, opts) => {
          const ep = String(opts?.executionProviders?.[0] ?? "wasm");
          return {
            inputNames: ["speech", "speech_lengths", "language", "textnorm"],
            outputNames: ["ctc_logits", "encoder_out_lens"],
            run: vi.fn(async () => ({})),
            release: vi.fn(async () => {
              released.push(ep);
            })
          };
        })
      },
      Tensor: class {} as unknown as OnnxRuntimeModuleLike["Tensor"]
    };
    const runtimeManager = createOnnxRuntimeManager({
      ortLoader: async () => fakeOrt,
      hasWebGpu: () => true
    });
    const fakeStore = {
      getStatus: vi.fn(async (spec) => ({
        modelId: spec.id,
        installed: true,
        installedBytes: spec.totalBytes,
        totalBytes: spec.totalBytes,
        sourceId: "modelscope" as const
      })),
      openPartWriter: vi.fn(),
      commitPartFile: vi.fn(),
      removePartFile: vi.fn(),
      cleanupPartFiles: vi.fn(),
      writeManifest: vi.fn(),
      verifyIntegrity: vi.fn(async () => true),
      readFileBytes: vi.fn(async () => new Uint8Array([1])),
      readFileText: vi.fn(async () => ""),
      deleteModel: vi.fn(async () => {})
    };
    const runtime = createOffscreenOfflineAsrRuntime({
      withTask: (run) => run(),
      store: fakeStore,
      runtimeManager
    });

    await runtimeManager.acquireSession({
      modelId: "sensevoice-small-int8",
      modelSource: new Uint8Array([1]),
      preferredBackend: "auto"
    });
    expect(runtimeManager.getSessionBackend("sensevoice-small-int8")).toBe("webgpu");

    const resp = await runtime.modelRuntime.handleMessage({
      type: "offscreen-offline-asr-model",
      op: "set-force-wasm",
      modelId: "sensevoice-small-int8",
      forceWasm: true
    });
    expect(resp.ok).toBe(true);
    if (resp.ok) {
      expect(resp.status.forceWasm).toBe(true);
      expect(resp.status.activeBackend).toBeNull();
    }
    expect(released).toEqual(["webgpu"]);
    expect(runtimeManager.hasActiveSession("sensevoice-small-int8")).toBe(false);
  });

  it("offscreen-asr 解码管线：builtin-offline 串行推理多片并产出合并后准确时间戳", async () => {
    setupEnvironment();
    clearSharedSlots();
    installMinimalChromeHost({
      preserveExisting: true,
      replies: {
        "get-asr-runtime-config": () => ({
          ok: true,
          asrAutoFallback: true,
          activeAsrProviderId: "offline-1",
          providers: [
            {
              id: "offline-1",
              presetId: BUILTIN_OFFLINE_ASR_PRESET_ID,
              name: "浏览器内置离线",
              type: "builtin-offline",
              baseUrl: "",
              model: "sensevoice-small-int8",
              supportsTimestamps: true,
              enabled: true
            }
          ],
          activeKey: "",
          asrLanguage: "zh",
          offlineAsrForceWasm: false
        })
      }
    });

    let activeInFlight = 0;
    let maxInFlight = 0;
    let callCount = 0;

    const fakeEngine: OfflineAsrEngine = {
      id: "sensevoice-small-int8",
      modelId: "sensevoice-small-int8",
      sampleRate: 16000,
      isModelInstalled: vi.fn(async () => true),
      transcribeChunk: vi.fn(async (pcm16k) => {
        activeInFlight += 1;
        maxInFlight = Math.max(maxInFlight, activeInFlight);
        const idx = callCount++;
        await new Promise((r) => setTimeout(r, 10));
        activeInFlight -= 1;
        return {
          backend: "webgpu" as const,
          durationSec: pcm16k.length / 16000,
          text: `第${idx + 1}片。`,
          segments: [{ from: 0.5, to: 2.0, content: `第${idx + 1}片。` }]
        };
      }),
      selfTest: vi.fn(),
      getActiveBackend: () => "webgpu",
      getLastBackend: () => "webgpu",
      release: vi.fn(async () => {})
    };

    const fakeRuntime = {
      modelRuntime: {} as never,
      engineRegistry: createOfflineAsrEngineRegistry([fakeEngine]),
      resolveEngine: () => fakeEngine,
      syncForceWasm: vi.fn(async () => {}),
      notifyBackendUsed: vi.fn()
    };

    const mono40s = new Float32Array(16000 * 40);
    for (let i = 0; i < mono40s.length; i += 1) {
      mono40s[i] = 0.2 * Math.sin(i / 50);
    }
    class FakeAudioContext {
      decodeAudioData = vi.fn(async () => ({
        duration: 40,
        numberOfChannels: 1,
        sampleRate: 16000,
        length: mono40s.length,
        getChannelData: () => mono40s
      }));
      close = vi.fn(async () => {});
    }
    class FakeOfflineAudioContext {
      createBufferSource() {
        return { buffer: null, connect: vi.fn(), start: vi.fn() };
      }
      destination = {};
      startRendering = vi.fn(async () => ({ getChannelData: () => mono40s }));
    }
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);

    const ftyp = new Uint8Array(32);
    ftyp[3] = 32;
    ftyp.set([0x66, 0x74, 0x79, 0x70], 4);
    const moofSize = 8 + 16 + (8 + 24 + (8 + 4 + 4 + 4 + 8));
    const pairSize = moofSize + (8 + 171);
    const fmp4 = new Uint8Array(ftyp.length + pairSize * 2);
    fmp4.set(ftyp, 0);
    for (let i = 0; i < 2; i += 1) {
      const base = ftyp.length + i * pairSize;
      const moof = fmp4.subarray(base, base + moofSize);
      moof[3] = moofSize;
      moof.set([0x6d, 0x6f, 0x6f, 0x66], 4);
      moof[11] = 16;
      moof.set([0x6d, 0x66, 0x68, 0x64], 12);
      moof[23] = i + 1;
      const traf = 24;
      moof[traf + 3] = 8 + 24 + (8 + 4 + 4 + 4 + 8);
      moof.set([0x74, 0x72, 0x61, 0x66], traf + 4);
      const tfhd = traf + 8;
      moof[tfhd + 3] = 24;
      moof.set([0x74, 0x66, 0x68, 0x64], tfhd + 4);
      moof[tfhd + 15] = 1;
      moof[tfhd + 18] = 4;
      moof[tfhd + 23] = 171;
      const trun = tfhd + 24;
      moof[trun + 3] = 28;
      moof.set([0x74, 0x72, 0x75, 0x6e], trun + 4);
      moof[trun + 10] = 0x03;
      moof[trun + 11] = 0x01;
      moof[trun + 15] = 1;
      moof[trun + 19] = 8;
      moof[trun + 22] = 4;
      moof[trun + 27] = 171;
      const mdat = fmp4.subarray(base + moofSize, base + pairSize);
      mdat[3] = 179;
      mdat.set([0x6d, 0x64, 0x61, 0x74], 4);
      mdat.fill(0x21, 8);
    }

    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: { method?: string }) => {
        if (init?.method === "HEAD") {
          return { ok: true, status: 200, headers: { get: () => String(fmp4.length) } };
        }
        return { ok: true, status: 200, arrayBuffer: async () => fmp4.buffer };
      })
    );

    const decode = createAsrDecodeHandler({
      onTaskTerminal: vi.fn(),
      loadOfflineRuntime: async () => fakeRuntime
    });
    const port = createFakeAsrPort();
    await decode({ audioUrl: "https://upos-sz-mirror.bilivideo.com/audio.m4s" }, port);

    const chunkResults = port.posted.filter((m) => m.type === "chunk-result");
    const done = port.posted.find((m) => m.type === "done");
    expect(done).toMatchObject({ type: "done", failedChunks: 0 });
    expect(maxInFlight).toBe(1);
    expect(chunkResults.length).toBeGreaterThanOrEqual(2);

    const merged = mergeChunkResults(
      chunkResults.map((m) => ({
        index: Number(m.index),
        startSec: Number(m.startSec),
        durationSec: Number(m.durationSec),
        overlapLeadSec: Number(m.overlapLeadSec ?? 0),
        result: m.result as never
      }))
    );
    expect(merged.length).toBeGreaterThanOrEqual(2);
    expect(merged[0]?.content).toBe("第1片。");
    expect(merged[0]?.from).toBeCloseTo(0.5, 2);
    expect((merged[1]?.from ?? 0)).toBeGreaterThan(25);
  });
});
