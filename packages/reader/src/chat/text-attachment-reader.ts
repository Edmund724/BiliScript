import {
  TEXT_ATTACHMENT_MAX_BYTES,
  TEXT_ATTACHMENT_MAX_COUNT,
  normalizeTextAttachmentMime,
  sanitizeTextAttachmentName,
  type TextAttachmentPart
} from "@biliscript/core/shared/text-attachments";

export type TextAttachmentRejectReason =
  | "too-many"
  | "too-large"
  | "empty"
  | "unsupported-office-pdf"
  | "binary"
  | "invalid-utf8"
  | "read-failed";

export class TextAttachmentRejectError extends Error {
  readonly reason: TextAttachmentRejectReason;
  readonly fileName: string;

  constructor(reason: TextAttachmentRejectReason, fileName = "") {
    super(formatTextAttachmentRejectMessage(fileName, reason));
    this.name = "TextAttachmentRejectError";
    this.reason = reason;
    this.fileName = fileName;
  }
}

const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|bmp|avif|heic|heif|tiff?)$/;
const OFFICE_PDF_EXT_RE = /\.(?:pdf|docx?|xlsx?|pptx?|od[tsp]|rtf)$/;
const BINARY_EXT_RE =
  /\.(?:zip|rar|7z|tar|gz|tgz|bz2|xz|zst|lz4|exe|dll|so|dylib|bin|dat|dmg|iso|img|msi|apk|ipa|jar|war|class|py[co]|wasm|o|obj|a|lib|mp[34]|wav|flac|ogg|m4[av]|aac|opus|wma|mkv|avi|mov|webm|flv|wmv|ttf|otf|woff2?|eot|ico|icns|psd|ai|sketch|fig|sqlite3?|db|mdb|parquet|arrow|pb|onnx|pth?|ckpt|safetensors|gguf)$/;
const OFFICE_PDF_MIME_RE =
  /^(?:application\/(?:pdf|msword|vnd\.ms-(?:excel|powerpoint)|rtf)|text\/rtf)$|^application\/vnd\.(?:openxmlformats-officedocument|oasis\.opendocument)\./;
const BINARY_MIME_RE =
  /^(?:audio|video|font)\/|^application\/(?:zip|x-zip-compressed|x-rar-compressed|vnd\.rar|x-7z-compressed|gzip|x-gzip|x-tar|x-bzip2|x-xz|wasm|java-archive|x-msdownload|x-executable|x-mach-binary|x-elf|vnd\.sqlite3|x-sqlite3)$/;
const MAGIC_HEX =
  "504b0304 504b0506 1f8b 377abcaf271c 7f454c46 0061736d 89504e470d0a1a0a ffd8ff 47494638 d0cf11e0a1b11ae1 53514c69746520666f726d6174203300".split(" ");

function extractExt(fileName: string): string {
  const clean = String(fileName || "").trim().toLowerCase();
  const base = clean.slice(Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\")) + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot) : "";
}

function stripMime(rawMime: string | undefined): string {
  return String(rawMime || "").split(";")[0]?.trim().toLowerCase() ?? "";
}

function hasHexMagic(bytes: Uint8Array, hex: string): boolean {
  const len = hex.length >> 1;
  if (bytes.byteLength < len) return false;
  for (let i = 0; i < len; i += 1) {
    if (bytes[i] !== Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)) return false;
  }
  return true;
}

export function isLikelyImageFile(file: Pick<File, "name" | "type">): boolean {
  const mime = stripMime(file.type);
  if (mime.startsWith("image/") && mime !== "image/svg+xml") return true;
  return (!mime || mime === "application/octet-stream") && IMAGE_EXT_RE.test(extractExt(file.name));
}

export function detectUnsupportedBinaryFile(
  fileName: string,
  rawMime = "",
  bytes?: Uint8Array
): "unsupported-office-pdf" | "binary" | null {
  const ext = extractExt(fileName);
  const mime = stripMime(rawMime);
  if (OFFICE_PDF_EXT_RE.test(ext) || OFFICE_PDF_MIME_RE.test(mime)) return "unsupported-office-pdf";
  if (BINARY_EXT_RE.test(ext) || BINARY_MIME_RE.test(mime) || (mime.startsWith("image/") && mime !== "image/svg+xml")) {
    return "binary";
  }
  if (!bytes || bytes.byteLength === 0) return null;
  if (hasHexMagic(bytes, "255044462d")) return "unsupported-office-pdf";
  if (MAGIC_HEX.some((sig) => hasHexMagic(bytes, sig))) return "binary";
  if (bytes.byteLength >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))) {
    return "binary";
  }
  const n = Math.min(bytes.byteLength, 8192);
  let bad = 0;
  for (let i = 0; i < n; i += 1) {
    const b = bytes[i]!;
    if (b === 0) return "binary";
    if (b < 0x20 && b !== 9 && b !== 10 && b !== 13 && b !== 12 && b !== 8 && b !== 27) bad += 1;
  }
  return n > 0 && bad / n > 0.01 ? "binary" : null;
}

const REJECT_TEXT: Record<TextAttachmentRejectReason, (l: string) => string> = {
  "too-many": () => `一条消息最多 ${TEXT_ATTACHMENT_MAX_COUNT} 个文本附件`,
  "too-large": (l) => `${l}超过 ${Math.round(TEXT_ATTACHMENT_MAX_BYTES / 1024)} KB 上限，无法添加`,
  empty: (l) => `${l}为空文件，无法添加`,
  "unsupported-office-pdf": (l) => `暂不支持 PDF 或 Office 文档${l}，请转为纯文本或 Markdown 后添加`,
  binary: (l) => `不支持二进制文件${l}，仅支持 UTF-8 纯文本、代码、日志等文本文件`,
  "invalid-utf8": (l) => `${l}不是有效的 UTF-8 纯文本文件，请转换编码后重试`,
  "read-failed": (l) => `读取文件${l}失败，请重试`
};

export function formatTextAttachmentRejectMessage(fileName: string, reason: TextAttachmentRejectReason): string {
  return REJECT_TEXT[reason](fileName.trim() ? `「${sanitizeTextAttachmentName(fileName)}」` : "该文件");
}

export function decodeUtf8TextAttachment(fileName: string, rawMime: string, bytes: Uint8Array): TextAttachmentPart {
  const name = sanitizeTextAttachmentName(fileName);
  if (bytes.byteLength === 0) throw new TextAttachmentRejectError("empty", name);
  if (bytes.byteLength > TEXT_ATTACHMENT_MAX_BYTES) throw new TextAttachmentRejectError("too-large", name);
  const binaryKind = detectUnsupportedBinaryFile(name, rawMime, bytes);
  if (binaryKind) throw new TextAttachmentRejectError(binaryKind, name);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new TextAttachmentRejectError("invalid-utf8", name);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!text) throw new TextAttachmentRejectError("empty", name);
  return { name, mime: normalizeTextAttachmentMime(name, rawMime), content: text, byteLength: bytes.byteLength };
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") return new Uint8Array(await blob.arrayBuffer());
  const buf = await new Promise<ArrayBuffer>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => (r.result instanceof ArrayBuffer ? resolve(r.result) : reject(new Error("read")));
    r.onerror = () => reject(r.error ?? new Error("read"));
    r.readAsArrayBuffer(blob);
  });
  return new Uint8Array(buf);
}

export async function readTextAttachmentFile(file: File): Promise<TextAttachmentPart> {
  const name = sanitizeTextAttachmentName(file.name);
  const preBinary = detectUnsupportedBinaryFile(name, file.type);
  if (preBinary) throw new TextAttachmentRejectError(preBinary, name);
  if (file.size === 0) throw new TextAttachmentRejectError("empty", name);
  if (file.size > TEXT_ATTACHMENT_MAX_BYTES) throw new TextAttachmentRejectError("too-large", name);
  let bytes: Uint8Array;
  try {
    bytes = await readBlobBytes(file);
  } catch {
    throw new TextAttachmentRejectError("read-failed", name);
  }
  return decodeUtf8TextAttachment(name, file.type, bytes);
}
