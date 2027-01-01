import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import { parseVideoKey } from "@biliscript/core/shared/brand";
import { TEXT_ATTACHMENT_MAX_BYTES } from "@biliscript/core/shared/text-attachments";
import { buildMaterialFile } from "../../apps/extension/src/workbench/materials.js";
import { createSubtitleIdbStore, type SubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { configureSubtitleCacheStoreForTests } from "../../apps/extension/src/subtitle/store-client.js";
import {
  createLibraryReader, createTopic, deleteTopic, loadLibrary, loadRecentVideoChats, readLibraryItem, searchLibrary,
  toggleFavorite, updateTopicItems
} from "../../apps/extension/src/workbench/library.js";
import { parseBiliVideoSummary } from "../../apps/extension/src/workbench/video-meta.js";

const bvid = "BV1draft0001";
const cid = "702";
const video = { bvid, cid, trackKey: "id_zh", items: [{ from: 76, to: 86, content: "进程的虚拟内存" }] };
const draft = {
  draftKey: bvid + ":" + cid, site: "bilibili" as const, bvid, cid, contextKey: "lesson",
  markdown: "# 课程摘录\n复习页表", updatedAt: 9
};
const chat = {
  id: "video-chat", contextRef: { bvid, cid, pageIndex: 2 }, contextTitle: "操作系统", updatedAt: 8,
  contextUrl: "javascript:alert(1)", title: "复习范围",
  messages: [
    { role: "user", userInput: "调度", content: "不展示的上下文" },
    { role: "tool", content: "工具内部消息" },
    { role: "assistant", content: "<think>草案</think>轮转算法" }
  ]
};

describe("工作台本地资料", () => {
  let store: SubtitleIdbStore;
  beforeEach(() => {
    store = createSubtitleIdbStore({ indexedDB: null });
    configureSubtitleCacheStoreForTests(store);
  });
  afterEach(() => configureSubtitleCacheStoreForTests(null));

  it("多份资料超出附件上限时保留每份正文和来源，标出节选且不拆开多字节字符", async () => {
    await store.putRawTrack({ ...video, items: [{ from: 76, to: 86, content: "内存📘".repeat(30000) }] });
    await store.putNoteDraft(draft);
    const { items } = await loadLibrary();
    const file = await buildMaterialFile(items);
    expect(file.name).toBe("2 份资料（节选）.md");
    expect(file.size).toBeLessThanOrEqual(TEXT_ATTACHMENT_MAX_BYTES);
    const content = await file.text();
    expect(content).toContain("https://www.bilibili.com/video/" + bvid);
    expect(content).toContain("内存📘");
    expect(content).toContain("复习页表");
    expect(content).toContain("（内容已截取）");
    expect(content).not.toContain("�");
  });

  it("按分 P 匹配视频和笔记，逐条查询可见正文，跨视频搜索不改变缓存使用顺序", async () => {
    await store.putRawTrack(video);
    await store.putRawTrack({ ...video, cid: "703", items: [{ from: 0, to: 1, content: "页目录" }] });
    await store.putNoteDraft(draft);
    await store.putConversation(chat);
    await store.putNoteHighlights({
      videoKey: parseVideoKey(bvid)!, bvid, site: "bilibili", updatedAt: 7,
      items: [{ id: "h", text: "地址空间", from: 30, source: "subtitle", createdAt: 7 }]
    });
    const headers = await store.listPageHeaders();
    const { items } = await loadLibrary();
    const [lesson] = await searchLibrary(items, "虚拟内存");
    const [another] = await searchLibrary(items, "页目录");
    const [highlight] = await searchLibrary(items, "地址空间");
    const [conversation] = await searchLibrary(items, "轮转算法");
    const [note] = await searchLibrary(items, "复习页表");
    const url = "https://www.bilibili.com/video/" + bvid + "/?p=2";
    expect(items).toHaveLength(5);
    expect(lesson).toMatchObject({ kind: "video", title: "操作系统", url });
    expect(another.title).not.toContain("操作系统");
    expect(note).toMatchObject({ kind: "note", title: "课程摘录", url });
    expect(highlight).toMatchObject({ kind: "highlight", url: "https://www.bilibili.com/video/" + bvid + "/" });
    await expect(readLibraryItem(lesson)).resolves.toBe("[1:16] 进程的虚拟内存");
    await expect(readLibraryItem(conversation)).resolves.toBe("用户\n调度\n\n助手\n轮转算法");
    await expect(readLibraryItem(highlight)).resolves.toBe("[0:30] 地址空间");
    await expect(searchLibrary(items, "工具内部消息")).resolves.toEqual([]);
    await expect(searchLibrary(items, "草案")).resolves.toEqual([]);
    await expect(store.listPageHeaders()).resolves.toEqual(headers);
  });

  it("最近的视频记录跟随追问更新时间，不重复列出主流会话", async () => {
    await store.putConversation({ id: GENERAL_MAIN_STREAM_ID, isVideoContext: false, updatedAt: 20,
      messages: [{ role: "user", segmentId: "topic", content: "课程笔记" }] });
    await store.putConversation(chat);
    await store.putConversation({ ...chat, updatedAt: 30, messages: [...chat.messages, { role: "user", content: "继续" }] });
    await expect(loadRecentVideoChats()).resolves.toMatchObject([
      { id: chat.id, title: chat.title, contextTitle: chat.contextTitle, updatedAt: 30 }
    ]);
  });

  it("同一条主流中多个窗口交错追加的逻辑段独立显示、检索和引用", async () => {
    const messages = [
      { role: "user", content: "旧话题" },
      { role: "user", segmentId: "first", content: "第一讲", createdAt: 10 },
      { role: "user", segmentId: "second", content: "**第二讲**。补充说明", createdAt: 20 },
      { role: "assistant", segmentId: "second", content: "并行计算", createdAt: 30 },
      { role: "assistant", segmentId: "first", content: "内存管理", createdAt: 40 }
    ];
    await store.putConversation({ id: GENERAL_MAIN_STREAM_ID, updatedAt: 40, isVideoContext: false, messages });
    const { items } = await loadLibrary();
    expect(items.map(item => item.title)).toEqual(["第一讲", "第二讲。", "旧话题"]);
    await expect(searchLibrary(items, "补充说明")).resolves.toEqual([items[1]]);
    await expect(searchLibrary(items, "并行计算")).resolves.toEqual([items[1]]);
    const read = createLibraryReader();
    await expect(read(items[0])).resolves.toBe("用户\n第一讲\n\n助手\n内存管理");
    await expect(read(items[2])).resolves.toBe("用户\n旧话题");
  });

  it("收藏和专题保留视频来源，移除专题和收藏不删除原始笔记", async () => {
    await store.putRawTrack(video);
    await store.putNoteDraft(draft);
    await store.putConversation(chat);
    const { items } = await loadLibrary();
    const [lesson] = await searchLibrary(items, "虚拟内存");
    const [note] = await searchLibrary(items, "复习页表");
    await Promise.all([createTopic(" 课程 ", [lesson.id, lesson.id]), toggleFavorite(lesson)]);
    await store.clearVideoCache();
    await store.deleteConversations([chat.id]);
    const { items: retained, favorites, topics } = await loadLibrary();
    expect(favorites).toEqual([lesson.id]);
    expect(topics).toMatchObject([{ name: "课程", itemIds: [lesson.id] }]);
    expect(retained).toContainEqual({ ...lesson, available: false });
    await expect(readLibraryItem(lesson)).rejects.toThrow("本机没有可用字幕");
    await toggleFavorite(lesson);
    expect((await loadLibrary()).items).toHaveLength(2);
    await deleteTopic(topics[0].id);
    expect((await loadLibrary()).items.map(item => item.id)).toEqual([note.id]);
    await expect(readLibraryItem(note)).resolves.toBe(draft.markdown);
  });

  it("多窗口对同一专题的追加与移除按最新记录合并，删除原稿后无法读取旧内容", async () => {
    await store.putNoteDraft(draft);
    await store.putConversation(chat);
    const { items } = await loadLibrary();
    const [note, discussion] = items;
    await createTopic("学习", []);
    const { topics: [topic] } = await loadLibrary();
    await Promise.all([
      updateTopicItems(topic.id, [note.id], "add"),
      updateTopicItems(topic.id, [discussion.id], "add")
    ]);
    expect((await loadLibrary()).topics[0].itemIds.sort()).toEqual([note.id, discussion.id].sort());
    await updateTopicItems(topic.id, [discussion.id], "remove");
    await toggleFavorite(note);
    await store.deleteNoteDraft(draft.draftKey);
    await expect(readLibraryItem(note)).rejects.toThrow("资料已移除");
    expect(await loadLibrary()).toMatchObject({ topics: [{ itemIds: [] }], favorites: [], items: [discussion] });
  });

  it("页面元数据写入标题和封面，我的资料展示封面并在清空字幕缓存后保留收藏标题", async () => {
    await store.putRawTrack(video);
    const coverUrl = "https://i0.hdslb.com/bfs/archive/cover.jpg";
    await expect(store.updatePageMeta({ bvid, cid, title: "线性代数 第一讲", coverUrl })).resolves.toBe(true);
    const { items } = await loadLibrary();
    const target = items.find(item => item.id === "video:" + bvid + ":" + cid);
    expect(target).toMatchObject({ title: "线性代数 第一讲", coverUrl, metaMissing: false });
    await toggleFavorite(target!);
    await store.clearVideoCache();
    const { items: retained } = await loadLibrary();
    expect(retained).toContainEqual(expect.objectContaining({
      id: target!.id, title: "线性代数 第一讲", coverUrl, available: false
    }));
  });

  it("从 B 站视频信息中提取标题和 https 封面", () => {
    expect(parseBiliVideoSummary({
      code: 0,
      data: { title: "  标题  ", pic: "//i1.hdslb.com/bfs/archive/pic.png" }
    })).toEqual({ title: "标题", coverUrl: "https://i1.hdslb.com/bfs/archive/pic.png" });
    expect(parseBiliVideoSummary({ code: -404, data: { title: "标题" } })).toBeNull();
    expect(parseBiliVideoSummary({ code: 0, data: { title: "", pic: "https://i0.hdslb.com/a.jpg" } })).toBeNull();
  });

  it("YouTube 和课程的内部存储键不进入可见标题、链接和检索文本", async () => {
    await store.putRawTrack({ ...video, bvid: "ab_cdefghij", cid: "yt", site: "youtube" });
    await store.putRawTrack({ ...video, bvid: "cheese~1234" });
    const { items } = await loadLibrary();
    const [youtube] = await searchLibrary(items, "AB_CDEFGHIJ");
    const [course] = await searchLibrary(items, "ep1234");
    expect(youtube).toMatchObject({ title: "ab_cdefghij", url: "https://www.youtube.com/watch?v=ab_cdefghij" });
    expect(course.url).toBe("https://www.bilibili.com/cheese/play/ep1234");
    await expect(searchLibrary(items, "cheese~")).resolves.toEqual([]);
    await expect(searchLibrary(items, "yt~")).resolves.toEqual([]);
    await expect(readLibraryItem(youtube)).resolves.toContain("虚拟内存");
  });
});
