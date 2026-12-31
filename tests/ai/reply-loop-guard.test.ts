import { describe, expect, it, vi } from "vitest";
import {
  chatCompletion,
  REPLY_LOOP_RETRY_INSTRUCTION,
  REPLY_LOOP_TRUNCATED_NOTICE
} from "@biliscript/core/ai/completion";
import { createReplyLoopGuard } from "@biliscript/core/ai/reply-loop-guard";
import { translateSubtitleTrack } from "@biliscript/core/ai/subtitle-translate";
import { orchestrateMapReduce } from "@biliscript/core/ai/map-reduce";
import type { HttpStreamPort, HttpStreamRequest, HttpStreamResponse } from "@biliscript/core/ports/http-stream";
import type { ChatMessage, StreamChatEvent } from "@biliscript/core/ai/types";
import type { ChatPortMessage } from "@biliscript/core/ai/chat-protocol";

const PROVIDER = {
  baseUrl: "https://api.example.com/v1",
  model: "test-model",
  apiKey: "sk-test"
};

function sseDelta(delta: { content?: string; reasoning_content?: string }): string {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
}

function makeControlledSseResponse(
  chunks: string[],
  onCancel?: () => void
): HttpStreamResponse {
  const encoder = new TextEncoder();
  let index = 0;
  let cancelled = false;
  return {
    ok: true,
    status: 200,
    url: PROVIDER.baseUrl,
    headers: {},
    stream: (async function* () {
      while (!cancelled && index < chunks.length) {
        const chunk = chunks[index];
        index += 1;
        if (chunk !== undefined) {
          yield encoder.encode(chunk);
        }
      }
    })(),
    text: async () => chunks.join(""),
    json: async () => ({}),
    bytes: async () => new TextEncoder().encode(chunks.join("")),
    cancel: async () => {
      cancelled = true;
      onCancel?.();
    }
  };
}

function makeJsonResponse(content: string): HttpStreamResponse {
  const payload = { choices: [{ message: { content }, finish_reason: "stop" }] };
  const text = JSON.stringify(payload);
  return {
    ok: true,
    status: 200,
    url: PROVIDER.baseUrl,
    headers: {},
    stream: (async function* () {})(),
    text: async () => text,
    json: async () => payload,
    bytes: async () => new TextEncoder().encode(text),
    cancel: async () => {}
  };
}

function makePort(
  handler: (req: HttpStreamRequest, callIndex: number) => HttpStreamResponse
): { http: HttpStreamPort; requests: HttpStreamRequest[] } {
  const requests: HttpStreamRequest[] = [];
  const http: HttpStreamPort = {
    supportsStreaming: true,
    async request(req) {
      requests.push(req);
      return handler(req, requests.length - 1);
    }
  };
  return { http, requests };
}

describe("createReplyLoopGuard", () => {
  it("中文短语连续重复 4 次触发熔断并精确计算尾部裁剪长度", () => {
    const guard = createReplyLoopGuard();
    const prefix = "前文说明。";
    const phrase = "这是一个重复的测试短语，用于验证熔断器。";
    const text = prefix + phrase.repeat(4);

    const res = guard.push("content", text);
    expect(res).toMatchObject({
      tripped: true,
      trip: { channel: "content", kind: "phrase", repeatCount: 4 }
    });
    const trimFromEnd = res.tripped ? res.trip.trimFromEnd : 0;
    expect(text.slice(0, text.length - trimFromEnd)).toBe(prefix + phrase);
  });

  it("英文短语跨小块增量重复 4 次触发熔断，3 次不触发", () => {
    const guard = createReplyLoopGuard();
    const phrase = "This is a repeated English sentence. ";
    const threeRepeats = phrase.repeat(3);
    const chunks = Array.from(
      { length: Math.ceil(threeRepeats.length / 5) },
      (_, idx) => threeRepeats.slice(idx * 5, idx * 5 + 5)
    );
    expect(chunks.some((chunk) => guard.push("content", chunk).tripped)).toBe(false);
    const res = guard.push("content", phrase);
    expect(res).toMatchObject({
      tripped: true,
      trip: { kind: "phrase", repeatCount: 4 }
    });
  });

  it("120 字符短语重复 4 次触发；短于 20 字符的 4 次重复不触发短语熔断", () => {
    const guardLong = createReplyLoopGuard();
    const longPhrase = "A".repeat(40) + "B".repeat(40) + "C".repeat(40);
    expect(longPhrase.length).toBe(120);
    expect(guardLong.push("content", longPhrase.repeat(4)).tripped).toBe(true);

    const guardShort = createReplyLoopGuard();
    expect(guardShort.push("content", "短句重复测试。".repeat(4)).tripped).toBe(false);
  });

  it("行级连续相同非空行 >= 5 行触发熔断并保留首行，4 行不触发", () => {
    const guard = createReplyLoopGuard();
    const line = "这是一行完全相同的输出内容";
    expect(guard.push("content", `${line}\n`.repeat(4)).tripped).toBe(false);

    const res = guard.push("content", `${line}\n`);
    expect(res).toMatchObject({
      tripped: true,
      trip: { kind: "line", repeatCount: 5 }
    });
    const trimFromEnd = res.tripped ? res.trip.trimFromEnd : 0;
    const full = `开头说明\n${`${line}\n`.repeat(5)}`;
    expect(full.slice(0, full.length - trimFromEnd)).toBe(`开头说明\n${line}`);
  });

  it("间隔空行时仍识别连续相同非空行重复", () => {
    const guard = createReplyLoopGuard();
    const line = "重复的一行输出内容";
    const text = `${`${line}\n\n`.repeat(5)}`;
    const res = guard.push("content", text);
    expect(res).toMatchObject({
      tripped: true,
      trip: { kind: "line", repeatCount: 5 }
    });
  });

  it("reasoning 通道独立检测并在熔断后可 reset 复用", () => {
    const guard = createReplyLoopGuard();
    const phrase = "思考过程陷入重复循环的测试句子，长度超过二十字符。";
    expect(guard.push("content", "正常正文。").tripped).toBe(false);
    const res = guard.push("reasoning", phrase.repeat(4));
    expect(res).toMatchObject({
      tripped: true,
      trip: { channel: "reasoning" }
    });

    guard.reset();
    expect(guard.isTripped()).toBe(false);
    expect(guard.getTrip()).toBeNull();
    expect(guard.push("content", "重置后正常内容。").tripped).toBe(false);
  });

  it.each([
    ["Markdown 表格分隔行", `${"| --- | --- | --- | --- |\n".repeat(10)}`],
    ["Markdown 单横线分隔行", `${"| - | - | - | - |\n".repeat(10)}`],
    ["Markdown 表格空单元格", `${"|   |   |   |   |\n".repeat(10)}`],
    ["代码栅栏", `${"```\n".repeat(6)}`],
    ["代码块右括号缩进", `${"    }\n".repeat(10)}`],
    ["不同缩进的同类代码行", ["  return x;", "    return x;", "      return x;", "        return x;", "          return x;"].join("\n")],
    ["纯空格缩进", `${"                ".repeat(8)}`],
    ["水平分隔线", `${"---\n".repeat(10)}`],
    ["空列表项", `${"- \n".repeat(10)}`],
    ["SRT 时间轴范围", `${"00:01:02,000 --> 00:01:05,000\n".repeat(6)}`],
    ["裸时间戳行", `${"[00:01:02]\n".repeat(6)}`],
    [
      "多行差异化 Markdown 表格",
      "| 模块 | 状态 | 备注 |\n| --- | --- | --- |\n" +
        [1, 2, 3, 4, 5, 6].map((i) => `| module-${i} | 完成 | 无 |`).join("\n")
    ],
    [
      "差异化时间戳字幕",
      [1, 2, 3, 4, 5, 6].map((i) => `[00:0${i}] 讲解第 ${i} 个知识点`).join("\n")
    ]
  ])("%s 不误触发熔断", (_name, sample) => {
    const guard = createReplyLoopGuard();
    expect(guard.push("content", sample).tripped).toBe(false);
  });
});

describe("chatCompletion 流式与非流式复读机熔断", () => {
  it("流式复读触发立即 abort 上游流、发出 stream-reset 并仅重试 1 次", async () => {
    const phrase = "这是一段卡死复读的测试句子，专门用于触发流式熔断检测。";
    const cancelSpy = vi.fn();
    let firstSignal: AbortSignal | undefined;
    const events: StreamChatEvent[] = [];
    const onStreamReset = vi.fn();
    const onNotice = vi.fn();
    const messages: ChatMessage[] = [{ role: "user", content: "请总结这个视频" }];

    const { http, requests } = makePort((req, idx) => {
      if (idx === 0) {
        firstSignal = req.signal;
        return makeControlledSseResponse(
          [
            sseDelta({ content: "前缀。" }),
            sseDelta({ content: phrase }),
            sseDelta({ content: phrase }),
            sseDelta({ content: phrase }),
            sseDelta({ content: phrase }),
            sseDelta({ content: "不应继续发送的尾巴" }),
            "data: [DONE]\n\n"
          ],
          cancelSpy
        );
      }
      return makeControlledSseResponse([
        sseDelta({ content: "正常重试回答。" }),
        "data: [DONE]\n\n"
      ]);
    });

    const result = await chatCompletion({
      provider: PROVIDER,
      messages,
      stream: true,
      retries: 0,
      http,
      onEvent: (event) => events.push(event),
      onStreamReset,
      onNotice
    });

    expect(result).toEqual({ done: true, finishReason: null });
    expect(requests).toHaveLength(2);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(firstSignal?.aborted).toBe(true);
    expect(onStreamReset).toHaveBeenCalledTimes(1);
    expect(onNotice).not.toHaveBeenCalled();

    expect(messages).toHaveLength(1);
    const retryBody = JSON.parse(String(requests[1]!.body)) as { messages: Array<{ role: string; content: string }> };
    expect(retryBody.messages.at(-1)?.role).toBe("user");
    expect(retryBody.messages.at(-1)?.content).toContain("请总结这个视频");
    expect(retryBody.messages.at(-1)?.content).toContain(REPLY_LOOP_RETRY_INSTRUCTION);

    const streamedText = events
      .filter((event) => event.type === "token")
      .map((event) => event.data)
      .join("");
    expect(streamedText).toContain("正常重试回答。");
    expect(streamedText).not.toContain("不应继续发送的尾巴");
  });

  it("流式重试仍复读时安全截断重复尾部、回放非重复前缀并给出 notice", async () => {
    const phrase = "这是一个持续复读的循环短语，专门用于验证二次熔断截断！";
    const prefix = "有用结论：";
    const events: StreamChatEvent[] = [];
    const onStreamReset = vi.fn(() => {
      events.length = 0;
    });
    const onNotice = vi.fn();

    const { http, requests } = makePort(() =>
      makeControlledSseResponse([
        sseDelta({ content: prefix }),
        sseDelta({ content: phrase }),
        sseDelta({ content: phrase }),
        sseDelta({ content: phrase }),
        sseDelta({ content: phrase }),
        sseDelta({ content: phrase }),
        "data: [DONE]\n\n"
      ])
    );

    const result = await chatCompletion({
      provider: PROVIDER,
      messages: [{ role: "system", content: "你是助手" }, { role: "user", content: "总结" }],
      stream: true,
      retries: 3,
      http,
      onEvent: (event) => events.push(event),
      onStreamReset,
      onNotice
    });

    expect(result).toEqual({ done: true, finishReason: "stop" });
    expect(requests).toHaveLength(2);
    expect(onNotice).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenCalledWith(REPLY_LOOP_TRUNCATED_NOTICE);

    const retryBody = JSON.parse(String(requests[1]!.body)) as { messages: Array<{ role: string; content: string }> };
    expect(retryBody.messages[0]).toEqual({ role: "system", content: "你是助手" });
    expect(retryBody.messages.at(-1)?.role).toBe("user");
    expect(retryBody.messages.at(-1)?.content).toContain(REPLY_LOOP_RETRY_INSTRUCTION);

    const finalText = events
      .filter((event) => event.type === "token")
      .map((event) => event.data)
      .join("");
    expect(finalText).toBe(prefix + phrase);
  });

  it("reasoning 持续复读时中止重试并返回 stop 且发出 notice", async () => {
    const phrase = "思考链陷入无法跳出的重复循环，专门用于验证推理熔断逻辑。";
    const onStreamReset = vi.fn();
    const onNotice = vi.fn();
    const events: StreamChatEvent[] = [];

    const { http, requests } = makePort(() =>
      makeControlledSseResponse([
        sseDelta({ reasoning_content: "先分析。" }),
        sseDelta({ reasoning_content: phrase.repeat(4) }),
        "data: [DONE]\n\n"
      ])
    );

    const result = await chatCompletion({
      provider: PROVIDER,
      messages: [{ role: "user", content: "分析" }],
      stream: true,
      retries: 0,
      http,
      onEvent: (event) => events.push(event),
      onStreamReset,
      onNotice
    });

    expect(result).toEqual({ done: true, finishReason: "stop" });
    expect(requests).toHaveLength(2);
    expect(onNotice).toHaveBeenCalledWith(REPLY_LOOP_TRUNCATED_NOTICE);
  });

  it("调用方主动 abort 时不触发复读重试", async () => {
    const controller = new AbortController();
    const onStreamReset = vi.fn();
    const onNotice = vi.fn();
    const phrase = "这是复读文本测试用于检查取消行为。";

    const { http, requests } = makePort(() =>
      makeControlledSseResponse([
        sseDelta({ content: phrase }),
        sseDelta({ content: phrase })
      ])
    );

    await expect(
      chatCompletion({
        provider: PROVIDER,
        messages: [{ role: "user", content: "hi" }],
        stream: true,
        signal: controller.signal,
        http,
        onEvent: () => {
          controller.abort();
        },
        onStreamReset,
        onNotice
      })
    ).rejects.toThrow();

    expect(requests).toHaveLength(1);
    expect(onStreamReset).not.toHaveBeenCalled();
    expect(onNotice).not.toHaveBeenCalled();
  });

  it("非流式复读（map-reduce 路径）重试 1 次，再次复读则截断重复尾部并提示", async () => {
    const prefix = "核心观点。";
    const phrase = "这一段总结文字陷入了循环重复，专门用于验证非流式截断。";
    const onNotice = vi.fn();

    const { http, requests } = makePort(() => makeJsonResponse(prefix + phrase.repeat(4)));

    const result = await chatCompletion({
      provider: PROVIDER,
      messages: [{ role: "user", content: "整理摘要" }],
      stream: false,
      retries: 0,
      http,
      onNotice
    });

    expect(requests).toHaveLength(2);
    expect(result).toBe(prefix + phrase);
    expect(onNotice).toHaveBeenCalledTimes(1);
    expect(onNotice).toHaveBeenCalledWith(REPLY_LOOP_TRUNCATED_NOTICE);
  });

  it("流式响应同时包含 toolCalls 与复读尾帧时优先保留 toolCalls", async () => {
    const phrase = "这是一个同时包含工具调用和重复文本的测试短语。";
    const onStreamReset = vi.fn();
    const { http, requests } = makePort(() =>
      makeControlledSseResponse([
        `data: ${JSON.stringify({
          type: "response.completed",
          response: {
            status: "completed",
            output: [
              {
                type: "message",
                role: "assistant",
                content: [{ type: "output_text", text: phrase.repeat(4) }]
              },
              {
                type: "function_call",
                call_id: "tc_1",
                name: "search",
                arguments: "{}"
              }
            ]
          }
        })}\n\n`,
        "data: [DONE]\n\n"
      ])
    );

    const result = await chatCompletion({
      provider: { ...PROVIDER, protocol: "openai-responses" },
      messages: [{ role: "user", content: "搜索一下" }],
      stream: true,
      retries: 0,
      http,
      onStreamReset
    });

    expect(requests).toHaveLength(1);
    expect(onStreamReset).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      done: true,
      toolCalls: [{ id: "tc_1", type: "function", function: { name: "search", arguments: "{}" } }]
    });
  });

  it("末尾 user 消息带非空 parts 时，Gemini 重试请求保留原 parts 并追加纠偏文本", async () => {
    const phrase = "这是一段用于触发复读重试的重复输出内容，长度超过二十字符。";
    const messages: ChatMessage[] = [
      { role: "user", content: "原始问题", parts: [{ text: "原始问题" }] }
    ];
    const { http, requests } = makePort((_, idx) => {
      if (idx === 0) {
        return makeControlledSseResponse([
          `data: ${JSON.stringify({
            candidates: [{ content: { parts: [{ text: phrase.repeat(4) }] } }]
          })}\n\n`
        ]);
      }
      return makeControlledSseResponse([
        `data: ${JSON.stringify({
          candidates: [{ content: { parts: [{ text: "正常回答。" }] }, finishReason: "STOP" }]
        })}\n\n`
      ]);
    });

    await chatCompletion({
      provider: { ...PROVIDER, protocol: "gemini" },
      messages,
      stream: true,
      retries: 0,
      http
    });

    expect(requests).toHaveLength(2);
    expect(messages[0]?.role === "user" ? messages[0].parts : undefined).toEqual([{ text: "原始问题" }]);
    const retryBody = JSON.parse(String(requests[1]!.body)) as {
      contents: Array<{ role: string; parts: Array<{ text?: string }> }>;
    };
    expect(retryBody.contents.at(-1)?.parts).toEqual([
      { text: "原始问题" },
      { text: REPLY_LOOP_RETRY_INSTRUCTION }
    ]);
  });

  it("subtitle-translate 流式翻译复用熔断与 stream-reset 重试机制且不残留旧 cue", async () => {
    const loopLine = "这一句字幕翻译陷入了无限复读循环，专门用于验证重置重试。";
    const onStreamReset = vi.fn();
    const readyCues: string[] = [];

    const { http, requests } = makePort((_, idx) => {
      if (idx === 0) {
        return makeControlledSseResponse([
          sseDelta({ content: '[{"id":"0","translation":"半截残片' }),
          sseDelta({ content: loopLine.repeat(4) }),
          "data: [DONE]\n\n"
        ]);
      }
      return makeControlledSseResponse([
        sseDelta({ content: JSON.stringify([{ id: "0", translation: "你好世界" }]) }),
        "data: [DONE]\n\n"
      ]);
    });

    const result = await translateSubtitleTrack({
      items: [{ from: 0, to: 2, content: "Hello world" }],
      sourceLang: "en",
      targetLang: "zh-CN",
      mode: "cc-json",
      stream: true,
      onCueReady: (cue) => {
        readyCues.push(cue.translation);
      },
      providerResolution: {
        isFallback: false,
        baseUrl: PROVIDER.baseUrl,
        apiKey: PROVIDER.apiKey,
        model: PROVIDER.model,
        presetId: "custom",
        protocol: "openai",
        provider: {
          id: "p1",
          name: "Test",
          baseUrl: PROVIDER.baseUrl,
          apiKey: PROVIDER.apiKey,
          model: PROVIDER.model,
          presetId: "custom",
          hasSavedKey: true
        }
      },
      http,
      chatCompletionFn: (req) =>
        chatCompletion({
          ...req,
          onStreamReset: () => {
            onStreamReset();
            req.onStreamReset?.();
          }
        })
    });

    expect(requests).toHaveLength(2);
    expect(onStreamReset).toHaveBeenCalledTimes(1);
    expect(readyCues).toEqual(["你好世界"]);
    expect(result.translations.map((item) => item.content)).toEqual(["你好世界"]);
  });

  it("orchestrateMapReduce 透传 onNotice 并复用 completion 复读截断", async () => {
    const prefix = "视频核心总结。";
    const phrase = "这一段长视频总结不断重复输出，专门用于验证编排层截断提示。";
    const messages: ChatPortMessage[] = [];
    const { http, requests } = makePort(() => makeJsonResponse(prefix + phrase.repeat(4)));

    const result = await orchestrateMapReduce({
      provider: PROVIDER,
      context: {
        title: "测试视频",
        subtitleBody: [{ from: 0, to: 10, content: "测试字幕内容" }]
      },
      plan: {
        mode: "map-reduce",
        segments: [
          { index: 1, from: 0, to: 10, items: [{ from: 0, to: 10, content: "测试字幕内容" }], chars: 6 }
        ],
        totalChars: 6,
        estimatedTokens: 6,
        estimatedCalls: 2,
        needsReduce: false,
        reduceGroupInputChars: 1000
      },
      segmentCache: {
        async loadSummary() {
          return "已缓存分段小结";
        },
        async loadSummaries() {
          return ["已缓存分段小结"];
        },
        async loadStoredSummaries() {
          return [];
        },
        async saveSummary() {
          return { ok: true };
        }
      },
      port: {
        postMessage(msg) {
          messages.push(msg);
        }
      },
      http
    });

    expect(requests).toHaveLength(2);
    expect(result.draft).toBe(prefix + phrase);
    expect(
      messages.some((m) => m.type === "notice" && m.data === REPLY_LOOP_TRUNCATED_NOTICE)
    ).toBe(true);
  });
});
