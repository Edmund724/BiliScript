import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chatCompletion } from "../../apps/extension/src/ai/completion.js";
import { learnedCharsPerToken, resetUsageStatsForTests } from "@biliscript/core/ai/usage-stats";
import { resetLearnedBudgetsForTests } from "@biliscript/core/ai/output-budget";
import type { ChatToolDefinition } from "@biliscript/core/ai/protocol-adapter";
import type { ChatMessage } from "@biliscript/core/ai/types";

const PROVIDER = { baseUrl: "https://api.example.com/v1", model: "test-model", apiKey: "sk-test" };
const OTHER = { baseUrl: "https://api.other.com/v1", model: "test-model", apiKey: "sk-test" };

const MESSAGES: ChatMessage[] = [
  { role: "system", content: "12345" },
  { role: "user", content: "1234567890" }
];

const TOOLS: ChatToolDefinition[] = [
  {
    type: "function",
    function: {
      name: "web_search",
      description: "搜索".repeat(200),
      parameters: { type: "object", properties: { query: { type: "string" } } }
    }
  }
];

function jsonResponse(payload: unknown): Response {
  return { ok: true, status: 200, json: async () => payload } as unknown as Response;
}

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  let i = 0;
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          async read() {
            if (i < chunks.length) {
              return { value: encoder.encode(chunks[i++]), done: false };
            }
            return { done: true };
          }
        };
      }
    }
  } as unknown as Response;
}

function openaiData(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

beforeEach(() => {
  resetUsageStatsForTests();
  resetLearnedBudgetsForTests();
});

describe("completion 采样接线", () => {
  it("非流式：带 usage 的成功响应记样本，比值 = payloadChars / inputTokens，落在本 scope", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 3 }
      })
    );
    const result = await chatCompletion({
      provider: PROVIDER,
      messages: MESSAGES,
      http: createBrowserHttpStreamPort({ fetchImpl: fetchMock as unknown as typeof fetch })
    });

    expect(result).toBe("ok");
    expect(learnedCharsPerToken(PROVIDER)).toBeCloseTo(1.5);
    expect(learnedCharsPerToken(OTHER)).toBeUndefined();
  });

  it("流式：末块 usage 同样记样本（两路径共用同一采样点，口径一致）", async () => {
    const fetchMock = vi.fn(async () =>
      sseResponse([
        openaiData({ choices: [{ delta: { content: "甲" } }] }),
        openaiData({ choices: [{ delta: {}, finish_reason: "stop" }] }),
        openaiData({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 3 } }),
        "data: [DONE]\n\n"
      ])
    );
    await chatCompletion({
      provider: PROVIDER,
      messages: MESSAGES,
      stream: true,
      http: createBrowserHttpStreamPort({ fetchImpl: fetchMock as unknown as typeof fetch })
    });

    expect(learnedCharsPerToken(PROVIDER)).toBeCloseTo(1.5);
    expect(learnedCharsPerToken(OTHER)).toBeUndefined();
  });

  it("响应无 usage → 不产生样本（流式与非流式都一样）", async () => {
    const nonStream = vi.fn(async () => jsonResponse({ choices: [{ message: { content: "ok" } }] }));
    await chatCompletion({ provider: PROVIDER, messages: MESSAGES, http: createBrowserHttpStreamPort({ fetchImpl: nonStream as unknown as typeof fetch }) });
    expect(learnedCharsPerToken(PROVIDER)).toBeUndefined();

    const stream = vi.fn(async () =>
      sseResponse([openaiData({ choices: [{ delta: { content: "甲" } }] }), "data: [DONE]\n\n"])
    );
    await chatCompletion({
      provider: PROVIDER,
      messages: MESSAGES,
      stream: true,
      http: createBrowserHttpStreamPort({ fetchImpl: stream as unknown as typeof fetch })
    });
    expect(learnedCharsPerToken(PROVIDER)).toBeUndefined();
  });

  it("payloadChars 口径 = messages[].content 合计：超长 tools 定义不参与分子", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 10, completion_tokens: 3 } })
    );
    await chatCompletion({
      provider: PROVIDER,
      messages: MESSAGES,
      tools: TOOLS,
      http: createBrowserHttpStreamPort({ fetchImpl: fetchMock as unknown as typeof fetch })
    });

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, { body: string }];
    const bodyChars = init.body.length;
    expect(bodyChars).toBeGreaterThan(300);
    expect(learnedCharsPerToken(PROVIDER)).toBeCloseTo(1.5);
    expect(learnedCharsPerToken(PROVIDER)).not.toBeCloseTo(bodyChars / 10, 1);
  });

  it("越界比值被丢弃：不记样本也不抛错（成功响应照常返回）", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 1000, completion_tokens: 3 } })
    );
    const result = await chatCompletion({
      provider: PROVIDER,
      messages: MESSAGES,
      http: createBrowserHttpStreamPort({ fetchImpl: fetchMock as unknown as typeof fetch })
    });

    expect(result).toBe("ok");
    expect(learnedCharsPerToken(PROVIDER)).toBeUndefined();
  });

  it("失败响应（非 2xx）不记样本", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 500,
      text: async () => "boom"
    } as unknown as Response));
    await expect(
      chatCompletion({ provider: PROVIDER, messages: MESSAGES, http: createBrowserHttpStreamPort({ fetchImpl: fetchMock as unknown as typeof fetch }) })
    ).rejects.toThrow();
    expect(learnedCharsPerToken(PROVIDER)).toBeUndefined();
  });

  it("同一 scope 连续两次成功 → 学到的比取最近样本的中位数", async () => {
    const first = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 10, completion_tokens: 1 } })
    );
    await chatCompletion({ provider: PROVIDER, messages: MESSAGES, http: createBrowserHttpStreamPort({ fetchImpl: first as unknown as typeof fetch }) });

    const second = vi.fn(async () =>
      jsonResponse({ choices: [{ message: { content: "ok" } }], usage: { prompt_tokens: 5, completion_tokens: 1 } })
    );
    await chatCompletion({ provider: PROVIDER, messages: MESSAGES, http: createBrowserHttpStreamPort({ fetchImpl: second as unknown as typeof fetch }) });

    expect(learnedCharsPerToken(PROVIDER)).toBeCloseTo(2.25);
  });
});
