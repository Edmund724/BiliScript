const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
]);

const HEX_CHARS = "0123456789abcdef";

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

export interface Sha256Hasher {
  update(chunk: Uint8Array): void;
  digestHex(): string;
}

export function createSha256Hasher(): Sha256Hasher {
  const state = new Uint32Array(SHA256_INIT);
  const w = new Uint32Array(64);
  const block = new Uint8Array(64);
  const blockView = new DataView(block.buffer);
  let blockOffset = 0;
  let totalBytes = 0;
  let finalized = false;

  function compress(source: Uint8Array, offset: number): void {
    for (let i = 0; i < 16; i += 1) {
      const idx = offset + i * 4;
      w[i] =
        (((source[idx] ?? 0) << 24) |
          ((source[idx + 1] ?? 0) << 16) |
          ((source[idx + 2] ?? 0) << 8) |
          (source[idx + 3] ?? 0)) >>>
        0;
    }
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15] ?? 0;
      const w2 = w[i - 2] ?? 0;
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      w[i] = ((w[i - 16] ?? 0) + s0 + (w[i - 7] ?? 0) + s1) >>> 0;
    }

    let a = state[0] ?? 0;
    let b = state[1] ?? 0;
    let c = state[2] ?? 0;
    let d = state[3] ?? 0;
    let e = state[4] ?? 0;
    let f = state[5] ?? 0;
    let g = state[6] ?? 0;
    let h = state[7] ?? 0;

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + (SHA256_K[i] ?? 0) + (w[i] ?? 0)) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    state[0] = ((state[0] ?? 0) + a) >>> 0;
    state[1] = ((state[1] ?? 0) + b) >>> 0;
    state[2] = ((state[2] ?? 0) + c) >>> 0;
    state[3] = ((state[3] ?? 0) + d) >>> 0;
    state[4] = ((state[4] ?? 0) + e) >>> 0;
    state[5] = ((state[5] ?? 0) + f) >>> 0;
    state[6] = ((state[6] ?? 0) + g) >>> 0;
    state[7] = ((state[7] ?? 0) + h) >>> 0;
  }

  return {
    update(chunk: Uint8Array): void {
      if (finalized) {
        throw new Error("SHA-256 hasher already finalized");
      }
      const len = chunk.byteLength;
      if (len === 0) return;
      totalBytes += len;
      let offset = 0;
      if (blockOffset > 0) {
        const needed = 64 - blockOffset;
        if (len < needed) {
          block.set(chunk, blockOffset);
          blockOffset += len;
          return;
        }
        block.set(chunk.subarray(0, needed), blockOffset);
        compress(block, 0);
        blockOffset = 0;
        offset = needed;
      }
      while (offset + 64 <= len) {
        compress(chunk, offset);
        offset += 64;
      }
      if (offset < len) {
        block.set(chunk.subarray(offset), 0);
        blockOffset = len - offset;
      }
    },

    digestHex(): string {
      if (!finalized) {
        finalized = true;
        block[blockOffset] = 0x80;
        blockOffset += 1;
        if (blockOffset > 56) {
          block.fill(0, blockOffset, 64);
          compress(block, 0);
          blockOffset = 0;
        }
        block.fill(0, blockOffset, 56);
        const totalBitsHigh = Math.floor(totalBytes / 0x20000000);
        const totalBitsLow = (totalBytes * 8) >>> 0;
        blockView.setUint32(56, totalBitsHigh >>> 0, false);
        blockView.setUint32(60, totalBitsLow, false);
        compress(block, 0);
      }
      let out = "";
      for (let i = 0; i < 8; i += 1) {
        const word = state[i] ?? 0;
        for (let shift = 28; shift >= 0; shift -= 4) {
          out += HEX_CHARS[(word >>> shift) & 0x0f] ?? "0";
        }
      }
      return out;
    }
  };
}

export function sha256Hex(data: Uint8Array): string {
  const hasher = createSha256Hasher();
  hasher.update(data);
  return hasher.digestHex();
}
