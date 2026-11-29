import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  AGENT_BRIDGE_TOKEN_STORAGE_KEY,
  computeAgentBridgeClientProof,
  computeAgentBridgeServerAck
} from "../../extension/agent-bridge/auth.js";
import {
  createAgentBridge as createRawAgentBridge,
  testAgentBridgeConnection
} from "../../extension/agent-bridge/background.js";
import { AGENT_BRIDGE_ALARM } from "../../extension/agent-bridge/protocol.js";
import { normalizeAgentBridgeUrl, parseAgentBridgeUrl } from "../../extension/core/validators.js";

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
  expect(hello).toMatchObject({ type: "hello", role: "extension", version: 1 });
  expect(hello.nonce).toMatch(/^[a-f0-9]{64}$/);
  expect(hello.clientProof).toBe(await computeAgentBridgeClientProof(token, hello.nonce));
  const hmac = await computeAgentBridgeServerAck(token, hello.nonce);
  ws.receive(JSON.stringify({ type: "hello-ack", nonce: hello.nonce, hmac }));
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
    expect(await connecting).toBe(true);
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
    expect(await bridge.connect()).toBe(false);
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

    expect(await connecting).toBe(false);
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

      expect(await connecting).toBe(false);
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

  it("鉴权通过后收到 request 线消息才委托 router.execute 并回传成功或失败响应", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce({ tabs: [] })
      .mockRejectedValueOnce(new Error("命令执行失败"));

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
    ws.receive(JSON.stringify({ type: "request", id: "req-1", command: "tabs", options: { tabId: 3 } }));
    ws.receive(JSON.stringify({ type: "request", id: "req-2", command: "bad" }));

    await vi.waitFor(() => expect(ws.sent).toHaveLength(3));
    expect(execute).toHaveBeenNthCalledWith(1, "tabs", { tabId: 3 });
    expect(execute).toHaveBeenNthCalledWith(2, "bad", undefined);
    expect(JSON.parse(ws.sent[1])).toEqual({ type: "response", id: "req-1", ok: true, result: { tabs: [] } });
    expect(JSON.parse(ws.sent[2])).toEqual({ type: "response", id: "req-2", ok: false, error: "命令执行失败" });
  });
});
