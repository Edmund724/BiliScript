import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
  timingSafeEqual
} from "node:crypto";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import {
  AGENT_CLIENT_PROOF_PREFIX,
  DEFAULT_EXTENSION_GRACE_MS,
  DEFAULT_PORT,
  PAIRING_CLIENT_PROOF_PREFIX,
  PAIRING_CODE_DIGITS,
  PAIRING_HKDF_INFO_PREFIX,
  PAIRING_SERVER_PROOF_PREFIX,
  PAIRING_TOKEN_AAD_PREFIX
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
      `[biliscript] 已自动初始化本机桥接凭据（${file}，权限 0600）。如需配对浏览器扩展，请运行 pair 命令或在客户端触发连接获取 4 位配对码。\n`
    );
  }
  return token;
}

const ECDH_RAW_PUBLIC_HEX_RE = /^04[a-f0-9]{128}$/i;
const PAIRING_CODE_RE = /^\d{4}$/;

export function normalizePairingCode(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const digits = String(value).replace(/[\s-]+/g, "");
  return PAIRING_CODE_RE.test(digits) ? digits : null;
}

export function formatPairingCode(code) {
  const normalized = normalizePairingCode(code);
  return normalized || "";
}

export function generatePairingCode() {
  return String(randomInt(0, 10 ** PAIRING_CODE_DIGITS)).padStart(PAIRING_CODE_DIGITS, "0");
}

export function isValidEcdhPublicKeyHex(value) {
  return typeof value === "string" && ECDH_RAW_PUBLIC_HEX_RE.test(value);
}

export function createPairingKeyPair() {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    ecdh,
    publicKeyHex: ecdh.getPublicKey("hex")
  };
}

export function derivePairingKeys(sharedSecret, clientNonce, serverNonce, pairCode) {
  const normalizedCode = normalizePairingCode(pairCode);
  if (!normalizedCode) throw new Error("配对码无效");
  const salt = Buffer.from(`${clientNonce}:${serverNonce}`, "utf8");
  const info = Buffer.from(`${PAIRING_HKDF_INFO_PREFIX}${normalizedCode}`, "utf8");
  const derived = Buffer.from(hkdfSync("sha256", sharedSecret, salt, info, 64));
  return {
    macKey: derived.subarray(0, 32),
    encKey: derived.subarray(32, 64)
  };
}

export function computePairingClientProof(macKey, clientNonce, serverNonce) {
  return createHmac("sha256", macKey)
    .update(`${PAIRING_CLIENT_PROOF_PREFIX}${clientNonce}:${serverNonce}`)
    .digest("hex");
}

export function computePairingServerProof(macKey, clientNonce, serverNonce) {
  return createHmac("sha256", macKey)
    .update(`${PAIRING_SERVER_PROOF_PREFIX}${clientNonce}:${serverNonce}`)
    .digest("hex");
}

export function encryptPairedAgentToken(encKey, agentToken, clientNonce, serverNonce) {
  const iv = randomBytes(12);
  const aad = Buffer.from(`${PAIRING_TOKEN_AAD_PREFIX}${clientNonce}:${serverNonce}`, "utf8");
  const cipher = createCipheriv("aes-256-gcm", encKey, iv);
  cipher.setAAD(aad);
  const encrypted = Buffer.concat([cipher.update(Buffer.from(agentToken, "utf8")), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    iv: iv.toString("hex"),
    ciphertext: Buffer.concat([encrypted, authTag]).toString("hex")
  };
}

export function decryptPairedAgentToken(encKey, ivHex, ciphertextHex, clientNonce, serverNonce) {
  const iv = Buffer.from(ivHex, "hex");
  const combined = Buffer.from(ciphertextHex, "hex");
  if (iv.length !== 12 || combined.length < 17) {
    throw new Error("配对密文格式无效");
  }
  const encrypted = combined.subarray(0, combined.length - 16);
  const authTag = combined.subarray(combined.length - 16);
  const aad = Buffer.from(`${PAIRING_TOKEN_AAD_PREFIX}${clientNonce}:${serverNonce}`, "utf8");
  const decipher = createDecipheriv("aes-256-gcm", encKey, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(authTag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString("utf8");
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
