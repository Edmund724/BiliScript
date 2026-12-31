import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { computeAgentClientProof, connectWebSocket, createDaemon, requestDaemon, type DaemonHandle } from "../../agent-bridge/cli-entry.mjs";
import { WebSocketPeer } from "../../agent-bridge/ws.mjs";

const primary = { instanceId: "a".repeat(32), mid: 42 };
const secondary = { instanceId: "b".repeat(32), mid: 42 };
const remote = { allowPrivate: true, allowTranscribe: true };
const grant = { remote, taskOwner: "1".repeat(64) };
const video = { command: "subtitles", bvid: "BV1xx411c7mD", remote };
const denied = { error_code: "AUTH_REQUIRED", retryable: false };
const missing = { error_code: "TASK_NOT_FOUND", retryable: false };
let daemon: DaemonHandle;

async function fixture() {
  const agentToken = "b".repeat(64);
  const fetch = vi.fn<typeof globalThis.fetch>();
  daemon = await createDaemon({
    port: 0, token: "a".repeat(64), agentToken, exitOnIdle: false, extensionGraceMs: 0, hostFetchImpl: fetch
  });
  const port = (daemon.server.address() as { port: number }).port;

  async function connect(binding: { instanceId: string; mid: number | null }, title = "当前", disconnect = false) {
    const peer = await connectWebSocket({
      port, protocol: "biliscript-extension-v1", origin: "chrome-extension://" + "b".repeat(32)
    });
    const nonce = "3".repeat(64);
    await new Promise<void>(resolve => {
      peer.onMessage = message => { if (message.type === "hello-ack") resolve(); };
      peer.sendJSON({ type: "hello", role: "extension", version: 1, capabilities: ["read-only-subtitles"], nonce, clientProof: computeAgentClientProof(agentToken, nonce) });
    });
    const identity = { ...binding, uname: title, browser: "Firefox", extra: "private" };
    const requests: Record<string, unknown>[] = [];
    const probes: unknown[] = [];
    const tabs = [{ tabId: 7, title }];
    const reply = (id: unknown) => peer.sendJSON({ type: "response", id, ok: true, result: { video: { title } } });
    peer.onMessage = message => {
      if (message.type !== "request") return;
      const { command, id } = message;
      if (command === "remote-identity") {
        probes.push(message.options);
        return peer.sendJSON({ type: "response", id, ok: true, result: identity });
      }
      requests.push(message);
      if (disconnect) return peer.close();
      const inner = message.options as { command?: string; options?: { trackProgress?: boolean } } | undefined;
      if (command === "tabs" || inner?.command === "tabs") return peer.sendJSON({ type: "response", id, ok: true, result: { tabs } });
      if (inner?.options?.trackProgress) {
        return peer.sendJSON({ type: "progress", id, progress: { stage: "transcribing", completed: 1, total: 2 } });
      }
      reply(id);
    };
    return { identity, requests, peer, reply, probes };
  }
  const bound = (command: string, options = {}, binding = primary) =>
    daemon.executeLocal("remote-bound", { binding, command, options });
  return { connect, bound, fetch };
}

describe("Daemon 远程实例与账号绑定", () => {
  afterEach(async () => { await daemon?.close(); });

  it("仅向本机列出绑定字段，缺少新协议的实例不能执行远程命令", async () => {
    const { connect, bound } = await fixture();
    await connect(primary);
    await connect({ ...secondary, mid: null }, "另一账号");
    const legacy = await connect({ ...secondary, instanceId: "" });
    const { instances } = await daemon.executeLocal("remote-instances");
    expect(instances).toEqual([
      { ...primary, uname: "当前", browser: "Firefox" },
      { ...secondary, mid: null, uname: "另一账号", browser: "Firefox" }
    ]);
    await expect(bound("remote-instances")).rejects.toMatchObject({ retryable: false });
    expect(legacy.requests).toEqual([]);
  });

  it("离线时不改用公开字幕，其他在线实例即使登录了相同账号也不能接管", async () => {
    const { connect, bound, fetch } = await fixture();
    await expect(daemon.executeLocal("remote-instances")).resolves.toMatchObject({ instances: [] });
    await expect(bound("remote-video", video)).rejects.toMatchObject(denied);
    const other = await connect(secondary);
    await expect(bound("remote-video", video)).rejects.toMatchObject(denied);
    expect(other.requests).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("实例探测失败时不能把请求交给同 ID 副本", async () => {
    const { connect, bound } = await fixture();
    const original = await connect(primary);
    const copy = await connect(primary);
    original.peer.onMessage = ({ id }) => original.peer.sendJSON({ type: "response", id, ok: false, error: "身份探测超时" });
    await expect(bound("remote-video", video)).rejects.toMatchObject(denied);
    expect(copy.requests).toEqual([]);
  });

  it("全体实例响应之后才重读绑定账号，任务不能沿用先返回的旧 UID", async () => {
    const { connect, bound } = await fixture();
    const own = await connect(primary);
    const { taskId } = await bound("remote-video", { ...video, ...grant, command: "transcribe", background: true });
    const other = await connect(secondary);
    const count = own.probes.length;
    other.peer.onMessage = ({ id }) => {
      void vi.waitFor(() => expect(own.probes.length).toBeGreaterThan(count)).then(() => {
        own.identity.mid = 43;
        other.peer.sendJSON({ type: "response", id, ok: true, result: secondary });
      });
    };
    await expect(bound("task-status", { taskId, ...grant })).rejects.toMatchObject(denied);
    expect(own.requests).toHaveLength(1);
  });

  it("等待到期前切换账号不返回原进度，也不允许自动重提", async () => {
    const { connect, bound } = await fixture();
    const own = await connect(primary);
    const receive = own.peer.onMessage;
    own.peer.onMessage = message => {
      receive?.(message);
      if (message.command === "bound-request") own.identity.mid = 43;
    };
    await expect(bound("remote-video", { ...video, ...grant, command: "transcribe", wait_seconds: 0.1 }))
      .rejects.toMatchObject({ error_code: "EXECUTION_UNKNOWN", retryable: false });
    expect(own.requests).toHaveLength(1);
  });

  it("拒绝 ID 冲突，即使只有一个实例匹配绑定账号", async () => {
    const { connect, bound } = await fixture();
    const a = await connect(primary);
    const b = await connect({ ...primary, mid: 43 });
    await expect(bound("remote-video", video)).rejects.toMatchObject(denied);
    expect([...a.requests, ...b.requests]).toEqual([]);
  });

  it("缺少绑定、UID 非法或视频权限缺失时拒绝派发", async () => {
    const { connect, bound } = await fixture();
    const own = await connect(primary);
    await expect(daemon.executeLocal("remote-bound", { command: "tabs" })).rejects.toMatchObject(denied);
    await expect(bound("remote-video", { ...video, bvid: "dQw4w9WgXcQ" }, { ...primary, mid: -1 })).rejects.toMatchObject(denied);
    await expect(bound("remote-video", { command: "fetch", bvid: video.bvid })).rejects.toMatchObject({ error_code: "INVALID_URL" });
    expect(own.requests).toEqual([]);
  });

  it.each([
    ["collections", {}], ["parts", {}], ["search-parts", {}], ["tabs", {}], ["remote-video", video]
  ] as const)("%s 只发往绑定实例，每次重新核对 UID", async (command, options) => {
    const { connect, bound } = await fixture();
    const other = await connect(secondary);
    const own = await connect(primary);
    await bound(command, options);
    own.identity.mid = 0;
    await expect(bound(command, options)).rejects.toMatchObject(denied);
    own.identity.mid = 43;
    await expect(bound(command, options)).rejects.toMatchObject(denied);
    own.identity.mid = null;
    await expect(bound(command, options)).rejects.toMatchObject(denied);
    expect(own.requests).toEqual([expect.objectContaining({ command: "bound-request", options: { binding: primary, command, options } })]);
    expect(other.requests).toEqual([]);
  });

  it("未登录绑定要求明确的未登录状态，只有显式 YouTube 视频可以跳过 UID 比对", async () => {
    const { connect, bound } = await fixture();
    const loggedOut = { ...primary, mid: 0 };
    const own = await connect(loggedOut);
    await bound("remote-video", video, loggedOut);
    own.identity.mid = null;
    await expect(bound("remote-video", video, loggedOut)).rejects.toMatchObject(denied);
    const youtube = { ...video, bvid: "https://youtu.be/dQw4w9WgXcQ" };
    await bound("remote-video", youtube, loggedOut);
    await expect(bound("remote-video", { ...youtube, tabId: 7 }, loggedOut)).rejects.toMatchObject(denied);
    await expect(bound("remote-video", { ...youtube, bvid: "https://youtube.com/" }, loggedOut)).rejects.toMatchObject(denied);
    expect(own.requests).toHaveLength(2);
  });

  it("本地标签页重号时只列出绑定实例，公开别名只能路由回该实例", async () => {
    const { connect, bound } = await fixture();
    const other = await connect(secondary, "私密");
    const own = await connect(primary);
    await daemon.executeLocal("tabs");
    const result = await bound("tabs");
    expect(result.tabs).toEqual([{ tabId: 100000, title: "当前" }]);
    await bound("remote-video", { command: "comments", tabId: 100000, remote });
    expect(own.requests.at(-1)).toMatchObject({ command: "bound-request", options: { options: { tabId: 7 } } });
    await expect(bound("remote-video", { command: "comments", tabId: 7, remote })).rejects.toMatchObject({ retryable: false });
    expect(other.requests).toHaveLength(1);
    expect(own.requests).toHaveLength(3);
  });

  it("后台转写的进度和结果只对原授权、原绑定和当前账号可见", async () => {
    const { connect, bound } = await fixture();
    const own = await connect(primary);
    const other = await connect(secondary);
    const { taskId } = await bound("remote-video", { ...video, ...grant, command: "transcribe", background: true });
    const query = { taskId, ...grant };
    await vi.waitFor(async () => expect(await bound("task-status", query)).toMatchObject({
      status: "running", progress: { stage: "transcribing", completed: 1, total: 2 }
    }));
    expect(own.requests[0]?.options).toEqual({
      binding: primary, command: "remote-video", options: { ...video, command: "transcribe", trackProgress: true }
    });
    own.reply(own.requests[0]?.id);
    await vi.waitFor(async () => expect(await bound("task-status", query)).toMatchObject({
      status: "done", result: { video: { title: "当前" } }
    }));
    await expect(daemon.executeLocal("task-status", query)).rejects.toMatchObject(missing);
    await expect(bound("task-status", { ...query, taskOwner: "2".repeat(64) })).rejects.toMatchObject(missing);
    await expect(bound("task-status", query, secondary)).rejects.toMatchObject(missing);
    own.identity.mid = 43;
    await expect(bound("task-status", query)).rejects.toMatchObject(denied);
    await expect(bound("task-status", query, { ...primary, mid: 43 })).rejects.toMatchObject(missing);
    expect(own.requests).toHaveLength(1);
    expect(other.requests).toEqual([]);
  });

  it("显式 YouTube 后台转写查询仍校验原绑定，允许当前 UID 改变", async () => {
    const { connect, bound } = await fixture();
    const own = await connect(primary);
    const { taskId } = await bound("remote-video", { bvid: "dQw4w9WgXcQ", ...grant, command: "transcribe", background: true });
    own.identity.mid = null;
    await expect(bound("task-status", { taskId, ...grant })).resolves.toMatchObject({ status: "running" });
    expect(own.probes).toEqual([{ profileOnly: true }, { profileOnly: true }]);
    await expect(bound("task-status", { taskId, ...grant }, { ...primary, mid: 43 })).rejects.toMatchObject(missing);
    own.reply(own.requests[0]?.id);
  });

  it("绑定实例接到可能计费的请求后断线，不向其他实例重派", async () => {
    const { connect, bound } = await fixture();
    const other = await connect(secondary);
    const own = await connect(primary, "当前", true);
    const waiting = bound("remote-video", { ...video, ...grant, command: "transcribe", wait_seconds: 10 });
    await expect(waiting).resolves.toMatchObject({ status: "failed", error_code: "EXECUTION_UNKNOWN", retryable: false });
    expect(own.requests).toHaveLength(1);
    expect(other.requests).toEqual([]);
  });
});

describe("外部 Daemon 的远程绑定与转写握手", () => {
  async function interrupted(headers: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "bridge-binding-"));
    vi.stubEnv("BILISCRIPT_BRIDGE_TOKEN_PATH", join(dir, "token"));
    const server = http.createServer();
    const requests: unknown[] = [];
    server.on("upgrade", (request, socket, head) => {
      const accept = createHash("sha1").update(request.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
      socket.write([
        "HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade",
        "Sec-WebSocket-Accept: " + accept, ...headers, "\r\n"
      ].join("\r\n"));
      const peer = new WebSocketPeer(socket, { initialData: head });
      peer.onMessage = message => {
        requests.push(message.command);
        socket.destroy();
      };
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as { port: number }).port;
    const send = (options = {}) => requestDaemon("remote-bound", { port, options: { binding: primary, command: "remote-video", options } });
    return {
      requests, send,
      async close() {
        await new Promise<void>(resolve => server.close(resolve));
        vi.unstubAllEnvs();
        rmSync(dir, { recursive: true, force: true });
      }
    };
  }

  it("未声明绑定能力时，不向旧 Daemon 发送请求", async ({ onTestFinished }) => {
    const bridge = await interrupted(["X-BiliScript-Asr-Guard: 1"]);
    onTestFinished(bridge.close);
    await expect(bridge.send(video)).rejects.toMatchObject({ reason: "missing-remote-binding" });
    expect(bridge.requests).toEqual([]);
  });

  it("绑定请求区分只读能力和后台转写能力，显式转写断线禁止重派", async ({ onTestFinished }) => {
    const bridge = await interrupted(["X-BiliScript-Remote-Binding: 1", "X-BiliScript-Asr-Guard: 1"]);
    onTestFinished(bridge.close);
    await expect(bridge.send({ ...video, command: "transcribe", background: true })).rejects.toMatchObject({ reason: "missing-asr-tasks" });
    await expect(bridge.send(video)).rejects.toMatchObject({ reason: "missing-read-only-subtitles" });
    await expect(bridge.send({ ...video, command: "transcribe" })).rejects.toMatchObject({ error_code: "EXECUTION_UNKNOWN", retryable: false });
    expect(bridge.requests).toEqual(["remote-bound"]);
  });
});
