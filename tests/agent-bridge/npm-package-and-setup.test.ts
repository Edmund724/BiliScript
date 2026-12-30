import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { BRIDGE_PROTOCOL_VERSION, BRIDGE_VERSION } from "../../agent-bridge/constants.mjs";
import {
  AI_TOOL_IDS,
  buildToolSetupConfigs,
  formatToolSetupText
} from "../../agent-bridge/setup-configs.mjs";

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(import.meta.dirname, "../..");
const NPM_PKG_DIR = path.join(ROOT, "npm", "biliscript");
const NPM_BIN = path.join(NPM_PKG_DIR, "bin", "biliscript.mjs");

describe("零依赖 npm 包 biliscript 与 7 款工具接入配置 (#326)", () => {
  it("npm 包具备完整元数据、零第三方运行时依赖且版本与 BRIDGE_VERSION 一致", () => {
    const pkg = JSON.parse(readFileSync(path.join(NPM_PKG_DIR, "package.json"), "utf8"));
    expect(pkg.name).toBe("biliscript");
    expect(pkg.version).toBe(BRIDGE_VERSION);
    expect(pkg.type).toBe("module");
    expect(pkg.bin).toEqual({ biliscript: "./bin/biliscript.mjs" });
    expect(pkg.dependencies).toBeUndefined();
    expect(pkg.optionalDependencies).toBeUndefined();
    expect(pkg.peerDependencies).toBeUndefined();
    expect(pkg.files).toEqual(expect.arrayContaining(["bin/biliscript.mjs", "SKILL.md", "README.md"]));
    expect(existsSync(NPM_BIN)).toBe(true);
    expect(readFileSync(NPM_BIN, "utf8").startsWith("#!/usr/bin/env node")).toBe(true);
    expect(existsSync(path.join(NPM_PKG_DIR, "SKILL.md"))).toBe(true);
    expect(readFileSync(path.join(NPM_PKG_DIR, "SKILL.md"), "utf8")).toBe(
      readFileSync(path.join(ROOT, "skills", "biliscript", "SKILL.md"), "utf8")
    );
    expect(existsSync(path.join(NPM_PKG_DIR, "README.md"))).toBe(true);
  });

  it("buildToolSetupConfigs 覆盖全部 7 款工具、推荐模式正确且反映自定义端口与 doctor 验证", () => {
    expect(AI_TOOL_IDS).toEqual([
      "dsh",
      "pi",
      "antigravity",
      "codex",
      "opencode",
      "kimi-code",
      "minimax-code"
    ]);

    const defaultCfg = buildToolSetupConfigs({ port: 18492, platform: "linux" });
    expect(defaultCfg.doctorCommand).toBe("npx -y biliscript doctor");
    const byId = Object.fromEntries(defaultCfg.tools.map((item) => [item.id, item]));
    expect(byId.dsh.recommendedMode).toBe("dsh");
    expect(byId.dsh.modes).toEqual(["dsh"]);
    expect(byId.dsh.snippets.dsh).toContain("github:Edmund724/BiliScript#path:/packages/dsh-plugin");
    expect(byId.pi.recommendedMode).toBe("cli");
    expect(byId.pi.modes).toEqual(["cli"]);
    expect(byId.antigravity.recommendedMode).toBe("mcp");
    expect(byId.antigravity.modes).toEqual(["mcp"]);
    expect(byId.antigravity.snippets.mcp).toContain('"npx"');
    for (const dual of ["codex", "opencode", "kimi-code", "minimax-code"]) {
      expect(byId[dual].modes).toEqual(["cli", "mcp"]);
      expect(byId[dual].snippets.cli).toContain("npx -y biliscript");
      expect(byId[dual].snippets.mcp).toContain("biliscript");
    }

    const customCfg = buildToolSetupConfigs({ port: 19000, platform: "windows" });
    expect(customCfg.doctorCommand).toBe("npx -y biliscript doctor --port 19000");
    const customById = Object.fromEntries(customCfg.tools.map((item) => [item.id, item]));
    expect(customById.dsh.snippets.dsh).toContain("19000");
    expect(customById.pi.snippets.cli).toContain("19000");
    expect(customById.antigravity.snippets.mcp).toContain("19000");
    expect(customById.codex.snippets.mcp).toContain("19000");
    expect(customById.opencode.snippets.mcp).toContain("19000");
    expect(customById["kimi-code"].snippets.mcp).toContain("19000");
    expect(customById["minimax-code"].snippets.mcp).toContain("19000");

    const text = formatToolSetupText(customCfg, { toolId: "codex" });
    expect(text).toContain("npx -y biliscript doctor --port 19000");
    expect(text).toContain("[Codex]");
    expect(text).toContain("install-agent.ps1");
  });

  it("可执行入口支持 CLI version、setup 与 MCP initialize 双轨运行", async () => {
    const versionOut = await execFileAsync(process.execPath, [NPM_BIN, "version"]);
    expect(JSON.parse(versionOut.stdout)).toEqual({
      ok: true,
      command: "version",
      bridgeVersion: BRIDGE_VERSION,
      protocolVersion: BRIDGE_PROTOCOL_VERSION
    });

    const setupOut = await execFileAsync(process.execPath, [
      NPM_BIN,
      "setup",
      "--tool",
      "antigravity",
      "--port",
      "19001",
      "--json"
    ]);
    const setupJson = JSON.parse(setupOut.stdout);
    expect(setupJson.port).toBe(19001);
    expect(setupJson.doctorCommand).toBe("npx -y biliscript doctor --port 19001");
    expect(setupJson.tools).toHaveLength(1);
    expect(setupJson.tools[0].id).toBe("antigravity");

    const mcpResponse = await new Promise<string>((resolve, reject) => {
      const child = execFile(process.execPath, [NPM_BIN, "mcp"], (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(stdout);
      });
      child.stdin?.write(JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" }
        }
      }) + "\n");
      child.stdin?.end();
    });
    const parsedMcp = JSON.parse(mcpResponse.trim());
    expect(parsedMcp.result.serverInfo).toEqual({
      name: "biliscript",
      version: BRIDGE_VERSION
    });
  });

  it("npm 包与安装脚本隔离在 AMO 源码归档白名单之外", () => {
    const releasePy = readFileSync(path.join(ROOT, "scripts", "build_release.py"), "utf8");
    expect(releasePy).toContain('SOURCE_INCLUDED_DIR_PREFIXES = ("apps/extension/", "packages/core/", "packages/reader/")');
    expect(releasePy).not.toContain("npm/biliscript");
    expect(releasePy).not.toContain("agent-bridge/");
    expect(existsSync(path.join(ROOT, "scripts", "install-agent.sh"))).toBe(true);
    expect(existsSync(path.join(ROOT, "scripts", "install-agent.ps1"))).toBe(true);
  });
});
