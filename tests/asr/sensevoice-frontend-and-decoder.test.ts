// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  SENSEVOICE_FEATURE_DIM,
  SENSEVOICE_NUM_MELS,
  SENSEVOICE_SAMPLE_RATE,
  applyCmvnInPlace,
  applyLfr,
  computeLogMelFbank,
  extractSenseVoiceFeatures,
  parseSenseVoiceAmMvn
} from "../../apps/extension/src/asr/sensevoice-frontend.js";
import {
  SENSEVOICE_PROMPT_FRAME_OFFSET,
  decodeSenseVoiceCtc,
  greedyDecodeCtcTokens,
  parseSenseVoiceTokens,
  senseVoiceFrameToSec
} from "../../apps/extension/src/asr/sensevoice-decoder.js";

function makeSineWave(durationSec: number, freqHz: number, amplitude = 0.4, dcBias = 0): Float32Array {
  const len = Math.round(durationSec * SENSEVOICE_SAMPLE_RATE);
  const pcm = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    pcm[i] = dcBias + amplitude * Math.sin((2 * Math.PI * freqHz * i) / SENSEVOICE_SAMPLE_RATE);
  }
  return pcm;
}

function makeAmMvnText(addShiftVal: number, rescaleVal: number, dim = SENSEVOICE_FEATURE_DIM): string {
  const shiftList = Array.from({ length: dim }, (_, i) => (addShiftVal + i * 0.001).toFixed(4)).join(" ");
  const rescaleList = Array.from({ length: dim }, () => rescaleVal.toFixed(4)).join(" ");
  return [
    "<Nnet>",
    `<Splice> ${dim} ${dim}`,
    "[ 0 ]",
    `<AddShift> ${dim} ${dim}`,
    `<LearnRateCoef> 0 [ ${shiftList} ]`,
    `<Rescale> ${dim} ${dim}`,
    `<LearnRateCoef> 0 [ ${rescaleList} ]`,
    "</Nnet>"
  ].join("\n");
}

function makeLogitsFromFrameIds(frameIds: readonly number[], vocabSize: number): Float32Array {
  const logits = new Float32Array(frameIds.length * vocabSize);
  logits.fill(-10);
  for (let t = 0; t < frameIds.length; t += 1) {
    const id = frameIds[t] ?? 0;
    logits[t * vocabSize + id] = 10;
  }
  return logits;
}

describe("SenseVoice 前端特征提取与 CMVN（asr/sensevoice-frontend）", () => {
  it("按 25ms/10ms 帧长帧移计算 80 维 log-mel fbank 与 LFR(7,6) 560 维特征", () => {
    const pcm1s = makeSineWave(1.0, 440);
    const fbank = computeLogMelFbank(pcm1s);
    expect(fbank.numMels).toBe(SENSEVOICE_NUM_MELS);
    expect(fbank.numFrames).toBe(98);
    expect(fbank.data.length).toBe(98 * 80);
    expect(fbank.data.every((v) => Number.isFinite(v))).toBe(true);

    const lowTone = computeLogMelFbank(makeSineWave(0.2, 300));
    const highTone = computeLogMelFbank(makeSineWave(0.2, 4000));
    let lowPeakBin = 0;
    let highPeakBin = 0;
    for (let m = 1; m < 80; m += 1) {
      if ((lowTone.data[m] ?? -Infinity) > (lowTone.data[lowPeakBin] ?? -Infinity)) lowPeakBin = m;
      if ((highTone.data[m] ?? -Infinity) > (highTone.data[highPeakBin] ?? -Infinity)) highPeakBin = m;
    }
    expect(highPeakBin).toBeGreaterThan(lowPeakBin + 20);

    const features = extractSenseVoiceFeatures(pcm1s);
    expect(features.featDim).toBe(SENSEVOICE_FEATURE_DIM);
    expect(features.numFrames).toBe(Math.ceil(98 / 6));
    expect(features.data.length).toBe(17 * 560);

    const shortFeatures = extractSenseVoiceFeatures(new Float32Array(200));
    expect(shortFeatures.numFrames).toBe(0);
    expect(shortFeatures.data.length).toBe(0);
  });

  it("去直流偏置使恒定 DC 偏移不影响 fbank 能量分布", () => {
    const clean = computeLogMelFbank(makeSineWave(0.2, 800, 0.3, 0));
    const biased = computeLogMelFbank(makeSineWave(0.2, 800, 0.3, 0.25));
    expect(clean.numFrames).toBe(biased.numFrames);
    for (let i = 0; i < clean.data.length; i += 1) {
      expect(Math.abs((clean.data[i] ?? 0) - (biased.data[i] ?? 0))).toBeLessThan(1e-3);
    }
  });

  it("applyLfr 左侧复制首帧 3 次、右侧不足时复制末帧", () => {
    const numMels = 2;
    const fbank = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const lfr = applyLfr(fbank, 4, numMels, 7, 6);
    expect(lfr.numFrames).toBe(1);
    expect(lfr.featDim).toBe(14);
    expect(Array.from(lfr.data)).toEqual([1, 2, 1, 2, 1, 2, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("解析 Kaldi am.mvn 的 AddShift 与 Rescale 并执行 (x + addShift) * rescale", () => {
    const cmvn = parseSenseVoiceAmMvn(makeAmMvnText(-2.0, 0.5));
    expect(cmvn.dim).toBe(560);
    expect(cmvn.addShift[0]).toBeCloseTo(-2.0, 4);
    expect(cmvn.rescale[0]).toBeCloseTo(0.5, 4);

    const feat = new Float32Array(560);
    feat.fill(6.0);
    applyCmvnInPlace(feat, 1, cmvn);
    expect(feat[0]).toBeCloseTo((6.0 - 2.0) * 0.5, 4);

    expect(() => parseSenseVoiceAmMvn("<Nnet></Nnet>")).toThrow(/AddShift/);
    expect(() => parseSenseVoiceAmMvn(makeAmMvnText(0, 1, 80))).toThrow(/维度异常/);
  });
});

describe("SenseVoice CTC 解码、时间戳对齐与多语切句（asr/sensevoice-decoder）", () => {
  it("按前 4 帧查询偏移与 60ms 步长换算时间戳，去 blank/去重并过滤控制标签", () => {
    expect(senseVoiceFrameToSec(4)).toBe(0);
    expect(senseVoiceFrameToSec(5)).toBeCloseTo(0.03, 5);
    expect(senseVoiceFrameToSec(14)).toBeCloseTo(0.57, 5);

    const tokens = parseSenseVoiceTokens(
      JSON.stringify(["<blank>", "<|zh|>", "<|NEUTRAL|>", "<|Speech|>", "<|withitn|>", "▁你", "好", "。"])
    );
    const frameIds = [1, 2, 3, 4, 1, 5, 5, 0, 6, 0, 7];
    const logits = makeLogitsFromFrameIds(frameIds, tokens.length);

    const decoded = greedyDecodeCtcTokens(logits, frameIds.length, tokens.length, tokens, frameIds.length);
    expect(decoded.map((t) => t.text)).toEqual(["你", "好", "。"]);
    expect(decoded[0]?.startFrame).toBe(5);
    expect(decoded[0]?.endFrame).toBe(6);
    expect(decoded[0]?.startSec).toBeCloseTo(0.03, 4);
    expect(decoded[2]?.startFrame).toBe(10);
  });

  it("按句末标点、静音停顿间隙与 chunkOffsetSec 切分句子并保留 ITN 标点", () => {
    const tokens = [
      "<blank>",
      "<|zh|>",
      "▁2025",
      "年",
      "▁第",
      "一",
      "句",
      "。",
      "▁第",
      "二",
      "句",
      "▁停顿",
      "后",
      "！"
    ];
    const frameIds = [
      1, 1, 1, 1,
      2, 3, 4, 5, 6, 7,
      0, 8, 9, 10,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
      11, 12, 13
    ];
    const logits = makeLogitsFromFrameIds(frameIds, tokens.length);
    const result = decodeSenseVoiceCtc({
      logits,
      logitsLength: frameIds.length,
      vocabSize: tokens.length,
      encoderOutLen: frameIds.length,
      tokens,
      chunkOffsetSec: 30
    });

    expect(result.segments).toHaveLength(3);
    expect(result.segments[0]?.content).toBe("2025年第一句。");
    expect(result.segments[0]?.from).toBe(30);
    expect(result.segments[1]?.content).toBe("第二句");
    expect(result.segments[2]?.content).toBe("停顿后！");
    expect((result.segments[2]?.from ?? 0) - (result.segments[1]?.to ?? 0)).toBeGreaterThanOrEqual(0.5);
  });

  it("覆盖中/粤/英/日/韩 SentencePiece 词边界还原与小数点不误切", () => {
    const enTokens = ["<blank>", "▁Pi", "▁is", "▁3", ".", "14", "▁today", "."];
    const enFrames = [0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7];
    const enRes = decodeSenseVoiceCtc({
      logits: makeLogitsFromFrameIds(enFrames, enTokens.length),
      logitsLength: enFrames.length,
      vocabSize: enTokens.length,
      tokens: enTokens
    });
    expect(enRes.segments).toHaveLength(1);
    expect(enRes.segments[0]?.content).toBe("Pi is 3.14 today.");

    const jaTokens = ["<blank>", "▁今日", "は", "▁いい", "天気", "です", "。"];
    const jaFrames = [0, 0, 0, 0, 1, 2, 3, 4, 5, 6];
    const jaRes = decodeSenseVoiceCtc({
      logits: makeLogitsFromFrameIds(jaFrames, jaTokens.length),
      logitsLength: jaFrames.length,
      vocabSize: jaTokens.length,
      tokens: jaTokens
    });
    expect(jaRes.text).toBe("今日はいい天気です。");

    const koTokens = ["<blank>", "▁안녕", "하세요", "▁반갑", "습니다", "."];
    const koFrames = [0, 0, 0, 0, 1, 2, 3, 4, 5];
    const koRes = decodeSenseVoiceCtc({
      logits: makeLogitsFromFrameIds(koFrames, koTokens.length),
      logitsLength: koFrames.length,
      vocabSize: koTokens.length,
      tokens: koTokens
    });
    expect(koRes.text).toBe("안녕하세요 반갑습니다.");

    const yueTokens = ["<blank>", "▁今日", "▁天气", "▁好", "正", "！"];
    const yueFrames = [0, 0, 0, 0, 1, 2, 3, 4, 5];
    const yueRes = decodeSenseVoiceCtc({
      logits: makeLogitsFromFrameIds(yueFrames, yueTokens.length),
      logitsLength: yueFrames.length,
      vocabSize: yueTokens.length,
      tokens: yueTokens
    });
    expect(yueRes.text).toBe("今日天气好正！");
    expect(SENSEVOICE_PROMPT_FRAME_OFFSET).toBe(4);
  });
});
