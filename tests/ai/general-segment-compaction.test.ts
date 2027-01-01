import { describe, expect, it } from "vitest";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { historyFingerprint, sliceActiveHistory } from "@biliscript/core/ai/compaction";
import { conversationBudget, conversationBudgetState } from "@biliscript/core/ai/conversation-budget";
import { GENERAL_MAIN_STREAM_ID as id, type ChatSessionMessage } from "@biliscript/core/ai/conversation-types";
import { generalSegmentAnchor, migrateGeneralAnchor, restoreGeneralSegments } from "@biliscript/core/ai/general-stream";
import { runConversationCompaction, runLadderChat } from "@biliscript/core/ai/ladder";
import type { ChatPortMessage } from "@biliscript/core/ai/chat-protocol";

const provider = { protocol: "openai", baseUrl: "https://local.invalid/v1", model: "segment-test" } as const;

function pair(segmentId: string, n: number, size: number): ChatSessionMessage[] {
  return [
    { id: segmentId + n + "u", segmentId, role: "user", content: "问".repeat(size) },
    { id: segmentId + n + "a", segmentId, role: "assistant", content: segmentId + n + "答" }
  ];
}

function segment(name: string, size: number) {
  return [...pair(name, 1, size), ...pair(name, 2, 30), ...pair(name, 3, 30)];
}

function endpoint() {
  const summaries: string[] = [];
  const prompts: string[] = [];
  const http = createBrowserHttpStreamPort({
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.stream) {
        prompts.push(JSON.stringify(body.messages));
        return new Response('data: {"choices":[{"delta":{"content":"回答"},"finish_reason":"stop"}]}\n\n');
      }
      summaries.push(body.messages[1].content);
      return Response.json({ choices: [{ message: { role: "assistant", content: "归档结论" } }] });
    }
  });
  return { http, summaries, prompts };
}

describe("聊天分段压缩", () => {
  it("同一 32K 模型下视频和普通段都在有效窗口的 60% 调度，摘要绑定原消息", async () => {
    const { http, summaries } = endpoint();
    const history = segment("A", 15000);
    const shared = { provider, history, mode: "background" as const, http };
    const video = await runConversationCompaction({ ...shared, conversationId: "video" });
    const general = await runConversationCompaction({ ...shared, conversationId: id, segmentId: "A" });
    expect(video?.coveredMessageIds).toEqual(["A1u", "A1a"]);
    const replaced = [{ ...history[0], id: "replacement" }, ...history.slice(1)];
    expect(sliceActiveHistory(replaced, video).anchorText).toBe("");
    expect(general?.coveredMessageIds).toEqual(["A1u", "A1a"]);
    expect(summaries).toHaveLength(2);
    expect(summaries[0]).not.toContain("A2答");
    expect(conversationBudget(provider, { segmentId: "A" })).toMatchObject({
      trigger: 23347, background: 14745, target: 2949
    });
    expect(conversationBudget(provider, {})).toEqual(conversationBudget(provider, { segmentId: "A" }));
  });

  it("相同内容跨段独立压缩，同段并发共享结果，追加保留，替换失效", async () => {
    const { http, summaries } = endpoint();
    const a = segment("A", 15000);
    const b = a.map(message => ({ ...message, segmentId: "B", id: "B" + message.id }));
    const input = { provider, history: a, conversationId: id, segmentId: "A", mode: "background" as const, http };
    const [first, duplicate, other] = await Promise.all([
      runConversationCompaction(input), runConversationCompaction(input),
      runConversationCompaction({ ...input, segmentId: "B", history: b })
    ]);
    expect(summaries).toHaveLength(2);
    expect(first).toEqual(duplicate);
    expect(other?.coveredMessageIds).toEqual(["BA1u", "BA1a"]);
    expect(generalSegmentAnchor([...b, ...a, ...pair("A", 4, 20)], "A", first)).toEqual(first);
    expect(generalSegmentAnchor([{ ...a[0]!, id: "replace" }, ...a.slice(1)], "A", first)).toBeUndefined();
    expect(generalSegmentAnchor([{ ...a[0]!, content: "编辑" }, ...a.slice(1)], "A", first)).toBeUndefined();
  });

  it("只迁移来源清晰的单段前缀，补全旧记录的工具和助手消息", () => {
    const old = restoreGeneralSegments([
      { segmentId: "A", role: "user", content: "查询" },
      { role: "tool", content: "资料" }, { role: "assistant", content: "结论" },
      ...pair("B", 1, 20)
    ]);
    expect(old.map(m => m.segmentId)).toEqual(["A", "A", "A", "B", "B"]);
    const partial = { text: "旧摘要", coveredMessageCount: 3, boundaryHash: historyFingerprint(old, 3) };
    expect(migrateGeneralAnchor(old, partial)).toEqual({ segmentId: "A", anchor: partial });
    expect(migrateGeneralAnchor(old, { text: "无指纹", coveredMessageCount: 3 })).toBeUndefined();
    expect(migrateGeneralAnchor(old, {
      text: "跨段", coveredMessageCount: 5, boundaryHash: historyFingerprint(old, 5)
    })).toBeUndefined();
  });

  it.each([
    { conversationId: id, activeSegmentId: "C", context: { isVideoContext: false } },
    { conversationId: "clip-1", context: { isVideoContext: true, title: "视频", subtitleBody: [{ from: 0, to: 1, content: "字幕" }] } }
  ])("$conversationId 追问不等后台，请求前超限时复用已完成的段摘要", async session => {
    const { http, prompts, summaries } = endpoint();
    const history = segment("C", 15000);
    const events: ChatPortMessage[] = [];
    let waits = 0;
    const ask = (prompt: string) => runLadderChat({
      msg: { ...session, history, prompt },
      port: { postMessage: e => events.push(e) }, provider, signal: null
    }, {
      http, askCostGuard: async () => true,
      waitForBackground: async () => {
        waits++;
        return { coveredMessageCount: 2, text: "已完成摘要", boundaryHash: historyFingerprint(history, 2) };
      }
    });
    await ask("继续");
    expect(events.at(-1)).toMatchObject({ type: "done", checkHistory: true });
    expect(waits).toBe(0);
    await ask("长".repeat(9600));
    expect(waits).toBe(1);
    expect(prompts[1]).toContain("已完成摘要");
    expect(summaries).toHaveLength(0);
  });

  it("Android 复用预算时切段清除输入校准，保留模型窗口上限", () => {
    const state = conversationBudgetState(provider, id, {}, "A");
    state.ceiling = 12500;
    state.fixedTokens = 2000;
    state.baseline = { count: 1, hash: 42, tokens: 1200 };
    const next = conversationBudgetState(provider, id, state, "B");
    expect(next.baseline).toBeUndefined();
    expect(next.fixedTokens).toBeUndefined();
    expect(conversationBudget(provider, next).trigger).toBe(12500);
  });
});
