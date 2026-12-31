// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  createLiveChatController,
  type LiveChatControllerDeps,
  type LiveVideoBackendTaskManager
} from "../../apps/extension/src/live/live-chat-controller.js";
import type { LiveToolResult } from "../../apps/extension/src/live/live-tools-bridge.js";
import type { PageAudioCaptureOptions, PageAudioCaptureSession } from "../../apps/extension/src/live/page-media-capture.js";
import type {
  PageVideoFrameCaptureOptions,
  PageVideoFrameCaptureSession
} from "../../apps/extension/src/live/page-video-frame-capture.js";
import type { MossVideoCaptureConfig } from "../../apps/extension/src/live/moss-video-config.js";
import { LIVE_VOICE_FALLBACK_NOTICE_TEXT } from "../../apps/extension/src/live/live-voice-fallback-notice.js";
import type {
  LiveProviderType,
  MossLiveToolCall,
  MossLiveTranscriptEvent,
  MossLiveVideoContext
} from "../../apps/extension/src/live/moss-live-protocol.js";

type SendRuntimeMessageFn = NonNullable<LiveChatControllerDeps["sendRuntimeMessage"]>;
type RuntimeMessageInput = Parameters<SendRuntimeMessageFn>[0];

function makeRuntimeSender(
  handler: (msg: RuntimeMessageInput) => unknown | Promise<unknown>
): SendRuntimeMessageFn {
  return (async (msg: RuntimeMessageInput) => handler(msg)) as SendRuntimeMessageFn;
}

class FakePort implements chrome.runtime.Port {
  name: string;
  disconnected = false;
  postedMessages: unknown[] = [];
  messageListeners: ((msg: unknown) => void)[] = [];
  disconnectListeners: (() => void)[] = [];

  constructor(name = "test-port") {
    this.name = name;
  }

  get onMessage() {
    return {
      addListener: (fn: (msg: unknown) => void) => {
        this.messageListeners.push(fn);
      },
      removeListener: (fn: (msg: unknown) => void) => {
        const index = this.messageListeners.indexOf(fn);
        if (index !== -1) this.messageListeners.splice(index, 1);
      }
    };
  }

  get onDisconnect() {
    return {
      addListener: (fn: () => void) => {
        this.disconnectListeners.push(fn);
      },
      removeListener: (fn: () => void) => {
        const index = this.disconnectListeners.indexOf(fn);
        if (index !== -1) this.disconnectListeners.splice(index, 1);
      }
    };
  }

  postMessage(msg: unknown) {
    this.postedMessages.push(msg);
  }

  disconnect() {
    this.disconnected = true;
    for (const fn of [...this.disconnectListeners]) {
      fn();
    }
  }

  simulateMessage(msg: unknown) {
    for (const fn of this.messageListeners) {
      fn(msg);
    }
  }
}

class FakeAudioCapture implements PageAudioCaptureSession {
  muted = false;
  stopped = false;
  onPcmFrame: (pcmBytes: Uint8Array<ArrayBuffer>) => void;

  constructor(options: PageAudioCaptureOptions) {
    this.onPcmFrame = options.onPcmFrame;
    this.muted = Boolean(options.initialMuted);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  videoAudioShared = true;
  setShareVideoAudio(enabled: boolean): void {
    this.videoAudioShared = enabled;
  }
  isSharingVideoAudio(): boolean { return this.videoAudioShared; }
  getVideoAudioStatus() { return "已获取音轨" as const; }
  isMicVadActive(): boolean { return false; }
  isVoiceRecentlyActive(): boolean { return true; }

  isMuted(): boolean {
    return this.muted;
  }

  stop(): void {
    this.stopped = true;
  }

  emitFrame(bytes: Uint8Array<ArrayBuffer>): void {
    if (!this.stopped && !this.muted) {
      this.onPcmFrame(bytes);
    }
  }
}

class FakeVideoCapture implements PageVideoFrameCaptureSession {
  stopped = false;
  suspended = false;
  snapshotBytes: Uint8Array<ArrayBuffer> | null = new Uint8Array([0xff, 0xd8, 0x99, 0xff, 0xd9]);
  config: Partial<MossVideoCaptureConfig> | null = null;
  pauseWhenStatic: boolean | undefined;
  onJpegFrame: (bytes: Uint8Array<ArrayBuffer>) => void;

  constructor(options: PageVideoFrameCaptureOptions) {
    this.onJpegFrame = options.onJpegFrame;
    this.config = options.config ?? null;
    this.pauseWhenStatic = options.pauseWhenStatic;
  }

  configure(next: Partial<MossVideoCaptureConfig>): void {
    this.config = { ...this.config, ...next };
  }

  isSuspended(): boolean {
    return this.suspended;
  }

  async captureSnapshot(): Promise<Uint8Array<ArrayBuffer> | null> {
    return this.snapshotBytes;
  }

  stop(): void {
    this.stopped = true;
  }

  emitFrame(bytes: Uint8Array<ArrayBuffer>): void {
    this.onJpegFrame(bytes);
  }
}

beforeEach(() => {
  resetModuleState();
  vi.unstubAllGlobals();
});

describe("LiveChatController", () => {
  function setupTest(overrides: {
    getVideoElement?: () => HTMLVideoElement | null;
    requestOrigins?: (origins: string[]) => Promise<{ ok: boolean; error?: string }>;
    sendRuntimeMessage?: (msg: RuntimeMessageInput) => Promise<unknown>;
    startAudioCapture?: (opts: PageAudioCaptureOptions) => Promise<PageAudioCaptureSession>;
    startVideoCapture?: (opts: PageVideoFrameCaptureOptions) => PageVideoFrameCaptureSession;
    port?: FakePort;
    useDefaultConnectPort?: boolean;
    onStateChange?: LiveChatControllerDeps["onStateChange"];
    getVideoContext?: () => MossLiveVideoContext | null;
    executeTool?: LiveChatControllerDeps["executeTool"];
    subscribeVideoContextChanges?: (listener: () => void) => () => void;
  } = {}) {
    const showNotice = vi.fn();
    const fakePort = overrides.port || new FakePort();
    const connectPort = vi.fn(() => fakePort);

    let lastAudioCapture: FakeAudioCapture | null = null;
    const startAudioCapture =
      overrides.startAudioCapture ||
      vi.fn(async (opts: PageAudioCaptureOptions) => {
        lastAudioCapture = new FakeAudioCapture(opts);
        return lastAudioCapture;
      });

    let lastVideoCapture: FakeVideoCapture | null = null;
    const startVideoCapture =
      overrides.startVideoCapture ||
      vi.fn((opts: PageVideoFrameCaptureOptions) => {
        lastVideoCapture = new FakeVideoCapture(opts);
        return lastVideoCapture;
      });

    const receivedTranscripts: MossLiveTranscriptEvent[] = [];

    const requestOrigins = overrides.requestOrigins || vi.fn(async () => ({ ok: true }));
    const sendRuntimeMessage = overrides.sendRuntimeMessage || vi.fn(async (msg: RuntimeMessageInput) => {
      if (msg.type === "live-session-prepare") {
        return {
          ok: true,
          provider: {
            id: "moss-1",
            baseUrl: "https://api.moss.cn",
            model: "moss-live-1.0"
          }
        };
      }
      if (msg.type === "live-session-cleanup") {
        return { ok: true };
      }
      return { ok: true };
    });

    const controller = createLiveChatController({
      ...(overrides.onStateChange !== undefined ? { onStateChange: overrides.onStateChange } : {}),
      showNotice,
      ...(overrides.useDefaultConnectPort ? {} : { connectPort }),
      sendRuntimeMessage: makeRuntimeSender(sendRuntimeMessage),
      requestOrigins,
      startAudioCapture,
      startVideoCapture,
      onTranscript: (ev) => {
        receivedTranscripts.push(ev);
      },
      ...(overrides.getVideoElement !== undefined ? { getVideoElement: overrides.getVideoElement } : {}),
      ...(overrides.getVideoContext !== undefined ? { getVideoContext: overrides.getVideoContext } : {}),
      ...(overrides.executeTool !== undefined ? { executeTool: overrides.executeTool } : {}),
      ...(overrides.subscribeVideoContextChanges !== undefined ? { subscribeVideoContextChanges: overrides.subscribeVideoContextChanges } : {})
    });

    return {
      controller,
      showNotice,
      fakePort,
      connectPort,
      sendRuntimeMessage,
      requestOrigins,
      startAudioCapture,
      startVideoCapture,
      getAudioCapture: () => lastAudioCapture,
      getVideoCapture: () => lastVideoCapture,
      receivedTranscripts,
      isMergerDisposed: () => true
    };
  }

  it("initializes with idle state", () => {
    const { controller } = setupTest();

    expect(controller.getState()).toBe("idle");
    expect(controller.isMuted()).toBe(false);
  });

  it("默认连接器消费框架 ACK 后才下发 start，不把 ACK 暴露给业务协议", async () => {
    const ports: FakePort[] = [];
    const connectMock = vi.fn((info: { name: string }) => {
      const port = new FakePort(info.name);
      ports.push(port);
      return port;
    });
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        connect: connectMock,
        sendMessage: vi.fn((message: { type?: string }, callback?: (response: unknown) => void) => {
          if (message?.type === "ensure-offscreen") {
            callback?.({ ok: true, ensured: true });
            return;
          }
          callback?.({ ok: true });
        })
      }
    });
    const { controller, connectPort } = setupTest({ useDefaultConnectPort: true });
    const startPromise = controller.start();
    await vi.waitFor(() => expect(ports).toHaveLength(1));
    ports[0]!.simulateMessage({ __offscreenAck: true });
    const ok = await startPromise;
    expect(ok).toBe(true);
    expect(connectPort).not.toHaveBeenCalled();
    expect(ports[0]!.postedMessages).toEqual([
      {
        action: "start",
        wsUrl: "wss://api.moss.cn/v1/realtime?model=moss-live-1.0",
        providerType: "moss-live",
        model: "moss-live-1.0",
        volume: 1
      }
    ]);
    ports[0]!.simulateMessage({ __offscreenAck: true });
    ports[0]!.simulateMessage({ type: "connected" });
    expect(controller.getState()).toBe("connected");
    await controller.stop();
  });

  it("默认 MOSS_LIVE 有状态端口确认前断连不重连，并上报可读错误", async () => {
    const ports: FakePort[] = [];
    const connectMock = vi.fn((info: { name: string }) => {
      const port = new FakePort(info.name);
      ports.push(port);
      return port;
    });
    vi.stubGlobal("chrome", {
      runtime: {
        lastError: null,
        connect: connectMock,
        sendMessage: vi.fn((message: { type?: string }, callback?: (response: unknown) => void) => {
          if (message?.type === "ensure-offscreen") {
            callback?.({ ok: true, ensured: true });
            return;
          }
          callback?.({ ok: true });
        })
      }
    });
    const { controller } = setupTest({ useDefaultConnectPort: true });
    const startPromise = controller.start();
    await vi.waitFor(() => expect(ports).toHaveLength(1));
    ports[0]!.disconnect();
    const ok = await startPromise;
    expect(ok).toBe(false);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(ports).toHaveLength(1);
    expect(controller.getState()).toBe("failure");
    expect(controller.getLastError()).toContain("在活性确认前断开");
    expect(controller.getLastError()).toContain("有状态端口不自动重连");
    expect(controller.getLastFailureKind()).toBe("network");
  });

  it("切换伴看平台保留当前连接，并提示重新连接后生效", async () => {
    let activeLiveProviderId = "moss-1";
    const providers = [
      { id: "moss-1", name: "平台一", type: "moss-live", baseUrl: "https://api.moss.cn", model: "moss-live-1.0", voiceId: "voice-a", hasSavedKey: true },
      { id: "moss-2", name: "平台二", type: "moss-live", baseUrl: "https://api.moss.cn", model: "moss-live-1.0", voiceId: "voice-b", hasSavedKey: true }
    ];
    const { controller, fakePort, connectPort, showNotice } = setupTest({
      sendRuntimeMessage: vi.fn(async (msg: RuntimeMessageInput) => {
        if (msg.type === "live-providers-list") return { ok: true, providers };
        if (msg.type === "get-settings") return { ok: true, settings: { activeLiveProviderId } };
        if (msg.type === "live-session-prepare") {
          return {
            ok: true,
            provider: { id: activeLiveProviderId, baseUrl: "https://api.moss.cn", model: "moss-live-1.0" }
          };
        }
        return { ok: true };
      })
    });
    await controller.refreshTarget();
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    const messageCount = fakePort.postedMessages.length;

    activeLiveProviderId = "moss-2";
    await controller.refreshTarget();

    expect(controller.getState()).toBe("connected");
    expect(fakePort.disconnected).toBe(false);
    expect(connectPort).toHaveBeenCalledTimes(1);
    expect(fakePort.postedMessages).toHaveLength(messageCount);
    expect(showNotice).toHaveBeenCalledWith("伴看平台已切换，当前连接保持不变；重新连接后生效", 6000);
    await controller.stop();
  });

  it("配置缺失失败态在凭证就绪后经 refreshTarget 转为可重试；仍缺 Key 时保持原失败态", async () => {
    let providers: Array<Record<string, unknown>> = [
      { id: "moss-1", presetId: "moss-live", name: "MOSS", type: "moss-live", baseUrl: "https://api.moss.cn", model: "moss-live-1.0", enabled: true, hasSavedKey: false }
    ];
    let aiProviders: Array<Record<string, unknown>> = [];
    let aiKeys: Record<string, string> = {};
    let failureResponse = { ok: false, failureKind: "key-missing", error: "未配置密钥" };

    const { controller } = setupTest({
      sendRuntimeMessage: vi.fn(async (msg: RuntimeMessageInput) => {
        const table: Record<string, () => unknown> = {
          "live-providers-list": () => ({ ok: true, providers }),
          "get-settings": () => ({ ok: true, settings: { activeLiveProviderId: String(providers[0]?.id || "") } }),
          "live-session-prepare": () => failureResponse,
          "ai-providers-list": () => ({ ok: true, providers: aiProviders }),
          "get-ai-provider-key": () => ({
            ok: true,
            apiKey: aiKeys[msg.type === "get-ai-provider-key" ? String(msg.providerId || "") : ""] || ""
          })
        };
        return (table[msg.type] ?? (() => ({ ok: true })))();
      })
    });

    await controller.start();
    expect(controller.getState()).toBe("failure");
    expect(controller.getLastFailureKind()).toBe("key-missing");

    await controller.refreshTarget();
    expect(controller.getLastFailureKind()).toBe("key-missing");

    providers = [{ ...providers[0], hasSavedKey: true }];
    await controller.refreshTarget();
    expect(controller.getState()).toBe("failure");
    expect(controller.getLastFailureKind()).toBe("unknown");

    providers = [
      { id: "gemini-1", presetId: "gemini-live", name: "Gemini", type: "gemini-live", baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-3.8-live", enabled: true, hasSavedKey: false }
    ];
    failureResponse = { ok: false, failureKind: "gemini-credential", error: "缺少 Gemini Key" };
    await controller.stop();
    await controller.start();
    expect(controller.getLastFailureKind()).toBe("gemini-credential");

    aiProviders = [
      { id: "ai-gem", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, hasSavedKey: true }
    ];
    aiKeys = { "ai-gem": "gem-secret" };
    await controller.refreshTarget();
    expect(controller.getState()).toBe("failure");
    expect(controller.getLastFailureKind()).toBe("unknown");
    await controller.stop();
  });

  it("handleStorageChanges 按变更键与 gemini-credential 失败态过滤刷新目标", async () => {
    let providers: Array<Record<string, unknown>> = [
      { id: "gemini-1", presetId: "gemini-live", name: "Gemini", type: "gemini-live", baseUrl: "https://generativelanguage.googleapis.com", model: "gemini-3.8-live", enabled: true, hasSavedKey: false }
    ];
    let aiProviders: Array<Record<string, unknown>> = [];
    let aiKeys: Record<string, string> = {};
    const sendRuntimeMessage = vi.fn(async (msg: RuntimeMessageInput) => {
      const table: Record<string, () => unknown> = {
        "live-providers-list": () => ({ ok: true, providers }),
        "get-settings": () => ({ ok: true, settings: { activeLiveProviderId: "gemini-1" } }),
        "live-session-prepare": () => ({ ok: false, failureKind: "gemini-credential", error: "缺少 Gemini Key" }),
        "ai-providers-list": () => ({ ok: true, providers: aiProviders }),
        "get-ai-provider-key": () => ({
          ok: true,
          apiKey: aiKeys[msg.type === "get-ai-provider-key" ? String(msg.providerId || "") : ""] || ""
        })
      };
      return (table[msg.type] ?? (() => ({ ok: true })))();
    });
    const { controller } = setupTest({ sendRuntimeMessage });

    controller.handleStorageChanges("sync", ["aiProviders"]);
    controller.handleStorageChanges("local", ["aiProviderKeys"]);
    await Promise.resolve();
    expect(sendRuntimeMessage).not.toHaveBeenCalledWith({ type: "live-providers-list" });

    controller.handleStorageChanges("sync", ["liveProviders"]);
    await vi.waitFor(() => {
      expect(sendRuntimeMessage).toHaveBeenCalledWith({ type: "live-providers-list" });
    });

    await controller.start();
    expect(controller.getLastFailureKind()).toBe("gemini-credential");

    sendRuntimeMessage.mockClear();
    aiProviders = [
      { id: "ai-gem", presetId: "gemini", baseUrl: "https://generativelanguage.googleapis.com", enabled: true, hasSavedKey: true }
    ];
    aiKeys = { "ai-gem": "gem-secret" };
    controller.handleStorageChanges("local", ["aiProviderKeys"]);
    await vi.waitFor(() => {
      expect(controller.getLastFailureKind()).toBe("unknown");
    });
    await controller.stop();
  });

  it("initiates permission request synchronously from start before any await tick", () => {
    let permCalled = false;
    const requestOrigins = vi.fn(async () => {
      permCalled = true;
      return { ok: true };
    });

    const { controller } = setupTest({ requestOrigins });

    const startPromise = controller.start();

    expect(permCalled).toBe(true);
    expect(requestOrigins).toHaveBeenCalledWith([
      "https://api.moss.cn",
      "wss://api.moss.cn/v1/realtime?model=moss-live-1.0"
    ]);

    return startPromise;
  });

  it("requests custom origin synchronously after refreshTarget without requesting default api.moss.cn", async () => {
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const { controller } = setupTest({
      requestOrigins,
      sendRuntimeMessage: async (msg: RuntimeMessageInput) => {
        if (msg.type === "live-providers-list") {
          return {
            ok: true,
            providers: [
              {
                id: "custom-1",
                name: "Custom",
                type: "moss-live",
                baseUrl: "https://custom.live.mosi.cn:8080",
                model: "moss-live-1.0",
                enabled: true,
                hasSavedKey: true
              }
            ]
          };
        }
        if (msg.type === "get-settings") {
          return { ok: true, settings: { activeLiveProviderId: "custom-1" } };
        }
        if (msg.type === "live-session-prepare") {
          return {
            ok: true,
            provider: {
              id: "custom-1",
              baseUrl: "https://custom.live.mosi.cn:8080",
              model: "moss-live-1.0"
            }
          };
        }
        return { ok: true };
      }
    });

    await controller.refreshTarget();
    await controller.start();

    expect(requestOrigins).toHaveBeenCalledWith([
      "https://custom.live.mosi.cn:8080",
      "wss://custom.live.mosi.cn:8080/v1/realtime?model=moss-live-1.0"
    ]);
    expect(requestOrigins).not.toHaveBeenCalledWith(["https://api.moss.cn"]);
  });

  it("requests generativelanguage.googleapis.com origins and posts gemini-live start action when target is gemini-live", async () => {
    const requestOrigins = vi.fn(async () => ({ ok: true }));
    const geminiProvider = {
      id: "gemini-live-1",
      name: "Gemini Live",
      type: "gemini-live" as const,
      baseUrl: "https://generativelanguage.googleapis.com",
      model: "gemini-3.1-flash-live-preview",
      enabled: true,
      hasSavedKey: true
    };
    const { controller, fakePort } = setupTest({
      requestOrigins,
      sendRuntimeMessage: async (msg: RuntimeMessageInput) => {
        if (msg.type === "live-providers-list") {
          return { ok: true, providers: [geminiProvider] };
        }
        if (msg.type === "get-settings") {
          return { ok: true, settings: { activeLiveProviderId: geminiProvider.id } };
        }
        if (msg.type === "live-session-prepare") {
          return { ok: true, provider: geminiProvider };
        }
        return { ok: true };
      }
    });

    await controller.refreshTarget();
    const ok = await controller.start();
    expect(ok).toBe(true);
    expect(requestOrigins).toHaveBeenCalledWith([
      "https://generativelanguage.googleapis.com",
      "wss://generativelanguage.googleapis.com"
    ]);
    expect(fakePort.postedMessages).toEqual([
      {
        action: "start",
        wsUrl:
          "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
        providerType: "gemini-live",
        model: "gemini-3.1-flash-live-preview",
        volume: 1
      }
    ]);
  });

  it("surfaces actionable re-save-in-settings error when background check detects revoked permission", async () => {
    const { controller, showNotice } = setupTest({
      sendRuntimeMessage: async (msg: RuntimeMessageInput) => {
        if (msg.type === "live-session-prepare") {
          return {
            ok: false,
            error: "未授予平台域名权限（https://custom.live.mosi.cn），请在设置中重新保存该平台以授予权限"
          };
        }
        return { ok: true };
      }
    });

    const ok = await controller.start();

    expect(ok).toBe(false);
    expect(controller.getState()).toBe("failure");
    expect(controller.getLastError()).toBe(
      "未授予平台域名权限（https://custom.live.mosi.cn），请在设置中重新保存该平台以授予权限"
    );
    expect(showNotice).not.toHaveBeenCalled();
  });

  it("handles user denial of host permissions with actionable failure state", async () => {
    const onStateChange = vi.fn();
    const { controller, showNotice } = setupTest({
      onStateChange,
      requestOrigins: async () => ({
        ok: false,
        error: "用户拒绝授予 host_permissions：未授权 https://api.moss.cn/*"
      })
    });

    const ok = await controller.start();

    expect(ok).toBe(false);
    expect(controller.getState()).toBe("failure");
    expect(controller.getLastError()).toContain("未授权 https://api.moss.cn/*");
    expect(controller.getLastFailureKind()).toBe("permission-denied");
    expect(showNotice).not.toHaveBeenCalled();
    expect(onStateChange).toHaveBeenCalledWith(
      "failure",
      "用户拒绝授予 host_permissions：未授权 https://api.moss.cn/*",
      "permission-denied"
    );
  });

  it("handles microphone permission denial with clear feedback and cleans up session rule", async () => {
    const onStateChange = vi.fn();
    const { controller, showNotice, connectPort, sendRuntimeMessage } = setupTest({
      onStateChange,
      startAudioCapture: async () => {
        throw new Error("麦克风权限被拒绝，请在浏览器地址栏允许访问麦克风后重试");
      }
    });

    const ok = await controller.start();

    expect(ok).toBe(false);
    expect(controller.getState()).toBe("failure");
    expect(controller.getLastError()).toBe("麦克风权限被拒绝，请在浏览器地址栏允许访问麦克风后重试");
    expect(controller.getLastFailureKind()).toBe("microphone");
    expect(showNotice).not.toHaveBeenCalled();
    expect(connectPort).not.toHaveBeenCalled();
    expect(sendRuntimeMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "live-session-cleanup" }));
    expect(onStateChange).toHaveBeenCalledWith(
      "failure",
      "麦克风权限被拒绝，请在浏览器地址栏允许访问麦克风后重试",
      "microphone"
    );
  });

  it("handles interrupt with speaking_state and posts interrupt action without disconnecting", async () => {
    const fakeVideo = { volume: 1, paused: false, pause: vi.fn(), play: vi.fn(async () => {}) } as unknown as HTMLVideoElement;
    const { controller, fakePort } = setupTest({ getVideoElement: () => fakeVideo });

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    expect(controller.getState()).toBe("connected");
    expect(fakeVideo.volume).toBeCloseTo(1, 5);

    fakePort.simulateMessage({ type: "speaking_state", speaking: true });
    expect(fakeVideo.volume).toBeCloseTo(0.2, 5);

    fakePort.postedMessages.length = 0;
    controller.interrupt();
    expect(fakePort.postedMessages).toContainEqual({ action: "interrupt" });
    expect(fakeVideo.volume).toBeCloseTo(1, 5);
    expect(controller.getState()).toBe("connected");

    fakePort.simulateMessage({ type: "speaking_state", speaking: true });
    expect(fakeVideo.volume).toBeCloseTo(0.2, 5);
    fakePort.simulateMessage({ type: "speaking_state", speaking: false });
    expect(fakeVideo.volume).toBeCloseTo(1, 5);

    await controller.stop();
    expect(fakeVideo.volume).toBeCloseTo(1, 5);
  });

  it("handles preparation failure (e.g. missing API key) without opening microphone", async () => {
    const { controller, showNotice, startAudioCapture } = setupTest({
      sendRuntimeMessage: async (msg: RuntimeMessageInput) => {
        if (msg.type === "live-session-prepare") {
          return { ok: false, error: "未配置 MOSS-LIVE 密钥，请先在设置中填写 API Key" };
        }
        return { ok: true };
      }
    });

    const ok = await controller.start();

    expect(ok).toBe(false);
    expect(controller.getState()).toBe("failure");
    expect(controller.getLastError()).toBe("未配置 MOSS-LIVE 密钥，请先在设置中填写 API Key");
    expect(showNotice).not.toHaveBeenCalled();
    expect(startAudioCapture).not.toHaveBeenCalled();
  });

  it("propagates the prepare failure category through onStateChange", async () => {
    const onStateChange = vi.fn();
    const { controller } = setupTest({
      onStateChange,
      sendRuntimeMessage: async (msg: RuntimeMessageInput) => {
        if (msg.type === "live-session-prepare") {
          return { ok: false, failureKind: "gemini-credential", error: "请配置 Gemini Key" };
        }
        return { ok: true };
      }
    });

    expect(await controller.start()).toBe(false);

    expect(onStateChange).toHaveBeenCalledWith("failure", "请配置 Gemini Key", "gemini-credential");
  });

  it("transitions to connecting, posts start to port, switches to connected, and streams mic audio frames", async () => {
    const { controller, fakePort, getAudioCapture } = setupTest();

    const startPromise = controller.start();
    expect(controller.getState()).toBe("connecting");

    const ok = await startPromise;
    expect(ok).toBe(true);

    expect(fakePort.postedMessages).toEqual([
      {
        action: "start",
        wsUrl: "wss://api.moss.cn/v1/realtime?model=moss-live-1.0",
        providerType: "moss-live",
        model: "moss-live-1.0",
        volume: 1
      }
    ]);

    fakePort.simulateMessage({ type: "connected" });
    expect(controller.getState()).toBe("connected");

    const capture = getAudioCapture()!;
    expect(capture).not.toBeNull();
    capture.emitFrame(new Uint8Array([10, 20, 30, 40]));

    expect(fakePort.postedMessages).toHaveLength(2);
    expect(fakePort.postedMessages[1]).toEqual({
      action: "audio",
      pcmBase64: expect.any(String)
    });
  });

  it("starts video capture only after connection, forwards JPEG as base64, and blocks old-session frames", async () => {
    const { controller, fakePort, startVideoCapture, getVideoCapture } = setupTest();

    await controller.start();
    expect(startVideoCapture).not.toHaveBeenCalled();
    fakePort.simulateMessage({ type: "connected" });
    const firstCapture = getVideoCapture()!;
    expect(startVideoCapture).toHaveBeenCalledTimes(1);
    expect(firstCapture.pauseWhenStatic).toBe(false);

    fakePort.postedMessages.length = 0;
    firstCapture.emitFrame(new Uint8Array([0xff, 0xd8, 7, 0xff, 0xd9]));
    expect(fakePort.postedMessages).toEqual([{ action: "video", jpegBase64: expect.any(String) }]);

    await controller.stop();
    expect(firstCapture.stopped).toBe(true);

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    fakePort.postedMessages.length = 0;
    firstCapture.emitFrame(new Uint8Array([1]));
    expect(fakePort.postedMessages).toHaveLength(0);

    getVideoCapture()!.emitFrame(new Uint8Array([2]));
    expect(fakePort.postedMessages).toEqual([{ action: "video", jpegBase64: expect.any(String) }]);
    await controller.stop();
  });

  it("enables pauseWhenStatic for gemini-live while keeping mic audio streaming when video pauses, and routes discrete prompts with frame snapshot only when suspended", async () => {
    const fakeVideo = document.createElement("video");
    Object.defineProperty(fakeVideo, "currentTime", { configurable: true, get: () => 85 });
    Object.defineProperty(fakeVideo, "paused", { configurable: true, get: () => true });
    const geminiProvider = {
      id: "gemini-live-1",
      name: "Gemini Live",
      type: "gemini-live" as const,
      baseUrl: "https://generativelanguage.googleapis.com",
      model: "gemini-3.8-live",
      enabled: true,
      hasSavedKey: true
    };
    const { controller, fakePort, getAudioCapture, getVideoCapture } = setupTest({
      getVideoElement: () => fakeVideo,
      getVideoContext: () => ({
        kind: "video",
        url: "https://www.bilibili.com/video/BV1test000000/",
        bvid: "BV1test000000",
        cid: "123",
        title: "测试视频",
        pageIndex: 1,
        pageCount: 1,
        pageTitle: "",
        chapters: []
      }),
      sendRuntimeMessage: async (msg: RuntimeMessageInput) => {
        if (msg.type === "live-providers-list") {
          return { ok: true, providers: [geminiProvider] };
        }
        if (msg.type === "get-settings") {
          return { ok: true, settings: { activeLiveProviderId: geminiProvider.id } };
        }
        if (msg.type === "live-session-prepare") {
          return { ok: true, provider: geminiProvider };
        }
        return { ok: true };
      }
    });

    await controller.refreshTarget();
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    const videoCapture = getVideoCapture()!;
    expect(videoCapture.pauseWhenStatic).toBe(true);

    videoCapture.suspended = true;
    fakePort.postedMessages.length = 0;
    getAudioCapture()!.emitFrame(new Uint8Array([1, 2, 3, 4]));
    expect(fakePort.postedMessages).toEqual([{ action: "audio", pcmBase64: expect.any(String) }]);

    fakePort.postedMessages.length = 0;
    expect(await controller.sendUserPrompt("这个图表说明了什么？")).toBe(true);
    expect(fakePort.postedMessages).toEqual([
      {
        action: "user_text",
        text: "[当前播放时刻：1:25]\n这个图表说明了什么？",
        jpegBase64: expect.any(String)
      }
    ]);

    videoCapture.suspended = false;
    fakePort.postedMessages.length = 0;
    expect(await controller.sendUserPrompt("继续解释下一步")).toBe(true);
    expect(fakePort.postedMessages).toEqual([
      {
        action: "user_text",
        text: "[当前播放时刻：1:25]\n继续解释下一步"
      }
    ]);
    await controller.stop();
  });

  it("applies low-bandwidth capture from start and reconfigures capture from media.configured, falling back once on error", async () => {
    const sendRuntimeMessage = vi.fn(async (msg: RuntimeMessageInput) => {
      if (msg.type === "live-session-prepare") {
        return {
          ok: true,
          liveLowBandwidth: true,
          provider: {
            id: "moss-1",
            baseUrl: "https://api.moss.cn",
            model: "moss-live-1.0"
          }
        };
      }
      return { ok: true };
    });
    const { controller, fakePort, showNotice, getVideoCapture } = setupTest({ sendRuntimeMessage });

    await controller.start();
    expect(fakePort.postedMessages).toContainEqual(
      expect.objectContaining({ action: "start", lowBandwidth: true })
    );
    fakePort.simulateMessage({ type: "connected" });

    const capture = getVideoCapture()!;
    expect(capture.config).toMatchObject({ maxLongSide: 384, jpegQuality: 0.5, intervalMs: 2000 });

    fakePort.simulateMessage({
      type: "video_configured",
      video: { maxLongSide: 400, jpegQuality: 0.55, intervalMs: 1500 }
    });
    expect(capture.config).toMatchObject({ maxLongSide: 400, jpegQuality: 0.55, intervalMs: 1500 });

    fakePort.simulateMessage({
      type: "video_configured",
      video: { maxLongSide: 512, jpegQuality: 0.75, intervalMs: 1000 },
      error: "low bandwidth unsupported"
    });
    fakePort.simulateMessage({
      type: "video_configured",
      video: { maxLongSide: 512, jpegQuality: 0.75, intervalMs: 1000 },
      error: "low bandwidth unsupported again"
    });
    expect(capture.config).toMatchObject({ maxLongSide: 512, jpegQuality: 0.75, intervalMs: 1000 });
    const fallbackNotices = showNotice.mock.calls.filter(([text]) =>
      String(text).includes("回退默认画质")
    );
    expect(fallbackNotices).toHaveLength(1);
    expect(fallbackNotices[0]?.[0]).not.toContain("unsupported");

    await controller.stop();
  });

  it("toggles microphone mute, syncs mic_state over port, and suppresses upstream audio while muted", async () => {
    const { controller, fakePort, getAudioCapture } = setupTest();

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    fakePort.postedMessages.length = 0;

    expect(controller.isMuted()).toBe(false);

    controller.toggleMute();
    expect(controller.isMuted()).toBe(true);
    expect(getAudioCapture()?.isMuted()).toBe(true);
    expect(fakePort.postedMessages).toEqual([{ action: "mic_state", enabled: false }]);

    getAudioCapture()!.emitFrame(new Uint8Array([1, 2, 3, 4]));
    expect(fakePort.postedMessages).toHaveLength(1);

    controller.toggleMute();
    expect(controller.isMuted()).toBe(false);
    expect(getAudioCapture()?.isMuted()).toBe(false);
    expect(fakePort.postedMessages).toEqual([
      { action: "mic_state", enabled: false },
      { action: "mic_state", enabled: true }
    ]);
  });

  it("shows web search progress and terminal states without ending the live session", async () => {
    const { controller, fakePort, showNotice } = setupTest();
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });

    fakePort.simulateMessage({
      type: "tool_status",
      event: { tool: "web_search", status: "searching", query: "最新财报" }
    });
    fakePort.simulateMessage({
      type: "tool_status",
      event: { tool: "web_search", status: "done", query: "最新财报", resultCount: 3 }
    });
    fakePort.simulateMessage({
      type: "tool_status",
      event: { tool: "web_search", status: "no_results", query: "不存在的事实" }
    });
    fakePort.simulateMessage({
      type: "tool_status",
      event: { tool: "web_search", status: "failed", query: "超时查询", error: "联网搜索超时" }
    });

    expect(showNotice).toHaveBeenNthCalledWith(1, "正在联网查证：最新财报", 35000);
    expect(showNotice).toHaveBeenNthCalledWith(2, "联网查证完成：最新财报（3 条结果）");
    expect(showNotice).toHaveBeenNthCalledWith(3, "联网查证无结果：不存在的事实", 6000);
    expect(showNotice).toHaveBeenNthCalledWith(4, "联网查证失败：超时查询，请稍后重试", 6000);
    expect(controller.getState()).toBe("connected");
    await controller.stop();
  });

  it("forwards transcript events to merger while active and blocks late transcript events after hangup", async () => {
    const { controller, fakePort, receivedTranscripts, isMergerDisposed, getAudioCapture } = setupTest();

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });

    fakePort.simulateMessage({
      type: "transcript",
      event: { kind: "input.done", text: "你好" }
    });
    fakePort.simulateMessage({
      type: "transcript",
      event: { kind: "output.done", text: "你好，我在！", runId: "r1", turnId: "t1" }
    });

    expect(receivedTranscripts).toHaveLength(2);

    await controller.stop();
    expect(getAudioCapture()?.stopped).toBe(true);
    expect(isMergerDisposed()).toBe(true);

    fakePort.simulateMessage({
      type: "transcript",
      event: { kind: "output.done", text: "挂断后的迟到回复", runId: "r2", turnId: "t2" }
    });
    expect(receivedTranscripts).toHaveLength(2);
  });

  it("transitions to failure, stops capture, disposes merger, and cleans up rule on port error message", async () => {
    const { controller, fakePort, showNotice, sendRuntimeMessage, getAudioCapture, isMergerDisposed } =
      setupTest();

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    expect(controller.getState()).toBe("connected");

    fakePort.simulateMessage({ type: "error", error: "WebSocket 连接失败" });

    expect(controller.getState()).toBe("failure");
    expect(getAudioCapture()?.stopped).toBe(true);
    expect(isMergerDisposed()).toBe(true);
    expect(controller.getLastError()).toBe("伴看连接已断开。");
    expect(controller.getLastFailureKind()).toBe("network");
    expect(showNotice).not.toHaveBeenCalled();
    expect(sendRuntimeMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "live-session-cleanup" }));
  });

  it("surfaces runtime microphone failure, stops capture, and restores ducking only once", async () => {
    const captureBox: {
      options: PageAudioCaptureOptions | null;
      capture: FakeAudioCapture | null;
    } = { options: null, capture: null };
    const fakeVideo = { volume: 1, paused: false, pause: vi.fn(), play: vi.fn(async () => {}) } as unknown as HTMLVideoElement;
    const onStateChange = vi.fn();
    const { controller, fakePort, showNotice, sendRuntimeMessage } = setupTest({
      onStateChange,
      getVideoElement: () => fakeVideo,
      startAudioCapture: async (options) => {
        captureBox.options = options;
        captureBox.capture = new FakeAudioCapture(options);
        return captureBox.capture;
      }
    });

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    captureBox.options?.onVadStateChange?.(true);
    expect(fakeVideo.volume).toBeCloseTo(0.2, 5);

    const error = new Error("麦克风连接已中断，请检查设备或浏览器权限后重试");
    captureBox.options?.onMicrophoneError?.(error);
    captureBox.options?.onMicrophoneError?.(error);

    expect(controller.getState()).toBe("failure");
    expect(fakeVideo.volume).toBeCloseTo(1, 5);
    expect(captureBox.capture?.stopped).toBe(true);
    expect(fakePort.disconnected).toBe(true);
    expect(controller.getLastError()).toBe(error.message);
    expect(controller.getLastFailureKind()).toBe("microphone");
    expect(showNotice).not.toHaveBeenCalled();
    expect(onStateChange).toHaveBeenCalledWith("failure", error.message, "microphone");
    expect(onStateChange.mock.calls.filter(([state]) => state === "failure")).toHaveLength(1);
    expect(sendRuntimeMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "live-session-cleanup" }));
  });

  it("classifies rejected provider credentials without echoing the key into feedback", async () => {
    const onStateChange = vi.fn();
    const { controller, fakePort, showNotice } = setupTest({ onStateChange });

    await controller.start();
    fakePort.simulateMessage({
      type: "error",
      code: 1008,
      error: "401 Unauthorized: Bearer sk-live-secret"
    });

    expect(onStateChange).toHaveBeenCalledWith(
      "failure",
      "平台拒绝了 API Key，请检查或更换后重试",
      "key-rejected"
    );
    expect(controller.getLastError()).toBe("平台拒绝了 API Key，请检查或更换后重试");
    expect(controller.getLastFailureKind()).toBe("key-rejected");
    expect(showNotice).not.toHaveBeenCalled();
    expect(JSON.stringify(onStateChange.mock.calls)).not.toContain("sk-live-secret");
  });

  it("does not expose server diagnostics or credentials through public network failure feedback", async () => {
    const onStateChange = vi.fn();
    const { controller, fakePort, showNotice } = setupTest({ onStateChange });

    await controller.start();
    fakePort.simulateMessage({
      type: "error",
      code: 1006,
      reason: "Relay rejected apiKey=sk-live-secret",
      error: "Bearer sk-live-secret"
    });

    expect(onStateChange).toHaveBeenCalledWith(
      "failure",
      expect.stringContaining("1006"),
      "network"
    );
    const publicFeedback = JSON.stringify([onStateChange.mock.calls, showNotice.mock.calls]);
    expect(publicFeedback).not.toContain("sk-live-secret");
    expect(publicFeedback).not.toContain("Relay rejected");
    expect(publicFeedback).not.toContain("Bearer");
  });

  it("classifies an unexpected background port disconnect as a network failure", async () => {
    const onStateChange = vi.fn();
    const { controller, fakePort } = setupTest({ onStateChange });

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    fakePort.disconnect();

    expect(onStateChange).toHaveBeenCalledWith(
      "failure",
      expect.stringContaining("后台伴看通道已断开"),
      "network"
    );
  });

  it("stop() closes connection, stops mic capture, calls cleanup, and resets to idle", async () => {
    const { controller, fakePort, sendRuntimeMessage, getAudioCapture } = setupTest();

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });

    await controller.stop();

    expect(controller.getState()).toBe("idle");
    expect(controller.isMuted()).toBe(false);
    expect(getAudioCapture()?.stopped).toBe(true);
    expect(fakePort.postedMessages).toContainEqual({ action: "stop" });
    expect(fakePort.disconnected).toBe(true);
    expect(sendRuntimeMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "live-session-cleanup" }));
  });

  it("空闲态 stop() 不发无会话 id 的 cleanup，避免清掉接管后的新会话", async () => {
    const { controller, sendRuntimeMessage } = setupTest();

    await controller.stop();

    expect(controller.getState()).toBe("idle");
    expect(sendRuntimeMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "live-session-cleanup" })
    );
  });

  it("rejects late events from stopped session (generation check)", async () => {
    const { controller, fakePort } = setupTest();

    await controller.start();
    await controller.stop();
    expect(controller.getState()).toBe("idle");

    fakePort.simulateMessage({ type: "connected" });

    expect(controller.getState()).toBe("idle");
  });

  it("regression: when stop() races in-flight live-session-prepare, stale return cleans up session rule", async () => {
    let resolvePrepare!: (val: unknown) => void;
    const preparePromise = new Promise((resolve) => {
      resolvePrepare = resolve;
    });

    const { controller, sendRuntimeMessage } = setupTest({
      sendRuntimeMessage: vi.fn(async (msg: RuntimeMessageInput) => {
        if (msg.type === "live-session-prepare") {
          return preparePromise;
        }
        return { ok: true };
      })
    });

    const startPromise = controller.start();
    expect(controller.getState()).toBe("connecting");

    await controller.stop();
    expect(controller.getState()).toBe("idle");

    resolvePrepare({
      ok: true,
      provider: { id: "moss-1", baseUrl: "https://api.moss.cn", model: "moss-live-1.0" }
    });

    const ok = await startPromise;
    expect(ok).toBe(false);
    expect(controller.getState()).toBe("idle");
    expect(sendRuntimeMessage).toHaveBeenCalledWith(expect.objectContaining({ type: "live-session-cleanup" }));
  });
});

describe("LiveChatController video context and page tools", () => {
  function setupContextTest(overrides: {
    getVideoContext?: () => MossLiveVideoContext | null;
    providerType?: LiveProviderType;
    executeTool?: LiveChatControllerDeps["executeTool"];
    subscribeVideoContextChanges?: (listener: () => void) => () => void;
    onVideoContextSwitch?: (context: import("../../apps/extension/src/live/moss-live-protocol.js").MossLiveSessionContext | null) => void;
    videoBackendTaskManager?: LiveVideoBackendTaskManager;
    persistTextToolRecord?: (record: import("../../apps/extension/src/live/live-text-tool-records.js").LiveTextToolRecord) => Promise<void> | void;
  }) {
    const fakePort = new FakePort();
    let audioCapture: FakeAudioCapture | null = null;
    let videoCapture: FakeVideoCapture | null = null;
    const providerType = overrides.providerType ?? "moss-live";
    const controller = createLiveChatController({
      connectPort: () => fakePort,
      requestOrigins: async () => ({ ok: true }),
      sendRuntimeMessage: makeRuntimeSender((msg) => msg.type === "live-session-prepare"
        ? {
            ok: true,
            provider: {
              type: providerType,
              baseUrl: providerType === "gemini-live"
                ? "https://generativelanguage.googleapis.com"
                : "https://api.moss.cn",
              model: providerType === "gemini-live" ? "gemini-3.8-live" : "moss-live-1.0"
            }
          }
        : { ok: true }),
      startAudioCapture: async (options) => {
        audioCapture = new FakeAudioCapture(options);
        return audioCapture;
      },
      startVideoCapture: (options) => {
        videoCapture = new FakeVideoCapture(options);
        return videoCapture;
      },
      ...(overrides.getVideoContext !== undefined ? { getVideoContext: overrides.getVideoContext } : {}),
      ...(overrides.executeTool !== undefined ? { executeTool: overrides.executeTool } : {}),
      ...(overrides.subscribeVideoContextChanges !== undefined ? { subscribeVideoContextChanges: overrides.subscribeVideoContextChanges } : {}),
      ...(overrides.onVideoContextSwitch !== undefined ? { onVideoContextSwitch: overrides.onVideoContextSwitch } : {}),
      ...(overrides.videoBackendTaskManager !== undefined ? { videoBackendTaskManager: overrides.videoBackendTaskManager } : {}),
      ...(overrides.persistTextToolRecord !== undefined ? { persistTextToolRecord: overrides.persistTextToolRecord } : {})
    });
    return {
      controller,
      fakePort,
      get audioCapture() { return audioCapture; },
      get videoCapture() { return videoCapture; }
    };
  }

  const initialContext: MossLiveVideoContext = {
    kind: "video",
    url: "https://www.bilibili.com/video/BV1test000000/",
    bvid: "BV1test000000",
    cid: "123",
    title: "旧视频",
    pageIndex: 1,
    pageCount: 1,
    pageTitle: "",
    chapters: []
  };

  it("invalidates context on SPA navigation, restores the settled clip, and unsubscribes on stop", async () => {
    let context: MossLiveVideoContext | null = initialContext;
    let contextListener: (() => void) | null = null;
    const unsubscribe = vi.fn();
    const { controller, fakePort } = setupContextTest({
      getVideoContext: () => context,
      subscribeVideoContextChanges: (listener) => {
        contextListener = listener;
        return unsubscribe;
      }
    });

    await controller.start();
    expect(fakePort.postedMessages[0]).toEqual({
      action: "start",
      wsUrl: "wss://api.moss.cn/v1/realtime?model=moss-live-1.0",
      providerType: "moss-live",
      model: "moss-live-1.0",
      volume: 1,
      videoContext: initialContext
    });
    fakePort.simulateMessage({ type: "connected" });
    fakePort.postedMessages.length = 0;

    const { contentEventBus } = await import("../../apps/extension/src/shared/content-event-bus.js");
    contentEventBus.emit("host:url-change", { url: location.href });
    expect(fakePort.postedMessages).toEqual([
      { action: "context_update", videoContext: null }
    ]);

    const nextContext = { ...initialContext, bvid: "BV1next000000", cid: "456", title: "新视频" };
    context = nextContext;
    contextListener!();
    expect(fakePort.postedMessages.at(-1)).toEqual({ action: "context_update", videoContext: nextContext });

    await controller.stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("delivers the overview completed mid-session and ignores duplicate or late updates", async () => {
    const generatingOverview = {
      phase: "generating" as const,
      coverage: "none" as const,
      summary: "",
      chapters: [],
      statusText: "全片概览正在生成，尚未完成。"
    };
    const readyOverview = {
      phase: "ready" as const,
      coverage: "complete" as const,
      summary: "全片介绍实时语音链路。",
      chapters: [{ from: 0, to: 120, time: "0:00", title: "开场", summary: "为什么需要实时" }],
      statusText: ""
    };
    let context: MossLiveVideoContext | null = { ...initialContext, overview: generatingOverview };
    let contextListener: (() => void) | null = null;
    const { controller, fakePort } = setupContextTest({
      getVideoContext: () => context,
      subscribeVideoContextChanges: (listener) => {
        contextListener = listener;
        return () => {};
      }
    });

    await controller.start();
    expect((fakePort.postedMessages[0] as { videoContext?: MossLiveVideoContext }).videoContext?.overview).toEqual(generatingOverview);
    fakePort.simulateMessage({ type: "connected" });
    fakePort.postedMessages.length = 0;

    context = { ...initialContext, overview: readyOverview };
    contextListener!();
    contextListener!();
    expect(fakePort.postedMessages).toEqual([
      { action: "context_update", videoContext: context }
    ]);

    await controller.stop();
    fakePort.postedMessages.length = 0;
    contextListener!();
    expect(fakePort.postedMessages).toHaveLength(0);
  });

  it("runs native delegations through the task manager and caps every callback at 2000 Unicode characters", async () => {
    const runTask = vi.fn<LiveVideoBackendTaskManager["runTask"]>(async (options) => {
      options.onSilentProgress("😀".repeat(2001));
      options.onSpokenResult("后台总结完成");
      return null;
    });
    const manager: LiveVideoBackendTaskManager = {
      runTask,
      cancelTask: vi.fn(() => true),
      cancelAllTasks: vi.fn()
    };
    const { controller, fakePort } = setupContextTest({ videoBackendTaskManager: manager });
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    fakePort.postedMessages.length = 0;

    fakePort.simulateMessage({
      type: "delegation_created",
      delegation: {
        delegationId: "del_001",
        objective: "总结全片",
        context: ["近期对话"],
        scope: "time_range",
        timeRange: { startSec: 12, endSec: 48 }
      }
    });
    await vi.waitFor(() => expect(runTask).toHaveBeenCalledTimes(1));

    const options = runTask.mock.calls[0][0];
    expect(options).toMatchObject({
      taskId: "del_001",
      objective: "总结全片",
      context: ["近期对话"],
      scope: "time_range",
      timeRange: { startSec: 12, endSec: 48 }
    });
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(fakePort.postedMessages).toEqual([
      { action: "delegation_silent", delegationId: "del_001", content: "😀".repeat(2000) },
      {
        action: "delegation_result",
        delegationId: "del_001",
        status: "completed",
        content: "后台总结完成"
      }
    ]);
    await controller.stop();
  });

  it("reports reasoning delegations as in progress on timeout without cancelling the final result", async () => {
    vi.useFakeTimers();
    let finishTask: (() => void) | undefined;
    const runTask = vi.fn<LiveVideoBackendTaskManager["runTask"]>((options) => new Promise((resolve) => {
      finishTask = () => {
        options.onSpokenResult("最终答案");
        resolve(null);
      };
    }));
    const manager: LiveVideoBackendTaskManager = {
      runTask,
      cancelTask: vi.fn(() => true),
      cancelAllTasks: vi.fn()
    };
    const { controller, fakePort } = setupContextTest({ videoBackendTaskManager: manager });
    try {
      await controller.start();
      fakePort.simulateMessage({ type: "connected" });
      fakePort.postedMessages.length = 0;
      fakePort.simulateMessage({
        type: "delegation_created",
        delegation: {
          delegationId: "del_reasoning",
          objective: "检索细节",
          context: [],
          purpose: "reasoning",
          timeoutMs: 1000
        }
      });
      await Promise.resolve();
      expect(runTask).toHaveBeenCalledTimes(1);
      expect(fakePort.postedMessages).toEqual([]);

      await vi.advanceTimersByTimeAsync(1000);
      expect(fakePort.postedMessages).toEqual([{
        action: "delegation_result",
        delegationId: "del_reasoning",
        status: "in_progress",
        content: "后台分析仍在进行，完成后我会继续汇报。"
      }]);

      finishTask!();
      await Promise.resolve();
      await Promise.resolve();
      expect(fakePort.postedMessages.at(-1)).toEqual({
        action: "delegation_result",
        delegationId: "del_reasoning",
        status: "completed",
        content: "最终答案"
      });
      expect(manager.cancelTask).not.toHaveBeenCalled();
    } finally {
      await controller.stop();
      vi.useRealTimers();
    }
  });

  it("maps delegation errors and applies server cancellation by task id", async () => {
    const runTask = vi.fn<LiveVideoBackendTaskManager["runTask"]>(async (options) => {
      if (options.taskId === "del_failed") options.onError?.("模型请求失败");
      return null;
    });
    const cancelTask = vi.fn(() => true);
    const manager: LiveVideoBackendTaskManager = {
      runTask,
      cancelTask,
      cancelAllTasks: vi.fn()
    };
    const { controller, fakePort } = setupContextTest({ videoBackendTaskManager: manager });
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    fakePort.postedMessages.length = 0;

    fakePort.simulateMessage({
      type: "delegation_created",
      delegation: { delegationId: "del_failed", objective: "检索细节", context: [] }
    });
    await vi.waitFor(() => expect(fakePort.postedMessages).toContainEqual({
      action: "delegation_result",
      delegationId: "del_failed",
      status: "failed",
      content: "模型请求失败"
    }));

    fakePort.simulateMessage({ type: "delegation_cancelled", delegationId: "del_failed" });
    expect(cancelTask).toHaveBeenCalledWith("del_failed");
    await controller.stop();
  });

  it("cancels all delegations on video identity changes but not overview-only refreshes", async () => {
    let context: MossLiveVideoContext | null = initialContext;
    let contextListener: (() => void) | null = null;
    const cancelAllTasks = vi.fn();
    const manager: LiveVideoBackendTaskManager = {
      runTask: vi.fn(async () => null),
      cancelTask: vi.fn(() => true),
      cancelAllTasks
    };
    const { controller } = setupContextTest({
      getVideoContext: () => context,
      subscribeVideoContextChanges: (listener) => {
        contextListener = listener;
        return () => {};
      },
      videoBackendTaskManager: manager
    });
    await controller.start();
    cancelAllTasks.mockClear();

    context = {
      ...initialContext,
      overview: {
        phase: "ready",
        coverage: "complete",
        summary: "概览已就绪",
        chapters: [],
        statusText: ""
      }
    };
    contextListener!();
    expect(cancelAllTasks).not.toHaveBeenCalled();

    context = { ...initialContext, cid: "456", pageIndex: 2 };
    contextListener!();
    expect(cancelAllTasks).toHaveBeenCalledTimes(1);
    await controller.stop();
  });

  it("drops late delegation and page tool results without reconnecting on a video switch", async () => {
    let context: MossLiveVideoContext | null = initialContext;
    let contextListener: (() => void) | null = null;
    let finishDelegation: (() => void) | undefined;
    let resolvePageTool: ((result: LiveToolResult) => void) | undefined;
    const cancelAllTasks = vi.fn();
    const onVideoContextSwitch = vi.fn();
    const manager: LiveVideoBackendTaskManager = {
      runTask: vi.fn<LiveVideoBackendTaskManager["runTask"]>((options) => new Promise((resolve) => {
        finishDelegation = () => {
          options.onSpokenResult("旧视频委派结果");
          resolve(null);
        };
      })),
      cancelTask: vi.fn(() => true),
      cancelAllTasks
    };
    const executeTool = vi.fn(() => new Promise<LiveToolResult>((resolve) => {
      resolvePageTool = resolve;
    }));
    const harness = setupContextTest({
      getVideoContext: () => context,
      subscribeVideoContextChanges: (listener) => {
        contextListener = listener;
        return () => {};
      },
      onVideoContextSwitch,
      videoBackendTaskManager: manager,
      executeTool
    });
    const { controller, fakePort } = harness;
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    cancelAllTasks.mockClear();

    fakePort.simulateMessage({
      type: "delegation_created",
      delegation: { delegationId: "old-delegation", objective: "总结旧视频", context: [] }
    });
    fakePort.simulateMessage({
      type: "tool_call",
      call: { callId: "old-tool", name: "search_video_subtitles", arguments: { query: "旧问题" } }
    });
    await vi.waitFor(() => {
      expect(manager.runTask).toHaveBeenCalledTimes(1);
      expect(executeTool).toHaveBeenCalledTimes(1);
    });
    expect(controller.getTextToolRecords()).toHaveLength(1);
    fakePort.postedMessages.length = 0;

    context = { ...initialContext, bvid: "BV1next000000", cid: "456", title: "新视频" };
    contextListener!();

    expect(cancelAllTasks).toHaveBeenCalledTimes(1);
    expect(onVideoContextSwitch).toHaveBeenCalledWith(context);
    expect(controller.getTextToolRecords()).toEqual([]);
    expect(controller.getState()).toBe("connected");
    expect(fakePort.disconnected).toBe(false);
    expect(harness.audioCapture?.stopped).toBe(false);
    expect(harness.videoCapture?.stopped).toBe(false);
    expect(fakePort.postedMessages).toEqual([
      { action: "context_update", videoContext: context }
    ]);

    finishDelegation!();
    resolvePageTool!({
      ok: true,
      video: {
        bvid: initialContext.bvid,
        cid: initialContext.cid,
        pageIndex: initialContext.pageIndex
      },
      query: "旧问题",
      total: 1,
      items: [{ from: 0, to: 1, time: "0:00", content: "旧视频工具结果" }]
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(fakePort.postedMessages).toEqual([
      { action: "context_update", videoContext: context }
    ]);
    await controller.stop();
  });

  it("returns tool failures to offscreen without tearing down the connected session", async () => {
    const executeTool = vi.fn(async (): Promise<LiveToolResult> => {
      throw new Error("subtitle unavailable");
    });
    const { controller, fakePort } = setupContextTest({ executeTool });
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    const call: MossLiveToolCall = {
      callId: "call-1",
      name: "search_video_subtitles",
      arguments: { query: "字幕" }
    };
    fakePort.simulateMessage({ type: "tool_call", call });

    await vi.waitFor(() => {
      expect(fakePort.postedMessages).toContainEqual({
        action: "tool_result",
        callId: "call-1",
        result: { ok: false, error: "页面工具执行失败：subtitle unavailable" }
      });
    });
    expect(executeTool).toHaveBeenCalledWith(call);
    expect(controller.getState()).toBe("connected");
    expect(fakePort.disconnected).toBe(false);
  });

  it("does not execute late player controls after hangup", async () => {
    const executeTool = vi.fn<NonNullable<LiveChatControllerDeps["executeTool"]>>();
    const { controller, fakePort } = setupContextTest({ executeTool });
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    await controller.stop();
    fakePort.postedMessages.length = 0;

    fakePort.simulateMessage({
      type: "tool_call",
      call: {
        callId: "late-player",
        name: "control_bilibili_player",
        arguments: { command: "seek", time: 40 }
      }
    });
    await Promise.resolve();
    expect(executeTool).not.toHaveBeenCalled();
    expect(fakePort.postedMessages).toHaveLength(0);
  });

  it("forwards mic VAD and video audio status callbacks and provides getters", async () => {
    const captureBox: {
      options: PageAudioCaptureOptions | null;
      capture: FakeAudioCapture | null;
    } = { options: null, capture: null };
    const vadStates: boolean[] = [];
    const videoStatuses: string[] = [];
    const fakePort = new FakePort();

    const controller = createLiveChatController({
      connectPort: () => fakePort,
      requestOrigins: async () => ({ ok: true }),
      sendRuntimeMessage: makeRuntimeSender((msg) => msg.type === "live-session-prepare"
        ? { ok: true, provider: { baseUrl: "https://api.moss.cn", model: "moss-live-1.0" } }
        : { ok: true }),
      startAudioCapture: async (opts) => {
        captureBox.options = opts;
        captureBox.capture = new FakeAudioCapture(opts);
        return captureBox.capture;
      },
      startVideoCapture: () => new FakeVideoCapture({ onJpegFrame: () => {} }),
      onVadStateChange: (active) => vadStates.push(active),
      onVideoAudioStatusChange: (status) => videoStatuses.push(status)
    });

    expect(controller.getVideoAudioStatus()).toBe("未开启");

    await controller.start();
    fakePort.simulateMessage({ type: "connected" });

    expect(controller.isSharingVideoAudio()).toBe(false);
    expect(controller.getVideoAudioStatus()).toBe("未开启");
    controller.setShareVideoAudio(true);
    expect(controller.getVideoAudioStatus()).toBe("已获取音轨");

    captureBox.options?.onVadStateChange?.(true);
    expect(vadStates).toEqual([true]);

    captureBox.options?.onVideoAudioStatusChange?.("视频已静音");
    expect(videoStatuses).toEqual(["视频已静音"]);

    controller.setShareVideoAudio(false);
    expect(captureBox.capture?.videoAudioShared).toBe(false);

    await controller.stop();
  });

  describe("MOSS session_id persistence, auto-reconnect notice and close diagnostics", () => {
    it("saves session_id on session_attached and carries it on subsequent start, clears on stop()", async () => {
      const ports: FakePort[] = [];
      const showNotice = vi.fn();
      const controller = createLiveChatController({
        connectPort: () => {
          const port = new FakePort();
          ports.push(port);
          return port;
        },
        requestOrigins: async () => ({ ok: true }),
        sendRuntimeMessage: makeRuntimeSender((msg) => msg.type === "live-session-prepare"
          ? { ok: true, provider: { baseUrl: "https://api.moss.cn", model: "moss-live-1.0" } }
          : { ok: true }),
        startAudioCapture: async (opts) => new FakeAudioCapture(opts),
        startVideoCapture: () => new FakeVideoCapture({ onJpegFrame: () => {} }),
        showNotice
      });

      await controller.start();
      expect(ports[0].postedMessages[0]).not.toHaveProperty("sessionId");

      ports[0].simulateMessage({ type: "session_attached", sessionId: "sess-moss-persist-99" });
      ports[0].simulateMessage({ type: "closed", code: 1006 });

      await controller.start();
      expect(ports[1].postedMessages[0]).toMatchObject({
        action: "start",
        sessionId: "sess-moss-persist-99"
      });

      await controller.stop();
      await controller.start();
      expect(ports[2].postedMessages[0]).not.toHaveProperty("sessionId");
      await controller.stop();
    });

    it("重连只更新状态，保留内部关闭码且不弹出限时提示", async () => {
      const fakePort = new FakePort();
      const showNotice = vi.fn();
      const onReconnecting = vi.fn();
      const controller = createLiveChatController({
        connectPort: () => fakePort,
        requestOrigins: async () => ({ ok: true }),
        sendRuntimeMessage: makeRuntimeSender((msg) => msg.type === "live-session-prepare"
          ? { ok: true, provider: { baseUrl: "https://api.moss.cn", model: "moss-live-1.0" } }
          : { ok: true }),
        startAudioCapture: async (opts) => new FakeAudioCapture(opts),
        startVideoCapture: () => new FakeVideoCapture({ onJpegFrame: () => {} }),
        showNotice,
        onReconnecting
      });

      await controller.start();
      fakePort.simulateMessage({ type: "connected" });
      expect(controller.getState()).toBe("connected");
      expect(controller.isReconnecting?.()).toBe(false);

      fakePort.simulateMessage({
        type: "reconnecting",
        attempt: 1,
        maxAttempts: 3,
        code: 1006,
        reason: "Connection reset",
        error: "Relay 连接中断"
      });

      expect(controller.getState()).toBe("connecting");
      expect(controller.isReconnecting?.()).toBe(true);
      expect(onReconnecting).toHaveBeenCalledWith({
        attempt: 1,
        maxAttempts: 3,
        code: 1006,
        notice: "正在重新连接伴看（1/3）"
      });
      expect(showNotice).not.toHaveBeenCalled();

      fakePort.simulateMessage({ type: "connected" });
      expect(controller.getState()).toBe("connected");
      expect(controller.isReconnecting?.()).toBe(false);
    });

    it("closed 失败仅保留安全关闭码，不回显外部诊断", async () => {
      const fakePort = new FakePort();
      const showNotice = vi.fn();
      const onStateChange = vi.fn();
      const controller = createLiveChatController({
        connectPort: () => fakePort,
        onStateChange,
        requestOrigins: async () => ({ ok: true }),
        sendRuntimeMessage: makeRuntimeSender((msg) => msg.type === "live-session-prepare"
          ? { ok: true, provider: { baseUrl: "https://api.moss.cn", model: "moss-live-1.0" } }
          : { ok: true }),
        startAudioCapture: async (opts) => new FakeAudioCapture(opts),
        startVideoCapture: () => new FakeVideoCapture({ onJpegFrame: () => {} }),
        showNotice
      });

      await controller.start();
      fakePort.simulateMessage({ type: "connected" });

      fakePort.simulateMessage({
        type: "closed",
        code: 1006,
        reason: "Relay timeout apiKey=sk-live-secret",
        error: "Bearer sk-live-secret"
      });

      expect(controller.getState()).toBe("failure");
      expect(controller.getLastError()).toBe("伴看连接已断开（关闭码: 1006）。");
      expect(controller.getLastFailureKind()).toBe("network");
      expect(showNotice).not.toHaveBeenCalled();
      expect(onStateChange).toHaveBeenCalledWith(
        "failure",
        "伴看连接已断开（关闭码: 1006）。",
        "network"
      );
      expect(JSON.stringify([onStateChange.mock.calls, showNotice.mock.calls])).not.toContain("sk-live-secret");

      await controller.stop();
      expect(controller.getLastError()).toBeUndefined();
      expect(controller.getLastFailureKind()).toBeUndefined();
    });
  });

  it("Gemini 委托的流式片段、完成与重复事件归并为一个文本工具记录", async () => {
    const runTask = vi.fn<LiveVideoBackendTaskManager["runTask"]>(async (options) => {
      options.onTextProgress?.("# 阶段结果");
      options.onTextProgress?.("# 阶段结果\n\n补充细节");
      options.onSpokenResult("播报结果");
      return {
        taskId: options.taskId,
        source: "text-model",
        rawText: "最终摘要",
        detailText: "# 完整分析\n\n**最终结论**",
        spokenBriefing: "播报结果"
      };
    });
    const persistTextToolRecord = vi.fn();
    const { controller, fakePort } = setupContextTest({
      providerType: "gemini-live",
      getVideoContext: () => initialContext,
      videoBackendTaskManager: { runTask, cancelTask: vi.fn(() => true), cancelAllTasks: vi.fn() },
      persistTextToolRecord
    });
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    const delegation = { delegationId: "gemini-call", objective: "跨片段梳理论点", context: ["私密上下文"] };
    fakePort.simulateMessage({ type: "delegation_created", delegation });
    fakePort.simulateMessage({ type: "delegation_created", delegation });

    await vi.waitFor(() => expect(controller.getTextToolRecords()[0]?.status).toBe("completed"));
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(controller.getTextToolRecords()).toHaveLength(1);
    const completedRecord = controller.getTextToolRecords()[0];
    expect(completedRecord).toMatchObject({
      callId: "gemini-call",
      source: "gemini",
      status: "completed",
      objective: "跨片段梳理论点",
      summary: "最终摘要",
      markdown: "# 完整分析\n\n**最终结论**"
    });
    if (completedRecord.status !== "completed") throw new Error("expected completed record");
    expect(completedRecord.durationMs).toEqual(expect.any(Number));
    expect(JSON.stringify(controller.getTextToolRecords())).not.toContain("私密上下文");
    expect(persistTextToolRecord).toHaveBeenCalledTimes(1);
    expect(persistTextToolRecord).toHaveBeenCalledWith(expect.objectContaining({
      callId: "gemini-call",
      status: "completed",
      video: {
        bvid: initialContext.bvid,
        cid: initialContext.cid,
        pageIndex: 1,
        title: initialContext.title,
        url: initialContext.url
      }
    }));
    expect(JSON.stringify(persistTextToolRecord.mock.calls)).not.toContain("私密上下文");
    await controller.stop();
  });

  it("MOSS 全片总结失败可沿原 callId 重试，重复调用和迟到错误不改终态", async () => {
    let attempt = 0;
    const executeTool = vi.fn(async (): Promise<LiveToolResult> => {
      attempt += 1;
      if (attempt === 1) return { ok: false, error: "文本模型限流" };
      return {
        ok: true,
        video: {
          bvid: initialContext.bvid,
          cid: initialContext.cid,
          pageIndex: initialContext.pageIndex
        },
        coverage: "complete",
        summary: "全片摘要",
        chapters: [{ from: 0, to: 10, time: "0:00", title: "开场", summary: "介绍背景" }]
      };
    });
    const persistTextToolRecord = vi.fn();
    const { controller, fakePort } = setupContextTest({
      executeTool,
      getVideoContext: () => initialContext,
      persistTextToolRecord
    });
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    const call: MossLiveToolCall = { callId: "moss-summary", name: "summarize_video", arguments: {} };
    fakePort.simulateMessage({ type: "tool_call", call });
    fakePort.simulateMessage({ type: "tool_call", call });

    await vi.waitFor(() => expect(controller.getTextToolRecords()[0]?.status).toBe("failed"));
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(controller.getTextToolRecords()[0]).toMatchObject({ source: "moss", error: "文本模型限流" });

    expect(controller.retryTextToolRecord("moss-summary")).toBe(true);
    await vi.waitFor(() => expect(controller.getTextToolRecords()[0]?.status).toBe("completed"));
    expect(executeTool).toHaveBeenCalledTimes(2);
    expect(controller.getTextToolRecords()).toHaveLength(1);
    expect(controller.getTextToolRecords()[0]).toMatchObject({
      callId: "moss-summary",
      source: "moss",
      status: "completed",
      objective: "生成当前视频全片总结",
      summary: "全片摘要"
    });
    expect(controller.getTextToolRecords()[0].markdown).toContain("### [0:00] 开场");
    expect(controller.getTextToolRecords()[0].markdown).not.toContain("## 关键原话");
    expect(controller.getTextToolRecords()[0].markdown).not.toContain("关键原话");

    fakePort.simulateMessage({ type: "tool_call", call });
    fakePort.simulateMessage({ type: "tool_error", callId: "moss-summary", error: "迟到超时" });
    expect(executeTool).toHaveBeenCalledTimes(2);
    const finalRecord = controller.getTextToolRecords()[0];
    expect(finalRecord.status).toBe("completed");
    expect("error" in finalRecord).toBe(false);
    expect(persistTextToolRecord).toHaveBeenCalledTimes(2);
    expect(persistTextToolRecord.mock.calls.map(([record]) => record.status)).toEqual(["failed", "completed"]);
    expect(persistTextToolRecord.mock.calls.map(([record]) => record.callId)).toEqual(["moss-summary", "moss-summary"]);
    expect(persistTextToolRecord.mock.calls.every(([record]) => record.video?.bvid === initialContext.bvid)).toBe(true);
    await controller.stop();
  });

  it("重连使在途记录失败，重试后旧尝试的流与结果不能覆盖新记录", async () => {
    const optionsByAttempt: Parameters<LiveVideoBackendTaskManager["runTask"]>[0][] = [];
    const finishes: Array<() => void> = [];
    const runTask = vi.fn<LiveVideoBackendTaskManager["runTask"]>((options) => {
      optionsByAttempt.push(options);
      const attempt = optionsByAttempt.length;
      return new Promise((resolve) => {
        finishes.push(() => resolve({
          taskId: options.taskId,
          source: "text-model",
          rawText: attempt === 1 ? "旧结果" : "新结果",
          detailText: attempt === 1 ? "旧全文" : "新全文",
          spokenBriefing: "播报"
        }));
      });
    });
    const { controller, fakePort } = setupContextTest({
      providerType: "gemini-live",
      videoBackendTaskManager: { runTask, cancelTask: vi.fn(() => true), cancelAllTasks: vi.fn() }
    });
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    fakePort.simulateMessage({
      type: "delegation_created",
      delegation: { delegationId: "retry-call", objective: "分析细节", context: [] }
    });
    await vi.waitFor(() => expect(optionsByAttempt).toHaveLength(1));

    fakePort.simulateMessage({ type: "reconnecting", attempt: 1, maxAttempts: 3 });
    expect(controller.getTextToolRecords()[0]).toMatchObject({ status: "failed", error: expect.stringContaining("连接中断") });
    fakePort.simulateMessage({ type: "connected" });
    expect(controller.retryTextToolRecord("retry-call")).toBe(true);
    await vi.waitFor(() => expect(optionsByAttempt).toHaveLength(2));

    optionsByAttempt[0].onTextProgress?.("旧流片段");
    finishes[0]();
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.getTextToolRecords()[0]).toMatchObject({ status: "running", summary: "" });

    optionsByAttempt[1].onTextProgress?.("新流片段");
    finishes[1]();
    await vi.waitFor(() => expect(controller.getTextToolRecords()[0]?.status).toBe("completed"));
    expect(controller.getTextToolRecords()).toHaveLength(1);
    expect(controller.getTextToolRecords()[0]).toMatchObject({ summary: "新结果", markdown: "新全文" });
    await controller.stop();
  });

  it("停止伴看时，在途调用先以失败终态留档再清理面板记录", async () => {
    const persistTextToolRecord = vi.fn();
    const runTask = vi.fn<LiveVideoBackendTaskManager["runTask"]>(() => new Promise(() => {}));
    const { controller, fakePort } = setupContextTest({
      getVideoContext: () => initialContext,
      videoBackendTaskManager: { runTask, cancelTask: vi.fn(() => true), cancelAllTasks: vi.fn() },
      persistTextToolRecord
    });
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    fakePort.simulateMessage({
      type: "delegation_created",
      delegation: { delegationId: "cancelled-call", objective: "分析细节", context: [] }
    });
    await vi.waitFor(() => expect(runTask).toHaveBeenCalledTimes(1));

    await controller.stop();

    expect(controller.getTextToolRecords()).toEqual([]);
    expect(persistTextToolRecord).toHaveBeenCalledTimes(1);
    expect(persistTextToolRecord).toHaveBeenCalledWith(expect.objectContaining({
      callId: "cancelled-call",
      status: "failed",
      error: "本次分析已取消。",
      video: expect.objectContaining({ bvid: initialContext.bvid, cid: initialContext.cid })
    }));
  });

  it("彻底断连失败时，将运行中的后台工具记录标记为已中断而非可原地重试", async () => {
    const runTask = vi.fn<LiveVideoBackendTaskManager["runTask"]>(() => new Promise(() => {}));
    const { controller, fakePort } = setupContextTest({
      videoBackendTaskManager: { runTask, cancelTask: vi.fn(() => true), cancelAllTasks: vi.fn() }
    });
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    fakePort.simulateMessage({
      type: "delegation_created",
      delegation: { delegationId: "disconnected-call", objective: "分析细节", context: [] }
    });
    await vi.waitFor(() => expect(runTask).toHaveBeenCalledTimes(1));

    fakePort.simulateMessage({ type: "closed", code: 1006 });

    expect(controller.getState()).toBe("failure");
    expect(controller.getLastError()).toBe("伴看连接已断开（关闭码: 1006）。");
    expect(controller.getLastFailureKind()).toBe("network");
    expect(controller.getTextToolRecords()[0]).toMatchObject({
      callId: "disconnected-call",
      status: "failed",
      error: "伴看连接已断开，本次分析已中断。"
    });
    await controller.stop();
  });

});

describe("LiveChatController 音色选择", () => {
  function setupVoiceController(initialVoiceId: string) {
    let liveProviders: Array<Record<string, unknown>> = [
      {
        id: "live_moss",
        presetId: "moss-live",
        name: "MOSS Live",
        type: "moss-live",
        baseUrl: "https://api.moss.cn",
        model: "moss-live-1.0",
        enabled: true,
        hasSavedKey: true,
        ...(initialVoiceId ? { voiceId: initialVoiceId } : {})
      }
    ];
    const fakePort = new FakePort();
    const showNotice = vi.fn();
    const sendRuntimeMessage = vi.fn(async (msg: RuntimeMessageInput) => {
      if (msg.type === "live-providers-list") {
        return { ok: true, providers: liveProviders };
      }
      if (msg.type === "get-settings") {
        return { ok: true, settings: { activeLiveProviderId: "live_moss" } };
      }
      if (msg.type === "live-providers-save") {
        liveProviders = Array.isArray(msg.providers) ? (msg.providers as Array<Record<string, unknown>>) : [];
        return { ok: true, providers: liveProviders };
      }
      if (msg.type === "live-session-prepare") {
        return { ok: true, provider: { baseUrl: "https://api.moss.cn", model: "moss-live-1.0" } };
      }
      return { ok: true };
    });
    const controller = createLiveChatController({
      showNotice,
      connectPort: () => fakePort,
      requestOrigins: async () => ({ ok: true }),
      sendRuntimeMessage: makeRuntimeSender(sendRuntimeMessage),
      startAudioCapture: async (options) => new FakeAudioCapture(options)
    });
    return {
      controller,
      fakePort,
      showNotice,
      sendRuntimeMessage,
      getProviders: () => liveProviders,
      setProviders: (next: Array<Record<string, unknown>>) => {
        liveProviders = next;
      }
    };
  }

  it("把 provider 的音色带进会话启动消息", async () => {
    const { controller, fakePort } = setupVoiceController("voice-1");
    await controller.refreshTarget();
    await controller.start();

    expect(fakePort.postedMessages[0]).toMatchObject({
      action: "start",
      voiceId: "voice-1"
    });
  });

  it("通话中改音色直接向 offscreen 下发 change_voice（下一轮回答生效）", async () => {
    const { controller, fakePort, getProviders, setProviders } = setupVoiceController("voice-1");
    await controller.refreshTarget();
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });
    fakePort.postedMessages.length = 0;

    setProviders([{ ...getProviders()[0], voiceId: "voice-2" }]);
    await controller.refreshTarget();

    expect(fakePort.postedMessages).toEqual([{ action: "change_voice", voiceId: "voice-2" }]);
  });

  it("音色失效时回退默认音色、清掉选择并留下一次性设置提示", async () => {
    const { controller, fakePort, showNotice, sendRuntimeMessage, getProviders } =
      setupVoiceController("deleted-voice");
    await controller.refreshTarget();
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });

    fakePort.simulateMessage({ type: "voice_fallback", voiceId: "deleted-voice" });

    expect(showNotice).toHaveBeenCalledWith(LIVE_VOICE_FALLBACK_NOTICE_TEXT, 6000);
    await vi.waitFor(() => {
      expect(sendRuntimeMessage).toHaveBeenCalledWith({
        type: "live-voice-fallback",
        op: "record"
      });
    });
    await vi.waitFor(() => {
      expect((getProviders()[0] as { voiceId?: string })?.voiceId).toBeUndefined();
    });
  });

  it("忽略畸形后端端口事件（null/缺失嵌套字段），不中断已连接会话", async () => {
    const { controller, fakePort, showNotice } = setupVoiceController("voice-1");
    await controller.refreshTarget();
    await controller.start();
    fakePort.simulateMessage({ type: "connected" });

    fakePort.simulateMessage(null);
    fakePort.simulateMessage("bad");
    fakePort.simulateMessage({ type: "video_configured", video: null });
    fakePort.simulateMessage({ type: "tool_status", event: null });
    fakePort.simulateMessage({ type: "tool_call", call: null });

    expect(controller.getState()).toBe("connected");
    expect(showNotice).not.toHaveBeenCalled();
  });
});
