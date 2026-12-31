import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { agentTokenPath } from "./auth.mjs";
import { isRemoteBinding } from "./remote-binding.mjs";

const randomKey = () => randomBytes(32).toString("base64url");

export function publicOrigin(value) {
  if (typeof value !== "string" || !/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?\/?$/i.test(value)) return null;
  const url = URL.parse(value);
  if (!url || url.port === "0" || !validHostname(url.hostname)) return null;
  return url.origin;
}

export function validHostname(host) {
  return typeof host === "string" && host.length <= 253 &&
    host.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function httpConfigPath(customAgentTokenPath) {
  return path.join(path.dirname(agentTokenPath(customAgentTokenPath)), "mcp-http.json");
}

export function readHttpConfig(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || (process.platform !== "win32" && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
    throw new Error("MCP HTTP 凭据文件必须由当前用户持有且权限为 0600。");
  }
  const data = JSON.parse(readFileSync(file, "utf8"));
  const keys = ["client_id", "client_secret", "signing_secret", "approval_code", "static_bearer"];
  if (keys.some(key => typeof data?.[key] !== "string" || !/^[\w-]{43}$/.test(data[key])) ||
      (data.public_url !== undefined && !publicOrigin(data.public_url))) {
    throw new Error("MCP HTTP 凭据配置无效。");
  }
  return data;
}

function acquireConfigLock(lock) {
  const deadline = performance.now() + 2000;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      mkdirSync(lock, { mode: 0o700 });
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (performance.now() >= deadline) {
        throw Object.assign(new Error("MCP HTTP 凭据配置正被占用，请稍后重试。"), { code: "MCP_HTTP_CONFIG_BUSY" });
      }
      Atomics.wait(wait, 0, 0, 20);
    }
  }
}

export function prepareHttpConfig(options) {
  const file = httpConfigPath();
  const lock = file + ".lock";
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  acquireConfigLock(lock);
  try {
    return updateHttpConfig(file, path.join(lock, "pending"), options);
  } finally {
    rmdirSync(lock);
  }
}

function updateHttpConfig(file, temp, { publicUrl, rotateSecret, allowStaticBearer, bindInstance, bindMid }) {
  let previous;
  try {
    previous = readHttpConfig(file);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const changed = !previous || rotateSecret === true;
  const data = changed ? {
    client_id: previous?.client_id ?? randomKey(),
    client_secret: randomKey(),
    signing_secret: randomKey(),
    approval_code: randomKey(),
    static_bearer: randomKey(),
    ...(previous?.static_binding && { static_binding: previous.static_binding })
  } : previous;
  const origin = publicUrl ?? previous?.public_url;
  const binding = { instanceId: bindInstance, mid: bindMid };
  if (allowStaticBearer && !isRemoteBinding(binding)) throw new TypeError("静态凭据必须绑定浏览器实例和账号。");
  const rebind = allowStaticBearer && (data.static_binding?.instanceId !== bindInstance || data.static_binding?.mid !== bindMid);
  if (rebind) {
    data.static_binding = binding;
    data.static_bearer = randomKey();
  }
  const update = changed || rebind || origin !== previous?.public_url;
  if (origin) data.public_url = origin;
  if (update) {
    try {
      writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
      renameSync(temp, file);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
  }
  return { file, data, changed };
}
