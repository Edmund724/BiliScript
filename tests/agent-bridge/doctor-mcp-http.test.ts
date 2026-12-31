import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { promisify } from "node:util";
import http, { type IncomingMessage, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDoctorReport, runDoctor } from "../../agent-bridge/doctor.mjs";
import { prepareHttpConfig } from "../../agent-bridge/mcp-http-config.mjs";
import { startMcpHttpServer } from "../../agent-bridge/mcp-http.mjs";
import { createDaemon } from "../../agent-bridge/cli-entry.mjs";
import { ensureToken } from "../../agent-bridge/auth.mjs";

let dir: string;
let server: Server;
const executeDaemon = vi.fn(async () => ({}));
const publicUrl = "https://bridge.example.org";
const port = () => (server.address() as { port: number }).port;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "biliscript-doctor-http-"));
  vi.stubEnv("BILISCRIPT_AGENT_TOKEN_PATH", join(dir, "agent-token"));
  vi.stubEnv("BILISCRIPT_BRIDGE_PORT", "18492");
  vi.stubEnv("BILISCRIPT_BRIDGE_TOKEN_PATH", join(dir, "daemon-token"));
  vi.stubEnv("BILISCRIPT_MCP_SERVERS_PATH", join(dir, "servers.json"));
  executeDaemon.mockClear();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  await new Promise<void>(done => server.close(done));
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

async function diagnose(extra = {}) {
  const opts = {
    port: 18492, mcpHttp: true, mcpHttpPort: port(),
    probeHealth: async () => ({ kind: "none" as const }), ...extra
  };
  return runDoctor(opts);
}

async function start(options = {}) {
  const config = prepareHttpConfig(options);
  server = await startMcpHttpServer({ file: config.file, port: 0, executeDaemon, ...options });
  return config;
}

describe("doctor --mcp-http", () => {
  it.each(["npm/biliscript/bin/biliscript.mjs", "skills/biliscript/scripts/biliscript.mjs"])(
    "分发命令 %s 使用环境指定的独立端口并返回完整 JSON", async script => {
      const daemon = await createDaemon({ port: 0, token: ensureToken(0), exitOnIdle: false, agentToken: "a".repeat(64) });
      const daemonPort = (daemon.server.address() as { port: number }).port;
      try {
        vi.stubEnv("BILISCRIPT_BRIDGE_PORT", String(daemonPort));
        const { data } = await start();
        vi.stubEnv("BILISCRIPT_MCP_HTTP_PORT", String(port()));
        const { stdout, stderr } = await promisify(execFile)(process.execPath,
          [script, "doctor", "--mcp-http", "--json", "--port", String(daemonPort)]);
        expect(Object.values(data).some(value => (stdout + stderr).includes(value))).toBe(false);
        expect(JSON.parse(stdout)).toMatchObject({
          ok: true, port: daemonPort,
          checks: expect.arrayContaining([
            expect.objectContaining({ id: "daemon", status: "ok" }),
            expect.objectContaining({ id: "mcp-http-tools", status: "ok" })
          ])
        });
        expect(executeDaemon).not.toHaveBeenCalled();
      } finally {
        await daemon.close();
      }
    }
  );

  it("HTTP 服务指向另一个 Daemon 端口时，不能将本机检查误报为接入成功", async () => {
    vi.stubEnv("BILISCRIPT_BRIDGE_PORT", "19561");
    await start();
    const report = await diagnose();
    expect(report.ok).toBe(false);
    expect(report.checks).toContainEqual(expect.objectContaining({
      id: "mcp-http-tools", status: "error", summary: expect.stringContaining("19561")
    }));
    expect(executeDaemon).not.toHaveBeenCalled();
  });

  it("真实握手并发现默认六个工具，配置不变且不调用 Daemon", async () => {
    const { file, data } = await start();
    const before = readFileSync(file, "utf8");
    const report = await diagnose();
    expect(report.checks.filter(c => c.id.startsWith("mcp-http"))).toMatchObject([
      { id: "mcp-http-config", status: "ok" },
      { id: "mcp-http-discovery", status: "ok" },
      { id: "mcp-http-auth", status: "ok" },
      { id: "mcp-http-tools", status: "ok", details: {
        toolCount: 6, allowPrivate: false, allowTranscribe: false, allowStatic: false, extraRedirects: 0
      } },
      { id: "mcp-http-public", status: "skip" }
    ]);
    const output = JSON.stringify(report) + formatDoctorReport(report);
    expect(output).toContain("远程 MCP HTTP");
    expect(Object.values(data).some(value => output.includes(value))).toBe(false);
    expect(readFileSync(file, "utf8") === before).toBe(true);
    expect(executeDaemon).not.toHaveBeenCalled();
  });

  it("提示额外权限、回调数量，诊断凭据不能读取真实视频或片单", async () => {
    const { data } = await start({ allowPrivate: true, allowTranscribe: true, allowStaticBearer: true,
      bindInstance: "a".repeat(32), bindMid: 0,
      redirectUris: ["https://app.example.org/cb?account=private-account"] });
    let authorization = "";
    server.on("request", (req: IncomingMessage) => {
      authorization ||= String(req.headers.authorization ?? "");
    });
    const report = await diagnose();
    expect(report.checks.find(c => c.id === "mcp-http-tools")).toMatchObject({
      status: "warn", details: { toolCount: 10, allowPrivate: true, allowTranscribe: true, allowStatic: true, extraRedirects: 1 }
    });
    expect(JSON.stringify(report)).not.toContain("private-account");
    expect(authorization.length).toBeGreaterThan(0);
    const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "biliscript_tabs", arguments: {} } };
    const post = (input: unknown, extra = {}) => fetch("http://127.0.0.1:" + port() + "/mcp", {
      method: "POST", headers: { authorization, "content-type": "application/json", ...extra }, body: JSON.stringify(input)
    });
    expect((await post(call)).status).toBe(401);
    expect((await post([call])).status).toBe(401);
    expect((await post({ ...call, id: undefined })).status).toBe(401);
    const list = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    expect((await post(list, { "x-forwarded-host": "example.org" })).status).toBe(401);
    const regular = await post(list, { authorization: "Bearer " + data.static_bearer });
    expect(regular.status).toBe(200);
    expect(regular.headers.has("x-biliscript-static")).toBe(false);
    expect(regular.headers.has("x-biliscript-redirects")).toBe(false);
    expect(regular.headers.has("x-biliscript-daemon-port")).toBe(false);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 16000);
    expect((await post(list)).status).toBe(401);
    expect(executeDaemon).not.toHaveBeenCalled();
  });

  it("从未启动时不创建凭据，不跟随冒充服务的跳转或回显响应", async () => {
    let calls = 0;
    server = http.createServer((_req, res) => {
      calls++;
      res.writeHead(302, { Location: "/private-marker" });
      res.end("private-marker");
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const report = await diagnose();
    expect(report.checks.find(c => c.id === "mcp-http-config")?.status).toBe("error");
    expect(existsSync(join(dir, "mcp-http.json"))).toBe(false);
    expect(calls).toBe(0);
    prepareHttpConfig({});
    const other = await diagnose();
    expect(other.checks.find(c => c.id === "mcp-http-discovery")?.status).toBe("error");
    expect(JSON.stringify(other)).not.toContain("private-marker");
    expect(calls).toBe(1);
  });

  it("公网检查固定已校验的地址，只发无凭据的元数据请求", async () => {
    await start({ publicUrl });
    const rawRequest = vi.fn(async (_resolved: unknown, _options: { headers: object }) => ({
      status: 200, body: JSON.stringify({ resource: publicUrl + "/mcp", authorization_servers: [publicUrl] })
    }));
    const report = await diagnose({ mcpHttpNetwork: {
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }], rawRequest
    } });
    expect(report.checks.find(c => c.id === "mcp-http-public")?.status).toBe("ok");
    expect(rawRequest).toHaveBeenCalledTimes(1);
    expect(rawRequest.mock.calls[0]?.[0]).toMatchObject({ address: "93.184.216.34", hostname: "bridge.example.org" });
    expect(rawRequest.mock.calls[0]?.[1].headers).toEqual({ accept: "application/json" });
    const blocked = await diagnose({ mcpHttpNetwork: {
      dnsLookup: async () => [{ address: "127.0.0.1", family: 4 }], rawRequest
    } });
    expect(blocked.checks.find(c => c.id === "mcp-http-public")?.status).toBe("warn");
    expect(rawRequest).toHaveBeenCalledTimes(1);
  });

  it.each([
    [302, ""],
    [200, "<html>login page</html>"],
    [200, JSON.stringify({ resource: "https://wrong.example.org/mcp", authorization_servers: [publicUrl] })]
  ] as const)("拒绝公网重定向、登录页或错误来源 %i %s", async (status, body) => {
    await start({ publicUrl });
    const rawRequest = vi.fn(async () => ({ status, body, redirectLocation: "https://private-marker.example" }));
    const report = await diagnose({ mcpHttpNetwork: {
      dnsLookup: async () => [{ address: "93.184.216.34", family: 4 }], rawRequest
    } });
    expect(report.checks.find(c => c.id === "mcp-http-public")?.status).toBe("error");
    expect(JSON.stringify(report)).not.toContain("private-marker");
    expect(rawRequest).toHaveBeenCalledTimes(1);
  });
});
