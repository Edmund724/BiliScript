import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installChromeHost } from "../helpers/chrome-host.js";
import { resetModuleState } from "../setup.js";
import {
  YOUTUBE_NATIVE_VIDEO_AGENTIC_THRESHOLD_SECONDS,
  YOUTUBE_NATIVE_VIDEO_MAX_DURATION_SECONDS,
  YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION,
  buildCanonicalYoutubeWatchUrl,
  buildYoutubeNativeVideoPart,
  evaluateYoutubeNativeVideoEligibility,
  isOfficialGeminiNativeEndpoint,
  resolveNativeVideoRun
} from "@biliscript/core/ai/youtube-native-video";
import { buildGeminiRequestBody } from "@biliscript/core/ai/adapters/gemini";
import type { ChatCompletionInput } from "../../apps/extension/src/ai/completion.js";
import type { ChatMessage, ProviderRequest } from "@biliscript/core/ai/types";

const OFFICIAL_GEMINI_PROVIDER: ProviderRequest = {
  protocol: "gemini",
  baseUrl: "https://generativelanguage.googleapis.com/v1beta",
  apiKey: "gm-test-key",
  model: "gemini-2.5-flash"
};

const VALID_VIDEO_ID = "dQw4w9WgXcQ";
const CANONICAL_URL = `https://www.youtube.com/watch?v=${VALID_VIDEO_ID}`;

describe("isOfficialGeminiNativeEndpoint", () => {
  it("accepts official Gemini https endpoints on default port", () => {
    expect(
      isOfficialGeminiNativeEndpoint({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com"
      })
    ).toBe(true);
    expect(
      isOfficialGeminiNativeEndpoint({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta"
      })
    ).toBe(true);
    expect(
      isOfficialGeminiNativeEndpoint({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com:443/v1beta"
      })
    ).toBe(true);
  });

  it("rejects non-gemini protocol, third-party proxies, non-https, non-default ports, and empty input", () => {
    expect(isOfficialGeminiNativeEndpoint(null)).toBe(false);
    expect(isOfficialGeminiNativeEndpoint(undefined)).toBe(false);
    expect(
      isOfficialGeminiNativeEndpoint({
        protocol: "openai",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta"
      })
    ).toBe(false);
    expect(
      isOfficialGeminiNativeEndpoint({
        protocol: "anthropic",
        baseUrl: "https://generativelanguage.googleapis.com"
      })
    ).toBe(false);
    expect(
      isOfficialGeminiNativeEndpoint({
        protocol: "gemini",
        baseUrl: "https://proxy.example.com/v1beta"
      })
    ).toBe(false);
    expect(
      isOfficialGeminiNativeEndpoint({
        protocol: "gemini",
        baseUrl: "http://generativelanguage.googleapis.com/v1beta"
      })
    ).toBe(false);
    expect(
      isOfficialGeminiNativeEndpoint({
        protocol: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com:8443/v1beta"
      })
    ).toBe(false);
  });
});

describe("buildCanonicalYoutubeWatchUrl", () => {
  it("normalizes watch, shorts, live URLs and raw 11-char videoIds", () => {
    expect(buildCanonicalYoutubeWatchUrl(`${CANONICAL_URL}&t=42s&list=PL123`)).toBe(CANONICAL_URL);
    expect(buildCanonicalYoutubeWatchUrl(`https://www.youtube.com/shorts/${VALID_VIDEO_ID}`)).toBe(CANONICAL_URL);
    expect(buildCanonicalYoutubeWatchUrl(`https://www.youtube.com/live/${VALID_VIDEO_ID}?feature=share`)).toBe(CANONICAL_URL);
    expect(buildCanonicalYoutubeWatchUrl(VALID_VIDEO_ID)).toBe(CANONICAL_URL);
  });

  it("rejects yt~ storage keys, bilibili ids, empty strings, and invalid URLs", () => {
    expect(buildCanonicalYoutubeWatchUrl(`yt~${VALID_VIDEO_ID}`)).toBe("");
    expect(buildCanonicalYoutubeWatchUrl("yt~12345678")).toBe("");
    expect(buildCanonicalYoutubeWatchUrl("BV1xx411c7mD")).toBe("");
    expect(buildCanonicalYoutubeWatchUrl("")).toBe("");
    expect(buildCanonicalYoutubeWatchUrl("http://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("");
    expect(buildCanonicalYoutubeWatchUrl("https://m.youtube.com/watch?v=dQw4w9WgXcQ")).toBe("");
    expect(buildCanonicalYoutubeWatchUrl("https://www.youtube.com/embed/dQw4w9WgXcQ")).toBe("");
  });
});

describe("evaluateYoutubeNativeVideoEligibility", () => {
  it("exposes expected duration and resolution constants", () => {
    expect(YOUTUBE_NATIVE_VIDEO_MAX_DURATION_SECONDS).toBe(3600);
    expect(YOUTUBE_NATIVE_VIDEO_AGENTIC_THRESHOLD_SECONDS).toBe(300);
    expect(YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION).toBe("MEDIA_RESOLUTION_LOW");
  });

  it("hides toggle for non-YouTube sites or non-official Gemini endpoints", () => {
    expect(
      evaluateYoutubeNativeVideoEligibility({
        site: "bilibili",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 120 }
      })
    ).toEqual({ visible: false });

    expect(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: { protocol: "gemini", baseUrl: "https://openrouter.ai/api/v1" },
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 120 }
      })
    ).toEqual({ visible: false });

    expect(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: { protocol: "openai", baseUrl: "https://api.openai.com/v1" },
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 120 }
      })
    ).toEqual({ visible: false });
  });

  it("disables toggle with clear reasons for live, private, unlisted, restricted, duration-exceeded, and missing videoId", () => {
    expect(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, isLiveNow: true }
      })
    ).toEqual({
      visible: true,
      eligible: false,
      reasonCode: "live",
      reasonText: "直播中不支持原生看片"
    });

    expect(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, isPrivate: true }
      })
    ).toEqual({
      visible: true,
      eligible: false,
      reasonCode: "private",
      reasonText: "私享视频不支持原生看片，仅公开视频可用"
    });

    expect(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, isUnlisted: true }
      })
    ).toEqual({
      visible: true,
      eligible: false,
      reasonCode: "unlisted",
      reasonText: "不公开列出视频不支持原生看片，仅公开视频可用"
    });

    expect(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, playabilityStatus: "LOGIN_REQUIRED" }
      })
    ).toEqual({
      visible: true,
      eligible: false,
      reasonCode: "restricted",
      reasonText: "非公开或受限视频不支持原生看片，仅公开视频可用"
    });

    expect(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: VALID_VIDEO_ID, durationSeconds: 3601 }
      })
    ).toEqual({
      visible: true,
      eligible: false,
      reasonCode: "duration-exceeded",
      reasonText: "视频超过 60 分钟上限，请使用字幕 + 混合召回"
    });

    expect(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: { videoId: `yt~${VALID_VIDEO_ID}`, durationSeconds: 300 }
      })
    ).toEqual({
      visible: true,
      eligible: false,
      reasonCode: "missing-video-id",
      reasonText: "暂未获取到当前 YouTube 视频地址"
    });
  });

  it("allows public YouTube videos up to and including exactly 3600 seconds", () => {
    expect(
      evaluateYoutubeNativeVideoEligibility({
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        meta: {
          videoId: VALID_VIDEO_ID,
          durationSeconds: 3600,
          playabilityStatus: "ok"
        }
      })
    ).toEqual({
      visible: true,
      eligible: true,
      videoUrl: CANONICAL_URL,
      durationSeconds: 3600
    });
  });
});

describe("resolveNativeVideoRun 统一运行时准入与规范化", () => {
  it("未启用原生看片时返回 inactive", () => {
    expect(
      resolveNativeVideoRun({
        purpose: "chat",
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER
      })
    ).toEqual({ status: "inactive" });

    expect(
      resolveNativeVideoRun({
        purpose: "overview",
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        nativeVideo: { enabled: false, videoUrl: CANONICAL_URL }
      })
    ).toEqual({ status: "inactive" });
  });

  it("非 YouTube、非官方 Gemini、缺少地址或超过 60 分钟时返回统一拒绝文案", () => {
    expect(
      resolveNativeVideoRun({
        purpose: "chat",
        site: "bilibili",
        provider: OFFICIAL_GEMINI_PROVIDER,
        nativeVideo: { enabled: true, videoUrl: CANONICAL_URL }
      })
    ).toEqual({ status: "rejected", error: "原生看片仅支持官方 Gemini 接口" });

    expect(
      resolveNativeVideoRun({
        purpose: "overview",
        site: "youtube",
        provider: { protocol: "gemini", baseUrl: "https://proxy.example.com/v1beta", model: "gemini-2.5-flash" },
        nativeVideo: { enabled: true, videoUrl: CANONICAL_URL }
      })
    ).toEqual({ status: "rejected", error: "原生看片仅支持官方 Gemini 接口" });

    expect(
      resolveNativeVideoRun({
        purpose: "overview",
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        nativeVideo: { enabled: true, videoUrl: "" },
        contextUrl: ""
      })
    ).toEqual({ status: "rejected", error: "暂未获取到当前 YouTube 视频地址" });

    expect(
      resolveNativeVideoRun({
        purpose: "overview",
        site: "youtube",
        provider: OFFICIAL_GEMINI_PROVIDER,
        nativeVideo: { enabled: true, videoUrl: CANONICAL_URL, durationSeconds: 3601 }
      })
    ).toEqual({ status: "rejected", error: "视频超过 60 分钟上限，请使用字幕 + 混合召回" });
  });

  it("规范化视频地址与时长（回退到 contextUrl 与 durationSeconds），并为 overview 固定 STATIC 计划", () => {
    const run = resolveNativeVideoRun({
      purpose: "overview",
      provider: { ...OFFICIAL_GEMINI_PROVIDER, model: "gemini-4-flash" },
      nativeVideo: { enabled: true, videoUrl: "" },
      contextUrl: `${CANONICAL_URL}&t=42s&list=PL123`,
      durationSeconds: 1200
    });
    expect(run.status).toBe("active");
    if (run.status === "active") {
      expect(run.plan).toEqual({
        mode: "STATIC",
        mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
      });
      expect(run.payload).toEqual({
        enabled: true,
        videoUrl: CANONICAL_URL,
        durationSeconds: 1200,
        mode: "STATIC",
        mediaResolution: YOUTUBE_NATIVE_VIDEO_STATIC_RESOLUTION
      });
    }
  });
});

describe("Gemini native video request payload", () => {
  it("serializes fileData with mediaProcessing and generationConfig.mediaResolution", () => {
    const videoPart = buildYoutubeNativeVideoPart(CANONICAL_URL, "STATIC");
    expect(videoPart).toEqual({
      fileData: { fileUri: CANONICAL_URL },
      mediaProcessing: "STATIC"
    });

    const messages: ChatMessage[] = [
      { role: "system", content: "系统提示" },
      {
        role: "user",
        content: "请生成概览",
        parts: [videoPart, { text: "请生成概览" }]
      }
    ];
    const body = buildGeminiRequestBody({
      model: "gemini-2.5-flash",
      messages,
      stream: true,
      thinkingWire: { fields: {}, tokenParam: "maxOutputTokens" },
      maxTokens: 2048,
      mediaResolution: "MEDIA_RESOLUTION_LOW"
    });

    expect(body.generationConfig).toEqual({
      maxOutputTokens: 2048,
      mediaResolution: "MEDIA_RESOLUTION_LOW"
    });
    expect(body.contents).toEqual([
      {
        role: "user",
        parts: [
          { fileData: { fileUri: CANONICAL_URL }, mediaProcessing: "STATIC" },
          { text: "请生成概览" }
        ]
      }
    ]);
  });
});

describe("native video overview orchestration and cache reuse", () => {
  let analysisMod: typeof import("../../apps/extension/src/ai/analysis.js");

  beforeEach(async () => {
    vi.resetModules();
    resetModuleState();
    installChromeHost();
    analysisMod = await import("../../apps/extension/src/ai/analysis.js");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("generates overview for a subtitle-less public YouTube video without injecting subtitles and hits cache on reload", async () => {
    const calls: ChatCompletionInput[] = [];
    const payloadJson = JSON.stringify({
      summary: "通过原生音画总结了整支公开 YouTube 视频。",
      chapters: [
        {
          title: "开场演示",
          timestamp: "0:00",
          timestampSeconds: 0,
          summary: "展示最终界面效果\n> [1:45] 画面与语音同时理解更完整。"
        },
        { title: "核心原理", timestamp: "1:30", timestampSeconds: 90, summary: "剖析关键实现路径" }
      ]
    });
    const fakeCompletion = vi.fn(async (input: ChatCompletionInput) => {
      calls.push(input);
      input.onEvent?.({ type: "token", data: payloadJson });
      return { done: true as const, finishReason: "stop" };
    });

    const ctx = {
      site: "youtube" as const,
      bvid: `yt~${VALID_VIDEO_ID}`,
      cid: "yt",
      url: CANONICAL_URL,
      title: "公开演示视频",
      author: "Demo Channel",
      videoDescription: "演示描述",
      videoDuration: 180,
      subtitleBody: [],
      nativeVideo: {
        enabled: true,
        videoUrl: CANONICAL_URL,
        durationSeconds: 180,
        mode: "STATIC" as const,
        mediaResolution: "MEDIA_RESOLUTION_LOW" as const
      }
    };

    const result = await analysisMod.runOverviewAnalysis(
      {
        provider: OFFICIAL_GEMINI_PROVIDER,
        context: ctx,
        thinkingLevel: "off"
      },
      { chatCompletion: fakeCompletion }
    );

    expect(fakeCompletion).toHaveBeenCalledTimes(1);
    expect(calls[0]?.retries).toBe(0);
    expect(calls[0]?.mediaResolution).toBe("MEDIA_RESOLUTION_LOW");
    expect(calls[0].messages[0].content).toContain("概括本章要点");
    expect(calls[0].messages[0].content).not.toContain("引用块");
    const userMsg = calls[0]?.messages.find((m) => m.role === "user");
    expect(userMsg?.role).toBe("user");
    expect(userMsg && "parts" in userMsg ? userMsg.parts?.[0] : null).toEqual({
      fileData: { fileUri: CANONICAL_URL },
      mediaProcessing: "STATIC"
    });
    expect(userMsg?.content).toContain("公开演示视频");
    expect(userMsg?.content).not.toContain("字幕：");
    expect(result.source).toBe("native-media");
    expect(result.summary).toBe("通过原生音画总结了整支公开 YouTube 视频。");
    expect(result.chapters).toHaveLength(2);
    expect(result.chapters[0].summary).toContain("> [1:45]");
    expect(result).not.toHaveProperty("quotes");

    const cachedWithoutToggle = await analysisMod.loadCachedOverviewAnalysis({
      site: "youtube",
      bvid: `yt~${VALID_VIDEO_ID}`,
      cid: "yt",
      url: CANONICAL_URL,
      videoDuration: 180,
      subtitleBody: []
    });
    expect(cachedWithoutToggle?.source).toBe("native-media");
    expect(cachedWithoutToggle?.summary).toBe("通过原生音画总结了整支公开 YouTube 视频。");
  });

  it("扩展原生音画可展示结论，无字幕时章节正文保留安全 Markdown 引用块且不再产出金句字段", async () => {
    const chatCompletion = vi.fn(async (input: ChatCompletionInput) => {
      input.onEvent?.({ type: "token", data: JSON.stringify({
        hasConclusion: true,
        summary: "音画结论",
        chapters: [{ title: "演示", timestampSeconds: 0, summary: "逐步展示**原理**。\n> [0:12] 未经字幕核验" }]
      }) });
      return { done: true as const, finishReason: "stop" };
    });
    const result = await analysisMod.runOverviewAnalysis({
      provider: OFFICIAL_GEMINI_PROVIDER,
      deep: true,
      context: {
        site: "youtube",
        bvid: `yt~${VALID_VIDEO_ID}`,
        cid: "yt",
        url: CANONICAL_URL,
        videoDuration: 180,
        nativeVideo: { enabled: true, videoUrl: CANONICAL_URL, durationSeconds: 180 }
      }
    }, { chatCompletion });
    expect(chatCompletion).toHaveBeenCalledTimes(1);
    expect(chatCompletion.mock.calls[0][0].messages[0].content).toContain("按内容需要自然展开");
    expect(result.hasConclusion).toBe(true);
    expect(result.chapters[0].summary).toContain("**原理**");
    expect(result.chapters[0].summary).toContain("> [0:12] 未经字幕核验");
    expect(result).not.toHaveProperty("quotes");
  });

  it("overwrites the shared analysisFinalFamily cache slot on a subtitled video and does not inject transcript lines", async () => {
    const calls: ChatCompletionInput[] = [];
    const subtitleJson = JSON.stringify({
      summary: "字幕版概览。",
      chapters: [{ title: "字幕章", timestamp: "0:00", timestampSeconds: 0, summary: "字幕总结" }]
    });
    const nativeJson = JSON.stringify({
      summary: "原生音画覆盖后的概览。",
      chapters: [{ title: "音画章", timestamp: "0:00", timestampSeconds: 0, summary: "音画总结" }]
    });

    const subtitleCompletion = vi.fn(async (input: ChatCompletionInput) => {
      input.onEvent?.({ type: "token", data: subtitleJson });
      return { done: true as const, finishReason: "stop" };
    });
    const nativeCompletion = vi.fn(async (input: ChatCompletionInput) => {
      calls.push(input);
      input.onEvent?.({ type: "token", data: nativeJson });
      return { done: true as const, finishReason: "stop" };
    });

    const secretTranscriptLine = "UNIQUE_TRANSCRIPT_SENTENCE_MUST_NOT_BE_INJECTED";
    const baseCtx = {
      site: "youtube" as const,
      bvid: `yt~${VALID_VIDEO_ID}`,
      cid: "yt",
      url: CANONICAL_URL,
      title: "有字幕的公开视频",
      author: "Channel",
      videoDuration: 120,
      selectedSubtitleId: "en",
      subtitleLang: "en",
      subtitleBody: [{ from: 0, to: 15, content: secretTranscriptLine }]
    };

    const subtitleOverview = await analysisMod.runOverviewAnalysis(
      { provider: OFFICIAL_GEMINI_PROVIDER, context: baseCtx, thinkingLevel: "off" },
      { chatCompletion: subtitleCompletion }
    );
    expect(subtitleOverview.summary).toBe("字幕版概览。");

    const nativeOverview = await analysisMod.runOverviewAnalysis(
      {
        provider: OFFICIAL_GEMINI_PROVIDER,
        context: {
          ...baseCtx,
          nativeVideo: {
            enabled: true,
            videoUrl: CANONICAL_URL,
            durationSeconds: 120,
            mode: "STATIC",
            mediaResolution: "MEDIA_RESOLUTION_LOW"
          }
        },
        thinkingLevel: "off"
      },
      { chatCompletion: nativeCompletion }
    );

    expect(nativeCompletion).toHaveBeenCalledTimes(1);
    expect(calls[0]?.messages.map((m) => m.content).join("\n")).not.toContain(secretTranscriptLine);
    expect(nativeOverview.source).toBe("native-media");
    expect(nativeOverview.summary).toBe("原生音画覆盖后的概览。");

    const reloaded = await analysisMod.loadCachedOverviewAnalysis(baseCtx);
    expect(reloaded?.source).toBe("native-media");
    expect(reloaded?.summary).toBe("原生音画覆盖后的概览。");
  });

  it("throws explicitly instead of falling back to subtitles when native video is requested on a non-official endpoint", async () => {
    const fakeCompletion = vi.fn(async () => ({ done: true as const, finishReason: "stop" }));

    await expect(
      analysisMod.runOverviewAnalysis(
        {
          provider: {
            protocol: "gemini",
            baseUrl: "https://proxy.example.com/v1beta",
            apiKey: "proxy-key",
            model: "gemini-2.5-flash"
          },
          context: {
            site: "youtube",
            bvid: `yt~${VALID_VIDEO_ID}`,
            cid: "yt",
            url: CANONICAL_URL,
            title: "有字幕视频",
            videoDuration: 120,
            subtitleBody: [{ from: 0, to: 15, content: "字幕不应被穿透发送" }],
            nativeVideo: {
              enabled: true,
              videoUrl: CANONICAL_URL,
              durationSeconds: 120,
              mode: "STATIC",
              mediaResolution: "MEDIA_RESOLUTION_LOW"
            }
          },
          thinkingLevel: "off"
        },
        { chatCompletion: fakeCompletion }
      )
    ).rejects.toThrow("原生看片仅支持官方 Gemini 接口");

    expect(fakeCompletion).not.toHaveBeenCalled();
  });

  it("triggers cost guard on single-call 200k+ token long native video overview and aborts on decline", async () => {
    const fakeCompletion = vi.fn(async () => ({ done: true as const, finishReason: "stop" }));
    const askCostGuard = vi.fn(async (_message: string) => false);

    await expect(
      analysisMod.runOverviewAnalysis(
        {
          provider: OFFICIAL_GEMINI_PROVIDER,
          context: {
            site: "youtube",
            bvid: `yt~${VALID_VIDEO_ID}`,
            cid: "yt",
            url: CANONICAL_URL,
            title: "40 分钟长视频原生看片",
            videoDuration: 2400,
            nativeVideo: {
              enabled: true,
              videoUrl: CANONICAL_URL,
              durationSeconds: 2400,
              mode: "STATIC",
              mediaResolution: "MEDIA_RESOLUTION_LOW"
            }
          },
          forceRefresh: true,
          thinkingLevel: "off"
        },
        { chatCompletion: fakeCompletion, askCostGuard }
      )
    ).rejects.toMatchObject({ cancelled: true });

    expect(askCostGuard).toHaveBeenCalledTimes(1);
    expect(askCostGuard.mock.calls[0]?.[0]).toContain("1 次调用");
    expect(fakeCompletion).not.toHaveBeenCalled();
  });
});
