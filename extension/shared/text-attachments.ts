import { base64ToBytes } from "./bytes.js";
import { fnv1a32 } from "./text-primitives.js";

export const TEXT_ATTACHMENT_MAX_COUNT = 4;
export const TEXT_ATTACHMENT_MAX_BYTES = 200 * 1024;
export const TEXT_ATTACHMENT_ID_PREFIX = "txt_";

export interface TextAttachmentPart {
  name: string;
  mime: string;
  content: string;
  byteLength: number;
}

export interface PersistedTextAttachmentRef {
  name: string;
  mime: string;
  byteLength: number;
  idbRef: string;
}

export type PersistedTextAttachmentEntry = TextAttachmentPart | PersistedTextAttachmentRef;

const MIME_MAP: Record<string, string> = {
  ".md": "text/markdown",
  ".markdown": "text/markdown",
  ".mdx": "text/markdown",
  ".json": "application/json",
  ".jsonc": "application/json",
  ".jsonl": "application/x-ndjson",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".toml": "application/toml",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".jsx": "text/jsx",
  ".ts": "text/typescript",
  ".mts": "text/typescript",
  ".cts": "text/typescript",
  ".tsx": "text/tsx",
  ".py": "text/x-python",
  ".go": "text/x-go",
  ".rs": "text/x-rust",
  ".java": "text/x-java-source",
  ".sh": "text/x-shellscript",
  ".sql": "application/sql",
  ".diff": "text/x-diff",
  ".patch": "text/x-diff",
  ".vtt": "text/vtt",
  ".svg": "image/svg+xml"
};

export function sanitizeTextAttachmentName(rawName: unknown): string {
  const base = String(rawName ?? "").replace(/[\r\n\0]+/g, " ").trim();
  if (!base) return "untitled.txt";
  return base.length > 180 ? `${base.slice(0, 177)}...` : base;
}

export function normalizeTextAttachmentMime(fileName: string, rawMime?: string): string {
  const cleanMime = String(rawMime || "").split(";")[0]?.trim().toLowerCase() ?? "";
  if (
    cleanMime &&
    cleanMime !== "application/octet-stream" &&
    (cleanMime.startsWith("text/") ||
      cleanMime.startsWith("application/") ||
      cleanMime === "image/svg+xml")
  ) {
    return cleanMime;
  }
  const cleanName = String(fileName || "").trim().toLowerCase();
  const base = cleanName.slice(Math.max(cleanName.lastIndexOf("/"), cleanName.lastIndexOf("\\")) + 1);
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? MIME_MAP[base.slice(dot)] : undefined) ?? "text/plain";
}

export function isTextAttachmentPart(value: unknown): value is TextAttachmentPart {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.name === "string" &&
    Boolean(obj.name.trim()) &&
    typeof obj.mime === "string" &&
    Boolean(obj.mime.trim()) &&
    typeof obj.content === "string" &&
    typeof obj.byteLength === "number" &&
    Number.isFinite(obj.byteLength) &&
    obj.byteLength > 0 &&
    obj.byteLength <= TEXT_ATTACHMENT_MAX_BYTES
  );
}

export function isPersistedTextAttachmentRef(value: unknown): value is PersistedTextAttachmentRef {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.name === "string" &&
    Boolean(obj.name.trim()) &&
    typeof obj.mime === "string" &&
    Boolean(obj.mime.trim()) &&
    typeof obj.idbRef === "string" &&
    Boolean(obj.idbRef.trim()) &&
    typeof obj.byteLength === "number" &&
    Number.isFinite(obj.byteLength) &&
    obj.byteLength > 0
  );
}

export function normalizeTextAttachmentParts(value: unknown): TextAttachmentPart[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items: TextAttachmentPart[] = [];
  for (const raw of value) {
    if (!isTextAttachmentPart(raw)) continue;
    items.push({
      name: sanitizeTextAttachmentName(raw.name),
      mime: normalizeTextAttachmentMime(raw.name, raw.mime),
      content: raw.content,
      byteLength: Math.floor(raw.byteLength)
    });
    if (items.length >= TEXT_ATTACHMENT_MAX_COUNT) break;
  }
  return items.length > 0 ? items : undefined;
}

export function textAttachmentsEqual(
  a: readonly TextAttachmentPart[],
  b: readonly TextAttachmentPart[]
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (item, index) =>
        item.name === b[index]?.name &&
        item.mime === b[index]?.mime &&
        item.byteLength === b[index]?.byteLength &&
        item.content === b[index]?.content
    )
  );
}

export function formatAttachmentByteSize(bytes: number): string {
  const safe = Math.max(0, Math.floor(Number(bytes) || 0));
  if (safe < 1024) return `${safe} B`;
  const kb = safe / 1024;
  return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1).replace(/\.0$/, "")} KB`;
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/[\r\n]/g, " ");
}

export function formatAttachedFilesXml(
  attachments: readonly TextAttachmentPart[] | undefined
): string {
  if (!Array.isArray(attachments) || attachments.length === 0) return "";
  return attachments
    .map(
      (file) =>
        `<attached_file name="${escapeXmlAttr(sanitizeTextAttachmentName(file.name))}">\n${file.content}\n</attached_file>`
    )
    .join("\n\n");
}

export function computeChatTextAttachmentId(
  conversationId: string,
  name: string,
  mime: string,
  content: string
): string {
  const cleanConvId = String(conversationId || "").trim();
  const cleanName = sanitizeTextAttachmentName(name);
  const cleanMime = normalizeTextAttachmentMime(cleanName, mime);
  const h1 = fnv1a32(`${cleanName}\u0000${cleanMime}\u0000${content}`).toString(36);
  const h2 = fnv1a32(
    `${content.length}\u0000${content.slice(0, 64)}\u0000${content.slice(-64)}\u0000${cleanName}`
  ).toString(36);
  return `${TEXT_ATTACHMENT_ID_PREFIX}${cleanConvId}_${h1}_${h2}_${content.length.toString(36)}`;
}

export function encodeTextAttachmentToBlob(
  attachment: Pick<TextAttachmentPart, "name" | "mime" | "content">
): Blob {
  const bytes = new TextEncoder().encode(attachment.content);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: normalizeTextAttachmentMime(attachment.name, attachment.mime) });
}

export function decodeTextAttachmentFromBase64(base64Data: string): string | null {
  if (typeof base64Data !== "string" || !base64Data) return null;
  try {
    return new TextDecoder("utf-8").decode(base64ToBytes(base64Data));
  } catch {
    return null;
  }
}
