import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatCompletion } from "@biliscript/core/ai/completion";
import {
  applyRejectedMediaGuards,
  classifyRejectedMediaError,
  computeMediaFingerprint,
  extractMediaCountLimit,
  getLearnedMediaCountLimit,
  isMediaAccepted,
  isMediaRejected,
  noteAcceptedMedia,
  noteRejectedMedia,
  REJECTED_MEDIA_PLACEHOLDER,
  REJECTED_MEDIA_RETRY_NOTICE,
  resetRejectedMediaCacheForTests,
  stripLatestUnacceptedImage,
  withRejectedMediaRetry
} from "@biliscript/core/ai/rejected-media-retry";
import { resetLearnedBudgetsForTests } from "@biliscript/core/ai/output-budget";
import { makeHostPermissionGateError } from "@biliscript/core/shared/host-permission-errors";
import type { ChatMessage, ImagePart, StreamChatEvent } from "@biliscript/core/ai/types";

const PROVIDER = {
  baseUrl: "https://api.example.com/v1",
  model: "vision-model",
  apiKey: "sk-test",
  protocol: "openai" as const
};

const SCOPE = {
  protocol: "openai",
  baseUrl: "https://api.example.com/v1",
  model: "vision-model"
};

const IMG_A: ImagePart = { mime: "image/jpeg", data: "AAAA_FRAME_A" };
const IMG_B: ImagePart = { mime: "image/jpeg", data: "BBBB_FRAME_B" };
const IMG_C: ImagePart = { mime: "image/png", data: "CCCC_FRAME_C" };
const IMG_D: ImagePart = { mime: "image/webp", data: "DDDD_FRAME_D" };

function jsonResponse(payload: unknown, ok = true, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status: ok ? status : 400,
    headers: { "content-type": "application/json" }
  });
}

function errorResponse(status: number, message: string): Response {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { "content-type": "application/json" }
  });
}

function sseErrorAfterToken(token: string, errorMessage: string): Response {
  const encoder = new TextEncoder();
  const chunks = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: token } }] })}\n\n`,
    `data: ${JSON.stringify({ error: { message: errorMessage } })}\n\n`
  ];
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i < chunks.length) {
        controller.enqueue(encoder.encode(chunks[i++]));
      } else {
        controller.close();
      }
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  });
}

function parseRequestBody(call: Parameters<typeof fetch>): { messages: Array<{ role: string; content: unknown }> } {
  const init = call[1];
  return JSON.parse(String(init?.body ?? "{}"));
}

beforeEach(() => {
  resetRejectedMediaCacheForTests();
  resetLearnedBudgetsForTests();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("rejected-media-retry 原语", () => {
  it("computeMediaFingerprint 区分 mime 与内容且结果稳定", () => {
    const a1 = computeMediaFingerprint(IMG_A);
    const a2 = computeMediaFingerprint({ mime: IMG_A.mime, data: IMG_A.data });
    const diffMime = computeMediaFingerprint({ mime: "image/png", data: IMG_A.data });
    const diffData = computeMediaFingerprint(IMG_B);

    expect(a1).toBe(a2);
    expect(a1).not.toBe(diffMime);
    expect(a1).not.toBe(diffData);
  });

  it("extractMediaCountLimit 解析中英文图片数量上限并拒绝非法值", () => {
    expect(extractMediaCountLimit("You can provide at most 4 images per request")).toBe(4);
    expect(extractMediaCountLimit("Maximum of 2 images allowed")).toBe(2);
    expect(extractMediaCountLimit("too many images, limit is 3")).toBe(3);
    expect(extractMediaCountLimit("单次请求最多支持 5 张图片")).toBe(5);
    expect(extractMediaCountLimit("图片数量上限为 2")).toBe(2);
    expect(extractMediaCountLimit("at most 0 images")).toBeNull();
    expect(extractMediaCountLimit("too many images: received 5")).toBeNull();
    expect(extractMediaCountLimit("maximum context length is 128000 tokens")).toBeNull();
  });

  it("classifyRejectedMediaError 仅识别 400/413/422 下的媒体拒收与超限错误", () => {
    expect(classifyRejectedMediaError(new Error("HTTP 400: Invalid image format"))).toBe("media-rejected");
    expect(classifyRejectedMediaError(new Error("HTTP 422: Unable to decode image"))).toBe("media-rejected");
    expect(classifyRejectedMediaError(new Error("HTTP 400: Model does not support image input"))).toBe("media-rejected");
    expect(classifyRejectedMediaError(new Error("HTTP 413: image payload too large"))).toBe("media-limit");
    expect(classifyRejectedMediaError(new Error("HTTP 413: Request Entity Too Large"))).toBe("media-limit");
    expect(classifyRejectedMediaError(new Error("HTTP 400: at most 2 images allowed"))).toBe("media-limit");

    expect(classifyRejectedMediaError(new Error("HTTP 500: Invalid image"))).toBe("none");
    expect(classifyRejectedMediaError(new Error("HTTP 400: Model foo does not exist"))).toBe("none");
    expect(classifyRejectedMediaError(new Error("HTTP 400: maximum context length is 4096 tokens"))).toBe("none");
    expect(classifyRejectedMediaError(new Error("HTTP 400: max_tokens too large"))).toBe("none");
    expect(classifyRejectedMediaError(new Error("HTTP 400: invalid_api_key for image model"))).toBe("none");
    expect(classifyRejectedMediaError(new Error("HTTP 400: invalid media_resolution"))).toBe("none");
    expect(classifyRejectedMediaError(new Error("HTTP 400: media_processing AGENTIC is not supported"))).toBe("none");
  });

  it("stripLatestUnacceptedImage 跳过已接受的历史帧并保持原数组不可变", () => {
    const messages: ChatMessage[] = [
      { role: "user", content: "历史问题", images: [IMG_A] },
      { role: "assistant", content: "历史回答" },
      { role: "user", content: "新问题", images: [IMG_B, IMG_C] }
    ];
    noteAcceptedMedia(SCOPE, [computeMediaFingerprint(IMG_A), computeMediaFingerprint(IMG_C)]);

    const result = stripLatestUnacceptedImage(SCOPE, messages);

    expect(result.stripped).toBe(true);
    expect(result.fingerprint).toBe(computeMediaFingerprint(IMG_B));
    expect(messages[2]).toMatchObject({ role: "user", content: "新问题", images: [IMG_B, IMG_C] });
    expect(result.messages[0]).toMatchObject({ role: "user", content: "历史问题", images: [IMG_A] });
    expect(result.messages[2]).toMatchObject({
      role: "user",
      content: `新问题\n${REJECTED_MEDIA_PLACEHOLDER}`,
      images: [IMG_C]
    });
  });

  it("applyRejectedMediaGuards 支持 Gemini inlineData 部件前置过滤并保留原始消息", () => {
    const badFp = computeMediaFingerprint(IMG_B);
    noteRejectedMedia(SCOPE, [badFp]);
    const messages: ChatMessage[] = [
      {
        role: "user",
        content: "检查帧",
        parts: [
          { text: "前文" },
          { inlineData: { mimeType: IMG_B.mime, data: IMG_B.data } }
        ]
      }
    ];

    const guarded = applyRejectedMediaGuards(SCOPE, messages);

    expect(guarded.strippedCount).toBe(1);
    expect(guarded.hasMedia).toBe(false);
    expect(guarded.messages[0]).toMatchObject({
      role: "user",
      content: `检查帧\n${REJECTED_MEDIA_PLACEHOLDER}`,
      parts: [{ text: "前文" }, { text: REJECTED_MEDIA_PLACEHOLDER }]
    });
    expect(messages[0]).toMatchObject({
      role: "user",
      content: "检查帧",
      parts: [{ text: "前文" }, { inlineData: { mimeType: IMG_B.mime, data: IMG_B.data } }]
    });
  });

  it("不同 model 与 baseUrl 作用域之间缓存相互隔离", () => {
    const fp = computeMediaFingerprint(IMG_A);
    noteRejectedMedia(SCOPE, [fp]);
    noteAcceptedMedia(SCOPE, [computeMediaFingerprint(IMG_B)]);

    expect(isMediaRejected(SCOPE, fp)).toBe(true);
    expect(isMediaRejected({ ...SCOPE, model: "other-model" }, fp)).toBe(false);
    expect(isMediaRejected({ ...SCOPE, baseUrl: "https://other.example.com/v1" }, fp)).toBe(false);
    expect(isMediaAccepted({ ...SCOPE, model: "other-model" }, computeMediaFingerprint(IMG_B))).toBe(false);
  });

  it("Retry 1 遇非媒体错误时原样抛出首次错误且不拉黑被剥离图片", async () => {
    const messages: ChatMessage[] = [{ role: "user", content: "看图", images: [IMG_A] }];
    const initialErr = Object.assign(new Error("HTTP 400: Invalid image data"), { status: 400 });
    const secondaryErr = Object.assign(new Error("HTTP 500: Upstream crash"), { status: 500 });
    const run = vi.fn()
      .mockRejectedValueOnce(initialErr)
      .mockRejectedValueOnce(secondaryErr);

    await expect(withRejectedMediaRetry({ scope: SCOPE, messages, run })).rejects.toBe(initialErr);
    expect(run).toHaveBeenCalledTimes(2);
    expect(isMediaRejected(SCOPE, computeMediaFingerprint(IMG_A))).toBe(false);
  });

  it("全部图片均已被模型接受时，media-rejected 不误删历史帧并直通抛出", async () => {
    const messages: ChatMessage[] = [{ role: "user", content: "看图", images: [IMG_A, IMG_B] }];
    noteAcceptedMedia(SCOPE, [computeMediaFingerprint(IMG_A), computeMediaFingerprint(IMG_B)]);
    const err = Object.assign(new Error("HTTP 400: Invalid image data"), { status: 400 });
    const run = vi.fn().mockRejectedValueOnce(err);

    await expect(withRejectedMediaRetry({ scope: SCOPE, messages, run })).rejects.toBe(err);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("无显式上限的 413 在第 2 次重试时裁剪至保留最近 1 张", async () => {
    const messages: ChatMessage[] = [{ role: "user", content: "多图", images: [IMG_A, IMG_B, IMG_C] }];
    const err = Object.assign(new Error("HTTP 413: Payload Too Large"), { status: 413 });
    const run = vi.fn()
      .mockRejectedValueOnce(err)
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce("ok");

    const result = await withRejectedMediaRetry({ scope: SCOPE, messages, run });

    expect(result).toBe("ok");
    expect(run).toHaveBeenCalledTimes(3);
    expect(run.mock.calls[2][0]).toMatchObject([
      {
        role: "user",
        content: `多图\n${REJECTED_MEDIA_PLACEHOLDER}`,
        images: [IMG_C]
      }
    ]);
  });

  it("Retry 2 仍失败时原样抛出首次错误", async () => {
    const messages: ChatMessage[] = [{ role: "user", content: "多图", images: [IMG_A, IMG_B, IMG_C] }];
    const initialErr = Object.assign(new Error("HTTP 413: Payload Too Large"), { status: 413 });
    const laterErr = Object.assign(new Error("HTTP 413: Still Too Large"), { status: 413 });
    const run = vi.fn()
      .mockRejectedValueOnce(initialErr)
      .mockRejectedValueOnce(laterErr)
      .mockRejectedValueOnce(laterErr);

    await expect(withRejectedMediaRetry({ scope: SCOPE, messages, run })).rejects.toBe(initialErr);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it("重试期间遇 AbortError 或 HostPermissionGateError 时直通抛出不被吞没", async () => {
    const messages: ChatMessage[] = [{ role: "user", content: "多图", images: [IMG_A, IMG_B] }];
    const mediaErr = Object.assign(new Error("HTTP 400: Invalid image data"), { status: 400 });
    const abortErr = Object.assign(new Error("Aborted"), { name: "AbortError" });
    const retry1AbortRun = vi.fn()
      .mockRejectedValueOnce(mediaErr)
      .mockRejectedValueOnce(abortErr);

    await expect(withRejectedMediaRetry({ scope: SCOPE, messages, run: retry1AbortRun })).rejects.toBe(abortErr);

    const limitErr = Object.assign(new Error("HTTP 400: at most 1 image allowed"), { status: 400 });
    const permErr = makeHostPermissionGateError("denied");
    const retry2PermRun = vi.fn()
      .mockRejectedValueOnce(limitErr)
      .mockRejectedValueOnce(permErr);

    await expect(withRejectedMediaRetry({ scope: SCOPE, messages, run: retry2PermRun })).rejects.toBe(permErr);
  });
});

describe("chatCompletion 多模态毒丸媒体集成", () => {
  it("单张被拒视频帧触发 400 时自动剥离并重发，不改写原始历史且下回合前置过滤", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(errorResponse(400, "Invalid image data"))
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "已降级回答" } }] }))
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "下回合直通" } }] }));
    const notices: string[] = [];
    const messages: ChatMessage[] = [{ role: "user", content: "帮我看这张图", images: [IMG_A] }];
    const http = createBrowserHttpStreamPort({ fetchImpl: fetchMock });

    const first = await chatCompletion({
      provider: PROVIDER,
      messages,
      http,
      onNotice: (notice) => notices.push(notice)
    });

    expect(first).toBe("已降级回答");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(notices).toEqual([REJECTED_MEDIA_RETRY_NOTICE]);
    expect(messages[0]).toMatchObject({ role: "user", content: "帮我看这张图", images: [IMG_A] });
    expect(parseRequestBody(fetchMock.mock.calls[1]).messages[0]).toEqual({
      role: "user",
      content: `帮我看这张图\n${REJECTED_MEDIA_PLACEHOLDER}`
    });
    expect(isMediaRejected(SCOPE, computeMediaFingerprint(IMG_A))).toBe(true);

    const second = await chatCompletion({
      provider: PROVIDER,
      messages,
      http
    });

    expect(second).toBe("下回合直通");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(parseRequestBody(fetchMock.mock.calls[2]).messages[0]).toEqual({
      role: "user",
      content: `帮我看这张图\n${REJECTED_MEDIA_PLACEHOLDER}`
    });
  });

  it("HTTP 413 图片体积过大不会误判为上下文溢出并能自动剥离重试成功", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(errorResponse(413, "image payload too large"))
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "恢复成功" } }] }));
    const http = createBrowserHttpStreamPort({ fetchImpl: fetchMock });
    const messages: ChatMessage[] = [{ role: "user", content: "分析截帧", images: [IMG_A] }];

    const result = await chatCompletion({
      provider: PROVIDER,
      messages,
      http
    });

    expect(result).toBe("恢复成功");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("学习上游图片数量上限后直接从旧到新裁剪并在后续回合前置裁剪", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(errorResponse(400, "You can send at most 2 images per request"))
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "裁剪成功" } }] }))
      .mockResolvedValueOnce(jsonResponse({ choices: [{ message: { content: "前置裁剪成功" } }] }));
    const http = createBrowserHttpStreamPort({ fetchImpl: fetchMock });
    const messages: ChatMessage[] = [
      { role: "user", content: "四帧对比", images: [IMG_A, IMG_B, IMG_C, IMG_D] }
    ];

    const first = await chatCompletion({
      provider: PROVIDER,
      messages,
      http
    });

    expect(first).toBe("裁剪成功");
    expect(getLearnedMediaCountLimit(SCOPE)).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(parseRequestBody(fetchMock.mock.calls[1]).messages[0]).toEqual({
      role: "user",
      content: [
        { type: "text", text: `四帧对比\n${REJECTED_MEDIA_PLACEHOLDER}` },
        { type: "image_url", image_url: { url: `data:${IMG_C.mime};base64,${IMG_C.data}` } },
        { type: "image_url", image_url: { url: `data:${IMG_D.mime};base64,${IMG_D.data}` } }
      ]
    });

    const second = await chatCompletion({
      provider: PROVIDER,
      messages,
      http
    });

    expect(second).toBe("前置裁剪成功");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(parseRequestBody(fetchMock.mock.calls[2]).messages[0]).toEqual({
      role: "user",
      content: [
        { type: "text", text: `四帧对比\n${REJECTED_MEDIA_PLACEHOLDER}` },
        { type: "image_url", image_url: { url: `data:${IMG_C.mime};base64,${IMG_C.data}` } },
        { type: "image_url", image_url: { url: `data:${IMG_D.mime};base64,${IMG_D.data}` } }
      ]
    });
  });

  it("Gemini 协议下 inlineData 被拒时自动替换为占位符文本并重试成功", async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(errorResponse(400, "Invalid image data"))
      .mockResolvedValueOnce(
        jsonResponse({
          candidates: [{ content: { parts: [{ text: "Gemini 恢复成功" }] }, finishReason: "STOP" }]
        })
      );
    const http = createBrowserHttpStreamPort({ fetchImpl: fetchMock });
    const messages: ChatMessage[] = [
      {
        role: "user",
        content: "检查帧",
        parts: [
          { text: "前文" },
          { inlineData: { mimeType: IMG_B.mime, data: IMG_B.data } }
        ]
      }
    ];

    const result = await chatCompletion({
      provider: {
        baseUrl: "https://generativelanguage.googleapis.com",
        model: "gemini-2.5-flash",
        apiKey: "test-key",
        protocol: "gemini"
      },
      messages,
      http
    });

    expect(result).toBe("Gemini 恢复成功");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const retryBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body ?? "{}")) as {
      contents: Array<{ parts: Array<{ text?: string; inlineData?: unknown }> }>;
    };
    expect(retryBody.contents[0].parts).toEqual([
      { text: "前文" },
      { text: REJECTED_MEDIA_PLACEHOLDER }
    ]);
  });

  it("非媒体 400 错误直通抛出且不重试", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(errorResponse(400, "model not found"));
    const http = createBrowserHttpStreamPort({ fetchImpl: fetchMock });

    await expect(
      chatCompletion({
        provider: PROVIDER,
        messages: [{ role: "user", content: "看图", images: [IMG_A] }],
        http
      })
    ).rejects.toThrow("HTTP 400");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("流式响应已产出有效输出后再报媒体错误时直通抛出不重试", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(sseErrorAfterToken("半截输出", "HTTP 400: invalid image"));
    const http = createBrowserHttpStreamPort({ fetchImpl: fetchMock });
    const events: StreamChatEvent[] = [];

    await expect(
      chatCompletion({
        provider: PROVIDER,
        messages: [{ role: "user", content: "看图", images: [IMG_A] }],
        stream: true,
        retries: 0,
        http,
        onEvent: (event) => events.push(event)
      })
    ).rejects.toThrow(/invalid image/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(events).toEqual([{ type: "token", data: "半截输出" }]);
  });
});
