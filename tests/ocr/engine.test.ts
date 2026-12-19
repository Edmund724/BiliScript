import { describe, expect, it } from "vitest";
import { assemble, joinWindow } from "../../apps/extension/src/ocr/engine-lines.js";
import { locate, manualRegion } from "../../apps/extension/src/ocr/engine-region.js";

const region = manualRegion({ x: 0.25, y: 0.75, width: 0.5, height: 0.0625 });
const line = (text: string, y = 264, score = 0.98) =>
  [{ text, score, box: { x: 220, y, width: 200, height: 22 } }];

describe("画面字幕定位与合句", () => {
  it("区分空镜和固定水印", () => {
    const mark = line("爱剪辑");
    expect(locate([[], [], [], []])).toBe("miss");
    expect(locate([mark, mark, mark, mark])).toBe("uncertain");
  });

  it("排除重复水印，字幕换位后要求确认", () => {
    const mark = line("爱剪辑", 0);
    const first = [...mark, ...line("第一句话")];
    const second = [...mark, ...line("第二句话")];
    const third = [...mark, ...line("第三句话")];
    expect(locate([first, second, third, mark, mark, mark])).toMatchObject({ kind: "automatic", centerY: 275 });
    expect(locate([first, second, third, line("第四句话", 80), line("第五句话", 80), line("第六句话", 80)]))
      .toBe("uncertain");
  });

  it("略过的帧只延长显示时间，不给错误候选增加票数", () => {
    expect(assemble([line("测试字幕", 264, 0.85), null, null, line("测试字母")], region, 0, 0.5))
      .toEqual([{ from: 0, to: 0.5, content: "测试字母" }]);
  });

  it("同帧的完整句和倒序分框只保留一次，并延续到下一帧的完整句", () => {
    const full = line("今天我们一起来揭秘天价卡牌");
    const split = [...line("起来揭秘天价卡牌", 284), ...line("今天我们一", 304)];
    expect(assemble([[...full, ...split], null, full], region, 31, 31.375))
      .toEqual([{ from: 31, to: 31.375, content: "今天我们一起来揭秘天价卡牌" }]);
  });

  it("同帧重复框保留高置信度原文，不把低分副本计入存疑判断", () => {
    const frame = [...line("这张卡值多少钱", 264, 0.7), ...line("这张卡值多少钱？", 284)];
    expect(assemble([frame], region, 0, 0.125))
      .toEqual([{ from: 0, to: 0.125, content: "这张卡值多少钱？" }]);
  });

  it("连续两次识别到整句时，合并中间恰好拼回整句的首尾分片", () => {
    const full = line("今天我们一起来揭秘天价卡牌");
    const tail = line("起来揭秘天价卡牌");
    const head = line("今天我们一");
    expect(assemble([full, tail, head, full], region, 31, 31.5))
      .toEqual([{ from: 31, to: 31.5, content: "今天我们一起来揭秘天价卡牌" }]);
    expect(assemble([full, [], tail, head, full], region, 31, 31.625)).toHaveLength(4);
  });

  it("保留句内重复和部分相同的两行字幕", () => {
    const frame = [...line("等一等等一等"), ...line("等一等再走", 284)];
    expect(assemble([frame], region, 0, 0.125))
      .toEqual([{ from: 0, to: 0.125, content: "等一等等一等\n等一等再走" }]);
    expect(assemble([line("谢谢谢谢"), line("谢谢")], region, 0, 0.25)).toHaveLength(2);
  });

  it("保留词序不同的独立对白", () => {
    const first = line("北京上海");
    expect(assemble([first, line("上海北京"), first], region, 0, 0.375)).toHaveLength(3);
  });

  it("单框带有整句和错序副本时，用紧接的完整句确认", () => {
    const duplicate = line("今天我们一起来揭秘天价卡牌起来揭秘天价卡牌今天我们一");
    const full = line("今天我们一起来揭秘天价卡牌");
    expect(assemble([duplicate, full], region, 31, 31.25))
      .toEqual([{ from: 31, to: 31.25, content: "今天我们一起来揭秘天价卡牌" }]);
  });

  it("保留低信短句，只合并窗口交界处连续的相同字幕", () => {
    const previous = assemble([line("想想", 264, 0.81), null], region, 29.75, 30)[0];
    const next = assemble([line("想想！"), line("结果")], region, 30, 30.25);
    expect(joinWindow(previous, next)).toEqual([
      { from: 29.75, to: 30.0625, content: "想想", ocrUncertain: true },
      { from: 30.0625, to: 30.25, content: "结果" }
    ]);
    expect(joinWindow(previous, assemble([[], line("想想")], region, 30, 30.25))).toHaveLength(2);
  });
});
