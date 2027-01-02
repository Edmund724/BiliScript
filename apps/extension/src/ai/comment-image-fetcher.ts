import { normalizeHotCommentImageUrl } from "@biliscript/core/bilibili/bili-api-shared";
import type { CommentImageFetchRequest } from "@biliscript/core/ai/tool-loop";
import type { ImagePart } from "@biliscript/core/ai/types";

const COMMENT_IMAGE_FETCH_TIMEOUT_MS = 15_000;
const MAX_RAW_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PASSTHROUGH_BYTES = 2 * 1024 * 1024;
const MAX_COMPRESSED_EDGE_PX = 1600;
const JPEG_QUALITY = 0.84;

const PASSTHROUGH_MIMES = new Set(["image/jpeg", "image/png", "image/webp"]);

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(parts.join(""));
}

function normalizeMime(contentType: string | null): string {
  const base = String(contentType || "").split(";")[0]?.trim().toLowerCase() || "";
  if (base === "image/jpg") return "image/jpeg";
  return base;
}

async function compressBlobToImagePart(blob: Blob, fallbackMime: string): Promise<ImagePart> {
  if (typeof globalThis.createImageBitmap === "function" && typeof globalThis.OffscreenCanvas === "function") {
    const bitmap = await globalThis.createImageBitmap(blob);
    try {
      const srcWidth = Math.max(1, bitmap.width);
      const srcHeight = Math.max(1, bitmap.height);
      const maxEdge = Math.max(srcWidth, srcHeight);
      const scale = maxEdge > MAX_COMPRESSED_EDGE_PX ? MAX_COMPRESSED_EDGE_PX / maxEdge : 1;
      const targetWidth = Math.max(1, Math.round(srcWidth * scale));
      const targetHeight = Math.max(1, Math.round(srcHeight * scale));
      const canvas = new globalThis.OffscreenCanvas(targetWidth, targetHeight);
      const ctx = canvas.getContext("2d");
      if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, targetWidth, targetHeight);
        ctx.drawImage(bitmap, 0, 0, targetWidth, targetHeight);
        const encoded = await canvas.convertToBlob({ type: "image/jpeg", quality: JPEG_QUALITY });
        const bytes = new Uint8Array(await encoded.arrayBuffer());
        return {
          mime: normalizeMime(encoded.type) || "image/jpeg",
          data: bytesToBase64(bytes)
        };
      }
    } finally {
      bitmap.close();
    }
  }

  const rawBytes = new Uint8Array(await blob.arrayBuffer());
  if (!PASSTHROUGH_MIMES.has(fallbackMime)) {
    throw new Error(`不支持的评论图片格式（${fallbackMime || "unknown"}）`);
  }
  if (rawBytes.byteLength > MAX_PASSTHROUGH_BYTES) {
    throw new Error("评论图片体积过大且无法压缩");
  }
  return {
    mime: fallbackMime,
    data: bytesToBase64(rawBytes)
  };
}

export async function fetchBiliCommentImage(
  request: CommentImageFetchRequest,
  signal?: AbortSignal | null
): Promise<ImagePart> {
  const safeUrl = normalizeHotCommentImageUrl(request.url);
  if (!safeUrl) {
    throw new Error("评论图片地址不受支持");
  }

  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal?.aborted) {
    controller.abort(signal.reason);
  } else if (signal) {
    signal.addEventListener("abort", onAbort, { once: true });
  }
  const timeoutId = setTimeout(() => controller.abort(new Error("拉取评论图片超时")), COMMENT_IMAGE_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(safeUrl, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const mime = normalizeMime(response.headers.get("content-type"));
    if (!mime.startsWith("image/") || mime === "image/svg+xml") {
      throw new Error(`响应不是有效图片（${mime || "unknown"}）`);
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (Number.isFinite(contentLength) && contentLength > MAX_RAW_IMAGE_BYTES) {
      throw new Error("评论图片超过 8MB 上限");
    }
    const buffer = await response.arrayBuffer();
    if (buffer.byteLength === 0) {
      throw new Error("评论图片内容为空");
    }
    if (buffer.byteLength > MAX_RAW_IMAGE_BYTES) {
      throw new Error("评论图片超过 8MB 上限");
    }
    return await compressBlobToImagePart(new Blob([buffer], { type: mime }), mime);
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", onAbort);
  }
}
