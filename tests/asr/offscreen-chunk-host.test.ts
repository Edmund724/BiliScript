import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

function createMockAsrPort() {
  const listeners = new Set<(msg: unknown) => void>();
  const disconnectListeners = new Set<() => void>();
  const posted: unknown[] = [];
  return {
    name: "asr-decode",
    posted,
    postMessage: vi.fn((msg: unknown) => posted.push(msg)),
    onMessage: { addListener: (fn: (msg: unknown) => void) => listeners.add(fn) },
    onDisconnect: { addListener: (fn: () => void) => disconnectListeners.add(fn) },
    disconnect: vi.fn(),
    _listeners: listeners,
    _disconnectListeners: disconnectListeners,
    _emit: (msg: unknown) => listeners.forEach((fn) => fn(msg)),
    _emitDisconnect: () => disconnectListeners.forEach((fn) => fn())
  };
}

function installConnectMock() {
  const connections: Array<ReturnType<typeof createMockAsrPort>> = [];
  const sendMessage = vi.fn((_message, callback) => {
    callback?.({ ok: true, ruleId: 32001 });
    return undefined;
  });
  const connect = vi.fn(() => {
    const port = createMockAsrPort();
    connections.push(port);
    return port;
  });
  vi.stubGlobal("chrome", {
    ...globalThis.chrome,
    runtime: {
      ...globalThis.chrome.runtime,
      sendMessage,
      connect
    }
  });
  return { connect, connections, sendMessage };
}

beforeEach(() => {
  resetModuleState();
});

describe("createOffscreenChunkHost 文本结果收包", () => {
  it("任务参数透传：audioUrl/backupUrls，不再携带 chunkSeconds（切片计划由 offscreen 决定）", async () => {
    const { connect, connections } = installConnectMock();
    const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
    const host = bridge.createOffscreenChunkHost();

    const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: ["https://y/a.m4s"] });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(connect).toHaveBeenCalledTimes(1);
    const port = connections[0];
    expect(port.posted).toHaveLength(1);
    expect(port.posted[0]).toEqual({
      action: "asr-decode",
      task: { audioUrl: "https://x/a.m4s", backupUrls: ["https://y/a.m4s"] }
    });

    port._emit({ type: "done", totalChunks: 0, skippedSegments: 0, failedChunks: 0 });
    const out = await promise;
    expect(out.results).toEqual([]);
  });

  it("chunk-result 按 index 排序收集，result 原样透传；done 汇总计数", async () => {
    const { connections } = installConnectMock();
    const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
    const host = bridge.createOffscreenChunkHost();

    const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const port = connections[0];

    port._emit({
      type: "chunk-result",
      index: 1,
      startSec: 58.5,
      durationSec: 60,
      overlapLeadSec: 1.5,
      result: { text: "片二", segments: [{ start: 0, end: 1, text: "第三句" }] }
    });
    port._emit({
      type: "chunk-result",
      index: 0,
      startSec: 0,
      durationSec: 60,
      result: { text: "片一", _asrDiag: { request: 2 } }
    });
    port._emit({ type: "done", totalChunks: 2, skippedSegments: 1, failedChunks: 0 });

    const out = await promise;
    expect(out.totalChunks).toBe(2);
    expect(out.skippedSegments).toBe(1);
    expect(out.failedChunks).toBe(0);
    expect(out.results.map((r) => r.index)).toEqual([0, 1]);
    expect(out.results[0]).toEqual({
      index: 0,
      startSec: 0,
      durationSec: 60,
      result: { text: "片一", _asrDiag: { request: 2 } }
    });
    expect("overlapLeadSec" in out.results[0]).toBe(false);
    expect(out.results[1].overlapLeadSec).toBe(1.5);
    expect(out.results[1].result).toEqual({
      text: "片二",
      segments: [{ start: 0, end: 1, text: "第三句" }]
    });
    expect(port.disconnect).toHaveBeenCalledTimes(1);
    expect(globalThis.chrome.runtime.sendMessage).toHaveBeenCalledWith(
      { type: "offload-task", taskType: "asr-decode-cleanup", ruleId: 32001 },
      expect.any(Function)
    );
  });

  it("prepare 响应的 ruleId 存进任务闭包：cleanup 原样带回自己的 id", async () => {
    const { connections, sendMessage } = installConnectMock();
    sendMessage.mockImplementation((message, callback) => {
      if (message?.taskType === "asr-decode-prepare") {
        callback?.({ ok: true, ruleId: 32005 });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });
    const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
    const host = bridge.createOffscreenChunkHost();

    const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    connections[0]._emit({ type: "done", totalChunks: 0, skippedSegments: 0, failedChunks: 0 });
    await promise;

    expect(sendMessage).toHaveBeenCalledWith(
      { type: "offload-task", taskType: "asr-decode-cleanup", ruleId: 32005 },
      expect.any(Function)
    );
  });

  it("progress 文本原样中继 onProgress", async () => {
    const { connections } = installConnectMock();
    const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
    const host = bridge.createOffscreenChunkHost();
    const onProgress = vi.fn();

    const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [], onProgress });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const port = connections[0];
    port._emit({ type: "progress", text: "语音识别中 2 片…" });
    port._emit({ type: "done", totalChunks: 2, skippedSegments: 0, failedChunks: 0 });

    await promise;
    expect(onProgress).toHaveBeenCalledWith("语音识别中 2 片…");
  });

  it("error 消息 reject 且带 code（asr-skip 映射为 Error.code）", async () => {
    const { connections } = installConnectMock();
    const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
    const host = bridge.createOffscreenChunkHost();

    const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const port = connections[0];
    port._emit({ type: "error", code: "asr-skip", error: "没有激活的语音识别平台" });

    await expect(promise).rejects.toMatchObject({
      code: "asr-skip",
      message: "没有激活的语音识别平台"
    });
    expect(port.disconnect).toHaveBeenCalledTimes(1);
  });

  it("port 断连且未 done → reject「音频解码中断」", async () => {
    const { connections } = installConnectMock();
    const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
    const host = bridge.createOffscreenChunkHost();

    const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const port = connections[0];
    port._emitDisconnect();

    await expect(promise).rejects.toThrow("音频解码中断：后台连接已断开");
  });

  describe("失败信号字段透传", () => {
    it("done 带 failedKind/failedStatus/failedDetail → 原样进结果对象", async () => {
      const { connections } = installConnectMock();
      const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
      const host = bridge.createOffscreenChunkHost();

      const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] });
      await new Promise((resolve) => setTimeout(resolve, 0));
      const port = connections[0];
      port._emit({
        type: "done",
        totalChunks: 3,
        skippedSegments: 0,
        failedChunks: 3,
        failedKind: "asr-auth",
        failedStatus: 401,
        failedDetail: "invalid api key"
      });

      await expect(promise).resolves.toEqual({
        results: [],
        totalChunks: 3,
        skippedSegments: 0,
        failedChunks: 3,
        failedKind: "asr-auth",
        failedStatus: 401,
        failedDetail: "invalid api key"
      });
    });

    it("done 不带失败字段（成功/真无人声）→ 结果对象不多出这些键", async () => {
      const { connections } = installConnectMock();
      const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
      const host = bridge.createOffscreenChunkHost();

      const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] });
      await new Promise((resolve) => setTimeout(resolve, 0));
      connections[0]._emit({ type: "done", totalChunks: 1, skippedSegments: 0, failedChunks: 0 });

      const out = await promise;
      expect(out).toEqual({ results: [], totalChunks: 1, skippedSegments: 0, failedChunks: 0 });
      expect("failedKind" in out).toBe(false);
      expect("failedStatus" in out).toBe(false);
      expect("failedDetail" in out).toBe(false);
    });

    it("error 带 kind → reject 的错误对象挂上 kind（与 code/reason 同款）", async () => {
      const { connections } = installConnectMock();
      const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
      const host = bridge.createOffscreenChunkHost();

      const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] });
      await new Promise((resolve) => setTimeout(resolve, 0));
      connections[0]._emit({
        type: "error",
        error: "该平台域名未授权，请在保存时允许权限",
        kind: "no-asr-config"
      });

      await expect(promise).rejects.toMatchObject({
        message: "该平台域名未授权，请在保存时允许权限",
        kind: "no-asr-config"
      });
    });

    it("error 不带 kind（旧宿主/无归类）→ 错误对象不多出 kind 键", async () => {
      const { connections } = installConnectMock();
      const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
      const host = bridge.createOffscreenChunkHost();

      const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] });
      await new Promise((resolve) => setTimeout(resolve, 0));
      connections[0]._emit({ type: "error", error: "音频下载失败" });

      const error = (await promise.catch((caught: unknown) => caught)) as Record<string, unknown>;
      expect(error.message).toBe("音频下载失败");
      expect("kind" in error).toBe(false);
      expect("code" in error).toBe(false);
    });
  });

  it("prepare 返回非 ok → 直接 reject，不建端口", async () => {
    const { connect, sendMessage } = installConnectMock();
    sendMessage.mockImplementation((message, callback) => {
      if (message?.taskType === "asr-decode-prepare") {
        callback?.({ ok: false, error: "创建 offscreen 文档失败" });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });
    const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
    const host = bridge.createOffscreenChunkHost();

    await expect(host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] })).rejects.toThrow(
      "创建 offscreen 文档失败"
    );
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("任务取消只剩真断连（isStale 跨 context 复核已移除）", () => {
  it("转写中切换视频不再中止任务：即使调用方仍传 isStale 也不被消费，收包照常", async () => {
    const { connections } = installConnectMock();
    const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
    const host = bridge.createOffscreenChunkHost();

    const staleArgs = {
      sourceMode: "url" as const,
      audioUrl: "https://x/a.m4s",
      backupUrls: [],
      isStale: () => true
    };
    const promise = host(staleArgs);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const port = connections[0];

    port._emit({ type: "chunk-result", index: 0, startSec: 0, durationSec: 60, result: { text: "x" } });
    port._emit({ type: "done", totalChunks: 1, skippedSegments: 0, failedChunks: 0 });

    await expect(promise).resolves.toMatchObject({ totalChunks: 1 });
  });
});

describe("createOffscreenChunkHost 流式推送模式（sourceMode: stream）", () => {
  it("收到 stream-ready 后推送 init/chunk/end 并由 done 结算，abort 时取消流采集器", async () => {
    const { connections } = installConnectMock();
    const bridge = await import("../../extension/asr/offscreen-bridge.page.js");
    const host = bridge.createOffscreenChunkHost();
    const capturedSignals: AbortSignal[] = [];

    const promise = host({
      sourceMode: "stream",
      streamSource: ({ signal }) => {
        capturedSignals.push(signal);
        return {
          async *[Symbol.asyncIterator]() {
            yield { kind: "init", bytes: new Uint8Array([1, 2, 3]) };
            yield { kind: "chunk", bytes: new Uint8Array([4, 5]) };
          }
        };
      }
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    const port = connections[0];
    expect(port.posted[0]).toEqual({
      action: "asr-decode",
      task: { sourceMode: "stream" }
    });

    port._emit({ type: "stream-ready" });
    await vi.waitFor(() => {
      expect(port.posted.some((m: unknown) => (m as { action?: string }).action === "asr-stream-end")).toBe(true);
    });
    expect(port.posted.slice(1)).toEqual([
      { action: "asr-stream-init", dataBase64: "AQID" },
      { action: "asr-stream-chunk", seq: 1, dataBase64: "BAU=" },
      { action: "asr-stream-end" }
    ]);

    port._emit({ type: "done", totalChunks: 1, skippedSegments: 0, failedChunks: 0 });
    await expect(promise).resolves.toEqual({
      results: [],
      totalChunks: 1,
      skippedSegments: 0,
      failedChunks: 0
    });
    expect(capturedSignals[0]?.aborted).toBe(true);
  });
});
