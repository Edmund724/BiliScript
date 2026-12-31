import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import type { AsrDecodePort } from "../../apps/extension/src/asr/protocol.js";
import type { OffscreenChunkHost } from "../../apps/extension/src/asr/offscreen-bridge.page.js";

function createMockAsrPort() {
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
    _listeners: listeners,
    _disconnectListeners: disconnectListeners,
    _emit: (msg: unknown) => listeners.forEach((fn) => fn(msg)),
    _emitDisconnect: () => disconnectListeners.forEach((fn) => fn())
  };
}

function installConnectMock(
  onSendMessage?: (message: { type?: string; taskType?: string; url?: string }) => unknown
) {
  const connections: Array<ReturnType<typeof createMockAsrPort>> = [];
  const sendMessage = vi.fn((message, callback) => {
    const reply = message?.type === "ensure-offscreen"
      ? { ok: true, ensured: true }
      : onSendMessage ? onSendMessage(message) : { ok: true, ruleId: 32001 };
    callback?.(reply);
    return undefined;
  });
  const connect = vi.fn(() => {
    const port = createMockAsrPort();
    connections.push(port);
    queueMicrotask(() => port._emit({ __offscreenAck: true }));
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

interface AdapterHarness {
  host: OffscreenChunkHost;
  waitStarted: () => Promise<void>;
  emit: (msg: unknown) => void;
  wasStarted: () => boolean;
  wasTornDown: () => boolean;
}

async function createChromePortHarness(): Promise<AdapterHarness> {
  const { connect, connections } = installConnectMock();
  const { createOffscreenChunkHost } = await import("../../apps/extension/src/asr/offscreen-bridge.page.js");
  return {
    host: createOffscreenChunkHost(),
    waitStarted: async () => {
      await vi.waitFor(() => expect(connections).toHaveLength(1));
    },
    emit: (msg: unknown) => connections[0]._emit(msg),
    wasStarted: () => connect.mock.calls.length > 0,
    wasTornDown: () => connections[0]?.disconnect.mock.calls.length === 1
  };
}

async function createLoopbackHarness(): Promise<AdapterHarness> {
  const { createLoopbackChunkHost } = await import("../../apps/extension/src/agent-bridge/offscreen-asr.js");
  let activePort: AsrDecodePort | null = null;
  let disconnectedCount = 0;
  const decode = vi.fn(async (_task: unknown, port: AsrDecodePort) => {
    activePort = port;
    port.onDisconnect.addListener(() => {
      disconnectedCount += 1;
    });
  });
  return {
    host: createLoopbackChunkHost(decode),
    waitStarted: async () => {
      await vi.waitFor(() => expect(activePort).not.toBeNull());
    },
    emit: (msg: unknown) => activePort!.postMessage(msg),
    wasStarted: () => decode.mock.calls.length > 0,
    wasTornDown: () => disconnectedCount === 1
  };
}

const ADAPTER_FACTORIES: Array<[string, () => Promise<AdapterHarness>]> = [
  ["chrome.runtime.Port 适配器", createChromePortHarness],
  ["Agent Bridge loopback 适配器", createLoopbackHarness]
];

beforeEach(() => {
  resetModuleState();
});

describe.each(ADAPTER_FACTORIES)("共享 ASR 会话契约：%s", (_label, createHarness) => {
  it("progress 原样中继 onProgress", async () => {
    const harness = await createHarness();
    const onProgress = vi.fn();

    const promise = harness.host({
      sourceMode: "url",
      audioUrl: "https://x/a.m4s",
      backupUrls: [],
      onProgress
    });
    await harness.waitStarted();

    harness.emit({ type: "progress", text: "语音识别中 2 片…" });
    harness.emit({ type: "done", totalChunks: 2, skippedSegments: 0, failedChunks: 0 });

    await promise;
    expect(onProgress).toHaveBeenCalledWith("语音识别中 2 片…");
  });

  it("chunk-plan / chunk-queued / slicing-done / chunk-result 统一经 onStreamEvent 中继，终态按 index 排序并保留 overlapLeadSec", async () => {
    const harness = await createHarness();
    const events: unknown[] = [];

    const promise = harness.host({
      sourceMode: "url",
      audioUrl: "https://x/a.m4s",
      backupUrls: [],
      onStreamEvent: (event) => events.push(event)
    });
    await harness.waitStarted();

    harness.emit({ type: "chunk-plan", firstChunkSeconds: 15, chunkSeconds: 60 });
    harness.emit({ type: "chunk-queued", index: 0, startSec: 0, durationSec: 60 });
    harness.emit({
      type: "chunk-result",
      index: 1,
      startSec: 58.5,
      durationSec: 60,
      overlapLeadSec: 1.5,
      result: { text: "片二", segments: [{ start: 0, end: 1, text: "第三句" }] }
    });
    harness.emit({
      type: "chunk-result",
      index: 0,
      startSec: 0,
      durationSec: 60,
      result: { text: "片一", _asrDiag: { request: 2 } }
    });
    harness.emit({ type: "slicing-done", totalChunks: 2 });
    harness.emit({ type: "done", totalChunks: 2, skippedSegments: 1, failedChunks: 0 });

    const out = await promise;
    expect(events).toEqual([
      { type: "chunk-plan", plan: { firstChunkSeconds: 15, chunkSeconds: 60 } },
      { type: "chunk-queued", chunk: { index: 0, startSec: 0, durationSec: 60 } },
      {
        type: "chunk-result",
        record: {
          index: 1,
          startSec: 58.5,
          durationSec: 60,
          overlapLeadSec: 1.5,
          result: { text: "片二", segments: [{ start: 0, end: 1, text: "第三句" }] }
        }
      },
      {
        type: "chunk-result",
        record: {
          index: 0,
          startSec: 0,
          durationSec: 60,
          result: { text: "片一", _asrDiag: { request: 2 } }
        }
      },
      { type: "slicing-done", totalChunks: 2 }
    ]);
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
    expect(harness.wasTornDown()).toBe(true);
  });

  it("done 携带片级失败摘要时投影 failedKind/failedStatus/failedDetail；无失败时不多出键", async () => {
    const failedHarness = await createHarness();
    const failedPromise = failedHarness.host({
      sourceMode: "url",
      audioUrl: "https://x/a.m4s",
      backupUrls: []
    });
    await failedHarness.waitStarted();
    failedHarness.emit({
      type: "done",
      totalChunks: 3,
      skippedSegments: 0,
      failedChunks: 3,
      failedKind: "asr-auth",
      failedStatus: 401,
      failedDetail: "invalid api key"
    });
    await expect(failedPromise).resolves.toEqual({
      results: [],
      totalChunks: 3,
      skippedSegments: 0,
      failedChunks: 3,
      failedKind: "asr-auth",
      failedStatus: 401,
      failedDetail: "invalid api key"
    });

    const cleanHarness = await createHarness();
    const cleanPromise = cleanHarness.host({
      sourceMode: "url",
      audioUrl: "https://x/a.m4s",
      backupUrls: []
    });
    await cleanHarness.waitStarted();
    cleanHarness.emit({ type: "done", totalChunks: 1, skippedSegments: 0, failedChunks: 0 });
    const cleanOut = await cleanPromise;
    expect(cleanOut).toEqual({ results: [], totalChunks: 1, skippedSegments: 0, failedChunks: 0 });
    expect("failedKind" in cleanOut).toBe(false);
    expect("failedStatus" in cleanOut).toBe(false);
    expect("failedDetail" in cleanOut).toBe(false);
  });

  it("error 透传 code/reason/kind；缺席字段不挂多余键", async () => {
    const skipHarness = await createHarness();
    const skipPromise = skipHarness.host({
      sourceMode: "url",
      audioUrl: "https://x/a.m4s",
      backupUrls: []
    });
    await skipHarness.waitStarted();
    skipHarness.emit({
      type: "error",
      code: "asr-skip",
      reason: "no-asr-config",
      kind: "no-asr-config",
      error: "没有激活的语音识别平台"
    });
    await expect(skipPromise).rejects.toMatchObject({
      code: "asr-skip",
      reason: "no-asr-config",
      kind: "no-asr-config",
      message: "没有激活的语音识别平台"
    });
    expect(skipHarness.wasTornDown()).toBe(true);

    const bareHarness = await createHarness();
    const barePromise = bareHarness.host({
      sourceMode: "url",
      audioUrl: "https://x/a.m4s",
      backupUrls: []
    });
    await bareHarness.waitStarted();
    bareHarness.emit({ type: "error", error: "音频下载失败" });
    const error = (await barePromise.catch((caught: unknown) => caught)) as Record<string, unknown>;
    expect(error.message).toBe("音频下载失败");
    expect("kind" in error).toBe(false);
    expect("code" in error).toBe(false);
    expect("reason" in error).toBe(false);
  });

  it("AbortSignal 预中止直接 reject 且不启动传输；运行中中止 reject 并触发清理", async () => {
    const preAbortedHarness = await createHarness();
    const preController = new AbortController();
    preController.abort();

    await expect(
      preAbortedHarness.host({
        sourceMode: "url",
        audioUrl: "https://x/a.m4s",
        backupUrls: [],
        signal: preController.signal
      })
    ).rejects.toThrow("ASR 任务已中止");
    expect(preAbortedHarness.wasStarted()).toBe(false);

    const activeHarness = await createHarness();
    const activeController = new AbortController();
    const activePromise = activeHarness.host({
      sourceMode: "url",
      audioUrl: "https://x/a.m4s",
      backupUrls: [],
      signal: activeController.signal
    });
    await activeHarness.waitStarted();
    activeController.abort();

    await expect(activePromise).rejects.toThrow("ASR 任务已中止");
    expect(activeHarness.wasTornDown()).toBe(true);
  });
});

describe("createOffscreenChunkHost：chrome.runtime.Port 适配层", () => {
  it("补片跨端口传递原始分片位置，部分失败时只返回仍缺失的片段", async () => {
    const { connections } = installConnectMock();
    const { createOffscreenChunkHost } = await import("../../apps/extension/src/asr/offscreen-bridge.page.js");
    const host = createOffscreenChunkHost();
    const earlier = { index: 2, startSec: 72, durationSec: 60, overlapLeadSec: 1.5 };
    const later = { index: 4, startSec: 189, durationSec: 30, overlapLeadSec: 1.5 };
    const promise = host({
      sourceMode: "url",
      audioUrl: "https://x/a.m4s",
      retryChunks: [earlier, later],
      trigger: "manual"
    });
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    const port = connections[0];
    expect(port.posted[0]).toMatchObject({ task: { retryChunks: [earlier, later] } });
    port._emit({ type: "chunk-result", ...earlier, result: { text: "补齐" } });
    port._emit({ type: "done", totalChunks: 2, skippedSegments: 0, failedChunks: 1, retryChunks: [later] });
    await expect(promise).resolves.toMatchObject({
      results: [{ index: 2, result: { text: "补齐" } }],
      retryChunks: [later]
    });
  });

  it("任务参数透传：audioUrl/backupUrls/trigger，且 cleanup 回收 prepare 返回的 ruleId", async () => {
    const { connect, connections, sendMessage } = installConnectMock((message) =>
      message?.taskType === "asr-decode-prepare" ? { ok: true, ruleId: 32005 } : { ok: true }
    );
    const { createOffscreenChunkHost } = await import("../../apps/extension/src/asr/offscreen-bridge.page.js");
    const host = createOffscreenChunkHost();

    const promise = host({
      sourceMode: "url",
      audioUrl: "https://x/a.m4s",
      backupUrls: ["https://y/a.m4s"],
      trigger: "manual"
    });
    await vi.waitFor(() => expect(connections).toHaveLength(1));

    expect(connect).toHaveBeenCalledTimes(1);
    expect(connections[0].posted).toEqual([
      {
        action: "asr-decode",
        task: {
          audioUrl: "https://x/a.m4s",
          backupUrls: ["https://y/a.m4s"],
          trigger: "manual"
        }
      }
    ]);

    connections[0]._emit({ type: "done", totalChunks: 0, skippedSegments: 0, failedChunks: 0 });
    await expect(promise).resolves.toEqual({
      results: [],
      totalChunks: 0,
      skippedSegments: 0,
      failedChunks: 0
    });
    expect(sendMessage).toHaveBeenCalledWith(
      { type: "offload-task", taskType: "asr-decode-cleanup", ruleId: 32005 },
      expect.any(Function)
    );
  });

  it("prepare 返回非 ok → 直接 reject，不建端口", async () => {
    const { connect } = installConnectMock((message) =>
      message?.taskType === "asr-decode-prepare"
        ? { ok: false, error: "创建 offscreen 文档失败" }
        : { ok: true }
    );
    const { createOffscreenChunkHost } = await import("../../apps/extension/src/asr/offscreen-bridge.page.js");
    const host = createOffscreenChunkHost();

    await expect(host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] })).rejects.toThrow(
      "创建 offscreen 文档失败"
    );
    expect(connect).not.toHaveBeenCalled();
  });

  it("port 断连且未 done → reject「音频解码中断」并回收 ruleId", async () => {
    const { connections, sendMessage } = installConnectMock();
    const { createOffscreenChunkHost } = await import("../../apps/extension/src/asr/offscreen-bridge.page.js");
    const host = createOffscreenChunkHost();

    const promise = host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] });
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    connections[0]._emitDisconnect();

    await expect(promise).rejects.toThrow("音频解码中断：后台连接已断开");
    expect(sendMessage).toHaveBeenCalledWith(
      { type: "offload-task", taskType: "asr-decode-cleanup", ruleId: 32001 },
      expect.any(Function)
    );
  });

  it("流式推送模式（sourceMode: stream）：遵守 MAX_STREAM_INFLIGHT_CHUNKS=4 背压，done 后中止采集器", async () => {
    const { connections } = installConnectMock();
    const { createOffscreenChunkHost } = await import("../../apps/extension/src/asr/offscreen-bridge.page.js");
    const host = createOffscreenChunkHost();
    const capturedSignals: AbortSignal[] = [];

    const promise = host({
      sourceMode: "stream",
      streamSource: ({ signal }) => {
        capturedSignals.push(signal);
        return {
          async *[Symbol.asyncIterator]() {
            yield { kind: "init", bytes: new Uint8Array([1, 2, 3]) };
            yield { kind: "chunk", bytes: new Uint8Array([10]) };
            yield { kind: "chunk", bytes: new Uint8Array([11]) };
            yield { kind: "chunk", bytes: new Uint8Array([12]) };
            yield { kind: "chunk", bytes: new Uint8Array([13]) };
            yield { kind: "chunk", bytes: new Uint8Array([14]) };
          }
        };
      }
    });

    await vi.waitFor(() => expect(connections).toHaveLength(1));
    const port = connections[0];
    expect(port.posted[0]).toEqual({
      action: "asr-decode",
      task: { sourceMode: "stream" }
    });

    port._emit({ type: "stream-ready" });
    await vi.waitFor(() => {
      const chunkCount = port.posted.filter(
        (m: unknown) => (m as { action?: string }).action === "asr-stream-chunk"
      ).length;
      expect(chunkCount).toBe(4);
    });
    expect(port.posted.some((m: unknown) => (m as { action?: string }).action === "asr-stream-end")).toBe(false);

    port._emit({ type: "stream-ack", seq: 1 });
    await vi.waitFor(() => {
      expect(port.posted.some((m: unknown) => (m as { action?: string }).action === "asr-stream-end")).toBe(true);
    });
    expect(port.posted.slice(1)).toEqual([
      { action: "asr-stream-init", dataBase64: "AQID" },
      { action: "asr-stream-chunk", seq: 1, dataBase64: "Cg==" },
      { action: "asr-stream-chunk", seq: 2, dataBase64: "Cw==" },
      { action: "asr-stream-chunk", seq: 3, dataBase64: "DA==" },
      { action: "asr-stream-chunk", seq: 4, dataBase64: "DQ==" },
      { action: "asr-stream-chunk", seq: 5, dataBase64: "Dg==" },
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

describe("runAgentBridgeOffscreenAsr：Offscreen 内 loopback 全链路", () => {
  it("恢复任务按到达顺序报告片数，终态按时间拼接并去重重叠字幕", async () => {
    installConnectMock((message) =>
      message?.type === "fetch-json"
        ? {
            ok: true,
            data: {
              code: 0,
              data: {
                dash: {
                  audio: [
                    {
                      baseUrl: "https://upos-sz-mirror.bilivideo.com/audio.m4s",
                      backupUrl: ["https://upos-hz-mirror.bilivideo.com/audio.m4s"],
                      bandwidth: 64000
                    }
                  ]
                }
              }
            }
          }
        : { ok: true }
    );
    const { runAgentBridgeOffscreenAsr } = await import("../../apps/extension/src/agent-bridge/offscreen-asr.js");
    const seenTasks: unknown[] = [];
    const onProgress = vi.fn();

    const items = await runAgentBridgeOffscreenAsr(
      { bvid: "BV1test", cid: "1001", trigger: "manual", recoveryId: "restore", onProgress },
      async (task, port) => {
        seenTasks.push(task);
        port.postMessage({
          type: "chunk-result",
          index: 1,
          startSec: 58.5,
          durationSec: 20,
          overlapLeadSec: 1.5,
          result: {
            segments: [
              { start: 0, end: 1.5, text: "大家好，欢迎回来。" },
              { start: 1.5, end: 4.5, text: "今天聊聊架构设计。" }
            ]
          }
        });
        port.postMessage({ type: "slicing-done", totalChunks: 2 });
        port.postMessage({
          type: "chunk-result",
          index: 0,
          startSec: 0,
          durationSec: 60,
          result: {
            segments: [{ start: 58.5, end: 60, text: "大家好，欢迎回来。" }]
          }
        });
        port.postMessage({ type: "done", totalChunks: 2, skippedSegments: 0, failedChunks: 0 });
      }
    );

    expect(seenTasks).toEqual([
      {
        sourceMode: "url",
        audioUrl: "https://upos-sz-mirror.bilivideo.com/audio.m4s",
        backupUrls: ["https://upos-hz-mirror.bilivideo.com/audio.m4s"],
        recoveryId: "restore",
        trigger: "manual"
      }
    ]);
    expect(onProgress.mock.calls).toEqual([
      [{ completed: 1 }],
      [{ completed: 1, total: 2 }],
      [{ completed: 2, total: 2 }]
    ]);
    expect(items).toEqual([
      { from: 58.5, to: 60, content: "大家好，欢迎回来。" },
      { from: 60, to: 63, content: "今天聊聊架构设计。" }
    ]);
  });

  it("loopback 解码上报 ASR_MSG_ERROR 时透传 code/reason/kind，不吞掉结构化失败信号", async () => {
    installConnectMock((message) =>
      message?.type === "fetch-json"
        ? {
            ok: true,
            data: {
              code: 0,
              data: {
                dash: {
                  audio: [{ baseUrl: "https://upos-sz-mirror.bilivideo.com/audio.m4s", bandwidth: 64000 }]
                }
              }
            }
          }
        : { ok: true }
    );
    const { runAgentBridgeOffscreenAsr } = await import("../../apps/extension/src/agent-bridge/offscreen-asr.js");

    await expect(
      runAgentBridgeOffscreenAsr({ bvid: "BV1test", cid: "1001" }, async (_task, port) => {
        port.postMessage({
          type: "error",
          code: "asr-skip",
          reason: "asr-disabled",
          kind: "no-asr-config",
          error: "ASR 自动回退未开启"
        });
      })
    ).rejects.toMatchObject({
      code: "asr-skip",
      reason: "asr-disabled",
      kind: "no-asr-config",
      message: "ASR 自动回退未开启"
    });
  });

  it("createOffscreenChunkHost 在 url 与 stream 模式及 loopback 路径下均透传 videoMeta", async () => {
    const { connections } = installConnectMock();
    const { createOffscreenChunkHost } = await import("../../apps/extension/src/asr/offscreen-bridge.page.js");
    const host = createOffscreenChunkHost();

    const urlPromise = host({
      sourceMode: "url",
      audioUrl: "https://x/a.m4s",
      backupUrls: [],
      trigger: "manual",
      videoMeta: { title: "  日本語の解説  ", description: "  詳細説明  " }
    });
    await vi.waitFor(() => expect(connections).toHaveLength(1));
    expect(connections[0]?.posted[0]).toEqual({
      action: "asr-decode",
      task: {
        audioUrl: "https://x/a.m4s",
        backupUrls: [],
        trigger: "manual",
        videoMeta: { title: "日本語の解説", description: "詳細説明" }
      }
    });
    connections[0]?._emit({ type: "done", totalChunks: 1, skippedSegments: 0, failedChunks: 0 });
    await urlPromise;

    const streamPromise = host({
      sourceMode: "stream",
      streamSource: () => ({ async *[Symbol.asyncIterator]() {} }),
      trigger: "auto",
      videoMeta: { title: "Building a Compiler in TypeScript", description: "" }
    });
    await vi.waitFor(() => expect(connections).toHaveLength(2));
    expect(connections[1]?.posted[0]).toEqual({
      action: "asr-decode",
      task: {
        sourceMode: "stream",
        trigger: "auto",
        videoMeta: { title: "Building a Compiler in TypeScript" }
      }
    });
    connections[1]?._emit({ type: "done", totalChunks: 1, skippedSegments: 0, failedChunks: 0 });
    await streamPromise;

    const { runAgentBridgeOffscreenAsr } = await import("../../apps/extension/src/agent-bridge/offscreen-asr.js");
    installConnectMock((message) =>
      message?.type === "fetch-json"
        ? {
            ok: true,
            data: {
              code: 0,
              data: {
                dash: {
                  audio: [{ baseUrl: "https://upos-sz-mirror.bilivideo.com/audio.m4s", bandwidth: 64000 }]
                }
              }
            }
          }
        : { ok: true }
    );
    const seenTasks: unknown[] = [];
    await runAgentBridgeOffscreenAsr(
      {
        bvid: "BV1meta",
        cid: "2002",
        trigger: "manual",
        videoMeta: { title: "한국어 브이로그", description: "서울 여행" }
      },
      async (task, port) => {
        seenTasks.push(task);
        port.postMessage({
          type: "chunk-result",
          index: 0,
          startSec: 0,
          durationSec: 5,
          result: { text: "안녕하세요" }
        });
        port.postMessage({ type: "done", totalChunks: 1, skippedSegments: 0, failedChunks: 0 });
      }
    );
    expect(seenTasks).toEqual([
      {
        sourceMode: "url",
        audioUrl: "https://upos-sz-mirror.bilivideo.com/audio.m4s",
        backupUrls: [],
        trigger: "manual",
        videoMeta: { title: "한국어 브이로그", description: "서울 여행" }
      }
    ]);
  });

  it("同步任务被后台请求复用时，部分失败不能返回残缺字幕", async () => {
    const { runAgentBridgeOffscreenAsr } = await import("../../apps/extension/src/agent-bridge/offscreen-asr.js");
    installConnectMock(() => ({
      ok: true, data: { code: 0, data: { dash: {
        audio: [{ baseUrl: "https://upos-sz-mirror.bilivideo.com/audio.m4s", bandwidth: 64000 }]
      } } }
    }));
    await expect(runAgentBridgeOffscreenAsr({ bvid: "BV1meta", cid: "2002" }, async (_task, port) => {
      port.postMessage({ type: "chunk-result", index: 0, startSec: 0, durationSec: 5, result: { text: "片段" } });
      port.postMessage({ type: "done", totalChunks: 2, failedChunks: 1, skippedSegments: 0 });
    })).rejects.toThrow("分片");
  });

  it("断点写入失败保留警告，切片结束才有总数，分片失败不能当作完成", async () => {
    const { runAgentBridgeOffscreenAsr } = await import("../../apps/extension/src/agent-bridge/offscreen-asr.js");
    installConnectMock(() => ({
      ok: true, data: { code: 0, data: { dash: {
        audio: [{ baseUrl: "https://upos-sz-mirror.bilivideo.com/audio.m4s", bandwidth: 64000 }]
      } } }
    }));
    const onProgress = vi.fn();
    const input = { bvid: "BV1meta", cid: "2002", recoveryId: "private", onProgress };
    const decode = vi.fn(async (task: unknown, port: { postMessage: (msg: unknown) => void }) => {
      expect(task).toMatchObject({ recoveryId: "private" });
      port.postMessage({ type: "progress", checkpointFailed: true, text: "private" });
      port.postMessage({ type: "chunk-result", index: 1, startSec: 5, durationSec: 5, result: { text: "片段" } });
      port.postMessage({ type: "slicing-done", totalChunks: 2 });
      port.postMessage({ type: "done", totalChunks: 2, failedChunks: 1, skippedSegments: 0 });
    });
    await expect(runAgentBridgeOffscreenAsr(input, decode)).rejects.toThrow("分片");
    expect(onProgress.mock.calls).toEqual([
      [{ completed: 0, checkpointFailed: true }],
      [{ completed: 1, checkpointFailed: true }],
      [{ completed: 1, total: 2, checkpointFailed: true }]
    ]);
  });

  it("loopback 适配器拒绝 stream 源并透传 decode 异常", async () => {
    const { createLoopbackChunkHost } = await import("../../apps/extension/src/agent-bridge/offscreen-asr.js");
    const host = createLoopbackChunkHost(async () => {
      throw new Error("decode exploded");
    });

    await expect(
      host({
        sourceMode: "stream",
        streamSource: () => ({ async *[Symbol.asyncIterator]() {} })
      })
    ).rejects.toThrow("Agent Bridge 后台 ASR 仅支持 URL 音频源");

    await expect(
      host({ sourceMode: "url", audioUrl: "https://x/a.m4s", backupUrls: [] })
    ).rejects.toThrow("decode exploded");
  });
});
