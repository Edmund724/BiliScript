import { afterEach, describe, expect, it, vi } from "vitest";
import { buildContextKey } from "@biliscript/core/ai/conversation";
import { type BatchSummaryConfig } from "@biliscript/core/ai/batch-summary";
import { BACKGROUND_BATCH_KEY, isBatchRequest, partKey } from "../../apps/extension/src/chat/background-batch-protocol.js";
import { resolveOffscreenPortContext } from "../../apps/extension/src/core/offscreen-port-context.js";
import { OFFSCREEN_PORT_ACK_FRAME } from "../../apps/extension/src/core/offscreen-port-protocol.js";
import { createBatchHost } from "../../apps/extension/src/entry/offscreen-batch.js";
import { createOffscreenLifetime } from "../../apps/extension/src/entry/offscreen-lifecycle.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import { createBackgroundBatchClient } from "../../apps/extension/src/reader/chat/background-batch-client.js";
import type { SubtitleCacheMessage, SubtitleCacheResponse } from "../../apps/extension/src/shared/messaging-protocol.js";
import { buildSubtitlePageId } from "../../apps/extension/src/subtitle/idb-leaf.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { createSubtitleCacheHandler } from "../../apps/extension/src/subtitle/subtitle-cache-handler.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { createFakeChromePort } from "../helpers/fake-chrome-port.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import sample from "../fixtures/bilibili/part-search.json";

const { video } = sample;
const invalid = "BV17x411w7KC";
const config: BatchSummaryConfig = {
  prompt: "请总结", existingSummaryPolicy: "skip", skipNoSubtitle: true
};
const override = { providerId: "chosen", model: "current" };
const success = (data: unknown) => Response.json({ code: 0, data });

function fixture(block?: (signal: AbortSignal) => Promise<Response>) {
  const store = createSubtitleIdbStore({ indexedDB: createFakeIdbEnvironment().factory });
  const route = createSubtitleCacheHandler(store);
  installMinimalChromeHost({
    storage: true, replyStyle: "both",
    replies: {
      "ensure-offscreen": { ok: true, ensured: true },
      "subtitle-cache": (msg: SubtitleCacheMessage) => new Promise<SubtitleCacheResponse>(resolve => route(msg, {}, resolve))
    }
  });
  const lifetime = createOffscreenLifetime({ closeSelf() {} });
  const host = createBatchHost(lifetime, {
    subtitleSlot: createSubtitleBodySlot(),
    loadLadder: async () => { throw new Error("本测试不应发送模型请求"); }
  }, async () => { throw new Error("不应启动转写"); });
  host.setForeground(true);
  const server = createFakeChromePort({ name: "background-batch", onPostMessage: msg => browser.emitMessage(msg) });
  const handle = host.connect(resolveOffscreenPortContext(server));
  const browser = createFakeChromePort({ name: "background-batch", onPostMessage: msg => {
    if (!isBatchRequest(msg)) throw new Error("收到无效批量请求");
    handle(msg);
  } });
  Object.assign(chrome.runtime, { connect() {
    queueMicrotask(() => browser.emitMessage(OFFSCREEN_PORT_ACK_FRAME));
    return browser;
  } });
  const client = createBackgroundBatchClient({
    getBatchVideo: () => null, model: () => ({ providerId: "default", model: "default" }),
    render() {}, notice() {}
  });
  const controller = new AbortController();
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/nav")) return success({ isLogin: true, mid: 99 });
    if (url.pathname.endsWith("/toview/web")) return success({ list: [video, { bvid: invalid, state: -1 }] });
    if (url.pathname === "/pugv/view/web/season" && url.searchParams.get("ep_id") === "12") {
      return success({
        title: "课程", user_status: { payed: 1 }, episodes: [
          { id: 11, aid: 501, cid: 601, title: "第一讲", duration: 10 },
          { id: 12, aid: 502, cid: 602, title: "第二讲", duration: 20 },
          { id: 13, aid: 503, cid: 603, title: "试看", duration: 30, is_preview: 1 },
          { id: 14, aid: 504, title: "未发布", duration: 40 }
        ]
      });
    }
    if (!url.pathname.endsWith("/view")) throw new Error("意外网络请求");
    if (url.searchParams.get("bvid") === video.bvid) return success(video);
    if (block && init.signal) return block(init.signal);
    return Response.json({ code: -404, message: "视频不存在" });
  });
  return { client, store, controller, signal: controller.signal, dispose: lifetime.dispose };
}

afterEach(() => vi.unstubAllGlobals());

describe("片单批量端口", () => {
  it("读取稍后再看，合并重复 BV 和分 P，隔离失效视频，按本次选定的模型与分 P 入队", async ({ onTestFinished }) => {
    const { client, store, signal, dispose } = fixture();
    onTestFinished(dispose);
    const page = await client.queryCollections({ source: "watchlater", includeInvalid: true }, signal);
    expect(page.items).toMatchObject([{ bvid: video.bvid }, { bvid: invalid, invalid: true }]);
    const selection = await client.loadSelection([...page.items.map(item => item.bvid), video.bvid], signal);
    expect(selection.failures).toMatchObject([{ bvid: invalid }]);
    expect(selection.parts).toHaveLength(5);
    expect(selection.parts[1]).toMatchObject({ pageIndex: 2, title: "AI 应用", videoTitle: video.title });
    await client.startSelection(config, selection.parts.slice(1, 2), override);
    expect(await store.getStoreMeta(BACKGROUND_BATCH_KEY)).toMatchObject({
      ...override, parts: [{ cid: "12", bvid: video.bvid }]
    });
  });

  it("按课时顺序入队，拒绝试看和缺少播放信息的课时", async ({ onTestFinished }) => {
    const { client, store, signal, dispose } = fixture();
    onTestFinished(dispose);
    const parts = await client.directory.loadDirectory({ kind: "cheese", epId: "12" }, signal);
    expect(parts).toMatchObject([
      { bvid: "cheese~11", cid: "601", title: "第一讲", pageIndex: 1 },
      { bvid: "cheese~12", cid: "602", title: "第二讲", pageIndex: 2 },
      { blocked: true }, { blocked: true }
    ]);
    await expect(client.startSelection(config, parts, override)).rejects.toThrow("目录已变更");
    await client.directory.onStartBackground(config, [parts[1]!, parts[0]!]);
    expect(await store.getStoreMeta(BACKGROUND_BATCH_KEY)).toMatchObject({
      parts: [{ bvid: "cheese~11", aid: "501" }, { bvid: "cheese~12", aid: "502" }]
    });
  });

  it("新目录使旧分 P 失效，总结和导出均拒绝旧选择", async ({ onTestFinished }) => {
    const { client, signal, dispose } = fixture();
    onTestFinished(dispose);
    const { parts } = await client.loadSelection([video.bvid], signal);
    await client.loadSelection([invalid], signal);
    await expect(client.startSelection(config, parts, override)).rejects.toThrow("目录已变更");
    await expect(client.exportSelection(parts.map(partKey), "md", signal)).rejects.toThrow("目录已变更");
  });

  it("取消在途目录仍可查询片单，取消的目录不会替换新选择", async ({ onTestFinished }) => {
    let start!: () => void;
    const fetching = new Promise<void>(resolve => { start = resolve; });
    const { client, controller, dispose } = fixture(signal => new Promise<Response>((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      start();
    }));
    onTestFinished(dispose);
    const request = client.loadSelection([invalid], controller.signal);
    await fetching;
    const next = new AbortController().signal;
    const page = client.queryCollections({ source: "watchlater" }, next);
    controller.abort();
    await expect(request).rejects.toMatchObject({ name: "AbortError" });
    expect((await page).items).toMatchObject([{ bvid: video.bvid }]);
    const { parts } = await client.loadSelection([video.bvid], next);
    await expect(client.startSelection(config, parts, override)).resolves.toBeUndefined();
  });

  it("分块还原长笔记，保留未写笔记的分 P 失败信息", async ({ onTestFinished }) => {
    const { client, store, signal, dispose } = fixture();
    onTestFinished(dispose);
    const { parts } = await client.loadSelection([video.bvid], signal);
    const part = parts[0]!;
    const markdown = "第一段\n" + "跨页笔记🌐\n".repeat(90000) + "末尾";
    await store.putNoteDraft({
      draftKey: buildSubtitlePageId(part.bvid, part.cid, "bilibili"), site: "bilibili",
      bvid: part.bvid, cid: part.cid, contextKey: buildContextKey(part), markdown, updatedAt: Date.now()
    });
    const { files, failures } = await client.exportSelection(parts.slice(0, 2).map(partKey), "notes", signal);
    expect(files).toHaveLength(1);
    expect(files[0]!.content.includes(markdown)).toBe(true);
    expect(failures).toMatchObject([{ bvid: part.bvid }]);
  });
});
