import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { resetModuleState } from "../setup.js";

function createFakePort() {
  const messageListeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const posted: unknown[] = [];
  return {
    name: "asr-dictation",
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

function installChromeStub(options: {
  ensureReply?: unknown;
  autoAck?: (index: number) => boolean;
} = {}) {
  const connections: Array<ReturnType<typeof createFakePort>> = [];
  const sendMessage = vi.fn((message: { type?: string }, callback?: (resp: unknown) => void) => {
    if (message?.type === "ensure-offscreen") {
      callback?.(options.ensureReply ?? { ok: true, ensured: true });
      return undefined;
    }
    callback?.({ ok: true });
    return undefined;
  });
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
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    runtime: { ...globalThis.chrome.runtime, lastError: null, sendMessage, connect }
  });
  return { connect, connections, sendMessage };
}

beforeEach(() => {
  resetModuleState();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function loadClient() {
  return import("../../apps/extension/src/asr/dictation-client.js");
}

describe("听写离屏客户端接线", () => {
  it("ACK 前断连的幂等端口自动重建重试一次，ACK 帧不进入业务结果协议", async () => {
    const { connections } = installChromeStub({ autoAck: (index) => index > 0 });
    const { transcribeDictation } = await loadClient();
    const pcm = new Float32Array([1, -2]);
    const promise = transcribeDictation("dict-key", pcm, new AbortController().signal);

    await vi.waitFor(() => expect(connections).toHaveLength(1));
    expect(connections[0].posted).toEqual([]);
    connections[0].emitDisconnect();

    await vi.waitFor(() => expect(connections).toHaveLength(2));
    await vi.waitFor(() => expect(connections[1].posted).toHaveLength(1));
    expect(connections[1].posted[0]).toEqual({
      key: "dict-key",
      pcmBase64: bytesToBase64(new Uint8Array(pcm.buffer))
    });
    connections[1].emitMessage({ __offscreenAck: true });
    connections[1].emitMessage({ ok: true, text: "转写结果" });

    await expect(promise).resolves.toBe("转写结果");
    expect(connections[0].posted).toEqual([]);
    expect(connections[1].disconnect).toHaveBeenCalledTimes(1);
  });

  it("ACK 确认后业务断连给出可读提示", async () => {
    const { connect, connections } = installChromeStub();
    const { transcribeDictation } = await loadClient();
    const promise = transcribeDictation("dict-key", new Float32Array([1]), new AbortController().signal);

    await vi.waitFor(() => expect(connections).toHaveLength(1));
    await vi.waitFor(() => expect(connections[0].posted).toHaveLength(1));
    connections[0].emitDisconnect();

    await expect(promise).rejects.toThrow("语音识别连接已中断，请重新录音。");
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("ensure 失败保留可读启动错误且不建立端口", async () => {
    const { connect } = installChromeStub({ ensureReply: { ok: false, status: "ipc-error" } });
    const { transcribeDictation } = await loadClient();

    await expect(
      transcribeDictation("dict-key", new Float32Array([1]), new AbortController().signal)
    ).rejects.toThrow("无法启动语音识别服务，请刷新页面后重试。");
    expect(connect).not.toHaveBeenCalled();
  });
});
