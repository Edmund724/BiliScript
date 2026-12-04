import { describe, expect, it } from "vitest";
import { streamWavChunks } from "../../extension/asr/stream-chunker.js";
import { buildChunkPlan, buildWavChunks, makeDecodedBuffer } from "../../extension/asr/chunker.js";
import type { WavChunk } from "../../extension/asr/chunker.js";
import { ASR_PENDING_CHUNKS_LIMIT_MESSAGE } from "../../extension/asr/protocol.js";

const RATE = 16000;
const FILL = 0.25;

function makeSegments(totalSec: number, segSec: number): Float32Array[] {
  const segs = [];
  for (let s = 0; s < totalSec; s += segSec) {
    const len = Math.min(segSec, totalSec - s) * RATE;
    const a = new Float32Array(len);
    a.fill(FILL);
    segs.push(a);
  }
  return segs;
}

function baselineChunks(totalSec: number, chunkSec: number): WavChunk[] {
  const mono = new Float32Array(totalSec * RATE);
  mono.fill(FILL);
  return buildWavChunks(
    makeDecodedBuffer(mono, { sampleRate: RATE, diagnostic: { durationSec: totalSec, peak: FILL } }),
    { chunkSeconds: chunkSec }
  );
}

async function wavPcm16(blob: Blob): Promise<Int16Array> {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const out = new Int16Array((buf.length - 44) / 2);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = view.getInt16(44 + i * 2, true);
  }
  return out;
}

function expectPcmMatches(got: Int16Array, want: Int16Array) {
  expect(got.length).toBe(want.length);
  if (got.length === 0) return;
  let gotSum = 0;
  let wantSum = 0;
  for (let i = 0; i < got.length; i += 1) {
    gotSum = (gotSum + got[i]) | 0;
    wantSum = (wantSum + want[i]) | 0;
  }
  expect(gotSum).toBe(wantSum);
  const step = Math.max(1, Math.floor(got.length / 64));
  for (let k = 0; k < got.length; k += step) {
    expect(got[k]).toBe(want[k]);
  }
  expect(got[got.length - 1]).toBe(want[want.length - 1]);
}

function collectStream(segments: Float32Array[], { chunkSeconds, segmentsIn = segments }: { chunkSeconds: number; segmentsIn?: Float32Array[] }) {
  const out: WavChunk[] = [];
  return {
    out,
    promise: streamWavChunks(segmentsIn, {
      chunkSeconds,
      decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
      onChunk: async (chunk) => {
        out.push(chunk);
      }
    })
  };
}

describe("streamWavChunks 与 buildWavChunks 基准一致", () => {
  it("整秒片长（1200s）、段边界不齐片边界：片数/起止/内容与基准一致", async () => {
    const totalSec = 1500;
    const chunkSec = 1200;
    const segSec = 200;
    const { out, promise } = collectStream(makeSegments(totalSec, segSec), { chunkSeconds: chunkSec });
    const meta = await promise;

    const baseline = baselineChunks(totalSec, chunkSec);
    expect(meta.totalChunks).toBe(baseline.length);
    expect(out.length).toBe(baseline.length);
    for (let i = 0; i < baseline.length; i += 1) {
      expect(out[i].index).toBe(baseline[i].index);
      expect(out[i].startSec).toBeCloseTo(baseline[i].startSec, 6);
      expect(out[i].durationSec).toBeCloseTo(baseline[i].durationSec, 6);
      expect(out[i].overlapLeadSec).toBeCloseTo(baseline[i].overlapLeadSec, 6);
      const got = await wavPcm16(out[i].wavBlob);
      const want = await wavPcm16(baseline[i].wavBlob);
      expectPcmMatches(got, want);
    }
    expect(meta.totalDurationSec).toBeCloseTo(totalSec, 6);
  }, 60000);

  it("非整除无静音时长：启用 1.5s 微重叠，边界与基准一致", async () => {
    const totalSec = 1250;
    const chunkSec = 1200;
    const segSec = 30;
    const { out, promise } = collectStream(makeSegments(totalSec, segSec), { chunkSeconds: chunkSec });
    const meta = await promise;

    const baseline = baselineChunks(totalSec, chunkSec);
    expect(meta.totalChunks).toBe(2);
    expect(out.length).toBe(2);
    expect(out[0].overlapLeadSec).toBe(0);
    expect(out[1].startSec).toBeCloseTo(1198.5, 6);
    expect(out[1].durationSec).toBeCloseTo(51.5, 6);
    expect(out[1].overlapLeadSec).toBeCloseTo(1.5, 6);
    for (let i = 0; i < 2; i += 1) {
      const got = await wavPcm16(out[i].wavBlob);
      const want = await wavPcm16(baseline[i].wavBlob);
      expectPcmMatches(got, want);
    }
  });

  it("chunkSeconds <= 0：不切，整段一片（与 decideChunks 语义一致）", async () => {
    const totalSec = 500;
    const { out, promise } = collectStream(makeSegments(totalSec, 60), { chunkSeconds: 0 });
    const meta = await promise;
    expect(meta.totalChunks).toBe(1);
    expect(out[0].durationSec).toBeCloseTo(totalSec, 6);
    const want = await wavPcm16(baselineChunks(totalSec, totalSec)[0].wavBlob);
    const got = await wavPcm16(out[0].wavBlob);
    expect(got.length).toBe(want.length);
  });

  it("全静音段：抛「疑似静音」错误（文案与 chunker 前置校验逐字同源）", async () => {
    const segments = makeSegments(240, 60).map((seg) => {
      const z = new Float32Array(seg.length);
      z.fill(0);
      return z;
    });
    await expect(
      streamWavChunks(segments, {
        chunkSeconds: 1200,
        decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
        onChunk: async () => {}
      })
    ).rejects.toThrow("音频解码失败：解码结果疑似静音（时长 240s、峰值幅度 0）");
  });

  it("空段输入：totalChunks 为 0，不抛错", async () => {
    const { promise } = collectStream([], { chunkSeconds: 1200 });
    const meta = await promise;
    expect(meta.totalChunks).toBe(0);
  });

  it("段解码成功但产出空数组（零片产出）：不抛静音/零时长错，整体失败归调用方", async () => {
    const { promise } = collectStream([new Float32Array(0), new Float32Array(0)], { chunkSeconds: 1200 });
    const meta = await promise;
    expect(meta.totalChunks).toBe(0);
    expect(meta.totalDurationSec).toBe(0);
  });

  it("片间偶发 onChunk 中异步等待（base64 编码耗时）不改变输出顺序", async () => {
    const totalSec = 2440;
    const segments = makeSegments(totalSec, 45);
    const out: WavChunk[] = [];
    let call = 0;
    await streamWavChunks(segments, {
      chunkSeconds: 1200,
      decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
      onChunk: async (chunk) => {
        call += 1;
        await new Promise((r) => setTimeout(r, 3));
        out.push(chunk);
      }
    });
    expect(out.map((c) => c.index)).toEqual([0, 1, 2]);
    expect(out[1].startSec).toBeCloseTo(1198.5, 6);
    expect(out[1].overlapLeadSec).toBeCloseTo(1.5, 6);
    expect(out[2].startSec).toBeCloseTo(2397, 6);
    expect(out[2].durationSec).toBeCloseTo(43, 6);
    expect(out[2].overlapLeadSec).toBeCloseTo(1.5, 6);
  });
});

describe("合成波形 RMS 静音波谷软切分与微重叠", () => {
  function makeSpeechWave(totalSec: number, amplitude = 0.35, freqHz = 220): Float32Array {
    const len = Math.round(totalSec * RATE);
    const wave = new Float32Array(len);
    for (let i = 0; i < len; i += 1) {
      wave[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / RATE);
    }
    return wave;
  }

  function splitIntoSegments(wave: Float32Array, segSec: number): Float32Array[] {
    const segSamples = Math.round(segSec * RATE);
    const out: Float32Array[] = [];
    for (let off = 0; off < wave.length; off += segSamples) {
      out.push(wave.subarray(off, Math.min(wave.length, off + segSamples)));
    }
    return out;
  }

  it("56.2s 处插入 300ms 静音段（以 56.2s 为中心或起点）→ 在 56.2s 附近精准软切且下片 startSec 严丝合缝", async () => {
    const wave = makeSpeechWave(80, 0.35, 220);
    wave.fill(0, Math.round(56.05 * RATE), Math.round(56.35 * RATE));

    const { out, promise } = collectStream(splitIntoSegments(wave, 17), { chunkSeconds: 60 });
    const meta = await promise;

    expect(meta.totalChunks).toBe(2);
    expect(out).toHaveLength(2);
    expect(out[0].startSec).toBe(0);
    expect(Math.abs(out[0].durationSec - 56.2)).toBeLessThanOrEqual(0.03);
    expect(out[0].overlapLeadSec).toBe(0);
    expect(out[1].overlapLeadSec).toBe(0);
    expect(out[1].startSec).toBeCloseTo(out[0].startSec + out[0].durationSec, 9);
    expect(out[1].startSec + out[1].durationSec).toBeCloseTo(80, 6);

    const baseline = buildWavChunks(makeDecodedBuffer(wave, { sampleRate: RATE }), { chunkSeconds: 60 });
    expect(baseline).toHaveLength(2);
    expectPcmMatches(await wavPcm16(out[0].wavBlob), await wavPcm16(baseline[0].wavBlob));
    expectPcmMatches(await wavPcm16(out[1].wavBlob), await wavPcm16(baseline[1].wavBlob));

    const noisyWave = makeSpeechWave(80, 0.4, 240);
    const valleyStart = Math.round(56.2 * RATE);
    const valleyEnd = Math.round(56.5 * RATE);
    for (let i = valleyStart; i < valleyEnd; i += 1) {
      noisyWave[i] = 0.012 * Math.sin((2 * Math.PI * 100 * i) / RATE);
    }
    const { out: noisyOut, promise: noisyPromise } = collectStream(splitIntoSegments(noisyWave, 20), {
      chunkSeconds: 60
    });
    await noisyPromise;
    expect(noisyOut).toHaveLength(2);
    expect(noisyOut[0].durationSec).toBeGreaterThanOrEqual(56.2);
    expect(noisyOut[0].durationSec).toBeLessThanOrEqual(56.5);
    expect(noisyOut[0].overlapLeadSec).toBe(0);
    expect(noisyOut[1].overlapLeadSec).toBe(0);
    expect(noisyOut[1].startSec).toBeCloseTo(noisyOut[0].durationSec, 9);
  });

  it("全程满幅正弦波无静音 → 自动回退 1.5s 重叠，且整除片长不产出纯重叠幽灵尾片", async () => {
    const fullSine80 = makeSpeechWave(80, 1.0, 440);
    const { out, promise } = collectStream(splitIntoSegments(fullSine80, 23), { chunkSeconds: 60 });
    const meta = await promise;

    expect(meta.totalChunks).toBe(2);
    expect(out[0].startSec).toBe(0);
    expect(out[0].durationSec).toBeCloseTo(60, 6);
    expect(out[0].overlapLeadSec).toBe(0);
    expect(out[1].startSec).toBeCloseTo(58.5, 6);
    expect(out[1].durationSec).toBeCloseTo(21.5, 6);
    expect(out[1].overlapLeadSec).toBeCloseTo(1.5, 6);

    const pcm0 = await wavPcm16(out[0].wavBlob);
    const pcm1 = await wavPcm16(out[1].wavBlob);
    const overlapSamples = Math.round(1.5 * RATE);
    expectPcmMatches(pcm0.subarray(pcm0.length - overlapSamples), pcm1.subarray(0, overlapSamples));

    const exact60 = makeSpeechWave(60, 1.0, 440);
    const { out: out60, promise: promise60 } = collectStream(splitIntoSegments(exact60, 30), { chunkSeconds: 60 });
    await promise60;
    expect(out60).toHaveLength(1);
    expect(out60[0]).toMatchObject({ index: 0, startSec: 0, durationSec: 60, overlapLeadSec: 0 });
  });

  it("openai-transcriptions 首片 15s + 后续 60s（含静音谷与持续语音）：流式与批量 WAV 字节逐字节一致", async () => {
    const plan = buildChunkPlan("openai-transcriptions");

    const assertByteEqual = async (wave: Float32Array, segSec: number) => {
      const streamOut: WavChunk[] = [];
      await streamWavChunks(splitIntoSegments(wave, segSec), {
        chunkSeconds: plan.chunkSeconds,
        firstChunkSeconds: plan.firstChunkSeconds,
        decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
        onChunk: async (chunk) => {
          streamOut.push(chunk);
        }
      });
      const batchOut = buildWavChunks(makeDecodedBuffer(wave, { sampleRate: RATE }), plan);
      expect(streamOut).toHaveLength(batchOut.length);
      for (let i = 0; i < batchOut.length; i += 1) {
        expect(streamOut[i].index).toBe(batchOut[i].index);
        expect(streamOut[i].startSec).toBeCloseTo(batchOut[i].startSec, 9);
        expect(streamOut[i].durationSec).toBeCloseTo(batchOut[i].durationSec, 9);
        expect(streamOut[i].overlapLeadSec).toBeCloseTo(batchOut[i].overlapLeadSec, 9);
        const gotBytes = new Uint8Array(await streamOut[i].wavBlob.arrayBuffer());
        const wantBytes = new Uint8Array(await batchOut[i].wavBlob.arrayBuffer());
        expect(gotBytes.byteLength).toBe(wantBytes.byteLength);
        expect(gotBytes.every((b, idx) => b === wantBytes[idx])).toBe(true);
      }
      return streamOut;
    };

    const valleyWave = makeSpeechWave(100, 0.35, 220);
    valleyWave.fill(0, Math.round(12.05 * RATE), Math.round(12.35 * RATE));
    valleyWave.fill(0, Math.round(68.15 * RATE), Math.round(68.45 * RATE));
    const valleyStream = await assertByteEqual(valleyWave, 7);
    expect(valleyStream).toHaveLength(3);
    expect(Math.abs(valleyStream[0].durationSec - 12.2)).toBeLessThanOrEqual(0.03);
    expect(valleyStream[1].overlapLeadSec).toBe(0);

    const continuousWave = makeSpeechWave(95, 1.0, 440);
    const continuousStream = await assertByteEqual(continuousWave, 11);
    expect(continuousStream).toHaveLength(3);
    expect(continuousStream[0]).toMatchObject({ index: 0, startSec: 0, durationSec: 15, overlapLeadSec: 0 });
    expect(continuousStream[1]).toMatchObject({ index: 1, startSec: 13.5, durationSec: 60, overlapLeadSec: 1.5 });
    expect(continuousStream[2]).toMatchObject({ index: 2, startSec: 72, durationSec: 23, overlapLeadSec: 1.5 });

    const exact15WithValley = makeSpeechWave(15, 0.35, 220);
    exact15WithValley.fill(0, Math.round(11.0 * RATE), Math.round(11.4 * RATE));
    const single15 = await assertByteEqual(exact15WithValley, 5);
    expect(single15).toHaveLength(1);
    expect(single15[0]).toMatchObject({ index: 0, startSec: 0, durationSec: 15, overlapLeadSec: 0 });
  });

  it("deepseek-asr 25s 均匀分片：流式与批量 WAV 字节逐字节一致", async () => {
    const plan = buildChunkPlan("deepseek-asr");
    const wave = makeSpeechWave(60, 0.4, 240);
    wave.fill(0, Math.round(21.05 * RATE), Math.round(21.35 * RATE));

    const streamOut: WavChunk[] = [];
    await streamWavChunks(splitIntoSegments(wave, 8), {
      chunkSeconds: plan.chunkSeconds,
      firstChunkSeconds: plan.firstChunkSeconds,
      decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
      onChunk: async (chunk) => {
        streamOut.push(chunk);
      }
    });
    const batchOut = buildWavChunks(makeDecodedBuffer(wave, { sampleRate: RATE }), plan);
    expect(streamOut).toHaveLength(batchOut.length);
    for (let i = 0; i < batchOut.length; i += 1) {
      const gotBytes = new Uint8Array(await streamOut[i].wavBlob.arrayBuffer());
      const wantBytes = new Uint8Array(await batchOut[i].wavBlob.arrayBuffer());
      expect(gotBytes.byteLength).toBe(wantBytes.byteLength);
      expect(gotBytes.every((b, idx) => b === wantBytes[idx])).toBe(true);
    }
  });
});

function makeFailingDecoder({ failAt, failTimes = Infinity, abortAt = -1, abortSentinel }: {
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

function tagSegments(segments: Float32Array[]): Array<Float32Array & { __index: number }> {
  return segments.map((seg, __index) => Object.assign(seg, { __index }));
}

describe("段级解码降级（Q8a）", () => {
  it("默认（无 decodeRetries/skip）：段解码失败直接上抛（现状语义不变）", async () => {
    const segments = tagSegments(makeSegments(600, 200));
    const decoder = makeFailingDecoder({ failAt: [1] });
    await expect(
      streamWavChunks(segments, {
        chunkSeconds: 1200,
        decodeSegment: decoder.decodeSegment,
        onChunk: async () => {}
      })
    ).rejects.toThrow(/段 1 损坏/);
  });

  it("decodeRetries=1：首次失败重试成功 → 不跳过、片产出正常", async () => {
    const segments = tagSegments(makeSegments(600, 200));
    const decoder = makeFailingDecoder({ failAt: [1], failTimes: 1 });
    const out: WavChunk[] = [];
    const meta = await streamWavChunks(segments, {
      chunkSeconds: 1200,
      decodeSegment: decoder.decodeSegment,
      onChunk: async (chunk) => {
        out.push(chunk);
      },
      decodeRetries: 1
    });
    expect(decoder.calls.get(1)).toBe(2);
    expect(meta.totalChunks).toBe(1);
    expect(meta.skippedSegments).toBe(0);
    expect(out).toHaveLength(1);
  });

  it("decodeRetries=1 + skipFailedSegments：重试仍失败 → 跳过该段计数，后续段继续", async () => {
    const segments = tagSegments(makeSegments(600, 200));
    const decoder = makeFailingDecoder({ failAt: [1] });
    const out: WavChunk[] = [];
    const meta = await streamWavChunks(segments, {
      chunkSeconds: 1200,
      decodeSegment: decoder.decodeSegment,
      onChunk: async (chunk) => {
        out.push(chunk);
      },
      decodeRetries: 1,
      skipFailedSegments: true
    });
    expect(decoder.calls.get(1)).toBe(2);
    expect(meta.skippedSegments).toBe(1);
    expect(meta.totalChunks).toBe(1);
    expect(out).toHaveLength(1);
    expect(out[0].durationSec).toBeCloseTo(400, 6);
  });

  it("全部段失败（零片产出）→ totalChunks 0，不抛错（整体失败由调用方判定）", async () => {
    const segments = tagSegments(makeSegments(600, 200));
    const decoder = makeFailingDecoder({ failAt: [0, 1, 2] });
    const meta = await streamWavChunks(segments, {
      chunkSeconds: 1200,
      decodeSegment: decoder.decodeSegment,
      onChunk: async () => {},
      decodeRetries: 1,
      skipFailedSegments: true
    });
    expect(meta.totalChunks).toBe(0);
    expect(meta.skippedSegments).toBe(3);
  });

  it("isAbortError 命中：不重试不跳过，直接向上传播（断连取消优先于降级）", async () => {
    const segments = tagSegments(makeSegments(600, 200));
    const abortSentinel = Object.freeze({ asrAborted: true });
    const decoder = makeFailingDecoder({ failAt: [], abortAt: 1, abortSentinel });
    await expect(
      streamWavChunks(segments, {
        chunkSeconds: 1200,
        decodeSegment: decoder.decodeSegment,
        onChunk: async () => {},
        decodeRetries: 1,
        skipFailedSegments: true,
        isAbortError: (error) => error === abortSentinel
      })
    ).rejects.toBe(abortSentinel);
    expect(decoder.calls.get(1)).toBe(1);
  });
});

describe("onChunk 拒绝（下游待处理分片超限）", () => {
  it("首个 onChunk 返回 false：抛 ASR_PENDING_CHUNKS_LIMIT_MESSAGE，后续段不再消费", async () => {
    const segments = tagSegments(makeSegments(600, 200));
    const decoder = makeFailingDecoder({ failAt: [] });
    const seen: number[] = [];

    await expect(
      streamWavChunks(segments, {
        chunkSeconds: 300,
        decodeSegment: decoder.decodeSegment,
        onChunk: async (chunk) => {
          seen.push(chunk.index);
          return false;
        },
        decodeRetries: 1,
        skipFailedSegments: true
      })
    ).rejects.toThrow(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);

    expect(seen).toEqual([0]);
    expect(decoder.calls.has(2)).toBe(false);
  });

  it("残余不足一片的最后一整片被拒绝时同样停止并抛错", async () => {
    const segments = tagSegments(makeSegments(200, 200));
    await expect(
      streamWavChunks(segments, {
        chunkSeconds: 300,
        decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
        onChunk: async () => false
      })
    ).rejects.toThrow(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);
  });

  it("onChunk 返回 true / undefined（既有消费方语义）不受影响：正常产出", async () => {
    const segments = makeSegments(300, 100);
    const out: WavChunk[] = [];
    const meta = await streamWavChunks(segments, {
      chunkSeconds: 300,
      decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
      onChunk: async (chunk) => {
        out.push(chunk);
        return true;
      }
    });
    expect(meta.totalChunks).toBe(1);
    expect(out).toHaveLength(1);
  });
});
