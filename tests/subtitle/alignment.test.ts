import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../../apps/extension/src/core/defaults.js";
import { clipState, state } from "../../apps/extension/src/core/state.js";
import { buildSecondaryAlignment, secondaryContentFor } from "../../apps/extension/src/subtitle/alignment.js";
import type { SubtitleBodyItem } from "../../apps/extension/src/core/state.js";

function seg(from: number, to: number, content: string): SubtitleBodyItem {
  return { from, to, content };
}

function pair(main: { from: number; to: number }, secondary: SubtitleBodyItem[]) {
  return buildSecondaryAlignment(secondary).query(main);
}

const ZH_PAIR = [seg(0, 5, "第一句"), seg(5, 9, "第二句")];
const EN_MERGED = [seg(0, 9, "First and second")];

afterEach(() => {
  clipState.clearSecondarySubtitle();
  state.setSettings({ ...DEFAULT_SETTINGS });
});

describe("buildSecondaryAlignment（纯函数）", () => {
  it("逐段一致时一一对应", () => {
    const secondary = [seg(0, 5, "A"), seg(5, 9, "B")];
    expect(pair(ZH_PAIR[0], secondary)).toBe("A");
    expect(pair(ZH_PAIR[1], secondary)).toBe("B");
  });

  it("2 主段 ↔ 1 副段：两行显示同一句（重复但诚实）", () => {
    expect(pair(ZH_PAIR[0], EN_MERGED)).toBe("First and second");
    expect(pair(ZH_PAIR[1], EN_MERGED)).toBe("First and second");
  });

  it("1 主段 ↔ 2 副段：一行两句、空格连接、按 from 升序", () => {
    const secondary = [seg(0, 5, "A"), seg(5, 9, "B")];
    expect(pair(seg(0, 9, "整段"), secondary)).toBe("A B");
  });

  it("完全无重叠 ⇒ 折叠（null）", () => {
    expect(pair(seg(10, 20, "主"), [seg(0, 5, "副")])).toBeNull();
    expect(pair(seg(10, 20, "主"), [])).toBeNull();
  });

  it("端点相接不算重叠（相邻两段不互相串台）", () => {
    const secondary = [seg(0, 5, "A"), seg(5, 9, "B")];
    expect(pair(seg(5, 9, "主"), secondary)).toBe("B");
    expect(pair(seg(0, 5, "主"), secondary)).toBe("A");
  });

  it("零测度交集不算重叠（相邻但不重叠）", () => {
    expect(pair(seg(9, 12, "主"), [seg(0, 9, "A")])).toBeNull();
    expect(pair(seg(0, 5, "主"), [seg(5, 9, "B")])).toBeNull();
  });

  it("主轨段比副轨段粗时按时间顺序拼全（含多段跨接）", () => {
    const secondary = [seg(0, 10, "A"), seg(10, 20, "B"), seg(20, 31, "C")];
    expect(pair(seg(0, 30, "整段"), secondary)).toBe("A B C");
  });

  it("空 / 纯空白副轨段不参与拼接；全空 ⇒ null", () => {
    const secondary = [seg(0, 5, "  A  "), seg(5, 9, "   ")];
    expect(pair(seg(0, 9, "主"), secondary)).toBe("A");
    expect(pair(seg(0, 9, "主"), [seg(0, 9, "   ")])).toBeNull();
  });

  it("同一输入两次调用结果相同（确定性）", () => {
    const secondary = [seg(0, 4, "A"), seg(4, 8, "B")];
    const first = pair(seg(0, 8, "主"), secondary);
    const second = pair(seg(0, 8, "主"), secondary);
    expect(first).toBe(second);
    expect(first).toBe("A B");
  });

  it("主轨段 to <= from（脏数据）不产生重叠", () => {
    expect(pair(seg(5, 5, "主"), [seg(0, 9, "A")])).toBeNull();
    expect(pair(seg(9, 5, "主"), [seg(0, 9, "A")])).toBeNull();
  });
});

describe("secondaryContentFor（读 state 的投影入口）", () => {
  const main = { from: 0, to: 9 };

  it("双语关 ⇒ null（算法完全不参与）", () => {
    clipState.applySecondarySubtitle({ id: "en", url: "u", body: EN_MERGED });
    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: false });
    expect(secondaryContentFor(main)).toBeNull();
  });

  it("双语开且副轨就绪 ⇒ 给出拼接结果", () => {
    clipState.applySecondarySubtitle({ id: "en", url: "u", body: EN_MERGED });
    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true });
    expect(secondaryContentFor(main)).toBe("First and second");
  });

  it("副轨 loading / error / 空槽 ⇒ null（占位文案由渲染层出，算法不出正文）", () => {
    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true });
    expect(secondaryContentFor(main)).toBeNull();

    clipState.markSecondarySubtitleLoading({ id: "en", url: "u" });
    expect(secondaryContentFor(main)).toBeNull();

    clipState.applySecondarySubtitle({ id: "en", url: "u", body: EN_MERGED });
    clipState.markSecondarySubtitleError();
    expect(secondaryContentFor(main)).toBeNull();
  });

  it("清场后回到 null（换视频不继承上一个视频的译文）", () => {
    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true });
    clipState.applySecondarySubtitle({ id: "en", url: "u", body: EN_MERGED });
    expect(secondaryContentFor(main)).toBe("First and second");
    clipState.clearSecondarySubtitle();
    expect(secondaryContentFor(main)).toBeNull();
  });

  it("同一 body 引用重复查询给出同一结果（索引缓存不改变语义）", () => {
    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true });
    const body = [seg(0, 5, "A"), seg(5, 9, "B")];
    clipState.applySecondarySubtitle({ id: "en", url: "u", body });
    expect(secondaryContentFor(ZH_PAIR[0])).toBe("A");
    expect(secondaryContentFor(ZH_PAIR[1])).toBe("B");
    expect(secondaryContentFor(ZH_PAIR[0])).toBe("A");
  });
});
