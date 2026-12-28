declare function __winterEncode(text: string): Uint8Array<ArrayBuffer>;
declare function __winterDecode(bytes: Uint8Array, fatal: boolean, stream: boolean): string | null;
declare function __winterBase64(bytes: Uint8Array): string;
declare function __winterUnbase64(data: string): Uint8Array;
declare function __winterSha256(bytes: Uint8Array): Uint8Array<ArrayBuffer>;
declare function __winterHmac(key: Uint8Array, bytes: Uint8Array): Uint8Array<ArrayBuffer>;
declare function __winterRandom(count: number): Uint8Array;
declare function __winterHmacSha1(key: Uint8Array, bytes: Uint8Array): Uint8Array<ArrayBuffer>;
declare function __winterUuid(): string;
declare function __winterSegments(text: string, locale: string, granularity: string): string;

function bytes(input: BufferSource): Uint8Array {
  return ArrayBuffer.isView(input)
    ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
    : new Uint8Array(input);
}

function nativeBytes(input: BufferSource) {
  const view = bytes(input);
  return view.byteLength === view.buffer.byteLength ? view : view.slice();
}

function join(parts: Uint8Array[]) {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

class WorkerTextEncoder implements TextEncoder {
  readonly encoding = "utf-8";

  encode(input = "") {
    return __winterEncode(String(input).replace(/[\ud800-\udfff]/gu, "\ufffd"));
  }

  encodeInto(source: string, destination: Uint8Array) {
    const data = this.encode(source);
    let written = Math.min(destination.length, data.length);
    while (written < data.length && (data[written]! & 0xc0) === 0x80) written--;
    destination.set(data.subarray(0, written));
    let read = 0;
    for (let i = 0; i < written; i++) {
      const byte = data[i]!;
      if (byte < 0x80 || byte >= 0xc0) read += byte >= 0xf0 ? 2 : 1;
    }
    return { read, written };
  }
}

class WorkerTextDecoder implements TextDecoder {
  readonly encoding = "utf-8";
  readonly fatal: boolean;
  readonly ignoreBOM: boolean;
  #pending = new Uint8Array();
  #started = false;

  constructor(label = "utf-8", options: TextDecoderOptions = {}) {
    if (!/^utf-?8$/i.test(label.trim())) throw new RangeError("只支持 UTF-8 编码");
    this.fatal = !!options.fatal;
    this.ignoreBOM = !!options.ignoreBOM;
  }

  decode(input: BufferSource = new Uint8Array(), { stream = false }: TextDecodeOptions = {}) {
    const data = this.#pending.length ? join([this.#pending, bytes(input)]) : nativeBytes(input);
    const result = __winterDecode(data, this.fatal, stream);
    if (result == null) {
      this.#pending = new Uint8Array();
      this.#started = false;
      throw new TypeError("UTF-8 字节序列无效");
    }
    const [text, remaining]: [string, number] = JSON.parse(result);
    this.#pending = data.slice(data.length - remaining);
    const stripBom = !this.#started && !this.ignoreBOM;
    this.#started = stream && (this.#started || text.length > 0);
    return stripBom ? text.replace(/^\ufeff/, "") : text;
  }
}

const material = new WeakMap<CryptoKey, { raw: Uint8Array; sign: typeof __winterHmac }>();

function algorithmName(algorithm?: string | { name: string }) {
  return (typeof algorithm === "string" ? algorithm : algorithm?.name)?.toUpperCase();
}

const workerCrypto: Crypto = {
  randomUUID: __winterUuid,
  getRandomValues(array) {
    if (!ArrayBuffer.isView(array) || !/^\[object (?:Big)?U?Int(?:8|16|32|64)(?:Clamped)?Array\]$/i.test(Object.prototype.toString.call(array))) {
      throw new TypeError("随机数据需要整数类型数组");
    }
    if (array.byteLength > 65536) throw new RangeError("随机数据最多 65536 字节");
    bytes(array).set(__winterRandom(array.byteLength));
    return array;
  },
  subtle: {
    async digest(algorithm, data) {
      if (algorithmName(algorithm) !== "SHA-256") throw new TypeError("只支持 SHA-256 摘要");
      return __winterSha256(nativeBytes(data)).buffer;
    },
    async importKey(format, keyData, algorithm, extractable, keyUsages) {
      const hash = typeof algorithm === "string" ? undefined : algorithmName(algorithm.hash);
      if (format !== "raw" || algorithmName(algorithm) !== "HMAC"
        || (hash !== "SHA-256" && hash !== "SHA-1") || !keyData.byteLength
        || !keyUsages.length || keyUsages.some(usage => usage !== "sign" && usage !== "verify")) {
        throw new TypeError("需要 HMAC-SHA256 或 HMAC-SHA1 原始密钥");
      }
      const key: CryptoKey = Object.freeze({
        type: "secret",
        algorithm: Object.freeze({ name: "HMAC", hash: Object.freeze({ name: hash }) }),
        extractable,
        usages: Object.freeze([...keyUsages])
      });
      material.set(key, { raw: bytes(keyData).slice(), sign: hash === "SHA-1" ? __winterHmacSha1 : __winterHmac });
      return key;
    },
    async sign(algorithm, key, data) {
      const entry = material.get(key);
      if (!entry || algorithmName(algorithm) !== "HMAC" || !key.usages.includes("sign")) {
        throw new TypeError("需要允许签名的 HMAC 密钥");
      }
      return entry.sign(entry.raw, nativeBytes(data)).buffer;
    }
  }
};

class WorkerSegmenter {
  #locale: string;
  #granularity: string;

  constructor(locales: string | string[] = "zh", { granularity = "grapheme" } = {}) {
    this.#locale = typeof locales === "string" ? locales : locales[0] ?? "zh";
    this.#granularity = granularity;
  }

  *segment(input: string) {
    const boundaries: (number | boolean)[] = JSON.parse(__winterSegments(input, this.#locale, this.#granularity));
    let index = 0;
    for (let i = 0; i < boundaries.length; i += 2) {
      const end = Number(boundaries[i]);
      const segment = input.slice(index, end);
      const isWordLike = this.#granularity === "word" ? Boolean(boundaries[i + 1]) : undefined;
      yield { segment, index, input, isWordLike };
      index = end;
    }
  }
}

export class WorkerBlob implements Blob {
  readonly type: string;
  #data: Uint8Array<ArrayBuffer>;

  constructor(parts: BlobPart[] = [], { type = "" }: BlobPropertyBag = {}) {
    this.type = /[^\x20-\x7e]/.test(type) ? "" : type.toLowerCase();
    this.#data = join(parts.map(part => {
      if (typeof part === "string") return new WorkerTextEncoder().encode(part);
      if (part instanceof WorkerBlob) return part.#data;
      if (part instanceof ArrayBuffer || ArrayBuffer.isView(part)) return bytes(part);
      throw new TypeError("无效的 Blob 数据");
    }));
  }

  get size() { return this.#data.byteLength; }
  slice(start?: number, end?: number, type = "") { return new WorkerBlob([this.#data.subarray(start, end)], { type }); }
  async arrayBuffer() { return this.#data.slice().buffer; }
  async bytes() { return this.#data.slice(); }
  async text() { return new WorkerTextDecoder().decode(this.#data); }
}

export const binary = {
  TextEncoder: WorkerTextEncoder,
  TextDecoder: WorkerTextDecoder,
  crypto: workerCrypto,
  Intl: Object.assign(typeof Intl === "undefined" ? {} : Intl, { Segmenter: WorkerSegmenter }),
  Blob: WorkerBlob,
  btoa(text: string) {
    if (/[^\x00-\xff]/.test(text)) throw new TypeError("btoa 仅接受单字节字符");
    return __winterBase64(Uint8Array.from(text, char => char.charCodeAt(0)));
  },
  atob(encoded: string) {
    const data = encoded.replace(/[\t\n\f\r ]/g, "");
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 === 1 || (data.includes("=") && data.length % 4)) {
      throw new TypeError("Base64 数据无效");
    }
    const raw = __winterUnbase64(data);
    let text = "";
    for (let i = 0; i < raw.length; i += 4096) text += String.fromCharCode(...raw.subarray(i, i + 4096));
    return text;
  }
};
