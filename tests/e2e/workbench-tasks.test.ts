import { describe, expect, it, vi } from "vitest";
import { beginAsrRecovery, chunkRecovery } from "../../apps/extension/src/asr/recovery.js";
import { BACKGROUND_BATCH_KEY, isBatchRequest } from "../../apps/extension/src/chat/background-batch-protocol.js";
import { resolveOffscreenPortContext } from "../../apps/extension/src/core/offscreen-port-context.js";
import { OFFSCREEN_PORT_ACK_FRAME } from "../../apps/extension/src/core/offscreen-port-protocol.js";
import type { BatchCheckpoint } from "../../apps/extension/src/entry/background-batch-queue.js";
import { createBatchHost } from "../../apps/extension/src/entry/offscreen-batch.js";
import { createOffscreenLifetime } from "../../apps/extension/src/entry/offscreen-lifecycle.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import type { SubtitleCacheMessage, SubtitleCacheResponse } from "../../apps/extension/src/shared/messaging-protocol.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { createSubtitleCacheHandler } from "../../apps/extension/src/subtitle/subtitle-cache-handler.js";
import { mountTasks } from "../../apps/extension/src/workbench/tasks.js";
import { createTaskBroker } from "../../apps/extension/src/workbench/tasks-broker.js";
import { PAGE_TASK_PORT, TASK_FEED_PORT } from "../../apps/extension/src/workbench/tasks-protocol.js";
import { publishPageTask } from "../../apps/extension/src/workbench/tasks-publisher.js";
import { installMinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { createFakeChromePort } from "../helpers/fake-chrome-port.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";

const video = {
  site: "bilibili", bvid: "BV1mAam6tEL8", cid: "12", title: "第二讲", durationSec: 90, pageIndex: 2, audioTrackId: ""
} as const;
const url = "https://www.bilibili.com/video/BV1mAam6tEL8/?p=2";

function setup() {
  const store = createSubtitleIdbStore({ indexedDB: createFakeIdbEnvironment().factory });
  const route = createSubtitleCacheHandler(store);
  let attach = createTaskBroker();
  const clients = new Set<ReturnType<typeof createFakeChromePort>>();
  function restart() {
    attach = createTaskBroker();
    for (const client of [...clients]) client.emitDisconnect();
  }
  const page = { id: "test-extension-id", tab: { id: 11, url }, frameId: 0, url };
  const getURL = (file: string) => "chrome-extension://" + page.id + "/" + file;
  const workbench = { id: page.id, tab: { id: 12 }, frameId: 0, url: getURL("workbench.html") };
  installMinimalChromeHost({
    replyStyle: "both", storage: true,
    replies: {
      "ensure-offscreen": { ok: true, ensured: true },
      "subtitle-cache": (msg: SubtitleCacheMessage) => new Promise<SubtitleCacheResponse>(resolve => route(msg, {}, resolve))
    }
  });
  const lifetime = createOffscreenLifetime({ closeSelf() {} });
  const host = createBatchHost(lifetime, {
    subtitleSlot: createSubtitleBodySlot(),
    loadLadder: async () => { throw new Error("不应调用模型"); }
  }, async () => { throw new Error("不应转写"); });
  host.setForeground(true);
  Object.assign(chrome.runtime, { getURL, connect({ name }: { name: string }) {
    if (name === PAGE_TASK_PORT || name === TASK_FEED_PORT) {
      const sender = name === PAGE_TASK_PORT ? page : workbench;
      const server = createFakeChromePort({ name, sender, onPostMessage: msg => port.emitMessage(msg) });
      const port = createFakeChromePort({ name, onPostMessage: msg => server.emitMessage(structuredClone(msg)) });
      clients.add(port);
      port.onDisconnect.addListener(() => clients.delete(port));
      port.disconnect.mockImplementation(() => {
        clients.delete(port);
        server.emitDisconnect();
      });
      server.disconnect.mockImplementation(() => port.emitDisconnect());
      queueMicrotask(() => attach(server));
      return port;
    }
    const server = createFakeChromePort({ name, onPostMessage: msg => port.emitMessage(msg) });
    const handle = host.connect(resolveOffscreenPortContext(server));
    const port = createFakeChromePort({ name, onPostMessage: msg => {
      if (!isBatchRequest(msg)) throw new Error("收到无效批量请求");
      handle(msg);
    } });
    queueMicrotask(() => port.emitMessage(OFFSCREEN_PORT_ACK_FRAME));
    return port;
  } });
  const activate = vi.fn();
  vi.stubGlobal("chrome", { ...chrome, tabs: { get: async () => page.tab, update: activate } });
  const root = document.createElement("main");
  const count = vi.fn();
  const open = vi.fn();
  let close: (() => void) | undefined;
  const mount = () => {
    close = mountTasks(root, count, open);
    return close;
  };
  const click = (label: string) => {
    const target = Array.from(root.querySelectorAll("button")).find(button => button.textContent === label);
    if (!target) throw new Error("缺少按钮 " + label);
    target.click();
  };
  return {
    count, root, workbench, page, activate, click, store, mount, open, restart, dispose() {
      close?.();
      lifetime.dispose();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  };
}

describe("桌面共享任务", () => {
  it.for([url, "https://www.youtube.com/watch?v=jNQXAC9IVRw", "chrome-extension://test-extension-id/side-panel.html?general=1"])(
    "在 %s 订阅任务，仅能切回仍在播放页的来源标签", async (viewer, { onTestFinished }) => {
      const { root, mount, workbench, page, activate, click, dispose } = setup();
      onTestFinished(dispose);
      workbench.url = viewer;
      mount();
      const task = publishPageTask("translation", video);
      await vi.waitFor(() => expect(root.textContent).toContain("返回视频"));
      click("返回视频");
      await vi.waitFor(() => expect(activate).toHaveBeenCalledWith(11, { active: true }));
      page.tab.url = "https://www.bilibili.com/";
      click("返回视频");
      await vi.waitFor(() => expect(root.textContent).toContain("无法切换到原视频"));
      expect(activate).toHaveBeenCalledTimes(1);
      task?.finish("completed");
    }
  );
  it("打开后接管观察，关闭再进保留页面任务，翻译与转写并发计数互不影响", async ({ onTestFinished }) => {
    const { count, root, mount, dispose } = setup();
    onTestFinished(dispose);
    const translation = publishPageTask("translation", video);
    translation?.progress(3, 9, 1);
    const close = mount();
    await vi.waitFor(() => expect(root.textContent).toContain("3 / 9 片 · 失败 1 片"));
    close();
    translation?.progress(5, 9, 1);
    mount();
    await vi.waitFor(() => expect(root.textContent).toContain("5 / 9 片"));
    const asr = publishPageTask("transcription", { ...video, title: "<b>未格式化</b>" });
    await vi.waitFor(() => expect(count).toHaveBeenLastCalledWith(2));
    expect(root.querySelector("b")).toBeNull();
    asr?.progress(2, 4, 0);
    expect(root.textContent).toContain("2 / 4 片");
    translation?.finish("partial");
    expect(count).toHaveBeenLastCalledWith(1);
    expect(root.textContent).toContain("部分完成");
    asr?.finish("completed");
    expect(count).toHaveBeenLastCalledWith(0);
    expect(root.textContent).toContain("已完成");
  });

  it("后台重启后重建进行中的任务和订阅，不重复计数", async ({ onTestFinished }) => {
    const { root, mount, count, restart, dispose } = setup();
    onTestFinished(dispose);
    mount();
    const task = publishPageTask("translation", video);
    await vi.waitFor(() => expect(count).toHaveBeenLastCalledWith(1));
    restart();
    task?.progress(2, 6, 0);
    await vi.waitFor(() => expect(root.textContent).toContain("2 / 6 片"));
    expect(count).toHaveBeenLastCalledWith(1);
    task?.finish("completed");
    expect(count).toHaveBeenLastCalledWith(0);
  });

  it.for([
    { frameId: 1 }, { frameId: 1, url }, { url: "https://www.bilibili.com/" }, { id: "other" },
    { tab: { id: 9, incognito: true } }
  ])("拒绝不受信任的任务订阅 %j", async (sender, { onTestFinished }) => {
    const { root, mount, workbench, dispose } = setup();
    onTestFinished(dispose);
    Object.assign(workbench, sender);
    mount();
    const task = publishPageTask("translation", video);
    await Promise.resolve();
    task?.progress(7, 10, 0);
    task?.finish("completed");
    expect(root.textContent).not.toContain("字幕翻译");
  });

  it("未完成的页面断点能跳回对应分 P，不展示远程桥接断点", async ({ onTestFinished }) => {
    const { root, mount, dispose } = setup();
    onTestFinished(dispose);
    const page = await beginAsrRecovery(video, false);
    await chunkRecovery.lookup(page.id, "a".repeat(64), 0, "b".repeat(64));
    await chunkRecovery.save(page.id, "a".repeat(64), 0, "b".repeat(64), { text: "已保存" });
    await page.finish(false);
    const bridge = await beginAsrRecovery({ ...video, cid: "11", title: "桥接视频", origin: "agent-bridge-remote" }, true);
    await chunkRecovery.lookup(bridge.id, "a".repeat(64), 0, "b".repeat(64));
    await bridge.finish(false);
    mount();
    await vi.waitFor(() => expect(root.textContent).toContain("已保存 1 片"));
    expect(root.querySelector("a")?.href).toBe(url + "&biliscript_reader=1");
    expect(root.textContent).not.toContain("桥接视频");
  });

  it("从已暂停的批次打开已存总结，继续、暂停、停止及移除均交给原队列执行", async ({ onTestFinished }) => {
    const { root, count, click, store, mount, open, dispose } = setup();
    onTestFinished(dispose);
    const part = { ...video, index: 1, aid: "591", duration: 90 };
    await store.putStoreMeta(BACKGROUND_BATCH_KEY, {
      id: "batch", parts: [part, { ...part, index: 2, cid: "13" }],
      items: [{ title: "已存", url, conversationId: "summary-1", outcome: "success" }],
      config: { prompt: "总结", skipNoSubtitle: true, existingSummaryPolicy: "skip" },
      remaining: [1], status: "paused", providerId: "sample", model: "sample", retry: false
    } satisfies BatchCheckpoint);
    mount();
    await vi.waitFor(() => expect(root.textContent).toContain("已暂停"));
    click("查看总结");
    expect(open).toHaveBeenCalledWith("summary-1");
    click("继续");
    await vi.waitFor(() => expect(root.textContent).toContain("进行中"));
    click("暂停");
    await vi.waitFor(() => expect(root.textContent).toContain("已暂停"));
    click("停止");
    expect(root.querySelector(".wb-task-confirm")).not.toBeNull();
    click("取消");
    expect(root.querySelector(".wb-task-confirm")).toBeNull();
    expect(root.textContent).toContain("已暂停");
    click("停止");
    click("确认停止");
    await vi.waitFor(() => expect(count).toHaveBeenLastCalledWith(0));
    expect(root.textContent).toContain("已停止");
    click("移除记录");
    await vi.waitFor(() => expect(root.querySelector("article")).toBeNull());
    expect(root.textContent).toContain("暂无任务");
    expect(await store.getStoreMeta(BACKGROUND_BATCH_KEY)).toBeNull();
  });
});
