import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { DEFAULT_INITIAL_QUICK_PROMPTS } from "@biliscript/core/settings/default-prompts";

let createChatSuggestionsSlot: typeof import("../../apps/extension/src/reader/chat/suggestions-slot.js").createChatSuggestionsSlot;
let state: typeof import("@biliscript/reader/state/page-state").state;
let chatSessionStateForTests: typeof import("@biliscript/reader/chat/chat-state").chatSessionStateForTests;
let applyConversationIdentity: typeof import("@biliscript/reader/chat/chat-state").applyConversationIdentity;
let resetChatSessionStateForTests: typeof import("@biliscript/reader/chat/chat-state").resetChatSessionStateForTests;
let questions: string[];

const SLOT_ID = "test-reading-chat-suggestions";
const VIDEO_CONTEXT = { isVideoContext: true, title: "测试视频", url: "https://www.bilibili.com/video/BV1" };
const PAGE_BVID = "BV1test000000";
const PAGE_CID = "1";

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
  createChatSuggestionsSlot = (await import("../../apps/extension/src/reader/chat/suggestions-slot.js")).createChatSuggestionsSlot;
  state = (await import("@biliscript/reader/state/page-state")).state;
  const chatState = await import("@biliscript/reader/chat/chat-state");
  chatSessionStateForTests = chatState.chatSessionStateForTests;
  applyConversationIdentity = chatState.applyConversationIdentity;
  resetChatSessionStateForTests = chatState.resetChatSessionStateForTests;
  const { registerReaderOverviewSource } = await import("../../apps/extension/src/reader/overview/live-source.js");
  registerReaderOverviewSource({
    getSnapshot: () => ({ phase: "ready", analysis: { questions } }),
    subscribe: () => () => {}
  });
  resetChatSessionStateForTests();
  chatSessionStateForTests.providers = [{ id: "p1", name: "平台一", enabled: true }];
  chatSessionStateForTests.contextData = { ...VIDEO_CONTEXT };
  state.clip.setBvid(PAGE_BVID);
  state.clip.setCid(PAGE_CID);
  state.clip.setSubtitleBody([{ from: 0, to: 5, content: "第一句" }]);
  questions = ["问题一？", "问题二？"];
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
    expect(chipTexts()).toEqual(["问题一？", "问题二？"]);

    questions = ["新问题？"];
    slot.reset();

    expect(chipTexts()).toEqual(["新问题？"]);
    expect(container.querySelectorAll(".chat-suggestions")).toHaveLength(1);
  });

  it("chip 点击：把该 chip 的文案交回 onPick；HTML 走 escapeHtml 不解析且点击交回原文", () => {
    applyConversationIdentity({ history: [
      { role: "assistant", content: "回答", questions: ["<b>整段</b>问什么", "问题二？"] }
    ] });
    const { container, slot, onPick } = mount();
    slot.reset();

    const chips = container.querySelectorAll<HTMLElement>(".chat-chip");
    expect(chips[0].textContent).toBe("<b>整段</b>问什么");
    expect(chips[0].querySelector("b")).toBe(null);

    clickOnce(chips[0]);
    clickOnce(chips[1]);
    expect(onPick).toHaveBeenNthCalledWith(1, "<b>整段</b>问什么");
    expect(onPick).toHaveBeenNthCalledWith(2, "问题二？");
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
    expect(chipTexts()).toEqual(["问题一？", "问题二？"]);

    questions = ["更新后？"];
    slot.refresh();
    expect(chipTexts()).toEqual(["更新后？"]);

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

describe("视频概览与回答的推荐问题", () => {
  it("概览没有问题或偏好关闭时使用固定提问，重新开启复用已有概览", () => {
    questions = [];
    const { slot, chipTexts } = mount();
    slot.reset();
    expect(chipTexts()).toEqual(DEFAULT_INITIAL_QUICK_PROMPTS);

    questions = ["生成一？", "生成二？", "生成三？", "生成四？"];
    state.patchSettings({ autoGenerateQuestions: false });
    slot.refresh();
    expect(chipTexts()).toEqual(DEFAULT_INITIAL_QUICK_PROMPTS);
    state.patchSettings({ autoGenerateQuestions: true });
    slot.refresh();
    expect(chipTexts()).toEqual(["生成一？", "生成二？", "生成三？"]);
  });

  it("最新回答停止后不展示旧追问或概览问题", () => {
    applyConversationIdentity({ history: [
      { role: "assistant", content: "上一答", questions: ["上一问？"] },
      { role: "user", content: "再解释一下" },
      { role: "assistant", content: "未完成", stopped: true, questions: ["未完成？"] }
    ] });
    const { slot, chipTexts } = mount();
    slot.reset();
    expect(chipTexts()).toEqual([]);
  });
});
