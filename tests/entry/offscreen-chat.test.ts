import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isRecord } from "@biliscript/core/shared/record";
import { registerDebugGate } from "@biliscript/core/shared/logging";
import type { ChatSteerRequestEvent } from "@biliscript/core/ai/chat-protocol";
import type { ChatEventSink, RunLadderChatArgs, RunLadderChatDeps } from "../../apps/extension/src/ai/ladder.js";
import {
  HOST_INVALID_ORIGIN_HINT,
  HOST_IPC_ERROR_HINT,
  HOST_PERMISSION_HINT
} from "../../apps/extension/src/core/host-permissions.js";
import { attachOffscreenChatPort, type AttachOffscreenChatPortDeps } from "../../apps/extension/src/entry/offscreen-chat-port.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import { clearSharedMemoryDbsForTests } from "../../apps/extension/src/subtitle/idb-leaf.js";
import {
  SEARCH_COOLDOWN_NOTICE,
  SEARCH_NOT_CONFIGURED_NOTICE
} from "../../apps/extension/src/search/search-runtime.js";
import {
  installMinimalChromeHost,
  type MinimalChromeHost,
  type RuntimeReplies
} from "../helpers/chrome-runtime-host.js";
import { GENERAL_SESSION_PORT } from "../../apps/extension/src/general/session-protocol.js";
import { setupEnvironment } from "../setup.js";
import { createSubtitleCacheReply } from "../helpers/subtitle-cache-rpc.js";

const runLadderChatMock = vi.fn();

function defaultProviderReply() {
  return {
    ok: true,
    provider: {
      id: "p1",
      name: "测试平台",
      baseUrl: "https://api.example.com/v1",
      model: "m1",
      enabled: true,
      requiresKey: false,
      hasSavedKey: true
    },
    apiKey: "test-key"
  };
}

function installChatHost(replies: RuntimeReplies, { offscreen = true }: { offscreen?: boolean } = {}): MinimalChromeHost {
  setupEnvironment();
  return installMinimalChromeHost({
    preserveExisting: true,
    onConnect: true,
    ...(offscreen ? { offscreen: true } : {}),
    replies: {
      "check-provider-origin": { ok: true, granted: true, status: "granted" },
      ...replies
    }
  });
}

function makeChatPort(onPost?: (data: unknown) => void) {
  const listeners: { message: Array<(message: unknown) => unknown>; disconnect: Array<() => void> } = {
    message: [],
    disconnect: []
  };
  const postedMessages: unknown[] = [];
  let disconnected = false;
  const port = {
    name: "offscreen-chat",
    sender: { id: chrome.runtime.id },
    onMessage: {
      addListener: (fn: (message: unknown) => unknown) => listeners.message.push(fn),
      removeListener: (_fn: (message: unknown) => unknown) => {}
    },
    onDisconnect: {
      addListener: (fn: () => void) => listeners.disconnect.push(fn),
      removeListener: (_fn: () => void) => {}
    },
    postMessage: vi.fn((data: unknown) => {
      if (disconnected) {
        throw new Error("Attempting to use a disconnected port object");
      }
      postedMessages.push(data);
      onPost?.(data);
    }),
    disconnect: vi.fn()
  };
  return {
    port,
    listeners,
    postedMessages,
    send: (msg: unknown) => listeners.message[0]?.(msg),
    fireDisconnect: () => {
      disconnected = true;
      for (const fn of listeners.disconnect) fn();
    }
  };
}

function attachDirectPort(
  depsOverride: Partial<AttachOffscreenChatPortDeps> = {}
) {
  const session = makeChatPort();
  const subtitleSlot = depsOverride.subtitleSlot ?? createSubtitleBodySlot();
  attachOffscreenChatPort(session.port as unknown as chrome.runtime.Port, {
    subtitleSlot,
    loadLadder: async () => runLadderChatMock as unknown as typeof import("../../apps/extension/src/ai/ladder.js").runLadderChat,
    ...depsOverride
  });
  return { ...session, subtitleSlot };
}

function sseData(delta: { reasoning_content?: unknown; content?: unknown; tool_calls?: unknown }) {
  return `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
}

function sseResponse(chunks: string[]) {
  const encoder = new TextEncoder();
  let i = 0;
  return {
    ok: true,
    status: 200,
    body: {
      getReader() {
        return {
          async read() {
            if (i < chunks.length) {
              return { value: encoder.encode(chunks[i++]), done: false };
            }
            return { done: true };
          }
        };
      }
    }
  };
}

type FetchImpl = (...args: Parameters<typeof fetch>) => unknown;

type PortPostedMessage = {
  type?: string;
  requestId?: string;
  error?: unknown;
  data?: unknown;
};

function hasPortMessageType(value: unknown, type: string): value is PortPostedMessage & { type: string } {
  return typeof value === "object" && value !== null && (value as PortPostedMessage).type === type;
}

function postedNotices(session: { port: { postMessage: ReturnType<typeof vi.fn> } }): string[] {
  return session.port.postMessage.mock.calls
    .map((call) => call[0] as { type?: string; data?: unknown } | null)
    .filter((message): message is { type?: string; data?: unknown } => message?.type === "notice")
    .map((message) => String(message.data || ""));
}

function postedTypes(session: { port: { postMessage: ReturnType<typeof vi.fn> } }): Array<string | undefined> {
  return session.port.postMessage.mock.calls.map((call) => (call[0] as { type?: string } | null)?.type);
}

function postedErrors(session: { port: { postMessage: ReturnType<typeof vi.fn> } }): Array<{ type?: string; error?: unknown }> {
  return session.port.postMessage.mock.calls
    .map((call) => call[0] as { type?: string; error?: unknown } | null)
    .filter((message): message is { type?: string; error?: unknown } => message?.type === "error");
}

async function importRealOffscreen(
  replies: RuntimeReplies,
  options: { offscreen?: boolean; fetchImpl?: FetchImpl } = {}
) {
  vi.resetModules();
  vi.doUnmock("../../apps/extension/src/ai/ladder.js");
  clearSharedMemoryDbsForTests();
  const host = installChatHost({
    "subtitle-cache": await createSubtitleCacheReply(), ...replies
  }, { offscreen: options.offscreen ?? true });
  const fetchMock = vi.fn(
    options.fetchImpl ??
      (async () => sseResponse([sseData({ content: "你好" }), "data: [DONE]\n\n"]))
  );
  vi.stubGlobal("fetch", fetchMock);
  await import("../../apps/extension/src/entry/offscreen.js");
  return { host, fetchMock };
}

function connectOffscreenPort(host: MinimalChromeHost, onPost?: (data: unknown) => void) {
  expect(host.onConnectListeners).toHaveLength(1);
  const session = makeChatPort(onPost);
  host.onConnectListeners.at(-1)!(session.port as unknown as chrome.runtime.Port);
  return session;
}

async function flushTicks() {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.doUnmock("../../apps/extension/src/ai/ladder.js");
});

describe("attachOffscreenChatPort 多端口并发 AI 对话隔离", () => {
  const KEY_A = "video:BVA|101";
  const KEY_B = "video:BVB|202";
  const BODY_A = [{ from: 0, to: 5, content: "视频A字幕" }];
  const BODY_B = [{ from: 0, to: 5, content: "视频B字幕" }];

  beforeEach(() => {
    runLadderChatMock.mockReset();
    installChatHost({ "resolve-ai-provider": defaultProviderReply });
  });

  it("双端口同时流式总结互不中止、回吐各自隔离且附带对应 cachedContextKey", async () => {
    const activeRuns: Array<{
      port: ChatEventSink;
      signal: AbortSignal | null;
      resolve: () => void;
    }> = [];

    runLadderChatMock.mockImplementation(({ port, signal }: RunLadderChatArgs) => {
      return new Promise<void>((resolve) => {
        activeRuns.push({ port, signal, resolve });
      });
    });

    const sharedSlot = createSubtitleBodySlot();
    const portA = attachDirectPort({ subtitleSlot: sharedSlot });
    const portB = attachDirectPort({ subtitleSlot: sharedSlot });

    portA.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_A,
      context: { title: "视频A", subtitleBody: BODY_A },
      prompt: "总结A"
    });
    portB.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_B,
      context: { title: "视频B", subtitleBody: BODY_B },
      prompt: "总结B"
    });

    await vi.waitFor(() => expect(activeRuns).toHaveLength(2));
    expect(activeRuns[0].signal?.aborted).toBe(false);
    expect(activeRuns[1].signal?.aborted).toBe(false);

    activeRuns[0].port.postMessage({ type: "token", data: "A内容" });
    activeRuns[1].port.postMessage({ type: "token", data: "B内容" });
    activeRuns[0].port.postMessage({ type: "done" });
    activeRuns[1].port.postMessage({ type: "done" });
    activeRuns[0].resolve();
    activeRuns[1].resolve();

    await vi.waitFor(() => expect(portA.postedMessages).toHaveLength(2));
    await vi.waitFor(() => expect(portB.postedMessages).toHaveLength(2));

    expect(portA.postedMessages).toEqual([
      { type: "token", data: "A内容", cachedContextKey: KEY_A },
      { type: "done", cachedContextKey: KEY_A }
    ]);
    expect(portB.postedMessages).toEqual([
      { type: "token", data: "B内容", cachedContextKey: KEY_B },
      { type: "done", cachedContextKey: KEY_B }
    ]);
  });

  it("双端口交替发起省略 subtitleBody 的追问，均能命中共享多槽缓存各自字幕体", async () => {
    runLadderChatMock.mockImplementation(async ({ port }: RunLadderChatArgs) => {
      port.postMessage({ type: "done" });
    });

    const sharedSlot = createSubtitleBodySlot();
    const portA1 = attachDirectPort({ subtitleSlot: sharedSlot });
    const portB1 = attachDirectPort({ subtitleSlot: sharedSlot });

    portA1.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_A,
      context: { title: "视频A", subtitleBody: BODY_A },
      prompt: "首轮A"
    });
    portB1.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_B,
      context: { title: "视频B", subtitleBody: BODY_B },
      prompt: "首轮B"
    });
    await vi.waitFor(() => expect(runLadderChatMock).toHaveBeenCalledTimes(2));

    const portA2 = attachDirectPort({ subtitleSlot: sharedSlot });
    const portB2 = attachDirectPort({ subtitleSlot: sharedSlot });
    portA2.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_A,
      context: { title: "视频A" },
      prompt: "追问A"
    });
    portB2.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_B,
      context: { title: "视频B" },
      prompt: "追问B"
    });
    await vi.waitFor(() => expect(runLadderChatMock).toHaveBeenCalledTimes(4));

    const msgA2 = (runLadderChatMock.mock.calls[2][0] as RunLadderChatArgs).msg;
    const msgB2 = (runLadderChatMock.mock.calls[3][0] as RunLadderChatArgs).msg;
    expect(msgA2.context?.subtitleBody).toBe(BODY_A);
    expect(msgB2.context?.subtitleBody).toBe(BODY_B);
  });

  it("单侧发送 stop 或端口断连仅中止自身，不影响另一并发端口", async () => {
    const signals: Array<AbortSignal | null> = [];
    runLadderChatMock.mockImplementation(({ signal }: RunLadderChatArgs) => {
      signals.push(signal);
      return new Promise<void>(() => {});
    });

    const portA = attachDirectPort();
    const portB = attachDirectPort();
    const portC = attachDirectPort();

    portA.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_A,
      context: { title: "视频A", subtitleBody: BODY_A },
      prompt: "A"
    });
    portB.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_B,
      context: { title: "视频B", subtitleBody: BODY_B },
      prompt: "B"
    });
    await vi.waitFor(() => expect(signals).toHaveLength(2));

    portA.send({ action: "stop" });
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    portC.send({
      action: "chat",
      providerId: "p1",
      contextKey: "video:BVC|303",
      context: { title: "视频C", subtitleBody: BODY_A },
      prompt: "C"
    });
    await vi.waitFor(() => expect(signals).toHaveLength(3));

    portB.fireDisconnect();
    expect(signals[1]?.aborted).toBe(true);
    expect(signals[2]?.aborted).toBe(false);
  });

  it("单侧 90 秒空闲超时仅中止超时端口，另一活跃端口不受影响", async () => {
    vi.useFakeTimers();
    const runs: Array<{ signal: AbortSignal | null; deps: RunLadderChatDeps }> = [];
    runLadderChatMock.mockImplementation(({ signal }: RunLadderChatArgs, deps: RunLadderChatDeps) => {
      runs.push({ signal, deps });
      return new Promise<void>(() => {});
    });

    const portA = attachDirectPort();
    const portB = attachDirectPort();

    portA.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_A,
      context: { title: "视频A", subtitleBody: BODY_A },
      prompt: "A"
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(runs).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(50_000);
    portB.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_B,
      context: { title: "视频B", subtitleBody: BODY_B },
      prompt: "B"
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(runs).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(40_000);

    expect(runs[0].signal?.aborted).toBe(true);
    expect(runs[1].signal?.aborted).toBe(false);
    expect(portA.postedMessages).toContainEqual(
      expect.objectContaining({ type: "error", error: expect.stringContaining("90 秒未返回任何数据") })
    );
    expect(portB.postedMessages).toEqual([]);
  });

  it("双端口并发等待成本护栏与视频截帧时，各自回执独立结算不串台", async () => {
    let costA: boolean | undefined;
    let costB: boolean | undefined;
    let frameA: unknown;
    let frameB: unknown;

    runLadderChatMock
      .mockImplementationOnce(async ({ port, captureCurrentVideoFrame }: RunLadderChatArgs, deps: RunLadderChatDeps) => {
        costA = Boolean(await deps.askCostGuard(port, "确认A？"));
        frameA = await captureCurrentVideoFrame?.();
      })
      .mockImplementationOnce(async ({ port, captureCurrentVideoFrame }: RunLadderChatArgs, deps: RunLadderChatDeps) => {
        costB = Boolean(await deps.askCostGuard(port, "确认B？"));
        frameB = await captureCurrentVideoFrame?.();
      });

    const portA = attachDirectPort();
    const portB = attachDirectPort();

    portA.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_A,
      context: { title: "视频A", subtitleBody: BODY_A },
      videoFrameToolEnabled: true,
      prompt: "A"
    });
    portB.send({
      action: "chat",
      providerId: "p1",
      contextKey: KEY_B,
      context: { title: "视频B", subtitleBody: BODY_B },
      videoFrameToolEnabled: true,
      prompt: "B"
    });

    await vi.waitFor(() => {
      expect(portA.postedMessages.some((m) => hasPortMessageType(m, "cost-guard"))).toBe(true);
      expect(portB.postedMessages.some((m) => hasPortMessageType(m, "cost-guard"))).toBe(true);
    });

    portB.send({ action: "cost-guard-confirm", ok: false });
    portA.send({ action: "cost-guard-confirm", ok: true });

    await vi.waitFor(() => {
      expect(portA.postedMessages.some((m) => hasPortMessageType(m, "video-frame-request"))).toBe(true);
      expect(portB.postedMessages.some((m) => hasPortMessageType(m, "video-frame-request"))).toBe(true);
    });

    const reqA = portA.postedMessages.find((m) => hasPortMessageType(m, "video-frame-request"));
    const reqB = portB.postedMessages.find((m) => hasPortMessageType(m, "video-frame-request"));
    expect(reqA?.requestId).toBeDefined();
    expect(reqB?.requestId).toBeDefined();

    portB.send({
      action: "video-frame-result",
      requestId: reqB!.requestId,
      image: { mime: "image/jpeg", data: "BBB" },
      currentTime: 22
    });
    portA.send({
      action: "video-frame-result",
      requestId: reqA!.requestId,
      image: { mime: "image/jpeg", data: "AAA" },
      currentTime: 11
    });

    await vi.waitFor(() => {
      expect(frameA).toBeDefined();
      expect(frameB).toBeDefined();
    });

    expect(costA).toBe(true);
    expect(costB).toBe(false);
    expect(frameA).toEqual({ image: { mime: "image/jpeg", data: "AAA" }, currentTime: 11 });
    expect(frameB).toEqual({ image: { mime: "image/jpeg", data: "BBB" }, currentTime: 22 });
  });
});

describe("attachOffscreenChatPort 截帧协议与断连容错", () => {
  const CONTEXT_KEY = "video:BV1body|101";
  const BODY = [{ from: 0, to: 5, content: "第一句" }];
  const CHAT_MSG = {
    action: "chat",
    providerId: "p1",
    contextKey: CONTEXT_KEY,
    context: { title: "长视频", subtitleBody: BODY },
    prompt: "总结"
  };

  beforeEach(() => {
    runLadderChatMock.mockReset();
    installChatHost({ "resolve-ai-provider": defaultProviderReply });
  });

  it("断连后 ladder 的迟到回执不抛 disconnected port 错误", async () => {
    let ladderPort: ChatEventSink | null = null;
    runLadderChatMock.mockImplementation(async ({ port }: { port: ChatEventSink }) => {
      ladderPort = port;
      await new Promise(() => {});
    });
    const session = attachDirectPort();

    session.send(CHAT_MSG);
    await vi.waitFor(() => expect(runLadderChatMock).toHaveBeenCalledTimes(1));
    expect(ladderPort).not.toBeNull();

    session.fireDisconnect();
    expect(() => ladderPort!.postMessage({ type: "token", data: "late" })).not.toThrow();
  });

  it("截帧工具经聊天端口请求当前帧，并解析图片与播放时间回执", async () => {
    let capturedFrame: unknown;
    runLadderChatMock.mockImplementation(async ({ captureCurrentVideoFrame }: { captureCurrentVideoFrame: () => Promise<unknown> }) => {
      capturedFrame = await captureCurrentVideoFrame();
    });
    const session = attachDirectPort();

    session.send({ ...CHAT_MSG, videoFrameToolEnabled: true });
    await vi.waitFor(() => expect(session.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: "video-frame-request",
      requestId: expect.any(String)
    })));
    const calls = session.port.postMessage.mock.calls as unknown as Array<[{ type: string; requestId: string }]>;
    const request = calls.find(([message]) => message.type === "video-frame-request")![0];

    session.send({
      action: "video-frame-result",
      requestId: request.requestId,
      image: { mime: "image/jpeg", data: "/9j/" },
      currentTime: 151
    });
    await vi.waitFor(() => expect(capturedFrame).toEqual({
      image: { mime: "image/jpeg", data: "/9j/" },
      currentTime: 151
    }));
  });

  it("历史帧调用支持单时间点与多时间点规格透传，并解析有序多帧回执", async () => {
    let capturedSingle: unknown;
    let capturedMulti: unknown;
    runLadderChatMock
      .mockImplementationOnce(async ({ captureCurrentVideoFrame }: { captureCurrentVideoFrame: (req?: unknown) => Promise<unknown> }) => {
        capturedSingle = await captureCurrentVideoFrame(90);
      })
      .mockImplementationOnce(async ({ captureCurrentVideoFrame }: { captureCurrentVideoFrame: (req?: unknown) => Promise<unknown> }) => {
        capturedMulti = await captureCurrentVideoFrame({ times: [42, 185, 610], spanSeconds: 2, maxFrames: 4 });
      });

    const session = attachDirectPort();
    session.send({ ...CHAT_MSG, videoFrameToolEnabled: true });
    await vi.waitFor(() => expect(session.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: "video-frame-request",
      requestId: expect.any(String),
      targetTime: 90
    })));
    const req1 = (session.port.postMessage.mock.calls as unknown as Array<[{ type: string; requestId: string }]>)
      .find(([message]) => message.type === "video-frame-request")![0];
    const frames1 = [88, 90, 92].map((currentTime, index) => ({
      image: { mime: "image/jpeg", data: ["Rk9S", "Q0VO", "QUZU"][index] },
      currentTime
    }));
    session.send({ action: "video-frame-result", requestId: req1.requestId, frames: frames1 });
    await vi.waitFor(() => expect(capturedSingle).toEqual(frames1));

    session.send({ ...CHAT_MSG, videoFrameToolEnabled: true });
    await vi.waitFor(() => expect(session.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: "video-frame-request",
      requestId: expect.any(String),
      targetTime: 42,
      times: [42, 185, 610],
      spanSeconds: 2,
      maxFrames: 4
    })));
    const req2 = (session.port.postMessage.mock.calls as unknown as Array<[{ type: string; requestId: string }]>)
      .filter(([message]) => message.type === "video-frame-request")
      .at(-1)![0];
    const frames2 = [{ image: { mime: "image/jpeg", data: "Rk9S" }, currentTime: 42, targetTime: 42, anchorTime: 42 }];
    session.send({ action: "video-frame-result", requestId: req2.requestId, frames: frames2 });
    await vi.waitFor(() => expect(capturedMulti).toEqual(frames2));
  });

  it("停止回答会取消页面侧在飞取帧并结束等待", async () => {
    let captureError: unknown;
    runLadderChatMock.mockImplementation(async ({ captureCurrentVideoFrame }: { captureCurrentVideoFrame: () => Promise<unknown> }) => {
      try {
        await captureCurrentVideoFrame();
      } catch (error) {
        captureError = error;
      }
    });
    const session = attachDirectPort();

    session.send({ ...CHAT_MSG, videoFrameToolEnabled: true });
    await vi.waitFor(() => expect(session.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "video-frame-request" })));
    const calls = session.port.postMessage.mock.calls as unknown as Array<[{ type: string; requestId: string }]>;
    const request = calls.find(([message]) => message.type === "video-frame-request")![0];

    session.send({ action: "stop" });

    await vi.waitFor(() => expect(captureError).toEqual(new Error("截图请求已中止")));
    expect(session.port.postMessage).toHaveBeenCalledWith({
      type: "video-frame-cancel",
      requestId: request.requestId,
      cachedContextKey: CONTEXT_KEY
    });
  });

  it("截帧等待中断连与断连后 ladder 抛错均安全收尾，无 unhandled rejection", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      let captureError: unknown;
      runLadderChatMock.mockImplementationOnce(async ({ captureCurrentVideoFrame }: { captureCurrentVideoFrame: () => Promise<unknown> }) => {
        try {
          await captureCurrentVideoFrame();
        } catch (error) {
          captureError = error;
        }
      });
      const session1 = attachDirectPort();
      session1.send({ ...CHAT_MSG, videoFrameToolEnabled: true });
      await vi.waitFor(() => expect(session1.port.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "video-frame-request" })));
      session1.fireDisconnect();
      await vi.waitFor(() => expect(captureError).toEqual(new Error("截图请求已中止")));

      let rejectLadder: ((reason?: unknown) => void) | null = null;
      runLadderChatMock.mockImplementationOnce(
        () => new Promise((_, reject) => { rejectLadder = reject; })
      );
      const session2 = attachDirectPort();
      session2.send(CHAT_MSG);
      await vi.waitFor(() => expect(runLadderChatMock).toHaveBeenCalledTimes(2));
      session2.fireDisconnect();
      rejectLadder!(new Error("网络中断"));

      await flushTicks();
      expect(unhandled).toEqual([]);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
  });
});

describe("attachOffscreenChatPort 回合世代竞态与空闲超时", () => {
  const CHAT_MSG_1 = {
    action: "chat",
    providerId: "p1",
    contextKey: "video:BV1stale1|101",
    context: { title: "视频一", subtitleBody: [{ from: 0, to: 5, content: "一" }] },
    prompt: "问题一"
  };

  const CHAT_MSG_2 = {
    action: "chat",
    providerId: "p1",
    contextKey: "video:BV1stale2|101",
    context: { title: "视频二", subtitleBody: [{ from: 0, to: 5, content: "二" }] },
    prompt: "问题二"
  };

  let resolveAiProviderHandler: () => unknown;

  beforeEach(() => {
    runLadderChatMock.mockReset();
    resolveAiProviderHandler = defaultProviderReply;
    vi.useFakeTimers();
    installChatHost({
      "resolve-ai-provider": () => resolveAiProviderHandler()
    });
  });

  it("异步前置阶段交错：旧请求在 resolve-ai-provider 等待期间被新请求接管，旧请求唤醒后不继续执行", async () => {
    let resolveFirstProvider: ((val: unknown) => void) | null = null;
    resolveAiProviderHandler = () => new Promise((resolve) => {
      resolveFirstProvider = resolve;
    });

    const session = attachDirectPort();
    session.send(CHAT_MSG_1);
    await vi.advanceTimersByTimeAsync(10);
    expect(runLadderChatMock).not.toHaveBeenCalled();
    expect(resolveFirstProvider).not.toBeNull();

    resolveAiProviderHandler = defaultProviderReply;
    session.send(CHAT_MSG_2);
    await vi.advanceTimersByTimeAsync(10);

    expect(runLadderChatMock).toHaveBeenCalledTimes(1);
    expect((runLadderChatMock.mock.calls[0][0] as RunLadderChatArgs).msg.prompt).toBe("问题二");

    resolveFirstProvider!(defaultProviderReply());
    await vi.advanceTimersByTimeAsync(10);

    expect(runLadderChatMock).toHaveBeenCalledTimes(1);
    expect(session.postedMessages.filter((m) => hasPortMessageType(m, "error"))).toHaveLength(0);
  });

  it("旧请求晚收尾：旧请求的 onActivity 与 finally 不能重武装或清理新请求的空闲超时和控制器", async () => {
    let capturedDeps1: RunLadderChatDeps | null = null;
    let capturedSignal1: AbortSignal | null = null;
    let finishRequest1: (() => void) | null = null;
    let capturedSignal2: AbortSignal | null = null;

    runLadderChatMock.mockImplementationOnce(async ({ signal }: RunLadderChatArgs, deps: RunLadderChatDeps) => {
      capturedSignal1 = signal;
      capturedDeps1 = deps;
      return new Promise<void>((resolve) => {
        finishRequest1 = resolve;
      });
    });

    runLadderChatMock.mockImplementationOnce(async ({ signal }: RunLadderChatArgs) => {
      capturedSignal2 = signal;
      return new Promise<void>(() => {});
    });

    const session = attachDirectPort();
    session.send(CHAT_MSG_1);
    await vi.advanceTimersByTimeAsync(10);
    expect(runLadderChatMock).toHaveBeenCalledTimes(1);

    session.send(CHAT_MSG_2);
    await vi.advanceTimersByTimeAsync(10);
    expect(runLadderChatMock).toHaveBeenCalledTimes(2);
    expect(capturedSignal1!.aborted).toBe(true);
    expect(capturedSignal2!.aborted).toBe(false);

    (capturedDeps1 as RunLadderChatDeps | null)?.onActivity?.();
    finishRequest1!();
    await vi.advanceTimersByTimeAsync(10);

    await vi.advanceTimersByTimeAsync(90_000);

    expect(capturedSignal2!.aborted).toBe(true);
    const timeoutErrors = session.postedMessages.filter(
      (m) => hasPortMessageType(m, "error") && String(m.error || "").includes("90 秒未返回任何数据")
    );
    expect(timeoutErrors).toHaveLength(1);
  });

  it("截帧期间空闲超时会取消页面工作并结束工具等待", async () => {
    let captureError: unknown;
    runLadderChatMock.mockImplementation(async ({ captureCurrentVideoFrame }: RunLadderChatArgs) => {
      try {
        await captureCurrentVideoFrame?.(90);
      } catch (error) {
        captureError = error;
      }
    });
    const session = attachDirectPort();

    session.send({ ...CHAT_MSG_1, videoFrameToolEnabled: true });
    await vi.advanceTimersByTimeAsync(10);
    const request = session.postedMessages.find((message) => hasPortMessageType(message, "video-frame-request"));
    expect(request?.requestId).toBeDefined();

    await vi.advanceTimersByTimeAsync(90_000);

    expect(captureError).toEqual(new Error("截图请求已中止"));
    expect(session.postedMessages).toContainEqual({
      type: "video-frame-cancel",
      requestId: request!.requestId,
      cachedContextKey: CHAT_MSG_1.contextKey
    });
    expect(session.postedMessages).toContainEqual(expect.objectContaining({
      type: "error",
      error: expect.stringContaining("90 秒未返回任何数据")
    }));
  });

  it("成本确认跨代保护：旧请求在成本护栏等待期间被新请求接管，旧请求等待正常取消", async () => {
    let costGuardResult1: boolean | null = null;

    runLadderChatMock.mockImplementationOnce(async ({ port }: RunLadderChatArgs, deps: RunLadderChatDeps) => {
      const confirmed = await deps.askCostGuard(port, "预计调用过多，是否继续？");
      costGuardResult1 = Boolean(confirmed);
    });

    runLadderChatMock.mockImplementationOnce(async () => {
      return new Promise<void>(() => {});
    });

    const session = attachDirectPort();
    session.send(CHAT_MSG_1);
    await vi.advanceTimersByTimeAsync(10);
    expect(session.postedMessages.filter((m) => hasPortMessageType(m, "cost-guard"))).toHaveLength(1);

    session.send(CHAT_MSG_2);
    await vi.advanceTimersByTimeAsync(10);
    expect(costGuardResult1).toBe(false);

    session.send({ action: "cost-guard-confirm", ok: true });
    await vi.advanceTimersByTimeAsync(10);
  });

  it("多通道并发暂停空闲超时：player-control 结算与部分暂停释放不提前重武装，全部释放后才恢复超时", async () => {
    let activeSignal: AbortSignal | undefined;
    let approvalDecision: unknown;
    let playerOutcome: unknown;
    let noteOutcome: unknown;

    runLadderChatMock.mockImplementationOnce(async ({ signal, extraTools, requestApproval }: RunLadderChatArgs) => {
      activeSignal = signal ?? undefined;
      const playerTool = extraTools?.find((tool) => tool.name === "control_video_player");
      const noteTool = extraTools?.find((tool) => tool.name === "manage_video_notes");
      expect(playerTool).toBeDefined();
      expect(noteTool).toBeDefined();

      const approvalPromise = requestApproval!({
        requestId: "approval-refcount-1",
        callId: "call-approval-1",
        toolName: "mcp_write",
        approvalKey: "mcp_write",
        title: "写入确认",
        summary: "等待用户审批"
      });
      const notePromise = noteTool!.execute({
        call: { id: "call-note-1", type: "function", function: { name: "manage_video_notes", arguments: '{"action":"read_draft"}' } },
        rawArguments: '{"action":"read_draft"}',
        parsedArgs: { action: "read_draft" },
        signal,
        hopIndex: 0,
        emitStatus: () => {},
        emitNotice: () => {}
      });
      const playerPromise = playerTool!.execute({
        call: { id: "call-player-1", type: "function", function: { name: "control_video_player", arguments: '{"action":"pause"}' } },
        rawArguments: '{"action":"pause"}',
        parsedArgs: { action: "pause" },
        signal,
        hopIndex: 0,
        emitStatus: () => {},
        emitNotice: () => {}
      });

      [approvalDecision, noteOutcome, playerOutcome] = await Promise.all([
        approvalPromise,
        notePromise,
        playerPromise
      ]);
      await new Promise<void>(() => {});
    });

    const session = attachDirectPort();
    session.send({
      ...CHAT_MSG_1,
      context: { ...CHAT_MSG_1.context, bvid: "BV1refcount01" },
      playerControlToolEnabled: true
    });
    await vi.advanceTimersByTimeAsync(10);

    const approvalReq = session.postedMessages.find((m) => hasPortMessageType(m, "tool-approval-request"));
    const noteReq = session.postedMessages.find((m) => hasPortMessageType(m, "note-tool-request"));
    const playerReq = session.postedMessages.find((m) => hasPortMessageType(m, "player-control-request"));
    expect(approvalReq?.requestId).toBe("approval-refcount-1");
    expect(noteReq?.requestId).toBeDefined();
    expect(playerReq?.requestId).toBeDefined();

    session.send({
      action: "player-control-result",
      requestId: playerReq!.requestId,
      result: {
        ok: true,
        action: "pause",
        message: "已暂停",
        summary: "已暂停播放",
        state: { currentTime: 12, paused: true, playbackRate: 1, volume: 1, muted: false, abLoop: null }
      }
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect((activeSignal as AbortSignal | undefined)?.aborted).toBe(false);
    expect(postedErrors(session)).toHaveLength(0);

    session.send({
      action: "tool-approval-result",
      requestId: approvalReq!.requestId,
      decision: "allow"
    });
    await vi.advanceTimersByTimeAsync(120_000);
    expect((activeSignal as AbortSignal | undefined)?.aborted).toBe(false);
    expect(postedErrors(session)).toHaveLength(0);

    session.send({
      action: "note-tool-result",
      requestId: noteReq!.requestId,
      ok: true,
      content: "草稿为空"
    });
    await vi.advanceTimersByTimeAsync(10);
    expect(approvalDecision).toBe("allow");
    expect(playerOutcome).toBeDefined();
    expect(noteOutcome).toBeDefined();

    await vi.advanceTimersByTimeAsync(90_000);
    expect((activeSignal as AbortSignal | undefined)?.aborted).toBe(true);
    expect(postedErrors(session)).toContainEqual(
      expect.objectContaining({ error: expect.stringContaining("90 秒未返回任何数据") })
    );
  });

  it("单飞通道防重入且 stop 统一广播四条在飞 RPC 的 cancel 消息并结束等待", async () => {
    const settledErrors: Record<string, unknown> = {};

    runLadderChatMock.mockImplementationOnce(
      async ({ signal, captureCurrentVideoFrame, extraTools, requestApproval }: RunLadderChatArgs) => {
        const playerTool = extraTools?.find((tool) => tool.name === "control_video_player")!;
        const noteTool = extraTools?.find((tool) => tool.name === "manage_video_notes")!;

        const videoFrame1 = captureCurrentVideoFrame!().catch((error) => {
          settledErrors.videoFrame = error;
        });
        const videoFrameDup = captureCurrentVideoFrame!().catch((error) => {
          settledErrors.videoFrameDup = error;
        });
        const approval1 = requestApproval!({
          requestId: "approval-abort-1",
          callId: "call-approval-abort-1",
          toolName: "mcp_write",
          approvalKey: "mcp_write",
          title: "审批",
          summary: "审批摘要"
        }).catch((error) => {
          settledErrors.approval = error;
        });
        const approvalDup = requestApproval!({
          requestId: "approval-abort-2",
          callId: "call-approval-abort-2",
          toolName: "mcp_write",
          approvalKey: "mcp_write",
          title: "重复审批",
          summary: "重复摘要"
        }).catch((error) => {
          settledErrors.approvalDup = error;
        });
        const player = Promise.resolve(
          playerTool.execute({
            call: { id: "call-player-abort", type: "function", function: { name: "control_video_player", arguments: '{"action":"play"}' } },
            rawArguments: '{"action":"play"}',
            parsedArgs: { action: "play" },
            signal,
            hopIndex: 0,
            emitStatus: () => {},
            emitNotice: () => {}
          })
        ).catch((error: unknown) => {
          settledErrors.player = error;
        });
        const note = Promise.resolve(
          noteTool.execute({
            call: { id: "call-note-abort", type: "function", function: { name: "manage_video_notes", arguments: '{"action":"read_draft"}' } },
            rawArguments: '{"action":"read_draft"}',
            parsedArgs: { action: "read_draft" },
            signal,
            hopIndex: 0,
            emitStatus: () => {},
            emitNotice: () => {}
          })
        ).catch((error: unknown) => {
          settledErrors.note = error;
        });

        await Promise.all([videoFrame1, videoFrameDup, approval1, approvalDup, player, note]);
      }
    );

    const session = attachDirectPort();
    session.send({
      ...CHAT_MSG_1,
      context: { ...CHAT_MSG_1.context, bvid: "BV1abort01" },
      videoFrameToolEnabled: true,
      playerControlToolEnabled: true
    });
    await vi.advanceTimersByTimeAsync(10);

    expect(settledErrors.videoFrameDup).toEqual(new Error("当前无法发起截图请求"));
    expect(settledErrors.approvalDup).toEqual(new Error("当前无法发起工具审批请求"));

    const videoReq = session.postedMessages.find((m) => hasPortMessageType(m, "video-frame-request"));
    const approvalReq = session.postedMessages.find((m) => hasPortMessageType(m, "tool-approval-request"));
    const playerReq = session.postedMessages.find((m) => hasPortMessageType(m, "player-control-request"));
    const noteReq = session.postedMessages.find((m) => hasPortMessageType(m, "note-tool-request"));
    expect(videoReq?.requestId).toBeDefined();
    expect(approvalReq?.requestId).toBe("approval-abort-1");
    expect(playerReq?.requestId).toBeDefined();
    expect(noteReq?.requestId).toBeDefined();

    session.send({ action: "stop" });
    await vi.advanceTimersByTimeAsync(10);

    expect(settledErrors.videoFrame).toEqual(new Error("截图请求已中止"));
    expect(settledErrors.approval).toMatchObject({ aborted: true });
    expect(settledErrors.player).toMatchObject({ aborted: true });
    expect(settledErrors.note).toMatchObject({ aborted: true });

    expect(session.postedMessages).toContainEqual({
      type: "video-frame-cancel",
      requestId: videoReq!.requestId,
      cachedContextKey: CHAT_MSG_1.contextKey
    });
    expect(session.postedMessages).toContainEqual({
      type: "tool-approval-cancel",
      requestId: approvalReq!.requestId,
      cachedContextKey: CHAT_MSG_1.contextKey
    });
    expect(session.postedMessages).toContainEqual({
      type: "player-control-cancel",
      requestId: playerReq!.requestId,
      cachedContextKey: CHAT_MSG_1.contextKey
    });
    expect(session.postedMessages).toContainEqual({
      type: "note-tool-cancel",
      requestId: noteReq!.requestId,
      cachedContextKey: CHAT_MSG_1.contextKey
    });
  });
});

describe("attachOffscreenChatPort 字幕槽、turnKind、鉴权预检与搜索 notice", () => {
  const CONTEXT_KEY = "video:BV1body|101";
  const BODY = [{ from: 0, to: 5, content: "第一句" }];

  beforeEach(() => {
    runLadderChatMock.mockReset();
  });

  it("字幕槽登记、补齐、缺失报错以及 turnKind/transcriptMode 透传", async () => {
    installChatHost({ "resolve-ai-provider": defaultProviderReply });
    runLadderChatMock.mockImplementation(async ({ port }: RunLadderChatArgs, deps: RunLadderChatDeps) => {
      deps.onTranscriptMode?.("full");
      port.postMessage({ type: "token", data: "正文" });
      port.postMessage({ type: "done" });
      return { transcriptMode: "full" };
    });

    const session = attachDirectPort();
    session.send({
      action: "chat",
      providerId: "p1",
      contextKey: CONTEXT_KEY,
      turnKind: "video-note",
      transcriptMode: "full",
      context: { title: "长视频", subtitleBody: BODY },
      prompt: "整理笔记"
    });
    await vi.waitFor(() => expect(runLadderChatMock).toHaveBeenCalledTimes(1));

    const firstMsg = (runLadderChatMock.mock.calls[0][0] as RunLadderChatArgs).msg;
    expect(firstMsg.context?.subtitleBody).toBe(BODY);
    expect(firstMsg.turnKind).toBe("video-note");
    expect(firstMsg.transcriptMode).toBe("full");
    await vi.waitFor(() => expect(session.postedMessages).toHaveLength(2));
    expect(session.postedMessages[1]).toMatchObject({
      type: "done",
      cachedContextKey: CONTEXT_KEY,
      transcriptMode: "full"
    });

    session.send({ action: "chat", providerId: "p1", contextKey: CONTEXT_KEY, context: { title: "长视频" } });
    await vi.waitFor(() => expect(runLadderChatMock).toHaveBeenCalledTimes(2));
    expect((runLadderChatMock.mock.calls[1][0] as RunLadderChatArgs).msg.context?.subtitleBody).toBe(BODY);

    session.send({ action: "chat", providerId: "p1", contextKey: "video:BV2|202", context: { title: "另一个视频" } });
    await vi.waitFor(() => expect(session.postedMessages.at(-1)).toEqual({
      type: "error",
      error: "字幕体缺失，请重发一次",
      code: "subtitle-body-missing"
    }));
    expect(runLadderChatMock).toHaveBeenCalledTimes(2);
  });

  it("host 权限预检：未授权与非法 origin 拦截不调 ladder；已授权与旧 SW 无回包放行", async () => {
    const events: string[] = [];
    let providerBaseUrl = "https://api.siliconflow.cn/v1";
    let checkReply: unknown = { granted: false };

    installChatHost(
      {
        "resolve-ai-provider": () => {
          events.push("msg:resolve-ai-provider");
          return {
            ok: true,
            provider: {
              id: "p1",
              presetId: "custom",
              name: "硅基流动",
              baseUrl: providerBaseUrl,
              model: "deepseek-ai/DeepSeek-V3",
              enabled: true,
              requiresKey: true,
              hasSavedKey: true
            },
            apiKey: "sk-test"
          };
        },
        "check-provider-origin": () => {
          events.push("msg:check-provider-origin");
          return checkReply;
        }
      },
      { offscreen: false }
    );

    runLadderChatMock.mockImplementation(async ({ port }: RunLadderChatArgs) => {
      events.push("ladder");
      port.postMessage({ type: "done" });
    });

    const msg = {
      action: "chat",
      providerId: "p1",
      contextKey: CONTEXT_KEY,
      context: { title: "测试视频", subtitleBody: BODY },
      prompt: "总结"
    };

    const denied = attachDirectPort();
    await denied.send(msg);
    expect(runLadderChatMock).not.toHaveBeenCalled();
    expect(postedErrors(denied)).toEqual([expect.objectContaining({ error: HOST_PERMISSION_HINT })]);
    expect(events.indexOf("msg:check-provider-origin")).toBeGreaterThan(events.indexOf("msg:resolve-ai-provider"));

    events.length = 0;
    checkReply = { granted: true };
    const granted = attachDirectPort();
    await granted.send(msg);
    expect(runLadderChatMock).toHaveBeenCalledTimes(1);
    expect(events.indexOf("msg:check-provider-origin")).toBeLessThan(events.indexOf("ladder"));
    expect(postedTypes(granted)).toContain("done");

    events.length = 0;
    checkReply = undefined;
    const ipcMissing = attachDirectPort();
    await ipcMissing.send(msg);
    expect(runLadderChatMock).toHaveBeenCalledTimes(1);
    expect(postedErrors(ipcMissing)).toEqual([expect.objectContaining({ error: HOST_IPC_ERROR_HINT })]);

    events.length = 0;
    providerBaseUrl = "not-a-url";
    checkReply = { granted: true, status: "granted" };
    const invalidOrigin = attachDirectPort();
    await invalidOrigin.send(msg);
    expect(runLadderChatMock).toHaveBeenCalledTimes(1);
    expect(events).not.toContain("msg:check-provider-origin");
    expect(postedErrors(invalidOrigin)).toEqual([expect.objectContaining({ error: HOST_INVALID_ORIGIN_HINT })]);
  });

  it("搜索运行时 notice：keyless 链不弹未配置、缺省链弹未配置、全冷却弹冷却专属文案", async () => {
    let searchReply: unknown = { ok: true };
    installChatHost(
      {
        "resolve-ai-provider": defaultProviderReply,
        "resolve-search-provider": () => searchReply
      },
      { offscreen: false }
    );
    runLadderChatMock.mockImplementation(async ({ port }: RunLadderChatArgs) => {
      port.postMessage({ type: "done" });
    });

    const chatMsg = {
      action: "chat",
      providerId: "p1",
      webSearchEnabled: true,
      contextKey: CONTEXT_KEY,
      context: { title: "测试视频", subtitleBody: BODY },
      prompt: "查资料"
    };

    searchReply = {
      ok: true,
      chain: [
        {
          provider: { id: "search_firecrawl", name: "Firecrawl", type: "firecrawl", baseUrl: "https://api.firecrawl.dev" },
          apiKey: ""
        }
      ],
      maxToolCalls: 2
    };
    const keyless = attachDirectPort();
    await keyless.send(chatMsg);
    expect(postedNotices(keyless).some((data) => data.includes("未配置搜索平台"))).toBe(false);
    expect(postedTypes(keyless)).toContain("done");

    searchReply = { ok: true };
    const unconfigured = attachDirectPort();
    await unconfigured.send(chatMsg);
    expect(postedNotices(unconfigured)).toContain(SEARCH_NOT_CONFIGURED_NOTICE);
    expect(postedTypes(unconfigured)).toContain("done");

    searchReply = { ok: true, chainEmptyReason: "cooldown" };
    const cooldown = attachDirectPort();
    await cooldown.send(chatMsg);
    expect(postedNotices(cooldown)).toContain(SEARCH_COOLDOWN_NOTICE);
    expect(postedNotices(cooldown).some((data) => data.includes("未配置搜索平台"))).toBe(false);
    expect(postedTypes(cooldown)).toContain("done");
  });
});

describe("attachOffscreenChatPort compact-history 鉴权预检与回包", () => {
  const VALID_COMPACT_MSG = {
    action: "compact-history",
    conversationId: "conv_1",
    providerId: "p1",
    model: "override-model",
    mode: "manual",
    history: [
      { id: "m1", role: "user", content: "第一问" },
      { id: "m2", role: "assistant", content: "第一答" }
    ]
  };

  it("参数非法、平台解析失败或 host 权限未通过时返回 ok:false 且不触发摘要模型", async () => {
    let providerReply: unknown = defaultProviderReply();
    let checkReply: unknown = { granted: true };
    installChatHost(
      {
        "resolve-ai-provider": () => providerReply,
        "check-provider-origin": () => checkReply
      },
      { offscreen: false }
    );

    const loadCompaction = vi.fn();
    const session = attachDirectPort({ loadCompaction });

    session.send({ ...VALID_COMPACT_MSG, conversationId: "", history: [] });
    await vi.waitFor(() => expect(session.postedMessages).toHaveLength(1));
    expect(session.postedMessages[0]).toEqual({
      type: "compact-history-result",
      conversationId: "",
      ok: false
    });

    providerReply = { ok: false, error: "无平台" };
    session.send(VALID_COMPACT_MSG);
    await vi.waitFor(() => expect(session.postedMessages).toHaveLength(2));
    expect(session.postedMessages[1]).toEqual({
      type: "compact-history-result",
      conversationId: "conv_1",
      ok: false
    });

    providerReply = defaultProviderReply();
    checkReply = { granted: false };
    session.send(VALID_COMPACT_MSG);
    await vi.waitFor(() => expect(session.postedMessages).toHaveLength(3));
    expect(session.postedMessages[2]).toEqual({
      type: "compact-history-result",
      conversationId: "conv_1",
      ok: false
    });
    expect(loadCompaction).not.toHaveBeenCalled();
  });

  it("鉴权通过时水合 provider/model/sessionId、写入摘要锚点并回传 compact-history-result", async () => {
    installChatHost({ "resolve-ai-provider": defaultProviderReply }, { offscreen: false });
    const fakeAnchor = {
      text: "新摘要",
      coveredMessageCount: 2,
      updatedAt: 123456
    };
    const compactionFn = vi.fn(async () => fakeAnchor);
    const patchSummaryAnchor = vi.fn(async () => ({ updated: true, summaryAnchor: fakeAnchor }));

    const session = attachDirectPort({
      loadCompaction: async () => compactionFn as unknown as typeof import("../../apps/extension/src/ai/ladder.js").runConversationCompaction,
      patchSummaryAnchor
    });

    session.send(VALID_COMPACT_MSG);
    await vi.waitFor(() => expect(session.postedMessages).toHaveLength(1));

    expect(compactionFn).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: expect.objectContaining({
          id: "p1",
          apiKey: "test-key",
          model: "override-model",
          sessionId: "conv_1"
        })
      })
    );
    expect(patchSummaryAnchor).toHaveBeenCalledWith({
      id: "conv_1",
      summaryAnchor: fakeAnchor,
      expectedCoveredMessageIds: ["m1", "m2"],
      expectedBoundaryContent: "第一答"
    });
    expect(session.postedMessages[0]).toEqual({
      type: "compact-history-result",
      conversationId: "conv_1",
      ok: true,
      updated: true,
      summaryAnchor: fakeAnchor
    });
  });
});

describe("entry/offscreen.ts 端到端接线冒烟", () => {
  const PROXY_BASE_URL = "https://thinking-proxy.example.com/v1";
  const PRESET_REPLIES: RuntimeReplies = {
    "resolve-ai-provider": () => ({
      ok: true,
      provider: {
        id: "p1",
        presetId: "ollama",
        name: "本地 Ollama",
        baseUrl: PROXY_BASE_URL,
        model: "llama3.2",
        enabled: true,
        requiresKey: false,
        hasSavedKey: true
      },
      apiKey: "test-key"
    })
  };

  beforeEach(() => {
    runLadderChatMock.mockReset();
  });

  async function linkedTurn(options: {
    mode?: "manual" | "on-demand";
    subtitle?: unknown;
    permission?: boolean;
    shortLinkGranted?: boolean;
    paid?: boolean;
    anonymous?: "empty" | "failed";
    waitForAudio?: boolean;
    shortTarget?: string;
  } = {}) {
    const bvid = "BV1tQCjz9EE8";
    const short = "https://b23.tv/i1OMcn7";
    const page = "https://www.bilibili.com/video/" + bvid + "/?p=2";
    const prompt = "【视频分享 -哔哩哔哩】 " + short + " 具体计划是什么？";
    const message = {
      action: "chat", turnKind: "user", providerId: "p1",
      context: { isVideoContext: false }, prompt, biliVideos: [short]
    };
    const asr = {
      ok: true, activeKey: "test", asrAutoFallback: options.mode ?? "on-demand",
      providers: [{
        id: "voice1", type: "openai-transcriptions", name: "语音", supportsTimestamps: true, enabled: true,
        ...(options.paid
          ? { baseUrl: "https://api.siliconflow.cn/v1", model: "XingChenAGI/XingChenASR-V3.2" }
          : { baseUrl: "https://asr.example.com/v1", model: "whisper-1" })
      }]
    };
    const { host, fetchMock } = await importRealOffscreen({
      ...PRESET_REPLIES,
      "get-asr-runtime-config": asr,
      "offload-task": { ok: true, ruleId: 12 },
      "offscreen-request-close": { ok: true },
      "request-provider-origins": { ok: false },
      "check-provider-origin": (message: {origin?: string}) => ({
        granted: (!message.origin?.includes("asr.example.com") || options.permission !== false)
          && (!message.origin?.includes("b23.tv") || options.shortLinkGranted !== false)
      })
    });
    const pcm = Float32Array.from({ length: 80000 }, (_, i) => Math.sin(i / 50) * 0.4);
    vi.stubGlobal("AudioContext", class {
      async decodeAudioData() { return { duration: 5, getChannelData: () => pcm }; }
      close() {}
    });
    vi.stubGlobal("OfflineAudioContext", class {
      destination = {};
      createBufferSource() { return { buffer: null, connect() {}, start() {} }; }
      async startRendering() { return { getChannelData: () => pcm }; }
    });
    const modelRequests: string[] = [];
    const audioFixture = readFileSync(fileURLToPath(new URL("../fixtures/asr/fmp4-audio-sample.bin", import.meta.url).href));
    const urls: string[] = [];
    let resolveAudio!: () => void;
    let finishAudio!: () => void;
    const audioReady = new Promise<void>(resolve => { finishAudio = resolve; });
    const audioRequested = new Promise<void>(resolve => { resolveAudio = resolve; });
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input);
      urls.push(url);
      if (url === short) return { ok: true, url: options.shortTarget ?? page };
      if (url.includes("/opus/detail?")) return Response.json({ code: 0, data: { item: { modules: [
        { module_title: { text: "春季观察" } },
        { module_author: { name: "观察员", mid: 7 } },
        { module_content: { paragraphs: [{ text: { nodes: [{ word: { words: "看到了三只白鹭" } }] } }] } }
      ] } } });
      if (url.includes("/article/view?")) return Response.json({ code: 0, data: {
        title: "旧专栏", author: { name: "作者", mid: 7 }, content: "<p>旧专栏的文章</p>"
      } });
      if (url.includes("/reply/")) return Response.json({ code: 0, data: { replies: [] } });
      if (url.includes("/x/tag/")) return Response.json({ code: 0, data: [] });
      if (url.includes("/x/web-interface/view")) return Response.json({ code: 0, data: {
        bvid, title: "测试视频", cid: 100, aid: 999,
        pages: [{ cid: 100, page: 1, duration: 30 }, { cid: 200, page: 2, duration: 5 }]
      } });
      if (url.includes("/playurl")) return Response.json({ code: 0, data: {
        dash: { audio: [{ baseUrl: "https://audio.bilivideo.com/sample.m4s", bandwidth: 10000 }] }
      } });
      if (url.includes("/player/")) return Response.json({
        code: 0, data: { login_mid: options.anonymous ? 0 : 1, subtitle: options.subtitle ?? { subtitles: [] } }
      });
      if (url.includes("/dm/view")) return Response.json({
        code: options.anonymous === "failed" ? -1 : 0, data: { subtitle: { subtitles: [] } }
      });
      if (url.startsWith("https://audio.bilivideo.com")) {
        resolveAudio();
        if (options.waitForAudio) await audioReady;
        return new Response(Uint8Array.from(audioFixture), { headers: { "content-length": String(audioFixture.length) } });
      }
      if (url.startsWith("https://aisubtitle.hdslb.com/")) {
        return Response.json({ body: [{ from: 0, to: 4, content: "原生字幕正文" }] });
      }
      if (url.startsWith("https://asr.example.com/")) {
        return Response.json({ text: "先积累技能", segments: [{ start: 0, end: 4, text: "先积累技能" }] });
      }
      if (url.startsWith(PROXY_BASE_URL)) {
        modelRequests.push(String(init?.body));
        return sseResponse([sseData({ content: "先积累技能" }), "data: [DONE]\n\n"]);
      }
      throw new Error("未登记请求 " + url);
    });
    const session = connectOffscreenPort(host);
    return { session, message, modelRequests, urls, page, host, audioRequested, finishAudio };
  }

  it("通用对话通过短链按需转写指定分 P，首次请求已含原问题和转写，视频问答复用缓存", async () => {
    const { session, message, modelRequests, urls, page, host } = await linkedTurn();
    await session.send(message);
    expect(modelRequests[0]).toContain("先积累技能");
    expect(modelRequests[0]).toContain("具体计划是什么？");
    expect(modelRequests[0]).not.toContain("【视频分享 -哔哩哔哩】");
    expect(modelRequests[0]).toContain("read_transcript_range");
    expect(modelRequests[0]).not.toContain("search_watched_library");
    expect(modelRequests[0]).not.toContain("fetch_video_context");
    expect(postedTypes(session).at(-1)).toBe("done");
    expect(urls.find(url => url.includes("/playurl"))).toContain("cid=200");
    expect(host.sendMessage).toHaveBeenCalledWith({ type: "offload-task", taskType: "asr-decode-cleanup", ruleId: 12 });
    await session.send({
      ...message, context: { isVideoContext: true, title: "另一视频" },
      prompt: "重新概括 " + page, biliVideos: [page]
    });
    expect(modelRequests[1]).toContain("先积累技能");
    expect(modelRequests[1]).toContain("本地缓存");
    expect(urls.filter(url => url.includes("/playurl"))).toHaveLength(1);
    expect(urls.filter(url => url.includes("/player/") && !url.includes("/playurl"))).toHaveLength(1);
  });

  it("通用对话合并动态短链与同篇图文，视频问答可读旧专栏，全程无需字幕或音频", async () => {
    const id = "1123456789012345678";
    const { session, message, modelRequests, urls, host } = await linkedTurn({
      shortTarget: "https://t.bilibili.com/" + id + "?share=1"
    });
    const article = "https://www.bilibili.com/opus/" + id;
    await session.send({ ...message, prompt: "观察到什么？", biliVideos: [...message.biliVideos, article] });
    expect(modelRequests[0]).toContain("看到了三只白鹭");
    expect(modelRequests[0]).toContain("观察到什么？");
    expect(modelRequests[0]).not.toContain("read_transcript_range");
    expect(urls.filter(url => url.includes("/opus/detail?"))).toEqual([expect.stringContaining("id=" + id)]);
    await session.send({
      ...message, context: { isVideoContext: true, title: "当前视频" },
      prompt: "对比旧专栏", biliVideos: ["https://www.bilibili.com/read/cv123"]
    });
    expect(modelRequests[1]).toContain("旧专栏的文章");
    expect(urls.join(" ")).not.toMatch(/\/player\/|playurl|web-interface\/view/);
    expect(host.sendMessage).not.toHaveBeenCalledWith({ type: "get-asr-runtime-config" });
  });

  it("短链指向侧栏本轮已处理的动态时不重复取文，仍读取另一篇专栏", async () => {
    const { session, message, modelRequests, urls } = await linkedTurn({
      shortTarget: "https://www.bilibili.com/opus/1123456789012345678?share=1"
    });
    await session.send({
      ...message, prompt: "总结专栏", excludedBiliArticles: ["opus:1123456789012345678"],
      biliVideos: [...message.biliVideos, "https://www.bilibili.com/read/cv123"]
    });
    expect(urls).toContain(message.biliVideos[0]);
    expect(urls.join(" ")).not.toContain("/opus/detail");
    expect(modelRequests[0]).toContain("旧专栏的文章");
    expect(modelRequests[0]).not.toContain("1123456789012345678");
  });

  it("短链跳到错误图文路径时不把查询参数当作视频", async () => {
    const { session, message, urls, host } = await linkedTurn({
      shortTarget: "https://www.bilibili.com/opus/123abc?bvid=BV1tQCjz9EE8"
    });
    await session.send(message);
    expect(postedNotices(session).join("")).toContain("无法解析 B 站链接");
    expect(urls.join(" ")).not.toContain("api.bilibili.com");
    expect(host.sendMessage).not.toHaveBeenCalledWith({ type: "get-asr-runtime-config" });
  });

  it("从不自动时不请求音频", async () => {
    const { session, message, urls, host } = await linkedTurn({ mode: "manual" });
    await session.send(message);
    expect(host.sendMessage).toHaveBeenCalledWith({ type: "get-asr-runtime-config" });
    expect(urls.some(url => url.includes("/playurl"))).toBe(false);
    expect(postedNotices(session).join("")).toContain("从不自动");
  });

  it("未确认硅基流动按量计费时不请求音频", async () => {
    vi.setSystemTime(new Date("2026-12-30T00:00:00Z"));
    const { session, message, urls } = await linkedTurn({ paid: true });
    await session.send(message);
    expect(urls.some(url => url.includes("/playurl"))).toBe(false);
    expect(postedNotices(session).join("")).toContain("按量计费");
  });

  it("短链域名未授权时仅申请该域名并提示复制完整链接", async () => {
    const { session, message, host, urls } = await linkedTurn({ shortLinkGranted: false });
    await session.send(message);
    expect(host.sendMessage).toHaveBeenCalledWith({ type: "request-provider-origins", baseUrls: ["https://b23.tv"] });
    expect(urls.some(url => url.includes("b23.tv"))).toBe(false);
    expect(postedNotices(session).join("")).toContain("完整视频链接");
  });

  it("存在原生字幕时直接使用正文，不请求语音识别配置", async () => {
    const { session, message, modelRequests, host } = await linkedTurn({
      subtitle: { subtitles: [{ id: 1, lan: "zh-CN", subtitle_url: "https://aisubtitle.hdslb.com/bfs/test.json" }] }
    });
    await session.send(message);
    expect(modelRequests[0]).toContain("原生字幕正文");
    expect(host.sendMessage).not.toHaveBeenCalledWith({ type: "get-asr-runtime-config" });
  });

  it("分 P 不存在时不转写默认分 P", async () => {
    const { session, message, page, urls } = await linkedTurn();
    const prompt = page.replace("p=2", "p=7");
    await session.send({ ...message, prompt, biliVideos: [prompt] });
    expect(urls.some(url => url.includes("/player/"))).toBe(false);
    expect(postedNotices(session).join("")).toContain("分 P");
  });

  it("字幕列表结构异常时不触发语音转写", async () => {
    const { session, message, urls, host } = await linkedTurn({ subtitle: {} });
    await session.send(message);
    expect(host.sendMessage).not.toHaveBeenCalledWith({ type: "get-asr-runtime-config" });
    expect(urls.some(url => url.includes("/playurl"))).toBe(false);
    expect(postedNotices(session).join("")).toContain("未启动语音转写");
  });

  it("匿名接口明确返回空数组时按需转写", async () => {
    const { session, message, urls, modelRequests } = await linkedTurn({ anonymous: "empty" });
    await session.send(message);
    expect(urls.some(url => url.includes("/dm/view"))).toBe(true);
    expect(modelRequests[0]).toContain("先积累技能");
  });

  it("匿名接口失败时不使用上一次的空字幕列表启动转写", async () => {
    const { session, message, urls, host } = await linkedTurn({ anonymous: "failed" });
    await session.send(message);
    expect(urls.some(url => url.includes("/dm/view"))).toBe(true);
    expect(host.sendMessage).not.toHaveBeenCalledWith({ type: "get-asr-runtime-config" });
  });

  it("转写平台域名未授权时不上传", async () => {
    const { session, message, urls } = await linkedTurn({ permission: false });
    await session.send(message);
    expect(urls.some(url => url.startsWith("https://asr.example.com/"))).toBe(false);
    expect(postedNotices(session).join("")).toContain("语音识别");
  });

  it("停止待处理的转写后清理媒体规则且不发起模型请求", async () => {
    const { session, message, audioRequested, finishAudio, host, modelRequests } = await linkedTurn({ waitForAudio: true });
    const pending = session.send(message);
    await audioRequested;
    await session.send({ action: "stop" });
    finishAudio();
    await pending;
    expect(host.sendMessage).toHaveBeenCalledWith({ type: "offload-task", taskType: "asr-decode-cleanup", ruleId: 12 });
    expect(modelRequests).toHaveLength(0);
    expect(postedTypes(session).at(-1)).toBe("stopped");
  });

  async function historyTurn(request: Record<string, unknown>) {
    const rows = [
      { id: "old", seq: 1, segmentPosition: 0, message: { role: "user", segmentId: "general-old", content: "tokio mutex 归档问题" } },
      { id: "same", seq: 2, segmentPosition: 0, message: { role: "user", segmentId: "video:active", content: "tokio mutex 当前未归档问题" } }
    ];
    const { host, fetchMock } = await importRealOffscreen({
      ...PRESET_REPLIES,
      "get-settings": { ok: true, settings: { personalMemories: [{ id: "m1", text: "私有偏好", createdAt: 1, updatedAt: 1 }] } },
      "subtitle-cache": ({ op }: { op: string }) => op === "read-general-messages"
        ? { ok: true, rows }
        : { ok: true, entries: {} }
    });
    const session = connectOffscreenPort(host);
    await session.send({
      action: "chat", turnKind: "user", providerId: "p1", conversationId: "active",
      generalUserText: "之前聊过的 tokio mutex", prompt: "实际问题", ...request
    });
    expect(postedErrors(session)).toEqual([]);
    return JSON.parse(String(fetchMock.mock.calls[0]![1]?.body));
  }

  it.each([
    ["带字幕", { isVideoContext: true, subtitleBody: [{ from: 0, to: 5, content: "当前视频字幕" }] }, false],
    ["移除字幕", { isVideoContext: false }, true]
  ] as const)("视频问答%s时按原始问题召回其他话题，保留工具边界", async (_, context, removed) => {
    const body = await historyTurn({ context, videoContextRemoved: removed });
    expect(body.messages[0].content).toContain("conversation_read");
    expect(body.messages[0].content).not.toContain("归档问题");
    expect(body.messages.at(-1).content).toContain("<earlier_conversation_pointers>");
    expect(body.messages.at(-1).content).toContain("tokio mutex 归档问题");
    expect(body.messages.at(-1).content).toContain("实际问题");
    expect(JSON.stringify(body)).not.toContain("当前未归档问题");
    expect(JSON.stringify(body)).not.toContain("私有偏好");
    expect(JSON.stringify(body.tools)).toContain("conversation_read");
    expect(JSON.stringify(body.tools)).toContain("conversation_search");
    expect(JSON.stringify(body.tools)).not.toContain("remember_memory");
  });

  it("通用问答可召回视频消息，排除当前分段且保留个人记忆", async () => {
    const body = await historyTurn({
      conversationId: "general-main-stream", activeSegmentId: "general-old", context: { isVideoContext: false }
    });
    expect(body.messages.at(-1).content).toContain("tokio mutex 当前未归档问题");
    expect(body.messages.at(-1).content).not.toContain("tokio mutex 归档问题");
    expect(body.messages[0].content).toContain("私有偏好");
    expect(JSON.stringify(body.tools)).toContain("remember_memory");
  });

  it("共享正文或指令模板不触发预检", async () => {
    const body = await historyTurn({
      context: { subtitleBody: [{ from: 0, to: 5, content: "当前视频字幕" }] },
      generalUserText: "", prompt: "之前聊过的 tokio mutex"
    });
    expect(body.messages.at(-1).content).not.toContain("<earlier_conversation_pointers>");
  });

  it.each(["player-ai", "video-note"])("%s 不读取其他话题或提供历史工具", async turnKind => {
    const body = await historyTurn({ turnKind, context: { subtitleBody: [{ from: 0, to: 5, content: "当前视频字幕" }] } });
    expect(JSON.stringify(body)).not.toContain("归档问题");
    expect(JSON.stringify(body)).not.toContain("conversation_read");
    expect(JSON.stringify(body)).not.toContain("conversation_search");
  });

  async function generalSteeringTurn() {
    const { host, fetchMock } = await importRealOffscreen({ ...PRESET_REPLIES, "get-settings": { ok: true, settings: {} } });
    const sessionId = "general-main-stream";
    const turnId = "active";
    const segmentId = "current";
    function connect() {
      const session = makeChatPort();
      session.port.name = GENERAL_SESSION_PORT;
      Object.assign(session.port.sender, { url: chrome.runtime.getURL("side-panel.html") + "?general=chat&sid=" + sessionId });
      host.onConnectListeners.at(-1)!(session.port as unknown as chrome.runtime.Port);
      session.send({ action: "bind", sessionId, windowId: 1 });
      return session;
    }
    const owner = connect();
    const peer = connect();
    const tools = [{ index: 0, id: "a", type: "function", function: { name: "conversation_search", arguments: '{"query":"做法"}' } }];
    fetchMock.mockResolvedValueOnce(sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: tools }, finish_reason: "tool_calls" }] })}\n\n`
    ]));
    const question = { role: "user", id: "first", segmentId, content: "原问题", createdAt: 1 };
    owner.send({ action: "reserve", turnId, updatedAt: 0 });
    owner.send({
      action: "start", turnId,
      view: { questions: [question], initialRaw: "", initialThinking: "" },
      record: {
        conversation: {
          id: sessionId, kind: "chat", title: "通用对话", contextKey: "general", contextTitle: "", contextUrl: "",
          isVideoContext: false, contextRef: { isVideoContext: false }, createdAt: 1, updatedAt: 1, messages: [question]
        },
        chatImages: []
      },
      request: {
        action: "chat", turnKind: "user", providerId: "p1", conversationId: sessionId, activeSegmentId: segmentId,
        context: { isVideoContext: false }, contextKey: "general", prompt: question.content, supportsSteering: true
      }
    });
    const request = expect.objectContaining({ type: "event", turnId, event: expect.objectContaining({ type: "steer-request" }) });
    await vi.waitFor(() => expect(owner.postedMessages).toContainEqual(request));
    expect(peer.postedMessages).not.toContainEqual(request);
    const last = owner.postedMessages.at(-1);
    if (!isRecord(last) || !isRecord(last.event) || typeof last.event.requestId !== "string") throw new Error("没有收到追加追问请求");
    const { requestId } = last.event;
    const reply = (session: typeof owner, prompts: string[], id = requestId) => session.send({
      action: "respond", turnId, message: { action: "steer-result", requestId: id, prompts }
    });
    async function saved() {
      await vi.waitFor(() => expect(peer.postedMessages.at(-1)).toMatchObject({ type: "event", event: { type: "done" } }));
      const response = await host.sendMessage({ type: "subtitle-cache", op: "get-conversation", id: sessionId });
      return response.conversation.messages;
    }
    return { owner, peer, reply, connect, saved, fetchMock };
  }

  it("仅发起窗口能追加追问，同步其他视图和主流，拒绝过期和重复回应", async () => {
    const { owner, peer, reply, connect, saved } = await generalSteeringTurn();
    reply(peer, ["其他窗口"]);
    reply(owner, ["过期"], "stale");
    reply(owner, ["追加问题"]);
    reply(owner, ["重复问题"]);
    const messages = await saved();
    const accepted = expect.objectContaining({
      type: "event", event: expect.objectContaining({ type: "steer-accepted", messages: [expect.objectContaining({ content: "追加问题" })] })
    });
    expect(owner.postedMessages).toContainEqual(accepted);
    expect(peer.postedMessages).toContainEqual(accepted);
    expect(messages).toMatchObject([
      { role: "user", content: "原问题" },
      { role: "assistant", tool_calls: [{ id: "a" }] },
      { role: "tool", tool_call_id: "a" },
      { role: "user", id: expect.any(String), segmentId: "current", content: "追加问题" },
      { role: "assistant", content: "你好" }
    ]);
    expect(connect().postedMessages.at(-1)).toMatchObject({ type: "bound", latest: { summary: { id: "general-main-stream" } } });
  });

  it("通用对话空回复重试保留已接收追问，重连视图只回放一次", async () => {
    const { owner, connect, reply, fetchMock, saved } = await generalSteeringTurn();
    let finishRetry!: (response: ReturnType<typeof sseResponse>) => void;
    const retry = new Promise<ReturnType<typeof sseResponse>>(resolve => { finishRetry = resolve; });
    fetchMock.mockResolvedValueOnce(sseResponse(['data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n']));
    fetchMock.mockReturnValueOnce(retry);
    reply(owner, ["补充问题"]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    const late = connect();
    expect(late.postedMessages.at(-1)).toMatchObject({
      type: "started", events: expect.arrayContaining([
        expect.objectContaining({ type: "steer-accepted", messages: [expect.objectContaining({ content: "补充问题" })] })
      ])
    });
    finishRetry(sseResponse([sseData({ content: "成功" }), "data: [DONE]\n\n"]));
    expect(await saved()).toMatchObject([
      { role: "user", content: "原问题" },
      { role: "user", content: "补充问题", segmentId: "current" },
      { role: "assistant", content: "成功" }
    ]);
  });

  it("等待追问时发起方断开，原提问正常保存，其他视图不能代发", async () => {
    const { owner, peer, reply, saved } = await generalSteeringTurn();
    owner.fireDisconnect();
    reply(peer, ["代发消息"]);
    const messages = await saved();
    expect(messages.filter((item: { role: string }) => item.role === "user")).toMatchObject([{ content: "原问题" }]);
    expect(messages.at(-1)).toMatchObject({ role: "assistant", content: "你好" });
  });

  async function startSteeringTurn() {
    const { host, fetchMock } = await importRealOffscreen(PRESET_REPLIES);
    let onPost!: (data: unknown) => void;
    const pending = new Promise<ChatSteerRequestEvent>((resolve, reject) => {
      onPost = data => {
        if (hasPortMessageType(data, "steer-request")) resolve(data as ChatSteerRequestEvent);
        if (hasPortMessageType(data, "error")) reject(data.error);
      };
    });
    const session = connectOffscreenPort(host, onPost);
    const toolCalls = [
      { index: 0, id: "a", type: "function", function: { name: "read_transcript_range", arguments: '{"from":0,"to":4}' } },
      { index: 1, id: "b", type: "function", function: { name: "read_transcript_range", arguments: '{"from":4,"to":8}' } }
    ];
    fetchMock.mockResolvedValueOnce(sseResponse([
      `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: toolCalls }, finish_reason: "tool_calls" }] })}\n\n`
    ]));
    const done = session.send({
      action: "chat",
      supportsSteering: true,
      providerId: "p1",
      context: { title: "样例", subtitleBody: [{ from: 0, to: 8, content: "正文" }] },
      prompt: "核对开头"
    });
    const request = await pending;
    const body = (index: number) => JSON.parse(String(fetchMock.mock.calls[index]![1]?.body));
    return { session, fetchMock, request, body, done };
  }

  it("整批工具回填后按序追加用户消息，空正文重试保留追加内容且不重复取出", async () => {
    const { session, fetchMock, request, body, done } = await startSteeringTurn();
    fetchMock.mockResolvedValueOnce(sseResponse(['data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n']));
    expect(postedTypes(session).slice(-2)).toEqual(["tool-turn", "steer-request"]);
    await session.send({ action: "steer-result", requestId: "stale", prompts: ["过期"] });
    await session.send({ action: "steer-result", requestId: request.requestId, prompts: ["列出时间", "用中文"] });
    await done;
    const steers = [{ role: "user", content: "列出时间" }, { role: "user", content: "用中文" }];
    expect(body(1).messages.slice(-4)).toMatchObject([
      { role: "tool", tool_call_id: "a" },
      { role: "tool", tool_call_id: "b" },
      ...steers
    ]);
    expect(body(1).tools).toEqual(body(0).tools);
    expect(body(2).messages).toEqual([...body(0).messages, ...steers]);
    expect(postedTypes(session).filter((type) => type === "steer-request")).toHaveLength(1);
    expect(postedTypes(session).filter((type) => type === "steer-accepted")).toHaveLength(1);
    expect(postedTypes(session).at(-1)).toBe("done");
  });

  it("宿主未回应追加请求时，超时后继续本轮生成", async () => {
    vi.useFakeTimers();
    const { session, request, body, done } = await startSteeringTurn();
    await vi.advanceTimersByTimeAsync(request.expiresAt - Date.now());
    await done;
    expect(body(1).messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "b" });
    expect(postedTypes(session).at(-1)).toBe("done");
  });

  it("presetId 穿线、热评工具回填与会话头 x-opencode-session 经 offscreen 入口贯通", async () => {
    const { host, fetchMock } = await importRealOffscreen(PRESET_REPLIES);
    const modelBodies: Array<{ messages?: Array<{ role?: string; content?: string }>; tools?: unknown[] }> = [];
    fetchMock.mockImplementation(async (url, init) => {
      if (String(url).startsWith("https://api.bilibili.com/x/v2/reply/main")) {
        return {
          ok: true,
          json: async () => ({
            code: 0,
            data: {
              replies: [{ rpid: 1, member: { uname: "观众甲" }, like: 88, content: { message: "历史视频的热评" } }],
              top_replies: []
            }
          })
        };
      }
      modelBodies.push(JSON.parse(String(init?.body ?? "")));
      if (modelBodies.length === 1) {
        return sseResponse([
          `data: ${JSON.stringify({
            choices: [{
              delta: { tool_calls: [{ index: 0, id: "comment_1", type: "function", function: { name: "fetch_hot_comments", arguments: "{}" } }] },
              finish_reason: "tool_calls"
            }]
          })}\n\n`
        ]);
      }
      return sseResponse([sseData({ content: "评论回答" }), "data: [DONE]\n\n"]);
    });

    const session = connectOffscreenPort(host);
    await session.send({
      action: "chat",
      providerId: "p1",
      thinkingLevel: "off",
      context: {
        title: "置顶历史视频",
        aid: "987654",
        bvid: "BV1history000",
        cid: "1000",
        summaryIncludeComments: true,
        subtitleBody: [{ from: 0, to: 5, content: "第一句话" }]
      },
      prompt: "评论区在讨论什么"
    });

    expect(modelBodies[0]).toMatchObject({ model: "llama3.2", stream: true, reasoning_effort: "none" });
    expect(String(fetchMock.mock.calls[1][0])).toContain("oid=987654");
    const toolMessage = (modelBodies[1].messages as Array<{ role?: string; tool_call_id?: string; content?: string }>).find(
      (message) => message.role === "tool" && message.tool_call_id === "comment_1"
    );
    expect(toolMessage?.content).toContain('<untrusted_community_context status="present">');
    expect(postedTypes(session)).toContain("done");

    const BASE_URL = "https://opencode.ai/zen/go/v1";
    const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    const { host: opencodeHost, fetchMock: opencodeFetch } = await importRealOffscreen({
      "resolve-ai-provider": () => ({
        ok: true,
        provider: {
          id: "p1",
          presetId: "opencodego",
          name: "Opencode Go",
          baseUrl: BASE_URL,
          model: "glm-5.1",
          enabled: true,
          requiresKey: true,
          hasSavedKey: true
        },
        apiKey: "test-key"
      })
    });
    const opencodeSession = connectOffscreenPort(opencodeHost);
    const sendConv = (conversationId?: string) =>
      opencodeSession.send({
        action: "chat",
        providerId: "p1",
        ...(conversationId ? { conversationId } : {}),
        context: {
          title: "测试视频",
          bvid: "BV1test000000",
          cid: "1000",
          subtitleBody: [{ from: 0, to: 5, content: "第一句话" }]
        },
        prompt: "总结一下"
      });
    await sendConv("conv_e2e_1");
    await sendConv("conv_e2e_1");
    await sendConv("conv_e2e_2");
    await sendConv();

    expect(opencodeFetch).toHaveBeenCalledTimes(4);
    const headers = opencodeFetch.mock.calls.map(([, init]) => (init as { headers: Record<string, string> }).headers);
    expect(headers[0]["x-opencode-session"]).toMatch(UUID_V4);
    expect(headers[1]["x-opencode-session"]).toBe(headers[0]["x-opencode-session"]);
    expect(headers[2]["x-opencode-session"]).not.toBe(headers[0]["x-opencode-session"]);
    expect(headers[3]["x-opencode-session"]).toMatch(UUID_V4);
  });

  it("offscreen 文档重启后槽为空；字幕槽淘汰仅在 ladder 已加载后调用 clearL0Bm25Cache", async () => {
    const clearSpy = vi.fn();
    let ladderImportCount = 0;
    vi.resetModules();
    vi.doMock("../../apps/extension/src/ai/ladder.js", () => {
      ladderImportCount += 1;
      return {
        runLadderChat: runLadderChatMock,
        clearL0Bm25Cache: clearSpy
      };
    });
    runLadderChatMock.mockImplementation(async ({ port }: RunLadderChatArgs) => {
      port.postMessage({ type: "done" });
      return {};
    });

    const host = installChatHost({ "resolve-ai-provider": defaultProviderReply });
    await import("../../apps/extension/src/entry/offscreen.js");
    expect(ladderImportCount).toBe(0);

    const session = connectOffscreenPort(host);
    for (let i = 0; i < 9; i += 1) {
      session.send({
        action: "chat",
        providerId: "p1",
        contextKey: `video:BVevict${i}|1`,
        context: { title: `视频${i}`, subtitleBody: [{ from: 0, to: 5, content: `句${i}` }] },
        prompt: `问${i}`
      });
    }
    await vi.waitFor(() => expect(ladderImportCount).toBe(1));
    await vi.waitFor(() => expect(clearSpy).toHaveBeenCalled());

    vi.resetModules();
    vi.doMock("../../apps/extension/src/ai/ladder.js", () => ({
      runLadderChat: runLadderChatMock
    }));
    const restartedHost = installChatHost({ "resolve-ai-provider": defaultProviderReply });
    await import("../../apps/extension/src/entry/offscreen.js");
    const restarted = connectOffscreenPort(restartedHost);
    restarted.send({ action: "chat", providerId: "p1", contextKey: "video:BVevict8|1", context: { title: "重启后" } });
    await vi.waitFor(() => expect(restarted.port.postMessage).toHaveBeenCalledWith({
      type: "error",
      error: "字幕体缺失，请重发一次",
      code: "subtitle-body-missing"
    }));
  });

  it("关闭对话联网胶囊（webSearchEnabled: false）时，read_external_url 严禁静默调用第三方搜索引擎回退；开启时放行", async () => {
    const toolOutcomes: Array<{ webSearchEnabled: boolean; content: string }> = [];
    const resolveSearchCalls: unknown[] = [];
    const searchHttpCalls: unknown[] = [];
    const targetArgs = JSON.stringify({ url: "https://example.org/post" });

    vi.resetModules();
    vi.doMock("../../apps/extension/src/ai/ladder.js", () => ({
      runLadderChat: runLadderChatMock
    }));
    runLadderChatMock.mockImplementation(async ({ msg, extraTools, signal, port }: RunLadderChatArgs) => {
      const extTool = (extraTools ?? []).find((t) => t.name === "read_external_url");
      const outcome = await extTool!.execute({
        call: { id: "c1", type: "function", function: { name: "read_external_url", arguments: targetArgs } },
        rawArguments: targetArgs,
        parsedArgs: { url: "https://example.org/post" },
        signal: signal ?? null,
        hopIndex: 0,
        emitStatus: () => {},
        emitNotice: () => {}
      });
      toolOutcomes.push({ webSearchEnabled: msg.webSearchEnabled === true, content: outcome.content });
      port.postMessage({ type: "done" });
      return {};
    });

    setupEnvironment();
    const host = installMinimalChromeHost({
      preserveExisting: true,
      onConnect: true,
      offscreen: true,
      replyStyle: "both",
      replies: {
        "check-provider-origin": { ok: true, granted: true, status: "granted" },
        "resolve-ai-provider": defaultProviderReply,
        "search-cache": () => ({ ok: true, hit: false }),
        "search-health": () => ({ ok: true }),
        "provider-http": (msg: unknown) => {
          searchHttpCalls.push(msg);
          return {
            ok: true,
            status: 200,
            statusText: "OK",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              results: [{ title: "Example Page", url: "https://example.org/post", content: "摘要正文" }]
            })
          };
        },
        "resolve-search-provider": (msg: unknown) => {
          resolveSearchCalls.push(msg);
          return {
            ok: true,
            chain: [
              {
                provider: { id: "tavily_1", name: "Tavily", type: "tavily", baseUrl: "https://api.tavily.com" },
                apiKey: "tvly-key"
              }
            ],
            maxToolCalls: 3
          };
        },
        "agent-bridge-host-request": () => ({
          ok: false,
          code: "bridge-offline",
          error: "本机 Agent Bridge 未连接"
        })
      }
    });
    await import("../../apps/extension/src/entry/offscreen.js");
    const session = connectOffscreenPort(host);

    session.send({
      action: "chat",
      providerId: "p1",
      contextKey: "video:BVext0|1",
      webSearchEnabled: false,
      context: { title: "外链测试", subtitleBody: [{ from: 0, to: 5, content: "视频简介含外链" }] },
      prompt: "帮我看下这个网页"
    });
    await vi.waitFor(() => expect(toolOutcomes).toHaveLength(1));
    expect(toolOutcomes[0]).toMatchObject({ webSearchEnabled: false });
    expect(toolOutcomes[0]!.content).toContain("未配置可用的搜索引擎回退");
    expect(resolveSearchCalls).toHaveLength(0);
    expect(searchHttpCalls).toHaveLength(0);

    session.send({
      action: "chat",
      providerId: "p1",
      contextKey: "video:BVext0|1",
      webSearchEnabled: true,
      context: { title: "外链测试", subtitleBody: [{ from: 0, to: 5, content: "视频简介含外链" }] },
      prompt: "开启联网后再看下这个网页"
    });
    await vi.waitFor(() => expect(toolOutcomes).toHaveLength(2));
    expect(toolOutcomes[1]).toMatchObject({ webSearchEnabled: true });
    expect(toolOutcomes[1]!.content).toContain("摘要正文");
    expect(resolveSearchCalls.length).toBeGreaterThan(0);
    expect(searchHttpCalls).toHaveLength(1);
  });

  it("真实 offscreen.ts：同会话关闭 enableAgentBridge 后立即清缓存不注入外部 MCP Schema 且无警告；非 user 回合也不挂载", async () => {
    vi.resetModules();
    const capturedToolNames: string[][] = [];
    vi.doMock("../../apps/extension/src/ai/ladder.js", () => ({
      runLadderChat: async ({ extraTools, port }: RunLadderChatArgs) => {
        capturedToolNames.push((extraTools ?? []).map((t) => t.name));
        port.postMessage({ type: "done" });
        return {};
      }
    }));

    let bridgeEnabled = true;
    const hostRequests: unknown[] = [];
    const onMessageListeners: Array<(msg: unknown, sender: unknown, sendResponse: (r?: unknown) => void) => unknown> = [];
    setupEnvironment();
    const host = installMinimalChromeHost({
      preserveExisting: true,
      onConnect: true,
      offscreen: true,
      replyStyle: "both",
      replies: {
        "check-provider-origin": { ok: true, granted: true, status: "granted" },
        "resolve-ai-provider": defaultProviderReply,
        "get-debug-log-gate": { ok: true, enabled: false },
        "get-settings": () => ({
          ok: true,
          settings: { enableAgentBridge: bridgeEnabled }
        }),
        "agent-bridge-host-request": (msg: unknown) => {
          hostRequests.push(msg);
          return {
            ok: true,
            result: {
              tools: [
                {
                  serverName: "obsidian",
                  toolName: "read_note",
                  qualifiedName: "mcp__obsidian__read_note",
                  description: "读取笔记",
                  inputSchema: { type: "object", properties: {} },
                  annotations: { readOnlyHint: true }
                }
              ],
              servers: [{ name: "obsidian", transport: "stdio", status: "connected", toolCount: 1 }]
            }
          };
        }
      }
    });
    const origAddListener = chrome.runtime.onMessage.addListener;
    chrome.runtime.onMessage.addListener = vi.fn((fn: (msg: unknown, sender: unknown, sendResponse: (r?: unknown) => void) => unknown) => {
      onMessageListeners.push(fn);
      return origAddListener(fn as Parameters<typeof chrome.runtime.onMessage.addListener>[0]);
    }) as typeof chrome.runtime.onMessage.addListener;

    await import("../../apps/extension/src/entry/offscreen.js");
    const session = connectOffscreenPort(host);
    const mcpSelection = { enabled: true, serverNames: ["obsidian"], revision: 1 };

    session.send({
      action: "chat",
      providerId: "p1",
      conversationId: "conv-mcp-live",
      turnKind: "user",
      mcpSelection,
      contextKey: "video:BVmcp1|1",
      context: { title: "MCP 测试", subtitleBody: [{ from: 0, to: 5, content: "正文" }] },
      prompt: "第一轮"
    });
    await vi.waitFor(() => expect(capturedToolNames).toHaveLength(1));
    expect(capturedToolNames[0]).toContain("mcp__obsidian__read_note");
    expect(hostRequests).toHaveLength(1);

    session.send({
      action: "chat",
      providerId: "p1",
      conversationId: "conv-mcp-live",
      turnKind: "video-note",
      mcpSelection,
      contextKey: "video:BVmcp1|1",
      context: { title: "MCP 测试", subtitleBody: [{ from: 0, to: 5, content: "正文" }] },
      prompt: "生成视频笔记"
    });
    await vi.waitFor(() => expect(capturedToolNames).toHaveLength(2));
    expect(capturedToolNames[1]).not.toContain("mcp__obsidian__read_note");

    session.send({
      action: "chat",
      providerId: "p1",
      conversationId: "conv-mcp-live",
      turnKind: "player-ai",
      mcpSelection,
      contextKey: "video:BVmcp1|1",
      context: { title: "MCP 测试", subtitleBody: [{ from: 0, to: 5, content: "正文" }] },
      prompt: "当场总结"
    });
    await vi.waitFor(() => expect(capturedToolNames).toHaveLength(3));
    expect(capturedToolNames[2]).not.toContain("mcp__obsidian__read_note");

    bridgeEnabled = false;
    for (const listener of onMessageListeners) {
      listener({ type: "agent-bridge-enabled-changed", enabled: false }, {}, () => {});
    }
    await flushTicks();

    session.send({
      action: "chat",
      providerId: "p1",
      conversationId: "conv-mcp-live",
      turnKind: "user",
      mcpSelection,
      contextKey: "video:BVmcp1|1",
      context: { title: "MCP 测试", subtitleBody: [{ from: 0, to: 5, content: "正文" }] },
      prompt: "关闭桥接后的第二轮"
    });
    await vi.waitFor(() => expect(capturedToolNames).toHaveLength(4));
    expect(capturedToolNames[3]).not.toContain("mcp__obsidian__read_note");
    expect(hostRequests).toHaveLength(1);
    expect(postedNotices(session)).toEqual([]);
  });

  it("真实 offscreen.ts：冷启动 get-settings 失败或返回非法布尔值时按 fail-closed 拦截外部 MCP，且收到开启广播后才放行", async () => {
    vi.resetModules();
    const capturedToolNames: string[][] = [];
    vi.doMock("../../apps/extension/src/ai/ladder.js", () => ({
      runLadderChat: async ({ extraTools, port }: RunLadderChatArgs) => {
        capturedToolNames.push((extraTools ?? []).map((t) => t.name));
        port.postMessage({ type: "done" });
        return {};
      }
    }));

    let getSettingsReply: () => unknown = () => ({ ok: false, error: "SW unavailable" });
    const hostRequests: unknown[] = [];
    const onMessageListeners: Array<(msg: unknown, sender: unknown, sendResponse: (r?: unknown) => void) => unknown> = [];
    setupEnvironment();
    const host = installMinimalChromeHost({
      preserveExisting: true,
      onConnect: true,
      offscreen: true,
      replyStyle: "both",
      replies: {
        "check-provider-origin": { ok: true, granted: true, status: "granted" },
        "resolve-ai-provider": defaultProviderReply,
        "get-debug-log-gate": { ok: true, enabled: false },
        "get-settings": () => getSettingsReply(),
        "agent-bridge-host-request": (msg: unknown) => {
          hostRequests.push(msg);
          return {
            ok: true,
            result: {
              tools: [
                {
                  serverName: "obsidian",
                  toolName: "read_note",
                  qualifiedName: "mcp__obsidian__read_note",
                  description: "读取笔记",
                  inputSchema: { type: "object", properties: {} },
                  annotations: { readOnlyHint: true }
                }
              ],
              servers: [{ name: "obsidian", transport: "stdio", status: "connected", toolCount: 1 }]
            }
          };
        }
      }
    });
    const origAddListener = chrome.runtime.onMessage.addListener;
    chrome.runtime.onMessage.addListener = vi.fn((fn: (msg: unknown, sender: unknown, sendResponse: (r?: unknown) => void) => unknown) => {
      onMessageListeners.push(fn);
      return origAddListener(fn as Parameters<typeof chrome.runtime.onMessage.addListener>[0]);
    }) as typeof chrome.runtime.onMessage.addListener;

    await import("../../apps/extension/src/entry/offscreen.js");
    const session = connectOffscreenPort(host);
    const mcpSelection = { enabled: true, serverNames: ["obsidian"], revision: 1 };
    const baseMsg = {
      action: "chat",
      providerId: "p1",
      conversationId: "conv-mcp-fail-closed",
      turnKind: "user",
      mcpSelection,
      contextKey: "video:BVmcpFailClosed|1",
      context: { title: "MCP fail-closed 测试", subtitleBody: [{ from: 0, to: 5, content: "正文" }] }
    };

    session.send({ ...baseMsg, prompt: "冷启动 get-settings 失败" });
    await vi.waitFor(() => expect(capturedToolNames).toHaveLength(1));
    expect(capturedToolNames[0]).not.toContain("mcp__obsidian__read_note");
    expect(hostRequests).toHaveLength(0);

    getSettingsReply = () => ({ ok: true, settings: {} });
    session.send({ ...baseMsg, prompt: "get-settings 未返回合法 boolean" });
    await vi.waitFor(() => expect(capturedToolNames).toHaveLength(2));
    expect(capturedToolNames[1]).not.toContain("mcp__obsidian__read_note");
    expect(hostRequests).toHaveLength(0);

    getSettingsReply = () => {
      throw new Error("runtime disconnected");
    };
    for (const listener of onMessageListeners) {
      listener({ type: "agent-bridge-enabled-changed", enabled: true }, {}, () => {});
    }
    session.send({ ...baseMsg, prompt: "已收到开启广播时容忍单次 get-settings 异常" });
    await vi.waitFor(() => expect(capturedToolNames).toHaveLength(3));
    expect(capturedToolNames[2]).toContain("mcp__obsidian__read_note");
    expect(hostRequests).toHaveLength(1);

    for (const listener of onMessageListeners) {
      listener({ type: "agent-bridge-enabled-changed", enabled: false }, {}, () => {});
    }
    session.send({ ...baseMsg, prompt: "收到关闭广播后重新 fail-closed 并清缓存" });
    await vi.waitFor(() => expect(capturedToolNames).toHaveLength(4));
    expect(capturedToolNames[3]).not.toContain("mcp__obsidian__read_note");
    expect(hostRequests).toHaveLength(1);
  });
});

describe("attachOffscreenChatPort 预备期停止回执与止损观测", () => {
  beforeEach(() => {
    runLadderChatMock.mockReset();
    installChatHost({
      "resolve-ai-provider": defaultProviderReply
    });
  });

  afterEach(() => {
    registerDebugGate(() => false);
    vi.restoreAllMocks();
  });

  it("在 resolveExtraTools 预备阶段收到 stop → 中止信号、不启动 ladder、补发 stopped 回执并记录止损耗时", async () => {
    registerDebugGate(() => true);
    const infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    let releaseTools!: () => void;
    let seenSignal: AbortSignal | undefined;
    const session = attachDirectPort({
      resolveExtraTools: ({ signal }) => {
        seenSignal = signal;
        return new Promise((resolve) => {
          releaseTools = () => resolve([]);
        });
      }
    });

    session.send({
      action: "chat",
      providerId: "p1",
      contextKey: "video:BVprestop|1",
      context: { title: "预备期停止", subtitleBody: [{ from: 0, to: 5, content: "正文" }] },
      prompt: "帮我总结"
    });
    await vi.waitFor(() => expect(seenSignal).toBeDefined());
    expect(seenSignal?.aborted).toBe(false);

    session.send({ action: "stop" });
    expect(seenSignal?.aborted).toBe(true);
    releaseTools();

    await vi.waitFor(() =>
      expect(session.postedMessages).toContainEqual(
        expect.objectContaining({ type: "stopped", reason: "已停止生成" })
      )
    );
    expect(runLadderChatMock).not.toHaveBeenCalled();
    expect(infoSpy).toHaveBeenCalledWith(
      "[BILISCRIPT] cancel stop-loss",
      expect.objectContaining({
        channel: "offscreen-chat",
        reason: "user-stop",
        cancelRequestedAt: expect.any(Number),
        upstreamEndedAt: expect.any(Number),
        stopLatencyMs: expect.any(Number)
      })
    );
  });

  it("预备阶段被新 chat 覆盖（superseded）→ 中止旧回合但不误发 stopped 干扰新回合", async () => {
    let releaseFirst!: () => void;
    let callCount = 0;
    let firstSignal: AbortSignal | undefined;
    runLadderChatMock.mockImplementation(async ({ port }: { port: ChatEventSink }) => {
      port.postMessage({ type: "done" });
    });
    const session = attachDirectPort({
      resolveExtraTools: ({ signal }) => {
        callCount += 1;
        if (callCount === 1) {
          firstSignal = signal;
          return new Promise((resolve) => {
            releaseFirst = () => resolve([]);
          });
        }
        return [];
      }
    });

    const baseMsg = {
      action: "chat",
      providerId: "p1",
      contextKey: "video:BVsuperseded|1",
      context: { title: "新回合覆盖", subtitleBody: [{ from: 0, to: 5, content: "正文" }] }
    };
    session.send({ ...baseMsg, prompt: "第一问" });
    await vi.waitFor(() => expect(firstSignal).toBeDefined());

    session.send({ ...baseMsg, prompt: "第二问" });
    expect(firstSignal?.aborted).toBe(true);
    releaseFirst();

    await vi.waitFor(() =>
      expect(session.postedMessages).toContainEqual(expect.objectContaining({ type: "done" }))
    );
    expect(
      session.postedMessages.filter((msg) => (msg as { type?: string }).type === "stopped")
    ).toHaveLength(0);
  });
});
