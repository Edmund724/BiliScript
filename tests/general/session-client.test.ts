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

async function createClient() {
  const { createGeneralSession } = await import("../../apps/extension/src/general/session.js");
  const inputNotice = { show: vi.fn(), clear: vi.fn() };
  const client = createGeneralSession({
    sessionId: mustConversationId("conv-general-test"),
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
