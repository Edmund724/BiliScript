import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import type { ConversationId } from "@biliscript/core/shared/brand";
import type { ChatSessionState } from "@biliscript/reader/chat/chat-state";
import type { CreateReaderChatListsDeps } from "../../apps/extension/src/reader/chat/lists.js";

let createReaderChatLists: typeof import("../../apps/extension/src/reader/chat/lists.js").createReaderChatLists;
let chatSessionState: ChatSessionState;
let chatSessionStateForTests: typeof import("@biliscript/reader/chat/chat-state").chatSessionStateForTests;
let applyConversationIdentity: typeof import("@biliscript/reader/chat/chat-state").applyConversationIdentity;
let setSavedConversations: typeof import("@biliscript/reader/chat/chat-state").setSavedConversations;
let resetChatSessionStateForTests: typeof import("@biliscript/reader/chat/chat-state").resetChatSessionStateForTests;
let getReaderUndoCapsule: typeof import("../../apps/extension/src/reader/undo-controller.js").getReaderUndoCapsule;
let resetReaderUndoControllerForTests: typeof import("../../apps/extension/src/reader/undo-controller.js").resetReaderUndoControllerForTests;
let notifyDetachedDocumentCleanup: typeof import("@biliscript/reader/shared/active-host").notifyDetachedDocumentCleanup;

async function importModule() {
  const module = await import("../../apps/extension/src/reader/chat/lists.js");
  const chatState = await import("@biliscript/reader/chat/chat-state");
  const undoController = await import("../../apps/extension/src/reader/undo-controller.js");
  const activeHost = await import("@biliscript/reader/shared/active-host");
  createReaderChatLists = module.createReaderChatLists;
  chatSessionState = chatState.chatSessionState;
  chatSessionStateForTests = chatState.chatSessionStateForTests;
  applyConversationIdentity = chatState.applyConversationIdentity;
  setSavedConversations = chatState.setSavedConversations;
  resetChatSessionStateForTests = chatState.resetChatSessionStateForTests;
  getReaderUndoCapsule = undoController.getReaderUndoCapsule;
  resetReaderUndoControllerForTests = undoController.resetReaderUndoControllerForTests;
  notifyDetachedDocumentCleanup = activeHost.notifyDetachedDocumentCleanup;
}

function makeDeps(overrides: Partial<CreateReaderChatListsDeps> = {}) {
  const readingView = document.createElement("div");
  readingView.id = "biliscript-reading-view";
  readingView.classList.add("open");
  const historyPopover = document.createElement("section");
  historyPopover.className = "chat-history-popover";
  const historyHead = document.createElement("div");
  historyHead.className = "chat-history-popover-head biliscript-subpage-nav-bar biliscript-subpage-nav-bar--trailing-auto";
  const historyBackBtn = document.createElement("button");
  historyBackBtn.type = "button";
  historyBackBtn.className = "biliscript-subpage-nav-btn biliscript-subpage-nav-leading";
  historyBackBtn.title = "返回对话";
  historyBackBtn.setAttribute("aria-label", "返回对话");
  const historyTitle = document.createElement("span");
  historyTitle.className = "chat-history-popover-title biliscript-subpage-nav-title";
  historyTitle.textContent = "历史记录";
  const historyClearBtn = document.createElement("button");
  historyClearBtn.type = "button";
  historyClearBtn.className = "chat-history-clear-btn";
  historyHead.append(historyBackBtn, historyTitle, historyClearBtn);
  const historyList = document.createElement("div");
  historyList.className = "chat-history-list biliscript-subpage-scroll-host";
  const filters = document.createElement("div");
  filters.className = "chat-history-filters";
  filters.innerHTML = '<input type="search"><div class="chat-history-scope"><button data-scope="all"></button><button data-scope="video"></button></div>';
  historyPopover.append(historyHead, filters, historyList);
  readingView.append(historyPopover);
  document.body.append(readingView);

  const deps: CreateReaderChatListsDeps = {
    historyPopover,
    historyList,
    historyClearBtn,
    historyBackBtn,
    historyTitle,
    applyById: vi.fn(),
    deleteById: vi.fn(async () => null),
    isTurnActive: vi.fn(() => false),
    confirmDeleteCurrent: vi.fn(async () => true),
    startNewConversation: vi.fn(async () => true),
    hideHistoryPopover: vi.fn(),
    ...overrides
  };
  const lists = createReaderChatLists(deps);
  return { deps, lists, historyPopover, historyHead, historyBackBtn, historyTitle, historyList, historyClearBtn, readingView };
}

function clickOnce(el: Element) {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

const VIDEO_CONTEXT = { isVideoContext: true, title: "测试视频", url: "https://www.bilibili.com/video/BV1" };

beforeEach(async () => {
  document.body.innerHTML = "";
  resetModuleState();
  await importModule();
  resetReaderUndoControllerForTests();
  resetChatSessionStateForTests();
  chatSessionStateForTests.providers = [{ id: "p1", name: "平台一", enabled: true }];
  chatSessionStateForTests.contextData = { ...VIDEO_CONTEXT };
});

describe("renderHistoryList（历史会话）", () => {
  it("按消息时间混排聊天分段与视频，搜索、打开和删除只作用于命中的段", async () => {
    const { configureSubtitleCacheStoreForTests } = await import("../../apps/extension/src/subtitle/store-client.js");
    const { createSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const { saveConversationEntry } = await import("../../apps/extension/src/chat/conversation-storage.js");
    const store = createSubtitleIdbStore({ indexedDB: null });
    configureSubtitleCacheStoreForTests(store);
    const openGeneralSegment = vi.fn(async () => {});
    const { lists, deps, historyPopover, historyList } = makeDeps({ openGeneralSegment });
    try {
      chatSessionStateForTests.liveContextData = { ...VIDEO_CONTEXT };
      chatSessionStateForTests.liveContextKey = "video:BV1|1";
      const id = mustConversationId("general-main-stream");
      await saveConversationEntry({
        id, kind: "chat", title: "主流", contextKey: "general", contextTitle: "", contextUrl: "",
        isVideoContext: false, createdAt: 100, updatedAt: 300, contextRef: null,
        messages: [
          { role: "user", content: "早先的问题", segmentId: "a", createdAt: 100 },
          { role: "assistant", content: "独立回答", segmentId: "a", createdAt: 110 },
          { role: "user", content: "新的问题", segmentId: "b", createdAt: 300 }
        ]
      });
      await saveConversationEntry({
        id: mustConversationId("c1"), kind: "chat", title: "会话一", contextKey: "video:BV1|1", contextTitle: "", contextUrl: VIDEO_CONTEXT.url,
        isVideoContext: true, createdAt: 200, updatedAt: 200, contextRef: null, messages: [{ role: "user", content: "中间的视频" }]
      });
      lists.renderHistoryList();
      await vi.waitFor(() => expect(historyList.querySelectorAll(".chat-history-item")).toHaveLength(3));
      expect([...historyList.querySelectorAll<HTMLElement>(".chat-history-item")].map(el => el.dataset.segmentId ?? el.dataset.id))
        .toEqual(["b", "c1", "a"]);
      clickOnce(historyPopover.querySelector('[data-scope="video"]')!);
      expect(historyList.querySelectorAll(".chat-history-item")).toHaveLength(1);
      expect(historyList.querySelector(".chat-history-item")?.getAttribute("data-id")).toBe("c1");
      clickOnce(historyPopover.querySelector('[data-scope="all"]')!);
      await vi.waitFor(() => expect(historyList.querySelectorAll(".chat-history-item")).toHaveLength(3));
      const input = historyPopover.querySelector("input")!;
      input.value = "独立回答";
      input.dispatchEvent(new Event("input"));
      expect(historyList.textContent).toContain("早先的问题");
      expect(historyList.textContent).not.toContain("新的问题");
      clickOnce(historyList.querySelector(".chat-history-open")!);
      expect(openGeneralSegment).toHaveBeenCalledWith("a");
      expect(deps.applyById).not.toHaveBeenCalled();
      clickOnce(historyList.querySelector(".chat-history-remove")!);
      await vi.waitFor(async () => expect((await store.getConversation(id))?.messages).toMatchObject([{ segmentId: "b" }]));
      expect(deps.deleteById).not.toHaveBeenCalled();
    } finally {
      lists.dispose();
      configureSubtitleCacheStoreForTests(null);
    }
  });

  it("空列表：占位文案 + 清空按钮隐藏", () => {
    const { lists, historyList, historyClearBtn } = makeDeps();
    lists.renderHistoryList();
    expect(historyList.innerHTML).toContain("chat-history-empty");
    expect(historyClearBtn.hidden).toBe(true);
  });

  it("有会话：清空按钮显示，渲染条目，open 点击触发 applyById + 关历史 popover", () => {
    setSavedConversations([
      { id: mustConversationId("c1"), kind: "chat", title: "会话一", contextKey: "", contextTitle: "", contextUrl: "", isVideoContext: true, createdAt: 0, updatedAt: 0, contextRef: null, messages: [] },
      { id: mustConversationId("c2"), kind: "chat", title: "会话二", contextKey: "", contextTitle: "", contextUrl: "", isVideoContext: true, createdAt: 0, updatedAt: 0, contextRef: null, messages: [] }
    ]);
    applyConversationIdentity({ id: mustConversationId("c2") });
    const { lists, deps, historyList, historyClearBtn } = makeDeps();
    lists.renderHistoryList();

    expect(historyClearBtn.hidden).toBe(false);
    const items = [...historyList.querySelectorAll(".chat-history-item")];
    expect(items).toHaveLength(2);
    expect(items[0].classList.contains("is-active")).toBe(false);
    expect(items[1].classList.contains("is-active")).toBe(true);

    clickOnce(items[0].querySelector(".chat-history-open")!);
    expect(deps.applyById).toHaveBeenCalledWith("c1");
    expect(deps.hideHistoryPopover).toHaveBeenCalledTimes(1);
  });

  it("remove 点击：调用 deleteById 回调", async () => {
    setSavedConversations([
      { id: mustConversationId("c1"), kind: "chat", title: "会话一", contextKey: "", contextTitle: "", contextUrl: "", isVideoContext: true, createdAt: 0, updatedAt: 0, contextRef: null, messages: [] }
    ]);
    const { lists, deps, historyList } = makeDeps();
    lists.renderHistoryList();

    clickOnce(historyList.querySelector(".chat-history-remove")!);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.deleteById).toHaveBeenCalledWith("c1");
  });

  it("伴看记录展示类别与数量，打开只读详情按需水合不恢复对话或提供伴看动作", async () => {
    const liveFull = {
      id: mustConversationId("live:BV1test000000:1"),
      kind: "live-text-tool" as const,
      title: "伴看视频",
      contextKey: "video:BV1test000000|1",
      contextTitle: "伴看视频",
      contextUrl: "https://www.bilibili.com/video/BV1test000000",
      isVideoContext: true as const,
      createdAt: 100,
      updatedAt: 200,
      contextRef: { bvid: "BV1test000000", cid: "1", pageIndex: 1, title: "伴看视频", url: "https://www.bilibili.com/video/BV1test000000" },
      messages: [] as [],
      records: [
        {
          callId: "completed",
          source: "gemini" as const,
          status: "completed" as const,
          objective: "梳理论点",
          summary: "完成摘要",
          markdown: "# 完整结果\n\n**正文**",
          startedAt: 100,
          endedAt: 200,
          durationMs: 100
        },
        {
          callId: "failed",
          source: "moss" as const,
          status: "failed" as const,
          objective: "总结全片",
          summary: "失败前摘要",
          markdown: "失败前全文",
          error: "模型限流",
          startedAt: 50,
          endedAt: 80,
          durationMs: 30
        }
      ]
    };
    const loadLiveHistoryById = vi.fn(async () => liveFull);
    applyConversationIdentity({ id: mustConversationId("ordinary"), history: [{ role: "user", content: "普通问题" }] });
    setSavedConversations([liveFull]);
    expect("records" in chatSessionState.savedConversations[0]).toBe(false);
    expect(chatSessionState.savedConversations[0]).toMatchObject({ kind: "live-text-tool", recordCount: 2 });

    const { lists, deps, historyPopover, historyHead, historyBackBtn, historyTitle, historyList } = makeDeps({ loadLiveHistoryById });
    lists.renderHistoryList();

    expect(historyList.textContent).toContain("伴看记录");
    expect(historyList.textContent).toContain("伴看视频");
    expect(historyList.textContent).toContain("2 条记录");
    expect(loadLiveHistoryById).not.toHaveBeenCalled();

    historyList.scrollTop = 120;
    historyList.dispatchEvent(new Event("scroll"));
    expect(historyPopover.getAttribute("data-biliscript-scrolled")).toBe("1");

    clickOnce(historyList.querySelector(".chat-history-open")!);
    expect(loadLiveHistoryById).toHaveBeenCalledWith("live:BV1test000000:1");
    await Promise.resolve();
    await Promise.resolve();

    expect(historyList.scrollTop).toBe(0);
    expect(historyPopover.hasAttribute("data-biliscript-scrolled")).toBe(false);
    expect(historyList.querySelector(".chat-live-history-back")).toBeNull();
    expect(historyTitle.textContent).toBe("伴看记录");
    expect(historyBackBtn.getAttribute("aria-label")).toBe("返回历史列表");
    expect(historyHead.classList.contains("biliscript-subpage-nav-bar--s0")).toBe(true);
    expect(historyHead.classList.contains("biliscript-subpage-nav-bar--trailing-auto")).toBe(false);
    expect(deps.applyById).not.toHaveBeenCalled();
    expect(deps.hideHistoryPopover).not.toHaveBeenCalled();
    expect(chatSessionState.currentConversationId).toBe("ordinary");
    expect(chatSessionState.chatHistory).toEqual([{ role: "user", content: "普通问题" }]);
    expect(historyList.textContent).toContain("梳理论点");
    expect(historyList.textContent).toContain("完成摘要");
    expect(historyList.textContent).toContain("模型限流");
    expect(historyList.textContent).toContain("失败前摘要");
    expect(historyList.querySelector(".chat-live-tool-record-markdown")?.textContent).toContain("完整结果");
    expect(historyList.querySelectorAll("details[data-record-details]")).toHaveLength(2);
    expect(historyList.querySelector("[data-live-record-action]")).toBeNull();

    historyList.scrollTop = 40;
    historyList.dispatchEvent(new Event("scroll"));
    expect(historyPopover.getAttribute("data-biliscript-scrolled")).toBe("1");

    expect(lists.exitLiveHistoryDetail()).toBe(true);
    expect(historyList.querySelector(".chat-live-history-detail")).toBeNull();
    expect(historyList.scrollTop).toBe(120);
    expect(historyPopover.getAttribute("data-biliscript-scrolled")).toBe("1");
    expect(historyTitle.textContent).toBe("全部对话");
    expect(historyBackBtn.getAttribute("aria-label")).toBe("返回对话");
    expect(historyHead.classList.contains("biliscript-subpage-nav-bar--trailing-auto")).toBe(true);
    clickOnce(historyList.querySelector(".chat-history-remove")!);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(deps.deleteById).toHaveBeenCalledWith("live:BV1test000000:1");
  });

  it("水合返回缺损伴看条目（缺少 records 数组）时安全降级为空列表不崩溃", async () => {
    const liveSummarySeed = {
      id: mustConversationId("live:BV1broken:1"),
      kind: "live-text-tool" as const,
      title: "损坏伴看记录",
      contextKey: "video:BV1broken|1",
      contextTitle: "损坏伴看记录",
      contextUrl: "https://www.bilibili.com/video/BV1broken",
      isVideoContext: true as const,
      createdAt: 100,
      updatedAt: 200,
      contextRef: { bvid: "BV1broken", cid: "1", pageIndex: 1, title: "损坏伴看记录", url: "https://www.bilibili.com/video/BV1broken" },
      messages: [] as [],
      records: []
    };
    const loadLiveHistoryById = vi.fn(async () => ({ kind: "live-text-tool" }) as never);
    setSavedConversations([liveSummarySeed]);

    const { lists, historyList } = makeDeps({ loadLiveHistoryById });
    lists.renderHistoryList();
    clickOnce(historyList.querySelector(".chat-history-open")!);
    await Promise.resolve();
    await Promise.resolve();

    expect(historyList.querySelector(".chat-live-history-detail")).not.toBeNull();
    expect(historyList.textContent).toContain("0 条记录");
  });
});

describe("历史定位、切换与删除撤销（工单 05）", () => {
  function conversation(id: string) {
    return { id: mustConversationId(id), kind: "chat" as const, title: `会话 ${id}`, contextKey: "", contextTitle: "", contextUrl: "", isVideoContext: true, createdAt: 0, updatedAt: 0, contextRef: null, messages: [] };
  }

  function seed(ids = ["c1", "c2", "c3"]) {
    setSavedConversations(ids.map(conversation));
  }

  async function flushPromises() {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }

  it("当前项带 is-active 与 aria-current 且无多余文字徽标，打开时以 nearest 定位", () => {
    seed(["c1", "c2"]);
    applyConversationIdentity({ id: mustConversationId("c2") });
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      const { lists, historyList } = makeDeps();
      lists.renderHistoryList({ revealCurrent: true });

      const activeRow = historyList.querySelector(".chat-history-item[data-id=c2]")!;
      const active = historyList.querySelector(".chat-history-open[data-id=c2]")!;
      expect(activeRow.classList.contains("is-active")).toBe(true);
      expect(active.getAttribute("aria-current")).toBe("true");
      expect(active.querySelector(".chat-history-current")).toBeNull();
      expect(historyList.querySelector(".chat-history-item[data-id=c1]")?.classList.contains("is-active")).toBe(false);
      expect(historyList.querySelector(".chat-history-open[data-id=c1]")?.getAttribute("aria-current")).toBeNull();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    } finally {
      if (originalScrollIntoView) {
        HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      }
    }
  });

  it("当前身份晚于首次渲染落定：重渲同样以 nearest 跟随", () => {
    seed(["c1", "c2"]);
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      const { lists } = makeDeps();
      lists.renderHistoryList();
      expect(scrollIntoView).not.toHaveBeenCalled();

      applyConversationIdentity({ id: mustConversationId("c2") });
      lists.renderHistoryList();
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    } finally {
      if (originalScrollIntoView) {
        HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
      } else {
        Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
      }
    }
  });

  it("整行除删除键外均可打开，删除不会冒泡成切换", () => {
    seed(["c1"]);
    const { lists, deps, historyList } = makeDeps();
    lists.renderHistoryList();

    clickOnce(historyList.querySelector(".chat-history-remove")!);
    expect(deps.applyById).not.toHaveBeenCalled();
    clickOnce(historyList.querySelector(".chat-history-item")!);
    expect(deps.applyById).toHaveBeenCalledWith("c1");
    expect(deps.hideHistoryPopover).toHaveBeenCalledTimes(1);
  });

  it("在途切换保留历史并显示忙碌，重复提交单飞，落定后才退出", async () => {
    seed(["c1", "c2"]);
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const { lists, deps, historyList } = makeDeps({ applyById: vi.fn(() => gate) });
    lists.renderHistoryList();
    const row = historyList.querySelector(".chat-history-item[data-id=c1]")!;

    clickOnce(row);
    expect(historyList.textContent).toContain("正在保存当前回答…");
    expect(historyList.querySelector(".chat-history-item[data-id=c1]")?.getAttribute("aria-busy")).toBe("true");
    expect(historyList.getAttribute("aria-busy")).toBe("true");
    const busyButton = historyList.querySelector<HTMLButtonElement>(".chat-history-open[data-id=c1]")!;
    expect(busyButton.getAttribute("aria-disabled")).toBe("true");
    expect(busyButton.disabled).toBe(false);
    expect(document.activeElement).toBe(busyButton);
    expect(deps.hideHistoryPopover).not.toHaveBeenCalled();
    clickOnce(historyList.querySelector(".chat-history-item[data-id=c1]")!);
    expect(deps.applyById).toHaveBeenCalledTimes(1);

    release();
    await flushPromises();
    expect(deps.hideHistoryPopover).toHaveBeenCalledTimes(1);
    expect(historyList.textContent).not.toContain("正在保存当前回答…");
    expect(historyList.getAttribute("aria-busy")).toBeNull();
  });

  it("删除后聚焦下一项且弹出面板级撤销胶囊（无旧内联撤销条）；撤销恢复顺序和原条目焦点", async () => {
    vi.useFakeTimers();
    try {
      const original = ["c1", "c2", "c3"].map(conversation);
      seed();
      const undo = vi.fn(async () => setSavedConversations(original));
      const { lists, historyList, readingView } = makeDeps({
        deleteById: vi.fn(async (id) => {
          setSavedConversations(chatSessionState.savedConversations.filter((item) => item.id !== id));
          return { id, undo };
        })
      });
      lists.renderHistoryList();
      clickOnce(historyList.querySelector(".chat-history-remove[data-id=c2]")!);
      await flushPromises();

      expect(chatSessionState.savedConversations.map((item) => item.id)).toEqual(["c1", "c3"]);
      expect(document.activeElement).toBe(historyList.querySelector(".chat-history-open[data-id=c3]"));
      expect(historyList.querySelector(".chat-history-undo")).toBeNull();
      const capsule = readingView.querySelector<HTMLElement>(".biliscript-undo-capsule")!;
      expect(capsule).not.toBeNull();
      expect(capsule.hidden).toBe(false);
      expect(capsule.textContent).toContain("已删除历史记录");

      clickOnce(capsule.querySelector(".bs-undo-btn")!);
      await flushPromises();
      expect(undo).toHaveBeenCalledTimes(1);
      expect(chatSessionState.savedConversations.map((item) => item.id)).toEqual(["c1", "c2", "c3"]);
      expect(document.activeElement).toBe(historyList.querySelector(".chat-history-open[data-id=c2]"));
      expect(getReaderUndoCapsule()?.isActive()).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("删除末项聚焦上一项，6 秒后撤销胶囊自动失效", async () => {
    vi.useFakeTimers();
    try {
      seed(["c1", "c2"]);
      const { lists, historyList } = makeDeps({
        deleteById: vi.fn(async (id) => {
          setSavedConversations(chatSessionState.savedConversations.filter((item) => item.id !== id));
          return { id, undo: vi.fn(async () => {}) };
        })
      });
      lists.renderHistoryList();
      clickOnce(historyList.querySelector(".chat-history-remove[data-id=c2]")!);
      await flushPromises();
      expect(document.activeElement).toBe(historyList.querySelector(".chat-history-open[data-id=c1]"));
      expect(getReaderUndoCapsule()?.isActive()).toBe(true);

      await vi.advanceTimersByTimeAsync(5999);
      expect(getReaderUndoCapsule()?.isActive()).toBe(true);
      await vi.advanceTimersByTimeAsync(1);
      expect(getReaderUndoCapsule()?.isActive()).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("连续删除只保留最后一次撤销，settlePendingDeletion 作废当前会话撤销槽", async () => {
    vi.useFakeTimers();
    try {
      seed(["c1", "c2"]);
      const undoFirst = vi.fn(async () => {});
      const undoSecond = vi.fn(async () => setSavedConversations([conversation("c2")]));
      const { lists, historyList, readingView } = makeDeps({
        deleteById: vi.fn(async (id) => {
          setSavedConversations(chatSessionState.savedConversations.filter((item) => item.id !== id));
          return { id, undo: id === "c1" ? undoFirst : undoSecond };
        })
      });
      lists.renderHistoryList();
      clickOnce(historyList.querySelector(".chat-history-remove[data-id=c1]")!);
      await flushPromises();
      clickOnce(historyList.querySelector(".chat-history-remove[data-id=c2]")!);
      await flushPromises();

      const undoBtn = readingView.querySelector<HTMLButtonElement>(".biliscript-undo-capsule .bs-undo-btn")!;
      clickOnce(undoBtn);
      await flushPromises();
      expect(undoFirst).not.toHaveBeenCalled();
      expect(undoSecond).toHaveBeenCalledTimes(1);

      clickOnce(historyList.querySelector(".chat-history-remove[data-id=c2]")!);
      await flushPromises();
      expect(getReaderUndoCapsule()?.isActive()).toBe(true);
      lists.settlePendingDeletion();
      expect(getReaderUndoCapsule()?.isActive()).toBe(false);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it("当前在途会话删除前确认，取消零副作用；确认删除不弹撤销胶囊", async () => {
    seed(["c1"]);
    applyConversationIdentity({ id: mustConversationId("c1") });
    const confirmDeleteCurrent = vi.fn(async () => false);
    const { lists, deps, historyList } = makeDeps({
      isTurnActive: () => true,
      confirmDeleteCurrent,
      deleteById: vi.fn(async (id) => {
        setSavedConversations(chatSessionState.savedConversations.filter((item) => item.id !== id));
        return { id, undo: vi.fn(async () => {}) };
      })
    });
    lists.renderHistoryList();
    clickOnce(historyList.querySelector(".chat-history-remove")!);
    await flushPromises();
    expect(confirmDeleteCurrent).toHaveBeenCalledWith(expect.stringContaining("正在生成的回答将被丢弃"));
    expect(deps.deleteById).not.toHaveBeenCalled();

    confirmDeleteCurrent.mockResolvedValue(true);
    clickOnce(historyList.querySelector(".chat-history-remove")!);
    await flushPromises();
    expect(deps.deleteById).toHaveBeenCalledWith("c1");
    expect(getReaderUndoCapsule()?.isActive() ?? false).toBe(false);
  });

  it("空态提供开始新会话，完成后退出并聚焦输入框", async () => {
    const { lists, deps, historyList } = makeDeps();
    lists.renderHistoryList();
    clickOnce(historyList.querySelector(".chat-history-start-new")!);
    await flushPromises();
    expect(deps.startNewConversation).toHaveBeenCalledTimes(1);
    expect(deps.hideHistoryPopover).toHaveBeenCalledTimes(1);
  });

  it("开始新会话被取消：历史保持，不再触发退出", async () => {
    const { lists, deps, historyList } = makeDeps({ startNewConversation: vi.fn(async () => false) });
    lists.renderHistoryList();
    clickOnce(historyList.querySelector(".chat-history-start-new")!);
    await flushPromises();
    expect(deps.startNewConversation).toHaveBeenCalledTimes(1);
    expect(deps.hideHistoryPopover).not.toHaveBeenCalled();
  });

  it("连续删除乱序落定：先发后至的旧删除不覆盖最新撤销条与焦点", async () => {
    seed(["c1", "c2", "c3"]);
    const pending: Array<() => void> = [];
    const undos = new Map<string, ReturnType<typeof vi.fn>>();
    const deleteById = vi.fn((id: ConversationId) => {
      setSavedConversations(chatSessionState.savedConversations.filter((item) => item.id !== id));
      return new Promise<{ id: ConversationId; undo: () => Promise<void> }>((resolve) => {
        pending.push(() => {
          const undo = vi.fn(async () => {});
          undos.set(id, undo);
          resolve({ id, undo });
        });
      });
    });
    const { lists, historyList, readingView } = makeDeps({ deleteById });
    lists.renderHistoryList();

    clickOnce(historyList.querySelector(".chat-history-remove[data-id=c2]")!);
    await flushPromises();
    clickOnce(historyList.querySelector(".chat-history-remove[data-id=c3]")!);
    await flushPromises();
    expect(deleteById).toHaveBeenCalledTimes(2);

    pending[1]();
    await flushPromises();
    expect(document.activeElement).toBe(historyList.querySelector(".chat-history-open[data-id=c1]"));

    pending[0]();
    await flushPromises();
    expect(document.activeElement).toBe(historyList.querySelector(".chat-history-open[data-id=c1]"));
    clickOnce(readingView.querySelector(".biliscript-undo-capsule .bs-undo-btn")!);
    await flushPromises();
    expect(undos.get("c3")).toHaveBeenCalledTimes(1);
    expect(undos.get("c2")).not.toHaveBeenCalled();
  });

  it("离开历史时在途删除落定：不复活撤销胶囊、不抢焦点", async () => {
    seed(["c1", "c2"]);
    let resolveDeletion: (() => void) | null = null;
    const { lists, historyList } = makeDeps({
      deleteById: vi.fn((id: ConversationId) => {
        setSavedConversations(chatSessionState.savedConversations.filter((item) => item.id !== id));
        return new Promise<{ id: ConversationId; undo: () => Promise<void> }>((resolve) => {
          resolveDeletion = () => resolve({ id, undo: vi.fn(async () => {}) });
        });
      })
    });
    lists.renderHistoryList();
    clickOnce(historyList.querySelector(".chat-history-remove[data-id=c1]")!);
    await flushPromises();

    lists.settlePendingDeletion();
    resolveDeletion!();
    await flushPromises();

    expect(getReaderUndoCapsule()?.isActive() ?? false).toBe(false);
    expect(document.activeElement).not.toBe(historyList.querySelector(".chat-history-open[data-id=c2]"));
  });

  it("伴看详情内保留面板级撤销胶囊；撤销后回到列表并聚焦被恢复项", async () => {
    const live = {
      id: "live:BV1test000000:1",
      kind: "live-text-tool" as const,
      title: "伴看视频",
      contextKey: "video:BV1test000000|1",
      contextTitle: "伴看视频",
      contextUrl: "https://www.bilibili.com/video/BV1test000000",
      isVideoContext: true,
      createdAt: 100,
      updatedAt: 200,
      contextRef: { bvid: "BV1test000000", cid: "1" },
      messages: [],
      records: []
    };
    const original = [conversation("c1"), live];
    seed(["c1"]);
    setSavedConversations(original as never);
    const undo = vi.fn(async () => setSavedConversations(original as never));
    const { lists, historyList, readingView } = makeDeps({
      deleteById: vi.fn(async (id) => {
        setSavedConversations(chatSessionState.savedConversations.filter((item) => item.id !== id));
        return { id, undo };
      })
    });
    lists.renderHistoryList();
    clickOnce(historyList.querySelector(".chat-history-remove[data-id=c1]")!);
    await flushPromises();
    expect(historyList.querySelector(".chat-history-undo")).toBeNull();
    expect(getReaderUndoCapsule()?.isActive()).toBe(true);

    clickOnce(historyList.querySelector(".chat-history-open[data-id='live:BV1test000000:1']")!);
    expect(historyList.querySelector(".chat-live-history-detail")).not.toBeNull();
    expect(getReaderUndoCapsule()?.isActive()).toBe(true);

    clickOnce(readingView.querySelector(".biliscript-undo-capsule .bs-undo-btn")!);
    await flushPromises();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(historyList.querySelector(".chat-live-history-detail")).toBeNull();
    expect(document.activeElement).toBe(historyList.querySelector(".chat-history-open[data-id=c1]"));
  });

  it("settleTurn 未落定前调用 cancelPendingSwitch：作废切换且恢复清空按钮可用", async () => {
    seed(["c1", "c2"]);
    let releaseSettle = () => {};
    const settleGate = new Promise<void>((resolve) => { releaseSettle = resolve; });
    const { lists, deps, historyList, historyClearBtn } = makeDeps({
      settleTurn: vi.fn(() => settleGate)
    });
    lists.renderHistoryList();

    clickOnce(historyList.querySelector(".chat-history-item[data-id=c1]")!);
    expect(historyClearBtn.disabled).toBe(true);
    expect(deps.applyById).not.toHaveBeenCalled();

    lists.cancelPendingSwitch();
    expect(historyClearBtn.disabled).toBe(false);
    expect(historyList.getAttribute("aria-busy")).toBeNull();

    releaseSettle();
    await flushPromises();
    expect(deps.applyById).not.toHaveBeenCalled();
    expect(deps.hideHistoryPopover).not.toHaveBeenCalled();
  });

  it("伴看详情隐藏清空全部按钮；exitLiveHistoryDetail 返回列表并归还焦点", () => {
    const live = {
      id: "live:BV1test000000:1",
      kind: "live-text-tool" as const,
      title: "伴看视频",
      contextKey: "video:BV1test000000|1",
      contextTitle: "伴看视频",
      contextUrl: "https://www.bilibili.com/video/BV1test000000",
      isVideoContext: true,
      createdAt: 100,
      updatedAt: 200,
      contextRef: { bvid: "BV1test000000", cid: "1" },
      messages: [],
      records: []
    };
    seed(["c1"]);
    setSavedConversations([conversation("c1"), live] as never);
    const { lists, historyList, historyClearBtn } = makeDeps();
    lists.renderHistoryList();
    expect(historyClearBtn.hidden).toBe(false);

    clickOnce(historyList.querySelector(".chat-history-open[data-id='live:BV1test000000:1']")!);
    expect(historyClearBtn.hidden).toBe(true);

    expect(lists.exitLiveHistoryDetail()).toBe(true);
    expect(lists.exitLiveHistoryDetail()).toBe(false);
    expect(historyClearBtn.hidden).toBe(false);
    expect(document.activeElement).toBe(historyList.querySelector(".chat-history-open[data-id='live:BV1test000000:1']"));
  });

  it("视频会话的站点徽章作为新标签页外链置于元信息行右侧，点击不触发切换会话，删除键渲染垃圾桶图标", () => {
    setSavedConversations([
      {
        id: mustConversationId("c-bili"),
        kind: "chat",
        title: "B站视频会话",
        contextKey: "video:BV1xx411c7mD|101",
        contextTitle: "B站视频会话",
        contextUrl: "https://www.bilibili.com/list/watchlater?bvid=BV1xx411c7mD&p=3",
        isVideoContext: true,
        createdAt: 100,
        updatedAt: 200,
        contextRef: null,
        messages: []
      },
      {
        id: mustConversationId("c-yt"),
        kind: "chat",
        title: "YouTube视频会话",
        contextKey: "video:youtube:dQw4w9WgXcQ",
        contextTitle: "YouTube视频会话",
        contextUrl: "",
        isVideoContext: true,
        createdAt: 100,
        updatedAt: 200,
        contextRef: null,
        messages: []
      },
      {
        id: mustConversationId("c-non-video"),
        kind: "chat",
        title: "非视频会话",
        contextKey: "page:example",
        contextTitle: "非视频会话",
        contextUrl: "javascript:alert(1)",
        isVideoContext: false,
        createdAt: 100,
        updatedAt: 200,
        contextRef: null,
        messages: []
      }
    ]);
    const { lists, deps, historyList } = makeDeps();
    lists.renderHistoryList();

    const biliRow = historyList.querySelector('.chat-history-item[data-id="c-bili"]')!;
    const biliMetaChildren = [...biliRow.querySelector(".chat-history-meta-row")!.children];
    expect(biliMetaChildren[0].classList.contains("chat-history-meta")).toBe(true);
    expect(biliMetaChildren[1].classList.contains("chat-history-site-link")).toBe(true);

    const biliLink = biliRow.querySelector<HTMLAnchorElement>(".chat-history-site-link")!;
    expect(biliLink.tagName).toBe("A");
    expect(biliLink.href).toBe("https://www.bilibili.com/video/BV1xx411c7mD/?p=3");
    expect(biliLink.target).toBe("_blank");
    expect(biliLink.rel).toBe("noopener noreferrer");
    expect(biliLink.textContent).toBe("B 站");
    expect(biliLink.querySelector("svg.chat-history-site-arrow")).not.toBeNull();

    const ytLink = historyList.querySelector<HTMLAnchorElement>('.chat-history-item[data-id="c-yt"] .chat-history-site-link')!;
    expect(ytLink.href).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    expect(ytLink.textContent).toBe("YouTube");

    expect(historyList.querySelector('.chat-history-item[data-id="c-non-video"] .chat-history-site')).toBeNull();

    clickOnce(biliLink);
    expect(deps.applyById).not.toHaveBeenCalled();
    expect(deps.hideHistoryPopover).not.toHaveBeenCalled();

    expect(biliRow.querySelector(".chat-history-remove svg")).not.toBeNull();
  });

  it("历史列表滚动状态同步写入 data-biliscript-scrolled，并在复位、跨文档清理与 dispose 后零残留", () => {
    const { lists, historyPopover, historyList } = makeDeps();
    expect(historyPopover.hasAttribute("data-biliscript-scrolled")).toBe(false);

    historyList.scrollTop = 48;
    historyList.dispatchEvent(new Event("scroll"));
    expect(historyPopover.getAttribute("data-biliscript-scrolled")).toBe("1");

    historyList.scrollTop = 0;
    historyList.dispatchEvent(new Event("scroll"));
    expect(historyPopover.hasAttribute("data-biliscript-scrolled")).toBe(false);

    historyList.scrollTop = 72;
    historyList.dispatchEvent(new Event("scroll"));
    expect(historyPopover.getAttribute("data-biliscript-scrolled")).toBe("1");

    lists.resetScrollState({ resetScrollTop: true });
    expect(historyList.scrollTop).toBe(0);
    expect(historyPopover.hasAttribute("data-biliscript-scrolled")).toBe(false);

    historyList.scrollTop = 64;
    historyList.dispatchEvent(new Event("scroll"));
    expect(historyPopover.getAttribute("data-biliscript-scrolled")).toBe("1");

    lists.resetLiveHistoryDetail();
    expect(historyList.scrollTop).toBe(0);
    expect(historyPopover.hasAttribute("data-biliscript-scrolled")).toBe(false);

    lists.dispose();
    historyList.scrollTop = 90;
    historyList.dispatchEvent(new Event("scroll"));
    expect(historyPopover.hasAttribute("data-biliscript-scrolled")).toBe(false);

    const detachedDoc = document.implementation.createHTMLDocument("Detached History");
    const detachedPopover = detachedDoc.createElement("section");
    detachedPopover.className = "chat-history-popover";
    const detachedList = detachedDoc.createElement("div");
    detachedList.className = "chat-history-list";
    detachedPopover.append(detachedList);
    detachedDoc.body.append(detachedPopover);

    const detachedLists = createReaderChatLists({
      historyPopover: detachedPopover,
      historyList: detachedList,
      historyClearBtn: null,
      applyById: vi.fn(),
      deleteById: vi.fn(async () => null),
      isTurnActive: () => false,
      confirmDeleteCurrent: () => true,
      startNewConversation: () => true,
      hideHistoryPopover: vi.fn()
    });
    detachedList.scrollTop = 55;
    detachedList.dispatchEvent(new Event("scroll"));
    expect(detachedPopover.getAttribute("data-biliscript-scrolled")).toBe("1");

    notifyDetachedDocumentCleanup(detachedDoc);
    expect(detachedPopover.hasAttribute("data-biliscript-scrolled")).toBe(false);
    detachedList.scrollTop = 80;
    detachedList.dispatchEvent(new Event("scroll"));
    expect(detachedPopover.hasAttribute("data-biliscript-scrolled")).toBe(false);
    detachedLists.dispose();
  });

  it("reader-chat.css 满足左侧抽屉独立导航和滚动余量、窄幅 S2 降级与无叠层契约", () => {
    const css = readFileSync(join(process.cwd(), "packages/reader/src/styles/reader-chat.css"), "utf8").replace(
      /\/\*[\s\S]*?\*\//g,
      ""
    );

    expect(css).toMatch(
      /\.chat-history-list\s*\{[^}]*scroll-padding-top:\s*var\(--biliscript-space-xs\);/s
    );
    expect(css).toMatch(
      /@container\s*\(max-width:\s*380px\)\s*\{[^}]*\.chat-history-popover-head\.biliscript-subpage-nav-bar--trailing-auto\s+\.chat-history-popover-title/s
    );
    expect(css).toMatch(/\.chat-history-popover-head\s*\{[^}]*position:\s*relative;/s);
    expect(css).toMatch(/\.chat-note-draft-head::before\s*\{[^}]*display:\s*none;/s);
    expect(css).not.toContain(".chat-live-history-back");
    expect(css).not.toContain("biliscript-top-recede");
  });
});
