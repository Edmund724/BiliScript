import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildFastPathContext,
  buildL1RouterMessages,
  buildLocalFallbackDirectory,
  detectInteractionAnchorPlan,
  doesPromptNeedVisualFrame,
  extractPriorTurnExpansion,
  fuseAndPackRrfChunks,
  isLongVideoForHybridChat,
  isMacroSummaryTurn,
  isSimpleGreetingPrompt,
  LOCAL_HYBRID_MIN_CHARS,
  mergeL0ContextWindows,
  parseL1RouterOutput,
  RECENT_TURN_HINT_MAX_CHARS,
  resolveLongVideoHybridContext,
  RRF_WEIGHT_BM25,
  RRF_WEIGHT_L1,
  STAGE_B_TOTAL_SUBTITLE_MAX_CHARS
} from "@biliscript/core/ai/chat-hybrid-retrieval";
import { buildMessages, formatDynamicTurnUserContent } from "@biliscript/core/ai/context";
import { buildL1VideoIndex } from "@biliscript/core/ai/l1-directory";
import * as l0Bm25 from "@biliscript/core/ai/l0-bm25";
import { clearL0Bm25Cache, normalizeL0SubtitleLines } from "@biliscript/core/ai/l0-bm25";
import { MAX_TURN_IMAGES, runLadderChat, type RunLadderChatDeps } from "../../apps/extension/src/ai/ladder.js";
import { createExplainIntentController, setPendingExplainIntent } from "../../apps/extension/src/reader/explain-intent.js";
import type { L0ContextWindow, L1VideoIndexCacheRecord } from "@biliscript/core/ai/long-video-hybrid-types";
import type { ChatCompletionInput } from "../../apps/extension/src/ai/completion.js";
import type { ChatMessage, VideoFrameCaptureRequest } from "@biliscript/core/ai/types";

function buildLongVideoFixture() {
  const rawBody: Array<{ from: number; to: number; content: string }> = [];
  for (let i = 0; i < 90; i += 1) {
    const from = i * 30;
    const to = from + 28;
    let content = `第 ${i} 句常规技术讲解内容`;
    if (i === 5) {
      content = "这一句专门介绍注意力机制中的 Softmax 数值稳定性问题";
    } else if (i === 18) {
      content = "现在来看板书上的 FlashAttention 分块矩阵计算图解";
    } else if (i === 42) {
      content = "这里演示用 WebAssembly SIMD 加速本地词法检索的性能对比图表";
    } else if (i === 72) {
      content = "最后总结长上下文 KV Cache 量化与显存回收的工程落地结论";
    }
    rawBody.push({ from, to, content });
  }
  const l0Lines = normalizeL0SubtitleLines(rawBody);
  const l1Index: L1VideoIndexCacheRecord = buildL1VideoIndex({
    bvid: "BV1hybridTest",
    cid: "1001",
    subtitleId: "sub-zh",
    subtitleLang: "zh-CN",
    subtitleSignature: "sig-hybrid",
    videoDuration: 2700,
    globalSummary: "本片系统拆解大模型注意力优化、WebAssembly 加速与 KV Cache 量化落地。",
    lines: l0Lines,
    chapters: [
      {
        from: 0,
        to: 900,
        title: "注意力数值稳定性与 FlashAttention",
        coreThesis: "介绍 Softmax 稳定性及 FlashAttention 分块矩阵板书推导",
        keyEntities: ["Softmax", "FlashAttention", "分块矩阵"]
      },
      {
        from: 900,
        to: 1800,
        title: "WebAssembly 本地词法检索加速",
        coreThesis: "利用 SIMD 加速本地分词与 BM25 索引构建",
        keyEntities: ["WebAssembly", "SIMD", "BM25"]
      },
      {
        from: 1800,
        to: 2700,
        title: "KV Cache 量化与工程总结",
        coreThesis: "通过量化压缩降低长上下文显存占用",
        keyEntities: ["KV Cache", "量化", "显存"]
      }
    ]
  });
  return { rawBody, l0Lines, l1Index };
}

describe("交互锚点免路由直通（Fast Path）", () => {
  it("划词解释意图（explain-selection）跳过路由，精确锚定目标行前后扩窗与所属 L1 章节摘要", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const routeSpy = vi.fn();

    const result = await resolveLongVideoHybridContext({
      context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700 },
      userPrompt: "请解释「FlashAttention 分块矩阵」在这句话里的含义",
      l1Index,
      interactionAnchor: {
        kind: "explain-selection",
        from: 540,
        lineContent: "现在来看板书上的 FlashAttention 分块矩阵计算图解",
        selection: "FlashAttention 分块矩阵"
      },
      provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
      routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });

    expect(routeSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      mode: "interaction-anchor",
      anchorKind: "explain-selection",
      degraded: false,
      coreTimestamp: 540
    });
    expect(result.hybridRetrievalMarkdown).toContain("注意力数值稳定性与 FlashAttention");
    expect(result.hybridRetrievalMarkdown).toContain("→ [9:00] 现在来看板书上的 FlashAttention 分块矩阵计算图解");
    expect(result.hybridRetrievalMarkdown).toContain("划词：「FlashAttention 分块矩阵」");
    expect(result.windows.length).toBe(1);
    expect(result.windows[0].lines.some((l) => l.lineNumber === 18)).toBe(true);
  });

  it("显式时间戳提问跳过路由直通 L0 扩窗，支持多时间戳合并", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const routeSpy = vi.fn();

    const result = await resolveLongVideoHybridContext({
      context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700 },
      userPrompt: "21:00 和 36:00 分别讲了什么？",
      l1Index,
      provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
      routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });

    expect(routeSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      mode: "interaction-anchor",
      anchorKind: "timestamp",
      coreTimestamp: 1260
    });
    expect(result.hybridRetrievalMarkdown).toContain("WebAssembly SIMD 加速本地词法检索的性能对比图表");
    expect(result.hybridRetrievalMarkdown).toContain("KV Cache 量化与显存回收的工程落地结论");
  });

  it("当前播放进度指代提问触发 playback-cursor 直通；宏观/指定章节提问不误触发", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();

    const cursorPlan = detectInteractionAnchorPlan({
      userPrompt: "刚才这里讲的图表是什么意思？",
      playbackCursorSeconds: 1265,
      l1Chapters: l1Index.chapters
    });
    expect(cursorPlan?.anchorKind).toBe("playback-cursor");
    expect(cursorPlan?.anchors[0].from).toBe(1265);

    const macroPlan = detectInteractionAnchorPlan({
      userPrompt: "总结一下这期视频的核心内容",
      playbackCursorSeconds: 1265,
      l1Chapters: l1Index.chapters
    });
    expect(macroPlan).toBeNull();

    const chapterPlan = detectInteractionAnchorPlan({
      userPrompt: "第3章最后是怎么收尾的？",
      playbackCursorSeconds: 1265,
      l1Chapters: l1Index.chapters
    });
    expect(chapterPlan).toBeNull();

    const routeSpy = vi.fn();
    const resolved = await resolveLongVideoHybridContext({
      context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700 },
      userPrompt: "现在这里写的什么？",
      playbackCursorSeconds: 542,
      l1Index,
      routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });
    expect(routeSpy).not.toHaveBeenCalled();
    expect(resolved).toMatchObject({
      mode: "interaction-anchor",
      anchorKind: "playback-cursor"
    });
    expect(resolved.hybridRetrievalMarkdown).toContain("FlashAttention 分块矩阵计算图解");
  });

  it("explain-intent 控制器在发送与追问时透传 interactionAnchor", async () => {
    setPendingExplainIntent({
      from: 540,
      content: "现在来看板书上的 FlashAttention 分块矩阵计算图解",
      selection: "FlashAttention 分块矩阵",
      createdAt: Date.now()
    });
    const sendPrompt = vi.fn<
      (text: string, options?: { interactionAnchor?: import("@biliscript/core/ai/chat-hybrid-retrieval").InteractionAnchorHint }) => Promise<boolean>
    >(async () => true);
    const controller = createExplainIntentController({
      card: null,
      sendPrompt
    });

    await controller.consumeIfPending();
    expect(sendPrompt).toHaveBeenCalledTimes(1);
    expect(sendPrompt.mock.calls[0][1]).toEqual({
      interactionAnchor: {
        kind: "explain-selection",
        from: 540,
        lineContent: "现在来看板书上的 FlashAttention 分块矩阵计算图解",
        selection: "FlashAttention 分块矩阵"
      }
    });

    setPendingExplainIntent({
      from: 1260,
      content: "这里演示用 WebAssembly SIMD 加速",
      selection: "SIMD",
      explanation: "单指令多数据流加速技术。",
      createdAt: Date.now()
    });
    expect(controller.getPendingFollowUpAnchor()).toEqual({
      kind: "explain-selection",
      from: 1260,
      lineContent: "这里演示用 WebAssembly SIMD 加速",
      selection: "SIMD"
    });
  });
});

describe("双路字幕合并去重与两阶段单跳混合召回", () => {
  it("mergeL0ContextWindows 将重叠与相邻窗口按时间顺序去重合并，并严格遵守字符预算", () => {
    const { l0Lines } = buildLongVideoFixture();
    const winA: L0ContextWindow = {
      anchorLineNumber: 18,
      startLineNumber: 16,
      endLineNumber: 20,
      from: l0Lines[16].from,
      to: l0Lines[20].to,
      lines: l0Lines.slice(16, 21)
    };
    const winB: L0ContextWindow = {
      anchorLineNumber: 19,
      startLineNumber: 18,
      endLineNumber: 22,
      from: l0Lines[18].from,
      to: l0Lines[22].to,
      lines: l0Lines.slice(18, 23)
    };
    const winC: L0ContextWindow = {
      anchorLineNumber: 42,
      startLineNumber: 40,
      endLineNumber: 44,
      from: l0Lines[40].from,
      to: l0Lines[44].to,
      lines: l0Lines.slice(40, 45)
    };

    const merged = mergeL0ContextWindows(l0Lines, [[winC], [winA, winB]], {
      mergeGapSeconds: 2,
      maxInjectedChars: 5000
    });

    expect(merged.windows).toHaveLength(2);
    expect(merged.windows[0].startLineNumber).toBe(16);
    expect(merged.windows[0].endLineNumber).toBe(22);
    expect(merged.windows[0].lines.map((l) => l.lineNumber)).toEqual([16, 17, 18, 19, 20, 21, 22]);
    expect(merged.windows[1].startLineNumber).toBe(40);
    expect(merged.windows[1].endLineNumber).toBe(44);
    expect(merged.truncated).toBe(false);

    const capped = mergeL0ContextWindows(l0Lines, [[winA, winB], [winC]], { maxInjectedChars: 120 });
    expect(capped.truncated).toBe(true);
    expect(capped.injectedChars).toBeLessThanOrEqual(120);

    const largeLines = normalizeL0SubtitleLines(
      Array.from({ length: 120 }, (_, i) => ({
        from: i * 10,
        to: i * 10 + 9,
        content: `L${i}_` + "长字幕文本".repeat(199)
      }))
    );
    const fullWin: L0ContextWindow = {
      anchorLineNumber: 0,
      startLineNumber: 0,
      endLineNumber: largeLines.length - 1,
      from: largeLines[0].from,
      to: largeLines[largeLines.length - 1].to,
      lines: largeLines
    };
    const defaultCapped = mergeL0ContextWindows(largeLines, [[fullWin]]);
    expect(defaultCapped.truncated).toBe(true);
    expect(defaultCapped.injectedChars).toBeLessThanOrEqual(STAGE_B_TOTAL_SUBTITLE_MAX_CHARS);
    expect(defaultCapped.injectedChars).toBeGreaterThan(STAGE_B_TOTAL_SUBTITLE_MAX_CHARS - 2000);
  });

  it("简单寒暄免路由直接进入直答", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const routeSpy = vi.fn();

    expect(isSimpleGreetingPrompt("你好")).toBe(true);
    expect(isSimpleGreetingPrompt("FlashAttention 怎么算的")).toBe(false);

    const result = await resolveLongVideoHybridContext({
      context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700 },
      userPrompt: "谢谢！",
      l1Index,
      provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
      routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });

    expect(routeSpy).not.toHaveBeenCalled();
    expect(result.mode).toBe("direct-answer");
    expect(result.windows).toEqual([]);
    expect(result.staticDirectoryMarkdown).toContain("视频 L1 章节目录");
    expect(result.hybridRetrievalMarkdown).toBe("");
  });

  it("阶段 A 宏观问题标记 direct-answer 时不展开 L0，静态 L1 目录与动态召回块分离", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const routeSpy = vi.fn(async (req: ChatCompletionInput) => {
      expect(req.stream).toBe(false);
      expect(req.thinkingLevel).toBe("off");
      return '<think>这是个宏观总结问题</think>\n```json\n{"mode":"direct-answer","ranges":[],"terms":[]}\n```';
    });

    const result = await resolveLongVideoHybridContext({
      context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700 },
      userPrompt: "这期视频整体讲了哪几个部分？",
      l1Index,
      provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
      routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });

    expect(routeSpy).toHaveBeenCalledTimes(1);
    expect(result.mode).toBe("direct-answer");
    expect(result.degraded).toBe(false);
    expect(result.windows).toEqual([]);
    expect(result.staticDirectoryMarkdown).toContain("视频 L1 章节目录");
    expect(result.hybridRetrievalMarkdown).toBe("");
  });

  it("阶段 A 细节问题选定 1~2 章节区间与补充词 → 阶段 B 与 BM25 结果按时间顺序去重合并", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const routeSpy = vi.fn(async () =>
      JSON.stringify({
        mode: "expand",
        ranges: [{ from: "15:00", to: "30:00" }],
        terms: ["SIMD", "BM25"]
      })
    );

    const result = await resolveLongVideoHybridContext({
      context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700 },
      userPrompt: "Softmax 稳定性和 SIMD 本地加速是怎么对比的？",
      l1Index,
      provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
      routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });

    expect(routeSpy).toHaveBeenCalledTimes(1);
    expect(result.mode).toBe("hybrid-single-hop");
    expect(result.degraded).toBe(false);
    const lineNumbers = result.windows.flatMap((w) => w.lines.map((l) => l.lineNumber));
    expect(lineNumbers).toContain(5);
    expect(lineNumbers).toContain(42);
    expect(new Set(lineNumbers).size).toBe(lineNumbers.length);
    for (let i = 1; i < lineNumbers.length; i += 1) {
      expect(lineNumbers[i]).toBeGreaterThan(lineNumbers[i - 1]);
    }
    expect(result.staticDirectoryMarkdown).toContain("视频 L1 章节目录");
    expect(result.hybridRetrievalMarkdown).not.toContain("视频 L1 章节目录");
    expect(result.hybridRetrievalMarkdown).toContain("召回的原始字幕片段（按时间顺序去重合并）");
  });

  it("parseL1RouterOutput 兼容 <think> 块、chapterIndex 与时间区间上限裁剪（最多 2 个区间）", () => {
    const { l1Index } = buildLongVideoFixture();
    const parsed = parseL1RouterOutput(
      '<think>分析目录</think>\n{"mode":"expand","ranges":[{"chapterIndex":0},{"from":"15:00","to":"30:00"},{"from":"30:00","to":"45:00"}],"terms":["A","B"]}',
      l1Index
    );
    expect(parsed.ok).toBe(true);
    if (parsed.ok && parsed.plan.mode === "hybrid-single-hop") {
      expect(parsed.plan.chapterRanges).toHaveLength(2);
      expect(parsed.plan.chapterRanges[0]).toMatchObject({ from: 0, to: 900, chapterIndex: 0 });
      expect(parsed.plan.chapterRanges[1]).toMatchObject({ from: 900, to: 1800 });
      expect(parsed.plan.lexicalTerms).toEqual(["A", "B"]);
    }
  });
});

describe("路由频控限流、超时与非预期格式静默降级", () => {
  it("阶段 A 触发 HTTP 429 免费接口限流时静默降级为「L1 目录 + 本地 BM25 Top 扩窗」", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const rateLimitError = Object.assign(new Error("HTTP 429: rate limit exceeded"), { status: 429 });
    const routeSpy = vi.fn(async () => {
      throw rateLimitError;
    });

    const result = await resolveLongVideoHybridContext({
      context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700 },
      userPrompt: "FlashAttention 分块矩阵怎么计算的？",
      l1Index,
      provider: { baseUrl: "https://api-inference.modelscope.cn/v1", model: "Qwen/Qwen2.5-7B-Instruct", apiKey: "sk" },
      routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });

    expect(result).toMatchObject({
      mode: "degraded-bm25",
      degraded: true,
      degradeReason: "router-rate-limited"
    });
    expect(result.staticDirectoryMarkdown).toContain("视频 L1 章节目录");
    expect(result.hybridRetrievalMarkdown).not.toContain("视频 L1 章节目录");
    expect(result.hybridRetrievalMarkdown).toContain("FlashAttention 分块矩阵计算图解");
  });

  it("阶段 A 路由请求超时时静默降级为「L1 目录 + 本地 BM25 Top 扩窗」，不报错卡死", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const routeSpy = vi.fn(
      (req: ChatCompletionInput) =>
        new Promise<string>((_resolve, reject) => {
          req.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        })
    );

    const result = await resolveLongVideoHybridContext({
      context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700 },
      userPrompt: "KV Cache 量化效果如何？",
      l1Index,
      routerTimeoutMs: 500,
      provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
      routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });

    expect(result).toMatchObject({
      mode: "degraded-bm25",
      degraded: true,
      degradeReason: "router-timeout"
    });
    expect(result.hybridRetrievalMarkdown).toContain("KV Cache 量化与显存回收的工程落地结论");
  });

  it("阶段 A 返回非预期文本/乱码格式时静默降级为「L1 目录 + 本地 BM25 Top 扩窗」", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const routeSpy = vi.fn(async () => "抱歉，我无法输出 JSON，这里是一段乱七八糟的纯文本。");

    const result = await resolveLongVideoHybridContext({
      context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700 },
      userPrompt: "Softmax 稳定性解决方案是什么？",
      l1Index,
      provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
      routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });

    expect(result).toMatchObject({
      mode: "degraded-bm25",
      degraded: true,
      degradeReason: "router-invalid-output"
    });
    expect(result.hybridRetrievalMarkdown).toContain("Softmax 数值稳定性问题");
  });

  it("用户主动中止（父 signal aborted）正常上抛中止错误，不吞掉停止意图", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const controller = new AbortController();
    const routeSpy = vi.fn(
      (req: ChatCompletionInput) =>
        new Promise<string>((_resolve, reject) => {
          req.signal?.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
          controller.abort();
        })
    );

    await expect(
      resolveLongVideoHybridContext({
        context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700 },
        userPrompt: "Softmax 稳定性",
        l1Index,
        signal: controller.signal,
        provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
        routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
      })
    ).rejects.toMatchObject({ aborted: true });
  });
});

describe("runLadderChat 联动关键帧采样、思考强度与联网搜索", () => {
  it("isLongVideoForHybridChat 正确识别 >30 分钟或 >200k 字符长视频", () => {
    const { l0Lines } = buildLongVideoFixture();
    expect(isLongVideoForHybridChat(l0Lines, { videoDuration: 2700 })).toBe(true);
    expect(isLongVideoForHybridChat(normalizeL0SubtitleLines([{ from: 0, to: 10, content: "短视频" }]), { videoDuration: 300 })).toBe(false);
  });

  it("视觉/板书类提问复用召回核心时间戳触发精确单帧采样，保留截帧工具并扣减 initialFramesUsed", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const portMessages: Array<Record<string, unknown>> = [];
    const port = { postMessage: (m: unknown) => { portMessages.push(m as Record<string, unknown>); } };
    const streamCalls: Array<Record<string, unknown>> = [];
    const routeSpy = vi.fn(async () =>
      JSON.stringify({ mode: "expand", ranges: [{ from: "0:00", to: "15:00" }], terms: ["板书", "FlashAttention"] })
    );
    const captureCurrentVideoFrame = vi.fn(async (req?: VideoFrameCaptureRequest) => {
      const targetTime = typeof req === "number" ? req : req && "times" in req ? req.times[0] ?? 540 : 540;
      return [{ image: { mime: "image/jpeg", data: "ZnJhbWUx" }, currentTime: targetTime, targetTime, anchorTime: targetTime }];
    });
    const webSearch = {
      maxToolCalls: 3,
      executeSearch: vi.fn(async () => ({ results: [], platform: "Tavily" }))
    };

    expect(doesPromptNeedVisualFrame("板书上写的 FlashAttention 矩阵公式是什么？")).toBe(true);

    await runLadderChat(
      {
        msg: {
          context: { bvid: "BV1hybridTest", cid: "1001", subtitleBody: rawBody, videoDuration: 2700, chapters: [] },
          history: [],
          prompt: "板书上写的 FlashAttention 矩阵公式是什么？",
          thinkingLevel: "high",
          images: [{ mime: "image/webp", data: "dXNlckltZw==" }]
        },
        provider: { id: "p1", baseUrl: "https://api.example.com/v1", model: "qwen-vl", apiKey: "sk" },
        port,
        signal: new AbortController().signal,
        webSearch,
        captureCurrentVideoFrame
      },
      {
        loadL1Index: vi.fn(async () => l1Index),
        routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion,
        streamChat: vi.fn(async (args) => {
          streamCalls.push(args as unknown as Record<string, unknown>);
          return { done: true as const };
        }),
        askCostGuard: vi.fn(async () => true)
      }
    );

    expect(captureCurrentVideoFrame).toHaveBeenCalledTimes(1);
    expect(captureCurrentVideoFrame.mock.calls[0][0]).toEqual({
      times: [540],
      spanSeconds: 0,
      maxFrames: 1
    });
    const frameStatuses = portMessages.filter((m) => m.type === "tool-status" && m.tool === "capture_video_frame_at_time");
    expect(frameStatuses.map((m) => m.status)).toEqual(["searching", "done"]);
    expect(frameStatuses[1].expectedCount).toBe(1);
    expect(frameStatuses[1].targetTimes).toEqual([540]);
    expect(streamCalls).toHaveLength(1);
    expect(streamCalls[0].thinkingLevel).toBe("high");
    expect(streamCalls[0].webSearch).toBe(webSearch);
    expect(streamCalls[0].captureCurrentVideoFrame).toBe(captureCurrentVideoFrame);
    expect(streamCalls[0].initialFramesUsed).toBe(1);
    expect(streamCalls[0].userImages).toEqual([
      { mime: "image/webp", data: "dXNlckltZw==" },
      { mime: "image/jpeg", data: "ZnJhbWUx" }
    ]);
    const passedContext = streamCalls[0].context as Record<string, unknown>;
    expect(passedContext.subtitleBody).toEqual([]);
    expect(passedContext.hybridRetrievalMarkdown).toContain("FlashAttention 分块矩阵计算图解");
    expect(passedContext.frameContextNote).toContain("已联动视频关键帧采样");
  });

  it("预截帧合并图片上限为 MAX_TURN_IMAGES = 8，不再截断为 4 张", async () => {
    expect(MAX_TURN_IMAGES).toBe(8);
    const { rawBody, l1Index } = buildLongVideoFixture();
    const streamCalls: Array<Record<string, unknown>> = [];
    const sevenUserImages = Array.from({ length: 7 }, (_, i) => ({
      mime: "image/webp",
      data: `dXNlcl8=${i}`
    }));
    const captureCurrentVideoFrame = vi.fn(async () => [
      { image: { mime: "image/jpeg", data: "ZnJhbWU=" }, currentTime: 540, targetTime: 540, anchorTime: 540 }
    ]);

    await runLadderChat(
      {
        msg: {
          context: { bvid: "BV1hybridMaxImg", cid: "1001", subtitleBody: rawBody, videoDuration: 2700, chapters: [] },
          history: [],
          prompt: "板书上写的 FlashAttention 矩阵公式是什么？",
          thinkingLevel: "off",
          images: sevenUserImages
        },
        provider: { id: "p1", baseUrl: "https://api.example.com/v1", model: "qwen-vl", apiKey: "sk" },
        port: { postMessage: () => {} },
        signal: new AbortController().signal,
        captureCurrentVideoFrame
      },
      {
        loadL1Index: vi.fn(async () => l1Index),
        routeChatCompletion: vi.fn(async () =>
          JSON.stringify({ mode: "expand", ranges: [{ from: "0:00", to: "15:00" }], terms: ["板书", "FlashAttention"] })
        ) as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion,
        streamChat: vi.fn(async (args) => {
          streamCalls.push(args as unknown as Record<string, unknown>);
          return { done: true as const };
        }),
        askCostGuard: vi.fn(async () => true)
      }
    );

    expect(streamCalls[0].userImages).toHaveLength(8);
    expect(streamCalls[0].captureCurrentVideoFrame).toBe(captureCurrentVideoFrame);
    expect(streamCalls[0].initialFramesUsed).toBe(1);
  });

  it("超预算视频（>200k）走 Fast Path（划词/时间戳）时跳过成本护栏与 Map-Reduce，直接流式生成", async () => {
    const hugeBody = Array.from({ length: 210 }, (_, i) => ({
      from: i * 15,
      to: i * 15 + 14,
      content: i === 20 ? "关键锚点段落内容" : "填充字符".repeat(260)
    }));
    const askCostGuard = vi.fn(async () => false);
    const orchestrateMapReduce = vi.fn<NonNullable<RunLadderChatDeps["orchestrateMapReduce"]>>();
    const streamChat = vi.fn<NonNullable<RunLadderChatDeps["streamChat"]>>(async () => ({ done: true }));
    const routeSpy = vi.fn();

    await runLadderChat(
      {
        msg: {
          context: { bvid: "BV1hugeFast", cid: "1", subtitleBody: hugeBody, chapters: [] },
          history: [],
          prompt: "05:00 这段讲了什么？",
          thinkingLevel: "medium"
        },
        provider: { id: "p1", baseUrl: "https://api.example.com/v1", model: "m", apiKey: "sk" },
        port: { postMessage: () => {} },
        signal: new AbortController().signal
      },
      {
        loadL1Index: vi.fn(async () => null),
        routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion,
        askCostGuard,
        orchestrateMapReduce,
        streamChat
      }
    );

    expect(askCostGuard).not.toHaveBeenCalled();
    expect(orchestrateMapReduce).not.toHaveBeenCalled();
    expect(routeSpy).not.toHaveBeenCalled();
    expect(streamChat).toHaveBeenCalledTimes(1);
    expect(streamChat.mock.calls[0][0].context?.hybridRetrievalMarkdown).toContain("关键锚点段落内容");
  });
});

describe("KV 前缀缓存锁死与动态检索块后置（#28）", () => {
  it("formatDynamicTurnUserContent 按标签包裹动态召回字幕与帧说明，前置拼接至 userPrompt 之前", () => {
    expect(
      formatDynamicTurnUserContent({
        hybridRetrievalMarkdown: "### [2:30-3:00]\n[2:30] Softmax 稳定性",
        frameContextNote: "[已联动视频关键帧采样：02:30]",
        userPrompt: "这一步公式怎么推导？"
      })
    ).toBe(
      "<retrieved_subtitles>\n### [2:30-3:00]\n[2:30] Softmax 稳定性\n</retrieved_subtitles>\n\n<video_frame_context>\n[已联动视频关键帧采样：02:30]\n</video_frame_context>\n\n这一步公式怎么推导？"
    );

    expect(
      formatDynamicTurnUserContent({
        hybridRetrievalMarkdown: "   ",
        frameContextNote: "",
        userPrompt: "总结全片大纲"
      })
    ).toBe("总结全片大纲");
  });

  it("多轮连续追问同一长视频：system 与静态 L1 目录跨轮逐字节全等，第 N-1 到第 N 轮前序纯净历史切片全等，动态块仅落末条 user 消息", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const baseVideoContext = {
      title: "长视频缓存压测",
      author: "测试UP",
      uploadDate: "2026-01-01",
      bvid: "BV1hybridTest",
      cid: "1001",
      subtitleBody: rawBody,
      videoDuration: 2700,
      chapters: []
    };
    const capturedContexts: Array<Record<string, unknown>> = [];
    const routeSpy = vi.fn(async (req: ChatCompletionInput) => {
      const promptText = String(req.messages[req.messages.length - 1]?.content || "");
      const currentQuestion = promptText.split("\n").find((line) => line.startsWith("当前用户问题：")) ?? promptText;
      if (currentQuestion.includes("总结全片")) {
        return JSON.stringify({ mode: "direct-answer", ranges: [], terms: [] });
      }
      if (currentQuestion.includes("SIMD")) {
        return JSON.stringify({ mode: "expand", ranges: [{ from: "15:00", to: "30:00" }], terms: ["SIMD"] });
      }
      return JSON.stringify({ mode: "expand", ranges: [{ from: "0:00", to: "15:00" }], terms: ["Softmax"] });
    });

    const turns = [
      { prompt: "Softmax 数值稳定性是怎么处理的？", reply: "通过减去最大值防止指数溢出。" },
      { prompt: "21:00 这里展示的 SIMD 图表说明什么？", reply: "展示了本地词法检索加速倍数。" },
      { prompt: "总结全片的核心结构", reply: "全片分为注意力、WASM 与 KV 量化三部分。" },
      { prompt: "再展开讲一下 SIMD 和 BM25 的关系", reply: "SIMD 加速分词和倒排打分计算。" }
    ];

    const persistedHistory: ChatMessage[] = [];
    const builtTurnMessages: ChatMessage[][] = [];

    for (const turn of turns) {
      await runLadderChat(
        {
          msg: {
            context: baseVideoContext,
            history: persistedHistory.slice(),
            prompt: turn.prompt,
            thinkingLevel: "off"
          },
          provider: { id: "p1", baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
          port: { postMessage: () => {} },
          signal: new AbortController().signal,
          captureCurrentVideoFrame: async (req?: VideoFrameCaptureRequest) => {
            const targetTime = typeof req === "number" ? req : req && "times" in req ? req.times[0] ?? 1260 : 1260;
            return [{ image: { mime: "image/jpeg", data: "ZnJhbWU=" }, currentTime: targetTime }];
          }
        },
        {
          loadL1Index: vi.fn(async () => l1Index),
          routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion,
          streamChat: vi.fn(async (args) => {
            capturedContexts.push((args.context ?? {}) as Record<string, unknown>);
            builtTurnMessages.push(
              buildMessages({
                context: args.context,
                userPrompt: args.userPrompt,
                history: args.history,
                images: args.userImages
              })
            );
            return { done: true as const };
          }),
          askCostGuard: vi.fn(async () => true)
        }
      );

      persistedHistory.push({ role: "user", content: turn.prompt });
      persistedHistory.push({ role: "assistant", content: turn.reply });
    }

    expect(builtTurnMessages).toHaveLength(4);

    for (let i = 0; i < builtTurnMessages.length; i += 1) {
      const sys = builtTurnMessages[i][0].content;
      expect(sys).toContain("视频 L1 章节目录");
      expect(sys).not.toContain("（暂无字幕）");
      expect(sys).not.toContain("<retrieved_subtitles>");
      expect(sys).not.toContain("<video_frame_context>");
      expect(sys).not.toContain("## 召回的原始字幕片段");
      expect(sys).not.toContain("Softmax 数值稳定性问题");
    }

    expect(builtTurnMessages[1][0].content).toBe(builtTurnMessages[0][0].content);
    expect(builtTurnMessages[2][0].content).toBe(builtTurnMessages[0][0].content);
    expect(builtTurnMessages[3][0].content).toBe(builtTurnMessages[0][0].content);

    for (let turnIndex = 2; turnIndex < builtTurnMessages.length; turnIndex += 1) {
      const turnNumber = turnIndex + 1;
      const prevMessages = builtTurnMessages[turnIndex - 1];
      const currMessages = builtTurnMessages[turnIndex];
      const cleanPrefixEndExclusive = 2 * turnNumber - 3;
      expect(JSON.stringify(currMessages.slice(0, cleanPrefixEndExclusive))).toBe(
        JSON.stringify(prevMessages.slice(0, cleanPrefixEndExclusive))
      );
      for (let h = 1; h < currMessages.length - 1; h += 1) {
        expect(currMessages[h].content).not.toContain("<retrieved_subtitles>");
        expect(currMessages[h].content).not.toContain("<video_frame_context>");
      }
    }

    expect(builtTurnMessages[0].at(-1)?.content).toContain("<retrieved_subtitles>");
    expect(builtTurnMessages[0].at(-1)?.content).toContain("Softmax 数值稳定性问题");
    expect(builtTurnMessages[1].at(-1)?.content).toContain("<retrieved_subtitles>");
    expect(builtTurnMessages[1].at(-1)?.content).toContain("<video_frame_context>");
    expect(builtTurnMessages[2].at(-1)?.content).toBe("总结全片的核心结构");
    expect(builtTurnMessages[3].at(-1)?.content).toContain("<retrieved_subtitles>");
    expect(builtTurnMessages[3].at(-1)?.content).toContain("WebAssembly SIMD 加速本地词法检索的性能对比图表");
    expect(capturedContexts[0].staticDirectoryMarkdown).toBe(capturedContexts[1].staticDirectoryMarkdown);
  });
});

describe("意图感知分流、纯本地伪目录、单次归一化、指代扩展、免路由直通与 RRF 融合（#30）", () => {
  afterEach(() => {
    clearL0Bm25Cache();
    vi.restoreAllMocks();
  });

  function buildSixtyKVideoFixture(options: { withChapters?: boolean; bvid?: string } = {}) {
    const rawBody: Array<{ from: number; to: number; content: string }> = [];
    for (let i = 0; i < 300; i += 1) {
      const from = i * 6;
      const to = from + 5;
      let content = `第${i}段常规装机测试与性能记录背景说明，` + "基础评测数据对比讲解流程介绍分析。".repeat(10);
      if (i === 180) {
        content = "第三款网卡型号是 Realtek RTL8126 五千兆有线网卡，实测满载功耗仅 1.8W，发热控制极佳。" + "常规补充描述。".repeat(12);
      } else if (i === 181) {
        content = "这款 RTL8126 的主要缺点是老版本 Linux 内核缺少原生驱动，需要手动编译安装 r8126 模块。" + "常规补充描述。".repeat(12);
      }
      rawBody.push({ from, to, content });
    }
    const chapters = options.withChapters
      ? [
          { from: 0, to: 600, title: "开箱与测试平台", summary: "" },
          { from: 600, to: 1200, title: "三款高速网卡横评", summary: "" },
          { from: 1200, to: 1800, title: "功耗散热与选购结论", summary: "" }
        ]
      : [];
    const totalChars = rawBody.reduce((s, item) => s + item.content.length, 0);
    return {
      rawBody,
      chapters,
      totalChars,
      context: {
        title: "三款高速网卡深度横评",
        author: "硬件实验室",
        uploadDate: "2026-02-01",
        bvid: options.bvid ?? "BV1sixtyK",
        cid: "2001",
        videoDuration: 1800,
        subtitleBody: rawBody,
        chapters
      }
    };
  }

  it("isMacroSummaryTurn 正确区分 player-ai / video-note / 首轮全片总结 与 细节追问", () => {
    expect(LOCAL_HYBRID_MIN_CHARS).toBe(40_000);
    expect(isMacroSummaryTurn({ turnKind: "player-ai", userPrompt: "随便问一句", isFirstTurn: false })).toBe(true);
    expect(isMacroSummaryTurn({ turnKind: "video-note", userPrompt: "生成笔记", isFirstTurn: false })).toBe(true);
    expect(isMacroSummaryTurn({ turnKind: "user", userPrompt: "总结全片要点", isFirstTurn: true })).toBe(true);
    expect(isMacroSummaryTurn({ turnKind: "user", userPrompt: "第三款网卡型号是什么？", isFirstTurn: true })).toBe(false);
    expect(isMacroSummaryTurn({ turnKind: "user", userPrompt: "总结全片要点", isFirstTurn: false })).toBe(false);
  });

  it("6 万字视频点击 player-ai、video-note 或首轮「总结全片要点」100% 保持全量字幕直塞，且第 2 轮细节追问维持全量静态 system 逐字节一致", async () => {
    const fixture = buildSixtyKVideoFixture({ withChapters: true });
    expect(fixture.totalChars).toBeGreaterThan(40_000);
    expect(fixture.totalChars).toBeLessThan(200_000);

    const routeSpy = vi.fn();
    const loadL1Spy = vi.fn(async () => null);

    for (const specialKind of ["player-ai", "video-note"] as const) {
      const captured: Array<Record<string, unknown>> = [];
      const result = await runLadderChat(
        {
          msg: {
            context: fixture.context,
            history: [],
            prompt: "帮我整理这期视频",
            turnKind: specialKind,
            thinkingLevel: "off"
          },
          provider: { id: "p1", baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
          port: { postMessage: () => {} },
          signal: new AbortController().signal
        },
        {
          loadL1Index: loadL1Spy,
          routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion,
          streamChat: vi.fn(async (args) => {
            captured.push((args.context ?? {}) as Record<string, unknown>);
            return { done: true as const };
          }),
          askCostGuard: vi.fn(async () => true)
        }
      );
      expect(result.transcriptMode).toBe("full");
      expect(captured[0].subtitleBody).toHaveLength(fixture.rawBody.length);
      expect(captured[0].hybridRetrievalMarkdown).toBeUndefined();
      expect(captured[0].staticDirectoryMarkdown).toBeUndefined();
    }
    expect(routeSpy).not.toHaveBeenCalled();

    const turnSystems: string[] = [];
    const runTurn = async (prompt: string, history: ChatMessage[], transcriptMode?: "full" | "hybrid") => {
      return runLadderChat(
        {
          msg: {
            context: fixture.context,
            history,
            prompt,
            turnKind: "user",
            ...(transcriptMode ? { transcriptMode } : {}),
            thinkingLevel: "off"
          },
          provider: { id: "p1", baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
          port: { postMessage: () => {} },
          signal: new AbortController().signal
        },
        {
          loadL1Index: loadL1Spy,
          routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion,
          streamChat: vi.fn(async (args) => {
            const messages = buildMessages({
              context: args.context,
              userPrompt: args.userPrompt,
              history: args.history
            });
            turnSystems.push(messages[0].content);
            return { done: true as const };
          }),
          askCostGuard: vi.fn(async () => true)
        }
      );
    };

    const r1 = await runTurn("总结全片要点", []);
    expect(r1.transcriptMode).toBe("full");

    const historyAfterTurn1: ChatMessage[] = [
      { role: "user", content: "总结全片要点" },
      { role: "assistant", content: "全片横评了三款高速网卡。" }
    ];
    const r2Stateless = await runTurn("第三款网卡型号是什么？", historyAfterTurn1);
    const r2Explicit = await runTurn("第三款网卡型号是什么？", historyAfterTurn1, "full");

    expect(r2Stateless.transcriptMode).toBe("full");
    expect(r2Explicit.transcriptMode).toBe("full");
    expect(turnSystems[0]).toContain("Realtek RTL8126");
    expect(turnSystems[1]).toBe(turnSystems[0]);
    expect(turnSystems[2]).toBe(turnSystems[0]);
    expect(routeSpy).not.toHaveBeenCalled();
  });

  it("同一 6 万字无 l1Index 视频首轮直接追问局部细节：零概览 LLM 调用，命中本地章节与 5 分钟时间桶且仅外发召回窗口", async () => {
    const withChapters = buildSixtyKVideoFixture({ withChapters: true, bvid: "BV1localCh" });
    const withoutChapters = buildSixtyKVideoFixture({ withChapters: false, bvid: "BV1localBucket" });

    const localFromChapters = buildLocalFallbackDirectory({
      context: withChapters.context,
      lines: normalizeL0SubtitleLines(withChapters.rawBody)
    });
    expect(localFromChapters?.chapters).toHaveLength(3);
    expect(localFromChapters?.chapters[1].title).toBe("三款高速网卡横评");

    const localFromBuckets = buildLocalFallbackDirectory({
      context: withoutChapters.context,
      lines: normalizeL0SubtitleLines(withoutChapters.rawBody)
    });
    expect(localFromBuckets?.chapters.length).toBe(6);
    expect(localFromBuckets?.chapters[0].from).toBe(0);
    expect(localFromBuckets?.chapters[0].to).toBe(300);
    expect(localFromBuckets?.chapters[3].keyEntities.length).toBeGreaterThan(0);
    expect(localFromBuckets?.chapters[3].keyEntities.every((w) => w.length >= 2)).toBe(true);

    const routeSpy = vi.fn();
    const capturedContexts: Array<Record<string, unknown>> = [];
    const result = await runLadderChat(
      {
        msg: {
          context: withoutChapters.context,
          history: [],
          prompt: "第三款网卡型号 RTL8126 功耗多少？",
          turnKind: "user",
          thinkingLevel: "off"
        },
        provider: { id: "p1", baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
        port: { postMessage: () => {} },
        signal: new AbortController().signal
      },
      {
        loadL1Index: vi.fn(async () => null),
        routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion,
        streamChat: vi.fn(async (args) => {
          capturedContexts.push((args.context ?? {}) as Record<string, unknown>);
          return { done: true as const };
        }),
        askCostGuard: vi.fn(async () => true)
      }
    );

    expect(result.transcriptMode).toBe("hybrid");
    expect(routeSpy).not.toHaveBeenCalled();
    expect(capturedContexts[0].subtitleBody).toEqual([]);
    expect(String(capturedContexts[0].staticDirectoryMarkdown)).toContain("视频 L1 章节目录");
    expect(String(capturedContexts[0].hybridRetrievalMarkdown)).toContain("Realtek RTL8126");
    expect(String(capturedContexts[0].hybridRetrievalMarkdown).length).toBeLessThan(withChapters.totalChars / 3);
  });

  it("本地目录保留重叠章节、跳过空档，末章包含结束时刻", () => {
    const lines = normalizeL0SubtitleLines([
      { from: 0, to: 4, content: "start" },
      { from: 10, to: 12, content: "shared" },
      { from: 15, to: 16, content: "middle" },
      { from: 20, to: 21, content: "gap" },
      { from: 30, to: 32, content: "finish" }
    ]);
    const chapters = [
      { from: 0, to: 15, title: "A" },
      { from: 10, to: 20, title: "B" },
      { from: 25, to: 30, title: "C" }
    ];
    const result = buildLocalFallbackDirectory({ lines, context: { chapters } });
    expect(result?.chapters).toMatchObject([
      { startLineNumber: 0, endLineNumber: 1, keyEntities: ["start", "shared"] },
      { startLineNumber: 1, endLineNumber: 2, keyEntities: ["shared", "middle"] },
      { startLineNumber: 4, endLineNumber: 4, keyEntities: ["finish"] }
    ]);
  });

  it("重复检索复用本地目录，分桶变化和清空 L0 后重新生成", () => {
    const lines = normalizeL0SubtitleLines([
      { from: 0, to: 5, content: "开头" },
      { from: 90, to: 105, content: "结尾" }
    ]);
    const input = { lines, subtitleCacheKey: "fallback-buckets", bucketSeconds: 60 };
    const first = buildLocalFallbackDirectory(input);
    expect(first?.chapters).toHaveLength(2);
    expect(buildLocalFallbackDirectory(input)?.chapters).toBe(first?.chapters);
    expect(buildLocalFallbackDirectory({ ...input, bucketSeconds: 120 })?.chapters).toHaveLength(1);
    clearL0Bm25Cache();
    expect(buildLocalFallbackDirectory(input)?.chapters).not.toBe(first?.chapters);
  });

  function memoryIndexStore() {
    const data = new Map<string, string>();
    return {
      hits: 0,
      read(key: string) {
        const value = data.get(key);
        if (value !== undefined) this.hits += 1;
        return value ?? null;
      },
      write(key: string, value: string) {
        data.set(key, value);
      }
    };
  }

  it("任务重置后复用目录和索引，追问的召回窗口与独立检索一致", async () => {
    const context = { subtitleBody: buildLongVideoFixture().rawBody, timestampsReliable: true };
    const indexStore = memoryIndexStore();
    const userPrompt = "WebAssembly SIMD 有什么性能影响？";
    await resolveLongVideoHybridContext({ context, userPrompt: "Softmax 的数值稳定性", indexStore });
    clearL0Bm25Cache();
    const next = await resolveLongVideoHybridContext({ context, userPrompt, indexStore });
    expect(indexStore.hits).toBe(2);
    expect(next.hybridRetrievalMarkdown).toContain("WebAssembly SIMD");
    clearL0Bm25Cache();
    expect(next).toEqual(await resolveLongVideoHybridContext({ context, userPrompt }));
  });

  it("同一字幕轨替换正文后，旧关键词和词频均失效", async () => {
    const indexStore = memoryIndexStore();
    const context = {
      bvid: "BV1index", cid: "1", signature: "same", timestampsReliable: true,
      subtitleBody: [{ from: 0, to: 10, content: "alpha" }]
    };
    await resolveLongVideoHybridContext({ context, userPrompt: "alpha", indexStore });
    clearL0Bm25Cache();
    const result = await resolveLongVideoHybridContext({
      context: { ...context, subtitleBody: [{ from: 0, to: 10, content: "omega" }] },
      userPrompt: "omega", indexStore
    });
    expect(indexStore.hits).toBe(0);
    expect(result.staticDirectoryMarkdown).toContain("omega");
    expect(result.hybridRetrievalMarkdown).toContain("omega");
  });

  it("复用相同正文的词频时按本次时间范围、权重和扩展词打分", () => {
    const store = memoryIndexStore();
    const content = "alpha gamma gamma";
    const before = normalizeL0SubtitleLines([{ from: 1, to: 3, content }]);
    const shifted = normalizeL0SubtitleLines([{ from: 101, to: 103, content }]);
    const query = { query: "alpha beta", expansionTerms: ["gamma"], timeRanges: [{ from: 100, to: 105 }] };
    l0Bm25.createL0ContextualBm25Index(before, {}, store);
    const actual = l0Bm25.createL0ContextualBm25Index(shifted, { k1: 2 }, store).search(query);
    expect(store.hits).toBe(1);
    expect(actual.hits[0]).toMatchObject({ coreTermCoverage: 0.5, chunk: { fromSeconds: 101 } });
    expect(actual).toEqual(l0Bm25.createL0ContextualBm25Index(shifted, { k1: 2 }).search(query));
  });

  it("批量分词保留相邻字幕的词界、分批前后的词频和并列顺序", () => {
    const lines = normalizeL0SubtitleLines([
      { from: 0, to: 1, content: "alpha" },
      { from: 1, to: 2, content: "beta" },
      { from: 2, to: 3, content: "gamma ".repeat(1363) },
      { from: 3, to: 4, content: "delta delta alpha" }
    ]);
    const result = buildLocalFallbackDirectory({ lines });
    expect(result?.chapters[0]?.keyEntities).toEqual(["gamma", "alpha", "delta", "beta"]);
  });

  it("字幕不变时，热评时间轴变化仍刷新静态目录", async () => {
    const context = {
      subtitleBody: [
        { from: 1, to: 5, content: "小麦" },
        { from: 10, to: 20, content: "面粉" }
      ],
      hotComments: [{ message: "00:00 播种\n00:10 收获" }]
    };
    const first = await resolveLongVideoHybridContext({ context, userPrompt: "你好" });
    expect(first.staticDirectoryMarkdown).toContain("收获");
    const changed = await resolveLongVideoHybridContext({
      context: { ...context, hotComments: [{ message: "00:00 耕种\n00:08 加工" }] },
      userPrompt: "你好"
    });
    expect(changed.staticDirectoryMarkdown).toContain("加工");
    expect(changed.staticDirectoryMarkdown).not.toContain("收获");
  });

  it("单次归一化与缓存复用：单轮内跨模块复用同一份归一化行引用，同片二次追问直接命中缓存与 BM25 索引", async () => {
    clearL0Bm25Cache();
    const fixture = buildSixtyKVideoFixture({ withChapters: true, bvid: "BV1singleNorm" });
    const resolveSpy = vi.spyOn(l0Bm25, "resolveCachedL0SubtitleLines");
    const indexSpy = vi.spyOn(l0Bm25, "getOrCreateL0ContextualBm25Index");

    await runLadderChat(
      {
        msg: {
          context: fixture.context,
          history: [],
          prompt: "第三款网卡型号 RTL8126 功耗多少？",
          turnKind: "user",
          thinkingLevel: "off"
        },
        provider: { id: "p1", baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
        port: { postMessage: () => {} },
        signal: new AbortController().signal
      },
      {
        loadL1Index: vi.fn(async () => null),
        routeChatCompletion: vi.fn() as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion,
        streamChat: vi.fn(async () => ({ done: true as const })),
        askCostGuard: vi.fn(async () => true)
      }
    );

    const turn1LadderResult = resolveSpy.mock.results[0]?.value as l0Bm25.ResolvedL0SubtitleLines;
    const turn1HybridResult = resolveSpy.mock.results[1]?.value as l0Bm25.ResolvedL0SubtitleLines;
    const turn1Index = indexSpy.mock.results[0]?.value as l0Bm25.L0ContextualBm25Index;
    expect(resolveSpy).toHaveBeenCalledTimes(2);
    expect(turn1HybridResult.lines).toBe(turn1LadderResult.lines);
    expect(turn1HybridResult.subtitleKey).toBe(turn1LadderResult.subtitleKey);
    expect(turn1Index.getLines()).toBe(turn1LadderResult.lines);

    await runLadderChat(
      {
        msg: {
          context: fixture.context,
          history: [
            { role: "user", content: "第三款网卡型号 RTL8126 功耗多少？" },
            { role: "assistant", content: "第三款网卡是 Realtek RTL8126，满载功耗 1.8W。" }
          ],
          prompt: "它有什么缺点？",
          turnKind: "user",
          transcriptMode: "hybrid",
          thinkingLevel: "off"
        },
        provider: { id: "p1", baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
        port: { postMessage: () => {} },
        signal: new AbortController().signal
      },
      {
        loadL1Index: vi.fn(async () => null),
        routeChatCompletion: vi.fn() as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion,
        streamChat: vi.fn(async () => ({ done: true as const })),
        askCostGuard: vi.fn(async () => true)
      }
    );

    const turn2LadderResult = resolveSpy.mock.results[2]?.value as l0Bm25.ResolvedL0SubtitleLines;
    const turn2HybridResult = resolveSpy.mock.results[3]?.value as l0Bm25.ResolvedL0SubtitleLines;
    const turn2Index = indexSpy.mock.results[1]?.value as l0Bm25.L0ContextualBm25Index;
    expect(turn2LadderResult.lines).toBe(turn1LadderResult.lines);
    expect(turn2HybridResult.lines).toBe(turn1LadderResult.lines);
    expect(turn2Index).toBe(turn1Index);
  });

  it("多轮指代扩展：从上轮 user + assistant 前 300 字提取实体与时间戳锚点并入 0.35 权重，L1 路由 recentHint 扩展至 280 字", async () => {
    const fixture = buildSixtyKVideoFixture({ withChapters: true, bvid: "BV1coref" });
    const longAssistantReply =
      "第三款网卡型号是 Realtek RTL8126，位于 18:00 附近，实测满载功耗 1.8W，温度很低。" +
      "补充说明内容。".repeat(60) +
      "尾部三百字之外不应提取的专词ZZZTAIL999";
    const history: ChatMessage[] = [
      { role: "user", content: "第三款网卡型号是什么？" },
      { role: "assistant", content: longAssistantReply }
    ];

    const expanded = extractPriorTurnExpansion(history, normalizeL0SubtitleLines(fixture.rawBody));
    expect(expanded.expansionTerms).toContain("rtl8126");
    expect(expanded.expansionTerms).toContain("realtek");
    expect(expanded.expansionTerms).not.toContain("zzztail999");
    expect(expanded.anchorTimestamps).toContain(1080);

    const routerMessages = buildL1RouterMessages({
      l1DirectoryPrompt: "[0:00-10:00] 开箱",
      userPrompt: "它有什么缺点？",
      history
    });
    const hintLine = routerMessages[1].content.split("\n").find((l) => l.startsWith("上一轮用户问题参考：")) ?? "";
    expect(hintLine.length).toBeGreaterThan(150);
    expect(hintLine.length - "上一轮用户问题参考：".length).toBeLessThanOrEqual(RECENT_TURN_HINT_MAX_CHARS);

    const resolved = await resolveLongVideoHybridContext({
      context: fixture.context,
      userPrompt: "它有什么缺点？",
      history,
      l1Index: null,
      provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
      routeChatCompletion: vi.fn(async () => JSON.stringify({ mode: "expand", ranges: [{ from: "10:00", to: "20:00" }], terms: ["缺点"] })) as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });

    expect(resolved.hybridRetrievalMarkdown).toContain("老版本 Linux 内核缺少原生驱动");
  });

  it("高置信 Contextual BM25 命中（Top-1 > mean + 2.8*std 且核心词覆盖 >= 80%）免路由跳过 routeChatCompletion", async () => {
    const { rawBody, l1Index } = buildLongVideoFixture();
    const augmentedBody = rawBody.map((item, idx) =>
      idx === 55
        ? { ...item, content: "这一段独家实测 Marvell AQC113C 万兆网卡在雷电4扩展坞下的链路延迟" }
        : item
    );
    const routeSpy = vi.fn();

    const result = await resolveLongVideoHybridContext({
      context: { bvid: "BV1bypassTest", cid: "1001", subtitleBody: augmentedBody, videoDuration: 2700 },
      userPrompt: "Marvell AQC113C 链路延迟",
      l1Index,
      provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" },
      routeChatCompletion: routeSpy as unknown as typeof import("../../apps/extension/src/ai/completion.js").chatCompletion
    });

    expect(routeSpy).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      mode: "hybrid-single-hop",
      routerBypassed: true,
      degraded: false
    });
    expect(result.hybridRetrievalMarkdown).toContain("Marvell AQC113C");
  });

  it("RRF 融合排序在候选超 80,000 字符时保留视频末尾 5 分钟高分滑窗并保持时间升序输出", async () => {
    const rawBody: Array<{ from: number; to: number; content: string }> = [];
    for (let i = 0; i < 200; i += 1) {
      const from = i * 18;
      const to = from + 17;
      let content = `前中段第${i}句长篇基础背景铺垫与例行说明：` + "示例铺垫文字内容数据对比。".repeat(48);
      if (i === 190) {
        content = "视频最后五分钟重磅揭示量子纠错阈值表面码实测突破关键参数 AlphaQubit-9981 结论。" + "详情说明。".repeat(20);
      }
      rawBody.push({ from, to, content });
    }
    const lines = normalizeL0SubtitleLines(rawBody);
    const totalChars = lines.reduce((s, l) => s + l.content.length, 0);
    expect(totalChars).toBeGreaterThan(STAGE_B_TOTAL_SUBTITLE_MAX_CHARS);

    const chunks = l0Bm25.buildL0SemanticChunks(lines);
    const lateChunk = chunks.find((c) => c.bodyText.includes("AlphaQubit-9981"))!;
    expect(lateChunk).toBeDefined();

    const earlyFillerChunks = chunks.filter((c) => c.fromSeconds < 3200);
    const earlyFillerChars = earlyFillerChunks.reduce(
      (sum, ch) => sum + ch.lines.reduce((s, l) => s + l.content.length, 0),
      0
    );
    expect(earlyFillerChars).toBeGreaterThan(STAGE_B_TOTAL_SUBTITLE_MAX_CHARS);
    const earlyFillerIndexes = earlyFillerChunks.map((c) => c.chunkIndex);

    const packed = fuseAndPackRrfChunks({
      lines,
      chunks,
      rankedSources: [
        { source: "l1", weight: RRF_WEIGHT_L1, chunkIndexes: earlyFillerIndexes },
        { source: "bm25", weight: RRF_WEIGHT_BM25, chunkIndexes: [lateChunk.chunkIndex, earlyFillerIndexes[0]] }
      ],
      maxInjectedChars: STAGE_B_TOTAL_SUBTITLE_MAX_CHARS
    });

    expect(packed.injectedChars).toBeLessThanOrEqual(STAGE_B_TOTAL_SUBTITLE_MAX_CHARS);
    expect(packed.truncated).toBe(true);
    const flattenedLines = packed.windows.flatMap((w) => w.lines);
    expect(flattenedLines.some((l) => l.content.includes("AlphaQubit-9981"))).toBe(true);
    for (let i = 1; i < flattenedLines.length; i += 1) {
      expect(flattenedLines[i].lineNumber).toBeGreaterThan(flattenedLines[i - 1].lineNumber);
    }
    expect(packed.windows.at(-1)?.lines.some((l) => l.content.includes("AlphaQubit-9981"))).toBe(true);
  });

  it("timestampsReliable=false 时混合召回不向召回窗口与锚点上下文拼接伪时间戳", async () => {
    const rawBody = Array.from({ length: 40 }, (_, i) => ({
      from: 0,
      to: 0,
      content:
        i === 12
          ? "这一段专门讨论 FlashAttention 分块矩阵计算与数值稳定性细节"
          : `第 ${i} 句无时间戳转写内容`
    }));

    const result = await resolveLongVideoHybridContext({
      context: {
        bvid: "BV1hybridNoTs",
        cid: "2001",
        subtitleBody: rawBody,
        timestampsReliable: false
      },
      userPrompt: "FlashAttention 分块矩阵计算讲了什么？",
      l1Index: null,
      provider: { baseUrl: "https://api.example.com/v1", model: "qwen-plus", apiKey: "sk" }
    });

    expect(result.hybridRetrievalMarkdown).toContain("FlashAttention 分块矩阵计算");
    expect(result.hybridRetrievalMarkdown).toContain("## 召回的原始字幕片段");
    expect(result.hybridRetrievalMarkdown).not.toContain("按时间顺序");
    expect(result.hybridRetrievalMarkdown).not.toMatch(/\[0:00(?:-0:00)?\]/);
    expect(result.staticDirectoryMarkdown).toBe("");
  });
});
