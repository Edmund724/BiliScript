import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import type { TtsRequest } from "@biliscript/core/shared/tts";
import { resetModuleState } from "../setup.js";

function createFakePort() {
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const posted: unknown[] = [];
  return {
    name: "tts-sambert-offscreen",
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

function installChromeStub(options: { autoAck?: (index: number) => boolean } = {}) {
  const connections: Array<ReturnType<typeof createFakePort>> = [];
  const ruleCalls: Array<{ removeRuleIds?: number[]; addRules?: unknown[] }> = [];
  const updateSessionRules = vi.fn(async (operation: { removeRuleIds?: number[]; addRules?: unknown[] }) => {
    ruleCalls.push(operation);
  });
  let documentOpen = false;
  const createDocument = vi.fn(async () => {
    documentOpen = true;
  });
  const closeDocument = vi.fn(async () => {
    documentOpen = false;
  });
  const getContexts = vi.fn(async () =>
    documentOpen ? [{ contextType: "OFFSCREEN_DOCUMENT" }] : []
  );
  const connect = vi.fn((info: { name: string }) => {
    const port = createFakePort();
    port.name = info.name;
    const index = connections.length;
    connections.push(port);
    if (options.autoAck?.(index) ?? true) {
      queueMicrotask(() => port.emitMessage({ __offscreenAck: true }));
    }
    return port;
  });
  const getURL = vi.fn((path: string) => `chrome-extension://test/${path.replace(/^\//, "")}`);
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    runtime: {
      ...globalThis.chrome?.runtime,
      lastError: null,
      getURL,
      getContexts,
      connect,
      sendMessage: vi.fn()
    },
    offscreen: { createDocument, closeDocument },
    declarativeNetRequest: { updateSessionRules }
  });
  return { connect, connections, ruleCalls, updateSessionRules, createDocument, closeDocument };
}

const REQUEST: TtsRequest = {
  url: "wss://dashscope.example/ws",
  headers: { Authorization: "Bearer test-key" },
  body: JSON.stringify({ text: "你好" }),
  format: "sambert",
  speedApplied: false
};
const AUDIO = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 65, 86, 69]);

beforeEach(() => {
  resetModuleState();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function loadClient() {
  return import("../../apps/extension/src/tts/sambert.js");
}

describe("SAM_BERT 离屏客户端接线", () => {
  it("保留 ensure、DNR 规则与 open/正文协议，ACK 帧不触发业务失败", async () => {
    const { connections, ruleCalls, createDocument, closeDocument } = installChromeStub();
    const { requestSambert } = await loadClient();
    const promise = requestSambert(REQUEST, new AbortController().signal);

    await vi.waitFor(() => expect(connections).toHaveLength(1));
    await vi.waitFor(() => expect(connections[0].posted).toEqual([{ url: REQUEST.url }]));
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(closeDocument).not.toHaveBeenCalled();
    expect(ruleCalls[0]?.addRules).toHaveLength(1);

    connections[0].emitMessage({ __offscreenAck: true });
    connections[0].emitMessage({ open: true });
    await vi.waitFor(() => expect(connections[0].posted).toEqual([{ url: REQUEST.url }, { body: REQUEST.body }]));
    expect(ruleCalls.some((call) => call.removeRuleIds?.length && !call.addRules)).toBe(true);

    connections[0].emitMessage({ audio: bytesToBase64(AUDIO) });
    await expect(promise).resolves.toEqual(AUDIO);
    expect(connections[0].disconnect).toHaveBeenCalledTimes(1);
  });

  it("幂等端口 ACK 前断连时重连一次后继续业务协议", async () => {
    const { connections, createDocument, closeDocument } = installChromeStub({ autoAck: (index) => index > 0 });
    const { requestSambert } = await loadClient();
    const promise = requestSambert(REQUEST, new AbortController().signal);

    await vi.waitFor(() => expect(connections).toHaveLength(1));
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(connections[0].posted).toEqual([]);
    connections[0].emitDisconnect();

    await vi.waitFor(() => expect(connections).toHaveLength(2));
    await vi.waitFor(() => expect(connections[1].posted).toEqual([{ url: REQUEST.url }]));
    expect(closeDocument).toHaveBeenCalledTimes(1);
    expect(createDocument).toHaveBeenCalledTimes(2);
    connections[1].emitMessage({ open: true });
    await vi.waitFor(() => expect(connections[1].posted).toEqual([{ url: REQUEST.url }, { body: REQUEST.body }]));
    connections[1].emitMessage({ audio: bytesToBase64(AUDIO) });

    await expect(promise).resolves.toEqual(AUDIO);
    expect(connections[0].posted).toEqual([]);
    expect(connections[1].disconnect).toHaveBeenCalledTimes(1);
  });

  it("业务响应超时仍保留 25 秒语义，而不是连接器 2 秒活性确认", async () => {
    vi.useFakeTimers();
    const { connections } = installChromeStub();
    const { requestSambert } = await loadClient();
    const promise = requestSambert(REQUEST, new AbortController().signal);
    const rejection = promise.catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(0);
    expect(connections).toHaveLength(1);
    expect(connections[0].posted).toEqual([{ url: REQUEST.url }]);

    await vi.advanceTimersByTimeAsync(24_999);
    let settled = false;
    void rejection.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(rejection).resolves.toMatchObject({
      message: "百炼朗读连接超时，请检查网络或切换为系统朗读。"
    });
  });
});
