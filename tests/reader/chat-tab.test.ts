import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import { mountPlayerChain, showReaderTab } from "../helpers/reader-skeleton.js";
import { callbackStyleSendMessage } from "../helpers/chrome-runtime-host.js";
import { createMemoryStorageArea, type ChromeHostStorageArea } from "../helpers/memory-storage-area.js";
import { SELECTED_PROVIDER_KEY } from "@biliscript/core/shared/selected-provider";
import type { TestState } from "./reader-test-env.js";
import { READING_CHEVRON_DOWN_ICON } from "@biliscript/reader/ui/reading-icons";

const { gatewayMock, gatewayCoreMock } = vi.hoisted(() => ({
  gatewayMock: {
    getCurrentAid: vi.fn(() => 0),
    fetchHotComments: vi.fn(async (_count?: number) => [])
  },
  gatewayCoreMock: {
    bgFetchJson: vi.fn(),
    isBiliUrl: vi.fn(() => true)
  }
}));

vi.mock("../../apps/extension/src/bilibili/gateway.js", () => ({
  getCurrentAid: gatewayMock.getCurrentAid,
  fetchHotComments: gatewayMock.fetchHotComments,
  fetchHotCommentsResult: async (count = 20) => {
    if (!gatewayMock.getCurrentAid()) {
      return { comments: [], status: "fetch_failed", error: "无法获取视频 aid" };
    }
    try {
      const comments = await gatewayMock.fetchHotComments(count);
      return { comments, status: comments.length > 0 ? "present" : "empty" };
    } catch (error) {
      return {
        comments: [],
        status: "fetch_failed",
        error: String((error as Error)?.message || error)
      };
    }
  }
}));
vi.mock("../../apps/extension/src/bilibili/bg-transport.js", () => ({
  bgFetchJson: gatewayCoreMock.bgFetchJson,
  isBiliUrl: gatewayCoreMock.isBiliUrl
}));
vi.mock("@biliscript/reader/chat/image-compress", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@biliscript/reader/chat/image-compress")>();
  return {
    ...actual,
    createImageCompressor: () => ({
      compress: async () => ({ part: { mime: "image/webp", data: "aA==" }, bytes: 1 })
    })
  };
});

let state: TestState;
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");
let lazyChat: typeof import("../../apps/extension/src/reader/chat/lazy-tab.js");
let explainIntent: typeof import("../../apps/extension/src/reader/explain-intent.js");
let chatSessionState: typeof import("@biliscript/reader/chat/chat-state").chatSessionState;
let chatState: typeof import("@biliscript/reader/chat/chat-state");
let applyConversationIdentity: typeof import("@biliscript/reader/chat/chat-state").applyConversationIdentity;
let setSavedConversations: typeof import("@biliscript/reader/chat/chat-state").setSavedConversations;
let statusBus: typeof import("@biliscript/core/shared/subtitle-status-bus");

interface FakePort {
  name: string;
  postMessage: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  onMessage: {
    addListener: (fn: (msg: unknown) => void) => void;
    removeListener: (fn: (msg: unknown) => void) => void;
  };
  onDisconnect: {
    addListener: (fn: () => void) => void;
    removeListener: (fn: () => void) => void;
  };
}
const ports: FakePort[] = [];

type StorageListener = (changes: Record<string, unknown>, areaName: string) => void;
let providerList: Array<Record<string, unknown>> = [];
const storageListeners = new Set<StorageListener>();
function fireStorageChange(changes: Record<string, unknown>, areaName: string): void {
  [...storageListeners].forEach((listener) => listener(changes, areaName));
}

type Sendstub = ReturnType<typeof vi.fn>;
function stubChromeByType(): void {
  const chromeStub = window.chrome as unknown as {
    runtime: { sendMessage: Sendstub; connect: Sendstub };
    storage: {
      local: ChromeHostStorageArea;
      sync: { set: Sendstub };
      onChanged: { addListener: Sendstub; removeListener: Sendstub };
    };
  };
  chromeStub.runtime.sendMessage = callbackStyleSendMessage({
    "ai-providers-list": () => ({ ok: true, providers: providerList }),
    "get-settings": () => ({ ok: true, settings: {} }),
    "subtitle-cache": () => ({ handled: false }),
    "ensure-offscreen": () => ({ ok: true, ensured: true })
  });
  chromeStub.runtime.connect = vi.fn(() => {
    const messageListeners = new Set<(msg: unknown) => void>();
    const port: FakePort = {
      name: "offscreen-chat",
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onMessage: {
        addListener: (fn: (msg: unknown) => void) => messageListeners.add(fn),
        removeListener: (fn: (msg: unknown) => void) => messageListeners.delete(fn)
      },
      onDisconnect: {
        addListener: (_fn: () => void) => {},
        removeListener: (_fn: () => void) => {}
      }
    };
    (port as FakePort & { __fire?: (msg: unknown) => void }).__fire = (msg: unknown) =>
      messageListeners.forEach((fn) => fn(msg));
    queueMicrotask(() => messageListeners.forEach((fn) => fn({ __offscreenAck: true })));
    ports.push(port);
    return port;
  });
  chromeStub.storage.local = createMemoryStorageArea();
  chromeStub.storage.sync.set = vi.fn(async () => {});
  chromeStub.storage.onChanged.addListener = vi.fn((listener: StorageListener) => {
    storageListeners.add(listener);
  });
  chromeStub.storage.onChanged.removeListener = vi.fn((listener: StorageListener) => {
    storageListeners.delete(listener);
  });
}

async function waitFor(predicate: () => boolean, { timeoutMs = 1000 } = {}): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor: condition not met within timeout");
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

async function loadShell() {
  setLocationUrl(READER_MODE_URL);
  state = (await import("@biliscript/reader/state/page-state")).state as TestState;
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
  lazyChat = await import("../../apps/extension/src/reader/chat/lazy-tab.js");
  explainIntent = await import("../../apps/extension/src/reader/explain-intent.js");
  chatState = await import("@biliscript/reader/chat/chat-state");
  chatSessionState = chatState.chatSessionState;
  applyConversationIdentity = chatState.applyConversationIdentity;
  setSavedConversations = chatState.setSavedConversations;
  statusBus = await import("@biliscript/core/shared/subtitle-status-bus");
  uiRenderer.ensureUiReady({ forceRecreate: true });
  showReaderTab(ids, "chat");
  mountPlayerChain();
}

function seedReadyContext(): void {
  state.clip.title = "测试视频";
  state.clip.bvid = "BV1test000000";
  state.clip.cid = "101";
  state.clip.aid = "7100";
  state.clip.subtitleFetchState = "ready";
  state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  document.documentElement.removeAttribute("data-biliscript-reader-mode");
  document.body.removeAttribute("data-biliscript-reader-mode");
  ports.length = 0;
  storageListeners.clear();
  providerList = [{ id: "p1", name: "平台一", model: "模型一", enabled: true }];
  await loadShell();
  stubChromeByType();
  statusBus.publishSubtitleStatusPhase("idle");
});

describe("组合根装配与懒加载边界", () => {
  it("番剧页隐藏批量总结入口", async () => {
    seedReadyContext();
    setLocationUrl("https://www.bilibili.com/bangumi/play/ep123");
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    expect(document.getElementById(ids.readingChatBatchBtn)?.hidden).toBe(true);
  });

  it("开壳不装载对话组合根；首切对话 tab 才装载并完成 init", async () => {
    expect(lazyChat.isReaderChatTabLoaded()).toBe(false);
    seedReadyContext();

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    expect(lazyChat.isReaderChatTabLoaded()).toBe(true);
    expect(document.getElementById("biliscript-reading-chat-model-select")).toBe(null);
    expect(chatSessionState.selectedModelValue).toBe("p1\u0001模型一");
    expect(
      document.querySelector(`#${ids.readingChatModelChip} .chat-model-chip-model`)?.textContent
    ).toBe("模型一");
    expect(chatSessionState.contextData?.title).toContain("测试视频");
    const tools = document.querySelector(".biliscript-reading-tabs-tools")!;
    expect(Array.from(tools.children).map((node) => (node as HTMLElement).id)).toEqual([
      ids.readingChatMoreMenu,
      ids.readingChatBatchPopover
    ]);
    expect(document.querySelectorAll(".biliscript-reading-tab")).toHaveLength(2);
    expect(document.getElementById(ids.readingChatNoteDraftBtn)?.hidden).toBe(false);
    expect(document.getElementById(ids.readingChatMoreBtn)?.getAttribute("aria-label")).toBe("更多");
    expect(document.getElementById(ids.readingChatMoreBtn)?.getAttribute("title")).toBe("更多");
    const moreMenu = document.getElementById(ids.readingChatMoreMenu)!;
    const moreActionBtns = Array.from(moreMenu.querySelectorAll<HTMLButtonElement>(".biliscript-reading-chat-more-actions > button"));
    expect(moreActionBtns.map((btn) => btn.id)).toEqual([
      ids.readingChatNewBtn,
      ids.chatWorkbenchBtn,
      ids.readingThemeSelect,
      ids.readingDetachBtn,
      ids.readingChatNoteDraftBtn,
      ids.readingOverviewExportBtn,
      ids.readingChatBatchBtn
    ]);
    expect(document.querySelectorAll(`#${ids.readingChatCompactBtn}`)).toHaveLength(1);
    expect(document.querySelector(`#${ids.readingChatToolsMenu} #${ids.readingChatCompactBtn}`)).toBeTruthy();
    expect(moreMenu.querySelector(`#${ids.chatWorkbenchBtn}`)?.textContent).toContain("在标签页打开");
    expect(moreMenu.textContent).not.toContain("打开通用对话");
    expect(moreMenu.querySelector(`#${ids.readingChatNewBtn}`)?.textContent).toContain("新建对话");
    expect(document.querySelector(`header #${ids.readingChatHistoryBtn}`)?.getAttribute("aria-label")).toBe("全部对话");
    expect(moreMenu.querySelector(`#${ids.readingChatNoteDraftBtn}`)?.textContent).toContain("笔记草稿");
    expect(moreMenu.querySelector(`#${ids.readingChatBatchBtn}`)?.textContent).toContain("批量总结");
    const moreBtn = document.getElementById(ids.readingChatMoreBtn) as HTMLButtonElement;
    const batchBtn = document.getElementById(ids.readingChatBatchBtn) as HTMLButtonElement;
    const batchPopover = document.getElementById(ids.readingChatBatchPopover) as HTMLElement;
    moreBtn.click();
    expect(moreMenu.hidden).toBe(false);
    batchBtn.click();
    expect(moreMenu.hidden).toBe(true);
    expect(batchPopover.hidden).toBe(false);
    batchPopover.querySelector<HTMLButtonElement>('[data-batch-form-action="close"]')?.click();
    expect(batchPopover.hidden).toBe(true);
    expect(document.activeElement).toBe(moreBtn);
    expect(document.getElementById(ids.readingChatNoteDraftBtn)?.hidden).toBe(false);
    expect(moreMenu.querySelector(".biliscript-reading-chat-more-actions")).not.toBeNull();
    expect(document.getElementById(ids.readingChatDisplaySettingsBtn)?.textContent).toBe("更多显示设置");
    expect(document.getElementById(ids.readingChatLineHeight)).not.toBe(null);
    expect(document.getElementById(ids.readingChatParagraphSpacing)).not.toBe(null);
    expect(document.getElementById(ids.readingChatSpeechVolumeInput)).not.toBe(null);
    expect(document.getElementById(ids.readingChatSpeechVolumeResetBtn)).not.toBe(null);
    const volumeLabel = document.querySelector(`label[for="${ids.readingChatSpeechVolumeInput}"]`);
    expect(volumeLabel?.textContent).toBe("朗读音量");
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    expect(messages.querySelectorAll(".chat-center-error")).toHaveLength(0);
    expect(messages.querySelector(".chat-suggestions")).not.toBe(null);
  });

  it("首开初始化四路并行：平台列表被卡住时会话存档与 offscreen 确保已发起（opt-backlog-2026-09/05）", async () => {
    seedReadyContext();
    const chromeStub = window.chrome as unknown as { runtime: { sendMessage: Sendstub } };
    let releaseProviders: (value: unknown) => void = () => {};
    const providersGate = new Promise((resolve) => {
      releaseProviders = resolve;
    });
    chromeStub.runtime.sendMessage.mockImplementation((message: { type?: string }, callback?: (resp: unknown) => void) => {
      const type = String(message?.type || "");
      if (type === "ai-providers-list") {
        void providersGate.then(() =>
          callback?.({ ok: true, providers: [{ id: "p1", name: "平台一", model: "模型一", enabled: true }] })
        );
      } else if (type === "get-settings") {
        callback?.({ ok: true, settings: {} });
      } else {
        callback?.({ ok: true });
      }
      return undefined;
    });

    const chat = await lazyChat.ensureReaderChatTab();
    const activation = chat.ensureChatTabActivated();

    await waitFor(() =>
      chromeStub.runtime.sendMessage.mock.calls.some((call) => (call[0] as { type?: string })?.type === "ensure-offscreen")
    );
    const storageGet = (window.chrome as unknown as { storage: { local: { get: Sendstub } } }).storage.local.get;
    await waitFor(() => storageGet.mock.calls.length > 0);

    releaseProviders(null);
    await activation;
    expect(lazyChat.isReaderChatTabLoaded()).toBe(true);
  });

  it("首开异步等待平台列表途中关闭会话：迟到响应不污染已关闭面板，重开仍可干净初始化", async () => {
    seedReadyContext();
    const chromeStub = window.chrome as unknown as { runtime: { sendMessage: Sendstub } };
    let releaseProviders: (value: unknown) => void = () => {};
    const providersGate = new Promise((resolve) => {
      releaseProviders = resolve;
    });
    chromeStub.runtime.sendMessage.mockImplementation((message: { type?: string }, callback?: (resp: unknown) => void) => {
      const type = String(message?.type || "");
      if (type === "ai-providers-list") {
        void providersGate.then(() =>
          callback?.({ ok: true, providers: [{ id: "p1", name: "平台一", model: "模型一", enabled: true }] })
        );
      } else if (type === "get-settings") {
        callback?.({ ok: true, settings: {} });
      } else {
        callback?.({ ok: true });
      }
      return undefined;
    });

    const chat = await lazyChat.ensureReaderChatTab();
    const activation = chat.ensureChatTabActivated();
    await waitFor(() =>
      chromeStub.runtime.sendMessage.mock.calls.some((call) => (call[0] as { type?: string })?.type === "ai-providers-list")
    );

    const outside = document.createElement("button");
    document.body.appendChild(outside);
    outside.focus();

    chat.closeChatSession();
    releaseProviders(null);
    await activation;

    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    expect(messages.querySelector(".chat-hero")).toBeNull();
    expect(messages.querySelectorAll(".chat-chip")).toHaveLength(0);
    expect(document.activeElement).not.toBe(input);
    expect(document.activeElement).toBe(outside);

    await chat.ensureChatTabActivated();
    expect(messages.querySelector(".chat-hero")).not.toBeNull();
  });

  it("重复激活幂等：不重跑 init（storage 读取次数不变）", async () => {
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const chromeStub = window.chrome as unknown as { storage: { local: { get: Sendstub } } };
    const getCalls = chromeStub.storage.local.get.mock.calls.length;

    await chat.ensureChatTabActivated();

    expect(chromeStub.storage.local.get.mock.calls.length).toBe(getCalls);
  });

  it("closeReadingView 在对话 tab 未装载时不触发懒加载（清理 no-op）", async () => {
    document.documentElement.setAttribute("data-biliscript-reader-mode", "1");
    document.body.setAttribute("data-biliscript-reader-mode", "1");
    const reader = await import("../../apps/extension/src/reader/index.js");
    reader.closeReadingView();
    expect(lazyChat.isReaderChatTabLoaded()).toBe(false);
  });
});

describe("模型选择变化只落本地对话键，不覆写 defaultModel", () => {
  async function activateWithModelPanel() {
    providerList = [{ id: "p1", name: "平台一", models: ["模型一", "模型二"], enabled: true }];
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const chromeStub = window.chrome as unknown as {
      runtime: { sendMessage: Sendstub };
      storage: {
        sync: { set: Sendstub };
        local: { set: Sendstub };
      };
    };
    chromeStub.runtime.sendMessage.mockClear();
    chromeStub.storage.sync.set.mockClear();
    chromeStub.storage.local.set.mockClear();
    return { chromeStub };
  }

  function directDefaultModelWrites(syncSet: Sendstub): unknown[][] {
    return syncSet.mock.calls.filter(([payload]) =>
      Object.prototype.hasOwnProperty.call((payload as Record<string, unknown>) ?? {}, "defaultModel")
    );
  }

  it("选中平台模型：仅写 local[SELECTED_PROVIDER_KEY]，不发 save-settings{defaultModel} 也不写 sync", async () => {
    const { chromeStub } = await activateWithModelPanel();

    const chip = document.getElementById(ids.readingChatModelChip) as HTMLButtonElement;
    chip.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const option = document.querySelector<HTMLButtonElement>(
      `#${ids.readingChatModelList} .chat-model-option[data-value="p1\u0001模型二"]`
    )!;
    expect(option).not.toBe(null);
    option.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(chromeStub.storage.local.set).toHaveBeenCalledWith({ [SELECTED_PROVIDER_KEY]: "p1\u0001模型二" });
    expect(directDefaultModelWrites(chromeStub.storage.sync.set)).toEqual([]);
    expect(
      chromeStub.runtime.sendMessage.mock.calls.some(
        ([message]) => (message as { type?: string })?.type === "save-settings"
      )
    ).toBe(false);
  });

  it("跟随默认模型时，外部 chrome.storage.sync 变更 defaultModel 后自动切换生效模型", async () => {
    let defaultModel = "p1";
    let defaultAiModel = "m1";
    providerList = [
      { id: "p1", name: "平台一", models: ["m1", "m1b"], enabled: true },
      { id: "p2", name: "平台二", models: ["m2"], enabled: true }
    ];
    const chromeStub = window.chrome as unknown as { runtime: { sendMessage: Sendstub } };
    chromeStub.runtime.sendMessage = callbackStyleSendMessage({
      "ai-providers-list": () => ({ ok: true, providers: providerList }),
      "get-settings": () => ({ ok: true, settings: { defaultModel, defaultAiModel } }),
      "subtitle-cache": () => ({ handled: false })
    });

    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    expect(chatSessionState.selectedModelValue).toBe("p1\u0001m1");
    expect(
      document.querySelector(`#${ids.readingChatModelChip} .chat-model-chip-model`)?.textContent
    ).toBe("m1");

    defaultModel = "p2";
    defaultAiModel = "m2";
    fireStorageChange(
      {
        defaultModel: { oldValue: "p1", newValue: "p2" },
        defaultAiModel: { oldValue: "m1", newValue: "m2" }
      },
      "sync"
    );

    await vi.waitFor(() => {
      expect(chatSessionState.selectedModelValue).toBe("p2\u0001m2");
      expect(
        document.querySelector(`#${ids.readingChatModelChip} .chat-model-chip-model`)?.textContent
      ).toBe("m2");
    });
  });
});

it.each([{ ctrlKey: true }, { metaKey: true }])("生成中反向发送 %o，删除补充消息后保留排队项和草稿", async (modifier) => {
  seedReadyContext();
  const chat = await lazyChat.ensureReaderChatTab();
  await chat.ensureChatTabActivated();
  const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
  const type = (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const enter = (options: KeyboardEventInit = {}) =>
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options }));
  type("第一问");
  enter();
  await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
  const actions = document.querySelector<HTMLElement>(".chat-follow-up-actions")!;
  const panel = document.querySelector<HTMLElement>(".chat-follow-ups")!;
  expect(actions.hidden).toBe(true);
  type("等回答结束后再问");
  expect(actions.hidden).toBe(false);
  expect(document.getElementById(ids.readingChatSendBtn)?.getAttribute("aria-label")).toBe("停止");
  const primary = actions.querySelector<HTMLButtonElement>("button:last-child")!;
  expect(primary.textContent).toBe("排队");
  primary.click();
  await waitFor(() => panel.querySelectorAll("li").length === 1);
  type("补充要求");
  expect(enter({ ...modifier, shiftKey: true, isComposing: true })).toBe(true);
  expect(enter({ ...modifier, shiftKey: true })).toBe(false);
  await waitFor(() => panel.querySelectorAll("li").length === 2);
  expect(ports).toHaveLength(1);
  expect(input.value).toBe("");
  type("稍后再发");
  const priority = Array.from(panel.querySelectorAll("li")).find(row => row.textContent?.includes("补充要求"))!;
  expect(priority.textContent).toContain("优先发送");
  priority.querySelector<HTMLButtonElement>('button[aria-label="删除待发消息"]')!.click();
  expect(panel.querySelectorAll("li")).toHaveLength(1);
  expect(panel.textContent).toContain("等回答结束后再问");
  expect(input.value).toBe("稍后再发");
  fireStorageChange({ chatFollowUpMode: { oldValue: "queue", newValue: "steer" } }, "sync");
  await waitFor(() => primary.textContent === "立即发送");
  enter({ ...modifier, shiftKey: true });
  await waitFor(() => panel.querySelectorAll("li").length === 2);
  expect(panel.textContent).not.toContain("优先发送");
  expect(panel.textContent).toContain("稍后再发");
  chat.closeChatSession();
});

it("切换发送键即时作用于对话和编辑重发，保留换行和输入法选词", async () => {
  seedReadyContext();
  const chat = await lazyChat.ensureReaderChatTab();
  await chat.ensureChatTabActivated();
  const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
  const enter = (target: HTMLTextAreaElement, options: KeyboardEventInit = {}) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...options }));

  input.value = "第一行\n第二行";
  expect(enter(input, { shiftKey: true })).toBe(true);
  expect(enter(input, { isComposing: true })).toBe(true);
  state.settings.chatSendOnEnter = false;
  expect(enter(input)).toBe(true);
  expect(enter(input, { ctrlKey: true, shiftKey: true })).toBe(true);
  expect(enter(input, { ctrlKey: true, isComposing: true })).toBe(true);
  expect(enter(input, { ctrlKey: true })).toBe(false);
  await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
  expect(ports[0].postMessage).toHaveBeenCalledWith(expect.objectContaining({ prompt: "第一行\n第二行" }));
  const port = ports[0] as FakePort & { __fire: (msg: unknown) => void };
  port.__fire({ type: "token", data: "回答" });
  port.__fire({ type: "done" });
  await waitFor(() => document.querySelector(".chat-msg-edit-btn") !== null);
  document.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!.click();
  const edit = document.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
  edit.value = "修改后的消息";
  edit.dispatchEvent(new Event("input", { bubbles: true }));
  expect(enter(edit)).toBe(true);
  expect(enter(edit, { ctrlKey: true })).toBe(false);
  await waitFor(() => ports.length === 2 && ports[1].postMessage.mock.calls.length === 1);
  expect(ports[1].postMessage).toHaveBeenCalledWith(expect.objectContaining({ prompt: "修改后的消息" }));
  chat.closeChatSession();
});

describe("explain 意图消费（自动发送 + consume 一次）", () => {
  it("激活时渲染引用卡并自动发送解释提示词，发送成功即 consume", async () => {
    seedReadyContext();
    explainIntent.setPendingExplainIntent({ from: 10, content: "第二句话待解释", createdAt: Date.now() });

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
    const posted = ports[0].postMessage.mock.calls[0][0] as { action?: string; prompt?: string };
    expect(posted.action).toBe("chat");
    expect(posted.prompt).toContain("第二句话待解释");
    expect(posted.prompt).toContain("0:10");
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    expect(input.value).toBe("");

    expect((document.getElementById(ids.readingChatIntent) as HTMLElement).hidden).toBe(true);

    await chat.ensureChatTabActivated();
    expect(ports).toHaveLength(1);
  });

  it("引用卡取消按钮：清意图 + 隐卡（不自动发送）", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "empty";
    state.clip.subtitleBody = [];
    explainIntent.setPendingExplainIntent({ from: 5, content: "待取消句", createdAt: Date.now() });

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    await waitFor(() => Boolean(document.querySelector(".chat-input-card .chat-context-notice")));
    expect(ports).toHaveLength(0);
    const intentCard = document.getElementById(ids.readingChatIntent) as HTMLElement;
    expect(intentCard.hidden).toBe(false);

    const cancelBtn = intentCard.querySelector("[data-chat-intent-action='cancel']") as HTMLButtonElement;
    cancelBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(intentCard.hidden).toBe(true);
    await chat.ensureChatTabActivated();
    expect(ports).toHaveLength(0);
  });

  it("受理窗口内激活：意图不被消费，回合落定后激活才真正发出", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;

    input.value = "闸中问题";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => document.querySelector<HTMLElement>(".chat-subtitle-wait")?.hidden === false);
    expect(ports).toHaveLength(0);

    explainIntent.setPendingExplainIntent({ from: 10, content: "待解释句", createdAt: Date.now() });
    await chat.ensureChatTabActivated();
    expect(ports).toHaveLength(0);
    expect((document.getElementById(ids.readingChatIntent) as HTMLElement).hidden).toBe(false);

    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
    statusBus.publishSubtitleStatusPhase("asr-done");
    await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("闸中问题");

    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });
    await chat.ensureChatTabActivated();
    await waitFor(() => ports.length === 2 && ports[1].postMessage.mock.calls.length === 1);
    expect((ports[1].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toContain("待解释句");
    expect((document.getElementById(ids.readingChatIntent) as HTMLElement).hidden).toBe(true);
    await chat.ensureChatTabActivated();
    expect(ports).toHaveLength(2);
  });
});

describe("subtitle-wait kick 总线接线", () => {
  it("转写中发送被挂起；asr-done 相位驱动 kick 放行并发完整字幕", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];
    explainIntent.setPendingExplainIntent({ from: 30, content: "转写中句", createdAt: Date.now() });

    const chat = await lazyChat.ensureReaderChatTab();
    const activation = chat.ensureChatTabActivated();

    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    const asrNotice = document.getElementById(ids.readingChatAsrNotice) as HTMLElement;
    expect(asrNotice.hidden).toBe(false);
    expect(chatSessionState.asrTranscribingActive).toBe(true);

    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    await waitFor(() => Boolean(asrNotice.textContent?.includes("完成后自动开始总结")));
    expect(ports).toHaveLength(0);
    expect((document.getElementById(ids.readingChatIntent) as HTMLElement).hidden).toBe(false);
    expect(messages.querySelector(".chat-context-notice")).toBeNull();

    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
    statusBus.publishSubtitleStatusPhase("asr-done");

    await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
    const posted = ports[0].postMessage.mock.calls[0][0] as { prompt?: string; context?: { subtitleBody?: unknown[] } };
    expect(posted.prompt).toContain("转写中句");
    expect(posted.context?.subtitleBody).toHaveLength(1);
    expect((document.getElementById(ids.readingChatIntent) as HTMLElement).hidden).toBe(true);
    expect(messages.querySelector(".chat-context-notice")).toBeNull();
    expect(asrNotice.hidden).toBe(true);
    await activation;
    await chat.ensureChatTabActivated();
    expect(ports).toHaveLength(1);
  });

  it("抓取等待中转入转写相位：等待卡保留并显示转写状态行", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];
    explainIntent.setPendingExplainIntent({ from: 10, content: "抓取中转写句", createdAt: Date.now() });

    const chat = await lazyChat.ensureReaderChatTab();
    const activation = chat.ensureChatTabActivated();

    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    const asrNotice = document.getElementById(ids.readingChatAsrNotice) as HTMLElement;
    await waitFor(() => document.querySelector<HTMLElement>(".chat-subtitle-wait")?.hidden === false);
    expect(document.querySelector(".chat-subtitle-wait")?.textContent).toContain("正在等待字幕");
    expect(asrNotice.hidden).toBe(true);

    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    expect(messages.querySelector(".chat-context-notice")).toBeNull();
    expect(asrNotice.hidden).toBe(false);

    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
    statusBus.publishSubtitleStatusPhase("asr-done");
    await waitFor(() => ports.length === 1);
    await activation;
  });

  it("抓取等待期间：等待卡、重复发送反馈与新草稿保留；放行后发送状态成对复位", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const sendBtn = document.getElementById(ids.readingChatSendBtn) as HTMLButtonElement;
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    const waitCard = document.querySelector<HTMLElement>(".chat-subtitle-wait")!;
    const defaultPlaceholder = input.placeholder;

    input.value = "闸中问题";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await waitFor(() => waitCard.hidden === false);
    expect(sendBtn.disabled).toBe(true);
    expect(sendBtn.classList.contains("is-stop")).toBe(false);
    expect(input.disabled).toBe(false);
    expect(input.placeholder).toBe(defaultPlaceholder);

    input.value = "等待中补的内容";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(sendBtn.disabled).toBe(true);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => Boolean(messages.textContent?.includes("正在等待字幕，完成后自动发送")));
    expect(ports).toHaveLength(0);
    expect(waitCard.hidden).toBe(false);

    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
    statusBus.publishSubtitleStatusPhase("asr-done");
    await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("闸中问题");
    await waitFor(() => waitCard.hidden === true);
    expect(input.value).toBe("等待中补的内容");
    expect(messages.textContent).toContain("已发送原文，保留了后来修改的草稿与图片");

    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });
    await waitFor(() => !sendBtn.classList.contains("is-stop"));
    input.value = "下一问";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(sendBtn.disabled).toBe(false);
    expect(input.placeholder).toBe(defaultPlaceholder);
  });

  it("等待卡可取消：原回合不发送且保留草稿，字幕就绪后可重新发送", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    const waitCard = document.querySelector<HTMLElement>(".chat-subtitle-wait")!;
    const cancel = waitCard.querySelector<HTMLButtonElement>(".chat-subtitle-wait-cancel")!;

    input.value = "取消前的问题";
    input.setSelectionRange(2, 2);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => waitCard.hidden === false);

    cancel.click();
    await waitFor(() => waitCard.hidden === true);
    expect(ports).toHaveLength(0);
    expect(input.value).toBe("取消前的问题");
    expect(messages.textContent).toContain("已取消等待，草稿与图片已保留");
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(input.value.length);
    expect(input.selectionEnd).toBe(input.value.length);
    await new Promise((resolve) => setTimeout(resolve, 0));

    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
    statusBus.publishSubtitleStatusPhase("asr-done");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("取消前的问题");
    expect(input.value).toBe("");
  });

  it("有字幕视频抓取中等待：输入区显示等待卡，不误报音频转写", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];
    explainIntent.setPendingExplainIntent({ from: 20, content: "抓取中句", createdAt: Date.now() });

    const chat = await lazyChat.ensureReaderChatTab();
    vi.useFakeTimers();
    try {
      const activation = chat.ensureChatTabActivated();

      const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
      await vi.advanceTimersByTimeAsync(50);
      expect(document.querySelector<HTMLElement>(".chat-subtitle-wait")?.hidden).toBe(false);
      expect(document.querySelector(".chat-subtitle-wait")?.textContent).toContain("正在等待字幕");
      expect((document.getElementById(ids.readingChatAsrNotice) as HTMLElement).hidden).toBe(true);

      state.clip.subtitleFetchState = "ready";
      state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
      await vi.advanceTimersByTimeAsync(4000);
      expect(ports).toHaveLength(1);
      expect(messages.querySelector(".chat-context-notice")).toBeNull();
      await activation;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("发送前主动起跑字幕抓取（抓取未起跑的 idle 窗口不再发空上下文）", () => {
  it("字幕体为空且抓取尚未起跑：主动触发一轮抓取，抓取落定前不发提示词", async () => {
    const readerBus = await import("../../apps/extension/src/reader/event-bus.js");
    let resolveFetch: () => void = () => {};
    const refreshSpy = vi.fn(() => {
      state.clip.subtitleFetchState = "loading";
      return new Promise<void>((resolve) => {
        resolveFetch = resolve;
      });
    });
    readerBus.subscribeSubtitleRefresh(refreshSpy);

    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "idle";
    state.clip.subtitleBody = [];

    const chat = await lazyChat.ensureReaderChatTab();
    const sent = chat.runQuickActionPrompt("整理这期视频的内容，输出结构化总结。");

    await waitFor(() => refreshSpy.mock.calls.length === 1);
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    await waitFor(() => document.querySelector<HTMLElement>(".chat-subtitle-wait")?.hidden === false);
    expect(document.querySelector(".chat-subtitle-wait")?.textContent).toContain("正在等待字幕");
    expect(ports).toHaveLength(0);

    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
    resolveFetch();
    statusBus.publishSubtitleStatusPhase("asr-done");

    await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
    const posted = ports[0].postMessage.mock.calls[0][0] as {
      prompt?: string;
      context?: { subtitleBody?: unknown[] };
    };
    expect(posted.prompt).toContain("整理这期视频");
    expect(posted.context?.subtitleBody).toHaveLength(1);
    expect(await sent).toBe(true);
  });

  it("非视频页：不起跑抓取（对话仍可用，不落一条抓取失败状态行）", async () => {
    const readerBus = await import("../../apps/extension/src/reader/event-bus.js");
    const refreshSpy = vi.fn(() => Promise.resolve());
    readerBus.subscribeSubtitleRefresh(refreshSpy);

    setLocationUrl("https://www.bilibili.com/");
    state.clip.title = "";
    state.clip.bvid = "";
    state.clip.cid = "";
    state.clip.subtitleFetchState = "idle";
    state.clip.subtitleBody = [];

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.runQuickActionPrompt("整理这期视频的内容，输出结构化总结。");

    expect(refreshSpy).not.toHaveBeenCalled();
    expect(ports).toHaveLength(1);
  });

  it("快照落后于 state（另一轮抓取刚落账）：不重复起跑抓取，按最新 state 发送", async () => {
    const readerBus = await import("../../apps/extension/src/reader/event-bus.js");
    const refreshSpy = vi.fn(() => Promise.resolve());
    readerBus.subscribeSubtitleRefresh(refreshSpy);

    state.settings.summaryIncludeComments = true;
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "idle";
    state.clip.subtitleBody = [];

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    if (chatSessionState.liveContextData) {
      chatState.chatSessionStateForTests.liveContextData!.signature = "stale-signature";
    }
    gatewayMock.getCurrentAid.mockReturnValueOnce(7100);
    gatewayMock.fetchHotComments.mockImplementationOnce(async () => {
      state.clip.subtitleFetchState = "ready";
      state.clip.subtitleBody = [{ from: 0, to: 10, content: "大家好" }];
      return [];
    });

    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    input.value = "总结一下";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
    const posted = ports[0].postMessage.mock.calls[0][0] as { context?: { subtitleBody?: unknown[] } };
    expect(refreshSpy).not.toHaveBeenCalled();
    expect(posted.context?.subtitleBody).toHaveLength(1);
  });

  it("字幕刷新异步失败时保持 awaitRefresh: false 非阻塞语义，并通过 logWarn 输出失败详情", async () => {
    const { registerDebugGate } = await import("@biliscript/core/shared/logging");
    registerDebugGate(() => true);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const readerBus = await import("../../apps/extension/src/reader/event-bus.js");
    const refreshError = new Error("subtitle refresh failed boom");
    const refreshSpy = vi.fn(async () => {
      throw refreshError;
    });
    readerBus.subscribeSubtitleRefresh(refreshSpy);

    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "idle";
    state.clip.subtitleBody = [];

    const chat = await lazyChat.ensureReaderChatTab();
    const sent = chat.runQuickActionPrompt("整理这期视频的内容，输出结构化总结。");

    await waitFor(() => warnSpy.mock.calls.some((call) => call[0] === "[BILISCRIPT] subtitle refresh failed"));
    expect(warnSpy).toHaveBeenCalledWith("[BILISCRIPT] subtitle refresh failed", { error: refreshError });

    statusBus.publishSubtitleStatusPhase("error");
    await expect(sent).resolves.toBe(true);
  });
});

describe("断流收口（工单 08：关闭即断流，重开从会话历史恢复）", () => {
  it("流式中关闭：断 port + 退出流式 UI 态；关闭后发送不再放行", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    input.value = "总结一下";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports.length === 1);

    const sendBtn = document.getElementById(ids.readingChatSendBtn) as HTMLButtonElement;
    expect(sendBtn.classList.contains("is-stop")).toBe(true);
    expect(input.disabled).toBe(false);

    chat.closeChatSession();

    expect(ports[0].disconnect).toHaveBeenCalledTimes(1);
    expect(sendBtn.classList.contains("is-stop")).toBe(false);

    input.value = "关闭后再发";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(ports).toHaveLength(1);
  });

  it("发送闸等待时关闭并重开：迟到就绪不得复活旧快捷意图", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.aid = "7100";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const sending = chat.runQuickActionPrompt("等待字幕时发送");
    await waitFor(() => document.querySelector<HTMLElement>(".chat-subtitle-wait")?.hidden === false);

    chat.closeChatSession();
    await chat.ensureChatTabActivated();
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "迟到的字幕" }];
    statusBus.publishSubtitleStatusPhase("asr-done");

    await expect(sending).resolves.toBe(false);
    expect(ports).toHaveLength(0);
  });

  it.each([
    {
      label: "换视频",
      url: "https://www.bilibili.com/video/BV1next000000/",
      bvid: "BV1next000000",
      cid: "201"
    },
    {
      label: "换分P",
      url: "https://www.bilibili.com/video/BV1test000000/?p=2",
      bvid: "BV1test000000",
      cid: "102"
    }
  ])("$label 使在飞等待的旧快捷意图失效", async ({ url, bvid, cid }) => {
    state.clip.title = "旧视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.aid = "7100";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const sending = chat.runQuickActionPrompt("只在旧视频等待时发送");
    await waitFor(() => document.querySelector<HTMLElement>(".chat-subtitle-wait")?.hidden === false);

    state.clip.bvid = bvid;
    state.clip.cid = cid;
    state.clip.title = "新内容";
    const { contentEventBus } = await import("../../apps/extension/src/shared/content-event-bus.js");
    setLocationUrl(url);
    contentEventBus.emit("host:url-change", { url });
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "新内容字幕" }];
    statusBus.publishSubtitleStatusPhase("asr-done");

    await expect(sending).resolves.toBe(false);
    expect(ports).toHaveLength(0);
    chat.closeChatSession();
  });

  it("重开（重新激活）：从会话历史恢复视图并重挂触发源", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    chat.closeChatSession();

    await chat.ensureChatTabActivated();

    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    expect(messages.querySelector(".chat-center-error")).toBeNull();
    expect(messages.querySelector(".chat-suggestions")).not.toBe(null);
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    expect((document.getElementById(ids.readingChatAsrNotice) as HTMLElement).hidden).toBe(false);
    statusBus.publishSubtitleStatusPhase("idle");
  });

  it("关闭期间新增平台：重开激活刷新平台列表（模型选择器纳入新平台）", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    expect(chatSessionState.selectedModelValue).toBe("p1\u0001模型一");

    chat.closeChatSession();

    const next = [
      { id: "p1", name: "平台一", model: "模型一", enabled: true },
      { id: "p2", name: "平台二", models: ["模型二"], enabled: true }
    ];
    providerList = next;
    fireStorageChange({ aiProviders: { newValue: next, oldValue: [next[0]] } }, "sync");

    await chat.ensureChatTabActivated();

    const chip = document.getElementById(ids.readingChatModelChip) as HTMLButtonElement;
    chip.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const optionValues = Array.from(
      document.querySelectorAll<HTMLButtonElement>(`#${ids.readingChatModelList} .chat-model-option`)
    ).map((option) => option.getAttribute("data-value"));
    expect(optionValues).toContain("p2\u0001模型二");
  });

  it("关闭前有置顶会话、关闭后切换视频再重开：未命中历史会话时同步新视频字幕", async () => {
    state.clip.title = "视频A";
    state.clip.bvid = "BV1videoA0001";
    state.clip.cid = "101";
    state.clip.aid = "7100";
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "视频A字幕" }];
    setLocationUrl("https://www.bilibili.com/video/BV1videoA0001/?biliscript_reader=1");

    const chat = await lazyChat.ensureReaderChatTab();
    await expect(chat.runQuickActionPrompt("总结视频A")).resolves.toBe(true);
    await waitFor(() => ports.length === 1);
    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "token", data: "视频A回复" });
    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });
    await waitFor(() => chatSessionState.currentConversationMeta?.pinnedContext === true);

    chat.closeChatSession();

    state.clip.title = "视频B";
    state.clip.bvid = "BV1videoB0002";
    state.clip.cid = "202";
    state.clip.aid = "7200";
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "视频B新字幕" }];
    setLocationUrl("https://www.bilibili.com/list/watchlater?oid=222&bvid=BV1videoB0002");

    await expect(chat.runQuickActionPrompt("总结视频B")).resolves.toBe(true);
    await waitFor(() => ports.length === 2 && ports[1].postMessage.mock.calls.length === 1);
    const posted = ports[1].postMessage.mock.calls[0][0] as {
      context?: { bvid?: string; title?: string; subtitleBody?: Array<{ content?: string }> };
    };
    expect(posted.context?.bvid).toBe("BV1videoB0002");
    expect(posted.context?.title).toBe("视频B");
    expect(posted.context?.subtitleBody?.map((item) => item.content)).toEqual(["视频B新字幕"]);
  });

  it("联网偏好外部变更（拒绝授权后关闭）→ 对话开关与内存态同步", async () => {
    seedReadyContext();
    const chromeStub = window.chrome as unknown as { runtime: { sendMessage: Sendstub } };
    let webSearchEnabled = true;
    chromeStub.runtime.sendMessage.mockImplementation(
      (message: { type?: string }, callback?: (resp: unknown) => void) => {
        const type = String(message?.type || "");
        if (type === "ai-providers-list") {
          callback?.({ ok: true, providers: providerList });
        } else if (type === "get-settings") {
          callback?.({ ok: true, settings: { webSearchEnabled } });
        } else {
          callback?.({ ok: true });
        }
        return undefined;
      }
    );

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const pill = document.getElementById(ids.readingChatWebSearchPill) as HTMLElement;
    expect(pill.getAttribute("aria-pressed")).toBe("true");
    expect(chatSessionState.webSearchEnabled).toBe(true);

    webSearchEnabled = false;
    fireStorageChange({ webSearchEnabled: { newValue: false, oldValue: true } }, "sync");

    await waitFor(() => pill.getAttribute("aria-pressed") === "false");
    expect(chatSessionState.webSearchEnabled).toBe(false);
  });
});

describe("联网搜索回放重建（spec §4：tool 消息 → 时间线卡 + 内联引用）", () => {
  it("tool 轮消息渲染成时间线卡与 [n] 引用，JSON 不落正文", async () => {
    seedReadyContext();
    const chromeStub = window.chrome as unknown as {
      storage: { local: ChromeHostStorageArea };
    };
    await chromeStub.storage.local.set({
      biliscript_ai_conversations_v1: [
        {
          id: "conv-web-search-replay",
          title: "测试视频",
          contextKey: "video:BV1test000000|101",
          contextTitle: "测试视频",
          contextUrl: "https://www.bilibili.com/video/BV1test000000/",
          isVideoContext: true,
          createdAt: 1000,
          updatedAt: 2000,
          contextRef: {
            bvid: "BV1test000000",
            cid: "101",
            url: "https://www.bilibili.com/video/BV1test000000/"
          },
          messages: [
            { role: "user", content: "视频里提到的 MoE 后来有什么进展？" },
            {
              role: "assistant",
              content: "",
              tool_calls: [{ id: "c1", function: { name: "web_search", arguments: '{"query":"MoE 新进展"}' } }]
            },
            {
              role: "tool",
              tool_call_id: "c1",
              content: JSON.stringify([{ title: "来源A", url: "https://a.example.com/x", snippet: "摘录A" }])
            },
            { role: "assistant", content: "回答见 [1]。" }
          ]
        }
      ]
    });
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    await waitFor(() => Boolean(messages.querySelector(".chat-thought-chain")));
    const card = messages.querySelector(".chat-thought-chain") as HTMLElement;
    expect((card.querySelector(".chat-thought-step-title") as HTMLElement).textContent).toBe("搜索 1 个网页");
    expect((card.querySelector(".chat-thought-step-detail") as HTMLElement).textContent).toBe("MoE 新进展");
    expect((card.querySelector(".chat-thought-step-meta") as HTMLElement).textContent).toBe("");
    expect(card.querySelector(".chat-search-source-row")).toBeNull();
    expect(card.classList.contains("chat-thought-chain-collapsed")).toBe(true);
    expect(card.querySelector(".chat-thought-chain-head")!.getAttribute("aria-expanded")).toBe("false");
    expect(card.querySelector(".chat-thought-chain-summary")?.textContent).toBe("");
    expect(messages.querySelector(".chat-msg-actions .chat-sources-button")).toBeTruthy();
    (card.querySelector(".chat-thought-chain-head") as HTMLElement).click();
    expect(card.classList.contains("chat-thought-chain-collapsed")).toBe(false);
    expect(card.querySelector(".chat-thought-chain-head")?.getAttribute("aria-label")).toBe("收起过程");
    expect(messages.textContent).not.toContain('{"title"');
    expect(messages.querySelectorAll("sup.chat-cite")).toHaveLength(1);
    const runtime = window.chrome.runtime as unknown as { sendMessage: Sendstub };
    runtime.sendMessage = callbackStyleSendMessage({
      "ai-providers-list": () => ({ ok: true, providers: providerList }),
      "get-settings": () => ({ ok: true, settings: {
        webSearchEnabled: false, aiSystemPrompt: "简洁", chatThinkingLevel: "high"
      } })
    });
    fireStorageChange({
      webSearchEnabled: { newValue: false },
      aiSystemPrompt: { newValue: "简洁" },
      chatThinkingLevel: { newValue: "high" }
    }, "sync");
    await waitFor(() => !chatSessionState.webSearchEnabled);
    expect(chatSessionState.chatThinkingLevel).toBe("high");
    expect(chatSessionState.aiPrefs.aiSystemPrompt).toBe("简洁");
    expect(card.isConnected).toBe(true);
    expect(card.classList.contains("chat-thought-chain-collapsed")).toBe(false);
  });
});

describe("外点关闭单委托（reader-bus 转发槽并入 ui-renderer 文档级委托）", () => {
  it("历史抽屉点外不误关（Esc 关闭并聚焦全部对话），浮层菜单点外关闭、点内不关且重复激活不双挂监听", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    await chat.ensureChatTabActivated();

    const historyBtn = document.getElementById(ids.readingChatHistoryBtn) as HTMLButtonElement;
    const historyPopover = document.getElementById(ids.readingChatHistoryPopover) as HTMLElement;
    const moreBtn = document.getElementById(ids.readingChatMoreBtn) as HTMLButtonElement;
    const moreMenu = document.getElementById(ids.readingChatMoreMenu) as HTMLElement;
    historyBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(historyPopover.hidden).toBe(false);

    const historyList = document.getElementById(ids.readingChatHistoryList) as HTMLElement;
    historyList.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(historyPopover.hidden).toBe(false);

    const outside = document.createElement("div");
    document.body.appendChild(outside);
    outside.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(historyPopover.hidden).toBe(false);

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(historyPopover.hidden).toBe(true);
    expect(document.activeElement).toBe(historyBtn);

    moreBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(moreMenu.hidden).toBe(false);
    moreMenu.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(moreMenu.hidden).toBe(false);
    outside.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(moreMenu.hidden).toBe(true);
  });
});

describe("历史内容模式", () => {
  it("打开聚焦返回键；返回与 Esc 都恢复 hidden 并聚焦全部对话 触发键", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const historyBtn = document.getElementById(ids.readingChatHistoryBtn) as HTMLButtonElement;
    const historyPage = document.getElementById(ids.readingChatHistoryPopover) as HTMLElement;
    const backBtn = document.getElementById(ids.readingChatHistoryBackBtn) as HTMLButtonElement;

    historyBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(historyPage.hidden).toBe(false);
    expect(historyBtn.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(backBtn);

    backBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(historyPage.hidden).toBe(true);
    expect(document.activeElement).toBe(historyBtn);

    historyBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(historyPage.hidden).toBe(true);
    expect(historyBtn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(historyBtn);
  });

  it("历史抽屉复用工作台侧栏模板：普通态为收起侧栏，伴看详情切换为 arrowLeft 返回列表，笔记草稿保留浮起返回键", async () => {
    const { renderUiIcon } = await import("@biliscript/reader/ui/icon-registry");
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const expectedArrowLeft = renderUiIcon("arrowLeft", { size: 18 });
    const expectedPanelLeftClose = renderUiIcon("panelLeftClose", { size: 18 });
    const historyPage = document.getElementById(ids.readingChatHistoryPopover) as HTMLElement;
    const historyHead = historyPage.querySelector<HTMLElement>(".biliscript-sidebar-header")!;
    const historyBackBtn = document.getElementById(ids.readingChatHistoryBackBtn) as HTMLButtonElement;
    const historyTitle = historyPage.querySelector<HTMLElement>(".chat-history-popover-title")!;
    const historyList = document.getElementById(ids.readingChatHistoryList) as HTMLElement;
    const historyBtn = document.getElementById(ids.readingChatHistoryBtn) as HTMLButtonElement;

    expect(historyPage.classList.contains("biliscript-sidebar")).toBe(true);
    expect(historyHead.classList.contains("biliscript-sidebar-header")).toBe(true);
    expect(historyBackBtn.classList.contains("biliscript-sidebar-action")).toBe(true);
    expect(historyBackBtn.innerHTML.trim()).toBe(expectedPanelLeftClose);
    expect(historyBackBtn.getAttribute("aria-label")).toBe("收起侧栏");
    expect(historyTitle.classList.contains("biliscript-sidebar-section-title")).toBe(true);
    expect(historyList.classList.contains("biliscript-sidebar-recent-list")).toBe(true);
    expect(document.getElementById(ids.readingChatHistorySearchBtn)).not.toBeNull();
    expect(document.getElementById(ids.readingChatHistoryMainBtn)).not.toBeNull();
    expect(document.getElementById(ids.readingChatHistoryLibraryBtn)).not.toBeNull();
    expect(document.getElementById(ids.readingChatHistoryTasksBtn)).not.toBeNull();
    expect(document.getElementById(ids.readingChatHistoryOpenWorkbenchBtn)).not.toBeNull();

    const noteDrawer = document.getElementById(ids.readingChatNoteDraftDrawer) as HTMLElement;
    const noteHead = noteDrawer.querySelector<HTMLElement>(".chat-note-draft-head")!;
    const noteBackBtn = document.getElementById(ids.readingChatNoteDraftBackBtn) as HTMLButtonElement;
    const noteTitle = noteDrawer.querySelector<HTMLElement>(".chat-note-draft-title")!;
    const noteToolbar = noteDrawer.querySelector<HTMLElement>(".chat-note-draft-toolbar")!;
    const noteCount = document.getElementById(ids.readingChatNoteDraftCount) as HTMLElement;
    const noteModeGroup = noteDrawer.querySelector<HTMLElement>(".chat-note-draft-mode-group")!;

    expect(noteHead.classList.contains("biliscript-subpage-nav-bar")).toBe(true);
    expect(noteHead.querySelector('button[aria-label="朗读笔记或选中文字"]')).not.toBeNull();
    const expectedNoteArrowLeft = renderUiIcon("arrowLeft");
    expect(noteBackBtn.classList.contains("biliscript-subpage-nav-btn")).toBe(true);
    expect(noteBackBtn.innerHTML.trim()).toBe(expectedNoteArrowLeft);
    expect(noteTitle.classList.contains("biliscript-subpage-nav-title")).toBe(true);
    expect(noteHead.contains(noteCount)).toBe(false);
    expect(noteHead.contains(noteModeGroup)).toBe(false);
    expect(noteToolbar.contains(noteCount)).toBe(true);
    expect(noteToolbar.contains(noteModeGroup)).toBe(true);

    const liveEntry = {
      id: mustConversationId("live:BV1nav000001:1"),
      kind: "live-text-tool" as const,
      title: "伴看导航验证视频",
      contextKey: "video:BV1nav000001|1",
      contextTitle: "伴看导航验证视频",
      contextUrl: "https://www.bilibili.com/video/BV1nav000001",
      isVideoContext: true as const,
      createdAt: 100,
      updatedAt: 200,
      contextRef: { bvid: "BV1nav000001", cid: "1", pageIndex: 1, title: "伴看导航验证视频", url: "https://www.bilibili.com/video/BV1nav000001" },
      messages: [] as [],
      records: []
    };
    setSavedConversations([liveEntry]);

    historyBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(historyPage.hidden).toBe(false);
    expect(historyPage.hasAttribute("data-biliscript-scrolled")).toBe(false);
    expect(historyTitle.textContent).toBe("最近");

    historyList.scrollTop = 96;
    historyList.dispatchEvent(new Event("scroll"));
    expect(historyPage.getAttribute("data-biliscript-scrolled")).toBe("1");

    historyList.querySelector<HTMLButtonElement>(".chat-history-open")!.click();
    expect(historyList.querySelector(".chat-live-history-detail")).not.toBeNull();
    expect(historyList.querySelector(".chat-live-history-back")).toBeNull();
    expect(historyTitle.textContent).toBe("伴看记录");
    expect(historyBackBtn.getAttribute("aria-label")).toBe("返回历史列表");
    expect(historyBackBtn.innerHTML.trim()).toBe(expectedArrowLeft);
    expect(historyList.scrollTop).toBe(0);
    expect(historyPage.hasAttribute("data-biliscript-scrolled")).toBe(false);

    historyBackBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(historyPage.hidden).toBe(false);
    expect(historyList.querySelector(".chat-live-history-detail")).toBeNull();
    expect(historyTitle.textContent).toBe("最近");
    expect(historyBackBtn.getAttribute("aria-label")).toBe("收起侧栏");
    expect(historyBackBtn.innerHTML.trim()).toBe(expectedPanelLeftClose);
    expect(historyList.scrollTop).toBe(96);
    expect(historyPage.getAttribute("data-biliscript-scrolled")).toBe("1");

    historyBackBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(historyPage.hidden).toBe(true);
    expect(historyPage.hasAttribute("data-biliscript-scrolled")).toBe(false);
    expect(document.activeElement).toBe(historyBtn);
  });

  it("搜索按钮展开抽屉内搜索并聚焦输入，收起与关闭重置；底部工作台动作按页发送", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const chromeStub = window.chrome as unknown as { runtime: { sendMessage: Sendstub } };
    const sent: Array<{ type?: string; page?: string; target?: unknown }> = [];
    chromeStub.runtime.sendMessage.mockImplementation((message: { type?: string }, callback?: (resp: unknown) => void) => {
      const type = String(message?.type || "");
      if (type === "open-general-chat" || type === "open-workbench") {
        sent.push(message);
        callback?.({ ok: true });
        return Promise.resolve({ ok: true });
      }
      if (type === "ai-providers-list") callback?.({ ok: true, providers: providerList });
      else if (type === "get-settings") callback?.({ ok: true, settings: {} });
      else callback?.({ ok: true });
      return undefined;
    });

    const historyBtn = document.getElementById(ids.readingChatHistoryBtn) as HTMLButtonElement;
    const historyPage = document.getElementById(ids.readingChatHistoryPopover) as HTMLElement;
    const backBtn = document.getElementById(ids.readingChatHistoryBackBtn) as HTMLButtonElement;
    const searchBtn = document.getElementById(ids.readingChatHistorySearchBtn) as HTMLButtonElement;
    const searchPanel = document.getElementById(ids.readingChatHistorySearchPanel) as HTMLElement;
    const searchInput = document.getElementById(ids.readingChatHistorySearchInput) as HTMLInputElement;

    historyBtn.click();
    expect(searchPanel.hidden).toBe(true);
    expect(searchBtn.getAttribute("aria-expanded")).toBe("false");

    searchBtn.click();
    expect(searchPanel.hidden).toBe(false);
    expect(searchBtn.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(searchInput);
    searchInput.value = "筛选词";
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));

    searchBtn.click();
    expect(searchPanel.hidden).toBe(true);
    expect(searchBtn.getAttribute("aria-expanded")).toBe("false");
    expect(searchInput.value).toBe("");

    searchBtn.click();
    expect(searchPanel.hidden).toBe(false);
    backBtn.click();
    expect(historyPage.hidden).toBe(true);
    expect(searchPanel.hidden).toBe(true);
    expect(searchBtn.getAttribute("aria-expanded")).toBe("false");

    historyBtn.click();
    document.getElementById(ids.readingChatHistoryMainBtn)!.click();
    await waitFor(() => sent.some((item) => item.type === "open-general-chat"));
    expect(historyPage.hidden).toBe(true);
    expect(sent.find((item) => item.type === "open-general-chat")).toMatchObject({ type: "open-general-chat" });
    expect(sent.find((item) => item.type === "open-general-chat")?.target).toBeUndefined();

    for (const [id, page] of [
      [ids.readingChatHistoryLibraryBtn, "library"],
      [ids.readingChatHistoryTasksBtn, "tasks"],
      [ids.readingChatHistoryOpenWorkbenchBtn, undefined]
    ] as const) {
      const count = sent.filter((item) => item.type === "open-workbench").length;
      historyBtn.click();
      document.getElementById(id)!.click();
      await waitFor(() => sent.filter((item) => item.type === "open-workbench").length === count + 1);
      if (page) expect(sent.at(-1)?.page).toBe(page);
      else expect(sent.at(-1)).not.toHaveProperty("page");
    }
    expect(sent.filter((item) => item.type === "open-workbench")).toHaveLength(3);
    expect(historyPage.hidden).toBe(true);
  });

  it("设置深链先退出历史，再发既有 open-settings/appearance 壳命令", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const readerBus = await import("../../apps/extension/src/reader/event-bus.js");
    const historyPage = document.getElementById(ids.readingChatHistoryPopover) as HTMLElement;
    const commands: Array<{ name: string; payload: unknown; historyHidden: boolean }> = [];
    readerBus.subscribeUiCommand((name, payload) => {
      commands.push({ name, payload, historyHidden: historyPage.hidden === true });
    });

    document.getElementById(ids.readingChatHistoryBtn)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    document.getElementById(ids.readingChatDisplaySettingsBtn)!.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(historyPage.hidden).toBe(true);
    expect((document.getElementById(ids.readingChatMoreMenu) as HTMLElement).hidden).toBe(true);
    expect(commands).toEqual([{ name: "open-settings", payload: { target: "appearance" }, historyHidden: true }]);
  });

  it("外部偏好变更即时同步 Aa 三项滑块并预览对话排版", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    fireStorageChange({
      chatLineHeight: { oldValue: 160, newValue: 185 },
      chatParagraphSpacing: { oldValue: 12, newValue: 18 },
      speechVoiceVolume: { oldValue: 100, newValue: 45 }
    }, "sync");

    expect(document.getElementById(ids.readingChatLineHeight)).toHaveProperty("value", "185");
    expect(document.getElementById(ids.readingChatParagraphSpacing)).toHaveProperty("value", "18");
    expect(document.getElementById(ids.readingChatSpeechVolumeInput)).toHaveProperty("value", "45");
    expect(state.settings).toMatchObject({
      chatLineHeight: 185,
      chatParagraphSpacing: 18,
      speechVoiceVolume: 45
    });
    const view = document.getElementById("biliscript-reading-view")!;
    expect(view.style.getPropertyValue("--biliscript-chat-line-height")).toBe("1.85");
    expect(view.style.getPropertyValue("--biliscript-chat-paragraph-spacing")).toBe("18px");
  });
});

describe("新建会话风险确认", () => {
  function clickOnce(element: Element): void {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }

  function pasteImage(input: HTMLTextAreaElement): void {
    const file = new File(["image"], "draft.png", { type: "image/png" });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }] }
    });
    input.dispatchEvent(event);
  }

  async function activateEmptyChat() {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    return chat;
  }

  it("草稿与图片合并为一次确认；取消零副作用，确认后才清理", async () => {
    await activateEmptyChat();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const imageStrip = document.getElementById(ids.readingChatImageStrip) as HTMLElement;
    const newBtn = document.getElementById(ids.readingChatNewBtn) as HTMLButtonElement;
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    input.value = "不能丢失的草稿";
    pasteImage(input);
    await waitFor(() => imageStrip.querySelectorAll(".chat-image-item").length === 1);
    applyConversationIdentity({ id: mustConversationId("conv-keep") });
    const messagesBefore = messages.innerHTML;
    const sendMessage = (window.chrome as unknown as { runtime: { sendMessage: Sendstub } }).runtime.sendMessage;
    await waitFor(() =>
      sendMessage.mock.calls.some(([msg]) => {
        const record = msg as { type?: string; op?: string } | undefined;
        return record?.type === "subtitle-cache" && record?.op === "get-ai-artifact";
      })
    );
    const messageCallsBefore = sendMessage.mock.calls.length;

    clickOnce(newBtn);

    expect(document.querySelectorAll(".confirm-dialog-host")).toHaveLength(1);
    const message = document.querySelector(".confirm-dialog-message")!.textContent!;
    expect(message).toContain("清空未发送的草稿");
    expect(message).toContain("移除 1 张已添加的图片");
    expect(message).not.toContain("中断正在生成");
    clickOnce(document.querySelector(".confirm-dialog-cancel")!);
    await waitFor(() => document.querySelector(".confirm-dialog-host") === null);
    expect(input.value).toBe("不能丢失的草稿");
    expect(imageStrip.querySelectorAll(".chat-image-item")).toHaveLength(1);
    expect(messages.innerHTML).toBe(messagesBefore);
    expect(chatSessionState.currentConversationId).toBe("conv-keep");
    expect(sendMessage.mock.calls.length).toBe(messageCallsBefore);

    clickOnce(newBtn);
    clickOnce(document.querySelector(".confirm-dialog-confirm")!);
    await waitFor(() => input.value === "" && imageStrip.hidden === true);
    expect(chatSessionState.currentConversationId).toBe("");
    expect(document.querySelector(".confirm-dialog-host")).toBeNull();
  });

  it("在途回合确认如实说明中断；Esc 取消不断流、不改草稿或会话", async () => {
    await activateEmptyChat();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    input.value = "正在发送的问题";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports.length === 1);
    const conversationId = chatSessionState.currentConversationId;
    input.value = "流式期间的新草稿";

    clickOnce(document.getElementById(ids.readingChatNewBtn)!);

    const message = document.querySelector(".confirm-dialog-message")!.textContent!;
    expect(message).toContain("中断正在生成的回复");
    expect(message).toContain("清空未发送的草稿");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await waitFor(() => document.querySelector(".confirm-dialog-host") === null);
    expect(ports[0].disconnect).not.toHaveBeenCalled();
    expect(input.value).toBe("流式期间的新草稿");
    expect(chatSessionState.currentConversationId).toBe(conversationId);

    clickOnce(document.getElementById(ids.readingChatNewBtn)!);
    clickOnce(document.querySelector(".confirm-dialog-confirm")!);
    await waitFor(() => ports[0].disconnect.mock.calls.length === 1);
    expect(input.value).toBe("");
    expect(chatSessionState.currentConversationId).toBe("");
  });

  it("无草稿、图片或在途回合时不弹确认，直接新建", async () => {
    await activateEmptyChat();
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    const marker = document.createElement("div");
    marker.className = "chat-msg";
    messages.appendChild(marker);

    clickOnce(document.getElementById(ids.readingChatNewBtn)!);

    expect(document.querySelector(".confirm-dialog-host")).toBeNull();
    await waitFor(() => !marker.isConnected);
  });
});

describe("player-ai 快捷动作 seam（无损续问）", () => {
  it("首开空会话直接发送；覆盖激活与受理的连点只发一次", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();

    const first = chat.runQuickActionPrompt("整理这期视频的内容，输出结构化总结。");
    const repeated = chat.runQuickActionPrompt("连点不应重复发送");

    await expect(first).resolves.toBe(true);
    await expect(repeated).resolves.toBe(false);
    const tabBodyChat = document.getElementById(ids.readingTabBodyChat) as HTMLElement;
    expect(tabBodyChat.classList.contains("is-active")).toBe(true);
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    expect(input.value).toBe("");
    expect(ports).toHaveLength(1);
    const posted = ports[0].postMessage.mock.calls[0][0] as { prompt?: string };
    expect(posted.prompt).toBe("整理这期视频的内容，输出结构化总结。");
  });

  it("当前视频已有空闲对话：保留会话与上下文，新问答原位追加", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.runQuickActionPrompt("第一问");
    const conversationId = chatSessionState.currentConversationId;
    const contextKey = chatSessionState.currentContextKey;
    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });

    await chat.runQuickActionPrompt("第二问");

    expect(chatSessionState.currentConversationId).toBe(conversationId);
    expect(chatSessionState.currentContextKey).toBe(contextKey);
    expect(ports).toHaveLength(2);
    expect((ports[1].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("第二问");
    (ports[1] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });
    expect(chatSessionState.chatHistory.filter((message) => message.role === "user").map((message) => message.content)).toEqual([
      "第一问",
      "第二问"
    ]);
  });

  it("设置中唤起且有草稿：退出设置并直接发送快捷提示词，原有文字草稿保留在输入框", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    input.value = "尚未发送的草稿";
    const settingsMode = await import("../../apps/extension/src/reader/settings-mode.js");
    settingsMode.openReaderSettingsMode();

    const accepted = await chat.runQuickActionPrompt("整理这期视频的内容，输出结构化总结。");

    expect(accepted).toBe(true);
    expect(input.value).toBe("尚未发送的草稿");
    expect(state.reader.readingSettingsExpanded).toBe(false);
    expect((document.getElementById(ids.readingTabBodyChat) as HTMLElement).classList.contains("is-active")).toBe(true);
    expect(ports).toHaveLength(1);
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("整理这期视频的内容，输出结构化总结。");
    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });
    expect(input.value).toBe("尚未发送的草稿");
  });

  it("已有图片草稿：直接发送纯文本快捷提示词，草稿图片不附带也不丢失", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const file = new File(["image"], "draft.png", { type: "image/png" });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: { items: [{ kind: "file", type: "image/png", getAsFile: () => file }] }
    });
    input.dispatchEvent(event);
    const imageStrip = document.getElementById(ids.readingChatImageStrip) as HTMLElement;
    await waitFor(() => imageStrip.querySelectorAll(".chat-image-item").length === 1);

    const accepted = await chat.runQuickActionPrompt("整理这期视频的内容，输出结构化总结。");

    expect(accepted).toBe(true);
    expect(imageStrip.querySelectorAll(".chat-image-item")).toHaveLength(1);
    expect(ports).toHaveLength(1);
    const posted = ports[0].postMessage.mock.calls[0][0] as { prompt?: string; images?: unknown[] };
    expect(posted.prompt).toBe("整理这期视频的内容，输出结构化总结。");
    expect(posted.images).toBeUndefined();
    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });
    expect(imageStrip.querySelectorAll(".chat-image-item")).toHaveLength(1);
  });

  it("流式生成中：只定位并提示稍后再试，不停止或并发发送", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.runQuickActionPrompt("正在生成的第一问");

    const accepted = await chat.runQuickActionPrompt("不得并发发送");

    expect(accepted).toBe(false);
    expect(ports).toHaveLength(1);
    expect(ports[0].disconnect).not.toHaveBeenCalled();
    expect(document.getElementById(ids.readingChatMessages)?.textContent).toContain("请稍后再试");
    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });
  });

  it("已有回合等待发送闸：不覆盖输入、不排队，就绪后仍只发原回合", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    input.value = "用户已发送的问题";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => document.querySelector<HTMLElement>(".chat-subtitle-wait")?.hidden === false);

    const accepted = await chat.runQuickActionPrompt("不得自动排队");

    expect(accepted).toBe(false);
    expect(input.value).toBe("用户已发送的问题");
    expect(ports).toHaveLength(0);
    expect(document.getElementById(ids.readingChatMessages)?.textContent).toContain("请稍后再试");
    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "字幕" }];
    statusBus.publishSubtitleStatusPhase("asr-done");
    await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("用户已发送的问题");
  });

  it("快捷发送自身等待闸时连点：单飞保护贯穿受理，全程只发首个提示词", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];
    const chat = await lazyChat.ensureReaderChatTab();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;

    const first = chat.runQuickActionPrompt("只发送这个提示词");
    const repeated = chat.runQuickActionPrompt("连点提示词");
    await waitFor(() => document.querySelector<HTMLElement>(".chat-subtitle-wait")?.hidden === false);
    expect(ports).toHaveLength(0);

    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "字幕" }];
    statusBus.publishSubtitleStatusPhase("asr-done");

    await expect(first).resolves.toBe(true);
    await expect(repeated).resolves.toBe(false);
    expect(ports).toHaveLength(1);
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("只发送这个提示词");
  });

  it("runQuickActionPrompt 被无字幕闸拦下：返回 false、无 port、不把总结提示词留进输入框", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "empty";
    state.clip.subtitleBody = [];

    const chat = await lazyChat.ensureReaderChatTab();
    const accepted = await chat.runQuickActionPrompt("整理这期视频的内容，输出结构化总结。");

    expect(accepted).toBe(false);
    expect(ports).toHaveLength(0);
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    expect(input.value).toBe("");
  });

  it("一键总结被 YouTube 无字幕拦下后，点重新抓取成功即移除旧提示并自动发出总结提示词", async () => {
    const readerBus = await import("../../apps/extension/src/reader/event-bus.js");
    let fetchAttempt = 0;
    const refreshSpy = vi.fn(async (options?: { forceRefresh?: boolean }) => {
      fetchAttempt += 1;
      if (options?.forceRefresh) {
        state.clip.subtitleFetchState = "ready";
        state.clip.noSubtitleReason = null;
        state.clip.subtitleBody = [{ from: 0, to: 10, content: "开启原生 CC 后抓到的字幕" }];
        statusBus.publishSubtitleStatusPhase("subtitle-ready");
      }
    });
    const unsubscribeRefresh = readerBus.subscribeSubtitleRefresh(refreshSpy);
    try {
      state.clip.title = "YT 访谈视频";
      state.clip.bvid = "BV1test000000";
      state.clip.cid = "101";
      state.clip.subtitleFetchState = "empty";
      state.clip.noSubtitleReason = "youtube-captions-unavailable";
      state.clip.subtitleBody = [];

      const chat = await lazyChat.ensureReaderChatTab();
      const accepted = await chat.runQuickActionPrompt("整理这期视频的内容，输出结构化总结。");

      expect(accepted).toBe(false);
      expect(ports).toHaveLength(0);
      const inputCard = document.querySelector<HTMLElement>(".chat-input-card")!;
      const retryLink = inputCard.querySelector<HTMLAnchorElement>(".chat-context-notice a");
      expect(retryLink?.textContent).toBe("重新抓取");

      retryLink!.click();

      await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
      expect(refreshSpy).toHaveBeenCalledWith({ forceRefresh: true });
      expect(fetchAttempt).toBeGreaterThanOrEqual(2);
      expect(inputCard.querySelector(".chat-context-notice")).toBeNull();
      const posted = ports[0].postMessage.mock.calls[0][0] as { prompt?: string };
      expect(posted.prompt).toBe("整理这期视频的内容，输出结构化总结。");
      const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
      expect(input.value).toBe("");
    } finally {
      unsubscribeRefresh();
    }
  });

  it("手动发送被无字幕拦下后点重新抓取：成功后移除重新抓取按钮并展示成功反馈，不自动发送草稿", async () => {
    const readerBus = await import("../../apps/extension/src/reader/event-bus.js");
    const refreshSpy = vi.fn(async (options?: { forceRefresh?: boolean }) => {
      if (options?.forceRefresh) {
        state.clip.subtitleFetchState = "ready";
        state.clip.noSubtitleReason = null;
        state.clip.subtitleBody = [{ from: 0, to: 10, content: "开启原生 CC 后抓到的字幕" }];
        statusBus.publishSubtitleStatusPhase("subtitle-ready");
      }
    });
    const unsubscribeRefresh = readerBus.subscribeSubtitleRefresh(refreshSpy);
    try {
      state.clip.title = "YT 访谈视频";
      state.clip.bvid = "BV1test000000";
      state.clip.cid = "101";
      state.clip.subtitleFetchState = "empty";
      state.clip.noSubtitleReason = "youtube-captions-unavailable";
      state.clip.subtitleBody = [];

      const chat = await lazyChat.ensureReaderChatTab();
      await chat.ensureChatTabActivated();
      const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
      const sendBtn = document.getElementById(ids.readingChatSendBtn) as HTMLButtonElement;
      input.value = "手动草稿问题";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      sendBtn.click();

      const inputCard = document.querySelector<HTMLElement>(".chat-input-card")!;
      await waitFor(() => inputCard.querySelector(".chat-context-notice a")?.textContent === "重新抓取");
      expect(ports).toHaveLength(0);

      inputCard.querySelector<HTMLAnchorElement>(".chat-context-notice a")!.click();

      await waitFor(() =>
        Boolean(inputCard.querySelector(".chat-context-notice.is-success")?.textContent?.includes("已获取字幕"))
      );
      expect(inputCard.querySelector(".chat-context-notice a")).toBeNull();
      expect(ports).toHaveLength(0);
      expect(input.value).toBe("手动草稿问题");
    } finally {
      unsubscribeRefresh();
    }
  });

  it("字幕等待期间取消快捷发送后不残留提示词，转写完成后再次触发可正常发送", async () => {
    state.clip.title = "测试视频";
    state.clip.bvid = "BV1test000000";
    state.clip.cid = "101";
    state.clip.subtitleFetchState = "loading";
    state.clip.subtitleBody = [];

    const chat = await lazyChat.ensureReaderChatTab();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const waitCard = document.querySelector<HTMLElement>(".chat-subtitle-wait")!;
    const cancel = waitCard.querySelector<HTMLButtonElement>(".chat-subtitle-wait-cancel")!;

    const first = chat.runQuickActionPrompt("整理这期视频的内容，输出结构化总结。");
    await waitFor(() => waitCard.hidden === false);
    cancel.click();
    await expect(first).resolves.toBe(false);
    expect(input.value).toBe("");
    expect(ports).toHaveLength(0);

    state.clip.subtitleFetchState = "ready";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "字幕" }];
    statusBus.publishSubtitleStatusPhase("asr-done");

    await expect(chat.runQuickActionPrompt("整理这期视频的内容，输出结构化总结。")).resolves.toBe(true);
    expect(ports).toHaveLength(1);
    expect((ports[0].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("整理这期视频的内容，输出结构化总结。");
  });

  it("快捷动作不消费待解释意图（与解释自动发送互不踩踏）", async () => {
    seedReadyContext();
    explainIntent.setPendingExplainIntent({ from: 3, content: "挂起句", createdAt: Date.now() });
    const chat = await lazyChat.ensureReaderChatTab();

    await chat.runQuickActionPrompt("总结提示词");

    expect(ports).toHaveLength(1);
    const posted = ports[0].postMessage.mock.calls[0][0] as { prompt?: string };
    expect(posted.prompt).toBe("总结提示词");

    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });
    await chat.ensureChatTabActivated();
    await waitFor(() => ports.length === 2);
    expect((ports[1].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toContain("挂起句");
  });

  it("带 explanation 的追问意图：保留上下文并聚焦输入框，追问发送时拼入已有解释并消费", async () => {
    seedReadyContext();
    explainIntent.setPendingExplainIntent({
      from: 10,
      content: "原字幕句",
      selection: "选区词",
      explanation: "已有释义正文",
      createdAt: 1000
    });
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    expect(ports).toHaveLength(0);
    const intentCard = document.getElementById(ids.readingChatIntent) as HTMLElement;
    expect(intentCard.hidden).toBe(false);
    expect(intentCard.querySelector(".biliscript-reading-chat-intent-title")?.textContent).toBe("基于当前解释继续追问");
    expect(intentCard.querySelector<HTMLButtonElement>('[data-chat-intent-action="send"]')?.hidden).toBe(true);

    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(input);

    input.value = "请再举个例子";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports.length === 1);
    const posted = ports[0].postMessage.mock.calls[0][0] as { prompt?: string };
    expect(posted.prompt).toContain("已有释义正文");
    expect(posted.prompt).toContain("追问：请再举个例子");
    expect(intentCard.hidden).toBe(true);

    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });
    input.value = "普通追问";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports.length === 2);
    expect((ports[1].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toBe("普通追问");
  });

  it("无 explanation 且流式生成中：提示稍后可发送，流结束后点引用卡发送可发出并消费", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.runQuickActionPrompt("首问");
    expect(ports).toHaveLength(1);

    explainIntent.setPendingExplainIntent({ from: 20, content: "忙时字幕句", createdAt: 2000 });
    await chat.ensureChatTabActivated();

    expect(ports).toHaveLength(1);
    expect(document.getElementById(ids.readingChatMessages)?.textContent).toContain("当前对话正在生成，待本轮结束后可继续追问或发送。");
    const sendAction = document.querySelector<HTMLButtonElement>(
      `#${ids.readingChatIntent} [data-chat-intent-action="send"]`
    ) as HTMLButtonElement;
    expect(sendAction.hidden).toBe(false);

    (ports[0] as FakePort & { __fire: (msg: unknown) => void }).__fire({ type: "done" });
    await new Promise((resolve) => setTimeout(resolve, 20));

    sendAction.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await waitFor(() => ports.length === 2);
    expect((ports[1].postMessage.mock.calls[0][0] as { prompt?: string }).prompt).toContain("忙时字幕句");
    expect((document.getElementById(ids.readingChatIntent) as HTMLElement).hidden).toBe(true);
    await chat.ensureChatTabActivated();
    expect(ports).toHaveLength(2);
  });
});

describe("历史回放分片让出（P2-1：50ms 预算 + scheduler.yield/setTimeout 兜底）", () => {
  const REPLAY_MESSAGES = [
    { role: "user", content: "第一问" },
    { role: "assistant", content: "第一答" },
    { role: "user", content: "第二问" },
    { role: "assistant", content: "第二答" },
    { role: "user", content: "第三问" },
    { role: "assistant", content: "第三答", questions: ["第三答的依据是什么？"] }
  ];

  let nowSpy: ReturnType<typeof vi.spyOn> | null = null;

  afterEach(() => {
    nowSpy?.mockRestore();
    nowSpy = null;
  });

  function forceYieldEveryMessage(): void {
    let clock = 0;
    nowSpy = vi.spyOn(performance, "now").mockImplementation(() => {
      clock += 60;
      return clock;
    });
  }

  function seedSavedConversation(messages = REPLAY_MESSAGES): void {
    const chromeStub = window.chrome as unknown as {
      storage: { local: { get: ReturnType<typeof vi.fn> } };
    };
    chromeStub.storage.local.get = vi.fn(async () => ({
      biliscript_ai_conversations_v1: [
        {
          id: "conv-replay",
          title: "测试视频",
          contextKey: "video:BV1test000000|101",
          contextTitle: "测试视频",
          contextUrl: "https://www.bilibili.com/video/BV1test000000/",
          isVideoContext: true,
          createdAt: 1000,
          updatedAt: 2000,
          contextRef: {
            bvid: "BV1test000000",
            cid: "101",
            url: "https://www.bilibili.com/video/BV1test000000/"
          },
          messages
        }
      ]
    }));
  }

  it("按序分片渲染、内容不变，滚底只在全部上屏后发生一次", async () => {
    seedReadyContext();
    seedSavedConversation();
    forceYieldEveryMessage();
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    const scrollWrites: number[] = [];
    let scrollTopValue = 0;
    Object.defineProperty(messages, "scrollHeight", { configurable: true, value: 640 });
    Object.defineProperty(messages, "scrollTop", {
      configurable: true,
      get: () => scrollTopValue,
      set: (value: number) => {
        scrollWrites.push(value);
        scrollTopValue = value;
      }
    });

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const earlyCount = messages.querySelectorAll(".chat-msg").length;
    expect(earlyCount).toBeGreaterThan(0);
    expect(earlyCount).toBeLessThan(REPLAY_MESSAGES.length);

    await waitFor(() => messages.querySelectorAll(".chat-msg").length === REPLAY_MESSAGES.length);
    const rendered = [...messages.querySelectorAll(".chat-msg")];
    expect(rendered.map((node) => node.className)).toEqual([
      "chat-msg chat-msg-user",
      "chat-msg chat-msg-assistant",
      "chat-msg chat-msg-user",
      "chat-msg chat-msg-assistant",
      "chat-msg chat-msg-user",
      "chat-msg chat-msg-assistant"
    ]);
    expect(rendered.map((node) => node.textContent?.trim())).toEqual([
      "第一问",
      "第一答",
      "第二问",
      "第二答",
      "第三问",
      "第三答"
    ]);
    expect(chatSessionState.chatHistory.at(-1)).toMatchObject({ questions: ["第三答的依据是什么？"] });
    await vi.waitFor(() => expect(messages.querySelector(".chat-chip")?.textContent).toBe("第三答的依据是什么？"));
    expect(scrollWrites).toEqual([0, 640]);
    expect(messages.querySelector(".chat-hero")).toBeNull();
  });

  it("回放让出期间发送：新消息等回放落定后追加在末尾（不插进中间）", async () => {
    seedReadyContext();
    seedSavedConversation();
    forceYieldEveryMessage();

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;

    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    input.value = "回放中的新问题";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

    await waitFor(() => ports.length === 1 && ports[0].postMessage.mock.calls.length === 1);
    await waitFor(() => messages.querySelectorAll(".chat-msg").length === REPLAY_MESSAGES.length + 2);
    const texts = [...messages.querySelectorAll(".chat-msg")].map((node) => node.textContent?.trim());
    expect(texts.slice(0, REPLAY_MESSAGES.length)).toEqual([
      "第一问",
      "第一答",
      "第二问",
      "第二答",
      "第三问",
      "第三答"
    ]);
    expect(texts[REPLAY_MESSAGES.length]).toBe("回放中的新问题");
    expect(texts[REPLAY_MESSAGES.length + 1]).toBe("");
    const posted = ports[0].postMessage.mock.calls[0][0] as { prompt?: string; history?: unknown[] };
    expect(posted.prompt).toBe("回放中的新问题");
  });
});

describe("在途回合点历史项（C′：先体面停流落盘、再切换）", () => {
  function seedTwoConversations(): void {
    const chromeStub = window.chrome as unknown as {
      storage: { local: { get: ReturnType<typeof vi.fn> } };
    };
    const conversation = (id: string, label: string) => ({
      id,
      title: `会话 ${label}`,
      contextKey: "video:BV1test000000|101",
      contextTitle: "测试视频",
      contextUrl: "https://www.bilibili.com/video/BV1test000000/",
      isVideoContext: true,
      createdAt: 1000,
      updatedAt: 2000,
      contextRef: {
        bvid: "BV1test000000",
        cid: "101",
        url: "https://www.bilibili.com/video/BV1test000000/"
      },
      messages: [
        { role: "user", content: `${label} 的历史问题` },
        { role: "assistant", content: `${label} 的历史答案` }
      ]
    });
    chromeStub.storage.local.get = vi.fn(async () => ({
      biliscript_ai_conversations_v1: [conversation("conv-a", "A"), conversation("conv-b", "B")]
    }));
  }

  function firePort(port: FakePort, msg: unknown): void {
    (port as FakePort & { __fire: (message: unknown) => void }).__fire(msg);
  }

  it("重新生成失败时恢复原回答的推荐问题", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const { messages, input } = els();
    input.value = "第一问";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports[0]?.postMessage.mock.calls.length === 1);
    firePort(ports[0], { type: "token", data: "原回答" });
    firePort(ports[0], { type: "done", questions: ["如何验证？"] });
    messages.querySelector<HTMLButtonElement>(".chat-msg-regenerate-btn")!.click();
    await waitFor(() => ports[1]?.postMessage.mock.calls.length === 1);
    firePort(ports[1], { type: "error", error: "生成失败" });
    expect(messages.querySelector(".chat-msg-assistant")?.textContent).toContain("原回答");
    expect(messages.querySelector(".chat-suggestions-follow-up:not([inert]) .chat-chip")?.textContent).toBe("如何验证？");
    chat.closeChatSession();
  });

  it("视频回答附带的追问可直接发送，关闭后隐藏并且下一轮不再请求", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const { messages, input } = els();
    const chips = () => [...messages.querySelectorAll<HTMLButtonElement>(".chat-suggestions-follow-up .chat-chip")];
    input.value = "第一问";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports[0]?.postMessage.mock.calls.length === 1);
    expect(ports[0].postMessage.mock.calls[0][0].context.suggestQuestions).toBe(true);
    firePort(ports[0], { type: "token", data: "第一答" });
    firePort(ports[0], { type: "done", questions: ["如何验证？"] });
    expect(chips().map(chip => chip.textContent)).toEqual(["如何验证？"]);
    expect(chatSessionState.chatHistory.at(-1)).toMatchObject({ content: "第一答", questions: ["如何验证？"] });
    chips()[0].click();
    await waitFor(() => ports[1]?.postMessage.mock.calls.length === 1);
    expect(ports[1].postMessage.mock.calls[0][0].prompt).toBe("如何验证？");
    firePort(ports[1], { type: "token", data: "第二答" });
    firePort(ports[1], { type: "done", questions: ["还有哪些限制？"] });
    expect(chips().map(chip => chip.textContent)).toEqual(["还有哪些限制？"]);
    fireStorageChange({ autoGenerateQuestions: { newValue: false } }, "sync");
    expect(chips()).toHaveLength(0);
    input.value = "第三问";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports[2]?.postMessage.mock.calls.length === 1);
    expect(ports[2].postMessage.mock.calls[0][0].context.suggestQuestions).toBe(false);
    firePort(ports[2], { type: "token", data: "第三答" });
    firePort(ports[2], { type: "done" });
    expect(messages.querySelector(".chat-chip")).toBeNull();
    chat.closeChatSession();
  });

  function els() {
    return {
      messages: document.getElementById(ids.readingChatMessages) as HTMLElement,
      input: document.getElementById(ids.readingChatInput) as HTMLTextAreaElement,
      historyList: document.getElementById(ids.readingChatHistoryList) as HTMLElement
    };
  }

  function clickHistoryOpen(historyList: HTMLElement, id: string): void {
    const btn = historyList.querySelector(`.chat-history-open[data-id="${id}"]`);
    expect(btn).not.toBe(null);
    btn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }

  function stopRequests(port: FakePort): unknown[][] {
    return port.postMessage.mock.calls.filter((call) => (call[0] as { action?: unknown })?.action === "stop");
  }

  it("流式中点历史项：先停流、stopped 落定把 partial 写回原会话并落盘，然后才切换回放", async () => {
    seedReadyContext();
    seedTwoConversations();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    expect(chatSessionState.currentConversationId).toBe("conv-a");

    const { messages, input, historyList } = els();
    input.value = "原会话的新问题";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports.length === 1);
    firePort(ports[0], { type: "token", data: "部分正文" });
    await waitFor(() => messages.textContent!.includes("部分正文"));

    const historyPage = document.getElementById(ids.readingChatHistoryPopover) as HTMLElement;
    document.getElementById(ids.readingChatMoreBtn)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    document.getElementById(ids.readingChatHistoryBtn)!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(historyPage.hidden).toBe(false);
    const scrollTo = vi.fn((options: ScrollToOptions) => {
      messages.scrollTop = Number(options.top || 0);
    });
    Object.defineProperty(messages, "scrollHeight", { configurable: true, get: () => 640 });
    Object.defineProperty(messages, "scrollTo", { configurable: true, value: scrollTo });

    clickHistoryOpen(historyList, "conv-b");
    await waitFor(() => stopRequests(ports[0]).length === 1);
    expect(chatSessionState.currentConversationId).toBe("conv-a");
    expect(messages.textContent).toContain("原会话的新问题");
    expect(historyPage.hidden).toBe(false);
    expect(historyList.querySelector(".chat-history-item[data-id=conv-b]")?.textContent).toContain("正在保存当前回答…");
    clickHistoryOpen(historyList, "conv-b");
    expect(stopRequests(ports[0])).toHaveLength(1);

    firePort(ports[0], { type: "stopped", reason: "已停止生成" });
    await waitFor(() => chatSessionState.currentConversationId === "conv-b");

    const saved = chatSessionState.savedConversations;
    expect(saved.find((item) => item.id === "conv-a")).toMatchObject({ kind: "chat", messageCount: 4 });
    const { resolveActiveSubtitleStore } = await import("../../apps/extension/src/subtitle/store-client.js");
    const persisted = (await resolveActiveSubtitleStore().listConversations()) as unknown as Array<{
      id: string;
      messages: Array<{ content: string }>;
    }>;
    expect(persisted.length).toBeGreaterThan(0);
    expect(persisted.find((item) => item.id === "conv-a")!.messages.map((m) => m.content)).toEqual([
      "A 的历史问题",
      "A 的历史答案",
      "原会话的新问题",
      "部分正文"
    ]);

    await waitFor(() => messages.textContent!.includes("B 的历史答案") && scrollTo.mock.calls.length > 0);
    expect(messages.textContent).not.toContain("部分正文");
    expect(messages.textContent).not.toContain("原会话的新问题");
    expect(historyPage.hidden).toBe(true);
    expect(scrollTo).toHaveBeenCalledWith({ top: 640, behavior: "instant" });
    expect(messages.scrollTop).toBe(640);
    expect(document.activeElement).toBe(input);
  });

  it("[characterization] 不在途点历史项：同一 tick 内切换、不发 stop（零延迟零行为差）", async () => {
    seedReadyContext();
    seedTwoConversations();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    expect(chatSessionState.currentConversationId).toBe("conv-a");

    const { historyList } = els();
    document.getElementById(ids.readingChatHistoryBtn)!.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true })
    );
    clickHistoryOpen(historyList, "conv-b");

    await waitFor(() => chatSessionState.currentConversationId === "conv-b");
    expect(ports).toHaveLength(0);
    expect(document.activeElement).toBe(document.getElementById(ids.readingChatInput));
  });

  it("拆除类入口（流式中删除当前会话）：走既有断连路径、不发 stop（不触发 settle）", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const { messages, input, historyList } = els();

    input.value = "第一问";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports.length === 1);
    firePort(ports[0], { type: "token", data: "第一答" });
    firePort(ports[0], { type: "done" });
    await waitFor(() => chatSessionState.savedConversations.length === 1);
    const currentId = chatSessionState.currentConversationId;

    input.value = "第二问";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports.length === 2);

    const removeBtn = historyList.querySelector(`.chat-history-remove[data-id="${currentId}"]`);
    expect(removeBtn).not.toBe(null);
    removeBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await waitFor(() => Boolean(document.querySelector(".confirm-dialog-confirm")));
    expect(document.querySelector(".confirm-dialog-message")?.textContent).toContain("正在生成的回答将被丢弃");
    (document.querySelector(".confirm-dialog-confirm") as HTMLButtonElement).click();
    await waitFor(() => chatSessionState.currentConversationId === "");

    expect(stopRequests(ports[1])).toHaveLength(0);
    expect(ports[1].disconnect).toHaveBeenCalledTimes(1);
    expect(messages.querySelector(".chat-msg-user")).toBe(null);
  });
});

describe("外部设置变更与在途回合（refreshProviders 守卫）", () => {
  function holdOffscreenEnsure(): () => void {
    const chromeStub = window.chrome as unknown as {
      runtime: { sendMessage: (message: { type?: string }, callback?: (resp: unknown) => void) => unknown };
    };
    const original = chromeStub.runtime.sendMessage;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    chromeStub.runtime.sendMessage = vi.fn((message: { type?: string }, callback?: (resp: unknown) => void) => {
      if (String(message?.type || "") === "ensure-offscreen") {
        void gate.then(() => callback?.({ ok: true, ensured: true }));
        return undefined;
      }
      return original(message, callback);
    });
    return () => release();
  }

  function seedSavedConversationForList(id: string, title: string): void {
    setSavedConversations([
      {
        id: mustConversationId(id),
        kind: "chat",
        title,
        contextKey: "",
        contextTitle: "",
        contextUrl: "",
        isVideoContext: true,
        createdAt: 0,
        updatedAt: 0,
        contextRef: null,
        messages: []
      }
    ]);
  }

  it("离屏预热未完成也能先查看对话", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    const release = holdOffscreenEnsure();
    const activated = vi.fn();
    const activation = chat.ensureChatTabActivated().then(activated);
    try {
      await vi.waitFor(() => expect(activated).toHaveBeenCalledOnce());
      expect(chatSessionState.contextData?.title).toBe("测试视频");
    } finally {
      release();
      await activation;
    }
  });

  it("在途未流式（待发 prompt 窗口）：不重建视图，历史列表照刷", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const releaseOffscreen = holdOffscreenEnsure();

    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    const historyList = document.getElementById(ids.readingChatHistoryList) as HTMLElement;
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    input.value = "在途问题";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => Boolean(messages.querySelector(".chat-msg-user")));
    expect(ports).toHaveLength(0);

    seedSavedConversationForList("conv-x", "设置变更后可见");
    expect(historyList.textContent).not.toContain("设置变更后可见");
    const innerBefore = messages.innerHTML;

    fireStorageChange({ aiProviders: { newValue: [], oldValue: [] } }, "sync");
    await waitFor(() => historyList.textContent!.includes("设置变更后可见"));

    expect(messages.innerHTML).toBe(innerBefore);
    releaseOffscreen();
  });

  it("流式窗口：历史列表照刷（顺序在视图重建之前），视图不重建", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    const historyList = document.getElementById(ids.readingChatHistoryList) as HTMLElement;
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    input.value = "流式问题";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await waitFor(() => ports.length === 1);

    seedSavedConversationForList("conv-y", "流式期可见");
    const innerBefore = messages.innerHTML;

    fireStorageChange({ aiProviders: { newValue: [], oldValue: [] } }, "sync");
    await waitFor(() => historyList.textContent!.includes("流式期可见"));

    expect(messages.innerHTML).toBe(innerBefore);
  });
});

describe("模型胶囊宽度（纯 CSS 弹性伸缩，不由 resize 写内联宽）", () => {
  it("resize 后胶囊不写内联像素宽度，模型标签保持渲染", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const chip = document.getElementById(ids.readingChatModelChip) as HTMLElement;
    chip.style.width = "";

    window.dispatchEvent(new Event("resize"));
    window.dispatchEvent(new Event("resize"));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(chip.style.width).toBe("");
    expect(chip.textContent).toContain("默认");
  });
});

describe("无平台空态「前往设置」（arch-slim-2/06 死绑定回归 + 票 03 直达）", () => {
  it("后建链接经 #readingChatRoot 容器委托直达新增 AI 平台编辑器", async () => {
    const chromeStub = window.chrome as unknown as { runtime: { sendMessage: Sendstub } };
    chromeStub.runtime.sendMessage = vi.fn((message: { type?: string }, callback?: (resp: unknown) => void) => {
      if (String(message?.type || "") === "ai-providers-list") {
        callback?.({ ok: true, providers: [] });
      } else {
        callback?.({ ok: true });
      }
      return undefined;
    });

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const link = document.getElementById(ids.readingChatOpenSettings) as HTMLAnchorElement | null;
    expect(link).not.toBe(null);
    const settingsPanel = document.getElementById(ids.readingSettingsPanel) as HTMLElement;
    expect(settingsPanel.hidden).toBe(true);
    expect(state.reader.readingSettingsExpanded).toBe(false);

    link!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await waitFor(() => document.querySelector(".provider-editor-dialog") !== null, { timeoutMs: 5000 });
    expect(state.reader.readingSettingsExpanded).toBe(true);
    expect(
      document.querySelector(".provider-editor-dialog .provider-editor-title")?.textContent
    ).toBe("添加AI 平台");
    const { closeProviderEditor } = await import("../../apps/extension/src/ui/provider-editor.js");
    closeProviderEditor(true);
  });
});

describe("输入框高度：聚焦不撑高、只随内容走", () => {
  beforeEach(() => {
    vi.spyOn(CSS, "supports").mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function mountChat(): Promise<HTMLTextAreaElement> {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    return document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
  }

  it("聚焦/失焦都不写行内 height（空输入恒一行，高度落回 CSS 自然高）", async () => {
    const input = await mountChat();

    expect(input.style.height).toBe("");

    input.focus();
    expect(input.style.height).toBe("");

    input.blur();
    expect(input.style.height).toBe("");
  });

  it("内容长高、封顶 320", async () => {
    const input = await mountChat();
    input.value = "x";

    Object.defineProperty(input, "scrollHeight", { value: 140, configurable: true });
    input.dispatchEvent(new Event("input"));
    expect(input.style.height).toBe("140px");

    Object.defineProperty(input, "scrollHeight", { value: 500, configurable: true });
    input.dispatchEvent(new Event("input"));
    expect(input.style.height).toBe("320px");
  });

  it("删回单行：行内高跟着缩回自然高，不残留上次撑起的高", async () => {
    const input = await mountChat();
    input.value = "xxxxxxxx";

    Object.defineProperty(input, "scrollHeight", { value: 200, configurable: true });
    input.dispatchEvent(new Event("input"));
    expect(input.style.height).toBe("200px");

    Object.defineProperty(input, "scrollHeight", { value: 56, configurable: true });
    input.dispatchEvent(new Event("input"));
    expect(input.style.height).toBe("56px");
  });

  it("未封顶 overflow-y hidden（两行边界不闪滚动条）；封顶 320 才放行 auto", async () => {
    const input = await mountChat();
    input.value = "x";

    Object.defineProperty(input, "scrollHeight", { value: 48, configurable: true });
    input.dispatchEvent(new Event("input"));
    expect(input.style.height).toBe("48px");
    expect(input.style.overflowY).toBe("hidden");

    Object.defineProperty(input, "scrollHeight", { value: 500, configurable: true });
    input.dispatchEvent(new Event("input"));
    expect(input.style.height).toBe("320px");
    expect(input.style.overflowY).toBe("auto");
  });

  it("空输入不写行内高：入场瞬时布局把 scrollHeight 读多大都不粘成巨盒", async () => {
    const input = await mountChat();

    Object.defineProperty(input, "scrollHeight", { value: 260, configurable: true });
    input.focus();
    input.dispatchEvent(new Event("input"));
    expect(input.style.height).toBe("");
    expect(input.style.overflowY).toBe("hidden");

    input.value = "很长的一段文字";
    Object.defineProperty(input, "scrollHeight", { value: 120, configurable: true });
    input.dispatchEvent(new Event("input"));
    expect(input.style.height).toBe("120px");

    input.value = "";
    input.dispatchEvent(new Event("input"));
    expect(input.style.height).toBe("");
  });
});

describe("输入框自适应高度：逐键回写不得被自己放大", () => {
  const PADDING = 4;

  beforeEach(() => {
    vi.spyOn(CSS, "supports").mockReturnValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function mountAutosizingInput(): Promise<HTMLTextAreaElement> {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const naturalContentHeight = () => 52 + Math.floor(input.value.length / 10) * 21.75;
    Object.defineProperty(input, "scrollHeight", {
      configurable: true,
      get: () => {
        const inline = Number.parseFloat(input.style.height || "0");
        return Math.max(naturalContentHeight(), inline) + PADDING;
      }
    });
    input.focus();
    return input;
  }

  function typeChar(input: HTMLTextAreaElement, ch: string): void {
    input.value += ch;
    input.dispatchEvent(new Event("input"));
  }

  it("短输入逐字敲：盒高稳在单行自然高，不逐键 +4px", async () => {
    const input = await mountAutosizingInput();

    for (let i = 0; i < 5; i += 1) {
      typeChar(input, "d");
    }

    expect(input.style.height).toBe("56px");
  });

  it("删除逐字退格：长内容删除后高度跟着缩回，不朝反向继续长", async () => {
    const input = await mountAutosizingInput();

    for (let i = 0; i < 30; i += 1) {
      typeChar(input, "d");
    }
    const grown = Number.parseFloat(input.style.height);
    expect(grown).toBeGreaterThan(56);

    for (let i = 0; i < 25; i += 1) {
      input.value = input.value.slice(0, -1);
      input.dispatchEvent(new Event("input"));
    }

    expect(input.style.height).toBe("56px");
  });

  it("内容真的变长时仍然长高并封顶 320（屏上盒高，不再多出内边距）", async () => {
    const input = await mountAutosizingInput();

    for (let i = 0; i < 200; i += 1) {
      typeChar(input, "d");
    }

    expect(input.style.height).toBe("320px");
  });
});

describe("消息区滚底按钮：显隐跟随机动、点一下回底", () => {
  const SCROLL_HEIGHT = 1000;
  const CLIENT_HEIGHT = 300;
  const FOLLOW_THRESHOLD_PX = 40;
  const BUTTON_THRESHOLD_PX = 120;

  function captureRaf(): { flush: () => void; restore: () => void } {
    const queue: FrameRequestCallback[] = [];
    const spy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      queue.push(cb);
      return queue.length;
    });
    return {
      flush: () => {
        for (let guard = 0; queue.length > 0 && guard < 50; guard += 1) {
          queue.splice(0, queue.length).forEach((cb) => cb(0));
        }
      },
      restore: () => spy.mockRestore()
    };
  }

  async function mountScrolledChat(): Promise<{ messages: HTMLElement; btn: HTMLButtonElement }> {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;
    Object.defineProperty(messages, "scrollHeight", { get: () => SCROLL_HEIGHT, configurable: true });
    Object.defineProperty(messages, "clientHeight", { get: () => CLIENT_HEIGHT, configurable: true });
    Object.defineProperty(messages, "scrollTo", {
      configurable: true,
      value: (options?: ScrollToOptions | number) => {
        if (options && typeof options === "object") {
          messages.scrollTop = Number(options.top ?? 0);
        }
      }
    });
    return { messages, btn: document.getElementById(ids.readingChatScrollBottomBtn) as HTMLButtonElement };
  }

  function userScrollTo(messages: HTMLElement, top: number): void {
    messages.scrollTop = top;
    messages.dispatchEvent(new Event("scroll"));
  }

  it("模板挂位与初态：挂在 footer 内、默认 hidden（底部时没有入口）", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const btn = document.getElementById(ids.readingChatScrollBottomBtn) as HTMLButtonElement;
    const footer = btn.parentElement as HTMLElement;
    expect(footer.classList.contains("chat-footer")).toBe(true);
    expect(Array.from(footer.children).indexOf(btn)).toBe(0);
    expect(btn.hidden).toBe(true);
    expect(btn.getAttribute("aria-label")).toBe("回到底部");
    expect(btn.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(btn.querySelector("svg")?.outerHTML).toBe(READING_CHEVRON_DOWN_ICON);
  });

  it("双阈值迟滞：40px 内跟随且不显按钮，40px~120px 间不显按钮，>120px 按钮亮起，回底退场", async () => {
    const { messages, btn } = await mountScrolledChat();
    const raf = captureRaf();
    try {
      userScrollTo(messages, SCROLL_HEIGHT - CLIENT_HEIGHT - FOLLOW_THRESHOLD_PX);
      raf.flush();
      expect(btn.hidden).toBe(true);

      userScrollTo(messages, SCROLL_HEIGHT - CLIENT_HEIGHT - 80);
      raf.flush();
      expect(btn.hidden).toBe(true);

      userScrollTo(messages, SCROLL_HEIGHT - CLIENT_HEIGHT - BUTTON_THRESHOLD_PX - 1);
      raf.flush();
      expect(btn.hidden).toBe(false);

      userScrollTo(messages, SCROLL_HEIGHT);
      raf.flush();
      expect(btn.hidden).toBe(true);
    } finally {
      raf.restore();
    }
  });

  it("点击：滚到底部、按钮退场", async () => {
    const { messages, btn } = await mountScrolledChat();
    const raf = captureRaf();
    try {
      userScrollTo(messages, 100);
      raf.flush();
      expect(btn.hidden).toBe(false);

      btn.click();

      expect(messages.scrollTop).toBe(SCROLL_HEIGHT);
      expect(btn.hidden).toBe(true);
    } finally {
      raf.restore();
    }
  });

  it("回底动画途中：按钮不重新亮起、流式跟随不被中途判死", async () => {
    const { messages, btn } = await mountScrolledChat();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const raf = captureRaf();
    try {
      input.value = "滚动测试";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      await waitFor(() => ports.length === 1);
      userScrollTo(messages, 100);
      raf.flush();
      expect(btn.hidden).toBe(false);

      btn.click();
      expect(btn.hidden).toBe(true);

      userScrollTo(messages, 600);
      raf.flush();
      expect(btn.hidden).toBe(true);

      (ports[0] as FakePort & { __fire: (message: unknown) => void }).__fire({ type: "token", data: "正文一帧" });
      raf.flush();
      expect(messages.scrollTop).toBe(SCROLL_HEIGHT - CLIENT_HEIGHT);

      userScrollTo(messages, SCROLL_HEIGHT);
      raf.flush();
      userScrollTo(messages, 200);
      raf.flush();
      expect(btn.hidden).toBe(false);
    } finally {
      raf.restore();
    }
  });

  it("回底途中用户自己滚了：立即放闸，按钮重新亮起", async () => {
    const { messages, btn } = await mountScrolledChat();
    const raf = captureRaf();
    try {
      userScrollTo(messages, 100);
      raf.flush();
      btn.click();

      messages.dispatchEvent(new Event("wheel"));
      userScrollTo(messages, 300);
      raf.flush();
      expect(btn.hidden).toBe(false);
    } finally {
      raf.restore();
    }
  });

  it("清场（新会话）：按钮退场且放闸——此后的上翻还能再点亮", async () => {
    const { messages, btn } = await mountScrolledChat();
    const raf = captureRaf();
    try {
      userScrollTo(messages, 100);
      raf.flush();
      btn.click();
      userScrollTo(messages, 600);
      raf.flush();
      expect(btn.hidden).toBe(true);

      (document.getElementById(ids.readingChatNewBtn) as HTMLButtonElement).click();
      const marker = document.createElement("div");
      marker.className = "chat-msg";
      messages.appendChild(marker);
      await waitFor(() => !messages.contains(marker));
      raf.flush();
      expect(btn.hidden).toBe(true);

      userScrollTo(messages, 100);
      raf.flush();
      expect(btn.hidden).toBe(false);
    } finally {
      raf.restore();
    }
  });
});

describe("模型名显示：集合站的 org 前缀只从显示层剥掉", () => {
  const SEP = String.fromCharCode(1);
  const PREFIXED = "deepseek-ai/DeepSeek-V4.1-Flash";

  function shown(value: string): string {
    return value.split(SEP).join("<SEP>");
  }

  function optionTexts(panelList: HTMLElement): string[] {
    return [...panelList.querySelectorAll<HTMLElement>(".chat-model-option-name")].map(
      (node) => node.textContent || ""
    );
  }

  function optionValues(panelList: HTMLElement): string[] {
    return [...panelList.querySelectorAll<HTMLElement>(".chat-model-option")].map(
      (node) => node.getAttribute("data-value") || ""
    );
  }

  function clickModelOption(panelList: HTMLElement, value: string): void {
    const target = panelList.querySelector<HTMLButtonElement>(
      `.chat-model-option[data-value="${value}"]`
    ) as HTMLButtonElement;
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }

  it("chip 与弹层条目剥前缀，复合值与落盘选中值保持完整", async () => {
    providerList = [
      { id: "modelscope", name: "ModelScope", models: [PREFIXED, "Qwen/Qwen3-32B", "glm-4.6"], enabled: true }
    ];
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const chip = document.getElementById(ids.readingChatModelChip) as HTMLButtonElement;
    const chipLogo = chip.querySelector(".chat-model-chip-logo") as HTMLElement;
    const chipModel = chip.querySelector(".chat-model-chip-model") as HTMLElement;
    const panelList = document.getElementById(ids.readingChatModelList) as HTMLElement;
    const steps: string[] = [];

    expect(chipLogo.hidden).toBe(false);
    expect(chipLogo.querySelector("svg.provider-logo-svg")).not.toBe(null);
    expect(chipModel.textContent).toBe("DeepSeek-V4.1-Flash");
    expect(chatSessionState.selectedModelValue).toBe(`modelscope${SEP}${PREFIXED}`);
    expect(chip.dataset.selectedValue).toBe(`modelscope${SEP}${PREFIXED}`);
    steps.push(
      `1 激活（首项 = ${PREFIXED}） | chip=${chipModel.textContent} | 值源=${shown(chatSessionState.selectedModelValue)}`
    );

    chip.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    const names = optionTexts(panelList);
    const values = optionValues(panelList);
    expect(names).toEqual([
      "DeepSeek-V4.1-Flash",
      "Qwen3-32B",
      "glm-4.6"
    ]);
    expect(values).toEqual([
      `modelscope${SEP}${PREFIXED}`,
      `modelscope${SEP}Qwen/Qwen3-32B`,
      `modelscope${SEP}glm-4.6`
    ]);
    steps.push(`2 开面板 | 条目=[${names.join(", ")}] | data-value=[${values.map(shown).join(", ")}]`);

    clickModelOption(panelList, `modelscope${SEP}Qwen/Qwen3-32B`);
    const setMock = (window.chrome as unknown as { storage: { local: { set: ReturnType<typeof vi.fn> } } })
      .storage.local.set;
    expect(chatSessionState.selectedModelValue).toBe(`modelscope${SEP}Qwen/Qwen3-32B`);
    expect(chip.dataset.selectedValue).toBe(`modelscope${SEP}Qwen/Qwen3-32B`);
    expect(chipModel.textContent).toBe("Qwen3-32B");
    expect(setMock).toHaveBeenCalledWith({ [SELECTED_PROVIDER_KEY]: `modelscope${SEP}Qwen/Qwen3-32B` });
    steps.push(
      `3 点 Qwen/Qwen3-32B（带前缀） | chip=${chipModel.textContent} | 值源=${shown(chatSessionState.selectedModelValue)} | 落盘=${shown(
        `modelscope${SEP}Qwen/Qwen3-32B`
      )}`
    );

    chip.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    clickModelOption(panelList, `modelscope${SEP}glm-4.6`);
    expect(chatSessionState.selectedModelValue).toBe(`modelscope${SEP}glm-4.6`);
    expect(chip.dataset.selectedValue).toBe(`modelscope${SEP}glm-4.6`);
    expect(chipModel.textContent).toBe("glm-4.6");
    steps.push(
      `4 点 glm-4.6（无斜杠裸名） | chip=${chipModel.textContent} | 值源=${shown(chatSessionState.selectedModelValue)}`
    );

    expect(steps).toHaveLength(4);
    const artifactDir = join(process.cwd(), ".scratch", "tickets", "chat-model-name-display", "artifacts");
    mkdirSync(artifactDir, { recursive: true });
    writeFileSync(
      join(artifactDir, "01-e2e-walkthrough.txt"),
      [
        "# 集合站模型名显示走查工件（由 tests/reader/chat-tab.test.ts 生成）",
        "# 用例：ModelScope 平台（模型 id 带 org 命名空间前缀）激活对话 tab → 看 chip → 开面板看条目名与 data-value → 点选换模型",
        "# 判据：chip 与弹层条目只显示裸名（剥最后一段斜杠之前的前缀）；复合值（data-value / chatSessionState.selectedModelValue）、",
        "#       落盘选中值仍是完整 id；无斜杠裸名不受影响。复合值里的 \\u0001 分隔符在工件里写作 <SEP>",
        "# 每行 = 一步；同命令重跑逐字节一致",
        ...steps,
        ""
      ].join("\n")
    );
  });

  it("拖拽文本与二进制文件入 .chat-input-card 分别导入或给出提示；开启新会话聚焦输入区；切走或关会话清浮层不抢焦点", async () => {
    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();
    const input = document.getElementById(ids.readingChatInput) as HTMLTextAreaElement;
    const inputCard = input.closest<HTMLElement>(".chat-input-card")!;
    const fileStrip = document.getElementById(ids.readingChatFileStrip) as HTMLElement;

    const pdfDrop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(pdfDrop, "dataTransfer", {
      value: { types: ["Files"], files: [new File(["%PDF-1.7"], "doc.pdf", { type: "application/pdf" })] }
    });
    inputCard.dispatchEvent(pdfDrop);
    await waitFor(() => Boolean(document.querySelector(".chat-context-notice")?.textContent));
    expect(document.querySelector(".chat-context-notice")?.textContent).toContain("暂不支持 PDF 或 Office 文档");
    expect(fileStrip.hidden).toBe(true);

    const outsideBtn = document.createElement("button");
    document.body.appendChild(outsideBtn);
    outsideBtn.focus();
    const newChatBtn = document.getElementById(ids.readingChatNewBtn) as HTMLButtonElement;
    newChatBtn.click();
    await waitFor(() => document.activeElement === input);

    const moreBtn = document.getElementById(ids.readingChatMoreBtn) as HTMLButtonElement;
    moreBtn.click();
    expect(document.getElementById(ids.readingChatMoreMenu)?.hidden).toBe(false);
    outsideBtn.focus();
    chat.deactivateChatTabOverlays();
    expect(document.getElementById(ids.readingChatMoreMenu)?.hidden).toBe(true);
    expect(document.activeElement).toBe(outsideBtn);
    chat.closeChatSession();
  });

  it("笔记草稿固定在更多菜单，关闭后恢复原视图并聚焦更多按钮", async () => {
    seedReadyContext();
    const { activateScriptTab, openNoteDraftOverlay } = await import("../../apps/extension/src/reader/script-tab-activation.js");
    const { getReaderActiveScriptTab } = await import("@biliscript/reader/state/tab-state");

    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const draftBtn = document.getElementById(ids.readingChatNoteDraftBtn) as HTMLButtonElement;
    const draftBadge = document.getElementById(ids.readingChatNoteDraftBadge) as HTMLElement;
    const moreBtn = document.getElementById(ids.readingChatMoreBtn) as HTMLButtonElement;
    const moreMenu = document.getElementById(ids.readingChatMoreMenu) as HTMLElement;
    const drawer = document.getElementById(ids.readingChatNoteDraftDrawer) as HTMLElement;
    const editor = document.getElementById(ids.readingChatNoteDraftEditor) as HTMLTextAreaElement;
    const backBtn = document.getElementById(ids.readingChatNoteDraftBackBtn) as HTMLButtonElement;

    expect(draftBtn.hidden).toBe(false);
    expect(draftBadge.hidden).toBe(true);
    expect(moreBtn.title).toBe("更多");
    expect(moreBtn.getAttribute("aria-label")).toBe("更多");
    const menuChildren = Array.from(moreMenu.children);
    expect(menuChildren[0]?.classList.contains("biliscript-reading-chat-more-actions")).toBe(true);
    expect(menuChildren[1]?.classList.contains("biliscript-reading-chat-more-typography")).toBe(true);

    moreBtn.click();
    expect(moreMenu.hidden).toBe(false);
    draftBtn.click();
    await waitFor(() => !drawer.hidden);
    expect(moreMenu.hidden).toBe(true);
    expect(editor.hidden).toBe(false);

    backBtn.click();
    await waitFor(() => Boolean(drawer.hidden));
    expect(document.activeElement).toBe(moreBtn);
    expect(document.activeElement).not.toBe(draftBtn);

    moreBtn.click();
    draftBtn.click();
    await waitFor(() => !drawer.hidden);
    editor.value = "跨标签草稿内容";
    editor.dispatchEvent(new Event("input"));
    expect(draftBtn.hidden).toBe(false);
    expect(draftBadge.hidden).toBe(false);
    expect(moreBtn.title).toBe("更多");
    expect(moreBtn.getAttribute("aria-label")).toBe("更多");

    backBtn.click();
    await waitFor(() => Boolean(drawer.hidden));
    expect(document.activeElement).toBe(moreBtn);

    await activateScriptTab("overview", { consumeIntent: false, persist: false });
    expect(getReaderActiveScriptTab()).toBe("overview");
    expect(draftBtn.hidden).toBe(false);
    await openNoteDraftOverlay();
    await waitFor(() => !drawer.hidden);
    backBtn.click();
    await waitFor(() => drawer.hidden && getReaderActiveScriptTab() === "overview");
    await waitFor(() => document.activeElement === moreBtn);

    await openNoteDraftOverlay();
    await waitFor(() => !drawer.hidden);
    (document.getElementById(ids.readingChatNoteDraftModeEditBtn) as HTMLButtonElement).click();
    editor.value = "";
    editor.dispatchEvent(new Event("input"));
    expect(draftBtn.hidden).toBe(false);
    expect(moreBtn.title).toBe("更多");
    backBtn.click();
    await waitFor(() => drawer.hidden && getReaderActiveScriptTab() === "overview");
    await waitFor(() => document.activeElement === moreBtn);
    expect(document.activeElement).not.toBe(draftBtn);

    await activateScriptTab("chat", { consumeIntent: false, persist: false });
    moreBtn.click();
    draftBtn.click();
    await waitFor(() => !drawer.hidden);
    editor.value = "字幕标签草稿";
    editor.dispatchEvent(new Event("input"));
    backBtn.click();
    await waitFor(() => Boolean(drawer.hidden));

    await activateScriptTab("subtitle", { consumeIntent: false, persist: false });
    expect(getReaderActiveScriptTab()).toBe("subtitle");
    expect(draftBtn.hidden).toBe(false);
    await openNoteDraftOverlay();
    await waitFor(() => !drawer.hidden);
    (document.getElementById(ids.readingChatNoteDraftModeEditBtn) as HTMLButtonElement).click();
    editor.value = "";
    editor.dispatchEvent(new Event("input"));
    backBtn.click();
    await waitFor(() => drawer.hidden && getReaderActiveScriptTab() === "subtitle");
    await waitFor(() => document.activeElement === moreBtn);
    expect(document.activeElement).not.toBe(draftBtn);

    chat.closeChatSession();
  });

  it("截图提问点击确认后复用 inputImages 带入预览条、非阻塞提示不支持识图模型，且关闭面板时取消进行中的截屏会话", async () => {
    const { IMAGE_UNSUPPORTED_NOTICE } = await import("../../apps/extension/src/chat/image-support.js");
    providerList = [
      {
        id: "p-ds",
        presetId: "deepseek",
        baseUrl: "https://api.deepseek.com/v1",
        name: "DeepSeek",
        model: "deepseek-v4-pro",
        enabled: true
      }
    ];
    seedReadyContext();

    const chromeStub = window.chrome as unknown as {
      runtime: { sendMessage: Sendstub };
    };
    let captureCalls = 0;
    let releasePendingCapture: ((resp: { ok: true; dataUrl: string }) => void) | null = null;
    chromeStub.runtime.sendMessage.mockImplementation(
      (message: { type?: string }, callback?: (resp: unknown) => void) => {
        const type = String(message?.type || "");
        if (type === "ai-providers-list") {
          callback?.({ ok: true, providers: providerList });
        } else if (type === "get-settings") {
          callback?.({ ok: true, settings: {} });
        } else if (type === "subtitle-cache") {
          callback?.({ handled: false });
        } else if (type === "capture-visible-tab") {
          captureCalls += 1;
          if (captureCalls === 1) {
            callback?.({ ok: true, dataUrl: "data:image/png;base64,QUFBQQ==" });
          } else {
            releasePendingCapture = (resp) => callback?.(resp);
          }
        } else {
          callback?.({ ok: true });
        }
        return undefined;
      }
    );

    const origCreateElement = document.createElement.bind(document);
    const createElementSpy = vi.spyOn(document, "createElement").mockImplementation(((
      tagName: string,
      options?: ElementCreationOptions
    ) => {
      const el = origCreateElement(tagName, options);
      if (tagName.toLowerCase() === "img") {
        Object.defineProperty(el, "naturalWidth", { configurable: true, value: 1280 });
        Object.defineProperty(el, "naturalHeight", { configurable: true, value: 720 });
        Object.defineProperty(el, "src", {
          configurable: true,
          set() {
            queueMicrotask(() => {
              (el as HTMLImageElement).onload?.(new Event("load"));
            });
          }
        });
      }
      return el;
    }) as typeof document.createElement);

    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      () =>
        ({
          drawImage: vi.fn(),
          clearRect: vi.fn(),
          save: vi.fn(),
          restore: vi.fn(),
          measureText: (text: string) => ({ width: text.length * 8 })
        }) as unknown as CanvasRenderingContext2D
    );
    const toBlobSpy = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((cb) => {
      cb(new Blob(["shot"], { type: "image/png" }));
    });
    const prevInnerWidth = window.innerWidth;
    const prevInnerHeight = window.innerHeight;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 720 });

    try {
      const chat = await lazyChat.ensureReaderChatTab();
      await chat.ensureChatTabActivated();

      const toolsBtn = document.getElementById(ids.readingChatToolsBtn) as HTMLButtonElement;
      const screenshotBtn = document.getElementById(ids.readingChatScreenshotBtn) as HTMLButtonElement;
      expect(screenshotBtn).not.toBeNull();

      toolsBtn.click();
      screenshotBtn.click();

      await waitFor(() => Boolean(document.querySelector(".biliscript-screenshot-overlay")));
      const overlay = document.querySelector<HTMLElement>(".biliscript-screenshot-overlay")!;
      overlay.dispatchEvent(new MouseEvent("pointerdown", { button: 0, clientX: 80, clientY: 80, bubbles: true }));
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 320, clientY: 260, bubbles: true }));
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 320, clientY: 260, bubbles: true }));

      const confirmBtn = overlay.querySelector<HTMLButtonElement>(".biliscript-screenshot-confirm-btn")!;
      confirmBtn.click();

      const imageStrip = document.getElementById(ids.readingChatImageStrip) as HTMLElement;
      await waitFor(() => !imageStrip.hidden && imageStrip.querySelectorAll(".chat-image-item").length === 1);
      await waitFor(() =>
        (document.querySelector(".chat-context-notice")?.textContent || "").includes(IMAGE_UNSUPPORTED_NOTICE)
      );
      expect(imageStrip.querySelectorAll(".chat-image-item")).toHaveLength(1);

      const secondStart = chat.startChatScreenshot();
      await waitFor(() => releasePendingCapture !== null);
      chat.closeChatSession();
      releasePendingCapture!({ ok: true, dataUrl: "data:image/png;base64,QkJCQg==" });
      await secondStart;

      expect(document.querySelector(".biliscript-screenshot-overlay")).toBeNull();
      expect(document.getElementById(ids.readingView)?.hasAttribute("data-biliscript-screenshot-hidden")).toBe(false);
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: prevInnerWidth });
      Object.defineProperty(window, "innerHeight", { configurable: true, value: prevInnerHeight });
      createElementSpy.mockRestore();
      getContextSpy.mockRestore();
      toBlobSpy.mockRestore();
    }
  });
});

describe("本页历史保留条数裁剪同步与活跃会话界面重置（#196）", () => {
  it("同标签页裁剪掉当前展示的早期会话时，立即清空消息气泡、解绑会话并刷新历史列表", async () => {
    const { pruneConversationHistoryToLimit, saveConversationEntry } = await import(
      "../../apps/extension/src/chat/conversation-storage.js"
    );
    const { createSubtitleIdbStore } = await import("../../apps/extension/src/subtitle/idb-store.js");
    const { configureSubtitleCacheStoreForTests } = await import("../../apps/extension/src/subtitle/store-client.js");
    configureSubtitleCacheStoreForTests(createSubtitleIdbStore({ indexedDB: null }));

    const oldConv = {
      id: mustConversationId("conv-old-active"),
      kind: "chat" as const,
      title: "早期历史会话",
      contextKey: "video:BV1old000000|101",
      contextTitle: "早期视频",
      contextUrl: "https://www.bilibili.com/video/BV1old000000/",
      isVideoContext: true,
      createdAt: 1000,
      updatedAt: 1000,
      contextRef: {
        bvid: "BV1old000000",
        cid: "101",
        url: "https://www.bilibili.com/video/BV1old000000/",
        title: "早期视频"
      },
      messages: [
        { role: "user" as const, content: "早期会话旧问题" },
        { role: "assistant" as const, content: "早期会话旧回答" }
      ]
    };
    const newerConv = {
      id: mustConversationId("conv-newer-kept"),
      kind: "chat" as const,
      title: "较新历史会话",
      contextKey: "video:BV1test000000|101",
      contextTitle: "测试视频",
      contextUrl: "https://www.bilibili.com/video/BV1test000000/",
      isVideoContext: true,
      createdAt: 2000,
      updatedAt: 2000,
      contextRef: {
        bvid: "BV1test000000",
        cid: "101",
        url: "https://www.bilibili.com/video/BV1test000000/",
        title: "测试视频"
      },
      messages: [
        { role: "user" as const, content: "较新问题" },
        { role: "assistant" as const, content: "较新回答" }
      ]
    };
    await saveConversationEntry(oldConv, { maxCount: 0 });
    await saveConversationEntry(newerConv, { maxCount: 0 });

    seedReadyContext();
    const chat = await lazyChat.ensureReaderChatTab();
    await chat.ensureChatTabActivated();

    const historyBtn = document.getElementById(ids.readingChatHistoryBtn) as HTMLButtonElement;
    const historyList = document.getElementById(ids.readingChatHistoryList) as HTMLElement;
    const messages = document.getElementById(ids.readingChatMessages) as HTMLElement;

    historyBtn.click();
    const openOldBtn = historyList.querySelector<HTMLButtonElement>('.chat-history-open[data-id="conv-old-active"]');
    expect(openOldBtn).not.toBeNull();
    openOldBtn!.click();

    await waitFor(() => chatSessionState.currentConversationId === "conv-old-active");
    await waitFor(() => messages.textContent?.includes("早期会话旧问题") === true);

    const pruned = await pruneConversationHistoryToLimit(1);
    expect(pruned.removedIds).toEqual(["conv-old-active"]);
    expect(pruned.keptCount).toBe(1);

    await waitFor(() => chatSessionState.currentConversationId === "");
    expect(chatSessionState.chatHistory).toEqual([]);
    expect(chatSessionState.currentContextKey).toBe(chatSessionState.liveContextKey);
    expect(messages.querySelectorAll(".chat-msg")).toHaveLength(0);
    expect(messages.textContent).not.toContain("早期会话旧问题");
    expect(historyList.querySelector('.chat-history-open[data-id="conv-old-active"]')).toBeNull();
    expect(historyList.querySelector('.chat-history-open[data-id="conv-newer-kept"]')).not.toBeNull();
  });
});
