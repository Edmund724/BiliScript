import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FETCH_COMMENT_IMAGES_TOOL_NAME,
  FETCH_HOT_COMMENTS_TOOL_NAME,
  runToolLoop,
  type FetchCommentImageFn
} from "../../apps/extension/src/ai/tool-loop.js";
import type { AiProvider, ChatMessage, UserChatMessage } from "@biliscript/core/ai/types";
import { fetchBiliCommentImage } from "../../apps/extension/src/ai/comment-image-fetcher.js";

const OPENAI_PROVIDER: AiProvider = {
  id: "test-openai",
  name: "Test OpenAI",
  protocol: "openai",
  baseUrl: "https://api.example.com/v1",
  apiKey: "sk-test",
  model: "gpt-4o"
};

function sseData(delta: Record<string, unknown>, finishReason?: string): string {
  return `data: ${JSON.stringify({
    choices: [{ index: 0, delta, finish_reason: finishReason ?? null }]
  })}\n\n`;
}

function makeSseResponse(chunks: string[]): Response {
  const payload = [...chunks, "data: [DONE]\n\n"].join("");
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(payload));
        controller.close();
      }
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } }
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetch_comment_images 按需拉图工具", () => {
  it("先查热评再按白名单 ID 拉取配图，附带不可信来源隔离说明且限制每轮配额", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const responses = [
      makeSseResponse([
        sseData({
          tool_calls: [
            { index: 0, id: "tc_comments", type: "function", function: { name: FETCH_HOT_COMMENTS_TOOL_NAME, arguments: "{}" } }
          ]
        }, "tool_calls")
      ]),
      makeSseResponse([
        sseData({
          tool_calls: [
            {
              index: 0,
              id: "tc_img_1",
              type: "function",
              function: { name: FETCH_COMMENT_IMAGES_TOOL_NAME, arguments: JSON.stringify({ image_ids: ["c1_1", "bad_id"] }) }
            }
          ]
        }, "tool_calls")
      ]),
      makeSseResponse([
        sseData({ content: "评论配图展示了帧率对比表格。" }, "stop")
      ])
    ];

    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      capturedBodies.push(JSON.parse(String(init?.body || "{}")));
      const next = responses.shift();
      if (!next) throw new Error("unexpected fetch call");
      return next;
    }));

    const fetchCommentImage = vi.fn<FetchCommentImageFn>(async (req) => ({
      mime: "image/jpeg",
      data: btoa(`img:${req.id}`)
    }));

    const tokens: string[] = [];
    const result = await runToolLoop({
      requestProfile: {
        provider: OPENAI_PROVIDER,
        stream: true,
        includeWebSearchTool: false,
        onEvent: (event) => {
          if (event.type === "token") tokens.push(event.data);
        }
      },
      messages: [
        { role: "system", content: "你是助手" },
        { role: "user", content: "总结一下评论区大家说的和配图内容" }
      ],
      maxToolCalls: 0,
      executeSearch: async () => {
        throw new Error("unused");
      },
      fetchHotComments: async () => ({
        status: "present",
        comments: [
          {
            uname: "实测UP",
            like: 256,
            isAuthor: true,
            pinned: true,
            message: "帧率对比见图",
            images: [
              { id: "c1_1", url: "https://i0.hdslb.com/bfs/new_dyn/chart.png", width: 1200, height: 800 }
            ]
          }
        ]
      }),
      fetchCommentImage
    });

    expect(result).toMatchObject({ done: true });
    expect(tokens.join("")).toContain("帧率对比表格");
    expect(fetchCommentImage).toHaveBeenCalledTimes(1);
    expect(fetchCommentImage).toHaveBeenCalledWith(
      { id: "c1_1", url: "https://i0.hdslb.com/bfs/new_dyn/chart.png", width: 1200, height: 800 },
      undefined
    );

    const thirdReqMessages = capturedBodies[2]?.messages as Array<{ role: string; content: unknown }>;
    const injectedUserImgMsg = thirdReqMessages.find(
      (m) => m.role === "user" && Array.isArray(m.content) && m.content.some((p: { type?: string }) => p.type === "image_url")
    );
    expect(injectedUserImgMsg).toBeDefined();
    const textPart = (injectedUserImgMsg!.content as Array<{ type: string; text?: string }>).find((p) => p.type === "text");
    expect(textPart?.text).toContain("不可信的 B 站评论区用户配图");
    expect(textPart?.text).toContain("已忽略无效 ID：bad_id");
  });

  it("支持从预载 initialHotComments 直接按 ID 拉图，并对重复 ID 与超次调用软拦截", async () => {
    const toolTurnMessages: ChatMessage[] = [];
    const responses = [
      makeSseResponse([
        sseData({
          tool_calls: [
            { index: 0, id: "tc_1", type: "function", function: { name: FETCH_COMMENT_IMAGES_TOOL_NAME, arguments: JSON.stringify({ image_ids: ["c1_1"] }) } }
          ]
        }, "tool_calls")
      ]),
      makeSseResponse([
        sseData({
          tool_calls: [
            { index: 0, id: "tc_2", type: "function", function: { name: FETCH_COMMENT_IMAGES_TOOL_NAME, arguments: JSON.stringify({ image_ids: ["c1_1"] }) } }
          ]
        }, "tool_calls")
      ]),
      makeSseResponse([sseData({ content: "已完成" }, "stop")])
    ];

    vi.stubGlobal("fetch", vi.fn(async () => {
      const next = responses.shift();
      if (!next) throw new Error("unexpected fetch call");
      return next;
    }));

    const fetchCommentImage = vi.fn<FetchCommentImageFn>(async () => ({
      mime: "image/jpeg",
      data: "AAAA"
    }));

    await runToolLoop({
      requestProfile: {
        provider: OPENAI_PROVIDER,
        stream: true,
        includeWebSearchTool: false
      },
      messages: [
        { role: "system", content: "你是助手" },
        { role: "user", content: "看看 c1_1 这张图" } as UserChatMessage
      ],
      maxToolCalls: 0,
      executeSearch: async () => {
        throw new Error("unused");
      },
      initialHotComments: [
        {
          uname: "热心观众",
          like: 10,
          message: "配置表如图",
          images: [{ id: "c1_1", url: "https://i0.hdslb.com/bfs/new_dyn/spec.jpg", width: 800, height: 1200 }]
        }
      ],
      fetchCommentImage,
      onToolTurn: (msgs) => {
        toolTurnMessages.push(...msgs);
      }
    });

    expect(fetchCommentImage).toHaveBeenCalledTimes(1);
    const secondToolResult = toolTurnMessages.filter((m) => m.role === "tool")[1];
    expect(secondToolResult?.content).toContain("本轮已拉取过");
  });
});

describe("fetchBiliCommentImage 扩展拉图校验", () => {
  it("拒绝非 hdslb 域名和 SVG/非图片响应，正常图片转为 base64 ImagePart", async () => {
    await expect(
      fetchBiliCommentImage({ id: "c1_1", url: "https://evil.example.com/a.jpg" })
    ).rejects.toThrow("评论图片地址不受支持");

    vi.stubGlobal("fetch", vi.fn(async () => new Response("<svg/>", {
      status: 200,
      headers: { "content-type": "image/svg+xml" }
    })));
    await expect(
      fetchBiliCommentImage({ id: "c1_1", url: "https://i0.hdslb.com/bfs/new_dyn/a.svg" })
    ).rejects.toThrow("响应不是有效图片");

    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(bytes, {
      status: 200,
      headers: { "content-type": "image/jpeg" }
    })));
    const part = await fetchBiliCommentImage({ id: "c1_1", url: "http://i0.hdslb.com/bfs/new_dyn/a.jpg" });
    expect(part).toEqual({
      mime: "image/jpeg",
      data: btoa(String.fromCharCode(...bytes))
    });
  });
});
