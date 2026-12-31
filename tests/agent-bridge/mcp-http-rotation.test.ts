import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareHttpConfig } from "../../agent-bridge/mcp-http-config.mjs";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "biliscript-http-rotation-"));
  vi.stubEnv("BILISCRIPT_AGENT_TOKEN_PATH", join(dir, "agent-token"));
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

const imports = `
  import fs from "node:fs";
  import { syncBuiltinESMExports } from "node:module";
  import { prepareHttpConfig } from "./agent-bridge/mcp-http-config.mjs";
`;

function writer(code: string) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", imports + code], {
    env: { ...process.env }, windowsHide: true
  });
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  const ready = Promise.race([
    new Promise<void>(resolve => child.stdout.on("data", () => resolve())),
    done.then(code => { throw new Error("配置进程提前退出，退出码 " + code); })
  ]);
  return { child, ready, done };
}

describe("MCP HTTP 凭据落盘", () => {
  it("修改公网地址与轮换并发时保留新地址和全部新凭据", async () => {
    const before = prepareHttpConfig({ publicUrl: "https://old.example.org" }).data;
    const update = writer(`
      const rename = fs.renameSync;
      fs.renameSync = (from, to) => {
        fs.writeSync(1, "ready");
        fs.readSync(0, Buffer.alloc(1));
        rename(from, to);
      };
      syncBuiltinESMExports();
      prepareHttpConfig({ publicUrl: "https://new.example.org" });
    `);
    await update.ready;
    const rotation = writer(`
      const mkdir = fs.mkdirSync;
      fs.mkdirSync = (...args) => {
        try { return mkdir(...args); }
        catch (error) {
          fs.writeSync(1, "waiting");
          throw error;
        }
      };
      syncBuiltinESMExports();
      prepareHttpConfig({ rotateSecret: true });
      fs.writeSync(1, "rotated");
    `);
    const release = rotation.ready.finally(() => update.child.stdin.end());
    expect(await Promise.all([release, update.done, rotation.done])).toEqual([undefined, 0, 0]);
    const after = prepareHttpConfig({}).data;
    expect(after.public_url).toBe("https://new.example.org");
    expect(after.client_id === before.client_id).toBe(true);
    expect(after.client_secret !== before.client_secret).toBe(true);
    expect(after.signing_secret !== before.signing_secret).toBe(true);
    expect(after.approval_code !== before.approval_code).toBe(true);
    expect(after.static_bearer !== before.static_bearer).toBe(true);
  });

  it("锁竞争超时后保留原凭据和其他进程的锁", () => {
    const { file } = prepareHttpConfig({});
    const before = readFileSync(file, "utf8");
    const lock = file + ".lock";
    mkdirSync(lock);
    expect(() => prepareHttpConfig({ rotateSecret: true })).toThrow(
      expect.objectContaining({ code: "MCP_HTTP_CONFIG_BUSY" })
    );
    expect(readdirSync(lock)).toEqual([]);
    expect(readFileSync(file, "utf8") === before).toBe(true);
  });

  it("首次创建中途写入失败时清理残留并允许重试", () => {
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", imports + `
      import { throws } from "node:assert/strict";
      const write = fs.writeFileSync;
      fs.writeFileSync = (file, data, options) => {
        write(file, data.slice(0, 1), options);
        throw new Error("disk full");
      };
      syncBuiltinESMExports();
      throws(() => prepareHttpConfig({}), /disk full/);
    `], { encoding: "utf8", env: { ...process.env }, windowsHide: true });
    expect(result.status).toBe(0);
    expect(readdirSync(dir)).toEqual([]);
    expect(prepareHttpConfig({}).changed).toBe(true);
  });
});
