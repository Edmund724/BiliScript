import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { agentTokenPath } from "./auth.mjs";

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

export function prepareHttpConfig({ publicUrl, rotateSecret }) {
  const file = path.join(path.dirname(agentTokenPath()), "mcp-http.json");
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
    static_bearer: randomKey()
  } : previous;
  const origin = publicUrl ?? previous?.public_url;
  const update = changed || origin !== previous?.public_url;
  if (origin) data.public_url = origin;
  if (update) {
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temp = previous ? file + "." + randomKey() : file;
    writeFileSync(temp, JSON.stringify(data, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    if (previous) {
      try {
        renameSync(temp, file);
      } catch (error) {
        unlinkSync(temp);
        throw error;
      }
    }
  }
  return { file, data, changed };
}
