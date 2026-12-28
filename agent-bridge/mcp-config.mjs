import { isPlainObject } from "./shared.mjs";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const MCP_SECRET_MASK = "••••••••";
export const MCP_SERVERS_FILENAME = "mcp-servers.json";
const MAX_SERVER_NAME_LENGTH = 128;
const MAX_SERVER_COUNT = 128;
const FORBIDDEN_SERVER_NAMES = new Set(["__proto__", "constructor", "prototype"]);
const SENSITIVE_HEADER_RE = /(?:auth|token|key|secret|cookie|pass|pwd|bearer|cred|session|signature)/i;

export function mcpServersConfigPath(customPath) {
  const trimmed = typeof customPath === "string" ? customPath.trim() : "";
  if (trimmed) return path.resolve(trimmed);
  const envPath = String(process.env.BILISCRIPT_MCP_SERVERS_PATH || "").trim();
  if (envPath) return path.resolve(envPath);
  return path.join(homedir(), ".biliscript", MCP_SERVERS_FILENAME);
}

export function isValidServerName(name) {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > MAX_SERVER_NAME_LENGTH) return false;
  if (FORBIDDEN_SERVER_NAMES.has(trimmed)) return false;
  if (/[\r\n\0]/.test(trimmed)) return false;
  return true;
}

export function isSensitiveHeaderName(name) {
  return SENSITIVE_HEADER_RE.test(String(name || ""));
}

function normalizeStringMap(raw, fieldLabel, existingMap, { maskAll = false, maskPredicate = null } = {}) {
  if (raw === undefined || raw === null) return undefined;
  if (!isPlainObject(raw)) {
    throw new Error(`${fieldLabel} 必须是键值对对象`);
  }
  const result = {};
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    const key = String(rawKey).trim();
    if (!key || FORBIDDEN_SERVER_NAMES.has(key)) {
      throw new Error(`${fieldLabel} 包含无效键名`);
    }
    if (typeof rawValue !== "string") {
      throw new Error(`${fieldLabel}.${key} 必须是字符串`);
    }
    const isSensitive = maskAll || (maskPredicate ? maskPredicate(key) : false);
    if (isSensitive && rawValue === MCP_SECRET_MASK) {
      if (existingMap && Object.prototype.hasOwnProperty.call(existingMap, key)) {
        result[key] = existingMap[key];
      } else {
        throw new Error(`${fieldLabel}.${key} 使用了脱敏占位符，但原配置中不存在该键`);
      }
    } else {
      result[key] = rawValue;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function normalizeTimeoutMs(raw) {
  if (raw === undefined || raw === null) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 1000 || value > 300000) {
    throw new Error("timeoutMs 必须是 1000 到 300000 之间的有限毫秒数");
  }
  return Math.floor(value);
}

function resolveEnabledFlag(raw, fallback = true) {
  if (typeof raw.enabled === "boolean") return raw.enabled;
  if (typeof raw.disabled === "boolean") return !raw.disabled;
  return fallback;
}

function detectTransport(raw) {
  const explicit = typeof raw.type === "string"
    ? raw.type.trim().toLowerCase()
    : typeof raw.transport === "string"
      ? raw.transport.trim().toLowerCase()
      : "";
  const hasCommand = typeof raw.command === "string" && raw.command.trim().length > 0;
  const hasUrl = typeof raw.url === "string" && raw.url.trim().length > 0;
  if (explicit === "stdio") {
    if (!hasCommand) throw new Error("stdio 类型服务必须提供非空 command");
    return "stdio";
  }
  if (explicit === "http" || explicit === "streamable-http" || explicit === "streamable_http" || explicit === "sse") {
    if (!hasUrl) throw new Error(`${explicit} 类型服务必须提供有效的 url`);
    return explicit === "sse" ? "sse" : "http";
  }
  if (explicit) {
    throw new Error(`不支持的 MCP 传输类型: ${explicit}`);
  }
  if (hasCommand && hasUrl) {
    throw new Error("服务配置不能同时包含 command 和 url");
  }
  if (hasCommand) return "stdio";
  if (hasUrl) return "http";
  throw new Error("服务配置必须提供 command（stdio）或 url（http/sse）");
}

export function normalizeServerEntry(raw, existing = null) {
  if (!isPlainObject(raw)) {
    throw new Error("服务配置必须是对象");
  }
  const transport = detectTransport(raw);
  const enabled = resolveEnabledFlag(raw, existing ? existing.enabled !== false : true);
  const timeoutMs = normalizeTimeoutMs(raw.timeoutMs);

  if (transport === "stdio") {
    const command = String(raw.command).trim();
    let args = [];
    if (raw.args !== undefined) {
      if (!Array.isArray(raw.args) || !raw.args.every((item) => typeof item === "string")) {
        throw new Error("args 必须是字符串数组");
      }
      args = raw.args.slice();
    }
    const cwd = raw.cwd !== undefined && raw.cwd !== null
      ? String(raw.cwd).trim()
      : undefined;
    if (cwd !== undefined && !cwd) {
      throw new Error("cwd 不能为空字符串");
    }
    const env = normalizeStringMap(raw.env, "env", existing?.env, { maskAll: true });
    return {
      transport: "stdio",
      enabled,
      command,
      args,
      ...(cwd ? { cwd } : {}),
      ...(env ? { env } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {})
    };
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(String(raw.url).trim());
  } catch {
    throw new Error("url 格式无效");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("MCP 服务 url 仅支持 http 或 https 协议");
  }
  if (existing?.url && existing.url !== parsedUrl.href &&
      Object.entries(raw.headers ?? {}).some(([key, value]) => value === MCP_SECRET_MASK && isSensitiveHeaderName(key))) {
    throw new Error("MCP 服务地址已更改，请重新填写或移除脱敏的请求头");
  }
  const headers = normalizeStringMap(raw.headers, "headers", existing?.headers, {
    maskPredicate: isSensitiveHeaderName
  });
  return {
    transport,
    enabled,
    url: parsedUrl.toString(),
    ...(headers ? { headers } : {}),
    ...(timeoutMs !== undefined ? { timeoutMs } : {})
  };
}

function toDiskEntry(entry) {
  if (entry.transport === "stdio") {
    return {
      command: entry.command,
      ...(entry.args.length > 0 ? { args: entry.args } : {}),
      ...(entry.cwd ? { cwd: entry.cwd } : {}),
      ...(entry.env && Object.keys(entry.env).length > 0 ? { env: entry.env } : {}),
      ...(entry.timeoutMs !== undefined ? { timeoutMs: entry.timeoutMs } : {}),
      ...(entry.enabled === false ? { enabled: false } : {})
    };
  }
  return {
    ...(entry.transport === "sse" ? { type: "sse" } : {}),
    url: entry.url,
    ...(entry.headers && Object.keys(entry.headers).length > 0 ? { headers: entry.headers } : {}),
    ...(entry.timeoutMs !== undefined ? { timeoutMs: entry.timeoutMs } : {}),
    ...(entry.enabled === false ? { enabled: false } : {})
  };
}

export function redactServerEntry(name, entry) {
  const maskedEnvKeys = [];
  let env;
  if (entry.env && Object.keys(entry.env).length > 0) {
    env = {};
    for (const [key, value] of Object.entries(entry.env)) {
      if (value.length > 0) {
        env[key] = MCP_SECRET_MASK;
        maskedEnvKeys.push(key);
      } else {
        env[key] = "";
      }
    }
  }
  const maskedHeaderKeys = [];
  let headers;
  if (entry.headers && Object.keys(entry.headers).length > 0) {
    headers = {};
    for (const [key, value] of Object.entries(entry.headers)) {
      if (isSensitiveHeaderName(key) && value.length > 0) {
        headers[key] = MCP_SECRET_MASK;
        maskedHeaderKeys.push(key);
      } else {
        headers[key] = value;
      }
    }
  }
  if (entry.transport === "stdio") {
    return {
      name,
      transport: "stdio",
      enabled: entry.enabled !== false,
      command: entry.command,
      args: entry.args.slice(),
      ...(entry.cwd ? { cwd: entry.cwd } : {}),
      ...(env ? { env } : {}),
      ...(entry.timeoutMs !== undefined ? { timeoutMs: entry.timeoutMs } : {}),
      maskedEnvKeys,
      maskedHeaderKeys
    };
  }
  return {
    name,
    transport: entry.transport,
    enabled: entry.enabled !== false,
    url: entry.url,
    ...(headers ? { headers } : {}),
    ...(entry.timeoutMs !== undefined ? { timeoutMs: entry.timeoutMs } : {}),
    maskedEnvKeys,
    maskedHeaderKeys
  };
}

function toRedactedMcpServersRecord(servers) {
  const out = {};
  for (const [name, entry] of Object.entries(servers)) {
    const redacted = redactServerEntry(name, entry);
    if (redacted.transport === "stdio") {
      out[name] = {
        command: redacted.command,
        ...(redacted.args.length > 0 ? { args: redacted.args } : {}),
        ...(redacted.cwd ? { cwd: redacted.cwd } : {}),
        ...(redacted.env ? { env: redacted.env } : {}),
        ...(redacted.timeoutMs !== undefined ? { timeoutMs: redacted.timeoutMs } : {}),
        enabled: redacted.enabled
      };
    } else {
      out[name] = {
        type: redacted.transport,
        url: redacted.url,
        ...(redacted.headers ? { headers: redacted.headers } : {}),
        ...(redacted.timeoutMs !== undefined ? { timeoutMs: redacted.timeoutMs } : {}),
        enabled: redacted.enabled
      };
    }
  }
  return out;
}

export function extractRawSecretsFromServers(servers) {
  const secrets = [];
  for (const entry of Object.values(servers || {})) {
    if (entry?.env) {
      for (const value of Object.values(entry.env)) {
        if (typeof value === "string" && value.trim().length >= 8) {
          secrets.push(value.trim());
        }
      }
    }
    if (entry?.headers) {
      for (const [key, value] of Object.entries(entry.headers)) {
        if (isSensitiveHeaderName(key) && typeof value === "string" && value.trim().length >= 8) {
          secrets.push(value.trim());
        }
      }
    }
  }
  return secrets;
}

function parseRawConfigObject(raw, existingServers = {}) {
  let root = raw;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) {
      throw new Error("配置 JSON 不能为空");
    }
    try {
      root = JSON.parse(trimmed);
    } catch {
      throw new Error("mcpServers JSON 解析失败，请检查语法");
    }
  }
  if (!isPlainObject(root)) {
    throw new Error("配置顶层必须是 JSON 对象");
  }
  const sourceMap = Object.prototype.hasOwnProperty.call(root, "mcpServers") ? root.mcpServers : root;
  if (!isPlainObject(sourceMap)) {
    throw new Error("mcpServers 字段必须是对象映射");
  }
  const entries = Object.entries(sourceMap);
  if (entries.length > MAX_SERVER_COUNT) {
    throw new Error(`最多支持配置 ${MAX_SERVER_COUNT} 个外部 MCP 服务`);
  }
  const servers = {};
  for (const [rawName, rawEntry] of entries) {
    const name = String(rawName).trim();
    if (!isValidServerName(name)) {
      throw new Error(`无效的服务名称: ${String(rawName)}`);
    }
    servers[name] = normalizeServerEntry(rawEntry, existingServers[name] || null);
  }
  return servers;
}

function writeAtomicJsonFile(filePath, payload) {
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  const tempPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`);
  writeFileSync(tempPath, serialized, { encoding: "utf8", mode: 0o600 });
  try {
    renameSync(tempPath, filePath);
  } catch (error) {
    try {
      unlinkSync(tempPath);
    } catch {
    }
    writeFileSync(filePath, serialized, { encoding: "utf8", mode: 0o600 });
    if (error?.code && error.code !== "EPERM" && error.code !== "EXDEV" && error.code !== "EEXIST") {
      throw error;
    }
  }
  try {
    chmodSync(filePath, 0o600);
  } catch {
  }
}

export function createMcpConfigStore({ configPath } = {}) {
  const resolvePath = () => mcpServersConfigPath(configPath);

  const loadRaw = () => {
    const filePath = resolvePath();
    if (!existsSync(filePath)) {
      return { path: filePath, exists: false, servers: {} };
    }
    const content = readFileSync(filePath, "utf8");
    if (!content.trim()) {
      return { path: filePath, exists: true, servers: {} };
    }
    const servers = parseRawConfigObject(content, {});
    return { path: filePath, exists: true, servers };
  };

  const saveRaw = (servers) => {
    const filePath = resolvePath();
    const mcpServers = {};
    for (const [name, entry] of Object.entries(servers)) {
      mcpServers[name] = toDiskEntry(entry);
    }
    writeAtomicJsonFile(filePath, { mcpServers });
    return filePath;
  };

  const buildRedactedSnapshot = (filePath, servers, exists = true) => ({
    path: filePath,
    exists,
    secretMask: MCP_SECRET_MASK,
    servers: Object.entries(servers).map(([name, entry]) => redactServerEntry(name, entry)),
    mcpServers: toRedactedMcpServersRecord(servers)
  });

  const getRedactedConfig = () => {
    const { path: filePath, exists, servers } = loadRaw();
    return buildRedactedSnapshot(filePath, servers, exists);
  };

  const importConfig = (input, { mode = "merge" } = {}) => {
    if (mode !== "merge" && mode !== "replace") {
      throw new Error("导入模式仅支持 merge 或 replace");
    }
    const current = loadRaw();
    const incoming = parseRawConfigObject(input, current.servers);
    const nextServers = mode === "replace" ? incoming : { ...current.servers, ...incoming };
    if (Object.keys(nextServers).length > MAX_SERVER_COUNT) {
      throw new Error(`最多支持配置 ${MAX_SERVER_COUNT} 个外部 MCP 服务`);
    }
    const filePath = saveRaw(nextServers);
    return {
      snapshot: buildRedactedSnapshot(filePath, nextServers, true),
      changedNames: Array.from(new Set([...Object.keys(current.servers), ...Object.keys(nextServers)])),
      rawServers: nextServers
    };
  };

  const upsertServer = ({ name, config, previousName } = {}) => {
    const targetName = String(name || "").trim();
    if (!isValidServerName(targetName)) {
      throw new Error("请提供有效的 MCP 服务名称");
    }
    const prevName = previousName !== undefined && previousName !== null
      ? String(previousName).trim()
      : "";
    if (prevName && !isValidServerName(prevName)) {
      throw new Error("previousName 格式无效");
    }
    const current = loadRaw();
    const lookupName = prevName && current.servers[prevName] ? prevName : targetName;
    const existing = current.servers[lookupName] || null;
    const normalized = normalizeServerEntry(config, existing);
    const nextServers = { ...current.servers };
    if (prevName && prevName !== targetName) {
      delete nextServers[prevName];
    }
    nextServers[targetName] = normalized;
    if (Object.keys(nextServers).length > MAX_SERVER_COUNT) {
      throw new Error(`最多支持配置 ${MAX_SERVER_COUNT} 个外部 MCP 服务`);
    }
    const filePath = saveRaw(nextServers);
    const changedNames = prevName && prevName !== targetName ? [prevName, targetName] : [targetName];
    return {
      server: redactServerEntry(targetName, normalized),
      snapshot: buildRedactedSnapshot(filePath, nextServers, true),
      changedNames,
      rawServers: nextServers
    };
  };

  const deleteServer = (rawName) => {
    const name = String(rawName || "").trim();
    if (!isValidServerName(name)) {
      throw new Error("请提供有效的 MCP 服务名称");
    }
    const current = loadRaw();
    const existed = Object.prototype.hasOwnProperty.call(current.servers, name);
    const nextServers = { ...current.servers };
    delete nextServers[name];
    const filePath = saveRaw(nextServers);
    return {
      deleted: existed,
      name,
      snapshot: buildRedactedSnapshot(filePath, nextServers, true),
      rawServers: nextServers
    };
  };

  const toggleServer = (rawName, enabled) => {
    const name = String(rawName || "").trim();
    if (!isValidServerName(name)) {
      throw new Error("请提供有效的 MCP 服务名称");
    }
    if (typeof enabled !== "boolean") {
      throw new Error("enabled 必须是布尔值");
    }
    const current = loadRaw();
    const existing = current.servers[name];
    if (!existing) {
      throw new Error(`未找到 MCP 服务: ${name}`);
    }
    const updated = { ...existing, enabled };
    const nextServers = { ...current.servers, [name]: updated };
    const filePath = saveRaw(nextServers);
    return {
      server: redactServerEntry(name, updated),
      snapshot: buildRedactedSnapshot(filePath, nextServers, true),
      rawServers: nextServers
    };
  };

  return {
    getPath: resolvePath,
    loadRaw,
    getRedactedConfig,
    importConfig,
    upsertServer,
    deleteServer,
    toggleServer
  };
}
