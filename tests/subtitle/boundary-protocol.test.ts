import { describe, expect, it, vi } from "vitest";
import {
  finalizeAiCues,
  formatBoundaryEvents,
  mapBoundaryGroupsToCues,
  parseCcTranslationMap,
  salvageTruncatedSubtitleJson,
  splitEventsIntoAiChunks,
  splitOversizedBoundaryCue,
  takeContinuousCuePrefix
} from "@biliscript/core/subtitle/boundary-protocol";
import { buildSecondaryAlignment } from "@biliscript/core/subtitle/alignment";
import { buildSrt, buildTxt, buildVtt } from "@biliscript/reader/notes/render";
import {
  buildBoundaryTranslateMessages,
  translateSubtitleTrack
} from "../../apps/extension/src/ai/subtitle-translate.js";
import type { SubtitleTranslateProviderResolution } from "../../apps/extension/src/ai/subtitle-translate-config.js";
import type { AtomicSubtitleEvent } from "@biliscript/core/subtitle/segmentation";

type ChatCompletionFn = NonNullable<Parameters<typeof translateSubtitleTrack>[0]["chatCompletionFn"]>;

const TEST_PROVIDER_RESOLUTION: SubtitleTranslateProviderResolution = {
  provider: {
    id: "test-provider",
    name: "Test Provider",
    baseUrl: "https://api.example.com/v1",
    models: ["fast-mini"],
    enabled: true,
    hasSavedKey: true
  },
  apiKey: "sk-test",
  baseUrl: "https://api.example.com/v1",
  model: "fast-mini",
  presetId: "custom",
  protocol: "openai",
  isFallback: false
};

const EIGHT_EVENTS: AtomicSubtitleEvent[] = [
  { text: "When we", startMs: 125, endMs: 980 },
  { text: "design a", startMs: 1020, endMs: 1850 },
  { text: "subtitle protocol,", startMs: 1900, endMs: 3105 },
  { text: "every index", startMs: 3300, endMs: 4120 },
  { text: "must stay", startMs: 4150, endMs: 4890 },
  { text: "strictly aligned.", startMs: 4920, endMs: 6235 },
  { text: "Even tail", startMs: 6800, endMs: 7540 },
  { text: "fragments matter.", startMs: 7600, endMs: 8915 }
];

describe("splitEventsIntoAiChunks：80% 软边界无重叠批次切分", () => {
  it("达到 820 字符遇到句号时立即提前封块，低于 800 字符遇句号不提前封块且无重叠", () => {
    const ev0: AtomicSubtitleEvent = { text: "a".repeat(400), startMs: 0, endMs: 1000 };
    const ev1: AtomicSubtitleEvent = { text: `${"b".repeat(389)}.`, startMs: 1100, endMs: 2000 };
    const ev2: AtomicSubtitleEvent = { text: `${"c".repeat(29)}.`, startMs: 2100, endMs: 3000 };
    const ev3: AtomicSubtitleEvent = { text: "d".repeat(120), startMs: 3100, endMs: 4000 };

    const chunks = splitEventsIntoAiChunks([ev0, ev1, ev2, ev3], 1000);

    expect(chunks).toEqual([[ev0, ev1, ev2], [ev3]]);
  });

  it("达到 820 字符无句末标点但与下一事件停顿 1200ms（>1000ms）时立即提前封块", () => {
    const ev0: AtomicSubtitleEvent = { text: "a".repeat(500), startMs: 0, endMs: 1000 };
    const ev1: AtomicSubtitleEvent = { text: "b".repeat(320), startMs: 1100, endMs: 2000 };
    const ev2: AtomicSubtitleEvent = { text: "c".repeat(150), startMs: 3200, endMs: 4000 };

    const chunks = splitEventsIntoAiChunks([ev0, ev1, ev2], 1000);

    expect(chunks).toEqual([[ev0, ev1], [ev2]]);
  });

  it("全程无句末标点且停顿 <=1000ms 时，在超出 1000 字符硬上限前封块", () => {
    const ev0: AtomicSubtitleEvent = { text: "a".repeat(500), startMs: 0, endMs: 1000 };
    const ev1: AtomicSubtitleEvent = { text: "b".repeat(320), startMs: 1500, endMs: 2200 };
    const ev2: AtomicSubtitleEvent = { text: "c".repeat(150), startMs: 2500, endMs: 3200 };
    const ev3: AtomicSubtitleEvent = { text: "d".repeat(60), startMs: 3500, endMs: 4200 };

    const chunks = splitEventsIntoAiChunks([ev0, ev1, ev2, ev3], 1000);

    expect(chunks).toEqual([[ev0, ev1, ev2], [ev3]]);
  });
});

describe("formatBoundaryEvents：零时间戳编码", () => {
  it("仅输出字符串 id、text 与正整数 pauseMs，绝不包含任何 start/end 字段", () => {
    const encoded = formatBoundaryEvents([
      { text: "Hello", startMs: 100, endMs: 500 },
      { text: "world", startMs: 500, endMs: 1000 },
      { text: "again", startMs: 1350, endMs: 2000 }
    ]);

    expect(encoded).toEqual([
      { id: "0", text: "Hello" },
      { id: "1", text: "world", pauseMs: 350 },
      { id: "2", text: "again" }
    ]);
    expect(Object.keys(encoded[0])).toEqual(["id", "text"]);
    expect(Object.keys(encoded[1])).toEqual(["id", "text", "pauseMs"]);
  });
});

describe("salvageTruncatedSubtitleJson：围栏剥离、尾逗号修复与半截 JSON 前缀抢救", () => {
  it("剥离未闭合 ```json 围栏、修复尾逗号，并抢救半截字符串（含内嵌花括号）前的完整 groups 前缀", () => {
    const truncated =
      '```json\n{"groups":[' +
      '{"ids":["0","1"],"text":"When we design","translation":"当我们设计",},' +
      '{"ids":["2"],"text":"subtitle protocol,","translation":"字幕协议时，"},' +
      '{"ids":["3","5"],"text":"unfinished } string with \\"quote';

    const salvaged = salvageTruncatedSubtitleJson(truncated);

    expect(salvaged).toEqual({
      groups: [
        { ids: ["0", "1"], text: "When we design", translation: "当我们设计" },
        { ids: ["2"], text: "subtitle protocol,", translation: "字幕协议时，" }
      ]
    });
  });

  it("支持人工 CC 批量协议顶层 JSON 数组截断前缀抢救", () => {
    const truncatedArray =
      '```json\n[{"id":"0","translation":"第一句译文"},{"id":"1","translation":"第二句译文"}, {"id":"2","transl';

    const salvaged = salvageTruncatedSubtitleJson(truncatedArray);

    expect(salvaged).toEqual([
      { id: "0", translation: "第一句译文" },
      { id: "1", translation: "第二句译文" }
    ]);
  });

  it("完全无有效 JSON 结构时返回 null 而不抛异常", () => {
    expect(salvageTruncatedSubtitleJson("Sorry, I cannot process this request.")).toBeNull();
    expect(salvageTruncatedSubtitleJson('{"groups":[{"ids":["0"],"text":"cut before first close')).toBeNull();
  });
});

describe("takeContinuousCuePrefix & mapBoundaryGroupsToCues：连续无跳号校验与零误差时间轴回填", () => {
  it("兼容首尾二元区间与完整连续数组 ids，跳号或越界处立即截断并用前端原文覆盖模型篡改文本", () => {
    const groups = {
      groups: [
        { ids: ["0", "1", "2"], text: "LLM altered text!", translation: "当我们设计字幕协议时，" },
        { ids: ["3", "4"], text: "every index must stay", translation: "每个索引都必须保持" },
        { ids: ["6", "7"], text: "Even tail fragments matter.", translation: "脏数据不应保留" }
      ]
    };

    const cues = mapBoundaryGroupsToCues(groups, EIGHT_EVENTS, "en");

    expect(cues).toEqual([
      {
        startIndex: 0,
        endIndex: 2,
        from: 0.125,
        to: 3.105,
        text: "When we design a subtitle protocol,",
        translation: "当我们设计字幕协议时，"
      },
      {
        startIndex: 3,
        endIndex: 4,
        from: 3.3,
        to: 4.89,
        text: "every index must stay",
        translation: "每个索引都必须保持"
      }
    ]);
    expect(cues[0].from - EIGHT_EVENTS[0].startMs / 1000).toBe(0);
    expect(cues[0].to - EIGHT_EVENTS[2].endMs / 1000).toBe(0);
    expect(cues[1].from - EIGHT_EVENTS[3].startMs / 1000).toBe(0);
    expect(cues[1].to - EIGHT_EVENTS[4].endMs / 1000).toBe(0);
  });

  it("takeContinuousCuePrefix 对越界区间立即截断", () => {
    const prefix = takeContinuousCuePrefix(
      [
        { startIndex: 0, endIndex: 1 },
        { startIndex: 2, endIndex: 8 }
      ],
      8
    );
    expect(prefix).toEqual([{ startIndex: 0, endIndex: 1 }]);
  });
});

describe("Tail Retry 与 finalizeAiCues 四重容错闭环端到端验证", () => {
  it("初次只返回 0..5（共 8 个事件）时自动触发 1 次 Tail Retry 补齐 6..7，且首尾时间轴误差严格为 0", async () => {
    const mockChatCompletion = vi
      .fn<ChatCompletionFn>()
      .mockResolvedValueOnce(
        JSON.stringify({
          groups: [
            { ids: ["0", "2"], text: "When we design a subtitle protocol,", translation: "当我们设计字幕协议时，" },
            { ids: ["3", "5"], text: "every index must stay strictly aligned.", translation: "每个索引都必须保持严格对齐。" }
          ]
        })
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          groups: [
            { ids: ["0", "1"], text: "Even tail fragments matter.", translation: "哪怕尾部碎片也至关重要。" }
          ]
        })
      );

    const result = await translateSubtitleTrack({
      items: [],
      events: EIGHT_EVENTS,
      sourceLang: "en",
      targetLang: "zh",
      mode: "boundary-v3",
      providerResolution: TEST_PROVIDER_RESOLUTION,
      chatCompletionFn: mockChatCompletion
    });

    expect(mockChatCompletion).toHaveBeenCalledTimes(2);
    const retryUserContent = String(mockChatCompletion.mock.calls[1][0].messages[1].content);
    expect(JSON.parse(retryUserContent)).toEqual([
      { id: "0", text: "Even tail", pauseMs: 60 },
      { id: "1", text: "fragments matter." }
    ]);

    expect(result.mode).toBe("boundary-v3");
    expect(result.items).toEqual([
      { from: 0.125, to: 3.105, content: "When we design a subtitle protocol," },
      { from: 3.3, to: 6.235, content: "every index must stay strictly aligned." },
      { from: 6.8, to: 8.915, content: "Even tail fragments matter." }
    ]);
    expect(result.translations).toEqual([
      { from: 0.125, to: 3.105, content: "当我们设计字幕协议时，" },
      { from: 3.3, to: 6.235, content: "每个索引都必须保持严格对齐。" },
      { from: 6.8, to: 8.915, content: "哪怕尾部碎片也至关重要。" }
    ]);

    expect(result.items[0].from - EIGHT_EVENTS[0].startMs / 1000).toBe(0);
    expect(result.items[0].to - EIGHT_EVENTS[2].endMs / 1000).toBe(0);
    expect(result.items[1].from - EIGHT_EVENTS[3].startMs / 1000).toBe(0);
    expect(result.items[1].to - EIGHT_EVENTS[5].endMs / 1000).toBe(0);
    expect(result.items[2].from - EIGHT_EVENTS[6].startMs / 1000).toBe(0);
    expect(result.items[2].to - EIGHT_EVENTS[7].endMs / 1000).toBe(0);
  });

  it("初次覆盖 0..5、Tail Retry 仍缺 7 时，不再无限重试 boundary-v3，仅对残余 7 局部降级规则合并并补译", async () => {
    const mockChatCompletion = vi
      .fn<ChatCompletionFn>()
      .mockResolvedValueOnce(
        JSON.stringify({
          groups: [
            { ids: ["0", "2"], text: "When we design a subtitle protocol,", translation: "当我们设计字幕协议时，" },
            { ids: ["3", "5"], text: "every index must stay strictly aligned.", translation: "每个索引都必须保持严格对齐。" }
          ]
        })
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          groups: [{ ids: ["0"], text: "Even tail", translation: "哪怕是尾部" }]
        })
      )
      .mockResolvedValueOnce(
        JSON.stringify([{ id: "0", translation: "碎片也很重要。" }])
      );

    const result = await translateSubtitleTrack({
      items: [],
      events: EIGHT_EVENTS,
      sourceLang: "en",
      targetLang: "zh",
      mode: "boundary-v3",
      providerResolution: TEST_PROVIDER_RESOLUTION,
      chatCompletionFn: mockChatCompletion
    });

    expect(mockChatCompletion).toHaveBeenCalledTimes(3);
    const fallbackUserContent = String(mockChatCompletion.mock.calls[2][0].messages[1].content);
    expect(JSON.parse(fallbackUserContent)).toEqual([{ id: "0", text: "fragments matter." }]);

    expect(result.items).toEqual([
      { from: 0.125, to: 3.105, content: "When we design a subtitle protocol," },
      { from: 3.3, to: 6.235, content: "every index must stay strictly aligned." },
      { from: 6.8, to: 7.54, content: "Even tail" },
      { from: 7.6, to: 8.915, content: "fragments matter." }
    ]);
    expect(result.translations).toEqual([
      { from: 0.125, to: 3.105, content: "当我们设计字幕协议时，" },
      { from: 3.3, to: 6.235, content: "每个索引都必须保持严格对齐。" },
      { from: 6.8, to: 7.54, content: "哪怕是尾部" },
      { from: 7.6, to: 8.915, content: "碎片也很重要。" }
    ]);
    expect(result.items[3].from - EIGHT_EVENTS[7].startMs / 1000).toBe(0);
    expect(result.items[3].to - EIGHT_EVENTS[7].endMs / 1000).toBe(0);
  });

  it("Tail Retry 返回无法解析内容时，尾部多事件残余切片 6..7 经 mergeSubtitlesByRule 合并为单句并补译", async () => {
    const mockChatCompletion = vi
      .fn<ChatCompletionFn>()
      .mockResolvedValueOnce(
        JSON.stringify({
          groups: [
            { ids: ["0", "2"], text: "When we design a subtitle protocol,", translation: "当我们设计字幕协议时，" },
            { ids: ["3", "5"], text: "every index must stay strictly aligned.", translation: "每个索引都必须保持严格对齐。" }
          ]
        })
      )
      .mockResolvedValueOnce("unparseable retry output")
      .mockResolvedValueOnce(
        JSON.stringify([{ id: "0", translation: "哪怕尾部碎片也很重要。" }])
      );

    const result = await translateSubtitleTrack({
      items: [],
      events: EIGHT_EVENTS,
      sourceLang: "en",
      targetLang: "zh",
      mode: "boundary-v3",
      providerResolution: TEST_PROVIDER_RESOLUTION,
      chatCompletionFn: mockChatCompletion
    });

    expect(mockChatCompletion).toHaveBeenCalledTimes(3);
    expect(JSON.parse(String(mockChatCompletion.mock.calls[2][0].messages[1].content))).toEqual([
      { id: "0", text: "Even tail fragments matter." }
    ]);
    expect(result.items[2]).toEqual({
      from: 6.8,
      to: 8.915,
      content: "Even tail fragments matter."
    });
    expect(result.translations[2]).toEqual({
      from: 6.8,
      to: 8.915,
      content: "哪怕尾部碎片也很重要。"
    });
    expect(result.items[2].from - EIGHT_EVENTS[6].startMs / 1000).toBe(0);
    expect(result.items[2].to - EIGHT_EVENTS[7].endMs / 1000).toBe(0);
  });

  it("整块彻底解析失败且补译亦异常时，finalizeAiCues 整块降级为 mergeSubtitlesByRule，绝不抛错中断", async () => {
    const finalized = await finalizeAiCues([], EIGHT_EVENTS, {
      sourceLang: "en",
      fallbackToOriginal: false,
      translateFallbackLines: async () => {
        throw new Error("fallback llm failed");
      }
    });

    expect(finalized.items).toEqual([
      {
        from: 0.125,
        to: 6.235,
        content: "When we design a subtitle protocol, every index must stay strictly aligned."
      },
      {
        from: 6.8,
        to: 8.915,
        content: "Even tail fragments matter."
      }
    ]);
    expect(finalized.translations).toEqual([
      { from: 0.125, to: 6.235, content: "" },
      { from: 6.8, to: 8.915, content: "" }
    ]);
  });

  it("buildBoundaryTranslateMessages 支持注入可选 title / description / summary / glossary 上下文", () => {
    const messages = buildBoundaryTranslateMessages(EIGHT_EVENTS.slice(0, 2), "zh", {
      title: "Compiler Optimization Talk",
      description: "Deep dive into SSA",
      summary: "Explains loop invariant code motion",
      glossary: { SSA: "静态单赋值", LICM: "循环不变代码外提" }
    });

    expect(messages[0].role).toBe("system");
    expect(messages[0].content).toContain("<= 15 词");
    expect(messages[0].content).toContain("<= 30 字");
    expect(messages[0].content).toContain("视频标题：Compiler Optimization Talk");
    expect(messages[0].content).toContain("视频简介：Deep dive into SSA");
    expect(messages[0].content).toContain("内容摘要：Explains loop invariant code motion");
    expect(messages[0].content).toContain("SSA -> 静态单赋值");
    expect(messages[0].content).toContain("LICM -> 循环不变代码外提");
  });

  it("parseCcTranslationMap 与 mapBoundaryGroupsToCues 在缺少 translation 字段时回落读取 text，显式空 translation 不误回落", () => {
    const ccMap = parseCcTranslationMap(
      [
        { id: "0", translation: "第一句" },
        { id: "1", text: "第二句" },
        { id: "2", translation: "", text: "不应误取原文" }
      ],
      3
    );
    expect(ccMap.get(0)).toBe("第一句");
    expect(ccMap.get(1)).toBe("第二句");
    expect(ccMap.has(2)).toBe(false);

    const cues = mapBoundaryGroupsToCues(
      {
        groups: [
          { ids: ["0", "1"], text: "合并译文" },
          { ids: ["2"], text: "original text", translation: "" }
        ]
      },
      EIGHT_EVENTS.slice(0, 3),
      "en"
    );
    expect(cues[0]?.translation).toBe("合并译文");
    expect(cues[1]?.translation).toBe("");
  });

  it("finalizeAiCues 遇到连续条目时间戳轻微重叠时应钳制起点并保留已有 AI 译文，而非截断丢弃后续译文", async () => {
    const overlappingEvents = [
      { text: "First line.", startMs: 150_000, endMs: 153_000 },
      { text: "Overlapping second line.", startMs: 150_000, endMs: 155_000 },
      { text: "Third line.", startMs: 156_000, endMs: 159_000 }
    ];
    const cues = [
      { startIndex: 0, endIndex: 0, from: 150, to: 153, text: "First line.", translation: "第一句。" },
      { startIndex: 1, endIndex: 1, from: 150, to: 155, text: "Overlapping second line.", translation: "第二句重叠。" },
      { startIndex: 2, endIndex: 2, from: 156, to: 159, text: "Third line.", translation: "第三句。" }
    ];

    const finalized = await finalizeAiCues(cues, overlappingEvents, {
      sourceLang: "en",
      fallbackToOriginal: false
    });

    expect(finalized.translations.map((item) => item.content)).toEqual([
      "第一句。",
      "第二句重叠。",
      "第三句。"
    ]);
    expect(finalized.translations[1]!.from).toBeGreaterThanOrEqual(finalized.translations[0]!.to);
    expect(finalized.translations[1]!.to).toBeGreaterThan(finalized.translations[1]!.from);
  });
});

describe("Issue #224: 硬切组信号编码、事件上限分块与超长合组确定性二次拆分护栏", () => {
  it("formatBoundaryEvents 对句末标点与 >=500ms 静音停顿标记 breakAfter，保护缩写且不标末条", () => {
    const encoded = formatBoundaryEvents([
      { text: "Dr.", startMs: 0, endMs: 400 },
      { text: "Smith spoke clearly.", startMs: 450, endMs: 1800 },
      { text: "Next pause clause", startMs: 1900, endMs: 3000 },
      { text: "after long breath", startMs: 3600, endMs: 4800 }
    ]);

    expect(encoded).toEqual([
      { id: "0", text: "Dr.", pauseMs: 50 },
      { id: "1", text: "Smith spoke clearly.", pauseMs: 100, breakAfter: true },
      { id: "2", text: "Next pause clause", pauseMs: 600, breakAfter: true },
      { id: "3", text: "after long breath" }
    ]);
  });

  it("splitEventsIntoAiChunks 支持 maxChunkEvents 事件条数硬上限与 softPauseMs 提前封块", () => {
    const events: AtomicSubtitleEvent[] = Array.from({ length: 12 }, (_, idx) => ({
      text: `w${idx}`,
      startMs: idx * 600 + (idx >= 5 ? 600 : 0),
      endMs: idx * 600 + 500 + (idx >= 5 ? 600 : 0)
    }));

    const chunks = splitEventsIntoAiChunks(events, {
      maxChunkChars: 1000,
      maxChunkEvents: 6,
      softPauseMs: 500
    });

    expect(chunks.map((chunk) => chunk.length)).toEqual([5, 6, 1]);
    expect(chunks.flat()).toEqual(events);
  });

  it("buildBoundaryTranslateMessages 强化 breakAfter 硬切组与禁止单组多句吞并规则", () => {
    const messages = buildBoundaryTranslateMessages(
      [
        { text: "First sentence.", startMs: 0, endMs: 2000 },
        { text: "Second sentence.", startMs: 2600, endMs: 4500 }
      ],
      "zh",
      undefined,
      { omitTextField: true }
    );

    expect(messages[0].content).toContain('"breakAfter": true');
    expect(messages[0].content).toContain("严禁跨过");
    expect(messages[0].content).toContain("严禁在同一个 group 中合并两个及以上完整句子");
    expect(JSON.parse(String(messages[1].content))).toEqual([
      { id: "0", text: "First sentence.", pauseMs: 600, breakAfter: true },
      { id: "1", text: "Second sentence." }
    ]);
  });

  it("超长多句合组优先精确对齐底层句末标点事件边界，保护缩写/小数/域名不误拆", () => {
    const events: AtomicSubtitleEvent[] = [
      { text: "Dr. Smith visited", startMs: 0, endMs: 1800 },
      { text: "example.com for v2.0 specs.", startMs: 1850, endMs: 4200 },
      { text: "It cost $3.14 today!", startMs: 4500, endMs: 7900 },
      { text: "Then he wrapped up.", startMs: 8300, endMs: 11200 }
    ];
    const cue = {
      startIndex: 0,
      endIndex: 3,
      from: 0,
      to: 11.2,
      text: "Dr. Smith visited example.com for v2.0 specs. It cost $3.14 today! Then he wrapped up.",
      translation:
        "Dr. Smith visited example.com for v2.0 specs. It cost $3.14 today! Then he wrapped up the entire session cleanly."
    };

    const split = splitOversizedBoundaryCue(cue, events, { sourceLang: "en" });

    expect(split).toHaveLength(3);
    expect(split.map((item) => item.translation)).toEqual([
      "Dr. Smith visited example.com for v2.0 specs.",
      "It cost $3.14 today!",
      "Then he wrapped up the entire session cleanly."
    ]);
    expect(split.map((item) => [item.from, item.to])).toEqual([
      [0, 4.2],
      [4.5, 7.9],
      [8.3, 11.2]
    ]);
    expect(split.map((item) => item.subIndex)).toEqual([0, 1, 2]);
  });

  it("无标点超长合组优先对齐显著静音间隙；零停顿无锚点时按有效字符权重比例分配起止时间", () => {
    const pausedEvents: AtomicSubtitleEvent[] = [
      { text: "part a1", startMs: 0, endMs: 2000 },
      { text: "part a2", startMs: 2050, endMs: 4000 },
      { text: "part b1", startMs: 4800, endMs: 6800 },
      { text: "part b2", startMs: 6850, endMs: 8800 }
    ];
    const pausedSplit = splitOversizedBoundaryCue(
      {
        startIndex: 0,
        endIndex: 3,
        from: 0,
        to: 8.8,
        text: "part a1 part a2 part b1 part b2",
        translation: "前半段在这里说完。后半段在长停顿后继续展开。"
      },
      pausedEvents,
      { sourceLang: "en" }
    );
    expect(pausedSplit.map((item) => [item.from, item.to])).toEqual([
      [0, 4],
      [4.8, 8.8]
    ]);

    const flatEvents: AtomicSubtitleEvent[] = [
      { text: "continuous stream one", startMs: 0, endMs: 4000 },
      { text: "continuous stream two", startMs: 4000, endMs: 8000 },
      { text: "continuous stream three", startMs: 8000, endMs: 12000 }
    ];
    const weightedSplit = splitOversizedBoundaryCue(
      {
        startIndex: 0,
        endIndex: 2,
        from: 0,
        to: 12,
        text: "continuous stream one continuous stream two continuous stream three",
        translation: "十个汉字构成的第一句。三十个汉字组成的第二句用来拉大权重占比并验证线性时间比例切分。"
      },
      flatEvents,
      { sourceLang: "en" }
    );
    expect(weightedSplit).toHaveLength(2);
    const [firstWeighted, secondWeighted] = weightedSplit;
    expect(firstWeighted?.from).toBe(0);
    expect(secondWeighted?.to).toBe(12);
    expect(firstWeighted?.to).toBe(secondWeighted?.from);
    expect(firstWeighted?.to).toBe(3);
  });

  it("超长合组经 finalizeAiCues 拆分后，文摘双语对齐与 SRT / VTT / TXT 导出逐句贴合且无重复长段落", async () => {
    const events: AtomicSubtitleEvent[] = [
      { text: "First sentence of the talk.", startMs: 0, endMs: 4000 },
      { text: "Second sentence explains caching.", startMs: 4200, endMs: 8400 },
      { text: "Third sentence wraps up.", startMs: 8600, endMs: 12600 }
    ];
    const primaryItems = events.map((ev) => ({
      from: ev.startMs / 1000,
      to: ev.endMs / 1000,
      content: ev.text
    }));

    const finalized = await finalizeAiCues(
      [
        {
          startIndex: 0,
          endIndex: 2,
          from: 0,
          to: 12.6,
          text: events.map((e) => e.text).join(" "),
          translation:
            "这是演讲的第一句完整内容。第二句详细解释了缓存隔离机制。第三句对全部要点做了收尾总结。"
        }
      ],
      events,
      { sourceLang: "en", fallbackToOriginal: false }
    );

    expect(finalized.translations).toHaveLength(3);
    const alignment = buildSecondaryAlignment(finalized.translations);
    const alignedPerLine = primaryItems.map((item) => alignment.query(item));
    expect(alignedPerLine).toEqual([
      "这是演讲的第一句完整内容。",
      "第二句详细解释了缓存隔离机制。",
      "第三句对全部要点做了收尾总结。"
    ]);

    const secondaryFor = (item: { from?: unknown; to?: unknown }) =>
      alignment.query({ from: Number(item.from) || 0, to: Number(item.to) || 0 });
    const srt = buildSrt(primaryItems, secondaryFor);
    const vtt = buildVtt(primaryItems, secondaryFor);
    const txt = buildTxt(primaryItems, { includeTimestampInBody: false }, secondaryFor);

    expect(srt).toContain("First sentence of the talk.\n这是演讲的第一句完整内容。");
    expect(srt).not.toContain("这是演讲的第一句完整内容。第二句详细解释了缓存隔离机制。");
    expect(vtt).toContain("Second sentence explains caching.\n第二句详细解释了缓存隔离机制。");
    expect(txt).toContain("Third sentence wraps up.\n  第三句对全部要点做了收尾总结。");
  });
});
