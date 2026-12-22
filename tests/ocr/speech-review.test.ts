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

  it("不足一秒且前后口播都只近似对齐时，跳过短词和整段重复的候选", () => {
    const before = { ...left, content: "大家预备" };
    const after = { ...right, content: "继续向下" };
    const repeat = { ...gap, content: "小李来，小李来" };
    expect(reviewPictureSubtitles(picture, [before, gap, after], 4, "gaps", "token")).toEqual(picture);
    expect(reviewPictureSubtitles(picture, [before, repeat, after], 4, "gaps", "token")).toEqual(picture);
    expect(reviewPictureSubtitles(picture, [before, repeat, right], 4, "gaps", "token")).toEqual([
      left, { ...repeat, from: 2, to: 2.375, speechReview: { speech: repeat.content } }, right
    ]);
  });

  it("两侧近似匹配时，较长的空白仍可补回短回应", () => {
    const next = { ...right, from: 3.125 };
    const reply = { from: 2.1, to: 2.7, content: "有问题" };
    const speech = [{ ...left, content: "大家预备" }, reply, { ...next, content: "继续向下" }];
    expect(reviewPictureSubtitles([left, next], speech, 4, "gaps", "token")).toEqual([
      left, { ...reply, speechReview: { speech: reply.content } }, next
    ]);
  });

  it("保留短句里的连续数字和数字前的停顿，舍去紧贴下一句的标点后残字", () => {
    const next = { ...right, from: 3.5 };
    const speech = [left, { from: 2, to: 2.4, content: "还有" }, { from: 2.9, to: 3.2, content: "300" },
      { from: 3.2, to: 3.3, content: "，" }, { from: 3.35, to: 3.45, content: "那" }, next];
    expect(reviewPictureSubtitles([left, next], speech, 4, "gaps", "token")).toEqual([
      left, { from: 2, to: 3.2, content: "还有300", speechReview: { speech: "还有300" } }, next
    ]);
  });

  it("短停顿两侧的对白分开显示，时间不重叠", () => {
    const next = { ...right, from: 3.5 };
    const answer = { from: 2.8, to: 3.4, content: "行啊" };
    expect(reviewPictureSubtitles([left, next], [left, gap, answer, next], 4, "gaps", "token")).toEqual([
      left, { ...gap, to: 2.56, speechReview: { speech: gap.content } },
      { ...answer, speechReview: { speech: answer.content } }, next
    ]);
  });

  it("长句开头的单字后有停顿时保留原意", () => {
    const next = { ...right, from: 4.75, to: 6 };
    const speech = [left, { from: 2, to: 2.14, content: "要" }, { from: 2.7, to: 4.5, content: "记住这个条件" }, next];
    expect(reviewPictureSubtitles([left, next], speech, 6, "gaps", "token")).toEqual([
      left, { from: 2, to: 4.5, content: "要记住这个条件", speechReview: { speech: "要记住这个条件" } }, next
    ]);
  });

  it("去掉句首停顿词时不裁掉紧贴下一句的否定词", () => {
    const next = { ...right, from: 3.25 };
    const speech = [left, { from: 2, to: 2.1, content: "嗯" }, { from: 2.1, to: 2.2, content: "，" },
      { from: 2.2, to: 2.4, content: "看" }, { from: 2.4, to: 2.6, content: "到" },
      { from: 2.6, to: 2.8, content: "了" }, { from: 2.8, to: 3, content: "，" },
      { from: 3, to: 3.2, content: "不" }, next];
    expect(reviewPictureSubtitles([left, next], speech, 4, "gaps", "token")).toEqual([
      left, { from: 2.2, to: 3.2, content: "看到了，不", speechReview: { speech: "看到了，不" } }, next
    ]);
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

  it("离屏页拒绝缺少网址、派生内容或乱序时间的语音请求", () => {
    const job = {
      kind: "speech", mode: "gaps", lines: picture, duration: 4,
      urls: ["https://upos-sz-mirrorcos.bilivideo.com/a.m4s"]
    };
    expect(isSpeechStart(job)).toBe(true);
    expect(isSpeechStart({ kind: "speech", mode: "gaps", lines: picture, duration: 4, cached: [left, gap, right] })).toBe(false);
    expect(isSpeechStart({ ...job, urls: ["https://invalid.test/"] })).toBe(false);
    expect(isSpeechStart({ ...job, lines: [{ ...left, speechReview: { speech: "语音" } }] })).toBe(false);
    expect(isSpeechStart({ ...job, lines: [right, left] })).toBe(false);
  });
});
