import type { StorageArea } from "@biliscript/core/shared/storage-area";
import type { AgentBridgeWireHello } from "./protocol.js";

export const AGENT_BRIDGE_TOKEN_STORAGE_KEY = "agentBridgeToken" as const;
export const AGENT_BRIDGE_ORIGIN_PATTERN = "ws://127.0.0.1/*" as const;
export const AGENT_BRIDGE_CLIENT_PROOF_PREFIX = "biliscript-client:" as const;

const AGENT_BRIDGE_PAIRING_HKDF_INFO_PREFIX = "biliscript-pair-v1:" as const;
const AGENT_BRIDGE_PAIRING_CLIENT_PROOF_PREFIX = "pair-client:" as const;
const AGENT_BRIDGE_PAIRING_SERVER_PROOF_PREFIX = "pair-server:" as const;
const AGENT_BRIDGE_PAIRING_TOKEN_AAD_PREFIX = "biliscript-pair-token:" as const;
const AGENT_BRIDGE_TOKEN_BYTES = 32;
const AGENT_BRIDGE_NONCE_BYTES = 32;

const HEX_64_RE = /^[a-f0-9]{64}$/;
const HEX_64_CI_RE = /^[a-f0-9]{64}$/i;
const PAIRING_CODE_RE = /^\d{4}$/;
const ECDH_RAW_PUBLIC_HEX_RE = /^04[a-f0-9]{128}$/i;
const HEX_EVEN_RE = /^[a-f0-9]+$/i;

export interface AgentBridgeHelloSession {
  readonly helloMessage: AgentBridgeWireHello;
  verifyAck: (nonce: string, hmacHex: unknown) => Promise<boolean>;
}

export interface AgentBridgePairingChallengeStep {
  readonly verifyMessage: {
    type: "pair-verify";
    clientProof: string;
  };
  complete: (serverProof: string, ivHex: string, ciphertextHex: string) => Promise<string>;
}

export interface AgentBridgePairingSession {
  readonly startMessage: {
    type: "pair-start";
    role: "extension";
    version: 1;
    clientPub: string;
    clientNonce: string;
  };
  acceptChallenge: (serverPub: string, serverNonce: string) => Promise<AgentBridgePairingChallengeStep>;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> | null {
  if (typeof hex !== "string" || hex.length === 0 || hex.length % 2 !== 0 || !HEX_EVEN_RE.test(hex)) {
    return null;
  }
  const buffer = new ArrayBuffer(hex.length / 2);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function isValidAgentBridgeToken(value: unknown): value is string {
  return typeof value === "string" && HEX_64_RE.test(value);
}

function normalizeAgentBridgeTokenInput(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return HEX_64_RE.test(trimmed) ? trimmed : null;
}

export function normalizeAgentBridgePairingCode(value: unknown): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const digits = String(value).replace(/[\s-]+/g, "");
  return PAIRING_CODE_RE.test(digits) ? digits : null;
}

function isValidAgentBridgePublicKeyHex(value: unknown): value is string {
  return typeof value === "string" && ECDH_RAW_PUBLIC_HEX_RE.test(value);
}

export function generateAgentBridgeHex(byteLength = AGENT_BRIDGE_TOKEN_BYTES): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

function constantTimeEqualHex(left: string, right: string): boolean {
  if (left.length !== right.length || left.length === 0) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) {
    diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  }
  return diff === 0;
}

async function computeHmacHexWithKeyBytes(keyBytes: Uint8Array<ArrayBuffer>, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return bytesToHex(new Uint8Array(signature));
}

async function computeAgentBridgeHmacHex(token: string, message: string): Promise<string> {
  const encoded = new TextEncoder().encode(token);
  const buffer = new ArrayBuffer(encoded.byteLength);
  const keyBytes = new Uint8Array(buffer);
  keyBytes.set(encoded);
  return computeHmacHexWithKeyBytes(keyBytes, message);
}

export function computeAgentBridgeClientProof(token: string, nonce: string): Promise<string> {
  return computeAgentBridgeHmacHex(token, `${AGENT_BRIDGE_CLIENT_PROOF_PREFIX}${nonce}`);
}

export function computeAgentBridgeServerAck(token: string, nonce: string): Promise<string> {
  return computeAgentBridgeHmacHex(token, nonce);
}

async function verifyAgentBridgeHelloAck(token: string, nonce: string, hmacHex: unknown): Promise<boolean> {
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

export async function createAgentBridgeHelloSession(token: string): Promise<AgentBridgeHelloSession> {
  const nonce = generateAgentBridgeHex(AGENT_BRIDGE_NONCE_BYTES);
  const clientProof = await computeAgentBridgeClientProof(token, nonce);
  return {
    helloMessage: {
      type: "hello",
      role: "extension",
      version: 1,
      capabilities: ["read-only-subtitles"],
      nonce,
      clientProof
    },
    verifyAck: async (ackNonce: string, hmacHex: unknown) => {
      if (ackNonce !== nonce) return false;
      return verifyAgentBridgeHelloAck(token, nonce, hmacHex);
    }
  };
}

async function derivePairingKeys(
  privateKey: CryptoKey,
  serverPublicKeyHex: string,
  clientNonce: string,
  serverNonce: string,
  normalizedCode: string
): Promise<{ macKey: Uint8Array<ArrayBuffer>; encKey: Uint8Array<ArrayBuffer> }> {
  const serverPubBytes = hexToBytes(serverPublicKeyHex);
  if (!serverPubBytes || !isValidAgentBridgePublicKeyHex(serverPublicKeyHex)) {
    throw new Error("服务端配对公钥无效");
  }
  const serverPublicKey = await crypto.subtle.importKey(
    "raw",
    serverPubBytes,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: serverPublicKey },
    privateKey,
    256
  );
  const hkdfKey = await crypto.subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveBits"]);
  const encoder = new TextEncoder();
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode(`${clientNonce}:${serverNonce}`),
      info: encoder.encode(`${AGENT_BRIDGE_PAIRING_HKDF_INFO_PREFIX}${normalizedCode}`)
    },
    hkdfKey,
    512
  );
  const derived = new Uint8Array(derivedBits);
  const macBuffer = new ArrayBuffer(32);
  const macKey = new Uint8Array(macBuffer);
  macKey.set(derived.subarray(0, 32));
  const encBuffer = new ArrayBuffer(32);
  const encKey = new Uint8Array(encBuffer);
  encKey.set(derived.subarray(32, 64));
  return { macKey, encKey };
}

async function verifyPairingServerProof(
  macKey: Uint8Array<ArrayBuffer>,
  clientNonce: string,
  serverNonce: string,
  proofHex: unknown
): Promise<boolean> {
  if (typeof proofHex !== "string" || !HEX_64_CI_RE.test(proofHex)) {
    return false;
  }
  try {
    const expected = await computeHmacHexWithKeyBytes(
      macKey,
      `${AGENT_BRIDGE_PAIRING_SERVER_PROOF_PREFIX}${clientNonce}:${serverNonce}`
    );
    return constantTimeEqualHex(expected, proofHex.toLowerCase());
  } catch {
    return false;
  }
}

async function decryptPairedToken(
  encKey: Uint8Array<ArrayBuffer>,
  ivHex: string,
  ciphertextHex: string,
  clientNonce: string,
  serverNonce: string
): Promise<string> {
  const iv = hexToBytes(ivHex);
  const ciphertext = hexToBytes(ciphertextHex);
  if (!iv || iv.byteLength !== 12 || !ciphertext || ciphertext.byteLength < 17) {
    throw new Error("配对密文格式无效");
  }
  const aesKey = await crypto.subtle.importKey("raw", encKey, { name: "AES-GCM" }, false, ["decrypt"]);
  const aad = new TextEncoder().encode(`${AGENT_BRIDGE_PAIRING_TOKEN_AAD_PREFIX}${clientNonce}:${serverNonce}`);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
    aesKey,
    ciphertext
  );
  const token = new TextDecoder().decode(plainBuffer).trim().toLowerCase();
  if (!isValidAgentBridgeToken(token)) {
    throw new Error("配对返回的凭据格式无效");
  }
  return token;
}

export async function createAgentBridgePairingSession(code: string): Promise<AgentBridgePairingSession> {
  const normalizedCode = normalizeAgentBridgePairingCode(code);
  if (!normalizedCode) {
    throw new Error("配对码无效");
  }
  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );
  const rawPub = await crypto.subtle.exportKey("raw", keyPair.publicKey);
  const clientPub = bytesToHex(new Uint8Array(rawPub));
  const clientNonce = generateAgentBridgeHex(AGENT_BRIDGE_NONCE_BYTES);

  return {
    startMessage: {
      type: "pair-start",
      role: "extension",
      version: 1,
      clientPub,
      clientNonce
    },
    acceptChallenge: async (serverPub: string, serverNonce: string) => {
      if (serverNonce.length < 16) {
        throw new Error("服务端配对随机数无效");
      }
      const { macKey, encKey } = await derivePairingKeys(
        keyPair.privateKey,
        serverPub,
        clientNonce,
        serverNonce,
        normalizedCode
      );
      const clientProof = await computeHmacHexWithKeyBytes(
        macKey,
        `${AGENT_BRIDGE_PAIRING_CLIENT_PROOF_PREFIX}${clientNonce}:${serverNonce}`
      );
      return {
        verifyMessage: {
          type: "pair-verify",
          clientProof
        },
        complete: async (serverProof: string, ivHex: string, ciphertextHex: string) => {
          const verified = await verifyPairingServerProof(macKey, clientNonce, serverNonce, serverProof);
          if (!verified) {
            throw new Error("服务端配对校验失败");
          }
          return decryptPairedToken(encKey, ivHex, ciphertextHex, clientNonce, serverNonce);
        }
      };
    }
  };
}

export async function getStoredAgentBridgeToken(
  storage: Pick<StorageArea, "get"> | undefined = globalThis.chrome?.storage?.local
): Promise<string | null> {
  if (!storage || typeof storage.get !== "function") {
    return null;
  }
  try {
    const data = await storage.get([AGENT_BRIDGE_TOKEN_STORAGE_KEY]);
    const existing = data?.[AGENT_BRIDGE_TOKEN_STORAGE_KEY];
    return isValidAgentBridgeToken(existing) ? existing : null;
  } catch {
    return null;
  }
}

export async function setAgentBridgeToken(
  rawToken: unknown,
  storage: Pick<StorageArea, "set"> | undefined = globalThis.chrome?.storage?.local
): Promise<string> {
  const normalized = normalizeAgentBridgeTokenInput(rawToken);
  if (!normalized) {
    throw new Error("桥接凭据格式无效");
  }
  if (storage && typeof storage.set === "function") {
    await storage.set({ [AGENT_BRIDGE_TOKEN_STORAGE_KEY]: normalized });
  }
  return normalized;
}
