import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildMessages,
  UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT
} from "@biliscript/core/ai/context";
import { buildGeminiRequestBody } from "@biliscript/core/ai/adapters/gemini";
import { streamChat } from "../../apps/extension/src/ai/client.js";
import { runLadderChat } from "../../apps/extension/src/ai/ladder.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import { attachOffscreenChatPort } from "../../apps/extension/src/entry/offscreen-chat-port.js";
import type { AiProvider, ChatMessage, ImagePart } from "@biliscript/core/ai/types";
import type { ChatPortMessage } from "../../apps/extension/src/chat/protocol.js";

const VALID_VIDEO_ID = "dQw4w9WgXcQ";
const CANONICAL_URL = `https://www.youtube.com/watch?v=${VALID_VIDEO_ID}`;
const GEMINI_MODEL = "gemini-2.5-flash";

const OFFICIAL_GEMINI_PROVIDER: AiProvider = {
  protocol: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "gm-key",
  model: GEMINI_MODEL
};

const PROXY_GEMINI_PROVIDER: AiProvider = {
  protocol: "gemini",
  baseUrl: "https://proxy.example.com/v1beta",
  apiKey: "proxy-key",
  model: "gemini-2.5-flash"
};

const SAMPLE_IMAGE: ImagePart = {
  mime: "image/png",
  data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
};

const SAMPLE_SUBTITLES = [
  { from: 0, to: 4, content: "SECRET_SUBTITLE_LINE_ONE" },
  { from: 5, to: 10, content: "SECRET_SUBTITLE_LINE_TWO" }
];

function createSseResponse(text: string): Response {
  const sse = `data: ${JSON.stringify({
    candidates: [{ content: { parts: [{ text }] }, finishReason: "STOP" }]
  })}\n\n`;
  return new Response(sse, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  });
}

function stubOffscreenChromeHost(provider: AiProvider = OFFICIAL_GEMINI_PROVIDER): void {
  const resolveResp = (msg: { type?: string }) =>
    msg?.type === "resolve-ai-provider"
      ? { ok: true, provider, apiKey: provider.apiKey }
      : msg?.type === "check-provider-origin" || msg?.type === "check-host-permission"
        ? { ok: true, granted: true, status: "granted" }
        : { ok: true };
  vi.stubGlobal("chrome", {
    runtime: {
      lastError: null,
      sendMessage: vi.fn((msg: { type?: string }, cb?: (resp: unknown) => void) => {
        const resp = resolveResp(msg);
        return typeof cb === "function" ? (cb(resp), undefined) : Promise.resolve(resp);
      })
    },
    permissions: {
      contains: vi.fn((_req: unknown, cb?: (ok: boolean) => void) =>
        typeof cb === "function" ? (cb(true), undefined) : Promise.resolve(true)
      )
    }
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("YouTube AI chat native video context and Gemini payload", () => {
  it("mounts whole-video URL on first user turn, keeps prefix stable across follow-ups, and omits full subtitles", () => {
    const nativeVideo = {
      enabled: true,
      videoUrl: `https://youtu.be/${VALID_VIDEO_ID}?t=42`,
      durationSeconds: 320,
      mode: "STATIC" as const,
      mediaResolution: "MEDIA_RESOLUTION_LOW" as const
    };
    const context = {
      site: "youtube" as const,
      url: CANONICAL_URL,
      title: "原生看片测试视频",
      author: "Test Creator",
      uploadDate: "2026-01-01",
      videoDuration: 320,
      chapters: [
        { from: 0, title: "开场" },
        { from: 95, title: "核心演示" }
      ],
      subtitleBody: SAMPLE_SUBTITLES,
      staticDirectoryMarkdown: "SHOULD_NOT_APPEAR_DIRECTORY",
      compressedSummaryMarkdown: "SHOULD_NOT_APPEAR_SUMMARY",
      hybridRetrievalMarkdown: "SHOULD_NOT_APPEAR_HYBRID"
    };

    const turn1Messages = buildMessages({
      context,
      nativeVideo,
      playbackCursorSeconds: 96,
      userPrompt: "视频开头展示了什么界面？"
    });
    const turn1System = turn1Messages[0]?.content ?? "";
    expect(turn1System).toContain("原生看片测试视频");
    expect(turn1System).toContain("Test Creator");
    expect(turn1System).toContain("5:20");
    expect(turn1System).not.toContain("当前播放时刻");
    expect(turn1System).toContain("核心演示");
    expect(turn1System).not.toContain("SECRET_SUBTITLE_LINE_ONE");
    expect(turn1System).not.toContain("SHOULD_NOT_APPEAR_DIRECTORY");
    expect(turn1System).not.toContain("SHOULD_NOT_APPEAR_SUMMARY");
    expect(turn1System).not.toContain("SHOULD_NOT_APPEAR_HYBRID");
    expect(turn1System).not.toContain(UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT);

    const turn1Body = buildGeminiRequestBody({
      model: GEMINI_MODEL,
      messages: turn1Messages,
      stream: true,
      thinkingWire: { fields: {}, tokenParam: "maxOutputTokens" },
      maxTokens: 1024,
      mediaResolution: "MEDIA_RESOLUTION_LOW"
    });
    expect(turn1Body.generationConfig).toMatchObject({
      mediaResolution: "MEDIA_RESOLUTION_LOW"
    });
    expect(turn1Body.contents).toEqual([
      {
        role: "user",
        parts: [
          { fileData: { fileUri: CANONICAL_URL }, mediaProcessing: "STATIC" },
          { text: "当前播放时刻：1:36\n\n视频开头展示了什么界面？" }
        ]
      }
    ]);

    const turn2History: ChatMessage[] = [
      { role: "user", content: "视频开头展示了什么界面？" },
      { role: "assistant", content: "开场展示了一个仪表盘界面。" }
    ];
    const turn2Messages = buildMessages({
      context,
      nativeVideo,
      history: turn2History,
      playbackCursorSeconds: 0,
      userPrompt: "那第 1 分 35 秒的图表说明了什么？"
    });
    expect(turn2Messages[0]?.content).toBe(turn1System);
    const turn2Body = buildGeminiRequestBody({
      model: GEMINI_MODEL,
      messages: turn2Messages,
      stream: true,
      thinkingWire: { fields: {}, tokenParam: "maxOutputTokens" },
      maxTokens: 1024,
      mediaResolution: "MEDIA_RESOLUTION_LOW"
    });
    expect(turn2Body.contents).toEqual([
      {
        role: "user",
        parts: [
          { fileData: { fileUri: CANONICAL_URL }, mediaProcessing: "STATIC" },
          { text: "视频开头展示了什么界面？" }
        ]
      },
      {
        role: "model",
        parts: [{ text: "开场展示了一个仪表盘界面。" }]
      },
      {
        role: "user",
        parts: [{ text: "当前播放时刻：0:00\n\n那第 1 分 35 秒的图表说明了什么？" }]
      }
    ]);
  });

  it("preserves user pasted images alongside native video part on first turn and follow-up turns", () => {
    const nativeVideo = {
      enabled: true,
      videoUrl: CANONICAL_URL,
      mode: "STATIC" as const,
      mediaResolution: "MEDIA_RESOLUTION_LOW" as const
    };

    const turn1Messages = buildMessages({
      context: { site: "youtube", url: CANONICAL_URL, title: "图影同传测试" },
      nativeVideo,
      userPrompt: "对比我贴的图和视频里的设计",
      images: [SAMPLE_IMAGE]
    });
    const turn1Body = buildGeminiRequestBody({
      model: GEMINI_MODEL,
      messages: turn1Messages,
      stream: true,
      thinkingWire: { fields: {}, tokenParam: "maxOutputTokens" },
      mediaResolution: "MEDIA_RESOLUTION_LOW"
    });
    expect(turn1Body.contents).toEqual([
      {
        role: "user",
        parts: [
          { fileData: { fileUri: CANONICAL_URL }, mediaProcessing: "STATIC" },
          { text: "对比我贴的图和视频里的设计" },
          { inlineData: { mimeType: SAMPLE_IMAGE.mime, data: SAMPLE_IMAGE.data } }
        ]
      }
    ]);
    expect(turn1Messages[0]?.content).not.toContain(UNRELIABLE_TIMESTAMPS_GUIDANCE_PROMPT);
    expect(turn1Messages[0]?.content).toContain("提及具体片段时尽量给出准确时间戳");

    const turn2Messages = buildMessages({
      context: { site: "youtube", url: CANONICAL_URL, title: "图影同传测试" },
      nativeVideo,
      history: [
        { role: "user", content: "先总结下整体流程" },
        { role: "assistant", content: "整体分为三步。" }
      ],
      userPrompt: "我刚贴的这张截图对应哪一步？",
      images: [SAMPLE_IMAGE]
    });
    const turn2Body = buildGeminiRequestBody({
      model: GEMINI_MODEL,
      messages: turn2Messages,
      stream: true,
      thinkingWire: { fields: {}, tokenParam: "maxOutputTokens" },
      mediaResolution: "MEDIA_RESOLUTION_LOW"
    });
    expect(turn2Body.contents).toEqual([
      {
        role: "user",
        parts: [
          { fileData: { fileUri: CANONICAL_URL }, mediaProcessing: "STATIC" },
          { text: "先总结下整体流程" }
        ]
      },
      {
        role: "model",
        parts: [{ text: "整体分为三步。" }]
      },
      {
        role: "user",
        parts: [
          { text: "我刚贴的这张截图对应哪一步？" },
          { inlineData: { mimeType: SAMPLE_IMAGE.mime, data: SAMPLE_IMAGE.data } }
        ]
      }
    ]);
  });
});

describe("YouTube AI chat native video ladder, tool filtering, and fallback guard", () => {
  it("skips L1 retrieval and frame tools while preserving web search and user images", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        capturedBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
        return createSseResponse("原生看片回答完成。");
      })
    );

    const loadL1Index = vi.fn(async () => null);
    const captureCurrentVideoFrame = vi.fn(async () => ({
      image: SAMPLE_IMAGE,
      currentTime: 10
    }));
    const posted: ChatPortMessage[] = [];

    await runLadderChat(
      {
        msg: {
          context: {
            site: "youtube",
            bvid: `yt~${VALID_VIDEO_ID}`,
            cid: "yt",
            url: CANONICAL_URL,
            title: "工具过滤测试",
            subtitleBody: SAMPLE_SUBTITLES
          },
          nativeVideo: {
            enabled: true,
            videoUrl: CANONICAL_URL,
            durationSeconds: 600,
            mode: "STATIC",
            mediaResolution: "MEDIA_RESOLUTION_LOW"
          },
          prompt: "2:00 画面里出现的工具是什么？帮我联网查一下最新版本",
          images: [SAMPLE_IMAGE],
          history: []
        },
        provider: OFFICIAL_GEMINI_PROVIDER,
        port: { postMessage: (data) => posted.push(data) },
        signal: null,
        captureCurrentVideoFrame,
        webSearch: {
          maxToolCalls: 2,
          executeSearch: vi.fn(async () => ({ results: [], platform: "tavily" }))
        }
      },
      {
        askCostGuard: vi.fn(async () => true),
        loadL1Index
      }
    );

    expect(loadL1Index).not.toHaveBeenCalled();
    expect(captureCurrentVideoFrame).not.toHaveBeenCalled();
    expect(capturedBodies).toHaveLength(1);

    const body = capturedBodies[0] as {
      generationConfig?: { mediaResolution?: string };
      tools?: Array<{ google_search?: unknown; functionDeclarations?: Array<{ name: string }> }>;
      contents?: Array<{ role: string; parts: Array<Record<string, unknown>> }>;
      systemInstruction?: { parts: Array<{ text: string }> };
    };
    expect(body.generationConfig?.mediaResolution).toBe("MEDIA_RESOLUTION_LOW");

    const declaredNames = (body.tools ?? []).flatMap((group) =>
      (group.functionDeclarations ?? []).map((decl) => decl.name)
    );
    expect(declaredNames).not.toContain("capture_current_video_frame");
    expect(declaredNames).not.toContain("capture_video_frame_at_time");
    const hasSearchTool =
      (body.tools ?? []).some((group) => Boolean(group.google_search)) ||
      declaredNames.includes("web_search");
    expect(hasSearchTool).toBe(true);

    expect(body.contents?.[0]?.parts[0]).toEqual({
      fileData: { fileUri: CANONICAL_URL },
      mediaProcessing: "STATIC"
    });
    expect(body.contents?.[0]?.parts.some((p) => "inlineData" in p)).toBe(true);
    expect(body.systemInstruction?.parts[0]?.text).not.toContain("SECRET_SUBTITLE_LINE_ONE");
  });

  it("rejects native video explicitly when actual resolved provider is not an official Gemini endpoint without falling back to subtitles", async () => {
    const fetchSpy = vi.fn(async () => createSseResponse("不应被调用"));
    vi.stubGlobal("fetch", fetchSpy);

    const posted: ChatPortMessage[] = [];
    await streamChat({
      provider: PROXY_GEMINI_PROVIDER,
      context: {
        site: "youtube",
        url: CANONICAL_URL,
        title: "代理兜底测试",
        subtitleBody: SAMPLE_SUBTITLES
      },
      nativeVideo: {
        enabled: true,
        videoUrl: CANONICAL_URL,
        mode: "STATIC",
        mediaResolution: "MEDIA_RESOLUTION_LOW"
      },
      userPrompt: "讲了什么？",
      port: { postMessage: (data) => posted.push(data) }
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(posted).toEqual([
      { type: "error", error: "原生看片仅支持官方 Gemini 接口" }
    ]);
  });

  it("rejects native video in offscreen chat port when resolved provider is non-official without invoking ladder", async () => {
    const listeners: Array<(raw: unknown) => void> = [];
    const sentEvents: Array<Record<string, unknown>> = [];
    const mockPort = {
      name: "offscreen-chat",
      postMessage: vi.fn((data: unknown) => {
        sentEvents.push(data as Record<string, unknown>);
      }),
      disconnect: vi.fn(),
      onMessage: { addListener: (fn: (raw: unknown) => void) => listeners.push(fn) },
      onDisconnect: { addListener: vi.fn() }
    } as unknown as chrome.runtime.Port;

    stubOffscreenChromeHost(PROXY_GEMINI_PROVIDER);
    const loadLadder = vi.fn(async () => vi.fn(async () => ({})));
    attachOffscreenChatPort(mockPort, {
      subtitleSlot: createSubtitleBodySlot(),
      loadLadder
    });

    listeners[0]?.({
      action: "chat",
      contextKey: `youtube:${VALID_VIDEO_ID}`,
      context: { site: "youtube", url: CANONICAL_URL, title: "代理拦截", subtitleBody: SAMPLE_SUBTITLES },
      nativeVideo: { enabled: true, videoUrl: CANONICAL_URL, mode: "STATIC", mediaResolution: "MEDIA_RESOLUTION_LOW" },
      prompt: "直接看片",
      history: []
    });

    await vi.waitFor(() => {
      expect(sentEvents).toEqual([
        { type: "error", error: "原生看片仅支持官方 Gemini 接口" }
      ]);
    });
    const ladderRunner = await loadLadder.mock.results[0]?.value;
    expect(ladderRunner).not.toHaveBeenCalled();
  });

  it("aborts immediately with retries=0 on native video 403/429 errors without emitting retry notices", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } }), {
        status: 429,
        headers: { "Content-Type": "application/json" }
      })
    );
    vi.stubGlobal("fetch", fetchSpy);

    const posted: ChatPortMessage[] = [];
    await streamChat({
      provider: OFFICIAL_GEMINI_PROVIDER,
      context: {
        site: "youtube",
        url: CANONICAL_URL,
        title: "限流即停测试",
        subtitleBody: SAMPLE_SUBTITLES
      },
      nativeVideo: {
        enabled: true,
        videoUrl: CANONICAL_URL,
        durationSeconds: 180,
        mode: "STATIC",
        mediaResolution: "MEDIA_RESOLUTION_LOW"
      },
      userPrompt: "总结画面",
      port: { postMessage: (data) => posted.push(data) }
    });

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(posted.some((ev) => ev.type === "notice")).toBe(false);
    expect(posted.some((ev) => ev.type === "error")).toBe(true);
  });

  it("handles mid-conversation toggle on/off without polluting subtitleSlot or losing subtitles", async () => {
    const listeners: Array<(raw: unknown) => void> = [];
    const sentEvents: Array<Record<string, unknown>> = [];
    const mockPort = {
      name: "offscreen-chat",
      postMessage: vi.fn((data: unknown) => {
        sentEvents.push(data as Record<string, unknown>);
      }),
      disconnect: vi.fn(),
      onMessage: { addListener: (fn: (raw: unknown) => void) => listeners.push(fn) },
      onDisconnect: { addListener: vi.fn() }
    } as unknown as chrome.runtime.Port;

    stubOffscreenChromeHost();

    const ladderCalls: Array<{
      hasNativeVideo: boolean;
      subtitleCount: number;
      hasFrameTool: boolean;
    }> = [];
    const subtitleSlot = createSubtitleBodySlot();

    attachOffscreenChatPort(mockPort, {
      subtitleSlot,
      loadLadder: async () =>
        async ({ msg, port, captureCurrentVideoFrame }) => {
          ladderCalls.push({
            hasNativeVideo: Boolean(msg.nativeVideo?.enabled),
            subtitleCount: Array.isArray(msg.context?.subtitleBody) ? msg.context.subtitleBody.length : 0,
            hasFrameTool: Boolean(captureCurrentVideoFrame)
          });
          port.postMessage({ type: "done" });
          return {};
        }
    });

    const emitAndFlush = async (payload: Record<string, unknown>) => {
      const listener = listeners[0];
      listener?.(payload);
      await vi.waitFor(() => {
        expect(sentEvents.some((e) => e.type === "done")).toBe(true);
      });
    };

    const contextKey = `youtube:${VALID_VIDEO_ID}`;

    await emitAndFlush({
      action: "chat",
      contextKey,
      context: { site: "youtube", url: CANONICAL_URL, title: "切换测试" },
      nativeVideo: { enabled: true, videoUrl: CANONICAL_URL, mode: "STATIC", mediaResolution: "MEDIA_RESOLUTION_LOW" },
      videoFrameToolEnabled: true,
      prompt: "第一轮原生看片",
      history: []
    });
    const turn1Done = sentEvents.find((e) => e.type === "done");
    expect(turn1Done?.cachedContextKey).toBeUndefined();
    expect(ladderCalls[0]).toEqual({ hasNativeVideo: true, subtitleCount: 0, hasFrameTool: false });

    sentEvents.length = 0;
    await emitAndFlush({
      action: "chat",
      contextKey,
      context: { site: "youtube", url: CANONICAL_URL, title: "切换测试", subtitleBody: SAMPLE_SUBTITLES },
      videoFrameToolEnabled: true,
      prompt: "第二轮字幕模式",
      history: [
        { role: "user", content: "第一轮原生看片" },
        { role: "assistant", content: "回答一" }
      ]
    });
    const turn2Done = sentEvents.find((e) => e.type === "done");
    expect(turn2Done?.cachedContextKey).toBe(contextKey);
    expect(ladderCalls[1]).toEqual({ hasNativeVideo: false, subtitleCount: 2, hasFrameTool: true });

    sentEvents.length = 0;
    await emitAndFlush({
      action: "chat",
      contextKey,
      context: { site: "youtube", url: CANONICAL_URL, title: "切换测试" },
      nativeVideo: { enabled: true, videoUrl: CANONICAL_URL, mode: "STATIC", mediaResolution: "MEDIA_RESOLUTION_LOW" },
      videoFrameToolEnabled: false,
      prompt: "第三轮再开原生看片",
      history: [
        { role: "user", content: "第一轮原生看片" },
        { role: "assistant", content: "回答一" },
        { role: "user", content: "第二轮字幕模式" },
        { role: "assistant", content: "回答二" }
      ]
    });
    expect(ladderCalls[2]).toEqual({ hasNativeVideo: true, subtitleCount: 0, hasFrameTool: false });

    sentEvents.length = 0;
    await emitAndFlush({
      action: "chat",
      contextKey,
      context: { site: "youtube", url: CANONICAL_URL, title: "切换测试" },
      videoFrameToolEnabled: true,
      prompt: "第四轮切回字幕",
      history: [
        { role: "user", content: "第一轮原生看片" },
        { role: "assistant", content: "回答一" },
        { role: "user", content: "第二轮字幕模式" },
        { role: "assistant", content: "回答二" },
        { role: "user", content: "第三轮再开原生看片" },
        { role: "assistant", content: "回答三" }
      ]
    });
    expect(ladderCalls[3]).toEqual({ hasNativeVideo: false, subtitleCount: 2, hasFrameTool: true });
  });
});
