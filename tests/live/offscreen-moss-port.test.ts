import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  attachMossLivePort,
  resetActiveLiveSessionForTests,
  type MossLiveClientFactory,
  type MossLiveClientInstance
} from "../../extension/live/offscreen-moss-port.js";
import { OffscreenMossLiveClient } from "../../extension/live/offscreen-moss-client.js";
import {
  MossBinaryTag,
  encodeBase64Bytes,
  type MossLiveClientAction,
  type MossLiveServerEvent
} from "../../extension/live/moss-live-protocol.js";

class FakePort implements chrome.runtime.Port {
  name = "moss-live";
  disconnected = false;
  messageListeners: ((msg: unknown) => void)[] = [];
  disconnectListeners: (() => void)[] = [];
  postedMessages: unknown[] = [];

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

  simulateMessage(msg: unknown) {
    for (const fn of this.messageListeners) {
      fn(msg);
    }
  }

  disconnect() {
    this.disconnected = true;
    for (const fn of this.disconnectListeners) {
      fn();
    }
  }
}

class FakeWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  url: string;
  readyState = 0;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  sentData: Array<string | Uint8Array | ArrayBufferLike> = [];

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string | Uint8Array | ArrayBufferLike) {
    this.sentData.push(data);
  }

  close(code = 1000, reason = "") {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  simulateOpen() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  simulateMessage(data: unknown) {
    this.onmessage?.({ data });
  }
}

class FakeMossSession implements MossLiveClientInstance {
  closed = false;
  actions: MossLiveClientAction[] = [];
  readonly onEvent: (event: MossLiveServerEvent) => void;

  constructor(options: { onEvent: (event: MossLiveServerEvent) => void }) {
    this.onEvent = options.onEvent;
  }

  handleAction(action: MossLiveClientAction): void {
    this.actions.push(action);
    if (action.action === "stop") {
      this.close();
      this.onEvent({ type: "closed" });
    }
  }

  close(): void {
    this.closed = true;
  }
}

beforeEach(() => {
  resetModuleState();
  resetActiveLiveSessionForTests();
  vi.unstubAllGlobals();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
});

describe("attachMossLivePort", () => {
  it("normal lifecycle: start loads client, forwards actions, and relays server events to port", async () => {
    const port = new FakePort();
    let createdClient: OffscreenMossLiveClient | null = null;

    attachMossLivePort(port, {
      loadClient: async () => (opts) => {
        createdClient = new OffscreenMossLiveClient(opts);
        return createdClient;
      }
    });

    port.simulateMessage({ action: "start", wsUrl: "wss://api.mosi.cn/v1/realtime" });

    await Promise.resolve();
    await Promise.resolve();

    expect(createdClient).not.toBeNull();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0];
    ws.simulateOpen();
    ws.simulateMessage(JSON.stringify({ action: "session_attached" }));
    ws.simulateMessage(JSON.stringify({ action: "session.updated", data: { error: "" } }));

    expect(port.postedMessages).toContainEqual({ type: "connecting" });
    expect(port.postedMessages).toContainEqual({ type: "connected" });

    ws.simulateMessage(
      JSON.stringify({ action: "input.transcript.updated", data: { text: "正在提问" } })
    );
    expect(port.postedMessages).toContainEqual({
      type: "transcript",
      event: { kind: "input.updated", text: "正在提问" }
    });

    ws.sentData.length = 0;
    const samplePcm = new Uint8Array([1, 2, 3, 4]);
    port.simulateMessage({
      action: "audio",
      pcmBase64: encodeBase64Bytes(samplePcm)
    });
    expect(ws.sentData).toHaveLength(1);
    expect(Array.from(ws.sentData[0] as Uint8Array)).toEqual([MossBinaryTag.AudioPcm, 1, 2, 3, 4]);

    const sampleJpeg = new Uint8Array([0xff, 0xd8, 5, 6, 0xff, 0xd9]);
    port.simulateMessage({
      action: "video",
      jpegBase64: encodeBase64Bytes(sampleJpeg)
    });
    expect(ws.sentData).toHaveLength(2);
    expect(Array.from(ws.sentData[1] as Uint8Array)).toEqual([
      MossBinaryTag.ScreenJpeg,
      0xff,
      0xd8,
      5,
      6,
      0xff,
      0xd9
    ]);

    port.simulateMessage({ action: "mic_state", enabled: false });
    expect(JSON.parse(String(ws.sentData[2]))).toEqual({ action: "mic_state", enabled: false });

    port.simulateMessage({ action: "stop" });
    expect(createdClient!.getState()).toBe("idle");
    expect(port.postedMessages).toContainEqual({ type: "closed" });
  });

  it("relays speaking_state transitions from client and releases once on stop", async () => {
    const port = new FakePort();
    attachMossLivePort(port, {
      loadClient: async () => (options) => new OffscreenMossLiveClient(options)
    });
    port.simulateMessage({ action: "start" });
    await Promise.resolve();
    await Promise.resolve();

    const ws = FakeWebSocket.instances[0];
    ws.simulateOpen();
    ws.simulateMessage(JSON.stringify({ action: "session_attached" }));

    ws.simulateMessage(JSON.stringify({
      action: "output.transcript.updated",
      data: { text: "你好", run_id: "r1", turn_id: "t1" }
    }));
    expect(port.postedMessages.filter((message) => (message as { type?: string }).type === "speaking_state")).toEqual([
      { type: "speaking_state", speaking: true }
    ]);

    port.simulateMessage({ action: "stop" });
    expect(port.postedMessages.filter((message) => (message as { type?: string }).type === "speaking_state")).toEqual([
      { type: "speaking_state", speaking: true },
      { type: "speaking_state", speaking: false }
    ]);
  });

  it("regression: when stop() occurs while loadClient() is pending, continuation creates no socket", async () => {
    const port = new FakePort();
    let resolveLoader!: (factory: MossLiveClientFactory) => void;
    const loadPromise = new Promise<MossLiveClientFactory>((resolve) => {
      resolveLoader = resolve;
    });

    let clientCreated = false;
    const clientFactory: MossLiveClientFactory = vi.fn((opts) => {
      clientCreated = true;
      return new FakeMossSession(opts);
    });

    attachMossLivePort(port, {
      loadClient: () => loadPromise
    });

    port.simulateMessage({ action: "start", wsUrl: "wss://api.mosi.cn/v1/realtime" });
    port.simulateMessage({ action: "stop" });
    expect(port.postedMessages).toContainEqual({ type: "closed" });

    resolveLoader(clientFactory);
    await Promise.resolve();
    await Promise.resolve();

    expect(clientFactory).not.toHaveBeenCalled();
    expect(clientCreated).toBe(false);
  });

  it("regression: when port disconnects while loadClient() is pending, continuation creates no socket", async () => {
    const port = new FakePort();
    let resolveLoader!: (factory: MossLiveClientFactory) => void;
    const loadPromise = new Promise<MossLiveClientFactory>((resolve) => {
      resolveLoader = resolve;
    });

    let clientCreated = false;
    const clientFactory: MossLiveClientFactory = vi.fn((opts) => {
      clientCreated = true;
      return new FakeMossSession(opts);
    });

    attachMossLivePort(port, {
      loadClient: () => loadPromise
    });

    port.simulateMessage({ action: "start", wsUrl: "wss://api.mosi.cn/v1/realtime" });
    port.disconnect();

    resolveLoader(clientFactory);
    await Promise.resolve();
    await Promise.resolve();

    expect(clientFactory).not.toHaveBeenCalled();
    expect(clientCreated).toBe(false);
  });

  it("dispatches by providerType ('gemini-live' vs 'moss-live') and forwards providerType and model on start", async () => {
    const port = new FakePort();
    let createdSession: FakeMossSession | null = null;
    const loadClient = vi.fn(async () => (opts: { onEvent: (ev: MossLiveServerEvent) => void }) => {
      createdSession = new FakeMossSession(opts);
      return createdSession;
    });

    attachMossLivePort(port, { loadClient });

    port.simulateMessage({
      action: "start",
      wsUrl: "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
      providerType: "gemini-live",
      model: "gemini-3.1-flash-live-preview",
      liveGeminiNativeSearch: true
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(loadClient).toHaveBeenCalledWith("gemini-live");
    expect(createdSession).not.toBeNull();
    expect(createdSession!.actions).toEqual([
      {
        action: "start",
        wsUrl:
          "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent",
        providerType: "gemini-live",
        model: "gemini-3.1-flash-live-preview",
        liveGeminiNativeSearch: true,
        videoContext: null
      }
    ]);
  });

  it("dispatches 'moss-live' by default when providerType is omitted", async () => {
    const port = new FakePort();
    let mossSession: FakeMossSession | null = null;
    const loadClient = vi.fn(async () => (opts: { onEvent: (ev: MossLiveServerEvent) => void }) => {
      mossSession = new FakeMossSession(opts);
      return mossSession;
    });

    attachMossLivePort(port, { loadClient });

    port.simulateMessage({
      action: "start",
      wsUrl: "wss://api.mosi.cn/v1/realtime",
      model: "moss-live-1.0"
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(loadClient).toHaveBeenCalledWith("moss-live");
    expect(mossSession).not.toBeNull();
  });

  it("regression: forwards initial speed and start options to client without dropping fields", async () => {
    const port = new FakePort();
    let createdSession: FakeMossSession | null = null;

    attachMossLivePort(port, {
      loadClient: async () => (opts) => {
        createdSession = new FakeMossSession(opts);
        return createdSession;
      }
    });

    port.simulateMessage({
      action: "start",
      wsUrl: "wss://api.mosi.cn/v1/realtime",
      providerType: "moss-live",
      model: "moss-live-1.0",
      voiceId: "voice-1",
      volume: 0.8,
      speed: 1.5,
      lowBandwidth: true,
      sessionId: "sess-1"
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(createdSession).not.toBeNull();
    expect(createdSession!.actions).toEqual([
      {
        action: "start",
        wsUrl: "wss://api.mosi.cn/v1/realtime",
        providerType: "moss-live",
        model: "moss-live-1.0",
        voiceId: "voice-1",
        volume: 0.8,
        speed: 1.5,
        lowBandwidth: true,
        sessionId: "sess-1",
        videoContext: null
      }
    ]);
  });

  it("ignores malformed or non-object port messages without loading client or throwing", async () => {
    const port = new FakePort();
    const loadClient = vi.fn(
      async () => (opts: { onEvent: (ev: MossLiveServerEvent) => void }) => new FakeMossSession(opts)
    );
    attachMossLivePort(port, { loadClient });

    port.simulateMessage(null);
    port.simulateMessage("bad");
    port.simulateMessage({ action: "unknown" });
    port.simulateMessage({ action: "start", providerType: "invalid-provider" });
    port.simulateMessage({ action: "audio" });
    await Promise.resolve();

    expect(loadClient).not.toHaveBeenCalled();
    expect(port.postedMessages).toEqual([]);
  });
});

describe("attachMossLivePort subtitle tool bridge", () => {
  async function setup() {
    const port = new FakePort();
    let client: OffscreenMossLiveClient | null = null;
    attachMossLivePort(port, {
      loadClient: async () => (options) => {
        client = new OffscreenMossLiveClient(options);
        return client;
      }
    });
    port.simulateMessage({
      action: "start",
      videoContext: {
        kind: "video",
        url: "https://www.bilibili.com/video/BV1/",
        bvid: "BV1",
        cid: "1",
        title: "测试视频",
        pageIndex: 1,
        pageCount: 1,
        pageTitle: "",
        chapters: []
      }
    });
    await Promise.resolve();
    await Promise.resolve();
    const ws = FakeWebSocket.instances[0];
    ws.simulateOpen();
    ws.simulateMessage(JSON.stringify({ action: "session_attached" }));
    return { port, client: client!, ws };
  }

  it("relays context updates and tool call/result in both directions while tracking speaking_state", async () => {
    const { port, client, ws } = await setup();

    const nextContext = {
      kind: "video",
      url: "https://www.bilibili.com/video/BV2/",
      bvid: "BV2",
      cid: "2",
      title: "第二集",
      pageIndex: 2,
      pageCount: 2,
      pageTitle: "P2",
      chapters: []
    };
    port.simulateMessage({ action: "context_update", videoContext: nextContext });

    ws.sentData.length = 0;
    ws.simulateMessage(
      JSON.stringify({
        action: "tool.call",
        data: { call_id: "call-1", name: "search_video_subtitles", arguments: { query: "字幕" } }
      })
    );

    expect(client.isSpeaking()).toBe(true);
    expect(port.postedMessages).toContainEqual({ type: "speaking_state", speaking: true });
    expect(port.postedMessages).toContainEqual({
      type: "tool_call",
      call: {
        callId: "call-1",
        name: "search_video_subtitles",
        arguments: { query: "字幕" },
        video: { bvid: "BV2", cid: "2", pageIndex: 2 }
      }
    });

    port.simulateMessage({ action: "tool_result", callId: "call-1", result: { ok: true, items: [] } });
    expect(client.isSpeaking()).toBe(false);
    expect(port.postedMessages).toContainEqual({ type: "speaking_state", speaking: false });
    expect(ws.sentData).toHaveLength(0);
  });

  it("relays summarize_video tool call and result between offscreen port and content", async () => {
    const { port, client, ws } = await setup();
    ws.sentData.length = 0;
    port.postedMessages.length = 0;

    ws.simulateMessage(
      JSON.stringify({
        action: "tool.call",
        data: { call_id: "sum-call-1", name: "summarize_video", arguments: {} }
      })
    );

    expect(client.isSpeaking()).toBe(true);
    expect(port.postedMessages).toContainEqual({
      type: "tool_call",
      call: {
        callId: "sum-call-1",
        name: "summarize_video",
        arguments: {},
        video: { bvid: "BV1", cid: "1", pageIndex: 1 }
      }
    });

    const overviewResponse = {
      ok: true,
      coverage: "complete",
      summary: "总结完成",
      chapters: [],
      quotes: []
    };
    port.simulateMessage({ action: "tool_result", callId: "sum-call-1", result: overviewResponse });

    expect(client.isSpeaking()).toBe(false);
    expect(ws.sentData).toHaveLength(0);
  });

  it("returns a timeout error without closing the session when content never answers", async () => {
    vi.useFakeTimers();
    try {
      const { port, client, ws } = await setup();
      ws.sentData.length = 0;
      ws.simulateMessage(
        JSON.stringify({
          action: "tool.call",
          data: { call_id: "call-timeout", name: "search_video_subtitles", arguments: {} }
        })
      );
      expect(client.isSpeaking()).toBe(true);
      vi.advanceTimersByTime(10000);
      expect(client.isSpeaking()).toBe(false);
      expect(ws.sentData).toHaveLength(0);
      expect(port.postedMessages).toContainEqual({
        type: "tool_error",
        error: "页面工具执行超时，请稍后重试",
        callId: "call-timeout"

      });
      expect(client.getState()).toBe("connected");
    } finally {
      vi.useRealTimers();
    }
  });

  it("terminates previous active live client across ports when a new port starts", async () => {
    const { port: port1, client: client1, ws: ws1 } = await setup();
    expect(client1.getState()).toBe("connected");

    const port2 = new FakePort();
    let client2: OffscreenMossLiveClient | null = null;
    attachMossLivePort(port2, {
      loadClient: async () => (options) => {
        client2 = new OffscreenMossLiveClient(options);
        return client2;
      }
    });

    port2.simulateMessage({
      action: "start",
      wsUrl: "wss://api.mosi.cn/v1/realtime",
      model: "moss-live-1.0"
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(port1.postedMessages).toContainEqual({ type: "closed", reason: "takeover" });
    expect(client1.disposed || client1.getState() === "closed" || ws1.readyState === FakeWebSocket.CLOSED).toBe(true);

    const ws2 = FakeWebSocket.instances[1];
    ws2.simulateOpen();
    ws2.simulateMessage(JSON.stringify({ action: "session_attached" }));
    expect(client2!.getState()).toBe("connected");
  });
});
