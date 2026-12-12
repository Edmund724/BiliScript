import { beforeEach, describe, expect, it, vi } from "vitest";
import { NOTE_PROMPT_PRESET_OPTIONS } from "../../apps/extension/src/notes/note-prompts.js";
import { resetModuleState } from "../setup.js";
import { createDetachedRealm } from "../helpers/detached-realm.js";

let createChatNoteBar: typeof import("../../apps/extension/src/reader/chat-note-bar.js").createChatNoteBar;
let buildChatTabBodyHtml: typeof import("../../apps/extension/src/reader/chat-template.js").buildChatTabBodyHtml;
let ids: typeof import("../../apps/extension/src/reader/state.js").ids;
let state: typeof import("../../apps/extension/src/core/state.js").state;
let chatSessionStateForTests: typeof import("../../apps/extension/src/chat/chat-state.js").chatSessionStateForTests;
let applyConversationIdentity: typeof import("../../apps/extension/src/chat/chat-state.js").applyConversationIdentity;
let resetChatSessionStateForTests: typeof import("../../apps/extension/src/chat/chat-state.js").resetChatSessionStateForTests;

const VIDEO_CONTEXT = { isVideoContext: true, title: "测试视频", url: "https://www.bilibili.com/video/BV1" };

function clickOnce(el: Element, detail = 1): void {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  createChatNoteBar = (await import("../../apps/extension/src/reader/chat-note-bar.js")).createChatNoteBar;
  buildChatTabBodyHtml = (await import("../../apps/extension/src/reader/chat-template.js")).buildChatTabBodyHtml;
  ids = (await import("../../apps/extension/src/reader/state.js")).ids;
  state = (await import("../../apps/extension/src/core/state.js")).state;
  const chatState = await import("../../apps/extension/src/chat/chat-state.js");
  chatSessionStateForTests = chatState.chatSessionStateForTests;
  applyConversationIdentity = chatState.applyConversationIdentity;
  resetChatSessionStateForTests = chatState.resetChatSessionStateForTests;
  resetChatSessionStateForTests();
  chatSessionStateForTests.providers = [{ id: "p1", name: "平台一", enabled: true }];
  chatSessionStateForTests.contextData = { ...VIDEO_CONTEXT };
});

describe("+ 菜单五段聚合与菜单内视频笔记手风琴", () => {
  it("底栏移除外露笔记胶囊，+ 按钮实名化并严格按五段定序，输入框占位符保持不变", () => {
    document.body.innerHTML = buildChatTabBodyHtml("bilibili");

    const inputBar = document.getElementById(ids.readingChatInputBar)!;
    const toolsBtn = document.getElementById(ids.readingChatToolsBtn) as HTMLButtonElement;
    const toolsMenu = document.getElementById(ids.readingChatToolsMenu)!;
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;

    expect(inputBar.querySelector(".chat-note-bar")).toBeNull();
    expect(inputBar.querySelector(".chat-note-split-pill")).toBeNull();
    expect(input.placeholder).toBe("聊聊这个视频，@ 引用，/ 调用技能");
    expect(toolsBtn.title).toBe("添加文件、技能、笔记与联网");
    expect(toolsBtn.getAttribute("aria-label")).toBe("添加文件、技能、笔记与联网");

    const orderedChildren = [...toolsMenu.children];
    expect(orderedChildren.map((el) => el.id || el.className)).toEqual([
      ids.readingChatAttachBtn,
      ids.readingChatScreenshotBtn,
      ids.readingChatSlashSkillBtn,
      ids.readingChatNoteBar,
      "chat-tools-divider",
      ids.readingChatWebSearchPill,
      ids.readingChatMcpSection
    ]);
    expect(document.getElementById(ids.readingChatMcpSection)?.hidden).toBe(true);
  });

  it("视频上下文在空态与多轮对话中全程显示「生成视频笔记 · 当前预设」，非视频页或无模型时隐藏", () => {
    const host = document.createElement("div");
    host.id = "test-chat-note-bar";
    host.hidden = true;
    document.body.appendChild(host);
    let selectable = true;
    const onPickVideoNote = vi.fn();
    const bar = createChatNoteBar({
      host,
      hasSelectableModels: () => selectable,
      onPickVideoNote
    });

    bar.refresh();
    expect(host.hidden).toBe(false);
    const mainBtn = host.querySelector<HTMLButtonElement>(".chat-tools-note-main")!;
    expect(mainBtn.querySelector(".chat-tools-note-label")?.textContent).toBe("生成视频笔记 · 通用结构化");
    expect(mainBtn.title).toBe("生成视频笔记 · 通用结构化");
    expect(mainBtn.getAttribute("aria-label")).toBe("生成视频笔记 · 通用结构化");

    applyConversationIdentity({
      history: [
        { role: "user", content: "第一轮" },
        { role: "assistant", content: "回复一" }
      ]
    });
    bar.refresh();
    expect(host.hidden).toBe(false);

    clickOnce(mainBtn);
    expect(onPickVideoNote).toHaveBeenCalledTimes(1);

    selectable = false;
    bar.refresh();
    expect(host.hidden).toBe(true);

    selectable = true;
    chatSessionStateForTests.contextData = { ...VIDEO_CONTEXT, isVideoContext: false };
    bar.refresh();
    expect(host.hidden).toBe(true);

    chatSessionStateForTests.contextData = null;
    bar.refresh();
    expect(host.hidden).toBe(true);

    chatSessionStateForTests.contextData = { ...VIDEO_CONTEXT };
    chatSessionStateForTests.providers = [];
    bar.refresh();
    expect(host.hidden).toBe(true);
  });

  it("右侧箭头原地展开/收起 4 套预设，点选预设即时持久化更新标题且不自动发车，支持键盘导航与 Escape", () => {
    const sentMessages: unknown[] = [];
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        sendMessage: vi.fn((msg: unknown, cb?: (res: unknown) => void) => {
          sentMessages.push(msg);
          cb?.({ ok: true });
        })
      }
    });

    const host = document.createElement("div");
    host.id = "test-chat-note-bar";
    host.hidden = true;
    document.body.appendChild(host);
    const onPickVideoNote = vi.fn();
    const onPresetChange = vi.fn();
    const bar = createChatNoteBar({
      host,
      hasSelectableModels: () => true,
      onPickVideoNote,
      onPresetChange
    });

    bar.refresh();

    const toggle = host.querySelector<HTMLButtonElement>(".chat-tools-note-toggle")!;
    const presetsPanel = host.querySelector<HTMLElement>(".chat-tools-note-presets")!;
    const mainBtn = host.querySelector<HTMLButtonElement>(".chat-tools-note-main")!;
    const items = [...presetsPanel.querySelectorAll<HTMLButtonElement>(".chat-note-preset-item")];
    expect(items).toHaveLength(NOTE_PROMPT_PRESET_OPTIONS.length);
    expect(presetsPanel.hidden).toBe(true);
    expect(toggle.getAttribute("aria-controls")).toBe(presetsPanel.id);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    clickOnce(toggle);
    expect(presetsPanel.hidden).toBe(false);
    expect(bar.isMenuOpen()).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).not.toBe(items[0]);

    const tutorialItem = presetsPanel.querySelector<HTMLButtonElement>("[data-note-preset='tutorial']")!;
    clickOnce(tutorialItem);
    expect(presetsPanel.hidden).toBe(true);
    expect(onPickVideoNote).not.toHaveBeenCalled();
    expect(mainBtn.title).toBe("生成视频笔记 · 教程实操");
    expect(mainBtn.getAttribute("aria-label")).toBe("生成视频笔记 · 教程实操");
    expect(mainBtn.querySelector(".chat-tools-note-label")?.textContent).toBe("生成视频笔记 · 教程实操");
    expect(tutorialItem.getAttribute("aria-checked")).toBe("true");
    expect(state.settings.notePromptPreset).toBe("tutorial");
    expect(onPresetChange).toHaveBeenCalledWith("tutorial");
    expect(sentMessages).toContainEqual({
      type: "save-settings",
      settings: { notePromptPreset: "tutorial" }
    });

    toggle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(presetsPanel.hidden).toBe(false);
    expect(document.activeElement).toBe(items[0]);

    presetsPanel.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(items[items.length - 1]);

    presetsPanel.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true, cancelable: true }));
    expect(document.activeElement).toBe(items[0]);

    expect(bar.handleEscapeKey(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))).toBe(true);
    expect(presetsPanel.hidden).toBe(true);
    expect(document.activeElement).toBe(toggle);
    expect(bar.handleEscapeKey(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))).toBe(false);

    clickOnce(toggle);
    expect(presetsPanel.hidden).toBe(false);
    presetsPanel.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    expect(presetsPanel.hidden).toBe(true);

    vi.unstubAllGlobals();
  });

  it("独立窗口跨文档 Realm 下可正常挂载、原地展开手风琴、切换预设并左点发车", () => {
    const realm = createDetachedRealm();
    try {
      const host = realm.doc.createElement("div");
      host.id = "detached-chat-note-bar";
      host.hidden = true;
      realm.doc.body.appendChild(host);
      const onPickVideoNote = vi.fn();
      const bar = createChatNoteBar({
        host,
        hasSelectableModels: () => true,
        onPickVideoNote
      });

      bar.refresh();

      const accordion = host.querySelector<HTMLElement>(".chat-tools-note-accordion")!;
      expect(accordion.ownerDocument).toBe(realm.doc);
      expect(accordion instanceof window.HTMLElement).toBe(false);

      const realmWin = realm.win as unknown as typeof window;
      const toggle = accordion.querySelector<HTMLButtonElement>(".chat-tools-note-toggle")!;
      const presetsPanel = accordion.querySelector<HTMLElement>(".chat-tools-note-presets")!;
      toggle.dispatchEvent(new realmWin.MouseEvent("click", { bubbles: true, cancelable: true }));
      expect(presetsPanel.hidden).toBe(false);

      const courseItem = presetsPanel.querySelector<HTMLButtonElement>("[data-note-preset='course']")!;
      courseItem.dispatchEvent(new realmWin.MouseEvent("click", { bubbles: true, cancelable: true }));
      expect(accordion.querySelector<HTMLButtonElement>(".chat-tools-note-main")?.title).toBe("生成视频笔记 · 课程学习");
      expect(presetsPanel.hidden).toBe(true);
      expect(onPickVideoNote).not.toHaveBeenCalled();

      accordion.querySelector<HTMLButtonElement>(".chat-tools-note-main")!.dispatchEvent(
        new realmWin.MouseEvent("click", { bubbles: true, cancelable: true })
      );
      expect(onPickVideoNote).toHaveBeenCalledTimes(1);
    } finally {
      realm.close();
    }
  });
});
