import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  AGENT_BRIDGE_TOKEN_STORAGE_KEY,
  computeAgentBridgeClientProof,
  computeAgentBridgeServerAck
} from "../../apps/extension/src/agent-bridge/auth.js";
import {
  computePairingServerProof,
  createPairingKeyPair,
  derivePairingKeys,
  encryptPairedAgentToken
} from "../../skills/biliscript/scripts/biliscript.mjs";
import {
  createAgentBridge as createRawAgentBridge,
  pairAgentBridge,
  probeAgentBridgeConnection,
  testAgentBridgeConnection
} from "../../apps/extension/src/agent-bridge/background.js";
import { createBridgeError } from "../../apps/extension/src/agent-bridge/error-meta.js";
import {
  AGENT_BRIDGE_ALARM,
  AGENT_BRIDGE_PROTOCOL_VERSION
} from "../../apps/extension/src/agent-bridge/protocol.js";
import { BILISCRIPT_VERSION } from "@biliscript/core/settings/version";
import { normalizeAgentBridgeUrl, parseAgentBridgeUrl } from "@biliscript/core/settings/validators";

const TEST_TOKEN = "a".repeat(64);
const activeBridges: Array<ReturnType<typeof createRawAgentBridge>> = [];

function createAgentBridge(deps: Parameters<typeof createRawAgentBridge>[0]) {
  const bridge = createRawAgentBridge(deps);
  activeBridges.push(bridge);
  return bridge;
}

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readonly protocol: string;
  readonly sent: string[] = [];
  readyState = FakeWebSocket.CONNECTING;
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;

  constructor(url: string, protocol: string) {
    super();
    this.url = url;
    this.protocol = protocol;
    FakeWebSocket.instances.push(this);
  }

  send(message: string): void {
    this.sent.push(message);
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    const event = new Event("open");
    this.dispatchEvent(event);
    this.onopen?.(event);
  }

  close(): void {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    const event = new Event("close");
    this.dispatchEvent(event);
    this.onclose?.(event);
  }

  receive(data: string): void {
    this.onmessage?.(new MessageEvent("message", { data }));
  }
}

async function openAndAuthenticate(ws: FakeWebSocket, token = TEST_TOKEN): Promise<{ nonce: string; clientProof: string }> {
  ws.open();
  await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThanOrEqual(1));
  const hello = JSON.parse(ws.sent[0]) as { type: string; role: string; nonce: string; clientProof: string };
  expect(hello).toMatchObject({ type: "hello", role: "extension", version: 1, capabilities: ["read-only-subtitles"] });
  expect(hello.nonce).toMatch(/^[a-f0-9]{64}$/);
  expect(hello.clientProof).toBe(await computeAgentBridgeClientProof(token, hello.nonce));
  const hmac = await computeAgentBridgeServerAck(token, hello.nonce);
  ws.receive(JSON.stringify({
    type: "hello-ack",
    nonce: hello.nonce,
    hmac,
    bridgeVersion: BILISCRIPT_VERSION,
    protocolVersion: AGENT_BRIDGE_PROTOCOL_VERSION
  }));
  await Promise.resolve();
  await Promise.resolve();
  return { nonce: hello.nonce, clientProof: hello.clientProof };
}

beforeEach(async () => {
  resetModuleState();
  FakeWebSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeWebSocket);
  await chrome.storage.local.set({ [AGENT_BRIDGE_TOKEN_STORAGE_KEY]: TEST_TOKEN });
});

afterEach(() => {
  while (activeBridges.length > 0) {
    activeBridges.pop()?.stop();
  }
});

describe("Agent Bridge 连接与双向握手鉴权", () => {
  it("使用保存的地址连接，验证 hello-ack 签名通过后才报告已连接", async () => {
    const bridge = createAgentBridge({
      getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:19000" }),
      hasPermission: async () => true
    });
    await bridge.sync();
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(FakeWebSocket.instances[0].url).toBe("ws://127.0.0.1:19000");
    expect(bridge.getStatus().connected).toBe(false);

    const connecting = bridge.connect();
    await openAndAuthenticate(FakeWebSocket.instances[0]);
    expect(await connecting).toEqual({
      connected: true,
      bridgeVersion: BILISCRIPT_VERSION,
      protocolVersion: AGENT_BRIDGE_PROTOCOL_VERSION
    });
    expect(bridge.getStatus().connected).toBe(true);
  });

  it("未授权 ws://127.0.0.1/* 时禁止建立连接与创建轮询闹钟", async () => {
    const alarms = { create: vi.fn(), clear: vi.fn() };
    vi.stubGlobal("chrome", { ...globalThis.chrome, alarms });
    const bridge = createAgentBridge({
      getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:18492" }),
      hasPermission: async () => false
    });

    await bridge.sync();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(alarms.create).not.toHaveBeenCalled();
    expect(await bridge.connect()).toEqual({ connected: false });
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(await testAgentBridgeConnection("ws://127.0.0.1:18492", { hasPermission: async () => false })).toBe(false);
    expect(FakeWebSocket.instances).toHaveLength(0);
  });

  it("未通过 hello-ack 验签前收到命令或伪造签名时立即断开并拒绝执行任何命令", async () => {
    const execute = vi.fn(async () => ({ tabs: [] }));
    const bridge = createAgentBridge({
      getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:19010" }),
      hasPermission: async () => true,
      router: { execute }
    });

    await bridge.sync();
    const first = FakeWebSocket.instances[0];
    first.open();
    await vi.waitFor(() => expect(first.sent).toHaveLength(1));

    for (const command of ["tabs", "frame", "fetch", "subtitles", "comments"]) {
      first.receive(JSON.stringify({ type: "request", id: `req-${command}`, command }));
    }
    await vi.waitFor(() => expect(first.readyState).toBe(FakeWebSocket.CLOSED));
    expect(execute).not.toHaveBeenCalled();
    expect(bridge.getStatus().connected).toBe(false);

    await bridge.sync();
    const second = FakeWebSocket.instances[1];
    const connecting = bridge.connect();
    second.open();
    await vi.waitFor(() => expect(second.sent).toHaveLength(1));
    const hello = JSON.parse(second.sent[0]) as { nonce: string };
    const forgedHmac = await computeAgentBridgeServerAck("f".repeat(64), hello.nonce);
    second.receive(JSON.stringify({ type: "hello-ack", nonce: hello.nonce, hmac: forgedHmac }));

    expect(await connecting).toEqual({ connected: false });
    expect(second.readyState).toBe(FakeWebSocket.CLOSED);
    expect(execute).not.toHaveBeenCalled();
    expect(bridge.getStatus().connected).toBe(false);
  });

  it("地址或令牌变化后关闭旧连接并使用归一后的 127.0.0.1 地址重连", async () => {
    const config = { enabled: true, url: "ws://127.0.0.1:18492" };
    let token = TEST_TOKEN;
    const bridge = createAgentBridge({
      getConfig: async () => config,
      getToken: async () => token,
      hasPermission: async () => true
    });
    await bridge.sync();
    const first = FakeWebSocket.instances[0];
    await openAndAuthenticate(first, token);

    config.url = "ws://localhost:19001";
    await bridge.sync();

    expect(first.readyState).toBe(FakeWebSocket.CLOSED);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(FakeWebSocket.instances[1].url).toBe("ws://127.0.0.1:19001");

    await openAndAuthenticate(FakeWebSocket.instances[1], token);
    config.url = "ws://[::1]:19001";
    await bridge.sync();
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(FakeWebSocket.instances[1].readyState).toBe(FakeWebSocket.OPEN);

    token = "b".repeat(64);
    await bridge.sync();
    expect(FakeWebSocket.instances[1].readyState).toBe(FakeWebSocket.CLOSED);
    expect(FakeWebSocket.instances).toHaveLength(3);
  });

  it("地址测试独立完成双向握手探测并在结束后关闭临时连接", async () => {
    const probing = testAgentBridgeConnection("ws://127.0.0.1:19002", { hasPermission: async () => true });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const socket = FakeWebSocket.instances[0];
    await openAndAuthenticate(socket);

    expect(await probing).toBe(true);
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);

    const probingLocalhost = testAgentBridgeConnection("ws://localhost:19003", { hasPermission: async () => true });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    await openAndAuthenticate(FakeWebSocket.instances[1]);
    expect(await probingLocalhost).toBe(true);
    expect(FakeWebSocket.instances[1].url).toBe("ws://127.0.0.1:19003");

    const probingIpv6 = testAgentBridgeConnection("ws://[::1]:19004", { hasPermission: async () => true });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(3));
    await openAndAuthenticate(FakeWebSocket.instances[2]);
    expect(await probingIpv6).toBe(true);
    expect(FakeWebSocket.instances[2].url).toBe("ws://127.0.0.1:19004");

    const probingBadAck = testAgentBridgeConnection("ws://127.0.0.1:19005", { hasPermission: async () => true });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(4));
    FakeWebSocket.instances[3].open();
    await vi.waitFor(() => expect(FakeWebSocket.instances[3].sent).toHaveLength(1));
    FakeWebSocket.instances[3].receive(JSON.stringify({ type: "hello-ack", nonce: "wrong", hmac: "0".repeat(64) }));
    expect(await probingBadAck).toBe(false);
    expect(FakeWebSocket.instances[3].readyState).toBe(FakeWebSocket.CLOSED);

    expect(await testAgentBridgeConnection("https://example.com", { hasPermission: async () => true })).toBe(false);
    expect(FakeWebSocket.instances).toHaveLength(4);
  });

  it("回环地址解析与校验统一归一 localhost 和 [::1] 并拒绝非法地址", () => {
    expect(parseAgentBridgeUrl("ws://localhost:19000")).toBe("ws://127.0.0.1:19000");
    expect(parseAgentBridgeUrl("ws://localhost:19000/")).toBe("ws://127.0.0.1:19000");
    expect(parseAgentBridgeUrl("WS://LOCALHOST:19000")).toBe("ws://127.0.0.1:19000");
    expect(parseAgentBridgeUrl("ws://[::1]:19000")).toBe("ws://127.0.0.1:19000");
    expect(parseAgentBridgeUrl("ws://[0:0:0:0:0:0:0:1]:19000/")).toBe("ws://127.0.0.1:19000");
    expect(normalizeAgentBridgeUrl("ws://[::1]:19500")).toBe("ws://127.0.0.1:19500");

    expect(parseAgentBridgeUrl("ws://example.com:19000")).toBeNull();
    expect(parseAgentBridgeUrl("ws://192.168.1.10:19000")).toBeNull();
    expect(parseAgentBridgeUrl("wss://localhost:19000")).toBeNull();
    expect(parseAgentBridgeUrl("http://127.0.0.1:19000")).toBeNull();
    expect(parseAgentBridgeUrl("ws://localhost")).toBeNull();
    expect(parseAgentBridgeUrl("ws://[::1]")).toBeNull();
    expect(parseAgentBridgeUrl("ws://127.0.0.1")).toBeNull();
    expect(parseAgentBridgeUrl("ws://127.0.0.1:0")).toBeNull();
    expect(parseAgentBridgeUrl("ws://127.0.0.1:19000/ws")).toBeNull();
    expect(normalizeAgentBridgeUrl("ws://example.com:19000")).toBe("ws://127.0.0.1:18492");
  });

  it("开关关闭时默认不建立连接也不轮询；单次连接失败后不安排后台重连", async () => {
    vi.useFakeTimers();
    try {
      const bridge = createAgentBridge({
        getConfig: async () => ({ enabled: false, url: "ws://127.0.0.1:18492" }),
        hasPermission: async () => true
      });
      await bridge.sync();
      expect(FakeWebSocket.instances).toHaveLength(0);

      const connecting = bridge.connect();
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
      FakeWebSocket.instances[0].close();

      expect(await connecting).toEqual({ connected: false });
      await vi.advanceTimersByTimeAsync(5000);
      expect(FakeWebSocket.instances).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("开启连接但 Daemon 未运行时，单次唤醒按退避重试并在达上限后静默交由定时唤醒", async () => {
    vi.useFakeTimers();
    const alarms = {
      create: vi.fn(),
      clear: vi.fn()
    };
    vi.stubGlobal("chrome", { ...globalThis.chrome, alarms });
    try {
      const bridge = createAgentBridge({
        getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:18492" }),
        hasPermission: async () => true
      });
      await bridge.sync();
      expect(alarms.create).toHaveBeenCalledTimes(1);
      expect(alarms.create).toHaveBeenCalledWith(AGENT_BRIDGE_ALARM, { periodInMinutes: 0.5 });
      expect(FakeWebSocket.instances).toHaveLength(1);

      FakeWebSocket.instances[0].close();
      await vi.advanceTimersByTimeAsync(999);
      expect(FakeWebSocket.instances).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeWebSocket.instances).toHaveLength(2);

      FakeWebSocket.instances[1].close();
      await vi.advanceTimersByTimeAsync(1999);
      expect(FakeWebSocket.instances).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeWebSocket.instances).toHaveLength(3);

      FakeWebSocket.instances[2].close();
      await vi.advanceTimersByTimeAsync(3999);
      expect(FakeWebSocket.instances).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeWebSocket.instances).toHaveLength(4);

      FakeWebSocket.instances[3].close();
      await vi.advanceTimersByTimeAsync(7999);
      expect(FakeWebSocket.instances).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(FakeWebSocket.instances).toHaveLength(5);

      FakeWebSocket.instances[4].close();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeWebSocket.instances).toHaveLength(5);
      expect(alarms.create).toHaveBeenCalledTimes(1);

      await bridge.sync();
      expect(FakeWebSocket.instances).toHaveLength(6);
    } finally {
      vi.useRealTimers();
    }
  });

  it("重连并验签成功后重置退避计数；关闭开关时立即停止连接并清除定时唤醒", async () => {
    vi.useFakeTimers();
    const alarms = {
      create: vi.fn(),
      clear: vi.fn()
    };
    vi.stubGlobal("chrome", { ...globalThis.chrome, alarms });
    try {
      const config = { enabled: true, url: "ws://127.0.0.1:18492" };
      const bridge = createAgentBridge({
        getConfig: async () => config,
        hasPermission: async () => true
      });
      await bridge.sync();

      FakeWebSocket.instances[0].close();
      await vi.advanceTimersByTimeAsync(1000);
      FakeWebSocket.instances[1].close();
      await vi.advanceTimersByTimeAsync(2000);
      expect(FakeWebSocket.instances).toHaveLength(3);
      await openAndAuthenticate(FakeWebSocket.instances[2]);
      await vi.waitFor(() => expect(bridge.getStatus().connected).toBe(true));

      FakeWebSocket.instances[2].close();
      await vi.advanceTimersByTimeAsync(1000);
      expect(FakeWebSocket.instances).toHaveLength(4);
      await openAndAuthenticate(FakeWebSocket.instances[3]);

      config.enabled = false;
      await bridge.sync();
      expect(FakeWebSocket.instances[3].readyState).toBe(FakeWebSocket.CLOSED);
      expect(bridge.getStatus().connected).toBe(false);
      expect(alarms.clear).toHaveBeenCalledWith(AGENT_BRIDGE_ALARM);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(FakeWebSocket.instances).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it("只有显式订阅的转写回传进度，进度与终态沿用原请求 ID", async () => {
    const bridge = createAgentBridge({
      getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:18492" }),
      hasPermission: async () => true
    });
    await bridge.sync();
    const ws = FakeWebSocket.instances[0];
    await openAndAuthenticate(ws);
    await vi.waitFor(() => expect(bridge.getStatus().connected).toBe(true));
    const base = { type: "request", command: "transcribe" };
    const target = { tabId: -1 };
    ws.receive(JSON.stringify({ ...base, id: "tracked", options: { ...target, trackProgress: true } }));
    await vi.waitFor(() => expect(ws.sent).toHaveLength(3));
    expect(JSON.parse(ws.sent[1])).toEqual({ type: "progress", id: "tracked", progress: { stage: "preparing" } });
    expect(JSON.parse(ws.sent[2])).toMatchObject({ type: "response", id: "tracked", ok: false, error_code: "INVALID_URL" });
    ws.receive(JSON.stringify({ ...base, id: "sync", options: target }));
    await vi.waitFor(() => expect(ws.sent).toHaveLength(4));
    expect(JSON.parse(ws.sent[3])).toMatchObject({ type: "response", id: "sync", ok: false, error_code: "INVALID_URL" });
  });

  it("绑定请求按内层转写选项回传进度，账号探测失败时仍可定位 YouTube", async ({ onTestFinished }) => {
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("网络异常"));
    onTestFinished(() => network.mockRestore());
    const bridge = createAgentBridge({
      getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:18492" }),
      hasPermission: async () => true
    });
    await bridge.sync();
    const ws = FakeWebSocket.instances[0];
    await openAndAuthenticate(ws);
    await vi.waitFor(() => expect(bridge.getStatus().connected).toBe(true));
    ws.receive(JSON.stringify({ type: "request", id: "identity", command: "remote-identity" }));
    await vi.waitFor(() => expect(ws.sent).toHaveLength(2));
    const identity = JSON.parse(ws.sent[1]);
    expect(identity).toMatchObject({ ok: true, result: { mid: null, uname: "" } });
    const binding = { instanceId: identity.result.instanceId, mid: 12345 };
    const options = {
      command: "transcribe", bvid: "https://www.youtube.com/watch?v=abc_def-123", trackProgress: true,
      remote: { allowPrivate: false, allowTranscribe: true }
    };
    ws.receive(JSON.stringify({
      type: "request", id: "bound", command: "bound-request", options: { binding, command: "remote-video", options }
    }));
    await vi.waitFor(() => expect(ws.sent).toHaveLength(4));
    expect(JSON.parse(ws.sent[2])).toEqual({ type: "progress", id: "bound", progress: { stage: "preparing" } });
    expect(JSON.parse(ws.sent[3])).toMatchObject({ ok: false, id: "bound", error_code: "INVALID_URL" });
  });

  it("鉴权通过后收到 request 线消息才委托 router.execute 并回传成功或失败响应", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ tabs: [] })
      .mockRejectedValueOnce(new Error("命令执行失败"))
      .mockRejectedValueOnce(
        createBridgeError("该视频没有可用字幕", "NO_SUBTITLE", {
          repair_hint: "调用 biliscript_transcribe 按需转写"
        })
      );

    const bridge = createAgentBridge({
      getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:18492" }),
      hasPermission: async () => true,
      router: { execute }
    });
    await bridge.sync();
    const ws = FakeWebSocket.instances[0];
    await openAndAuthenticate(ws);
    await vi.waitFor(() => expect(bridge.getStatus().connected).toBe(true));

    ws.receive("{not-json");
    ws.receive("null");
    ws.receive("123");
    ws.receive("[]");
    ws.receive(JSON.stringify({ type: "ping" }));
    ws.receive(JSON.stringify({ type: "request", id: "req-missing-cmd" }));
    ws.receive(JSON.stringify({ type: "request", id: "req-bad-cmd", command: 123 }));
    ws.receive(JSON.stringify({ type: "request", id: "req-empty-cmd", command: "" }));
    ws.receive(
      JSON.stringify({
        type: "request",
        id: "req-1",
        command: "tabs",
        options: { tabId: 3 },
        traceId: "trace-v2"
      })
    );
    ws.receive(JSON.stringify({ type: "request", id: "req-2", command: "bad" }));
    ws.receive(JSON.stringify({ type: "request", id: "req-3", command: "subtitles" }));

    await vi.waitFor(() => expect(ws.sent).toHaveLength(4));
    expect(execute).toHaveBeenNthCalledWith(1, "tabs", { tabId: 3 });
    expect(execute).toHaveBeenNthCalledWith(2, "bad", undefined);
    expect(execute).toHaveBeenNthCalledWith(3, "subtitles", undefined);
    expect(JSON.parse(ws.sent[1])).toEqual({ type: "response", id: "req-1", ok: true, result: { tabs: [] } });
    expect(JSON.parse(ws.sent[2])).toMatchObject({
      type: "response",
      id: "req-2",
      ok: false,
      error: "命令执行失败",
      error_code: "INTERNAL_ERROR",
      retryable: false
    });
    expect(JSON.parse(ws.sent[3])).toEqual({
      type: "response",
      id: "req-3",
      ok: false,
      error: "该视频没有可用字幕",
      error_code: "NO_SUBTITLE",
      retryable: false,
      repair_hint: "调用 biliscript_transcribe 按需转写"
    });
  });

  it("未配对时后台同步不静默轮询；主动连接收到 auth-required 后返回 needsPairing", async () => {
    const bridge = createAgentBridge({
      getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:19020" }),
      getToken: async () => null,
      hasPermission: async () => true
    });

    await bridge.sync();
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(bridge.getStatus()).toMatchObject({ connected: false, needsPairing: true });

    const connecting = bridge.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const probeWs = FakeWebSocket.instances[0];
    probeWs.open();
    await vi.waitFor(() => expect(probeWs.sent).toHaveLength(1));
    expect(JSON.parse(probeWs.sent[0])).toEqual({ type: "pair-probe", role: "extension", version: 1 });
    probeWs.receive(JSON.stringify({ type: "auth-required", reason: "unpaired", pairingWindowOpen: true }));

    expect(await connecting).toEqual({
      connected: false,
      needsPairing: true,
      pairingWindowOpen: true
    });

    const outdatedProbe = bridge.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const outdatedWs = FakeWebSocket.instances[1];
    outdatedWs.open();
    await vi.waitFor(() => expect(outdatedWs.sent).toHaveLength(1));
    outdatedWs.close();
    expect(await outdatedProbe).toEqual({
      connected: false,
      bridgeOutdated: true
    });
  });

  it("4 位配对码通过 ECDH 加密交换持久化凭据并立刻建连，伪造 serverProof 时拒绝保存凭据", async () => {
    const serverToken = "c".repeat(64);
    let storedToken: string | null = null;
    const config = { enabled: false, url: "ws://127.0.0.1:19021" };
    let bridgeRef: ReturnType<typeof createAgentBridge> | null = null;
    const saveToken = vi.fn(async (token: string) => {
      storedToken = token;
      void bridgeRef?.sync();
      return token;
    });
    const bridge = createAgentBridge({
      getConfig: async () => config,
      getToken: async () => storedToken,
      saveToken,
      onPaired: async () => {
        config.enabled = true;
      },
      hasPermission: async () => true
    });
    bridgeRef = bridge;

    const fromHex = (hex: string): Uint8Array => {
      const out = new Uint8Array(hex.length / 2);
      for (let i = 0; i < out.length; i += 1) {
        out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      }
      return out;
    };

    const forgedPair = pairAgentBridge("ws://127.0.0.1:19021", "4829", {
      saveToken,
      hasPermission: async () => true
    });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    const forgedWs = FakeWebSocket.instances[0];
    forgedWs.open();
    await vi.waitFor(() => expect(forgedWs.sent).toHaveLength(1));
    const forgedStart = JSON.parse(forgedWs.sent[0]) as { clientPub: string; clientNonce: string };
    const forgedServerKeys = createPairingKeyPair();
    const forgedServerNonce = "1".repeat(64);
    const forgedShared = forgedServerKeys.ecdh.computeSecret(fromHex(forgedStart.clientPub));
    const { encKey: forgedEncKey } = derivePairingKeys(forgedShared, forgedStart.clientNonce, forgedServerNonce, "4829");
    forgedWs.receive(JSON.stringify({
      type: "pair-challenge",
      serverPub: forgedServerKeys.publicKeyHex,
      serverNonce: forgedServerNonce
    }));
    await vi.waitFor(() => expect(forgedWs.sent).toHaveLength(2));
    const forgedEncrypted = encryptPairedAgentToken(forgedEncKey, serverToken, forgedStart.clientNonce, forgedServerNonce);
    forgedWs.receive(JSON.stringify({
      type: "pair-complete",
      serverProof: "0".repeat(64),
      iv: forgedEncrypted.iv,
      ciphertext: forgedEncrypted.ciphertext
    }));
    expect(await forgedPair).toMatchObject({ connected: false, reason: "verification-failed" });
    expect(saveToken).not.toHaveBeenCalled();

    const pairing = bridge.pair("4829");
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    const pairWs = FakeWebSocket.instances[1];
    pairWs.open();
    await vi.waitFor(() => expect(pairWs.sent).toHaveLength(1));
    const pairStart = JSON.parse(pairWs.sent[0]) as { clientPub: string; clientNonce: string };
    const serverKeys = createPairingKeyPair();
    const serverNonce = "2".repeat(64);
    const shared = serverKeys.ecdh.computeSecret(fromHex(pairStart.clientPub));
    const { macKey, encKey } = derivePairingKeys(shared, pairStart.clientNonce, serverNonce, "4829");
    pairWs.receive(JSON.stringify({
      type: "pair-challenge",
      serverPub: serverKeys.publicKeyHex,
      serverNonce
    }));
    await vi.waitFor(() => expect(pairWs.sent).toHaveLength(2));
    const encrypted = encryptPairedAgentToken(encKey, serverToken, pairStart.clientNonce, serverNonce);
    const serverProof = computePairingServerProof(macKey, pairStart.clientNonce, serverNonce);
    pairWs.receive(JSON.stringify({
      type: "pair-complete",
      serverProof,
      iv: encrypted.iv,
      ciphertext: encrypted.ciphertext
    }));

    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(3));
    await openAndAuthenticate(FakeWebSocket.instances[2], serverToken);
    expect(await pairing).toEqual({ connected: true });
    expect(storedToken).toBe(serverToken);
    expect(bridge.getStatus().connected).toBe(true);
  });

  it("probeAgentBridgeConnection 统一返回配对需求、旧版 Bridge 与握手超时结果并清理临时连接", async () => {
    const probeUnpaired = probeAgentBridgeConnection("ws://127.0.0.1:19030", {
      getToken: async () => null,
      hasPermission: async () => true
    });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    FakeWebSocket.instances[0].open();
    await vi.waitFor(() => expect(FakeWebSocket.instances[0].sent).toHaveLength(1));
    expect(JSON.parse(FakeWebSocket.instances[0].sent[0])).toEqual({
      type: "pair-probe",
      role: "extension",
      version: 1
    });
    FakeWebSocket.instances[0].receive(
      JSON.stringify({ type: "auth-required", reason: "unpaired", pairingWindowOpen: true })
    );
    expect(await probeUnpaired).toEqual({
      connected: false,
      needsPairing: true,
      pairingWindowOpen: true
    });
    expect(FakeWebSocket.instances[0].readyState).toBe(FakeWebSocket.CLOSED);

    const probeStaleToken = probeAgentBridgeConnection("ws://127.0.0.1:19031", {
      hasPermission: async () => true
    });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    FakeWebSocket.instances[1].open();
    await vi.waitFor(() => expect(FakeWebSocket.instances[1].sent).toHaveLength(1));
    FakeWebSocket.instances[1].receive(
      JSON.stringify({ type: "auth-required", reason: "invalid-token", pairingWindowOpen: false })
    );
    expect(await probeStaleToken).toEqual({
      connected: false,
      needsPairing: true,
      pairingWindowOpen: false
    });
    expect(FakeWebSocket.instances[1].readyState).toBe(FakeWebSocket.CLOSED);

    const probeOutdated = probeAgentBridgeConnection("ws://127.0.0.1:19032", {
      hasPermission: async () => true
    });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(3));
    FakeWebSocket.instances[2].open();
    await vi.waitFor(() => expect(FakeWebSocket.instances[2].sent).toHaveLength(1));
    FakeWebSocket.instances[2].close();
    expect(await probeOutdated).toEqual({
      connected: false,
      bridgeOutdated: true
    });

    vi.useFakeTimers();
    try {
      const probeTimeout = probeAgentBridgeConnection("ws://127.0.0.1:19033", {
        hasPermission: async () => true
      });
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(4));
      await vi.advanceTimersByTimeAsync(3000);
      expect(await probeTimeout).toEqual({ connected: false });
      expect(FakeWebSocket.instances[3].readyState).toBe(FakeWebSocket.CLOSED);
    } finally {
      vi.useRealTimers();
    }
  });

  it("持久连接持有过期凭据收到 auth-required 后标记需配对并停止后台退避重连", async () => {
    vi.useFakeTimers();
    try {
      const bridge = createAgentBridge({
        getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:19034" }),
        hasPermission: async () => true
      });
      const connecting = bridge.connect();
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
      const ws = FakeWebSocket.instances[0];
      ws.open();
      await vi.waitFor(() => expect(ws.sent).toHaveLength(1));
      ws.receive(JSON.stringify({ type: "auth-required", reason: "invalid-token", pairingWindowOpen: true }));

      expect(await connecting).toEqual({
        connected: false,
        needsPairing: true,
        pairingWindowOpen: true
      });
      expect(bridge.getStatus()).toEqual({
        connected: false,
        needsPairing: true,
        pairingWindowOpen: true
      });
      expect(ws.readyState).toBe(FakeWebSocket.CLOSED);

      await vi.advanceTimersByTimeAsync(30_000);
      expect(FakeWebSocket.instances).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("pairAgentBridge 透传配对码错误、窗口过期、权限拒绝与超时结果", async () => {
    expect(await pairAgentBridge("ws://127.0.0.1:19035", "12", { hasPermission: async () => true })).toEqual({
      connected: false,
      reason: "invalid-code",
      error: "请输入 4 位数字配对码"
    });
    expect(await pairAgentBridge("ws://127.0.0.1:19035", "1234", { hasPermission: async () => false })).toEqual({
      connected: false,
      reason: "permission-denied",
      error: "尚未授予本地连接权限"
    });
    expect(FakeWebSocket.instances).toHaveLength(0);

    const invalidCodePair = pairAgentBridge("ws://127.0.0.1:19035", "1234", {
      hasPermission: async () => true
    });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    FakeWebSocket.instances[0].open();
    await vi.waitFor(() => expect(FakeWebSocket.instances[0].sent).toHaveLength(1));
    FakeWebSocket.instances[0].receive(
      JSON.stringify({ type: "pair-error", reason: "invalid-code", attemptsLeft: 2 })
    );
    expect(await invalidCodePair).toEqual({
      connected: false,
      reason: "invalid-code",
      attemptsLeft: 2,
      error: "配对码不正确，还剩 2 次机会"
    });
    expect(FakeWebSocket.instances[0].readyState).toBe(FakeWebSocket.CLOSED);

    const expiredPair = pairAgentBridge("ws://127.0.0.1:19035", "1234", {
      hasPermission: async () => true
    });
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
    FakeWebSocket.instances[1].open();
    await vi.waitFor(() => expect(FakeWebSocket.instances[1].sent).toHaveLength(1));
    FakeWebSocket.instances[1].receive(JSON.stringify({ type: "pair-error", reason: "expired" }));
    expect(await expiredPair).toEqual({
      connected: false,
      reason: "expired",
      error: "配对码已过期，请在客户端或终端重新获取"
    });

    vi.useFakeTimers();
    try {
      const timedOutPair = pairAgentBridge("ws://127.0.0.1:19035", "1234", {
        hasPermission: async () => true
      });
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(3));
      await vi.advanceTimersByTimeAsync(8000);
      expect(await timedOutPair).toEqual({
        connected: false,
        reason: "unreachable",
        error: "无法连接本地 Bridge，请确认服务已启动"
      });
      expect(FakeWebSocket.instances[2].readyState).toBe(FakeWebSocket.CLOSED);
    } finally {
      vi.useRealTimers();
    }
  });

  it("hello-ack 缺少或协议版本过低时判定为 bridgeOutdated 并在后续退避重连中平滑接通新版 Daemon", async () => {
    vi.useFakeTimers();
    try {
      const missingProbe = probeAgentBridgeConnection("ws://127.0.0.1:19036", {
        hasPermission: async () => true
      });
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
      const missingWs = FakeWebSocket.instances[0];
      missingWs.open();
      await vi.waitFor(() => expect(missingWs.sent).toHaveLength(1));
      const missingHello = JSON.parse(missingWs.sent[0]) as { nonce: string };
      missingWs.receive(JSON.stringify({
        type: "hello-ack",
        nonce: missingHello.nonce,
        hmac: await computeAgentBridgeServerAck(TEST_TOKEN, missingHello.nonce)
      }));
      expect(await missingProbe).toEqual({ connected: false, bridgeOutdated: true });
      expect(missingWs.readyState).toBe(FakeWebSocket.CLOSED);

      const bridge = createAgentBridge({
        getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:19037" }),
        hasPermission: async () => true
      });
      const firstConnect = bridge.connect();
      await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(2));
      const oldWs = FakeWebSocket.instances[1];
      oldWs.open();
      await vi.waitFor(() => expect(oldWs.sent).toHaveLength(1));
      const oldHello = JSON.parse(oldWs.sent[0]) as { nonce: string };
      oldWs.receive(JSON.stringify({
        type: "hello-ack",
        nonce: oldHello.nonce,
        hmac: await computeAgentBridgeServerAck(TEST_TOKEN, oldHello.nonce),
        bridgeVersion: "3.1.0",
        protocolVersion: 0
      }));
      expect(await firstConnect).toEqual({
        connected: false,
        bridgeOutdated: true,
        bridgeVersion: "3.1.0",
        protocolVersion: 0
      });
      expect(bridge.getStatus()).toEqual({
        connected: false,
        bridgeOutdated: true,
        bridgeVersion: "3.1.0",
        protocolVersion: 0
      });

      await vi.advanceTimersByTimeAsync(1000);
      expect(FakeWebSocket.instances).toHaveLength(3);
      await openAndAuthenticate(FakeWebSocket.instances[2]);
      await vi.waitFor(() => expect(bridge.getStatus()).toEqual({
        connected: true,
        bridgeVersion: BILISCRIPT_VERSION,
        protocolVersion: AGENT_BRIDGE_PROTOCOL_VERSION
      }));
    } finally {
      vi.useRealTimers();
    }
  });

  it("getStatusWithDiagnostics 返回脱敏 ASR 与统一诊断项且不改变 getStatus 契约", async () => {
    const secretKey = "sk-proj-backgroundSecret1234567890";
    const bridge = createAgentBridge({
      getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:19038" }),
      hasPermission: async () => true,
      getAsrDiagnostics: async () => ({
        configured: true,
        ready: false,
        autoFallback: false,
        providerCount: 1,
        providerName: "百炼",
        hasApiKey: true,
        issue: "permission-denied",
        hint: `Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.bad; apiKey=${secretKey}; SESSDATA=secret_cookie_abc`
      })
    });
    const connectPromise = bridge.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    await openAndAuthenticate(FakeWebSocket.instances[0]);
    expect(await connectPromise).toEqual({
      connected: true,
      bridgeVersion: BILISCRIPT_VERSION,
      protocolVersion: AGENT_BRIDGE_PROTOCOL_VERSION
    });

    expect(bridge.getStatus()).toEqual({
      connected: true,
      bridgeVersion: BILISCRIPT_VERSION,
      protocolVersion: AGENT_BRIDGE_PROTOCOL_VERSION
    });

    const diagResult = await bridge.getStatusWithDiagnostics();
    expect(diagResult.connected).toBe(true);
    expect(diagResult.diagnostics.map((item) => item.id)).toEqual(["port", "daemon", "pairing", "extension", "asr"]);
    expect(diagResult.diagnostics.find((item) => item.id === "port")?.status).toBe("ok");
    expect(diagResult.diagnostics.find((item) => item.id === "daemon")?.status).toBe("ok");
    expect(diagResult.diagnostics.find((item) => item.id === "asr")?.status).toBe("warn");
    const serialized = JSON.stringify(diagResult);
    expect(serialized).not.toContain(secretKey);
    expect(serialized).not.toContain("secret_cookie_abc");
    expect(serialized).not.toContain("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.bad");
    expect(serialized).toContain("[redacted]");
  });
});
