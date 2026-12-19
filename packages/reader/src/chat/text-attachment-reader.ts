import {
  TEXT_ATTACHMENT_MAX_BYTES,
  sanitizeTextAttachmentName,
  type TextAttachmentPart
} from "@biliscript/core/shared/text-attachments";
import {
  decodeUtf8TextAttachment,
  detectUnsupportedBinaryFile,
  TextAttachmentRejectError
} from "@biliscript/core/shared/text-attachment-reader";

export * from "@biliscript/core/shared/text-attachment-reader";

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
