import { streamResponse } from "../helpers/http-stream.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION,
  isAgenticMediaProcessingUnsupportedError,
  resetSessionAgenticUnsupportedModels,
  resolveNativeVideoRun
} from "@biliscript/core/ai/youtube-native-video";
import { drainGeminiSseStream, parseGeminiResponse } from "@biliscript/core/ai/adapters/gemini";
import { streamChat } from "../../apps/extension/src/ai/client.js";
import { runLadderChat } from "../../apps/extension/src/ai/ladder.js";
import type { AiProvider, StreamChatEvent } from "@biliscript/core/ai/types";
import type { ChatPortMessage } from "../../apps/extension/src/chat/protocol.js";

const VALID_VIDEO_ID = "dQw4w9WgXcQ";
const CANONICAL_URL = `https://www.youtube.com/watch?v=${VALID_VIDEO_ID}`;

const OFFICIAL_AGENTIC_PROVIDER: AiProvider = {
  protocol: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "gm-key",
  model: "gemini-3.6-flash"
};

function makeSseResponse(chunks: unknown[]): Response {
  const body = chunks.map((item) => `data: ${JSON.stringify(item)}\n\n`).join("");
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" }
  });
}

function makeHttpErrorResponse(status: number, body: unknown): Response {
  const payload = typeof body === "string" ? body : JSON.stringify(body);
  return new Response(payload, {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

beforeEach(() => {
  resetSessionAgenticUnsupportedModels();
});

afterEach(() => {
  resetSessionAgenticUnsupportedModels();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Gemini Agentic native video model & duration routing via resolveNativeVideoRun", () => {
  const resolveChatPlan = (
    model: string,
    durationSeconds?: number,
    agenticUnsupportedModels?: Set<string>
  ) => {
    const run = resolveNativeVideoRun({
      purpose: "chat",
      site: "youtube",
      provider: { ...OFFICIAL_AGENTIC_PROVIDER, model },
      nativeVideo: {
        enabled: true,
        videoUrl: CANONICAL_URL,
        ...(durationSeconds !== undefined ? { durationSeconds } : {})
      },
      ...(agenticUnsupportedModels !== undefined ? { agenticUnsupportedModels } : {})
    });
    expect(run.status).toBe("active");
    return run.status === "active" ? run : null;
  };

  it("matches Agentic model prefixes case-insensitively with optional models/ prefix", () => {
    for (const model of [
      "  MODELS/Gemini-4-Flash  ",
      "GEMINI-3.8-FLASH-PREVIEW",
      "gemini-3.6-flash",
      "gemini-3.5-flash-lite",
      "models/gemini-3.5-flash-lite-preview"
    ]) {
      expect(resolveChatPlan(model, 600)?.plan, model).toEqual({ mode: "AGENTIC" });
    }

    for (const model of ["gemini-2.5-flash", "gemini-3.5-pro", "gemini-2.0-flash", ""]) {
      expect(resolveChatPlan(model, 600)?.plan, model).toEqual({
        mode: "STATIC",
        mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
      });
    }
  });

  it("enforces duration boundaries, overview STATIC rule, and blocklist fallback invariants", () => {
    const overviewRun = resolveNativeVideoRun({
      purpose: "overview",
      site: "youtube",
      provider: { ...OFFICIAL_AGENTIC_PROVIDER, model: "gemini-4-flash" },
      nativeVideo: { enabled: true, videoUrl: CANONICAL_URL, durationSeconds: 1200 }
    });
    expect(overviewRun.status).toBe("active");
    if (overviewRun.status === "active") {
      expect(overviewRun.plan).toEqual({ mode: "STATIC", mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION });
    }

    expect(resolveChatPlan("gemini-4-flash")?.plan).toEqual({
      mode: "STATIC",
      mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
    });
    expect(resolveChatPlan("gemini-4-flash", 300)?.plan).toEqual({
      mode: "STATIC",
      mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
    });
    expect(resolveChatPlan("models/gemini-4-flash", 301)?.plan).toEqual({ mode: "AGENTIC" });
    expect(resolveChatPlan("gemini-3.6-flash", 3600)?.plan).toEqual({ mode: "AGENTIC" });

    expect(
      resolveNativeVideoRun({
        purpose: "chat",
        site: "youtube",
        provider: { ...OFFICIAL_AGENTIC_PROVIDER, model: "gemini-3.6-flash" },
        nativeVideo: { enabled: true, videoUrl: CANONICAL_URL, durationSeconds: 3601 }
      })
    ).toEqual({ status: "rejected", error: "视频超过 60 分钟上限，请使用字幕 + 混合召回" });

    const blocklist = new Set(["gemini-3.6-flash"]);
    expect(resolveChatPlan("models/Gemini-3.6-Flash", 1200, blocklist)?.plan).toEqual({
      mode: "STATIC",
      mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
    });

    const active = resolveChatPlan("models/Gemini-4-Flash", 1200);
    expect(active?.plan).toEqual({ mode: "AGENTIC" });
    expect(active?.fallbackToStaticOnError(new Error("Request timed out"))).toBeNull();
    const fallback = active?.fallbackToStaticOnError(
      Object.assign(new Error("HTTP 400: INVALID_ARGUMENT media_processing AGENTIC"), { status: 400 })
    );
    expect(fallback).toEqual({
      enabled: true,
      videoUrl: CANONICAL_URL,
      durationSeconds: 1200,
      mode: "STATIC",
      mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
    });
    expect(active?.plan).toEqual({ mode: "STATIC", mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION });
    expect(active?.fallbackToStaticOnError(Object.assign(new Error("HTTP 400: AGENTIC"), { status: 400 }))).toBeNull();
    expect(resolveChatPlan("gemini-4-flash", 1200)?.plan).toEqual({
      mode: "STATIC",
      mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
    });
  });
});

describe("isAgenticMediaProcessingUnsupportedError", () => {
  it("detects 400 / INVALID_ARGUMENT errors rejecting mediaProcessing or AGENTIC", () => {
    expect(
      isAgenticMediaProcessingUnsupportedError(
        Object.assign(
          new Error('HTTP 400: [gemini] Invalid JSON payload received. Unknown name "mediaProcessing" at contents[0].parts[0]'),
          { status: 400 }
        )
      )
    ).toBe(true);

    expect(
      isAgenticMediaProcessingUnsupportedError(
        Object.assign(
          new Error('HTTP 400: [gemini] Invalid value at contents[0].parts[0].media_processing (TYPE_ENUM), "AGENTIC"'),
          { status: 400 }
        )
      )
    ).toBe(true);

    expect(
      isAgenticMediaProcessingUnsupportedError(
        new Error("INVALID_ARGUMENT: AGENTIC mode is not supported for this model")
      )
    ).toBe(true);

    expect(
      isAgenticMediaProcessingUnsupportedError(
        Object.assign(new Error("HTTP 400: Unknown name"), { status: 400 })
      )
    ).toBe(true);
  });

  it("does not misclassify 403/404/429/500, timeout, inaccessible video, or unrelated 400 errors", () => {
    expect(
      isAgenticMediaProcessingUnsupportedError(
        Object.assign(new Error("HTTP 403: PERMISSION_DENIED mediaProcessing"), { status: 403 })
      )
    ).toBe(false);
    expect(
      isAgenticMediaProcessingUnsupportedError(
        Object.assign(new Error("HTTP 404: model not found"), { status: 404 })
      )
    ).toBe(false);
    expect(
      isAgenticMediaProcessingUnsupportedError(
        Object.assign(new Error("HTTP 429: RESOURCE_EXHAUSTED"), { status: 429 })
      )
    ).toBe(false);
    expect(
      isAgenticMediaProcessingUnsupportedError(
        Object.assign(new Error("HTTP 500: internal error"), { status: 500 })
      )
    ).toBe(false);
    expect(isAgenticMediaProcessingUnsupportedError(new Error("Request timed out"))).toBe(false);
    expect(
      isAgenticMediaProcessingUnsupportedError(
        Object.assign(new Error("HTTP 400: Video unavailable or private video"), { status: 400 })
      )
    ).toBe(false);
    expect(
      isAgenticMediaProcessingUnsupportedError(
        Object.assign(new Error('HTTP 400: Unknown name "thinkingConfig"'), { status: 400 })
      )
    ).toBe(false);
  });
});

describe("Runtime 400 AGENTIC fallback and session memory", () => {
  it("silently falls back to STATIC + MEDIA_RESOLUTION_LOW on 400 and skips AGENTIC in subsequent turns", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        capturedBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
        return makeHttpErrorResponse(400, {
          error: {
            code: 400,
            status: "INVALID_ARGUMENT",
            message: 'Invalid value at contents[0].parts[0].media_processing (TYPE_ENUM), "AGENTIC"'
          }
        });
      })
      .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        capturedBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
        return makeSseResponse([
          { candidates: [{ content: { parts: [{ text: "退回静态模式后的回答" }] }, finishReason: "STOP" }] }
        ]);
      })
      .mockImplementationOnce(async (_url: string, init?: RequestInit) => {
        capturedBodies.push(JSON.parse(String(init?.body || "{}")) as Record<string, unknown>);
        return makeSseResponse([
          { candidates: [{ content: { parts: [{ text: "第二轮直接静态模式回答" }] }, finishReason: "STOP" }] }
        ]);
      });
    vi.stubGlobal("fetch", fetchMock);

    const turn1Posted: ChatPortMessage[] = [];
    await runLadderChat(
      {
        msg: {
          context: { site: "youtube", url: CANONICAL_URL, title: "长视频回退测试" },
          nativeVideo: {
            enabled: true,
            videoUrl: CANONICAL_URL,
            durationSeconds: 1200,
            mode: "STATIC",
            mediaResolution: "MEDIA_RESOLUTION_LOW"
          },
          prompt: "第 10 分钟演示了什么？",
          history: []
        },
        provider: OFFICIAL_AGENTIC_PROVIDER,
        port: { postMessage: (data) => turn1Posted.push(data) },
        signal: null,
        webSearch: {
          maxToolCalls: 2,
          executeSearch: vi.fn(async () => ({ results: [], platform: "tavily" }))
        }
      },
      { askCostGuard: vi.fn(async () => true) }
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);

    const firstAttempt = capturedBodies[0] as {
      generationConfig?: { mediaResolution?: string };
      contents?: Array<{ parts: Array<Record<string, unknown>> }>;
    };
    expect(firstAttempt.contents?.[0]?.parts[0]).toEqual({
      fileData: { fileUri: CANONICAL_URL },
      mediaProcessing: "AGENTIC"
    });
    expect(firstAttempt.generationConfig?.mediaResolution).toBeUndefined();

    const retryAttempt = capturedBodies[1] as {
      generationConfig?: { mediaResolution?: string };
      contents?: Array<{ parts: Array<Record<string, unknown>> }>;
    };
    expect(retryAttempt.contents?.[0]?.parts[0]).toEqual({
      fileData: { fileUri: CANONICAL_URL },
      mediaProcessing: "STATIC"
    });
    expect(retryAttempt.generationConfig?.mediaResolution).toBe("MEDIA_RESOLUTION_LOW");

    expect(turn1Posted.some((m) => m.type === "error")).toBe(false);
    expect(turn1Posted.some((m) => m.type === "notice")).toBe(false);
    expect(turn1Posted.some((m) => m.type === "stream-reset")).toBe(false);
    expect(turn1Posted.some((m) => m.type === "token" && m.data === "退回静态模式后的回答")).toBe(true);
    expect(turn1Posted[turn1Posted.length - 1]).toEqual({ type: "done" });

    const turn2Posted: ChatPortMessage[] = [];
    await streamChat({
      provider: OFFICIAL_AGENTIC_PROVIDER,
      context: { site: "youtube", url: CANONICAL_URL, title: "长视频回退测试" },
      nativeVideo: {
        enabled: true,
        videoUrl: CANONICAL_URL,
        durationSeconds: 1200
      },
      userPrompt: "下一段又讲了什么？",
      port: { postMessage: (data) => turn2Posted.push(data) }
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    const secondTurnBody = capturedBodies[2] as {
      generationConfig?: { mediaResolution?: string };
      contents?: Array<{ parts: Array<Record<string, unknown>> }>;
    };
    expect(secondTurnBody.contents?.[0]?.parts[0]).toEqual({
      fileData: { fileUri: CANONICAL_URL },
      mediaProcessing: "STATIC"
    });
    expect(secondTurnBody.generationConfig?.mediaResolution).toBe("MEDIA_RESOLUTION_LOW");
    expect(turn2Posted.some((m) => m.type === "token" && m.data === "第二轮直接静态模式回答")).toBe(true);
  });

  it("emits stream-reset before retrying when partial events were already streamed before an Agentic 400 error", async () => {
    const unsupportedModels = new Set<string>();
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(async () =>
        makeSseResponse([
          {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      toolCall: {
                        id: "nav_early",
                        toolType: "MEDIA_PROCESSING",
                        args: { action: "read_transcript" }
                      }
                    }
                  ]
                }
              }
            ]
          },
          {
            error: {
              code: 400,
              status: "INVALID_ARGUMENT",
              message: "INVALID_ARGUMENT: media_processing AGENTIC is not supported"
            }
          }
        ])
      )
      .mockImplementationOnce(async () =>
        makeSseResponse([
          { candidates: [{ content: { parts: [{ text: "重置后重新生成的答案" }] }, finishReason: "STOP" }] }
        ])
      );
    vi.stubGlobal("fetch", fetchMock);

    const posted: ChatPortMessage[] = [];
    await streamChat({
      provider: OFFICIAL_AGENTIC_PROVIDER,
      context: { site: "youtube", url: CANONICAL_URL, title: "部分流中断退回" },
      nativeVideo: { enabled: true, videoUrl: CANONICAL_URL, durationSeconds: 900 },
      agenticUnsupportedModels: unsupportedModels,
      userPrompt: "总结一下重点",
      port: { postMessage: (data) => posted.push(data) }
    });

    expect(unsupportedModels.has("gemini-3.6-flash")).toBe(true);
    const navIdx = posted.findIndex((m) => m.type === "tool-status" && m.tool === "video_navigation");
    const resetIdx = posted.findIndex((m) => m.type === "stream-reset");
    const tokenIdx = posted.findIndex((m) => m.type === "token" && m.data === "重置后重新生成的答案");
    expect(navIdx).toBeGreaterThanOrEqual(0);
    expect(resetIdx).toBeGreaterThan(navIdx);
    expect(tokenIdx).toBeGreaterThan(resetIdx);
    expect(posted[resetIdx]).toEqual({ type: "stream-reset", generation: 1 });
  });
});

describe("Gemini SSE Agentic MEDIA_PROCESSING navigation parsing", () => {
  it("parses transcript, frame range, and general server toolCall/toolResponse without polluting client toolCalls", async () => {
    const events: StreamChatEvent[] = [];
    const response = makeSseResponse([
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  toolCall: {
                    id: "mp_1",
                    toolType: "MEDIA_PROCESSING",
                    args: { action: "search_transcript", query: "核心架构" }
                  }
                }
              ]
            }
          }
        ]
      },
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  toolResponse: {
                    id: "mp_1",
                    toolType: "MEDIA_PROCESSING",
                    response: { ok: true }
                  }
                }
              ]
            }
          }
        ]
      },
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  tool_call: {
                    id: "mp_2",
                    tool_type: "MEDIA_PROCESSING",
                    args: { start_time: 310, end_time: 345, fps: 1 }
                  }
                }
              ]
            }
          }
        ]
      },
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  tool_response: {
                    id: "mp_2",
                    tool_type: "MEDIA_PROCESSING",
                    response: { loaded: true }
                  }
                }
              ]
            }
          }
        ]
      },
      {
        candidates: [
          {
            content: {
              parts: [
                {
                  toolCall: {
                    id: "mp_3",
                    toolType: "MEDIA_PROCESSING",
                    args: { mode: "overview" }
                  }
                }
              ]
            }
          }
        ]
      },
      {
        candidates: [
          {
            content: {
              parts: [{ text: "05:10–05:45 展示了架构图。" }]
            },
            finishReason: "STOP"
          }
        ]
      }
    ]);

    const result = await drainGeminiSseStream(await streamResponse(response), {
      onEvent: (event) => events.push(event)
    });

    expect(result.toolCalls).toEqual([]);
    expect(result.finishReason).toBe("stop");
    expect(result.content).toBe("05:10–05:45 展示了架构图。");

    expect(events).toEqual([
      {
        type: "video-navigation",
        status: "running",
        callId: "mp_1",
        phase: "transcript",
        label: "正在检视字幕",
        detail: "核心架构"
      },
      {
        type: "video-navigation",
        status: "done",
        callId: "mp_1",
        phase: "transcript",
        label: "已检视字幕",
        detail: "核心架构"
      },
      {
        type: "video-navigation",
        status: "running",
        callId: "mp_2",
        phase: "frames",
        label: "正在加载画面片段",
        detail: "05:10–05:45"
      },
      {
        type: "video-navigation",
        status: "done",
        callId: "mp_2",
        phase: "frames",
        label: "已加载画面片段",
        detail: "05:10–05:45"
      },
      {
        type: "video-navigation",
        status: "running",
        callId: "mp_3",
        phase: "general",
        label: "正在浏览视频内容"
      },
      {
        type: "token",
        data: "05:10–05:45 展示了架构图。"
      }
    ]);
  });

  it("bridges video-navigation SSE events into ChatPort tool-status messages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        makeSseResponse([
          {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      toolCall: {
                        id: "mp_bridge",
                        toolType: "MEDIA_PROCESSING",
                        args: { startTime: "05:10", endTime: "05:45" }
                      }
                    }
                  ]
                }
              }
            ]
          },
          {
            candidates: [
              {
                content: {
                  parts: [
                    {
                      toolResponse: {
                        id: "mp_bridge",
                        toolType: "MEDIA_PROCESSING",
                        response: { ok: true }
                      }
                    },
                    { text: "画面显示了基准对比表。" }
                  ]
                },
                finishReason: "STOP"
              }
            ]
          }
        ])
      )
    );

    const posted: ChatPortMessage[] = [];
    await streamChat({
      provider: OFFICIAL_AGENTIC_PROVIDER,
      context: { site: "youtube", url: CANONICAL_URL, title: "导航事件桥接" },
      nativeVideo: { enabled: true, videoUrl: CANONICAL_URL, durationSeconds: 900 },
      userPrompt: "5分10秒展示了什么？",
      port: { postMessage: (data) => posted.push(data) }
    });

    expect(posted).toEqual([
      {
        type: "tool-status",
        tool: "video_navigation",
        status: "searching",
        query: "05:10–05:45",
        label: "正在加载画面片段",
        detail: "05:10–05:45",
        phase: "frames",
        callId: "mp_bridge",
        generation: 0
      },
      {
        type: "tool-status",
        tool: "video_navigation",
        status: "done",
        query: "05:10–05:45",
        label: "已加载画面片段",
        detail: "05:10–05:45",
        phase: "frames",
        callId: "mp_bridge",
        generation: 0
      },
      {
        type: "token",
        data: "画面显示了基准对比表。"
      },
      {
        type: "done"
      }
    ]);
  });

  it("ignores server toolCall/toolResponse in non-streaming parseGeminiResponse", () => {
    const parsed = parseGeminiResponse({
      candidates: [
        {
          content: {
            parts: [
              { toolCall: { id: "mp_non_stream", toolType: "MEDIA_PROCESSING", args: { start_time: 10 } } },
              { toolResponse: { id: "mp_non_stream", toolType: "MEDIA_PROCESSING", response: {} } },
              { text: "最终文本回答" }
            ]
          },
          finishReason: "STOP"
        }
      ]
    });

    expect(parsed.toolCalls).toEqual([]);
    expect(parsed.finishReason).toBe("stop");
    expect(parsed.content).toBe("最终文本回答");
  });
});
