import { expect, it } from "vitest";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { formatBrowserReceipt, sanitizeBrowserSourceUrl } from "@biliscript/core/ai/browser-receipt";
import { buildMessages } from "@biliscript/core/ai/context";
import { historyTranscript } from "@biliscript/core/ai/compaction";
import { runToolLoop, type ToolDescriptor, type ToolStatusPayload } from "@biliscript/core/ai/tool-loop";
import type { ChatMessage } from "@biliscript/core/ai/types";
import { collectHistorySearchTurns } from "@biliscript/reader/chat/search-sources";

it.each([
  ["https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=private#t=1", "https://www.youtube.com/watch?v=dQw4w9WgXcQ"],
  ["https://www.bilibili.com/video/BVabc?p=2&token=private#reply", "https://www.bilibili.com/video/BVabc?p=2"],
  ["https://www.bilibili.com/video/av123?p=0", "https://www.bilibili.com/video/av123"],
  ["https://other.example/video/BVabc?p=2#info", "https://other.example/video/BVabc"],
  ["https://other.example/watch?v=dQw4w9WgXcQ", "https://other.example/watch"],
  ["https://name:pass@news.example/home", ""],
  ["http://127.0.0.1/home", ""],
  ["https://docs.example/account?action=delete", ""],
  ["https://accounts.example/sign-in", ""],
  ["https://docs.example/#/payment", ""],
  ["javascript:alert(1)", ""]
])("来源链接只保留白名单视频参数 %s", (input, expected) => {
  expect(sanitizeBrowserSourceUrl(input)).toBe(expected);
});

function tool(name: string, execute: ToolDescriptor<ToolStatusPayload>["execute"]): ToolDescriptor<ToolStatusPayload> {
  return { name, definition: { type: "function", function: {
    name, description: name, parameters: { type: "object", properties: { query: { type: "string" } } }
  } }, execute };
}

function reply(delta: unknown, reason: string): Response {
  const data = JSON.stringify({ choices: [{ delta, finish_reason: reason }] });
  return new Response("data: " + data + "\n\n");
}

it("同一轮的快照只发给本轮模型，历史保留编号来源，执行异常和未启用的工具也不回放原参数", async () => {
  const source = { index: 3, title: "站点文档", url: "https://docs.example/guide?token=private" };
  const tools = [
    tool("browser_snapshot", () => ({
      content: "页面私密正文",
      persistedContent: formatBrowserReceipt("查看网页 · docs.example · 完成", source)
    })),
    tool("browser_search", () => { throw new Error("搜索异常原文"); }),
    tool("browser_interact", () => ({ content: "控件私密属性" })),
    tool("other", () => ({ content: "其他工具返回" }))
  ];
  const calls = ["browser_snapshot", "browser_search", "browser_interact", "browser_navigate", "other"]
    .map((name, index) => ({
      id: "call-" + index, index, type: "function",
      function: { name, arguments: JSON.stringify({ query: name + "-input" }) }
    }));
  const replies = [reply({ tool_calls: calls }, "tool_calls"), reply({ content: "答复 [3]" }, "stop")];
  const requests: string[] = [];
  const history: ChatMessage[] = [{ role: "user", content: "请查阅" }];
  const http = createBrowserHttpStreamPort({ fetchImpl: async (_url, init) => {
    requests.push(String(init?.body));
    return replies.shift()!;
  } });
  await runToolLoop({
    messages: history.slice(),
    requestProfile: {
      provider: { baseUrl: "https://model.example/v1", model: "test", apiKey: "test" },
      includeWebSearchTool: false, http
    },
    maxToolCalls: 0,
    executeSearch: async () => ({ results: [], platform: "test" }),
    extraTools: tools,
    onToolTurn: messages => history.push(...messages)
  });
  history.push({ role: "assistant", content: "答复 [3]" });
  expect(requests[1]).toContain("页面私密正文");
  expect(requests[1]).toContain("browser_search-input");
  expect(JSON.stringify(history)).not.toMatch(/browser_\w+-input|私密|异常原文|private/);
  const [turn] = collectHistorySearchTurns(history);
  expect(turn?.browserSources).toEqual([{ ...source, url: "https://docs.example/guide" }]);
  expect(turn?.timeline).toContainEqual({ kind: "custom_tool", label: "站内搜索", detail: "", result: "失败" });
  const followUp = JSON.stringify(buildMessages({ history, includeToolHistory: true, userPrompt: "继续" }));
  expect(followUp).not.toMatch(/browser_\w+-input|私密|异常原文|https:\/\/docs\.example/);
  expect(followUp).toContain("其他工具返回");
  expect(followUp).toContain("other-input");
  expect(history.map(historyTranscript).join("")).not.toMatch(/docs\.example|私密|异常原文/);
});
