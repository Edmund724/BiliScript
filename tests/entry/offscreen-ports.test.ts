import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, assert, beforeEach, describe, expect, it, vi } from "vitest";
import { isRecord } from "@biliscript/core/shared/record";
import { GENERAL_MAIN_STREAM_ID } from "@biliscript/core/ai/conversation-types";
import { runLadderChat } from "@biliscript/core/ai/ladder";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import { createSubtitleCacheHandler } from "../../apps/extension/src/subtitle/subtitle-cache-handler.js";
import { createBrowserHttpStreamPort } from "../../apps/extension/src/shared/browser-http-stream.js";
import type { SubtitleCacheMessage } from "../../apps/extension/src/shared/messaging-protocol.js";
import {
  OFFSCREEN_PORT_ACK_FRAME,
  isOffscreenPortAckFrame,
  type OffscreenPortContext,
  type OffscreenPortDescriptor
} from "../../apps/extension/src/core/offscreen-port-protocol.js";
import { createOffscreenPortRegistry } from "../../apps/extension/src/core/offscreen-port-registry.js";
import { resolveOffscreenPortContext } from "../../apps/extension/src/core/offscreen-port-context.js";
import {
  createOffscreenPortDescriptors,
  type OffscreenAsrPortHandlers,
  type OffscreenPortRuntimeDeps
} from "../../apps/extension/src/entry/offscreen-ports.js";
import { createOffscreenLifetime } from "../../apps/extension/src/entry/offscreen-lifecycle.js";
import { createSubtitleBodySlot } from "../../apps/extension/src/entry/offscreen-subtitle-slot.js";
import { createFakeChromePort, type FakeChromePort } from "../helpers/fake-chrome-port.js";
import { setupEnvironment } from "../setup.js";
import { SAMBERT_PORT } from "../../apps/extension/src/tts/sambert-protocol.js";
import { LIVE_CAPTION_PORT } from "../../apps/extension/src/asr/live-caption-protocol.js";
import { OCR_PORT } from "../../apps/extension/src/ocr/protocol.js";
import {
  ASR_DECODE_ACTION,
  ASR_DECODE_PORT_NAME,
  ASR_PROBE_ACTION,
  DICTATION_PORT
} from "../../apps/extension/src/asr/protocol.js";
import { OFFLINE_ASR_MODEL_PORT_NAME } from "../../apps/extension/src/asr/offline-model-protocol.js";
import { PROVIDER_HTTP_OFFSCREEN_PORT_NAME } from "../../apps/extension/src/core/provider-http-offscreen.js";
import { MOSS_LIVE_PORT_NAME } from "../../apps/extension/src/live/moss-live-protocol.js";
import { GENERAL_SESSION_PORT } from "../../apps/extension/src/general/session-protocol.js";
import { OFFSCREEN_CHAT_PORT_NAME } from "../../apps/extension/src/chat/protocol.js";
import { BACKGROUND_BATCH_PORT } from "../../apps/extension/src/chat/background-batch-protocol.js";

const RUNTIME_ID = "offscreen-port-test-extension";
const LIVE_TAB_URL = "https://live.bilibili.com/12345";
const VIDEO_TAB_URL = "https://www.bilibili.com/video/BV1test000000/";

const ALL_PORT_NAMES = [
  BACKGROUND_BATCH_PORT,
  SAMBERT_PORT,
  LIVE_CAPTION_PORT,
  OCR_PORT,
  DICTATION_PORT,
  ASR_DECODE_PORT_NAME,
  PROVIDER_HTTP_OFFSCREEN_PORT_NAME,
  MOSS_LIVE_PORT_NAME,
  OFFLINE_ASR_MODEL_PORT_NAME,
  GENERAL_SESSION_PORT,
  OFFSCREEN_CHAT_PORT_NAME
] as const;

function makeSender(overrides: Partial<chrome.runtime.MessageSender> = {}): chrome.runtime.MessageSender {
  return { id: RUNTIME_ID, ...overrides };
}

function tabSender(url: string): chrome.runtime.MessageSender {
  return makeSender({ tab: { id: 7 } as chrome.tabs.Tab, url });
}

function validSenderFor(name: string): chrome.runtime.MessageSender {
  if (name === BACKGROUND_BATCH_PORT) return { ...tabSender(VIDEO_TAB_URL), frameId: 0 };
  if (name === SAMBERT_PORT) {
    return makeSender();
  }
  if (name === LIVE_CAPTION_PORT) {
    return tabSender(LIVE_TAB_URL);
  }
  if (name === GENERAL_SESSION_PORT) {
    return makeSender({
      url: `${chrome.runtime.getURL("side-panel.html")}?general=chat&sid=conv-1`
    });
  }
  return tabSender(VIDEO_TAB_URL);
}

function readSource(relativePath: string): string {
  return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), "utf8");
}

function makeDeps(overrides: Partial<OffscreenPortRuntimeDeps> = {}) {
  const spies = {
    trackPort: vi.fn(),
    noteTaskTerminal: vi.fn(),
    noteHeavyResourceLoaded: vi.fn(),
    withTask: vi.fn(async <T>(run: () => Promise<T>) => run()),
    loadAsrHandlers: vi.fn<OffscreenPortRuntimeDeps["loadAsrHandlers"]>(async () => ({
      decode: vi.fn(async () => {}),
      probe: vi.fn(async () => {}),
      dictate: vi.fn(async () => {})
    })),
    attachProgressPort: vi.fn(),
    loadOfflineRuntime: vi.fn(async () => ({ modelRuntime: { attachProgressPort: spies.attachProgressPort } })),
    loadSileroVad: vi.fn(async () => {
      throw new Error("vad should not load");
    }),
    loadOnnxRuntimeManager: vi.fn(async () => ({})),
    loadMossLiveClient: vi.fn(),
    loadGeminiLiveClient: vi.fn(),
    getChatPortDeps: vi.fn(() => ({
      subtitleSlot: createSubtitleBodySlot(),
      loadLadder: async () => {
        throw new Error("ladder should not load");
      }
    }))
  };
  const lifetime = {
    trackPort: spies.trackPort,
    noteTaskTerminal: spies.noteTaskTerminal,
    noteHeavyResourceLoaded: spies.noteHeavyResourceLoaded,
    setIdleHold: vi.fn(),
    withTask: spies.withTask,
    retainKeepalive: vi.fn(() => () => {}),
    notifyAllBilibiliTabsClosed: vi.fn(),
    dispose: vi.fn()
  };
  const deps = {
    lifetime,
    loadAsrHandlers: spies.loadAsrHandlers,
    loadOfflineRuntime: spies.loadOfflineRuntime,
    loadSileroVad: spies.loadSileroVad,
    loadOnnxRuntimeManager: spies.loadOnnxRuntimeManager,
    loadMossLiveClient: spies.loadMossLiveClient,
    loadGeminiLiveClient: spies.loadGeminiLiveClient,
    getChatPortDeps: spies.getChatPortDeps,
    attachBatch: vi.fn(),
    ...overrides
  } as unknown as OffscreenPortRuntimeDeps;
  return { deps, spies };
}

function descriptorByName(name: string, deps: OffscreenPortRuntimeDeps): OffscreenPortDescriptor<unknown> {
  const descriptor = createOffscreenPortDescriptors(deps).find((item) => item.name === name);
  if (!descriptor) {
    throw new Error(`missing descriptor: ${name}`);
  }
  return descriptor;
}

function connectGeneralMainStream() {
  const store = createSubtitleIdbStore({ indexedDB: null });
  const cache = createSubtitleCacheHandler(store);
  const ops: string[] = [];
  Object.assign(chrome.runtime, {
    async sendMessage(message: SubtitleCacheMessage | { type: "resolve-ai-provider" | "check-provider-origin" | "get-settings" }) {
      if (message.type === "resolve-ai-provider") return {
        ok: true, provider: { id: "p1", protocol: "openai", baseUrl: "https://service.test/v1", model: "small" }
      };
      if (message.type === "check-provider-origin") return { granted: true, status: "granted" };
      if (message.type !== "subtitle-cache") return { ok: false };
      ops.push(message.op);
      return new Promise(resolve => cache(message, {}, resolve));
    }
  });
  const http = createBrowserHttpStreamPort({
    fetchImpl: async () => new Response('data: {"choices":[{"delta":{"content":"回答"},"finish_reason":"stop"}]}\n\n')
  });
  const { deps } = makeDeps({
    getChatPortDeps: () => ({
      subtitleSlot: createSubtitleBodySlot(),
      loadLadder: async () => (args, deps) => runLadderChat(args, { ...deps, http })
    })
  });
  const registry = createOffscreenPortRegistry({ descriptors: createOffscreenPortDescriptors(deps) });
  function connect(windowId: number, segmentId = "") {
    const port = createFakeChromePort({
      name: GENERAL_SESSION_PORT,
      sender: makeSender({ url: chrome.runtime.getURL("side-panel.html?general=chat&sid=" + GENERAL_MAIN_STREAM_ID) })
    });
    registry.handleConnect(port);
    port.emitMessage({ action: "bind", windowId, sessionId: GENERAL_MAIN_STREAM_ID, segmentId });
    return port;
  }
  return { port: connect(1), connect, store, ops };
}

async function flushMicrotasks(times = 4): Promise<void> {
  for (let index = 0; index < times; index += 1) {
    await Promise.resolve();
  }
}

interface FakeMossClient {
  readonly options: { onEvent: (event: unknown) => void };
  readonly handleAction: ReturnType<typeof vi.fn>;
  readonly close: ReturnType<typeof vi.fn>;
}

const fakeMossClients: FakeMossClient[] = [];

class FakeMossClientClass implements FakeMossClient {
  readonly handleAction = vi.fn();
  readonly close = vi.fn();

  constructor(readonly options: { onEvent: (event: unknown) => void }) {
    fakeMossClients.push(this);
  }
}

beforeEach(() => {
  setupEnvironment();
  Object.assign(globalThis.chrome.runtime, { id: RUNTIME_ID });
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      onmessage: ((event: { data: unknown }) => void) | null = null;
      postMessage() {}
      close() {}
    }
  );
  fakeMossClients.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("离屏声明式端口描述符", () => {
  it("注册全部端口并声明策略、生命周期、保活与标签页门禁", () => {
    const { deps } = makeDeps();
    const descriptors = createOffscreenPortDescriptors(deps);
    const byName = new Map(descriptors.map((descriptor) => [descriptor.name, descriptor]));

    expect([...byName.keys()].sort()).toEqual([...ALL_PORT_NAMES].sort());
    expect(byName.size).toBe(ALL_PORT_NAMES.length);

    const meta = (name: string) => {
      const descriptor = byName.get(name);
      if (!descriptor) throw new Error(`missing descriptor: ${name}`);
      return {
        policy: descriptor.policy,
        lifecycle: descriptor.lifecycle,
        keepalive: descriptor.keepalive,
        acceptsTabs: descriptor.acceptsTabs
      };
    };

    expect(meta(SAMBERT_PORT)).toEqual({
      policy: "idempotent",
      lifecycle: "light",
      keepalive: true,
      acceptsTabs: false
    });
    expect(meta(LIVE_CAPTION_PORT)).toEqual({
      policy: "stateful",
      lifecycle: "asr",
      keepalive: true,
      acceptsTabs: true
    });
    expect(meta(OCR_PORT)).toEqual({
      policy: "idempotent",
      lifecycle: "heavy-media",
      keepalive: true,
      acceptsTabs: true
    });
    expect(meta(DICTATION_PORT)).toEqual({
      policy: "idempotent",
      lifecycle: "asr",
      keepalive: true,
      acceptsTabs: true
    });
    expect(meta(ASR_DECODE_PORT_NAME)).toEqual({
      policy: "idempotent",
      lifecycle: "asr",
      keepalive: true,
      acceptsTabs: true
    });
    expect(meta(PROVIDER_HTTP_OFFSCREEN_PORT_NAME)).toEqual({
      policy: "idempotent",
      lifecycle: "light",
      keepalive: true,
      acceptsTabs: true
    });
    expect(meta(MOSS_LIVE_PORT_NAME)).toEqual({
      policy: "stateful",
      lifecycle: "heavy-media",
      keepalive: false,
      acceptsTabs: true
    });
    expect(meta(OFFLINE_ASR_MODEL_PORT_NAME)).toEqual({
      policy: "idempotent",
      lifecycle: "offline-model-progress",
      keepalive: true,
      acceptsTabs: true
    });
    expect(meta(BACKGROUND_BATCH_PORT)).toEqual({
      policy: "stateful",
      lifecycle: "light",
      keepalive: false,
      acceptsTabs: true
    });
    expect(meta(GENERAL_SESSION_PORT)).toEqual({
      policy: "stateful",
      lifecycle: "light",
      keepalive: true,
      acceptsTabs: true
    });
    expect(meta(OFFSCREEN_CHAT_PORT_NAME)).toEqual({
      policy: "stateful",
      lifecycle: "light",
      keepalive: true,
      acceptsTabs: true
    });
  });

  it("批量总结端口允许普通工作台主帧，拒绝同名外站、内嵌帧与隐身窗口", () => {
    const { deps } = makeDeps();
    const gate = descriptorByName(BACKGROUND_BATCH_PORT, deps).gate;
    const port = createFakeChromePort({ name: BACKGROUND_BATCH_PORT });
    const sender = makeSender({ url: chrome.runtime.getURL("workbench.html#tasks"), frameId: 0, tab: { id: 8 } });
    expect(gate?.(sender, port)).toBe(true);
    expect(gate?.({ ...sender, frameId: 1 }, port)).toBeNull();
    expect(gate?.({ ...sender, tab: { incognito: true } }, port)).toBeNull();
    expect(gate?.({ ...sender, url: "https://example.com/workbench.html" }, port)).toBeNull();
  });

  it("general-session 门禁精确校验扩展页 URL、general=chat、sid 与 history 参数", () => {
    const { deps } = makeDeps();
    const descriptor = descriptorByName(GENERAL_SESSION_PORT, deps);
    const gate = descriptor.gate;
    if (!gate) throw new Error("missing general-session gate");
    const base = chrome.runtime.getURL("side-panel.html");
    const passPort = createFakeChromePort({ name: GENERAL_SESSION_PORT });

    const urlWithHistory = `${base}?general=chat&sid=conv-1&history=1`;
    expect(gate(makeSender({ url: urlWithHistory }), passPort)).toEqual({
      conversationId: "conv-1",
      history: true,
      url: urlWithHistory
    });
    const urlWithHash = `${base}?general=chat&sid=conv-2#section`;
    expect(gate(makeSender({ url: urlWithHash }), passPort)).toEqual({
      conversationId: "conv-2",
      history: false,
      url: urlWithHash
    });
    expect(gate(makeSender({ url: base }), passPort)).toEqual({
      conversationId: null,
      history: false,
      url: base
    });
    expect(gate(makeSender({ url: `${base}#panel` }), passPort)).toEqual({
      conversationId: null,
      history: false,
      url: `${base}#panel`
    });

    const invalidUrls = [
      undefined,
      `chrome-extension://other/side-panel.html?general=chat&sid=conv-1`,
      `https://www.bilibili.com/side-panel.html?general=chat&sid=conv-1`,
      `${base}/extra?general=chat&sid=conv-1`,
      `${base}?general=1`,
      `${base}?general=inactive`,
      `${base}?general=video&sid=conv-1`,
      `${base}?general=chat`,
      `${base}?general=chat&sid=%20`
    ];
    for (const url of invalidUrls) {
      expect(gate(makeSender(url ? { url } : {}), passPort), String(url)).toBeNull();
    }
  });

  it("live-caption 门禁校验直播域名并解析房间号", () => {
    const { deps } = makeDeps();
    const descriptor = descriptorByName(LIVE_CAPTION_PORT, deps);
    const gate = descriptor.gate;
    if (!gate) throw new Error("missing live-caption gate");
    const passPort = createFakeChromePort({ name: LIVE_CAPTION_PORT });

    expect(gate(makeSender({ url: "https://live.bilibili.com/12345?visit=1" }), passPort)).toEqual({
      url: "https://live.bilibili.com/12345?visit=1",
      roomId: "12345"
    });
    expect(gate(makeSender({ url: "https://live.bilibili.com/blanc/678/" }), passPort)).toEqual({
      url: "https://live.bilibili.com/blanc/678/",
      roomId: "678"
    });

    for (const url of [
      undefined,
      "https://www.bilibili.com/12345",
      "http://live.bilibili.com/12345",
      "https://live.bilibili.com/room",
      "https://live.bilibili.com/"
    ]) {
      expect(gate(makeSender(url ? { url } : {}), passPort), String(url)).toBeNull();
    }
  });

  it("错误身份、缺少 sender、非法标签页与无效来源均拒绝且无 ACK、无懒加载、无 handler 进入", () => {
    const { deps, spies } = makeDeps();
    const descriptors = createOffscreenPortDescriptors(deps);
    const registry = createOffscreenPortRegistry({ descriptors });

    for (const descriptor of descriptors) {
      const wrongIdentity = createFakeChromePort({
        name: descriptor.name,
        sender: makeSender({ id: "other-extension" })
      });
      registry.handleConnect(wrongIdentity);
      expect(wrongIdentity.posted, `${descriptor.name} wrong id`).toEqual([]);
      expect(wrongIdentity.disconnect, `${descriptor.name} wrong id`).toHaveBeenCalledTimes(1);

      const missingSender = createFakeChromePort({ name: descriptor.name });
      registry.handleConnect(missingSender);
      expect(missingSender.posted, `${descriptor.name} missing sender`).toEqual([]);
      expect(missingSender.disconnect, `${descriptor.name} missing sender`).toHaveBeenCalledTimes(1);
    }

    const sambertWithTab = createFakeChromePort({
      name: SAMBERT_PORT,
      sender: tabSender(LIVE_TAB_URL)
    });
    registry.handleConnect(sambertWithTab);
    expect(sambertWithTab.posted).toEqual([]);
    expect(sambertWithTab.disconnect).toHaveBeenCalledTimes(1);

    const invalidLive = createFakeChromePort({
      name: LIVE_CAPTION_PORT,
      sender: tabSender("https://www.bilibili.com/12345")
    });
    registry.handleConnect(invalidLive);
    expect(invalidLive.posted).toEqual([]);
    expect(invalidLive.disconnect).toHaveBeenCalledTimes(1);

    const invalidGeneral = createFakeChromePort({
      name: GENERAL_SESSION_PORT,
      sender: makeSender({ url: `${chrome.runtime.getURL("side-panel.html")}?general=video&sid=conv-1` })
    });
    registry.handleConnect(invalidGeneral);
    expect(invalidGeneral.posted).toEqual([]);
    expect(invalidGeneral.disconnect).toHaveBeenCalledTimes(1);

    for (const spy of [
      spies.loadAsrHandlers,
      spies.loadOfflineRuntime,
      spies.loadOnnxRuntimeManager,
      spies.loadMossLiveClient,
      spies.loadGeminiLiveClient,
      spies.getChatPortDeps,
      spies.withTask
    ]) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("合法连接先收到 ACK，不预先触发懒加载", async () => {
    const { deps, spies } = makeDeps();
    spies.loadMossLiveClient.mockResolvedValue(FakeMossClientClass as never);
    spies.loadGeminiLiveClient.mockResolvedValue(FakeMossClientClass as never);
    const descriptors = createOffscreenPortDescriptors(deps);
    const registry = createOffscreenPortRegistry({ descriptors });

    for (const name of ALL_PORT_NAMES) {
      const events: string[] = [];
      const port = createFakeChromePort({
        name,
        sender: validSenderFor(name),
        onPostMessage: (message) => {
          events.push(isOffscreenPortAckFrame(message) ? "ack" : "business");
        }
      });
      registry.handleConnect(port);
      expect(port.posted[0], `${name} ACK`).toEqual(OFFSCREEN_PORT_ACK_FRAME);
      expect(events[0], `${name} first frame`).toBe("ack");
      expect(port.disconnect, `${name} accepted`).not.toHaveBeenCalled();
      port.emitDisconnect();
    }

    expect(spies.withTask).toHaveBeenCalled();
    await flushMicrotasks();
  });

  it("ASR dictation、decode、probe 消息在 ACK 之后才懒加载并进入 handler", async () => {
    const { deps, spies } = makeDeps();
    const handlers = {
      decode: vi.fn(async () => {}),
      probe: vi.fn(async () => {}),
      dictate: vi.fn<OffscreenAsrPortHandlers["dictate"]>(async () => {})
    };
    spies.loadAsrHandlers.mockResolvedValue(handlers);
    const descriptors = createOffscreenPortDescriptors(deps);
    const registry = createOffscreenPortRegistry({ descriptors });

    const dictationPort = createFakeChromePort({
      name: DICTATION_PORT,
      sender: validSenderFor(DICTATION_PORT)
    });
    registry.handleConnect(dictationPort);
    expect(dictationPort.posted).toEqual([OFFSCREEN_PORT_ACK_FRAME]);
    expect(spies.loadAsrHandlers).not.toHaveBeenCalled();

    const recording = { key: "rec-1", pcmBase64: "AAAA" };
    dictationPort.emitMessage(recording);
    await vi.waitFor(() => expect(spies.withTask).toHaveBeenCalledTimes(1));
    expect(spies.withTask).toHaveBeenCalledWith(expect.any(Function), { keepalive: true });
    await vi.waitFor(() => expect(handlers.dictate).toHaveBeenCalledTimes(1));
    const [dictationTask, dictationCtx] = handlers.dictate.mock.calls[0];
    assert(isRecord(dictationTask));
    expect(dictationTask.recording).toEqual(recording);
    assert.instanceOf(dictationTask.signal, AbortSignal);
    expect(dictationCtx.port).toBe(dictationPort);
    dictationPort.emitDisconnect();
    expect(dictationTask.signal.aborted).toBe(true);

    const decodePort = createFakeChromePort({
      name: ASR_DECODE_PORT_NAME,
      sender: validSenderFor(ASR_DECODE_PORT_NAME)
    });
    registry.handleConnect(decodePort);
    expect(decodePort.posted).toEqual([OFFSCREEN_PORT_ACK_FRAME]);
    decodePort.emitMessage({ action: ASR_DECODE_ACTION, task: { audioUrl: "https://x/a.m4s" } });
    await vi.waitFor(() => expect(handlers.decode).toHaveBeenCalledWith(
      { audioUrl: "https://x/a.m4s" },
      decodePort
    ));
    decodePort.emitMessage({ action: ASR_PROBE_ACTION, task: { type: "openai-transcriptions" } });
    await vi.waitFor(() => expect(handlers.probe).toHaveBeenCalledWith(
      { type: "openai-transcriptions" },
      decodePort
    ));
    decodePort.emitDisconnect();
  });

  it("离线模型进度端口在 ACK 之后懒加载运行时并把统一 ctx 交给 attachProgressPort", async () => {
    const { deps, spies } = makeDeps();
    const events: string[] = [];
    spies.loadOfflineRuntime.mockImplementation(async () => {
      events.push("load");
      return { modelRuntime: { attachProgressPort: spies.attachProgressPort } } as never;
    });
    const descriptors = createOffscreenPortDescriptors(deps);
    const registry = createOffscreenPortRegistry({ descriptors });
    const port = createFakeChromePort({
      name: OFFLINE_ASR_MODEL_PORT_NAME,
      sender: validSenderFor(OFFLINE_ASR_MODEL_PORT_NAME),
      onPostMessage: (message) => {
        events.push(isOffscreenPortAckFrame(message) ? "ack" : "business");
      }
    });

    registry.handleConnect(port);
    expect(port.posted).toEqual([OFFSCREEN_PORT_ACK_FRAME]);
    expect(events).toEqual(["ack", "load"]);
    expect(spies.attachProgressPort).not.toHaveBeenCalled();

    await vi.waitFor(() => expect(spies.attachProgressPort).toHaveBeenCalledTimes(1));
    const attached = spies.attachProgressPort.mock.calls[0]![0] as OffscreenPortContext<unknown>;
    expect(attached.port).toBe(port);
    expect(attached.signal).toBeInstanceOf(AbortSignal);
    expect(attached.isConnected()).toBe(true);

    port.emitDisconnect();
    expect(attached.signal.aborted).toBe(true);
    expect(attached.isConnected()).toBe(false);
  });

  it("离线模型进度端口懒加载期间断连只清理一次并释放生命周期计数与保活", async () => {
    vi.useFakeTimers();
    try {
      const closeSelf = vi.fn();
      const notify = vi.fn(async () => {});
      const lifetime = createOffscreenLifetime({
        closeSelf,
        keepalive: { enabled: true, notify }
      });
      let resolveLoad!: (value: unknown) => void;
      const loadOfflineRuntime = vi.fn(
        () => new Promise((resolve) => {
          resolveLoad = resolve;
        })
      );
      const { deps, spies } = makeDeps({
        lifetime,
        loadOfflineRuntime: loadOfflineRuntime as never
      });
      const descriptors = createOffscreenPortDescriptors(deps);
      const registry = createOffscreenPortRegistry({
        descriptors,
        lifecycle: (registration) =>
          lifetime.trackPort(registration.port, {
            lifecycle: registration.lifecycle,
            keepalive: registration.keepalive
          })
      });
      const port = createFakeChromePort({
        name: OFFLINE_ASR_MODEL_PORT_NAME,
        sender: validSenderFor(OFFLINE_ASR_MODEL_PORT_NAME)
      });

      registry.handleConnect(port);
      expect(port.posted).toEqual([OFFSCREEN_PORT_ACK_FRAME]);
      expect(loadOfflineRuntime).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(5_000);
      expect(notify).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(closeSelf).not.toHaveBeenCalled();

      port.emitDisconnect();
      port.emitDisconnect();
      resolveLoad({ modelRuntime: { attachProgressPort: spies.attachProgressPort } });
      await vi.advanceTimersByTimeAsync(0);
      expect(spies.attachProgressPort).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1_500);
      expect(closeSelf).toHaveBeenCalledTimes(1);
      expect(closeSelf).toHaveBeenLastCalledWith({
        reason: "no-bilibili-tabs",
        onlyIfNoBilibiliTabs: true
      });
      const calls = notify.mock.calls.length;
      await vi.advanceTimersByTimeAsync(20_000);
      expect(notify).toHaveBeenCalledTimes(calls);
      lifetime.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("离线模型进度端口懒加载异常只断连并清理一次，随后按轻量策略回收", async () => {
    vi.useFakeTimers();
    try {
      const closeSelf = vi.fn();
      const notify = vi.fn(async () => {});
      const lifetime = createOffscreenLifetime({
        closeSelf,
        keepalive: { enabled: true, notify }
      });
      const { deps } = makeDeps({
        lifetime,
        loadOfflineRuntime: vi.fn(async () => {
          throw new Error("runtime boom");
        })
      });
      const descriptors = createOffscreenPortDescriptors(deps);
      const registry = createOffscreenPortRegistry({
        descriptors,
        lifecycle: (registration) =>
          lifetime.trackPort(registration.port, {
            lifecycle: registration.lifecycle,
            keepalive: registration.keepalive
          })
      });
      const port = createFakeChromePort({
        name: OFFLINE_ASR_MODEL_PORT_NAME,
        sender: validSenderFor(OFFLINE_ASR_MODEL_PORT_NAME)
      });

      registry.handleConnect(port);
      await vi.waitFor(() => expect(port.disconnect).toHaveBeenCalledTimes(1));
      port.emitDisconnect();
      port.emitDisconnect();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(closeSelf).toHaveBeenCalledTimes(1);
      expect(closeSelf).toHaveBeenLastCalledWith({
        reason: "no-bilibili-tabs",
        onlyIfNoBilibiliTabs: true
      });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(notify).not.toHaveBeenCalled();
      lifetime.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("OCR 模型加载成功通知重型驻留，缺失模型不通知，断连后按 4 秒短宽限回收", async () => {
    vi.useFakeTimers();
    try {
      const { attachOcr } = await import("../../apps/extension/src/ocr/offscreen.js");
      const closeSelf = vi.fn();
      const lifetime = createOffscreenLifetime({ closeSelf });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("offline");
        })
      );
      const loadAsr = vi.fn(async () => {
        throw new Error("asr should not load");
      });
      const withActivity = (run: () => Promise<void>) => run();
      const runtime = {} as never;

      const missingPort = createFakeChromePort({
        name: OCR_PORT,
        sender: validSenderFor(OCR_PORT)
      });
      const missingHeavy = vi.fn();
      attachOcr(
        resolveOffscreenPortContext(missingPort),
        runtime,
        withActivity,
        loadAsr,
        {
          onHeavyResourceLoaded: missingHeavy,
          loadModel: async () => null
        }
      );
      missingPort.emitMessage({
        kind: "start",
        urls: ["https://upos-01.bilivideo.com/a.mp4"],
        duration: 10,
        target: "detect"
      });
      await vi.waitFor(() => expect(missingPort.posted).toContainEqual({ kind: "missing" }));
      expect(missingHeavy).not.toHaveBeenCalled();
      missingPort.emitDisconnect();

      const port = createFakeChromePort({
        name: OCR_PORT,
        sender: validSenderFor(OCR_PORT)
      });
      const onHeavy = vi.fn((kind: string) => lifetime.noteHeavyResourceLoaded(kind));
      lifetime.trackPort(port, { lifecycle: "heavy-media", keepalive: true });
      attachOcr(
        resolveOffscreenPortContext(port),
        runtime,
        withActivity,
        loadAsr,
        {
          onHeavyResourceLoaded: onHeavy,
          loadModel: async () => ({
            detector: new Uint8Array([1]),
            recognizer: new Uint8Array([1]),
            alphabet: ["", "a"]
          })
        }
      );
      port.emitMessage({
        kind: "start",
        urls: ["https://upos-01.bilivideo.com/a.mp4"],
        duration: 10,
        target: "detect"
      });
      await vi.waitFor(() => expect(onHeavy).toHaveBeenCalledWith("ocr"));
      expect(onHeavy).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(port.posted).toContainEqual({ kind: "failed" }));
      port.emitDisconnect();

      await vi.advanceTimersByTimeAsync(3_999);
      expect(closeSelf).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(closeSelf).toHaveBeenCalledTimes(1);
      expect(closeSelf).toHaveBeenCalledWith({ reason: "asr-idle" });
      lifetime.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("MOSS 实时端口在 ACK 后接管 start，断连关闭客户端且不泄漏异常", async () => {
    const { deps, spies } = makeDeps();
    spies.loadMossLiveClient.mockResolvedValue(FakeMossClientClass as never);
    spies.loadGeminiLiveClient.mockResolvedValue(FakeMossClientClass as never);
    const descriptors = createOffscreenPortDescriptors(deps);
    const registry = createOffscreenPortRegistry({ descriptors });
    const port = createFakeChromePort({
      name: MOSS_LIVE_PORT_NAME,
      sender: validSenderFor(MOSS_LIVE_PORT_NAME)
    });

    registry.handleConnect(port);
    expect(port.posted).toEqual([OFFSCREEN_PORT_ACK_FRAME]);
    expect(spies.loadMossLiveClient).not.toHaveBeenCalled();

    port.emitMessage({ action: "start", providerType: "moss-live" });
    await vi.waitFor(() => expect(spies.loadMossLiveClient).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(fakeMossClients).toHaveLength(1));
    const client = fakeMossClients[0]!;
    expect(client.handleAction).toHaveBeenCalledWith(expect.objectContaining({ action: "start" }));

    port.emitDisconnect();
    expect(client.close).toHaveBeenCalledTimes(1);
    port.emitDisconnect();
    expect(client.close).toHaveBeenCalledTimes(1);
  });

  it("同一话题跨窗口共享草稿，切换话题和重连只恢复目标草稿", () => {
    const { port, connect } = connectGeneralMainStream();
    const draft = { text: "第一段", images: [], attachments: [], mentions: [] };
    const next = { ...draft, text: "第二段" };
    port.emitMessage({ action: "draft", segmentId: "A", draft });
    port.emitMessage({ action: "draft", segmentId: "B", draft: next });
    const parallel = connect(1, "B");
    const same = connect(2, "A");
    expect(parallel.posted[1]).toEqual({ type: "draft", segmentId: "B", draft: next });
    expect(same.posted[1]).toEqual({ type: "draft", segmentId: "A", draft });
    port.emitMessage({ action: "draft", segmentId: "A", draft: null });
    expect(same.posted.at(-1)).toEqual({ type: "draft", segmentId: "A", draft: null });
    expect(parallel.posted.at(-1)).toMatchObject({ type: "bound" });
    same.emitMessage({ action: "select", segmentId: "B" });
    expect(same.posted.at(-1)).toEqual({ type: "draft", segmentId: "B", draft: next });
    port.emitDisconnect();
    same.emitDisconnect();
    parallel.emitDisconnect();
    const resumed = connect(3, "B");
    expect(resumed.posted).toEqual([
      OFFSCREEN_PORT_ACK_FRAME, { type: "draft", segmentId: "B", draft: next }, expect.objectContaining({ type: "bound" })
    ]);
    resumed.emitMessage({ action: "draft", segmentId: "B", draft: null });
    resumed.emitDisconnect();
  });

  it("跨窗口只允许一个生成者占用同一话题，其他话题可同时发送", () => {
    const { port, connect } = connectGeneralMainStream();
    const peer = connect(2, "A");
    const parallel = connect(1, "B");
    const reserve = { action: "reserve", turnId: "first", updatedAt: 0 };
    port.emitMessage({ ...reserve, segmentId: "A" });
    peer.emitMessage({ ...reserve, turnId: "duplicate" });
    parallel.emitMessage({ ...reserve, turnId: "parallel" });
    expect(port.posted.at(-1)).toMatchObject({ type: "reserved", accepted: true });
    expect(peer.posted.at(-1)).toMatchObject({ type: "reserved", accepted: false });
    expect(parallel.posted.at(-1)).toMatchObject({ type: "reserved", accepted: true });
    port.emitDisconnect();
    peer.emitMessage({ ...reserve, turnId: "next" });
    expect(peer.posted.at(-1)).toMatchObject({ type: "reserved", accepted: true });
    peer.emitDisconnect();
    parallel.emitDisconnect();
  });

  it("主流离屏发送按需读取、保留其他分段，落盘问题使用附件引用", async () => {
    const { port, store, ops } = connectGeneralMainStream();
    const id = GENERAL_MAIN_STREAM_ID;
    const previous = { role: "user", id: "first", content: "旧问题", segmentId: "old" };
    const meta = { id, kind: "chat" as const, contextKey: "general", isVideoContext: false, updatedAt: 1 };
    await store.upsertConversationAtomic({ conversation: { ...meta, messages: [previous] } });
    const question = { role: "user", id: "q", content: "分析图片", segmentId: "active" };
    const image = { mime: "image/png", data: "aGVsbG8=" };
    const saved = { ...question, images: [{ mime: image.mime, idbRef: "file" }] };
    port.emitMessage({ action: "reserve", turnId: "reply", updatedAt: 1 });
    port.emitMessage({
      action: "start", turnId: "reply",
      view: { questions: [{ ...question, images: [image] }], initialRaw: "", initialThinking: "" },
      record: { conversation: { ...meta, messages: [saved] }, chatImages: [{ ...image, id: "file", conversationId: id }] },
      request: {
        action: "chat", turnKind: "user", context: { isVideoContext: false }, activeSegmentId: "active",
        conversationId: id, history: [], prompt: question.content, generalUserText: question.content
      }
    });
    await vi.waitFor(() => expect(port.posted).toContainEqual(expect.objectContaining({ type: "committed" })));
    expect(ops).toContain("read-general-messages");
    expect(ops).not.toContain("get-conversation");
    await expect(store.getConversation(id)).resolves.toMatchObject({
      messages: [previous, saved, { id: "reply", role: "assistant", content: "回答", segmentId: "active" }]
    });
    await expect(store.getChatImage("file")).resolves.toMatchObject({ id: "file", conversationId: id });
    port.emitDisconnect();
  });

  it("general-session 绑定消息消费门禁解析的会话 id，断连后不再发送", () => {
    const { deps } = makeDeps();
    const descriptors = createOffscreenPortDescriptors(deps);
    const registry = createOffscreenPortRegistry({ descriptors });
    const port = createFakeChromePort({
      name: GENERAL_SESSION_PORT,
      sender: makeSender({
        url: `${chrome.runtime.getURL("side-panel.html")}?general=chat&sid=conv-9&history=1`
      })
    });

    registry.handleConnect(port);
    expect(port.posted).toEqual([OFFSCREEN_PORT_ACK_FRAME]);
    port.emitMessage({ action: "bind", windowId: 1, sessionId: "conv-9" });
    expect(port.posted[1]).toMatchObject({ type: "bound", browser: false, latest: null });
    port.emitMessage({ action: "bind", windowId: 2, sessionId: "conv-other" });
    expect(port.posted).toHaveLength(2);

    port.emitDisconnect();
    port.emitMessage({ action: "browser", enabled: true });
    expect(port.posted).toHaveLength(2);
  });

  it("handler 异步异常被统一兜底记录并断开端口，不留下未处理拒绝", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      const failure = new Error("decode boom");
      const decode = vi.fn(async () => {
        throw failure;
      });
      const { deps } = makeDeps({
        loadAsrHandlers: vi.fn(async () => ({
          decode,
          probe: vi.fn(async () => {}),
          dictate: vi.fn(async () => {})
        }))
      } as Partial<OffscreenPortRuntimeDeps>);
      const descriptors = createOffscreenPortDescriptors(deps);
      const registry = createOffscreenPortRegistry({ descriptors });
      const port = createFakeChromePort({
        name: ASR_DECODE_PORT_NAME,
        sender: validSenderFor(ASR_DECODE_PORT_NAME)
      });

      registry.handleConnect(port);
      port.emitMessage({ action: ASR_DECODE_ACTION, task: { audioUrl: "https://x/a.m4s" } });
      await vi.waitFor(() => expect(port.disconnect).toHaveBeenCalledTimes(1));
      await flushMicrotasks();
      expect(unhandled).toEqual([]);
      expect(port.posted).toEqual([OFFSCREEN_PORT_ACK_FRAME]);
    } finally {
      process.removeListener("unhandledRejection", onUnhandled);
    }
  });

  it("兼容助手允许旧 handler 直接接收 raw port 并统一断连清理", () => {
    const port = createFakeChromePort({
      name: OFFSCREEN_CHAT_PORT_NAME,
      sender: validSenderFor(OFFSCREEN_CHAT_PORT_NAME)
    });
    const ctx = resolveOffscreenPortContext(port);
    const cleanup = vi.fn();
    ctx.onCleanup(cleanup);

    expect(ctx.port).toBe(port);
    expect(ctx.post({ ok: true })).toBe(true);
    expect(port.posted).toEqual([{ ok: true }]);

    port.emitDisconnect();
    expect(ctx.signal.aborted).toBe(true);
    expect(ctx.isConnected()).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(ctx.post({ ok: false })).toBe(false);
    port.emitDisconnect();
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("旧手写 onConnect 分支与分散来源校验已移除", () => {
    const offscreen = readSource("../../apps/extension/src/entry/offscreen.ts");
    expect(offscreen).toContain("offscreenPorts.handleConnect(port)");
    expect(offscreen).not.toMatch(/port\.name\s*===\s*[A-Z_]+_PORT/);
    expect(offscreen).not.toContain("dispatchAsrTask");
    expect(offscreen).toContain("onLocalResourceLoaded: () => lifetime.noteHeavyResourceLoaded(\"onnx\")");

    const portDescriptors = readSource("../../apps/extension/src/entry/offscreen-ports.ts");
    expect(portDescriptors).toContain(
      "onHeavyResourceLoaded: (kind) => deps.lifetime.noteHeavyResourceLoaded(kind)"
    );

    const generalSession = readSource("../../apps/extension/src/entry/offscreen-general-session.ts");
    expect(generalSession).not.toContain("port.sender");
    expect(generalSession).not.toContain("chrome.runtime.getURL");
    expect(generalSession).not.toContain("params.get(\"history\")");

    const liveCaption = readSource("../../apps/extension/src/asr/live-caption.ts");
    expect(liveCaption).not.toContain("parseLiveRoomId");
    expect(liveCaption).not.toContain("port.sender");
  });
});
