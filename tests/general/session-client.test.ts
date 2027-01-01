// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GeneralChatView } from "../../apps/extension/src/general/panel-link.js";
import type { GeneralClientMessage } from "../../apps/extension/src/general/session-protocol.js";
import type { ChatFollowUpState } from "@biliscript/reader/chat/send-options";
import { mustConversationId } from "../helpers/brand-fixtures.js";
import { resetModuleState } from "../setup.js";

function createFakePort(autoReserve = false) {
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const posted: unknown[] = [];
  return {
    name: "biliscript-general-session",
    posted,
    postMessage: vi.fn((msg: unknown) => {
      posted.push(msg);
      const message = msg as GeneralClientMessage;
      if (autoReserve && message.action === "reserve") {
        queueMicrotask(() => messageListeners.forEach(send => send({
          type: "reserved", turnId: message.turnId, accepted: true
        })));
      }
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

function installChromeStub(options: { autoAck?: boolean; autoReserve?: boolean } = {}) {
  const connections: Array<ReturnType<typeof createFakePort>> = [];
  const sendMessage = vi.fn((message: { type?: string }, callback?: (resp: unknown) => void) => {
    callback?.(message?.type === "ensure-offscreen" ? { ok: true, ensured: true } : { ok: true });
    return undefined;
  });
  const connect = vi.fn((info: { name: string }) => {
    const port = createFakePort(options.autoReserve);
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

async function openGeneralRuntime() {
  const { connections } = installChromeStub({ autoAck: true, autoReserve: true });
  const { applyContextToMain, applyConversationIdentity, chatSessionState } = await import("@biliscript/reader/chat/chat-state");
  const { createGeneralStreamView } = await import("@biliscript/reader/chat/general-stream-view");
  const { createChatRuntime } = await import("../../apps/extension/src/chat/chat-runtime.js");
  const { createChatInputImages } = await import("@biliscript/reader/chat/chat-input-images");
  const { createChatInputTextAttachments } = await import("@biliscript/reader/chat/chat-input-attachments");
  const { initGeneralComposer, generalDraftChanged, connectGeneralComposer } = await import("../../apps/extension/src/general/composer.js");
  const input = document.createElement("textarea");
  const options = { onReject: vi.fn(), strip: null, onChange: generalDraftChanged };
  const images = createChatInputImages(options);
  const files = createChatInputTextAttachments(options);
  initGeneralComposer({ pagesChanged: vi.fn() } as never, {
    input, images, files, getQuote: () => null, setQuote: vi.fn(), notice: vi.fn(),
    getMentions: () => [], setMentions: vi.fn(), resize: vi.fn()
  } as never);
  let setPages!: GeneralChatView["setPages"];
  const id = mustConversationId("general-main-stream");
  connectGeneralComposer({
    id, windowId: 1, activeSegmentId: "old", isParallelWindow: false, currentTab: () => 1, followActiveTab: false,
    connect: panel => { setPages = panel.setPages; },
    pagesChanged: vi.fn(), segmentChanged: vi.fn(), historyChanged: vi.fn(), open: vi.fn()
  });
  applyContextToMain({ isVideoContext: false }, "general");
  applyConversationIdentity({ id, history: [
    { role: "user", content: "此前话题", segmentId: "old", createdAt: 10 },
    { role: "assistant", content: "原回答", segmentId: "old", createdAt: 20 }
  ] });
  const view = createGeneralStreamView({
    activeSegmentId: "old", parallel: false, onSegmentChanged: vi.fn(),
    onRequestReplay: () => { view.refresh(chatSessionState.chatHistory); },
    onHistoryChanged: (_cards, current) => { runtime.syncGeneralSegment(current ?? ""); }
  });
  const messages = document.createElement("div");
  const runtime = createChatRuntime({
    messages, input, generalStreamView: view,
    store: { isCurrent: current => current === id, persistCurrent: async () => {} },
    ui: {
      inputNotice: { show: vi.fn(), clear: vi.fn() }, messagesNotice: { show: vi.fn(), clear: vi.fn() },
      setStreamingUiState: vi.fn(), hideHistoryPopover: vi.fn(), removeCenteredState: vi.fn(),
      removeSuggestions: vi.fn(), showSetupBlockedState: vi.fn(), autosizeInput: vi.fn()
    },
    ensureCurrentContextForSend: async () => ({ pass: true }),
    getProviderId: () => "p", getSelectedModel: () => "m", getTimestampNavDeps: () => ({}),
    getInputImages: images.getImages, getInputAttachments: files.getAttachments,
    takeInputImages: images.takeImages, takeInputAttachments: files.takeAttachments,
    connectPort: () => { throw new Error("通用对话应复用离屏会话"); }
  });
  const binding = runtime.bindGeneralSession(1);
  await flushAsync();
  const port = connections[0];
  port.emitMessage({ type: "bound", browser: false, latest: null });
  await binding;
  const starts = () => (port.posted as GeneralClientMessage[]).filter(item => item.action === "start");
  function finish(index: number, stopped = false) {
    const { turnId } = starts()[index];
    port.emitMessage({ type: "event", turnId, event: { type: "token", data: "已回答" } });
    port.emitMessage({ type: "event", turnId, event: stopped ? { type: "stopped", reason: "用户停止" } : { type: "done" } });
  }
  return { messages, input, images, files, view, runtime, starts, finish, setPages, port, chatSessionState };
}

async function createClient(sessionId = "conv-general-test") {
  const { createGeneralSession } = await import("../../apps/extension/src/general/session.js");
  const inputNotice = { show: vi.fn(), clear: vi.fn() };
  const client = createGeneralSession({
    sessionId: mustConversationId(sessionId),
    windowId: 1,
    segmentId: "current",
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
  it("切换话题分别恢复草稿和附件，新聊天发出后不再恢复已发送内容", async () => {
    const { input, images, files, view, runtime, finish } = await openGeneralRuntime();
    const file = { name: "a.txt", mime: "text/plain", content: "abc", byteLength: 3 };
    const image = { mime: "image/png", data: "aGVsbG8=" };
    input.value = "原稿";
    images.restoreImages([image]);
    files.restoreAttachments([file]);
    runtime.startGeneralNewSegment();
    expect([input.value, images.count(), files.count()]).toEqual(["", 0, 0]);
    input.value = "新稿";
    view.selectSegment("old");
    expect(input.value).toBe("原稿");
    expect(images.getImages()).toEqual([image]);
    expect(files.getAttachments()).toEqual([file]);
    runtime.startGeneralNewSegment();
    expect(input.value).toBe("新稿");
    await runtime.sendManualTurn(input.value);
    finish(0);
    await vi.waitFor(() => expect(runtime.isTurnActive()).toBe(false));
    runtime.startGeneralNewSegment();
    expect(input.value).toBe("");
    view.selectSegment("old");
    expect(input.value).toBe("原稿");
    runtime.unbindGeneralSession();
    window.dispatchEvent(new Event("pagehide"));
  });

  it("超时自动分段后只在该段发送排队追问，暂停队列不跨段，删除后清除", async () => {
    const { input, view, runtime, starts, finish } = await openGeneralRuntime();
    const states: ChatFollowUpState[] = [];
    runtime.followUps.subscribe(state => states.push(state));
    input.value = "讲讲编译原理";
    await runtime.sendManualTurn(input.value);
    const current = view.currentId;
    expect(current).not.toBe("old");
    await runtime.sendManualTurn("编译器如何优化？");
    runtime.startGeneralNewSegment();
    expect(view.currentId).toBe(current);
    expect(starts()).toHaveLength(1);
    input.value = "草稿";
    finish(0);
    await vi.waitFor(() => expect(starts()).toHaveLength(2));
    expect(starts()[1].request).toMatchObject({ activeSegmentId: current, prompt: "编译器如何优化？" });
    expect(input.value).toBe("草稿");
    await runtime.sendManualTurn("下一个");
    finish(1, true);
    await vi.waitFor(() => expect(runtime.isTurnActive()).toBe(false));
    view.selectSegment("old");
    expect(states.at(-1)?.items).toEqual([]);
    view.selectSegment(current);
    expect(states.at(-1)).toMatchObject({ paused: true, items: [{ text: "下一个" }] });
    view.selectSegment("old");
    runtime.forgetGeneralSegment(current);
    view.selectSegment(current);
    expect([input.value, states.at(-1)?.items]).toEqual(["", []]);
    runtime.unbindGeneralSession();
    window.dispatchEvent(new Event("pagehide"));
  });

  it("编辑失败后重试仍替换原提问，保留交错话题和同名草稿", async () => {
    vi.useRealTimers();
    const { input, messages, runtime, starts, finish, view, port, chatSessionState } = await openGeneralRuntime();
    const { applyConversationIdentity } = await import("@biliscript/reader/chat/chat-state");
    const { createConversationReplay } = await import("@biliscript/reader/chat/replay");
    applyConversationIdentity({ history: [
      { role: "user", id: "q1", content: "首问", segmentId: "old" },
      { role: "assistant", id: "a1", content: "首答", segmentId: "old" },
      { role: "user", id: "q2", content: "旧提问", segmentId: "old" },
      { role: "assistant", id: "a2", content: "旧答案", segmentId: "old" },
      { role: "user", id: "q3", content: "另一话题", segmentId: "other" },
      { role: "assistant", id: "a3", content: "另一答案", segmentId: "other" }
    ] });
    const replay = createConversationReplay({
      renderer: runtime, generalStreamView: view, updateLayout() {}, clearSuggestions() {}
    });
    replay.render();
    await replay.inFlight;
    input.value = "改写提问";
    const node = messages.querySelectorAll<HTMLDivElement>(".chat-msg-user")[1]!;
    node.querySelector<HTMLButtonElement>(".chat-msg-edit-btn")!.click();
    const area = node.querySelector<HTMLTextAreaElement>(".chat-msg-edit-textarea")!;
    area.value = "改写提问";
    area.dispatchEvent(new Event("input", { bubbles: true }));
    node.querySelector<HTMLButtonElement>(".chat-msg-edit-submit-btn")!.click();
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    port.emitMessage({ type: "event", turnId: starts()[0].turnId, event: { type: "error", error: "失败" } });
    await vi.waitFor(() => expect(runtime.isTurnActive()).toBe(false));
    expect(chatSessionState.chatHistory).toHaveLength(6);
    messages.querySelector<HTMLButtonElement>(".chat-msg-retry-btn")!.click();
    await vi.waitFor(() => expect(starts()).toHaveLength(2));
    expect(starts()[1]).toMatchObject({
      view: { replaceMessageId: "q2", replaceFrom: 2 },
      request: { activeSegmentId: "old", history: [{ content: "首问" }, { content: "首答" }] }
    });
    finish(1);
    await vi.waitFor(() => expect(runtime.isTurnActive()).toBe(false));
    expect(input.value).toBe("改写提问");
    expect(chatSessionState.chatHistory.map(item => item.content)).toEqual([
      "首问", "首答", "另一话题", "另一答案", "改写提问", "已回答"
    ]);
    runtime.unbindGeneralSession();
    window.dispatchEvent(new Event("pagehide"));
  });

  it("通用主流优先追问等离屏接收后才出队，回复归入同一段", async () => {
    const { runtime, starts, finish, view, port, chatSessionState } = await openGeneralRuntime();
    const states: ChatFollowUpState[] = [];
    runtime.followUps.subscribe(state => states.push(state));
    await runtime.sendManualTurn("第一轮");
    const { turnId, request } = starts()[0];
    expect(request.supportsSteering).toBe(true);
    const segmentId = view.currentId;
    await runtime.sendManualTurn("同轮追问", undefined, true);
    const requestId = "batch";
    port.emitMessage({ type: "event", turnId, event: { type: "steer-request", requestId, expiresAt: Date.now() + 5000 } });
    await vi.waitFor(() => expect(port.posted.at(-1)).toEqual({
      action: "respond", turnId, message: { action: "steer-result", requestId, prompts: ["同轮追问"] }
    }));
    expect(states.at(-1)?.items).toMatchObject([{ text: "同轮追问" }]);
    const messages = [{ id: "extra", content: "同轮追问", createdAt: Date.now() }];
    port.emitMessage({ type: "event", turnId, event: { type: "steer-accepted", requestId, messages } });
    await vi.waitFor(() => expect(states.at(-1)?.items).toEqual([]));
    finish(0);
    await vi.waitFor(() => expect(runtime.isTurnActive()).toBe(false));
    expect(starts()).toHaveLength(1);
    expect(chatSessionState.chatHistory.slice(-3)).toMatchObject([
      { role: "user", content: "第一轮", segmentId },
      { role: "user", id: "extra", content: "同轮追问", segmentId },
      { role: "assistant", content: "已回答", segmentId }
    ]);
    runtime.unbindGeneralSession();
    window.dispatchEvent(new Event("pagehide"));
  });

  it("排队期间共享网页变化会暂停，恢复原选择后才发送", async () => {
    const { runtime, starts, finish, setPages } = await openGeneralRuntime();
    const states: ChatFollowUpState[] = [];
    runtime.followUps.subscribe(state => states.push(state));
    await runtime.sendManualTurn("第一轮");
    await runtime.sendManualTurn("排队提问");
    setPages([{ tabId: 2, title: "另一网页", origin: "https://example.com", url: "https://example.com/other" }]);
    finish(0);
    await vi.waitFor(() => expect(states.at(-1)).toMatchObject({ paused: true, items: [{ text: "排队提问" }] }));
    expect(starts()).toHaveLength(1);
    setPages([]);
    runtime.followUps.resume();
    await vi.waitFor(() => expect(starts()).toHaveLength(2));
    expect(starts()[1].request.prompt).toBe("排队提问");
    finish(1);
    await vi.waitFor(() => expect(runtime.isTurnActive()).toBe(false));
    runtime.unbindGeneralSession();
    window.dispatchEvent(new Event("pagehide"));
  });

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
      getMentions: () => [],
      notice: vi.fn()
    } as never);
    const { client } = await createClient("general-main-stream");
    const binding = client.bind();
    await flushAsync();
    connections[0].emitMessage({ type: "bound", browser: false, latest: null });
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
