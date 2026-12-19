const encoder = new TextEncoder();
const QR_PREFIX = "BS2:";
const NONCE_BYTES = 12;

function randomCode(): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), byte => alphabet[byte & 31]).join("");
}

export async function receiver(code = randomCode()) {
  const password = await crypto.subtle.importKey("raw", encoder.encode(code), "PBKDF2", false, ["deriveBits"]);
  const bytes = await crypto.subtle.deriveBits({
    name: "PBKDF2", salt: encoder.encode("BiliScript:credentials:v2:kdf"), iterations: 600_000, hash: "SHA-256"
  }, password, 128);
  const key = await crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["decrypt"]);
  const label = encoder.encode("BiliScript:credentials:v2:fingerprint");
  const digest = new DataView(await crypto.subtle.digest("SHA-256", new Uint8Array([...label, ...new Uint8Array(bytes)])));
  const fingerprint = [0, 2, 4].map(offset => digest.getUint16(offset).toString(16).padStart(4, "0")).join("-").toUpperCase();

  async function open(qr: string): Promise<string> {
    if (!qr.startsWith(QR_PREFIX)) throw new Error("迁移二维码版本不匹配");
    const encoded = qr.slice(QR_PREFIX.length).replaceAll("-", "+").replaceAll("_", "/");
    const data = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const plaintext = await crypto.subtle.decrypt({
      name: "AES-GCM", iv: data.subarray(0, NONCE_BYTES), tagLength: 128,
      additionalData: encoder.encode("BiliScript:credentials:v2:qr")
    }, key, data.subarray(NONCE_BYTES));
    return new TextDecoder("utf-8", { fatal: true }).decode(plaintext);
  }

  return { code, fingerprint, open };
}
