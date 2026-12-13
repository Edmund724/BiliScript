// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  DEFAULT_VAD_MAX_MERGE_GAP_SEC,
  VAD_FRAME_SEC,
  VAD_HARD_MAX_SEC,
  VAD_SAMPLE_RATE,
  VAD_TARGET_MAX_SEC,
  VAD_TARGET_MIN_SEC,
  VAD_VALLEY_SEARCH_START_SEC,
  segmentSpeechProbabilities
} from "@biliscript/core/asr/vad-segmenter";
import { scorePcmWithEnergyVad } from "@biliscript/core/asr/energy-vad";

function framesForSec(sec: number): number {
  return Math.round(sec / VAD_FRAME_SEC);
}

describe("前端 VAD 句级语音段合并、12 秒谷底切分与静音过滤（asr/vad-segmenter）", () => {
  it("将短语段按短换气合并至 3–8 秒句级/短句群目标窗，自然句间停顿（0.8–1.5s）直接落切不强行合并", () => {
    expect(VAD_TARGET_MIN_SEC).toBe(3);
    expect(VAD_TARGET_MAX_SEC).toBe(8);
    expect(VAD_HARD_MAX_SEC).toBe(12);
    expect(VAD_VALLEY_SEARCH_START_SEC).toBe(8);
    expect(DEFAULT_VAD_MAX_MERGE_GAP_SEC).toBe(0.5);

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
    expect(segments.length).toBeGreaterThanOrEqual(4);
    for (const seg of segments) {
      expect(seg.durationSec).toBeLessThanOrEqual(VAD_TARGET_MAX_SEC + 0.5);
    }
    expect(segments[0]?.durationSec).toBeGreaterThanOrEqual(VAD_TARGET_MIN_SEC);
    expect(segments[0]?.durationSec).toBeLessThanOrEqual(VAD_TARGET_MAX_SEC);

    const hasSilenceBridge = segments.some((seg) => seg.startSec < 18 && seg.endSec > 22);
    expect(hasSilenceBridge).toBe(false);

    const naturalSentenceProbs: number[] = [];
    const pushNatural = (sec: number, prob: number) => {
      for (let i = 0; i < framesForSec(sec); i += 1) naturalSentenceProbs.push(prob);
    };
    pushNatural(2.5, 0.92);
    pushNatural(1.0, 0.03);
    pushNatural(2.6, 0.92);
    pushNatural(1.2, 0.03);
    pushNatural(2.4, 0.92);

    const sentenceSegments = segmentSpeechProbabilities(naturalSentenceProbs);
    expect(sentenceSegments).toHaveLength(3);
    for (const seg of sentenceSegments) {
      expect(seg.durationSec).toBeLessThan(4.5);
    }
  });

  it("超 12 秒连续语音在 [8s, 12s] 区间按最低语音概率谷底切分且单段不超过 12 秒", () => {
    const totalFrames = framesForSec(30);
    const probs = new Float32Array(totalFrames).fill(0.92);

    const valley1 = framesForSec(9.6);
    const valley2 = framesForSec(19.2);
    for (let d = -2; d <= 2; d += 1) {
      probs[valley1 + d] = 0.56;
      probs[valley2 + d] = 0.54;
    }

    const segments = segmentSpeechProbabilities(probs);
    expect(segments.length).toBe(3);
    for (const seg of segments) {
      expect(seg.durationSec).toBeLessThanOrEqual(VAD_HARD_MAX_SEC + 1e-6);
    }
    expect(segments[0]?.endSec).toBeCloseTo(9.6, 0);
    expect(segments[0]?.durationSec).toBeGreaterThanOrEqual(VAD_VALLEY_SEARCH_START_SEC);
    expect(segments[0]?.durationSec).toBeLessThanOrEqual(VAD_HARD_MAX_SEC);
    expect(segments[1]?.endSec).toBeCloseTo(19.2, 0);
    expect(segments[1]?.durationSec).toBeGreaterThanOrEqual(VAD_VALLEY_SEARCH_START_SEC);
    expect(segments[1]?.durationSec).toBeLessThanOrEqual(VAD_HARD_MAX_SEC);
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

describe("Firefox 纯 JS 能量阈值 VAD 降级（asr/energy-vad）", () => {
  it("纯静音音频在能量阈值 VAD 下返回空切片且无 DC 偏置误触发", () => {
    const dcOffset = new Float32Array(VAD_SAMPLE_RATE * 5).fill(0.45);
    const probs = scorePcmWithEnergyVad(dcOffset);
    for (let i = 0; i < probs.length; i += 1) {
      expect(probs[i]).toBeLessThan(0.15);
    }
  });
});
