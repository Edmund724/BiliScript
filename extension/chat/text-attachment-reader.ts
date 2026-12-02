import {
  TEXT_ATTACHMENT_MAX_BYTES,
  TEXT_ATTACHMENT_MAX_COUNT,
  normalizeTextAttachmentMime,
  sanitizeTextAttachmentName,
  type TextAttachmentPart
} from "../shared/text-attachments.js";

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

const IMAGE_EXTS = new Set(
  ".png .jpg .jpeg .webp .gif .bmp .avif .heic .heif .tif .tiff".split(" ")
);

const OFFICE_PDF_EXTS = new Set(
  ".pdf .doc .docx .xls .xlsx .ppt .pptx .odt .ods .odp .rtf".split(" ")
);

const BINARY_EXTS = new Set(
  ".zip .rar .7z .tar .gz .tgz .bz2 .xz .zst .lz4 .exe .dll .so .dylib .bin .dat .dmg .iso .img .msi .apk .ipa .jar .war .class .pyc .pyo .wasm .o .obj .a .lib .mp3 .wav .flac .ogg .m4a .aac .opus .wma .mp4 .mkv .avi .mov .webm .flv .wmv .m4v .ttf .otf .woff .woff2 .eot .ico .icns .psd .ai .sketch .fig .sqlite .sqlite3 .db .mdb .parquet .arrow .pb .onnx .pt .pth .ckpt .safetensors .gguf".split(
    " "
  )
);

const OFFICE_PDF_MIMES = new Set([
  "application/pdf",
  "application/msword",
  "application/vnd.ms-excel",
  "application/vnd.ms-powerpoint",
  "application/rtf",
  "text/rtf"
]);

const BINARY_MIMES = new Set(
  "zip x-zip-compressed x-rar-compressed vnd.rar x-7z-compressed gzip x-gzip x-tar x-bzip2 x-xz wasm java-archive x-msdownload x-executable x-mach-binary x-elf vnd.sqlite3 x-sqlite3"
    .split(" ")
    .map((sub) => `application/${sub}`)
);

const MAGIC_SIGNATURES: ReadonlyArray<readonly number[]> = [
  [0x50, 0x4b, 0x03, 0x04],
  [0x50, 0x4b, 0x05, 0x06],
  [0x1f, 0x8b],
  [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c],
  [0x7f, 0x45, 0x4c, 0x46],
  [0x00, 0x61, 0x73, 0x6d],
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  [0xff, 0xd8, 0xff],
  [0x47, 0x49, 0x46, 0x38],
  [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1],
  [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00]
];

function extractExt(fileName: string): string {
  const clean = String(fileName || "").trim().toLowerCase();
  const base = clean.slice(Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\")) + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot) : "";
}

function stripMime(rawMime: string | undefined): string {
  return String(rawMime || "").split(";")[0]?.trim().toLowerCase() ?? "";
}

function hasMagic(bytes: Uint8Array, sig: readonly number[]): boolean {
  if (bytes.byteLength < sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (bytes[i] !== sig[i]) return false;
  }
  return true;
}

export function isLikelyImageFile(file: Pick<File, "name" | "type">): boolean {
  const mime = stripMime(file.type);
  if (mime.startsWith("image/") && mime !== "image/svg+xml") return true;
  return (!mime || mime === "application/octet-stream") && IMAGE_EXTS.has(extractExt(file.name));
}

export function detectUnsupportedBinaryFile(
  fileName: string,
  rawMime = "",
  bytes?: Uint8Array
): "unsupported-office-pdf" | "binary" | null {
  const ext = extractExt(fileName);
  const mime = stripMime(rawMime);
  if (
    OFFICE_PDF_EXTS.has(ext) ||
    OFFICE_PDF_MIMES.has(mime) ||
    mime.startsWith("application/vnd.openxmlformats-officedocument.") ||
    mime.startsWith("application/vnd.oasis.opendocument.")
  ) {
    return "unsupported-office-pdf";
  }
  if (
    BINARY_EXTS.has(ext) ||
    BINARY_MIMES.has(mime) ||
    mime.startsWith("audio/") ||
    mime.startsWith("video/") ||
    mime.startsWith("font/") ||
    (mime.startsWith("image/") && mime !== "image/svg+xml")
  ) {
    return "binary";
  }
  if (!bytes || bytes.byteLength === 0) return null;
  if (hasMagic(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return "unsupported-office-pdf";
  if (MAGIC_SIGNATURES.some((sig) => hasMagic(bytes, sig))) return "binary";
  if (
    bytes.byteLength >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  ) {
    return "binary";
  }
  const sampleLength = Math.min(bytes.byteLength, 8192);
  let badControls = 0;
  for (let i = 0; i < sampleLength; i += 1) {
    const b = bytes[i]!;
    if (b === 0x00) return "binary";
    if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d && b !== 0x0c && b !== 0x08 && b !== 0x1b) {
      badControls += 1;
    }
  }
  return sampleLength > 0 && badControls / sampleLength > 0.01 ? "binary" : null;
}

export function formatTextAttachmentRejectMessage(
  fileName: string,
  reason: TextAttachmentRejectReason
): string {
  const label = fileName.trim() ? `「${sanitizeTextAttachmentName(fileName)}」` : "该文件";
  switch (reason) {
    case "too-many":
      return `一条消息最多 ${TEXT_ATTACHMENT_MAX_COUNT} 个文本附件`;
    case "too-large":
      return `${label}超过 ${Math.round(TEXT_ATTACHMENT_MAX_BYTES / 1024)} KB 上限，无法添加`;
    case "empty":
      return `${label}为空文件，无法添加`;
    case "unsupported-office-pdf":
      return `暂不支持 PDF 或 Office 文档${label}，请转为纯文本或 Markdown 后添加`;
    case "binary":
      return `不支持二进制文件${label}，仅支持 UTF-8 纯文本、代码、日志等文本文件`;
    case "invalid-utf8":
      return `${label}不是有效的 UTF-8 纯文本文件，请转换编码后重试`;
    case "read-failed":
      return `读取文件${label}失败，请重试`;
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

export function decodeUtf8TextAttachment(
  fileName: string,
  rawMime: string,
  bytes: Uint8Array
): TextAttachmentPart {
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
  return {
    name,
    mime: normalizeTextAttachmentMime(name, rawMime),
    content: text,
    byteLength: bytes.byteLength
  };
}

async function readBlobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return new Uint8Array(await blob.arrayBuffer());
  }
  if (typeof FileReader !== "undefined") {
    const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () =>
        reader.result instanceof ArrayBuffer ? resolve(reader.result) : reject(new Error("Failed to read file"));
      reader.onerror = () => reject(reader.error ?? new Error("Failed to read file"));
      reader.readAsArrayBuffer(blob);
    });
    return new Uint8Array(buffer);
  }
  throw new Error("Blob reading unavailable");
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
