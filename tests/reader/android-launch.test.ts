import { afterEach, expect, it, vi } from "vitest";
import { generateConversationId } from "@biliscript/core/ai/conversation";
import type { ReaderEvent } from "@biliscript/reader";
import type { ReaderLaunch } from "../../apps/android/src/plugins/reader";
import { memoryClient, roundTrip } from "../helpers/mobile-reader-client.js";

const capacitor = "../../apps/android/node_modules/@capacitor/core";
const videoA = { input: "https://www.bilibili.com/video/BV1abcdefghj/", clipKey: "A" };
const videoB = { input: "https://www.bilibili.com/video/BV1abcdefghk/", clipKey: "B" };

async function webview() {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const host = memoryClient();
  const listeners = new Map<string, (value?: unknown) => void>();
  const event = (value: ReaderEvent) => listeners.get("readerEvent")!(roundTrip(value));
  function replay(clipKey: string) {
    event({ type: "snapshot", clipKey, snapshot: host.videos[clipKey]! });
  }
  const commands = {
    ...host.client.host,
    getPreferences: () => ({ onboarded: true }),
    listHistory: () => [],
    open(input: string) {
      const video = [videoA, videoB].find(item => item.input === input);
      if (!video) throw new Error("找不到对应视频");
      return { type: "snapshot", clipKey: video.clipKey, snapshot: host.videos[video.clipKey] };
    }
  };
  const plugin = {
    async addListener(name: string, listener: (value?: unknown) => void) {
      listeners.set(name, listener);
    },
    async dispatch({ method, args }: { method: keyof typeof commands; args: unknown[] }) {
      return { value: await Reflect.apply(commands[method]!, commands, args) };
    },
    async bind({ clipKey }: { clipKey: string }) {
      if (clipKey) replay(clipKey);
    }
  };
  vi.doMock(capacitor, () => ({ registerPlugin: () => plugin }));
  await vi.importActual("../../apps/android/src/main.js");
  await vi.waitFor(() => expect(listeners.has("launch")).toBe(true));
  const launch = (value: ReaderLaunch) => listeners.get("launch")!(value);
  const back = () => listeners.get("back")!();
  return { ...host, commands, event, replay, launch, back };
}

afterEach(async () => {
  (await import("@biliscript/reader/host/session")).unbindReaderSession();
  vi.doUnmock(capacitor);
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function activePanel() {
  return document.querySelector('[role="tabpanel"]:not([hidden])');
}

it("冷启动通知打开指定对话，切至其他视频后重新订阅进度，不重复生成", async () => {
  const app = await webview();
  const conversationId = generateConversationId();
  app.videos.A!.conversationId = generateConversationId();
  app.commands.loadConversation = async id => ({
    id, kind: "chat", contextKey: "A", contextTitle: "视频 A", contextUrl: videoA.input,
    contextRef: app.videos.A!.clip, isVideoContext: true, createdAt: 1, updatedAt: 2, title: "提问",
    messages: [{ role: "user", content: "提问" }, { role: "assistant", content: `回答 ${id}` }]
  });
  app.launch({ ...videoA, kind: "chat", conversationId });
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain(`回答 ${conversationId}`));
  app.replay("A");
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain(`回答 ${conversationId}`));
  app.videos.B!.activeTasks = [{ kind: "overview", requestId: "B-1", partialText: "正在生成 B" }];
  app.launch({ ...videoB, kind: "overview" });
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("正在生成 B"));
  app.replay("A");
  expect(document.body.textContent).not.toContain(`回答 ${conversationId}`);
  app.videos.B!.activeTasks = [];
  app.videos.B!.overview!.summary = "完成的概览 B";
  app.replay("B");
  expect(activePanel()?.textContent).toContain("完成的概览 B");
  app.launch({ ...videoA, restored: true });
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("A 的字幕"));
  app.back();
  expect(document.querySelector(".mobile-home:not([hidden])")).not.toBeNull();
  expect(app.tasks).toEqual([]);
  expect(app.cancelled).toEqual([]);
});

it("无字幕视频可手动转写，通知恢复同一请求并在成稿后隐藏入口", async () => {
  const app = await webview();
  const video = app.videos.A!;
  video.clip.subtitleBody = [];
  video.asrEligible = false;
  const asr = () => activePanel()?.querySelector<HTMLButtonElement>('[data-reader-action="asr"]');
  app.launch({ input: videoA.input });
  await vi.waitFor(() => expect(asr()?.hidden).toBe(true));
  video.asrEligible = true;
  app.replay("A");
  expect(asr()?.hidden).toBe(false);
  asr()!.click();
  expect(app.tasks).toMatchObject([{ kind: "asr", clipKey: "A" }]);
  const { requestId } = app.tasks[0]!;
  video.activeTasks = [{ kind: "asr", requestId, progress: "已转写 2 个音频片段" }];
  app.launch({ ...videoA, kind: "asr" });
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("已转写 2 个音频片段"));
  expect(asr()?.textContent).toBe("停止转写");
  asr()!.click();
  expect(app.cancelled).toEqual([{ requestId, clipKey: "A" }]);
  app.event({ type: "asr-ready", clipKey: "A", requestId, subtitles: { body: [{ from: 1, to: 2, content: "转写成稿" }] } });
  expect(activePanel()?.textContent).toContain("转写成稿");
  expect(asr()?.hidden).toBe(true);
  expect(app.tasks).toHaveLength(1);
});

it("通知目标分 P 变化时回到首页并提示，不挂载其他视频", async () => {
  const app = await webview();
  app.launch({ ...videoA, clipKey: "B", kind: "overview" });
  await vi.waitFor(() => expect(document.querySelector('[role="alert"]:not([hidden])')?.textContent).toContain("分 P 已变更"));
  expect(document.querySelector(".mobile-reader")).toBeNull();
  expect(document.querySelector(".mobile-home:not([hidden])")).not.toBeNull();
});
