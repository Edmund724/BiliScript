export const AGENT_BRIDGE_TOKEN_STORAGE_KEY = "agentBridgeToken" as const;
export const AGENT_BRIDGE_ORIGIN_PATTERN = "ws://127.0.0.1/*" as const;
export const AGENT_BRIDGE_CLIENT_PROOF_PREFIX = "biliscript-client:" as const;
export const AGENT_BRIDGE_TOKEN_BYTES = 32;
export const AGENT_BRIDGE_NONCE_BYTES = 32;

const HEX_64_RE = /^[a-f0-9]{64}$/;
const HEX_64_CI_RE = /^[a-f0-9]{64}$/i;

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function isValidAgentBridgeToken(value: unknown): value is string {
  return typeof value === "string" && HEX_64_RE.test(value);
}

export function normalizeAgentBridgeTokenInput(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return HEX_64_RE.test(trimmed) ? trimmed : null;
}

export function generateAgentBridgeHex(byteLength = AGENT_BRIDGE_TOKEN_BYTES): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

export function constantTimeEqualHex(left: string, right: string): boolean {
  if (left.length !== right.length || left.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

export async function computeAgentBridgeHmacHex(token: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return bytesToHex(new Uint8Array(signature));
}

export function computeAgentBridgeClientProof(token: string, nonce: string): Promise<string> {
  return computeAgentBridgeHmacHex(token, `${AGENT_BRIDGE_CLIENT_PROOF_PREFIX}${nonce}`);
}

export function computeAgentBridgeServerAck(token: string, nonce: string): Promise<string> {
  return computeAgentBridgeHmacHex(token, nonce);
}

export async function verifyAgentBridgeHelloAck(
  token: string,
  nonce: string,
  hmacHex: unknown
): Promise<boolean> {
  if (!token || !nonce || typeof hmacHex !== "string" || !HEX_64_CI_RE.test(hmacHex)) {
    return false;
  }
  try {
    const expected = await computeAgentBridgeServerAck(token, nonce);
    return constantTimeEqualHex(expected, hmacHex.toLowerCase());
  } catch {
    return false;
  }
}

export async function getOrCreateAgentBridgeToken(
  storage: Pick<chrome.storage.StorageArea, "get" | "set"> | undefined = globalThis.chrome?.storage?.local
): Promise<string> {
  if (storage && typeof storage.get === "function") {
    try {
      const data = await storage.get([AGENT_BRIDGE_TOKEN_STORAGE_KEY]);
      const existing = (data as Record<string, unknown> | undefined)?.[AGENT_BRIDGE_TOKEN_STORAGE_KEY];
      if (isValidAgentBridgeToken(existing)) {
        return existing;
      }
    } catch {
    }
  }
  const generated = generateAgentBridgeHex(AGENT_BRIDGE_TOKEN_BYTES);
  if (storage && typeof storage.set === "function") {
    try {
      await storage.set({ [AGENT_BRIDGE_TOKEN_STORAGE_KEY]: generated });
    } catch {
    }
  }
  return generated;
}

export async function regenerateAgentBridgeToken(
  storage: Pick<chrome.storage.StorageArea, "set"> | undefined = globalThis.chrome?.storage?.local
): Promise<string> {
  const generated = generateAgentBridgeHex(AGENT_BRIDGE_TOKEN_BYTES);
  if (storage && typeof storage.set === "function") {
    await storage.set({ [AGENT_BRIDGE_TOKEN_STORAGE_KEY]: generated });
  }
  return generated;
}

export async function setAgentBridgeToken(
  rawToken: unknown,
  storage: Pick<chrome.storage.StorageArea, "set"> | undefined = globalThis.chrome?.storage?.local
): Promise<string> {
  const normalized = normalizeAgentBridgeTokenInput(rawToken);
  if (!normalized) {
    throw new Error("握手令牌必须是 64 位十六进制字符串");
  }
  if (storage && typeof storage.set === "function") {
    await storage.set({ [AGENT_BRIDGE_TOKEN_STORAGE_KEY]: normalized });
  }
  return normalized;
}
