import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatSessionMessage, OrdinaryConversation } from "@biliscript/core/ai/conversation-types";
import { historyFingerprint } from "@biliscript/core/ai/compaction";
import { buildMessages } from "@biliscript/core/ai/context";
import { GENERAL_MAIN_STREAM_ID, generateConversationId } from "@biliscript/core/ai/conversation";
import type { ToolStatusPayload } from "@biliscript/core/ai/tool-loop";
import { subtitleSourceKey } from "@biliscript/core/subtitle/source-key";
import { biliChatInputs } from "@biliscript/core/bilibili/chat-input";
import { compactConversation, generate, type GenerationConfig } from "../../packages/mobile-core/src/core-worker/ai";
import { ANDROID_LOGIN_REQUIRED_ERROR, createBiliAuthService } from "../../packages/mobile-core/src/core-worker/auth";
import {
  createBiliChatTools,
  type CreateBiliChatToolsDeps,
  GET_BILI_DANMAKU_SUMMARY_TOOL_NAME,
  GET_BILI_HOT_COMMENTS_TOOL_NAME,
  GET_BILI_SUBTITLES_TOOL_NAME,
  GET_BILI_VIDEO_INFO_TOOL_NAME,
  QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME
} from "../../packages/mobile-core/src/core-worker/bili-chat-tools";
import { createHistory, GENERAL_CHAT_CONTEXT_KEY } from "../../packages/mobile-core/src/core-worker/history";
import { createHttpPort } from "../../packages/mobile-core/src/core-worker/http";
import { createPublicReader, saveAsr } from "../../packages/mobile-core/src/core-worker/public-reader";
import { installWorkerStorage } from "../helpers/android-cache-storage";

afterEach(() => {
  vi.unstubAllGlobals();
});

function setupWorkerMocks(handler: (url: string, body: string) => { status?: number; body: string | Uint8Array; headers?: Record<string, string> }) {
  const { activeClips, cache, generalIndex, fullReads } = installWorkerStorage();
  const bodies = new Map<string, Uint8Array[]>();
  const requestedUrls: string[] = [];
  const requestBodies: string[] = [];
  const events: Array<Record<string, unknown>> = [];

  vi.stubGlobal("__aiEvent", (raw: string) => {
    events.push(JSON.parse(raw));
  });

  let nextId = 0;
  vi.stubGlobal("__httpReserve", () => String(++nextId));
  vi.stubGlobal("__httpOpen", async (id: string, options: string, body: Uint8Array | null) => {
    const parsed = JSON.parse(options);
    const url = String(parsed.url);
    const decodedBody = body ? new TextDecoder().decode(body) : "";
    requestedUrls.push(url);
    requestBodies.push(decodedBody);
    const result = handler(url, decodedBody);
    const bytes = result.body instanceof Uint8Array ? result.body : new TextEncoder().encode(result.body);
    bodies.set(id, [bytes]);
    return JSON.stringify({ status: result.status ?? 200, url, headers: result.headers ?? {} });
  });
  vi.stubGlobal("__httpRead", async (id: string) => bodies.get(id)?.shift() ?? null);
  vi.stubGlobal("__httpCancel", (id: string) => {
    bodies.delete(id);
  });

  const http = createHttpPort();
  const auth = createBiliAuthService(http);
  return { http, auth, requestedUrls, requestBodies, events, activeClips, cache, generalIndex, fullReads };
}

function setupChatTools(
  { http, auth }: ReturnType<typeof setupWorkerMocks>,
  transcript?: CreateBiliChatToolsDeps["transcript"]
) {
  const controller = new AbortController();
  const { tools, readUserLinks } = createBiliChatTools({
    http, auth, signal: controller.signal, ...(transcript ? { transcript } : {})
  });
  const statuses: ToolStatusPayload[] = [];
  async function runTool(name: string, args: Record<string, unknown>) {
    const descriptor = tools.find((tool) => tool.name === name);
    if (!descriptor) throw new Error(`missing tool ${name}`);
    const rawArguments = JSON.stringify(args);
    return descriptor.execute({
      call: { id: `call_${name}`, type: "function", function: { name, arguments: rawArguments } },
      rawArguments,
      parsedArgs: args,
      signal: controller.signal,
      hopIndex: 1,
      emitStatus: (payload) => statuses.push(payload),
      emitNotice: () => {}
    });
  }
  return { tools, runTool, statuses, controller, readUserLinks };
}

function articleWorker() {
  return setupWorkerMocks(url => {
    const { pathname, searchParams } = new URL(url);
    if (pathname === "/dynamic") return {
      status: 302, headers: { location: "https://t.bilibili.com/112233445566778899?share_source=copy" }, body: ""
    };
    if (pathname === "/video") return {
      status: 302, headers: { location: "https://www.bilibili.com/video/av42?p=2" }, body: ""
    };
    if (pathname === "/outside") return {
      status: 302, headers: { location: "https://t.bilibili.com.invalid/123" }, body: ""
    };
    if (pathname === "/x/polymer/web-dynamic/v1/opus/detail") return { body: JSON.stringify({ code: 0, data: { item: {
      basic: { comment_type: 17, comment_id_str: "112233445566778899" },
      modules: [
        { module_author: { name: "测试作者", mid: 42 } },
        { module_content: { paragraphs: [
          { text: { nodes: [{ word: { words: "复核图文中的数据 BV17x411w7KC" } }] } },
          { pic: { pics: [{ url: "https://i0.hdslb.com/bfs/new_dyn/a.jpg" }] } }
        ] } }
      ]
    } } }) };
    if (pathname === "/x/article/view") return { body: JSON.stringify({ code: 0, data: {
      title: "复核指南", content: "<p>查阅原始资料</p>", is_preview: searchParams.get("id") === "9"
    } }) };
    if (pathname === "/x/v2/reply/main") return { body: JSON.stringify({ code: 0, data: {
      replies: [{ rpid: 2, member: { uname: "乙" }, content: { message: "分母有误" } }]
    } }) };
    if (pathname === "/v1/chat/completions") return {
      body: 'data: {"choices":[{"index":0,"delta":{"content":"复核结果"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    };
    return { status: 404, body: "{}" };
  });
}

describe("移动端图文阅读", () => {
  it("分享短链按目标类型分流，读取动态不建视频历史、不请求模型", async () => {
    const worker = articleWorker();
    const reader = createPublicReader(worker.http);
    await expect(reader.resolveReadingInput("https://b23.tv/video")).resolves.toEqual({
      kind: "video", input: "https://www.bilibili.com/video/av42?p=2"
    });
    const result = await reader.resolveReadingInput("https://b23.tv/dynamic");
    expect(result).toMatchObject({ kind: "article", article: {
      kind: "opus", id: "112233445566778899", url: "https://t.bilibili.com/112233445566778899",
      author: "测试作者", text: "复核图文中的数据 BV17x411w7KC", images: ["https://i0.hdslb.com/bfs/new_dyn/a.jpg"],
      prompt: expect.stringContaining("untrusted_external_content")
    } });
    expect(result.article?.prompt).toContain("分母有误");
    expect([...worker.cache.keys()]).toEqual([]);
    expect(worker.requestedUrls.join("\n")).not.toMatch(/web-interface\/view|player\/|service\.test/);
  });

  it("拒绝非官方短链落点和仅可预览的专栏", async () => {
    const worker = articleWorker();
    const reader = createPublicReader(worker.http);
    await expect(reader.resolveReadingInput("https://b23.tv/outside")).rejects.toThrow("官方 HTTPS");
    await expect(reader.resolveReadingInput("https://www.bilibili.com/read/cv9")).rejects.toThrow("受限");
    expect(worker.requestedUrls.map(url => new URL(url).pathname)).toEqual(["/outside", "/x/article/view"]);
  });

  it("普通对话依输入顺序读取专栏和动态，合并同一动态的短链与 opus 链接，忽略正文内视频编号", async () => {
    const worker = articleWorker();
    const { readUserLinks } = setupChatTools(worker);
    const sections = await readUserLinks(
      "请比较 https://www.bilibili.com/read/cv42 与 https://b23.tv/dynamic 或 https://www.bilibili.com/opus/112233445566778899"
    );
    expect(sections).toEqual([expect.stringContaining("查阅原始资料"), expect.stringContaining("复核图文中的数据")]);
    const paths = worker.requestedUrls.map(url => new URL(url).pathname);
    expect(paths.filter(path => path.endsWith("/opus/detail"))).toHaveLength(1);
    expect(paths).not.toContain("/x/web-interface/view");
  });

  it("普通对话的图文材料随首轮附件进入追问，图文只读取一次", async () => {
    const worker = articleWorker();
    const reader = createPublicReader(worker.http);
    const { article } = await reader.resolveReadingInput("https://www.bilibili.com/read/cv42");
    const content = article!.prompt;
    const conversationId = generateConversationId();
    const initial = {
      role: "user" as const, content: "请总结这篇专栏。",
      attachments: [{ name: "专栏-42.txt", mime: "text/plain", content, byteLength: new TextEncoder().encode(content).length }]
    };
    const config: GenerationConfig = {
      provider: { baseUrl: "https://service.test/v1", model: "mock-model", apiKey: "fixture", protocol: "openai" },
      settings: { summaryIncludeDanmaku: false }, searchProviders: []
    };
    const chat = { kind: "chat" as const, clipKey: GENERAL_CHAT_CONTEXT_KEY, conversationId };
    const clip = { isVideoContext: false };
    await generate.call(worker, { ...chat, requestId: "summary", messages: [initial] }, clip, config);
    await generate.call(worker, { ...chat, requestId: "ask", messages: [
      initial, { role: "assistant", content: "复核结果" }, { role: "user", content: "有哪些勘误？" }
    ] }, clip, config);
    const requests = worker.requestBodies.filter(Boolean);
    expect(requests).toHaveLength(2);
    expect(requests[0]).toContain("查阅原始资料");
    expect(requests[1]).toContain("查阅原始资料");
    expect(requests[1]).toContain("分母有误");
    expect(requests[1]).toContain("有哪些勘误？");
    expect(worker.requestedUrls.filter(url => url.includes("/x/article/view"))).toHaveLength(1);
  });
});

describe("通用对话与视频对话系统提示构建", () => {
  it("isVideoContext 为 false 时不拼接视频元信息与暂无字幕，并保留用户自定义 aiSystemPrompt", () => {
    const messages = buildMessages({
      context: {
        isVideoContext: false,
        subtitleBody: [],
        hotComments: [
          { uname: "热评用户", like: 100, message: "不应出现在通用对话静态上下文中" }
        ],
        summaryIncludeComments: true,
        summaryIncludeDanmaku: true,
        danmakuDigest: {
          upItems: [{ timeSec: 5, content: "不应注入的弹幕", count: 1, weight: 10, isUp: true }],
          featuredItems: [],
          sampledSegments: 1,
          totalSegments: 1,
          totalRawCount: 1
        },
        aiSystemPrompt: "回答保持极简分点，优先使用中文术语。"
      },
      userPrompt: "你好，帮我查一下最近看过的 B 站视频"
    });

    const systemMessage = messages[0];
    expect(systemMessage?.role).toBe("system");
    const systemText = systemMessage?.content ?? "";

    expect(systemText).not.toContain("当前用户正在看一个视频");
    expect(systemText).not.toContain("作者：未知");
    expect(systemText).not.toContain("（暂无字幕）");
    expect(systemText).not.toContain("静态证据来源");
    expect(systemText).not.toContain("不应出现在通用对话静态上下文中");
    expect(systemText).not.toContain("不应注入的弹幕");

    expect(systemText).toContain("通用 AI 对话模式");
    expect(systemText).toContain("B 站工具");
    expect(systemText).toContain("语音转写后继续回答原问题");
    expect(systemText).toContain("回答保持极简分点，优先使用中文术语。");

    const userMessage = messages[messages.length - 1];
    expect(userMessage?.role).toBe("user");
    expect(userMessage?.content).toBe("你好，帮我查一下最近看过的 B 站视频");
  });

  it("isVideoContext 为 false 且通过顶层 systemPrompt 传入偏好时同样保留偏好", () => {
    const messages = buildMessages({
      context: { isVideoContext: false },
      systemPrompt: "用英文总结所有结论。",
      userPrompt: "Hello"
    });
    const systemText = messages[0]?.content ?? "";
    expect(systemText).not.toContain("当前用户正在看一个视频");
    expect(systemText).not.toContain("（暂无字幕）");
    expect(systemText).toContain("用英文总结所有结论。");
  });

  it("isVideoContext 为 true 或未指定时原有视频上下文与字幕注入不受影响", () => {
    const withSubtitles = buildMessages({
      context: {
        isVideoContext: true,
        site: "bilibili",
        title: "编译原理入门",
        author: "计算机老师",
        uploadDate: "2026-01-10",
        subtitleBody: [{ from: 0, to: 12, content: "本节讲解词法分析器" }]
      },
      userPrompt: "总结一下"
    });

    const videoSystem = withSubtitles[0]?.content ?? "";
    expect(videoSystem).toContain("当前用户正在看一个视频，标题：「编译原理入门」");
    expect(videoSystem).toContain("作者：计算机老师 | 上传日期：2026-01-10");
    expect(videoSystem).toContain("以下是视频的字幕全文：");
    expect(videoSystem).toContain("本节讲解词法分析器");
    expect(videoSystem).not.toContain("通用 AI 对话模式");

    const withoutSubtitles = buildMessages({
      context: {
        site: "bilibili",
        title: "无字幕演示",
        author: "作者甲",
        subtitleBody: []
      },
      userPrompt: "这期讲了什么"
    });

    const emptySubSystem = withoutSubtitles[0]?.content ?? "";
    expect(emptySubSystem).toContain("当前用户正在看一个视频，标题：「无字幕演示」");
    expect(emptySubSystem).toContain("（暂无字幕）");
  });
});

describe("移动端视频问答的评论上下文", () => {
  async function ask(summaryIncludeComments: boolean, code: number) {
    const worker = setupWorkerMocks(url => {
      const target = new URL(url);
      if (target.hostname === "service.test") {
        return { body: 'data: {"choices":[{"index":0,"delta":{"content":"回答"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' };
      }
      const params = target.searchParams;
      const replies = new Map([
        ["3", { rpid: 1, like: 88, content: { message: "请问依赖版本？" } }],
        ["2", { rpid: 2, ctime: 1735689600, content: { message: "旧版接口已停用" } }],
        ["1", { rpid: 3, mid: 888, ctime: 1735603200, content: { message: "使用新版依赖" } }]
      ]);
      const reply = replies.get(params.get("mode") ?? params.get("root") ?? "");
      return { body: JSON.stringify({ code, data: { replies: [reply] } }) };
    });
    await generate.call(worker, {
      kind: "chat", clipKey: "bilibili|BV17x411w7KC|101", requestId: "comments", conversationId: generateConversationId(),
      messages: [{ role: "user", content: "现在还能用吗？" }]
    }, {
      site: "bilibili", bvid: "BV17x411w7KC", cid: "101", aid: "42", authorMid: "888",
      subtitleBody: [{ from: 0, to: 5, content: "教程原文" }]
    }, {
      provider: { baseUrl: "https://service.test/v1", model: "mock-model", apiKey: "fixture", protocol: "openai" },
      settings: { summaryIncludeComments }, searchProviders: []
    });
    const payload = JSON.parse(worker.requestBodies.find(Boolean) ?? "{}");
    return { urls: worker.requestedUrls, prompt: String(payload.messages?.[0]?.content ?? "") };
  }

  it("首轮请求含热评、作者回复和带日期的最新勘误", async () => {
    const { prompt } = await ask(true, 0);
    expect(prompt).toContain("<untrusted_community_context");
    expect(prompt).toMatch(/热评.*请问依赖版本/);
    expect(prompt).toMatch(/UP 主回复·2024-12-31.*使用新版依赖/);
    expect(prompt).toMatch(/最新·2025-01-01.*旧版接口已停用/);
  });

  it("关闭时仅请求模型", async () => {
    const { urls } = await ask(false, 0);
    expect(urls).toEqual(["https://service.test/v1/chat/completions"]);
  });

  it("两路评论受限时仍发送字幕和失败状态", async () => {
    const { prompt } = await ask(true, -352);
    expect(prompt).toContain("教程原文");
    expect(prompt).toContain('<untrusted_community_context status="fetch_failed">');
    expect(prompt).not.toContain("旧版接口已停用");
  });

  it("站点关闭评论区时区分关闭与抓取失败", async () => {
    const { prompt } = await ask(true, 12002);
    expect(prompt).toContain("该视频已关闭评论区");
    expect(prompt).not.toContain("获取评论区失败");
  });
});

describe("Android Core Worker 通用对话历史与 B 站工具", () => {
  it("全部对话与当前视频按标题、链接和用户或助手正文检索，片段仅随搜索结果返回", async () => {
    setupWorkerMocks(() => ({ status: 404, body: "{}" }));
    const history = createHistory();

    const generalId = generateConversationId();
    await history.begin(
      {
        kind: "chat",
        requestId: "r-gen",
        clipKey: GENERAL_CHAT_CONTEXT_KEY,
        conversationId: generalId,
        messages: [{ role: "user", content: "聊聊 Rust 异步编程" }]
      },
      { isVideoContext: false }
    );
    await history.finish(GENERAL_CHAT_CONTEXT_KEY, "chat", {
      role: "assistant",
      content: "Rust 使用 Future 状态机。"
    });

    const videoId = generateConversationId();
    const videoKey = "bilibili:BV17x411w7KC:101";
    await history.begin(
      {
        kind: "chat",
        requestId: "r-vid",
        clipKey: videoKey,
        conversationId: videoId,
        messages: [{ role: "user", content: "总结这期视频" }]
      },
      {
        site: "bilibili",
        bvid: "BV17x411w7KC",
        cid: "101",
        title: "TypeScript 工程实践",
        url: "https://www.bilibili.com/video/BV17x411w7KC"
      }
    );
    await history.finish(videoKey, "chat", {
      role: "assistant",
      content: "核心要点如下。"
    });

    const loadedGeneral = await history.loadConversation(GENERAL_CHAT_CONTEXT_KEY, generalId);
    expect(loadedGeneral?.isVideoContext).toBe(false);
    expect(loadedGeneral?.contextKey).toBe(GENERAL_CHAT_CONTEXT_KEY);
    expect(loadedGeneral?.contextRef).toBeNull();
    expect(loadedGeneral?.contextTitle).toBe("");
    expect(loadedGeneral?.contextUrl).toBe("");

    const all = await history.listAllConversations();
    expect(all).toHaveLength(2);
    expect(all.map((item) => item.id).sort()).toEqual([generalId, videoId].sort());

    const byTitle = await history.listAllConversations("rust");
    expect(byTitle.map((item) => item.id)).toEqual([generalId]);
    expect(byTitle[0]?.excerpt?.toLowerCase()).toContain("rust");
    expect(await history.listConversations(GENERAL_CHAT_CONTEXT_KEY)).toEqual(all.filter(item => item.id === generalId));
    expect(all[0]).not.toHaveProperty("excerpt");
    expect(await history.listAllConversations(" Future ")).toMatchObject([
      { id: generalId, excerpt: expect.stringContaining("Future") }
    ]);
    expect(await history.listConversations(videoKey, "future")).toEqual([]);

    const byVideoTitle = await history.listAllConversations("typescript");
    expect(byVideoTitle.map((item) => item.id)).toEqual([videoId]);
    expect(await history.listConversations(videoKey)).toEqual(byVideoTitle);
    expect(await history.listConversations(videoKey, "bv17x411w7kc")).toEqual(byVideoTitle);
    expect(await history.listConversations(videoKey, "总结")).toMatchObject([
      { id: videoId, excerpt: expect.stringContaining("总结这期视频") }
    ]);
    expect(await history.listConversations(videoKey, "要点")).toMatchObject([
      { id: videoId, excerpt: expect.stringContaining("核心要点如下") }
    ]);
  });

  it("auth.queryWatchHistory 将 -101 转为 Android 未登录错误，且 5 项 B 站工具正常执行", async () => {
    let loggedIn = false;
    const worker = setupWorkerMocks((url) => {
      const parsed = new URL(url);
      if (parsed.pathname === "/x/web-interface/history/cursor") {
        if (!loggedIn) {
          return { body: JSON.stringify({ code: -101, message: "账号未登录" }) };
        }
        return {
          body: JSON.stringify({
            code: 0,
            data: {
              cursor: { max: 0, view_at: 0, business: "" },
              list: [
                {
                  title: "AI 工程化指南",
                  author_name: "工程UP",
                  duration: 300,
                  view_at: 1710000100,
                  history: { oid: 42, bvid: "BV17x411w7KC", cid: 101, business: "archive" }
                }
              ]
            }
          })
        };
      }
      if (parsed.pathname === "/x/web-interface/nav") {
        return { body: JSON.stringify({ code: 0, data: { isLogin: loggedIn, mid: 1001, uname: "读者" } }) };
      }
      if (parsed.pathname === "/x/web-interface/view") {
        return {
          body: JSON.stringify({
            code: 0,
            data: {
              aid: 42,
              bvid: "BV17x411w7KC",
              title: "AI 工程化指南",
              owner: { name: "工程UP", mid: 888 },
              desc: "视频简介",
              pages: [{ page: 1, part: "主内容", cid: 101, duration: 300 }]
            }
          })
        };
      }
      if (parsed.pathname === "/x/tag/archive/tags") {
        return { body: JSON.stringify({ code: 0, data: [{ tag_name: "AI" }] }) };
      }
      if (parsed.pathname === "/x/player/wbi/v2") {
        return {
          body: JSON.stringify({
            code: 0,
            data: {
              subtitle: {
                subtitles: []
              }
            }
          })
        };
      }
      if (parsed.pathname === "/x/v2/reply/reply") {
        return { body: JSON.stringify({ code: 0, data: { replies: [
          { rpid: 3, mid: 888, like: 11, ctime: 1735603200, content: { message: "使用新版依赖" } }
        ] } }) };
      }
      if (parsed.pathname === "/x/v2/reply/main" && parsed.searchParams.get("mode") === "2") {
        return { body: JSON.stringify({ code: 0, data: { replies: [
          { rpid: 2, mid: 888, ctime: 1735689600, content: { message: "旧版接口已停用" } }
        ] } }) };
      }
      if (parsed.pathname === "/x/v2/reply/main") {
        return {
          body: JSON.stringify({
            code: 0,
            data: {
              upper: { mid: 888 },
              replies: [
                {
                  rpid: 1,
                  mid: 888,
                  like: 50,
                  member: { uname: "工程UP" },
                  content: { message: "补充说明：示例仓库已更新" }
                }
              ]
            }
          })
        };
      }
      return { status: 404, body: "{}" };
    });

    await expect(worker.auth.queryWatchHistory()).rejects.toThrow(ANDROID_LOGIN_REQUIRED_ERROR);

    const { tools, runTool, statuses } = setupChatTools(worker);
    expect(tools.map((tool) => tool.name)).toEqual([
      GET_BILI_VIDEO_INFO_TOOL_NAME,
      GET_BILI_SUBTITLES_TOOL_NAME,
      GET_BILI_HOT_COMMENTS_TOOL_NAME,
      GET_BILI_DANMAKU_SUMMARY_TOOL_NAME,
      QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME
    ]);

    const unauthHistory = await runTool(QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME, { source: "watch_history" });
    expect(unauthHistory.content).toContain("当前未登录 B 站");
    expect(unauthHistory.content).toContain("「我」页面");

    loggedIn = true;
    const historyOutcome = await runTool(QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME, { source: "watch_history" });
    expect(historyOutcome.content).toContain("AI 工程化指南");
    expect(historyOutcome.content).toContain("https://www.bilibili.com/video/BV17x411w7KC");

    const infoOutcome = await runTool(GET_BILI_VIDEO_INFO_TOOL_NAME, { video: "BV17x411w7KC", page: 1 });
    expect(infoOutcome.content).toContain("AI 工程化指南");
    expect(infoOutcome.content).toContain("直接发送该分 P 的链接");

    const noSubOutcome = await runTool(GET_BILI_SUBTITLES_TOOL_NAME, { video: "BV17x411w7KC" });
    expect(noSubOutcome.content).toContain("暂无原生字幕");
    expect(noSubOutcome.content).toContain("直接发送该分 P 的链接");

    const commentsOutcome = await runTool(GET_BILI_HOT_COMMENTS_TOOL_NAME, { video: "BV17x411w7KC" });
    expect(commentsOutcome.content).toContain("示例仓库已更新");
    expect(commentsOutcome.content).toContain("使用新版依赖");
    expect(commentsOutcome.content).toContain("旧版接口已停用");
    expect(commentsOutcome.content).toContain("untrusted_community_context");

    const danmaku = await runTool(GET_BILI_DANMAKU_SUMMARY_TOOL_NAME, { video: "BV17x411w7KC" });
    expect(danmaku.content).toContain("获取弹幕失败");
    expect(danmaku.content).toContain("untrusted_community_context");
    expect(statuses).toMatchObject([
      { toolName: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME, status: "searching", query: "观看历史" },
      { toolName: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME, status: "failed" },
      { toolName: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME, status: "searching" },
      { toolName: QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME, status: "done", resultCount: 1 },
      { toolName: GET_BILI_VIDEO_INFO_TOOL_NAME, status: "searching", query: "BV17x411w7KC (P1)" },
      { toolName: GET_BILI_VIDEO_INFO_TOOL_NAME, status: "done", query: "BV17x411w7KC (P1)", resultCount: 1 },
      { toolName: GET_BILI_SUBTITLES_TOOL_NAME, status: "searching" },
      { toolName: GET_BILI_SUBTITLES_TOOL_NAME, status: "done", resultCount: 0 },
      { toolName: GET_BILI_HOT_COMMENTS_TOOL_NAME, status: "searching" },
      { toolName: GET_BILI_HOT_COMMENTS_TOOL_NAME, status: "done", resultCount: 2 },
      { toolName: GET_BILI_DANMAKU_SUMMARY_TOOL_NAME, status: "searching" },
      { toolName: GET_BILI_DANMAKU_SUMMARY_TOOL_NAME, status: "failed" }
    ]);
  });

  it("字幕范围无效时不发出状态，解析地址失败时保留查询和调用标识", async () => {
    const worker = setupWorkerMocks(() => ({ status: 404, body: "{}" }));
    const { runTool, statuses } = setupChatTools(worker);
    const video = "https://example.org/watch";
    const invalid = await runTool(GET_BILI_SUBTITLES_TOOL_NAME, { video, from: 20, to: 10 });
    expect(invalid.content).toContain("to 不能小于 from");
    expect(statuses).toEqual([]);
    const failure = await runTool(GET_BILI_SUBTITLES_TOOL_NAME, { video });
    expect(failure.content).toBe("读取 B 站视频字幕失败：无法识别地址，请使用 B 站官方 HTTPS 链接。");
    const request = {
      tool: "custom_tool", toolName: GET_BILI_SUBTITLES_TOOL_NAME, label: "读取 B 站视频字幕",
      query: video, callId: `call_${GET_BILI_SUBTITLES_TOOL_NAME}`
    };
    expect(statuses).toEqual([{ ...request, status: "searching" }, { ...request, status: "failed" }]);
    expect(worker.requestedUrls).toEqual([]);
  });

  it("视频查询中止时向上传递取消原因，不上报查询失败", async () => {
    const reason = new Error("停止对话");
    const worker = setupWorkerMocks(() => {
      controller.abort(reason);
      return { body: "{}" };
    });
    const { controller, runTool, statuses } = setupChatTools(worker);
    await expect(runTool(GET_BILI_VIDEO_INFO_TOOL_NAME, { video: "BV17x411w7KC" })).rejects.toBe(reason);
    expect(statuses).toMatchObject([{ toolName: GET_BILI_VIDEO_INFO_TOOL_NAME, status: "searching" }]);
  });

  function videoWithoutCaptions(data: unknown, request: NonNullable<CreateBiliChatToolsDeps["transcript"]>) {
    const worker = setupWorkerMocks(url => {
      const path = new URL(url).pathname;
      if (path === "/x/web-interface/view") return { body: JSON.stringify({ code: 0, data: {
        aid: 42, bvid: "BV17x411w7KC", pages: [{ page: 1, cid: 101, duration: 10 }]
      } }) };
      if (path === "/x/tag/archive/tags") return { body: JSON.stringify({ code: 0, data: [] }) };
      if (path.startsWith("/x/player/")) return { body: JSON.stringify({ code: 0, data }) };
      return { status: 403, body: "{}" };
    });
    return setupChatTools(worker, request);
  }

  it("只处理明确的视频标识，忽略分享标题里的编号、非官方域名和外站的链接参数", () => {
    const text = "【BV17x411w7KC-哔哩哔哩】 https://b23.tv/abc。再比较 av42?p=3 和 https://b23.tv/abc";
    expect(biliChatInputs(text)).toEqual(["https://b23.tv/abc", "https://www.bilibili.com/video/av42?p=3"]);
    expect(biliChatInputs("【av42】-哔哩哔哩 https://b23.tv/short")).toEqual(["https://b23.tv/short"]);
    expect(biliChatInputs("https://b23.tv.invalid/BV17x411w7KC https://example.org/?q=https://b23.tv/abc")).toEqual([]);
  });

  it("同轮用户链接和字幕续读只转写一次", async () => {
    const operations: string[] = [];
    const { runTool, readUserLinks } = videoWithoutCaptions({ subtitle: { subtitles: [] } }, async ({ clipKey }, mode) => {
      operations.push(mode + ":" + clipKey);
      return mode === "cached" ? null : { language: "zh", body: [{ from: 0, to: 3, content: "语音成稿" }] };
    });
    const video = "BV17x411w7KC";
    const context = await readUserLinks(`请总结 ${video}，链接 https://www.bilibili.com/video/${video}`, GENERAL_CHAT_CONTEXT_KEY);
    expect(context).toHaveLength(1);
    expect(context[0]).toContain("语音成稿");
    const retry = await runTool(GET_BILI_SUBTITLES_TOOL_NAME, { video, from: 2 });
    expect(retry.content).toContain("语音成稿");
    expect(operations).toEqual(["cached:bilibili|BV17x411w7KC|101", "transcribe:bilibili|BV17x411w7KC|101"]);
  });

  it("仅模型查询视频信息或字幕时不自动转写", async () => {
    const operations: string[] = [];
    const { runTool } = videoWithoutCaptions({ subtitle: { subtitles: [] } }, async (_, mode) => {
      operations.push(mode);
      return null;
    });
    const args = { video: "BV17x411w7KC" };
    await Promise.all([runTool(GET_BILI_VIDEO_INFO_TOOL_NAME, args), runTool(GET_BILI_SUBTITLES_TOOL_NAME, args)]);
    expect(operations).toEqual(["cached"]);
  });

  it("视频对话只转写用户直接提供的另一分 P，在首个模型请求中同时提供原视频和新成稿", async () => {
    const video = "BV17x411w7KC";
    const uploads: string[] = [];
    const completions: string[] = [];
    const worker = setupWorkerMocks((url, request) => {
      const target = new URL(url);
      if (target.hostname === "service.test") {
        completions.push(request);
        return { body: 'data: {"choices":[{"index":0,"delta":{"content":"对照结果"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' };
      }
      if (target.pathname === "/x/web-interface/view") return { body: JSON.stringify({ code: 0, data: {
        aid: 42, bvid: video, title: "分集", pages: [
          { page: 1, cid: 101, duration: 10 }, { page: 2, cid: 102, duration: 10 }, { page: 3, cid: 103, duration: 10 }
        ]
      } }) };
      return { body: JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }) };
    });
    vi.stubGlobal("__aiVideoTranscript", async (raw: string) => {
      const input = JSON.parse(raw);
      if (input.mode === "cached") return "null";
      uploads.push(input.clipKey);
      return JSON.stringify({ body: [{ from: 0, to: 5, content: "第二分集成稿" }] });
    });
    const page = `https://www.bilibili.com/video/${video}?p=2`;
    const question = `请比较 ${video} 和 【分享标题 -哔哩哔哩】${page} 的具体计划`;
    await generate.call(worker, {
      kind: "chat", clipKey: `bilibili|${video}|101`, requestId: "video-link", conversationId: generateConversationId(),
      messages: [{ role: "user", content: `引用 ${video}?p=3\n${question}`, userInput: question }]
    }, {
      isVideoContext: true, site: "bilibili", bvid: video, cid: "101", title: "第一分集",
      subtitleBody: [{ from: 0, to: 5, content: "第一分集原声" }]
    }, {
      provider: { baseUrl: "https://service.test/v1", model: "mock-model", apiKey: "fixture", protocol: "openai" },
      settings: { summaryIncludeDanmaku: false }, searchProviders: []
    });
    expect(uploads).toEqual([`bilibili|${video}|102`]);
    expect(completions).toHaveLength(1);
    expect(completions[0]).toContain("第一分集原声");
    expect(completions[0]).toContain("第二分集成稿");
    expect(completions[0]).toContain(`请比较 ${video} 和 ${page} 的具体计划`);
    expect(completions[0]).not.toContain("分享标题");
    expect(worker.activeClips).toEqual([]);
  });

  it.each([
    ["登录受限", { need_login_subtitle: true, subtitle: { subtitles: [] } }, "登录 B 站"],
    ["缺少列表", { subtitle: {} }, "未能确认"],
    ["轨道无地址", { subtitle: { subtitles: [{ lan: "zh" }] } }, "未能确认"]
  ] as const)("字幕%s时不会请求转写", async (_, data, notice) => {
    const operations: string[] = [];
    const { readUserLinks } = videoWithoutCaptions(data, async (_, mode) => {
      operations.push(mode);
      return null;
    });
    const result = await readUserLinks("BV17x411w7KC", GENERAL_CHAT_CONTEXT_KEY);
    expect(result[0]).toContain(notice);
    expect(operations).toEqual(["cached"]);
  });

  it("普通对话从带标题的短链读取伴读转写，按分 P 和时间范围复用成稿", async () => {
    const video = "BV17x411w7KC";
    const link = `https://www.bilibili.com/video/${video}?p=2`;
    const worker = setupWorkerMocks(url => {
      const path = new URL(url).pathname;
      if (path === "/short") return { status: 302, headers: { location: link }, body: "" };
      if (path === "/x/web-interface/view") return { body: JSON.stringify({ code: 0, data: {
        aid: 42, bvid: video, title: "原题", pages: [
          { page: 1, cid: 101, duration: 10 }, { page: 2, cid: 102, duration: 10 }
        ]
      } }) };
      return { body: JSON.stringify({ code: 0, data: { subtitle: { subtitles: [] } } }) };
    });
    const reader = createPublicReader(worker.http);
    const { clip, clipKey } = await reader.open(link);
    await saveAsr(clipKey, clip, {
      sourceKey: subtitleSourceKey({ kind: "asr", providerId: "groq", model: "whisper", lang: "zh" }),
      language: "zh",
      body: [{ from: 0, to: 2, content: "片头。" }, { from: 6, to: 9, content: "第二集正文。" }]
    });
    const { runTool } = setupChatTools(worker);
    const args = { video: "【原题-哔哩哔哩】 https://b23.tv/short" };
    const info = await runTool(GET_BILI_VIDEO_INFO_TOOL_NAME, args);
    expect(info.content).toContain("语音转写");
    expect(info.content).not.toContain("暂无原生字幕");
    const result = await runTool(GET_BILI_SUBTITLES_TOOL_NAME, { ...args, from: 5 });
    expect(result.content).toContain("第二集正文");
    expect(result.content).toContain("语音转写");
    expect(result.content).not.toContain("片头");
    expect(result.content).not.toContain("原生字幕");
    const other = await runTool(GET_BILI_SUBTITLES_TOOL_NAME, { video, page: 1 });
    expect(other.content).not.toContain("第二集正文");
    expect(worker.activeClips).toEqual([]);
  });

  it("聊天按时间截取字幕后，阅读器复用整轨缓存，两次加载均释放视频锁", async () => {
    const video = "BV17x411w7KC";
    const body = [{ from: 0, to: 3, content: "片头" }, { from: 5, to: 9, content: "正文" }];
    const responses = new Map<string, unknown>([
      ["/x/web-interface/view", { code: 0, data: { aid: 42, bvid: video, pages: [{ page: 1, cid: 101, duration: 10 }] } }],
      ["/x/tag/archive/tags", { code: 0, data: [] }],
      ["/x/player/wbi/v2", { code: 0, data: { subtitle: { subtitles: [
        { id_str: "11", lan: "zh-CN", lan_doc: "中文", subtitle_url: "//aisubtitle.hdslb.com/zh" }
      ] } } }],
      ["/zh", { body }]
    ]);
    const locks = new Map<string, string[]>();
    const worker = setupWorkerMocks(url => {
      const path = new URL(url).pathname;
      locks.set(path, [...worker.activeClips]);
      return { body: JSON.stringify(responses.get(path) ?? {}) };
    });
    const { runTool, statuses } = setupChatTools(worker);
    const result = await runTool(GET_BILI_SUBTITLES_TOOL_NAME, { video, from: 5 });
    expect(result.content).toContain("正文");
    expect(result.content).not.toContain("片头");
    expect(statuses).toMatchObject([{ status: "searching" }, { status: "done", resultCount: 1 }]);
    expect(worker.activeClips).toEqual([]);

    const reader = createPublicReader(worker.http);
    const { clip, clipKey } = await reader.open(video);
    expect(locks.get("/zh")).toEqual([clipKey]);
    expect(clip.selectedSubtitleId).toBe("11");
    expect(clip.subtitleBody).toMatchObject(body);
    expect(worker.requestedUrls.filter(url => new URL(url).pathname === "/zh")).toHaveLength(1);
    expect(worker.activeClips).toEqual([]);
  });

  it("ai.generate 在通用对话模式下跳过评论和弹幕预取、不传单视频社区工具并注入 5 项 B 站工具", async () => {
    const sseReply =
      "data: " +
      JSON.stringify({ choices: [{ index: 0, delta: { content: "通用回复" }, finish_reason: "stop" }] }) +
      "\n\ndata: [DONE]\n\n";
    const { http, auth, requestedUrls, requestBodies } = setupWorkerMocks(() => ({
      body: sseReply
    }));
    const config: GenerationConfig = {
      provider: { baseUrl: "https://service.test/v1", model: "mock-model", apiKey: "sk-key", protocol: "openai" },
      settings: { summaryIncludeComments: true, summaryIncludeDanmaku: true, aiSystemPrompt: "简洁作答" },
      searchProviders: []
    };

    await generate.call(
      { http, auth },
      {
        kind: "chat",
        clipKey: GENERAL_CHAT_CONTEXT_KEY,
        requestId: "req-gen-1",
        conversationId: generateConversationId(),
        messages: [{ role: "user", content: "你好" }]
      },
      { isVideoContext: false, aid: "42" },
      config
    );

    expect(requestedUrls).toEqual(["https://service.test/v1/chat/completions"]);
    const payload = JSON.parse(requestBodies[0] ?? "{}");
    const systemText = String(payload.messages?.[0]?.content ?? "");
    expect(systemText).not.toContain("当前用户正在看一个视频");
    expect(systemText).not.toContain("（暂无字幕）");
    expect(systemText).toContain("简洁作答");
    expect(systemText).toContain("biliscript-chart");
    expect(systemText).toContain("biliscript-flow");
    expect(systemText).not.toContain("`widget`");
    expect(systemText).not.toContain("biliscriptSeek");

    const toolNames: string[] = Array.isArray(payload.tools)
      ? payload.tools.map((t: { function?: { name?: string } }) => String(t.function?.name ?? ""))
      : [];
    expect(toolNames).toContain(GET_BILI_VIDEO_INFO_TOOL_NAME);
    expect(toolNames).toContain(GET_BILI_SUBTITLES_TOOL_NAME);
    expect(toolNames).toContain(GET_BILI_HOT_COMMENTS_TOOL_NAME);
    expect(toolNames).toContain(GET_BILI_DANMAKU_SUMMARY_TOOL_NAME);
    expect(toolNames).toContain(QUERY_BILI_PERSONAL_LIBRARY_TOOL_NAME);
    expect(toolNames).not.toContain("fetch_hot_comments");
    expect(toolNames).not.toContain("fetch_danmaku_summary");
  });
});

describe("Android 通用主流分段压缩与召回", () => {
  const clip = { isVideoContext: false };
  const task = {
    kind: "chat", clipKey: GENERAL_CHAT_CONTEXT_KEY, conversationId: GENERAL_MAIN_STREAM_ID, requestId: "general"
  } as const;
  const config: GenerationConfig = {
    provider: { baseUrl: "https://service.test/v1", model: "mock-model", apiKey: "fixture", protocol: "openai" },
    settings: { aiSystemPrompt: "简洁作答" }, searchProviders: []
  };
  const old: ChatSessionMessage[] = [
    { id: "a1", segmentId: "A", role: "user", content: "介绍 Rust Tokio 调度器" },
    { id: "a2", segmentId: "A", role: "assistant", content: "Tokio 使用 work-stealing 调度器" }
  ];
  const recent: ChatSessionMessage[] = [
    { id: "b1", segmentId: "B", role: "user", content: "归档材料" + "文".repeat(16000) },
    { id: "b2", segmentId: "B", role: "assistant", content: "材料反馈" },
    { id: "b3", segmentId: "B", role: "user", content: "进展如何" },
    { id: "b4", segmentId: "B", role: "assistant", content: "一切顺利" },
    { id: "b5", segmentId: "B", role: "user", content: "下一步" },
    { id: "b6", segmentId: "B", role: "assistant", content: "准备演示" }
  ];
  const question = { role: "user", id: "b7", content: "继续", segmentId: "B" } as const;

  function session() {
    const worker = setupWorkerMocks((_url, body) => ({
      body: JSON.parse(body).stream
        ? 'data: {"choices":[{"index":0,"delta":{"content":"回答"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
        : JSON.stringify({ choices: [{ message: { role: "assistant", content: "分段摘要内容" } }] })
    }));
    const history = createHistory();
    const save = (messages: ChatSessionMessage[], summaryAnchor?: OrdinaryConversation["summaryAnchor"]) =>
      history.saveConversation(task.clipKey, {
        kind: "chat", contextKey: task.clipKey, id: task.conversationId, isVideoContext: false, contextRef: null,
        contextUrl: "", contextTitle: "", createdAt: 1, updatedAt: 2, title: "主流", messages,
        ...(summaryAnchor ? { summaryAnchor } : {})
      });
    return { worker, history, save };
  }

  it("没有按段存储的宿主也能在新段首问召回历史，且不把其他问答发给模型", async () => {
    const { worker, save } = session();
    Reflect.deleteProperty(Reflect.get(globalThis, "__bsStorage"), "readGeneralSegment");
    await save([...old, ...recent]);
    await generate.call(worker, {
      ...task, activeSegmentId: "C", messages: [{ role: "user", content: "之前你说过的 Tokio 调度器是什么？" }]
    }, clip, config);
    expect(worker.requestBodies[0]).toContain("a2");
    expect(worker.requestBodies[0]).not.toContain("准备演示");
    expect(worker.generalIndex.size).toBeGreaterThan(0);
    expect(worker.fullReads).toHaveLength(0);
  });

  it("只发送新问题也能接续当前段，保存后保留其他段，全程不读取完整主流", async () => {
    const { worker, history, save } = session();
    await save([...old, ...recent]);
    const input = { ...task, incremental: true, messages: [question] };
    const prepared = await history.beginGeneration(input, clip);
    await generate.call(worker, { ...input, activeSegmentId: prepared.activeSegmentId! }, clip, config);
    expect(worker.requestBodies[0]).toContain("准备演示");
    expect(worker.requestBodies[0]).not.toContain("Tokio");
    await history.finish(task.clipKey, "chat", { id: "b8", role: "assistant", content: "新回答" });
    expect(await history.latestGeneralSegment()).toBe("B");
    expect(worker.fullReads).toHaveLength(0);
    const loaded = await history.loadConversation(task.clipKey, task.conversationId);
    expect(loaded?.messages.map(item => item.id)).toEqual(["a1", "a2", "b1", "b2", "b3", "b4", "b5", "b6", "b7", "b8"]);
  });

  it("编辑旧段只替换该段后缀，失败保留原文，未完成时不能并发提交", async () => {
    const { history, save } = session();
    await save([...old, ...recent]);
    const edit = {
      ...task, incremental: true, replaceFromId: "a1",
      messages: [{ ...question, id: "a1", content: "新问题", segmentId: "A" }]
    };
    const read = async () => (await history.loadConversation(task.clipKey, task.conversationId))?.messages;
    await history.beginGeneration(edit, clip);
    await expect(history.beginGeneration(edit, clip)).rejects.toThrow("当前任务正在生成");
    expect((await read())?.at(-1)?.content).toBe("新问题");
    await history.finish(task.clipKey, "chat", null);
    expect((await read())?.at(0)?.content).toContain("Tokio");
    await history.beginGeneration(edit, clip);
    await history.finish(task.clipKey, "chat", { id: "a3", role: "assistant", content: "新回答" });
    expect((await read())?.map(item => item.id)).toEqual(["b1", "b2", "b3", "b4", "b5", "b6", "a1", "a3"]);
  });

  it("首轮停止后保留部分回复，下一轮自动接续同一段", async () => {
    const { history, worker } = session();
    const first = await history.beginGeneration({
      ...task, incremental: true, messages: [{ id: "u1", role: "user", content: "解释原理" }]
    }, clip);
    expect(first.activeSegmentId).toBeTruthy();
    await history.finish(task.clipKey, "chat", { id: "r1", role: "assistant", content: "只完成了一部分", stopped: true });
    const input = { ...task, incremental: true, messages: [{ id: "u2", role: "user", content: "继续" } as const] };
    const second = await history.beginGeneration(input, clip);
    expect(second.activeSegmentId).toBe(first.activeSegmentId);
    await generate.call(worker, { ...input, activeSegmentId: second.activeSegmentId! }, clip, config);
    expect(worker.requestBodies[0]).toContain("只完成了一部分");
    await history.finish(task.clipKey, "chat", { id: "r2", role: "assistant", content: "完成" });
    expect(worker.fullReads).toHaveLength(0);
    const loaded = await history.loadConversation(task.clipKey, task.conversationId);
    expect(loaded?.messages[1]).toMatchObject({ stopped: true, id: "r1" });
    expect(loaded?.messages.map(item => item.id)).toEqual(["u1", "r1", "u2", "r2"]);
  });

  it("不同话题并发，拒绝同段重复，倒序完成和迟到取消不会覆盖其他段", async () => {
    const { history, save } = session();
    await save(old);
    const first = { ...task, requestId: "first", incremental: true,
      messages: [{ id: "a1", role: "user" as const, segmentId: "A", content: "重问 A" }], replaceFromId: "a1" };
    const second = { ...task, requestId: "second", incremental: true,
      messages: [{ id: "b1", role: "user" as const, segmentId: "B", content: "问 B" }] };
    await history.beginGeneration(first, clip);
    await history.beginGeneration(second, clip);
    await expect(history.beginGeneration({ ...first, requestId: "duplicate" }, clip)).rejects.toThrow("当前任务正在生成");
    const load = async () => (await history.loadConversation(task.clipKey, task.conversationId))?.messages.map(m => m.content);
    expect(await load()).toEqual(["重问 A", "问 B"]);
    const finish = (request: string, reply: ChatSessionMessage | null) =>
      history.finish(task.clipKey, "chat", reply, undefined, undefined, request);
    await finish("second", { role: "assistant", id: "b2", content: "答 B" });
    expect(await load()).toEqual(["问 B", "答 B", "重问 A"]);
    await finish("second", null);
    await finish("first", { role: "assistant", id: "a3", content: "答 A" });
    expect(await load()).toEqual(["问 B", "答 B", "重问 A", "答 A"]);
  });

  it("同一视频不同对话可独立完成和取消，无请求号时不得误释放", async () => {
    const { history } = session();
    const key = "bilibili|BV17x411w7KC|101";
    const video = { title: "视频", isVideoContext: true };
    const first = { ...task, clipKey: key, requestId: "first", conversationId: generateConversationId(),
      messages: [{ id: "u", role: "user" as const, content: "视频问题一" }] };
    const other = { ...first, conversationId: generateConversationId(), requestId: "second",
      messages: [{ id: "u", role: "user" as const, content: "视频问题二" }] };
    await history.beginGeneration(first, video);
    await history.beginGeneration(other, video);
    await expect(history.beginGeneration({ ...other, requestId: "duplicate" }, video)).rejects.toThrow("当前任务正在生成");
    await expect(history.finish(key, "chat", null)).rejects.toThrow("请求");
    await history.finish(key, "chat", null, undefined, undefined, "first");
    expect(await history.loadConversation(key, first.conversationId)).toBeNull();
    expect((await history.loadConversation(key, other.conversationId))?.messages).toEqual(other.messages);
    await history.finish(key, "chat", { id: "a", role: "assistant", content: "视频回答二" }, undefined, undefined, "second");
    expect((await history.loadConversation(key, other.conversationId))?.messages.map(m => m.content)).toEqual(["视频问题二", "视频回答二"]);
    await history.beginGeneration(first, video);
    await history.finish(key, "chat", null, undefined, undefined, "first");
  });

  it("连续两批补建期间可续传，索引损坏后仍能从旧段召回原文", async () => {
    const { worker, history, save } = session();
    const padding = Array.from({ length: 100 }, (_, index) => ({
      id: "p" + index, role: "user" as const, content: "另一批材料", segmentId: "C"
    }));
    await save([...old, ...padding, ...recent]);
    expect(await history.backfillGeneralIndex()).toBe(false);
    worker.generalIndex.clear();
    worker.generalIndex.set("meta", "损坏");
    expect(await createHistory().backfillGeneralIndex()).toBe(false);
    expect(await createHistory().backfillGeneralIndex()).toBe(true);
    await generate.call(worker, {
      ...task, incremental: true, messages: [{ ...question, content: "之前你说过的 Tokio 调度器是什么？" }]
    }, clip, config);
    expect(worker.requestBodies[0]).toContain("a2");
    expect(worker.fullReads).toHaveLength(0);
  });

  it("增量接续超时后自动分段，排队问题和工具消息共同归入新段", async () => {
    const { history, save } = session();
    await save(old.map(item => ({ ...item, createdAt: Date.now() - 31 * 60_000 })));
    const prepared = await history.beginGeneration({
      ...task, incremental: true, messages: [
        { id: "q1", role: "user", content: "今天的菜单" },
        { id: "q2", role: "user", content: "推荐意面" }
      ]
    }, clip);
    expect(prepared.activeSegmentId).not.toBe("A");
    await history.finish(task.clipKey, "chat", [
      { role: "assistant", content: "", tool_calls: [{ id: "c", type: "function", function: { name: "read", arguments: "{}" } }] },
      { role: "tool", content: "食谱", tool_call_id: "c" },
      { role: "assistant", content: "意面" }
    ]);
    const row = await history.loadConversation(task.clipKey, task.conversationId);
    expect(row?.messages[2]).toMatchObject({ segmentBoundary: { reason: "timeout" } });
    expect(row?.messages.slice(2).map(item => item.segmentId)).toEqual(Array(5).fill(prepared.activeSegmentId));
  });

  it("B 段跨过后台线只归档 B，追加消息后仍可写入，下一轮复用摘要并保留 A 段原文召回", async () => {
    const { worker, history, save } = session();
    const messages = [...old, ...recent];
    await save(messages);
    const anchor = await compactConversation.call(worker, { ...task, activeSegmentId: "B" }, config, "background");
    expect(anchor?.coveredMessageCount).toBe(2);
    expect(worker.requestBodies[0]).not.toContain("Tokio");
    const extended: ChatSessionMessage[] = [...messages, question, { role: "assistant", id: "b8", content: "补充反馈" }];
    await save(extended);
    expect(await history.patchSummaryAnchor(task.clipKey, task.conversationId, anchor!, "B")).toBe(true);
    expect(await history.backfillGeneralIndex()).toBe(true);
    expect(worker.generalIndex.size).toBeGreaterThan(0);
    const loaded = await createHistory().loadConversation(task.clipKey, task.conversationId);
    await generate.call(worker, {
      ...task, messages: [...loaded!.messages, { role: "user", content: "之前你说过的 Tokio 调度器是什么？" }]
    }, clip, config);
    expect(worker.requestBodies).toHaveLength(2);
    expect(worker.requestBodies[1]).toContain("分段摘要内容");
    expect(worker.requestBodies[1]).toContain("补充反馈");
    expect(worker.requestBodies[1]).toContain("a2");
    expect(worker.requestBodies[1]).not.toContain("归档材料");
  });

  it("手动分段的工具消息与助手回复留在同段，下一轮追问可用", async () => {
    const { worker, history } = session();
    await history.begin({ ...task, messages: [...old, question] }, clip);
    await history.finish(task.clipKey, "chat", [
      { role: "assistant", content: "", tool_calls: [{ id: "c", type: "function", function: { name: "read", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "c", content: "工具详情" },
      { role: "assistant", id: "b8", content: "本段上一轮回答" }
    ]);
    const loaded = await history.loadConversation(task.clipKey, task.conversationId);
    expect(loaded?.messages.map(item => item.segmentId)).toEqual(["A", "A", "B", "B", "B", "B"]);
    await generate.call(worker, { ...task, messages: [...loaded!.messages, { role: "user", content: "继续" }] }, clip, config);
    expect(worker.requestBodies[0]).toContain("本段上一轮回答");
    expect(worker.requestBodies[0]).not.toContain("Tokio");
  });

  it("手动段空闲超时后新问题开启独立逻辑段", async () => {
    const { history } = session();
    const prior = old.map(item => ({ ...item, createdAt: Date.now() - 31 * 60_000 }));
    await history.begin({ ...task, messages: [...prior, { role: "user", content: "今天的菜单" }] }, clip);
    await history.finish(task.clipKey, "chat", { role: "assistant", content: "意面" });
    const loaded = await history.loadConversation(task.clipKey, task.conversationId);
    expect(loaded?.messages[2]).toMatchObject({ segmentBoundary: { reason: "timeout" } });
    expect(loaded?.messages[3]?.segmentId).toEqual(loaded?.messages[2]?.segmentId);
    expect(loaded?.messages[3]?.segmentId).not.toBe("A");
  });

  it("迁移旧摘要后编辑其他段不影响复用，修改覆盖内容则拒绝过期回写", async () => {
    const { worker, history, save } = session();
    const summary = { text: "原段摘要", coveredMessageCount: 2, boundaryHash: historyFingerprint(old, 2) };
    await save(old, summary);
    await save([...old, ...recent.slice(2)]);
    await generate.call(worker, { ...task, messages: [...old, ...recent.slice(2), { ...question, segmentId: "A" }] }, clip, config);
    expect(worker.requestBodies[0]).toContain("原段摘要");
    const edited: ChatSessionMessage[] = [{ role: "user", id: "a1", segmentId: "A", content: "修改后" }, ...old.slice(1)];
    await save(edited);
    expect(await history.patchSummaryAnchor(task.clipKey, task.conversationId, summary, "A")).toBe(false);
    await generate.call(worker, { ...task, messages: [...edited, { ...question, segmentId: "A" }] }, clip, config);
    expect(worker.requestBodies[1]).not.toContain("原段摘要");
    expect(worker.requestBodies[1]).toContain("修改后");
  });
});
