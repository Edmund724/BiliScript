// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { bridgeAsrConfigHash, bridgeAsrConfigKey } from "../../apps/extension/src/agent-bridge/asr-config.js";
import {
  createAsrDecodeSession,
  createAsrProbeSession,
  resolveAsrProvider,
  type AsrAdapterFn,
  type AsrChunkRecovery,
  type AsrProbeSessionPorts,
  type AsrRuntimeConfig,
  type AsrSessionPorts
} from "../../apps/extension/src/entry/offscreen-asr-session.js";
import {
  ASR_PENDING_CHUNKS_LIMIT_MESSAGE,
  type AsrDecodePort,
  type TranscriptionResult
} from "../../apps/extension/src/asr/protocol.js";
import {
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT,
  type HostPermissionResult
} from "../../apps/extension/src/core/host-permissions.js";
import { formatAsrFailureDetail } from "@biliscript/core/settings/asr-failure-notice";
import { createCloudAsrTranscriber } from "@biliscript/core/asr/cloud-dispatch";
import { runAsrPortSession } from "../../apps/extension/src/asr/port-session.js";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import {
  SILICONFLOW_ASR_PRESET_ID,
  SILICONFLOW_SENSEVOICE_MODEL_ID,
  TENCENT_ASR_AUTO_ENGINE,
  VAD_TIMESTAMP_HINT_LABEL
} from "@biliscript/core/settings/presets";
import { SILICONFLOW_BILLING_CUTOFF_MS } from "@biliscript/core/asr/siliconflow-billing-guard";
import type { SileroVadRunner } from "../../apps/extension/src/asr/silero-vad.js";
import type { OfflineAsrEngine } from "../../apps/extension/src/asr/offline-asr-engine.js";
import type { OffscreenOfflineAsrRuntime } from "../../apps/extension/src/asr/offscreen-offline-asr-runtime.js";

const ASR_BASE_URL = "https://api.siliconflow.cn/v1";
const SAMPLE_RATE = 16000;

const RUNTIME_CONFIG_BASE: AsrRuntimeConfig = {
  asrAutoFallback: true,
  activeAsrProviderId: "p1",
  providers: [
    {
      id: "p1",
      type: "openai-transcriptions",
      name: "硅基流动",
      presetId: "preset-siliconflow",
      baseUrl: ASR_BASE_URL,
      model: "FunASR-Nano-2512",
      supportsTimestamps: true,
      enabled: true
    }
  ],
  activeKey: "sk-test",
  asrLanguage: "auto"
};

function makeSpeechPcm(durationSec: number, amplitude = 0.25): Float32Array {
  const len = Math.round(durationSec * SAMPLE_RATE);
  const pcm = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.5 * t);
    pcm[i] = amplitude * env * Math.sin(2 * Math.PI * 300 * t);
  }
  return pcm;
}

function createMemoryPort() {
  const posted: Array<Record<string, unknown>> = [];
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const port: AsrDecodePort = {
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
  return {
    port,
    posted,
    disconnect: () => {
      for (const fn of [...disconnectListeners]) {
        fn();
      }
    }
  };
}

function makeSegmentSource(
  segments: Uint8Array[]
): AsyncIterableIterator<{ segment: Uint8Array }> {
  async function* gen() {
    for (const segment of segments) {
      yield { segment };
    }
  }
  return gen();
}

function createDecodeFixture(overrides: Partial<AsrSessionPorts> & { pcmSegments?: Float32Array[] } = {}) {
  const { pcmSegments = [makeSpeechPcm(60), makeSpeechPcm(60)], ...portOverrides } = overrides;
  const onTaskTerminal = vi.fn();
  const decoderClose = vi.fn();
  const openAudioSource = vi.fn(() =>
    makeSegmentSource(pcmSegments.map((_, index) => new Uint8Array([index])))
  );
  const createAudioDecoder = vi.fn(() => ({
    decode: async (bytes: Uint8Array) => pcmSegments[bytes[0] ?? 0] ?? makeSpeechPcm(10),
    close: decoderClose
  }));
  const defaultAdapter: AsrAdapterFn = vi.fn(async () => ({
    text: "默认识别文本",
    segments: [{ start: 0, end: 2, text: "默认识别文本" }]
  }));
  const ports: AsrSessionPorts = {
    onTaskTerminal,
    loadRuntimeConfig: async () => RUNTIME_CONFIG_BASE,
    checkPermissions: async () => ({ granted: true, status: "granted" }),
    resolveAdapter: () => defaultAdapter,
    openAudioSource,
    createAudioDecoder,
    ...portOverrides
  };
  const handler = createAsrDecodeSession(ports);
  return { handler, ports, onTaskTerminal, openAudioSource, createAudioDecoder, decoderClose, defaultAdapter };
}

function createProbeFixture(overrides: Partial<AsrProbeSessionPorts> = {}) {
  const onTaskTerminal = vi.fn();
  const adapterCalls: Array<{ type: string; isolatedProbe?: boolean; args: Parameters<AsrAdapterFn>[0] }> = [];
  const defaultAdapter: AsrAdapterFn = vi.fn(async () => ({ text: "" }));
  const ports: AsrProbeSessionPorts = {
    onTaskTerminal,
    checkPermissions: async () => ({ granted: true, status: "granted" }),
    resolveAdapter: (type, options) => async (args) => {
      adapterCalls.push({ type, ...(options?.isolatedProbe !== undefined ? { isolatedProbe: options.isolatedProbe } : {}), args });
      return defaultAdapter(args);
    },
    ...overrides
  };
  const handler = createAsrProbeSession(ports);
  return { handler, ports, onTaskTerminal, adapterCalls, defaultAdapter };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("resolveAsrProvider 配置解析与结构化 skip 原因", () => {
  it("三档策略门禁：auto 仅放行 always，on-demand 放行 always/on-demand 并阻断 manual，manual 始终放行", () => {
    expect(() => resolveAsrProvider({ ...RUNTIME_CONFIG_BASE, asrAutoFallback: false })).toThrowError(
      expect.objectContaining({
        code: "asr-skip",
        reason: "asr-disabled",
        message: "ASR 自动回退未开启"
      })
    );
    expect(() => resolveAsrProvider({ ...RUNTIME_CONFIG_BASE, asrAutoFallback: "on-demand" })).toThrowError(
      expect.objectContaining({ code: "asr-skip", reason: "asr-disabled" })
    );
    expect(() => resolveAsrProvider({ ...RUNTIME_CONFIG_BASE, asrAutoFallback: "manual" })).toThrowError(
      expect.objectContaining({ code: "asr-skip", reason: "asr-disabled" })
    );
    const { asrAutoFallback: _omitted, ...withoutFlag } = RUNTIME_CONFIG_BASE;
    expect(() => resolveAsrProvider(withoutFlag)).toThrowError(
      expect.objectContaining({ code: "asr-skip", reason: "asr-disabled" })
    );

    expect(
      resolveAsrProvider({ ...RUNTIME_CONFIG_BASE, asrAutoFallback: "on-demand" }, { trigger: "on-demand" }).id
    ).toBe("p1");
    expect(
      resolveAsrProvider({ ...RUNTIME_CONFIG_BASE, asrAutoFallback: "always" }, { trigger: "on-demand" }).id
    ).toBe("p1");
    expect(() =>
      resolveAsrProvider({ ...RUNTIME_CONFIG_BASE, asrAutoFallback: "manual" }, { trigger: "on-demand" })
    ).toThrowError(expect.objectContaining({ code: "asr-skip", reason: "asr-disabled" }));

    expect(resolveAsrProvider(withoutFlag, { manual: true }).id).toBe("p1");
    expect(
      resolveAsrProvider({ ...RUNTIME_CONFIG_BASE, asrAutoFallback: "manual" }, { trigger: "manual" }).id
    ).toBe("p1");
  });

  it("平台列表为空抛 no-asr-config；activeAsrProviderId 为空或悬空回退首项；配置齐全附 Key 与语言", () => {
    expect(() =>
      resolveAsrProvider({ ...RUNTIME_CONFIG_BASE, providers: [], activeAsrProviderId: "" })
    ).toThrowError(
      expect.objectContaining({
        code: "asr-skip",
        reason: "no-asr-config",
        message: "没有激活的语音识别平台"
      })
    );

    expect(resolveAsrProvider({ ...RUNTIME_CONFIG_BASE, activeAsrProviderId: "" })).toMatchObject({
      id: "p1",
      apiKey: "sk-test"
    });
    expect(resolveAsrProvider({ ...RUNTIME_CONFIG_BASE, activeAsrProviderId: "ghost" })).toMatchObject({
      id: "p1",
      apiKey: "sk-test"
    });
    expect(resolveAsrProvider(RUNTIME_CONFIG_BASE)).toMatchObject({
      id: "p1",
      type: "openai-transcriptions",
      apiKey: "sk-test",
      language: "auto"
    });
  });

  it("12/14 后硅基流动 XingChenAGI 未确认时同时阻断 auto 与 manual；已确认与 SenseVoiceSmall 放行", () => {
    vi.spyOn(Date, "now").mockReturnValue(SILICONFLOW_BILLING_CUTOFF_MS + 1000);
    const sfConfig: AsrRuntimeConfig = {
      ...RUNTIME_CONFIG_BASE,
      providers: [
        {
          id: "p_sf",
          type: "openai-transcriptions",
          name: "硅基流动",
          presetId: SILICONFLOW_ASR_PRESET_ID,
          baseUrl: ASR_BASE_URL,
          model: "XingChenAGI/XingChenASR-V3.2",
          supportsTimestamps: true,
          enabled: true
        }
      ],
      activeAsrProviderId: "p_sf",
      asrSiliconFlowPaidConfirmed: false
    };

    expect(() => resolveAsrProvider(sfConfig)).toThrowError(
      expect.objectContaining({ code: "asr-skip", reason: "asr-siliconflow-paid-blocked" })
    );
    expect(() => resolveAsrProvider(sfConfig, { manual: true })).toThrowError(
      expect.objectContaining({ code: "asr-skip", reason: "asr-siliconflow-paid-blocked" })
    );
    expect(
      resolveAsrProvider({ ...sfConfig, asrSiliconFlowPaidConfirmed: true }, { manual: true }).id
    ).toBe("p_sf");

    const senseVoiceConfig: AsrRuntimeConfig = {
      ...sfConfig,
      providers: [{ ...sfConfig.providers![0], model: SILICONFLOW_SENSEVOICE_MODEL_ID }]
    };
    expect(resolveAsrProvider(senseVoiceConfig).model).toBe(SILICONFLOW_SENSEVOICE_MODEL_ID);
  });
});

function memoryRecovery() {
  const records = new Map<number, { config: string; hash: string; result: TranscriptionResult }>();
  const storage: AsrChunkRecovery = {
    async lookup(_id, config, index, hash) {
      const entry = records.get(index);
      if (!entry) return null;
      if (entry.config !== config) throw new Error("转写配置已变更");
      if (entry.hash !== hash) throw new Error("音频片段已变更");
      return entry.result;
    },
    async save(_id, config, index, hash, result) {
      records.set(index, { config, hash, result });
    }
  };
  return { storage, records };
}

const resumeTask = { sourceMode: "stream", trigger: "manual", recoveryId: "progress" };

describe("重新打开离屏转写任务", () => {
  it("重启后只上传缺失片段，保留时间戳，不保留适配器诊断", async () => {
    const { storage: recovery, records } = memoryRecovery();
    const adapter = async () => ({
      text: "原片",
      segments: [{ start: 0, end: 2, text: "原片" }],
      words: [{ start: 0, end: 1, word: "原" }],
      _asrDiag: { request: "临时诊断" }
    });
    const first = createDecodeFixture({ recovery, resolveAdapter: () => adapter });
    await first.handler(resumeTask, createMemoryPort().port);
    expect(records.size).toBe(3);
    expect(records.get(0)?.result).toEqual({
      text: "原片",
      segments: [{ start: 0, end: 2, text: "原片" }],
      words: [{ start: 0, end: 1, word: "原" }]
    });
    records.delete(1);
    const resumed = createDecodeFixture({
      recovery, loadRuntimeConfig: async () => ({ ...RUNTIME_CONFIG_BASE, activeKey: "rotated" })
    });
    const { port, posted } = createMemoryPort();
    await resumed.handler({ audioUrl: "https://cdn.example/new", recoveryId: "progress" }, port);
    expect(resumed.defaultAdapter).toHaveBeenCalledTimes(1);
    expect(resumed.defaultAdapter).toHaveBeenCalledWith(expect.objectContaining({ startSec: 13.5 }));
    expect(posted.filter(m => m.type === "chunk-result").map(m => m.index).sort()).toEqual([0, 1, 2]);
    expect(posted.at(-1)).toMatchObject({ type: "done", totalChunks: 3, failedChunks: 0 });
    const retry = createDecodeFixture({ recovery });
    const replaced = createMemoryPort();
    await retry.handler({
      ...resumeTask, retryChunks: [{ index: 1, startSec: 13.5, durationSec: 60, overlapLeadSec: 1.5 }]
    }, replaced.port);
    expect(retry.defaultAdapter).not.toHaveBeenCalled();
    expect(replaced.posted.find(m => m.type === "chunk-result")).toMatchObject({ index: 1, startSec: 13.5 });
  });

  it("语言或音频内容改变时先阻止上传，再通知前台", async () => {
    const { storage: recovery } = memoryRecovery();
    const first = createDecodeFixture({ recovery, pcmSegments: [makeSpeechPcm(4)] });
    await first.handler(resumeTask, createMemoryPort().port);
    const changedConfig = createDecodeFixture({
      recovery, pcmSegments: [makeSpeechPcm(4)],
      loadRuntimeConfig: async () => ({ ...RUNTIME_CONFIG_BASE, asrLanguage: "en" })
    });
    const configPort = createMemoryPort();
    await changedConfig.handler(resumeTask, configPort.port);
    expect(configPort.posted.at(-1)).toMatchObject({ type: "error", error: "转写配置已变更" });
    expect(changedConfig.defaultAdapter).not.toHaveBeenCalled();
    const changedAudio = createDecodeFixture({ recovery, pcmSegments: [makeSpeechPcm(4, 0.5)] });
    const audioPort = createMemoryPort();
    await changedAudio.handler(resumeTask, audioPort.port);
    expect(audioPort.posted.at(-1)).toMatchObject({ type: "error", error: "音频片段已变更" });
    expect(changedAudio.defaultAdapter).not.toHaveBeenCalled();
  });

  it("进度保存失败仍返回本片且不重复计费", async () => {
    const { storage } = memoryRecovery();
    const first = createDecodeFixture({
      recovery: { ...storage, async save() { throw new Error("HTTP 500"); } },
      pcmSegments: [makeSpeechPcm(4)]
    });
    const { port, posted } = createMemoryPort();
    await first.handler(resumeTask, port);
    expect(first.defaultAdapter).toHaveBeenCalledTimes(1);
    expect(posted.find(m => m.type === "chunk-result")).toMatchObject({ index: 0 });
    expect(posted.at(-1)).toMatchObject({ type: "done", totalChunks: 1, failedChunks: 0 });
  });
});

function failMiddleChunk(failedAudio: Blob[]): AsrAdapterFn {
  return async ({ wavBlob, durationSec }) => {
    if (durationSec === 60) {
      failedAudio.push(wavBlob);
      throw Object.assign(new Error("HTTP 500"), { status: 500, kind: "asr-server" });
    }
    return { text: "原片", segments: [{ start: 0, end: 2, text: "原片" }] };
  };
}

describe("createAsrDecodeSession 分片重试", () => {
  it("中片失败后只重试原片，保留软切的重叠区、原始编号和音频内容", async () => {
    const failedAudio: Blob[] = [];
    const initial = createDecodeFixture({ resolveAdapter: () => failMiddleChunk(failedAudio) });
    const task = { audioUrl: "https://cdn.example/audio.m4s", trigger: "manual" };
    const result = await runAsrPortSession({}, (sink) => {
      const { port } = createMemoryPort();
      void initial.handler(task, { ...port, postMessage: sink.handleMessage });
    });
    expect(result.results.map(record => record.index)).toEqual([0, 2]);
    expect(result.retryChunks).toEqual([{ index: 1, startSec: 13.5, durationSec: 60, overlapLeadSec: 1.5 }]);

    const adapter = vi.fn<AsrAdapterFn>(async () => ({ text: "补齐" }));
    const retry = createDecodeFixture({ resolveAdapter: () => adapter });
    const retried = await runAsrPortSession({}, (sink) => {
      const { port } = createMemoryPort();
      void retry.handler({ ...task, retryChunks: result.retryChunks }, { ...port, postMessage: sink.handleMessage });
    });
    expect(adapter).toHaveBeenCalledTimes(1);
    expect(await adapter.mock.calls[0][0].wavBlob.arrayBuffer()).toEqual(await failedAudio[0].arrayBuffer());
    expect(retried).toEqual({
      results: [{ index: 1, startSec: 13.5, durationSec: 60, overlapLeadSec: 1.5, result: { text: "补齐" } }],
      totalChunks: 1,
      skippedSegments: 0,
      failedChunks: 0
    });
  });

  it.each([
    { retryChunks: [] },
    { retryChunks: null },
    { retryChunks: [{ index: -1, startSec: 1, durationSec: 3 }] },
    { retryChunks: [{ index: 1, startSec: 0, durationSec: 0 }] },
    { retryChunks: [{ index: 2, startSec: 1, durationSec: 1 }, { index: 2, startSec: 3, durationSec: 1 }] },
    { retryChunks: [{ index: 1, startSec: 0, durationSec: 1, speechRanges: [{ startSample: 0, endSample: 20000 }] }] }
  ])(
    "无效补片参数 $retryChunks 不得触发全量上传", async ({ retryChunks }) => {
      const { handler, openAudioSource } = createDecodeFixture();
      const { port, posted } = createMemoryPort();
      await handler({ audioUrl: "https://cdn.example/audio.m4s", retryChunks }, port);
      expect(openAudioSource).not.toHaveBeenCalled();
      expect(posted.at(-1)).toMatchObject({ type: "error", error: expect.stringContaining("重试") });
    }
  );

  it("合片只按原语音区间对齐，无时间戳响应保留中途停顿", async () => {
    const { handler } = createDecodeFixture({
      pcmSegments: [makeSpeechPcm(6)],
      resolveAdapter: () => async () => ({ text: "这是前面的一句。这是后面的一句。" })
    });
    const { port, posted } = createMemoryPort();
    await handler({
      audioUrl: "https://cdn.example/audio.m4s",
      retryChunks: [{
        index: 7, startSec: 2, durationSec: 3,
        speechRanges: [
          { startSample: 2 * SAMPLE_RATE, endSample: 3 * SAMPLE_RATE },
          { startSample: 4 * SAMPLE_RATE, endSample: 5 * SAMPLE_RATE }
        ]
      }]
    }, port);
    expect(posted.find(message => message.type === "chunk-result")).toMatchObject({
      index: 7, startSec: 2,
      result: { segments: [{ start: 0, end: 1 }, { start: 2, end: 3 }] }
    });
  });

  it("补片前解码段损坏时停止，避免跳过损坏段后上传错位的音频", async () => {
    const { handler, defaultAdapter } = createDecodeFixture({
      createAudioDecoder: () => ({
        decode: vi.fn()
          .mockRejectedValueOnce(new Error("音频损坏"))
          .mockRejectedValueOnce(new Error("音频损坏"))
          .mockResolvedValue(makeSpeechPcm(6)),
        close: () => {}
      })
    });
    const { port, posted } = createMemoryPort();
    await handler({
      audioUrl: "https://cdn.example/audio.m4s",
      retryChunks: [{ index: 1, startSec: 2, durationSec: 1 }]
    }, port);
    expect(defaultAdapter).not.toHaveBeenCalled();
    expect(posted.at(-1)).toMatchObject({ type: "error", error: "音频损坏" });
  });
});

describe("createAsrDecodeSession：致命中止、可重试失败、并发抢占与端口断开", () => {
  it("必剪遇到 412 后不继续上传，不把已预览的片段作为完整字幕返回", async () => {
    const result = JSON.stringify({ utterances: [{ start_time: 0, end_time: 1200, transcript: "开头" }] });
    const fetchImpl = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ code: 0, data: {
        resource_id: "clip", upload_id: "upload", in_boss_key: "audio", per_size: 10_000_000,
        upload_urls: ["https://jssz-boss.biliapi.net/rubick/part"]
      } }))
      .mockResolvedValueOnce(new Response(null, { headers: { ETag: "part" } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { download_url: "https://jssz-boss.bilibili.co/rubick/audio" } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { task_id: "task" } }))
      .mockResolvedValueOnce(Response.json({ code: 0, data: { state: 4, result } }))
      .mockResolvedValue(new Response(null, { status: 412 }));
    const http = createBrowserHttpStreamPort({ fetchImpl });
    const { handler } = createDecodeFixture({
      pcmSegments: [makeSpeechPcm(601)],
      loadRuntimeConfig: async () => ({
        ...RUNTIME_CONFIG_BASE, activeKey: "",
        providers: [{
          id: "p1", type: "bcut-asr", presetId: "bcut-asr", name: "必剪",
          baseUrl: "https://member.bilibili.com/x/bcut/rubick-interface", model: "7",
          supportsTimestamps: true, enabled: true
        }]
      }),
      resolveAdapter: () => createCloudAsrTranscriber({ http })
    });
    const { port, posted } = createMemoryPort();
    await handler({ audioUrl: "https://cdn.example/audio.m4s" }, port);
    expect(posted.filter(message => message.type === "chunk-result")).toHaveLength(1);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(posted.at(-1)).toMatchObject({ type: "error", kind: "asr-ratelimit", error: expect.stringContaining("风控") });
    expect(posted.some(message => message.type === "done")).toBe(false);
  });

  it("首片确定性失败（含数字串 401）即中止后续切片与 signal，终态 DONE 带 asr-auth 且不被内存上限覆盖", async () => {
    for (const status of [401, "401"] as const) {
      const calls: number[] = [];
      let capturedSignal: AbortSignal | null | undefined;
      const { handler, decoderClose, onTaskTerminal } = createDecodeFixture({
        resolveAdapter: () => async (args) => {
          calls.push(calls.length + 1);
          capturedSignal = args.signal;
          throw Object.assign(new Error("platform rejected with 401"), {
            status,
            kind: "asr-auth",
            detail: "platform rejected with 401"
          });
        }
      });

      const { port, posted } = createMemoryPort();
      await handler({ audioUrl: "https://cdn.example/audio.m4s" }, port);

      const done = posted.find((m) => m.type === "done");
      expect(done).toMatchObject({
        type: "done",
        totalChunks: 0,
        failedChunks: 1,
        failedKind: "asr-auth",
        failedStatus: 401
      });
      expect(String(done?.failedDetail)).toContain("platform rejected with 401");
      expect(done?.retryChunks).toBeUndefined();
      expect(JSON.stringify(done)).not.toContain(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
      expect(
        formatAsrFailureDetail({
          status: Number(done?.failedStatus),
          detail: String(done?.failedDetail)
        })
      ).toContain("HTTP 401");
      expect(calls).toEqual([1]);
      expect(capturedSignal?.aborted).toBe(true);
      expect(decoderClose).toHaveBeenCalledTimes(1);
      expect(onTaskTerminal).toHaveBeenCalledWith(port);
    }
  });

  it("可重试失败（500）不中止整轮：继续上传所有分片并在 DONE 汇总 failedKind/failedStatus/failedRanges", async () => {
    let calls = 0;
    const { handler } = createDecodeFixture({
      resolveAdapter: () => async () => {
        calls += 1;
        throw Object.assign(new Error("HTTP 500: temporary upstream failure"), {
          status: 500,
          kind: "asr-server"
        });
      }
    });

    const { port, posted } = createMemoryPort();
    await handler({ audioUrl: "https://cdn.example/audio.m4s" }, port);

    const done = posted.find((m) => m.type === "done");
    expect(done).toMatchObject({
      type: "done",
      totalChunks: 3,
      failedChunks: 3,
      failedKind: "asr-server",
      failedStatus: 500
    });
    expect(Array.isArray(done?.failedRanges) && (done.failedRanges as string[]).length).toBe(3);
    expect(calls).toBeGreaterThan(3);
  });

  it("并发双片：分片 A 触发 402 致命错并中止 signal 后，在途分片 B 的 AbortError 不覆盖原始 failedKind", async () => {
    let callIndex = 0;
    let releaseChunk0: (() => void) | null = null;
    const chunk0Gate = new Promise<void>((resolve) => {
      releaseChunk0 = resolve;
    });
    let chunk1Aborted = false;

    const { handler } = createDecodeFixture({
      pcmSegments: [makeSpeechPcm(80)],
      resolveAdapter: () => async ({ signal }) => {
        callIndex += 1;
        if (callIndex === 1) {
          await chunk0Gate;
          throw Object.assign(new Error("Insufficient Balance"), {
            status: 402,
            kind: "asr-quota"
          });
        }
        releaseChunk0?.();
        return await new Promise<TranscriptionResult>((_resolve, reject) => {
          const onAbort = () => {
            chunk1Aborted = true;
            reject(Object.assign(new Error("The operation was aborted."), { name: "AbortError" }));
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener("abort", onAbort, { once: true });
        });
      }
    });

    const { port, posted } = createMemoryPort();
    await handler({ sourceMode: "stream", trigger: "manual" }, port);

    expect(callIndex).toBeGreaterThanOrEqual(2);
    expect(chunk1Aborted).toBe(true);
    expect(posted.find((m) => m.type === "done")).toMatchObject({
      type: "done",
      failedKind: "asr-quota",
      failedStatus: 402
    });
  });

  it("端口断开时立即中止传入适配器的 AbortSignal 并回调 onTaskTerminal，不再推送终态消息", async () => {
    let capturedSignal: AbortSignal | null | undefined;
    const { handler, onTaskTerminal } = createDecodeFixture({
      pcmSegments: [makeSpeechPcm(5)],
      resolveAdapter: () => async ({ signal }) => {
        capturedSignal = signal;
        return await new Promise<TranscriptionResult>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        });
      }
    });

    const { port, posted, disconnect } = createMemoryPort();
    const runPromise = handler({ sourceMode: "stream", trigger: "manual" }, port);
    await vi.waitFor(() => expect(capturedSignal).toBeDefined());
    expect(capturedSignal?.aborted).toBe(false);

    disconnect();
    await runPromise;

    expect(capturedSignal?.aborted).toBe(true);
    expect(posted.some((m) => m.type === "done" || m.type === "error")).toBe(false);
    expect(onTaskTerminal).toHaveBeenCalledWith(port);
  });
});

describe("createAsrDecodeSession：前置校验、权限预检、配置跳过与透传", () => {
  it("后台派发后更换转写配置，离屏解码在读取音频和调用服务之前拒绝执行", async () => {
    const fixture = createDecodeFixture();
    const { port, posted } = createMemoryPort();
    const original = { ...resolveAsrProvider(RUNTIME_CONFIG_BASE), baseUrl: "https://other.example.org" };
    const expected = await bridgeAsrConfigHash(bridgeAsrConfigKey(original, original.language));
    await fixture.handler({ audioUrl: "https://cdn.example/a.m4s", trigger: "manual" }, port, expected);
    expect(fixture.openAudioSource).not.toHaveBeenCalled();
    expect(fixture.defaultAdapter).not.toHaveBeenCalled();
    expect(posted).toMatchObject([{ type: "error", code: "asr-skip", reason: "asr-config-changed" }]);
  });

  it("后台和离屏配置一致时允许解码，指纹不依赖密钥", async () => {
    const fixture = createDecodeFixture();
    const { port, posted } = createMemoryPort();
    const original = { ...resolveAsrProvider(RUNTIME_CONFIG_BASE), apiKey: "" };
    const expected = await bridgeAsrConfigHash(bridgeAsrConfigKey(original, original.language));
    await fixture.handler({ audioUrl: "https://cdn.example/a.m4s", trigger: "manual" }, port, expected);
    expect(fixture.defaultAdapter).toHaveBeenCalled();
    expect(posted.at(-1)).toMatchObject({ type: "done" });
  });

  it("配置跳过带结构化 reason，配置加载异常不带 reason/kind，manual 绕过自动开关", async () => {
    const emptyFixture = createDecodeFixture({
      loadRuntimeConfig: async () => ({ asrAutoFallback: true, providers: [] })
    });
    const p1 = createMemoryPort();
    await emptyFixture.handler({ audioUrl: "https://cdn.example/a.m4s" }, p1.port);
    expect(p1.posted).toEqual([
      {
        type: "error",
        error: "没有激活的语音识别平台",
        code: "asr-skip",
        reason: "no-asr-config"
      }
    ]);

    const disabledFixture = createDecodeFixture({
      loadRuntimeConfig: async () => ({ providers: [] })
    });
    const pAuto = createMemoryPort();
    await disabledFixture.handler({ audioUrl: "https://cdn.example/a.m4s" }, pAuto.port);
    expect(pAuto.posted[0]).toMatchObject({
      type: "error",
      code: "asr-skip",
      reason: "asr-disabled"
    });
    const pManual = createMemoryPort();
    await disabledFixture.handler({ audioUrl: "https://cdn.example/a.m4s", trigger: "manual" }, pManual.port);
    expect(pManual.posted[0]).toMatchObject({
      type: "error",
      code: "asr-skip",
      reason: "no-asr-config"
    });

    const brokenFixture = createDecodeFixture({
      loadRuntimeConfig: async () => {
        throw new Error("Extension context invalidated");
      }
    });
    const pBroken = createMemoryPort();
    await brokenFixture.handler({ audioUrl: "https://cdn.example/a.m4s" }, pBroken.port);
    expect(pBroken.posted[0]).toMatchObject({ type: "error", code: "asr-skip" });
    expect(pBroken.posted[0].reason).toBeUndefined();
    expect(pBroken.posted[0].kind).toBeUndefined();
  });

  it("权限预检失败（denied / ipc-error / invalid-origin）阻断下载并返回对应 kind；媒体流异常归类 asr-media", async () => {
    const cases: Array<{ permission: HostPermissionResult; error: string; kind: string }> = [
      { permission: { granted: false, status: "denied" }, error: HOST_PERMISSION_HINT, kind: "no-asr-config" },
      { permission: { granted: false, status: "ipc-error" }, error: HOST_IPC_ERROR_HINT, kind: "asr-unknown" },
      { permission: { granted: false, status: "invalid-origin" }, error: HOST_INVALID_ORIGIN_HINT, kind: "no-asr-config" }
    ];
    for (const c of cases) {
      const { handler, openAudioSource } = createDecodeFixture({
        checkPermissions: async () => c.permission
      });
      const { port, posted } = createMemoryPort();
      await handler({ audioUrl: "https://cdn.example/a.m4s" }, port);
      expect(posted).toEqual([{ type: "error", error: c.error, kind: c.kind }]);
      expect(openAudioSource).not.toHaveBeenCalled();
    }

    const mediaFail = createDecodeFixture({
      openAudioSource: () => ({
        [Symbol.asyncIterator]() {
          return this;
        },
        async next() {
          throw new Error("音频下载失败（x: HTTP 500）");
        }
      })
    });
    const pMedia = createMemoryPort();
    await mediaFail.handler({ audioUrl: "https://cdn.example/a.m4s" }, pMedia.port);
    expect(pMedia.posted).toEqual([
      { type: "error", error: "音频下载失败（x: HTTP 500）", kind: "asr-media" }
    ]);
  });

  it("透传 videoMeta 至云端适配器，且离线模式跳过 WAV 编码直传 pcm16k", async () => {
    let seenMeta: unknown;
    const cloud = createDecodeFixture({
      pcmSegments: [makeSpeechPcm(4)],
      resolveAdapter: () => async (args) => {
        seenMeta = args.videoMeta;
        return { text: "ok", segments: [{ start: 0, end: 1, text: "ok" }] };
      }
    });
    const pCloud = createMemoryPort();
    await cloud.handler(
      {
        audioUrl: "https://cdn.example/a.m4s",
        videoMeta: { title: "测试标题", description: "测试简介" }
      },
      pCloud.port
    );
    expect(seenMeta).toEqual({ title: "测试标题", description: "测试简介" });
    expect(pCloud.posted.find((m) => m.type === "done")).toMatchObject({ totalChunks: 1, failedChunks: 0 });

    const seenPcmLens: number[] = [];
    const warmUp = vi.fn(async () => {});
    const fakeEngine: OfflineAsrEngine = {
      id: "sensevoice-small-int8",
      modelId: "sensevoice-small-int8",
      sampleRate: SAMPLE_RATE,
      isModelInstalled: vi.fn(async () => true),
      warmUp,
      transcribeChunk: vi.fn(async (pcm: Float32Array) => {
        seenPcmLens.push(pcm.length);
        return {
          text: "本地识别",
          segments: [{ from: 0, to: 1, content: "本地识别" }],
          backend: "wasm" as const,
          durationSec: pcm.length / SAMPLE_RATE
        };
      }),
      selfTest: vi.fn(async () => ({ ok: true as const, backend: "wasm" as const, elapsedMs: 10, threads: 1 })),
      getActiveBackend: () => "wasm",
      getLastBackend: () => "wasm",
      release: vi.fn(async () => {})
    };
    const fakeOfflineRuntime: OffscreenOfflineAsrRuntime = {
      modelRuntime: {} as OffscreenOfflineAsrRuntime["modelRuntime"],
      engineRegistry: {} as OffscreenOfflineAsrRuntime["engineRegistry"],
      resolveEngine: () => fakeEngine,
      notifyBackendUsed: vi.fn()
    };
    const offline = createDecodeFixture({
      pcmSegments: [makeSpeechPcm(12)],
      loadRuntimeConfig: async () => ({
        asrAutoFallback: true,
        activeAsrProviderId: "p_off",
        providers: [
          {
            id: "p_off",
            presetId: "builtin-offline",
            name: "离线",
            type: "builtin-offline",
            baseUrl: "",
            model: "sensevoice-small-int8",
            supportsTimestamps: true,
            enabled: true
          }
        ]
      }),
      loadOfflineRuntime: async () => fakeOfflineRuntime
    });
    const pOff = createMemoryPort();
    await offline.handler({ audioUrl: "https://cdn.example/a.m4s" }, pOff.port);
    expect(warmUp).toHaveBeenCalledTimes(1);
    expect(seenPcmLens.length).toBeGreaterThanOrEqual(2);
    expect(seenPcmLens.every((n) => n > 0)).toBe(true);
    expect(pOff.posted.find((m) => m.type === "done")).toMatchObject({ failedChunks: 0 });
    const { storage: recovery } = memoryRecovery();
    const taskPorts = { ...offline.ports, recovery };
    await createAsrDecodeSession(taskPorts)(resumeTask, createMemoryPort().port);
    const count = seenPcmLens.length;
    const replay = createMemoryPort();
    await createAsrDecodeSession(taskPorts)(resumeTask, replay.port);
    expect(replay.posted.at(-1)).toMatchObject({ type: "done", failedChunks: 0 });
    expect(seenPcmLens).toHaveLength(count);
    const changed = createDecodeFixture({
      recovery, pcmSegments: [makeSpeechPcm(12, 0.5)],
      loadRuntimeConfig: offline.ports.loadRuntimeConfig, loadOfflineRuntime: async () => fakeOfflineRuntime
    });
    const mismatch = createMemoryPort();
    await changed.handler(resumeTask, mismatch.port);
    expect(mismatch.posted.at(-1)).toMatchObject({ type: "error", error: "音频片段已变更" });
    expect(seenPcmLens).toHaveLength(count);
  });
});

describe("createAsrDecodeSession：直走 VAD、自适应切换、纯静音完结与 Silero 降级", () => {
  it("已知无时间戳平台直走 VAD，纯文本结果合成 [0, durationSec] 伪轨并携带 VAD 提示", async () => {
    const scorerSpy = vi.fn(async () => 0.92);
    const runner: SileroVadRunner = {
      createScorer: vi.fn(async () => ({
        kind: "silero" as const,
        scoreFrame: scorerSpy,
        reset: () => {},
        dispose: () => {}
      })),
      release: vi.fn(async () => {})
    };
    const { handler } = createDecodeFixture({
      pcmSegments: [makeSpeechPcm(10)],
      loadRuntimeConfig: async () => ({
        asrAutoFallback: true,
        activeAsrProviderId: "sf_free",
        activeKey: "sk-sf",
        providers: [
          {
            id: "sf_free",
            presetId: SILICONFLOW_ASR_PRESET_ID,
            name: "SiliconFlow",
            type: "openai-transcriptions",
            baseUrl: ASR_BASE_URL,
            model: SILICONFLOW_SENSEVOICE_MODEL_ID,
            supportsTimestamps: false,
            enabled: true
          }
        ]
      }),
      resolveAdapter: () => async () => ({ text: "纯文本识别结果" }),
      loadSileroVadRunner: async () => runner
    });

    const { port, posted } = createMemoryPort();
    await handler({ audioUrl: "https://cdn.example/speech.m4s", trigger: "manual" }, port);

    expect(runner.createScorer).toHaveBeenCalledTimes(1);
    expect(scorerSpy).toHaveBeenCalled();
    expect(
      posted.filter((m) => m.type === "progress").some((m) => String(m.text).includes(VAD_TIMESTAMP_HINT_LABEL))
    ).toBe(true);
    const chunkMsg = posted.find((m) => m.type === "chunk-result") as {
      durationSec: number;
      result: TranscriptionResult;
    };
    expect(chunkMsg.result.segments).toBeUndefined();
    expect(chunkMsg.result.text).toBe("纯文本识别结果");
    expect(posted.find((m) => m.type === "done")).toMatchObject({ failedChunks: 0 });
  });

  it("自定义云端端点首片探测无时间戳时，第 2 片起切入 VAD 并合成伪轨", async () => {
    let calls = 0;
    const { storage: recovery } = memoryRecovery();
    const { handler, ports } = createDecodeFixture({
      recovery,
      pcmSegments: [makeSpeechPcm(45)],
      loadRuntimeConfig: async () => ({
        asrAutoFallback: true,
        activeAsrProviderId: "custom_plain",
        activeKey: "sk-custom",
        providers: [
          {
            id: "custom_plain",
            presetId: "custom",
            name: "自定义纯文本",
            type: "openai-transcriptions",
            baseUrl: "https://custom-asr.example.com/v1",
            model: "custom-plain-asr",
            supportsTimestamps: true,
            enabled: true
          }
        ]
      }),
      resolveAdapter: () => async () => {
        calls += 1;
        return { text: `纯文本片-${calls}` };
      }
    });

    const { port, posted } = createMemoryPort();
    await handler({ ...resumeTask, sourceMode: "url", audioUrl: "https://cdn.example/long.m4s" }, port);

    expect(calls).toBeGreaterThanOrEqual(2);
    expect(
      posted.filter((m) => m.type === "progress").some((m) => String(m.text).includes(`已切换 ${VAD_TIMESTAMP_HINT_LABEL}`))
    ).toBe(true);
    const results = posted.filter((m) => m.type === "chunk-result") as Array<{
      index: number;
      durationSec: number;
      result: TranscriptionResult;
    }>;
    expect(results.length).toBeGreaterThanOrEqual(2);
    expect(results[0].result.segments).toBeUndefined();
    expect(results[1].durationSec).toBeLessThanOrEqual(12.5);
    expect(results[1].result.segments).toBeUndefined();
    expect(results[1].result.text).toContain("纯文本片-");
    const replay = createMemoryPort();
    const count = calls;
    await createAsrDecodeSession(ports)(resumeTask, replay.port);
    expect(calls).toBe(count);
    expect(replay.posted.filter(m => m.type === "chunk-result")).toEqual(results);
  });

  it("后台计时器暂停时，VAD 仍让出事件循环并在端口断开后停止切片", async ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout"] });
    const { port, posted, disconnect } = createMemoryPort();
    const cancel = new MessageChannel();
    cancel.port1.onmessage = disconnect;
    onTestFinished(() => {
      cancel.port1.close();
      cancel.port2.close();
      vi.useRealTimers();
    });
    const pcm = makeSpeechPcm(6);
    const closed = vi.fn();
    const { handler, defaultAdapter } = createDecodeFixture({
      pcmSegments: [pcm],
      loadRuntimeConfig: async () => ({
        ...RUNTIME_CONFIG_BASE,
        providers: [{
          id: "p1", name: "自定义", type: "openai-transcriptions", presetId: "custom",
          model: "voice", baseUrl: "https://asr.example/v1", supportsTimestamps: false, enabled: true
        }]
      }),
      createAudioDecoder: () => ({
        async decode() {
          vi.advanceTimersByTime(12);
          cancel.port2.postMessage(null);
          return pcm;
        },
        close: closed
      })
    });

    await handler({ audioUrl: "https://cdn.example/speech.m4s", trigger: "manual" }, port);

    expect(closed).toHaveBeenCalledOnce();
    expect(defaultAdapter).not.toHaveBeenCalled();
    const types = posted.map(message => message.type);
    expect(types).toContain("progress");
    expect(types).not.toContain("chunk-queued");
    expect(types).not.toContain("done");
    expect(types).not.toContain("error");
  });

  it("纯静音音频在 Silero 初始化失败后自动降级能量阈值 VAD，零片完结为 DONE 且不调用云端适配器", async () => {
    const adapterSpy = vi.fn<AsrAdapterFn>(async () => ({ text: "should-not-call" }));
    const brokenRunner: SileroVadRunner = {
      createScorer: vi.fn(async () => {
        throw new Error("ort wasm init failed");
      }),
      release: vi.fn(async () => {})
    };
    const { handler } = createDecodeFixture({
      pcmSegments: [new Float32Array(SAMPLE_RATE * 6)],
      loadRuntimeConfig: async () => ({
        asrAutoFallback: true,
        activeAsrProviderId: "sf_free",
        activeKey: "sk-sf",
        providers: [
          {
            id: "sf_free",
            presetId: SILICONFLOW_ASR_PRESET_ID,
            name: "SiliconFlow",
            type: "openai-transcriptions",
            baseUrl: ASR_BASE_URL,
            model: SILICONFLOW_SENSEVOICE_MODEL_ID,
            supportsTimestamps: false,
            enabled: true
          }
        ]
      }),
      resolveAdapter: () => adapterSpy,
      loadSileroVadRunner: async () => brokenRunner
    });

    const { port, posted } = createMemoryPort();
    await handler({ audioUrl: "https://cdn.example/silent.m4s", trigger: "manual" }, port);

    expect(brokenRunner.createScorer).toHaveBeenCalledTimes(1);
    expect(adapterSpy).not.toHaveBeenCalled();
    expect(posted.some((m) => m.type === "error")).toBe(false);
    expect(posted.find((m) => m.type === "done")).toMatchObject({
      type: "done",
      totalChunks: 0,
      failedChunks: 0
    });
  });
});

describe("createAsrProbeSession：本地校验、权限预检、隔离配额、错误透传、离线自检与端口断开", () => {
  const PROBE_TASK = {
    type: "openai-transcriptions",
    baseUrl: ASR_BASE_URL,
    model: "XingChenAGI/XingChenASR-V3.2",
    apiKey: "sk-draft",
    language: "auto"
  };

  it("校验缺失 baseUrl / model 与不支持类型，不触发权限预检和适配器；腾讯云自动回填 auto 模型", async () => {
    const checkPermissions = vi.fn(async (): Promise<HostPermissionResult> => ({ granted: true, status: "granted" }));
    const { handler, adapterCalls } = createProbeFixture({ checkPermissions });

    const pNoUrl = createMemoryPort();
    await handler({ ...PROBE_TASK, baseUrl: "" }, pNoUrl.port);
    expect(pNoUrl.posted).toEqual([{ type: "probe-result", ok: false, error: "请填写 baseUrl" }]);

    const pNoModel = createMemoryPort();
    await handler({ ...PROBE_TASK, model: "" }, pNoModel.port);
    expect(pNoModel.posted).toEqual([{ type: "probe-result", ok: false, error: "请填写模型名" }]);

    const pBadType = createMemoryPort();
    await handler({ ...PROBE_TASK, type: "whisper-cli" }, pBadType.port);
    expect(pBadType.posted).toEqual([
      { type: "probe-result", ok: false, error: "暂不支持的平台类型：whisper-cli" }
    ]);
    expect(checkPermissions).not.toHaveBeenCalled();
    expect(adapterCalls).toHaveLength(0);

    const pTencent = createMemoryPort();
    await handler(
      {
        type: "tencent-asr",
        baseUrl: "https://asr.tencentcloudapi.com",
        model: "",
        apiKey: "cred",
        language: "zh"
      },
      pTencent.port
    );
    expect(pTencent.posted).toEqual([{ type: "probe-result", ok: true }]);
    expect(adapterCalls[0]).toMatchObject({
      type: "tencent-asr",
      isolatedProbe: true,
      args: { provider: { model: TENCENT_ASR_AUTO_ENGINE, language: "zh" } }
    });
    expect(adapterCalls[0].args.wavBlob.size).toBeGreaterThan(44);
  });

  it("权限预检失败（denied / ipc-error）拒发探针；适配器错误透传 kind 与 status", async () => {
    const denied = createProbeFixture({
      checkPermissions: async () => ({ granted: false, status: "denied" })
    });
    const pDenied = createMemoryPort();
    await denied.handler(PROBE_TASK, pDenied.port);
    expect(pDenied.posted).toEqual([
      { type: "probe-result", ok: false, error: HOST_PERMISSION_HINT, kind: "no-asr-config" }
    ]);
    expect(denied.adapterCalls).toHaveLength(0);

    const ipcErr = createProbeFixture({
      checkPermissions: async () => ({ granted: false, status: "ipc-error" })
    });
    const pIpc = createMemoryPort();
    await ipcErr.handler(PROBE_TASK, pIpc.port);
    expect(pIpc.posted).toEqual([
      { type: "probe-result", ok: false, error: HOST_IPC_ERROR_HINT, kind: "asr-unknown" }
    ]);

    const authErr = createProbeFixture({
      resolveAdapter: () => async () => {
        throw Object.assign(new Error("HTTP 401: Token is invalid."), {
          kind: "asr-auth",
          status: 401
        });
      }
    });
    const pAuth = createMemoryPort();
    await authErr.handler(PROBE_TASK, pAuth.port);
    expect(pAuth.posted).toEqual([
      {
        type: "probe-result",
        ok: false,
        error: "HTTP 401: Token is invalid.",
        kind: "asr-auth",
        status: 401
      }
    ]);
  });

  it("端口断开时立即中止传入适配器的 signal 且不再回发 probe-result", async () => {
    let capturedSignal: AbortSignal | null | undefined;
    const { handler, onTaskTerminal } = createProbeFixture({
      resolveAdapter: () => async ({ signal }) => {
        capturedSignal = signal;
        return await new Promise<TranscriptionResult>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        });
      }
    });

    const { port, posted, disconnect } = createMemoryPort();
    const runPromise = handler(PROBE_TASK, port);
    await vi.waitFor(() => expect(capturedSignal).toBeDefined());
    expect(capturedSignal?.aborted).toBe(false);

    disconnect();
    await runPromise;

    expect(capturedSignal?.aborted).toBe(true);
    expect(posted).toHaveLength(0);
    expect(onTaskTerminal).toHaveBeenCalledWith(port);
  });

  it("内置离线探针执行自检并回显 WASM 线程模式与通知后端", async () => {
    const notifyBackendUsed = vi.fn();
    const fakeRuntime: OffscreenOfflineAsrRuntime = {
      modelRuntime: {} as OffscreenOfflineAsrRuntime["modelRuntime"],
      engineRegistry: {} as OffscreenOfflineAsrRuntime["engineRegistry"],
      resolveEngine: () => ({
        id: "sensevoice-small-int8",
        modelId: "sensevoice-small-int8",
        sampleRate: SAMPLE_RATE,
        isModelInstalled: async () => true,
        transcribeChunk: async () => ({ text: "", segments: [], backend: "wasm", durationSec: 0 }),
        selfTest: async () => ({ ok: true, backend: "wasm", elapsedMs: 20, threads: 4 }),
        getActiveBackend: () => "wasm",
        getLastBackend: () => "wasm",
        release: async () => {}
      }),
      notifyBackendUsed
    };
    const { handler } = createProbeFixture({ loadOfflineRuntime: async () => fakeRuntime });
    const { port, posted } = createMemoryPort();
    await handler({ type: "builtin-offline", model: "sensevoice-small-int8", language: "zh" }, port);

    expect(notifyBackendUsed).toHaveBeenCalledWith("sensevoice-small-int8", "wasm");
    expect(posted).toEqual([
      {
        type: "probe-result",
        ok: true,
        backend: "wasm",
        message: "本地自检通过（后端：WASM 多线程 · 4 线程）"
      }
    ]);
  });
});
