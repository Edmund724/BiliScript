import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
  AGENT_CLIENT_PROOF_PREFIX,
  DEFAULT_EXTENSION_GRACE_MS,
  DEFAULT_PORT
} from "./constants.mjs";

export function configuredPort() {
  const port = Number(process.env.BILISCRIPT_BRIDGE_PORT || DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("BILISCRIPT_BRIDGE_PORT 无效");
  return port;
}

export function configuredGraceMs() {
  if (process.env.BILISCRIPT_BRIDGE_GRACE_MS === undefined) return DEFAULT_EXTENSION_GRACE_MS;
  const graceMs = Number(process.env.BILISCRIPT_BRIDGE_GRACE_MS);
  if (!Number.isFinite(graceMs) || graceMs < 0) throw new Error("BILISCRIPT_BRIDGE_GRACE_MS 无效");
  return graceMs;
}

export function tokenPath(port) {
  return process.env.BILISCRIPT_BRIDGE_TOKEN_PATH || path.join(tmpdir(), `biliscript-bridge-${port}.token`);
}

export function ensureToken(port) {
  const file = tokenPath(port);
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    const fd = openSync(file, "wx", 0o600);
    try {
      writeFileSync(fd, randomBytes(32).toString("hex"), "utf8");
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const token = readFileSync(file, "utf8").trim();
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error("本地桥接凭据文件无效，请删除后重试");
  return token;
}

export function tokensEqual(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function agentTokenPath(customPath) {
  const trimmed = typeof customPath === "string" ? customPath.trim() : "";
  if (trimmed) return path.resolve(trimmed);
  return process.env.BILISCRIPT_AGENT_TOKEN_PATH || path.join(homedir(), ".biliscript", "agent-token");
}

export function computeAgentClientProof(agentToken, nonce) {
  return createHmac("sha256", agentToken).update(`${AGENT_CLIENT_PROOF_PREFIX}${nonce}`).digest("hex");
}

export function computeAgentServerAck(agentToken, nonce) {
  return createHmac("sha256", agentToken).update(nonce).digest("hex");
}

export function ensureAgentToken({ quiet = false, tokenPath: customPath } = {}) {
  const envToken = String(process.env.BILISCRIPT_AGENT_TOKEN || "").trim();
  if (envToken) return envToken;
  const file = agentTokenPath(customPath);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  let created = false;
  try {
    const fd = openSync(file, "wx", 0o600);
    try {
      writeFileSync(fd, `${randomBytes(32).toString("hex")}\n`, "utf8");
      created = true;
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
  const token = readFileSync(file, "utf8").trim();
  if (!token) throw new Error("本机 Agent 握手令牌文件为空，请删除后重试");
  if (created && !quiet) {
    process.stderr.write(
      `[biliscript] 已自动生成本机 Agent 握手令牌并保存至 ${file}（权限 0600）。请将该令牌填入扩展的「设置 → 本地 Agent → 握手令牌」或通过 BILISCRIPT_AGENT_TOKEN 指定。\n`
    );
  }
  return token;
}

export function redactSecretText(text, secrets) {
  let out = String(text ?? "");
  const nonEmpty = [];
  for (const secret of secrets) {
    const trimmed = typeof secret === "string" ? secret.trim() : "";
    if (trimmed.length >= 8) nonEmpty.push(trimmed);
  }
  nonEmpty.sort((left, right) => right.length - left.length);
  for (const secret of nonEmpty) {
    out = out.replaceAll(secret, "[redacted]");
  }
  return out;
}
