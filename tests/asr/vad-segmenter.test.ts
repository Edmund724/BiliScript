// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  VAD_FRAME_SAMPLES,
  VAD_FRAME_SEC,
  VAD_HARD_MAX_SEC,
  VAD_SAMPLE_RATE,
  segmentSpeechProbabilities
} from "../../extension/asr/vad-segmenter.js";
import {
  createEnergyVadScorer,
  scorePcmWithEnergyVad,
  type VadFrameScorer
} from "../../extension/asr/energy-vad.js";
import {
  slicePcmWithVad,
  streamVadWavChunks,
  type VadPcmChunk
} from "../../extension/asr/vad-pipeline.js";

function framesForSec(sec: number): number {
  return Math.round(sec / VAD_FRAME_SEC);
}

function makeSpeechTone(durationSec: number, amplitude = 0.2, freqHz = 280): Float32Array {
  const len = Math.round(durationSec * VAD_SAMPLE_RATE);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const t = i / VAD_SAMPLE_RATE;
    const envelope = 0.55 + 0.45 * Math.sin(2 * Math.PI * 3.5 * t);
    out[i] = amplitude * envelope * Math.sin(2 * Math.PI * freqHz * t);
  }
  return out;
}

function concatPcm(parts: readonly Float32Array[]): Float32Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Float32Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

describe("前端 VAD 语音段合并、25 秒谷底切分与静音过滤（asr/vad-segmenter）", () => {
  it("将相邻短语音段按停顿边界合并为 8–15 秒目标窗，不跨越长静音", () => {
    const probs: number[] = [];
    const pushVal = (sec: number, prob: number) => {
      const count = framesForSec(sec);
      for (let i = 0; i < count; i += 1) probs.push(prob);
    };

    for (let i = 0; i < 6; i += 1) {
      pushVal(2.4, 0.92);
      pushVal(0.45, 0.05);
    }
    pushVal(6.0, 0.02);
    for (let i = 0; i < 4; i += 1) {
      pushVal(2.8, 0.9);
      pushVal(0.4, 0.04);
    }

    const segments = segmentSpeechProbabilities(probs);
    expect(segments.length).toBeGreaterThanOrEqual(2);
    for (const seg of segments) {
      expect(seg.durationSec).toBeLessThanOrEqual(15.5);
    }
    expect(segments[0]?.durationSec).toBeGreaterThanOrEqual(8);
    expect(segments[0]?.durationSec).toBeLessThanOrEqual(15);

    const gapAcrossSilence = segments.find((seg) => seg.startSec > 20);
    expect(gapAcrossSilence).toBeDefined();
    expect(gapAcrossSilence?.durationSec).toBeGreaterThanOrEqual(8);
    expect(gapAcrossSilence?.durationSec).toBeLessThanOrEqual(15);
    const hasSilenceBridge = segments.some((seg) => seg.startSec < 18 && seg.endSec > 22);
    expect(hasSilenceBridge).toBe(false);
  });

  it("超 25 秒连续语音在 [15s, 25s] 区间按最低语音概率谷底切分且单段不超过 25 秒", () => {
    const totalFrames = framesForSec(55);
    const probs = new Float32Array(totalFrames).fill(0.92);

    const valley1 = framesForSec(19.2);
    const valley2 = framesForSec(38.4);
    for (let d = -2; d <= 2; d += 1) {
      probs[valley1 + d] = 0.56;
      probs[valley2 + d] = 0.54;
    }

    const segments = segmentSpeechProbabilities(probs);
    expect(segments.length).toBe(3);
    for (const seg of segments) {
      expect(seg.durationSec).toBeLessThanOrEqual(VAD_HARD_MAX_SEC + 1e-6);
    }
    expect(segments[0]?.endSec).toBeCloseTo(19.2, 0);
    expect(segments[0]?.durationSec).toBeGreaterThanOrEqual(15);
    expect(segments[0]?.durationSec).toBeLessThanOrEqual(25);
    expect(segments[1]?.endSec).toBeCloseTo(38.4, 0);
    expect(segments[1]?.durationSec).toBeGreaterThanOrEqual(15);
    expect(segments[1]?.durationSec).toBeLessThanOrEqual(25);
  });

  it("自动跳过纯静音、片头片尾无语音区间及低于最小语音时长的偶发脉冲", () => {
    const pureSilence = new Float32Array(framesForSec(30)).fill(0.02);
    expect(segmentSpeechProbabilities(pureSilence)).toEqual([]);

    const probs: number[] = [];
    const pushVal = (sec: number, prob: number) => {
      for (let i = 0; i < framesForSec(sec); i += 1) probs.push(prob);
    };
    pushVal(12, 0.03);
    pushVal(0.1, 0.95);
    pushVal(5, 0.02);
    pushVal(10, 0.88);
    pushVal(15, 0.01);

    const segments = segmentSpeechProbabilities(probs);
    expect(segments).toHaveLength(1);
    expect(segments[0]?.startSec).toBeGreaterThan(16);
    expect(segments[0]?.endSec).toBeLessThan(28);
  });
});

describe("Firefox 纯 JS 能量阈值 VAD 降级与统一双端流式管线（asr/energy-vad & vad-pipeline）", () => {
  it("纯 JS 能量阈值 VAD 过滤纯静音与稳态低噪背景音并检出语音段", async () => {
    const silence = new Float32Array(VAD_SAMPLE_RATE * 10);
    const steadyLowNoise = new Float32Array(VAD_SAMPLE_RATE * 8);
    for (let i = 0; i < steadyLowNoise.length; i += 1) {
      steadyLowNoise[i] = 0.004 * Math.sin((2 * Math.PI * 180 * i) / VAD_SAMPLE_RATE);
    }
    const speech1 = makeSpeechTone(9.5, 0.18, 320);
    const tailSilence = new Float32Array(VAD_SAMPLE_RATE * 10);

    const pcm = concatPcm([silence, steadyLowNoise, speech1, tailSilence]);
    const result = await slicePcmWithVad(pcm, { skipWavEncode: true });

    expect(result.vadBackend).toBe("energy");
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]?.startSec).toBeGreaterThan(17.5);
    expect(result.chunks[0]?.endSec).toBeLessThan(28.5);
    expect(result.chunks[0]?.durationSec).toBeGreaterThan(8.5);
    expect(result.chunks[0]?.durationSec).toBeLessThanOrEqual(11);
  });

  it("纯静音音频在能量阈值 VAD 下返回空切片且无 DC 偏置误触发", () => {
    const dcOffset = new Float32Array(VAD_SAMPLE_RATE * 5).fill(0.45);
    const probs = scorePcmWithEnergyVad(dcOffset);
    for (let i = 0; i < probs.length; i += 1) {
      expect(probs[i]).toBeLessThan(0.15);
    }
  });

  it("流式 streamVadWavChunks 与批处理 slicePcmWithVad 输出一致且支持非 512 对齐的起始偏移", async () => {
    const speech = makeSpeechTone(10, 0.22, 300);
    const silence = new Float32Array(VAD_SAMPLE_RATE * 4);
    const speech2 = makeSpeechTone(9, 0.22, 360);
    const fullPcm = concatPcm([speech, silence, speech2]);

    const offsetSamples = 15 * VAD_SAMPLE_RATE + 123;
    const makeFixedScorer = (): VadFrameScorer => createEnergyVadScorer();

    const batch = await slicePcmWithVad(fullPcm, {
      scorer: makeFixedScorer(),
      initialOffsetSamples: offsetSamples,
      initialChunkIndex: 1
    });

    const parts: Float32Array[] = [];
    const partSize = 11000;
    for (let i = 0; i < fullPcm.length; i += partSize) {
      parts.push(fullPcm.subarray(i, Math.min(i + partSize, fullPcm.length)));
    }

    const streamed: VadPcmChunk[] = [];
    const streamRes = await streamVadWavChunks(parts, {
      createScorer: makeFixedScorer,
      initialOffsetSamples: offsetSamples,
      initialChunkIndex: 1,
      decodeSegment: async (seg) => seg as Float32Array,
      onChunk: (chunk) => {
        streamed.push(chunk);
        return true;
      }
    });

    expect(streamRes.vadBackend).toBe("energy");
    expect(streamRes.totalChunks).toBe(batch.chunks.length);
    expect(streamed.length).toBe(2);
    expect(streamed[0]?.index).toBe(1);
    expect(streamed[1]?.index).toBe(2);
    expect(streamed[0]?.startSec).toBeCloseTo(batch.chunks[0]?.startSec ?? -1, 4);
    expect(streamed[0]?.endSec).toBeCloseTo(batch.chunks[0]?.endSec ?? -1, 4);
    expect(streamed[1]?.startSec).toBeCloseTo(batch.chunks[1]?.startSec ?? -1, 4);
    expect(streamed[1]?.endSec).toBeCloseTo(batch.chunks[1]?.endSec ?? -1, 4);
    expect(streamed[0]?.wavBlob.size).toBeGreaterThan(44);
    expect(VAD_FRAME_SAMPLES).toBe(512);
  });
});
