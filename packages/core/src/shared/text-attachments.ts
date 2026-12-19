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

const EXT_MIME =
  "md,markdown,mdx=t/markdown;json,jsonc=a/json;jsonl=a/x-ndjson;yaml,yml=t/yaml;toml=a/toml;csv=t/csv;tsv=t/tab-separated-values;xml=a/xml;html,htm=t/html;css=t/css;js,mjs,cjs=t/javascript;jsx=t/jsx;ts,mts,cts=t/typescript;tsx=t/tsx;py=t/x-python;go=t/x-go;rs=t/x-rust;java=t/x-java-source;kt,kts=t/x-kotlin;sh=t/x-shellscript;sql=a/sql;diff,patch=t/x-diff;vtt=t/vtt;svg=image/svg+xml";

const XML_ESC: Record<string, string> = { "&": "&amp;", '"': "&quot;", "<": "&lt;", ">": "&gt;" };
const hasStr = (v: unknown): v is string => typeof v === "string" && Boolean(v.trim());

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
  const clean = String(fileName || "").trim().toLowerCase();
  const base = clean.slice(Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\")) + 1);
  const dot = base.lastIndexOf(".");
  if (dot > 0) {
    const ext = base.slice(dot + 1);
    for (const pair of EXT_MIME.split(";")) {
      const [exts, raw] = pair.split("=");
      if (exts?.split(",").includes(ext) && raw) {
        return raw.startsWith("t/") ? `text/${raw.slice(2)}` : raw.startsWith("a/") ? `application/${raw.slice(2)}` : raw;
      }
    }
  }
  return "text/plain";
}

function hasAttachmentMeta(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return hasStr(obj.name) && hasStr(obj.mime) && typeof obj.byteLength === "number" && Number.isFinite(obj.byteLength) && obj.byteLength > 0;
}

export function isTextAttachmentPart(value: unknown): value is TextAttachmentPart {
  return hasAttachmentMeta(value) && typeof value.content === "string" && (value.byteLength as number) <= TEXT_ATTACHMENT_MAX_BYTES;
}

export function isPersistedTextAttachmentRef(value: unknown): value is PersistedTextAttachmentRef {
  return hasAttachmentMeta(value) && hasStr(value.idbRef);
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

export function textAttachmentsEqual(a: readonly TextAttachmentPart[], b: readonly TextAttachmentPart[]): boolean {
  return (
    a.length === b.length &&
    a.every((x, i) => x.name === b[i]?.name && x.mime === b[i]?.mime && x.byteLength === b[i]?.byteLength && x.content === b[i]?.content)
  );
}

export function formatAttachmentByteSize(bytes: number): string {
  const safe = Math.max(0, Math.floor(Number(bytes) || 0));
  if (safe < 1024) return `${safe} B`;
  const kb = safe / 1024;
  return kb >= 100 ? `${Math.round(kb)} KB` : `${kb.toFixed(1).replace(/\.0$/, "")} KB`;
}

export function formatAttachedFilesXml(attachments: readonly TextAttachmentPart[] | undefined): string {
  if (!Array.isArray(attachments) || attachments.length === 0) return "";
  return attachments
    .map((file) => {
      const escaped = sanitizeTextAttachmentName(file.name).replace(/[&"<>\r\n]/g, (c) => XML_ESC[c] ?? " ");
      return `<attached_file name="${escaped}">\n${file.content}\n</attached_file>`;
    })
    .join("\n\n");
}

export function computeChatTextAttachmentId(conversationId: string, name: string, mime: string, content: string): string {
  const cleanConvId = String(conversationId || "").trim();
  const cleanName = sanitizeTextAttachmentName(name);
  const cleanMime = normalizeTextAttachmentMime(cleanName, mime);
  const h1 = fnv1a32(`${cleanName}\0${cleanMime}\0${content}`).toString(36);
  const h2 = fnv1a32(`${content.length}\0${content.slice(0, 64)}\0${content.slice(-64)}\0${cleanName}`).toString(36);
  return `${TEXT_ATTACHMENT_ID_PREFIX}${cleanConvId}_${h1}_${h2}_${content.length.toString(36)}`;
}

export interface EncodedTextAttachmentBytes {
  bytes: Uint8Array<ArrayBuffer>;
  type: string;
}

export function encodeTextAttachmentBytes(
  attachment: Pick<TextAttachmentPart, "name" | "mime" | "content">
): EncodedTextAttachmentBytes {
  return {
    bytes: new TextEncoder().encode(attachment.content).slice(),
    type: normalizeTextAttachmentMime(attachment.name, attachment.mime)
  };
}

export function decodeTextAttachmentFromBase64(base64Data: string): string | null {
  if (typeof base64Data !== "string" || !base64Data) return null;
  try {
    return new TextDecoder("utf-8").decode(base64ToBytes(base64Data));
  } catch {
    return null;
  }
}
