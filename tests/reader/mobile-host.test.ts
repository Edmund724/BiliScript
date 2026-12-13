import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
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
});
