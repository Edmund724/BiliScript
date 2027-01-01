// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, resetModuleState, setLocationUrl, setupEnvironment } from "../setup.js";
import { DEFAULT_PLAYER_AI_QUICK_PROMPT } from "@biliscript/core/settings/default-prompts";
import { sendMessageToTab } from "../../apps/extension/src/shared/tab-utils.js";
import type { MessageSender, SendResponse } from "../../apps/extension/src/shared/messaging-protocol.js";

vi.mock("../../apps/extension/src/shared/tab-utils.js", () => ({
  sendMessageToTab: vi.fn(async () => ({ ok: true })),
  waitForTabComplete: vi.fn(async () => true)
}));
vi.mock("../../apps/extension/src/reader/lazy-reader.js", () => ({
  ensureReaderDomain: vi.fn()
}));
vi.mock("../../apps/extension/src/reader/chat/lazy-tab.js", () => ({
  ensureReaderChatTab: vi.fn(),
  isReaderChatTabLoaded: vi.fn(() => false)
}));
vi.mock("../../apps/extension/src/ui/lazy-ui.js", () => ({
  ensureUiReady: vi.fn()
}));
vi.mock("../../apps/extension/src/ai/lazy-player-ai.js", () => ({
  loadPlayerAi: vi.fn(),
  isPlayerAiLoaded: vi.fn(() => false)
}));
vi.mock("../../apps/extension/src/bilibili/reader-url.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/bilibili/reader-url.js")>();
  return {
    ...actual,
    replaceReaderModeUrl: vi.fn()
  };
});

describe("background 半边：player-ai-quick-action 接线冒烟", () => {
  let onMessageListener: (message: unknown, sender: MessageSender, sendResponse: SendResponse) => boolean | void;

  beforeAll(async () => {
    setupEnvironment();
    vi.stubGlobal("chrome", {
      ...globalThis.chrome,
      runtime: {
        ...globalThis.chrome.runtime,
        lastError: null,
        getURL: (path: string) => `chrome-extension://test/${path}`,
        sendMessage: vi.fn(),
        getManifest: () => ({ version: "9.9.9" }),
        onInstalled: { addListener: vi.fn() },
        onMessage: { addListener: vi.fn() }
      },
      tabs: { ...globalThis.chrome.tabs, onUpdated: { addListener: vi.fn() } },
      storage: {
        ...globalThis.chrome.storage,
        local: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
        sync: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}), remove: vi.fn(async () => {}) },
        onChanged: { addListener: vi.fn(), removeListener: vi.fn() }
      }
    });
    await import("../../apps/extension/src/entry/background.js");
    onMessageListener = vi.mocked(chrome.runtime.onMessage.addListener).mock.calls[0][0];
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  beforeEach(() => {
    vi.mocked(sendMessageToTab).mockClear();
    vi.mocked(sendMessageToTab).mockImplementation(async () => ({ ok: true }));
  });

  it("接线成功路径：通过 orchestrator.triggerQuickAction 发单条带 chat 负载的 reader-enter", async () => {
    const sendResponse = vi.fn();
    const keepOpen = onMessageListener({ type: "player-ai-quick-action", tabId: 7 }, { tab: { id: 7 } }, sendResponse);

    expect(keepOpen).toBe(true);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ ok: true }));

    expect(sendMessageToTab).toHaveBeenCalledTimes(1);
    expect(sendMessageToTab).toHaveBeenCalledWith(7, {
      type: "reader-enter",
      readerUrl: "",
      chat: { prompt: DEFAULT_PLAYER_AI_QUICK_PROMPT }
    });
  });

  it("请求目标与发送者标签页不一致时同步拒收且不触达 tab", () => {
    const sendResponse = vi.fn();
    const keepOpen = onMessageListener({ type: "player-ai-quick-action", tabId: 8 }, { tab: { id: 7 } }, sendResponse);

    expect(keepOpen).toBe(false);
    expect(sendResponse).toHaveBeenCalledWith({
      ok: false,
      error: "请求目标与发送者标签页不一致，已拒绝。"
    });
    expect(sendMessageToTab).not.toHaveBeenCalled();
  });
});

type Modules = {
  dispatch: typeof import("../../apps/extension/src/entry/message-handler.js").dispatchContentScriptMessage;
  ensureReaderDomain: typeof import("../../apps/extension/src/reader/lazy-reader.js").ensureReaderDomain;
  ensureReaderChatTab: typeof import("../../apps/extension/src/reader/chat/lazy-tab.js").ensureReaderChatTab;
  ensureUiReady: typeof import("../../apps/extension/src/ui/lazy-ui.js").ensureUiReady;
  activateScriptTab: typeof import("../../apps/extension/src/reader/script-tab-activation.js").activateScriptTab;
  isReadingSubtitleBodyVisible: typeof import("@biliscript/reader/state/tab-state").isReadingSubtitleBodyVisible;
  state: typeof import("@biliscript/reader/state/page-state").state;
  transitionReaderShell: typeof import("@biliscript/reader/state/page-state").transitionReaderShell;
  ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
  uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");
};

function tabBody(ids: Modules["ids"], name: "Subtitle" | "Overview" | "Chat") {
  return document.getElementById(ids[`readingTabBody${name}`]) as HTMLElement;
}
function tabButton(ids: Modules["ids"], name: "Subtitle" | "Overview" | "Chat") {
  return document.getElementById(ids[`readingTab${name}`]) as HTMLElement;
}
function expectTabActive(
  ids: Modules["ids"],
  name: "Subtitle" | "Overview" | "Chat",
  active: boolean
) {
  expect(tabBody(ids, name).classList.contains("is-active"), `${name} body is-active`).toBe(active);
  expect(tabBody(ids, name).hasAttribute("hidden"), `${name} body hidden`).toBe(!active);
  if (name === "Chat") {
    expect(tabButton(ids, name).hidden).toBe(active);
    return;
  }
  expect(tabButton(ids, name).getAttribute("aria-pressed")).toBe(String(active));
}

describe("单命令 reader-enter（带 chat 负载）的进入事务序", () => {
  let m: Modules;

  beforeEach(async () => {
    resetModuleState();
    setLocationUrl(NORMAL_PAGE_URL);
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-reader-mode");
    document.body.removeAttribute("data-biliscript-reader-mode");

    const messageHandler = await import("../../apps/extension/src/entry/message-handler.js");
    const lazyReader = await import("../../apps/extension/src/reader/lazy-reader.js");
    const lazyChatTab = await import("../../apps/extension/src/reader/chat/lazy-tab.js");
    const lazyUi = await import("../../apps/extension/src/ui/lazy-ui.js");
    const activation = await import("../../apps/extension/src/reader/script-tab-activation.js");
    const coreState = await import("@biliscript/reader/state/page-state");
    const { ids } = await import("@biliscript/reader/shared/dom-ids");
    const readerState = await import("@biliscript/reader/state/tab-state");
    const uiRenderer = (await import("../../apps/extension/src/ui/ui-renderer.js")) as Modules["uiRenderer"];

    m = {
      dispatch: messageHandler.dispatchContentScriptMessage,
      ensureReaderDomain: lazyReader.ensureReaderDomain,
      ensureReaderChatTab: lazyChatTab.ensureReaderChatTab,
      ensureUiReady: lazyUi.ensureUiReady,
      activateScriptTab: activation.activateScriptTab,
      state: coreState.state,
      transitionReaderShell: coreState.transitionReaderShell,
      ids,
      isReadingSubtitleBodyVisible: readerState.isReadingSubtitleBodyVisible,
      uiRenderer
    };

    m.transitionReaderShell("closed");
    m.state.reader.setViewReady(false);

    uiRenderer.ensureUiReady();
    (m.ensureUiReady as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      uiRenderer.ensureUiReady();
    });

    (m.ensureReaderChatTab as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      return {
        ensureChatTabActivated: vi.fn(async () => {}),
        runQuickActionPrompt: vi.fn(async (prompt: string) => {
          await m.activateScriptTab("chat", { consumeIntent: false });
          return Boolean(prompt);
        }),
        runVideoNotePrompt: vi.fn(async () => {
          await m.activateScriptTab("chat", { consumeIntent: false });
          return true;
        }),
        closeChatSession: vi.fn()
      };
    });
  });

  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("输序（回归）：进入事务未收敛 ⇒ chat 激活排尾，事务收敛后最终停在对话 tab", async () => {
    const order: string[] = [];
    let releaseEnter: () => void = () => {};
    const enterGate = new Promise<void>((resolve) => {
      releaseEnter = resolve;
    });
    (m.ensureReaderDomain as ReturnType<typeof vi.fn>).mockResolvedValue({
      ensureReaderOverviewTab: vi.fn(),
      enterReaderMode: async () => {
        m.transitionReaderShell("open");
        order.push("enter-start");
        await enterGate;
        order.push("restore-tab");
        await m.activateScriptTab("overview", { persist: false });
      }
    });

    const sendResponse = vi.fn();
    m.dispatch({ type: "reader-enter", readerUrl: "", chat: { prompt: "总结" } }, sendResponse);

    await vi.waitFor(() => expect(order).toContain("enter-start"));
    expect(sendResponse).not.toHaveBeenCalled();
    expect(m.ensureReaderChatTab).not.toHaveBeenCalled();

    releaseEnter();
    await vi.waitFor(() => expect(order).toContain("restore-tab"));
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ ok: true }));

    await vi.waitFor(() => expectTabActive(m.ids, "Chat", true));
    expectTabActive(m.ids, "Chat", true);
    expectTabActive(m.ids, "Subtitle", false);
    expectTabActive(m.ids, "Overview", false);
    expect(m.isReadingSubtitleBodyVisible()).toBe(false);
  });

  it("无 chat 负载：纯 open 不覆盖入口事务最终定位的概览", async () => {
    (m.ensureReaderDomain as ReturnType<typeof vi.fn>).mockResolvedValue({
      ensureReaderOverviewTab: vi.fn(),
      enterReaderMode: async () => {
        m.transitionReaderShell("open");
        await m.activateScriptTab("overview", { persist: false });
      }
    });

    const sendResponse = vi.fn();
    m.dispatch({ type: "reader-enter", readerUrl: "" }, sendResponse);

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ ok: true }));
    await Promise.resolve();

    expect(m.ensureReaderChatTab).not.toHaveBeenCalled();
    expectTabActive(m.ids, "Chat", false);
    expectTabActive(m.ids, "Overview", true);
    expectTabActive(m.ids, "Subtitle", false);
    expect(m.isReadingSubtitleBodyVisible()).toBe(false);
  });

  it("chat.mode=note：无需预填 prompt，进入阅读器后直接调用 runVideoNotePrompt 并停在对话 tab", async () => {
    const runVideoNotePrompt = vi.fn(async () => {
      await m.activateScriptTab("chat", { consumeIntent: false });
      return true;
    });
    (m.ensureReaderChatTab as ReturnType<typeof vi.fn>).mockResolvedValue({
      ensureChatTabActivated: vi.fn(async () => {}),
      runQuickActionPrompt: vi.fn(async () => true),
      runVideoNotePrompt,
      closeChatSession: vi.fn()
    });
    (m.ensureReaderDomain as ReturnType<typeof vi.fn>).mockResolvedValue({
      ensureReaderOverviewTab: vi.fn(),
      enterReaderMode: async () => {
        m.transitionReaderShell("open");
        await m.activateScriptTab("overview", { persist: false });
      }
    });

    const sendResponse = vi.fn();
    m.dispatch(
      { type: "reader-enter", readerUrl: "", chat: { mode: "note", turnKind: "video-note" } },
      sendResponse
    );

    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith({ ok: true }));
    expect(runVideoNotePrompt).toHaveBeenCalledTimes(1);
    expectTabActive(m.ids, "Chat", true);
  });
});
