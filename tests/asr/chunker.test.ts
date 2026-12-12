import { describe, expect, it } from "vitest";
import { encodeWav, decideChunks, buildChunkPlan, estimateChunkIndexAtTime } from "../../apps/extension/src/asr/chunker.js";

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
});
