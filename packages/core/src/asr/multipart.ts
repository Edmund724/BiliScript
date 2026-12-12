import { concatByteArrays } from "../shared/bytes.js";

export type MultipartPart =
  | {
      readonly name: string;
      readonly value: string;
    }
  | {
      readonly name: string;
      readonly filename: string;
      readonly contentType?: string;
      readonly bytes: Uint8Array;
    };

export interface EncodedMultipartBody {
  readonly boundary: string;
  readonly contentType: string;
  readonly body: Uint8Array;
  readonly parts: readonly MultipartPart[];
}

const textEncoder = new TextEncoder();
const CRLF = textEncoder.encode("\r\n");

function escapeDispositionParam(value: string): string {
  return value.replace(/\r/g, "%0D").replace(/\n/g, "%0A").replace(/"/g, "%22");
}

function defaultBoundary(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `----BiliScriptBoundary${crypto.randomUUID().replace(/-/g, "")}`;
  }
  return `----BiliScriptBoundary${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function encodeMultipartFormData(
  parts: readonly MultipartPart[],
  boundary: string = defaultBoundary()
): EncodedMultipartBody {
  const chunks: Uint8Array[] = [];
  for (const part of parts) {
    const safeName = escapeDispositionParam(part.name);
    if ("bytes" in part) {
      const safeFilename = escapeDispositionParam(part.filename);
      const contentType = part.contentType || "application/octet-stream";
      chunks.push(
        textEncoder.encode(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${safeName}"; filename="${safeFilename}"\r\n` +
            `Content-Type: ${contentType}\r\n\r\n`
        ),
        part.bytes,
        CRLF
      );
    } else {
      chunks.push(
        textEncoder.encode(
          `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="${safeName}"\r\n\r\n` +
            `${part.value}\r\n`
        )
      );
    }
  }
  chunks.push(textEncoder.encode(`--${boundary}--\r\n`));

  return {
    boundary,
    contentType: `multipart/form-data; boundary=${boundary}`,
    body: concatByteArrays(chunks),
    parts
  };
}

export async function blobToUint8Array(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}
