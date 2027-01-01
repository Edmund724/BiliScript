import { afterEach, describe, expect, it } from "vitest";
import { GENERAL_MAIN_STREAM_ID as main } from "@biliscript/core/ai/conversation-types";
import { readConversationById } from "../../apps/extension/src/chat/conversation-storage.js";
import {
  CHAT_IMAGES_IDB_STORE, CONVERSATION_MESSAGES_IDB_STORE, CONVERSATION_META_IDB_STORE,
  GENERAL_MESSAGES_IDB_STORE, SUBTITLE_IDB_NAME, createSubtitleIdbStore
} from "../../apps/extension/src/subtitle/idb-store.js";
import { configureSubtitleCacheStoreForTests } from "../../apps/extension/src/subtitle/store-client.js";
import { createFakeIdbEnvironment, type FakeIdbStoreState } from "../helpers/fake-idb.js";

const videoId = "conv-video-101";
const segmentId = "video:" + videoId;
const archiveId = "85135808-324b-4794-b510-d8106ec42815";
const liveId = "live:BV1mAam6tEL8:101";
const clip = {
  site: "bilibili", bvid: "BV1mAam6tEL8", cid: "101", pageIndex: 2, title: "第二讲",
  url: "https://www.bilibili.com/video/BV1mAam6tEL8/?p=2"
} as const;
const video = {
  id: videoId, kind: "chat", title: "片中实验", createdAt: 1, updatedAt: 2,
  contextKey: "video:BV1mAam6tEL8|101", isVideoContext: true, contextRef: clip,
  contextTitle: clip.title, contextUrl: clip.url, site: clip.site, bvid: clip.bvid, cid: clip.cid,
  messageCount: 2, recordCount: 0, hasImages: true, transcriptMode: "hybrid"
} as const;
const attachment = { idbRef: "file1", name: "实验.txt", mime: "text/plain", byteLength: 3 };
const videoMessages = [
  { role: "user", content: "如何理解图表", images: [{ mime: "image/png", idbRef: "img1" }], attachments: [attachment] },
  { role: "assistant", content: "视频专属答案" }
];
const anchor = { coveredMessageCount: 2, text: "图表小结" };
const archive = {
  id: archiveId, kind: "chat", title: "普通问题", createdAt: 3, updatedAt: 4, contextKey: "general",
  isVideoContext: false, contextRef: { isVideoContext: false }, contextTitle: "", contextUrl: "",
  messageCount: 2, recordCount: 0, hasImages: false
} as const;
const ordinary = [{ role: "user", content: "普通问题" }, { role: "assistant", content: "通用答案" }];
const live = {
  ...video, id: liveId, kind: "live-text-tool", title: "伴看记录", hasImages: false, messageCount: 0, recordCount: 1
};
const records = [{
  callId: "call1", source: "gemini", status: "completed", objective: "归纳", summary: "讲解",
  markdown: "伴看正文", startedAt: 1, endedAt: 2, durationMs: 1
}];

function table(rows: { id: string }[]): FakeIdbStoreState {
  return { keyPath: "id", records: new Map(rows.map(row => [row.id, row])), indexes: new Map() };
}

function releaseDatabase() {
  const { factory, databases, spies } = createFakeIdbEnvironment();
  const image = {
    id: "img1", conversationId: videoId, bvid: clip.bvid, kind: "image", mime: "image/png",
    blob: new Blob(["abc"]), byteLength: 3, createdAt: 1, updatedAt: 2
  };
  const file = { ...image, id: "file1", kind: "text", name: attachment.name, mime: attachment.mime, blob: new Blob(["xyz"]) };
  const body = { id: videoId, kind: "chat", updatedAt: 2, messages: videoMessages, summaryAnchor: anchor };
  const metadata = table([video]);
  const bodies = table([body]);
  const stores = new Map([
    [CONVERSATION_META_IDB_STORE, metadata],
    [CONVERSATION_MESSAGES_IDB_STORE, bodies],
    [CHAT_IMAGES_IDB_STORE, table([image, file])]
  ]);
  databases.set(SUBTITLE_IDB_NAME, { version: 6, stores });
  const open = () => createSubtitleIdbStore({ indexedDB: factory });
  const rows = () => Array.from(stores.get(GENERAL_MESSAGES_IDB_STORE)?.records.values() ?? []);
  return { metadata: metadata.records, bodies: bodies.records, open, rows, spies };
}

afterEach(() => configureSubtitleCacheStoreForTests(null));

describe("3.2.0 视频会话迁入聊天分段", () => {
  it("仅有视频时按原 ID 续读，重启保持消息标识、压缩摘要和附件且不重复存正文", async () => {
    const db = releaseDatabase();
    const stored = await db.open().getConversation(videoId);
    expect(stored).toMatchObject({ ...video, messages: videoMessages, summaryAnchor: anchor });
    const reopened = db.open();
    expect(await reopened.getConversation(videoId)).toEqual(stored);
    expect(await reopened.getChatImage("img1")).toMatchObject({ conversationId: videoId, data: "YWJj" });
    expect(await reopened.getChatImage("file1")).toMatchObject({ name: attachment.name, data: "eHl6" });
    expect(db.bodies.get(videoId)?.messages ?? []).toEqual([]);
    expect(db.rows()).toMatchObject([
      { message: { segmentId, content: "如何理解图表" } },
      { message: { segmentId, content: "视频专属答案" } }
    ]);
  });

  it("续聊保留原消息序号和摘要，只有新消息写入共享表，可跨段召回且普通切片不读取视频分段", async () => {
    const db = releaseDatabase();
    const store = db.open();
    await store.getConversation(videoId);
    const previous = db.rows();
    db.spies.reset();
    const followup = { id: "q2", role: "user", content: "再解释一下" };
    const messages = [...videoMessages, followup];
    await store.upsertConversationAtomic({ conversation: { ...video, messages }, images: [] });
    expect(db.spies.putCalls.filter(call => call.storeName === GENERAL_MESSAGES_IDB_STORE)).toHaveLength(1);
    expect(db.rows().slice(0, 2)).toEqual(previous);
    expect(await db.open().getConversation(videoId)).toMatchObject({ messages, summaryAnchor: anchor });
    expect(await store.readGeneralMessages({ segmentId })).toEqual([]);
    const recalled = await store.readGeneralMessages({ sequences: [1, 2, 3] });
    expect(recalled.map(row => row.message?.content)).toEqual(messages.map(message => message.content));
    expect(await store.readGeneralMessages({ dirty: 5 })).toEqual([]);
    expect(await store.getGeneralSegmentAnchor(segmentId)).toBeNull();
  });

  it("旧普通聊天合并为主流后仍保留视频和伴看，替换或删除普通历史仅影响普通段", async () => {
    const db = releaseDatabase();
    db.metadata.set(archiveId, archive);
    db.bodies.set(archiveId, { id: archiveId, kind: "chat", updatedAt: 4, messages: ordinary });
    db.metadata.set(liveId, live);
    db.bodies.set(liveId, { id: liveId, kind: "live-text-tool", updatedAt: 2, records });
    const store = db.open();
    configureSubtitleCacheStoreForTests(store);
    expect((await readConversationById(main))?.messages).toMatchObject(ordinary);
    expect(await store.readGeneralMessages({ recent: 10 })).toHaveLength(4);
    expect(await store.searchConversationMessages([main, videoId, liveId], "视频专属答案"))
      .toEqual([{ id: videoId, excerpt: "视频专属答案" }]);
    await store.putConversation({ ...archive, id: main, messageCount: 1, messages: [{ ...ordinary[0], segmentId: "ordinary" }] });
    expect(await store.getConversation(videoId)).toMatchObject({ messages: videoMessages, summaryAnchor: anchor });
    await store.deleteConversationAtomic([main]);
    expect(await store.getConversation(main)).toBeNull();
    expect(await store.getConversation(liveId)).toMatchObject({ records });
    expect(await store.getConversation(videoId)).toMatchObject({ messages: videoMessages, summaryAnchor: anchor });
    expect(db.rows()).toHaveLength(2);
  });

  it("同一视频的两次会话分别编辑、搜索与删除，不覆盖同名消息或普通段", async () => {
    const db = releaseDatabase();
    const store = db.open();
    const other = "conv-video-102";
    const second = [{ id: "shared", role: "user", content: "同视频另一个问题" }];
    const general = [{ id: "shared", role: "user", segmentId: "general-topic", content: "通用问题" }];
    await store.putConversationsMany([
      { ...video, id: other, messageCount: 1, hasImages: false, messages: second },
      { ...archive, id: main, messageCount: 1, messages: general }
    ]);
    const edited = [{ id: "shared", role: "user", content: "修改后的提问" }];
    await store.upsertConversationAtomic({ conversation: { ...video, updatedAt: 8, messageCount: 1, hasImages: false, messages: edited } });
    expect((await store.getConversation(videoId))?.summaryAnchor ?? null).toBeNull();
    expect(await store.searchConversationMessages([videoId, other, main], "修改后"))
      .toEqual([{ id: videoId, excerpt: "修改后的提问" }]);
    expect(await store.searchConversationMessages([videoId], "视频专属答案")).toEqual([]);
    expect(await store.getChatImage("img1")).toBeNull();
    await store.deleteConversationAtomic([videoId]);
    const reopened = db.open();
    expect(await reopened.getConversation(videoId)).toBeNull();
    expect(await reopened.getConversation(main)).toMatchObject({ messages: general });
    expect(await reopened.getConversation(other)).toMatchObject({ messages: second });
    expect(db.rows()).toHaveLength(2);
  });
});
