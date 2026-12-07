import { describe, expect, it } from "vitest";
import {
  encodeWav,
  decideChunks,
  decideAudioChunkCut,
  buildChunkPlan,
  buildWavChunks,
  streamWavChunks,
  estimateChunkIndexAtTime,
  assertDecodedAudioNotSilent,
  validateDecodedAudio,
  makeDecodedBuffer,
  type DecodedAudioBuffer,
  type WavChunk
} from "../../extension/asr/chunker.js";
import { ASR_PENDING_CHUNKS_LIMIT_MESSAGE } from "../../extension/asr/protocol.js";

function readWavHeader(blob: Blob, bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, len: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + len));
  return {
    riff: ascii(0, 4),
    chunkSize: view.getUint32(4, true),
    wave: ascii(8, 4),
    fmt: ascii(12, 4),
    subchunkSize: view.getUint32(16, true),
    audioFormat: view.getUint16(20, true),
    numChannels: view.getUint16(22, true),
    sampleRate: view.getUint32(24, true),
    byteRate: view.getUint32(28, true),
    blockAlign: view.getUint16(32, true),
    bitsPerSample: view.getUint16(34, true),
    data: ascii(36, 4),
    dataSize: view.getUint32(40, true)
  };
}

function readPcmSamples(blob: Blob, bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = (bytes.length - 44) / 2;
  const samples = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = view.getInt16(44 + i * 2, true);
  }
  return samples;
}

describe("encodeWav 编码器正确性", () => {
  it("44 字节 header 各字段逐字节正确（RIFF/WAVE/fmt /PCM/声道/采样率/对齐/位深/尺寸）", async () => {
    const samples = new Float32Array(16000);
    const blob = encodeWav(samples, 16000);
    const bytes = new Uint8Array(await blob.arrayBuffer());

    expect(blob.type).toBe("audio/wav");
    expect(bytes.byteLength).toBe(44 + 16000 * 2);
    const h = readWavHeader(blob, bytes);
    expect(h.riff).toBe("RIFF");
    expect(h.chunkSize).toBe(36 + 16000 * 2);
    expect(h.wave).toBe("WAVE");
    expect(h.fmt).toBe("fmt ");
    expect(h.subchunkSize).toBe(16);
    expect(h.audioFormat).toBe(1);
    expect(h.numChannels).toBe(1);
    expect(h.sampleRate).toBe(16000);
    expect(h.byteRate).toBe(16000 * 2);
    expect(h.blockAlign).toBe(2);
    expect(h.bitsPerSample).toBe(16);
    expect(h.data).toBe("data");
    expect(h.dataSize).toBe(16000 * 2);
  });

  it("PCM 样本量化与舍入：0.5→16384、1.0→32767、-1.0→-32768、0→0", async () => {
    const blob = encodeWav(new Float32Array([0.5, 1.0, -1.0, 0.0, 0.9999]), 16000);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const samples = readPcmSamples(blob, bytes);
    expect(samples[0]).toBe(16384);
    expect(samples[1]).toBe(32767);
    expect(samples[2]).toBe(-32768);
    expect(samples[3]).toBe(0);
    expect(samples[4]).toBe(32765);
  });

  it("负半样本 round 行为：-0.5→-16384（Math.round 半值向 +∞）", async () => {
    const blob = encodeWav(new Float32Array([-0.5]), 16000);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const samples = readPcmSamples(blob, bytes);
    expect(samples[0]).toBe(-16384);
  });

  it("空输入（0 采样）返回仅 44 字节 header", async () => {
    const blob = encodeWav(new Float32Array(0), 16000);
    const bytes = await blob.arrayBuffer();
    expect(bytes.byteLength).toBe(44);
  });
});

describe("buildChunkPlan 各平台规则", () => {
  it("openai-transcriptions 首片 15 秒、后续 60 秒", () => {
    expect(buildChunkPlan("openai-transcriptions")).toEqual({
      firstChunkSeconds: 15,
      chunkSeconds: 60
    });
  });

  it("deepseek-asr 维持 25 秒均匀分片", () => {
    expect(buildChunkPlan("deepseek-asr")).toEqual({
      firstChunkSeconds: 25,
      chunkSeconds: 25
    });
  });

  it("未知类型保守按不切处理", () => {
    expect(buildChunkPlan("mystery-type")).toEqual({
      firstChunkSeconds: 0,
      chunkSeconds: 0
    });
  });
});

describe("estimateChunkIndexAtTime 非均匀与均匀分片下标映射", () => {
  it("openai-transcriptions（15s + 60s）跨边界严格对齐", () => {
    const plan = buildChunkPlan("openai-transcriptions");
    expect(estimateChunkIndexAtTime(-5, plan)).toBe(0);
    expect(estimateChunkIndexAtTime(0, plan)).toBe(0);
    expect(estimateChunkIndexAtTime(14.99, plan)).toBe(0);
    expect(estimateChunkIndexAtTime(15, plan)).toBe(1);
    expect(estimateChunkIndexAtTime(74.99, plan)).toBe(1);
    expect(estimateChunkIndexAtTime(75, plan)).toBe(2);
    expect(estimateChunkIndexAtTime(135, plan)).toBe(3);
  });

  it("deepseek-asr（25s 均匀）与不切片计划映射准确", () => {
    const deepseek = buildChunkPlan("deepseek-asr");
    expect(estimateChunkIndexAtTime(0, deepseek)).toBe(0);
    expect(estimateChunkIndexAtTime(24.99, deepseek)).toBe(0);
    expect(estimateChunkIndexAtTime(25, deepseek)).toBe(1);
    expect(estimateChunkIndexAtTime(50, deepseek)).toBe(2);

    const noSplit = buildChunkPlan("unknown");
    expect(estimateChunkIndexAtTime(0, noSplit)).toBe(0);
    expect(estimateChunkIndexAtTime(300, noSplit)).toBe(0);
  });
});

describe("decideChunks 边界与连续性", () => {
  it("不切（chunkSeconds 0）：整段一个片段", () => {
    const chunks = decideChunks(600, { chunkSeconds: 0 });
    expect(chunks).toEqual([{ index: 0, startSec: 0, durationSec: 600, overlapLeadSec: 0 }]);
  });

  it("总时长不足一片时只有 1 片（durationSec=总时长）", () => {
    expect(decideChunks(120, { chunkSeconds: 600 })).toEqual([
      { index: 0, startSec: 0, durationSec: 120, overlapLeadSec: 0 }
    ]);
  });

  it("总时长为 0（或非法）返回空数组", () => {
    expect(decideChunks(0, { chunkSeconds: 600 })).toEqual([]);
    expect(decideChunks(-5, { chunkSeconds: 600 })).toEqual([]);
    expect(decideChunks(NaN, { chunkSeconds: 600 })).toEqual([]);
  });

  it("61 分钟音频 10 分钟片 → 7 片，最后一片 1 分钟", () => {
    const chunks = decideChunks(61 * 60, { chunkSeconds: 10 * 60 });
    expect(chunks.length).toBe(7);
    expect(chunks[6]).toEqual({ index: 6, startSec: 60 * 60, durationSec: 60, overlapLeadSec: 0 });
  });

  it("26 分钟 25 分钟片 → 2 片（25 + 1）", () => {
    const chunks = decideChunks(26 * 60, { chunkSeconds: 25 * 60 });
    expect(chunks.length).toBe(2);
    expect(chunks[0]).toEqual({ index: 0, startSec: 0, durationSec: 25 * 60, overlapLeadSec: 0 });
    expect(chunks[1]).toEqual({ index: 1, startSec: 25 * 60, durationSec: 60, overlapLeadSec: 0 });
  });

  it("8 分钟 3 分钟片 → 3 片（3 + 3 + 2）", () => {
    const chunks = decideChunks(8 * 60, { chunkSeconds: 3 * 60 });
    expect(chunks.length).toBe(3);
    expect(chunks[0].durationSec).toBe(3 * 60);
    expect(chunks[1].durationSec).toBe(3 * 60);
    expect(chunks[2].durationSec).toBe(2 * 60);
  });

  it("startSec 连续无缝隙，覆盖完整时长", () => {
    const chunks = decideChunks(611, { chunkSeconds: 100 });
    let expectedStart = 0;
    let covered = 0;
    for (const c of chunks) {
      expect(c.startSec).toBeCloseTo(expectedStart, 9);
      expect(c.overlapLeadSec).toBe(0);
      expectedStart += c.durationSec;
      covered += c.durationSec;
    }
    expect(chunks[0].index).toBe(0);
    for (let i = 1; i < chunks.length; i++) {
      expect(chunks[i].index).toBe(chunks[i - 1].index + 1);
    }
    expect(covered).toBeCloseTo(611, 9);
  });
});

describe("decideAudioChunkCut 软切分与微重叠决策", () => {
  it("[52s, 60s] 内在 56.2s 处存在 300ms 静音谷时，切点精准落在波谷中心且无重叠", () => {
    const rate = 16000;
    const buf = new Float32Array(60 * rate);
    for (let i = 0; i < buf.length; i += 1) {
      buf[i] = 0.4 * Math.sin((2 * Math.PI * 300 * i) / rate);
    }
    buf.fill(0, Math.round(56.05 * rate), Math.round(56.35 * rate));

    const decision = decideAudioChunkCut(buf, rate);
    expect(decision.nextOverlapSamples).toBe(0);
    expect(decision.cutSamples / rate).toBeCloseTo(56.2, 2);
  });

  it("全程满幅正弦波无静音波谷时，在 60s 切分并指示下片回退 1.5s 重叠", () => {
    const rate = 16000;
    const buf = new Float32Array(60 * rate);
    for (let i = 0; i < buf.length; i += 1) {
      buf[i] = Math.sin((2 * Math.PI * 440 * i) / rate);
    }

    const decision = decideAudioChunkCut(buf, rate);
    expect(decision.cutSamples).toBe(60 * rate);
    expect(decision.nextOverlapSamples).toBe(Math.round(1.5 * rate));
  });
});

describe("buildWavChunks 直测", () => {
  it("连续非静音 8 分钟按 3 分钟切片：第 2/3 片自动回退 1.5s 重叠，头部 16k 单声道", () => {
    const data = new Float32Array(8 * 60 * 16000).fill(0.25);
    const audioBuffer = {
      sampleRate: 16000,
      length: data.length,
      getChannelData: () => data
    };
    const chunks = buildWavChunks(audioBuffer, { chunkSeconds: 3 * 60 });

    expect(chunks).toHaveLength(3);
    expect(chunks.map((c) => ({
      index: c.index,
      startSec: c.startSec,
      durationSec: c.durationSec,
      overlapLeadSec: c.overlapLeadSec
    }))).toEqual([
      { index: 0, startSec: 0, durationSec: 180, overlapLeadSec: 0 },
      { index: 1, startSec: 178.5, durationSec: 180, overlapLeadSec: 1.5 },
      { index: 2, startSec: 357, durationSec: 123, overlapLeadSec: 1.5 }
    ]);
    chunks.forEach((c) => {
      expect(c.wavBlob).toBeInstanceOf(Blob);
      expect(c.wavBlob.type).toBe("audio/wav");
    });
  });

  it("每片 WAV 头部校验：16k 采样率 / 单声道 / 16bit，最后一片（含 1.5s 重叠）体积正确", async () => {
    const data = new Float32Array(8 * 60 * 16000).fill(0.25);
    const audioBuffer = {
      sampleRate: 16000,
      length: data.length,
      getChannelData: () => data
    };
    const chunks = buildWavChunks(audioBuffer, { chunkSeconds: 3 * 60 });

    const bytes = new Uint8Array(await chunks[2].wavBlob.arrayBuffer());
    const h = readWavHeader(chunks[2].wavBlob, bytes);
    expect(h.sampleRate).toBe(16000);
    expect(h.numChannels).toBe(1);
    expect(h.bitsPerSample).toBe(16);
    expect(bytes.byteLength).toBe(44 + 16000 * 2 * 123);
  });

  it("不切（chunkSeconds 0）：整段一片且时长=总时长", () => {
    const data = new Float32Array(60 * 16000).fill(0.25);
    const audioBuffer = {
      sampleRate: 16000,
      length: data.length,
      getChannelData: () => data
    };
    const chunks = buildWavChunks(audioBuffer, { chunkSeconds: 0 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].durationSec).toBeCloseTo(60, 9);
    expect(chunks[0].overlapLeadSec).toBe(0);
  });

  it("openai-transcriptions 首片 15s 静音谷软切、第 1 片起恢复 60s 步长；≤15s 直接单一片段", () => {
    const rate = 16000;
    const plan = buildChunkPlan("openai-transcriptions");

    const longWithValleys = new Float32Array(100 * rate);
    for (let i = 0; i < longWithValleys.length; i += 1) {
      longWithValleys[i] = 0.4 * Math.sin((2 * Math.PI * 260 * i) / rate);
    }
    longWithValleys.fill(0, Math.round(12.05 * rate), Math.round(12.35 * rate));
    longWithValleys.fill(0, Math.round(68.05 * rate), Math.round(68.35 * rate));

    const valleyChunks = buildWavChunks(makeDecodedBuffer(longWithValleys, { sampleRate: rate }), plan);
    expect(valleyChunks).toHaveLength(3);
    expect(valleyChunks[0].startSec).toBe(0);
    expect(Math.abs(valleyChunks[0].durationSec - 12.2)).toBeLessThanOrEqual(0.03);
    expect(valleyChunks[0].overlapLeadSec).toBe(0);
    expect(valleyChunks[1].startSec).toBeCloseTo(valleyChunks[0].durationSec, 9);
    expect(valleyChunks[1].overlapLeadSec).toBe(0);
    expect(Math.abs(valleyChunks[1].startSec + valleyChunks[1].durationSec - 68.2)).toBeLessThanOrEqual(0.03);
    expect(valleyChunks[2].startSec).toBeCloseTo(valleyChunks[1].startSec + valleyChunks[1].durationSec, 9);
    expect(valleyChunks[2].startSec + valleyChunks[2].durationSec).toBeCloseTo(100, 6);

    const continuous = new Float32Array(90 * rate);
    for (let i = 0; i < continuous.length; i += 1) {
      continuous[i] = Math.sin((2 * Math.PI * 440 * i) / rate);
    }
    const overlapChunks = buildWavChunks(makeDecodedBuffer(continuous, { sampleRate: rate }), plan);
    expect(overlapChunks).toHaveLength(3);
    expect(overlapChunks[0]).toMatchObject({ index: 0, startSec: 0, durationSec: 15, overlapLeadSec: 0 });
    expect(overlapChunks[1]).toMatchObject({ index: 1, startSec: 13.5, durationSec: 60, overlapLeadSec: 1.5 });
    expect(overlapChunks[2]).toMatchObject({ index: 2, startSec: 72, durationSec: 18, overlapLeadSec: 1.5 });

    const exact15 = new Float32Array(15 * rate);
    for (let i = 0; i < exact15.length; i += 1) {
      exact15[i] = 0.4 * Math.sin((2 * Math.PI * 300 * i) / rate);
    }
    exact15.fill(0, Math.round(11.0 * rate), Math.round(11.4 * rate));
    const singleExact = buildWavChunks(makeDecodedBuffer(exact15, { sampleRate: rate }), plan);
    expect(singleExact).toHaveLength(1);
    expect(singleExact[0]).toMatchObject({ index: 0, startSec: 0, durationSec: 15, overlapLeadSec: 0 });

    const short10 = new Float32Array(10 * rate).fill(0.25);
    const singleShort = buildWavChunks(makeDecodedBuffer(short10, { sampleRate: rate }), plan);
    expect(singleShort).toHaveLength(1);
    expect(singleShort[0]).toMatchObject({ index: 0, startSec: 0, durationSec: 10, overlapLeadSec: 0 });
  });

  it("deepseek-asr 保持 25 秒均匀分片策略零回归", () => {
    const rate = 16000;
    const data = new Float32Array(60 * rate).fill(0.25);
    const chunks = buildWavChunks(
      makeDecodedBuffer(data, { sampleRate: rate }),
      buildChunkPlan("deepseek-asr")
    );
    expect(chunks).toHaveLength(3);
    expect(chunks.map((c) => ({
      index: c.index,
      startSec: c.startSec,
      durationSec: c.durationSec,
      overlapLeadSec: c.overlapLeadSec
    }))).toEqual([
      { index: 0, startSec: 0, durationSec: 25, overlapLeadSec: 0 },
      { index: 1, startSec: 23.5, durationSec: 25, overlapLeadSec: 1.5 },
      { index: 2, startSec: 47, durationSec: 13, overlapLeadSec: 1.5 }
    ]);
  });
});

describe("makeDecodedBuffer 契约适配", () => {
  it("裸 Float32Array → 鸭子类型：validateDecodedAudio / buildWavChunks 正常", () => {
    const data = new Float32Array(2 * 16000).fill(0.25);
    const buf = makeDecodedBuffer(data, {
      sampleRate: 16000,
      diagnostic: { durationSec: 2, peak: 0.25 }
    });
    expect(buf.sampleRate).toBe(16000);
    expect(buf.length).toBe(data.length);
    expect(buf.getChannelData(0)).toBe(data);
    expect(validateDecodedAudio(buf)).toBe(2);
    const chunks = buildWavChunks(buf, { chunkSeconds: 1 });
    expect(chunks).toHaveLength(2);
    expect(chunks[0].wavBlob).toBeInstanceOf(Blob);
  });

  it("未适配的裸数组（重构回归点）→ 校验抛「采样率 undefined」而非静默零切片", () => {
    const bare = new Float32Array(16000);
    expect(() => validateDecodedAudio(bare as unknown as DecodedAudioBuffer)).toThrow(
      "音频解码失败：解码结果时长为零（采样数 16000、采样率 undefined）"
    );
  });
});

describe("validateDecodedAudio 直测", () => {
  it("非法解码结果（零时长）→ 抛「时长为零」", () => {
    const bad = { sampleRate: 16000, length: 0, getChannelData: () => new Float32Array(0) };
    expect(() => validateDecodedAudio(bad)).toThrow(
      "音频解码失败：解码结果时长为零（采样数 0、采样率 16000）"
    );
  });

  it("静音诊断（peak < 0.001 且时长 > 0）→ 抛「疑似静音」", () => {
    const silent = {
      sampleRate: 16000,
      length: 16000,
      getChannelData: () => new Float32Array(16000),
      diagnostic: { durationSec: 1, peak: 0 }
    };
    expect(() => validateDecodedAudio(silent)).toThrow(
      "音频解码失败：解码结果疑似静音（时长 1s、峰值幅度 0）"
    );
  });

  it("正常解码结果 → 返回总时长", () => {
    const ok = { sampleRate: 16000, length: 16000, getChannelData: () => new Float32Array(16000) };
    expect(validateDecodedAudio(ok)).toBe(1);
  });
});

describe("assertDecodedAudioNotSilent 直测", () => {
  it("时长 ≤ 0 不判（零片产出归调用方按有无产出判定）", () => {
    expect(() => assertDecodedAudioNotSilent({ durationSec: 0, peak: 0 })).not.toThrow();
  });

  it("峰值未知（非有限数）不判；时长与峰值齐备才抛", () => {
    expect(() => assertDecodedAudioNotSilent({ durationSec: 3, peak: Number.NaN })).not.toThrow();
    expect(() => assertDecodedAudioNotSilent({ durationSec: 3, peak: 0.25 })).not.toThrow();
    expect(() => assertDecodedAudioNotSilent({ durationSec: 3, peak: 0 })).toThrow(
      "音频解码失败：解码结果疑似静音（时长 3s、峰值幅度 0）"
    );
  });
});

const STREAM_RATE = 16000;
const STREAM_FILL = 0.25;

function makeUniformSegments(totalSec: number, segSec: number): Float32Array[] {
  const segs: Float32Array[] = [];
  for (let s = 0; s < totalSec; s += segSec) {
    const len = Math.min(segSec, totalSec - s) * STREAM_RATE;
    const a = new Float32Array(len);
    a.fill(STREAM_FILL);
    segs.push(a);
  }
  return segs;
}

function makeBaselineUniformChunks(totalSec: number, chunkSec: number): WavChunk[] {
  const mono = new Float32Array(totalSec * STREAM_RATE);
  mono.fill(STREAM_FILL);
  return buildWavChunks(
    makeDecodedBuffer(mono, { sampleRate: STREAM_RATE, diagnostic: { durationSec: totalSec, peak: STREAM_FILL } }),
    { chunkSeconds: chunkSec }
  );
}

async function readWavPcm16(blob: Blob): Promise<Int16Array> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return readPcmSamples(blob, bytes);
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

function collectStreamChunks(segments: Float32Array[], { chunkSeconds }: { chunkSeconds: number }) {
  const out: WavChunk[] = [];
  return {
    out,
    promise: streamWavChunks(segments, {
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
    const { out, promise } = collectStreamChunks(makeUniformSegments(totalSec, segSec), {
      chunkSeconds: chunkSec
    });
    const meta = await promise;

    const baseline = makeBaselineUniformChunks(totalSec, chunkSec);
    expect(meta.totalChunks).toBe(baseline.length);
    expect(out.length).toBe(baseline.length);
    for (let i = 0; i < baseline.length; i += 1) {
      expect(out[i].index).toBe(baseline[i].index);
      expect(out[i].startSec).toBeCloseTo(baseline[i].startSec, 6);
      expect(out[i].durationSec).toBeCloseTo(baseline[i].durationSec, 6);
      expect(out[i].overlapLeadSec).toBeCloseTo(baseline[i].overlapLeadSec, 6);
      expectPcmMatches(await readWavPcm16(out[i].wavBlob), await readWavPcm16(baseline[i].wavBlob));
    }
    expect(meta.totalDurationSec).toBeCloseTo(totalSec, 6);
  }, 60000);

  it("非整除无静音时长：启用 1.5s 微重叠，边界与基准一致", async () => {
    const totalSec = 1250;
    const chunkSec = 1200;
    const segSec = 30;
    const { out, promise } = collectStreamChunks(makeUniformSegments(totalSec, segSec), {
      chunkSeconds: chunkSec
    });
    const meta = await promise;

    const baseline = makeBaselineUniformChunks(totalSec, chunkSec);
    expect(meta.totalChunks).toBe(2);
    expect(out.length).toBe(2);
    expect(out[0].overlapLeadSec).toBe(0);
    expect(out[1].startSec).toBeCloseTo(1198.5, 6);
    expect(out[1].durationSec).toBeCloseTo(51.5, 6);
    expect(out[1].overlapLeadSec).toBeCloseTo(1.5, 6);
    for (let i = 0; i < 2; i += 1) {
      expectPcmMatches(await readWavPcm16(out[i].wavBlob), await readWavPcm16(baseline[i].wavBlob));
    }
  });

  it("chunkSeconds <= 0：不切，整段一片（与 decideChunks 语义一致）", async () => {
    const totalSec = 500;
    const { out, promise } = collectStreamChunks(makeUniformSegments(totalSec, 60), { chunkSeconds: 0 });
    const meta = await promise;
    expect(meta.totalChunks).toBe(1);
    expect(out[0].durationSec).toBeCloseTo(totalSec, 6);
    const want = await readWavPcm16(makeBaselineUniformChunks(totalSec, totalSec)[0].wavBlob);
    const got = await readWavPcm16(out[0].wavBlob);
    expect(got.length).toBe(want.length);
  });

  it("全静音段：抛「疑似静音」错误（文案与 chunker 前置校验逐字同源）", async () => {
    const segments = makeUniformSegments(240, 60).map((seg) => new Float32Array(seg.length));
    await expect(
      streamWavChunks(segments, {
        chunkSeconds: 1200,
        decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
        onChunk: async () => {}
      })
    ).rejects.toThrow("音频解码失败：解码结果疑似静音（时长 240s、峰值幅度 0）");
  });

  it("空段输入或零采样段：totalChunks 为 0，不抛错", async () => {
    const emptyMeta = await collectStreamChunks([], { chunkSeconds: 1200 }).promise;
    expect(emptyMeta.totalChunks).toBe(0);

    const zeroSampleMeta = await collectStreamChunks(
      [new Float32Array(0), new Float32Array(0)],
      { chunkSeconds: 1200 }
    ).promise;
    expect(zeroSampleMeta.totalChunks).toBe(0);
    expect(zeroSampleMeta.totalDurationSec).toBe(0);
  });

  it("片间偶发 onChunk 中异步等待不改变输出顺序", async () => {
    const totalSec = 2440;
    const segments = makeUniformSegments(totalSec, 45);
    const out: WavChunk[] = [];
    await streamWavChunks(segments, {
      chunkSeconds: 1200,
      decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
      onChunk: async (chunk) => {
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

describe("流式与批量自适应软切逐片等价性", () => {
  function makeSpeechWave(totalSec: number, amplitude = 0.35, freqHz = 220): Float32Array {
    const len = Math.round(totalSec * STREAM_RATE);
    const wave = new Float32Array(len);
    for (let i = 0; i < len; i += 1) {
      wave[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / STREAM_RATE);
    }
    return wave;
  }

  function splitIntoSegments(wave: Float32Array, segSec: number): Float32Array[] {
    const segSamples = Math.round(segSec * STREAM_RATE);
    const out: Float32Array[] = [];
    for (let off = 0; off < wave.length; off += segSamples) {
      out.push(wave.subarray(off, Math.min(wave.length, off + segSamples)));
    }
    return out;
  }

  async function assertStreamMatchesBatch(
    wave: Float32Array,
    segSec: number,
    plan: { firstChunkSeconds?: number; chunkSeconds: number }
  ): Promise<WavChunk[]> {
    const streamOut: WavChunk[] = [];
    await streamWavChunks(splitIntoSegments(wave, segSec), {
      chunkSeconds: plan.chunkSeconds,
      ...(plan.firstChunkSeconds !== undefined ? { firstChunkSeconds: plan.firstChunkSeconds } : {}),
      decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
      onChunk: async (chunk) => {
        streamOut.push(chunk);
      }
    });
    const batchOut = buildWavChunks(makeDecodedBuffer(wave, { sampleRate: STREAM_RATE }), plan);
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
  }

  it("静音波谷与底噪低谷软切：流式与批量逐字节一致且下片 startSec 严丝合缝", async () => {
    const wave = makeSpeechWave(80, 0.35, 220);
    wave.fill(0, Math.round(56.05 * STREAM_RATE), Math.round(56.35 * STREAM_RATE));

    const out = await assertStreamMatchesBatch(wave, 17, { chunkSeconds: 60 });
    expect(out).toHaveLength(2);
    expect(out[0].startSec).toBe(0);
    expect(Math.abs(out[0].durationSec - 56.2)).toBeLessThanOrEqual(0.03);
    expect(out[0].overlapLeadSec).toBe(0);
    expect(out[1].overlapLeadSec).toBe(0);
    expect(out[1].startSec).toBeCloseTo(out[0].durationSec, 9);
    expect(out[1].startSec + out[1].durationSec).toBeCloseTo(80, 6);

    const noisyWave = makeSpeechWave(80, 0.4, 240);
    const valleyStart = Math.round(56.2 * STREAM_RATE);
    const valleyEnd = Math.round(56.5 * STREAM_RATE);
    for (let i = valleyStart; i < valleyEnd; i += 1) {
      noisyWave[i] = 0.012 * Math.sin((2 * Math.PI * 100 * i) / STREAM_RATE);
    }
    const noisyOut = await assertStreamMatchesBatch(noisyWave, 20, { chunkSeconds: 60 });
    expect(noisyOut).toHaveLength(2);
    expect(noisyOut[0].durationSec).toBeGreaterThanOrEqual(56.2);
    expect(noisyOut[0].durationSec).toBeLessThanOrEqual(56.5);
    expect(noisyOut[1].overlapLeadSec).toBe(0);
    expect(noisyOut[1].startSec).toBeCloseTo(noisyOut[0].durationSec, 9);
  });

  it("全程满幅正弦波无静音：自动回退 1.5s 重叠且整除片长不产出纯重叠幽灵尾片", async () => {
    const fullSine80 = makeSpeechWave(80, 1.0, 440);
    const out = await assertStreamMatchesBatch(fullSine80, 23, { chunkSeconds: 60 });
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ startSec: 0, durationSec: 60, overlapLeadSec: 0 });
    expect(out[1].startSec).toBeCloseTo(58.5, 6);
    expect(out[1].durationSec).toBeCloseTo(21.5, 6);
    expect(out[1].overlapLeadSec).toBeCloseTo(1.5, 6);

    const pcm0 = await readWavPcm16(out[0].wavBlob);
    const pcm1 = await readWavPcm16(out[1].wavBlob);
    const overlapSamples = Math.round(1.5 * STREAM_RATE);
    expectPcmMatches(pcm0.subarray(pcm0.length - overlapSamples), pcm1.subarray(0, overlapSamples));

    const exact60 = makeSpeechWave(60, 1.0, 440);
    const out60 = await assertStreamMatchesBatch(exact60, 30, { chunkSeconds: 60 });
    expect(out60).toHaveLength(1);
    expect(out60[0]).toMatchObject({ index: 0, startSec: 0, durationSec: 60, overlapLeadSec: 0 });
  });

  it("openai-transcriptions（15s+60s）与 deepseek-asr（25s）：流式与批量 WAV 字节逐字节一致", async () => {
    const openaiPlan = buildChunkPlan("openai-transcriptions");

    const valleyWave = makeSpeechWave(100, 0.35, 220);
    valleyWave.fill(0, Math.round(12.05 * STREAM_RATE), Math.round(12.35 * STREAM_RATE));
    valleyWave.fill(0, Math.round(68.15 * STREAM_RATE), Math.round(68.45 * STREAM_RATE));
    const valleyStream = await assertStreamMatchesBatch(valleyWave, 7, openaiPlan);
    expect(valleyStream).toHaveLength(3);
    expect(Math.abs(valleyStream[0].durationSec - 12.2)).toBeLessThanOrEqual(0.03);
    expect(valleyStream[1].overlapLeadSec).toBe(0);

    const continuousWave = makeSpeechWave(95, 1.0, 440);
    const continuousStream = await assertStreamMatchesBatch(continuousWave, 11, openaiPlan);
    expect(continuousStream).toHaveLength(3);
    expect(continuousStream[0]).toMatchObject({ index: 0, startSec: 0, durationSec: 15, overlapLeadSec: 0 });
    expect(continuousStream[1]).toMatchObject({ index: 1, startSec: 13.5, durationSec: 60, overlapLeadSec: 1.5 });
    expect(continuousStream[2]).toMatchObject({ index: 2, startSec: 72, durationSec: 23, overlapLeadSec: 1.5 });

    const exact15WithValley = makeSpeechWave(15, 0.35, 220);
    exact15WithValley.fill(0, Math.round(11.0 * STREAM_RATE), Math.round(11.4 * STREAM_RATE));
    const single15 = await assertStreamMatchesBatch(exact15WithValley, 5, openaiPlan);
    expect(single15).toHaveLength(1);
    expect(single15[0]).toMatchObject({ index: 0, startSec: 0, durationSec: 15, overlapLeadSec: 0 });

    const deepseekWave = makeSpeechWave(60, 0.4, 240);
    deepseekWave.fill(0, Math.round(21.05 * STREAM_RATE), Math.round(21.35 * STREAM_RATE));
    await assertStreamMatchesBatch(deepseekWave, 8, buildChunkPlan("deepseek-asr"));
  });
});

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

function tagSegments(segments: Float32Array[]): Array<Float32Array & { __index: number }> {
  return segments.map((seg, __index) => Object.assign(seg, { __index }));
}

describe("streamWavChunks 段级解码降级与背压拒绝", () => {
  it("默认段解码失败直接上抛；decodeRetries=1 重试成功不跳过；skipFailedSegments 跳过坏段继续", async () => {
    const segments1 = tagSegments(makeUniformSegments(600, 200));
    const failDecoder = makeFailingDecoder({ failAt: [1] });
    await expect(
      streamWavChunks(segments1, {
        chunkSeconds: 1200,
        decodeSegment: failDecoder.decodeSegment,
        onChunk: async () => {}
      })
    ).rejects.toThrow(/段 1 损坏/);

    const segments2 = tagSegments(makeUniformSegments(600, 200));
    const retryDecoder = makeFailingDecoder({ failAt: [1], failTimes: 1 });
    const retriedOut: WavChunk[] = [];
    const retryMeta = await streamWavChunks(segments2, {
      chunkSeconds: 1200,
      decodeSegment: retryDecoder.decodeSegment,
      onChunk: async (chunk) => {
        retriedOut.push(chunk);
      },
      decodeRetries: 1
    });
    expect(retryDecoder.calls.get(1)).toBe(2);
    expect(retryMeta.totalChunks).toBe(1);
    expect(retryMeta.skippedSegments).toBe(0);
    expect(retriedOut).toHaveLength(1);

    const segments3 = tagSegments(makeUniformSegments(600, 200));
    const skipDecoder = makeFailingDecoder({ failAt: [1] });
    const skipOut: WavChunk[] = [];
    const skipMeta = await streamWavChunks(segments3, {
      chunkSeconds: 1200,
      decodeSegment: skipDecoder.decodeSegment,
      onChunk: async (chunk) => {
        skipOut.push(chunk);
      },
      decodeRetries: 1,
      skipFailedSegments: true
    });
    expect(skipDecoder.calls.get(1)).toBe(2);
    expect(skipMeta.skippedSegments).toBe(1);
    expect(skipMeta.totalChunks).toBe(1);
    expect(skipOut[0].durationSec).toBeCloseTo(400, 6);
  });

  it("全部段失败零片产出不抛错；isAbortError 命中直接中止不重试不跳过", async () => {
    const segmentsAllFail = tagSegments(makeUniformSegments(600, 200));
    const allFailDecoder = makeFailingDecoder({ failAt: [0, 1, 2] });
    const allFailMeta = await streamWavChunks(segmentsAllFail, {
      chunkSeconds: 1200,
      decodeSegment: allFailDecoder.decodeSegment,
      onChunk: async () => {},
      decodeRetries: 1,
      skipFailedSegments: true
    });
    expect(allFailMeta.totalChunks).toBe(0);
    expect(allFailMeta.skippedSegments).toBe(3);

    const segmentsAbort = tagSegments(makeUniformSegments(600, 200));
    const abortSentinel = Object.freeze({ asrAborted: true });
    const abortDecoder = makeFailingDecoder({ failAt: [], abortAt: 1, abortSentinel });
    await expect(
      streamWavChunks(segmentsAbort, {
        chunkSeconds: 1200,
        decodeSegment: abortDecoder.decodeSegment,
        onChunk: async () => {},
        decodeRetries: 1,
        skipFailedSegments: true,
        isAbortError: (error) => error === abortSentinel
      })
    ).rejects.toBe(abortSentinel);
    expect(abortDecoder.calls.get(1)).toBe(1);
  });

  it("onChunk 返回 false（常规片与尾片）抛 ASR_PENDING_CHUNKS_LIMIT_MESSAGE，返回 true 正常产出", async () => {
    const segments = tagSegments(makeUniformSegments(600, 200));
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

    await expect(
      streamWavChunks(tagSegments(makeUniformSegments(200, 200)), {
        chunkSeconds: 300,
        decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
        onChunk: async () => false
      })
    ).rejects.toThrow(ASR_PENDING_CHUNKS_LIMIT_MESSAGE);

    const okOut: WavChunk[] = [];
    const okMeta = await streamWavChunks(makeUniformSegments(300, 100), {
      chunkSeconds: 300,
      decodeSegment: (seg) => Promise.resolve(seg as Float32Array),
      onChunk: async (chunk) => {
        okOut.push(chunk);
        return true;
      }
    });
    expect(okMeta.totalChunks).toBe(1);
    expect(okOut).toHaveLength(1);
  });
});
