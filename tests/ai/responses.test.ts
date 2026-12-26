import { describe, expect, it, vi } from "vitest";
import { chatCompletion } from "@biliscript/core/ai/completion";
import { resolveAdapter } from "@biliscript/core/ai/protocol-adapter";
import { listProviderModels } from "@biliscript/core/ai/provider-models";
import { runToolLoop } from "@biliscript/core/ai/tool-loop";
import { PRESETS, presetBaseUrlForProtocol } from "@biliscript/core/settings/presets";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { streamResponse } from "../helpers/http-stream.js";

const protocol = "openai-responses";
const go = PRESETS.find(item => item.id === "opencodego")!;
const provider = {
  protocol, presetId: go.id, baseUrl: presetBaseUrlForProtocol(go, protocol), model: "muse-ember-1.1", apiKey: "test"
} as const;
const user = { role: "user", content: "查询" } as const;
const message = { type: "message", role: "assistant", content: [{ type: "output_text", text: "答案" }] };
const call = { type: "function_call", id: "fc_1", call_id: "call_1", name: "web_search", arguments: '{"query":"视频"}' };
const reasoning = { type: "reasoning", summary: [], encrypted_content: "opaque" };

function stream(...events: unknown[]) {
  return new Response(events.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""));
}

function transport(...responses: Response[]) {
  const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => responses.shift()!);
  const http = createBrowserHttpStreamPort({ fetchImpl });
  const body = (index: number) => JSON.parse(String(fetchImpl.mock.calls[index]?.[1]?.body));
  return { fetchImpl, http, body };
}

describe("Responses 平台请求", () => {
  it("Go 按预设地址获取完整列表，按所选协议测试连接", async () => {
    const { http, fetchImpl, body } = transport(
      Response.json({ data: [{ id: provider.model }, { id: "other", recommended_api: "chat-completions" }] }),
      Response.json({ status: "incomplete" })
    );
    await expect(listProviderModels({ ...provider, preset: go, http })).resolves.toEqual({
      ok: true, models: [provider.model, "other"]
    });
    await chatCompletion({ provider, messages: [user], probe: true, http });
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://opencode.ai/inference/go/openai/v1/models");
    expect(fetchImpl.mock.calls[1]?.[0]).toBe("https://opencode.ai/inference/go/openai/v1/responses");
    expect(fetchImpl.mock.calls[1]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer test", "x-opencode-session": expect.any(String)
    });
    expect(body(1)).toEqual({ model: provider.model, input: [user], stream: false, store: false, max_output_tokens: 16 });
  });

  it("Go 保留第三方搜索，按 call_id 回填工具结果，仅在本轮回放加密推理项", async () => {
    const { http, body } = transport(
      stream(
        { type: "response.output_item.done", output_index: 0, item: reasoning },
        { type: "response.output_item.done", output_index: 1, item: call },
        { type: "response.completed", response: {} }
      ),
      stream(
        { type: "response.output_text.delta", delta: "答" },
        { type: "response.output_text.delta", delta: "案" },
        { type: "response.completed", response: { output: [message] } }
      )
    );
    const events = vi.fn();
    const save = vi.fn();
    const messages = [user];
    await runToolLoop({
      requestProfile: { provider, http, onEvent: events, retries: 0, thinkingLevel: "high", maxTokens: 512 },
      messages, maxToolCalls: 2, onToolTurn: save,
      executeSearch: async () => ({ results: [], platform: "Tavily" })
    });
    expect(body(0)).toMatchObject({
      reasoning: { effort: "high" }, max_output_tokens: 512,
      tools: [{ type: "function", name: "web_search", strict: false }]
    });
    expect(body(1).input).toEqual([user, reasoning, call, { type: "function_call_output", call_id: "call_1", output: "[]" }]);
    expect(save.mock.calls[0]?.[0][0]).not.toHaveProperty("responseItems");
    expect(messages).toEqual([user]);
    expect(events.mock.calls).toEqual([
      [{ type: "tool-call", name: "web_search", args: { query: "视频" } }],
      [{ type: "token", data: "答" }], [{ type: "token", data: "案" }]
    ]);
  });

  it("官方预设默认 Responses，原生搜索与截图工具共存，解析非流式引文", async () => {
    const preset = PRESETS.find(item => item.id === "openai")!;
    const { http, body, fetchImpl } = transport(Response.json({
      output: [
        { type: "web_search_call", action: { query: "视频" } },
        { type: "message", content: [{ type: "output_text", text: "回答", annotations: [
          { type: "url_citation", url: "https://example.org/", title: "参考" }
        ] }] }
      ]
    }));
    const status = vi.fn();
    const result = await runToolLoop({
      requestProfile: { provider: { ...preset, model: "gpt-5.4" }, http, stream: false },
      messages: [{ ...user, images: [{ mime: "image/png", data: "AA==" }] }],
      maxToolCalls: 3, onToolStatus: status,
      captureCurrentVideoFrame: async () => [], executeSearch: async () => ({ results: [], platform: "" })
    });
    expect(result).toBe("回答");
    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://api.openai.com/v1/responses");
    expect(body(0)).toMatchObject({
      max_tool_calls: 3, store: false, input: [{ role: "user", content: [
        { type: "input_text", text: "查询" }, { type: "input_image", image_url: "data:image/png;base64,AA==" }
      ] }]
    });
    expect(body(0).tools).toEqual(expect.arrayContaining([
      { type: "web_search" }, expect.objectContaining({ type: "function", name: "capture_current_video_frame" })
    ]));
    expect(status).toHaveBeenCalledWith(expect.objectContaining({
      status: "done", query: "视频", sources: [{ title: "参考", url: "https://example.org/", snippet: "" }]
    }));
  });

  it("输出达到上限时保留用量并禁止执行不完整的工具调用", async () => {
    const response = await streamResponse(stream({ type: "response.incomplete", response: {
      incomplete_details: { reason: "max_output_tokens" }, output: [call],
      usage: { input_tokens: 20, input_tokens_details: { cached_tokens: 10 }, output_tokens: 16, output_tokens_details: { reasoning_tokens: 12 } }
    } }));
    await expect(resolveAdapter(protocol).drainStream(response, {})).resolves.toEqual({
      content: "", finishReason: "length", toolCalls: [], usage: { contextInputTokens: 20, inputTokens: 20, outputTokens: 16, reasoningTokens: 12 }
    });
  });

  it("中途断流不能把已收到的部分文本认作完成", async () => {
    const response = await streamResponse(stream({ type: "response.output_text.delta", delta: "未完" }));
    await expect(resolveAdapter(protocol).drainStream(response, {})).rejects.toThrow("中断");
  });

  it("报告流内失败原因", async () => {
    const response = await streamResponse(stream({ type: "response.failed", response: { error: { message: "模型不可用" } } }));
    await expect(resolveAdapter(protocol).drainStream(response, {})).rejects.toThrow("模型不可用");
  });
});
