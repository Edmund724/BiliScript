import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { ASR_PROBE_TIMEOUT_MS } from "../../apps/extension/src/asr/protocol.js";

function createMockProbePort() {
  const listeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const posted: unknown[] = [];
  return {
    name: "asr-decode",
    posted,
    postMessage: vi.fn((msg: unknown) => posted.push(msg)),
    onMessage: {
      addListener: (fn: (msg: unknown) => void) => listeners.add(fn),
      removeListener: (fn: (msg: unknown) => void) => listeners.delete(fn)
    },
    onDisconnect: {
      addListener: (fn: () => void) => disconnectListeners.add(fn),
      removeListener: (fn: () => void) => disconnectListeners.delete(fn)
    },
    disconnect: vi.fn(),
    _emit: (msg: unknown) => listeners.forEach((fn) => fn(msg)),
    _emitDisconnect: () => disconnectListeners.forEach((fn) => fn())
  };
}

function installChromeStub(
  options: {
    ensureReply?: unknown;
    ensureThrows?: boolean;
    autoAck?: boolean | ((index: number) => boolean);
  } = {}
) {
  const connections: Array<ReturnType<typeof createMockProbePort>> = [];
  const sendMessage = vi.fn((message: { type?: string }, callback?: (resp: unknown) => void) => {
    if (message?.type === "ensure-offscreen") {
      if (options.ensureThrows) {
        throw new Error("no receiving end");
      }
      callback?.(options.ensureReply ?? { ok: true, ensured: true });
      return undefined;
    }
    callback?.({ ok: true });
    return undefined;
  });
  const connect = vi.fn(() => {
    const port = createMockProbePort();
    const index = connections.length;
    connections.push(port);
    const autoAck = typeof options.autoAck === "function" ? options.autoAck(index) : options.autoAck !== false;
    if (autoAck) {
      queueMicrotask(() => port._emit({ __offscreenAck: true }));
    }
    return port;
  });
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    runtime: { ...globalThis.chrome.runtime, sendMessage, connect }
  });
  return { connect, connections, sendMessage };
}

const PROBE_INPUT = {
  type: "openai-transcriptions",
  baseUrl: "https://api.siliconflow.cn/v1",
  model: "XingChenAGI/XingChenASR-V3.2",
  apiKey: "sk-draft",
  language: "auto"
};

beforeEach(() => {
  resetModuleState();
});

async function loadBridge() {
  return import("../../apps/extension/src/asr/offscreen-bridge.page.js");
}

describe("探针客户端：任务下发与回执", () => {
  it("幂等端口 ACK 前断连自动重试一次，并继续按业务协议下发探针", async () => {
    const { connections } = installChromeStub({ autoAck: (index) => index > 0 });
    const bridge = await loadBridge();

    const promise = bridge.probeAsrProviderViaOffscreen(PROBE_INPUT);
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    expect(connections[0].posted).toEqual([]);
    connections[0]._emitDisconnect();

    await vi.waitFor(() => expect(connections).toHaveLength(2));
    expect(connections[1].posted).toEqual([{ action: "asr-probe", task: PROBE_INPUT }]);
    connections[1]._emit({ __offscreenAck: true });
    connections[1]._emit({ type: "probe-result", ok: true });

    expect(await promise).toEqual({ ok: true });
    expect(connections[1].disconnect).toHaveBeenCalledTimes(1);
  });

  it("草稿 provider 随 asr-probe 任务过去（含新输 Key 与语言档位），成功后断开端口", async () => {
    const { connect, connections } = installChromeStub();
    const bridge = await loadBridge();

    const promise = bridge.probeAsrProviderViaOffscreen(PROBE_INPUT);
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    const port = connections[0];

    expect(connect).toHaveBeenCalledWith({ name: "asr-decode" });
    expect(port.posted).toEqual([{ action: "asr-probe", task: PROBE_INPUT }]);

    port._emit({ type: "probe-result", ok: true });
    expect(await promise).toEqual({ ok: true });
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });

  it("回执失败：文案原样透传（与实际转写同一串），不吞报文", async () => {
    const { connections } = installChromeStub();
    const bridge = await loadBridge();

    const promise = bridge.probeAsrProviderViaOffscreen(PROBE_INPUT);
    await vi.waitFor(() => expect(connections).toHaveLength(1));

    connections[0]._emit({
      type: "probe-result",
      ok: false,
      error: 'HTTP 401: {"code":30014,"data":null,"message":"Token is invalid."}',
      kind: "asr-auth",
      status: 401
    });

    expect(await promise).toEqual({
      ok: false,
      error: 'HTTP 401: {"code":30014,"data":null,"message":"Token is invalid."}'
    });
  });

  it("其他类型消息（如解码通道的 done）不误收为探针回执", async () => {
    const { connections } = installChromeStub();
    const bridge = await loadBridge();

    const promise = bridge.probeAsrProviderViaOffscreen(PROBE_INPUT);
    await vi.waitFor(() => expect(connections).toHaveLength(1));

    connections[0]._emit({ type: "done", totalChunks: 0, skippedSegments: 0, failedChunks: 0 });
    connections[0]._emit({ type: "probe-result", ok: true });

    expect(await promise).toEqual({ ok: true });
  });
});

describe("探针客户端：未等到回执一律不报通过", () => {
  it("offscreen 文档自愈失败 → 回可读错误，连端口都不连", async () => {
    const { connect } = installChromeStub({ ensureReply: { ok: false, error: "offscreen 创建失败" } });
    const bridge = await loadBridge();

    expect(await bridge.probeAsrProviderViaOffscreen(PROBE_INPUT)).toEqual({
      ok: false,
      error: "offscreen 创建失败"
    });
    expect(connect).not.toHaveBeenCalled();
  });

  it("端口连上即断（文档未就绪）→ 回可读错误，不当成通过", async () => {
    const { connections } = installChromeStub();
    const bridge = await loadBridge();

    const promise = bridge.probeAsrProviderViaOffscreen(PROBE_INPUT);
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    connections[0]._emitDisconnect();

    const out = await promise;
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toContain("断开");
  });

  it("超时（ASR_PROBE_TIMEOUT_MS 无回执）→ 回可读错误并断开端口", async () => {
    const { connections } = installChromeStub();
    const bridge = await loadBridge();
    vi.useFakeTimers();

    const promise = bridge.probeAsrProviderViaOffscreen(PROBE_INPUT);
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(ASR_PROBE_TIMEOUT_MS);

    const out = await promise;
    expect(out.ok).toBe(false);
    expect(out.ok ? "" : out.error).toContain("超时");
    expect(connections[0].disconnect).toHaveBeenCalledTimes(1);
  });
});

describe("探针客户端：不占防盗链规则", () => {
  it("不经 offload-task 的 prepare/cleanup（探针不发音轨请求，不分配 DNR 规则 id）", async () => {
    const { sendMessage, connections } = installChromeStub();
    const bridge = await loadBridge();

    const promise = bridge.probeAsrProviderViaOffscreen(PROBE_INPUT);
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    connections[0]._emit({ type: "probe-result", ok: true });
    await promise;

    const offloadCalls = sendMessage.mock.calls.filter(
      (call) => (call[0] as { type?: string })?.type === "offload-task"
    );
    expect(offloadCalls).toEqual([]);
  });
});
