import {
  DEFAULT_EXTENSION_GRACE_MS,
  DEFAULT_FRAME_TIMEOUT_MS,
  DEFAULT_PORT,
  MAX_CLI_FRAMES,
  MAX_MCP_FRAMES
} from "../../../agent-bridge/constants.mjs";

export const PLUGIN_CREDENTIAL_KEY = "biliscript:agent-token";
export const PLUGIN_CREDENTIAL_REF = "BILISCRIPT_AGENT_TOKEN";

function parseOptionalPort(value) {
  if (value === undefined || value === null || value === "") {
    const envRaw = process.env.BILISCRIPT_BRIDGE_PORT;
    if (envRaw === undefined || envRaw === "") return DEFAULT_PORT;
    const envPort = Number(envRaw);
    if (!Number.isInteger(envPort) || envPort < 1 || envPort > 65535) {
      throw new Error("BILISCRIPT_BRIDGE_PORT 必须是 1 到 65535 之间的整数");
    }
    return envPort;
  }
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("port 必须是 1 到 65535 之间的整数");
  }
  return port;
}

function parseNonNegativeNumber(value, fieldName, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`${fieldName} 必须是非负有限数字`);
  }
  return parsed;
}

function parseMaxFrames(value) {
  if (value === undefined || value === null || value === "") return MAX_MCP_FRAMES;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_CLI_FRAMES) {
    throw new Error(`maxFrames 必须是 1 到 ${MAX_CLI_FRAMES} 之间的整数`);
  }
  return parsed;
}

function parseOptionalPath(value) {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") {
    throw new Error("agentTokenPath 必须是字符串");
  }
  return value.trim();
}

export function normalizePluginConfig(raw) {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const envGrace = process.env.BILISCRIPT_BRIDGE_GRACE_MS !== undefined
    ? Number(process.env.BILISCRIPT_BRIDGE_GRACE_MS)
    : DEFAULT_EXTENSION_GRACE_MS;
  const defaultGrace = Number.isFinite(envGrace) && envGrace >= 0 ? envGrace : DEFAULT_EXTENSION_GRACE_MS;
  const frameTimeoutMs = parseNonNegativeNumber(input.frameTimeoutMs, "frameTimeoutMs", DEFAULT_FRAME_TIMEOUT_MS);
  if (frameTimeoutMs < 1000) {
    throw new Error("frameTimeoutMs 必须不小于 1000 毫秒");
  }
  return {
    port: parseOptionalPort(input.port),
    graceMs: parseNonNegativeNumber(input.graceMs, "graceMs", defaultGrace),
    maxFrames: parseMaxFrames(input.maxFrames),
    frameTimeoutMs,
    agentTokenPath: parseOptionalPath(input.agentTokenPath)
  };
}
