import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState, makeSubtitleBody } from "../setup.js";
import { installChromeHost, type ChromeHost } from "../helpers/chrome-host.js";
import type { ProviderRequest } from "@biliscript/core/ai/types";

let mod: typeof import("../../apps/extension/src/ai/analysis.js");
let jsonRepairMod: typeof import("@biliscript/core/ai/json-repair");
let cacheMod: typeof import("../../apps/extension/src/subtitle/cache.js");
let storage: ChromeHost;

import type { ChatCompletionInput } from "../../apps/extension/src/ai/completion.js";

async function loadOffscreenRelay() {
  return (await import("../../apps/extension/src/core/provider-http-offscreen.js")).offscreenProviderHttp;
}

async function importModules() {
  vi.resetModules();
  resetModuleState();
  storage = installChromeHost();
  mod = await import("../../apps/extension/src/ai/analysis.js");
  cacheMod = await import("../../apps/extension/src/subtitle/cache.js");
  jsonRepairMod = await import("@biliscript/core/ai/json-repair");
}

beforeEach(async () => {
  await importModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeProvider() {
  return { baseUrl: "https://api.example.com/v1", model: "test-model", apiKey: "sk-test" };
}

function makeContext(overrides = {}) {
  return {
    title: "测试视频",
    author: "UP 主甲",
    bvid: "BV1test",
    cid: "123",
    selectedSubtitleId: "sub-1",
    subtitleLang: "zh-CN",
    videoDuration: 300,
    ...overrides
  };
}

function emitTokens(input: Pick<ChatCompletionInput, "onEvent">, text: string, step = 7): void {
  for (let i = 0; i < text.length; i += step) {
    input.onEvent?.({ type: "token", data: text.slice(i, i + step) });
  }
}

function catalogChapters(user: string): { seconds: number; title: string }[] {
  const block = user.split("现成章节目录（来自视频章节/简介/评论，共")[1] || "";
  const out: { seconds: number; title: string }[] = [];
  for (const line of block.split("\n")) {
    const match = line.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(.+)$/);
    if (!match) continue;
    const seconds = match[3]
      ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
      : Number(match[1]) * 60 + Number(match[2]);
    out.push({ seconds, title: match[4].trim() });
  }
  return out;
}

function buildCompletionFake(
  { failedSegments = new Set<number>(), parts = null as Record<number, unknown> | null } = {}
) {
  const calls: ChatCompletionInput[] = [];
  const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
    calls.push(input);
    const system = input.messages[0]?.content || "";
    const user = input.messages.at(-1)?.content || "";
    const isRelay = system.includes("滑动状态卡接力分段扫描");
    const isGiven = system.includes("为给定的章节目录补写每章大意") || system.includes("已提供现成章节目录");
    const isOutlineSummaryOnly =
      system.includes("为给定的章节目录写总体简介") || system.includes("用户已提供密集章节目录");
    const isSummaryOnly = system.includes("根据各段内容概述") || system.includes("仅根据全片 L1 章节目录节点与最终主线状态卡");
    const rangeMatch = user.match(/第 (\d+) \/ (\d+) 段/);
    const index = rangeMatch ? Number(rangeMatch[1]) : 1;
    if (!isSummaryOnly && failedSegments.has(index)) {
      throw new Error(`HTTP 500: 段 ${index} 生成失败`);
    }
    if (parts) {
      const raw = parts[index] || parts[1];
      emitTokens(input, typeof raw === "string" ? raw : JSON.stringify(raw));
      return { done: true, finishReason: "stop" } as const;
    }
    const base = rangeMatch ? (index - 1) * 250 : 0;
    const relayState = isRelay
      ? {
          nextStateCard: {
            rollingSummary: `第 ${index} 段推进主线论点。`,
            openThreads: [`线索${index}`],
            confirmedEntities: [`术语${index}`]
          }
        }
      : {};
    const payload = isSummaryOnly
      ? { summary: "综合 L1 章节与最终状态卡得到的全片简介。" }
      : isOutlineSummaryOnly
      ? {
          summary: `第 ${index} 段概述。`,
          ...relayState
        }
      : isGiven
      ? {
          summary: `第 ${index} 段概述。`,
          chapters: catalogChapters(user).map((item) => ({
            title: item.title,
            timestampSeconds: item.seconds,
            summary: `摘要${item.seconds}`
          })),
          ...relayState
        }
      : {
          summary: `第 ${index} 段概述。`,
          chapters: [
            { title: `章${index}a`, timestampSeconds: base + 5, summary: "甲", ...(isRelay ? { keyEntities: [`实体${index}`] } : {}) },
            { title: `章${index}b`, timestampSeconds: base + 40, summary: "乙" }
          ],
          ...relayState
        };
    emitTokens(input, JSON.stringify(payload));
    return { done: true, finishReason: "stop" } as const;
  });
  return { chatCompletion, calls };
}

describe("validateAnalysis 越界丢弃与秒反推", () => {
  it("越上界/越下界（分段 minSeconds）的章节直接丢弃，显示时间戳从秒反推不采信模型字符串", () => {
    const parsed = {
      chapters: [
        { title: "早于下界", timestampSeconds: 5, summary: "前情回顾里开出来的章" },
        { title: "合法章", timestampSeconds: 100, timestamp: "完全瞎写的字符串", summary: "内容" },
        { title: "越上界", timestampSeconds: 9999, summary: "编造" },
        { title: "", timestampSeconds: 150, summary: "无标题丢弃" }
      ],
      keyQuotes: [
        { quote: "旧版金句字段", timestampSeconds: 150 }
      ]
    };
    const result = mod.validateAnalysis(parsed, 200, 10);

    expect(result.chapters.map((c) => c.title)).toEqual(["合法章"]);
    expect(result.chapters[0]).toEqual({ from: 100, to: 200, title: "合法章", summary: "内容" });
    expect(Object.keys(result.chapters[0]).sort()).toEqual(["from", "summary", "title", "to"]);
    expect(result).not.toHaveProperty("quotes");
  });

  it("章界 to = 下一章 from，末章 to = maxTimestampSeconds；输出按 from 升序", () => {
    const result = mod.validateAnalysis(
      {
        chapters: [
          { title: "B", timestampSeconds: 120, summary: "" },
          { title: "A", timestampSeconds: 10, summary: "" }
        ]
      },
      300
    );
    expect(result.chapters).toEqual([
      { from: 10, to: 120, title: "A", summary: "" },
      { from: 120, to: 300, title: "B", summary: "" }
    ]);
  });

  it("秒数取整、字符串秒数与上限裁剪；章节正文上限 4000 字；空/畸形输入返回空产物", () => {
    const chapters = Array.from({ length: 120 }, (_, i) => ({ title: `章${i}`, timestampSeconds: i + 1 }));
    const result = mod.validateAnalysis({ chapters, keyQuotes: [{ quote: "旧金句", timestampSeconds: 1 }] }, 1000);
    expect(result.chapters).toHaveLength(100);
    expect(result).not.toHaveProperty("quotes");

    const chapters2 = [{ title: "小数秒", timestampSeconds: 10.9 }];
    expect(mod.validateAnalysis({ chapters: chapters2 }, 100).chapters[0].from).toBe(10);
    expect(mod.validateAnalysis({ chapters: [{ title: "字符串秒", timestampSeconds: "42" }] }, 100).chapters[0].from).toBe(42);
    const longSummary = mod.validateAnalysis(
      { chapters: [{ title: "长正文", timestampSeconds: 0, summary: "字".repeat(4500) }] },
      100
    ).chapters[0].summary;
    expect(longSummary).toHaveLength(4000);
    expect(mod.validateAnalysis(null, 100)).toEqual({ summary: "", chapters: [] });
    expect(mod.validateAnalysis({ chapters: "not-array", keyQuotes: 42 }, 100)).toEqual({ summary: "", chapters: [] });
    expect(mod.validateAnalysis({ chapters: [{ title: "NaN", timestampSeconds: "abc" }] }, 100).chapters).toEqual([]);
  });
});

describe("repairTruncatedJson 截断修复与 parseLooseJson 宽容解析", () => {
  it("截断在字符串中间 / 括号中间 / 逗号后，都能补齐保住已生成内容", () => {
    const expectParsed = (text: string) => {
      const parsed = JSON.parse(jsonRepairMod.repairTruncatedJson(text));
      expect(parsed.chapters).toHaveLength(2);
      expect(parsed.chapters[1].title).toBe("第二句");
    };
    expectParsed('{"chapters":[{"title":"第一句","timestampSeconds":1},{"title":"第二句');
    expectParsed('{"chapters":[{"title":"第一句","timestampSeconds":1},{"title":"第二句","timestampSeconds":2');
    expectParsed('{"chapters":[{"title":"第一句","timestampSeconds":1},{"title":"第二句","timestampSeconds":2},');
  });

  it("悬尾转义符被剥掉再补引号", () => {
    const repaired = jsonRepairMod.repairTruncatedJson('{"chapters":[{"title":"反斜杠结尾\\');
    expect(JSON.parse(repaired)).toEqual({ chapters: [{ title: "反斜杠结尾" }] });
  });

  it("parseLooseJson 容忍围栏 / 前后赘语 / 尾逗号；截断时升级到 repairTruncatedJson", () => {
    const good = '{"chapters":[],"summary":""}';
    expect(jsonRepairMod.parseLooseJson("```json\n" + good + "\n```")).toEqual({ chapters: [], summary: "" });
    expect(jsonRepairMod.parseLooseJson("好的，这是结果：" + good + "希望有帮助")).toEqual({ chapters: [], summary: "" });
    expect(jsonRepairMod.parseLooseJson('{"chapters":[{"title":"a","timestampSeconds":1,}],}')).toEqual({
      chapters: [{ title: "a", timestampSeconds: 1 }]
    });
    const truncated = jsonRepairMod.parseLooseJson('{"chapters":[{"title":"开场","timestampSeconds":0},{"title":"正题"') as {
      chapters: Array<{ title: string }>;
    };
    expect(truncated.chapters.map((c) => c.title)).toEqual(["开场", "正题"]);
  });

  it("彻底坏掉的 JSON 照常抛错（由调用方处理）", () => {
    expect(() => jsonRepairMod.parseLooseJson("完全不是 JSON")).toThrow();
  });
});

describe("双路径分派", () => {
  it("≤200k 单次路径：1 次调用、显式 retries:2、无 rangeNote，产物含章节与纯文本简介", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const body = makeSubtitleBody(50000);
    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: body }), thinkingLevel: "off" },
      { chatCompletion }
    );

    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(calls[0].retries).toBe(2);
    expect(calls[0].stream).toBe(true);
    expect(typeof calls[0].onEvent).toBe("function");
    expect(calls[0].thinkingLevel).toBe("off");
    expect(calls[0].http).toBe(await loadOffscreenRelay());
    expect(calls[0].messages[0].content).toContain("产出一份结构化概览：简介 + 章节");
    expect(calls[0].messages[0].content).not.toContain("keyQuotes");
    expect(calls[0].messages[0].content).toContain('"summary": "本次字幕的简介');
    const user = calls[0].messages.at(-1)!.content;
    expect(user).toContain("视频标题：测试视频");
    expect(user).toContain("UP 主：UP 主甲");
    expect(user).toContain("后段门槛：最后一个章节的时间戳必须晚于 3:45");
    expect(user).toContain("第 0 秒");
    expect(user).not.toContain("长视频切分后");
    expect(calls[0].maxTokens).toBeGreaterThanOrEqual(2048);

    expect(result.chapters.map((c) => c.title)).toEqual(["章1a", "章1b"]);
    expect(result.summary).toBe("第 1 段概述。");
    expect(result).not.toHaveProperty("quotes");
    expect(result.failedRanges).toBeUndefined();
  });

  it(">200k 状态卡接力分段路径：按窗串行接力（附前序状态卡与前情只读行），轻量收尾并固化 L1 缓存", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const body = makeSubtitleBody(210000);
    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: body }), thinkingLevel: "off" },
      { chatCompletion }
    );

    expect(chatCompletion).toHaveBeenCalledTimes(6);
    const segmentCalls = calls.filter(
      (call) => !call.messages[0]?.content.includes("仅根据全片 L1 章节目录节点与最终主线状态卡")
    );
    expect(segmentCalls).toHaveLength(5);
    expect(segmentCalls[0].messages[0].content).toContain("概括本章要点");
    expect(calls.at(-1)!.messages[0].content).toContain("简明扼要");
    expect(segmentCalls.every((c) => c.retries === undefined)).toBe(true);
    expect(calls.every((c) => c.stream === true && typeof c.onEvent === "function")).toBe(true);
    expect(calls.every((c) => c.thinkingLevel === "off")).toBe(true);
    const offscreenRelay = await loadOffscreenRelay();
    expect(calls.every((c) => c.http === offscreenRelay)).toBe(true);

    const firstUser = calls.find((c) => c.messages.at(-1)!.content.includes("第 1 / 5 段"))!.messages.at(-1)!.content;
    expect(firstUser).toContain("滑动状态接力扫描的第 1 / 5 段");
    expect(firstUser).toContain("#0 [0:00]");
    expect(firstUser).not.toContain("前序状态卡");
    expect(firstUser).not.toContain("前情只读字幕");

    const secondUser = calls.find((c) => c.messages.at(-1)!.content.includes("第 2 / 5 段"))!.messages.at(-1)!.content;
    expect(secondUser).toContain("前序状态卡");
    expect(secondUser).toContain("第 1 段推进主线论点");
    expect(secondUser).toContain("前情只读字幕（仅供理解承接，禁止开章或引用）：");
    expect(secondUser).toContain("本段字幕（格式 #行号 [时间戳] 原文）：");

    expect(result.summary).toBe("综合 L1 章节与最终状态卡得到的全片简介。");
    expect(result.chapters.map((c) => c.title)).toEqual([
      "章1a", "章1b", "章2a", "章2b", "章3a", "章3b", "章4a", "章4b", "章5a", "章5b"
    ]);
    expect(result.chapters[0].from).toBe(5);
    expect(result).not.toHaveProperty("quotes");
    expect(result.failedRanges).toBeUndefined();
    const { defaultSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const l1Artifacts = (await defaultSubtitleIdbStore.listAllAiArtifacts()).filter(
      (a) => a.family === "biliscript_lvs_l1_index_"
    );
    expect(l1Artifacts).toHaveLength(1);
    expect([...storage.map.keys()].filter((k) => k.startsWith("biliscript_lvs_l1_index_"))).toHaveLength(0);
  });

  it("分段路径每段先落盘（biliscript_lvs_analysis_ 族 + 段序号），再次生成只补未落盘段", async () => {
    const { chatCompletion } = buildCompletionFake();
    const context = makeContext({ subtitleBody: makeSubtitleBody(210000) });
    await mod.runOverviewAnalysis({ provider: makeProvider(), context, forceRefresh: true }, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(6);

    const { defaultSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const segKeys = (await defaultSubtitleIdbStore.listAllAiArtifacts())
      .filter((a) => a.family === "biliscript_lvs_analysis_" && a.key.startsWith("biliscript_lvs_analysis_BV1test_123_"))
      .map((a) => a.key);
    expect(segKeys).toHaveLength(5);
    const segmentIndexOf = (key: string) => {
      const match = key.match(/^biliscript_lvs_analysis_BV1test_123_id_sub-1_(\d+)_/);
      return match ? Number(match[1]) : NaN;
    };
    expect(segKeys.map(segmentIndexOf).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]);
    expect(segKeys.every((key) => key.endsWith("_v2"))).toBe(true);

    const seg2Key = segKeys.find((key) => segmentIndexOf(key) === 2);
    await defaultSubtitleIdbStore.deleteAiArtifact(seg2Key as string);
    chatCompletion.mockClear();
    await mod.runOverviewAnalysis({ provider: makeProvider(), context, forceRefresh: true }, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(2);
    expect(chatCompletion.mock.calls[0][0].messages.at(-1)!.content).toContain("第 2 / 5 段");
  });
});

describe("扩展阅读概览", () => {
  const subtitleBody = [
    { from: 0, to: 5, content: "第一句" },
    { from: 5, to: 10, content: "第二句" },
    { from: 10, to: 15, content: "的后半句" }
  ];
  const chapter = { title: "演进", timestampSeconds: 0, summary: "**起点**\n\n- 2021 立项：试验\n> [0:05] 第二句" };
  const payload = {
    hasConclusion: true,
    summary: "结论。",
    chapters: [chapter],
    keyQuotes: [{ quote: "旧版金句字段", timestampSeconds: 5 }]
  };

  it("一次请求保留多样式章节正文与结论，旧 keyQuotes 字段被忽略；关闭简介时裁剪掉结论并保留章节", async () => {
    const context = makeContext({ subtitleBody });
    const { chatCompletion } = buildCompletionFake({ parts: { 1: payload } });
    const result = await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(result.hasConclusion).toBe(true);
    expect(result.chapters[0].summary).toBe(chapter.summary);
    expect(result).not.toHaveProperty("quotes");

    const chaptersOnly = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context, sections: { summary: false, chapters: true }, forceRefresh: true },
      { chatCompletion }
    );
    expect(chatCompletion).toHaveBeenCalledTimes(2);
    expect(chaptersOnly).toMatchObject({ summary: "" });
    expect(chaptersOnly).not.toHaveProperty("hasConclusion");
    expect(chaptersOnly.chapters).toEqual(result.chapters);
    expect(chaptersOnly).not.toHaveProperty("quotes");
  });

  it("仅开章节时仍逐章预览，忽略模型额外返回的简介与结论", async () => {
    const context = makeContext({ subtitleBody });
    const { chatCompletion } = buildCompletionFake({ parts: { 1: payload } });
    const onSummaryDelta = vi.fn();
    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context, sections: { summary: false, chapters: true } },
      { chatCompletion, onSummaryDelta }
    );
    expect(onSummaryDelta.mock.calls).toEqual([["", false, { chapter: result.chapters[0] }]]);
    expect(result).toMatchObject({ summary: "" });
    expect(result.chapters[0].summary).toBe(chapter.summary);
    expect(result).not.toHaveProperty("hasConclusion");
    expect(result).not.toHaveProperty("quotes");
  });

  it("分段收尾独立解析结论，重试复用已验证的分段", async () => {
    const context = makeContext({
      videoDuration: 1825,
      subtitleBody: [subtitleBody[0], { from: 1820, to: 1825, content: "末尾原话" }]
    });
    const { chatCompletion } = buildCompletionFake({ parts: {
      1: { hasConclusion: true, summary: "全片结论", chapters: [chapter] },
      2: {
        chapters: [{ title: "结果", timestampSeconds: 1820, summary: "结果正文" }]
      }
    } });
    const args = { provider: makeProvider(), context };
    const first = await mod.runOverviewAnalysis(args, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(3);
    expect(first.hasConclusion).toBe(true);
    expect(first.chapters[0].summary).toBe(chapter.summary);
    expect(first.chapters.map((c) => c.title)).toEqual(["演进", "结果"]);
    expect(first).not.toHaveProperty("quotes");
    const retry = await mod.runOverviewAnalysis({ ...args, forceRefresh: true }, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(4);
    expect(retry.chapters).toEqual(first.chapters);
  });

  it("刷新结果缺少章节正文时返回缺失标记，保留原概览及问答索引", async () => {
    const { readCachedClipOverviewArtifacts } = await import("../../apps/extension/src/ai/l1-chapter-index.js");
    const context = makeContext({ subtitleBody });
    const args = { provider: makeProvider(), context };
    const first = await mod.runOverviewAnalysis(args, buildCompletionFake({ parts: { 1: payload } }));
    const next = buildCompletionFake({ parts: { 1: { summary: "刷新稿", chapters: [{ ...chapter, summary: "" }] } } });
    const partial = await mod.runOverviewAnalysis({ ...args, forceRefresh: true, preserveComplete: true }, next);
    expect(partial.chapters[0].missingSummary).toBe(true);
    const cached = await mod.loadCachedOverviewAnalysis(context);
    expect(cached).toEqual(first);
    const artifacts = await readCachedClipOverviewArtifacts(context);
    expect(artifacts.l1Index?.globalSummary).toBe(first.summary);
  });
});

describe("概览链平台身份穿线", () => {
  it("单次路径与分段路径都把 provider 上的 presetId 原样交给 chatCompletion", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const provider = { ...makeProvider(), presetId: "opencodego" };

    await mod.runOverviewAnalysis(
      { provider, context: makeContext({ subtitleBody: makeSubtitleBody(1000) }), forceRefresh: true },
      { chatCompletion }
    );
    const singleCalls = calls.length;
    expect(singleCalls).toBeGreaterThan(0);

    await mod.runOverviewAnalysis(
      { provider, context: makeContext({ bvid: "BV1test2", subtitleBody: makeSubtitleBody(210000) }), forceRefresh: true },
      { chatCompletion }
    );
    expect(calls.length).toBeGreaterThan(singleCalls);

    for (const call of calls) {
      expect(call.provider.presetId).toBe("opencodego");
    }
  });
});

describe("概览整轮共用一个会话身份", () => {
  it("分段路径的并发多段调用拿到同一个 sessionId（且不改写调用方给的 provider）", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const provider = { ...makeProvider(), presetId: "opencodego" };

    await mod.runOverviewAnalysis(
      { provider, context: makeContext({ subtitleBody: makeSubtitleBody(210000) }), forceRefresh: true },
      { chatCompletion }
    );

    expect(calls.length).toBeGreaterThan(1);
    const identities = calls.map((call) => call.provider.sessionId);
    expect(identities[0]).toBeTruthy();
    expect(new Set(identities).size).toBe(1);
    expect(provider).not.toHaveProperty("sessionId");
  });
});

describe("空正文重试", () => {
  it("首次调用空正文 → 加倍 max_tokens 重试一次并正常解析", async () => {
    const calls: ChatCompletionInput[] = [];
    const good = JSON.stringify({
      summary: "概述。",
      chapters: [{ title: "章1", timestampSeconds: 5, summary: "甲" }]
    });
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      calls.push(input);
      if (calls.length === 1) {
        input.onEvent?.({ type: "reasoning", data: "把预算花在思考上" });
        return { done: true, finishReason: "stop" } as const;
      }
      emitTokens(input, good);
      return { done: true, finishReason: "stop" } as const;
    });
    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
      { chatCompletion }
    );

    expect(chatCompletion).toHaveBeenCalledTimes(2);
    expect(calls[1].maxTokens).toBe(calls[0].maxTokens! * 2);
    expect(calls[1].messages).toEqual(calls[0].messages);
    expect(result.summary).toBe("概述。");
    expect(result.chapters.map((c) => c.title)).toEqual(["章1"]);
  });

  it("返回值里的正文不算数（流式只认 token 事件聚合）", async () => {
    const chatCompletion = vi.fn(async () =>
      JSON.stringify({ summary: "返回值", chapters: [{ title: "返回值里的章", timestampSeconds: 5 }] })
    );
    await expect(
      mod.runOverviewAnalysis(
        { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
        { chatCompletion }
      )
    ).rejects.toThrow(/模型没有返回正文/);
    expect(chatCompletion).toHaveBeenCalledTimes(2);
  });

  it("重试后仍空正文 → 抛可读错误，而不是「Unexpected end of JSON input」", async () => {
    const chatCompletion = vi.fn(async () => ({ done: true, finishReason: "stop" }) as const);
    await expect(
      mod.runOverviewAnalysis(
        { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
        { chatCompletion }
      )
    ).rejects.toThrow(/模型没有返回正文/);
    expect(chatCompletion).toHaveBeenCalledTimes(2);
  });
});

describe("截断重跑", () => {
  const GOOD = JSON.stringify({
    summary: "概述。",
    chapters: [{ title: "章1", timestampSeconds: 5, summary: "甲" }]
  });

  it("首发截断 → 加倍预算重跑一次，取重跑结果（首发半截正文作废，不拼接）", async () => {
    const calls: ChatCompletionInput[] = [];
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      calls.push(input);
      if (calls.length === 1) {
        emitTokens(input, '{"chapters":[{"title":"半截","timestampSeconds":5}],"summary":');
        return { done: true, finishReason: "length" } as const;
      }
      emitTokens(input, GOOD);
      return { done: true, finishReason: "stop" } as const;
    });

    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
      { chatCompletion }
    );

    expect(chatCompletion).toHaveBeenCalledTimes(2);
    expect(calls[1].maxTokens).toBe(calls[0].maxTokens! * 2);
    expect(calls[1].messages).toEqual(calls[0].messages);
    expect(result.chapters.map((c) => c.title)).toEqual(["章1"]);
  });

  it("finish_reason=stop（正常收尾）→ 不重跑", async () => {
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      emitTokens(input, GOOD);
      return { done: true, finishReason: "stop" } as const;
    });

    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
      { chatCompletion }
    );

    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(result.chapters.map((c) => c.title)).toEqual(["章1"]);
  });

  it("平台学到的上限已到顶 → 不重跑（加倍请求会与首发完全相同，白花一次调用）", async () => {
    const learned = await import("@biliscript/core/ai/output-budget");
    learned.noteLearnedMaxTokens({ baseUrl: "https://api.example.com/v1", model: "test-model" }, 8192);
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      emitTokens(input, GOOD);
      return { done: true, finishReason: "length" } as const;
    });

    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
      { chatCompletion }
    );

    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(result.chapters.map((c) => c.title)).toEqual(["章1"]);
  });
});

describe("流式聚合与 onStreamReset", () => {
  it("正文来自多次 token 事件的拼接（分片切开 JSON 也能解析）", async () => {
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      emitTokens(input, JSON.stringify({ summary: "概述", chapters: [{ title: "章1", timestampSeconds: 5 }] }), 1);
      return { done: true, finishReason: "stop" } as const;
    });
    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
      { chatCompletion }
    );
    expect(result.chapters.map((c) => c.title)).toEqual(["章1"]);
  });

  it("读流中断重试：onStreamReset 清零已聚合正文，两代流不得拼接成重复文本", async () => {
    const stale = JSON.stringify({ summary: "旧摘要", chapters: [{ title: "旧代章", timestampSeconds: 5 }] });
    const fresh = JSON.stringify({
      chapters: [{ title: "新代章", timestampSeconds: 5, summary: "章节摘要" }],
      summary: '新"概览\\'
    });
    const calls: ChatCompletionInput[] = [];
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      calls.push(input);
      emitTokens(input, stale, 5);
      input.onStreamReset?.();
      emitTokens(input, fresh.replace("概", "\\u6982"), 1);
      return { done: true, finishReason: "stop" } as const;
    });
    const onSummaryDelta = vi.fn<(text: string, reset?: boolean) => void>();
    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
      { chatCompletion, onSummaryDelta }
    );

    expect(onSummaryDelta).toHaveBeenCalledWith(
      "",
      true,
      expect.objectContaining({ chapter: expect.objectContaining({ title: "新代章" }) })
    );
    expect(onSummaryDelta.mock.calls.map(([text]) => text).join("")).toBe('旧摘要新"概览\\');
    expect(typeof calls[0].onStreamReset).toBe("function");
    expect(result.chapters.map((c) => c.title)).toEqual(["新代章"]);
    expect(result).not.toHaveProperty("quotes");
  });
});

describe("部分失败降级", () => {
  it("分段路径单段失败：跳过该段出部分结果，failedRanges 记录段区间", async () => {
    const { chatCompletion } = buildCompletionFake({ failedSegments: new Set([2]) });
    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(210000) }) },
      { chatCompletion }
    );

    expect(result.chapters.map((c) => c.title)).toEqual([
      "章1a", "章1b", "章3a", "章3b", "章4a", "章4b", "章5a", "章5b"
    ]);
    expect(result.failedRanges).toEqual([{ from: 250, to: 500 }]);
    const { defaultSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const allArtifacts = await defaultSubtitleIdbStore.listAllAiArtifacts();
    const finalRecords = allArtifacts.filter((a) => a.family === "biliscript_lvs_analysis_final_");
    expect(finalRecords).toHaveLength(1);
    expect((finalRecords[0].payload as { failedRanges?: unknown }).failedRanges).toEqual([{ from: 250, to: 500 }]);
    const segRecords = allArtifacts.filter(
      (a) => a.family === "biliscript_lvs_analysis_" && a.key.startsWith("biliscript_lvs_analysis_BV1test_123_")
    );
    expect(segRecords).toHaveLength(4);
  });

  it("全片简介归并失败：保留章节；重试复用分段缓存，只重发简介请求", async () => {
    const base = buildCompletionFake();
    let failSummary = true;
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      if (input.messages[0]?.content.includes("仅根据全片 L1 章节目录节点与最终主线状态卡")) {
        if (failSummary) throw new Error("简介归并失败");
        emitTokens(input, JSON.stringify({ summary: "重试后得到的全片简介。" }));
        return { done: true, finishReason: "stop" } as const;
      }
      return base.chatCompletion(input);
    });
    const context = makeContext({ subtitleBody: makeSubtitleBody(210000) });
    const first = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context },
      { chatCompletion }
    );

    expect(first.summary).toBe("");
    expect(first.summaryFailed).toBe(true);
    expect(first.chapters.length).toBeGreaterThan(0);
    expect(first).not.toHaveProperty("quotes");
    expect(chatCompletion).toHaveBeenCalledTimes(6);

    failSummary = false;
    chatCompletion.mockClear();
    const retry = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context, forceRefresh: true },
      { chatCompletion }
    );
    expect(retry.summary).toBe("重试后得到的全片简介。");
    expect(retry.summaryFailed).toBe(false);
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(chatCompletion.mock.calls[0][0].messages[0]?.content).toContain("仅根据全片 L1 章节目录节点与最终主线状态卡");
  });

  it("分段路径全军覆没：抛第一个真实错误，不落任何缓存", async () => {
    const { chatCompletion } = buildCompletionFake({ failedSegments: new Set([1, 2, 3, 4, 5]) });
    await expect(
      mod.runOverviewAnalysis(
        { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(210000) }) },
        { chatCompletion }
      )
    ).rejects.toThrow("段 1 生成失败");
    expect(storage.map.size).toBe(0);
  });

  it("单次路径失败：抛错由调用方处理，不落缓存", async () => {
    const chatCompletion = vi.fn(async () => {
      throw new Error("HTTP 401: key 无效");
    });
    await expect(
      mod.runOverviewAnalysis(
        { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
        { chatCompletion }
      )
    ).rejects.toThrow("HTTP 401");
    expect(storage.map.size).toBe(0);
  });

  it("模型产出全被校验丢弃（空产物）：抛空产物错误", async () => {
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      emitTokens(input, JSON.stringify({ summary: "", chapters: [] }));
      return { done: true, finishReason: "stop" } as const;
    });
    await expect(
      mod.runOverviewAnalysis(
        { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
        { chatCompletion }
      )
    ).rejects.toThrow("模型没有产出有效的简介或章节");
  });

  it("无字幕：直接抛错，不发起调用", async () => {
    const chatCompletion = vi.fn();
    await expect(
      mod.runOverviewAnalysis({ provider: makeProvider(), context: makeContext({ subtitleBody: [] }) }, { chatCompletion })
    ).rejects.toThrow("没有可用的字幕");
    expect(chatCompletion).not.toHaveBeenCalled();
  });
});

const MANUSCRIPT_CHAPTERS = [
  { from: 0, to: 100, title: "官方开场" },
  { from: 100, to: 300, title: "官方正题" }
];
const COMMENT_TIMELINE = "时间轴来啦：\n00:00 评论区开场\n01:40 评论区正题\n04:20 评论区收尾";

describe("分章来源：时间轴 > 官方章节 > AI 自由分章", () => {
  it("稀疏评论时间轴优先于官方章节：保留目录标题与边界，补总体简介和逐章说明", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const result = await mod.runOverviewAnalysis(
      {
        provider: makeProvider(),
        context: makeContext({
          subtitleBody: makeSubtitleBody(50000),
          chapters: MANUSCRIPT_CHAPTERS,
          hotComments: [{ uname: "UP", like: 999, message: COMMENT_TIMELINE }]
        })
      },
      { chatCompletion }
    );

    expect(chatCompletion).toHaveBeenCalledTimes(1);
    const system = calls[0].messages[0].content;
    const user = calls[0].messages.at(-1)!.content;
    expect(system).toContain("为给定的章节目录补写每章大意");
    expect(system).not.toContain("章节数量由你判断");
    expect(user).toContain("现成章节目录（来自视频章节/简介/评论，共 3 章）：");
    expect(user).toContain("0:00 评论区开场");
    expect(user).toContain("4:20 评论区收尾");
    expect(user).not.toContain("官方开场");
    expect(result.summary).toBe("第 1 段概述。");
    expect(result.chapters).toEqual([
      { from: 0, to: 100, title: "评论区开场", summary: "摘要0" },
      { from: 100, to: 260, title: "评论区正题", summary: "摘要100" },
      { from: 260, to: 300, title: "评论区收尾", summary: "摘要260" }
    ]);
    expect(result).not.toHaveProperty("quotes");
  });

  it("评论时间轴达到 10 章：即使模型硬写逐章说明也丢弃，总体简介保留", async () => {
    const denseTimeline = Array.from({ length: 10 }, (_, index) => {
      const seconds = index * 30;
      return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")} 第 ${index + 1} 章`;
    }).join("\n");
    const { chatCompletion } = buildCompletionFake({
      parts: {
        1: {
          summary: "密集时间轴的总体简介。",
          chapters: [
            { title: "模型自拟标题甲", timestampSeconds: 0, summary: "不该出现的说明甲" },
            { title: "模型自拟标题乙", timestampSeconds: 100, summary: "不该出现的说明乙" }
          ]
        }
      }
    });
    const result = await mod.runOverviewAnalysis(
      {
        provider: makeProvider(),
        context: makeContext({
          subtitleBody: makeSubtitleBody(50000),
          hotComments: [{ uname: "UP", like: 999, message: denseTimeline }]
        })
      },
      { chatCompletion }
    );

    expect(result.summary).toBe("密集时间轴的总体简介。");
    expect(result.chapters).toHaveLength(10);
    expect(result.chapters.every((chapter) => chapter.summary === "" && chapter.missingSummary === undefined)).toBe(true);
    expect(result.chapters.map((item) => item.summary).join("")).not.toContain("说明");
    expect(result).not.toHaveProperty("quotes");
  });

  it("只有官方章节（无时间轴）：标题与边界照抄稿件，且逐章补上简介（不再恒空串）", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const result = await mod.runOverviewAnalysis(
      {
        provider: makeProvider(),
        context: makeContext({ subtitleBody: makeSubtitleBody(50000), chapters: MANUSCRIPT_CHAPTERS })
      },
      { chatCompletion }
    );

    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(calls[0].messages[0].content).toContain("为给定的章节目录补写每章大意");
    const user = calls[0].messages.at(-1)!.content;
    expect(user).toContain("现成章节目录（来自视频章节/简介/评论，共 2 章）：");
    expect(user).toContain("0:00 官方开场");
    expect(result.chapters).toEqual([
      { from: 0, to: 100, title: "官方开场", summary: "摘要0" },
      { from: 100, to: 300, title: "官方正题", summary: "摘要100" }
    ]);
  });

  it("两者都无：AI 自由分章（整份分章提示词 + 后段门槛），章节来自模型", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
      { chatCompletion }
    );

    const system = calls[0].messages[0].content;
    const user = calls[0].messages.at(-1)!.content;
    expect(system).toContain("产出一份结构化概览：简介 + 章节");
    expect(system).not.toContain("为给定的章节目录补写每章大意");
    expect(user).toContain("后段门槛");
    expect(user).not.toContain("现成章节目录");
    expect(result.chapters).toEqual([
      { from: 5, to: 40, title: "章1a", summary: "甲" },
      { from: 40, to: 300, title: "章1b", summary: "乙" }
    ]);
  });

  it("给定章节 + 模型时间戳漂移：按最近时间戳 graft 简介，未对齐的章简介为空", async () => {
    const { chatCompletion } = buildCompletionFake({
      parts: {
        1: {
          chapters: [{ title: "模型自己写的标题", timestampSeconds: 3, summary: "漂移摘要" }]
        }
      }
    });
    const result = await mod.runOverviewAnalysis(
      {
        provider: makeProvider(),
        context: makeContext({ subtitleBody: makeSubtitleBody(50000), chapters: MANUSCRIPT_CHAPTERS })
      },
      { chatCompletion }
    );
    expect(result.chapters).toEqual([
      { from: 0, to: 100, title: "官方开场", summary: "漂移摘要" },
      { from: 100, to: 300, title: "官方正题", summary: "", missingSummary: true }
    ]);
  });

  it("给定章节 + 模型一个有效章节都没给：仍按给定清单产出（简介空并打缺章标），不抛空产物错误", async () => {
    const { chatCompletion } = buildCompletionFake({
      parts: { 1: { summary: "全片简介", chapters: [] } }
    });
    const result = await mod.runOverviewAnalysis(
      {
        provider: makeProvider(),
        context: makeContext({ subtitleBody: makeSubtitleBody(50000), chapters: MANUSCRIPT_CHAPTERS })
      },
      { chatCompletion }
    );
    expect(result.chapters).toEqual([
      { from: 0, to: 100, title: "官方开场", summary: "", missingSummary: true },
      { from: 100, to: 300, title: "官方正题", summary: "", missingSummary: true }
    ]);
  });

  it("字幕首行晚于 0:00 + 官方章节首章 0:00：目录权威优先，首章不被「字幕首行」下界丢弃", async () => {
    const body = [{ from: 2, to: 5, content: "开场白" }, ...makeSubtitleBody(50000).slice(1)];
    const { chatCompletion } = buildCompletionFake();
    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: body, chapters: MANUSCRIPT_CHAPTERS }) },
      { chatCompletion }
    );

    expect(result.chapters).toEqual([
      { from: 0, to: 100, title: "官方开场", summary: "摘要0" },
      { from: 100, to: 300, title: "官方正题", summary: "摘要100" }
    ]);
  });

  it("时间轴里混进越界时间戳：越界条目既不进提示词目录也不进产物（两者一致）", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const result = await mod.runOverviewAnalysis(
      {
        provider: makeProvider(),
        context: makeContext({
          subtitleBody: makeSubtitleBody(50000),
          videoDescription: "00:00 甲\n01:40 乙\n10:00 越界章"
        })
      },
      { chatCompletion }
    );
    const user = calls[0].messages.at(-1)!.content;
    expect(user).toContain("现成章节目录（来自视频章节/简介/评论，共 2 章）：");
    const catalogBlock = user.split("现成章节目录（来自视频章节/简介/评论，共")[1].split("按系统提示词的要求")[0];
    expect(catalogBlock).not.toContain("越界章");
    expect(result.chapters).toEqual([
      { from: 0, to: 100, title: "甲", summary: "摘要0" },
      { from: 100, to: 300, title: "乙", summary: "摘要100" }
    ]);
  });

  it("官方章节 + >200k 分段：每段都带给定目录，合并后章节取稿件、简介来自各段", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const chapters = [
      { from: 0, to: 250, title: "上半" },
      { from: 250, to: 550, title: "下半" }
    ];
    const result = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(210000), chapters }) },
      { chatCompletion }
    );

    expect(chatCompletion).toHaveBeenCalledTimes(6);
    const segmentCalls = calls.filter(
      (call) => !call.messages[0]?.content.includes("仅根据全片 L1 章节目录节点与最终主线状态卡")
    );
    expect(segmentCalls.every((call) => call.messages[0].content.includes("已提供现成章节目录"))).toBe(true);
    expect(
      segmentCalls.every((call) =>
        call.messages.at(-1)!.content.includes("现成章节目录（来自视频章节/简介/评论，共 2 章）：")
      )
    ).toBe(true);
    expect(result.chapters).toEqual([
      { from: 0, to: 250, title: "上半", summary: "摘要0" },
      { from: 250, to: 550, title: "下半", summary: "摘要250" }
    ]);
    expect(result).not.toHaveProperty("quotes");
  });
});

describe("缓存键与签名", () => {
  it("整份结果键 = biliscript_lvs_analysis_final_ + bvid_cid_轨道_签名；命中后不再调用模型", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const context = makeContext({ subtitleBody: makeSubtitleBody(50000) });
    const first = await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });

    const { defaultSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const finalKeys = (await defaultSubtitleIdbStore.listAllAiArtifacts())
      .filter((a) => a.family === "biliscript_lvs_analysis_final_")
      .map((a) => a.key);
    expect(finalKeys).toHaveLength(1);
    expect(finalKeys[0]).toMatch(/^biliscript_lvs_analysis_final_BV1test_123_id_sub-1_sig[0-9a-z]+_cm1_dm1_v2$/);
    const otherTrack = mod.buildAnalysisFinalCacheKey(makeContext({ selectedSubtitleId: "sub-2" }), "sigX");
    expect(otherTrack).not.toBe(finalKeys[0]);
    expect(otherTrack).toContain("id_sub-2");

    chatCompletion.mockClear();
    const second = await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });
    expect(chatCompletion).not.toHaveBeenCalled();
    expect(second).toEqual(first);
  });

  it("manuscript 全员无概括的缓存产物 = 坏缓存：视为 miss 重跑（不拿坏产物当命中）", async () => {
    const context = makeContext({ subtitleBody: makeSubtitleBody(50000), chapters: MANUSCRIPT_CHAPTERS });
    const emptyFake = buildCompletionFake({
      parts: { 1: { summary: "全片简介", chapters: [] } }
    });
    await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion: emptyFake.chatCompletion });

    const { chatCompletion } = buildCompletionFake();
    const second = await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(second.chapters).toEqual([
      { from: 0, to: 100, title: "官方开场", summary: "摘要0" },
      { from: 100, to: 300, title: "官方正题", summary: "摘要100" }
    ]);

    chatCompletion.mockClear();
    const third = await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });
    expect(chatCompletion).not.toHaveBeenCalled();
    expect(third).toEqual(second);
  });

  it("manuscript 局部缺章的旧缓存（无 missingSummary 字段）：命中不重跑，装载时补打缺章标", async () => {
    const context = makeContext({ subtitleBody: makeSubtitleBody(50000), chapters: MANUSCRIPT_CHAPTERS });
    const { chatCompletion } = buildCompletionFake({
      parts: {
        1: {
          chapters: [{ title: "官方开场", timestampSeconds: 3, summary: "漂移摘要" }]
        }
      }
    });
    await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });

    const { defaultSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const finalRec = (await defaultSubtitleIdbStore.listAllAiArtifacts()).find(
      (a) => a.family === "biliscript_lvs_analysis_final_"
    )!;
    const stored = finalRec.payload as { chapters: Record<string, unknown>[] };
    await defaultSubtitleIdbStore.putAiArtifact({
      key: finalRec.key,
      family: "biliscript_lvs_analysis_final_",
      bvid: finalRec.bvid,
      cid: finalRec.cid,
      payload: {
        ...stored,
        chapters: stored.chapters.map(({ missingSummary: _drop, ...chapter }) => chapter)
      }
    });

    chatCompletion.mockClear();
    const reloaded = await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });
    expect(chatCompletion).not.toHaveBeenCalled();
    expect(reloaded.chapters).toEqual([
      { from: 0, to: 100, title: "官方开场", summary: "漂移摘要" },
      { from: 100, to: 300, title: "官方正题", summary: "", missingSummary: true }
    ]);
  });

  it("换签名（字幕重抓，条数/时间戳变化）→ 键变 → miss 重跑", async () => {
    const { chatCompletion } = buildCompletionFake();
    const context = makeContext({ subtitleBody: makeSubtitleBody(50000) });
    await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });
    chatCompletion.mockClear();

    const refetched = makeContext({
      subtitleBody: [...makeSubtitleBody(50000), { from: 300, to: 305, content: "新补的结尾" }]
    });
    await mod.runOverviewAnalysis({ provider: makeProvider(), context: refetched }, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    const { defaultSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    expect(
      (await defaultSubtitleIdbStore.listAllAiArtifacts()).filter(
        (a) => a.family === "biliscript_lvs_analysis_final_"
      )
    ).toHaveLength(2);
  });

  it("buildSubtitleSignature：确定性、随来源/条数/首末时间戳/文本量变化", () => {
    const base = { lang: "zh-CN", subtitleId: "sub-1", body: makeSubtitleBody(3000) };
    const sig = cacheMod.buildSubtitleSignature(base);
    expect(sig).toBe(cacheMod.buildSubtitleSignature({ ...base }));
    expect(sig).toMatch(/^sig[0-9a-z]+$/);
    expect(cacheMod.buildSubtitleSignature({ ...base, subtitleId: "sub-2" })).not.toBe(sig);
    expect(cacheMod.buildSubtitleSignature({ ...base, body: makeSubtitleBody(3000, 500) })).not.toBe(sig);
    expect(cacheMod.buildSubtitleSignature({ ...base, body: [...base.body, { from: 20, to: 25, content: "x" }] })).not.toBe(sig);
    expect(cacheMod.buildSubtitleSignature({ ...base, body: makeSubtitleBody(3001) })).not.toBe(sig);
    expect(cacheMod.buildSubtitleSignature({ body: [] })).toBe(cacheMod.buildSubtitleSignature({ body: [] }));
  });

  it("分段缓存键 = 族前缀 + bvid_cid_轨道_段序号_签名（段产物随签名失效，不再「新键装旧段」）", async () => {
    const segmentCacheMod = await import("../../apps/extension/src/ai/segment-cache.js");
    const context = makeContext();
    const key = mod.buildAnalysisSegmentCacheKey({ context, segmentIndex: 3, signature: "sigA" });
    expect(key).toBe("biliscript_lvs_analysis_BV1test_123_id_sub-1_3_sigA");
    expect(
      mod.buildAnalysisSegmentCacheKey({ context, segmentIndex: 3, signature: "sigA", budgetScale: 0.5 })
    ).toBe(
      "biliscript_lvs_analysis_BV1test_123_id_sub-1_3_b50_sigA"
    );
    expect(mod.buildAnalysisSegmentCacheKey({ context, segmentIndex: 3, signature: "sigB" })).not.toBe(key);
    expect(segmentCacheMod.getSegmentSummaryKey({ bvid: "BV1test", cid: "123", subtitleId: "sub-1", segmentIndex: 3 })).toBe(
      "biliscript_lvs_summary_BV1test_123_id_sub-1_3"
    );
  });

  it("段缓存随签名失效：同轨同段数、正文变化（签名变）后段不复用，全部段重跑", async () => {
    const { chatCompletion } = buildCompletionFake();
    await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(210000) }) },
      { chatCompletion }
    );
    expect(chatCompletion).toHaveBeenCalledTimes(6);
    chatCompletion.mockClear();

    const refetched = makeContext({
      subtitleBody: [...makeSubtitleBody(210000), { from: 1050, to: 1055, content: "新补的结尾" }]
    });
    await mod.runOverviewAnalysis({ provider: makeProvider(), context: refetched }, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(6);
  });

  it("畸形接力段缓存（nextStateCard 残缺或 l1Chapters 含非对象）按未命中重算，不抛出 TypeError", async () => {
    const { chatCompletion } = buildCompletionFake();
    const context = makeContext({ subtitleBody: makeSubtitleBody(210000) });
    await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(6);

    const { defaultSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const allArtifacts = await defaultSubtitleIdbStore.listAllAiArtifacts();
    const finalRec = allArtifacts.find((a) => a.family === "biliscript_lvs_analysis_final_")!;
    const segRecs = allArtifacts
      .filter((a) => a.family === "biliscript_lvs_analysis_")
      .sort((a, b) => a.key.localeCompare(b.key));
    expect(segRecs.length).toBeGreaterThanOrEqual(2);

    await defaultSubtitleIdbStore.putAiArtifact({
      key: finalRec.key,
      family: finalRec.family,
      bvid: finalRec.bvid,
      cid: finalRec.cid,
      payload: {}
    });
    await defaultSubtitleIdbStore.putAiArtifact({
      key: segRecs[0].key,
      family: segRecs[0].family,
      bvid: segRecs[0].bvid,
      cid: segRecs[0].cid,
      payload: {
        ...(segRecs[0].payload as Record<string, unknown>),
        nextStateCard: {}
      }
    });
    await defaultSubtitleIdbStore.putAiArtifact({
      key: segRecs[1].key,
      family: segRecs[1].family,
      bvid: segRecs[1].bvid,
      cid: segRecs[1].cid,
      payload: {
        ...(segRecs[1].payload as Record<string, unknown>),
        l1Chapters: [null]
      }
    });

    chatCompletion.mockClear();
    const regenerated = await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });
    expect(regenerated.chapters.length).toBeGreaterThan(0);
    expect(chatCompletion).toHaveBeenCalledTimes(3);
  });
});

describe("promise 复用去重", () => {
  it("同视频生成中重复触发：共享同一进行中 promise，模型只调用一次", async () => {
    let release!: (value?: unknown) => void;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      await gate;
      emitTokens(
        input,
        JSON.stringify({
          summary: "概述。",
          chapters: [{ title: "章1", timestampSeconds: 5, summary: "甲" }]
        })
      );
      return { done: true, finishReason: "stop" } as const;
    });
    const context = makeContext({ subtitleBody: makeSubtitleBody(50000) });
    const args = { provider: makeProvider(), context };

    const p1 = mod.runOverviewAnalysis(args, { chatCompletion });
    const p2 = mod.runOverviewAnalysis(args, { chatCompletion });
    expect(p2).toBe(p1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(chatCompletion).toHaveBeenCalledTimes(1);

    release();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(chatCompletion).toHaveBeenCalledTimes(1);

    await expect(mod.runOverviewAnalysis(args, { chatCompletion })).resolves.toEqual(r1);
    expect(chatCompletion).toHaveBeenCalledTimes(1);
  });

  it("失败的生成 promise 落定后移除：下次触发可重试（清缓存重跑）", async () => {
    let calls = 0;
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      calls += 1;
      if (calls === 1) {
        throw new Error("第一次失败");
      }
      emitTokens(
        input,
        JSON.stringify({
          summary: "概述。",
          chapters: [{ title: "章1", timestampSeconds: 5 }]
        })
      );
      return { done: true, finishReason: "stop" } as const;
    });
    const args = { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) };
    await expect(mod.runOverviewAnalysis(args, { chatCompletion })).rejects.toThrow("第一次失败");
    const result = await mod.runOverviewAnalysis(args, { chatCompletion });
    expect(result.chapters).toHaveLength(1);
    expect(calls).toBe(2);
  });

  it("forceRefresh 不去重也不读整份缓存，但分段缓存仍复用", async () => {
    const { chatCompletion } = buildCompletionFake();
    const context = makeContext({ subtitleBody: makeSubtitleBody(50000) });
    await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });
    chatCompletion.mockClear();
    await mod.runOverviewAnalysis({ provider: makeProvider(), context, forceRefresh: true }, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(1);
  });
});

describe("成本护栏与进度", () => {
  function guardContext() {
    return makeContext({ subtitleBody: makeSubtitleBody(250000) });
  }

  it("分段路径预估 ≥5 次调用且注入 askCostGuard：拒绝时抛 cancelled 标记错误", async () => {
    const { chatCompletion } = buildCompletionFake();
    const askCostGuard = vi.fn(async (_message: string) => false);
    await expect(
      mod.runOverviewAnalysis({ provider: makeProvider(), context: guardContext() }, { chatCompletion, askCostGuard })
    ).rejects.toMatchObject({ cancelled: true });
    expect(askCostGuard).toHaveBeenCalledTimes(1);
    expect(askCostGuard.mock.calls[0][0]).toContain("可取消");
    expect(chatCompletion).not.toHaveBeenCalled();
  });

  it("askCostGuard 未注入：不阻塞直接生成（护栏 UI 接线由集成步骤负责）", async () => {
    const { chatCompletion } = buildCompletionFake();
    const result = await mod.runOverviewAnalysis({ provider: makeProvider(), context: guardContext() }, { chatCompletion });
    expect(result.chapters.length).toBeGreaterThan(0);
  });

  it("分段完成触发 onProgress（序号/百分比对齐 buildProgressNotice）", async () => {
    const { chatCompletion } = buildCompletionFake();
    const onProgress = vi.fn();
    await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(210000) }) },
      { chatCompletion, onProgress }
    );
    expect(onProgress.mock.calls.map(([n]) => n).sort()).toEqual([
      "正在整理第 1/5 段（20%）",
      "正在整理第 2/5 段（40%）",
      "正在整理第 3/5 段（60%）",
      "正在整理第 4/5 段（80%）",
      "正在整理第 5/5 段（100%）",
      "正在生成全片简介…"
    ]);
    expect(onProgress.mock.calls.every(([n]) => !String(n).startsWith("正在生成概览"))).toBe(true);
  });

  it("单发路径流式进度：正文有增量报字数、只有思考报思考态（1s 节流，不逐 token 推送）", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-24T12:00:00Z"));
    const notices: string[] = [];
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      input.onEvent?.({ type: "reasoning", data: "先想一想" });
      vi.advanceTimersByTime(1500);
      input.onEvent?.({ type: "reasoning", data: "再想一想" });
      vi.advanceTimersByTime(1500);
      emitTokens(input, JSON.stringify({ summary: "概述", chapters: [{ title: "章1", timestampSeconds: 5 }] }));
      return { done: true, finishReason: "stop" } as const;
    });
    await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
      { chatCompletion, onProgress: (notice) => notices.push(notice) }
    );
    vi.useRealTimers();

    expect(notices[0]).toBe("模型正在思考…");
    expect(notices.filter((notice) => /^正在生成概览…（已接收 \d+ 字）$/.test(notice)).length).toBeGreaterThan(0);
    expect(notices.every((notice) => !notice.includes("\n"))).toBe(true);
  });

  it("单发路径进度节流：1s 内的连续增量只推一次", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-24T12:00:00Z"));
    const notices: string[] = [];
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      input.onEvent?.({ type: "token", data: "a" });
      vi.advanceTimersByTime(100);
      input.onEvent?.({ type: "token", data: "b" });
      vi.advanceTimersByTime(100);
      input.onEvent?.({ type: "token", data: "c" });
      vi.advanceTimersByTime(100);
      emitTokens(input, JSON.stringify({ summary: "概述", chapters: [{ title: "章1", timestampSeconds: 5 }] }));
      return { done: true, finishReason: "stop" } as const;
    });
    await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: makeSubtitleBody(50000) }) },
      { chatCompletion, onProgress: (notice) => notices.push(notice) }
    );
    vi.useRealTimers();

    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatch(/^正在生成概览…（已接收 \d+ 字）$/);
  });
});

describe("mergeAnalyses 秒级去重与拼接", () => {
  it("相邻段边界同秒章节去重（保留先到段）并只合并章节", () => {
    const merged = mod.mergeAnalyses([
      {
        summary: "甲段简介",
        chapters: [
          { from: 10, to: 100, title: "章A", summary: "a" },
          { from: 100, to: 200, title: "章B", summary: "b" }
        ],
        quotes: [{ from: 30, content: "旧金句X" }]
      },
      {
        summary: "乙段简介",
        chapters: [
          { from: 100, to: 250, title: "章B重复", summary: "b2" },
          { from: 200, to: 300, title: "章C", summary: "c" }
        ]
      }
    ]);
    expect(merged.chapters.map((c) => c.title)).toEqual(["章A", "章B", "章C"]);
    expect(merged.summary).toBe("");
    expect(merged).not.toHaveProperty("quotes");
    expect(merged.chapters.map((c) => c.from)).toEqual([10, 100, 200]);
  });

  it("空入参 / null part 容错", () => {
    expect(mod.mergeAnalyses([])).toEqual({ summary: "", chapters: [] });
    expect(mod.mergeAnalyses([null, undefined, {}])).toEqual({ summary: "", chapters: [] });
  });
});

describe("旧金句接口已移除", () => {
  it("概览模块不再导出金句分组函数", () => {
    expect("groupQuotesIntoChapters" in mod).toBe(false);
  });
});

describe("parseChapterOutline 简介/评论时间戳目录解析", () => {
  it("标准「00:00 标题」行：秒数正确、按秒排序、重复秒数去重", () => {
    const outline = mod.parseChapterOutline(
      [
        "03:25 安装与配置",
        "00:00 开场",
        "12:00 进阶用法",
        "3:25 安装（重复秒数，丢弃）"
      ].join("\n")
    );
    expect(outline).toEqual([
      { seconds: 0, title: "开场" },
      { seconds: 205, title: "安装与配置" },
      { seconds: 720, title: "进阶用法" }
    ]);
  });

  it("容忍列表符号 / 引用 / 带序号行、H:MM:SS 与全角间隔", () => {
    const text = [
      "- 00:00 开场",
      "> 01:30 背景介绍",
      "1) 02:00 准备工作",
      "1:02:03 长视频章节",
      "04:00・收尾"
    ].join("\n");
    const outline = mod.parseChapterOutline(text);
    expect(outline).toEqual([
      { seconds: 0, title: "开场" },
      { seconds: 90, title: "背景介绍" },
      { seconds: 120, title: "准备工作" },
      { seconds: 240, title: "收尾" },
      { seconds: 3723, title: "长视频章节" }
    ]);
  });

  it("纯时间戳行 / 字幕式 [M:SS] / 单条目录 / 普通文本：不算现成划分", () => {
    expect(mod.parseChapterOutline("00:00\n01:30\n02:00")).toEqual([]);
    expect(mod.parseChapterOutline("[00:00] 开场 [01:30] 正文")).toEqual([]);
    expect(mod.parseChapterOutline("00:00 只有单条")).toEqual([]);
    expect(mod.parseChapterOutline("这是一段没有任何时间戳的普通简介。")).toEqual([]);
    expect(mod.parseChapterOutline("")).toEqual([]);
    expect(mod.parseChapterOutline(null)).toEqual([]);
  });

  it("正文里夹带的时间戳词组不误判：只认「时间戳 + 空白 + 文字」的行", () => {
    expect(mod.parseChapterOutline("视频从 00:00 开始讲起")).toEqual([]);
    expect(mod.parseChapterOutline("参考 3:25 处的演示和 10:00 的总结")).toEqual([]);
  });

  it("非法时刻行按 parseClock 严口径拒绝（outline 哨兵 -1 → 条目丢弃，arch-slim-2/08）", () => {
    const outline = mod.parseChapterOutline("99:99 非法时刻\n00:10 开场\n01:30 第二节");
    expect(outline).toEqual([
      { seconds: 10, title: "开场" },
      { seconds: 90, title: "第二节" }
    ]);
  });

  it("章节数按 MAX_ANALYSIS_CHAPTERS 裁剪", () => {
    const lines = Array.from({ length: 120 }, (_, i) => `${String(i).padStart(2, "0")}:00 第${i}章`);
    expect(mod.parseChapterOutline(lines.join("\n"))).toHaveLength(100);
  });
});

describe("buildAnalysisPrompt 现成目录注入", () => {
  const outline = [
    { seconds: 0, title: "开场" },
    { seconds: 205, title: "安装与配置" }
  ];

  it("有目录：注入「现成章节目录」块与照抄约束；无目录：不注入", () => {
    const withOutline = mod.buildAnalysisPrompt({
      items: [{ from: 0, to: 10, content: "开场白" }],
      chapterOutline: outline
    });
    expect(withOutline.prompt).toContain("现成章节目录（来自视频章节/简介/评论，共 2 章）：");
    expect(withOutline.prompt).toContain("0:00 开场");
    expect(withOutline.prompt).toContain("3:25 安装与配置");
    expect(withOutline.prompt).toContain("章节边界与标题必须完全照抄这份目录");

    const without = mod.buildAnalysisPrompt({
      items: [{ from: 0, to: 10, content: "开场白" }]
    });
    expect(without.prompt).not.toContain("现成章节目录");
    expect(without.prompt).not.toContain("照抄这份目录");
  });

  it("空目录 / undefined：同样不注入（模板行塌缩为空行）", () => {
    const empty = mod.buildAnalysisPrompt({
      items: [{ from: 0, to: 10, content: "开场白" }],
      chapterOutline: []
    });
    expect(empty.prompt).not.toContain("现成章节目录");
  });
});

describe("buildSubtitleSignature 现成目录模式位", () => {
  const base = { lang: "zh-CN", subtitleId: "sub-1", body: makeSubtitleBody(3000) };
  const outline = [
    { seconds: 0, title: "开场" },
    { seconds: 90, title: "正文" }
  ];

  it("目录出现/消失/换内容 → 签名变化；同目录确定性一致", () => {
    const sig = cacheMod.buildSubtitleSignature(base);
    const withOutline = cacheMod.buildSubtitleSignature({ ...base, chapterOutline: outline });
    expect(withOutline).not.toBe(sig);
    expect(cacheMod.buildSubtitleSignature({ ...base, chapterOutline: outline })).toBe(withOutline);
    expect(
      cacheMod.buildSubtitleSignature({ ...base, chapterOutline: [...outline, { seconds: 200, title: "结尾" }] })
    ).not.toBe(withOutline);
  });
});

describe("双路径 × 现成章节目录（简介/评论）", () => {
  it("单次路径：简介含时间戳目录 → 注入 prompt；无目录 → 走自由分章（不注入）", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const body = makeSubtitleBody(50000);
    const description = "时间轴：\n00:00 开场\n01:30 安装与配置\n03:30 进阶用法";
    await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: body, videoDescription: description }) },
      { chatCompletion }
    );
    const user = calls[0].messages.at(-1)!.content;
    expect(user).toContain("现成章节目录（来自视频章节/简介/评论，共 3 章）：");
    expect(user).toContain("0:00 开场");
    expect(user).toContain("1:30 安装与配置");

    chatCompletion.mockClear();
    await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: body, videoDescription: "普通简介，无目录" }), forceRefresh: true },
      { chatCompletion }
    );
    expect(chatCompletion.mock.calls[0][0].messages.at(-1)!.content).not.toContain("现成章节目录");
  });

  it("评论含时间戳目录：热评 message 参与解析注入（与简介合并去重）", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const body = makeSubtitleBody(50000);
    await mod.runOverviewAnalysis(
      {
        provider: makeProvider(),
        context: makeContext({
          subtitleBody: body,
          hotComments: [
            { uname: "UP", like: 999, message: "本课时间线：\n00:00 开场\n01:30 数据结构\n04:00 算法实战" },
            { uname: "路人", like: 3, message: "讲得真好" }
          ]
        })
      },
      { chatCompletion }
    );
    const user = calls[0].messages.at(-1)!.content;
    expect(user).toContain("现成章节目录（来自视频章节/简介/评论，共 3 章）：");
    expect(user).toContain("1:30 数据结构");
  });

  it("分段路径：目录注入每段提示词（各段只对落在本段区间的目录条目出章）", async () => {
    const { chatCompletion, calls } = buildCompletionFake();
    const body = makeSubtitleBody(210000);
    const description = "00:00 开场\n00:10 第一节\n04:20 第二节\n08:30 第三节";
    await mod.runOverviewAnalysis(
      { provider: makeProvider(), context: makeContext({ subtitleBody: body, videoDescription: description }) },
      { chatCompletion }
    );
    expect(chatCompletion).toHaveBeenCalledTimes(6);
    for (const call of calls.filter(
      (item) => !item.messages[0]?.content.includes("仅根据全片 L1 章节目录节点与最终主线状态卡")
    )) {
      expect(call.messages.at(-1)!.content).toContain("现成章节目录（来自视频章节/简介/评论，共 4 章）：");
    }
  });
});

describe("buildAnalysisPrompt 变量装配", () => {
  it("后段门槛 = 75% 处、起止时刻与秒数同源、简介缺省兜底", () => {
    const body = [
      { from: 0, to: 10, content: "开场白" },
      { from: 200, to: 210, content: "收尾" }
    ];
    const { prompt, timing, transcriptChars } = mod.buildAnalysisPrompt({
      title: "标题",
      ownerName: "UP",
      items: body,
      videoDuration: 400,
      startSeconds: 0,
      segmentIndex: 1,
      totalSegments: 1
    });
    expect(timing.maxTimestampSeconds).toBe(400);
    expect(timing.lateThreshold).toBe("5:00");
    expect(prompt).toContain("本次字幕从 0:00（第 0 秒）到 6:40（第 400 秒）");
    expect(prompt).toContain("视频简介（用它来校正人名、品牌名与术语的写法）：\n（无简介）");
    expect(prompt).toContain("[0:00] 开场白");
    expect(prompt).toContain("[3:20] 收尾");
    expect(transcriptChars).toBe("[0:00] 开场白\n[3:20] 收尾".length);
  });

  it("时长缺失取字幕末条时间戳兜底；rangeNote 仅多段时出现；contextNote 含上一段结尾", () => {
    const body = [
      { from: 60, to: 70, content: "甲" },
      { from: 100, to: 110, content: "乙" }
    ];
    const single = mod.buildAnalysisPrompt({ items: body, videoDuration: undefined });
    expect(single.timing.maxTimestampSeconds).toBe(110);
    expect(single.prompt).not.toContain("长视频切分后");
    expect(single.prompt).not.toContain("前情回顾");

    const segmented = mod.buildAnalysisPrompt({
      items: body,
      videoDuration: 110,
      startSeconds: 60,
      segmentIndex: 2,
      totalSegments: 3
    });
    expect(segmented.prompt).toContain("注意：这是长视频切分后的第 2 / 3 段，覆盖 1:00 到 1:50。只为这一段产出章节，不要涉及其它时间段。");

    const withContext = mod.buildAnalysisPrompt({
      items: body,
      videoDuration: 110,
      startSeconds: 60,
      segmentIndex: 2,
      totalSegments: 3,
      contextItems: [{ from: 40, to: 50, content: "上一段结尾" }]
    });
    expect(withContext.prompt).toContain("前情回顾（上一段的结尾，只用来理解本段承接什么，不要为它开章）：\n[0:40] 上一段结尾");
  });
});

describe("sections 按模块选择与缓存隔离", () => {
  it("仅开启全片简介时：提示词带省略约束、输出过滤 AI 章节、保留本地章节", async () => {
    const body = makeSubtitleBody(20, 5);
    const { chatCompletion, calls } = buildCompletionFake();
    const context = makeContext({
      subtitleBody: body,
      videoDescription: "简介\n00:00 本地开场\n00:40 本地核心"
    });

    const result = await mod.runOverviewAnalysis(
      {
        provider: makeProvider(),
        context,
        sections: { summary: true, chapters: false }
      },
      { chatCompletion }
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].messages[0]?.content).toContain("本次生成范围约束");
    expect(result.summary).toBe("第 1 段概述。");
    expect(result).not.toHaveProperty("quotes");
    expect(result.chapters.map((c) => c.title)).toEqual(["本地开场", "本地核心"]);
    expect(result.chapters.every((c) => c.summary === "")).toBe(true);
  });

  it("已有完整版缓存时：同 section 配置命中复用；全关返回 null；部分配置使用独立版本后缀不串读", async () => {
    const body = makeSubtitleBody(20, 5);
    const { chatCompletion } = buildCompletionFake();
    const context = makeContext({ subtitleBody: body });

    await mod.runOverviewAnalysis(
      { provider: makeProvider(), context },
      { chatCompletion }
    );
    expect(chatCompletion).toHaveBeenCalledTimes(1);

    const cachedFull = await mod.loadCachedOverviewAnalysis(context, { summary: true, chapters: true });
    expect(cachedFull?.summary).toBe("第 1 段概述。");
    expect(cachedFull?.chapters).toHaveLength(2);
    expect(await mod.loadCachedOverviewAnalysis(context, { summary: false, chapters: false })).toBeNull();
    expect(await mod.loadCachedOverviewAnalysis(context, { summary: true, chapters: false })).toBeNull();

    chatCompletion.mockClear();
    const partial = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context, sections: { summary: true, chapters: false } },
      { chatCompletion }
    );
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(partial.summary).toBe("第 1 段概述。");
    expect(await mod.loadCachedOverviewAnalysis(context, { summary: true, chapters: false })).toEqual(partial);
  });
});

describe("概览深入缓存变体隔离", () => {
  const variantStorageKey = (baseKey: string) => `biliscript_lvs_overview_variant_${baseKey}`;

  it("同一视频并发请求两档概览时分别发送精简和展开的写作要求", async () => {
    const context = makeContext({ subtitleBody: makeSubtitleBody(20, 5) });
    const fast = buildCompletionFake();
    const deep = buildCompletionFake();
    const args = { provider: makeProvider(), context };
    await Promise.all([
      mod.runOverviewAnalysis(args, fast),
      mod.runOverviewAnalysis({ ...args, deep: true }, deep)
    ]);

    expect(fast.calls[0].messages[0].content).toContain("简明扼要");
    expect(fast.calls[0].messages[0].content).toContain("概括本章要点");
    expect(fast.calls[0].messages[0].content).not.toContain("引用块");
    expect(deep.calls[0].messages[0].content).toContain("按内容需要自然展开");
  });

  it("快速与深入分别落盘并更新 marker，读取缓存与章节产物跟随当前 marker", async () => {
    const { readCachedClipOverviewArtifacts } = await import("../../apps/extension/src/ai/l1-chapter-index.js");
    const context = makeContext({ subtitleBody: makeSubtitleBody(20, 5) });
    const payload = (summary: string) => ({
      summary,
      chapters: [{ title: `${summary}章节`, timestampSeconds: 0, summary: `${summary}摘要` }]
    });
    const { chatCompletion: fastCompletion } = buildCompletionFake({ parts: { 1: payload("快速概览") } });
    const { chatCompletion: deepCompletion } = buildCompletionFake({ parts: { 1: payload("深入概览") } });

    const fastResult = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context },
      { chatCompletion: fastCompletion }
    );
    expect(fastResult.summary).toBe("快速概览");
    const deepResult = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context, deep: true, forceRefresh: true },
      { chatCompletion: deepCompletion }
    );
    expect(deepResult.summary).toBe("深入概览");
    expect(fastCompletion).toHaveBeenCalledTimes(1);
    expect(deepCompletion).toHaveBeenCalledTimes(1);

    const { defaultSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const finalKeys = (await defaultSubtitleIdbStore.listAllAiArtifacts())
      .filter((a) => a.family === "biliscript_lvs_analysis_final_")
      .map((a) => a.key);
    expect(finalKeys).toHaveLength(2);
    const deepKey = finalKeys.find((key) => key.endsWith("_deep"))!;
    const baseKey = deepKey.slice(0, -"_deep".length);
    expect(finalKeys).toContain(baseKey);
    expect(storage.map.get(variantStorageKey(baseKey))).toBe("deep");
    expect(await mod.loadCachedOverviewAnalysis(context)).toEqual(deepResult);
    expect((await readCachedClipOverviewArtifacts(context)).analysisFinal).toEqual(deepResult);

    const { chatCompletion: fastCompletionAgain } = buildCompletionFake({ parts: { 1: payload("快速概览二") } });
    const fastAgain = await mod.runOverviewAnalysis(
      { provider: makeProvider(), context, forceRefresh: true },
      { chatCompletion: fastCompletionAgain }
    );
    expect(fastAgain.summary).toBe("快速概览二");
    expect(storage.map.get(variantStorageKey(baseKey))).toBe("fast");
    expect(await mod.loadCachedOverviewAnalysis(context)).toEqual(fastAgain);
    expect((await readCachedClipOverviewArtifacts(context)).analysisFinal).toEqual(fastAgain);
  });

  it("marker 指向深入但深入产物缺失时返回 null，不回退旧快速结果", async () => {
    const { readCachedClipOverviewArtifacts } = await import("../../apps/extension/src/ai/l1-chapter-index.js");
    const context = makeContext({ subtitleBody: makeSubtitleBody(20, 5) });
    const { chatCompletion } = buildCompletionFake({
      parts: { 1: { summary: "快速概览", chapters: [{ title: "快速章节", timestampSeconds: 0, summary: "快速摘要" }] } }
    });
    await mod.runOverviewAnalysis({ provider: makeProvider(), context }, { chatCompletion });
    const { defaultSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const baseKey = (await defaultSubtitleIdbStore.listAllAiArtifacts()).find(
      (a) => a.family === "biliscript_lvs_analysis_final_"
    )!.key;
    storage.map.set(variantStorageKey(baseKey), "deep");

    expect(await mod.loadCachedOverviewAnalysis(context)).toBeNull();
    expect((await readCachedClipOverviewArtifacts(context)).analysisFinal).toBeNull();
  });
});

describe("概览空正文末次降档救回", () => {
  it("平台输出上限封顶且空正文时：直接降档 thinkingLevel=off 救回正文并透出提示", async () => {
    const body = makeSubtitleBody(20, 5);
    const provider = {
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-5.1",
      apiKey: "sk-test"
    };
    const { noteLearnedMaxTokens, resetLearnedBudgetsForTests } = await import("@biliscript/core/ai/output-budget");
    resetLearnedBudgetsForTests();
    noteLearnedMaxTokens(provider, 2048);

    const seenThinkingLevels: unknown[] = [];
    const notices: string[] = [];
    const chatCompletion = vi.fn(async (input: { thinkingLevel?: unknown; onEvent?: (e: { type: string; data: string }) => void }) => {
      seenThinkingLevels.push(input.thinkingLevel);
      if (seenThinkingLevels.length === 1) {
        input.onEvent?.({ type: "reasoning", data: "思考占满预算" });
        return { done: true as const, finishReason: "length" };
      }
      input.onEvent?.({
        type: "token",
        data: JSON.stringify({
          summary: "降档救回概述。",
          chapters: [{ timestampSeconds: 0, title: "开场", summary: "说明" }]
        })
      });
      return { done: true as const, finishReason: "stop" };
    });

    const result = await mod.runOverviewAnalysis(
      {
        provider,
        context: makeContext({ subtitleBody: body }),
        thinkingLevel: "high",
        forceRefresh: true
      },
      { chatCompletion: chatCompletion as never, onProgress: (msg) => notices.push(msg) }
    );

    expect(seenThinkingLevels).toEqual(["high", "off"]);
    expect(result.summary).toBe("降档救回概述。");
    expect(notices.some((n) => n.includes("临时关闭思考重试"))).toBe(true);
    resetLearnedBudgetsForTests();
  });
});
