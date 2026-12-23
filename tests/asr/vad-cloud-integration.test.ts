// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ASR_PROVIDER_PRESETS,
  BAILIAN_ASR_PRESET_ID,
  BUILTIN_OFFLINE_ASR_PRESET_ID,
  DEEPSEEK_ASR_PRESET_ID,
  GROQ_ASR_PRESET_ID,
  OPENROUTER_ASR_PRESET_ID,
  SILICONFLOW_ASR_PRESET_ID,
  SILICONFLOW_SENSEVOICE_BADGE_LABEL,
  SILICONFLOW_SENSEVOICE_MODEL_ID,
  SILICONFLOW_SENSEVOICE_PLATFORM_BADGE_LABEL,
  TENCENT_ASR_PRESET_ID,
  VAD_TIMESTAMP_HINT_LABEL
} from "@biliscript/core/settings/presets";
import {
  isKnownTimestamplessAsrModel,
  normalizeAsrProvider,
  shouldProbeCloudTimestamps
} from "@biliscript/core/asr/asr-provider-normalize";
import {
  VAD_CLOUD_CONCURRENCY,
  VAD_CLOUD_REQUEST_INTERVAL_MS,
  createTranscriptionEngine,
  isRateLimitError,
  type TranscribeChunk
} from "@biliscript/core/asr/engine";
import { runHeadlessAsrPipeline } from "@biliscript/core/asr/pipeline";
import {
  formatAsrTimeRange,
  formatFailedChunkRanges,
  parseAsrPortMessage,
  projectAsrFailureSummary,
  readAsrFailureSummary
} from "../../apps/extension/src/asr/protocol.js";
import {
  isTimestamplessTextResult,
  streamAsrAudioChunks
} from "@biliscript/core/asr/vad-pipeline";
import { VAD_SAMPLE_RATE } from "@biliscript/core/asr/vad-segmenter";
import { mergeChunkResults } from "../../apps/extension/src/asr/pipeline.js";
import { PROVIDER_FAMILY_ROWS } from "../../apps/extension/src/ui/provider-family.js";
import { SILICONFLOW_PAID_BADGE_LABEL } from "@biliscript/core/asr/siliconflow-billing-guard";
import { createAsrDecodeHandler } from "../../apps/extension/src/entry/offscreen-asr.js";
import { transcribe as transcribeOpenAi } from "@biliscript/core/asr/adapters/openai-transcriptions";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import type { SileroVadRunner } from "../../apps/extension/src/asr/silero-vad.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const ROOT = process.cwd();

function makeChunk(index: number, startSec: number, durationSec = 10): TranscribeChunk {
  return {
    index,
    startSec,
    durationSec,
    wavBlob: new Blob([`chunk-${index}`], { type: "audio/wav" })
  };
}

function makeSpeechPcm(durationSec: number, amplitude = 0.22): Float32Array {
  const len = Math.round(durationSec * VAD_SAMPLE_RATE);
  const pcm = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const t = i / VAD_SAMPLE_RATE;
    const env = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.5 * t);
    pcm[i] = amplitude * env * Math.sin(2 * Math.PI * 300 * t);
  }
  return pcm;
}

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

describe("无时间戳云端 ASR 预设标注与归一化（#141）", () => {
  it("FunAudioLLM/SenseVoiceSmall 与 DeepSeek 归一化为 supportsTimestamps: false", () => {
    expect(
      isKnownTimestamplessAsrModel({
        type: "openai-transcriptions",
        presetId: SILICONFLOW_ASR_PRESET_ID,
        model: SILICONFLOW_SENSEVOICE_MODEL_ID
      })
    ).toBe(true);
    expect(
      isKnownTimestamplessAsrModel({
        type: "openai-transcriptions",
        presetId: SILICONFLOW_ASR_PRESET_ID,
        model: "XingChenAGI/XingChenASR-V3.2"
      })
    ).toBe(false);
    expect(
      shouldProbeCloudTimestamps({
        type: "openai-transcriptions",
        presetId: "custom",
        baseUrl: "https://custom-asr.example.com/v1",
        model: "plain-text-asr",
        supportsTimestamps: true
      })
    ).toBe(true);
    expect(
      shouldProbeCloudTimestamps({
        type: "openai-transcriptions",
        presetId: SILICONFLOW_ASR_PRESET_ID,
        baseUrl: "https://api.siliconflow.cn/v1",
        model: "XingChenAGI/XingChenASR-V3.2",
        supportsTimestamps: true
      })
    ).toBe(false);
    expect(
      shouldProbeCloudTimestamps({
        type: "openai-transcriptions",
        presetId: SILICONFLOW_ASR_PRESET_ID,
        baseUrl: "https://api.siliconflow.cn/v1",
        model: "SomeVendor/PlainTextAudioModel",
        supportsTimestamps: true
      })
    ).toBe(true);
    expect(
      shouldProbeCloudTimestamps({
        type: "openai-transcriptions",
        presetId: GROQ_ASR_PRESET_ID,
        baseUrl: "https://api.groq.com/openai/v1",
        model: "whisper-large-v3-turbo",
        supportsTimestamps: true
      })
    ).toBe(false);

    const normalizedSf = normalizeAsrProvider({
      id: "asr_sf_free",
      presetId: SILICONFLOW_ASR_PRESET_ID,
      type: "openai-transcriptions",
      baseUrl: "https://api.siliconflow.cn/v1",
      model: SILICONFLOW_SENSEVOICE_MODEL_ID
    });
    expect(normalizedSf?.supportsTimestamps).toBe(false);

    const sfPreset = ASR_PROVIDER_PRESETS.find((p) => p.id === SILICONFLOW_ASR_PRESET_ID) ?? null;
    const serialized = PROVIDER_FAMILY_ROWS.asr.editor.serializeUpsert({
      id: "asr_sf_free",
      preset: sfPreset,
      name: "硅基流动",
      baseUrl: "https://api.siliconflow.cn/v1",
      apiKey: "sk-test",
      hasSavedKey: false,
      models: [],
      model: SILICONFLOW_SENSEVOICE_MODEL_ID,
      protocol: "openai"
    });
    expect(serialized.upsert.supportsTimestamps).toBe(false);
  });

  it("主预设包含必剪，硅基流动 SenseVoiceSmall 模型标注「免费 · VAD 辅助时间戳」、平台行标明「仅该模型免费 · VAD 辅助时间戳」且星辰为「按量计费」", () => {
    expect(ASR_PROVIDER_PRESETS.map((p) => p.id)).toEqual([
      BAILIAN_ASR_PRESET_ID,
      BUILTIN_OFFLINE_ASR_PRESET_ID,
      GROQ_ASR_PRESET_ID,
      TENCENT_ASR_PRESET_ID,
      OPENROUTER_ASR_PRESET_ID,
      SILICONFLOW_ASR_PRESET_ID,
      DEEPSEEK_ASR_PRESET_ID,
      "bcut-asr",
      "local-whisper",
      "custom",
      "custom-streaming"
    ]);

    const sfPreset = ASR_PROVIDER_PRESETS.find((p) => p.id === SILICONFLOW_ASR_PRESET_ID) ?? null;
    expect(sfPreset?.modelAnnotations?.[SILICONFLOW_SENSEVOICE_MODEL_ID]).toMatchObject({
      label: SILICONFLOW_SENSEVOICE_BADGE_LABEL,
      supportsTimestamps: false
    });

    expect(
      PROVIDER_FAMILY_ROWS.asr.editor.accessBadge(sfPreset, true, {
        presetId: SILICONFLOW_ASR_PRESET_ID,
        baseUrl: "https://api.siliconflow.cn/v1",
        model: SILICONFLOW_SENSEVOICE_MODEL_ID
      })
    ).toBe(SILICONFLOW_SENSEVOICE_PLATFORM_BADGE_LABEL);
    expect(SILICONFLOW_SENSEVOICE_PLATFORM_BADGE_LABEL).not.toBe(SILICONFLOW_SENSEVOICE_BADGE_LABEL);

    expect(
      PROVIDER_FAMILY_ROWS.asr.editor.accessBadge(sfPreset, true, {
        presetId: SILICONFLOW_ASR_PRESET_ID,
        baseUrl: "https://api.siliconflow.cn/v1",
        model: "XingChenAGI/XingChenASR-V3.2"
      })
    ).toBe(SILICONFLOW_PAID_BADGE_LABEL);
  });
});

describe("硅基流动 SenseVoice 短片合并与时间轴", () => {
  async function* speechWithPauses(onFirstPause: () => void) {
    const speech = makeSpeechPcm(4.096);
    const pause = new Float32Array(1.024 * VAD_SAMPLE_RATE);
    for (const pcm of [pause, speech, pause]) yield { segment: new Uint8Array(pcm.buffer) };
    onFirstPause();
    for (const pcm of [speech, pause, speech, pause, pause, speech]) yield { segment: new Uint8Array(pcm.buffer) };
  }

  it("首片直发，后续合并相邻语音，插值跨过句间静音，长停顿后保留尾片", async () => {
    const uploads: number[] = [];
    const transcribe = vi.fn()
      .mockResolvedValueOnce({ text: "这是开头。" })
      .mockResolvedValueOnce({ text: "这是前句。这是后句。" })
      .mockResolvedValueOnce({ text: "这是结尾。" });
    const items = await runHeadlessAsrPipeline({
      source: { kind: "url", urls: ["https://audio.example.com/clip"] },
      audioDecode: {
        targetSampleRate: VAD_SAMPLE_RATE,
        openAudioSource: () => speechWithPauses(() => expect(uploads).toHaveLength(1)),
        createAudioDecoder: () => ({
          decode: async bytes => new Float32Array(bytes.buffer),
          close() {}
        })
      },
      provider: {
        id: "sf", presetId: SILICONFLOW_ASR_PRESET_ID, name: "SiliconFlow",
        baseUrl: "https://api.siliconflow.cn/v1", type: "openai-transcriptions",
        model: SILICONFLOW_SENSEVOICE_MODEL_ID, enabled: true, supportsTimestamps: false, apiKey: "test-only"
      },
      vadMode: "vad",
      transcribe: args => {
        uploads.push((args.wavBlob.size - 44) / (2 * VAD_SAMPLE_RATE));
        return transcribe();
      }
    });
    expect(uploads).toEqual([4.352, 9.472, 4.224]);
    expect(items.map(item => item.content)).toEqual(["这是开头。", "这是前句。", "这是后句。", "这是结尾。"]);
    expect(items[1]?.to).toBeCloseTo(10.368, 4);
    expect(items[2]?.from).toBeCloseTo(11.136, 4);
    expect(items[3]?.to).toBeCloseTo(21.504, 4);
  });
});

describe("VAD 云端并发节流、429 指数退避动态降级 1 并发串行与片级失败区间（#141）", () => {
  it("默认 8 并发带轻微错峰，遇 429 自动指数退避并永久降级 1 并发串行，单片失败跳过不中断其余片", async () => {
    let clockMs = 1000;
    const sleeps: number[] = [];
    const downgradeEvents: Array<{ concurrency: number; backoffMs: number; attempt: number }> = [];
    const sleepFor = async (ms: number): Promise<void> => {
      sleeps.push(ms);
      clockMs += ms;
    };

    let active = 0;
    let peakBefore429 = 0;
    let peakAfter429 = 0;
    let saw429 = false;
    const attemptsByChunk = new Map<number, number>();
    const delivered: Array<{ index: number; text: string }> = [];

    const engine = createTranscriptionEngine({
      concurrency: VAD_CLOUD_CONCURRENCY,
      requestIntervalMs: VAD_CLOUD_REQUEST_INTERVAL_MS,
      adaptiveRateLimit: true,
      retries: 2,
      rateLimitInitialBackoffMs: 1000,
      rateLimitMaxBackoffMs: 8000,
      sleepFor,
      now: () => clockMs,
      onRateLimitDowngrade: (ev) => {
        downgradeEvents.push(ev);
      },
      onChunkResult: (chunk, result) => {
        delivered.push({ index: chunk.index, text: result.text });
      },
      transcribe: async (chunk) => {
        active += 1;
        if (!saw429) {
          peakBefore429 = Math.max(peakBefore429, active);
        } else {
          peakAfter429 = Math.max(peakAfter429, active);
        }
        const count = (attemptsByChunk.get(chunk.index) ?? 0) + 1;
        attemptsByChunk.set(chunk.index, count);
        await Promise.resolve();
        try {
          if (chunk.index === 1) {
            saw429 = true;
            throw Object.assign(new Error("HTTP 429: rate limit"), {
              status: 429,
              kind: "asr-ratelimit"
            });
          }
          return { text: `文本-${chunk.index}` };
        } finally {
          active -= 1;
        }
      }
    });

    engine.push(makeChunk(0, 0, 10));
    engine.push(makeChunk(1, 15, 13));
    engine.push(makeChunk(2, 30, 11));
    engine.push(makeChunk(3, 45, 9));

    const summary = await engine.close();

    expect(isRateLimitError({ status: 429 })).toBe(true);
    expect(isRateLimitError({ kind: "asr-ratelimit" })).toBe(true);
    expect(VAD_CLOUD_CONCURRENCY).toBe(8);
    expect(VAD_CLOUD_REQUEST_INTERVAL_MS).toBe(50);
    expect(peakBefore429).toBeLessThanOrEqual(VAD_CLOUD_CONCURRENCY);
    expect(engine.getActiveConcurrency()).toBe(1);
    expect(peakAfter429).toBe(1);
    expect(downgradeEvents.map((e) => e.backoffMs)).toEqual([1000, 2000, 4000]);
    expect(sleeps).toContain(1000);
    expect(sleeps).toContain(2000);
    expect(summary.completedChunks).toBe(3);
    expect(summary.failedChunks).toBe(1);
    expect(delivered.map((d) => d.index)).toEqual([0, 2, 3]);

    const ranges = formatFailedChunkRanges(summary.failures.map((f) => f.chunk));
    expect(ranges).toEqual(["00:15-00:28"]);
    expect(formatAsrTimeRange(3665, 15)).toBe("1:01:05-1:01:20");

    const projected = projectAsrFailureSummary({
      kind: "asr-ratelimit",
      status: 429,
      detail: "rate limit",
      failedRanges: ranges
    });
    expect(projected.failedRanges).toEqual(["00:15-00:28"]);
    const parsedDone = parseAsrPortMessage({
      type: "done",
      totalChunks: 4,
      skippedSegments: 0,
      failedChunks: 1,
      ...projected
    });
    expect(parsedDone?.type).toBe("done");
    expect(readAsrFailureSummary(parsedDone)?.failedRanges).toEqual(["00:15-00:28"]);
  });
});

describe("未知/自定义云端端点首片探测与第 2 片起自动切换 VAD 切片（#141）", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("首片无时间戳时自动从第 2 片切换 VAD 切片并跳过纯静音区间，产出精确 [start, end] 伪轨", async () => {
    const firstSpeech = makeSpeechPcm(16);
    const silenceGap = new Float32Array(VAD_SAMPLE_RATE * 10);
    const secondSpeech = makeSpeechPcm(10);
    const segments = [firstSpeech, silenceGap, secondSpeech];

    const emitted: Array<{ index: number; startSec: number; durationSec: number }> = [];
    const probeCalled = vi.fn(async () => {
      const firstResult = { text: "第一段纯文本无时间戳" };
      return isTimestamplessTextResult(firstResult);
    });

    const res = await streamAsrAudioChunks(segments, {
      mode: "adaptive-vad",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      decodeSegment: async (seg) => seg as Float32Array,
      onChunk: (chunk) => {
        emitted.push({
          index: chunk.index,
          startSec: chunk.startSec,
          durationSec: chunk.durationSec
        });
        return true;
      },
      onFirstChunkProbe: probeCalled
    });

    expect(probeCalled).toHaveBeenCalledTimes(1);
    expect(res.vadBackend).toBe("energy");
    expect(emitted.length).toBeGreaterThanOrEqual(2);
    expect(emitted[0]?.index).toBe(0);
    expect(emitted[0]?.startSec).toBe(0);

    const lastChunk = emitted[emitted.length - 1];
    expect(lastChunk).toBeDefined();
    expect(lastChunk!.startSec).toBeGreaterThan(24);
    expect(lastChunk!.durationSec).toBeLessThanOrEqual(15);

    const merged = mergeChunkResults(
      emitted.map((c) => ({
        index: c.index,
        startSec: c.startSec,
        durationSec: c.durationSec,
        result: {
          text: `片${c.index}内容`,
          ...(c.index > 0
            ? { segments: [{ start: 0, end: c.durationSec, text: `片${c.index}内容` }] }
            : {})
        }
      }))
    );
    const lastSubtitle = merged[merged.length - 1];
    expect(lastSubtitle?.from).toBeCloseTo(lastChunk!.startSec, 2);
    expect(lastSubtitle?.to).toBeCloseTo(lastChunk!.startSec + lastChunk!.durationSec, 2);
  });

  it("首片返回有效句级时间戳时保持常规分片不切换 VAD", async () => {
    const audio1 = makeSpeechPcm(20);
    const audio2 = makeSpeechPcm(20);
    const emitted: Array<{ index: number; startSec: number; durationSec: number }> = [];

    const res = await streamAsrAudioChunks([audio1, audio2], {
      mode: "adaptive-vad",
      plan: { firstChunkSeconds: 15, chunkSeconds: 20 },
      decodeSegment: async (seg) => seg as Float32Array,
      onChunk: (chunk) => {
        emitted.push({
          index: chunk.index,
          startSec: chunk.startSec,
          durationSec: chunk.durationSec
        });
        return true;
      },
      onFirstChunkProbe: async () =>
        isTimestamplessTextResult({
          text: "带时间戳文本",
          segments: [{ start: 0, end: 5, text: "带时间戳文本" }]
        })
    });

    expect(res.vadBackend).toBeNull();
    expect(emitted.length).toBeGreaterThanOrEqual(2);
  });

  it("offscreen-asr 端到端：硅基流动 SenseVoiceSmall 前置直走 VAD，纯文本响应映射 [start, end] 伪轨并轻提示 VAD 辅助时间戳", async () => {
    const fmp4Sample = new Uint8Array(readFileSync(resolve(ROOT, "tests/fixtures/asr/fmp4-audio-sample.bin")));
    const speechPcm = makeSpeechPcm(10);

    class FakeAudioContext {
      async decodeAudioData() {
        return { duration: speechPcm.length / VAD_SAMPLE_RATE };
      }
      close() {}
    }

    class FakeOfflineAudioContext {
      destination = {};
      createBufferSource() {
        return {
          buffer: null,
          connect: () => {},
          start: () => {}
        };
      }
      async startRendering() {
        return {
          getChannelData: () => speechPcm
        };
      }
    }

    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "HEAD") {
        return new Response(null, { status: 200, headers: { "Content-Length": String(fmp4Sample.byteLength) } });
      }
      if (String(url).includes("audio.bilivideo.com")) {
        return new Response(fmp4Sample, { status: 200 });
      }
      return new Response(JSON.stringify({ text: "硅基流动免费语音识别第一句。第二句按有效字符权重插值！" }), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    installMinimalChromeHost({
      replies: {
        "get-asr-runtime-config": {
          ok: true,
          asrAutoFallback: true,
          activeAsrProviderId: "asr_sf_free",
          activeKey: "sk-sf",
          providers: [
            {
              id: "asr_sf_free",
              presetId: SILICONFLOW_ASR_PRESET_ID,
              name: "SiliconFlow",
              type: "openai-transcriptions",
              baseUrl: "https://api.siliconflow.cn/v1",
              model: SILICONFLOW_SENSEVOICE_MODEL_ID,
              supportsTimestamps: false,
              enabled: true
            }
          ]
        }
      }
    });

    const scorerSpy = vi.fn(async () => 0.92);
    const fakeRunner: SileroVadRunner = {
      createScorer: vi.fn(async () => ({
        kind: "silero" as const,
        scoreFrame: scorerSpy,
        reset: () => {},
        dispose: () => {}
      })),
      release: vi.fn(async () => {})
    };

    const onTaskTerminal = vi.fn();
    const handler = createAsrDecodeHandler({
      onTaskTerminal,
      loadSileroVadRunner: async () => fakeRunner
    });

    const port = createFakeAsrPort();
    await handler(
      {
        sourceMode: "url",
        trigger: "manual",
        audioUrl: "https://audio.bilivideo.com/sample.m4s"
      },
      port
    );

    expect(fakeRunner.createScorer).toHaveBeenCalledTimes(1);
    expect(scorerSpy).toHaveBeenCalled();

    const transcriptionCalls = fetchMock.mock.calls.filter(([url]) =>
      String(url).includes("/audio/transcriptions")
    );
    expect(transcriptionCalls.length).toBeGreaterThanOrEqual(1);
    for (const [, init] of transcriptionCalls) {
      const headers = new Headers(init?.headers);
      const contentType = headers.get("content-type") ?? "";
      expect(contentType).toMatch(/^multipart\/form-data;\s*boundary=/);
      expect(init?.body).toBeInstanceOf(Uint8Array);
      const form = await new Response(init?.body as BodyInit, {
        headers: { "Content-Type": contentType }
      }).formData();
      expect(form.get("response_format")).toBe("json");
    }

    const progressTexts = port.posted
      .filter((msg) => msg.type === "progress")
      .map((msg) => String(msg.text || ""));
    expect(progressTexts.some((t) => t.includes(VAD_TIMESTAMP_HINT_LABEL))).toBe(true);

    const chunkResults = port.posted.filter((msg) => msg.type === "chunk-result");
    expect(chunkResults.length).toBeGreaterThanOrEqual(1);
    const firstChunkMsg = chunkResults[0] as {
      index: number;
      startSec: number;
      durationSec: number;
      result: { text?: string; segments?: Array<{ start: number; end: number; text: string }> };
    };
    expect(firstChunkMsg.result.segments).toBeUndefined();
    expect(firstChunkMsg.result.text).toBe("硅基流动免费语音识别第一句。第二句按有效字符权重插值！");

    const synthesized = mergeChunkResults([
      {
        index: firstChunkMsg.index,
        startSec: firstChunkMsg.startSec,
        durationSec: firstChunkMsg.durationSec,
        result: firstChunkMsg.result
      }
    ]);
    expect(synthesized).toHaveLength(2);
    expect(synthesized[0]?.content).toBe("硅基流动免费语音识别第一句。");
    expect(synthesized[1]?.content).toBe("第二句按有效字符权重插值！");
    expect(synthesized[0]?.from).toBeCloseTo(firstChunkMsg.startSec, 3);
    expect(synthesized[1]?.to).toBeCloseTo(firstChunkMsg.startSec + firstChunkMsg.durationSec, 3);
    expect(synthesized[0]?.to).toBeCloseTo(synthesized[1]?.from ?? 0, 6);

    const doneMsg = port.posted.find((msg) => msg.type === "done");
    expect(doneMsg).toMatchObject({
      type: "done",
      failedChunks: 0
    });
    expect(onTaskTerminal).toHaveBeenCalledTimes(1);
  });

  it("offscreen-asr 端到端：自定义纯文本云端端点首片探测无时间戳后，第 2 片起自动切入 VAD 切片", async () => {
    const fmp4Sample = new Uint8Array(readFileSync(resolve(ROOT, "tests/fixtures/asr/fmp4-audio-sample.bin")));
    const speechPcm = makeSpeechPcm(45);

    class FakeAudioContext {
      async decodeAudioData() {
        return { duration: speechPcm.length / VAD_SAMPLE_RATE };
      }
      close() {}
    }

    class FakeOfflineAudioContext {
      destination = {};
      createBufferSource() {
        return {
          buffer: null,
          connect: () => {},
          start: () => {}
        };
      }
      async startRendering() {
        return {
          getChannelData: () => speechPcm
        };
      }
    }

    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);

    let asrCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "HEAD") {
          return new Response(null, { status: 200, headers: { "Content-Length": String(fmp4Sample.byteLength) } });
        }
        if (String(url).includes("audio.bilivideo.com")) {
          return new Response(fmp4Sample, { status: 200 });
        }
        asrCalls += 1;
        return new Response(JSON.stringify({ text: `自定义纯文本片段-${asrCalls}` }), {
          status: 200,
          headers: { "Content-Type": "application/json" }
        });
      })
    );

    installMinimalChromeHost({
      replies: {
        "get-asr-runtime-config": {
          ok: true,
          asrAutoFallback: true,
          activeAsrProviderId: "asr_custom_plain",
          activeKey: "sk-custom",
          providers: [
            {
              id: "asr_custom_plain",
              presetId: "custom",
              name: "自定义纯文本 ASR",
              type: "openai-transcriptions",
              baseUrl: "https://custom-asr.example.com/v1",
              model: "custom-plain-asr",
              supportsTimestamps: true,
              enabled: true
            }
          ]
        }
      }
    });

    const scorerSpy = vi.fn(async () => 0.91);
    const fakeRunner: SileroVadRunner = {
      createScorer: vi.fn(async () => ({
        kind: "silero" as const,
        scoreFrame: scorerSpy,
        reset: () => {},
        dispose: () => {}
      })),
      release: vi.fn(async () => {})
    };

    const handler = createAsrDecodeHandler({
      onTaskTerminal: vi.fn(),
      loadSileroVadRunner: async () => fakeRunner
    });

    const port = createFakeAsrPort();
    await handler(
      {
        sourceMode: "url",
        trigger: "manual",
        audioUrl: "https://audio.bilivideo.com/sample-long.m4s"
      },
      port
    );

    expect(fakeRunner.createScorer).toHaveBeenCalledTimes(1);
    expect(scorerSpy).toHaveBeenCalled();
    expect(asrCalls).toBeGreaterThanOrEqual(2);

    const progressTexts = port.posted
      .filter((msg) => msg.type === "progress")
      .map((msg) => String(msg.text || ""));
    expect(progressTexts.some((t) => t.includes(VAD_TIMESTAMP_HINT_LABEL))).toBe(true);

    const chunkResults = port.posted.filter((msg) => msg.type === "chunk-result");
    expect(chunkResults.length).toBeGreaterThanOrEqual(2);
    const secondChunk = chunkResults[1] as {
      durationSec: number;
      result: { text?: string; segments?: Array<{ start: number; end: number; text: string }> };
    };
    expect(secondChunk.durationSec).toBeLessThanOrEqual(12.5);
    expect(secondChunk.result.segments).toBeUndefined();
    expect(secondChunk.result.text).toContain("自定义纯文本片段-");
  });

  it("长视频背压：120 片连续 VAD 切片经 waitForQueueSlot 节流不撞队列上限", async () => {
    const engine = createTranscriptionEngine({
      concurrency: 2,
      maxPendingChunks: 4,
      transcribe: async (chunk) => {
        await Promise.resolve();
        return { text: `seg-${chunk.index}` };
      }
    });

    for (let i = 0; i < 120; i += 1) {
      const ok = await engine.waitForQueueSlot({ maxQueued: 4 });
      expect(ok).toBe(true);
      expect(engine.push(makeChunk(i, i * 10, 10))).toBe(true);
    }

    const summary = await engine.close();
    expect(summary.acceptedChunks).toBe(120);
    expect(summary.completedChunks).toBe(120);
    expect(summary.failedChunks).toBe(0);
  });

  it("adaptive-vad 异常提前退出时关闭上游异步迭代器不泄漏监听", async () => {
    let returned = false;
    let yielded = 0;
    const asyncSegments: AsyncIterable<Float32Array> = {
      [Symbol.asyncIterator]() {
        return {
          async next() {
            yielded += 1;
            return { value: makeSpeechPcm(10), done: false };
          },
          async return() {
            returned = true;
            return { value: undefined, done: true };
          }
        };
      }
    };

    await expect(
      streamAsrAudioChunks(asyncSegments, {
        mode: "adaptive-vad",
        plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
        decodeSegment: async (seg) => seg as Float32Array,
        onChunk: () => true,
        onFirstChunkProbe: async () => {
          throw new Error("probe boom");
        }
      })
    ).rejects.toThrow("probe boom");

    expect(yielded).toBeGreaterThanOrEqual(2);
    expect(returned).toBe(true);
  });

  it("OpenAI transcriptions 适配器解析 HTTP 429 Retry-After 秒数与日期响应头", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ error: { message: "rate limited" } }), {
          status: 429,
          headers: { "Content-Type": "application/json", "Retry-After": "3" }
        })
      )
    );

    await expect(
      transcribeOpenAi({
        wavBlob: new Blob(["wav"], { type: "audio/wav" }),
        http: createBrowserHttpStreamPort(),
        provider: {
          id: "p1",
          presetId: SILICONFLOW_ASR_PRESET_ID,
          name: "SiliconFlow",
          type: "openai-transcriptions",
          baseUrl: "https://api.siliconflow.cn/v1",
          model: SILICONFLOW_SENSEVOICE_MODEL_ID,
          supportsTimestamps: false,
          enabled: true,
          apiKey: "sk-test"
        }
      })
    ).rejects.toMatchObject({
      status: 429,
      kind: "asr-ratelimit",
      retryAfterMs: 3000
    });
  });

  it("offscreen-asr 纯静音 VAD 完结返回 asr-empty 且 Silero 初始化失败自动降级能量阈值 VAD", async () => {
    const fmp4Sample = new Uint8Array(readFileSync(resolve(ROOT, "tests/fixtures/asr/fmp4-audio-sample.bin")));
    const silentPcm = new Float32Array(VAD_SAMPLE_RATE * 6);

    class FakeAudioContext {
      async decodeAudioData() {
        return { duration: silentPcm.length / VAD_SAMPLE_RATE };
      }
      close() {}
    }

    class FakeOfflineAudioContext {
      destination = {};
      createBufferSource() {
        return { buffer: null, connect: () => {}, start: () => {} };
      }
      async startRendering() {
        return { getChannelData: () => silentPcm };
      }
    }

    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);

    const asrFetchSpy = vi.fn();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "HEAD") {
          return new Response(null, { status: 200, headers: { "Content-Length": String(fmp4Sample.byteLength) } });
        }
        if (String(url).includes("audio.bilivideo.com")) {
          return new Response(fmp4Sample, { status: 200 });
        }
        asrFetchSpy(url);
        return new Response(JSON.stringify({ text: "should-not-call" }), { status: 200 });
      })
    );

    installMinimalChromeHost({
      replies: {
        "get-asr-runtime-config": {
          ok: true,
          asrAutoFallback: true,
          activeAsrProviderId: "asr_sf_free",
          activeKey: "sk-sf",
          providers: [
            {
              id: "asr_sf_free",
              presetId: SILICONFLOW_ASR_PRESET_ID,
              name: "SiliconFlow",
              type: "openai-transcriptions",
              baseUrl: "https://api.siliconflow.cn/v1",
              model: SILICONFLOW_SENSEVOICE_MODEL_ID,
              supportsTimestamps: false,
              enabled: true
            }
          ]
        }
      }
    });

    const brokenRunner: SileroVadRunner = {
      createScorer: vi.fn(async () => {
        throw new Error("ort wasm init failed");
      }),
      release: vi.fn(async () => {})
    };

    const handler = createAsrDecodeHandler({
      onTaskTerminal: vi.fn(),
      loadSileroVadRunner: async () => brokenRunner
    });

    const port = createFakeAsrPort();
    await handler(
      {
        sourceMode: "url",
        trigger: "manual",
        audioUrl: "https://audio.bilivideo.com/silent.m4s"
      },
      port
    );

    expect(brokenRunner.createScorer).toHaveBeenCalledTimes(1);
    expect(asrFetchSpy).not.toHaveBeenCalled();
    expect(port.posted.some((msg) => msg.type === "error")).toBe(false);
    const doneMsg = port.posted.find((msg) => msg.type === "done");
    expect(doneMsg).toMatchObject({
      type: "done",
      totalChunks: 0,
      failedChunks: 0
    });
  });
});
