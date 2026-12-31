import { afterEach, describe, expect, it, vi } from "vitest";
import { GENERAL_MAIN_STREAM_ID as id, type ChatSessionMessage, type ConversationSummaryAnchor } from "@biliscript/core/ai/conversation-types";
import { historyFingerprint } from "@biliscript/core/ai/compaction";
import { runConversationCompaction, runLadderChat } from "@biliscript/core/ai/ladder";
import { createOffscreenChatHandler } from "../../apps/extension/src/entry/offscreen-chat-port.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { createSubtitleCacheHandler } from "../../apps/extension/src/subtitle/subtitle-cache-handler.js";
import {
  CONVERSATION_MESSAGES_IDB_STORE, createSubtitleIdbStore, type SubtitleIdbStore
} from "../../apps/extension/src/subtitle/idb-store.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";

function pair(segmentId: string, index: number, text: string): ChatSessionMessage[] {
  const key = segmentId + index;
  return [
    { id: key + "u", segmentId, role: "user", content: text },
    { id: key + "a", segmentId, role: "assistant", content: key + " 的回答" }
  ];
}

const a = pair("A", 1, "旧段的独立约束");
const b = pair("B", 1, "Tokio 调度器" + "文".repeat(15000));
const recent = [...pair("B", 2, "下一步"), ...pair("B", 3, "接着说")];
const initial = [...a, ...b, ...recent];

function record(messages: ChatSessionMessage[]) {
  return { id, kind: "chat" as const, contextKey: "general", isVideoContext: false, updatedAt: 1, messages };
}

function anchor(messages: ChatSessionMessage[]): ConversationSummaryAnchor {
  const coveredMessageCount = messages.length;
  return {
    text: "已归档 " + messages[0]?.id,
    coveredMessageCount, boundaryHash: historyFingerprint(messages, coveredMessageCount),
    coveredMessageIds: messages.map(message => String(message.id))
  };
}

function createStore() {
  const { factory } = createFakeIdbEnvironment();
  const open = () => createSubtitleIdbStore({ indexedDB: factory });
  return { open, store: open() };
}

function offscreen(store: SubtitleIdbStore, requests: string[]) {
  const cache = createSubtitleCacheHandler(store);
  const responses = [
    Response.json({ choices: [{ message: { role: "assistant", content: "归档的运行时规则" } }] }),
    new Response('data: {"choices":[{"delta":{"content":"继续回答"},"finish_reason":"stop"}]}\n\n')
  ];
  const http = createBrowserHttpStreamPort({
    fetchImpl: async (_url, init) => {
      requests.push(String(init?.body));
      return responses.shift()!;
    }
  });
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (message: Record<string, unknown>) => {
        if (message.type === "resolve-ai-provider") {
          return {
            ok: true, provider: { id: "p1", protocol: "openai", baseUrl: "https://service.test/v1", model: "small" }
          };
        }
        if (message.type === "check-provider-origin") return { granted: true, status: "granted" };
        if (message.type === "subtitle-cache") return new Promise(resolve => cache(message as never, {}, resolve));
        return { ok: false };
      }
    }
  });
  const posted: unknown[] = [];
  const handler = createOffscreenChatHandler({ postMessage: message => posted.push(message) }, {
    subtitleSlot: createSubtitleBodySlot(),
    loadCompaction: async () => input => runConversationCompaction({ ...input, http }),
    loadLadder: async () => (args, deps) => runLadderChat(args, { ...deps, http })
  });
  return { handler, posted };
}

afterEach(() => vi.unstubAllGlobals());

describe("通用主流按段持久化摘要与索引", () => {
  it("后台按当前段压缩，下一轮请求复用摘要且允许召回该段已归档的原文", async () => {
    const { store, open } = createStore();
    await store.upsertConversationAtomic({ conversation: record(initial) });
    const requests: string[] = [];
    const { handler, posted } = offscreen(store, requests);
    const history = [...b, ...recent];
    await handler.receive({ action: "compact-history", mode: "background", conversationId: id, segmentId: "B", history });
    await vi.waitFor(() => expect(posted).toContainEqual(expect.objectContaining({ type: "compact-history-result", ok: true })));
    expect(requests[0]).not.toContain("旧段的独立约束");
    expect(await open().getGeneralSegmentAnchor("B")).toMatchObject({ text: "归档的运行时规则", coveredMessageCount: 2 });
    await handler.receive({
      action: "chat", context: { isVideoContext: false }, activeSegmentId: "B", conversationId: id,
      history, prompt: "之前提到的 Tokio 调度器呢？"
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContain("归档的运行时规则");
    expect(requests[1]).toContain("B1u");
    expect(requests[1]).not.toContain("文".repeat(500));
  });

  it("跨窗口追加不影响另一段回写，编辑后拒收旧快照，只失效受影响的段", async () => {
    const { store, open } = createStore();
    await store.upsertConversationAtomic({ conversation: record(initial) });
    const patchA = { id, segmentId: "A", summaryAnchor: anchor(a) };
    const patchB = { id, segmentId: "B", summaryAnchor: anchor(b) };
    await store.upsertConversationAtomic({ conversation: record(initial), appendTurn: { messages: pair("A", 2, "并发提问") } });
    expect((await store.patchConversationSummaryAnchor(patchB)).updated).toBe(true);
    expect((await store.patchConversationSummaryAnchor(patchA)).updated).toBe(true);
    expect(await open().getGeneralSegmentAnchor("B")).toEqual(patchB.summaryAnchor);
    await store.upsertConversationAtomic({
      conversation: record(initial), appendTurn: { messages: pair("B", 1, "修改的问题"), replaceMessageId: "B1u" }
    });
    expect(await store.getGeneralSegmentAnchor("A")).toEqual(patchA.summaryAnchor);
    expect(await store.getGeneralSegmentAnchor("B")).toBeNull();
    expect((await store.patchConversationSummaryAnchor(patchB)).updated).toBe(false);
    expect(await store.getConversation(id)).not.toHaveProperty("summaryAnchor");
  });

  it("新建存储实例仍可读取分批补建的旧消息和追加消息，删除主流后清除摘要和倒排表", async () => {
    const { store, open } = createStore();
    const old = Array.from({ length: 60 }, (_, i) => pair("A", i, "历史记录 " + i)).flat();
    await store.putConversation(record(old));
    await vi.waitFor(async () => expect(await store.readGeneralIndex(["d:A0u"])).toHaveProperty("d:A0u"));
    await store.upsertConversationAtomic({ conversation: record(b), appendTurn: { messages: b } });
    await store.patchConversationSummaryAnchor({ id, segmentId: "B", summaryAnchor: anchor(b) });
    const reopened = open();
    await vi.waitFor(async () => {
      const entries = await reopened.readGeneralIndex(["meta", "d:A0u", "d:B1u"]);
      expect(JSON.parse(entries.meta).count).toBe(122);
      expect(JSON.parse(entries["d:A0u"])).toHaveProperty("terms");
      expect(JSON.parse(entries["d:B1u"])).toHaveProperty("terms");
    });
    await store.deleteConversationAtomic([id]);
    expect(await reopened.getGeneralSegmentAnchor("B")).toBeNull();
    expect(await reopened.readGeneralIndex(["meta", "d:A0u", "d:B1u"])).toEqual({});
  });

  it("迁移 v8 主流后按段和序号读取，原消息表不再内嵌历史", async () => {
    const { factory, databases } = createFakeIdbEnvironment();
    const dbName = "version8";
    const video = { ...record(b), id: "video", isVideoContext: true };
    const messages = new Map([[id, record(initial)], [video.id, video]]);
    databases.set(dbName, {
      version: 8,
      stores: new Map([[CONVERSATION_MESSAGES_IDB_STORE, {
        keyPath: "id", records: messages, indexes: new Map()
      }]])
    });
    const store = createSubtitleIdbStore({ indexedDB: factory, dbName });
    expect((await store.readGeneralMessages({ segmentId: "A" })).map(row => row.message)).toEqual(a);
    expect((await store.readGeneralMessages({ sequences: [3, 6] })).map(row => row.message)).toEqual([b[0], recent[1]]);
    expect(messages.get(id)?.messages).toEqual([]);
    expect(messages.get(video.id)).toEqual(video);
  });

  it("从 v7 仅迁移能验证归属的段摘要，混合摘要不复用", async () => {
    const { factory, databases } = createFakeIdbEnvironment();
    function upgrade(dbName: string, prefix: ChatSessionMessage[]) {
      const body = { ...record(initial), summaryAnchor: anchor(prefix) };
      databases.set(dbName, {
        version: 7,
        stores: new Map([[CONVERSATION_MESSAGES_IDB_STORE, {
          keyPath: "id", records: new Map([[id, body]]), indexes: new Map()
        }]])
      });
      return createSubtitleIdbStore({ indexedDB: factory, dbName });
    }
    expect(await upgrade("single", a).getGeneralSegmentAnchor("A")).toEqual(anchor(a));
    expect(await upgrade("mixed", [...a, ...b]).getGeneralSegmentAnchor("A")).toBeNull();
  });
});
