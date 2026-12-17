import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { receiverFingerprint, sealTransfer } from "../../apps/extension/src/credential-transfer/protocol.js";

const code = "AFYNXWEABE" + "A".repeat(50);
const fingerprint = "4CEB-85AD-627A";
const expiresAt = Date.UTC(2030, 0, 1);

describe("离线凭据迁移", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(expiresAt - 60_000);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("按无分隔符大写接收码计算指纹", async () => {
    await expect(receiverFingerprint("  afynx- weabe\n" + "a".repeat(50))).resolves.toBe(fingerprint);
  });

  it.each([
    ["长度不足", code.slice(1)],
    ["版本错误", "B" + code.slice(1)],
    ["非法字符", code.slice(0, -1) + "0"],
    ["填充位非零", code.slice(0, -1) + "B"]
  ])("拒绝%s的接收码", async (_, invalid) => {
    await expect(receiverFingerprint(invalid)).rejects.toThrow("接收码格式错误");
  });

  it("确认指纹后，生成二维码时重新检查有效期", async () => {
    const confirmed = await receiverFingerprint(code);
    vi.setSystemTime(expiresAt);
    await expect(sealTransfer(code, confirmed, {})).rejects.toThrow("接收码已过期");
  });

  it("拒绝用原指纹向另一接收码发送凭据", async () => {
    await expect(sealTransfer(code.slice(0, -1) + "Q", fingerprint, {})).rejects.toThrow("指纹不一致");
  });

  it("拒绝全零公钥且不透传加密库异常", async () => {
    const invalid = "AFYNXWEA" + "A".repeat(52);
    await expect(sealTransfer(invalid, await receiverFingerprint(invalid), {}))
      .rejects.toThrow(/^凭据加密失败，请在手机上生成新接收码后重试。$/);
  });

  it("序列化失败时不透传凭据内容", async () => {
    const payload = { toJSON() { throw new Error("含有敏感内容的异常"); } };
    await expect(sealTransfer(code, fingerprint, payload)).rejects.toThrow(/^所选凭据无法编码，请检查凭据后重试。$/);
  });

  it("按 UTF-8 字节数预检容量，允许刚好满码，超出一字节即拒绝", async () => {
    const limit = "测".repeat(565);
    const text = await sealTransfer(code, fingerprint, limit);
    expect(text).toHaveLength(2331);
    expect(text).toMatch(/^BS1:[A-Za-z0-9_-]+$/);
    await expect(sealTransfer(code, fingerprint, limit + "a")).rejects.toThrow("请减少选择");
  });
});
