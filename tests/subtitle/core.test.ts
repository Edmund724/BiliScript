// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { state, clipState } from "../../extension/core/state.js";
import {
  findActiveSubtitleIndex,
  getReadingSubtitleItems,
  getReadingSubtitlePlaceholderText,
  ensureDerivedContent,
  rebuildDerivedContent,
  invalidateDerived,
  refreshHotComments,
  readVideoTitle
} from "../../extension/subtitle/core.js";
import { getAsrFailureNotice } from "../../extension/core/asr-failure-notice.js";
import type { SubtitleBodyItem } from "../../extension/core/state.js";

const HOT_COMMENTS = [{ uname: "甲", like: 3, message: "热评一" }];

vi.mock("../../extension/bilibili/gateway.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../extension/bilibili/gateway.js")>();
  return {
    ...actual,
    fetchHotCommentsWithLedger: vi.fn(async () => ({
      comments: HOT_COMMENTS,
      status: "present" as const
    }))
  };
});

type TestSubtitleItem = { from: number; to?: number; content: string };

function legacyLinearFindActiveSubtitleIndex(
  body: TestSubtitleItem[] | null | undefined,
  currentTime: number
): number {
  const items = Array.isArray(body) ? body : [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const from = Number(item?.from || 0) || 0;
    const rawTo = Number(item?.to || 0) || 0;
    const to = rawTo > from ? rawTo : from + 2;
    if (currentTime >= from && currentTime < to) {
      return index;
    }
  }
  return -1;
}

function expectSameAsLegacy(body: TestSubtitleItem[] | null | undefined, currentTime: number) {
  state.clip.setSubtitleBody(body as SubtitleBodyItem[]);
  expect(findActiveSubtitleIndex(currentTime)).toBe(
    legacyLinearFindActiveSubtitleIndex(body, currentTime)
  );
}

beforeEach(() => {
  resetModuleState();
});

describe("findActiveSubtitleIndex：与旧线性实现等价（边界用例）", () => {
  it("空数组返回 -1", () => {
    expectSameAsLegacy([], 0);
    expectSameAsLegacy([], 123.4);
    expectSameAsLegacy(undefined, 5);
  });

  it("单条字幕：命中与未命中", () => {
    const body = [{ from: 10, to: 20, content: "a" }];
    expectSameAsLegacy(body, 10);
    expectSameAsLegacy(body, 15);
    expectSameAsLegacy(body, 19.999);
    expectSameAsLegacy(body, 20);
    expectSameAsLegacy(body, 9.999);
    expectSameAsLegacy(body, 25);
  });

  it("命中首条 / 末条 / 中间条", () => {
    const body = [
      { from: 0, to: 10, content: "a" },
      { from: 10, to: 20, content: "b" },
      { from: 30, to: 40, content: "c" }
    ];
    expectSameAsLegacy(body, 0);
    expectSameAsLegacy(body, 5);
    expectSameAsLegacy(body, 35);
    expectSameAsLegacy(body, 39.5);
    expectSameAsLegacy(body, 15);
  });

  it("间隙（前后条目之间）返回 -1", () => {
    const body = [
      { from: 0, to: 10, content: "a" },
      { from: 30, to: 40, content: "c" }
    ];
    expectSameAsLegacy(body, 15);
    expectSameAsLegacy(body, 29.999);
  });

  it("to 缺省/非法时视为 from + 2", () => {
    expectSameAsLegacy([{ from: 5, content: "no-to" }], 5);
    expectSameAsLegacy([{ from: 5, content: "no-to" }], 6.999);
    expectSameAsLegacy([{ from: 5, content: "no-to" }], 7);
    expectSameAsLegacy([{ from: 5, to: 0, content: "bad-to" }], 6.5);
    expectSameAsLegacy(
      [
        { from: 0, to: 10, content: "a" },
        { from: 12, content: "b" },
        { from: 20, to: 30, content: "c" }
      ],
      13.5
    );
  });

  it("时间早于全部条目 / 晚于全部条目返回 -1", () => {
    const body = [{ from: 100, to: 110, content: "a" }];
    expectSameAsLegacy(body, 0);
    expectSameAsLegacy(body, 99.9);
    expectSameAsLegacy(body, 110);
    expectSameAsLegacy(body, 500);
  });
});

describe("findActiveSubtitleIndex：与旧线性实现等价（随机模糊）", () => {
  function randomSortedBody(rng: () => number): TestSubtitleItem[] {
    const length = 1 + Math.floor(rng() * 60);
    const body: TestSubtitleItem[] = [];
    let from = 0;
    for (let i = 0; i < length; i += 1) {
      from += rng() * 4;
      const duration = 0.5 + rng() * 3;
      const item: TestSubtitleItem = { from: Math.round(from * 100) / 100, content: `line-${i}` };
      if (i < length - 1 || rng() < 0.5) {
        item.to = Math.round((from + duration) * 100) / 100;
      }
      body.push(item);
      from += duration;
    }
    return body;
  }

  it("有序不重叠 body（含间隙/to 缺省）上新旧结果完全一致", () => {
    let seed = 20260829;
    const rng = () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    for (let round = 0; round < 200; round += 1) {
      const body = randomSortedBody(rng);
      const maxFrom = body[body.length - 1].from + 4;
      for (let probe = 0; probe < 8; probe += 1) {
        const t = Math.round(rng() * maxFrom * 100) / 100;
        state.clip.setSubtitleBody(body as SubtitleBodyItem[]);
        const actual = findActiveSubtitleIndex(t);
        const expected = legacyLinearFindActiveSubtitleIndex(body, t);
        if (actual !== expected) {
          expect.fail(
            `round=${round} t=${t} actual=${actual} expected=${expected} body=${JSON.stringify(body)}`
          );
        }
      }
      expect(findActiveSubtitleIndex(body[0].from)).toBe(
        legacyLinearFindActiveSubtitleIndex(body, body[0].from)
      );
      expect(findActiveSubtitleIndex(maxFrom)).toBe(
        legacyLinearFindActiveSubtitleIndex(body, maxFrom)
      );
    }
  });

  it("长体（1500+ 条，长视频规模）二分命中正确且仍与线性一致", () => {
    const body = [];
    for (let i = 0; i < 1600; i += 1) {
      body.push({ from: i * 2, to: i * 2 + 1.8, content: `line-${i}` });
    }
    state.clip.setSubtitleBody(body);
    for (const t of [0, 1.79, 2, 999, 1000.5, 3198, 3199.9, 3200, 5000]) {
      expect(findActiveSubtitleIndex(t)).toBe(legacyLinearFindActiveSubtitleIndex(body, t));
    }
    expect(findActiveSubtitleIndex(999)).toBe(499);
    expect(findActiveSubtitleIndex(3200)).toBe(-1);
  });
});

describe("findActiveSubtitleIndex：重叠区间的已记录偏差（防御性脏数据）", () => {
  it("重叠区间：返回包含 currentTime 的条目", () => {
    const body: TestSubtitleItem[] = [
      { from: 0, to: 10, content: "a" },
      { from: 10, content: "b" },
      { from: 11, to: 15, content: "c" }
    ];
    state.clip.setSubtitleBody(body as SubtitleBodyItem[]);
    const index = findActiveSubtitleIndex(11.5);
    expect(index).toBe(2);
    const item = body[index];
    const to = item.to! > item.from ? item.to! : item.from + 2;
    expect(11.5).toBeGreaterThanOrEqual(item.from);
    expect(11.5).toBeLessThan(to);
  });

  it("重叠区间但候选点未命中：有限回扫仍能找到包含 t 的条目", () => {
    const body = [
      { from: 0, to: 20, content: "a" },
      { from: 5, to: 8, content: "b" },
      { from: 6, to: 9, content: "c" }
    ];
    state.clip.setSubtitleBody(body);
    const index = findActiveSubtitleIndex(7.5);
    expect(index).toBe(2);
    expect(7.5).toBeLessThan(body[2].to);
  });
});

describe("getReadingSubtitleItems：按引用缓存", () => {
  it("同一 body 引用重复调用返回同一数组引用（不重建）", () => {
    const body = [
      { from: 0, to: 2, content: "甲" },
      { from: 2, to: 4, content: "乙" }
    ];
    state.clip.setSubtitleBody(body);
    const first = getReadingSubtitleItems();
    const second = getReadingSubtitleItems();
    expect(second).toBe(first);
    expect(getReadingSubtitleItems(body)).toBe(first);
  });

  it("body 整体替换后重建为新引用，内容口径不变", () => {
    state.clip.setSubtitleBody([{ from: 0, to: 2, content: "甲" }]);
    const first = getReadingSubtitleItems();
    state.clip.setSubtitleBody([
      { from: 0, to: 2, content: "甲" },
      { from: 2, to: 4, content: "  " },
      { from: 4, to: 6, content: "丙" }
    ]);
    const second = getReadingSubtitleItems();
    expect(second).not.toBe(first);
    expect(second.map((item) => item.content)).toEqual(["甲", "丙"]);
    expect(second.map((item) => item.index)).toEqual([0, 2]);
  });
});

describe("ensureDerivedContent：派生内容懒生成与缓存", () => {
  const BODY = [
    { from: 0, to: 2, content: "甲" },
    { from: 2, to: 4, content: "乙" }
  ];

  it("首次消费构建三份落 state；输入不变时重复调用零重建", () => {
    state.clip.setSubtitleBody(BODY);
    const setMarkdownSpy = vi.spyOn(clipState, "setMarkdown");
    const setSrtSpy = vi.spyOn(clipState, "setSrt");
    const setTxtSpy = vi.spyOn(clipState, "setTxt");

    ensureDerivedContent();
    expect(state.clip.markdown).not.toBe("");
    expect(state.clip.srt).not.toBe("");
    expect(state.clip.txt).not.toBe("");

    ensureDerivedContent();
    ensureDerivedContent();
    expect(setMarkdownSpy).toHaveBeenCalledTimes(1);
    expect(setSrtSpy).toHaveBeenCalledTimes(1);
    expect(setTxtSpy).toHaveBeenCalledTimes(1);
    setMarkdownSpy.mockRestore();
    setSrtSpy.mockRestore();
    setTxtSpy.mockRestore();
  });

  it("字幕更新（body 换引用）→ 缓存失效：重建且拿到新字幕的派生，不是旧缓存", () => {
    state.clip.setSubtitleBody(BODY);
    ensureDerivedContent();
    const firstSrt = state.clip.srt;
    expect(firstSrt).toContain("甲");

    state.clip.setSubtitleBody([{ from: 0, to: 2, content: "丙" }]);
    const setSrtSpy = vi.spyOn(clipState, "setSrt");
    ensureDerivedContent();

    expect(setSrtSpy).toHaveBeenCalledTimes(1);
    expect(state.clip.srt).toContain("丙");
    expect(state.clip.srt).not.toBe(firstSrt);
    setSrtSpy.mockRestore();
  });

  it("设置替换（引用变化）→ 缓存失效重建：TXT 随 includeTimestampInBody 变化", () => {
    state.clip.setSubtitleBody(BODY);
    ensureDerivedContent();
    const plainTxt = state.clip.txt;

    state.setSettings({ ...state.settings, includeTimestampInBody: !state.settings.includeTimestampInBody });
    const setTxtSpy = vi.spyOn(clipState, "setTxt");
    ensureDerivedContent();

    expect(setTxtSpy).toHaveBeenCalledTimes(1);
    expect(state.clip.txt).not.toBe(plainTxt);
    setTxtSpy.mockRestore();
  });

  it("懒生成产物与裸重建逐字节一致（复制/导出产物不因懒化而变）", () => {
    state.clip.setSubtitleBody(BODY);
    state.setSettings({ ...state.settings, includeDateInFilename: !state.settings.includeDateInFilename });
    ensureDerivedContent();
    const lazy = { md: state.clip.markdown, srt: state.clip.srt, txt: state.clip.txt };

    rebuildDerivedContent();
    expect(state.clip.markdown).toBe(lazy.md);
    expect(state.clip.srt).toBe(lazy.srt);
    expect(state.clip.txt).toBe(lazy.txt);
  });

  it("空字幕体：三份均为空串", () => {
    state.clip.setSubtitleBody([]);
    ensureDerivedContent();
    expect(state.clip.markdown).toBe("");
    expect(state.clip.srt).toBe("");
    expect(state.clip.txt).toBe("");
  });

  it("派生三件套经 invalidateDerived 清空且 body 存在时，缓存判为失效并重新生成", () => {
    state.clip.setSubtitleBody(BODY);
    ensureDerivedContent();
    expect(state.clip.markdown).not.toBe("");
    expect(state.clip.srt).not.toBe("");
    expect(state.clip.txt).not.toBe("");

    invalidateDerived();
    expect(state.clip.markdown).toBe("");
    expect(state.clip.srt).toBe("");
    expect(state.clip.txt).toBe("");

    const setMarkdownSpy = vi.spyOn(clipState, "setMarkdown");
    ensureDerivedContent();
    expect(setMarkdownSpy).toHaveBeenCalledTimes(1);
    expect(state.clip.markdown).not.toBe("");
    expect(state.clip.srt).not.toBe("");
    expect(state.clip.txt).not.toBe("");
    setMarkdownSpy.mockRestore();

    const retainedMd = state.clip.markdown;
    const retainedSrt = state.clip.srt;
    const retainedTxt = state.clip.txt;
    invalidateDerived();
    clipState.setMarkdown(retainedMd);
    clipState.setSrt(retainedSrt);
    clipState.setTxt(retainedTxt);
    const rebuildSpy = vi.spyOn(clipState, "setMarkdown");
    ensureDerivedContent();
    expect(rebuildSpy).toHaveBeenCalledTimes(1);
    rebuildSpy.mockRestore();
  });

  it("rebuildDerivedContent 空字幕体时经 invalidateDerived 清空三件套", () => {
    state.clip.setMarkdown("md");
    state.clip.setSrt("srt");
    state.clip.setTxt("txt");
    state.clip.setSubtitleBody([]);

    rebuildDerivedContent();
    expect(state.clip.markdown).toBe("");
    expect(state.clip.srt).toBe("");
    expect(state.clip.txt).toBe("");
  });

  it("rebuildDerivedContent 从 state.clip 读取简介、章节与时长，不丢失元数据", () => {
    state.clip.setDescription("视频简介内容");
    state.clip.setChapters([{ title: "序章", from: 0, to: 10 }]);
    state.clip.setVideoDuration(3600);
    state.clip.setSubtitleBody(BODY);
    state.setSettings({ ...state.settings, includeTimestampInBody: true });

    rebuildDerivedContent();
    expect(state.clip.markdown).toContain("## 简介\n\n视频简介内容");
    expect(state.clip.markdown).toContain("## 章节\n\n- `0:00:00` 序章");
    expect(state.clip.markdown).toContain("### 序章 `0:00:00`");
  });

  it("指纹仅响应实际消费字段：热评/标题/URL 变化零重建，简介或时长变化触发重建", () => {
    state.clip.setDescription("");
    state.clip.setVideoDuration(60);
    state.clip.setSubtitleBody(BODY);
    state.setSettings({ ...state.settings, includeTimestampInBody: true });
    ensureDerivedContent();

    const setMarkdownSpy = vi.spyOn(clipState, "setMarkdown");
    state.clip.setHotComments(HOT_COMMENTS);
    state.clip.setTitle("变更后的标题");
    history.replaceState({}, "", "https://www.bilibili.com/video/BV1test000000/?t=30");
    ensureDerivedContent();
    expect(setMarkdownSpy).not.toHaveBeenCalled();

    state.clip.setDescription("新增简介");
    ensureDerivedContent();
    expect(setMarkdownSpy).toHaveBeenCalledTimes(1);
    expect(state.clip.markdown).toContain("## 简介\n\n新增简介");

    state.clip.setVideoDuration(3600);
    ensureDerivedContent();
    expect(setMarkdownSpy).toHaveBeenCalledTimes(2);
    expect(state.clip.markdown).toContain("`0:00:00`");
    setMarkdownSpy.mockRestore();
  });
});

describe("refreshHotComments：不受笔记导出设置门控", () => {
  it("默认设置（键面已无 includeHotCommentsInNote）同样拉取并落 state", async () => {
    const gateway = vi.mocked(await import("../../extension/bilibili/gateway.js"));
    gateway.fetchHotCommentsWithLedger.mockClear();
    state.clip.setHotComments([]);

    await refreshHotComments();

    expect(gateway.fetchHotCommentsWithLedger).toHaveBeenCalledTimes(1);
    expect(state.clip.hotComments).toEqual(HOT_COMMENTS);
  });

  it("已有热评且非强制刷新：短路不重复拉取；refreshComments=true 强制刷新一次", async () => {
    const gateway = vi.mocked(await import("../../extension/bilibili/gateway.js"));
    state.clip.setHotComments(HOT_COMMENTS);
    gateway.fetchHotCommentsWithLedger.mockClear();

    await refreshHotComments();
    expect(gateway.fetchHotCommentsWithLedger).not.toHaveBeenCalled();

    await refreshHotComments({ refreshComments: true });
    expect(gateway.fetchHotCommentsWithLedger).toHaveBeenCalledTimes(1);
  });

  it("拉取失败（风控 / 网络）：落空数组 + 失败提示落 clip 字段（概览 tab 呈现）", async () => {
    const gateway = vi.mocked(await import("../../extension/bilibili/gateway.js"));
    state.clip.setHotComments([]);
    state.clip.setHotCommentsNotice("");
    gateway.fetchHotCommentsWithLedger.mockResolvedValueOnce({
      comments: [],
      status: "fetch_failed",
      note: "B 站风控校验失败（-352），拿不到热评目录"
    });

    await refreshHotComments({ refreshComments: true });

    expect(state.clip.hotComments).toEqual([]);
    expect(state.clip.hotCommentsNotice).toContain("热评没拿到");
    expect(state.clip.hotCommentsNotice).toContain("B 站风控校验失败（-352）");
  });

  it("评论被关闭（-404）：同样落 clip 字段，病因原样可读", async () => {
    const gateway = vi.mocked(await import("../../extension/bilibili/gateway.js"));
    state.clip.setHotComments([]);
    state.clip.setHotCommentsNotice("");
    gateway.fetchHotCommentsWithLedger.mockResolvedValueOnce({
      comments: [],
      status: "fetch_failed",
      note: "评论不存在或已关闭（-404）"
    });

    await refreshHotComments({ refreshComments: true });

    expect(state.clip.hotComments).toEqual([]);
    expect(state.clip.hotCommentsNotice).toContain("评论不存在或已关闭（-404）");
  });

  it("拉取成功：清空上一轮失败留下的 hotCommentsNotice", async () => {
    state.clip.setHotComments([]);
    state.clip.setHotCommentsNotice("热评没拿到（旧失败）：本次概览没有评论目录。");

    await refreshHotComments({ refreshComments: true });

    expect(state.clip.hotComments).toEqual(HOT_COMMENTS);
    expect(state.clip.hotCommentsNotice).toBe("");
  });
});

describe("getReadingSubtitlePlaceholderText：空态跟随 reason", () => {
  it("loading / error：维持原有文案", () => {
    state.clip.setSubtitleFetchState("loading");
    expect(getReadingSubtitlePlaceholderText()).toBe("正在加载字幕...");
    state.clip.setSubtitleFetchState("error");
    expect(getReadingSubtitlePlaceholderText()).toBe("字幕加载失败，请刷新重试。");
  });

  it("empty 且已归因：病因 + 补救（无基础句、无详情行）", () => {
    state.clip.setSubtitleFetchState("empty");
    state.clip.setNoSubtitleReason("asr-auth");
    state.clip.setNoSubtitleDetail("（错误详情：HTTP 401）");

    const notice = getAsrFailureNotice("asr-auth");
    expect(getReadingSubtitlePlaceholderText()).toBe(`${notice.cause} ${notice.remedyText}`);
    expect(getReadingSubtitlePlaceholderText()).not.toContain("当前视频无字幕。");
    expect(getReadingSubtitlePlaceholderText()).not.toContain("错误详情");
  });

  it("empty 且原因为 null：维持通用句「当前视频无字幕。」", () => {
    state.clip.setSubtitleFetchState("empty");
    state.clip.setNoSubtitleReason(null);
    expect(getReadingSubtitlePlaceholderText()).toBe("当前视频无字幕。");
  });

  it("非 empty 态（idle/ready）：维持通用句", () => {
    state.clip.setNoSubtitleReason("asr-ratelimit");
    state.clip.setSubtitleFetchState("idle");
    expect(getReadingSubtitlePlaceholderText()).toBe("当前视频无字幕。");
    state.clip.setSubtitleFetchState("ready");
    expect(getReadingSubtitlePlaceholderText()).toBe("当前视频无字幕。");
  });

  it("asr-empty（平台成功但无人声）：补救句为空 → 只余病因，不留尾空格", () => {
    state.clip.setSubtitleFetchState("empty");
    state.clip.setNoSubtitleReason("asr-empty");
    expect(getReadingSubtitlePlaceholderText()).toBe("未识别到语音内容，这个视频可能没有人声。");
    expect(getReadingSubtitlePlaceholderText()).not.toMatch(/\s$/);
  });
});

describe("readVideoTitle：活动专题页单稿件标题读取", () => {
  it("存在 .video-toobar_title 时优先返回单稿件标题，不误取活动总 document.title", () => {
    const prevTitle = document.title;
    document.title = "27届 | 考研冲刺上大分";
    document.body.innerHTML = `<div id="videoToolbar"><div class="video-toobar_title">  27考研数学最后一轮大冲刺1/4  </div></div>`;
    try {
      expect(readVideoTitle()).toBe("27考研数学最后一轮大冲刺1/4");
    } finally {
      document.body.innerHTML = "";
      document.title = prevTitle;
    }
  });
});
