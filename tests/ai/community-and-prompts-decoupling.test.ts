import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { buildContentPagesHtml } from "../../packages/reader/src/ui/settings/templates/content-pages.js";
import {
  computeContextStateSignature,
  createReaderContextPayload
} from "@biliscript/core/settings/context-payload";
import {
  clearL0Bm25Cache,
  getOrCreateL0ContextualBm25Index,
  resolveCachedL0SubtitleLines,
  stripCommunityFlagsFromContextSignature
} from "@biliscript/core/ai/l0-bm25";
import {
  buildImmutableAiSystemBaseProtocol,
  buildMessages,
  isVideoNoteTurn
} from "@biliscript/core/ai/context";
import {
  FETCH_DANMAKU_SUMMARY_TOOL_NAME,
  runToolLoop,
  serializeDanmakuSummary
} from "../../apps/extension/src/ai/tool-loop.js";
import { attachOffscreenChatPort } from "../../apps/extension/src/entry/offscreen-chat-port.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import { loadCachedOverviewAnalysis, runOverviewAnalysis } from "../../apps/extension/src/ai/analysis-orchestrate.js";
import { buildClipOverviewIdentity, clearL1IndexMemoryCache, loadL1Index, removeL1Index } from "../../apps/extension/src/ai/l1-chapter-index.js";
import { UNTRUSTED_COMMUNITY_CONTEXT_TAG } from "@biliscript/core/shared/community-context";
import type { AiProvider, ChatMessage, DanmakuDigest, HotComment } from "@biliscript/core/ai/types";
import type { RunLadderChatArgs } from "../../apps/extension/src/ai/ladder.js";
import { buildAnalysisFinalCacheKey } from "../../apps/extension/src/ai/l1-chapter-index.js";

const SAMPLE_COMMENTS: HotComment[] = [
  {
    uname: "技术UP",
    like: 120,
    isAuthor: true,
    pinned: true,
    message: "置顶勘误：参数名应为 --minify"
  },
  {
    uname: "热心观众",
    like: 95,
    message: "Windows 路径含空格需加引号"
  }
];

const SAMPLE_DANMAKU: DanmakuDigest = {
  upItems: [{ timeSec: 25, content: "UP 主弹幕补充：实测需要 Node 22", count: 1, weight: 10, isUp: true }],
  featuredItems: [{ timeSec: 40, content: "前方高能名场面", count: 6, weight: 9, isUp: false }],
  sampledSegments: 1,
  totalSegments: 1,
  totalRawCount: 12
};

const SAMPLE_PROVIDER: AiProvider = {
  id: "p1",
  name: "MockProvider",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test",
  model: "mock-model"
};

describe("Issue #186 Pillar 1: 设置页迁移、BM25 缓存签名剥离与成稿笔记社区注入", () => {
  beforeEach(() => {
    clearL0Bm25Cache();
  });

  it("设置页将评论与弹幕开关迁入独立「AI 对话」卡片并更新文案与悬停提示", () => {
    const html = buildContentPagesHtml();
    const overviewStart = html.indexOf('data-settings-section="overview"');
    const chatStart = html.indexOf('data-settings-section="chat"');
    const promptStart = html.indexOf('data-settings-section="system-prompt"');

    expect(overviewStart).toBeGreaterThan(-1);
    expect(chatStart).toBeGreaterThan(overviewStart);
    expect(promptStart).toBeGreaterThan(chatStart);

    const overviewSlice = html.slice(overviewStart, chatStart);
    const chatSlice = html.slice(chatStart, promptStart);

    expect(overviewSlice).not.toContain('id="summaryIncludeComments"');
    expect(overviewSlice).not.toContain('id="summaryIncludeDanmaku"');

    expect(chatSlice).toContain('<div class="biliscript-set-h">AI 对话</div>');
    expect(chatSlice).toContain('id="summaryIncludeComments"');
    expect(chatSlice).toContain('id="summaryIncludeDanmaku"');
    expect(chatSlice).toContain("对话初始上下文附带评论区");
    expect(chatSlice).toContain(">对话初始上下文附带弹幕</span>");
    expect(chatSlice).toContain(">仅 B 站生效</p>");
    expect(chatSlice).toContain("按需调用评论工具查询");
    expect(chatSlice).toContain("按需调用弹幕工具查询");
  });

  it("切换评论/弹幕预注入开关不改变 BM25 纯字幕词法分块缓存键且复用同一索引实例", () => {
    const body = [
      { from: 0, to: 15, content: "第一节讲解词法检索与 BM25 打分公式" },
      { from: 15, to: 30, content: "第二节讨论长视频章节路由与召回融合" }
    ];
    const baseClip = {
      site: "bilibili" as const,
      bvid: "BV1bm250001",
      cid: "9001",
      subtitleBody: body,
      selectedSubtitleId: "s-1",
      selectedSubtitleLang: "zh-CN",
      subtitleFetchState: "ready" as const
    };
    const sigOff = computeContextStateSignature(
      createReaderContextPayload({
        clip: baseClip,
        settings: { summaryIncludeComments: false, summaryIncludeDanmaku: false },
        url: "https://www.bilibili.com/video/BV1bm250001/"
      })
    );
    const sigOn = computeContextStateSignature(
      createReaderContextPayload({
        clip: baseClip,
        settings: { summaryIncludeComments: true, summaryIncludeDanmaku: true },
        url: "https://www.bilibili.com/video/BV1bm250001/"
      })
    );

    expect(sigOff).not.toBe(sigOn);
    expect(stripCommunityFlagsFromContextSignature(sigOff)).toBe(
      stripCommunityFlagsFromContextSignature(sigOn)
    );

    const resolvedOff = resolveCachedL0SubtitleLines(body, {
      signature: sigOff,
      bvid: "BV1bm250001",
      cid: "9001"
    });
    const indexOff = getOrCreateL0ContextualBm25Index({
      subtitleKey: resolvedOff.subtitleKey,
      lines: resolvedOff.lines
    });

    const resolvedOn = resolveCachedL0SubtitleLines(body, {
      signature: sigOn,
      bvid: "BV1bm250001",
      cid: "9001"
    });
    const indexOn = getOrCreateL0ContextualBm25Index({
      subtitleKey: resolvedOn.subtitleKey,
      lines: resolvedOn.lines
    });

    expect(resolvedOn.subtitleKey).toBe(resolvedOff.subtitleKey);
    expect(indexOn).toBe(indexOff);
  });

  it("开关关闭时普通对话不静态预注入社区文本，成稿笔记回合仍恒定注入评论与 B 站弹幕", () => {
    const sharedContext = {
      site: "bilibili" as const,
      title: "构建优化",
      author: "技术UP",
      subtitleBody: [{ from: 0, to: 10, content: "字幕正文" }],
      hotComments: SAMPLE_COMMENTS,
      hotCommentsStatus: "present" as const,
      danmakuDigest: SAMPLE_DANMAKU,
      danmakuStatus: "present" as const,
      summaryIncludeComments: false,
      summaryIncludeDanmaku: false
    };

    const normalMessages = buildMessages({
      context: sharedContext,
      turnKind: "user",
      userPrompt: "总结一下"
    });
    const normalSystem = String(normalMessages[0]?.content || "");
    expect(normalSystem).not.toContain("置顶勘误：参数名应为 --minify");
    expect(normalSystem).not.toContain("UP 主弹幕补充：实测需要 Node 22");

    const noteMessages = buildMessages({
      context: sharedContext,
      turnKind: "video-note",
      userPrompt: "请整理为视频笔记"
    });
    const noteSystem = String(noteMessages[0]?.content || "");
    expect(noteSystem).toContain("置顶勘误：参数名应为 --minify");
    expect(noteSystem).toContain("UP 主弹幕补充：实测需要 Node 22");
    expect(noteSystem).toContain(UNTRUSTED_COMMUNITY_CONTEXT_TAG);
  });
});

describe("Issue #186 Pillar 2: 常驻按需热评工具（含 YouTube 宿主按需拉取）与 B 站弹幕摘要工具", () => {
  it("serializeDanmakuSummary 正确封装 present / empty / fetch_failed 状态与证据状态行", () => {
    const present = serializeDanmakuSummary({ digest: SAMPLE_DANMAKU, status: "present" });
    expect(present).toContain(`<${UNTRUSTED_COMMUNITY_CONTEXT_TAG} status="present">`);
    expect(present).toContain("UP 主弹幕：");
    expect(present).toContain("高权精选弹幕：");
    expect(present).toContain("证据状态：danmakuStatus=present");

    const empty = serializeDanmakuSummary({ digest: null, status: "empty" });
    expect(empty).toContain(`<${UNTRUSTED_COMMUNITY_CONTEXT_TAG} status="empty">`);
    expect(empty).toContain("证据状态：danmakuStatus=empty");

    const failed = serializeDanmakuSummary({ digest: null, status: "fetch_failed", error: "HTTP 412" });
    expect(failed).toContain(`<${UNTRUSTED_COMMUNITY_CONTEXT_TAG} status="fetch_failed">`);
    expect(failed).toContain("HTTP 412");
    expect(failed).toContain("证据状态：danmakuStatus=fetch_failed");
  });

  it("runToolLoop 在单轮中注册 fetch_danmaku_summary 并执行单次调用上限保护", async () => {
    const fetchDanmakuSummary = vi.fn(async () => ({ digest: SAMPLE_DANMAKU, status: "present" as const }));
    let round = 0;
    const toolResultContents: string[] = [];

    const fetchImpl = vi.fn(async (_url: string, init?: RequestInit) => {
      round += 1;
      const body = JSON.parse(String(init?.body || "{}")) as {
        tools?: Array<{ function?: { name?: string } }>;
        messages?: Array<{ role?: string; content?: string }>;
      };
      if (round === 1) {
        expect(body.tools?.some((t) => t.function?.name === FETCH_DANMAKU_SUMMARY_TOOL_NAME)).toBe(true);
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: "",
                  tool_calls: [
                    { id: "dm_1", type: "function", function: { name: FETCH_DANMAKU_SUMMARY_TOOL_NAME, arguments: "{}" } },
                    { id: "dm_2", type: "function", function: { name: FETCH_DANMAKU_SUMMARY_TOOL_NAME, arguments: "{}" } }
                  ]
                },
                finish_reason: "tool_calls"
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      for (const m of body.messages ?? []) {
        if (m.role === "tool" && typeof m.content === "string") {
          toolResultContents.push(m.content);
        }
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: "弹幕都在刷前方高能。" }, finish_reason: "stop" }]
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    });

    const result = await runToolLoop({
      requestProfile: {
        provider: SAMPLE_PROVIDER,
        stream: false,
        includeWebSearchTool: false,
        http: createBrowserHttpStreamPort({ fetchImpl: fetchImpl as unknown as typeof fetch })
      },
      messages: [
        { role: "system", content: "系统" },
        { role: "user", content: "弹幕在刷什么？" }
      ],
      maxToolCalls: 0,
      executeSearch: async () => ({ results: [], platform: "none" }),
      fetchDanmakuSummary
    });

    expect(result).toBe("弹幕都在刷前方高能。");
    expect(fetchDanmakuSummary).toHaveBeenCalledTimes(1);
    expect(toolResultContents[0]).toContain("UP 主弹幕补充：实测需要 Node 22");
    expect(toolResultContents[1]).toContain("本轮已获取过视频弹幕摘要");
  });

  it("offscreen-chat-port 在开关关闭时仍常驻注册 B 站热评+弹幕工具，YouTube 按需经端口向宿主拉取热评", async () => {
    const prevChrome = globalThis.chrome;
    globalThis.chrome = {
      runtime: {
        lastError: null,
        sendMessage: vi.fn((msg: { type?: string }, cb?: (resp: unknown) => void) => {
          const resp =
            msg.type === "resolve-ai-provider"
              ? { ok: true, provider: SAMPLE_PROVIDER, apiKey: "sk-test" }
              : { ok: true, granted: true, status: "granted" };
          cb?.(resp);
          return Promise.resolve(resp);
        })
      },
      permissions: {
        contains: vi.fn(async () => true)
      }
    } as unknown as typeof chrome;

    try {
      const capturedArgs: RunLadderChatArgs[] = [];
      const listeners: Array<(msg: unknown) => void> = [];
      const posted: Array<Record<string, unknown>> = [];
      let resolveTurn: (() => void) | null = null;
      const fakePort = {
        name: "offscreen-chat",
        postMessage: vi.fn((payload: Record<string, unknown>) => {
          posted.push(payload);
          if (payload.type === "community-fetch-request" && typeof payload.requestId === "string") {
            queueMicrotask(() => {
              for (const fn of listeners) {
                if (payload.kind === "danmaku") {
                  fn({
                    action: "community-fetch-result",
                    requestId: payload.requestId,
                    kind: "danmaku",
                    digest: SAMPLE_DANMAKU,
                    status: "present"
                  });
                } else {
                  fn({
                    action: "community-fetch-result",
                    requestId: payload.requestId,
                    kind: "hot-comments",
                    comments: [{ uname: "@yt_user", like: 42, message: "Great breakdown!" }],
                    status: "present"
                  });
                }
              }
            });
          }
          if (payload.type === "done" || payload.type === "error") {
            resolveTurn?.();
            resolveTurn = null;
          }
        }),
        onMessage: {
          addListener: (fn: (msg: unknown) => void) => {
            listeners.push(fn);
          }
        },
        onDisconnect: {
          addListener: vi.fn()
        }
      } as unknown as chrome.runtime.Port;

      attachOffscreenChatPort(fakePort, {
        subtitleSlot: createSubtitleBodySlot(),
        loadLadder: async () =>
          (async (args: RunLadderChatArgs) => {
            capturedArgs.push(args);
            if (args.msg.context?.site === "bilibili" && args.fetchDanmakuSummary) {
              const dm = await args.fetchDanmakuSummary();
              expect(dm).toEqual({
                digest: SAMPLE_DANMAKU,
                status: "present"
              });
            }
            if (args.msg.context?.site === "youtube" && args.fetchHotComments) {
              const ytComments = await args.fetchHotComments();
              expect(ytComments).toEqual({
                comments: [{ uname: "@yt_user", like: 42, message: "Great breakdown!" }],
                status: "present"
              });
            }
            args.port.postMessage({ type: "done" });
            return {};
          }) as typeof import("../../apps/extension/src/ai/ladder.js").runLadderChat
      });

      const emit = (msg: Record<string, unknown>) =>
        new Promise<void>((resolve) => {
          resolveTurn = resolve;
          for (const fn of listeners) {
            void fn(msg);
          }
        });

      await emit({
        action: "chat",
        providerId: "p1",
        prompt: "评论区和弹幕怎么看？",
        contextKey: "bili:BV1tool001:555",
        context: {
          site: "bilibili",
          bvid: "BV1tool001",
          aid: "777",
          cid: "555",
          subtitleBody: [{ from: 0, to: 10, content: "正文" }],
          summaryIncludeComments: false,
          summaryIncludeDanmaku: false,
          isVideoContext: true
        }
      });

      expect(capturedArgs[0]?.fetchHotComments).toBeTypeOf("function");
      expect(capturedArgs[0]?.fetchDanmakuSummary).toBeTypeOf("function");

      await emit({
        action: "chat",
        providerId: "p1",
        prompt: "What do comments say?",
        contextKey: "yt:dQw4w9WgXcQ",
        context: {
          site: "youtube",
          bvid: "dQw4w9WgXcQ",
          cid: "yt",
          url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
          subtitleBody: [{ from: 0, to: 10, content: "Hello" }],
          hotComments: [],
          hotCommentsStatus: "empty",
          summaryIncludeComments: false,
          summaryIncludeDanmaku: false,
          isVideoContext: true
        }
      });

      expect(capturedArgs[1]?.fetchHotComments).toBeTypeOf("function");
      expect(capturedArgs[1]?.fetchDanmakuSummary).toBeUndefined();
      expect(posted.some((m) => m.type === "community-fetch-request" && m.kind === "danmaku")).toBe(true);
      expect(posted.some((m) => m.type === "community-fetch-request" && m.kind === "hot-comments")).toBe(true);
    } finally {
      globalThis.chrome = prevChrome;
    }
  });
});

describe("Issue #186 Pillar 3: 自定义系统提示词叠加底座与成稿笔记彻底隔离", () => {
  const RESTRICTIVE_CUSTOM_PROMPT = "所有回答不超过两句话，不要使用代码块";

  it("普通对话保留不可变核心系统协议底座与最高优先级微件协议，并将用户自定义提示词作为「用户附加偏好」追加其后", () => {
    const base = buildImmutableAiSystemBaseProtocol("bilibili");
    expect(base).toContain("同音错别字");
    expect(base).toContain("严禁用反引号或代码块包裹");
    expect(base).toContain("biliscript-quiz");
    expect(base).toContain("biliscript-clips");
    expect(base).toContain("widget");
    expect(base).toContain("最高格式优先级");

    const messages = buildMessages({
      context: {
        site: "bilibili",
        title: "算法讲解",
        author: "算法UP",
        subtitleBody: [{ from: 0, to: 10, content: "今天讲快速排序" }]
      },
      turnKind: "user",
      systemPrompt: RESTRICTIVE_CUSTOM_PROMPT,
      userPrompt: "/quiz"
    });
    const sys = String(messages[0]?.content || "");
    const baseIdx = sys.indexOf("# 核心系统协议（不可覆盖）");
    const widgetIdx = sys.indexOf("# 视频原生声明式微件规范");
    const prefIdx = sys.indexOf("# 用户附加偏好");

    expect(baseIdx).toBeGreaterThanOrEqual(0);
    expect(widgetIdx).toBeGreaterThan(baseIdx);
    expect(prefIdx).toBeGreaterThan(widgetIdx);
    expect(sys).toContain(RESTRICTIVE_CUSTOM_PROMPT);
  });

  it("成稿笔记回合（turnKind=video-note）彻底隔离聊天自定义系统提示词", () => {
    expect(isVideoNoteTurn("video-note")).toBe(true);
    expect(isVideoNoteTurn("user")).toBe(false);
    expect(isVideoNoteTurn("player-ai")).toBe(false);

    const messages = buildMessages({
      context: {
        site: "bilibili",
        title: "算法讲解",
        author: "算法UP",
        subtitleBody: [{ from: 0, to: 10, content: "今天讲快速排序" }]
      },
      turnKind: "video-note",
      systemPrompt: RESTRICTIVE_CUSTOM_PROMPT,
      userPrompt: "请整理为完整视频笔记"
    });
    const sys = String(messages[0]?.content || "");
    expect(sys).not.toContain(RESTRICTIVE_CUSTOM_PROMPT);
    expect(sys).not.toContain("# 用户附加偏好");
    expect(sys).toContain("B 站视频");
  });
});

describe("Issue #186 Pillar 4: 长视频章节语义索引持久化门控放宽", () => {
  beforeEach(async () => {
    clearL1IndexMemoryCache();
    void buildAnalysisFinalCacheKey;
  });

  it("关闭「AI 精选金句」仅保留章节生成时，仍正常持久化 L1 章节索引且金句列表为空数组", async () => {
    const context = {
      site: "bilibili" as const,
      bvid: "BV1l1relax01",
      cid: "4001",
      title: "长视频架构拆解",
      author: "架构师UP",
      videoDuration: 120,
      selectedSubtitleId: "s-relax-1",
      subtitleLang: "zh-CN",
      subtitleBody: [
        { from: 0, to: 60, content: "第一章讲解索引设计" },
        { from: 60, to: 120, content: "第二章讲解召回优化" }
      ]
    };
    const identity = buildClipOverviewIdentity(context, { summary: true, chapters: true, quotes: false });
    await removeL1Index(identity.l1Key);

    const analysis = await runOverviewAnalysis(
      {
        provider: SAMPLE_PROVIDER,
        context,
        forceRefresh: true,
        sections: { summary: true, chapters: true, quotes: false }
      },
      {
        chatCompletion: vi.fn(async ({ onEvent }) => {
          const json = JSON.stringify({
            summary: "全片围绕索引设计与召回优化展开。",
            chapters: [
              { title: "索引设计", timestamp: "0:00", timestampSeconds: 0, summary: "讲解数据结构" },
              { title: "召回优化", timestamp: "1:00", timestampSeconds: 60, summary: "讲解 BM25 融合" }
            ],
            keyQuotes: []
          });
          onEvent?.({ type: "token", data: json });
          return json;
        })
      }
    );

    expect(analysis.chapters).toHaveLength(2);
    expect(analysis.quotes).toEqual([]);

    clearL1IndexMemoryCache();
    const persisted = await loadL1Index(identity.l1Key);
    expect(persisted).not.toBeNull();
    expect(persisted?.chapters).toHaveLength(2);
    expect(persisted?.quotes).toEqual([]);
    expect(persisted?.globalSummary).toBe("全片围绕索引设计与召回优化展开。");
  });

  it("同时关闭「AI 生成全片简介」与「AI 精选金句」仅开章节生成时，全局摘要回退视频标题并支持缓存命中回填 L1 索引", async () => {
    const context = {
      site: "bilibili" as const,
      bvid: "BV1l1relax02",
      cid: "4002",
      title: "纯章节模式标题兜底",
      author: "架构师UP",
      videoDuration: 120,
      selectedSubtitleId: "s-relax-2",
      subtitleLang: "zh-CN",
      subtitleBody: [
        { from: 0, to: 60, content: "开篇背景" },
        { from: 60, to: 120, content: "核心结论" }
      ]
    };
    const sections = { summary: false, chapters: true, quotes: false };
    const identity = buildClipOverviewIdentity(context, sections);
    await removeL1Index(identity.l1Key);

    await runOverviewAnalysis(
      {
        provider: SAMPLE_PROVIDER,
        context,
        forceRefresh: true,
        sections
      },
      {
        chatCompletion: vi.fn(async ({ onEvent }) => {
          const json = JSON.stringify({
            summary: "",
            chapters: [
              { title: "开篇背景", timestamp: "0:00", timestampSeconds: 0, summary: "介绍背景" },
              { title: "核心结论", timestamp: "1:00", timestampSeconds: 60, summary: "给出结论" }
            ],
            keyQuotes: []
          });
          onEvent?.({ type: "token", data: json });
          return json;
        })
      }
    );

    const persisted = await loadL1Index(identity.l1Key);
    expect(persisted).not.toBeNull();
    expect(persisted?.globalSummary).toBe("纯章节模式标题兜底");
    expect(persisted?.quotes).toEqual([]);
    expect(persisted?.chapters).toHaveLength(2);

    await removeL1Index(identity.l1Key);
    clearL1IndexMemoryCache();
    expect(await loadL1Index(identity.l1Key)).toBeNull();

    const cached = await loadCachedOverviewAnalysis(context, sections);
    expect(cached).not.toBeNull();
    const backfilled = await loadL1Index(identity.l1Key);
    expect(backfilled).not.toBeNull();
    expect(backfilled?.globalSummary).toBe("纯章节模式标题兜底");
    expect(backfilled?.chapters).toHaveLength(2);
    expect(backfilled?.quotes).toEqual([]);
  });

  it("关闭「AI 生成章节与小结」时不持久化 L1 章节索引", async () => {
    const context = {
      site: "bilibili" as const,
      bvid: "BV1l1relax03",
      cid: "4003",
      title: "仅简介模式",
      author: "UP",
      videoDuration: 60,
      selectedSubtitleId: "s-relax-3",
      subtitleLang: "zh-CN",
      subtitleBody: [{ from: 0, to: 60, content: "内容" }]
    };
    const sections = { summary: true, chapters: false, quotes: false };
    const identity = buildClipOverviewIdentity(context, sections);
    await removeL1Index(identity.l1Key);

    await runOverviewAnalysis(
      {
        provider: SAMPLE_PROVIDER,
        context,
        forceRefresh: true,
        sections
      },
      {
        chatCompletion: vi.fn(async ({ onEvent }) => {
          const json = JSON.stringify({
            summary: "仅生成简介。",
            chapters: [],
            keyQuotes: []
          });
          onEvent?.({ type: "token", data: json });
          return json;
        })
      }
    );

    expect(await loadL1Index(identity.l1Key)).toBeNull();
  });
});
