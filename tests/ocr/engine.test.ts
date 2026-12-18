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
