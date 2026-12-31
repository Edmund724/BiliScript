// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import { resetModuleState } from "../setup.js";

function createFakePort() {
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const posted: unknown[] = [];
  return {
    name: "biliscript-general-session",
    posted,
    postMessage: vi.fn((msg: unknown) => {
      posted.push(msg);
    }),
    onMessage: {
      addListener: (fn: (msg: unknown) => void) => messageListeners.add(fn),
      removeListener: (fn: (msg: unknown) => void) => messageListeners.delete(fn)
    },
    onDisconnect: {
      addListener: (fn: () => void) => disconnectListeners.add(fn),
      removeListener: (fn: () => void) => disconnectListeners.delete(fn)
    },
    disconnect: vi.fn(),
    emitMessage: (msg: unknown) => messageListeners.forEach((fn) => fn(msg)),
    emitDisconnect: () => disconnectListeners.forEach((fn) => fn())
  };
}

function installChromeStub(options: { autoAck?: boolean } = {}) {
  const connections: Array<ReturnType<typeof createFakePort>> = [];
  const sendMessage = vi.fn((message: { type?: string }, callback?: (resp: unknown) => void) => {
    callback?.(message?.type === "ensure-offscreen" ? { ok: true, ensured: true } : { ok: true });
    return undefined;
  });
  const connect = vi.fn((info: { name: string }) => {
    const port = createFakePort();
    port.name = info.name;
    connections.push(port);
    if (options.autoAck) {
      queueMicrotask(() => port.emitMessage({ __offscreenAck: true }));
    }
    return port;
  });
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    runtime: { ...globalThis.chrome.runtime, lastError: null, sendMessage, connect },
    storage: {
      ...globalThis.chrome?.storage,
      local: { set: vi.fn(async () => {}) }
    }
  });
  return { connect, connections, sendMessage };
}

async function createClient(sessionId = "conv-general-test") {
  const { createGeneralSession } = await import("../../apps/extension/src/general/session.js");
  const inputNotice = { show: vi.fn(), clear: vi.fn() };
  const client = createGeneralSession({
    sessionId: mustConversationId(sessionId),
    windowId: 1,
    messages: document.createElement("div"),
    messageArea: {
      appendUserMessage: vi.fn(),
      appendAssistantMessage: vi.fn()
    } as never,
    ui: {
      inputNotice,
      messagesNotice: { show: vi.fn(), clear: vi.fn() },
      onBrowserChange: vi.fn(),
      setStreaming: vi.fn(),
      replay: vi.fn()
    } as never,
    setStreaming: vi.fn(),
    replay: vi.fn(),
    onHistoryChange: vi.fn(),
    onBrowserChange: vi.fn()
  });
  return { client, inputNotice };
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  resetModuleState();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("GENERAL_SESSION 离屏客户端接线", () => {
  it("分段快照隔离交错追加，编辑替换后按新历史读取", async () => {
    const { appendChatHistory, applyConversationIdentity } = await import("@biliscript/reader/chat/chat-state");
    const { snapshotGeneralSegment } = await import("../../apps/extension/src/general/segment-history.js");
    const first = { role: "user" as const, segmentId: "A", content: "初始问题" };
    const parallel = { role: "user" as const, segmentId: "B", content: "并行问题" };
    const reply = { role: "assistant" as const, segmentId: "A", content: "答复" };
    const edited = { ...first, content: "重写问题" };
    applyConversationIdentity({ history: [first, parallel] });
    const snapshot = snapshotGeneralSegment("A");
    appendChatHistory(reply);
    expect(snapshotGeneralSegment("A")).toEqual([first, reply]);
    expect(snapshot).toEqual([first]);
    applyConversationIdentity({ history: [parallel, edited] });
    expect(snapshotGeneralSegment("A")).toEqual([edited]);
    expect(snapshotGeneralSegment("B")).toEqual([parallel]);
  });

  it("主流仅向离屏提交当轮问题和附件引用，保留编辑定位", async () => {
    const { connections } = installChromeStub({ autoAck: true });
    const { initGeneralComposer } = await import("../../apps/extension/src/general/composer.js");
    initGeneralComposer({ pagesChanged: vi.fn() } as never, {
      input: document.createElement("textarea"),
      images: { getImages: () => [] },
      files: { getAttachments: () => [] },
      getQuote: () => null,
      notice: vi.fn()
    } as never);
    const { client } = await createClient("general-main-stream");
    const binding = client.bind();
    await flushAsync();
    connections[0].emitMessage({ type: "bound", browser: false, draft: null, latest: null });
    await binding;
    const question = {
      role: "user" as const, id: "q", segmentId: "current", createdAt: 100, content: "查看图片",
      images: [{ mime: "image/png", data: "aGVsbG8=" }]
    };
    const turn = await client.turnPort("turn", {
      questions: [question], initialRaw: "", initialThinking: "", replaceMessageId: "old"
    }, () => { throw new Error("主流提交不应读取完整历史"); }, false);
    turn.postMessage({ action: "chat" });
    expect(connections[0].posted.at(-1)).toMatchObject({
      action: "start", view: { questions: [question], replaceMessageId: "old" },
      record: {
        conversation: { messages: [{
          id: "q", segmentId: "current", createdAt: 100,
          images: [{ mime: "image/png", idbRef: expect.any(String) }]
        }] },
        chatImages: [{ id: expect.any(String) }]
      }
    });
    client.dispose();
    window.dispatchEvent(new Event("pagehide"));
  });

  it("有状态端口 ACK 超时只报可读错误，不自动重连", async () => {
    const { connect, connections } = installChromeStub();
    const { client, inputNotice } = await createClient();

    const binding = client.bind();
    await flushAsync();
    expect(connections).toHaveLength(1);
    expect(connections[0].posted).toEqual([]);

    await vi.advanceTimersByTimeAsync(2000);
    await binding;
    await flushAsync();

    expect(connect).toHaveBeenCalledTimes(1);
    expect(connections).toHaveLength(1);
    expect(connections[0].disconnect).toHaveBeenCalledTimes(1);
    expect(inputNotice.show).toHaveBeenCalledWith(
      expect.stringContaining("有状态端口不自动重连"),
      5000
    );
  });

  it("绑定前断连同样只报可读错误，不静默重建端口", async () => {
    const { connect, connections } = installChromeStub();
    const { client, inputNotice } = await createClient();

    const binding = client.bind();
    await flushAsync();
    expect(connections).toHaveLength(1);
    connections[0].emitDisconnect();
    await binding;
    await flushAsync();

    expect(connect).toHaveBeenCalledTimes(1);
    expect(connections).toHaveLength(1);
    expect(inputNotice.show).toHaveBeenCalledWith(
      expect.stringContaining("有状态端口不自动重连"),
      5000
    );
  });
});
