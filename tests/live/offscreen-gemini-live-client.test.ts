// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { resolveWebSearchRuntime } from "../../extension/search/search-runtime.js";
import {
  DEFAULT_GEMINI_LIVE_MODEL,
  GEMINI_LIVE_TURN_COVERAGE,
  OffscreenGeminiLiveClient,
  buildGeminiSetupTools,
  parseGeminiServerMessage,
  resolveGeminiToolResponseScheduling,
  supportsGeminiClientContentMidSession,
  supportsGeminiNonBlockingTools,
  type GeminiLiveClientOptions
} from "../../extension/live/offscreen-gemini-live-client.js";
import { createLiveToolsBridge } from "../../extension/live/live-tools-bridge.js";

vi.mock("../../extension/search/search-runtime.js", () => ({
  resolveWebSearchRuntime: vi.fn()
}));

const resolveRuntime = vi.mocked(resolveWebSearchRuntime);
import {
  encodeBase64Bytes,
  encodeFloat32ToPcmS16LE,
  type MossLiveServerEvent,
  type MossLiveTranscriptEvent,
  type MossLiveVideoContext
} from "../../extension/live/moss-live-protocol.js";
import type {
  AudioBufferLike,
  AudioBufferSourceNodeLike,
  AudioContextLike
} from "../../extension/live/moss-audio-player.js";

interface GeminiFunctionDeclarationFrame {
  name: string;
  behavior?: string;
  parameters?: {
    properties: Record<string, { enum?: string[]; type?: string }>;
  };
  [key: string]: unknown;
}

interface GeminiWireFrame {
  setup?: {
    model?: string;
    generationConfig?: Record<string, unknown>;
    realtimeInputConfig?: Record<string, unknown>;
    sessionResumption?: Record<string, unknown>;
    systemInstruction?: { parts: Array<{ text?: string }> };
    tools?: Array<{
      functionDeclarations?: GeminiFunctionDeclarationFrame[];
      googleSearch?: Record<string, unknown>;
    }>;
    [key: string]: unknown;
  };
  realtimeInput?: {
    audio?: { data: string; mimeType?: string };
    video?: { data: string; mimeType?: string };
    mediaChunks?: unknown;
    text?: string;
    audioStreamEnd?: boolean;
    [key: string]: unknown;
  };
  clientContent?: {
    turns: Array<{
      role?: string;
      parts: Array<{ text?: string; inlineData?: { mimeType?: string; data?: string }; [key: string]: unknown }>;
    }>;
    turnComplete?: boolean;
    [key: string]: unknown;
  };
  toolResponse?: {
    functionResponses: Array<{
      id?: string;
      name?: string;
      response?: Record<string, unknown>;
      scheduling?: string;
      [key: string]: unknown;
    }>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

class FakeWebSocket {
  static OPEN = 1;
  static CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = 0;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((error: unknown) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  sentData: unknown[] = [];

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: unknown): void {
    this.sentData.push(data);
  }

  close(code = 1000, reason = ""): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }

  simulateOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  simulateMessage(data: unknown): void {
    this.onmessage?.({ data });
  }

  simulateError(error: unknown = new Error("socket error")): void {
    this.onerror?.(error);
  }

  jsonFrames(): GeminiWireFrame[] {
    return this.sentData.map((data) => JSON.parse(String(data)) as GeminiWireFrame);
  }
}

class FakeAudioBuffer implements AudioBufferLike {
  readonly duration: number;
  readonly sampleRate: number;
  private readonly channel: Float32Array;

  constructor(readonly length: number, sampleRate: number) {
    this.sampleRate = sampleRate;
    this.duration = length / sampleRate;
    this.channel = new Float32Array(length);
  }

  getChannelData(_channel: number): Float32Array {
    return this.channel;
  }
}

class FakeAudioSource implements AudioBufferSourceNodeLike {
  buffer: AudioBufferLike | null = null;
  onended: (() => void) | null = null;
  startedAt: number | null = null;
  stopped = false;
  disconnected = false;

  connect(_destination: unknown): void {}
  disconnect(): void {
    this.disconnected = true;
  }
  start(when = 0): void {
    this.startedAt = when;
  }
  stop(): void {
    this.stopped = true;
  }
  finishPlayback(): void {
    this.onended?.();
  }
}

class FakeAudioContext implements AudioContextLike {
  currentTime = 1;
  state = "running";
  readonly destination = {};
  readonly outputGain = {
    gain: { value: 1 },
    connect: (_destination: unknown) => {},
    disconnect: () => {}
  };
  readonly sources: FakeAudioSource[] = [];
  closed = false;

  async resume(): Promise<void> {
    this.state = "running";
  }

  async close(): Promise<void> {
    this.closed = true;
  }

  createBuffer(_channels: number, length: number, sampleRate: number): AudioBufferLike {
    return new FakeAudioBuffer(length, sampleRate);
  }

  createBufferSource(): AudioBufferSourceNodeLike {
    const source = new FakeAudioSource();
    this.sources.push(source);
    return source;
  }

  createGain() {
    return this.outputGain;
  }
}

const videoContext: MossLiveVideoContext = {
  kind: "video",
  url: "https://www.bilibili.com/video/BV1gemini/",
  bvid: "BV1gemini",
  cid: "100",
  title: "实时语音原理",
  pageIndex: 1,
  pageCount: 2,
  pageTitle: "基础",
  chapters: [{ title: "握手", from: 0, to: 30 }]
};

function createClient(options: Partial<GeminiLiveClientOptions> = {}) {
  const { onEvent: userOnEvent, ...rest } = options;
  const transcripts: MossLiveTranscriptEvent[] = [];
  const events: MossLiveServerEvent[] = [];
  const audioContext = new FakeAudioContext();
  const client = new OffscreenGeminiLiveClient({
    model: "gemini-3.8-live",
    videoContext,
    createAudioContext: () => audioContext,
    ...rest,
    onEvent: (event) => {
      events.push(event);
      if (event.type === "transcript") transcripts.push(event.event);
      userOnEvent?.(event);
    }
  });
  return { client, transcripts, events, audioContext };
}

function connect(client: OffscreenGeminiLiveClient): FakeWebSocket {
  client.connect();
  const ws = FakeWebSocket.instances.at(-1)!;
  ws.simulateOpen();
  ws.simulateMessage(JSON.stringify({ setupComplete: {} }));
  return ws;
}

function serverContent(content: Record<string, unknown>): string {
  return JSON.stringify({ serverContent: content });
}

function audioPart(sampleCount: number, value = 0.2): string {
  return encodeBase64Bytes(encodeFloat32ToPcmS16LE(new Float32Array(sampleCount).fill(value)));
}

function encodeTextFrame(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

class TestTextDecoder {
  decode(data: ArrayBufferLike | ArrayBufferView): string {
    const bytes = ArrayBuffer.isView(data)
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data);
    return Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  }
}

class TestBlob {
  private readonly bytes: Uint8Array;

  constructor(parts: unknown[]) {
    this.bytes = encodeTextFrame(parts.join(""));
  }

  async arrayBuffer(): Promise<ArrayBuffer> {
    const buffer = new ArrayBuffer(this.bytes.byteLength);
    new Uint8Array(buffer).set(this.bytes);
    return buffer;
  }
}

beforeEach(() => {
  resetModuleState();
  vi.unstubAllGlobals();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubGlobal("TextDecoder", TestTextDecoder);
  vi.stubGlobal("Blob", TestBlob);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("OffscreenGeminiLiveClient handshake and media", () => {
  it("sends setup on open and waits for setupComplete before connected or media upload", () => {
    const { client, events } = createClient();

    client.handleAction({ action: "start", model: "models/gemini-3.8-live", videoContext });
    const ws = FakeWebSocket.instances[0];
    expect(client.getState()).toBe("connecting");
    expect(ws.binaryType).toBe("arraybuffer");

    client.handleAction({ action: "audio", pcmBase64: "AQID" });
    expect(ws.sentData).toHaveLength(0);
    ws.simulateOpen();

    expect(ws.sentData).toHaveLength(1);
    const setup = ws.jsonFrames()[0].setup;
    expect(setup).toMatchObject({
      model: "models/gemini-3.8-live",
      generationConfig: { responseModalities: ["AUDIO"] },
      realtimeInputConfig: { turnCoverage: GEMINI_LIVE_TURN_COVERAGE },
      inputAudioTranscription: {},
      outputAudioTranscription: {}
    });
    expect(setup?.systemInstruction?.parts[0].text).toContain("实时语音原理");
    expect(setup?.systemInstruction?.parts[0].text).toContain("P1 基础");
    expect(client.getState()).toBe("connecting");
    expect(events.filter((ev) => ev.type === "connected")).toHaveLength(0);

    ws.simulateMessage(JSON.stringify({ setupComplete: {} }));
    expect(client.getState()).toBe("connected");
    expect(events.filter((ev) => ev.type === "connected")).toHaveLength(1);
  });

  it.each([
    ["ArrayBuffer", () => {
      const bytes = encodeTextFrame(JSON.stringify({ setupComplete: {} }));
      const buffer = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(buffer).set(bytes);
      return buffer;
    }],
    ["Blob", () => new Blob([JSON.stringify({ setupComplete: {} })])]
  ])("decodes a binary JSON setupComplete frame from %s", async (_name, frame) => {
    const { client } = createClient();
    client.connect();
    const ws = FakeWebSocket.instances[0];
    ws.simulateOpen();
    ws.simulateMessage(frame());
    await Promise.resolve();
    await Promise.resolve();
    expect(client.getState()).toBe("connected");
  });

  it("fails and cleans up on an error frame", () => {
    const { client, events } = createClient();
    client.connect();
    const ws = FakeWebSocket.instances[0];
    ws.simulateOpen();
    ws.simulateMessage(JSON.stringify({ error: { code: 401, message: "API key invalid" } }));

    expect(client.getState()).toBe("failed");
    expect(events).toContainEqual(expect.objectContaining({ type: "error", error: "API key invalid" }));
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("times out a stalled setup handshake", () => {
    vi.useFakeTimers();
    const { client, events } = createClient({ handshakeTimeoutMs: 1000 });
    client.connect();
    FakeWebSocket.instances[0].simulateOpen();
    vi.advanceTimersByTime(1001);

    expect(client.getState()).toBe("failed");
    expect(events).toContainEqual(
      expect.objectContaining({ type: "error", error: expect.stringContaining("握手超时") })
    );
  });

  it.each([
    "gemini-2.5-flash-native-audio-preview-12-2025",
    "gemini-3.1-flash-live-preview",
    "gemini-3.8-live"
  ])("explicitly sets TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO in setup for %s", (model) => {
    const { client } = createClient({ model });
    client.connect();
    const ws = FakeWebSocket.instances.at(-1)!;
    ws.simulateOpen();

    expect(ws.jsonFrames()[0].setup?.realtimeInputConfig).toEqual({
      turnCoverage: "TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO"
    });
  });

  it("sends base64 PCM, JPEG Blob, and plain text string as realtimeInput without deprecated mediaChunks", () => {
    const { client } = createClient();
    const ws = connect(client);
    ws.sentData.length = 0;

    client.handleAction({ action: "audio", pcmBase64: "AQIDBA==" });
    client.handleAction({ action: "video", jpegBase64: "/9j/2Q==" });
    client.handleAction({ action: "realtime_text", text: "实时文本提示" });
    expect(ws.jsonFrames()).toEqual([
      {
        realtimeInput: {
          audio: { mimeType: "audio/pcm;rate=16000", data: "AQIDBA==" }
        }
      },
      {
        realtimeInput: {
          video: { mimeType: "image/jpeg", data: "/9j/2Q==" }
        }
      },
      {
        realtimeInput: {
          text: "实时文本提示"
        }
      }
    ]);
    expect(ws.jsonFrames()[0].realtimeInput).not.toHaveProperty("mediaChunks");
    expect(ws.jsonFrames()[1].realtimeInput).not.toHaveProperty("mediaChunks");
    expect(typeof ws.jsonFrames()[2].realtimeInput?.text).toBe("string");

    client.handleAction({ action: "mic_state", enabled: false });
    client.handleAction({ action: "mic_state", enabled: false });
    client.handleAction({ action: "audio", pcmBase64: "BQYG" });
    expect(ws.jsonFrames()).toHaveLength(4);
    expect(ws.jsonFrames().at(-1)).toEqual({ realtimeInput: { audioStreamEnd: true } });
    expect(ws.jsonFrames().filter((frame) => frame.realtimeInput?.audioStreamEnd)).toHaveLength(1);

    client.handleAction({ action: "mic_state", enabled: true });
    client.handleAction({ action: "audio", pcmBase64: "BQYG" });
    expect(ws.jsonFrames().at(-1)).toEqual({
      realtimeInput: {
        audio: { mimeType: "audio/pcm;rate=16000", data: "BQYG" }
      }
    });
  });
});

describe("OffscreenGeminiLiveClient playback and transcripts", () => {
  it("queues 24kHz PCM gaplessly without playback receipts and synchronizes speaking state", () => {
    const { client, transcripts, events, audioContext } = createClient();
    const speakingStates = () =>
      events
        .filter((ev): ev is Extract<MossLiveServerEvent, { type: "speaking_state" }> => ev.type === "speaking_state")
        .map((ev) => ev.speaking);
    const ws = connect(client);
    ws.sentData.length = 0;

    ws.simulateMessage(serverContent({ outputTranscription: { text: "我在" } }));
    const output = transcripts.at(-1)! as Extract<MossLiveTranscriptEvent, { kind: "output.updated" }>;
    ws.simulateMessage(serverContent({
      modelTurn: {
        parts: [
          { inlineData: { mimeType: "audio/pcm;rate=24000", data: audioPart(2400) } },
          { inlineData: { mimeType: "audio/pcm;rate=24000", data: audioPart(4800, -0.2) } }
        ]
      }
    }));

    expect(audioContext.sources).toHaveLength(2);
    expect(audioContext.sources[0].buffer?.sampleRate).toBe(24000);
    expect(audioContext.sources[0].startedAt).toBeCloseTo(1.03, 5);
    expect(audioContext.sources[1].startedAt).toBeCloseTo(1.13, 5);
    expect(speakingStates()).toEqual([true]);

    ws.simulateMessage(serverContent({ turnComplete: true }));
    expect(transcripts.slice(-2)).toEqual([
      { kind: "output.done", text: "我在", runId: output.runId, turnId: output.turnId },
      { kind: "response.ended", status: "completed", runId: output.runId, turnId: output.turnId }
    ]);
    expect(client.isSpeaking()).toBe(true);

    audioContext.sources.forEach((source) => source.finishPlayback());
    expect(client.isSpeaking()).toBe(false);
    expect(speakingStates()).toEqual([true, false]);
    expect(ws.sentData).toHaveLength(0);
  });

  it("accumulates input and output deltas into full-text standard transcript events", () => {
    const { client, transcripts } = createClient();
    const ws = connect(client);

    ws.simulateMessage(serverContent({ inputTranscription: { text: "这个" } }));
    ws.simulateMessage(serverContent({ inputTranscription: { text: "视频" } }));
    ws.simulateMessage(serverContent({ outputTranscription: { text: "核心" } }));
    ws.simulateMessage(serverContent({ outputTranscription: { text: "观点" } }));
    ws.simulateMessage(serverContent({ turnComplete: true }));

    const output = transcripts.find((event) => event.kind === "output.updated")!;
    if (output.kind !== "output.updated") throw new Error("missing output");
    expect(transcripts).toEqual([
      { kind: "input.updated", text: "这个" },
      { kind: "input.updated", text: "这个视频" },
      { kind: "output.updated", text: "核心", runId: output.runId, turnId: output.turnId },
      { kind: "output.updated", text: "核心观点", runId: output.runId, turnId: output.turnId },
      { kind: "input.done", text: "这个视频" },
      { kind: "output.done", text: "核心观点", runId: output.runId, turnId: output.turnId },
      { kind: "response.ended", status: "completed", runId: output.runId, turnId: output.turnId }
    ]);
    expect(output.runId).toBeTruthy();
    expect(output.turnId).toBeTruthy();
  });

  it("handles interimInputTranscription as low latency interim stream and finalizes on inputTranscription", () => {
    const { client, transcripts } = createClient();
    const ws = connect(client);

    ws.simulateMessage(serverContent({ interimInputTranscription: { text: "我想" } }));
    ws.simulateMessage(serverContent({ interimInputTranscription: { text: "我想问一下" } }));
    ws.simulateMessage(serverContent({ inputTranscription: { text: "我想问一下" } }));
    ws.simulateMessage(serverContent({ interimInputTranscription: { text: "这期" } }));
    ws.simulateMessage(serverContent({ inputTranscription: { text: "这期视频" } }));

    expect(transcripts).toEqual([
      { kind: "input.updated", text: "我想" },
      { kind: "input.updated", text: "我想问一下" },
      { kind: "input.updated", text: "我想问一下" },
      { kind: "input.updated", text: "我想问一下这期" },
      { kind: "input.updated", text: "我想问一下这期视频" }
    ]);
  });

  it("keeps turn alive when turnComplete has interactionStatus IN_PROGRESS", () => {
    const { client, transcripts } = createClient();
    const ws = connect(client);

    ws.simulateMessage(serverContent({ outputTranscription: { text: "思考中..." } }));
    ws.simulateMessage(serverContent({ turnComplete: true, interactionStatus: "IN_PROGRESS" }));

    expect(transcripts.some((event) => event.kind === "response.ended")).toBe(false);

    ws.simulateMessage(serverContent({ outputTranscription: { text: "结论是好" } }));
    ws.simulateMessage(serverContent({ turnComplete: true, interactionStatus: "IDLE" }));

    expect(transcripts.some((event) => event.kind === "response.ended")).toBe(true);
  });

  it("closes the previous round before switching to a new input round", () => {
    const { client, transcripts } = createClient();
    const ws = connect(client);

    ws.simulateMessage(serverContent({ inputTranscription: { text: "第一问" } }));
    ws.simulateMessage(serverContent({ outputTranscription: { text: "第一答" } }));
    ws.simulateMessage(serverContent({ inputTranscription: { text: "第二问" } }));

    const outputs = transcripts.filter((event) => event.kind === "output.updated");
    const ended = transcripts.find((event) => event.kind === "response.ended")!;
    expect(ended).toMatchObject({ status: "completed" });
    if (outputs[0]?.kind === "output.updated" && ended.kind === "response.ended") {
      expect(ended).toMatchObject({ runId: outputs[0].runId, turnId: outputs[0].turnId });
    }
    expect(transcripts.at(-1)).toEqual({ kind: "input.updated", text: "第二问" });
  });

  it("stops playback immediately on server interruption and drops late output until new input", () => {
    const { client, transcripts, events, audioContext } = createClient();
    const ws = connect(client);

    ws.simulateMessage(serverContent({ outputTranscription: { text: "说到一半" } }));
    ws.simulateMessage(serverContent({
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: audioPart(2400) } }] }
    }));
    ws.simulateMessage(serverContent({ interrupted: true }));

    expect(audioContext.sources[0].stopped).toBe(true);
    expect(
      events
        .filter((ev): ev is Extract<MossLiveServerEvent, { type: "speaking_state" }> => ev.type === "speaking_state")
        .map((ev) => ev.speaking)
    ).toEqual([true, false]);
    expect(transcripts.map((event) => event.kind)).toEqual([
      "output.updated",
      "output.done",
      "response.interrupted"
    ]);

    ws.simulateMessage(serverContent({ outputTranscription: { text: "迟到回答" } }));
    ws.simulateMessage(serverContent({
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: audioPart(2400) } }] }
    }));
    expect(audioContext.sources).toHaveLength(1);
    expect(transcripts.some((event) => event.kind === "output.updated" && event.text === "迟到回答")).toBe(false);

    ws.simulateMessage(serverContent({ inputTranscription: { text: "新问题是", finished: true } }));
    ws.simulateMessage(serverContent({ outputTranscription: { text: "新回答" } }));
    expect(transcripts.at(-1)).toMatchObject({ kind: "output.updated", text: "新回答" });
    const ids = transcripts.filter((event) => event.kind === "output.updated");
    if (ids[0]?.kind === "output.updated" && ids.at(-1)?.kind === "output.updated") {
      expect(ids.at(-1)!.turnId).not.toBe(ids[0].turnId);
      expect(ids.at(-1)!.runId).toBe(ids[0].runId);
    }
  });

  it("stops still-playing audio when interruption arrives after turnComplete", () => {
    const { client, events, audioContext } = createClient();
    const ws = connect(client);
    ws.simulateMessage(serverContent({
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: audioPart(4800) } }] }
    }));
    ws.simulateMessage(serverContent({ turnComplete: true }));
    expect(client.isSpeaking()).toBe(true);

    ws.simulateMessage(serverContent({ interrupted: true }));

    expect(audioContext.sources[0].stopped).toBe(true);
    expect(client.isSpeaking()).toBe(false);
    expect(
      events
        .filter((ev): ev is Extract<MossLiveServerEvent, { type: "speaking_state" }> => ev.type === "speaking_state")
        .map((ev) => ev.speaking)
    ).toEqual([true, false]);
  });

  it("manually interrupts without a MOSS response.cancel frame and resets local state", () => {
    const { client, transcripts, audioContext, events } = createClient();
    const ws = connect(client);
    ws.simulateMessage(serverContent({ outputTranscription: { text: "正在回答" } }));
    ws.simulateMessage(serverContent({
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: audioPart(2400) } }] }
    }));
    ws.sentData.length = 0;

    client.handleAction({ action: "interrupt" });

    expect(ws.sentData).toHaveLength(0);
    expect(audioContext.sources[0].stopped).toBe(true);
    expect(client.isSpeaking()).toBe(false);
    expect(transcripts.map((event) => event.kind)).toEqual([
      "output.updated",
      "output.done",
      "response.interrupted"
    ]);
    expect(events).toContainEqual({ type: "speaking_state", speaking: false });
  });
});

describe("OffscreenGeminiLiveClient context update and discrete user prompts", () => {
  it("stores same-video silent context updates in memory without emitting clientContent and includes them on reconnect", () => {
    const { client } = createClient({ reconnectDelayMs: 0 });
    const ws1 = connect(client);
    ws1.simulateMessage(
      JSON.stringify({
        sessionResumptionUpdate: { resumable: true, newHandle: "resume-handle-same-video" }
      })
    );
    ws1.sentData.length = 0;

    const withOverview = {
      ...videoContext,
      overview: {
        phase: "ready" as const,
        coverage: "complete" as const,
        summary: "全片介绍实时语音链路。",
        chapters: [{ from: 0, to: 120, time: "0:00", title: "开场", summary: "为什么需要实时" }],
        quotes: [],
        statusText: ""
      }
    };
    client.handleAction({ action: "context_update", videoContext: withOverview });
    client.handleAction({ action: "context_update", videoContext: withOverview });

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(client.getState()).toBe("connected");
    expect(ws1.sentData).toHaveLength(0);

    ws1.close(1006, "network lost");
    const ws2 = FakeWebSocket.instances[1];
    ws2.simulateOpen();
    const setup2 = ws2.jsonFrames()[0].setup;
    expect(setup2?.sessionResumption).toEqual({ handle: "resume-handle-same-video" });
    expect(setup2?.systemInstruction?.parts[0].text).toContain("全片概览状态：ready（覆盖：complete）");
    expect(setup2?.systemInstruction?.parts[0].text).toContain("全片简介：全片介绍实时语音链路。");
    expect(setup2?.systemInstruction?.parts[0].text).toContain("0:00 开场：为什么需要实时");
  });

  it("uses the latest pre-handshake context in setup and stop closes the session cleanly", () => {
    const { client } = createClient();
    client.connect();
    const ws = FakeWebSocket.instances[0];
    client.handleAction({
      action: "context_update",
      videoContext: { ...videoContext, cid: "300", pageIndex: 2, pageTitle: "新版" }
    });
    ws.simulateOpen();

    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(ws.jsonFrames()[0].setup?.systemInstruction?.parts[0].text).toContain("CID：300");
    ws.simulateMessage(JSON.stringify({ setupComplete: {} }));
    client.handleAction({ action: "stop" });
    expect(client.getState()).toBe("idle");
    expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
  });

  it("interrupts playback, clears resumption handle, and rebuilds setup once when video identity changes", () => {
    const { client, audioContext, transcripts } = createClient();
    const ws1 = connect(client);
    ws1.simulateMessage(
      JSON.stringify({
        sessionResumptionUpdate: { resumable: true, newHandle: "old-video-handle" }
      })
    );
    ws1.simulateMessage(serverContent({
      outputTranscription: { text: "旧视频回答中" },
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: audioPart(2400) } }] }
    }));
    expect(client.isSpeaking()).toBe(true);

    ws1.sentData.length = 0;
    const nextContext = { ...videoContext, pageIndex: 3 };
    client.handleAction({ action: "context_update", videoContext: nextContext });
    const latestContext = { ...nextContext, cid: "300", title: "最新视频" };
    client.handleAction({ action: "context_update", videoContext: latestContext });

    expect(audioContext.sources[0].stopped).toBe(true);
    expect(client.isSpeaking()).toBe(false);
    expect(client.getSessionId()).toBeNull();
    expect(ws1.readyState).toBe(FakeWebSocket.CLOSED);
    expect(ws1.jsonFrames().filter((frame) => frame.clientContent)).toHaveLength(0);

    const wsLatest = FakeWebSocket.instances.at(-1)!;
    wsLatest.simulateOpen();
    expect(wsLatest.jsonFrames()[0].setup?.sessionResumption).toEqual({});
    expect(wsLatest.jsonFrames()[0].setup?.systemInstruction?.parts[0].text).toContain("CID：300");
    wsLatest.simulateMessage(JSON.stringify({ setupComplete: {} }));
    expect(client.getState()).toBe("connected");
    expect(transcripts.some((event) =>
      event.kind === "output.done" && event.text.includes("旧视频回答中")
    )).toBe(false);
  });

  it.each([
    "gemini-3.8-live",
    "gemini-2.5-flash-native-audio-preview-12-2025"
  ])("for %s, sends realtimeInput.video before text-only clientContent(turnComplete:true) and accepts subsequent output", (model) => {
    expect(supportsGeminiClientContentMidSession(model)).toBe(true);
    const { client, audioContext, transcripts } = createClient({ model });
    const ws = connect(client);

    ws.simulateMessage(serverContent({
      outputTranscription: { text: "旧播报" },
      modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: audioPart(2400) } }] }
    }));
    client.handleAction({ action: "interrupt" });
    ws.sentData.length = 0;

    client.handleAction({
      action: "user_text",
      text: "[当前播放时刻：1:25]\n画面右上角是什么？",
      jpegBase64: "/9j/2Q=="
    });

    expect(audioContext.sources[0].stopped).toBe(true);
    expect(ws.jsonFrames()).toEqual([
      {
        realtimeInput: {
          video: { mimeType: "image/jpeg", data: "/9j/2Q==" }
        }
      },
      {
        clientContent: {
          turns: [
            {
              role: "user",
              parts: [{ text: "[当前播放时刻：1:25]\n画面右上角是什么？" }]
            }
          ],
          turnComplete: true
        }
      }
    ]);
    expect(ws.jsonFrames()[1].clientContent?.turns[0].parts[0]).not.toHaveProperty("inlineData");

    ws.simulateMessage(serverContent({ outputTranscription: { text: "右上角是状态栏。" } }));
    ws.simulateMessage(serverContent({ turnComplete: true }));
    expect(transcripts).toContainEqual(
      expect.objectContaining({ kind: "output.done", text: "右上角是状态栏。" })
    );
  });

  it("for gemini-3.1-*, routes discrete user prompts after realtimeInput.video via realtimeInput.text to avoid 1007", () => {
    expect(supportsGeminiClientContentMidSession("gemini-3.1-flash-live-preview")).toBe(false);
    expect(supportsGeminiClientContentMidSession("models/gemini-3.1-flash-live-preview")).toBe(false);

    const { client, transcripts } = createClient({ model: "gemini-3.1-flash-live-preview" });
    const ws = connect(client);
    client.handleAction({ action: "interrupt" });
    ws.sentData.length = 0;

    client.handleAction({
      action: "user_text",
      text: "[当前播放时刻：2:10]\n总结这一页PPT",
      jpegBase64: "/9j/2Q=="
    });

    expect(ws.jsonFrames()).toEqual([
      {
        realtimeInput: {
          video: { mimeType: "image/jpeg", data: "/9j/2Q==" }
        }
      },
      {
        realtimeInput: {
          text: "[当前播放时刻：2:10]\n总结这一页PPT"
        }
      }
    ]);
    expect(ws.jsonFrames().some((frame) => frame.clientContent)).toBe(false);

    ws.simulateMessage(serverContent({ outputTranscription: { text: "这页展示了架构图。" } }));
    ws.simulateMessage(serverContent({ turnComplete: true }));
    expect(transcripts).toContainEqual(
      expect.objectContaining({ kind: "output.done", text: "这页展示了架构图。" })
    );
  });
});

describe("OffscreenGeminiLiveClient tools, web_search, and native search toggle", () => {
  it("gates NON_BLOCKING behavior by model capability across 3.8, 2.5, and 3.1 series", () => {
    expect(supportsGeminiNonBlockingTools(DEFAULT_GEMINI_LIVE_MODEL)).toBe(true);
    expect(supportsGeminiNonBlockingTools("gemini-3.8-live")).toBe(true);
    expect(supportsGeminiNonBlockingTools("gemini-3.8-live-extended-thinking")).toBe(true);
    expect(supportsGeminiNonBlockingTools("gemini-2.5-flash-native-audio-preview-12-2025")).toBe(true);
    expect(supportsGeminiNonBlockingTools("gemini-3.1-flash-live-preview")).toBe(false);
    expect(supportsGeminiNonBlockingTools("models/gemini-3.1-flash-live-preview")).toBe(false);

    expect(resolveGeminiToolResponseScheduling("control_bilibili_player", "gemini-3.8-live")).toBe("SILENT");
    expect(resolveGeminiToolResponseScheduling("get_subtitles_around_time", "gemini-3.8-live")).toBe("WHEN_IDLE");
    expect(resolveGeminiToolResponseScheduling("web_search", "gemini-3.8-live-extended-thinking")).toBe("WHEN_IDLE");
    expect(resolveGeminiToolResponseScheduling("control_bilibili_player", "gemini-3.1-flash-live-preview")).toBeUndefined();

    for (const model of [
      "gemini-3.8-live",
      "gemini-3.8-live-extended-thinking",
      "gemini-2.5-flash-native-audio-preview-12-2025"
    ]) {
      const { client } = createClient({ model });
      const ws = connect(client);
      const setup = ws.jsonFrames()[0].setup!;

      expect(setup.tools).toHaveLength(1);
      expect(setup.tools![0]).not.toHaveProperty("googleSearch");
      const declarations = setup.tools![0].functionDeclarations!;
      expect(declarations.map((fn) => fn.name)).toEqual([
        "control_bilibili_player",
        "get_subtitles_around_time",
        "summarize_video",
        "analyze_video_transcript",
        "web_search"
      ]);
      for (const declaration of declarations) {
        expect(declaration.behavior).toBe("NON_BLOCKING");
      }
      expect(declarations[0].parameters?.properties.command.enum).toEqual([
        "seek",
        "seekBy",
        "pause",
        "play",
        "rate",
        "volume"
      ]);
      expect(Object.keys(declarations[0].parameters!.properties)).toEqual(
        expect.arrayContaining(["time", "offset", "rate", "volume", "delta", "muted"])
      );
      for (const declaration of declarations.slice(2, 4)) {
        expect(declaration.parameters?.properties.scope.enum).toEqual(["full", "time_range", "query"]);
        expect(declaration.parameters?.properties.query.type).toBe("STRING");
        expect(declaration.parameters?.properties.start_sec.type).toBe("NUMBER");
        expect(declaration.parameters?.properties.end_sec.type).toBe("NUMBER");
      }
    }

    const { client: syncClient } = createClient({ model: "gemini-3.1-flash-live-preview" });
    const syncWs = connect(syncClient);
    const syncDeclarations = syncWs.jsonFrames()[0].setup!.tools![0].functionDeclarations!;
    expect(syncDeclarations).toHaveLength(5);
    for (const declaration of syncDeclarations) {
      expect(declaration).not.toHaveProperty("behavior");
    }

    const nativeSyncTools = buildGeminiSetupTools(true, videoContext, "models/gemini-3.1-flash-live-preview") as Array<{
      functionDeclarations?: Array<Record<string, unknown>>;
    }>;
    expect(nativeSyncTools[1].functionDeclarations).toHaveLength(4);
    for (const declaration of nativeSyncTools[1].functionDeclarations ?? []) {
      expect(declaration).not.toHaveProperty("behavior");
    }
  });

  it("keeps native googleSearch separate from the non-blocking video tools", () => {
    const { client } = createClient();
    client.handleAction({
      action: "start",
      model: "gemini-3.8-live",
      videoContext,
      liveGeminiNativeSearch: true
    });
    const ws = FakeWebSocket.instances[0];
    ws.simulateOpen();
    const setup = ws.jsonFrames()[0].setup!;

    expect(setup.tools).toHaveLength(2);
    expect(setup.tools![0]).toEqual({ googleSearch: {} });
    const declarations = setup.tools![1].functionDeclarations!;
    expect(declarations.map((fn) => fn.name)).toEqual([
      "control_bilibili_player",
      "get_subtitles_around_time",
      "summarize_video",
      "analyze_video_transcript"
    ]);
    for (const declaration of declarations) {
      expect(declaration.behavior).toBe("NON_BLOCKING");
    }
    expect(declarations.some((fn) => fn.name === "web_search")).toBe(false);
  });

  it("handles concurrent page tool and web_search calls in a single toolCall frame and wraps toolResponse.functionResponses", async () => {
    const executeWebSearch = vi.fn(async (query: string) => ({
      output: `已检索：${query}`,
      resultCount: 2,
      platform: "Exa"
    }));
    const { client, events } = createClient({ executeWebSearch });
    const toolCalls = () =>
      events
        .filter((ev): ev is Extract<MossLiveServerEvent, { type: "tool_call" }> => ev.type === "tool_call")
        .map((ev) => ev.call);
    const toolStatuses = () =>
      events
        .filter((ev): ev is Extract<MossLiveServerEvent, { type: "tool_status" }> => ev.type === "tool_status")
        .map((ev) => ev.event);
    const ws = connect(client);
    ws.sentData.length = 0;

    ws.simulateMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: "call-sub-1",
              name: "search_video_subtitles",
              args: { query: "握手", max_results: 5 }
            },
            {
              id: "call-web-1",
              name: "web_search",
              args: { query: "Gemini Live BidiGenerateContent" }
            }
          ]
        }
      })
    );

    expect(client.isSpeaking()).toBe(true);
    expect(toolCalls()).toEqual([
      {
        callId: "call-sub-1",
        name: "search_video_subtitles",
        arguments: { query: "握手", max_results: 5 },
        video: { bvid: "BV1gemini", cid: "100", pageIndex: 1 }
      }
    ]);
    expect(toolStatuses()[0]).toEqual({
      tool: "web_search",
      status: "searching",
      query: "Gemini Live BidiGenerateContent"
    });

    await vi.waitFor(() => {
      expect(toolStatuses()).toHaveLength(2);
    });
    expect(toolStatuses()[1]).toEqual({
      tool: "web_search",
      status: "done",
      query: "Gemini Live BidiGenerateContent",
      resultCount: 2,
      platform: "Exa"
    });
    expect(executeWebSearch).toHaveBeenCalledWith(
      "Gemini Live BidiGenerateContent",
      expect.any(AbortSignal),
      0
    );
    expect(client.isSpeaking()).toBe(true);

    client.handleAction({
      action: "tool_result",
      callId: "call-sub-1",
      result: { ok: true, matches: [{ from: 5, time: "00:05", content: "握手" }] }
    });
    expect(client.isSpeaking()).toBe(false);

    expect(ws.jsonFrames()).toEqual([
      {
        toolResponse: {
          functionResponses: [
            {
              id: "call-web-1",
              name: "web_search",
              response: { result: "已检索：Gemini Live BidiGenerateContent" },
              scheduling: "WHEN_IDLE"
            }
          ]
        }
      },
      {
        toolResponse: {
          functionResponses: [
            {
              id: "call-sub-1",
              name: "search_video_subtitles",
              response: {
                result: { ok: true, matches: [{ from: 5, time: "00:05", content: "握手" }] }
              },
              scheduling: "WHEN_IDLE"
            }
          ]
        }
      }
    ]);
  });

  it("serializes FunctionResponse.scheduling as SILENT for player control and WHEN_IDLE for subtitle lookup, omitting it on gemini-3.1-*", async () => {
    const { client: nonBlockingClient } = createClient({ model: "gemini-3.8-live-extended-thinking" });
    const ws = connect(nonBlockingClient);
    ws.sentData.length = 0;

    ws.simulateMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            { id: "ctrl-1", name: "control_bilibili_player", args: { command: "seek", time: 90 } },
            { id: "sub-1", name: "get_subtitles_around_time", args: { current_time: 90 } }
          ]
        }
      })
    );
    nonBlockingClient.handleAction({
      action: "tool_result",
      callId: "ctrl-1",
      result: { ok: true, currentTime: 90 }
    });
    nonBlockingClient.handleAction({
      action: "tool_result",
      callId: "sub-1",
      result: { ok: true, items: [] }
    });

    expect(ws.jsonFrames()).toEqual([
      {
        toolResponse: {
          functionResponses: [
            {
              id: "ctrl-1",
              name: "control_bilibili_player",
              response: { result: { ok: true, currentTime: 90 } },
              scheduling: "SILENT"
            }
          ]
        }
      },
      {
        toolResponse: {
          functionResponses: [
            {
              id: "sub-1",
              name: "get_subtitles_around_time",
              response: { result: { ok: true, items: [] } },
              scheduling: "WHEN_IDLE"
            }
          ]
        }
      }
    ]);

    const { client: syncClient } = createClient({ model: "gemini-3.1-flash-live-preview" });
    const syncWs = connect(syncClient);
    syncWs.sentData.length = 0;
    syncWs.simulateMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            { id: "sync-ctrl", name: "control_bilibili_player", args: { command: "pause" } },
            { id: "sync-sum", name: "summarize_video", args: { scope: "full" } }
          ]
        }
      })
    );
    syncClient.handleAction({
      action: "tool_result",
      callId: "sync-ctrl",
      result: { ok: true, paused: true }
    });
    syncClient.handleAction({
      action: "delegation_silent",
      delegationId: "sync-sum",
      content: "分片笔记"
    });
    expect(syncWs.jsonFrames()).toHaveLength(1);
    syncClient.handleAction({
      action: "delegation_result",
      delegationId: "sync-sum",
      status: "completed",
      content: "完整总结"
    });

    const syncFrames = syncWs.jsonFrames();
    expect(syncFrames).toEqual([
      {
        toolResponse: {
          functionResponses: [
            {
              id: "sync-ctrl",
              name: "control_bilibili_player",
              response: { result: { ok: true, paused: true } }
            }
          ]
        }
      },
      {
        toolResponse: {
          functionResponses: [
            {
              id: "sync-sum",
              name: "summarize_video",
              response: { spokenBriefing: "完整总结", factText: "分片笔记" }
            }
          ]
        }
      }
    ]);
  });

  it("deduplicates duplicate same-turn control_bilibili_player calls on the video element while responding SILENT to every call id", async () => {
    const video = document.createElement("video");
    document.body.append(video);
    Object.defineProperty(video, "readyState", { configurable: true, value: 1 });
    Object.defineProperty(video, "duration", { configurable: true, value: 600 });
    let currentTimeVal = 30;
    const timeSetter = vi.fn((val: number) => {
      currentTimeVal = val;
    });
    Object.defineProperty(video, "currentTime", {
      configurable: true,
      get: () => currentTimeVal,
      set: timeSetter
    });

    const bridge = createLiveToolsBridge({
      getClip: () => ({
        bvid: videoContext.bvid,
        cid: videoContext.cid,
        pageIndex: videoContext.pageIndex,
        title: videoContext.title,
        subtitleFetchState: "ready",
        subtitleBody: []
      }),
      getUrl: () => videoContext.url,
      getPlayer: () => video
    });

    const { client } = createClient({
      model: "gemini-3.8-live",
      onEvent: (event) => {
        if (event.type !== "tool_call") return;
        void bridge.executeTool(event.call).then((result) => {
          client.handleAction({ action: "tool_result", callId: event.call.callId, result });
        });
      }
    });
    const ws = connect(client);
    ws.sentData.length = 0;

    ws.simulateMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            { id: "dup-seek-1", name: "control_bilibili_player", args: { command: "seekBy", offset: 15 } },
            { id: "dup-seek-2", name: "control_bilibili_player", args: { command: "seekBy", offset: 15 } }
          ]
        }
      })
    );

    await vi.waitFor(() => {
      expect(ws.jsonFrames()).toHaveLength(2);
    });

    expect(timeSetter).toHaveBeenCalledTimes(1);
    expect(currentTimeVal).toBe(45);
    const framesSortedById = ws
      .jsonFrames()
      .slice()
      .sort((a, b) =>
        String(a.toolResponse?.functionResponses?.[0]?.id || "").localeCompare(
          String(b.toolResponse?.functionResponses?.[0]?.id || "")
        )
      );
    expect(framesSortedById).toEqual([
      {
        toolResponse: {
          functionResponses: [
            {
              id: "dup-seek-1",
              name: "control_bilibili_player",
              response: { result: expect.objectContaining({ ok: true, command: "seekBy", currentTime: 45 }) },
              scheduling: "SILENT"
            }
          ]
        }
      },
      {
        toolResponse: {
          functionResponses: [
            {
              id: "dup-seek-2",
              name: "control_bilibili_player",
              response: { result: expect.objectContaining({ ok: true, command: "seekBy", currentTime: 45 }) },
              scheduling: "SILENT"
            }
          ]
        }
      }
    ]);
  });

  it("reuses the 7-platform web_search fallback chain and emits no_results / failed statuses", async () => {
    const executeSearch = vi
      .fn()
      .mockResolvedValueOnce({
        results: [
          {
            title: "B 站伴看文档",
            url: "https://example.com/doc",
            snippet: "Gemini Live 工具调用规范"
          }
        ],
        platform: "DuckDuckGo",
        downgradedFrom: "Exa"
      })
      .mockResolvedValueOnce({
        results: [],
        platform: "DuckDuckGo"
      });
    resolveRuntime.mockResolvedValue({
      runtime: { maxToolCalls: 5, executeSearch }
    });

    const { client, events } = createClient();
    const ws = connect(client);
    ws.sentData.length = 0;

    ws.simulateMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            { id: "call-fallback", name: "web_search", args: { query: "B站伴看" } },
            { id: "call-nores", name: "web_search", args: { query: "无结果词" } },
            { id: "call-empty", name: "web_search", args: { query: "   " } }
          ]
        }
      })
    );

    await vi.waitFor(() => {
      expect(ws.jsonFrames()).toHaveLength(3);
    });

    const toolStatuses = events
      .filter((ev): ev is Extract<MossLiveServerEvent, { type: "tool_status" }> => ev.type === "tool_status")
      .map((ev) => ev.event);
    expect(toolStatuses).toContainEqual({
      tool: "web_search",
      status: "failed",
      query: "",
      error: "搜索关键词为空或工具参数无效"
    });
    expect(toolStatuses).toContainEqual({
      tool: "web_search",
      status: "done",
      query: "B站伴看",
      resultCount: 1,
      platform: "DuckDuckGo"
    });
    expect(toolStatuses).toContainEqual({
      tool: "web_search",
      status: "no_results",
      query: "无结果词",
      resultCount: 0,
      platform: "DuckDuckGo"
    });
    const fallbackResp = ws
      .jsonFrames()
      .find((f) => f.toolResponse?.functionResponses?.[0]?.id === "call-fallback");
    expect(fallbackResp?.toolResponse?.functionResponses[0].response?.result).toContain(
      "首选 Exa 未成功"
    );
    expect(fallbackResp?.toolResponse?.functionResponses[0].response?.result).toContain(
      "B 站伴看文档"
    );
  });

  it("times out a stalled page tool call, sends an error toolResponse, and ignores late tool_result", () => {
    vi.useFakeTimers();
    const { client, events } = createClient({
      pageToolTimeoutMs: 500
    });
    const ws = connect(client);
    ws.sentData.length = 0;

    ws.simulateMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: "call-timeout",
              name: "control_bilibili_player",
              args: { command: "pause" }
            }
          ]
        }
      })
    );
    expect(client.isSpeaking()).toBe(true);

    vi.advanceTimersByTime(501);

    expect(client.isSpeaking()).toBe(false);
    expect(
      events
        .filter((ev): ev is Extract<MossLiveServerEvent, { type: "tool_error" }> => ev.type === "tool_error")
        .map((ev) => ev.error)
    ).toEqual(["页面工具执行超时，请稍后重试"]);
    expect(ws.jsonFrames()).toEqual([
      {
        toolResponse: {
          functionResponses: [
            {
              id: "call-timeout",
              name: "control_bilibili_player",
              response: {
                result: { ok: false, error: "页面工具执行超时，请稍后重试" }
              },
              scheduling: "SILENT"
            }
          ]
        }
      }
    ]);

    client.handleAction({
      action: "tool_result",
      callId: "call-timeout",
      result: { ok: true }
    });
    expect(ws.jsonFrames()).toHaveLength(1);
  });

  it("maps summarize_video to a background task and sends SILENT/WHEN_IDLE responses", () => {
    vi.useFakeTimers();
    const { client, events } = createClient({
      pageToolTimeoutMs: 500,
      overviewToolTimeoutMs: 2500
    });
    const ws = connect(client);
    ws.sentData.length = 0;

    ws.simulateMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: "call-summary",
              name: "summarize_video",
              args: { scope: "time_range", query: "握手流程", start_sec: 12, end_sec: 48 }
            }
          ]
        }
      })
    );

    expect(events).toContainEqual({
      type: "delegation_created",
      delegation: {
        delegationId: "call-summary",
        objective: "总结当前视频指定时间段的内容，梳理核心观点与关键细节：握手流程",
        context: [],
        scope: "time_range",
        timeRange: { startSec: 12, endSec: 48 }
      }
    });
    expect(client.isSpeaking()).toBe(false);
    vi.advanceTimersByTime(3000);
    expect(events.filter((ev) => ev.type === "tool_error")).toHaveLength(0);
    expect(ws.jsonFrames()).toHaveLength(0);

    client.handleAction({
      action: "delegation_silent",
      delegationId: "call-summary",
      content: "分章节事实"
    });
    client.handleAction({
      action: "delegation_result",
      delegationId: "call-summary",
      status: "completed",
      content: "口语总结"
    });
    expect(ws.jsonFrames()).toEqual([
      {
        toolResponse: {
          functionResponses: [
            {
              id: "call-summary",
              name: "summarize_video",
              response: { factText: "分章节事实" },
              scheduling: "SILENT"
            }
          ]
        }
      },
      {
        toolResponse: {
          functionResponses: [
            {
              id: "call-summary",
              name: "summarize_video",
              response: { spokenBriefing: "口语总结" },
              scheduling: "WHEN_IDLE"
            }
          ]
        }
      }
    ]);

    client.handleAction({
      action: "delegation_result",
      delegationId: "call-summary",
      status: "completed",
      content: "重复结果"
    });
    expect(ws.jsonFrames()).toHaveLength(2);
  });

  it("maps transcript query arguments and suppresses late output after cancellation", () => {
    const { client, events } = createClient();
    const ws = connect(client);
    ws.sentData.length = 0;

    ws.simulateMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            {
              id: "call-transcript",
              name: "analyze_video_transcript",
              args: { scope: "query", query: "作者如何解释重连？" }
            }
          ]
        }
      })
    );
    expect(events).toContainEqual({
      type: "delegation_created",
      delegation: {
        delegationId: "call-transcript",
        objective: "检索当前视频全片字幕并回答用户关注的问题：作者如何解释重连？",
        context: [],
        scope: "query"
      }
    });

    ws.simulateMessage(JSON.stringify({ toolCallCancellation: { ids: ["call-transcript"] } }));
    expect(events).toContainEqual({
      type: "delegation_cancelled",
      delegationId: "call-transcript"
    });

    client.handleAction({
      action: "delegation_result",
      delegationId: "call-transcript",
      status: "completed",
      content: "取消后的迟到总结"
    });
    expect(ws.jsonFrames()).toHaveLength(0);
  });

  it("drops background task responses after a video switch or session close", () => {
    const { client } = createClient();
    const ws = connect(client);
    ws.sentData.length = 0;

    ws.simulateMessage(JSON.stringify({
      toolCall: {
        functionCalls: [
          { id: "call-switch", name: "summarize_video", args: { scope: "full" } }
        ]
      }
    }));
    client.updateVideoContext({ ...videoContext, cid: "200", pageIndex: 2 });
    const switchedWs = FakeWebSocket.instances.at(-1)!;
    switchedWs.simulateOpen();
    switchedWs.simulateMessage(JSON.stringify({ setupComplete: {} }));
    switchedWs.sentData.length = 0;
    client.handleAction({
      action: "delegation_result",
      delegationId: "call-switch",
      status: "completed",
      content: "旧视频结果"
    });
    expect(switchedWs.jsonFrames()).toHaveLength(0);

    switchedWs.simulateMessage(JSON.stringify({
      toolCall: {
        functionCalls: [
          { id: "call-close", name: "analyze_video_transcript", args: { scope: "query", query: "细节" } }
        ]
      }
    }));
    client.close();
    client.handleAction({
      action: "delegation_result",
      delegationId: "call-close",
      status: "completed",
      content: "关闭后的结果"
    });
    expect(switchedWs.jsonFrames()).toHaveLength(0);
  });

  it("cancels specific in-flight web_search and page tool calls on toolCallCancellation.ids", async () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | null = null;
    const executeWebSearch = vi.fn(
      (_query: string, signal: AbortSignal) =>
        new Promise<{ output: string; resultCount: number }>((resolve) => {
          capturedSignal = signal;
          signal.addEventListener("abort", () => {
            resolve({ output: "aborted", resultCount: 0 });
          });
        })
    );
    const { client } = createClient({
      pageToolTimeoutMs: 1000,
      executeWebSearch
    });
    const ws = connect(client);
    ws.sentData.length = 0;

    ws.simulateMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            { id: "cancel-web", name: "web_search", args: { query: "取消搜索" } },
            { id: "cancel-page", name: "get_subtitles_around_time", args: { current_time: 10 } },
            { id: "keep-page", name: "control_bilibili_player", args: { command: "play" } }
          ]
        }
      })
    );

    expect(capturedSignal).toBeTruthy();
    expect(capturedSignal!.aborted).toBe(false);

    ws.simulateMessage(
      JSON.stringify({
        toolCallCancellation: {
          ids: ["cancel-web", "cancel-page"]
        }
      })
    );

    expect(capturedSignal!.aborted).toBe(true);
    await Promise.resolve();
    vi.advanceTimersByTime(500);

    client.handleAction({
      action: "tool_result",
      callId: "cancel-page",
      result: { ok: true }
    });
    expect(ws.jsonFrames()).toHaveLength(0);

    client.handleAction({
      action: "tool_result",
      callId: "keep-page",
      result: { ok: true, playing: true }
    });
    expect(ws.jsonFrames()).toEqual([
      {
        toolResponse: {
          functionResponses: [
            {
              id: "keep-page",
              name: "control_bilibili_player",
              response: { result: { ok: true, playing: true } },
              scheduling: "SILENT"
            }
          ]
        }
      }
    ]);
    expect(client.isSpeaking()).toBe(false);
  });

  it("aborts in-flight tool calls and timers when interrupted or closed", () => {
    vi.useFakeTimers();
    let capturedSignal: AbortSignal | null = null;
    const executeWebSearch = vi.fn(
      (_query: string, signal: AbortSignal) =>
        new Promise<{ output: string; resultCount: number }>(() => {
          capturedSignal = signal;
        })
    );
    const { client } = createClient({
      pageToolTimeoutMs: 1000,
      executeWebSearch
    });
    const ws = connect(client);
    ws.sentData.length = 0;

    ws.simulateMessage(
      JSON.stringify({
        toolCall: {
          functionCalls: [
            { id: "int-web", name: "web_search", args: { query: "被打断搜索" } },
            { id: "int-page", name: "control_bilibili_player", args: { command: "pause" } }
          ]
        }
      })
    );
    expect(client.isSpeaking()).toBe(true);

    ws.simulateMessage(serverContent({ interrupted: true }));

    expect(capturedSignal!.aborted).toBe(true);
    expect(client.isSpeaking()).toBe(false);
    vi.advanceTimersByTime(1500);
    expect(ws.jsonFrames()).toHaveLength(0);
  });

  it("leniently narrows inbound server messages while preserving unknown forward-compatible fields", () => {
    const parsed = parseGeminiServerMessage({
      futureTopLevel: { version: 2 },
      sessionResumptionUpdate: { resumable: true, newHandle: "h-2", extraFlag: 42 },
      serverContent: {
        outputTranscription: { text: "你好", confidence: 0.99 },
        interrupted: "not-a-boolean",
        turnComplete: true,
        futureContentMeta: "keep"
      }
    });
    expect(parsed.futureTopLevel).toEqual({ version: 2 });
    expect(parsed.sessionResumptionUpdate).toEqual({
      resumable: true,
      newHandle: "h-2",
      extraFlag: 42
    });
    expect(parsed.serverContent).toEqual({
      outputTranscription: { text: "你好", confidence: 0.99 },
      turnComplete: true,
      futureContentMeta: "keep"
    });
  });
});
