import { describe, expect, it } from "vitest";
import { reviewPictureSubtitles, reviewWindows } from "@biliscript/core/subtitle/speech-review";
import { isSpeechStart } from "../../apps/extension/src/ocr/protocol.js";

const left = { from: 0, to: 2, content: "大家准备" };
const right = { from: 2.375, to: 4, content: "继续往下" };
const gap = { from: 2.06, to: 2.33, content: "想想" };
const picture = [left, right];
const uncertain = { ...left, content: "纵友慌了", ocrUncertain: true };
const words = { ...left, content: "队友慌了" };

describe("从画面字幕按需核对语音", () => {
  it("将短缺口和相邻存疑句合并为有界音频窗口", () => {
    expect(reviewWindows([left, right, { ...uncertain, from: 4, to: 5 }, { ...right, from: 5, to: 30 }], 30, "gaps"))
      .toEqual([{ from: 0.5, to: 8 }]);
  });

  it("两侧口播对齐时保留不足半秒的短句，不占用邻句时间", () => {
    const speech = [left, { from: 2.06, to: 2.12, content: "想" }, { from: 2.24, to: 2.3, content: "想" }, right];
    expect(reviewPictureSubtitles(picture, speech, 4, "gaps", "token")).toEqual([
      left, { ...gap, from: 2, to: 2.375, speechReview: { speech: gap.content } }, right
    ]);
  });

  it("边界残留的重复词不补入正文", () => {
    const repeated = { from: 2.06, to: 2.18, content: "准备" };
    expect(reviewPictureSubtitles(picture, [left, repeated, right], 4, "proofread", "token")).toEqual(picture);
  });

  it("外语口播没有匹配的中文锚点时不插入语音", () => {
    const speech = [{ ...left, content: "get ready" }, gap, { ...right, content: "go on" }];
    expect(reviewPictureSubtitles(picture, speech, 4, "proofread", "token")).toEqual(picture);
  });

  it("复用带完整时间的历史句子，跨界的整句不截断或重放", () => {
    expect(reviewPictureSubtitles(picture, [left, gap, right], 4, "gaps", "sentence")).toEqual([
      left, { ...gap, speechReview: { speech: gap.content } }, right
    ]);
    const mixed = { ...gap, to: 4, content: "想想，继续往下" };
    expect(reviewPictureSubtitles(picture, [left, mixed], 4, "gaps", "sentence")).toEqual(picture);
  });

  it("只有其他画面也出现候选词或画面存疑时才建议换字，正文保留原文", () => {
    const clean = { ...left, content: uncertain.content };
    const context = { ...right, content: "请看队友的表现" };
    expect(reviewPictureSubtitles([clean], [words], 2, "proofread", "token")).toEqual([clean]);
    expect(reviewPictureSubtitles([clean, context], [words, context], 4, "proofread", "token")).toEqual([
      { ...clean, speechReview: { picture: clean.content, speech: words.content } }, context
    ]);
    expect(reviewPictureSubtitles([uncertain], [words], 2, "gaps", "token")).toEqual([
      { ...uncertain, speechReview: { picture: uncertain.content, speech: words.content } }
    ]);
  });

  it("存疑也不建议更改否定词和数字", () => {
    const ocr = [{ ...uncertain, content: "大家不要动" }, { ...right, content: "准备十份", ocrUncertain: true }];
    const speech = [{ ...left, content: "大家都要动" }, { ...right, content: "准备七份" }];
    expect(reviewPictureSubtitles(ocr, speech, 4, "proofread", "token")).toEqual(ocr);
  });

  it("离屏页拒绝混入网址、派生内容或乱序时间的缓存请求", () => {
    const job = { kind: "speech", mode: "gaps", lines: picture, duration: 4, cached: [left, gap, right] };
    expect(isSpeechStart(job)).toBe(true);
    expect(isSpeechStart({ ...job, urls: ["https://invalid.test/"] })).toBe(false);
    expect(isSpeechStart({ ...job, lines: [{ ...left, speechReview: { speech: "语音" } }] })).toBe(false);
    expect(isSpeechStart({ ...job, cached: [right, left] })).toBe(false);
  });
});
