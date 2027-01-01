import { afterEach, describe, expect, it, vi } from "vitest";
import { GENERAL_MAIN_STREAM_ID as id, type ChatSessionMessage, type ConversationSummaryAnchor } from "@biliscript/core/ai/conversation-types";
import { historyFingerprint } from "@biliscript/core/ai/compaction";
import { GENERAL_INDEX_VERSION, queryGeneralIndex } from "@biliscript/core/ai/general-index";
import { runConversationCompaction, runLadderChat } from "@biliscript/core/ai/ladder";
import { createOffscreenChatHandler } from "../../apps/extension/src/entry/offscreen-chat-port.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import { createSubtitleCacheHandler } from "../../apps/extension/src/subtitle/subtitle-cache-handler.js";
import {
  CONVERSATION_MESSAGES_IDB_STORE, CONVERSATION_META_IDB_STORE, GENERAL_MESSAGES_IDB_STORE, GENERAL_SEARCH_INDEX_IDB_STORE,
  GENERAL_SEGMENT_ANCHORS_IDB_STORE, SUBTITLE_IDB_NAME, createSubtitleIdbStore, type SubtitleIdbStore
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
  const { factory, spies, databases } = createFakeIdbEnvironment();
  const open = () => createSubtitleIdbStore({ indexedDB: factory });
  function restart() {
    const resumed = createFakeIdbEnvironment();
    const snapshot = structuredClone(databases.get(SUBTITLE_IDB_NAME));
    if (!snapshot) throw new Error("缺少补建断点");
    resumed.databases.set(SUBTITLE_IDB_NAME, snapshot);
    return { store: createSubtitleIdbStore({ indexedDB: resumed.factory }), spies: resumed.spies };
  }
  return { open, store: open(), spies, databases, restart };
}

function offscreen(store: SubtitleIdbStore, requests: string[]) {
  const cache = createSubtitleCacheHandler(store);
  const storageOps: unknown[] = [];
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
        if (message.type === "subtitle-cache") {
          storageOps.push(message.op);
          return new Promise(resolve => cache(message as never, {}, resolve));
        }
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
  return { handler, posted, storageOps };
}

afterEach(() => vi.unstubAllGlobals());

describe("通用主流按段持久化摘要与索引", () => {
  it("后台按当前段压缩，下一轮请求复用摘要且允许召回该段已归档的原文", async () => {
    const { store, open } = createStore();
    await store.upsertConversationAtomic({ conversation: record(initial) });
    const requests: string[] = [];
    const { handler, posted, storageOps } = offscreen(store, requests);
    const history = [...b, ...recent];
    await handler.receive({ action: "compact-history", mode: "background", conversationId: id, segmentId: "B", history });
    await vi.waitFor(() => expect(posted).toContainEqual(expect.objectContaining({ type: "compact-history-result", ok: true })));
    expect(requests[0]).not.toContain("旧段的独立约束");
    expect(await open().getGeneralSegmentAnchor("B")).toMatchObject({ text: "归档的运行时规则", coveredMessageCount: 2 });
    const prompt = "之前提到的 Tokio 调度器呢？";
    await handler.receive({
      action: "chat", turnKind: "user", context: { isVideoContext: false }, activeSegmentId: "B", conversationId: id,
      history, prompt, generalUserText: prompt
    });
    expect(requests).toHaveLength(2);
    expect(requests[1]).toContain("归档的运行时规则");
    expect(requests[1]).toContain("B1u");
    expect(requests[1]).not.toContain("文".repeat(500));
    expect(storageOps).toContain("read-general-messages");
    expect(storageOps).not.toContain("get-conversation");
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

  it("同名消息跨视频和普通分段独立召回，替换和删除仅清理对应正文的索引", async () => {
    const { store } = createStore();
    const first = { ...record(pair("A", 1, "volcanoexperiment")), id: "conv-one", isVideoContext: true };
    const second = { ...record(pair("A", 1, "astronomylab")), id: "conv-two", isVideoContext: true };
    await store.putConversationsMany([first, record(a), second]);
    const recent = await store.readGeneralMessages({ recent: 10 });
    expect(recent).toHaveLength(6);
    expect(new Set(recent.map(row => row.id)).size).toBe(6);
    const [question, answer, ordinary, , other] = recent;
    expect(ordinary.id).toBe("A1u");
    expect(await store.readGeneralMessages({ around: answer.id, radius: 2 })).toEqual([question, answer]);
    expect(await store.readGeneralMessages({ ids: [other.id, ordinary.id, question.id] })).toEqual([question, ordinary, other]);
    expect(await store.readGeneralMessages({ sequences: [question.seq, other.seq] })).toEqual([question, other]);
    const search = async (query: string) => (await queryGeneralIndex({ read: store.readGeneralIndex }, {}, query))
      .candidates.map(candidate => candidate.msgId);
    expect(await search("volcanoexperiment")).toEqual([question.id]);
    const collision = { ...a[0], id: question.id };
    await store.putConversation(record([...b, collision]));
    expect((await store.getConversation(id))?.messages?.at(-1)?.id).toBe(question.id);
    const [escaped] = await store.readGeneralMessages({ recent: 1 });
    expect(escaped.id).not.toBe(question.id);
    expect(await store.readGeneralMessages({ ids: [escaped.id] })).toEqual([escaped]);
    expect(await search("volcanoexperiment")).toEqual([question.id]);
    await store.deleteConversationAtomic([id]);
    expect(await search("volcanoexperiment")).toEqual([question.id]);
    expect(await search("Tokio")).toEqual([]);
    await store.upsertConversationAtomic({ conversation: { ...first, messages: pair("A", 1, "seismology") } });
    expect(await search("volcanoexperiment")).toEqual([]);
    expect(await search("seismology")).toEqual([question.id]);
    await store.deleteConversationAtomic([first.id]);
    expect(await search("seismology")).toEqual([]);
    expect(await search("astronomylab")).toEqual([other.id]);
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
      expect(entries["d:A0u"]).toBeTruthy();
      expect(entries["d:B1u"]).toBeTruthy();
    });
    await store.deleteConversationAtomic([id]);
    expect(await reopened.getGeneralSegmentAnchor("B")).toBeNull();
    expect(await reopened.readGeneralIndex(["meta", "d:A0u", "d:B1u"])).toEqual({});
  });

  it("从 3.2.0 升级后仍可打开普通通用会话和视频会话，视频参与检索且主流正文独立", async () => {
    const { factory, databases } = createFakeIdbEnvironment();
    const archive = { ...record(a), id: "07ddcdbc-c745-4060-99ca-134390b5391e" };
    const video = { ...record(b), id: "conv-video", contextKey: "bilibili|BV1mAam6tEL8|101", isVideoContext: true };
    const history = [archive, video];
    const bodies = new Map(history.map(({ id, messages }) => [id, { id, kind: "chat", updatedAt: 1, messages }]));
    const metadata = new Map(history.map(({ messages, ...entry }) =>
      [entry.id, { ...entry, title: "旧会话", createdAt: 1, messageCount: messages.length }]));
    databases.set(SUBTITLE_IDB_NAME, {
      version: 6,
      stores: new Map([
        [CONVERSATION_MESSAGES_IDB_STORE, { keyPath: "id", records: bodies, indexes: new Map() }],
        [CONVERSATION_META_IDB_STORE, { keyPath: "id", records: metadata, indexes: new Map() }]
      ])
    });
    const store = createSubtitleIdbStore({ indexedDB: factory });
    expect(await store.getConversation(archive.id)).toMatchObject({
      ...archive, messages: archive.messages.map(message => ({ ...message, segmentId: "legacy:" + archive.id }))
    });
    expect(await store.getConversation(video.id)).toMatchObject({
      ...video, messages: b.map(message => ({ ...message, segmentId: "video:conv-video" }))
    });
    expect(await store.getConversation(id)).toBeNull();
    const recent = await store.readGeneralMessages({ recent: 5 });
    expect(recent.map(row => row.message?.content)).toEqual(b.map(message => message.content));
    expect(JSON.parse((await store.readGeneralIndex(["meta"])).meta).count).toBe(2);
  });

  it.each([GENERAL_INDEX_VERSION, "2-fallback", "3-intl", "3-fallback", "4-intl", "4-fallback"])("同库重建 %s 索引时保留原文、摘要和其他会话", async previous => {
    const { store, open, spies, databases } = createStore();
    const messages = [...a, ...Array.from({ length: 51 }, (_, i) => pair("C", i, "其他历史")).flat()];
    const video = { ...record(b), id: "conv-video", contextKey: "bilibili|BV1mAam6tEL8|101", isVideoContext: true };
    const archive = { ...record(pair("D", 1, "archiveOnly")), id: "07ddcdbc-c745-4060-99ca-134390b5391e" };
    await store.putConversation(archive);
    await store.putConversation(video);
    await store.putConversation(record(messages));
    await store.patchConversationSummaryAnchor({ id, segmentId: "A", summaryAnchor: anchor(a) });
    await vi.waitFor(async () => expect(await store.readGeneralIndex(["d:A1u"])).toHaveProperty("d:A1u"));
    const saved = await store.getConversation(id);
    const index = databases.get(SUBTITLE_IDB_NAME)?.stores.get(GENERAL_SEARCH_INDEX_IDB_STORE)?.records;
    index?.clear();
    index?.set("_indexVersion", { key: "_indexVersion", value: previous });
    index?.set("meta", { key: "meta", value: JSON.stringify({ version: previous, count: messages.length }) });
    index?.set("obsolete", { key: "obsolete", value: "不应读取旧缓存" });
    spies.reset();
    const reopened = open();
    expect(await reopened.readGeneralIndex(["obsolete"])).toEqual({});
    await vi.waitFor(async () => {
      const entries = await reopened.readGeneralIndex(["meta", "d:A1u"]);
      expect(JSON.parse(entries.meta)).toMatchObject({ count: messages.length + b.length, version: GENERAL_INDEX_VERSION });
      expect(entries["d:A1u"]).toBeTruthy();
    });
    const result = await queryGeneralIndex({ read: reopened.readGeneralIndex }, {}, "独立约束");
    const videoResult = await queryGeneralIndex({ read: reopened.readGeneralIndex }, {}, "Tokio");
    expect(videoResult.candidates.map(candidate => candidate.segmentId)).toEqual(["video:conv-video"]);
    expect(result.candidates.map(candidate => candidate.msgId)).toContain("A1u");
    expect(await reopened.getGeneralSegmentAnchor("A")).toEqual(anchor(a));
    expect(await reopened.getConversation(id)).toEqual(saved);
    expect(await reopened.getConversation(video.id)).toMatchObject({
      ...video, messages: b.map(message => ({ ...message, segmentId: "video:conv-video" }))
    });
    expect(await reopened.getConversation(archive.id)).toMatchObject({
      ...archive, messages: archive.messages.map(message => ({ ...message, segmentId: "legacy:" + archive.id }))
    });
    expect(await reopened.readGeneralIndex(["d:B1u", "d:D1u"])).toEqual({});
    expect(spies.putCalls.filter(call => call.storeName === GENERAL_MESSAGES_IDB_STORE)).toEqual([]);
  });

  it("普通和视频分段补建只读首批原文，重启后从待处理的视频消息继续，并处理普通消息编辑和删除", async () => {
    const { store, restart, spies } = createStore();
    const items = Array.from({ length: 300 }, (_, i) => pair("C", i, "其余消息")).flat();
    await store.putConversationsMany([
      record(a), { ...record(items), id: "conv-video", isVideoContext: true }
    ]);
    await store.upsertConversationAtomic({ conversation: record([]), appendTurn: { messages: pair("X", 1, "expiredToken") } });
    const [lastVideo] = await store.readGeneralMessages({ recent: 3 });
    await vi.waitFor(async () => expect(await store.readGeneralIndex(["d:A1u"])).toHaveProperty("d:A1u"));
    spies.reset();
    await store.repairGeneralIndex([]);
    const first = await store.readGeneralIndex(["meta", "d:A1u", "d:X1u"]);
    expect(JSON.parse(first.meta).count).toBe(100);
    expect(first).not.toHaveProperty("d:A1u");
    expect(first).toHaveProperty("d:X1u");
    expect(spies.getCalls.filter(call => call.storeName === GENERAL_MESSAGES_IDB_STORE)).toHaveLength(100);
    const { store: reopened, spies: resumed } = restart();
    const dirty = await reopened.readGeneralMessages({ dirty: 33 });
    expect(dirty).toHaveLength(33);
    expect(new Set(dirty.map(row => row.message?.segmentId))).toEqual(new Set(["video:conv-video"]));
    expect(await reopened.readGeneralMessages({ ids: [dirty[0].id] })).toEqual([dirty[0]]);
    await reopened.upsertConversationAtomic({
      conversation: record([]), appendTurn: { replaceMessageId: "X1u", messages: pair("X", 2, "freshToken") }
    });
    await vi.waitFor(async () => {
      const completed = await reopened.readGeneralIndex(["meta", "d:A1u", "d:X1u", "d:X2u"]);
      expect(JSON.parse(completed.meta).count).toBe(604);
      expect(completed).toHaveProperty("d:A1u");
      expect(completed).not.toHaveProperty("d:X1u");
      expect(completed).toHaveProperty("d:X2u");
    });
    expect(await reopened.readGeneralMessages({ dirty: 1 })).toEqual([]);
    expect(resumed.putCalls.filter(call => call.key === "d:" + lastVideo.id)).toHaveLength(0);
  });

  it("迁移 v8 主流后按段和序号读取，原消息表不再内嵌历史", async () => {
    const { factory, databases } = createFakeIdbEnvironment();
    const dbName = "version8";
    const video = { ...record(b), id: "video", isVideoContext: true };
    const messages = new Map([[id, record(initial)], [video.id, video]]);
    databases.set(dbName, {
      version: 8,
      stores: new Map([
        [CONVERSATION_MESSAGES_IDB_STORE, { keyPath: "id", records: messages, indexes: new Map() }],
        [GENERAL_SEGMENT_ANCHORS_IDB_STORE, {
          keyPath: "segmentId", records: new Map([["A", { segmentId: "A", anchor: anchor(a) }]]), indexes: new Map()
        }],
        [GENERAL_SEARCH_INDEX_IDB_STORE, {
          keyPath: "key", records: new Map([["orphan", { key: "orphan", value: "旧格式缓存" }]]), indexes: new Map()
        }]
      ])
    });
    const store = createSubtitleIdbStore({ indexedDB: factory, dbName });
    expect((await store.readGeneralMessages({ segmentId: "A" })).map(row => row.message)).toEqual(a);
    expect((await store.readGeneralMessages({ sequences: [3, 6] })).map(row => row.message)).toEqual([b[0], recent[1]]);
    expect(await store.getGeneralSegmentAnchor("A")).toEqual(anchor(a));
    expect(await store.readGeneralIndex(["orphan"])).toEqual({});
    expect(messages.get(id)?.messages).toEqual([]);
    expect(messages.get(video.id)).toEqual(video);
  });

  it("按序号和邻近可见消息读取，工具占用段内位置，交错分段继承各自的页面", async () => {
    const { store } = createStore();
    const pageAnchor = { origin: "https://tokio.rs", url: "https://tokio.rs/", title: "Tokio" };
    const question = { id: "question", segmentId: "R", role: "user" as const, content: "查一下", pageAnchor };
    const tool = { id: "tool", role: "tool" as const, content: "查询结果", tool_call_id: "call" };
    const reply = { id: "reply", segmentId: "R", role: "assistant" as const, content: "查到了" };
    await store.putConversation(record([question, tool, ...a, reply]));
    expect(await store.readGeneralMessages({ segmentId: "R" })).toMatchObject([
      { id: "question", seq: 1, segmentPosition: 0 },
      { id: "tool", seq: 2, segmentPosition: 1, message: { ...tool, segmentId: "R" } },
      { id: "reply", seq: 5, segmentPosition: 2, pageOrigin: pageAnchor.origin, pageTitle: pageAnchor.title }
    ]);
    expect((await store.readGeneralMessages({ around: "A1u", radius: 1 })).map(row => row.id))
      .toEqual(["A1u", "A1a"]);
    expect((await store.readGeneralMessages({ recent: 2, before: 4 })).map(row => row.id))
      .toEqual(["question", "A1u"]);
    expect((await store.readGeneralMessages({ ids: ["reply", "missing", "question"] })).map(row => row.seq))
      .toEqual([1, 5]);
  });

  it("仅传新轮次时保留附件和自测进度，编辑只清理本段废弃的引用", async () => {
    const { store, open } = createStore();
    const images = [{ mime: "image/png", idbRef: "picture" }];
    const attachments = [{ idbRef: "text", name: "names.txt", mime: "text/plain", byteLength: 3 }];
    const question = { id: "Q", role: "user", segmentId: "C", content: "查看附件", images, attachments };
    const answer = { id: "R", role: "assistant", segmentId: "C", content: "自测" };
    await store.upsertConversationAtomic({
      conversation: { ...record([]), messages: [question, answer] },
      images: [
        { id: "picture", conversationId: id, mime: "image/png", data: "QUJD" },
        { id: "text", conversationId: id, name: "names.txt", mime: "text/plain", kind: "text", data: "QUJD" }
      ]
    });
    const progress = {
      messageId: "R", card: "quiz:1", answer: { question: "1:1", selected: [1], submitted: true, revealedOnly: false }
    };
    await store.patchQuizProgress(id, progress);
    const turn = [{ id: "U", role: "user", segmentId: "D", content: "共享此图", images }];
    const append = { conversation: record([]), appendTurn: { messages: turn } };
    await store.upsertConversationAtomic(append);
    expect((await store.upsertConversationAtomic(append)).summary).toMatchObject({ messageCount: 3, hasImages: true });
    expect(await store.getQuizProgress(id)).toEqual([progress]);
    expect(await store.getChatImage("text")).toMatchObject({ data: "QUJD" });
    const edited = await store.upsertConversationAtomic({
      conversation: record([]), appendTurn: { replaceMessageId: "Q", messages: a }
    });
    expect(edited.summary).toMatchObject({ messageCount: 3, hasImages: true });
    expect(await store.getQuizProgress(id)).toEqual([]);
    expect(await store.getChatImage("text")).toBeNull();
    expect(await store.getChatImage("picture")).toMatchObject({ data: "QUJD" });
    const reopened = open();
    expect((await reopened.getConversation(id))?.messages).toEqual([...turn, ...a]);
    expect((await reopened.listConversations())[0]?.messages).toEqual([...turn, ...a]);
    expect(await reopened.searchConversationMessages([id], "共享")).toEqual([{ id, excerpt: "共享此图" }]);
    await vi.waitFor(async () => {
      const docs = await reopened.readGeneralIndex(["d:R", "d:A1u"]);
      expect(Object.keys(docs)).toEqual(["d:A1u"]);
    });
  });

  it("重复追加不会写入孤立图片，编辑不能删除属于视频会话的图片", async () => {
    const { store } = createStore();
    const question = {
      id: "Q", role: "user", segmentId: "C", content: "图片",
      images: [{ mime: "image/png", idbRef: "video-picture" }]
    };
    const image = { mime: "image/png", data: "QUJD" };
    await store.putChatImage({ id: "video-picture", conversationId: "video", ...image });
    await store.upsertConversationAtomic({ conversation: record([]), appendTurn: { messages: [question] } });
    await store.upsertConversationAtomic({
      conversation: record([]), appendTurn: { messages: [question] },
      images: [{ id: "orphan", conversationId: id, ...image }]
    });
    await store.upsertConversationAtomic({ conversation: record([]), appendTurn: { replaceMessageId: "Q", messages: a } });
    expect(await store.getChatImage("video-picture")).toMatchObject({ conversationId: "video" });
    expect(await store.getChatImage("orphan")).toBeNull();
  });

  it("只写入新增消息，修复索引分片和重建全量索引后原文保持不变", async () => {
    const { store, spies, databases } = createStore();
    await store.putConversation(record(a));
    await vi.waitFor(async () => expect(await store.readGeneralIndex(["d:A1a"])).toHaveProperty("d:A1a"));
    const before = await store.getConversationBytes();
    spies.reset();
    await store.upsertConversationAtomic({ conversation: record([]), appendTurn: { messages: b } });
    await vi.waitFor(async () => expect(await store.readGeneralIndex(["d:B1a"])).toHaveProperty("d:B1a"));
    expect(spies.putCalls.filter(call => call.storeName === GENERAL_MESSAGES_IDB_STORE).map(call => call.key))
      .toEqual(["B1u", "B1a"]);
    expect(spies.getCalls.filter(call => call.storeName === GENERAL_MESSAGES_IDB_STORE && call.key.startsWith("A")))
      .toEqual([]);
    expect(await store.getConversationBytes()).toBeGreaterThan(before + 15_000);
    const index = databases.get(SUBTITLE_IDB_NAME)?.stores.get(GENERAL_SEARCH_INDEX_IDB_STORE)?.records;
    index?.delete("b:0");
    await store.repairGeneralIndex([1, 2]);
    await vi.waitFor(async () => expect(await store.readGeneralIndex(["b:0"])).toHaveProperty("b:0"));
    index?.set("meta", { key: "meta", value: "{" });
    await store.repairGeneralIndex([]);
    await vi.waitFor(async () => expect(JSON.parse((await store.readGeneralIndex(["meta"])).meta).count).toBe(4));
    expect((await store.getConversation(id))?.messages).toEqual([...a, ...b]);
  });

  it("旧消息缺少或重复 ID 时保留原文和顺序，重开与恢复备份后 ID 稳定", async () => {
    const { store, open } = createStore();
    const loose = { role: "user" as const, content: "旧问题" };
    const reply = { role: "assistant" as const, id: "dup", content: "旧回答" };
    const follow = { role: "user" as const, id: "dup", content: "追问" };
    const messages = [loose, reply, follow, { ...reply, id: "dup:1", content: "保留原 ID" }];
    await store.migrateLegacyConversationsAtomic({ conversations: [record(messages)] });
    const restored = await open().listConversations();
    const [backup] = restored;
    expect(backup?.messages?.map(message => message.content)).toEqual(messages.map(message => message.content));
    expect(new Set(backup?.messages?.map(message => message.id)).size).toBe(4);
    expect(backup?.messages?.[0]?.id).toMatch(/^legacy:0:/);
    expect(backup?.messages?.[3]?.id).toBe("dup:1");
    await store.clearAllConversations();
    await store.putConversationsMany(restored);
    expect((await open().getConversation(id))?.messages).toEqual(backup?.messages);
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
