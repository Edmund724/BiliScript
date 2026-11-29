// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NORMAL_PAGE_URL, READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { installChromeHost } from "../helpers/chrome-host.js";
import { installConnectPortHost, type FakeChromePort } from "../helpers/fake-chrome-port.js";
import { OFFSCREEN_CHAT_PORT_NAME } from "../../extension/chat/protocol.js";

type OnMessageListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void
) => boolean | void;

interface ChatPortPayload {
  action?: string;
  prompt?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readChatPortPayload(value: unknown): ChatPortPayload {
  if (!isRecord(value)) {
    return {};
  }
  return {
    ...(typeof value.action === "string" ? { action: value.action } : {}),
    ...(typeof value.prompt === "string" ? { prompt: value.prompt } : {})
  };
}

let messageHandler: typeof import("../../extension/entry/message-handler.js");
let coreState: typeof import("../../extension/core/state.js");
let readerState: typeof import("../../extension/reader/state.js");
let readerBus: typeof import("../../extension/reader/reader-bus.js");
let readerShell: typeof import("../../extension/reader/shell.js");
let lazyChatTab: typeof import("../../extension/reader/lazy-chat-tab.js");
let explainIntent: typeof import("../../extension/reader/explain-intent.js");

let messageListener: OnMessageListener;
let chatPorts: FakeChromePort[];
let chatPromptsSent: string[];
let pendingStyleCallback: (() => void) | null;
let holdStyleRead: boolean;

function buildStylesReply(message: unknown) {
  const styles: Record<string, string> = {};
  if (isRecord(message) && Array.isArray(message.files)) {
    for (const file of message.files) {
      if (typeof file === "string") {
        styles[file] = `/* ${file} */`;
      }
    }
  }
  return { ok: true, styles };
}

function seedReadySubtitle() {
  const { clipState } = coreState;
  clipState.setSite("bilibili");
  clipState.setBvid("BV1test000000");
  clipState.setAid("100");
  clipState.setCid("101");
  clipState.setTitle("测试视频");
  clipState.setVideoDuration(300);
  clipState.setSubtitleBody([{ from: 0, to: 10, content: "测试字幕内容" }]);
  clipState.setSubtitleFetchState("ready");
}

function mountRightAnchor() {
  const anchor = document.createElement("div");
  anchor.className = "right-container";
  document.body.appendChild(anchor);
}

beforeAll(async () => {
  const ui = await import("../../extension/ui/ui-renderer.js");
  ui.ensureUiReady();
  await Promise.all([
    import("../../extension/entry/message-handler.js"),
    import("../../extension/reader/shell.js"),
    import("../../extension/reader/index.js"),
    import("../../extension/reader/chat-tab.js")
  ]);
  document.head.innerHTML = "";
  document.body.innerHTML = "";
}, 30_000);

beforeEach(async () => {
  resetModuleState();
  setLocationUrl(NORMAL_PAGE_URL);
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  mountRightAnchor();
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("reduce"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false)
    }))
  );

  pendingStyleCallback = null;
  holdStyleRead = false;
  chatPorts = [];
  chatPromptsSent = [];

  const onMessageListeners: OnMessageListener[] = [];
  installChromeHost({
    runtime: {
      lastError: null,
      getURL: (path: string) => `chrome-extension://test/${path}`,
      getManifest: () => ({ version: "0.0.0" }),
      onMessage: {
        addListener: (listener: OnMessageListener) => {
          onMessageListeners.push(listener);
        },
        removeListener: vi.fn()
      },
      sendMessage: vi.fn((message: unknown, callback?: (response: unknown) => void) => {
        const msgType = isRecord(message) && typeof message.type === "string" ? message.type : "";
        if (msgType === "content-style-insert") {
          const reply = { ok: true };
          if (holdStyleRead) {
            pendingStyleCallback = () => callback?.(reply);
            return undefined;
          }
          callback?.(reply);
          return undefined;
        }
        if (msgType === "content-style-read") {
          callback?.(buildStylesReply(message));
          return undefined;
        }
        if (msgType === "ai-providers-list") {
          callback?.({
            ok: true,
            providers: [
              {
                id: "p1",
                name: "Test AI",
                type: "openai",
                model: "gpt-test",
                enabled: true,
                hasSavedKey: true
              }
            ]
          });
          return undefined;
        }
        if (msgType === "get-settings") {
          callback?.({ ok: true, settings: {} });
          return undefined;
        }
        if (msgType === "subtitle-cache") {
          callback?.({ handled: false });
          return undefined;
        }
        if (msgType === "ensure-offscreen-chat" || msgType === "save-settings") {
          callback?.({ ok: true });
          return undefined;
        }
        if (msgType === "fetch-json") {
          callback?.({ ok: true, data: { code: 0, data: { replies: [] } } });
          return undefined;
        }
        callback?.({ ok: true });
        return undefined;
      })
    }
  });

  installConnectPortHost((port, info) => {
    if (info.name !== OFFSCREEN_CHAT_PORT_NAME) {
      return;
    }
    chatPorts.push(port);
    port.postMessage.mockImplementation((msg: unknown) => {
      port.posted.push(msg);
      const payload = readChatPortPayload(msg);
      if (payload.action === "chat" && payload.prompt) {
        chatPromptsSent.push(payload.prompt);
        queueMicrotask(() => {
          port.emitMessage({ type: "done" });
        });
      }
    });
  });

  [
    coreState,
    readerState,
    readerBus,
    readerShell,
    lazyChatTab,
    explainIntent,
    messageHandler
  ] = await Promise.all([
    import("../../extension/core/state.js"),
    import("../../extension/reader/state.js"),
    import("../../extension/reader/reader-bus.js"),
    import("../../extension/reader/shell.js"),
    import("../../extension/reader/lazy-chat-tab.js"),
    import("../../extension/reader/explain-intent.js"),
    import("../../extension/entry/message-handler.js")
  ]);

  seedReadySubtitle();
  messageHandler.bindRuntimeEvents();
  messageListener = onMessageListeners[0];
});

afterEach(async () => {
  readerBus?.setLiveCompanionStopHandler(null);
  explainIntent?.clearPendingExplainIntent();
  try {
    await readerShell?.exitReaderShell();
  } catch {
  }
  document.documentElement.removeAttribute("data-biliscript-reader-mode");
  document.body.removeAttribute("data-biliscript-reader-mode");
  document.head.innerHTML = "";
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function sendMessageAndAwaitReply(message: unknown): {
  keepOpen: boolean | void;
  sendResponse: ReturnType<typeof vi.fn>;
  replied: Promise<unknown>;
} {
  let resolveReply: (response: unknown) => void = () => {};
  const replied = new Promise<unknown>((resolve) => {
    resolveReply = resolve;
  });
  const sendResponse = vi.fn((response?: unknown) => {
    resolveReply(response);
  });
  const keepOpen = messageListener(message, {}, sendResponse);
  return { keepOpen, sendResponse, replied };
}

describe("reader-enter + chat 负载：打开阅读模式并激活对话 tab（单命令）", () => {
  it("reader 未开：先 enterReaderMode，再带 prompt 走 runQuickActionPrompt", async () => {
    const { keepOpen, sendResponse, replied } = sendMessageAndAwaitReply({
      type: "reader-enter",
      readerUrl: READER_MODE_URL,
      chat: { prompt: "总结" }
    });

    expect(keepOpen).toBe(true);
    expect(await replied).toEqual({ ok: true });
    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(readerState.getReaderActiveScriptTab()).toBe("chat");
    expect(lazyChatTab.isReaderChatTabLoaded()).toBe(true);
    expect(chatPromptsSent).toEqual(["总结"]);
  });

  it("reader 已开：不重复 enterReaderMode，无 prompt 只激活对话 tab（consumeIntent:false）", async () => {
    await readerShell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(readerState.getReaderActiveScriptTab()).toBe("subtitle");

    explainIntent.setPendingExplainIntent({
      content: "待解释片段",
      from: 10,
      createdAt: Date.now()
    });

    const setViewReadySpy = vi.spyOn(coreState.state.reader, "setViewReady");
    const replaceStateSpy = vi.spyOn(history, "replaceState");
    const { replied } = sendMessageAndAwaitReply({ type: "reader-enter", chat: {} });

    expect(await replied).toEqual({ ok: true });

    expect(readerState.getReaderActiveScriptTab()).toBe("chat");
    expect(lazyChatTab.isReaderChatTabLoaded()).toBe(true);
    expect(setViewReadySpy).not.toHaveBeenCalled();
    expect(replaceStateSpy).not.toHaveBeenCalled();
    expect(chatPromptsSent).toEqual([]);

    const chat = await lazyChatTab.ensureReaderChatTab();
    await chat.ensureChatTabActivated({ consumeIntent: true });
    expect(chatPromptsSent).toHaveLength(1);
    expect(chatPromptsSent[0]).toContain("待解释片段");
  });

  it("无 chat 负载：纯 open 意图，零对话激活", async () => {
    const { replied } = sendMessageAndAwaitReply({ type: "reader-enter", readerUrl: READER_MODE_URL });

    expect(await replied).toEqual({ ok: true });
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(readerState.getReaderActiveScriptTab()).toBe("subtitle");
    expect(lazyChatTab.isReaderChatTabLoaded()).toBe(false);
    expect(chatPorts).toHaveLength(0);
  });

  it("完成语义：进入事务未完成时不回 ok，完成后才回成功", async () => {
    holdStyleRead = true;

    const { sendResponse, replied } = sendMessageAndAwaitReply({
      type: "reader-enter",
      readerUrl: "",
      chat: { prompt: "总结" }
    });

    await vi.waitFor(() => expect(pendingStyleCallback).not.toBeNull());
    expect(coreState.getReaderShellState()).toBe("entering");
    expect(sendResponse).not.toHaveBeenCalled();

    holdStyleRead = false;
    pendingStyleCallback?.();
    expect(await replied).toEqual({ ok: true });
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(chatPromptsSent).toEqual(["总结"]);
  });
});

describe("空 readerUrl 兜底：视图未开时用当前地址构造阅读 URL", () => {
  it("reader-enter：空 readerUrl 且视图未开 → 兜底改写 + 翻门控属性 + enterReaderMode", async () => {
    const { replied } = sendMessageAndAwaitReply({ type: "reader-enter", readerUrl: "" });

    expect(await replied).toEqual({ ok: true });
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(location.href).toBe(READER_MODE_URL);
    expect(document.documentElement.getAttribute("data-biliscript-reader-mode")).toBe("1");
    expect(document.body.getAttribute("data-biliscript-reader-mode")).toBe("1");
  });

  it("reader-enter：空 readerUrl 且视图已开 → 保持纯聚焦语义，不改写 URL", async () => {
    await readerShell.enterReaderShell({ readerUrl: READER_MODE_URL, intent: "open" });
    setLocationUrl(NORMAL_PAGE_URL);
    const replaceStateSpy = vi.spyOn(history, "replaceState");

    const { replied } = sendMessageAndAwaitReply({ type: "reader-enter", readerUrl: "" });
    expect(await replied).toEqual({ ok: true });

    expect(replaceStateSpy).not.toHaveBeenCalled();
    expect(location.href).toBe(NORMAL_PAGE_URL);
    expect(readerState.isReaderViewOpen()).toBe(true);
  });

  it("reader-enter + chat：空 readerUrl 且视图未开 → 兜底改写后 enterReaderMode + runQuickActionPrompt", async () => {
    const { replied } = sendMessageAndAwaitReply({
      type: "reader-enter",
      readerUrl: "",
      chat: { prompt: "总结" }
    });

    expect(await replied).toEqual({ ok: true });
    expect(readerState.isReaderViewOpen()).toBe(true);
    expect(location.href).toBe(READER_MODE_URL);
    expect(document.documentElement.getAttribute("data-biliscript-reader-mode")).toBe("1");
    expect(chatPromptsSent).toEqual(["总结"]);
  });
});

describe("live-session-takeover 跨标签页接管伴看停止", () => {
  it("仅经 reader-bus 通知当前页伴看停止，不触碰或装载对话 tab", () => {
    const companionStop = vi.fn();
    readerBus.setLiveCompanionStopHandler(companionStop);

    const sendResponse = vi.fn();
    const keepOpen = messageListener({ type: "live-session-takeover" }, {}, sendResponse);
    expect(keepOpen).toBe(false);

    expect(sendResponse).toHaveBeenCalledWith({ ok: true });
    expect(companionStop).toHaveBeenCalledWith("takeover");
    expect(lazyChatTab.isReaderChatTabLoaded()).toBe(false);
    expect(chatPorts).toHaveLength(0);
  });
});
