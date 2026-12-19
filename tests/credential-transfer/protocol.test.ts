import { describe, expect, it } from "vitest";
import { receiverFingerprint, sealTransfer } from "../../apps/extension/src/credential-transfer/protocol.js";
import { receiver } from "./receiver.js";

const code = "ABCDEFGHJKLM";
const fingerprint = "A658-E242-267F";
const wrongCode = code.slice(0, -1) + "Q";

function tamper(qr: string): string {
  const chars = qr.split("");
  chars[10] = chars[10] === "A" ? "B" : "A";
  return chars.join("");
}

describe("离线凭据迁移", () => {
  it("按 12 位 Base32 接收码计算慢 KDF 指纹，忽略分隔符与大小写", async () => {
    await expect(receiverFingerprint(" abcd-efgh jklm ")).resolves.toBe(fingerprint);
  });

  it.each([
    ["长度不足", code.slice(1)],
    ["长度超出", code + "A"],
    ["非法字符", code.slice(0, -1) + "0"],
    ["旧版长接收码", "AFYNXWEABE" + "A".repeat(50)]
  ])("拒绝%s的接收码", async (_, invalid) => {
    await expect(receiverFingerprint(invalid)).rejects.toThrow("接收码格式错误");
  });

  it("拒绝用原指纹向另一接收码发送凭据", async () => {
    await expect(sealTransfer(wrongCode, fingerprint, {})).rejects.toThrow("指纹不一致");
  });

  it("用接收码派生的密钥加密，二维码不含明文且每次随机", async () => {
    const secret = "test-secret";
    const first = await sealTransfer(code, fingerprint, { entries: [{ apiKey: secret }] });
    const second = await sealTransfer(code, fingerprint, { entries: [{ apiKey: secret }] });
    expect(first).toMatch(/^BS2:[A-Za-z0-9_-]+$/);
    expect(first).not.toContain(secret);
    expect(second).not.toBe(first);
    const target = await receiver(code);
    const other = await receiver(wrongCode);
    await expect(other.open(first)).rejects.toMatchObject({ name: "OperationError" });
    await expect(target.open(tamper(first))).rejects.toMatchObject({ name: "OperationError" });
    expect(JSON.parse(await target.open(first))).toEqual({ entries: [{ apiKey: secret }] });
  });

  it("序列化失败时不透传凭据内容", async () => {
    const payload = { toJSON() { throw new Error("含有敏感内容的异常"); } };
    await expect(sealTransfer(code, fingerprint, payload)).rejects.toThrow(/^所选凭据无法编码，请检查凭据后重试。$/);
  });

  it("按 UTF-8 字节数预检容量，允许刚好满码，超出一字节即拒绝", async () => {
    const limit = "测".repeat(571) + "aa";
    const text = await sealTransfer(code, fingerprint, limit);
    expect(text).toHaveLength(2331);
    expect(text).toMatch(/^BS2:[A-Za-z0-9_-]+$/);
    await expect(sealTransfer(code, fingerprint, limit + "a")).rejects.toThrow("请减少选择");
  });
});
