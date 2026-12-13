import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateConversationId } from "@biliscript/core/ai/conversation";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import { encodeVideoStorageBvid } from "@biliscript/core/shared/site";
import { memoryClient, roundTrip, snapshot } from "../helpers/mobile-reader-client.js";

function node<T extends HTMLElement = HTMLElement>(selector: string): T {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`找不到 ${selector}。${document.body.textContent}`);
  return el;
}

function action(name: string): HTMLElement {
  return node(`[data-reader-action="${name}"]`);
}

function typeText(selector: string, value: string): void {
  const input = node<HTMLInputElement | HTMLTextAreaElement>(selector);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function expectNoDesktopControls(): void {
  expect(document.querySelector([
    "#biliscript-reading-resize-handle", "#biliscript-reading-detach-btn",
    "#biliscript-reading-explain-pop", "#biliscript-reading-chat-screenshot-btn",
    "#biliscript-reading-chat-mcp-section", "#biliscript-reading-chat-live-status",
    "#biliscript-watchlater-remove-btn", "#enableWatchLaterRemoveButton",
    "#biliscript-reading-chat-batch-btn", "#biliscript-reading-chat-batch-popover",
    "[data-shortcut]", "[aria-keyshortcuts]", "kbd", "[title*='Enter']",
    "[id*='offline-asr']", "[id*='command-palette']", "[id*='host-permission']",
    "[id*='agent-bridge']", "[id*='split-layout']", "[id*='video-frame']"
  ].join(","))).toBeNull();
  expect(document.body.textContent).not.toMatch(/SenseVoice|本地 Agent|MCP|分栏|快捷键|框选截图|多时间点抽帧/i);
}

describe("移动端阅读面板的 JSON 宿主", () => {
  let reader: typeof import("@biliscript/reader");
  beforeEach(async () => {
    vi.stubGlobal("chrome", undefined);
    reader = await import("@biliscript/reader");
  });
  afterEach(() => {
    reader.unbindReaderSession();
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  });

  it("章节和选中字幕向外部播放器传递分 P、秒数，并可搜索、高亮和分享金句", async () => {
    const host = memoryClient();
    reader.mountReader(document.body, host.client, "A");
    expect(node('[aria-label="概览"]').textContent).toContain("A 的概览");
    node(".biliscript-reading-ov-chapter .biliscript-reader-jump").click();
    node("#biliscript-reading-tab-subtitle").click();
    typeText('[aria-label="搜索字幕"]', "字幕");
    expect(node("mark.search-current").textContent).toBe("字幕");
    node(".biliscript-reading-item").click();
    expect(action("seek").textContent).toBe("在 B 站跳播此处");
    action("seek").click();
    expect(host.targets).toEqual([
      { clipKey: "A", pageIndex: 3, seconds: 4 },
      { clipKey: "A", pageIndex: 3, seconds: 8.5 }
    ]);
    action("highlight").click();
    expect(host.videos.A!.highlights).toMatchObject([{ text: "A 的字幕", subtitleIndex: 0 }]);
    action("quote").click();
    expect(node('[role="dialog"][aria-label="分享金句卡片"]').textContent).toContain("A 的字幕");
    node('[data-action="close"]').click();
    action("export-subtitles").click();
    await vi.waitFor(() => expect(host.exports).toMatchObject([{ kind: "subtitles", text: expect.stringContaining("A 的字幕") }]));
    expectNoDesktopControls();
  });

  it("原生章节按毫秒跳播、复制或定位字幕，定位后沿用选中字幕的起点", async () => {
    const { mountReader } = await import("@biliscript/reader/reader/mount");
    const host = memoryClient();
    const video = host.videos.A!;
    video.overview = null;
    video.clip.chapters = [{ title: "第二节", from: 8.625, to: 12 }];
    video.clip.subtitleBody = [
      { from: 0, to: 8.5, content: "前文" },
      { from: 8.5, to: 12, content: "正文" }
    ];
    video.highlights = [{ source: "subtitle", subtitleIndex: 1, from: 8.5, text: "正文", id: "mark", createdAt: 1 }];
    const copied: number[] = [];
    mountReader(document.body, host.client, "A", {
      openSettings() {},
      async copyTimestamp(seconds) { copied.push(seconds); }
    });
    node(".biliscript-reading-ov-chapter").click();
    expect(host.targets).toEqual([{ clipKey: "A", pageIndex: 3, seconds: 8.625 }]);
    node('[data-overview-action="copy-timestamp"]').click();
    const scroll = vi.fn();
    node('.biliscript-reading-item[data-index="1"]').scrollIntoView = scroll;
    node('[data-overview-action="reveal"]').click();
    expect(scroll).toHaveBeenCalledOnce();
    expect(node('[aria-label="字幕"]').hidden).toBe(false);
    expect(node(".biliscript-reading-item.is-active").textContent).toContain("正文");
    expect(node("[data-reader-selection]").hidden).toBe(false);
    expect(action("highlight").getAttribute("aria-pressed")).toBe("true");
    action("copy-timestamp").click();
    action("seek").click();
    expect(copied).toEqual([8.625, 8.5]);
    expect(host.targets.slice(1)).toEqual([{ clipKey: "A", pageIndex: 3, seconds: 8.5 }]);
    expect(host.tasks).toHaveLength(0);
  });

  it("对话增量与笔记保存、服务商编辑可脱离扩展运行", async () => {
    const host = memoryClient();
    reader.mountReader(document.body, host.client, "A");
    node("#biliscript-reading-tab-chat").click();
    typeText('[data-reader-action="chat-input"]', "主题是什么？");
    action("chat-send").click();
    await vi.waitFor(() => expect(host.tasks).toMatchObject([{ kind: "chat", clipKey: "A" }]));
    const task = host.tasks.find(task => task.kind === "chat")!;
    const chat = { type: "chat", clipKey: task.clipKey, requestId: task.requestId, conversationId: task.conversationId } as const;
    host.emit({ ...chat, event: { type: "token", data: "分段回答" } });
    host.emit({ ...chat, event: { type: "done" } });
    await vi.waitFor(() => expect(node('[aria-label="AI 对话"]').textContent).toContain("分段回答"));
    action("notes").click();
    expect(node<HTMLTextAreaElement>('[data-reader-action="note-input"]').value).toBe("A 的笔记");
    typeText('[data-reader-action="note-input"]', "新的草稿");
    action("note-save").click();
    await vi.waitFor(() => expect(host.videos.A!.noteDraft).toContain("新的草稿"));
    action("note-export").click();
    await vi.waitFor(() => expect(host.exports).toMatchObject([{ kind: "note", markdown: expect.stringContaining("新的草稿") }]));
    node('[aria-label="关闭笔记"]').click();
    action("settings").click();
    const add = '[data-reader-action="provider-add"][data-provider-kind="ai"]';
    await vi.waitFor(() => expect(node<HTMLButtonElement>(add).disabled).toBe(false));
    node("#autoGenerateOverview").click();
    await vi.waitFor(() => expect(host.settings.autoGenerateOverview).toBe(false));
    node(add).click();
    await vi.waitFor(() => expect(node(".provider-editor-dialog").isConnected).toBe(true));
    expectNoDesktopControls();
  });

  it("双语流、云转写和概览按请求隔离，显式取消才通知宿主", () => {
    const host = memoryClient();
    reader.mountReader(document.body, host.client, "A");
    node("#biliscript-reading-tab-subtitle").click();
    action("translation").click();
    const translation = { clipKey: "A", requestId: host.tasks[0]!.requestId };
    const items = [{ from: 8.5, to: 12, content: "A translated" }];
    host.emit({ ...translation, type: "translation-delta", startIndex: 0, items });
    expect(node(".biliscript-reading-subtext").textContent).toBe("A translated");
    host.emit({ ...translation, type: "translation-ready", subtitles: { body: items } });
    action("asr").click();
    const asr = { clipKey: "A", requestId: host.tasks[1]!.requestId };
    host.emit({ ...asr, type: "progress", message: "转写中 42%" });
    expect(document.body.textContent).toContain("转写中 42%");
    host.emit({ ...asr, type: "asr-ready", subtitles: { body: [{ from: 2, to: 4, content: "新转写" }] } });
    expect(node(".biliscript-reading-item").textContent).toContain("新转写");
    expect(document.querySelector(".biliscript-reading-subtext")).toBeNull();
    node("#biliscript-reading-tab-overview").click();
    node('[data-overview-action="refresh"]').click();
    const overview = { clipKey: "A", requestId: host.tasks[2]!.requestId };
    host.emit({ ...overview, type: "overview-delta", text: "生成中的摘要" });
    expect(document.body.textContent).toContain("生成中的摘要");
    node('[data-overview-action="cancel"]').click();
    expect(host.cancelled).toEqual([overview]);
    host.emit({ ...overview, type: "cancelled" });
    host.emit({ ...overview, type: "overview-delta", text: "过期增量" });
    expect(document.body.textContent).not.toContain("过期增量");
  });

  it("同片重试转写时撤下上次错误，迟到的失败不影响新字幕", () => {
    const host = memoryClient();
    host.videos.A!.clip.subtitleBody = [];
    host.videos.A!.asrEligible = true;
    reader.mountReader(document.body, host.client, "A");
    node("#biliscript-reading-tab-subtitle").click();
    action("asr").click();
    const failure = { type: "failed", clipKey: "A", requestId: host.tasks[0]!.requestId, error: "语音转写服务拒绝了请求" } as const;
    host.emit(failure);
    const alert = node('[aria-label="文摘面板"] > [role="alert"]');
    expect(alert.hidden).toBe(false);
    expect(alert.textContent).toBe(failure.error);
    action("asr").click();
    expect(alert.hidden).toBe(true);
    host.emit(failure);
    host.emit({ type: "asr-ready", clipKey: "A", requestId: host.tasks[1]!.requestId,
      subtitles: { body: [{ from: 0, to: 2, content: "重试成稿" }] } });
    expect(node(".biliscript-reading-item").textContent).toContain("重试成稿");
    expect(alert.hidden).toBe(true);
  });

  it("转写重试和成功都保留后来出现的同文案概览错误", () => {
    const host = memoryClient();
    reader.mountReader(document.body, host.client, "A");
    node("#biliscript-reading-tab-subtitle").click();
    action("asr").click();
    const failure = { type: "failed", clipKey: "A", error: "服务拒绝了请求" } as const;
    host.emit({ ...failure, requestId: host.tasks[0]!.requestId });
    node("#biliscript-reading-tab-overview").click();
    node('[data-overview-action="refresh"]').click();
    host.emit({ ...failure, requestId: host.tasks[1]!.requestId });
    node("#biliscript-reading-tab-subtitle").click();
    action("asr").click();
    const alert = node('[aria-label="文摘面板"] > [role="alert"]');
    expect(alert.hidden).toBe(false);
    host.emit({ type: "asr-ready", clipKey: "A", requestId: host.tasks[2]!.requestId,
      subtitles: { body: [{ from: 0, to: 2, content: "重试成稿" }] } });
    expect(alert.hidden).toBe(false);
    expect(alert.textContent).toBe(failure.error);
  });

  it("概览增量展示摘要，费用确认仅重试一次生成", async () => {
    const host = memoryClient();
    host.videos.A!.overview = null;
    reader.mountReader(document.body, host.client, "A");
    node('[data-overview-action="generate"]').click();
    const requestId = host.tasks[0]!.requestId;
    host.emit({ type: "failed", requestId, clipKey: "A", error: "费用确认：字幕较长" });
    node(".confirm-dialog-confirm").click();
    await vi.waitFor(() => expect(host.tasks[1]).toMatchObject({ kind: "overview", costConfirmed: true }));
    const retry = { clipKey: "A", requestId: host.tasks[1]!.requestId };
    expect(retry.requestId).not.toBe(requestId);
    host.emit({ ...retry, type: "overview-delta", text: "新摘" });
    expect(node('[aria-label="概览"]').textContent).toContain("新摘");
    host.emit({ ...retry, type: "overview-delta", text: "要" });
    expect(node('[aria-label="概览"]').textContent).toContain("新摘要");
    host.emit({ ...retry, type: "cancelled" });
    node('[data-overview-action="generate"]').click();
    expect(host.tasks[2]).toMatchObject({ costConfirmed: false });
  });

  it("对话按本次费用确认重试，设置即时生效，回答追加至现有草稿", async () => {
    const host = memoryClient();
    reader.mountReader(document.body, host.client, "A");
    node("#biliscript-reading-tab-chat").click();
    const thinking = node<HTMLSelectElement>('[aria-label="思考强度"]');
    await vi.waitFor(() => expect(thinking.disabled).toBe(false));
    thinking.value = "high";
    thinking.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(thinking.disabled).toBe(false));
    node('[aria-label="联网搜索"]').click();
    await vi.waitFor(() => expect(thinking.disabled).toBe(false));
    expect(host.settings).toMatchObject({ aiThinkingLevel: "high", webSearchEnabled: false });
    typeText('[data-reader-action="chat-input"]', "分析");
    action("chat-send").click();
    host.emit({ type: "failed", requestId: host.tasks[0]!.requestId, clipKey: "A", error: "费用确认：输入较长" });
    node(".confirm-dialog-confirm").click();
    await vi.waitFor(() => expect(host.tasks[1]).toMatchObject({
      kind: "chat", costConfirmed: true, messages: [{ role: "user", content: "分析" }]
    }));
    const task = host.tasks.slice(1).find(item => item.kind === "chat")!;
    const chat = { type: "chat", requestId: task.requestId, conversationId: task.conversationId, clipKey: "A" } as const;
    host.emit({ ...chat, event: { type: "reasoning", data: "分析原文" } });
    host.emit({ ...chat, event: { type: "token", data: "分析结果" } });
    host.emit({ ...chat, event: { type: "done" } });
    node('[aria-label="追加至笔记"]').click();
    await vi.waitFor(() => expect(host.videos.A!.noteDraft).toBe("A 的笔记\n\n分析结果"));
    action("notes").click();
    expect(node<HTMLTextAreaElement>('[data-reader-action="note-input"]').value).toBe(host.videos.A!.noteDraft);
  });

  const user = { role: "user", content: "第一问" } as const;
  const assistant = { role: "assistant", content: "回答完整", thinking: "思考" } as const;
  it.each([
    { phase: "原生已写入回答", messages: [user, assistant] },
    { phase: "原生仍在生成", messages: [user] }
  ])("恢复时$phase，下一轮仅携带一份完整回答", async ({ messages }) => {
    const host = memoryClient();
    const id = generateConversationId();
    const chat = { type: "chat", requestId: "chat-1", conversationId: id, clipKey: "A" } as const;
    const video = host.videos.A!;
    video.conversationId = id;
    video.activeTasks = [{
      kind: "chat", requestId: chat.requestId, conversationId: id, partialText: "回答", partialThinking: "思考"
    }];
    host.client.host.loadConversation = async () => ({
      id, kind: "chat", contextKey: "A", contextTitle: "视频 A", contextUrl: "", contextRef: video.clip,
      isVideoContext: true, createdAt: 1, updatedAt: 2, title: "第一问",
      messages
    });
    reader.mountReader(document.body, host.client, "A");
    node("#biliscript-reading-tab-chat").click();
    host.emit({ ...chat, event: { type: "token", data: "完整" } });
    host.emit({ ...chat, event: { type: "done" } });
    await vi.waitFor(() => expect(node<HTMLButtonElement>('[data-reader-action="chat-new"]').disabled).toBe(false));
    expect(document.querySelectorAll(".chat-msg-assistant")).toHaveLength(1);
    typeText('[data-reader-action="chat-input"]', "追问");
    action("chat-send").click();
    expect(host.tasks[0]).toMatchObject({
      kind: "chat", conversationId: id, messages: [user, assistant, { role: "user", content: "追问" }]
    });
    action("chat-send").click();
    expect(host.cancelled).toEqual([{ clipKey: "A", requestId: host.tasks[0]!.requestId }]);
  });

  it("回到前台保留未发送问题，发送后再次回放快照不恢复旧问题", () => {
    const host = memoryClient();
    reader.mountReader(document.body, host.client, "A");
    node("#biliscript-reading-tab-chat").click();
    const input = '[data-reader-action="chat-input"]';
    const event = { type: "snapshot", clipKey: "A", snapshot: host.videos.A! } as const;
    typeText(input, "第一段\n请解释第二段");
    host.emit(event);
    expect(node<HTMLTextAreaElement>(input).value).toBe("第一段\n请解释第二段");
    expect(host.tasks).toHaveLength(0);
    action("chat-send").click();
    expect(host.tasks[0]).toMatchObject({ messages: [{ role: "user", content: "第一段\n请解释第二段" }] });
    host.emit(event);
    expect(node<HTMLTextAreaElement>(input).value).toBe("");
  });

  it("同一对话重订阅保留追问，切换对话或视频不带入草稿", async () => {
    const host = memoryClient();
    const video = host.videos.A!;
    video.conversationId = generateConversationId();
    host.client.host.loadConversation = async id => ({
      id, kind: "chat", contextKey: "A", contextTitle: "视频 A", contextUrl: "", contextRef: video.clip,
      isVideoContext: true, createdAt: 1, updatedAt: 2, title: "第一问", messages: [user, assistant]
    });
    reader.mountReader(document.body, host.client, "A");
    node("#biliscript-reading-tab-chat").click();
    const input = '[data-reader-action="chat-input"]';
    await vi.waitFor(() => expect(node<HTMLTextAreaElement>(input).readOnly).toBe(false));
    typeText(input, "继续追问");
    host.emit({ type: "snapshot", clipKey: "A", snapshot: video });
    await vi.waitFor(() => expect(node<HTMLTextAreaElement>(input).readOnly).toBe(false));
    expect(node<HTMLTextAreaElement>(input).value).toBe("继续追问");
    video.conversationId = generateConversationId();
    host.emit({ type: "snapshot", clipKey: "A", snapshot: video });
    await vi.waitFor(() => expect(node<HTMLTextAreaElement>(input).readOnly).toBe(false));
    expect(node<HTMLTextAreaElement>(input).value).toBe("");
    action("chat-new").click();
    typeText(input, "新对话草稿");
    host.emit({ type: "snapshot", clipKey: "A", snapshot: video });
    expect(node<HTMLTextAreaElement>(input).value).toBe("新对话草稿");
    expect(document.querySelector(".chat-msg-assistant")).toBeNull();
    const previous = video.conversationId;
    host.client.host.listConversations = async () => [{
      id: previous, kind: "chat", contextKey: "A", contextTitle: "视频 A", contextUrl: "", contextRef: video.clip,
      isVideoContext: true, createdAt: 1, updatedAt: 2, title: "第一问", messageCount: 2, hasImages: false
    }];
    action("chat-history").click();
    const open = await vi.waitFor(() => node(".chat-history-open"));
    open.click();
    host.emit({ type: "snapshot", clipKey: "A", snapshot: video });
    expect(node<HTMLTextAreaElement>(input).value).toBe("新对话草稿");
    expect(document.querySelector(".chat-msg-assistant")).toBeNull();
    reader.mountReader(document.body, host.client, "B");
    expect(node<HTMLTextAreaElement>(input).value).toBe("");
  });

  it("字幕下载按指定轨道、语言和日期导出，即使面板隐藏双语", async () => {
    const host = memoryClient();
    const video = host.videos.A!;
    video.clip.selectedSubtitleLang = "zh";
    video.clip.uploadDate = "2026-12-13";
    video.secondary = { language: "en", body: [{ from: 8, to: 13, content: "English" }] };
    host.settings.downloadFormat = "vtt-secondary";
    reader.mountReader(document.body, host.client, "A");
    action("export-subtitles").click();
    await vi.waitFor(() => expect(host.exports).toHaveLength(1));
    expect(host.exports[0]).toMatchObject({
      format: "vtt-secondary", fileName: "2026-12-13-视频 A.en.vtt",
      text: "WEBVTT\n\n00:00:08.000 --> 00:00:13.000\nEnglish"
    });
    host.emit({ type: "settings", clipKey: "A", changes: {
      downloadFormat: "txt-bilingual", includeDateInFilename: false, includeTimestampInBody: false
    } });
    action("export-subtitles").click();
    await vi.waitFor(() => expect(host.exports).toHaveLength(2));
    expect(host.exports[1]).toMatchObject({
      format: "txt-bilingual", fileName: "视频 A.zh+en.txt", text: "A 的字幕\n  English"
    });
    host.emit({ type: "settings", clipKey: "A", changes: { downloadFormat: "srt", bilingualSubtitles: true } });
    action("export-subtitles").click();
    await vi.waitFor(() => expect(host.exports).toHaveLength(3));
    expect(host.exports[2]).toMatchObject({ format: "srt", text: expect.not.stringContaining("English") });
  });

  it("缺少视频标题时不向界面和字幕文件名暴露内部键", async () => {
    const host = memoryClient();
    const key = "youtube:escaped_key";
    host.videos[key] = snapshot("示例");
    delete host.videos[key]!.clip.title;
    reader.mountReader(document.body, host.client, key);
    action("export-subtitles").click();
    await vi.waitFor(() => expect(host.exports).toHaveLength(1));
    expect(document.body.textContent).not.toContain(key);
    expect(host.exports[0]!.fileName).not.toContain("escaped_key");
  });

  it("无标题的 YouTube 字幕文件名使用原始视频 ID", async () => {
    const host = memoryClient();
    const clip = host.videos.A!.clip;
    delete clip.title;
    clip.site = "youtube";
    clip.bvid = encodeVideoStorageBvid("youtube", "abc_def-123");
    reader.mountReader(document.body, host.client, "A");
    action("export-subtitles").click();
    await vi.waitFor(() => expect(host.exports).toHaveLength(1));
    expect(host.exports[0]!.fileName).toContain("abc_def-123.");
  });

  it("笔记模板读取当前高亮、转写字幕和重新生成的概览", async () => {
    const host = memoryClient();
    host.settings.noteExportTemplate = "{{notes}}\n{{subtitles}}\n{{summary}}";
    reader.mountReader(document.body, host.client, "A");
    node(".biliscript-reading-item").click();
    action("highlight").click();
    await vi.waitFor(() => expect(action("highlight").getAttribute("aria-pressed")).toBe("true"));
    action("asr").click();
    host.emit({ type: "asr-ready", requestId: host.tasks[0]!.requestId, clipKey: "A",
      subtitles: { body: [{ from: 4, to: 7, content: "最新转写" }] } });
    node('[data-overview-action="refresh"]').click();
    host.emit({ type: "overview-ready", requestId: host.tasks[1]!.requestId, clipKey: "A",
      analysis: { ...host.videos.A!.overview!, summary: "最新摘要" } });
    action("notes").click();
    action("note-export").click();
    await vi.waitFor(() => expect(host.exports).toHaveLength(1));
    expect(host.exports[0]).toMatchObject({ markdown: expect.stringMatching(/A 的字幕[\s\S]*最新转写[\s\S]*最新摘要/) });
  });

  it.each([{ type: "failed", error: "翻译失败" }, { type: "cancelled" }] as const)(
    "翻译 $type 后清除残缺副轨，允许重新请求",
    terminal => {
      const host = memoryClient();
      reader.mountReader(document.body, host.client, "A");
      action("translation").click();
      const id = { clipKey: "A", requestId: host.tasks[0]!.requestId };
      host.emit({ ...id, type: "translation-delta", startIndex: 0, items: [{ from: 8, to: 12, content: "未完成" }] });
      host.emit({ ...id, ...terminal });
      expect(document.querySelector(".biliscript-reading-subtext")).toBeNull();
      action("translation").click();
      expect(host.tasks[1]?.kind).toBe("translation");
      expect(host.tasks[1]?.requestId).not.toBe(id.requestId);
    }
  );

  it("宿主不回推设置时，后续概览使用已保存的栏目", async () => {
    const host = memoryClient();
    reader.mountReader(document.body, host.client, "A");
    action("settings").click();
    const quotes = await vi.waitFor(() => node<HTMLInputElement>("#overviewAiQuotes"));
    quotes.click();
    await vi.waitFor(() => expect(quotes.disabled).toBe(false));
    action("settings").click();
    node('[data-overview-action="refresh"]').click();
    expect(host.tasks[0]).toMatchObject({ kind: "overview", sections: { quotes: false } });
  });

  it("切片后旧设置保存成功不覆盖新视频的偏好", async () => {
    const host = memoryClient();
    const next = memoryClient();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    host.client.host.saveSettings = () => pending;
    reader.mountReader(document.body, host.client, "A");
    action("settings").click();
    const quotes = await vi.waitFor(() => node<HTMLInputElement>("#overviewAiQuotes"));
    quotes.click();
    expect(quotes.disabled).toBe(true);
    reader.mountReader(document.body, next.client, "B");
    release();
    await vi.waitFor(() => expect(quotes.disabled).toBe(false));
    node('[data-overview-action="refresh"]').click();
    expect(next.tasks[0]).toMatchObject({ kind: "overview", sections: { quotes: true } });
  });

  it("迟到的设置和切轨回包不能覆盖新视频的状态", async () => {
    const host = memoryClient();
    const next = memoryClient();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    host.client.host.getSettings = async () => {
      await pending;
      return roundTrip({ ...DEFAULT_SETTINGS, readerPalette: "editorial" });
    };
    host.client.host.loadSubtitles = async () => {
      await pending;
      return roundTrip({ body: [{ from: 1, to: 5, content: "迟到的字幕" }] });
    };
    host.videos.A!.clip.subtitleOptions = [
      { id: "1", lan: "zh", subtitleUrl: "first" },
      { id: "2", lan: "en", subtitleUrl: "second" }
    ];
    reader.mountReader(document.body, host.client, "A");
    const select = node<HTMLSelectElement>('[aria-label="字幕轨"]');
    select.value = "2";
    select.dispatchEvent(new Event("change"));
    expect(select.disabled).toBe(true);
    reader.mountReader(document.body, next.client, "B");
    release();
    await pending;
    await Promise.resolve();
    expect(node("#biliscript-reading-view").dataset.palette).toBe("flyme");
    expect(document.body.textContent).not.toContain("迟到的字幕");
    expect(node(".biliscript-reading-item").textContent).toContain("B 的字幕");
  });

  it("A → B → A 丢弃旧订阅与搜索定位，保留在途任务并恢复落库成稿", () => {
    const host = memoryClient();
    host.videos.A!.activeTasks = [
      { requestId: "summary-A", kind: "overview", partialText: "尚未完成" },
      { requestId: "asr-A", kind: "asr", progress: "转写 A" }
    ];
    const first = reader.mountReader(document.body, host.client, "A");
    expect(document.body.textContent).toContain("尚未完成");
    const stale = Array.from(host.subscribers)[0]!;
    node("#biliscript-reading-tab-subtitle").click();
    typeText('[aria-label="搜索字幕"]', "字幕");
    node(".biliscript-reading-item").click();
    const oldSeek = action("seek");
    reader.mountReader(document.body, host.client, "B");
    first.dispose();
    oldSeek.click();
    expect(host.targets).toHaveLength(0);
    expect(host.subscribers.size).toBe(1);
    expect(document.body.textContent).toContain("视频 B");
    expect(document.body.textContent).toContain("B 的字幕");
    expect(document.body.textContent).not.toMatch(/视频 A|A 的字幕|尚未完成|转写 A/);
    expect(node<HTMLInputElement>('[aria-label="搜索字幕"]').value).toBe("");
    expect(document.querySelector("mark, .biliscript-reading-item.is-active")).toBeNull();
    host.videos.A!.activeTasks = [];
    host.videos.A!.overview!.summary = "A 落库成稿";
    const last = reader.mountReader(document.body, host.client, "A");
    stale(roundTrip({ type: "snapshot", clipKey: "A", snapshot: snapshot("旧视频") }));
    expect(host.subscribers.size).toBe(1);
    expect(document.body.textContent).toContain("A 落库成稿");
    expect(document.body.textContent).not.toMatch(/旧视频|B 的字幕/);
    node(".biliscript-reading-ov-chapter").click();
    expect(host.targets).toEqual([{ clipKey: "A", pageIndex: 3, seconds: 4 }]);
    last.dispose();
    expect(document.body.childElementCount).toBe(0);
    expect(host.subscribers.size).toBe(0);
    expect(host.cancelled).toEqual([]);
  });

  it("无字幕 ASR 三档策略（always / on-demand / manual）：按档控制打开、概览与对话入口自动转写及续跑", async () => {
    const alwaysHost = memoryClient();
    alwaysHost.settings.asrAutoFallback = "always";
    alwaysHost.videos.A!.clip.subtitleBody = [];
    alwaysHost.videos.A!.overview = null;
    alwaysHost.videos.A!.asrEligible = true;
    const alwaysMount = reader.mountReader(document.body, alwaysHost.client, "A");
    await vi.waitFor(() => expect(alwaysHost.tasks).toMatchObject([{ kind: "asr", clipKey: "A" }]));
    alwaysMount.dispose();

    const onDemandHost = memoryClient();
    onDemandHost.settings.asrAutoFallback = "on-demand";
    onDemandHost.videos.A!.clip.subtitleBody = [];
    onDemandHost.videos.A!.overview = null;
    onDemandHost.videos.A!.asrEligible = true;
    const onDemandMount = reader.mountReader(document.body, onDemandHost.client, "A");
    await Promise.resolve();
    await Promise.resolve();
    expect(onDemandHost.tasks).toHaveLength(0);

    node('[data-overview-action="generate"]').click();
    await vi.waitFor(() => expect(onDemandHost.tasks).toMatchObject([{ kind: "asr", clipKey: "A" }]));
    const ovAsrTask = onDemandHost.tasks[0]!;
    onDemandHost.videos.A!.clip.subtitleBody = [{ from: 0, to: 5, content: "移动端按需转写字幕" }];
    onDemandHost.videos.A!.asrEligible = false;
    onDemandHost.emit({
      type: "asr-ready",
      clipKey: "A",
      requestId: ovAsrTask.requestId,
      subtitles: { body: onDemandHost.videos.A!.clip.subtitleBody }
    });
    await vi.waitFor(() =>
      expect(onDemandHost.tasks).toMatchObject([
        { kind: "asr", clipKey: "A" },
        { kind: "overview", clipKey: "A" }
      ])
    );
    onDemandMount.dispose();

    const chatHost = memoryClient();
    chatHost.settings.asrAutoFallback = "on-demand";
    chatHost.videos.A!.clip.subtitleBody = [];
    chatHost.videos.A!.overview = null;
    chatHost.videos.A!.asrEligible = true;
    const chatMount = reader.mountReader(document.body, chatHost.client, "A");
    node("#biliscript-reading-tab-chat").click();
    typeText('[data-reader-action="chat-input"]', "移动端按需提问");
    action("chat-send").click();
    await vi.waitFor(() => expect(chatHost.tasks).toMatchObject([{ kind: "asr", clipKey: "A" }]));
    const chatAsrTask = chatHost.tasks[0]!;
    chatHost.videos.A!.clip.subtitleBody = [{ from: 0, to: 5, content: "对话触发的转写字幕" }];
    chatHost.videos.A!.asrEligible = false;
    chatHost.emit({
      type: "asr-ready",
      clipKey: "A",
      requestId: chatAsrTask.requestId,
      subtitles: { body: chatHost.videos.A!.clip.subtitleBody }
    });
    await vi.waitFor(() =>
      expect(chatHost.tasks).toMatchObject([
        { kind: "asr", clipKey: "A" },
        { kind: "chat", clipKey: "A" }
      ])
    );
    chatMount.dispose();

    const manualHost = memoryClient();
    manualHost.settings.asrAutoFallback = "manual";
    manualHost.videos.A!.clip.subtitleBody = [];
    manualHost.videos.A!.overview = null;
    manualHost.videos.A!.asrEligible = true;
    const manualMount = reader.mountReader(document.body, manualHost.client, "A");
    await Promise.resolve();
    await Promise.resolve();
    expect(manualHost.tasks).toHaveLength(0);

    node('[data-overview-action="generate"]').click();
    await Promise.resolve();
    await Promise.resolve();
    expect(manualHost.tasks).toHaveLength(0);

    node("#biliscript-reading-tab-chat").click();
    typeText('[data-reader-action="chat-input"]', "手动模式提问");
    action("chat-send").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(manualHost.tasks).toHaveLength(0);
    expect(node<HTMLTextAreaElement>('[data-reader-action="chat-input"]').value).toBe("手动模式提问");

    node("#biliscript-reading-tab-subtitle").click();
    action("asr").click();
    expect(manualHost.tasks).toMatchObject([{ kind: "asr", clipKey: "A" }]);
    manualMount.dispose();
  });

  it("跨端阅读器在 settingsReady 尚未兑现前取消概览或对话准备态，后续设置返回后不再补起多余转写", async () => {
    const ovHost = memoryClient();
    ovHost.videos.A!.clip.subtitleBody = [];
    ovHost.videos.A!.overview = null;
    ovHost.videos.A!.asrEligible = true;
    let releaseOvSettings!: () => void;
    ovHost.client.host.getSettings = () =>
      new Promise((resolve) => {
        releaseOvSettings = () => resolve(roundTrip({ ...DEFAULT_SETTINGS, asrAutoFallback: "on-demand" }));
      });
    const ovMount = reader.mountReader(document.body, ovHost.client, "A");
    node('[data-overview-action="generate"]').click();
    node('[data-overview-action="cancel"]').click();
    releaseOvSettings();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(ovHost.tasks).toHaveLength(0);
    ovMount.dispose();

    const chatHost = memoryClient();
    chatHost.videos.A!.clip.subtitleBody = [];
    chatHost.videos.A!.overview = null;
    chatHost.videos.A!.asrEligible = true;
    let releaseChatSettings!: () => void;
    chatHost.client.host.getSettings = () =>
      new Promise((resolve) => {
        releaseChatSettings = () => resolve(roundTrip({ ...DEFAULT_SETTINGS, asrAutoFallback: "on-demand" }));
      });
    const chatMount = reader.mountReader(document.body, chatHost.client, "A");
    node("#biliscript-reading-tab-chat").click();
    typeText('[data-reader-action="chat-input"]', "取消前的草稿");
    action("chat-send").click();
    action("chat-send").click();
    releaseChatSettings();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(chatHost.tasks).toHaveLength(0);
    expect(node<HTMLTextAreaElement>('[data-reader-action="chat-input"]').value).toBe("取消前的草稿");
    chatMount.dispose();
  });

  it("设置面板默认断句策略文案已澄清为自动规则断句，在线切换策略即时重算并刷新阅读轨", async () => {
    const { SUBTITLE_SEGMENTATION_STRATEGY_OPTIONS } = await import("@biliscript/core/settings/defaults");
    const { buildSegmentationHtml } = await import("@biliscript/reader/ui/settings/templates/content-pages");
    const expectedAutoLabel = SUBTITLE_SEGMENTATION_STRATEGY_OPTIONS[0]?.label ?? "";
    const html = buildSegmentationHtml();
    expect(expectedAutoLabel).toContain("自动规则断句");
    expect(html).toContain(expectedAutoLabel);
    expect(html).not.toContain("智能识别");

    const { segmentSubtitles } = await import("@biliscript/core/subtitle/segmentation");
    const rawAsr = [
      { from: 0, to: 0.8, content: "Hello everyone" },
      { from: 0.9, to: 1.6, content: "welcome back." },
      { from: 1.7, to: 2.5, content: "Next sentence." }
    ];
    const host = memoryClient();
    host.videos.A!.clip.selectedSubtitleId = "asr";
    host.videos.A!.clip.selectedSubtitleLang = "en";
    host.videos.A!.clip.subtitleBody = segmentSubtitles(rawAsr, {
      strategy: "auto",
      selectedSubtitleId: "asr",
      selectedSubtitleLang: "en",
      origin: "asr"
    });
    host.client.host.loadSubtitles = async () => ({
      trackId: "asr",
      language: "en",
      body: segmentSubtitles(rawAsr, {
        strategy: host.settings.subtitleSegmentationStrategy,
        selectedSubtitleId: "asr",
        selectedSubtitleLang: "en",
        origin: "asr"
      })
    });

    const handle = reader.mountReader(document.body, host.client, "A");
    try {
      node("#biliscript-reading-tab-subtitle").click();
      await vi.waitFor(() => {
        expect(document.querySelectorAll(".biliscript-reading-item")).toHaveLength(2);
      });

      action("settings").click();
      await vi.waitFor(() => expect(node<HTMLSelectElement>("#subtitleSegmentationStrategy").value).toBe("auto"));
      const select = node<HTMLSelectElement>("#subtitleSegmentationStrategy");
      expect(select.options[0]?.textContent).toBe(expectedAutoLabel);

      select.value = "off";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await vi.waitFor(() => expect(host.settings.subtitleSegmentationStrategy).toBe("off"));
      action("settings").click();
      await vi.waitFor(() => {
        expect(document.querySelectorAll(".biliscript-reading-item")).toHaveLength(3);
      });

      action("settings").click();
      select.value = "auto";
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await vi.waitFor(() => expect(host.settings.subtitleSegmentationStrategy).toBe("auto"));
      action("settings").click();
      await vi.waitFor(() => {
        expect(document.querySelectorAll(".biliscript-reading-item")).toHaveLength(2);
      });
    } finally {
      handle.dispose();
    }
  });

  it("切换断句策略时清理旧双语副轨，显示态按新策略恢复或重译，隐藏态清旧副轨待手动重译", async () => {
    const { segmentSubtitles } = await import("@biliscript/core/subtitle/segmentation");
    const rawAsr = [
      { from: 0, to: 0.8, content: "Hello everyone" },
      { from: 0.9, to: 1.6, content: "welcome back." },
      { from: 1.7, to: 2.5, content: "Next sentence." }
    ];
    const autoBody = segmentSubtitles(rawAsr, {
      strategy: "auto",
      selectedSubtitleId: "asr",
      selectedSubtitleLang: "en",
      origin: "asr"
    });
    const offBody = segmentSubtitles(rawAsr, {
      strategy: "off",
      selectedSubtitleId: "asr",
      selectedSubtitleLang: "en",
      origin: "asr"
    });
    const autoSecondary = {
      language: "zh",
      body: [
        { from: 0, to: 1.6, content: "大家好，欢迎回来。" },
        { from: 1.7, to: 2.5, content: "下一句。" }
      ]
    };
    let cachedAutoSecondary: typeof autoSecondary | undefined = autoSecondary;

    const host = memoryClient();
    host.settings.readerBilingualTargetLang = "zh";
    host.videos.A!.clip.selectedSubtitleId = "asr";
    host.videos.A!.clip.selectedSubtitleLang = "en";
    host.videos.A!.clip.subtitleBody = autoBody;
    host.videos.A!.secondary = autoSecondary;
    host.client.host.loadSubtitles = async () =>
      host.settings.subtitleSegmentationStrategy === "auto"
        ? { trackId: "asr", language: "en", body: autoBody, ...(cachedAutoSecondary ? { secondary: cachedAutoSecondary } : {}) }
        : { trackId: "asr", language: "en", body: offBody };

    const handle = reader.mountReader(document.body, host.client, "A");
    try {
      node("#biliscript-reading-tab-subtitle").click();
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain("大家好，欢迎回来。");
      });

      host.settings.subtitleSegmentationStrategy = "off";
      host.emit({ type: "settings", clipKey: "A", changes: { subtitleSegmentationStrategy: "off" } });
      await vi.waitFor(() => {
        expect(document.querySelectorAll(".biliscript-reading-item")).toHaveLength(3);
      });
      expect(document.body.textContent).not.toContain("大家好，欢迎回来。");
      await vi.waitFor(() => expect(host.tasks.filter((t) => t.kind === "translation")).toHaveLength(1));
      const offTask = host.tasks.find((t) => t.kind === "translation")!;
      expect(offTask).toMatchObject({ kind: "translation", targetLanguage: "zh", trackId: "asr" });
      host.emit({
        type: "translation-ready",
        clipKey: "A",
        requestId: offTask.requestId,
        subtitles: {
          language: "zh",
          body: [
            { from: 0, to: 0.8, content: "大家好" },
            { from: 0.9, to: 1.6, content: "欢迎回来。" },
            { from: 1.7, to: 2.5, content: "下一句。" }
          ]
        }
      });
      expect(document.body.textContent).toContain("欢迎回来。");

      host.settings.subtitleSegmentationStrategy = "auto";
      host.emit({ type: "settings", clipKey: "A", changes: { subtitleSegmentationStrategy: "auto" } });
      await vi.waitFor(() => {
        expect(document.querySelectorAll(".biliscript-reading-item")).toHaveLength(2);
      });
      expect(document.body.textContent).toContain("大家好，欢迎回来。");
      expect(host.tasks.filter((t) => t.kind === "translation")).toHaveLength(1);

      action("translation").click();
      expect(action("translation").getAttribute("aria-pressed")).toBe("false");
      cachedAutoSecondary = undefined;
      host.settings.subtitleSegmentationStrategy = "off";
      host.emit({ type: "settings", clipKey: "A", changes: { subtitleSegmentationStrategy: "off" } });
      await vi.waitFor(() => {
        expect(document.querySelectorAll(".biliscript-reading-item")).toHaveLength(3);
      });
      expect(host.tasks.filter((t) => t.kind === "translation")).toHaveLength(1);

      action("translation").click();
      await vi.waitFor(() => expect(host.tasks.filter((t) => t.kind === "translation")).toHaveLength(2));
    } finally {
      handle.dispose();
    }
  });

  it("自动语种无字幕转写完成或命中缓存后，单语隐藏目标选择器，双语开启后过滤同族并对齐异族目标", async () => {
    const host = memoryClient();
    host.settings.readerBilingualTargetLang = "zh";
    host.videos.A!.clip.subtitleBody = [];
    host.videos.A!.clip.subtitleOptions = [];
    host.videos.A!.clip.selectedSubtitleId = "";
    host.videos.A!.clip.selectedSubtitleLang = "";
    host.videos.A!.asrEligible = true;

    const handle = reader.mountReader(document.body, host.client, "A");
    try {
      node("#biliscript-reading-tab-subtitle").click();
      const targetSelect = node<HTMLSelectElement>('[aria-label="双语目标语言"]');
      const translationBtn = node<HTMLButtonElement>('[data-reader-action="translation"]');
      expect(targetSelect.hidden).toBe(true);
      expect(translationBtn.disabled).toBe(true);
      expect(translationBtn.hasAttribute("aria-busy")).toBe(false);

      action("asr").click();
      const asrReq = host.tasks.find((task) => task.kind === "asr")!;
      host.emit({
        type: "asr-ready",
        clipKey: "A",
        requestId: asrReq.requestId,
        subtitles: {
          trackId: "asr",
          language: "auto",
          body: [{ from: 0, to: 5, content: "大家好，欢迎来到今天的中文技术分享。" }]
        }
      });

      expect(targetSelect.hidden).toBe(true);
      expect(translationBtn.disabled).toBe(false);

      action("translation").click();
      const trReq = host.tasks.find((task) => task.kind === "translation")!;
      expect(trReq).toMatchObject({ kind: "translation", targetLanguage: "en", trackId: "asr" });
      expect(targetSelect.hidden).toBe(false);
      expect(targetSelect.disabled).toBe(true);
      expect(targetSelect.getAttribute("aria-busy")).toBe("true");
      const zhOptionValues = Array.from(targetSelect.options).map((o) => o.value);
      expect(zhOptionValues).not.toContain("zh");
      expect(zhOptionValues).toContain("en");
      expect(targetSelect.value).toBe("en");

      host.emit({
        type: "translation-ready",
        clipKey: "A",
        requestId: trReq.requestId,
        subtitles: { language: "en", body: [{ from: 0, to: 5, content: "Hello everyone." }] }
      });
      expect(targetSelect.hidden).toBe(false);
      expect(targetSelect.disabled).toBe(false);
      expect(targetSelect.hasAttribute("aria-busy")).toBe(false);

      targetSelect.value = "ja";
      targetSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await vi.waitFor(() => expect(host.settings.readerBilingualTargetLang).toBe("ja"));
      await vi.waitFor(() =>
        expect(host.tasks.filter((task) => task.kind === "translation")).toHaveLength(2)
      );
      expect(host.tasks.at(-1)).toMatchObject({ kind: "translation", targetLanguage: "ja" });
    } finally {
      handle.dispose();
    }

    const hostEn = memoryClient();
    hostEn.settings.readerBilingualTargetLang = "en";
    hostEn.videos.A!.clip.selectedSubtitleId = "asr";
    hostEn.videos.A!.clip.selectedSubtitleLang = "auto";
    hostEn.videos.A!.clip.subtitleOptions = [
      { id: "asr", lan: "asr-auto", lanDoc: "语音转写", subtitleUrl: "", source: "asr", origin: "asr" }
    ];
    hostEn.videos.A!.clip.subtitleBody = [
      { from: 0, to: 4, content: "Welcome back to the channel, today we build an engine." }
    ];
    const handleEn = reader.mountReader(document.body, hostEn.client, "A");
    try {
      node("#biliscript-reading-tab-subtitle").click();
      const targetSelect = node<HTMLSelectElement>('[aria-label="双语目标语言"]');
      expect(targetSelect.hidden).toBe(true);
      action("translation").click();
      await vi.waitFor(() => expect(targetSelect.hidden).toBe(false));
      expect(targetSelect.value).toBe("zh");
      expect(Array.from(targetSelect.options).map((o) => o.value)).not.toContain("en");
      expect(hostEn.tasks.find((task) => task.kind === "translation")).toMatchObject({
        kind: "translation",
        targetLanguage: "zh"
      });
    } finally {
      handleEn.dispose();
    }
  });

  it("目标语言在初始设置落盘前切换不被覆写，外部目标语言变更清旧副轨，且 replaceTrack 同步轨道下拉", async () => {
    let releaseSettings!: () => void;
    const pendingSettings = new Promise<void>((resolve) => {
      releaseSettings = resolve;
    });
    const host = memoryClient();
    host.settings.readerBilingualTargetLang = "en";
    host.client.host.getSettings = async () => {
      await pendingSettings;
      return roundTrip({ ...DEFAULT_SETTINGS, readerBilingualTargetLang: "en" });
    };
    host.videos.A!.clip.selectedSubtitleId = "zh-1";
    host.videos.A!.clip.selectedSubtitleLang = "zh";
    host.videos.A!.clip.subtitleOptions = [
      { id: "zh-1", lan: "zh", lanDoc: "中文", subtitleUrl: "" }
    ];
    host.videos.A!.clip.subtitleBody = [{ from: 0, to: 5, content: "中文原文" }];
    host.videos.A!.secondary = { language: "en", body: [{ from: 0, to: 5, content: "English line" }] };

    const handle = reader.mountReader(document.body, host.client, "A");
    try {
      node("#biliscript-reading-tab-subtitle").click();
      const targetSelect = node<HTMLSelectElement>('[aria-label="双语目标语言"]');
      expect(targetSelect.hidden).toBe(false);

      targetSelect.value = "ja";
      targetSelect.dispatchEvent(new Event("change", { bubbles: true }));
      await vi.waitFor(() => expect(host.tasks.filter((t) => t.kind === "translation")).toHaveLength(1));
      const jaTask = host.tasks[0]!;
      expect(jaTask).toMatchObject({ kind: "translation", targetLanguage: "ja" });

      releaseSettings();
      await pendingSettings;
      await vi.waitFor(() => expect(targetSelect.value).toBe("ja"));
      expect(host.settings.readerBilingualTargetLang).toBe("ja");

      host.emit({
        type: "translation-ready",
        clipKey: "A",
        requestId: jaTask.requestId,
        subtitles: { language: "ja", body: [{ from: 0, to: 5, content: "日本語の字幕" }] }
      });
      expect(document.body.textContent).toContain("日本語の字幕");

      host.emit({ type: "settings", clipKey: "A", changes: { readerBilingualTargetLang: "ko" } });
      await vi.waitFor(() => expect(host.tasks.filter((t) => t.kind === "translation")).toHaveLength(2));
      expect(document.body.textContent).not.toContain("日本語の字幕");
      expect(host.tasks[1]).toMatchObject({ kind: "translation", targetLanguage: "ko" });
      host.emit({
        type: "translation-ready",
        clipKey: "A",
        requestId: host.tasks[1]!.requestId,
        subtitles: { language: "ko", body: [{ from: 0, to: 5, content: "한국어 자막" }] }
      });

      host.videos.A!.asrEligible = true;
      action("asr").click();
      const asrTask = host.tasks.find((t) => t.kind === "asr")!;
      host.emit({
        type: "asr-ready",
        clipKey: "A",
        requestId: asrTask.requestId,
        subtitles: {
          trackId: "asr",
          language: "auto",
          body: [{ from: 0, to: 5, content: "语音转写中文" }]
        }
      });
      const trackSelect = node<HTMLSelectElement>('[aria-label="字幕轨"]');
      expect(trackSelect.hidden).toBe(false);
      expect(Array.from(trackSelect.options).map((o) => o.value)).toEqual(["asr", "zh-1"]);
      expect(trackSelect.value).toBe("asr");
    } finally {
      handle.dispose();
    }
  });
});
