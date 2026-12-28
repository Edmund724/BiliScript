import { describe, expect, it, vi } from "vitest";
import {
  SILICONFLOW_SENSEVOICE_SCHEDULING,
  createTranscriptionEngine,
  resolveVadCloudScheduling,
  transcribeChunk
} from "@biliscript/core/asr/engine";
import type { AsrTranscribeResult, TranscribeChunk } from "@biliscript/core/asr/engine";
import type { AsrProvider } from "@biliscript/core/asr/asr-provider-normalize";
import * as errorHelpers from "@biliscript/core/shared/error-helpers";

function makeChunk(index: number, extra: Partial<TranscribeChunk> & { fast?: boolean } = {}): TranscribeChunk {
  return {
    index,
    startSec: index * 600,
    durationSec: 600,
    wavBlob: new Blob([`wav-${index}`], { type: "audio/wav" }),
    ...extra
  };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function makeDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeRetryableError(message = "转写请求失败") {
  return Object.assign(new Error(message), { retryable: true });
}

describe("transcribeChunk 单片语义（镜像 pipeline transcribeChunk）", () => {
  it("返回 { ...result, durationSec }；进度经注入 transcribe 的 ctx.onProgress 透传", async () => {
    const onProgress = vi.fn();
    const transcribe = vi.fn(async (chunk, ctx) => {
      ctx.onProgress();
      ctx.onProgress();
      return { text: "你好", segments: [{ start: 0, end: 1, text: "你" }] };
    });
    const chunk = makeChunk(2, { durationSec: 1200 });

    const result = await transcribeChunk({ chunk, transcribe, onProgress });

    expect(result).toEqual({
      text: "你好",
      segments: [{ start: 0, end: 1, text: "你" }],
      durationSec: 1200
    });
    expect(onProgress).toHaveBeenCalledTimes(2);
    expect(onProgress).toHaveBeenNthCalledWith(1, "语音识别中 3 片…");
    expect(onProgress).toHaveBeenNthCalledWith(2, "语音识别中 3 片…");
  });
});

describe("resolveVadCloudScheduling VAD 云端调度", () => {
  const base: AsrProvider = {
    id: "custom",
    presetId: "custom",
    name: "自定义",
    type: "openai-transcriptions",
    baseUrl: "https://asr.example.com/v1",
    model: "whisper-large-v3",
    supportsTimestamps: true,
    enabled: true
  };

  it("非硅基平台按 VAD 并发上限与错峰参数调度", () => {
    expect(resolveVadCloudScheduling(base)).toEqual({
      concurrency: 8,
      requestIntervalMs: 50,
      adaptiveRateLimit: true,
      retries: 3
    });
    expect(
      resolveVadCloudScheduling({
        ...base,
        presetId: "openrouter-asr",
        baseUrl: "https://openrouter.ai/api/v1"
      })
    ).toMatchObject({ concurrency: 2 });
  });

  it("硅基流动 SenseVoice 保持八并发且限流仅退避受影响分片", () => {
    expect(
      resolveVadCloudScheduling({
        ...base,
        presetId: "siliconflow-sensevoice",
        baseUrl: "https://api.siliconflow.cn/v1",
        model: "FunAudioLLM/SenseVoiceSmall"
      })
    ).toEqual({
      concurrency: 8,
      adaptiveRateLimit: "retry-only",
      retries: 3
    });
  });
});

describe("createTranscriptionEngine 活队列调度", () => {
  it("硅基流动 SenseVoice 单片 429 退避时其余分片继续并发上传", async () => {
    const retry = makeDeferred<void>();
    const waiting = makeDeferred<number>();
    const transcribe = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("HTTP 429"), { status: 429, retryAfterMs: 2300 }))
      .mockResolvedValue({ text: "成功" });
    const failures: unknown[] = [];
    const engine = createTranscriptionEngine({
      ...SILICONFLOW_SENSEVOICE_SCHEDULING,
      transcribe,
      onRetry: error => failures.push(error),
      sleepFor: ms => {
        waiting.resolve(ms);
        return retry.promise;
      }
    });
    engine.push(makeChunk(0));
    expect(await waiting.promise).toBe(2300);
    engine.push(makeChunk(1));
    engine.push(makeChunk(2));
    expect(transcribe).toHaveBeenCalledTimes(3);
    expect(engine.getActiveConcurrency()).toBe(8);
    expect(failures).toEqual([]);
    retry.resolve();
    expect(await engine.close()).toMatchObject({ completedChunks: 3, failedChunks: 0 });
    expect(failures).toMatchObject([{ status: 429 }]);
    expect(transcribe).toHaveBeenCalledTimes(4);
  });

  it("close 后 push 拒绝；close 幂等；空引擎 close 立即返回零汇总", async () => {
    const transcribe = vi.fn(async () => ({ text: "x" }));
    const engine = createTranscriptionEngine({ transcribe });

    const empty = await engine.close();
    expect(empty).toEqual({
      acceptedChunks: 0,
      completedChunks: 0,
      failedChunks: 0,
      droppedByAbort: 0,
      failures: [],
      representativeFailure: null,
      aborted: false
    });
    expect(engine.push(makeChunk(0))).toBe(false);
    expect(transcribe).not.toHaveBeenCalled();

    const again = await engine.close();
    expect(again).toBe(empty);
  });
});

describe("失败计数（Q8a）与逐片交付", () => {
  it("可重试错误重试成功不计失败；重试耗尽仍失败 → 跳过并计 failedChunks", async () => {
    const transcribe = vi.fn(async () => {
      throw makeRetryableError("HTTP 503");
    });
    const engine = createTranscriptionEngine({ transcribe });

    engine.push(makeChunk(0));
    const summary = await engine.close();

    expect(transcribe).toHaveBeenCalledTimes(3);
    expect(summary.completedChunks).toBe(0);
    expect(summary.failedChunks).toBe(1);
    expect(summary.failures).toHaveLength(1);
    expect(summary.failures[0].chunk.index).toBe(0);
    expect(summary.failures[0].error).toMatchObject({ message: "HTTP 503", retryable: true });
  });

  it("逐片交付按完成顺序回调（非 push 顺序），次数 = 成功片数；交付回调抛错不影响调度", async () => {
    const gates: Array<Deferred<AsrTranscribeResult>> = [];
    const transcribe = vi.fn(async () => {
      const gate = makeDeferred<AsrTranscribeResult>();
      gates.push(gate);
      return gate.promise;
    });
    const deliveryAttempts: number[] = [];
    const delivered: Array<{ index: number; text: string }> = [];
    const engine = createTranscriptionEngine({
      transcribe,
      onChunkResult: (chunk, result) => {
        deliveryAttempts.push(chunk.index);
        if (deliveryAttempts.length === 1) {
          throw new Error("port 已断开");
        }
        delivered.push({ index: chunk.index, text: result.text });
      }
    });

    [0, 1, 2].forEach((i) => engine.push(makeChunk(i)));
    await new Promise((r) => setTimeout(r, 0));
    gates[2].resolve({ text: "C" });
    gates[0].resolve({ text: "A" });
    gates[1].resolve({ text: "B" });
    const summary = await engine.close();

    expect(deliveryAttempts).toEqual([2, 0, 1]);
    expect(delivered).toEqual([
      { index: 0, text: "A" },
      { index: 1, text: "B" }
    ]);
    expect(summary.completedChunks).toBe(3);
    expect(summary.failedChunks).toBe(0);
  });
});

describe("代表失败（representativeFailure：首个不可重试失败优先）", () => {
  it("首个可重试失败在前、不可重试失败在后 → 取后者（401 不被网络抖动淹没）", async () => {
    const transcribe = vi.fn(async (chunk: TranscribeChunk) => {
      if (chunk.index === 0) {
        throw makeHttpErrorForSummary(503, "service unavailable");
      }
      throw makeHttpErrorForSummary(401, "invalid api key");
    });
    const engine = createTranscriptionEngine({ transcribe });

    engine.push(makeChunk(0));
    engine.push(makeChunk(1));
    const summary = await engine.close();

    expect(summary.failures.map((f) => f.chunk.index)).toEqual([1, 0]);
    expect(summary.failures[0].error).toMatchObject({ status: 401 });
    expect(summary.failures[1].error).toMatchObject({ status: 503 });
    expect(summary.failedChunks).toBe(2);
    expect(summary.representativeFailure?.chunk.index).toBe(1);
    expect(summary.representativeFailure?.error).toMatchObject({ status: 401 });
  });
});

function makeHttpErrorForSummary(status: number, detail = "") {
  return Object.assign(new Error(`HTTP ${status}${detail ? `: ${detail}` : ""}`), { status });
}

describe("中止探针", () => {
  it("isAborted 置真后不再发起新转写，排队片丢弃清点，close 如实返回", async () => {
    let aborted = false;
    const gates: Array<Deferred<AsrTranscribeResult>> = [];
    const transcribe = vi.fn(async () => {
      const gate = makeDeferred<AsrTranscribeResult>();
      gates.push(gate);
      return gate.promise;
    });
    const delivered: number[] = [];
    const engine = createTranscriptionEngine({
      transcribe,
      concurrency: 5,
      isAborted: () => aborted,
      onChunkResult: (chunk) => delivered.push(chunk.index)
    });

    for (let i = 0; i < 8; i += 1) {
      engine.push(makeChunk(i));
    }
    expect(transcribe).toHaveBeenCalledTimes(5);

    aborted = true;
    expect(engine.push(makeChunk(8))).toBe(false);

    gates.forEach((gate) => gate.resolve({ text: "在途完成" }));
    const summary = await engine.close();

    expect(transcribe).toHaveBeenCalledTimes(5);
    expect(summary).toEqual({
      acceptedChunks: 8,
      completedChunks: 5,
      failedChunks: 0,
      droppedByAbort: 3,
      failures: [],
      representativeFailure: null,
      aborted: true
    });
    expect(delivered).toHaveLength(5);
  });

  it("首片不可重试失败即置位 isAborted：排队片一个都不启动，全部计入 droppedByAbort", async () => {
    const gate = makeDeferred<AsrTranscribeResult>();
    let aborted = false;
    const started: number[] = [];
    const transcribe = vi.fn(async (chunk: TranscribeChunk) => {
      started.push(chunk.index);
      await gate.promise;
      aborted = true;
      throw makeHttpErrorForSummary(401, "invalid api key");
    });
    const engine = createTranscriptionEngine({
      transcribe,
      concurrency: 1,
      isAborted: () => aborted
    });

    for (let i = 0; i < 10; i += 1) {
      expect(engine.push(makeChunk(i))).toBe(true);
    }
    expect(transcribe).toHaveBeenCalledTimes(1);

    gate.resolve({ text: "不会用到" });
    const summary = await engine.close();

    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(started).toEqual([0]);
    expect(summary.acceptedChunks).toBe(10);
    expect(summary.failedChunks).toBe(1);
    expect(summary.completedChunks).toBe(0);
    expect(summary.droppedByAbort).toBe(9);
    expect(summary.aborted).toBe(true);
    expect(summary.representativeFailure?.error).toMatchObject({ status: 401 });
  });
});

describe("HTTP 状态码重试判定（isRetryableNetworkError 按状态收紧）", () => {
  function makeHttpError(status: number, detail = "") {
    return Object.assign(new Error(`HTTP ${status}${detail ? `: ${detail}` : ""}`), { status });
  }

  it("401：确定性鉴权失败，经 retryAsync 一次尝试即跳过计 failed（不重试）", async () => {
    const transcribe = vi.fn(async () => {
      throw makeHttpError(401, "invalid api key");
    });
    const engine = createTranscriptionEngine({ transcribe });

    engine.push(makeChunk(0));
    const summary = await engine.close();

    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(summary.completedChunks).toBe(0);
    expect(summary.failedChunks).toBe(1);
    expect(summary.failures[0].error).toMatchObject({
      message: "HTTP 401: invalid api key",
      status: 401
    });
  });

  it("无 status 的错误维持消息启发式：网关 'HTTP 404' 消息仍判可重试（其他域行为不回退）", () => {
    expect(errorHelpers.isRetryableNetworkError(new Error("HTTP 404"))).toBe(true);
    expect(errorHelpers.isRetryableNetworkError(new Error("请求失败：502"))).toBe(true);
    expect(errorHelpers.isRetryableNetworkError({ message: "响应体不是合法 JSON", status: -1 })).toBe(false);
  });
});

describe("maxPendingChunks（待处理分片上限）", () => {
  function blockedTranscribe() {
    const deferred = makeDeferred<AsrTranscribeResult>();
    const transcribe = vi.fn(() => deferred.promise);
    return { transcribe, release: () => deferred.resolve({ text: "完成" }) };
  }

  it("排队深度达上限：push 返回 false，超限片不被接受、不进调度、不计数", async () => {
    const { transcribe, release } = blockedTranscribe();
    const engine = createTranscriptionEngine({ transcribe, concurrency: 1, maxPendingChunks: 2 });

    expect(engine.push(makeChunk(0))).toBe(true);
    expect(engine.push(makeChunk(1))).toBe(true);
    expect(engine.push(makeChunk(2))).toBe(true);
    expect(engine.push(makeChunk(3))).toBe(false);
    expect(engine.push(makeChunk(4))).toBe(false);

    release();
    const summary = await engine.close();

    expect(summary.acceptedChunks).toBe(3);
    expect(summary.completedChunks).toBe(3);
    expect(transcribe).toHaveBeenCalledTimes(3);
  });

  it("maxPendingChunks <=0 表示不设上限（默认走 ASR_MAX_PENDING_CHUNKS 常量）", async () => {
    const { transcribe, release } = blockedTranscribe();
    const engine = createTranscriptionEngine({ transcribe, concurrency: 1, maxPendingChunks: 0 });

    for (let i = 0; i < 30; i += 1) {
      expect(engine.push(makeChunk(i))).toBe(true);
    }
    release();
    const summary = await engine.close();
    expect(summary.acceptedChunks).toBe(30);
  });
});
