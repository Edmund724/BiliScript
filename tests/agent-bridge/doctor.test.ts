import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDoctorReport, runDoctor } from "../../agent-bridge/doctor.mjs";
import { BRIDGE_PROTOCOL_VERSION, BRIDGE_VERSION } from "../../agent-bridge/constants.mjs";

const CLI_ENTRY = path.resolve(process.cwd(), "agent-bridge/cli-entry.mjs");

function createTempDir(): string {
  return mkdtempSync(path.join(tmpdir(), "biliscript-doctor-test-"));
}

function getUnusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = http.createServer();
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("no port")));
        return;
      }
      const port = addr.port;
      server.close(() => resolve(port));
    });
    server.on("error", reject);
  });
}

describe("agent-bridge doctor 诊断", () => {
  let tempDir: string;
  const origEnv = { ...process.env };

  beforeEach(() => {
    tempDir = createTempDir();
    delete process.env.BILISCRIPT_AGENT_TOKEN;
    process.env.BILISCRIPT_AGENT_TOKEN_PATH = path.join(tempDir, "agent-token");
    process.env.BILISCRIPT_BRIDGE_TOKEN_PATH = path.join(tempDir, "bridge.token");
    process.env.BILISCRIPT_MCP_SERVERS_PATH = path.join(tempDir, "mcp-servers.json");
  });

  afterEach(() => {
    process.env = { ...origEnv };
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("所有检查项正常时返回 ok=true 与完整分组报告", async () => {
    const validWsToken = "a".repeat(64);
    const validAgentToken = "b".repeat(64);
    writeFileSync(process.env.BILISCRIPT_AGENT_TOKEN_PATH!, `${validAgentToken}\n`, "utf8");
    writeFileSync(process.env.BILISCRIPT_BRIDGE_TOKEN_PATH!, `${validWsToken}\n`, "utf8");
    writeFileSync(
      process.env.BILISCRIPT_MCP_SERVERS_PATH!,
      JSON.stringify({ mcpServers: { docs: { url: "http://127.0.0.1:9999/mcp" } } }),
      "utf8"
    );

    const closeAll = vi.fn().mockResolvedValue(undefined);
    const report = await runDoctor({
      port: 19401,
      mcpHub: {
        checkHealth: vi.fn().mockResolvedValue({
          servers: [
            { name: "docs", transport: "http", enabled: true, healthy: true, status: "connected", toolCount: 3, latencyMs: 12 }
          ]
        }),
        closeAll
      },
      probeHealth: async () => ({
        kind: "health",
        body: { ok: true, service: "biliscript-agent-bridge", bridgeVersion: BRIDGE_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION }
      }),
      requestStatus: async () => ({
        ok: true,
        command: "status",
        bridgeOnline: true,
        extensionOnline: true,
        daemonPid: 4242,
        bridgeVersion: BRIDGE_VERSION,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        biliAccount: { isLogin: true },
        asr: {
          configured: true,
          ready: true,
          autoFallback: true,
          providerCount: 1,
          providerName: "阿里云百炼",
          providerType: "openai-compatible",
          model: "paraformer-v2",
          hasApiKey: true,
          hostPermissionGranted: true
        }
      })
    });

    expect(report.ok).toBe(true);
    expect(report.hasWarnings).toBe(false);
    expect(report.summary).toEqual({ ok: 6, warn: 0, error: 0, skip: 0 });
    expect(report.checks.map((c) => c.id)).toEqual(["port", "daemon", "pairing", "extension", "asr", "mcp"]);
    expect(report.checks.find((c) => c.id === "extension")?.summary).toContain("B 站已登录");
    expect(report.checks.find((c) => c.id === "asr")?.summary).toContain("阿里云百炼");
    expect(report.checks.find((c) => c.id === "mcp")?.summary).toContain("1/1 个已启用服务可达");
    expect(closeAll).not.toHaveBeenCalled();

    const text = formatDoctorReport(report);
    expect(text).toContain("连接与进程");
    expect(text).toContain("鉴权与扩展");
    expect(text).toContain("能力与外部服务");
    expect(text).toContain("[OK]");
    expect(text).toContain("汇总：6 正常，0 警告，0 错误，0 跳过");
    expect(text).not.toContain(validAgentToken);
    expect(text).not.toContain(validWsToken);
  });

  it("端口空闲且 Daemon 未运行时返回 ok=true 并给出启动提示", async () => {
    const report = await runDoctor({
      port: 19402,
      probeHealth: async () => ({ kind: "none" })
    });

    expect(report.ok).toBe(true);
    expect(report.hasWarnings).toBe(true);
    const port = report.checks.find((c) => c.id === "port")!;
    const daemon = report.checks.find((c) => c.id === "daemon")!;
    const pairing = report.checks.find((c) => c.id === "pairing")!;
    const ext = report.checks.find((c) => c.id === "extension")!;
    const asr = report.checks.find((c) => c.id === "asr")!;
    const mcp = report.checks.find((c) => c.id === "mcp")!;

    expect(port.status).toBe("ok");
    expect(port.details).toEqual({ port: 19402, state: "free" });
    expect(daemon.status).toBe("warn");
    expect(daemon.repairHint).toContain("biliscript status");
    expect(pairing.status).toBe("warn");
    expect(pairing.repairHint).toContain("4 位配对码");
    expect(ext.status).toBe("skip");
    expect(asr.status).toBe("skip");
    expect(mcp.status).toBe("skip");
    expect(mcp.summary).toContain("未配置外部 MCP 服务");
  });

  it("端口被第三方程序占用时标记 error 并返回 ok=false", async () => {
    const report = await runDoctor({
      port: 19403,
      probeHealth: async () => ({ kind: "conflict", statusCode: 404 })
    });

    expect(report.ok).toBe(false);
    const port = report.checks.find((c) => c.id === "port")!;
    const daemon = report.checks.find((c) => c.id === "daemon")!;
    expect(port.status).toBe("error");
    expect(port.summary).toContain("其他程序占用");
    expect(port.repairHint).toContain("--port");
    expect(daemon.status).toBe("skip");
  });

  it("Daemon 版本过低或协议高于客户端时标记 error 并返回 ok=false", async () => {
    writeFileSync(process.env.BILISCRIPT_AGENT_TOKEN_PATH!, "c".repeat(64), "utf8");
    writeFileSync(process.env.BILISCRIPT_BRIDGE_TOKEN_PATH!, "d".repeat(64), "utf8");

    const outdated = await runDoctor({
      port: 19404,
      probeHealth: async () => ({
        kind: "health",
        body: { ok: true, service: "biliscript-agent-bridge", bridgeVersion: "3.1.0", protocolVersion: 0 }
      }),
      requestStatus: async () => ({
        ok: true,
        command: "status",
        bridgeOnline: true,
        extensionOnline: false,
        daemonPid: 111,
        bridgeVersion: "3.1.0",
        protocolVersion: 0
      })
    });
    expect(outdated.ok).toBe(false);
    expect(outdated.checks.find((c) => c.id === "daemon")?.status).toBe("error");
    expect(outdated.checks.find((c) => c.id === "daemon")?.summary).toContain("v3.1.0");

    const newer = await runDoctor({
      port: 19404,
      probeHealth: async () => ({
        kind: "health",
        body: { ok: true, service: "biliscript-agent-bridge", bridgeVersion: "9.0.0", protocolVersion: BRIDGE_PROTOCOL_VERSION + 1 }
      }),
      requestStatus: async () => ({
        ok: true,
        command: "status",
        bridgeOnline: true,
        extensionOnline: false,
        daemonPid: 222,
        bridgeVersion: "9.0.0",
        protocolVersion: BRIDGE_PROTOCOL_VERSION + 1
      })
    });
    expect(newer.ok).toBe(false);
    expect(newer.checks.find((c) => c.id === "daemon")?.status).toBe("error");
    expect(newer.checks.find((c) => c.id === "daemon")?.summary).toContain("高于当前客户端");
  });

  it("配对凭据文件为空或 WS token 格式无效时标记 error 并返回 ok=false", async () => {
    writeFileSync(process.env.BILISCRIPT_AGENT_TOKEN_PATH!, "   \n", "utf8");
    const emptyAgentReport = await runDoctor({
      port: 19405,
      probeHealth: async () => ({ kind: "none" })
    });
    expect(emptyAgentReport.ok).toBe(false);
    expect(emptyAgentReport.checks.find((c) => c.id === "pairing")?.status).toBe("error");
    expect(emptyAgentReport.checks.find((c) => c.id === "pairing")?.summary).toContain("文件为空");

    writeFileSync(process.env.BILISCRIPT_AGENT_TOKEN_PATH!, "e".repeat(64), "utf8");
    writeFileSync(process.env.BILISCRIPT_BRIDGE_TOKEN_PATH!, "not-a-hex-token", "utf8");
    const badWsReport = await runDoctor({
      port: 19405,
      probeHealth: async () => ({ kind: "none" })
    });
    expect(badWsReport.ok).toBe(false);
    expect(badWsReport.checks.find((c) => c.id === "pairing")?.status).toBe("error");
    expect(badWsReport.checks.find((c) => c.id === "pairing")?.summary).toContain("格式无效");
  });

  it("覆盖 ASR 各类诊断状态与 MCP 部分不可达、JSON 损坏场景", async () => {
    writeFileSync(process.env.BILISCRIPT_AGENT_TOKEN_PATH!, "f".repeat(64), "utf8");
    writeFileSync(process.env.BILISCRIPT_BRIDGE_TOKEN_PATH!, "1".repeat(64), "utf8");
    writeFileSync(process.env.BILISCRIPT_MCP_SERVERS_PATH!, "{broken-json", "utf8");

    const brokenMcp = await runDoctor({
      port: 19406,
      probeHealth: async () => ({ kind: "none" })
    });
    expect(brokenMcp.ok).toBe(false);
    expect(brokenMcp.checks.find((c) => c.id === "mcp")?.status).toBe("error");

    writeFileSync(
      process.env.BILISCRIPT_MCP_SERVERS_PATH!,
      JSON.stringify({
        mcpServers: {
          okSrv: { url: "http://127.0.0.1:9001/mcp" },
          badSrv: { url: "http://127.0.0.1:9002/mcp" },
          offSrv: { url: "http://127.0.0.1:9003/mcp", enabled: false }
        }
      }),
      "utf8"
    );

    const partial = await runDoctor({
      port: 19406,
      probeHealth: async () => ({
        kind: "health",
        body: { ok: true, service: "biliscript-agent-bridge", bridgeVersion: BRIDGE_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION }
      }),
      requestStatus: async () => ({
        ok: true,
        command: "status",
        bridgeOnline: true,
        extensionOnline: true,
        daemonPid: 99,
        bridgeVersion: BRIDGE_VERSION,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        asr: {
          configured: true,
          ready: false,
          autoFallback: false,
          providerCount: 1,
          providerName: "Groq",
          hasApiKey: false,
          issue: "missing-key",
          hint: "请填写 API Key"
        }
      }),
      mcpHub: {
        checkHealth: vi.fn().mockResolvedValue({
          servers: [
            { name: "okSrv", transport: "http", enabled: true, healthy: true, status: "connected", toolCount: 2 },
            { name: "badSrv", transport: "http", enabled: true, healthy: false, status: "error", toolCount: 0, error: "connect ECONNREFUSED" },
            { name: "offSrv", transport: "http", enabled: false, healthy: false, status: "disabled", toolCount: 0 }
          ]
        }),
        closeAll: vi.fn().mockResolvedValue(undefined)
      }
    });

    expect(partial.ok).toBe(true);
    expect(partial.hasWarnings).toBe(true);
    expect(partial.checks.find((c) => c.id === "asr")?.status).toBe("warn");
    expect(partial.checks.find((c) => c.id === "asr")?.summary).toContain("未保存 API Key");
    expect(partial.checks.find((c) => c.id === "mcp")?.status).toBe("warn");
    expect(partial.checks.find((c) => c.id === "mcp")?.summary).toContain("1/2");
    expect(partial.checks.find((c) => c.id === "mcp")?.summary).toContain("1 个已停用");
  });

  it("严格脱敏 env、token 文件、错误文本、ASR 和 MCP 返回中的所有明文凭据", async () => {
    const secretAgent = "agent-secret-token-9876543210";
    const secretWs = "2".repeat(64);
    const secretApiKey = "sk-proj-secretApiKey1234567890";
    const secretBearer = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.secret";
    const secretCookie = "bili_sess_secret_value_xyz";
    const secretMcpEnv = "mcp-env-secret-value-55667788";

    process.env.BILISCRIPT_AGENT_TOKEN = secretAgent;
    writeFileSync(process.env.BILISCRIPT_BRIDGE_TOKEN_PATH!, secretWs, "utf8");
    writeFileSync(
      process.env.BILISCRIPT_MCP_SERVERS_PATH!,
      JSON.stringify({
        mcpServers: {
          leakSrv: {
            url: "http://127.0.0.1:9999/mcp",
            headers: { Authorization: `Bearer ${secretBearer}` },
            env: { TOKEN: secretMcpEnv }
          }
        }
      }),
      "utf8"
    );

    const report = await runDoctor({
      port: 19407,
      probeHealth: async () => ({
        kind: "health",
        body: { ok: true, service: "biliscript-agent-bridge", bridgeVersion: BRIDGE_VERSION, protocolVersion: BRIDGE_PROTOCOL_VERSION }
      }),
      requestStatus: async () => ({
        ok: true,
        command: "status",
        bridgeOnline: true,
        extensionOnline: true,
        daemonPid: 77,
        bridgeVersion: BRIDGE_VERSION,
        protocolVersion: BRIDGE_PROTOCOL_VERSION,
        asr: {
          configured: true,
          ready: false,
          autoFallback: false,
          providerCount: 1,
          providerName: `Provider-${secretApiKey}`,
          hasApiKey: true,
          apiKey: secretApiKey,
          issue: "permission-denied",
          hint: `Authorization: Bearer ${secretBearer}; SESSDATA=${secretCookie}; agent_token=${secretAgent}`
        }
      }),
      mcpHub: {
        checkHealth: vi.fn().mockResolvedValue({
          servers: [
            {
              name: "leakSrv",
              transport: "http",
              enabled: true,
              healthy: false,
              status: "error",
              toolCount: 0,
              error: `failed with ${secretMcpEnv} and ws=${secretWs} and ${secretApiKey} and bili_jct=${secretCookie}`
            }
          ]
        }),
        closeAll: vi.fn().mockResolvedValue(undefined)
      }
    });

    const jsonOutput = JSON.stringify(report);
    const textOutput = formatDoctorReport(report);

    expect(jsonOutput).not.toContain(secretAgent);
    expect(textOutput).not.toContain(secretAgent);
    expect(jsonOutput).not.toContain(secretWs);
    expect(textOutput).not.toContain(secretWs);
    expect(jsonOutput).not.toContain(secretApiKey);
    expect(textOutput).not.toContain(secretApiKey);
    expect(jsonOutput).not.toContain(secretBearer);
    expect(textOutput).not.toContain(secretBearer);
    expect(jsonOutput).not.toContain(secretCookie);
    expect(textOutput).not.toContain(secretCookie);
    expect(jsonOutput).not.toContain(secretMcpEnv);
    expect(textOutput).not.toContain(secretMcpEnv);
    expect(jsonOutput).toContain("[redacted]");
    expect(textOutput).toContain("[redacted]");
  });

  it("doctor --mcp-http 单独检查 HTTP 端口，缺少凭据时报告失败且不初始化配置", async () => {
    const port = await getUnusedPort();
    const httpPort = await getUnusedPort();
    const result = spawnSync(process.execPath, [
      CLI_ENTRY, "doctor", "--mcp-http", "--port", String(port), "--mcp-http-port", String(httpPort), "--json"
    ], { encoding: "utf8", env: { ...process.env, BILISCRIPT_MCP_HTTP_PORT: "invalid" } });
    expect(result.status).toBe(1);
    expect(result.stderr).toBe("");
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      ok: false, port, checks: expect.arrayContaining([expect.objectContaining({ id: "mcp-http-config", status: "error" })])
    });
    expect(existsSync(path.join(tempDir, "mcp-http.json"))).toBe(false);
  });

  it.each([
    ["--mcp-http", "--mcp-http-port", "18492"],
    ["--mcp-http", "--port", "19523", "--mcp-http-port", "19523"],
    ["--mcp-http-port", "19523"],
    ["--mcp-http", "--mcp-http-port", "70000"],
    ["--mcp-http", "--mcp-http"]
  ])("doctor 拒绝错误端口或不完整的 HTTP 参数 %s %s %s", (...args) => {
    const result = spawnSync(process.execPath, [CLI_ENTRY, "doctor", ...args], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(JSON.parse(result.stderr)).toMatchObject({ error_code: "INVALID_URL", retryable: false });
  });

  it("CLI 子命令 doctor 支持默认分组文本输出与 --json 结构化输出", async () => {
    const port = await getUnusedPort();
    const env = {
      ...process.env,
      BILISCRIPT_AGENT_TOKEN_PATH: path.join(tempDir, "cli-agent-token"),
      BILISCRIPT_BRIDGE_TOKEN_PATH: path.join(tempDir, "cli-bridge.token"),
      BILISCRIPT_MCP_SERVERS_PATH: path.join(tempDir, "cli-mcp.json")
    };

    const jsonRun = spawnSync(process.execPath, [CLI_ENTRY, "doctor", "--json", "--port", String(port)], {
      encoding: "utf8",
      env
    });
    expect(jsonRun.status).toBe(0);
    const parsed = JSON.parse(jsonRun.stdout);
    expect(parsed.ok).toBe(true);
    expect(parsed.command).toBe("doctor");
    expect(parsed.port).toBe(port);
    expect(parsed.checks).toHaveLength(6);

    const textRun = spawnSync(process.execPath, [CLI_ENTRY, "doctor", "--port", String(port)], {
      encoding: "utf8",
      env
    });
    expect(textRun.status).toBe(0);
    expect(textRun.stdout).toContain(`端口 ${port}`);
    expect(textRun.stdout).toContain("连接与进程");
    expect(textRun.stdout).toContain("汇总：");
  });
});
