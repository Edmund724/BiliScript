import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildContextKey } from "@biliscript/core/ai/conversation";
import { exportCollectionParts } from "../../apps/extension/src/entry/offscreen-collection-export.js";
import { configureSubtitleCacheStoreForTests } from "../../apps/extension/src/subtitle/direct-store.js";
import { buildSubtitlePageId } from "../../apps/extension/src/subtitle/idb-leaf.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";

const one = { bvid: "BV1tQCjz9EE8", aid: "999", index: 1, cid: "100", title: "第一讲", pageIndex: 1, duration: 30 };
const two = { ...one, index: 2, cid: "200", pageIndex: 2, title: "第二讲" };
const missing = { ...one, index: 3, cid: "300", pageIndex: 3, title: "第三讲" };

function setup() {
  const store = createSubtitleIdbStore({ indexedDB: createFakeIdbEnvironment().factory });
  configureSubtitleCacheStoreForTests(store);
  return { store, signal: new AbortController().signal };
}

function installSubtitleGateway() {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    urls.push(url.hostname);
    if (url.pathname.startsWith("/x/tag/")) return Response.json({ code: 0, data: [] });
    if (url.pathname === "/x/web-interface/view") return Response.json({ code: 0, data: {
      bvid: one.bvid, title: "课程", cid: 100, aid: 999, pages: [
        { cid: 100, page: 1, duration: 30 }, { cid: 200, page: 2, duration: 30 }
      ]
    } });
    if (url.pathname.includes("/player/")) return Response.json({ code: 0, data: { login_mid: 1, subtitle: {
      subtitles: url.searchParams.get("cid") === "200" ?
        [{ id: 1, lan: "zh-CN", subtitle_url: "https://aisubtitle.hdslb.com/bfs/export.json" }] : []
    } } });
    if (url.pathname.includes("/dm/view")) return Response.json({ code: 0, data: { subtitle: { subtitles: [] } } });
    if (url.hostname === "aisubtitle.hdslb.com") return Response.json({ body: [{ from: 2, to: 8, content: "平台字幕" }] });
    throw new Error("非预期的外部请求");
  });
  return urls;
}

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("不应联网")));
});

afterEach(() => {
  configureSubtitleCacheStoreForTests(null);
  vi.unstubAllGlobals();
});

describe("片单批量导出", () => {
  it("按分 P 导出，优先保留短片段校对轨，隔离受限条目，文件名不包含目录", async () => {
    const { store, signal } = setup();
    await store.putRawTrack({ ...one, kind: "manual", trackKey: "id_manual-zh-test", items: [{ from: 1, to: 3, content: "已校对" }] });
    await store.putRawTrack({ ...one, kind: "asr", trackKey: "id_asr:test", items: [{ from: 1, to: 200, content: "自动识别" }] });
    await store.putRawTrack({ ...two, kind: "srt", trackKey: "id_srt-test", items: [{ from: 4, to: 8, content: "第二讲内容" }] });
    const result = await exportCollectionParts([
      { ...one, title: "../测试\\<标题>", duration: 600 }, { ...missing, blocked: true }, two
    ], "srt", signal);
    expect(result.files).toHaveLength(2);
    expect(result.files[0]?.name).not.toMatch(/[\\/<>]|\.\./);
    expect(result.files[0]?.content).toContain("已校对");
    expect(result.files[0]?.content).not.toContain("自动识别");
    expect(result.files[1]?.content).toContain("00:00:04,000 --> 00:00:08,000\n第二讲内容");
    expect(result.failures).toEqual([{ bvid: one.bvid, reason: expect.stringContaining("第三讲") }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("缓存未命中只请求平台字幕，无字幕时跳过且不转写", async () => {
    const { signal } = setup();
    const urls = installSubtitleGateway();
    const result = await exportCollectionParts([one, two], "vtt", signal);
    expect(result.files).toEqual([{ name: expect.stringContaining("P2"), content: "WEBVTT\n\n00:00:02.000 --> 00:00:08.000\n平台字幕" }]);
    expect(result.failures).toEqual([{ bvid: one.bvid, reason: expect.stringContaining("没有本地或平台字幕") }]);
    expect(new Set(urls)).toEqual(new Set(["api.bilibili.com", "aisubtitle.hdslb.com"]));
  });

  it("合并已存草稿、成稿和最近完成的总结，不混入问答、思考或已停止的结果", async () => {
    const { store, signal } = setup();
    await store.putNoteDraft({
      draftKey: buildSubtitlePageId(one.bvid, one.cid), site: "bilibili", bvid: one.bvid, cid: one.cid,
      contextKey: buildContextKey(one), markdown: "我的草稿", updatedAt: 123
    });
    await store.putConversation({
      id: "conv_export", contextKey: buildContextKey(two), isVideoContext: true, kind: "chat", updatedAt: 124,
      messages: [
        { role: "user", content: "总结" },
        { role: "assistant", turnKind: "player-ai", content: "旧总结" },
        { role: "assistant", turnKind: "player-ai", content: "<think>隐私</think>新总结" },
        { role: "assistant", turnKind: "player-ai", content: "未完成", stopped: true },
        { role: "assistant", turnKind: "video-note", content: "成稿正文" },
        { role: "assistant", turnKind: "user", content: "普通问答" }
      ]
    });
    const result = await exportCollectionParts([one, missing, two], "notes", signal);
    expect(result.files).toHaveLength(1);
    const md = result.files[0]?.content;
    expect(md).toContain("](#part-2)");
    expect(md).toContain("https://www.bilibili.com/video/" + two.bvid + "/?p=2");
    expect(md).toMatch(/我的草稿[^]*成稿正文[^]*新总结/);
    expect(md).not.toMatch(/隐私|未完成|旧总结|普通问答|第三讲/);
    expect(result.failures).toEqual([{ bvid: one.bvid, reason: expect.stringContaining("第三讲") }]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("Markdown 字幕按实际分 P 跳转，并转义原文中的链接标记", async () => {
    const { store, signal } = setup();
    await store.putRawTrack({ ...two, trackKey: "id_test", items: [{ from: 3, to: 6, content: "[片段](abc)<img>" }] });
    const { files } = await exportCollectionParts([two], "md", signal);
    expect(files[0]?.name).toMatch(/\.md$/);
    expect(files[0]?.content).toContain("?p=2&t=3");
    expect(files[0]?.content).toContain("\\[片段\\](abc)&lt;img&gt;");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("纯文本使用本地记住的轨道并附带时间，不自动选择更新的其他语言", async () => {
    const { store, signal } = setup();
    await store.putRawTrack({ ...one, trackKey: "id_zh", items: [{ from: 1, to: 3, content: "中文" }] });
    await store.putRawTrack({ ...one, trackKey: "id_en", items: [{ from: 1, to: 3, content: "English" }] });
    await store.rememberTrack(one.bvid, one.cid, "zh");
    const { files } = await exportCollectionParts([one], "txt", signal);
    expect(files[0]?.content).toMatch(/^0?0:01 中文$/);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("取消请求终止整批，不把取消记为单项失败", async () => {
    setup();
    const cancel = new DOMException("用户取消", "AbortError");
    await expect(exportCollectionParts([one, two], "txt", AbortSignal.abort(cancel))).rejects.toBe(cancel);
    expect(fetch).not.toHaveBeenCalled();
  });
});
