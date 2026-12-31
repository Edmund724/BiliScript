import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { encodeTencentCredentials } from "@biliscript/core/asr/tencent-credentials";
import { resetModuleState } from "../setup.js";

const mockState = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  providers: [] as Array<Record<string, unknown>>,
  keys: {} as Record<string, string>,
  permissionGranted: true
}));

vi.mock("../../apps/extension/src/core/settings-snapshot.js", () => ({
  getSettingsSnapshot: vi.fn(async () => mockState.settings),
  getProviderStore: vi.fn(async () => ({
    providers: mockState.providers,
    keys: mockState.keys
  }))
}));

vi.mock("../../apps/extension/src/core/host-permissions.js", () => ({
  checkHostPermissionFromOffscreen: vi.fn(async () => ({
    granted: mockState.permissionGranted,
    status: mockState.permissionGranted ? "granted" : "denied"
  }))
}));

import { runLiveCaption } from "../../apps/extension/src/asr/live-caption.js";
import type { LiveCaptionGate } from "../../apps/extension/src/asr/live-caption-protocol.js";
import type { OffscreenPortContext } from "../../apps/extension/src/core/offscreen-port-protocol.js";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  binaryType = "blob";
  readyState = FakeWebSocket.CONNECTING;
  sent: Array<string | ArrayBuffer | Uint8Array> = [];
  closed: Array<{ code?: number; reason?: string }> = [];
  private listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  send(data: string | ArrayBuffer | Uint8Array): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.closed.push({ ...(code !== undefined ? { code } : {}), ...(reason !== undefined ? { reason } : {}) });
  }

  private emit(type: string, event: unknown): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  emitOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.emit("open", {});
  }

  emitMessage(data: string): void {
    this.emit("message", { data });
  }

  emitClose(code: number, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit("close", { code, reason });
  }

  emitError(): void {
    this.emit("error", {});
  }
}

class FakePort {
  readonly name = "biliscript-live-caption";
  readonly sender = { url: "https://live.bilibili.com/12345" };
  readonly posted: unknown[] = [];
  private messageListeners: Array<(message: unknown) => void> = [];
  private disconnectListeners: Array<() => void> = [];

  get onMessage() {
    return {
      addListener: (listener: (message: unknown) => void) => {
        this.messageListeners.push(listener);
      },
      removeListener: (listener: (message: unknown) => void) => {
        this.messageListeners = this.messageListeners.filter((item) => item !== listener);
      }
    };
  }

  get onDisconnect() {
    return {
      addListener: (listener: () => void) => {
        this.disconnectListeners.push(listener);
      },
      removeListener: (listener: () => void) => {
        this.disconnectListeners = this.disconnectListeners.filter((item) => item !== listener);
      }
    };
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  disconnect(): void {
    for (const listener of [...this.disconnectListeners]) listener();
  }

  receive(message: unknown): void {
    for (const listener of [...this.messageListeners]) listener(message);
  }
}

function audioPacket(bytes: number[]): { kind: string; data: string; sentAt: number } {
  return {
    kind: "audio",
    data: bytesToBase64(new Uint8Array(bytes)),
    sentAt: Date.now()
  };
}

function asPort(port: FakePort): chrome.runtime.Port {
  return port as unknown as chrome.runtime.Port;
}

function asLiveCaptionContext(
  port: FakePort,
  signal: AbortSignal
): OffscreenPortContext<unknown> {
  const gate: LiveCaptionGate = { url: port.sender.url, roomId: "12345" };
  return {
    port: asPort(port),
    sender: port.sender,
    gate,
    signal,
    isConnected: () => !signal.aborted,
    post: (message: unknown) => {
      if (signal.aborted) return false;
      port.postMessage(message);
      return true;
    },
    lazyLoad: async <T>(load: () => Promise<T>): Promise<T | undefined> => load(),
    onCleanup: () => () => {},
    close: () => port.disconnect(),
    onError: () => {}
  };
}

async function startSession(port: FakePort) {
  const abort = new AbortController();
  const task = runLiveCaption(
    asLiveCaptionContext(port, abort.signal),
    async () => {
      throw new Error("local runtime should not load");
    },
    async () => {
      throw new Error("local vad should not load");
    }
  );
  return { abort, task };
}

let updateSessionRules: ReturnType<typeof vi.fn>;

beforeEach(() => {
  resetModuleState();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  mockState.settings = { liveCaptionPlatformId: "local-sensevoice", liveCaptionCloudConfirmedProviderId: "" };
  mockState.providers = [];
  mockState.keys = {};
  mockState.permissionGranted = true;
  updateSessionRules = vi.fn(async () => {});
  const chromeStub = globalThis.chrome as unknown as Record<string, unknown>;
  chromeStub.runtime = { ...(chromeStub.runtime as object), id: "test-extension-id" };
  chromeStub.declarativeNetRequest = { updateSessionRules };
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("直播字幕离屏流式会话", () => {
  it("自定义 PCM+JSON 端点：就绪后转发音频与 interim/final，并丢弃旧句迟到修订", async () => {
    mockState.settings = { liveCaptionPlatformId: "p1" };
    mockState.providers = [
      {
        id: "p1",
        presetId: "custom-streaming",
        name: "本地流式",
        type: "custom-streaming",
        baseUrl: "",
        model: "",
        streamingUrl: "ws://localhost:8080/asr",
        streamingModel: "",
        streamingLanguage: "zh",
        streamingProtocol: "pcm-json",
        supportsTimestamps: true,
        enabled: true,
        hasSavedKey: false
      }
    ];
    const port = new FakePort();
    const { abort, task } = await startSession(port);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toBe("ws://localhost:8080/asr");
    expect(port.posted).toContainEqual({ kind: "status", text: "正在连接 本地流式…" });

    ws.emitOpen();
    expect(JSON.parse(String(ws.sent[0]))).toMatchObject({
      type: "start",
      format: "pcm_s16le",
      sampleRate: 16000
    });
    ws.emitMessage(JSON.stringify({ type: "ready" }));
    await vi.waitFor(() =>
      expect(port.posted).toContainEqual({
        kind: "ready",
        source: { kind: "streaming", label: "本地流式", providerId: "p1" }
      })
    );

    port.receive(audioPacket([1, 0, 2, 0]));
    await vi.waitFor(() => expect(port.posted).toContainEqual({ kind: "ack" }));
    const binary = ws.sent.find((item) => item instanceof ArrayBuffer);
    expect(binary).toBeInstanceOf(ArrayBuffer);
    expect(new Uint8Array(binary as ArrayBuffer)).toEqual(new Uint8Array([1, 0, 2, 0]));

    ws.emitMessage(JSON.stringify({ type: "interim", id: "s1", text: "你" }));
    ws.emitMessage(JSON.stringify({ type: "final", id: "s1", text: "你好" }));
    ws.emitMessage(JSON.stringify({ type: "interim", id: "s1", text: "你" }));
    ws.emitMessage(JSON.stringify({ type: "interim", id: "s2", text: "再见" }));
    await vi.waitFor(() =>
      expect(port.posted).toContainEqual({ kind: "caption", text: "再见", final: false, id: "s2" })
    );
    expect(port.posted.filter((item) => (item as { kind?: string }).kind === "caption")).toEqual([
      { kind: "caption", text: "你", final: false, id: "s1" },
      { kind: "caption", text: "你好", final: true, id: "s1" },
      { kind: "caption", text: "再见", final: false, id: "s2" }
    ]);

    abort.abort();
    await task;
    expect(ws.closed.some((entry) => entry.code === 1000)).toBe(true);
    expect(JSON.parse(String(ws.sent[ws.sent.length - 1]))).toEqual({ type: "stop" });
  });

  it("自定义 Bearer Key 通过离屏 DNR 会话规则注入，结束后清理规则", async () => {
    mockState.settings = { liveCaptionPlatformId: "p1" };
    mockState.providers = [
      {
        id: "p1",
        presetId: "custom-streaming",
        name: "鉴权流式",
        type: "custom-streaming",
        baseUrl: "",
        model: "gpt-4o-transcribe",
        streamingUrl: "wss://asr.example.com/realtime",
        streamingModel: "gpt-4o-transcribe",
        streamingLanguage: "zh",
        streamingProtocol: "openai-realtime",
        supportsTimestamps: true,
        enabled: true,
        hasSavedKey: true
      }
    ];
    mockState.keys = { p1: "sk-secret" };
    const port = new FakePort();
    const { abort, task } = await startSession(port);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toBe("wss://asr.example.com/realtime");
    expect(updateSessionRules).toHaveBeenCalled();
    const addCall = updateSessionRules.mock.calls.find((call) => {
      const arg = call[0] as { addRules?: unknown[] };
      return Array.isArray(arg.addRules) && arg.addRules.length > 0;
    });
    expect(addCall).toBeTruthy();
    const rule = (addCall![0] as { addRules: Array<Record<string, unknown>> }).addRules[0]!;
    expect(rule.id).toBe(9005);
    expect(rule.action).toEqual({
      type: "modifyHeaders",
      requestHeaders: [{ header: "Authorization", operation: "set", value: "Bearer sk-secret" }]
    });
    expect(rule.condition).toMatchObject({
      requestDomains: ["asr.example.com"],
      tabIds: [-1],
      resourceTypes: ["websocket"]
    });

    abort.abort();
    await task;
    expect(
      updateSessionRules.mock.calls.some((call) => {
        const arg = call[0] as { removeRuleIds?: number[] };
        return Array.isArray(arg.removeRuleIds) && arg.removeRuleIds.includes(9005);
      })
    ).toBe(true);
  });

  it("瞬断自动重连最多 2 次且不补录，第三次失败回传原因与重试/切换标记", async () => {
    mockState.settings = { liveCaptionPlatformId: "p1" };
    mockState.providers = [
      {
        id: "p1",
        presetId: "custom-streaming",
        name: "本地流式",
        type: "custom-streaming",
        baseUrl: "",
        model: "",
        streamingUrl: "ws://localhost:8080/asr",
        streamingModel: "",
        streamingLanguage: "zh",
        streamingProtocol: "pcm-json",
        supportsTimestamps: true,
        enabled: true,
        hasSavedKey: false
      }
    ];
    const port = new FakePort();
    const { task } = await startSession(port);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    FakeWebSocket.instances[0]!.emitOpen();
    FakeWebSocket.instances[0]!.emitMessage(JSON.stringify({ type: "ready" }));
    await vi.waitFor(() => expect(port.posted.some((m) => (m as { kind?: string }).kind === "ready")).toBe(true));

    FakeWebSocket.instances[0]!.emitClose(1006);
    await vi.waitFor(() =>
      expect(port.posted).toContainEqual({ kind: "status", text: "连接已断开，正在重连（1/2）…" })
    );
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2), { timeout: 2000 });
    FakeWebSocket.instances[1]!.emitOpen();
    FakeWebSocket.instances[1]!.emitMessage(JSON.stringify({ type: "ready" }));
    await vi.waitFor(() => expect(port.posted).toContainEqual({ kind: "status", text: "已重新连接" }));

    FakeWebSocket.instances[1]!.emitClose(1006);
    await vi.waitFor(() =>
      expect(port.posted).toContainEqual({ kind: "status", text: "连接已断开，正在重连（2/2）…" })
    );
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(3), { timeout: 3000 });
    FakeWebSocket.instances[2]!.emitOpen();
    FakeWebSocket.instances[2]!.emitMessage(JSON.stringify({ type: "ready" }));
    await vi.waitFor(() =>
      expect(port.posted.filter((m) => (m as { kind?: string }).kind === "status")).toHaveLength(4)
    );

    FakeWebSocket.instances[2]!.emitClose(1006);
    await task;
    expect(port.posted).toContainEqual({
      kind: "failed",
      message: "连接已断开，请检查网络后重试。（已自动重试 2 次）",
      retryable: true,
      canSwitch: true
    });
    expect(port.posted.filter((m) => (m as { kind?: string }).kind === "ready")).toHaveLength(1);
    expect(port.posted.some((m) => (m as { kind?: string }).kind === "caption")).toBe(false);
  });

  it("协议错误立即停止并回传不可自动重试与可切换标记", async () => {
    mockState.settings = { liveCaptionPlatformId: "p1" };
    mockState.providers = [
      {
        id: "p1",
        presetId: "custom-streaming",
        name: "本地流式",
        type: "custom-streaming",
        baseUrl: "",
        model: "",
        streamingUrl: "ws://localhost:8080/asr",
        streamingModel: "",
        streamingLanguage: "zh",
        streamingProtocol: "pcm-json",
        supportsTimestamps: true,
        enabled: true,
        hasSavedKey: false
      }
    ];
    const port = new FakePort();
    const { task } = await startSession(port);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0]!;
    ws.emitOpen();
    ws.emitMessage(JSON.stringify({ type: "ready" }));
    await vi.waitFor(() => expect(port.posted.some((m) => (m as { kind?: string }).kind === "ready")).toBe(true));
    ws.emitMessage(JSON.stringify({ type: "error", message: "协议不兼容" }));
    await task;
    expect(port.posted).toContainEqual({
      kind: "failed",
      message: "协议不兼容",
      retryable: false,
      canSwitch: true
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it("目标校验失败时直接回传原因，不建立 WebSocket", async () => {
    const cases: Array<{ name: string; settings: Record<string, unknown>; providers: Array<Record<string, unknown>>; keys?: Record<string, string>; expected: string; canSwitch: boolean }> = [
      {
        name: "平台不存在",
        settings: { liveCaptionPlatformId: "missing" },
        providers: [],
        expected: "直播字幕所选平台不存在",
        canSwitch: true
      },
      {
        name: "腾讯缺少 AppID",
        settings: {
          liveCaptionPlatformId: "tx",
          liveCaptionCloudConfirmedProviderId: "tx"
        },
        providers: [
          {
            id: "tx",
            presetId: "tencent-asr",
            name: "腾讯云",
            type: "tencent-asr",
            baseUrl: "https://asr.tencentcloudapi.com",
            model: "auto",
            streamingUrl: "wss://asr.cloud.tencent.com/asr/v2",
            streamingModel: "16k_zh",
            streamingLanguage: "zh",
            streamingProtocol: "tencent-realtime",
            supportsTimestamps: true,
            enabled: true,
            hasSavedKey: true
          }
        ],
        keys: { tx: encodeTencentCredentials({ secretId: "AKID", secretKey: "SK" }) },
        expected: "需要 AppID",
        canSwitch: true
      },
      {
        name: "云端未确认计费",
        settings: { liveCaptionPlatformId: "bl" },
        providers: [
          {
            id: "bl",
            presetId: "dashscope-paraformer",
            name: "百炼",
            type: "dashscope-paraformer",
            baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
            model: "paraformer-v2",
            streamingUrl: "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
            streamingModel: "paraformer-realtime-v2",
            streamingLanguage: "zh",
            streamingProtocol: "bailian-realtime",
            supportsTimestamps: true,
            enabled: true,
            hasSavedKey: true
          }
        ],
        keys: { bl: "sk-test" },
        expected: "尚未确认计费与额度提示",
        canSwitch: true
      },
      {
        name: "自定义端点缺少模型",
        settings: { liveCaptionPlatformId: "cs" },
        providers: [
          {
            id: "cs",
            presetId: "custom-streaming",
            name: "自定义",
            type: "custom-streaming",
            baseUrl: "",
            model: "",
            streamingUrl: "wss://example.com/realtime",
            streamingModel: "",
            streamingLanguage: "zh",
            streamingProtocol: "openai-realtime",
            supportsTimestamps: true,
            enabled: true,
            hasSavedKey: false
          }
        ],
        expected: "请填写流式模型名",
        canSwitch: true
      }
    ];
    for (const item of cases) {
      mockState.settings = item.settings;
      mockState.providers = item.providers;
      mockState.keys = item.keys ?? {};
      const port = new FakePort();
      await runLiveCaption(
        asLiveCaptionContext(port, new AbortController().signal),
        async () => {
          throw new Error("no local");
        },
        async () => {
          throw new Error("no local");
        }
      );
      const failed = port.posted.find((m) => (m as { kind?: string }).kind === "failed") as
        | { message: string; canSwitch: boolean; retryable: boolean }
        | undefined;
      expect(failed, item.name).toBeTruthy();
      expect(failed!.message, item.name).toContain(item.expected);
      expect(failed!.canSwitch, item.name).toBe(item.canSwitch);
      expect(FakeWebSocket.instances, item.name).toHaveLength(0);
    }
  });

  it("缺少流式服务域名权限时回传授权提示，不建立 WebSocket", async () => {
    mockState.permissionGranted = false;
    mockState.settings = { liveCaptionPlatformId: "p1" };
    mockState.providers = [
      {
        id: "p1",
        presetId: "custom-streaming",
        name: "本地流式",
        type: "custom-streaming",
        baseUrl: "",
        model: "",
        streamingUrl: "ws://localhost:8080/asr",
        streamingModel: "",
        streamingLanguage: "zh",
        streamingProtocol: "pcm-json",
        supportsTimestamps: true,
        enabled: true,
        hasSavedKey: false
      }
    ];
    const port = new FakePort();
    await runLiveCaption(
      asLiveCaptionContext(port, new AbortController().signal),
      async () => {
        throw new Error("no local");
      },
      async () => {
        throw new Error("no local");
      }
    );
    expect(port.posted).toContainEqual({
      kind: "failed",
      message: "缺少访问实时识别服务的域名权限，请在语音识别设置中重新选择该平台以授权。",
      retryable: false,
      canSwitch: true
    });
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it("云端已确认的百炼平台可建立流式连接", async () => {
    mockState.settings = {
      liveCaptionPlatformId: "bl",
      liveCaptionCloudConfirmedProviderId: "bl"
    };
    mockState.providers = [
      {
        id: "bl",
        presetId: "dashscope-paraformer",
        name: "百炼",
        type: "dashscope-paraformer",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        model: "paraformer-v2",
        streamingUrl: "wss://dashscope.aliyuncs.com/api-ws/v1/inference",
        streamingModel: "paraformer-realtime-v2",
        streamingLanguage: "zh",
        streamingProtocol: "bailian-realtime",
        supportsTimestamps: true,
        enabled: true,
        hasSavedKey: true
      }
    ];
    mockState.keys = { bl: "sk-bailian" };
    const port = new FakePort();
    const { abort, task } = await startSession(port);
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url).toBe("wss://dashscope.aliyuncs.com/api-ws/v1/inference");
    ws.emitOpen();
    const runTask = JSON.parse(String(ws.sent[0])) as {
      header: { action: string };
      payload: { model: string };
    };
    expect(runTask.header.action).toBe("run-task");
    expect(runTask.payload.model).toBe("paraformer-realtime-v2");
    ws.emitMessage(
      JSON.stringify({
        header: { event: "task-started" },
        payload: {}
      })
    );
    await vi.waitFor(() =>
      expect(port.posted).toContainEqual({
        kind: "ready",
        source: { kind: "streaming", label: "百炼", providerId: "bl" }
      })
    );
    abort.abort();
    await task;
  });
});
