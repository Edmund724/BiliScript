// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createSha256Hasher, sha256Hex } from "../../apps/extension/src/asr/sha256-stream.js";

async function subtleSha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

describe("流式 SHA-256 哈希计算（asr/sha256-stream）", () => {
  it("与标准 FIPS 180-4 向量一致（空串、abc 与 55/56/64 字节块边界）", async () => {
    const enc = new TextEncoder();
    expect(sha256Hex(new Uint8Array(0))).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
    expect(sha256Hex(enc.encode("abc"))).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    for (const size of [1, 55, 56, 57, 63, 64, 65, 128, 1024]) {
      const data = new Uint8Array(size);
      for (let i = 0; i < size; i += 1) {
        data[i] = (i * 31 + 17) & 0xff;
      }
      expect(sha256Hex(data)).toBe(await subtleSha256Hex(data));
    }
  });

  it("任意不均匀分块流式写入与 Web Crypto SHA-256 逐位一致", async () => {
    const totalSize = 131_077;
    const data = new Uint8Array(totalSize);
    for (let i = 0; i < totalSize; i += 1) {
      data[i] = ((i * 131) ^ (i >>> 3)) & 0xff;
    }
    const chunkSizes = [1, 7, 19, 64, 63, 65, 257, 4096, 16384];
    const hasher = createSha256Hasher();
    let offset = 0;
    let step = 0;
    while (offset < totalSize) {
      const size = chunkSizes[step % chunkSizes.length] ?? 1024;
      const end = Math.min(offset + size, totalSize);
      hasher.update(data.subarray(offset, end));
      offset = end;
      step += 1;
    }
    const hex = hasher.digestHex();
    expect(hex).toBe(await subtleSha256Hex(data));
    expect(hasher.digestHex()).toBe(hex);
    expect(() => hasher.update(new Uint8Array([1]))).toThrow(/finalized/i);
  });
});
