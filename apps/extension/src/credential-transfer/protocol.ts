import { bytesToBase64, concatBytes } from "@biliscript/core/shared/bytes";
import { Aes128Gcm, CipherSuite, HkdfSha256 } from "@hpke/core";
import { DhkemX25519HkdfSha256 } from "@hpke/dhkem-x25519";

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const INVALID_CODE = "接收码格式错误，请重新输入手机上显示的接收码。";
const QR_PREFIX = "BS1:";
const QR_V40_M_BYTE_CAPACITY = 2331;
const suite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes128Gcm()
});
const encoder = new TextEncoder();

function checkExpiry(expiresAt: number): void {
  if (Date.now() >= expiresAt) throw new Error("接收码已过期，请在手机上生成新接收码。");
}

async function parseReceiver(code: string) {
  const compact = code.replace(/[\s-]/g, "");
  if (!/^[A-Za-z2-7]{60}$/.test(compact)) throw new Error(INVALID_CODE);
  const canonical = compact.toUpperCase();
  const bytes = new Uint8Array(37);
  let buffer = 0;
  let bits = 0;
  let offset = 0;
  for (const char of canonical) {
    buffer = (buffer << 5) | BASE32.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = buffer >>> bits;
      buffer &= (1 << bits) - 1;
    }
  }
  if (buffer !== 0 || bytes[0] !== 1) throw new Error(INVALID_CODE);
  const expiresAt = new DataView(bytes.buffer).getUint32(1) * 1000;
  checkExpiry(expiresAt);
  const info = encoder.encode("BiliScript:credentials:v1:" + canonical);
  try {
    const digest = new DataView(await crypto.subtle.digest("SHA-256", info));
    const fingerprint = [0, 2, 4]
      .map(i => digest.getUint16(i).toString(16).padStart(4, "0"))
      .join("-").toUpperCase();
    return { publicKey: bytes.slice(5), info, fingerprint, expiresAt };
  } catch {
    throw new Error("无法计算接收码指纹，请重新打开扩展页面后重试。");
  }
}

export async function receiverFingerprint(code: string): Promise<string> {
  return (await parseReceiver(code)).fingerprint;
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
  const receiver = await parseReceiver(code);
  if (receiver.fingerprint !== confirmedFingerprint) {
    throw new Error("接收码指纹不一致，请重新核对手机上的指纹。");
  }
  const plaintext = encodePayload(payload);
  const sealedSize = suite.kem.encSize + plaintext.byteLength + suite.aead.tagSize;
  if (QR_PREFIX.length + Math.ceil(sealedSize * 4 / 3) > QR_V40_M_BYTE_CAPACITY) {
    throw new Error("所选凭据超过单个二维码的容量，请减少选择后分批迁移。");
  }
  let text: string;
  try {
    const recipientPublicKey = await suite.kem.deserializePublicKey(receiver.publicKey);
    const { enc, ct } = await suite.seal({ recipientPublicKey, info: receiver.info }, plaintext);
    const data = bytesToBase64(concatBytes(new Uint8Array(enc), new Uint8Array(ct)));
    text = QR_PREFIX + data.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  } catch {
    throw new Error("凭据加密失败，请在手机上生成新接收码后重试。");
  }
  checkExpiry(receiver.expiresAt);
  return text;
}
