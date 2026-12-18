import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { state, clipState } from "@biliscript/reader/state/page-state";
import { normalizeSubtitleSegmentationStrategy } from "@biliscript/core/settings/validators";
import { acceptSubtitle, configureCommitUi } from "../../apps/extension/src/subtitle/commit.js";
import {
  DEFAULT_RULE_PAUSE_TIMEOUT_MS,
  EN_DANGLING_TAIL_WORDS,
  EN_PAUSE_WORDS,
  SEGMENTATION_ALGORITHM_VERSION,
  ZH_PAUSE_WORDS,
  toAtomicSubtitleEvents,
  fromAtomicSubtitleEvents,
  expandCoarseEvents,
  mergeSubtitlesByRule,
  breakSubtitlesByStats,
  hasNormalPunctuationDensity,
  segmentSubtitles,
  segmentSubtitlesIncremental,
  shouldSegmentTrack
} from "@biliscript/core/subtitle/segmentation";
import { normalizeDashScopeTranscriptPayload } from "@biliscript/core/asr/adapters/dashscope-paraformer";
import { synthesizeChunk } from "@biliscript/core/asr/pipeline";
import { buildSegmentationSignature } from "../../apps/extension/src/subtitle/cache.js";
import { isNoSpaceLanguage } from "@biliscript/core/subtitle/text-classification";
import { extractAsrLangFromTrackKey } from "@biliscript/core/subtitle/source-key";

vi.mock("../../apps/extension/src/subtitle/core.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/subtitle/core.js")>();
  return {
    ...actual,
    refreshHotComments: vi.fn(async () => {}),
    refreshDerivedContent: vi.fn(async () => {})
  };
});

vi.mock("../../apps/extension/src/reader/event-bus.js", () => ({
  notifyReaderPresenter: vi.fn(),
  subscribeSubtitleRefresh: vi.fn(() => () => {}),
  subscribeReaderPresenter: vi.fn(() => () => {})
}));

function expectSmoothNonOverlappingSec(items: ReadonlyArray<{ from: number; to: number }>) {
  expect(items.length).toBeGreaterThan(0);
  for (let i = 0; i < items.length; i += 1) {
    expect(items[i].to).toBeGreaterThanOrEqual(items[i].from);
    if (i > 0) {
      expect(items[i].from).toBeGreaterThanOrEqual(items[i - 1].to);
    }
  }
}

function expectSmoothNonOverlappingMs(events: ReadonlyArray<{ startMs: number; endMs: number }>) {
  expect(events.length).toBeGreaterThan(0);
  for (let i = 0; i < events.length; i += 1) {
    expect(events[i].endMs).toBeGreaterThanOrEqual(events[i].startMs);
    if (i > 0) {
      expect(events[i].startMs).toBeGreaterThanOrEqual(events[i - 1].endMs);
    }
  }
}

describe("toAtomicSubtitleEvents / fromAtomicSubtitleEvents：双向无损转换与时间钳制", () => {
  it("秒级浮点与毫秒级原子事件双向无损转换", () => {
    const raw = [
      { from: 0.125, to: 1.5, content: "Hello world" },
      { from: 1.5, to: 3.75, content: "[Music]" }
    ];
    const events = toAtomicSubtitleEvents(raw);
    expect(events).toEqual([
      { text: "Hello world", startMs: 125, endMs: 1500 },
      { text: "[Music]", startMs: 1500, endMs: 3750, isNonSpeech: true }
    ]);
    expect(fromAtomicSubtitleEvents(events)).toEqual(raw);
  });

  it("有效结束时间钳制：endMs > nextItem.startMs 且 nextItem.startMs > startMs 时钳制为 nextItem.startMs", () => {
    const events = toAtomicSubtitleEvents([
      { from: 1.0, to: 5.0, content: "First cue" },
      { from: 3.2, to: 6.0, content: "Second cue" },
      { from: 3.2, to: 7.0, content: "Same start cue" }
    ]);
    expect(events).toEqual([
      { text: "First cue", startMs: 1000, endMs: 3200 },
      { text: "Second cue", startMs: 3200, endMs: 6000 },
      { text: "Same start cue", startMs: 3200, endMs: 7000 }
    ]);
  });
});

describe("expandCoarseEvents：粗粒度块加权线性展平", () => {
  it("优先消费词级 words 时间戳并受父块有效结束时间钳制", () => {
    const events = expandCoarseEvents(
      [
        {
          from: 0,
          to: 10,
          content: "Hello world today",
          words: [
            { word: "Hello", start: 0.1, end: 0.6 },
            { word: "world", start: 0.7, end: 1.4 },
            { word: "today", start: 1.5, end: 5.0 }
          ]
        },
        { from: 2.5, to: 4.0, content: "Next" }
      ],
      "en"
    );
    expect(events).toEqual([
      { text: "Hello", startMs: 100, endMs: 600 },
      { text: "world", startMs: 700, endMs: 1400 },
      { text: "today", startMs: 1500, endMs: 2500 },
      { text: "Next", startMs: 2500, endMs: 4000 }
    ]);
  });

  it("粗粒度英文块（词数 > 3）按字符长度权重线性拆分为连续词级事件", () => {
    const events = expandCoarseEvents(
      [{ from: 1, to: 4, content: "we build fast apps" }],
      "en"
    );
    expect(events).toEqual([
      { text: "we", startMs: 1000, endMs: 1400 },
      { text: "build", startMs: 1400, endMs: 2400 },
      { text: "fast", startMs: 2400, endMs: 3200 },
      { text: "apps", startMs: 3200, endMs: 4000 }
    ]);
  });

  it("粗粒度中文块按内部逗号与连词边界切为小粒度事件，并平滑线性分配区间", () => {
    const events = expandCoarseEvents(
      [{ from: 0, to: 6, content: "今天天气不错，但是我还是想在家写代码" }],
      "ai-zh"
    );
    expect(events.length).toBeGreaterThanOrEqual(3);
    expect(events.some((ev) => ev.text.startsWith("但是"))).toBe(true);
    for (const ev of events) {
      expect(ev.text.length).toBeLessThanOrEqual(8);
    }
    expect(events[0].startMs).toBe(0);
    expect(events[events.length - 1].endMs).toBe(6000);
    expectSmoothNonOverlappingMs(events);
  });
});

describe("验收 1：B 站 ai-en 碎句经 mergeSubtitlesByRule 合并为自然句且首尾时间精确包络", () => {
  it("2~3 词无标点碎句按句末标点、停顿间隔与音效边界合并为自然句", () => {
    const aiEnFragments = [
      { from: 0.5, to: 1.1, content: "Hey everyone" },
      { from: 1.2, to: 1.8, content: "welcome back" },
      { from: 1.9, to: 2.6, content: "to the channel." },
      { from: 2.8, to: 4.0, content: "[Music]" },
      { from: 4.1, to: 4.8, content: "Today we will" },
      { from: 5.0, to: 5.9, content: "talk about caching" },
      { from: 7.5, to: 8.2, content: "Next topic" },
      { from: 8.3, to: 9.1, content: "is streaming" }
    ];

    const atomic = expandCoarseEvents(aiEnFragments, "ai-en");
    const merged = fromAtomicSubtitleEvents(mergeSubtitlesByRule(atomic, { lang: "ai-en" }));

    expect(merged).toEqual([
      { from: 0.5, to: 2.6, content: "Hey everyone welcome back to the channel." },
      { from: 2.8, to: 4.0, content: "[Music]" },
      { from: 4.1, to: 5.9, content: "Today we will talk about caching" },
      { from: 7.5, to: 9.1, content: "Next topic is streaming" }
    ]);
  });
});

describe("验收 2：150 词无标点英文 ASR 巨型段与 80 字无标点中文段二次重切", () => {
  it("150 词无标点英文 ASR 巨型段经 expandCoarseEvents + 停顿词二次重切后受控在上限内", () => {
    const baseClause =
      "today we examine how modern browsers schedule rendering tasks however many developers overlook layout thrashing because they read geometric properties right after mutating styles and therefore cause expensive frame drops so profiling remains essential";
    const words150 = Array.from({ length: 5 }, () => baseClause.split(/\s+/)).flat().slice(0, 150);
    expect(words150).toHaveLength(150);

    const atomic = expandCoarseEvents(
      [{ from: 0, to: 45, content: words150.join(" ") }],
      "en"
    );
    const merged = fromAtomicSubtitleEvents(mergeSubtitlesByRule(atomic, { lang: "en" }));

    expect(merged.length).toBeGreaterThanOrEqual(10);
    expect(merged[0].from).toBe(0);
    expect(merged[merged.length - 1].to).toBe(45);
    expectSmoothNonOverlappingSec(merged);

    for (const item of merged) {
      const wordCount = item.content.split(/\s+/).filter(Boolean).length;
      expect(wordCount).toBeLessThanOrEqual(15);
      expect(item.content.length).toBeLessThanOrEqual(100);
    }
  });

  it("80 字无标点中文段经 expandCoarseEvents + 停顿词二次重切后受控在上限内且无重叠", () => {
    const zh80 =
      "今天我们来梳理前端构建工具演进路线其实早期项目打包配置相当繁琐而且构建速度非常缓慢但是随着原生模块化和编译器普及因此开发体验提升明显所以团队迁移成本大幅降低另外热更新也更稳定";
    expect(zh80.length).toBeGreaterThanOrEqual(80);

    const atomic = expandCoarseEvents(
      [{ from: 2, to: 10, content: zh80 }],
      "zh"
    );
    const merged = fromAtomicSubtitleEvents(mergeSubtitlesByRule(atomic, { lang: "zh" }));

    expect(merged.length).toBeGreaterThanOrEqual(3);
    expect(merged[0].from).toBe(2);
    expect(merged[merged.length - 1].to).toBe(10);
    expectSmoothNonOverlappingSec(merged);

    for (const item of merged) {
      expect(item.content.length).toBeLessThanOrEqual(30);
    }
    expect(merged.map((item) => item.content).join("")).toBe(zh80);
  });
});

describe("模式 B：breakSubtitlesByStats（MAD + Z-Score 统计分布断句）", () => {
  it("结合停顿 Z-Score、标点与大写/转折加分断句，并遵守最短门限与 7000ms 硬上限", () => {
    const events = [
      { text: "We", startMs: 0, endMs: 180 },
      { text: "start", startMs: 220, endMs: 420 },
      { text: "right", startMs: 470, endMs: 650 },
      { text: "now", startMs: 700, endMs: 900 },
      { text: "after", startMs: 1700, endMs: 1880 },
      { text: "checking", startMs: 1930, endMs: 2150 },
      { text: "the", startMs: 2200, endMs: 2350 },
      { text: "logs,", startMs: 2400, endMs: 2650 },
      { text: "Finally", startMs: 2700, endMs: 4000 },
      { text: "things", startMs: 4050, endMs: 6500 },
      { text: "stabilized", startMs: 6550, endMs: 9000 },
      { text: "completely", startMs: 9050, endMs: 10500 }
    ];

    const broken = breakSubtitlesByStats(events, { lang: "en" });
    expect(broken).toEqual([
      { text: "We start right now", startMs: 0, endMs: 900 },
      { text: "after checking the logs,", startMs: 1700, endMs: 2650 },
      { text: "Finally things stabilized", startMs: 2700, endMs: 9000 },
      { text: "completely", startMs: 9050, endMs: 10500 }
    ]);
  });

  it("中文句子结合句末标点、停顿及中文转折词加分在满足最短门限后切分", () => {
    const events = [
      { text: "今天", startMs: 0, endMs: 250 },
      { text: "天气", startMs: 290, endMs: 520 },
      { text: "不错，", startMs: 560, endMs: 850 },
      { text: "但是", startMs: 900, endMs: 1150 },
      { text: "我们", startMs: 1190, endMs: 1450 },
      { text: "依然", startMs: 1490, endMs: 1750 },
      { text: "需要", startMs: 1790, endMs: 2050 },
      { text: "继续", startMs: 2090, endMs: 2350 },
      { text: "测试", startMs: 2390, endMs: 2650 }
    ];

    const broken = breakSubtitlesByStats(events, { lang: "zh" });
    expect(broken).toEqual([
      { text: "今天天气不错，", startMs: 0, endMs: 850 },
      { text: "但是我们依然需要继续测试", startMs: 900, endMs: 2650 }
    ]);
  });
});

describe("验收 3：设置项归一与按轨道类型智能挂载（commit.ts）", () => {
  beforeEach(() => {
    resetModuleState();
    configureCommitUi({ setStatus: vi.fn() });
  });

  it("normalizeSubtitleSegmentationStrategy 归一四种合法值并将非法值回落到 auto", () => {
    expect(normalizeSubtitleSegmentationStrategy("auto")).toBe("auto");
    expect(normalizeSubtitleSegmentationStrategy("RULE")).toBe("rule");
    expect(normalizeSubtitleSegmentationStrategy("stats")).toBe("stats");
    expect(normalizeSubtitleSegmentationStrategy("off")).toBe("off");
    expect(normalizeSubtitleSegmentationStrategy("invalid")).toBe("auto");
    expect(normalizeSubtitleSegmentationStrategy(null)).toBe("auto");
  });

  it("auto 模式下人工精校 en-US / zh-CN CC 轨不被误拆，原样保留时间轴与文本", async () => {
    const humanEnCc = Array.from({ length: 10 }, (_, idx) => ({
      from: idx * 1.2,
      to: idx * 1.2 + 0.9,
      content: idx % 2 === 0 ? `Line ${idx + 1}, short` : `part ${idx + 1}.`
    }));
    expect(hasNormalPunctuationDensity(humanEnCc)).toBe(true);

    clipState.setSubtitles([
      { id: "cc-en", lan: "en-US", lanDoc: "English (US)", subtitleUrl: "https://example.com/en-us.json" }
    ]);
    state.settings.subtitleSegmentationStrategy = "auto";

    await acceptSubtitle({
      body: humanEnCc,
      selectedSubtitleId: "cc-en",
      selectedSubtitleUrl: "https://example.com/en-us.json",
      selectedSubtitleLang: "English (US)"
    });
    expect(state.clip.subtitleBody).toEqual(humanEnCc);

    const humanZhCc = Array.from({ length: 10 }, (_, idx) => ({
      from: idx * 1.1,
      to: idx * 1.1 + 0.8,
      content: `第${idx + 1}行，人工精校字幕。`
    }));
    clipState.setSubtitles([
      { id: "cc-zh", lan: "zh-CN", lanDoc: "中文（中国）", subtitleUrl: "https://example.com/zh-cn.json" }
    ]);

    await acceptSubtitle({
      body: humanZhCc,
      selectedSubtitleId: "cc-zh",
      selectedSubtitleUrl: "https://example.com/zh-cn.json",
      selectedSubtitleLang: "中文（中国）"
    });
    expect(state.clip.subtitleBody).toEqual(humanZhCc);
  });

  it("auto 模式下 ai-en / ai-zh 轨与 asr 伪轨自动执行粗块展平与智能重断句", async () => {
    clipState.setSubtitles([
      { id: "ai-track-1", lan: "ai-en", lanDoc: "English", subtitleUrl: "https://example.com/ai-en.json" }
    ]);
    state.settings.subtitleSegmentationStrategy = "auto";

    await acceptSubtitle({
      body: [
        { from: 0.2, to: 0.8, content: "Hello everyone" },
        { from: 0.9, to: 1.5, content: "welcome back." },
        { from: 1.6, to: 2.2, content: "Next line" }
      ],
      selectedSubtitleId: "ai-track-1",
      selectedSubtitleUrl: "https://example.com/ai-en.json",
      selectedSubtitleLang: "English"
    });

    expect(state.clip.subtitleBody).toEqual([
      { from: 0.2, to: 1.5, content: "Hello everyone welcome back." },
      { from: 1.6, to: 2.2, content: "Next line" }
    ]);

    state.settings.subtitleSegmentationStrategy = "off";
    const rawAsr = [
      { from: 0, to: 1, content: "Part one" },
      { from: 1.1, to: 2, content: "part two" }
    ];
    await acceptSubtitle({
      body: rawAsr,
      selectedSubtitleId: "asr",
      selectedSubtitleUrl: "",
      selectedSubtitleLang: "自配平台转写"
    });
    expect(state.clip.subtitleBody).toEqual(rawAsr);
  });

  it("shouldSegmentTrack 在 rule / stats 下强制开启，在 off 下强制关闭", () => {
    const sample = [{ from: 0, to: 1, content: "Hello world." }];
    expect(
      shouldSegmentTrack({
        strategy: "rule",
        selectedSubtitleId: "cc-en",
        trackLan: "en-US",
        items: sample
      })
    ).toBe(true);
    expect(
      shouldSegmentTrack({
        strategy: "stats",
        selectedSubtitleId: "cc-en",
        trackLan: "en-US",
        items: sample
      })
    ).toBe(true);
    expect(
      shouldSegmentTrack({
        strategy: "off",
        selectedSubtitleId: "asr",
        trackLan: "asr-zh",
        items: sample
      })
    ).toBe(false);
  });
});

describe("语音转写在短语内部误加句号", () => {
  const asr = { origin: "asr", trackLan: "asr-zh", strategy: "auto" } as const;
  const start = { from: 187, to: 190, content: "但现在你可以通过灵光app就可以打造一个。" };
  const end = { from: 190.1, to: 191.5, content: "万能说明书了。" };
  const sentence = { from: 187, to: 191.5, content: "但现在你可以通过灵光app就可以打造一个万能说明书了。" };

  it("百炼词级标点切开数量短语时只修正阅读轨，保留原词轴和关闭态", () => {
    const result = normalizeDashScopeTranscriptPayload({
      transcripts: [{
        sentences: [{
          begin_time: 0, end_time: 4500, text: sentence.content,
          words: [
            { begin_time: 0, end_time: 2500, text: "但现在你可以通过灵光app就可以打造" },
            { begin_time: 2500, end_time: 2700, text: "一" },
            { begin_time: 2700, end_time: 3000, text: "个", punctuation: "。" },
            { begin_time: 3100, end_time: 4500, text: "万能说明书了", punctuation: "。" }
          ]
        }]
      }]
    });
    const raw = synthesizeChunk({ startSec: 187, durationSec: 4.5, result });
    expect(segmentSubtitles(raw, asr)).toEqual([sentence]);
    expect(raw[0]?.words?.[2]?.word).toBe("个。");
    expect(segmentSubtitles(raw, { ...asr, strategy: "off" })).toEqual([sentence]);
  });

  it("无词轴的整段正文纠正句中句号，保留原稿和真正的下一句", () => {
    const raw = { from: 187, to: 191.5, content: start.content + end.content };
    const next = { from: 191.5, to: 193, content: "接下来打开手机。" };
    expect(segmentSubtitles([raw, next], { ...asr, strategy: "rule" })).toEqual([sentence, next]);
    expect(segmentSubtitles([raw], { ...asr, strategy: "off" })).toEqual([raw]);
  });

  it("后一条迟到时增量预览与成稿一致，跨条合并使用原始起止时间", () => {
    const intro = { from: 183, to: 186, content: "所以你还是会找不到。" };
    const preview = segmentSubtitlesIncremental([intro, start], asr);
    expect(preview.segmented).toEqual([intro, start]);
    const raw = [intro, start, end];
    expect(segmentSubtitlesIncremental(raw, asr, preview).segmented).toEqual([intro, sentence]);
    expect(segmentSubtitles(raw, asr)).toEqual([intro, sentence]);
  });

  it.each([
    ["这是一个。", "简单的例子。", "这是一个简单的例子。"],
    ["我们来制作一份。", "使用指南。", "我们来制作一份使用指南。"],
    ["We can build an.", "interactive manual.", "We can build an interactive manual."]
  ])("连续语音中的短语不在 %s 后切断", (left, right, expected) => {
    const raw = [{ from: 0, to: 2, content: left }, { from: 2, to: 3, content: right }];
    expect(segmentSubtitles(raw, { selectedSubtitleId: "asr" })).toEqual([{ from: 0, to: 3, content: expected }]);
  });

  it.each([
    ["我只要一个。", "谢谢。"],
    ["我们可以做一个。", "但是今天来不及了。"],
    ["我们先做一个。", "明天再做。"],
    ["我们先做一个。", "再做一个。"],
    ["其实就是一个。", "第二个明天再做。"],
    ["这是第一个。", "第二个更好用。"],
    ["你想做一个？", "万能说明书。"],
    ["我们来创建一个。", "[音乐]"],
    ["Pick option A.", "Next comes the demo."]
  ])("保留独立句、强标点和音效边界 %s %s", (left, right) => {
    const raw = [{ from: 0, to: 2, content: left }, { from: 2, to: 3, content: right }];
    expect(segmentSubtitles(raw, { origin: "asr" })).toEqual(raw);
  });

  it("长停顿、人工和平台自动字幕保留原句界", () => {
    const paused = [start, { ...end, from: 190.6 }];
    expect(segmentSubtitles(paused, asr)).toEqual(paused);
    expect(segmentSubtitles([start, end], { strategy: "rule", trackKind: "manual-cc" })).toEqual([start, end]);
    expect(segmentSubtitles([start, end], { trackKind: "bili-ai" })).toEqual([start, end]);
  });

  it("后句的转折词被拆成单字时仍保留句界", () => {
    const raw = [{
      from: 0, to: 3, content: "我们可以做一个。但是时间不够。",
      words: [
        { word: "我们可以做一个。", start: 0, end: 1.5 },
        { word: "但", start: 1.5, end: 1.7 },
        { word: "是", start: 1.7, end: 1.9 },
        { word: "时间不够。", start: 1.9, end: 3 }
      ]
    }];
    expect(segmentSubtitles(raw, asr)).toEqual([
      { from: 0, to: 1.5, content: "我们可以做一个。" },
      { from: 1.5, to: 3, content: "但是时间不够。" }
    ]);
  });
});

describe("语音转写长句切分保留完整的句尾短语", () => {
  function timedWords(tokens: string[], punctuation: string, gapBeforeLastMs: number) {
    return tokens.map((text, i) => ({
      begin_time: i * 300,
      end_time: (i + 1) * 300 - (i === tokens.length - 2 ? gapBeforeLastMs : 0),
      text,
      punctuation: i === tokens.length - 1 ? punctuation : ""
    }));
  }

  it.each([
    {
      lang: "zh",
      separator: "",
      gap: 120,
      words: "顺便 把 说明书 上 密密麻麻 的 文字 翻译 成 这样 图文并茂 甚至 能 动 起来 的 教程",
      punctuation: "。",
      expected: [
        { from: 200, to: 203.3, content: "顺便把说明书上密密麻麻的文字翻译成这样图文并茂" },
        { from: 203.3, to: 205.1, content: "甚至能动起来的教程。" }
      ]
    },
    {
      lang: "en",
      separator: " ",
      gap: 0,
      words: "We can turn all these instructions into a clear illustrated guide with an animated video tutorial",
      punctuation: ".",
      expected: [
        { from: 200, to: 203.3, content: "We can turn all these instructions into a clear illustrated guide" },
        { from: 203.3, to: 204.8, content: "with an animated video tutorial." }
      ]
    }
  ])("百炼 $lang 长句按词轴切分，末词不单独成行", ({ lang, separator, gap, words, punctuation, expected }) => {
    const tokens = words.split(" ");
    const end = tokens.length * 300;
    const sentence = {
      begin_time: 0,
      end_time: end,
      text: tokens.join(separator) + punctuation,
      words: timedWords(tokens, punctuation, gap)
    };
    const result = normalizeDashScopeTranscriptPayload({ transcripts: [{ sentences: [sentence] }] });
    const items = synthesizeChunk({ startSec: 200, durationSec: end / 1000, result });
    expect(segmentSubtitles(items, { strategy: "auto", origin: "asr", trackLan: lang })).toEqual(expected);
  });

  it("句尾较短但有明确的从句标点时仍优先在逗号处断开", () => {
    const content = "We can turn all these instructions into a clear illustrated guide today, using one simple tool.";
    const lines = segmentSubtitles([{ from: 0, to: 6, content }], { origin: "asr", trackLan: "en" });
    expect(lines.map((line) => line.content)).toEqual([
      "We can turn all these instructions into a clear illustrated guide today,",
      "using one simple tool."
    ]);
  });

  it("没有词时间戳时也不把句尾单独拆开，下一句的独立短答保留原轴", () => {
    const content = "顺便把说明书上密密麻麻的文字翻译成这样图文并茂甚至能动起来的教程。";
    const answer = { from: 206, to: 206.5, content: "好。" };
    const lines = segmentSubtitles([{ from: 200, to: 206, content }, answer], {
      strategy: "rule",
      trackLan: "zh"
    });
    expect(lines.map((line) => line.content)).toEqual([
      "顺便把说明书上密密麻麻的文字翻译成这样图文并茂",
      "甚至能动起来的教程。",
      "好。"
    ]);
    expect(lines.at(-1)).toEqual(answer);
  });
});

describe("Issue #223：词级标点回填、换气静音校准、停顿词收紧与软窗口防悬空硬切", () => {
  it("阿里云百炼独立词标点端到端保真，按真实句界断行且不粘连后句首主语 I", () => {
    const payload = {
      transcripts: [
        {
          text: "We fixed the rendering bug! I just wanted to show you, right now? Yes.",
          sentences: [
            {
              begin_time: 0,
              end_time: 5200,
              text: "We fixed the rendering bug! I just wanted to show you, right now? Yes.",
              words: [
                { begin_time: 0, end_time: 250, text: "We", punctuation: "" },
                { begin_time: 270, end_time: 550, text: "fixed", punctuation: "" },
                { begin_time: 570, end_time: 720, text: "the", punctuation: "" },
                { begin_time: 740, end_time: 1200, text: "rendering", punctuation: "" },
                { begin_time: 1220, end_time: 1650, text: "bug", punctuation: "!" },
                { begin_time: 1850, end_time: 1980, text: "I", punctuation: "" },
                { begin_time: 2000, end_time: 2280, text: "just", punctuation: "" },
                { begin_time: 2300, end_time: 2680, text: "wanted", punctuation: "" },
                { begin_time: 2700, end_time: 2850, text: "to", punctuation: "" },
                { begin_time: 2870, end_time: 3180, text: "show", punctuation: "" },
                { begin_time: 3200, end_time: 3450, text: "you", punctuation: "," },
                { begin_time: 3500, end_time: 3820, text: "right", punctuation: "" },
                { begin_time: 3840, end_time: 4200, text: "now", punctuation: "?" },
                { begin_time: 4450, end_time: 5200, text: "Yes", punctuation: "." }
              ]
            }
          ]
        }
      ]
    };

    const normalized = normalizeDashScopeTranscriptPayload(payload);
    const synthesized = synthesizeChunk({ startSec: 0, durationSec: 5.5, result: normalized });
    const segmented = segmentSubtitles(synthesized, {
      strategy: "auto",
      selectedSubtitleId: "asr",
      selectedSubtitleLang: "asr-en",
      origin: "asr"
    });

    expect(segmented.map((item) => item.content)).toEqual([
      "We fixed the rendering bug!",
      "I just wanted to show you, right now?",
      "Yes."
    ]);
  });

  it("段级正文含标点而词级时间戳缺失标点时，按归一化字符偏移精确回填标点并跳过小数点与域名点", () => {
    const enEvents = expandCoarseEvents(
      [
        {
          from: 0,
          to: 5,
          content: "Wait, $10! Node.js 3.14 works, right?",
          words: [
            { word: "Wait", start: 0.0, end: 0.4 },
            { word: "ten", start: 0.45, end: 0.8 },
            { word: "dollars", start: 0.85, end: 1.2 },
            { word: "Node", start: 1.4, end: 1.7 },
            { word: "js", start: 1.7, end: 2.0 },
            { word: "3", start: 2.1, end: 2.3 },
            { word: "14", start: 2.3, end: 2.6 },
            { word: "works", start: 2.7, end: 3.1 },
            { word: "right", start: 3.2, end: 3.8 }
          ]
        }
      ],
      "en"
    );
    expect(enEvents.map((ev) => ev.text)).toEqual([
      "Wait,",
      "ten",
      "dollars",
      "Node",
      "js",
      "3",
      "14",
      "works,",
      "right?"
    ]);

    const itnTail = expandCoarseEvents(
      [
        {
          from: 0,
          to: 3,
          content: "Wait, $10!",
          words: [
            { word: "Wait", start: 0.0, end: 0.5 },
            { word: "ten", start: 0.6, end: 1.1 },
            { word: "dollars", start: 1.2, end: 2.0 }
          ]
        }
      ],
      "en"
    );
    expect(itnTail.map((ev) => ev.text)).toEqual(["Wait,", "ten", "dollars!"]);

    const zhEvents = expandCoarseEvents(
      [
        {
          from: 0,
          to: 4,
          content: "大家好，欢迎来到今天的分享！其实，很简单。",
          words: [
            { word: "大家", start: 0.0, end: 0.5 },
            { word: "好", start: 0.5, end: 0.8 },
            { word: "欢迎", start: 0.9, end: 1.3 },
            { word: "来到", start: 1.3, end: 1.6 },
            { word: "今天的", start: 1.6, end: 2.0 },
            { word: "分享", start: 2.0, end: 2.4 },
            { word: "其实", start: 2.6, end: 3.0 },
            { word: "很", start: 3.1, end: 3.4 },
            { word: "简单", start: 3.4, end: 3.9 }
          ]
        }
      ],
      "zh"
    );
    expect(zhEvents.map((ev) => ev.text)).toEqual([
      "大家",
      "好，",
      "欢迎",
      "来到",
      "今天的",
      "分享！",
      "其实，",
      "很",
      "简单。"
    ]);
  });

  it("静音超时阈值校准至 500ms：550ms 句间换气自然断行，300ms 句内停顿保持连贯", () => {
    expect(DEFAULT_RULE_PAUSE_TIMEOUT_MS).toBeGreaterThanOrEqual(450);
    expect(DEFAULT_RULE_PAUSE_TIMEOUT_MS).toBeLessThanOrEqual(600);

    const events = [
      { text: "We", startMs: 0, endMs: 200 },
      { text: "shipped", startMs: 220, endMs: 520 },
      { text: "the", startMs: 820, endMs: 960 },
      { text: "release", startMs: 980, endMs: 1400 },
      { text: "I", startMs: 1950, endMs: 2080 },
      { text: "just", startMs: 2100, endMs: 2350 },
      { text: "checked", startMs: 2380, endMs: 2750 },
      { text: "metrics", startMs: 2780, endMs: 3200 }
    ];

    const merged = mergeSubtitlesByRule(events, { lang: "en" });
    expect(merged.map((ev) => ev.text)).toEqual([
      "We shipped the release",
      "I just checked metrics"
    ]);
  });

  it("中英文停顿词表剔除高频句中修饰词，且软窗口优先在停顿间隙或从句标点断开、严禁悬空词硬切", () => {
    expect(
      ["just", "like", "now", "right", "actually", "literally"].filter((w) => EN_PAUSE_WORDS.has(w))
    ).toEqual([]);
    expect(
      ["那么", "同时", "相反", "甚至", "其实"].filter((w) => ZH_PAUSE_WORDS.includes(w))
    ).toEqual([]);

    const withInternalPause = [
      { text: "we", startMs: 0, endMs: 180 },
      { text: "ran", startMs: 200, endMs: 380 },
      { text: "a", startMs: 400, endMs: 480 },
      { text: "full", startMs: 500, endMs: 700 },
      { text: "benchmark", startMs: 720, endMs: 1120 },
      { text: "across", startMs: 1140, endMs: 1450 },
      { text: "three", startMs: 1470, endMs: 1700 },
      { text: "different", startMs: 1720, endMs: 2100 },
      { text: "browsers", startMs: 2120, endMs: 2520 },
      { text: "yesterday", startMs: 2540, endMs: 3000 },
      { text: "I", startMs: 3320, endMs: 3440 },
      { text: "just", startMs: 3460, endMs: 3680 },
      { text: "wanted", startMs: 3700, endMs: 4020 },
      { text: "to", startMs: 4040, endMs: 4160 },
      { text: "point", startMs: 4180, endMs: 4460 },
      { text: "out", startMs: 4480, endMs: 4680 },
      { text: "the", startMs: 4700, endMs: 4820 },
      { text: "latency", startMs: 4840, endMs: 5250 },
      { text: "drop", startMs: 5270, endMs: 5560 }
    ];
    const pauseSplit = mergeSubtitlesByRule(withInternalPause, { lang: "en" });
    expect(pauseSplit.map((ev) => ev.text)).toEqual([
      "we ran a full benchmark across three different browsers yesterday",
      "I just wanted to point out the latency drop"
    ]);

    const zhLong =
      "今天我们来详细聊聊前端工程化里的增量构建机制，因为当项目规模不断扩大以后，全量重新打包会非常耗时，而且热更新也会变得越来越慢。";
    const zhAtomic = expandCoarseEvents([{ from: 0, to: 12, content: zhLong }], "zh");
    const zhLines = mergeSubtitlesByRule(zhAtomic, { lang: "zh" });
    expect(zhLines.map((ev) => ev.text).join("")).toBe(zhLong);
    expect(zhLines.every((line) => line.text.length >= 10 && line.text.length <= 30)).toBe(true);

    const zhMultiSentence = expandCoarseEvents(
      [{ from: 0, to: 6, content: "第一句话说完了。第二句话也说完了。" }],
      "zh"
    );
    const zhSplit = mergeSubtitlesByRule(zhMultiSentence, { lang: "zh" });
    expect(zhSplit.map((ev) => ev.text)).toEqual(["第一句话说完了。", "第二句话也说完了。"]);

    const zhCompound = expandCoarseEvents(
      [{ from: 0, to: 4, content: "这件事只不过是一个小误会而已" }],
      "zh"
    );
    expect(zhCompound.some((ev) => ev.text === "只")).toBe(false);
  });

  it.each([
    "engineering teams spent several weeks optimizing memory allocation patterns for streaming video playback in the browser runtime today",
    "developers carefully reviewed every single network request inside the background service worker and will deploy the patch tonight",
    "architectural reviews highlighted several subtle performance bottlenecks across our audio processing pipeline I would strongly recommend testing"
  ])("英文长句软切分严禁以悬空尾词落刀：%s", (sentence) => {
    const atomic = expandCoarseEvents([{ from: 0, to: 14, content: sentence }], "en");
    const lines = mergeSubtitlesByRule(atomic, { lang: "en" });
    expect(lines.length).toBeGreaterThanOrEqual(2);
    const danglingTails = lines.slice(0, -1).map((line) => {
      const words = line.text.split(/\s+/).filter(Boolean);
      const lastWord = (words[words.length - 1] ?? "").toLowerCase().replace(/[^a-z']/g, "");
      return EN_DANGLING_TAIL_WORDS.has(lastWord) ? lastWord : null;
    }).filter(Boolean);
    expect(danglingTails).toEqual([]);
  });

  it("分段缓存签名区分算法版本与断句策略", () => {
    expect(SEGMENTATION_ALGORITHM_VERSION).toBe("seg-v4");
    const sigAuto = buildSegmentationSignature({ strategy: "auto", lang: "en" });
    const sigRule = buildSegmentationSignature({ strategy: "rule", lang: "en" });
    const sigOff = buildSegmentationSignature({ strategy: "off", lang: "en" });
    expect(sigAuto).toMatch(/^seg_/);
    expect(sigAuto).not.toBe(sigRule);
    expect(sigAuto).not.toBe(sigOff);
  });

  it.each([
    ["asr-zh", true],
    ["asr-zh-CN", true],
    ["asr-ja", true],
    ["asr-ko", true],
    ["ai-zh", true],
    ["zho", true],
    ["chi", true],
    ["jpn", true],
    ["kor", true],
    ["kr", true],
    ["th", true],
    ["asr-en", false],
    ["asr-auto", false],
    ["auto", false],
    ["en-US", false],
    ["语音转写", true],
    ["Hello world", false]
  ] as const)("isNoSpaceLanguage 统一复用 getLangFamily 处理前缀与别名：%s -> %s", (input, expected) => {
    expect(isNoSpaceLanguage(input)).toBe(expected);
  });

  it.each([
    ["id_asr:bailian:paraformer-v2:auto", "auto"],
    ["id_asr:bailian:paraformer-v2:zh:track~en-us", "zh"],
    ["id_asr:siliconflow:SenseVoiceSmall:en:track~audio-1", "en"],
    ["id_cc-en", ""]
  ] as const)("extractAsrLangFromTrackKey 剥离 :track~ 后缀提取真实语种：%s -> %s", (trackKey, expected) => {
    expect(extractAsrLangFromTrackKey(trackKey)).toBe(expected);
  });
});
