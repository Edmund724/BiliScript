import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { installMinimalChromeHost, type MinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import type {
  CreateAsrDecodeHandlerDeps,
  createAsrDecodeHandler
} from "../../apps/extension/src/entry/offscreen-asr.js";
import type { captureAgentBridgeFrames } from "../../apps/extension/src/agent-bridge/offscreen-frame-runtime.js";
import type { runAgentBridgeOffscreenAsr } from "../../apps/extension/src/agent-bridge/offscreen-asr.js";
import type { AgentBridgeFramesResult } from "../../apps/extension/src/agent-bridge/protocol.js";
import {
  DEFAULT_HEAVY_IDLE_GRACE_MS,
  DEFAULT_LIGHT_TAB_CHECK_DELAY_MS
} from "../../apps/extension/src/entry/offscreen-lifecycle.js";
import { OFFSCREEN_PORT_ACK_FRAME } from "../../apps/extension/src/core/offscreen-port-protocol.js";

const {
  createAsrDecodeHandlerMock,
  captureAgentBridgeFramesMock,
  runAgentBridgeOffscreenAsrMock
} = vi.hoisted(() => ({
  createAsrDecodeHandlerMock: vi.fn<typeof createAsrDecodeHandler>(),
  captureAgentBridgeFramesMock: vi.fn<typeof captureAgentBridgeFrames>(),
  runAgentBridgeOffscreenAsrMock: vi.fn<typeof runAgentBridgeOffscreenAsr>()
}));

vi.mock("../../apps/extension/src/entry/offscreen-asr.js", () => ({
  createAsrDecodeHandler: createAsrDecodeHandlerMock,
  createAsrProbeHandler: vi.fn(),
  handleDictation: vi.fn()
}));

vi.mock("../../apps/extension/src/agent-bridge/offscreen-frame-runtime.js", () => ({
  captureAgentBridgeFrames: captureAgentBridgeFramesMock
}));

vi.mock("../../apps/extension/src/agent-bridge/offscreen-asr.js", () => ({
  runAgentBridgeOffscreenAsr: runAgentBridgeOffscreenAsrMock
}));

type OnMessageListener = (
  message: unknown,
  sender?: chrome.runtime.MessageSender,
  sendResponse?: chrome.runtime.SendMessageCallback
) => void;

let host: MinimalChromeHost;
let onMessageListeners: OnMessageListener[];
let fetchMock: ReturnType<typeof vi.fn>;

function installRuntimeExtras() {
  const runtime = chrome.runtime as unknown as Record<string, unknown>;
  runtime.lastError = null;
  runtime.onMessage = {
    addListener: (fn: OnMessageListener) => onMessageListeners.push(fn),
    removeListener: vi.fn(),
    hasListener: vi.fn()
  };
}

function stubOffscreenEnv() {
  onMessageListeners = [];
  host = installMinimalChromeHost({
    onConnect: true,
    replyStyle: "both",
    replies: {
      "get-debug-log-gate": { ok: true },
      "offscreen-request-close": { ok: true },
      "check-provider-origin": { granted: true, status: "granted" }
    }
  });
  installRuntimeExtras();
}

async function importOffscreen() {
  vi.resetModules();
  resetModuleState();
  stubOffscreenEnv();
  return import("../../apps/extension/src/entry/offscreen.js");
}

function makePort(name: string) {
  const listeners: { message: Array<(msg: unknown) => void>; disconnect: Array<() => void> } = {
    message: [],
    disconnect: []
  };
  return {
    port: {
      name,
      sender: { id: chrome.runtime.id },
      onMessage: {
        addListener: (fn: (msg: unknown) => void) => listeners.message.push(fn),
        removeListener: () => {}
      },
      onDisconnect: {
        addListener: (fn: () => void) => listeners.disconnect.push(fn),
        removeListener: () => {}
      },
      postMessage: vi.fn(),
      disconnect: vi.fn()
    },
    send: (msg: unknown) => listeners.message.forEach((fn) => fn(msg)),
    fireDisconnect: () => listeners.disconnect.forEach((fn) => fn())
  };
}

function closeRequests() {
  return host.sendMessage.mock.calls
    .map(([message]) => message as { type?: string } & Record<string, unknown>)
    .filter((message) => message?.type === "offscreen-request-close");
}

function bodyStream(chunks: string[]) {
  const parts = chunks.map((chunk) => new TextEncoder().encode(chunk));
  let index = 0;
  return {
    getReader: () => ({
      read: async () =>
        index < parts.length ? { value: parts[index++], done: false } : { value: undefined, done: true }
    })
  };
}

function armTerminalEcho() {
  createAsrDecodeHandlerMock.mockImplementation(({ onTaskTerminal }) => {
    return async (_task, port) => {
      onTaskTerminal(port);
    };
  });
}

beforeEach(() => {
  createAsrDecodeHandlerMock.mockReset();
  captureAgentBridgeFramesMock.mockReset();
  runAgentBridgeOffscreenAsrMock.mockReset();
  fetchMock = vi.fn(async () => ({ status: 200, body: bodyStream(["ok"]) }));
  vi.stubGlobal("fetch", fetchMock);
});

describe("offscreen 概览代发端口", () => {
  it("provider-http-offscreen 请求在 offscreen 里 fetch 并按「响应头 → 分片 → done」回吐", async () => {
    await importOffscreen();
    const session = makePort("provider-http-offscreen");
    host.onConnectListeners[0](session.port);

    session.send({
      action: "provider-http",
      url: "https://api-inference.modelscope.cn/v1/messages",
      method: "POST",
      headers: { "x-api-key": "sk-1", "anthropic-version": "2023-06-01" },
      body: '{"model":"m"}'
    });

    await vi.waitFor(() => expect(session.port.postMessage).toHaveBeenCalledTimes(5));
    expect(session.port.postMessage.mock.calls.map(([message]) => message)).toEqual([
      OFFSCREEN_PORT_ACK_FRAME,
      { ok: true, accepted: true },
      { ok: true, status: 200 },
      { ok: true, status: 200, chunk: "ok" },
      { ok: true, status: 200, done: true }
    ]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api-inference.modelscope.cn/v1/messages");
    expect(init.method).toBe("POST");
    expect(init.headers["x-api-key"]).toBe("sk-1");
    expect(init.body).toBe('{"model":"m"}');
  });

  it("代发在飞期间 ASR 终态不自关文档（回执通道不得被关闭吞掉）", async () => {
    armTerminalEcho();
    fetchMock.mockImplementation(() => new Promise(() => {}));
    await importOffscreen();

    const relay = makePort("provider-http-offscreen");
    host.onConnectListeners[0](relay.port);
    relay.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const asr = makePort("asr-decode");
    host.onConnectListeners[0](asr.port);
    asr.send({ action: "asr-decode", task: { audioUrl: "https://x/a.m4s" } });

    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(closeRequests()).toEqual([]);
  });

  it("代发端口断开后，纯在线 ASR 终态走轻量关站校验而不触发 4 秒激进回收", async () => {
    armTerminalEcho();
    fetchMock.mockImplementation(() => new Promise(() => {}));
    await importOffscreen();
    vi.useFakeTimers();
    try {
      const relay = makePort("provider-http-offscreen");
      host.onConnectListeners[0](relay.port);
      relay.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      relay.fireDisconnect();

      const asr = makePort("asr-decode");
      host.onConnectListeners[0](asr.port);
      asr.send({ action: "asr-decode", task: { audioUrl: "https://x/a.m4s" } });
      await vi.advanceTimersByTimeAsync(0);

      expect(closeRequests()).toEqual([]);
      await vi.advanceTimersByTimeAsync(DEFAULT_HEAVY_IDLE_GRACE_MS);
      expect(closeRequests()).toHaveLength(1);
      expect(closeRequests()[0]).toMatchObject({
        reason: "no-bilibili-tabs",
        onlyIfNoBilibiliTabs: true
      });
      expect(closeRequests()[0]).not.toMatchObject({ reason: "asr-idle" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("代发端口断连即 abort 在飞 fetch（挂起请求不留在文档里）", async () => {
    let seenSignal: AbortSignal | undefined;
    fetchMock.mockImplementation(
      (_url: unknown, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          seenSignal = init.signal!;
          init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
        })
    );
    await importOffscreen();

    const relay = makePort("provider-http-offscreen");
    host.onConnectListeners[0](relay.port);
    relay.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.waitFor(() => expect(seenSignal).toBeTruthy());

    relay.fireDisconnect();

    expect(seenSignal!.aborted).toBe(true);
    expect(relay.port.postMessage.mock.calls.map(([message]) => message)).toEqual([
      OFFSCREEN_PORT_ACK_FRAME,
      { ok: true, accepted: true }
    ]);
  });

  it("后台截帧在飞期间 ASR 终态不自关文档，截帧成功后记录重型并在短宽限窗口到期才触发自关", async () => {
    armTerminalEcho();
    const captured: AgentBridgeFramesResult = {
      bvid: "BV1",
      cid: "1",
      frames: [{ data: "AAAA", targetTime: 5, currentTime: 5 }]
    };
    let resolveCapture!: (value: AgentBridgeFramesResult) => void;
    captureAgentBridgeFramesMock.mockImplementation(
      () => new Promise((resolve) => {
        resolveCapture = resolve;
      })
    );
    await importOffscreen();
    vi.useFakeTimers();
    try {
      const frameReply = vi.fn();
      onMessageListeners.forEach((fn) =>
        fn({ type: "agent-bridge-offscreen-frame", bvid: "BV1", cid: "1", targetTime: 5 }, {}, frameReply)
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(captureAgentBridgeFramesMock).toHaveBeenCalledTimes(1);

      const asr = makePort("asr-decode");
      host.onConnectListeners[0](asr.port);
      asr.send({ action: "asr-decode", task: { audioUrl: "https://x/a.m4s" } });
      await vi.advanceTimersByTimeAsync(DEFAULT_HEAVY_IDLE_GRACE_MS * 2);

      expect(closeRequests()).toEqual([]);

      resolveCapture(captured);
      await vi.advanceTimersByTimeAsync(0);
      expect(frameReply).toHaveBeenCalledWith({ ok: true, result: captured });
      expect(closeRequests()).toEqual([]);

      await vi.advanceTimersByTimeAsync(DEFAULT_HEAVY_IDLE_GRACE_MS);
      expect(closeRequests()).toHaveLength(1);
      expect(closeRequests()[0]).toMatchObject({ reason: "asr-idle" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("后台截帧抛错时不记录重型，按轻量策略回收", async () => {
    captureAgentBridgeFramesMock.mockRejectedValue(
      Object.assign(new Error("参数错误"), { code: "INVALID_URL" })
    );
    await importOffscreen();
    vi.useFakeTimers();
    try {
      const frameReply = vi.fn();
      onMessageListeners.forEach((fn) =>
        fn({ type: "agent-bridge-offscreen-frame", bvid: "BV1", cid: "1", targetTime: 5 }, {}, frameReply)
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(frameReply).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false, error: expect.stringContaining("参数错误") })
      );

      await vi.advanceTimersByTimeAsync(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
      expect(closeRequests()).toHaveLength(1);
      expect(closeRequests()[0]).toMatchObject({
        reason: "no-bilibili-tabs",
        onlyIfNoBilibiliTabs: true
      });
      await vi.advanceTimersByTimeAsync(DEFAULT_HEAVY_IDLE_GRACE_MS);
      expect(closeRequests()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("后台截帧成功返回但未捕获到帧时不记录重型，按轻量策略回收", async () => {
    captureAgentBridgeFramesMock.mockResolvedValue({ bvid: "BV1", cid: "1", frames: [] });
    await importOffscreen();
    vi.useFakeTimers();
    try {
      const frameReply = vi.fn();
      onMessageListeners.forEach((fn) =>
        fn({ type: "agent-bridge-offscreen-frame", bvid: "BV1", cid: "1", targetTime: 5 }, {}, frameReply)
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(frameReply).toHaveBeenCalledWith({
        ok: true,
        result: { bvid: "BV1", cid: "1", frames: [] }
      });

      await vi.advanceTimersByTimeAsync(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
      expect(closeRequests()).toHaveLength(1);
      expect(closeRequests()[0]).toMatchObject({
        reason: "no-bilibili-tabs",
        onlyIfNoBilibiliTabs: true
      });
      await vi.advanceTimersByTimeAsync(DEFAULT_HEAVY_IDLE_GRACE_MS);
      expect(closeRequests()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("agent-bridge 离屏 ASR 未创建本地解码器即失败时不记录重型，按轻量策略回收", async () => {
    runAgentBridgeOffscreenAsrMock.mockRejectedValue(new Error("preview only"));
    await importOffscreen();
    vi.useFakeTimers();
    try {
      const asrReply = vi.fn();
      onMessageListeners.forEach((fn) =>
        fn(
          {
            type: "agent-bridge-offscreen-asr",
            bvid: "BV1",
            cid: "1",
            trigger: "manual"
          },
          {},
          asrReply
        )
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(asrReply).toHaveBeenCalledWith(expect.objectContaining({ ok: false, error: "preview only" }));

      await vi.advanceTimersByTimeAsync(DEFAULT_LIGHT_TAB_CHECK_DELAY_MS);
      expect(closeRequests()).toHaveLength(1);
      expect(closeRequests()[0]).toMatchObject({
        reason: "no-bilibili-tabs",
        onlyIfNoBilibiliTabs: true
      });
      await vi.advanceTimersByTimeAsync(DEFAULT_HEAVY_IDLE_GRACE_MS);
      expect(closeRequests()).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("agent-bridge 离屏 ASR 经解码处理器真正创建本地解码器时通知重型驻留", async () => {
    createAsrDecodeHandlerMock.mockImplementation((deps) => {
      return async () => {
        deps.onLocalMediaDecode?.();
      };
    });
    runAgentBridgeOffscreenAsrMock.mockImplementation(async (_input, decode) => {
      await decode({ sourceMode: "url", audioUrl: "https://x/a.m4s" }, {} as never);
      return [];
    });
    await importOffscreen();
    vi.useFakeTimers();
    try {
      const asrReply = vi.fn();
      onMessageListeners.forEach((fn) =>
        fn(
          {
            type: "agent-bridge-offscreen-asr",
            bvid: "BV1",
            cid: "1",
            trigger: "manual"
          },
          {},
          asrReply
        )
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(asrReply).toHaveBeenCalledWith({ ok: true, items: [] });

      await vi.advanceTimersByTimeAsync(DEFAULT_HEAVY_IDLE_GRACE_MS - 1);
      expect(closeRequests()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(closeRequests()).toHaveLength(1);
      expect(closeRequests()[0]).toMatchObject({ reason: "asr-idle" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("主 ASR 解码处理器在真正创建本地解码器时通知重型驻留", async () => {
    let capturedDeps: CreateAsrDecodeHandlerDeps | null = null;
    createAsrDecodeHandlerMock.mockImplementation((deps) => {
      capturedDeps = deps;
      return async (_task, port) => {
        deps.onLocalMediaDecode?.();
        deps.onTaskTerminal(port);
      };
    });
    await importOffscreen();
    vi.useFakeTimers();
    try {
      const asr = makePort("asr-decode");
      host.onConnectListeners[0](asr.port);
      asr.send({ action: "asr-decode", task: { audioUrl: "https://x/a.m4s" } });
      await vi.advanceTimersByTimeAsync(0);
      expect(capturedDeps?.onLocalMediaDecode).toBeTypeOf("function");

      await vi.advanceTimersByTimeAsync(DEFAULT_HEAVY_IDLE_GRACE_MS - 1);
      expect(closeRequests()).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      expect(closeRequests()).toHaveLength(1);
      expect(closeRequests()[0]).toMatchObject({ reason: "asr-idle" });
    } finally {
      vi.useRealTimers();
    }
  });
});
