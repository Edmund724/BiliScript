import { describe, expect, it } from "vitest";
import { buildMessages } from "../../apps/extension/src/ai/context.js";

const IMAGE = { mime: "image/webp", data: "QUJD" };

describe("buildMessages images", () => {
  it("有图：图片挂在末条 user 消息上（system 与历史不受影响）", () => {
    const messages = buildMessages({
      userPrompt: "这张图里是什么",
      images: [IMAGE],
      history: [{ role: "user", content: "前面的话" }, { role: "assistant", content: "前面的回答" }]
    });

    expect(messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(messages[messages.length - 1]).toEqual({
      role: "user",
      content: "这张图里是什么",
      images: [IMAGE]
    });
    expect("images" in messages[0]).toBe(false);
  });

  it("无图 / 空数组：不带 images 字段（线格式与改动前一致）", () => {
    const withoutImages = buildMessages({ userPrompt: "总结一下" });
    expect("images" in withoutImages[withoutImages.length - 1]).toBe(false);

    const emptyImages = buildMessages({ userPrompt: "总结一下", images: [] });
    expect("images" in emptyImages[emptyImages.length - 1]).toBe(false);
  });

  it("历史里最近一条用户消息的图片原样重发（本轮无图）", () => {
    const messages = buildMessages({
      userPrompt: "追问",
      history: [{ role: "user", content: "上一轮的图", images: [IMAGE] }]
    });

    expect(messages[1]).toMatchObject({ role: "user", content: "上一轮的图", images: [IMAGE] });
  });

  it("更早用户消息的图片换成文本占位（content 仍是 string，图片字段摘掉）", () => {
    const other = { mime: "image/webp", data: "WFla" };
    const messages = buildMessages({
      userPrompt: "那这张呢",
      history: [
        { role: "user", content: "第一张图", images: [IMAGE] },
        { role: "assistant", content: "第一张是截图" },
        { role: "user", content: "第二张图", images: [other] },
        { role: "assistant", content: "第二张也是截图" }
      ]
    });

    expect(messages[1]).toEqual({ role: "user", content: "第一张图\n\n[用户曾发送一张图片]" });
    expect("images" in messages[1]).toBe(false);
    expect(messages[3]).toEqual({ role: "user", content: "第二张图", images: [other] });
  });

  it("本轮自带图片：历史里的图片全部让位为占位（最近一条用户消息是本轮这条）", () => {
    const messages = buildMessages({
      userPrompt: "看这张",
      images: [IMAGE],
      history: [
        { role: "user", content: "上一轮的图", images: [{ mime: "image/webp", data: "WFla" }] },
        { role: "assistant", content: "上一轮的回答" }
      ]
    });

    expect(messages[1]).toEqual({ role: "user", content: "上一轮的图\n\n[用户曾发送一张图片]" });
    expect(messages[3]).toEqual({ role: "user", content: "看这张", images: [IMAGE] });
  });

  it("一条消息多张图：占位按张数措辞", () => {
    const other = { mime: "image/webp", data: "WFla" };
    const messages = buildMessages({
      userPrompt: "追问",
      history: [
        { role: "user", content: "两张图", images: [IMAGE, other] },
        { role: "assistant", content: "好" },
        { role: "user", content: "最近一轮", images: [other] }
      ]
    });

    expect(messages[1]).toEqual({ role: "user", content: "两张图\n\n[用户曾发送 2 张图片]" });
    expect(messages[3]).toEqual({ role: "user", content: "最近一轮", images: [other] });
  });

  it("带 tool_calls / tool_call_id 的历史消息换占位时其余字段保留", () => {
    const messages = buildMessages({
      userPrompt: "追问",
      includeToolHistory: true,
      history: [
        { role: "user", content: "联网问过", images: [IMAGE] },
        { role: "assistant", content: "", tool_calls: [{ id: "call_1", type: "function", function: { name: "web_search", arguments: "{}" } }] },
        { role: "tool", tool_call_id: "call_1", content: "[]" },
        { role: "user", content: "最近一轮", images: [{ mime: "image/webp", data: "WFla" }] }
      ]
    });

    expect(messages[1]).toEqual({ role: "user", content: "联网问过\n\n[用户曾发送一张图片]" });
    expect(messages[2]).toMatchObject({ role: "assistant", tool_calls: [{ id: "call_1" }] });
    expect(messages[4]).toEqual({ role: "user", content: "最近一轮", images: [{ mime: "image/webp", data: "WFla" }] });
  });
  it("即便 context 中有 hotComments，也不向提示词注入评论内容", () => {
    const messages = buildMessages({
      context: {
        hotComments: [
          { uname: "热评用户", like: 999, message: "这是很火的评论正文", subMessages: ["这是楼中楼"] }
        ]
      },
      userPrompt: "总结一下"
    });

    const system = String(messages[0].content);
    expect(system).not.toContain("这是很火的评论正文");
    expect(system).not.toContain("这是楼中楼");
    expect(system).not.toContain("热门评论");
  });

  it("includeToolHistory=false 时丢弃 tool 与空正文 tool_calls，并从带正文 assistant 剥除 tool_calls 属性", () => {
    const toolCalls = [
      { id: "call_1", type: "function" as const, function: { name: "web_search", arguments: '{"query":"q"}' } }
    ];
    const assistantWithContentAndTools = {
      role: "assistant" as const,
      content: "我先帮你查一下。",
      tool_calls: toolCalls
    };
    const messages = buildMessages({
      userPrompt: "继续",
      includeToolHistory: false,
      history: [
        { role: "user", content: "先问一句" },
        { role: "assistant", content: "", tool_calls: toolCalls },
        { role: "tool", tool_call_id: "call_1", content: "[]" },
        assistantWithContentAndTools,
        { role: "tool", tool_call_id: "call_1", content: '[{"title":"t"}]' },
        { role: "assistant", content: "这是最终回答" }
      ]
    });

    expect(messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "assistant", "user"]);
    expect(messages[2]).toEqual({ role: "assistant", content: "我先帮你查一下。" });
    expect("tool_calls" in messages[2]).toBe(false);
    expect(messages[2]).not.toHaveProperty("tool_calls");
    expect(assistantWithContentAndTools.tool_calls).toEqual(toolCalls);
    expect(messages[3]).toEqual({ role: "assistant", content: "这是最终回答" });
  });

  it("includeToolHistory=true 时保留带正文与空正文的 assistant(tool_calls) 及 tool 消息", () => {
    const toolCalls = [
      { id: "call_2", type: "function" as const, function: { name: "web_search", arguments: '{"query":"q2"}' } }
    ];
    const messages = buildMessages({
      userPrompt: "追问",
      includeToolHistory: true,
      history: [
        { role: "assistant", content: "先搜一下", tool_calls: toolCalls },
        { role: "tool", tool_call_id: "call_2", content: "[]" }
      ]
    });

    expect(messages[1]).toEqual({ role: "assistant", content: "先搜一下", tool_calls: toolCalls });
    expect(messages[2]).toEqual({ role: "tool", tool_call_id: "call_2", content: "[]" });
  });
});
