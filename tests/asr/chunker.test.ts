import { describe, expect, it } from "vitest";
import {
  encodeWav,
  decideChunks,
  decideAudioChunkCut,
  buildChunkPlan,
  buildWavChunks,
  estimateChunkIndexAtTime,
  assertDecodedAudioNotSilent,
  validateDecodedAudio,
  makeDecodedBuffer,
  type DecodedAudioBuffer
} from "../../extension/asr/chunker.js";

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
