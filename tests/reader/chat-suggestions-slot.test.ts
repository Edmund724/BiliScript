import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_INITIAL_QUICK_PROMPTS } from "@biliscript/core/settings/default-prompts";

let createChatSuggestionsSlot: typeof import("../../apps/extension/src/reader/chat-suggestions-slot.js").createChatSuggestionsSlot;
let state: typeof import("../../packages/reader/src/core/state.js").state;
let chatSessionStateForTests: typeof import("../../packages/reader/src/chat/chat-state.js").chatSessionStateForTests;
let applyConversationIdentity: typeof import("../../packages/reader/src/chat/chat-state.js").applyConversationIdentity;
let resetChatSessionStateForTests: typeof import("../../packages/reader/src/chat/chat-state.js").resetChatSessionStateForTests;
let writeCachedQuickPrompts: typeof import("../../packages/reader/src/chat/quick-prompt-cache.js").writeCachedQuickPrompts;
let resetQuickPromptCacheForTests: typeof import("../../packages/reader/src/chat/quick-prompt-cache.js").resetQuickPromptCacheForTests;

const SLOT_ID = "test-reading-chat-suggestions";
const VIDEO_CONTEXT = { isVideoContext: true, title: "测试视频", url: "https://www.bilibili.com/video/BV1" };
const PAGE_BVID = "BV1test000000";
const PAGE_CID = "1";
const PAGE_CACHE_KEY = `video:${PAGE_BVID}|${PAGE_CID}`;

function mount() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const onPick = vi.fn();
  const slot = createChatSuggestionsSlot({ messages: container, id: SLOT_ID, onPick });
  const node = () => container.querySelector<HTMLElement>(".chat-suggestions");
  const chipTexts = () => [...container.querySelectorAll(".chat-chip")].map((btn) => btn.textContent || "");
  return { container, slot, onPick, node, chipTexts };
}

function clickOnce(el: Element): void {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  createChatSuggestionsSlot = (await import("../../apps/extension/src/reader/chat-suggestions-slot.js")).createChatSuggestionsSlot;
  state = (await import("../../packages/reader/src/core/state.js")).state;
  const chatState = await import("../../packages/reader/src/chat/chat-state.js");
  chatSessionStateForTests = chatState.chatSessionStateForTests;
  applyConversationIdentity = chatState.applyConversationIdentity;
  resetChatSessionStateForTests = chatState.resetChatSessionStateForTests;
  const cache = await import("../../packages/reader/src/chat/quick-prompt-cache.js");
  writeCachedQuickPrompts = cache.writeCachedQuickPrompts;
  resetQuickPromptCacheForTests = cache.resetQuickPromptCacheForTests;
  resetChatSessionStateForTests();
  resetQuickPromptCacheForTests();
  chatSessionStateForTests.providers = [{ id: "p1", name: "平台一", enabled: true }];
  chatSessionStateForTests.contextData = { ...VIDEO_CONTEXT };
  state.clip.setBvid(PAGE_BVID);
  state.clip.setCid(PAGE_CID);
  state.clip.setSubtitleBody([{ from: 0, to: 5, content: "第一句" }]);
  writeCachedQuickPrompts(PAGE_CACHE_KEY, ["问题一", "问题二"]);
});

describe("建议区深模块：生命周期、渲染与交互", () => {
  it("未建立时不在场；reset 建壳并渲染欢迎区与 chips，重复 reset 只留最新清单", () => {
    const { container, slot, node, chipTexts } = mount();

    expect(slot.isPresent()).toBe(false);
    expect(node()).toBe(null);

    slot.reset();

    expect(slot.isPresent()).toBe(true);
    expect(node()).not.toBe(null);
    expect(node()!.id).toBe(SLOT_ID);
    expect(node()!.parentElement).toBe(container);
    expect(container.querySelector(".chat-hero")).not.toBe(null);
    const heroSvg = container.querySelector(".chat-hero-icon svg");
    expect(heroSvg?.getAttribute("aria-hidden")).toBe("true");
    expect(heroSvg?.innerHTML).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(heroSvg?.querySelector("linearGradient#biliscript-hero-g")).not.toBe(null);
    expect(container.querySelector(".chat-hero-title")?.textContent).toBe("围绕这期视频，问点什么");
    expect(container.querySelector(".chat-note-split-pill")).toBe(null);
    expect(chipTexts()).toEqual(["问题一", "问题二"]);

    writeCachedQuickPrompts(PAGE_CACHE_KEY, ["新问题"]);
    slot.reset();

    expect(chipTexts()).toEqual(["新问题"]);
    expect(container.querySelectorAll(".chat-suggestions")).toHaveLength(1);
  });

  it("chip 点击：把该 chip 的文案交回 onPick；HTML 走 escapeHtml 不解析且点击交回原文", () => {
    writeCachedQuickPrompts(PAGE_CACHE_KEY, ["<b>整段</b>问什么", "问题二"]);
    const { container, slot, onPick } = mount();
    slot.reset();

    const chips = container.querySelectorAll<HTMLElement>(".chat-chip");
    expect(chips[0].textContent).toBe("<b>整段</b>问什么");
    expect(chips[0].querySelector("b")).toBe(null);

    clickOnce(chips[0]);
    clickOnce(chips[1]);
    expect(onPick).toHaveBeenNthCalledWith(1, "<b>整段</b>问什么");
    expect(onPick).toHaveBeenNthCalledWith(2, "问题二");
  });

  it("不可用态（无上下文 / 非视频 / 有历史 / 无平台）：reset 保留空壳不落欢迎区", () => {
    const scenarios = [
      () => { chatSessionStateForTests.contextData = null; },
      () => { chatSessionStateForTests.contextData = { ...VIDEO_CONTEXT, isVideoContext: false }; },
      () => { applyConversationIdentity({ history: [{ role: "user", content: "hi" }] }); },
      () => { chatSessionStateForTests.providers = []; }
    ];

    for (const setup of scenarios) {
      resetChatSessionStateForTests();
      chatSessionStateForTests.providers = [{ id: "p1", name: "平台一", enabled: true }];
      chatSessionStateForTests.contextData = { ...VIDEO_CONTEXT };
      setup();
      const { container, slot, node } = mount();

      slot.reset();

      expect(slot.isPresent()).toBe(true);
      expect(node()!.innerHTML).toBe("");
      expect(container.querySelector(".chat-hero")).toBe(null);
    }
  });

  it("refresh 仅在场时重渲；clear 或容器清空后 refresh 不复活，reset 可重建新节点", () => {
    const { container, slot, node, chipTexts } = mount();

    slot.refresh();
    expect(slot.isPresent()).toBe(false);

    slot.reset();
    expect(chipTexts()).toEqual(["问题一", "问题二"]);

    writeCachedQuickPrompts(PAGE_CACHE_KEY, ["更新后"]);
    slot.refresh();
    expect(chipTexts()).toEqual(["更新后"]);

    slot.clear();
    expect(slot.isPresent()).toBe(false);
    expect(node()).toBe(null);

    slot.refresh();
    expect(slot.isPresent()).toBe(false);

    slot.reset();
    const before = node();
    container.innerHTML = "";
    expect(slot.isPresent()).toBe(false);
    slot.refresh();
    expect(slot.isPresent()).toBe(false);

    slot.reset();
    const after = node();
    expect(after).not.toBe(null);
    expect(after).not.toBe(before);
    expect(after!.parentElement).toBe(container);
  });
});

describe("建议区提示词解析（预热缓存 / 固定兜底 / 换片门控）", () => {
  it("无预热缓存时回落固定三条兜底；写入当前视频预热缓存后优先取预热结果且最多三条", () => {
    resetQuickPromptCacheForTests();
    const { slot, chipTexts } = mount();
    slot.reset();
    expect(chipTexts()).toEqual(DEFAULT_INITIAL_QUICK_PROMPTS);

    writeCachedQuickPrompts(PAGE_CACHE_KEY, ["生成一", "生成二", "生成三", "生成四"]);
    slot.refresh();
    expect(chipTexts()).toEqual(["生成一", "生成二", "生成三"]);
  });

  it("字幕未就绪或 clip 仍停留在上个视频时，不复用旧视频预热结果，回落固定三条", () => {
    writeCachedQuickPrompts(PAGE_CACHE_KEY, ["上一轮一", "上一轮二", "上一轮三"]);
    chatSessionStateForTests.currentContextKey = PAGE_CACHE_KEY;
    state.clip.setSubtitleBody([]);
    const { slot, chipTexts } = mount();
    slot.reset();
    expect(chipTexts()).toEqual(DEFAULT_INITIAL_QUICK_PROMPTS);

    const prevKey = "video:BV1prev00000|9";
    writeCachedQuickPrompts(prevKey, ["旧视频一", "旧视频二", "旧视频三"]);
    chatSessionStateForTests.currentContextKey = prevKey;
    state.clip.setBvid("BV1prev00000");
    state.clip.setCid("9");
    state.clip.setSubtitleBody([{ from: 0, to: 5, content: "上个视频的第一句" }]);
    slot.refresh();
    expect(chipTexts()).toEqual(DEFAULT_INITIAL_QUICK_PROMPTS);
  });
});
