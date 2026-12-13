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
  const routes = [videoA, videoB];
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
      const video = routes.find(item => item.input === input);
      if (!video) throw new Error("找不到对应视频");
      return { type: "snapshot", clipKey: video.clipKey, snapshot: host.videos[video.clipKey] };
    }
  };
  const plugin = {
    finish: vi.fn(async () => {}),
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
  return { ...host, routes, commands, event, replay, launch, back, finish: plugin.finish };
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

it("获取模型列表时展示局域网提示，其他错误仍隐藏原文", async () => {
  const app = await webview();
  const { providerEditor } = await import("../../apps/android/src/pages/provider-editor.js");
  const item = { id: "demo", name: "Demo", baseUrl: "https://demo.local/v1", hasSavedKey: true };
  const { form } = providerEditor({
    kind: "ai", presets: [item], item, async save() {}, async remove() {}, cancel() {}
  });
  document.body.append(form);
  const button = form.querySelector<HTMLButtonElement>("[data-list]")!;
  const output = form.querySelector("output")!;
  const notice = "模型列表服务连接失败，请改用可信的公网 HTTPS 地址。";
  app.commands.listModels = async () => { throw Object.assign(new Error(notice), { code: "LOCAL_NETWORK" }); };
  button.click();
  await vi.waitFor(() => expect(output.textContent).toBe(notice));
  app.commands.listModels = async () => { throw new Error("private-response"); };
  button.click();
  await vi.waitFor(() => expect(output.textContent).toContain("手动填写模型 ID"));
  expect(output.textContent).not.toContain("private-response");
});

it("搜索受限后继续显示回答和局域网提示，切换视频后不带入提示", async () => {
  const app = await webview();
  const conversationId = generateConversationId();
  const requestId = "chat-1";
  app.videos.A!.activeTasks = [{ kind: "chat", conversationId, requestId, partialText: "正在回答" }];
  app.launch({ ...videoA, kind: "chat", conversationId });
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("正在回答"));
  const chat = { type: "chat" as const, clipKey: "A", requestId, conversationId };
  const notice = { type: "notice" as const, data: "搜索服务连接失败，请改用可信的公网 HTTPS 地址。", code: "LOCAL_NETWORK" };
  app.event({ ...chat, event: notice });
  app.event({ ...chat, event: { type: "token", data: "最终回答" } });
  app.event({ ...chat, event: { type: "done" } });
  expect(activePanel()?.textContent).toContain("最终回答");
  const alert = () => document.querySelector('#app > [role="alert"]:not([hidden])');
  expect(alert()?.textContent).toContain(notice.data);
  app.launch(videoB);
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("B 的字幕"));
  app.event({ ...chat, event: notice });
  expect(alert()).toBeNull();
});

async function openOlderChat() {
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
  return { app, conversationId };
}

it("从旧通知新建对话，重订阅默认会话保留草稿，切换会话不带入草稿", async () => {
  const { app } = await openOlderChat();
  const input = () => activePanel()!.querySelector<HTMLTextAreaElement>('[data-reader-action="chat-input"]')!;
  await vi.waitFor(() => expect(input().readOnly).toBe(false));
  activePanel()!.querySelector<HTMLButtonElement>('[data-reader-action="chat-new"]')!.click();
  input().value = "尚未发送的问题";
  input().dispatchEvent(new Event("input", { bubbles: true }));
  app.replay("A");
  expect(input().value).toBe("尚未发送的问题");
  expect(activePanel()?.querySelector(".chat-msg-assistant")).toBeNull();
  const next = generateConversationId();
  app.videos.A!.conversationId = next;
  app.replay("A");
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain(`回答 ${next}`));
  expect(input().value).toBe("");
  expect(app.tasks).toEqual([]);
});

it("冷启动通知打开指定对话，切至其他视频后重新订阅进度，不重复生成", async () => {
  const { app, conversationId } = await openOlderChat();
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
  app.launch(videoA);
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("A 的字幕"));
  app.back();
  expect(document.querySelector(".mobile-home:not([hidden])")).not.toBeNull();
  expect(app.tasks).toEqual([]);
  expect(app.cancelled).toEqual([]);
});

it("分享视频后切换分 P，重建时恢复当前分 P，返回直接结束分享页", async () => {
  const app = await webview();
  const page2 = { input: `${videoA.input}?p=2`, clipKey: "B" };
  app.routes.push(page2);
  const pages = [{ input: videoA.input, title: "上" }, { input: page2.input, title: "下" }];
  Object.assign(app.videos.A!, { pages });
  Object.assign(app.videos.B!, { pages });
  app.videos.A!.clip.pageIndex = 1;
  app.videos.B!.clip.pageIndex = 2;
  const selector = () => document.querySelector<HTMLSelectElement>('[aria-label="选择分 P"]')!;
  app.launch({ input: videoA.input });
  await vi.waitFor(() => expect(selector().value).toBe(videoA.input));
  selector().value = page2.input;
  selector().dispatchEvent(new Event("change"));
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("B 的字幕"));
  app.launch({ ...page2, kind: "overview", external: true });
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("B 的概览"));
  expect(selector().value).toBe(page2.input);
  app.back();
  expect(app.finish).toHaveBeenCalledOnce();
  expect(document.querySelector(".mobile-home")).toBeNull();
});

it("字幕受访问限制或请求失败时分别说明原因，不误报为无字幕", async () => {
  const app = await webview();
  const first = app.videos.A!;
  first.clip.subtitleBody = [];
  first.clip.subtitleFetchState = "empty";
  first.clip.noSubtitleReason = "bili-login-required";
  first.asrEligible = false;
  const second = app.videos.B!;
  second.clip.subtitleBody = [];
  second.clip.subtitleFetchState = "error";
  second.asrEligible = false;
  app.launch(videoA);
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("需要登录"));
  app.launch(videoB);
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("字幕加载失败"));
  first.clip.noSubtitleReason = "upower-exclusive";
  app.launch(videoA);
  await vi.waitFor(() => expect(activePanel()?.textContent).toContain("充电专属"));
  expect(app.tasks).toEqual([]);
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
