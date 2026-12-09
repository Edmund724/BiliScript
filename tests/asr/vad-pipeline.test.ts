// @vitest-environment node
import { describe, expect, it } from "vitest";
import { streamAsrAudioChunks, type StreamAsrAudioChunksOptions, type WavChunk } from "../../extension/asr/vad-pipeline.js";
import { buildChunkPlan } from "../../extension/asr/chunker.js";
import { createEnergyVadScorer } from "../../extension/asr/energy-vad.js";
import { ASR_PENDING_CHUNKS_LIMIT_MESSAGE } from "../../extension/asr/protocol.js";

const RATE = 16000;

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
type CollectOptions = DistributiveOmit<StreamAsrAudioChunksOptions, "onChunk" | "decodeSegment"> & {
  decodeSegment?: StreamAsrAudioChunksOptions["decodeSegment"];
};

function passThroughDecode(seg: unknown): Promise<Float32Array> {
  if (seg instanceof Float32Array) {
    return Promise.resolve(seg);
  }
  return Promise.reject(new Error("expected Float32Array segment"));
}

async function collect(
  segments: Iterable<unknown> | AsyncIterable<unknown>,
  options: CollectOptions
): Promise<{ chunks: WavChunk[]; result: Awaited<ReturnType<typeof streamAsrAudioChunks>> }> {
  const chunks: WavChunk[] = [];
  const result = await streamAsrAudioChunks(segments, {
    decodeSegment: passThroughDecode,
    ...options,
    onChunk: (chunk) => {
      chunks.push(chunk);
    }
  });
  return { chunks, result };
}

function makeSine(totalSec: number, amplitude: number, freqHz: number): Float32Array {
  const len = Math.round(totalSec * RATE);
  const wave = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    wave[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / RATE);
  }
  return wave;
}

function makeSpeechTone(durationSec: number, amplitude = 0.2, freqHz = 280): Float32Array {
  const len = Math.round(durationSec * RATE);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const t = i / RATE;
    const envelope = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.5 * t);
    out[i] = amplitude * envelope * Math.sin(2 * Math.PI * freqHz * t);
  }
  return out;
}

function concatPcm(parts: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function splitBySamples(wave: Float32Array, partSamples: number): Float32Array[] {
  const out: Float32Array[] = [];
  for (let off = 0; off < wave.length; off += partSamples) {
    out.push(wave.subarray(off, Math.min(wave.length, off + partSamples)));
  }
  return out;
}

function makeUniformSegments(totalSec: number, segSec: number): Array<Float32Array & { __index: number }> {
  const segs: Float32Array[] = [];
  for (let s = 0; s < totalSec; s += segSec) {
    segs.push(new Float32Array(Math.min(segSec, totalSec - s) * RATE).fill(0.25));
  }
  return segs.map((seg, __index) => Object.assign(seg, { __index }));
}

async function readPcm16(blob: Blob): Promise<Int16Array> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const samples = new Int16Array((bytes.length - 44) / 2);
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] = view.getInt16(44 + i * 2, true);
  }
  return samples;
}

async function expectSameChunks(got: WavChunk[], want: WavChunk[]): Promise<void> {
  expect(got.map(({ index, startSec, durationSec, overlapLeadSec }) => ({ index, startSec, durationSec, overlapLeadSec }))).toEqual(
    want.map(({ index, startSec, durationSec, overlapLeadSec }) => ({ index, startSec, durationSec, overlapLeadSec }))
  );
  for (let i = 0; i < want.length; i += 1) {
    const gotBytes = new Uint8Array(await got[i].wavBlob.arrayBuffer());
    const wantBytes = new Uint8Array(await want[i].wavBlob.arrayBuffer());
    expect(gotBytes.byteLength).toBe(wantBytes.byteLength);
    expect(gotBytes.every((b, idx) => b === wantBytes[idx])).toBe(true);
  }
}

function makeFailingDecoder({
  failAt,
  failTimes = Infinity,
  abortAt = -1,
  abortSentinel
}: {
  failAt: number[];
  failTimes?: number;
  abortAt?: number;
  abortSentinel?: unknown;
}) {
  const calls = new Map<number, number>();
  const decodeSegment = async (seg: unknown) => {
    const index = (seg as { __index: number }).__index;
    const count = (calls.get(index) || 0) + 1;
    calls.set(index, count);
    if (index === abortAt) {
      throw abortSentinel;
    }
    if (failAt.includes(index) && count <= failTimes) {
      throw new Error(`音频解码失败：段 ${index} 损坏`);
    }
    return seg as Float32Array;
  };
  return { decodeSegment, calls };
}

describe("streamAsrAudioChunks fixed：自适应软切与段边界无关性", () => {
  it("静音波谷与底噪低谷软切：切点落在波谷且下片 startSec 严丝合缝，任意段划分逐字节一致", async () => {
    const wave = makeSine(80, 0.35, 220);
    wave.fill(0, Math.round(56.05 * RATE), Math.round(56.35 * RATE));
    const { chunks: out } = await collect(splitBySamples(wave, 17 * RATE), { mode: "fixed", plan: { chunkSeconds: 60 } });
    const { chunks: whole } = await collect([wave], { mode: "fixed", plan: { chunkSeconds: 60 } });
    await expectSameChunks(out, whole);
    expect(out).toHaveLength(2);
    expect(out[0].startSec).toBe(0);
    expect(Math.abs(out[0].durationSec - 56.2)).toBeLessThanOrEqual(0.03);
    expect(out[0].overlapLeadSec).toBe(0);
    expect(out[1].overlapLeadSec).toBe(0);
    expect(out[1].startSec).toBeCloseTo(out[0].durationSec, 9);
    expect(out[1].startSec + out[1].durationSec).toBeCloseTo(80, 6);

    const noisyWave = makeSine(80, 0.4, 240);
    for (let i = Math.round(56.2 * RATE); i < Math.round(56.5 * RATE); i += 1) {
      noisyWave[i] = 0.012 * Math.sin((2 * Math.PI * 100 * i) / RATE);
    }
    const { chunks: noisyOut } = await collect(splitBySamples(noisyWave, 20 * RATE), {
      mode: "fixed",
      plan: { chunkSeconds: 60 }
    });
    const { chunks: noisyWhole } = await collect([noisyWave], { mode: "fixed", plan: { chunkSeconds: 60 } });
    await expectSameChunks(noisyOut, noisyWhole);
    expect(noisyOut).toHaveLength(2);
    expect(noisyOut[0].durationSec).toBeGreaterThanOrEqual(56.2);
    expect(noisyOut[0].durationSec).toBeLessThanOrEqual(56.5);
    expect(noisyOut[1].overlapLeadSec).toBe(0);
    expect(noisyOut[1].startSec).toBeCloseTo(noisyOut[0].durationSec, 9);
  });

  it("全程满幅正弦波无静音：自动回退 1.5s 重叠且整除片长不产出纯重叠幽灵尾片", async () => {
    const fullSine80 = makeSine(80, 1.0, 440);
    const { chunks: out } = await collect(splitBySamples(fullSine80, 23 * RATE), {
      mode: "fixed",
      plan: { chunkSeconds: 60 }
    });
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ startSec: 0, durationSec: 60, overlapLeadSec: 0 });
    expect(out[1].startSec).toBeCloseTo(58.5, 6);
    expect(out[1].durationSec).toBeCloseTo(21.5, 6);
    expect(out[1].overlapLeadSec).toBeCloseTo(1.5, 6);

    const pcm0 = await readPcm16(out[0].wavBlob);
    const pcm1 = await readPcm16(out[1].wavBlob);
    const overlapSamples = Math.round(1.5 * RATE);
    expect(Array.from(pcm1.subarray(0, overlapSamples))).toEqual(Array.from(pcm0.subarray(pcm0.length - overlapSamples)));

    const { chunks: out60 } = await collect(splitBySamples(makeSine(60, 1.0, 440), 30 * RATE), {
      mode: "fixed",
      plan: { chunkSeconds: 60 }
    });
    expect(out60).toHaveLength(1);
    expect(out60[0]).toMatchObject({ index: 0, startSec: 0, durationSec: 60, overlapLeadSec: 0 });
  });

  it("builtin-offline 首片计划与 skipWavEncode：首片按 firstChunkSeconds 切出，跳过 WAV 编码时携带等长 PCM", async () => {
    const wave = makeSine(40, 1.0, 440);
    const { chunks, result } = await collect([wave], {
      mode: "fixed",
      plan: buildChunkPlan("builtin-offline"),
      skipWavEncode: true
    });
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    expect(chunks[0].durationSec).toBe(10);
    expect(chunks.slice(1).every((c) => c.durationSec <= 15)).toBe(true);
    expect(chunks.every((c) => c.wavBlob.size === 0)).toBe(true);
    expect(chunks.map((c) => c.pcm16k?.length)).toEqual(chunks.map((c) => Math.round(c.durationSec * RATE)));
    expect(result).toMatchObject({ totalChunks: chunks.length, totalDurationSec: 40, skippedSegments: 0, vadBackend: null });
  });

  it("全程静音：fixed 抛疑似静音；vad 零片完结不抛错", async () => {
    const silent = new Float32Array(RATE * 3);
    await expect(collect([silent], { mode: "fixed", plan: { chunkSeconds: 60 } })).rejects.toThrow(
      "音频解码失败：解码结果疑似静音（时长 3s、峰值幅度 0）"
    );
    const { chunks, result } = await collect([silent], { mode: "vad" });
    expect(chunks).toHaveLength(0);
    expect(result).toMatchObject({ totalChunks: 0, totalDurationSec: 3, vadBackend: "energy" });
  });
});

describe("streamAsrAudioChunks 段级解码降级与背压拒绝", () => {
  it("默认段解码失败直接上抛；decodeRetries=1 重试成功不跳过；skipFailedSegments 跳过坏段继续", async () => {
    const failDecoder = makeFailingDecoder({ failAt: [1] });
    await expect(
      collect(makeUniformSegments(600, 200), {
        mode: "fixed",
        plan: { chunkSeconds: 1200 },
        decodeSegment: failDecoder.decodeSegment
      })
    ).rejects.toThrow(/段 1 损坏/);

    const retryDecoder = makeFailingDecoder({ failAt: [1], failTimes: 1 });
    const retried = await collect(makeUniformSegments(600, 200), {
      mode: "fixed",
      plan: { chunkSeconds: 1200 },
      decodeSegment: retryDecoder.decodeSegment,
      decodeRetries: 1
    });
    expect(retryDecoder.calls.get(1)).toBe(2);
    expect(retried.result).toMatchObject({ totalChunks: 1, skippedSegments: 0 });
    expect(retried.chunks).toHaveLength(1);

    const skipDecoder = makeFailingDecoder({ failAt: [1] });
    const skipped = await collect(makeUniformSegments(600, 200), {
      mode: "fixed",
      plan: { chunkSeconds: 1200 },
      decodeSegment: skipDecoder.decodeSegment,
      decodeRetries: 1,
      skipFailedSegments: true
    });
    expect(skipDecoder.calls.get(1)).toBe(2);
    expect(skipped.result).toMatchObject({ totalChunks: 1, skippedSegments: 1 });
    expect(skipped.chunks[0].durationSec).toBeCloseTo(400, 6);
  });

  it("全部段失败零片产出不抛错；isAbortError 命中直接中止不重试不跳过并关闭上游迭代器", async () => {
    const allFail = await collect(makeUniformSegments(600, 200), {
      mode: "fixed",
      plan: { chunkSeconds: 1200 },
      decodeSegment: makeFailingDecoder({ failAt: [0, 1, 2] }).decodeSegment,
      decodeRetries: 1,
      skipFailedSegments: true
    });
    expect(allFail.result).toMatchObject({ totalChunks: 0, skippedSegments: 3 });

    const abortSentinel = Object.freeze({ asrAborted: true });
    const abortDecoder = makeFailingDecoder({ failAt: [], abortAt: 1, abortSentinel });
    let returned = false;
    async function* source() {
      try {
        yield* makeUniformSegments(600, 200);
      } finally {
        returned = true;
      }
    }
    await expect(
      collect(source(), {
        mode: "vad",
        decodeSegment: abortDecoder.decodeSegment,
        decodeRetries: 1,
        skipFailedSegments: true,
        isAbortError: (error) => error === abortSentinel
      })
    ).rejects.toBe(abortSentinel);
    expect(abortDecoder.calls.get(1)).toBe(1);
    expect(returned).toBe(true);
  });

  it("onChunk 返回 false（常规片与尾片）抛 ASR_PENDING_CHUNKS_LIMIT_MESSAGE，返回 true 正常产出", async () => {
    const decoder = makeFailingDecoder({ failAt: [] });
    const seen: number[] = [];
    await expect(
      streamAsrAudioChunks(makeUniformSegments(600, 200), {
        mode: "fixed",
        plan: { chunkSeconds: 300 },
        decodeSegment: decoder.decodeSegment,
        onChunk: (chunk) => {
          seen.push(chunk.index);
          return false;
        }
      })
    ).rejects.toThrow(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
    expect(seen).toEqual([0]);
    expect(decoder.calls.has(2)).toBe(false);

    await expect(
      streamAsrAudioChunks(makeUniformSegments(200, 200), {
        mode: "fixed",
        plan: { chunkSeconds: 300 },
        decodeSegment: passThroughDecode,
        onChunk: () => false
      })
    ).rejects.toThrow(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);

    const ok = await streamAsrAudioChunks(makeUniformSegments(300, 100), {
      mode: "fixed",
      plan: { chunkSeconds: 300 },
      decodeSegment: passThroughDecode,
      onChunk: () => true
    });
    expect(ok.totalChunks).toBe(1);
  });
});

describe("streamAsrAudioChunks vad：能量阈值 VAD 切片与段边界无关性", () => {
  it("过滤纯静音与稳态低噪背景音并检出语音段", async () => {
    const steadyLowNoise = makeSine(8, 0.004, 180);
    const pcm = concatPcm([new Float32Array(RATE * 10), steadyLowNoise, makeSpeechTone(9.5, 0.18, 320), new Float32Array(RATE * 10)]);
    const { chunks, result } = await collect([pcm], { mode: "vad" });

    expect(result.vadBackend).toBe("energy");
    expect(chunks).toHaveLength(1);
    expect(chunks[0].startSec).toBeGreaterThan(17.5);
    expect(chunks[0].startSec + chunks[0].durationSec).toBeLessThan(28.5);
    expect(chunks[0].durationSec).toBeGreaterThan(8.5);
    expect(chunks[0].durationSec).toBeLessThanOrEqual(11);
  });

  it("非 512 对齐的任意段划分与整段输入产出相同切片，createScorer 注入的打分器被使用并释放", async () => {
    const fullPcm = concatPcm([makeSpeechTone(10, 0.22, 300), new Float32Array(RATE * 4), makeSpeechTone(9, 0.22, 360)]);
    let disposed = 0;
    const createScorer = () => {
      const scorer = createEnergyVadScorer();
      return {
        ...scorer,
        dispose: () => {
          disposed += 1;
          return scorer.dispose();
        }
      };
    };

    const { chunks: whole } = await collect([fullPcm], { mode: "vad", createScorer });
    const { chunks: streamed, result } = await collect(splitBySamples(fullPcm, 11000), { mode: "vad", createScorer });

    expect(disposed).toBe(2);
    expect(result.vadBackend).toBe("energy");
    expect(streamed).toHaveLength(2);
    expect(streamed.map((c) => c.index)).toEqual([0, 1]);
    await expectSameChunks(streamed, whole);
    expect(streamed[1].startSec).toBeGreaterThan(streamed[0].startSec + streamed[0].durationSec);
  });

  it("adaptive-vad 首片软切落在非 512 对齐切点后切换 VAD，后续语音段精确对齐切点偏移且不重复包含首片重叠区", async () => {
    const speech1 = makeSpeechTone(14, 0.25, 300);
    const valley = new Float32Array(Math.round(0.4 * RATE));
    const speechMid = makeSpeechTone(3, 0.25, 300);
    const silenceGap = new Float32Array(Math.round(4.0 * RATE));
    const speech2 = makeSpeechTone(9, 0.25, 360);
    const fullPcm = concatPcm([speech1, valley, speechMid, silenceGap, speech2]);

    const { chunks, result } = await collect(splitBySamples(fullPcm, 11000), {
      mode: "adaptive-vad",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      onFirstChunkProbe: async () => true
    });

    expect(result.vadBackend).toBe("energy");
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0].index).toBe(0);
    expect(chunks[0].startSec).toBe(0);
    const cutSample = Math.round(chunks[0].durationSec * RATE);
    expect(cutSample % 512).not.toBe(0);
    expect(chunks[1].index).toBe(1);
    expect(chunks[1].startSec).toBeGreaterThanOrEqual(chunks[0].durationSec - 1e-6);
    const last = chunks[chunks.length - 1];
    expect(last.startSec).toBeGreaterThan(20.5);
    expect(last.startSec).toBeLessThan(22.5);
    expect(last.startSec + last.durationSec).toBeCloseTo(30.4, 0);
  });
});
