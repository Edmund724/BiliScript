import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  AGENT_BRIDGE_TOKEN_STORAGE_KEY,
  computeAgentBridgeClientProof,
  computeAgentBridgeServerAck
} from "../../apps/extension/src/agent-bridge/auth.js";
import { createAgentBridge as createRawAgentBridge } from "../../apps/extension/src/agent-bridge/background.js";
import {
  createAgentBridgeHostClient,
  createRuntimeAgentBridgeHostClient
} from "../../apps/extension/src/agent-bridge/host-client.js";
import { AGENT_BRIDGE_PROTOCOL_VERSION } from "../../apps/extension/src/agent-bridge/protocol.js";
import { BILISCRIPT_VERSION } from "@biliscript/core/settings/version";

const TEST_TOKEN = "d".repeat(64);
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
    this.onopen?.(new Event("open"));
  }

  close(): void {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(new Event("close"));
  }

  receive(data: string): void {
    this.onmessage?.(new MessageEvent("message", { data }));
  }
}

async function authenticateSocket(ws: FakeWebSocket, capabilities = ["host-rpc-v1", "mcp-hub"]) {
  ws.open();
  await vi.waitFor(() => expect(ws.sent.length).toBeGreaterThanOrEqual(1));
  const hello = JSON.parse(ws.sent[0]) as { nonce: string; clientProof: string };
  expect(hello.clientProof).toBe(await computeAgentBridgeClientProof(TEST_TOKEN, hello.nonce));
  const hmac = await computeAgentBridgeServerAck(TEST_TOKEN, hello.nonce);
  ws.receive(JSON.stringify({
    type: "hello-ack",
    nonce: hello.nonce,
    hmac,
    capabilities,
    bridgeVersion: BILISCRIPT_VERSION,
    protocolVersion: AGENT_BRIDGE_PROTOCOL_VERSION
  }));
  await Promise.resolve();
  await Promise.resolve();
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

async function beginPublicRequest() {
  const bridge = createAgentBridge({
    getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:18492" }),
    hasPermission: async () => true
  });
  const connecting = bridge.connect();
  await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
  const ws = FakeWebSocket.instances[0];
  await authenticateSocket(ws, ["host-rpc-v1", "bili-public-json"]);
  expect(await connecting).toEqual({
    connected: true,
    bridgeVersion: BILISCRIPT_VERSION,
    protocolVersion: AGENT_BRIDGE_PROTOCOL_VERSION
  });
  ws.receive(JSON.stringify({ type: "request", command: "subtitles", id: "read", options: { bvid: "BV1xx411c7mD" } }));
  return ws;
}

async function getFrame(socket: FakeWebSocket, name: string) {
  const find = () => socket.sent.map(message => JSON.parse(message)).find(message =>
    message.type === "response" ? message.id === name : message.options?.url?.includes(name)
  );
  await vi.waitFor(() => expect(find()).toBeDefined(), { timeout: 2000 });
  return find();
}

describe("扩展端宿主机桥接 RPC 客户端", () => {
  it("配对后的字幕命令通过宿主机拉取公开元信息和字幕", async () => {
    const ws = await beginPublicRequest();
    const view = await getFrame(ws, "/x/web-interface/view");
    expect(view).toMatchObject({ command: "bili.publicJson", options: { url: "https://api.bilibili.com/x/web-interface/view?bvid=BV1xx411c7mD" } });
    const tags = await getFrame(ws, "/x/tag/archive/tags");
    ws.receive(JSON.stringify({ type: "host-response", id: tags.id, ok: true, result: { code: 0, data: [] } }));
    ws.receive(JSON.stringify({
      type: "host-response", id: view.id, ok: true,
      result: { code: 0, data: { aid: 1234, cid: 5678, title: "公开课程", duration: 20 } }
    }));
    const player = await getFrame(ws, "/x/player/wbi/v2");
    const subtitleUrl = "https://aisubtitle.hdslb.com/bfs/subtitle/" + "a".repeat(40) + ".json";
    ws.receive(JSON.stringify({
      type: "host-response", id: player.id, ok: true,
      result: { code: 0, data: { subtitle: { subtitles: [{ id_str: "cc", lan: "zh", subtitle_url: subtitleUrl }] } } }
    }));
    const subtitle = await getFrame(ws, subtitleUrl);
    ws.receive(JSON.stringify({
      type: "host-response", id: subtitle.id, ok: true,
      result: { body: [{ from: 1, to: 12, content: "公开字幕" }] }
    }));
    expect(await getFrame(ws, "read")).toMatchObject({
      ok: true, result: { video: { title: "公开课程" }, subtitle: { items: [{ content: "公开字幕" }] } }
    });
  });

  it("直连和代理都失败时通过错误信封指明如何调整代理", async () => {
    const ws = await beginPublicRequest();
    const view = await getFrame(ws, "/x/web-interface/view");
    ws.receive(JSON.stringify({
      type: "host-response", id: view.id, ok: false,
      error: "B 站直连和系统代理均失败。请检查系统代理和 BILISCRIPT_BILI_PROXY。"
    }));
    expect(await getFrame(ws, "read")).toMatchObject({
      ok: false,
      error_code: "INTERNAL_ERROR",
      repair_hint: expect.stringContaining("BILISCRIPT_BILI_PROXY")
    });
  });

  it("通过已鉴权 WebSocket 发送 host-request、接收 host-response 并识别能力列表", async () => {
    const bridge = createAgentBridge({
      getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:18492" }),
      hasPermission: async () => true
    });
    const connecting = bridge.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    await authenticateSocket(FakeWebSocket.instances[0]);
    expect(await connecting).toEqual({
    connected: true,
    bridgeVersion: BILISCRIPT_VERSION,
    protocolVersion: AGENT_BRIDGE_PROTOCOL_VERSION
  });
    expect(bridge.getHostCapabilities()).toEqual(["host-rpc-v1", "mcp-hub"]);

    const client = createAgentBridgeHostClient(bridge);
    const pending = client.fetchExternalWebPage({ url: "https://example.com", maxChars: 1200 });
    const ws = FakeWebSocket.instances[0];
    const reqFrame = JSON.parse(ws.sent[1]) as { type: string; id: string; command: string; options: unknown };
    expect(reqFrame).toMatchObject({
      type: "host-request",
      command: "web.fetch",
      options: { url: "https://example.com", maxChars: 1200 }
    });

    ws.receive(
      JSON.stringify({
        type: "host-response",
        id: reqFrame.id,
        ok: true,
        result: {
          url: "https://example.com",
          requestedUrl: "https://example.com",
          status: 200,
          contentType: "text/html",
          title: "Example",
          text: "Hello world",
          totalChars: 11,
          offset: 0,
          returnedChars: 11,
          truncated: false,
          nextOffset: null
        }
      })
    );

    await expect(pending).resolves.toMatchObject({ title: "Example", text: "Hello world" });

    const errorCall = client.callMcpTool({ serverName: "demo", toolName: "fail", arguments: {} });
    const errFrame = JSON.parse(ws.sent[2]) as { id: string };
    ws.receive(
      JSON.stringify({
        type: "host-response",
        id: errFrame.id,
        ok: false,
        error: "目标命令不存在",
        code: "UNSUPPORTED_HOST_COMMAND",
        aborted: true
      })
    );
    await expect(errorCall).rejects.toMatchObject({
      message: "目标命令不存在",
      code: "UNSUPPORTED_HOST_COMMAND",
      aborted: true
    });
  });

  it("支持 AbortSignal 发送 host-cancel 并在连接断开时清理在途请求", async () => {
    const bridge = createAgentBridge({
      getConfig: async () => ({ enabled: true, url: "ws://127.0.0.1:18492" }),
      hasPermission: async () => true
    });
    const connecting = bridge.connect();
    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1));
    await authenticateSocket(FakeWebSocket.instances[0]);
    await connecting;

    const ws = FakeWebSocket.instances[0];
    const client = createAgentBridgeHostClient(bridge);
    const controller = new AbortController();
    const cancelledCall = client.callMcpTool(
      { serverName: "demo", toolName: "slow", arguments: {} },
      { signal: controller.signal, requestId: "req-cancel-1" }
    );
    controller.abort();
    await expect(cancelledCall).rejects.toThrow("请求已取消");
    expect(JSON.parse(ws.sent[ws.sent.length - 1])).toEqual({
      type: "host-cancel",
      id: "req-cancel-1"
    });

    const inflightBeforeDrop = client.listMcpTools();
    ws.close();
    await expect(inflightBeforeDrop).rejects.toThrow("本地 Agent Bridge 连接已断开");
  });

  it("Runtime 封装客户端转发 host-request 与 abort 时的 host-cancel", async () => {
    const sentMessages: unknown[] = [];
    let resolveRpc!: (value: unknown) => void;
    const runtimeClient = createRuntimeAgentBridgeHostClient((message) => {
      sentMessages.push(message);
      const typed = message as { type?: string };
      if (typed.type === "agent-bridge-host-cancel") {
        resolveRpc({ ok: false, error: "请求已取消", aborted: true });
        return Promise.resolve({ ok: true, cancelled: true });
      }
      return new Promise((resolve) => {
        resolveRpc = resolve;
      });
    });

    const controller = new AbortController();
    const pending = runtimeClient.callMcpTool(
      { serverName: "obsidian", toolName: "append_note", arguments: { path: "a.md" } },
      { signal: controller.signal, requestId: "rt-req-1" }
    );
    controller.abort();
    await expect(pending).rejects.toThrow("请求已取消");
    expect(sentMessages).toEqual([
      {
        type: "agent-bridge-host-request",
        command: "mcp.tools.call",
        options: { serverName: "obsidian", toolName: "append_note", arguments: { path: "a.md" } },
        requestId: "rt-req-1"
      },
      {
        type: "agent-bridge-host-cancel",
        requestId: "rt-req-1"
      }
    ]);
  });
});
