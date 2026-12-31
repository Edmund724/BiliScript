import { afterEach, describe, expect, it, vi } from "vitest";
import type { SubtitleCacheMessage, SubtitleCacheResponse } from "../../apps/extension/src/shared/messaging-protocol.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { createSubtitleCacheHandler } from "../../apps/extension/src/subtitle/subtitle-cache-handler.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import sample from "../fixtures/bilibili/part-search.json";

const { video } = sample;
const query = { type: "agent-bridge-bili-read", publicJson: true, query: { action: "collections", input: { source: "watchlater" } } };

async function fixture(background = "entry/background.js") {
  vi.resetModules();
  vi.useFakeTimers();
  const store = createSubtitleIdbStore({ indexedDB: createFakeIdbEnvironment().factory });
  const cache = createSubtitleCacheHandler(store);
  const listeners: Parameters<typeof chrome.runtime.onMessage.addListener>[0][] = [];
  const emit = (message: unknown, sender: chrome.runtime.MessageSender, reply: (result: unknown) => void) =>
    listeners.some(listener => listener(message, sender, reply) === true);
  const host = vi.fn(() => ({ ok: true, result: { code: 0, data: video } }));
  installMinimalChromeHost({
    replyStyle: "both", onConnect: true,
    replies: {
      "get-debug-log-gate": { ok: true },
      "offscreen-request-close": { ok: true },
      "agent-bridge-host-request": host,
      "subtitle-cache": (message: SubtitleCacheMessage) => new Promise<SubtitleCacheResponse>(resolve => cache(message, {}, resolve)),
      "agent-bridge-bili-read": (message: unknown) => new Promise((resolve, reject) => {
        const sender = { id: chrome.runtime.id, url: chrome.runtime.getURL(background) };
        if (!emit(message, sender, resolve)) reject(new Error("离屏页未接受后台读取请求"));
      })
    }
  });
  Object.assign(chrome, { offscreen: { createDocument: async () => {} } });
  Object.assign(chrome.runtime, {
    getURL: (path: string) => `chrome-extension://${chrome.runtime.id}/${path}`,
    onMessage: { addListener: (listener: typeof listeners[number]) => listeners.push(listener) }
  });
  const browser = vi.fn(async (input: RequestInfo | URL) => {
    const { pathname } = new URL(String(input));
    if (pathname.endsWith("/nav")) return Response.json({ code: 0, data: { isLogin: true, mid: 99 } });
    if (pathname.endsWith("/toview/web")) return Response.json({ code: 0, data: { list: [video] } });
    throw new Error(`意外浏览器请求 ${pathname}`);
  });
  vi.stubGlobal("fetch", browser);
  await import("../../apps/extension/src/entry/offscreen.js");
  const { createAgentBridgeCommandRouter } = await import("../../apps/extension/src/agent-bridge/command-router.js");
  const { createRuntimeAgentBridgeInvoker } = await import("../../apps/extension/src/agent-bridge/host-client.js");
  const { createPublicBiliAccess } = await import("../../apps/extension/src/agent-bridge/public-transport.js");
  const router = createAgentBridgeCommandRouter(createPublicBiliAccess(createRuntimeAgentBridgeInvoker().invokeHost));
  return { emit, router, browser, host, store };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("桥接后台与离屏页的 B 站读取", () => {
  it.each(["entry/background.js", "_generated_background_page.html"])("%s 读取稍后再看仅使用浏览器会话", async background => {
    const { router, host } = await fixture(background);
    await expect(router.execute("collections", { source: "watchlater" })).resolves.toMatchObject({
      items: [{ bvid: video.bvid }]
    });
    expect(host).not.toHaveBeenCalled();
  });

  it("公开目录经宿主机读取，参数错误保留分类且不发出请求", async () => {
    const { router, host, browser } = await fixture();
    await expect(router.execute("parts", { bvid: "bad" })).rejects.toMatchObject({ error_code: "INVALID_URL" });
    expect(host).not.toHaveBeenCalled();
    await expect(router.execute("parts", { bvid: video.bvid })).resolves.toMatchObject({ total: 5, totalDuration: 150 });
    expect(host).toHaveBeenCalledWith(expect.objectContaining({ command: "bili.publicJson" }));
    expect(browser).not.toHaveBeenCalled();
  });

  it("跨分 P 检索通过后台缓存读取字幕，命中后仅请求公开目录", async () => {
    const { router, store, browser, host } = await fixture();
    await store.putRawTrack({ bvid: video.bvid, cid: "11", trackKey: "id_1", items: sample.bodies["11"] });
    await expect(router.execute("search-parts", {
      bvid: video.bvid, keyword: sample.keyword, titleKeyword: "导论"
    })).resolves.toMatchObject({
      hits: [{ page: 1, content: "举个 ReLU 的例子。" }],
      coverage: { covered: 1, filtered: 4 }
    });
    expect(host).toHaveBeenCalledTimes(1);
    expect(browser).not.toHaveBeenCalled();
  });

  it("拒绝标签页、其他扩展、非后台扩展页与非只读命令", async () => {
    const { emit, browser, host } = await fixture();
    const reply = vi.fn();
    const id = chrome.runtime.id;
    expect(emit(query, { id, tab: { id: 1 } }, reply)).toBe(false);
    expect(emit(query, { id: "other" }, reply)).toBe(false);
    expect(emit(query, { id, url: chrome.runtime.getURL("side-panel.html") }, reply)).toBe(false);
    expect(emit({ ...query, query: { action: "transcribe", input: {} } }, { id }, reply)).toBe(false);
    expect(reply).not.toHaveBeenCalled();
    expect(host).not.toHaveBeenCalled();
    expect(browser).not.toHaveBeenCalled();
  });
});
