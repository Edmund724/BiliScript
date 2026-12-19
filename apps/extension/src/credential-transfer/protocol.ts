import { bytesToBase64, concatBytes } from "@biliscript/core/shared/bytes";

const INVALID_CODE = "接收码格式错误，请重新输入手机上的 12 位接收码。";
const QR_PREFIX = "BS2:";
const QR_V40_M_BYTE_CAPACITY = 2331;
const KDF_ITERATIONS = 600_000;
const KEY_BYTES = 16;
const NONCE_BYTES = 12;
const GCM_TAG_BYTES = 16;
const encoder = new TextEncoder();
const KDF_SALT = encoder.encode("BiliScript:credentials:v2:kdf");
const QR_AAD = encoder.encode("BiliScript:credentials:v2:qr");
const FINGERPRINT_LABEL = encoder.encode("BiliScript:credentials:v2:fingerprint");

async function deriveReceiver(code: string) {
  const compact = code.replace(/[\s-]/g, "");
  if (!/^[A-Za-z2-7]{12}$/.test(compact)) throw new Error(INVALID_CODE);
  const canonical = compact.toUpperCase();
  try {
    const password = await crypto.subtle.importKey("raw", encoder.encode(canonical), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits({
      name: "PBKDF2", salt: KDF_SALT, iterations: KDF_ITERATIONS, hash: "SHA-256"
    }, password, KEY_BYTES * 8);
    const keyBytes = new Uint8Array(bits);
    const fingerprintInput = new Uint8Array(concatBytes(FINGERPRINT_LABEL, keyBytes));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", fingerprintInput));
    const hex = Array.from(digest.subarray(0, 6), byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
    const fingerprint = hex.slice(0, 4) + "-" + hex.slice(4, 8) + "-" + hex.slice(8, 12);
    const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
    return { key, fingerprint };
  } catch {
    throw new Error("无法计算接收码指纹，请重新打开扩展页面后重试。");
  }
}

export async function receiverFingerprint(code: string): Promise<string> {
  return (await deriveReceiver(code)).fingerprint;
}

function encodePayload(payload: unknown) {
  try {
    const json = JSON.stringify(payload);
    if (json !== undefined) return encoder.encode(json);
  } catch {
    throw new Error("所选凭据无法编码，请检查凭据后重试。");
  }
  throw new Error("未找到可迁移的凭据，请重新选择。");
}

export async function sealTransfer(code: string, confirmedFingerprint: string, payload: unknown): Promise<string> {
  const receiver = await deriveReceiver(code);
  if (receiver.fingerprint !== confirmedFingerprint) {
    throw new Error("接收码指纹不一致，请重新核对手机上的指纹。");
  }
  const plaintext = encodePayload(payload);
  const sealedSize = NONCE_BYTES + plaintext.byteLength + GCM_TAG_BYTES;
  if (QR_PREFIX.length + Math.ceil(sealedSize * 4 / 3) > QR_V40_M_BYTE_CAPACITY) {
    throw new Error("所选凭据超过单个二维码的容量，请减少选择后分批迁移。");
  }
  let text: string;
  try {
    const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({
      name: "AES-GCM", iv: nonce, additionalData: QR_AAD, tagLength: GCM_TAG_BYTES * 8
    }, receiver.key, plaintext));
    const data = bytesToBase64(concatBytes(nonce, ciphertext));
    text = QR_PREFIX + data.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  } catch {
    throw new Error("凭据加密失败，请重试。");
  }
  return text;
}
