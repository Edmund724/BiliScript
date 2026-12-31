// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { createCaptionView } from "../../apps/extension/src/live/live-caption-view.js";
import {
  downloadCaptionModel,
  startLiveCaptionSession
} from "../../apps/extension/src/live/live-caption-session.js";
import { PCM_WORKLET_BATCH_BYTES } from "../../apps/extension/src/live/pcm-capture-core.js";
import { SENSEVOICE_SMALL_INT8_MODEL_ID } from "../../apps/extension/src/asr/offline-model-registry.js";

class FakePort {
  readonly name: string;
  readonly posted: unknown[] = [];
  readonly disconnect = vi.fn();
  private autoAck: boolean;
  private messageListeners = new Set<(message: unknown) => void>();
  private disconnectListeners = new Set<() => void>();

  constructor(name: string, options: { autoAck?: boolean } = {}) {
    this.name = name;
    this.autoAck = options.autoAck !== false;
  }

  get onMessage() {
    return {
      addListener: (listener: (message: unknown) => void) => {
        this.messageListeners.add(listener);
        if (this.autoAck) {
          queueMicrotask(() => {
            if (this.messageListeners.has(listener)) listener({ __offscreenAck: true });
          });
        }
      },
      removeListener: (listener: (message: unknown) => void) => {
        this.messageListeners.delete(listener);
      }
    };
  }

  get onDisconnect() {
    return {
      addListener: (listener: () => void) => {
        this.disconnectListeners.add(listener);
      },
      removeListener: (listener: () => void) => {
        this.disconnectListeners.delete(listener);
      }
    };
  }

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  emitMessage(message: unknown): void {
    for (const listener of [...this.messageListeners]) listener(message);
  }

  emitDisconnect(): void {
    for (const listener of [...this.disconnectListeners]) listener();
  }
}

beforeEach(() => {
  resetModuleState();
  document.body.innerHTML = "";
  document.head.innerHTML = "";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("直播字幕覆盖层", () => {
  it("按句 id 丢弃已定稿句的迟到修订，连续相同短句仍各自保留", () => {
    const view = createCaptionView(vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const words = () => view.stage.querySelector<HTMLElement>(".biliscript-live-caption-text")!.textContent;
    const line = () => view.stage.querySelector<HTMLElement>(".biliscript-live-caption-text")!;

    view.caption("你", false, "0");
    expect(words()).toBe("你");
    view.caption("你好", true, "0");
    expect(words()).toBe("你好");
    view.caption("你", false, "0");
    expect(words()).toBe("你好");
    view.caption("你好", true, "0");
    expect(words()).toBe("你好");

    view.caption("好的", true, "1");
    view.caption("好的", true, "2");
    expect(words()).toBe("好的\n好的");
    view.caption("好", false, "2");
    expect(words()).toBe("好的\n好的");
    view.caption("下一句", false, "3");
    expect(words()).toBe("好的\n下一句");
    view.caption("下一句完整", true, "3");
    expect(words()).toBe("好的\n下一句完整");
    expect(line().hidden).toBe(false);

    view.clear();
    expect(line().hidden).toBe(true);
    expect(words()).toBe("");
    view.dispose();
  });

  it("展示来源与状态，并按错误类型显示重试、切换平台、下载模型按钮", () => {
    const view = createCaptionView(vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const source = view.stage.querySelector<HTMLElement>(".biliscript-live-caption-source")!;
    const notice = view.stage.querySelector<HTMLElement>(".biliscript-live-caption-notice")!;
    const status = notice.querySelector<HTMLElement>('[role="status"]')!;
    const install = view.stage.querySelector<HTMLButtonElement>(".biliscript-live-caption-download")!;
    const retry = view.stage.querySelector<HTMLButtonElement>(".biliscript-live-caption-retry")!;
    const switchButton = view.stage.querySelector<HTMLButtonElement>(".biliscript-live-caption-switch")!;
    const dismiss = view.stage.querySelector<HTMLButtonElement>(".biliscript-live-caption-dismiss")!;

    view.show("正在连接 本地流式…", { source: "本地流式" });
    expect(source.hidden).toBe(false);
    expect(source.textContent).toBe("本地流式");
    expect(notice.hidden).toBe(false);
    expect(status.textContent).toBe("正在连接 本地流式…");
    expect(install.hidden).toBe(true);
    expect(retry.hidden).toBe(true);
    expect(switchButton.hidden).toBe(true);
    expect(dismiss.hidden).toBe(false);

    view.caption("你好", true, "0");
    expect(notice.hidden).toBe(true);
    expect(source.hidden).toBe(false);
    expect(source.textContent).toBe("本地流式");

    view.show("鉴权失败", { retryable: false, canSwitch: true, error: true });
    expect(notice.dataset.error).toBe("true");
    expect(retry.hidden).toBe(true);
    expect(switchButton.hidden).toBe(false);
    expect(install.hidden).toBe(true);
    expect(source.hidden).toBe(false);

    view.show("连接已断开", { retryable: true, canSwitch: false, error: true });
    expect(retry.hidden).toBe(false);
    expect(switchButton.hidden).toBe(true);

    view.show("本地实时字幕需要语音模型。", { missing: true });
    expect(install.hidden).toBe(false);
    expect(retry.hidden).toBe(true);
    expect(switchButton.hidden).toBe(true);
    expect(notice.dataset.error).toBe("false");

    view.show("", { source: "" });
    expect(source.hidden).toBe(true);
    view.dispose();
  });

  it("按 Escape 隐藏选项条后可通过方向键重新展开，历史回看在 panel 级按 Escape 收起", () => {
    const view = createCaptionView(vi.fn(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    document.body.append(view.controls, view.stage);
    const trigger = view.controls.querySelector<HTMLButtonElement>(".biliscript-live-caption-toggle")!;
    const sizeBtn = view.controls.querySelector<HTMLButtonElement>(".biliscript-live-caption-size")!;
    const panel = view.stage.querySelector<HTMLElement>(".biliscript-live-caption-overlay")!;
    const line = view.stage.querySelector<HTMLButtonElement>(".biliscript-live-caption-text")!;
    const history = view.stage.querySelector<HTMLElement>(".biliscript-live-caption-history")!;

    trigger.focus();
    sizeBtn.focus();
    expect(document.activeElement).toBe(sizeBtn);
    sizeBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(view.controls.hasAttribute("data-dismissed")).toBe(true);
    expect(document.activeElement).toBe(trigger);

    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(view.controls.hasAttribute("data-dismissed")).toBe(false);
    expect(document.activeElement).toBe(sizeBtn);

    view.caption("第一句", true, "1");
    line.click();
    expect(history.hidden).toBe(false);
    history.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(history.hidden).toBe(true);
    expect(document.activeElement).toBe(line);
    expect(panel.hidden).toBe(false);

    view.dispose();
  });
});

describe("内容脚本直播字幕会话", () => {
  it("解析 ready 来源、status 与带 id 的 caption，并透传失败的可重试/可切换标记", async () => {
    const ports: FakePort[] = [];
    const sendMessage = vi.fn((message: { type?: string }, callback?: (response: unknown) => void) => {
      if (message.type === "ensure-offscreen") {
        callback?.({ ok: true, ensured: true, granted: true });
        return;
      }
      callback?.({ ok: true });
    });
    const chromeStub = globalThis.chrome as unknown as {
      runtime: Record<string, unknown>;
    };
    const originalConnect = chromeStub.runtime.connect;
    const originalSendMessage = chromeStub.runtime.sendMessage;
    chromeStub.runtime.connect = vi.fn((info: { name: string }) => {
      const port = new FakePort(info.name);
      ports.push(port);
      return port;
    });
    chromeStub.runtime.sendMessage = sendMessage;

    const audioTrack = {
      readyState: "live",
      stop: vi.fn(),
      addEventListener: vi.fn()
    };
    const stream = {
      getAudioTracks: () => [audioTrack],
      getVideoTracks: () => [],
      getTracks: () => [audioTrack]
    };
    const video = Object.assign(document.createElement("video"), { captureStream: () => stream });

    const nodes: Array<{ port: { onmessage: ((event: { data: unknown }) => void) | null } }> = [];
    class FakeAudioContext {
      destination = {};
      audioWorklet = { addModule: vi.fn(async () => {}) };
      resume = vi.fn(async () => {});
      close = vi.fn(async () => {});
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn() }));
      createGain = vi.fn(() => ({ gain: { value: 0 }, connect: vi.fn() }));
    }
    class FakeAudioWorkletNode {
      port = { onmessage: null as ((event: { data: unknown }) => void) | null, postMessage: vi.fn(), close: vi.fn() };
      onprocessorerror: (() => void) | null = null;
      connect = vi.fn();
      constructor() {
        nodes.push(this);
      }
    }
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("AudioWorkletNode", FakeAudioWorkletNode);

    const ready: Array<{ kind: string; label: string; providerId?: string }> = [];
    const statuses: string[] = [];
    const captions: Array<{ text: string; final: boolean; id?: string }> = [];
    const errors: Array<{ message: string; options?: { retryable?: boolean; canSwitch?: boolean } }> = [];
    const abort = new AbortController();
    const task = startLiveCaptionSession(video, abort.signal, {
      onReady: (source) => ready.push(source),
      onStatus: (text) => statuses.push(text),
      onCaption: (text, final, id) => captions.push({ text, final, ...(id !== undefined ? { id } : {}) }),
      onMissing: () => {},
      onRevoked: () => {},
      onError: (message, options) => errors.push({ message, ...(options ? { options } : {}) })
    });

    await vi.waitFor(() => expect(ports).toHaveLength(1));
    expect(sendMessage).toHaveBeenCalledWith(
      { type: "ensure-offscreen", origin: "https://live.bilibili.com/*" },
      expect.any(Function)
    );
    const port = ports[0]!;
    expect(port.name).toBe("biliscript-live-caption");
    port.emitMessage({
      kind: "ready",
      source: { kind: "streaming", label: "本地流式", providerId: "p1" }
    });
    await vi.waitFor(() => expect(ready).toEqual([{ kind: "streaming", label: "本地流式", providerId: "p1" }]));

    const workletPort = nodes[0]!.port;
    workletPort.onmessage?.({
      data: { type: "pcm", pcmBuffer: new ArrayBuffer(3 * PCM_WORKLET_BATCH_BYTES) }
    });
    await vi.waitFor(() =>
      expect(port.posted.some((message) => (message as { kind?: string }).kind === "audio")).toBe(true)
    );

    port.emitMessage({ kind: "status", text: "连接已断开，正在重连（1/2）…" });
    port.emitMessage({ kind: "caption", text: "你好", final: true, id: "0" });
    port.emitMessage({ kind: "caption", text: "再见", final: false });
    expect(statuses).toEqual(["连接已断开，正在重连（1/2）…"]);
    expect(captions).toEqual([
      { text: "你好", final: true, id: "0" },
      { text: "再见", final: false }
    ]);

    port.emitMessage({ kind: "failed", message: "鉴权失败", retryable: false, canSwitch: true });
    await vi.waitFor(() => expect(errors).toHaveLength(1));
    expect(errors[0]).toEqual({
      message: "鉴权失败",
      options: { retryable: false, canSwitch: true }
    });
    await task;
    expect(port.disconnect).toHaveBeenCalled();

    chromeStub.runtime.connect = originalConnect;
    chromeStub.runtime.sendMessage = originalSendMessage;
  });

  it("下载字幕模型进度端口在活性确认前断连时重试一次，并消费进度状态", async () => {
    const ports: FakePort[] = [];
    const statuses: string[] = [];
    const sendMessage = vi.fn((message: { type?: string }, callback?: (response: unknown) => void) => {
      if (message.type === "request-provider-origins" || message.type === "offline-asr-model") {
        callback?.({ ok: true });
        return;
      }
      if (message.type === "ensure-offscreen") {
        callback?.({ ok: true, ensured: true });
        return;
      }
      callback?.({ ok: true });
    });
    const chromeStub = globalThis.chrome as unknown as { runtime: Record<string, unknown> };
    const originalConnect = chromeStub.runtime.connect;
    const originalSendMessage = chromeStub.runtime.sendMessage;
    chromeStub.runtime.connect = vi.fn((info: { name: string }) => {
      const port = new FakePort(info.name, { autoAck: ports.length > 0 });
      ports.push(port);
      return port;
    });
    chromeStub.runtime.sendMessage = sendMessage;
    try {
      const abort = new AbortController();
      const pending = downloadCaptionModel(abort.signal, (message) => statuses.push(message));
      await vi.waitFor(() => expect(ports).toHaveLength(1));
      ports[0]!.emitDisconnect();
      await vi.waitFor(() => expect(ports).toHaveLength(2));

      const baseStatus = {
        modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
        sourceId: "modelscope",
        installedBytes: 0,
        totalBytes: 100,
        currentFile: "",
        speedBytesPerSec: 0,
        activeBackend: null
      };
      ports[1]!.emitMessage({
        type: "status",
        status: { ...baseStatus, phase: "downloading", downloadedBytes: 50, progress: 0.5 }
      });
      ports[1]!.emitMessage({
        type: "status",
        status: { ...baseStatus, phase: "ready", downloadedBytes: 100, progress: 1 }
      });
      await pending;

      expect(statuses).toContain("下载模型 50%");
      expect(ports).toHaveLength(2);
      expect(ports[1]!.disconnect).toHaveBeenCalledTimes(1);
    } finally {
      chromeStub.runtime.connect = originalConnect;
      chromeStub.runtime.sendMessage = originalSendMessage;
    }
  });

  it("有状态直播字幕端口活性确认超时不重连，并上报可读错误", async () => {
    vi.useFakeTimers();
    const chromeStub = globalThis.chrome as unknown as { runtime: Record<string, unknown> };
    const originalConnect = chromeStub.runtime.connect;
    const originalSendMessage = chromeStub.runtime.sendMessage;
    try {
      const ports: FakePort[] = [];
      const sendMessage = vi.fn((message: { type?: string }, callback?: (response: unknown) => void) => {
        if (message.type === "ensure-offscreen") {
          callback?.({ ok: true, ensured: true, granted: true });
          return;
        }
        callback?.({ ok: true });
      });
      chromeStub.runtime.connect = vi.fn((info: { name: string }) => {
        const port = new FakePort(info.name, { autoAck: false });
        ports.push(port);
        return port;
      });
      chromeStub.runtime.sendMessage = sendMessage;
      class FakeAudioContext {
        destination = {};
        resume = vi.fn(async () => {});
        close = vi.fn(async () => {});
      }
      vi.stubGlobal("AudioContext", FakeAudioContext);
      const errors: string[] = [];
      const abort = new AbortController();
      const video = document.createElement("video");
      const task = startLiveCaptionSession(video, abort.signal, {
        onReady: () => {},
        onCaption: () => {},
        onMissing: () => {},
        onRevoked: () => {},
        onError: (message) => errors.push(message)
      });

      await vi.advanceTimersByTimeAsync(2000);
      await task;

      expect(ports).toHaveLength(1);
      expect(ports[0]!.disconnect).toHaveBeenCalledTimes(1);
      expect(errors).toEqual([
        expect.stringContaining("有状态端口不自动重连")
      ]);
      expect(errors[0]).toContain("活性确认超时");
    } finally {
      chromeStub.runtime.connect = originalConnect;
      chromeStub.runtime.sendMessage = originalSendMessage;
      vi.useRealTimers();
    }
  });
});
