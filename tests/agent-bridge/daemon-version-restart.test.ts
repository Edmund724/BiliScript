import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BRIDGE_PROTOCOL_VERSION,
  BRIDGE_VERSION,
  computeAgentClientProof,
  computeAgentServerAck,
  connectWebSocket,
  createDaemon,
  ensureCompatibleDaemon,
  parseBridgeVersion,
  compareBridgeVersions,
  checkDaemonVersionCompatibility,
  requestDaemon
} from "../../agent-bridge/cli-entry.mjs";
import { createAdaptiveBridgeClient } from "../../agent-bridge/client.mjs";
import { runDoctor } from "../../agent-bridge/doctor.mjs";
import { prepareHttpConfig } from "../../agent-bridge/mcp-http-config.mjs";
import { startMcpHttpServer } from "../../agent-bridge/mcp-http.mjs";
import { ensureToken } from "../../agent-bridge/auth.mjs";
import { selectRole, WebSocketPeer } from "../../agent-bridge/ws.mjs";

const CLI_ENTRY = resolve("agent-bridge/cli-entry.mjs");
const TEST_AGENT_TOKEN = "d".repeat(64);
const TEST_TOKEN = "e".repeat(64);

function randomPort() {
  return 28000 + Math.floor(Math.random() * 2000);
}

function makeTempDir(prefix: string) {
  mkdirSync(join(process.cwd(), ".scratch"), { recursive: true });
  return mkdtempSync(join(process.cwd(), ".scratch", prefix));
}

function createFakeOldBridgeServer({
  port,
  token,
  statusOverrides = {},
  supportsShutdown = true,
  shutdownDelayMs = 20,
  onRequest,
  disconnectOnce,
  asrGuard = false,
  extraHeaders = []
}: {
  port: number;
  token: string;
  statusOverrides?: Record<string, unknown>;
  supportsShutdown?: boolean;
  shutdownDelayMs?: number;
  onRequest?: (command: string, options: unknown) => void;
  disconnectOnce?: string;
  asrGuard?: boolean;
  extraHeaders?: string[];
}) {
  const receivedCommands: string[] = [];
  const sockets = new Set<import("node:net").Socket>();
  const server = http.createServer((_req, res) => {
    res.writeHead(426, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: false, error: "WebSocket upgrade required" }));
  });
  server.on("upgrade", (request, socket, head) => {
    const role = selectRole(request, socket, token);
    if (!role) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      socket.destroy();
      return;
    }
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    const key = request.headers["sec-websocket-key"];
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write([
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      `Sec-WebSocket-Protocol: ${role.protocol}`,
      ...(asrGuard ? ["X-BiliScript-Asr-Guard: 1"] : []),
      ...extraHeaders,
      "\r\n"
    ].join("\r\n"));
    const peer = new WebSocketPeer(socket, { initialData: head });
    peer.onMessage = (message: { type?: string; id?: string; command?: string; options?: unknown }) => {
      if (message?.type !== "request" || !message.id) return;
      const command = String(message.command || "");
      receivedCommands.push(command);
      onRequest?.(command, message.options);
      if (command === disconnectOnce) {
        disconnectOnce = undefined;
        socket.destroy();
        return;
      }
      if (command === "status") {
        peer.sendJSON({
          type: "response",
          id: message.id,
          ok: true,
          result: {
            ok: true,
            command: "status",
            bridgeOnline: true,
            extensionOnline: false,
            daemonPid: process.pid,
            ...statusOverrides
          }
        });
        return;
      }
      if (command === "shutdown") {
        if (!supportsShutdown) {
          peer.sendJSON({
            type: "response",
            id: message.id,
            ok: false,
            error_code: "INVALID_URL",
            retryable: false,
            error: "未知命令"
          });
          return;
        }
        peer.sendJSON({
          type: "response",
          id: message.id,
          ok: true,
          result: {
            ok: true,
            command: "shutdown",
            shuttingDown: true,
            drained: true
          }
        });
        setTimeout(() => {
          for (const item of sockets) item.destroy();
          server.close();
        }, shutdownDelayMs);
        return;
      }
      peer.sendJSON({
        type: "response",
        id: message.id,
        ok: true,
        result: { ok: true, command, legacy: true }
      });
    };
  });
  return new Promise<{
    server: http.Server;
    receivedCommands: string[];
    close: () => Promise<void>;
  }>((resolveServer, rejectServer) => {
    server.once("error", rejectServer);
    server.listen(port, "127.0.0.1", () => {
      resolveServer({
        server,
        receivedCommands,
        close: () => new Promise<void>((resolveClose) => {
          for (const item of sockets) item.destroy();
          if (!server.listening) {
            resolveClose();
            return;
          }
          server.close(() => resolveClose());
        })
      });
    });
  });
}

function runCliRaw(
  args: string[],
  env: Record<string, string | undefined>
): Promise<{ code: number; stdout: string; json: Record<string, unknown> }> {
  return new Promise((resolveRun, rejectRun) => {
    execFile(process.execPath, [CLI_ENTRY, ...args], { env }, (error, stdout, stderr) => {
      try {
        const json = JSON.parse(stdout) as Record<string, unknown>;
        const exitCode = (error as { code?: unknown } | null)?.code;
        resolveRun({
          code: typeof exitCode === "number" ? exitCode : 0,
          stdout,
          json
        });
      } catch (parseError) {
        rejectRun(new Error(`${String(parseError)}\nstdout=${stdout}\nstderr=${stderr}`));
      }
    });
  });
}

function runMcpInitialize(env: Record<string, string | undefined>): Promise<Record<string, unknown>> {
  return new Promise((resolveMcp, rejectMcp) => {
    const child = spawn(process.execPath, [CLI_ENTRY, "mcp"], { env });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      const line = stdout.split("\n").find((item) => item.trim());
      if (line) {
        child.kill();
        resolveMcp(JSON.parse(line) as Record<string, unknown>);
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", rejectMcp);
    child.once("exit", (code) => {
      if (!stdout.trim()) {
        rejectMcp(new Error(`MCP exited early code=${String(code)} stderr=${stderr}`));
      }
    });
    child.stdin.write(`${JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } }
    })}\n`);
  });
}

let cleanup = async () => {};

afterEach(async () => {
  vi.unstubAllEnvs();
  await cleanup();
  cleanup = async () => {};
});

describe("Bridge 客户端的转写重派保护", () => {
  async function interrupted(command: string, onRequest?: (command: string) => void) {
    const scratch = makeTempDir("bridge-interrupted-");
    vi.stubEnv("BILISCRIPT_BRIDGE_TOKEN_PATH", join(scratch, "token"));
    const bridge = await createFakeOldBridgeServer({
      port: 0, token: ensureToken(0), disconnectOnce: command, asrGuard: true,
      ...(onRequest ? { onRequest } : {}),
      statusOverrides: { bridgeVersion: BRIDGE_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION }
    });
    const port = (bridge.server.address() as { port: number }).port;
    const client = createAdaptiveBridgeClient({ port });
    cleanup = async () => {
      await client.close();
      await bridge.close();
      rmSync(scratch, { recursive: true, force: true });
    };
    return { port, client, calls: bridge.receivedCommands };
  }

  it("仅支持转写防重派的旧 Daemon 不会把后台转写当成同步请求", async () => {
    const { port, calls } = await interrupted("transcribe");
    await expect(requestDaemon("transcribe", { port, options: { background: true, bvid: "BV1xx411c7mD" } }))
      .rejects.toMatchObject({ retryable: false, repair_hint: expect.stringContaining("Daemon") });
    expect(calls).toEqual([]);
  });

  it("同版本旧 Daemon 不支持转写防重派时，发送前拒绝可能计费的操作，保留只读命令", async () => {
    const scratch = makeTempDir("bridge-old-dispatch-");
    vi.stubEnv("BILISCRIPT_BRIDGE_TOKEN_PATH", join(scratch, "token"));
    const bridge = await createFakeOldBridgeServer({
      port: 0, token: ensureToken(0),
      statusOverrides: { bridgeVersion: BRIDGE_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION }
    });
    const port = (bridge.server.address() as { port: number }).port;
    cleanup = async () => {
      await bridge.close();
      rmSync(scratch, { recursive: true, force: true });
    };
    const result = await runCliRaw(["transcribe", "--video", "BV1xx411c7mD", "--port", String(port)], process.env);
    expect(result).toMatchObject({
      code: 1, json: { retryable: false, repair_hint: expect.stringContaining("Daemon") }
    });
    await expect(requestDaemon("comments", { port })).resolves.toMatchObject({ command: "comments" });
    expect(bridge.receivedCommands).toEqual(["status", "comments"]);
  });

  it.each([
    [false, "防重派", []],
    [true, "异步转写", []],
    [true, "实例绑定", []],
    [true, "只读字幕", ["X-BiliScript-Asr-Tasks: 1", "X-BiliScript-Remote-Binding: 1"]]
  ] as const)("体检识别同版本旧 Daemon (asrGuard=%s) 缺少%s能力", async (asrGuard, feature, extraHeaders) => {
    const scratch = makeTempDir("doctor-old-dispatch-");
    vi.stubEnv("BILISCRIPT_BRIDGE_TOKEN_PATH", join(scratch, "token"));
    vi.stubEnv("BILISCRIPT_AGENT_TOKEN_PATH", join(scratch, "agent-token"));
    vi.stubEnv("BILISCRIPT_MCP_SERVERS_PATH", join(scratch, "servers.json"));
    const bridge = await createFakeOldBridgeServer({
      port: 0, token: ensureToken(0), asrGuard, extraHeaders: [...extraHeaders],
      statusOverrides: { bridgeVersion: BRIDGE_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION, extensionOnline: true }
    });
    const port = (bridge.server.address() as { port: number }).port;
    vi.stubEnv("BILISCRIPT_BRIDGE_PORT", String(port));
    const { file } = prepareHttpConfig({});
    const server = await startMcpHttpServer({ file, port: 0, allowTranscribe: feature !== "实例绑定", executeDaemon: vi.fn() });
    cleanup = async () => {
      await new Promise<void>(done => server.close(done));
      await bridge.close();
      rmSync(scratch, { recursive: true, force: true });
    };
    const report = await runDoctor({ port, mcpHttp: true, mcpHttpPort: (server.address() as { port: number }).port });
    expect(report.checks.find(check => check.id === "mcp-http-tools")).toMatchObject({
      status: "error", summary: expect.stringContaining(feature)
    });
    expect(report.ok).toBe(false);
    expect(bridge.receivedCommands).toEqual(["status"]);
  });

  it("CLI 已发送转写后断线，不重新启动 Daemon 并派发第二次", async () => {
    const { port, calls } = await interrupted("transcribe");
    const result = await runCliRaw(["transcribe", "--video", "BV1xx411c7mD", "--force", "--port", String(port)], process.env);
    expect(calls.filter(c => c === "transcribe")).toHaveLength(1);
    expect(result).toMatchObject({
      code: 1, json: { error_code: "EXECUTION_UNKNOWN", retryable: false, repair_hint: expect.stringContaining("转写") }
    });
  });

  it("自适应客户端不重派显式转写", async () => {
    const { client, calls } = await interrupted("transcribe");
    await expect(client.execute("transcribe", { force: true })).rejects.toMatchObject({ error_code: "EXECUTION_UNKNOWN", retryable: false });
    expect(calls.filter(c => c === "transcribe")).toHaveLength(1);
  });

  it.each([
    ["fetch", { bvid: "BV1xx411c7mD" }],
    ["subtitles", { tabId: 42 }],
    ["remote-video", { command: "subtitles", remote: { allowPrivate: false, allowTranscribe: true } }]
  ] as const)("旧 Daemon 未声明只读能力，拒绝派发 %s", async (command, options) => {
    const { client, calls } = await interrupted(command);
    await expect(client.execute(command, options)).rejects.toMatchObject({ reason: "missing-read-only-subtitles", retryable: false });
    expect(calls).not.toContain(command);
  });

  it("外部 Daemon 收到转写之后取消监听，拒绝自动重派", async () => {
    const controller = new AbortController();
    const { client, calls } = await interrupted("transcribe", command => {
      if (command === "transcribe") controller.abort();
    });
    await expect(client.execute("transcribe", { bvid: "BV1xx411c7mD" }, controller.signal))
      .rejects.toMatchObject({ error_code: "EXECUTION_UNKNOWN", retryable: false });
    expect(calls.filter(c => c === "transcribe")).toHaveLength(1);
  });

  it("未开放转写的远程读取断线仍可重试", async () => {
    const { client, calls } = await interrupted("remote-video");
    await expect(client.execute("remote-video", {
      command: "fetch", remote: { allowPrivate: false, allowTranscribe: false }, bvid: "BV1xx411c7mD"
    })).resolves.toHaveProperty("ok", true);
    expect(calls.filter(c => c === "remote-video")).toHaveLength(2);
  });
});

describe("Bridge Daemon 版本握手与平滑自愈替换", () => {
  it("version 命令、MCP initialize、status、/health 与 hello-ack 统一返回 BRIDGE_VERSION 与 BRIDGE_PROTOCOL_VERSION", async () => {
    expect(BRIDGE_VERSION).toBe("3.2.0");
    expect(BRIDGE_PROTOCOL_VERSION).toBe(1);
    expect(parseBridgeVersion("3.2.0")).toMatchObject({ major: 3, minor: 2, patch: 0 });
    expect(compareBridgeVersions("3.1.9", "3.2.0")).toBe(-1);
    expect(compareBridgeVersions("3.2.0", "3.2.0")).toBe(0);
    expect(compareBridgeVersions("3.2.1", "3.2.0")).toBe(1);
    expect(checkDaemonVersionCompatibility({ bridgeOnline: true, command: "status" })).toMatchObject({
      compatible: false,
      outdated: true,
      reason: "missing-protocol-version"
    });
    expect(checkDaemonVersionCompatibility({
      bridgeOnline: true,
      command: "status",
      bridgeVersion: "3.1.0",
      protocolVersion: BRIDGE_PROTOCOL_VERSION
    })).toMatchObject({
      compatible: false,
      outdated: true,
      reason: "version-outdated"
    });
    expect(checkDaemonVersionCompatibility({
      bridgeOnline: true,
      command: "status",
      bridgeVersion: "9.0.0",
      protocolVersion: BRIDGE_PROTOCOL_VERSION + 1
    })).toMatchObject({
      compatible: false,
      outdated: false,
      reason: "protocol-newer"
    });

    const scratch = makeTempDir("bridge-ver-");
    const port = randomPort();
    const tokenPath = join(scratch, "token");
    const handle = await createDaemon({
      port,
      token: TEST_TOKEN,
      agentToken: TEST_AGENT_TOKEN,
      exitOnIdle: false,
      idleMs: 0
    });
    writeFileSync(tokenPath, TEST_TOKEN, "utf8");
    const env = {
      ...process.env,
      BILISCRIPT_BRIDGE_PORT: String(port),
      BILISCRIPT_BRIDGE_TOKEN_PATH: tokenPath,
      BILISCRIPT_AGENT_TOKEN: TEST_AGENT_TOKEN
    };
    let extension: Awaited<ReturnType<typeof connectWebSocket>> | null = null;
    cleanup = async () => {
      extension?.close();
      await handle.close();
      rmSync(scratch, { recursive: true, force: true });
    };

    const versionRes = await runCliRaw(["--version"], env);
    expect(versionRes.code).toBe(0);
    expect(versionRes.json).toEqual({
      ok: true,
      command: "version",
      bridgeVersion: BRIDGE_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION
    });

    const versionSubRes = await runCliRaw(["version"], env);
    expect(versionSubRes.code).toBe(0);
    expect(versionSubRes.json).toEqual(versionRes.json);

    const mcpInit = await runMcpInitialize(env);
    expect((mcpInit.result as { serverInfo?: unknown }).serverInfo).toEqual({
      name: "biliscript",
      version: BRIDGE_VERSION
    });

    const health = await new Promise<Record<string, unknown>>((resolveHealth, rejectHealth) => {
      http.get(`http://127.0.0.1:${port}/health`, (res) => {
        expect(res.statusCode).toBe(200);
        let body = "";
        res.on("data", (chunk) => { body += String(chunk); });
        res.on("end", () => resolveHealth(JSON.parse(body) as Record<string, unknown>));
      }).once("error", rejectHealth);
    });
    expect(health).toEqual({
      ok: true,
      service: "biliscript-agent-bridge",
      bridgeVersion: BRIDGE_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION
    });

    const prevTokenPath = process.env.BILISCRIPT_BRIDGE_TOKEN_PATH;
    process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = tokenPath;
    try {
      const status = await requestDaemon("status", { port, timeoutMs: 1000 });
      expect(status).toMatchObject({
        ok: true,
        command: "status",
        bridgeOnline: true,
        bridgeVersion: BRIDGE_VERSION,
        protocolVersion: BRIDGE_PROTOCOL_VERSION
      });
    } finally {
      if (prevTokenPath === undefined) delete process.env.BILISCRIPT_BRIDGE_TOKEN_PATH;
      else process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = prevTokenPath;
    }

    extension = await connectWebSocket({
      port,
      protocol: "biliscript-extension-v1",
      origin: `chrome-extension://${"a".repeat(32)}`
    });
    const nonce = "5".repeat(64);
    const helloAck = await new Promise<Record<string, unknown>>((resolveAck) => {
      extension!.onMessage = (message: Record<string, unknown>) => {
        if (message.type === "hello-ack") resolveAck(message);
      };
      extension!.sendJSON({
        type: "hello",
        role: "extension",
        version: 1,
        nonce,
        clientProof: computeAgentClientProof(TEST_AGENT_TOKEN, nonce)
      });
    });
    expect(helloAck).toMatchObject({
      type: "hello-ack",
      nonce,
      hmac: computeAgentServerAck(TEST_AGENT_TOKEN, nonce),
      bridgeVersion: BRIDGE_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION
    });
  });

  it("shutdown 命令等待在途请求完成后释放端口，且拒绝未鉴权请求", async () => {
    const port = randomPort();
    let shutdownEvent: { drained: boolean; remainingRequests: number } | null = null;
    const handle = await createDaemon({
      port,
      token: TEST_TOKEN,
      agentToken: TEST_AGENT_TOKEN,
      exitOnIdle: false,
      idleMs: 0,
      shutdownGraceMs: 1500
    });
    handle.server.once("shutdown", (payload) => {
      shutdownEvent = payload;
    });
    const scratch = makeTempDir("bridge-shutdown-");
    const tokenPath = join(scratch, "token");
    writeFileSync(tokenPath, TEST_TOKEN, "utf8");
    const prevTokenPath = process.env.BILISCRIPT_BRIDGE_TOKEN_PATH;
    process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = tokenPath;

    let extension: Awaited<ReturnType<typeof connectWebSocket>> | null = null;
    cleanup = async () => {
      extension?.close();
      if (prevTokenPath === undefined) delete process.env.BILISCRIPT_BRIDGE_TOKEN_PATH;
      else process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = prevTokenPath;
      await handle.close();
      rmSync(scratch, { recursive: true, force: true });
    };

    await expect(connectWebSocket({
      port,
      protocol: `biliscript-cli-v1.${"0".repeat(64)}`,
      timeoutMs: 1000
    })).rejects.toThrow(/拒绝连接/);

    extension = await connectWebSocket({
      port,
      protocol: "biliscript-extension-v1",
      origin: `chrome-extension://${"a".repeat(32)}`
    });
    const acked = new Promise<void>((resolveAck) => {
      extension!.onMessage = (message: { type?: string }) => {
        if (message.type === "hello-ack") resolveAck();
      };
    });
    const nonce = "6".repeat(64);
    extension.sendJSON({
      type: "hello",
      role: "extension",
      version: 1,
      nonce,
      clientProof: computeAgentClientProof(TEST_AGENT_TOKEN, nonce)
    });
    await acked;

    extension.onMessage = (message: { type?: string; id?: string; command?: string }) => {
      if (message.type === "request" && message.command === "tabs") {
        setTimeout(() => {
          extension?.sendJSON({ type: "response", id: message.id, ok: true, result: { tabs: [{ tabId: 9 }] } });
        }, 120);
      }
    };

    const inFlightTabs = requestDaemon("tabs", { port, timeoutMs: 2000 });
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
    const shutdownRes = await requestDaemon("shutdown", { port, options: { graceMs: 1500 }, timeoutMs: 3000 });
    const tabsRes = await inFlightTabs;

    expect(tabsRes).toMatchObject({ ok: true, command: "tabs", tabs: [{ tabId: 9 }] });
    expect(shutdownRes).toMatchObject({
      ok: true,
      command: "shutdown",
      shuttingDown: true,
      drained: true,
      remainingRequests: 0
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    expect(shutdownEvent).toEqual({ drained: true, remainingRequests: 0 });
    expect(handle.server.listening).toBe(false);
  });

  it("新版 CLI 检测到旧版 Daemon 后平滑关闭旧进程、自动拉起新版并完成原请求", async () => {
    const scratch = makeTempDir("bridge-replace-");
    const port = randomPort();
    const tokenPath = join(scratch, "token");
    writeFileSync(tokenPath, TEST_TOKEN, "utf8");
    const oldServer = await createFakeOldBridgeServer({
      port,
      token: TEST_TOKEN,
      statusOverrides: { bridgeVersion: "3.1.0", protocolVersion: BRIDGE_PROTOCOL_VERSION }
    });
    let spawnedPid = 0;
    cleanup = async () => {
      await oldServer.close();
      if (spawnedPid) {
        try { process.kill(spawnedPid); } catch {}
      }
      rmSync(scratch, { recursive: true, force: true });
    };

    const env = {
      ...process.env,
      BILISCRIPT_BRIDGE_PORT: String(port),
      BILISCRIPT_BRIDGE_TOKEN_PATH: tokenPath,
      BILISCRIPT_AGENT_TOKEN: TEST_AGENT_TOKEN,
      BILISCRIPT_BRIDGE_IDLE_MS: "5000",
      BILISCRIPT_BRIDGE_GRACE_MS: "500"
    };

    const res = await runCliRaw(["status"], env);
    expect(res.code).toBe(0);
    expect(res.json).toMatchObject({
      ok: true,
      command: "status",
      bridgeOnline: true,
      bridgeVersion: BRIDGE_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION
    });
    spawnedPid = Number(res.json.daemonPid);
    expect(spawnedPid).toBeGreaterThan(0);
    expect(spawnedPid).not.toBe(process.pid);
    expect(oldServer.receivedCommands).toEqual(["status", "shutdown"]);
  });

  it("createAdaptiveBridgeClient 检测到缺少版本号的旧版 Daemon 时自动关闭并无缝接管为内嵌新版", async () => {
    const scratch = makeTempDir("bridge-adaptive-");
    const port = randomPort();
    const tokenPath = join(scratch, "token");
    const prevTokenPath = process.env.BILISCRIPT_BRIDGE_TOKEN_PATH;
    process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = tokenPath;
    ensureToken(port);
    const token = TEST_TOKEN;
    writeFileSync(tokenPath, token, "utf8");

    const oldServer = await createFakeOldBridgeServer({
      port,
      token,
      supportsShutdown: true
    });
    const client = createAdaptiveBridgeClient({
      port,
      graceMs: 200,
      shutdownGraceMs: 1000,
      resolveAgentToken: () => TEST_AGENT_TOKEN
    });
    cleanup = async () => {
      await client.close();
      await oldServer.close();
      if (prevTokenPath === undefined) delete process.env.BILISCRIPT_BRIDGE_TOKEN_PATH;
      else process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = prevTokenPath;
      rmSync(scratch, { recursive: true, force: true });
    };

    expect(await client.start()).toBe("external");
    const status = await client.execute("status");
    expect(status).toMatchObject({
      ok: true,
      command: "status",
      bridgeOnline: true,
      daemonPid: process.pid,
      bridgeVersion: BRIDGE_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION
    });
    expect(client.getDiagnostics().mode).toBe("embedded");
    expect(oldServer.receivedCommands).toEqual(["status", "shutdown"]);
  });

  it("非 BiliScript HTTP 服务占用端口时绝不发送 shutdown 且返回明确端口冲突错误", async () => {
    const scratch = makeTempDir("bridge-conflict-");
    const port = randomPort();
    const tokenPath = join(scratch, "token");
    writeFileSync(tokenPath, TEST_TOKEN, "utf8");
    let hitCount = 0;
    const otherServer = http.createServer((_req, res) => {
      hitCount += 1;
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("not biliscript");
    });
    await new Promise<void>((resolveListen) => otherServer.listen(port, "127.0.0.1", () => resolveListen()));
    cleanup = async () => {
      await new Promise<void>((resolveClose) => otherServer.close(() => resolveClose()));
      rmSync(scratch, { recursive: true, force: true });
    };

    const env = {
      ...process.env,
      BILISCRIPT_BRIDGE_PORT: String(port),
      BILISCRIPT_BRIDGE_TOKEN_PATH: tokenPath,
      BILISCRIPT_AGENT_TOKEN: TEST_AGENT_TOKEN
    };
    const res = await runCliRaw(["status"], env);
    expect(res.code).toBe(1);
    expect(res.json.ok).toBe(false);
    expect(String(res.json.error)).toMatch(/端口.*占用.*非 BiliScript/);
    expect(String(res.json.repair_hint)).toMatch(/BILISCRIPT_BRIDGE_PORT|--port/);
    expect(otherServer.listening).toBe(true);
    expect(hitCount).toBe(1);
  });

  it("不支持 shutdown 的已鉴权旧版子进程可通过已校验 daemonPid 平滑替换", async () => {
    const scratch = makeTempDir("bridge-legacy-pid-");
    const port = randomPort();
    const tokenPath = join(scratch, "token");
    const prevTokenPath = process.env.BILISCRIPT_BRIDGE_TOKEN_PATH;
    process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = tokenPath;
    writeFileSync(tokenPath, TEST_TOKEN, "utf8");

    const legacyScript = join(scratch, "legacy-daemon.mjs");
    writeFileSync(legacyScript, [
      `import http from "node:http";`,
      `import { createHash } from "node:crypto";`,
      `import { WebSocketPeer, selectRole } from ${JSON.stringify(pathToFileURL(resolve("agent-bridge/ws.mjs")).href)};`,
      `const token = ${JSON.stringify(TEST_TOKEN)};`,
      `const server = http.createServer((_req, res) => { res.writeHead(426); res.end(); });`,
      `server.on("upgrade", (req, socket, head) => {`,
      `  const role = selectRole(req, socket, token);`,
      `  if (!role) { socket.write("HTTP/1.1 403 Forbidden\\r\\nConnection: close\\r\\n\\r\\n"); socket.destroy(); return; }`,
      `  const key = req.headers["sec-websocket-key"];`,
      `  const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");`,
      `  socket.write("HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Accept: " + accept + "\\r\\nSec-WebSocket-Protocol: " + role.protocol + "\\r\\n\\r\\n");`,
      `  const peer = new WebSocketPeer(socket, { initialData: head });`,
      `  peer.onMessage = (msg) => {`,
      `    if (msg.type !== "request") return;`,
      `    if (msg.command === "status") { peer.sendJSON({ type: "response", id: msg.id, ok: true, result: { ok: true, command: "status", bridgeOnline: true, extensionOnline: false, daemonPid: process.pid } }); return; }`,
      `    peer.sendJSON({ type: "response", id: msg.id, ok: false, error_code: "INVALID_URL", retryable: false, error: "未知命令" });`,
      `  };`,
      `});`,
      `server.listen(${port}, "127.0.0.1", () => console.log("READY"));`
    ].join("\n"), "utf8");

    const legacyChild = spawn(process.execPath, [legacyScript], { stdio: ["ignore", "pipe", "pipe"] });
    await new Promise<void>((resolveReady, rejectReady) => {
      let buf = "";
      legacyChild.stdout.on("data", (chunk) => {
        buf += String(chunk);
        if (buf.includes("READY")) resolveReady();
      });
      legacyChild.once("exit", (code) => rejectReady(new Error(`legacy exited ${String(code)}`)));
    });

    cleanup = async () => {
      try { legacyChild.kill("SIGKILL"); } catch {}
      if (prevTokenPath === undefined) delete process.env.BILISCRIPT_BRIDGE_TOKEN_PATH;
      else process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = prevTokenPath;
      rmSync(scratch, { recursive: true, force: true });
    };

    const ensured = await ensureCompatibleDaemon({ port, graceMs: 1000 });
    expect(ensured).toMatchObject({
      action: "spawn",
      replaced: true,
      stopResult: { stopped: true, method: "legacy-sigterm" }
    });
  });

  it("运行中的 Daemon 协议版本高于客户端时拒绝降级替换", async () => {
    const scratch = makeTempDir("bridge-newer-");
    const port = randomPort();
    const tokenPath = join(scratch, "token");
    const prevTokenPath = process.env.BILISCRIPT_BRIDGE_TOKEN_PATH;
    process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = tokenPath;
    writeFileSync(tokenPath, TEST_TOKEN, "utf8");

    const newerServer = await createFakeOldBridgeServer({
      port,
      token: TEST_TOKEN,
      statusOverrides: { bridgeVersion: "9.0.0", protocolVersion: BRIDGE_PROTOCOL_VERSION + 1 }
    });
    cleanup = async () => {
      await newerServer.close();
      if (prevTokenPath === undefined) delete process.env.BILISCRIPT_BRIDGE_TOKEN_PATH;
      else process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = prevTokenPath;
      rmSync(scratch, { recursive: true, force: true });
    };

    await expect(ensureCompatibleDaemon({ port })).rejects.toThrow(/高于当前客户端/);
    expect(newerServer.receivedCommands).toEqual(["status"]);
    expect(newerServer.server.listening).toBe(true);
  });
});
