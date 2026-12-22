import { describe, expect, it } from "vitest";
import { assemble, joinWindow } from "@biliscript/core/subtitle/ocr-lines";
import { canInherit, locate, manualRegion, type Region } from "@biliscript/core/subtitle/ocr-region";
import { learnLatinRows, planRows } from "../../apps/extension/src/ocr/engine-region.js";

const region = manualRegion({ x: 0.25, y: 0.75, width: 0.5, height: 0.0625 });
const line = (text: string, y = 264, score = 0.98) =>
  [{ text, score, box: { x: 220, y, width: 200, height: 22 } }];

describe("双语字幕分行", () => {
  const area: Region = { ...region, kind: "automatic" };
  const small = (text: string, y: number) => ({ text, score: 0.98, box: { x: 240, y, width: 160, height: 16 } });
  const paired = (y: number) => [
    [...line("打开CPU"), small("Open CPU", y)],
    [...line("关闭GPU"), small("Close GPU", y + 1)],
    [...line("重新启动"), small("Restart", y)]
  ];

  it.each([245, 289])("英文行位于 y=%i 时，先读混排主行，中文缺失、低分或换位时补读小字行", y => {
    const latinRows = learnLatinRows(area, paired(y));
    const english = small("Loading", y).box;
    const chinese = line("正在加载AI");
    const boxes = [english, chinese[0].box].sort((a, b) => a.y - b.y);
    const plan = planRows({ ...area, latinRows }, boxes);
    expect(plan.primary).toEqual([chinese[0].box]);
    expect(plan.remaining(chinese)).toEqual([]);
    expect(plan.remaining([])).toEqual([english]);
    expect(plan.remaining(line("正在加载AI", 264, 0.7))).toEqual([english]);
    expect(plan.remaining(line("正在加载AI", 250))).toEqual([english]);
  });

  it("手动框选、同一位置出现过汉字、重复水印或单帧分框都不跳行", () => {
    const samples = paired(289);
    expect(learnLatinRows(region, samples)).toEqual([]);
    expect(learnLatinRows(area, [...samples, [small("AI 模型", 289)]])).toEqual([]);
    expect(learnLatinRows(area, [samples[0], samples[0], samples[0]])).toEqual([]);
    expect(learnLatinRows(area, [samples.flat()])).toEqual([]);
  });

  it("保留与英文同行高不同的第二行中文和移位后的候选框", () => {
    const latinRows = learnLatinRows(area, paired(289));
    const boxes = [line("第二行中文", 286)[0].box, small("下一句", 278).box];
    expect(planRows({ ...area, latinRows }, boxes).primary).toEqual(boxes);
  });
});

describe("画面字幕定位与合句", () => {
  it("区分空镜和固定水印", () => {
    const mark = line("爱剪辑");
    expect(locate([[], [], [], []])).toBe("miss");
    expect(locate([mark, mark, mark, mark])).toBe("uncertain");
  });

  it("排除重复水印，按前后两段对白的实际出现位置识别换位", () => {
    const mark = line("爱剪辑", 0);
    const first = [...mark, ...line("第一句话")];
    const second = [...mark, ...line("第二句话")];
    const third = [...mark, ...line("第三句话")];
    expect(locate([first, second, third, mark, mark, mark])).toMatchObject({ kind: "automatic", centerY: 275 });
    expect(locate([first, second, third, [], [], line("第四句话", 80), line("第五句话", 80), line("第六句话", 80)]))
      .toMatchObject({
        kind: "change", before: { centerY: 275 }, after: { centerY: 91 }, lastBefore: 2, firstAfter: 5
      });
  });

  it("上一窗口的选区须有持续变化的对白，遇到并存的两处候选保留框选", () => {
    const a = line("第一句话");
    const b = line("第二句话");
    const c = line("第三句话");
    const both = [
      [...a, ...line("另一句话", 80)], [...b, ...line("又一句话", 80)], [...c, ...line("还有一句", 80)]
    ];
    expect(canInherit([a, [], b, [], [], c], region)).toBe(true);
    expect(canInherit([a, [], b, [], [], line("第三句话", 264, 0.7)], region)).toBe(false);
    expect(canInherit([a, a, a, a, a, a], region)).toBe(false);
    expect(canInherit([a, b, c, [], [], []], region)).toBe(false);
    expect(canInherit(both, region)).toBe(false);
    expect(locate(both)).toBe("uncertain");
  });

  it("先后出现的课件标题与不同字高的对白不自动拼接", () => {
    const title = (text: string) => [{ text, score: 0.98, box: { x: 120, y: 80, width: 400, height: 45 } }];
    expect(locate([title("第一部分"), title("第二部分"), title("第三部分"),
      line("第一句话"), line("第二句话"), line("第三句话")])).toBe("uncertain");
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

  it.each([
    ["第1步", "第2步"],
    ["今天涨了10%", "今天涨了20%"],
    ["今天涨了1.5%", "今天涨了15%"],
    ["现在是第二章", "现在是第三章"],
    ["打开CPU", "打开GPU"],
    ["现在可以打开", "现在不可以打开"],
    ["这项功能已经启用", "这项功能还未启用"]
  ])("保留连续确认的换句「%s」和「%s」", (first, next) => {
    const ticks = [line(first), null, line(first), null, line(next), null, line(next), null];
    expect(assemble(ticks, region, 0, 1)).toEqual([
      { from: 0, to: 0.4375, content: first },
      { from: 0.4375, to: 1, content: next }
    ]);
  });

  it("保留只出现一帧的清晰数字和否定变化", () => {
    const first = line("现在有10个");
    const next = line("现在有20个");
    const last = line("现在没有20个");
    expect(assemble([first, first, next, last, last], region, 0, 0.625)).toEqual([
      { from: 0, to: 0.1875, content: "现在有10个" },
      { from: 0.1875, to: 0.3125, content: "现在有20个" },
      { from: 0.3125, to: 0.625, content: "现在没有20个" }
    ]);
  });

  it("全半角和大小写不触发换句，单帧低置信误读不截断原句", () => {
    const first = line("打开ＣＰＵ１");
    const ticks = [first, line("打开 cpu 1"), line("打开GPU2", 264, 0.7), null, first];
    expect(assemble(ticks, region, 0, 0.625)).toEqual([{ from: 0, to: 0.625, content: "打开ＣＰＵ１" }]);
  });

  it("保留清晰的单字母选项切换", () => {
    const first = line("请选择A");
    expect(assemble([first, first, line("请选择B")], region, 0, 0.375)).toEqual([
      { from: 0, to: 0.1875, content: "请选择A" },
      { from: 0.1875, to: 0.375, content: "请选择B" }
    ]);
  });

  it("行首缺字和窄框截断不拆出新的数词或否定句", () => {
    const full = line("一定会是这样来走");
    const narrow = [{ text: "过去敢", score: 0.98, box: { x: 220, y: 264, width: 66, height: 22 } }];
    const next = line("过去敢想而不敢为的");
    expect(assemble([full, full, line("定会是这样来走"), narrow, narrow, next, next], region, 0, 0.875)).toEqual([
      { from: 0, to: 0.3125, content: "一定会是这样来走" },
      { from: 0.3125, to: 0.875, content: "过去敢想而不敢为的" }
    ]);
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
