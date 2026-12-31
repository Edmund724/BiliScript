import { afterEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { installMinimalChromeHost, type MinimalChromeHost } from "../helpers/chrome-runtime-host.js";
import { createOffscreenLifetime } from "../../apps/extension/src/entry/offscreen-lifecycle.js";
import { createOffscreenOfflineModelRuntime } from "../../apps/extension/src/asr/offscreen-offline-model.js";
import type { OfflineModelDownloader } from "../../apps/extension/src/asr/offline-model-downloader.js";
import type { OfflineModelStatusSnapshot } from "../../apps/extension/src/asr/offline-model-protocol.js";

type OnMessageListener = (
  message: unknown,
  sender?: chrome.runtime.MessageSender,
  sendResponse?: chrome.runtime.SendMessageCallback
) => void;

let host: MinimalChromeHost;

function stubOffscreenEnv() {
  host = installMinimalChromeHost({
    onConnect: true,
    replyStyle: "both",
    replies: {
      "get-debug-log-gate": { ok: true },
      "offscreen-request-close": { ok: true },
      "offscreen-keepalive": { ok: true },
      "check-provider-origin": { granted: true, status: "granted" }
    }
  });
  const runtime = chrome.runtime as unknown as Record<string, unknown>;
  runtime.lastError = null;
  runtime.onMessage = {
    addListener: (_fn: OnMessageListener) => {},
    removeListener: vi.fn(),
    hasListener: vi.fn()
  };
}

async function importOffscreen(target: string) {
  resetModuleState();
  vi.stubGlobal("__BILISCRIPT_TARGET__", target);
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

function keepaliveCount(): number {
  return host.sendMessage.mock.calls.filter(([message]) => {
    return (message as { type?: string } | null | undefined)?.type === "offscreen-keepalive";
  }).length;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Firefox 离屏单一 keepalive 计时器接线", () => {
  it("流式 HTTP 代发与流式 AI 对话端口共享一个 5 秒计时器，断连后立即停止", async () => {
    const fetchMock = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal("fetch", fetchMock);
    await importOffscreen("firefox");
    vi.useFakeTimers();

    const relay = makePort("provider-http-offscreen");
    host.onConnectListeners[0](relay.port);
    relay.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });
    const chat = makePort("offscreen-chat");
    host.onConnectListeners[0](chat.port);
    await vi.advanceTimersByTimeAsync(0);

    expect(relay.port.postMessage).toHaveBeenCalled();
    expect(keepaliveCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(keepaliveCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(keepaliveCount()).toBe(2);

    relay.fireDisconnect();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(keepaliveCount()).toBe(3);

    chat.fireDisconnect();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(keepaliveCount()).toBe(3);
  });

  it("非 Firefox 目标不启动也不发送 keepalive", async () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
    await importOffscreen("chrome");
    vi.useFakeTimers();

    const relay = makePort("provider-http-offscreen");
    host.onConnectListeners[0](relay.port);
    relay.send({ action: "provider-http", url: "https://api.example.com/v1/messages", method: "POST" });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(keepaliveCount()).toBe(0);

    relay.fireDisconnect();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(keepaliveCount()).toBe(0);
  });

  it("离线模型下载任务持有 keepalive 并在完成后释放且不置重型", async () => {
    vi.useFakeTimers();
    const snapshot: OfflineModelStatusSnapshot = {
      modelId: "sensevoice-small-int8",
      phase: "downloading",
      sourceId: "modelscope",
      installedBytes: 0,
      totalBytes: 100,
      downloadedBytes: 0,
      currentFile: "model.onnx",
      progress: 0,
      speedBytesPerSec: 0
    };
    let resolveDone!: (status: OfflineModelStatusSnapshot) => void;
    const downloader: OfflineModelDownloader = {
      getStatus: vi.fn(async () => snapshot),
      download: vi.fn(async () => snapshot),
      startDownload: vi.fn(() => ({
        initialStatus: snapshot,
        done: new Promise<OfflineModelStatusSnapshot>((resolve) => {
          resolveDone = resolve;
        })
      })),
      cancel: vi.fn(async () => snapshot),
      deleteModel: vi.fn(async () => snapshot),
      subscribe: vi.fn(() => () => {})
    };
    const notify = vi.fn(async () => {});
    const closeSelf = vi.fn();
    const lifetime = createOffscreenLifetime({
      closeSelf,
      keepalive: { enabled: true, notify }
    });
    const runtime = createOffscreenOfflineModelRuntime({
      withTask: (run, options) => lifetime.withTask(run, options),
      downloader
    });

    const response = await runtime.handleMessage({
      type: "offscreen-offline-asr-model",
      op: "download",
      modelId: "sensevoice-small-int8"
    });
    expect(response.ok).toBe(true);

    await vi.advanceTimersByTimeAsync(5_000);
    expect(notify).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(notify).toHaveBeenCalledTimes(2);

    resolveDone({ ...snapshot, phase: "ready", installedBytes: 100, downloadedBytes: 100, progress: 1, currentFile: "" });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(closeSelf).toHaveBeenLastCalledWith({
      reason: "no-bilibili-tabs",
      onlyIfNoBilibiliTabs: true
    });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(notify).toHaveBeenCalledTimes(2);
    lifetime.dispose();
  });
});
