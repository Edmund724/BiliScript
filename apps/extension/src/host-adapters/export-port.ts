import type {
  ExportArtifactFormat,
  ExportArtifactPayload,
  ExportArtifactResult,
  ExportDeliveryMode,
  ExportPort
} from "@biliscript/core/ports/export";
import {
  normalizeNoteDownloadSubdir,
  WINDOWS_RESERVED_PATH_SEGMENT_RE
} from "@biliscript/core/settings/validators";
import { bytesToBase64 } from "@biliscript/core/shared/bytes";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";

const MAX_EXPORT_FILENAME_LENGTH = 120;
const DEFAULT_OBJECT_URL_REVOKE_DELAY_MS = 1_000;

export interface ExportDownloadsApiLike {
  download(options: {
    url: string;
    filename?: string;
    saveAs?: boolean;
    conflictAction?: "uniquify" | "overwrite" | "prompt";
  }): Promise<number> | number;
}

export interface ExportPermissionsApiLike {
  contains(permissions: { permissions?: string[]; origins?: string[] }): Promise<boolean>;
}

export interface ExportClipboardApiLike {
  writeText?(text: string): Promise<void>;
  write?(data: ClipboardItems): Promise<void>;
}

export interface ExportUrlApiLike {
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
}

export interface ExportAnchorElementLike {
  href: string;
  download: string;
  style?: { display: string };
  click(): void;
  remove(): void;
}

export interface ExportDocumentLike<
  TAnchor extends ExportAnchorElementLike = ExportAnchorElementLike
> {
  createElement(tagName: "a"): TAnchor;
  readonly body?: { appendChild(node: TAnchor): unknown } | null;
  readonly documentElement?: { appendChild(node: TAnchor): unknown } | null;
}

export interface ExtensionExportPortOptions {
  readonly downloads?: ExportDownloadsApiLike;
  readonly permissions?: ExportPermissionsApiLike;
  readonly clipboard?: ExportClipboardApiLike;
  readonly writeClipboardText?: (text: string) => Promise<void>;
  readonly writeClipboardBlob?: (blob: Blob, mimeType: string) => Promise<boolean>;
  readonly downloadBlob?: (blob: Blob, fileName: string) => void | Promise<void>;
  readonly share?: (payload: ExportArtifactPayload, safeFileName: string) => Promise<void>;
  readonly getDocument?: () => Document | ExportDocumentLike | undefined;
  readonly urlApi?: ExportUrlApiLike;
  readonly blobCtor?: typeof Blob;
  readonly clipboardItemCtor?: typeof ClipboardItem;
  readonly supportedModes?: readonly ExportDeliveryMode[];
  readonly preferChromeDownloads?: boolean;
  readonly saveAs?: boolean;
  readonly conflictAction?: "uniquify" | "overwrite" | "prompt";
  readonly revokeDelayMs?: number;
}

function defaultExtensionForFormat(format: ExportArtifactFormat): string {
  switch (format) {
    case "markdown":
      return ".md";
    case "srt":
      return ".srt";
    case "txt":
      return ".txt";
    case "json":
      return ".json";
    case "png":
      return ".png";
    case "binary":
      return ".bin";
    default: {
      const _exhaustive: never = format;
      return _exhaustive;
    }
  }
}

function defaultMimeTypeForFormat(format: ExportArtifactFormat): string {
  switch (format) {
    case "markdown":
      return "text/markdown;charset=utf-8";
    case "srt":
      return "application/x-subrip;charset=utf-8";
    case "txt":
      return "text/plain;charset=utf-8";
    case "json":
      return "application/json;charset=utf-8";
    case "png":
      return "image/png";
    case "binary":
      return "application/octet-stream";
    default: {
      const _exhaustive: never = format;
      return _exhaustive;
    }
  }
}

function isTextFormat(format: ExportArtifactFormat): boolean {
  switch (format) {
    case "markdown":
    case "srt":
    case "txt":
    case "json":
      return true;
    case "png":
    case "binary":
      return false;
    default: {
      const _exhaustive: never = format;
      return _exhaustive;
    }
  }
}

export function sanitizeExportFileName(
  value: unknown,
  format: ExportArtifactFormat = "binary"
): string {
  const defaultExt = defaultExtensionForFormat(format);
  const raw = typeof value === "string" ? value : "";
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/]+/g, "_")
    .replace(/[<>:"|?*]/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[._\s]+/, "")
    .replace(/[. ]+$/g, "");

  const lastDot = cleaned.lastIndexOf(".");
  const hasExplicitExt = lastDot > 0 && lastDot < cleaned.length - 1;
  const ext = hasExplicitExt ? cleaned.slice(lastDot) : defaultExt;
  const rawBase = hasExplicitExt ? cleaned.slice(0, lastDot) : cleaned;
  const maxBaseLen = Math.max(1, MAX_EXPORT_FILENAME_LENGTH - ext.length);
  const safeBase = rawBase
    .replace(/[. ]+$/g, "")
    .slice(0, maxBaseLen)
    .replace(/[. ]+$/g, "");

  if (!safeBase || safeBase === "." || WINDOWS_RESERVED_PATH_SEGMENT_RE.test(safeBase)) {
    return `biliscript-export${defaultExt}`;
  }
  return `${safeBase}${ext}`;
}

export function buildSafeExportDownloadPath(
  fileName: unknown,
  format: ExportArtifactFormat,
  subdir?: unknown
): string {
  const safeSubdir = normalizeNoteDownloadSubdir(subdir);
  const safeFileName = sanitizeExportFileName(fileName, format);
  return safeSubdir ? `${safeSubdir}/${safeFileName}` : safeFileName;
}

function toCopiedUint8Array(content: string | Uint8Array): Uint8Array<ArrayBuffer> {
  if (typeof content === "string") {
    const encoded = new TextEncoder().encode(content);
    const copy = new Uint8Array(encoded.byteLength);
    copy.set(encoded);
    return copy;
  }
  const copy = new Uint8Array(content.byteLength);
  copy.set(content);
  return copy;
}

function encodePayloadAsDataUrl(
  content: string | Uint8Array,
  mimeType: string,
  format: ExportArtifactFormat
): string {
  const resolvedMime = mimeType.trim() || defaultMimeTypeForFormat(format);
  const bytes = toCopiedUint8Array(content);
  const base64 = bytesToBase64(bytes);
  return `data:${resolvedMime};base64,${base64}`;
}

function isDomDocument(doc: Document | ExportDocumentLike): doc is Document {
  return "nodeType" in doc && doc.nodeType === 9;
}

function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error && error.name === "AbortError") ||
    (typeof error === "object" &&
      error !== null &&
      "name" in error &&
      error.name === "AbortError")
  );
}

function resolveDefaultSupportedModes(
  options: ExtensionExportPortOptions
): readonly ExportDeliveryMode[] {
  if (options.supportedModes) {
    return [...options.supportedModes];
  }
  const modes: ExportDeliveryMode[] = ["download", "clipboard"];
  const hasNativeShare =
    typeof globalThis.navigator !== "undefined" &&
    typeof globalThis.navigator.share === "function";
  if (options.share || hasNativeShare) {
    modes.push("share");
  }
  return modes;
}

export function createExtensionExportPort(
  options: ExtensionExportPortOptions = {}
): ExportPort {
  const supportedModes = resolveDefaultSupportedModes(options);
  const preferChromeDownloads = options.preferChromeDownloads !== false;
  const saveAs = options.saveAs ?? false;
  const conflictAction = options.conflictAction ?? "uniquify";
  const revokeDelayMs =
    typeof options.revokeDelayMs === "number" && Number.isFinite(options.revokeDelayMs) && options.revokeDelayMs >= 0
      ? Math.floor(options.revokeDelayMs)
      : DEFAULT_OBJECT_URL_REVOKE_DELAY_MS;

  const resolveDownloadsApi = (): ExportDownloadsApiLike | undefined =>
    options.downloads ?? globalThis.chrome?.downloads;

  const resolvePermissionsApi = (): ExportPermissionsApiLike | undefined =>
    options.permissions ?? globalThis.chrome?.permissions;

  const resolveClipboardApi = (): ExportClipboardApiLike | undefined =>
    options.clipboard ?? globalThis.navigator?.clipboard;

  const resolveDocument = (): Document | ExportDocumentLike | undefined => {
    if (options.getDocument) {
      return options.getDocument();
    }
    return typeof globalThis.document !== "undefined" ? globalThis.document : undefined;
  };

  const resolveUrlApi = (): ExportUrlApiLike | undefined => {
    if (options.urlApi) {
      return options.urlApi;
    }
    if (
      typeof globalThis.URL === "function" &&
      typeof globalThis.URL.createObjectURL === "function" &&
      typeof globalThis.URL.revokeObjectURL === "function"
    ) {
      return globalThis.URL;
    }
    return undefined;
  };

  async function canUseChromeDownloads(): Promise<boolean> {
    const downloadsApi = resolveDownloadsApi();
    if (!downloadsApi || typeof downloadsApi.download !== "function") {
      return false;
    }
    const permissionsApi = resolvePermissionsApi();
    if (!permissionsApi || typeof permissionsApi.contains !== "function") {
      return options.downloads !== undefined;
    }
    try {
      return Boolean(await permissionsApi.contains({ permissions: ["downloads"] }));
    } catch {
      return false;
    }
  }

  async function copyText(text: string): Promise<boolean> {
    if (typeof text !== "string" || text.length === 0) {
      return false;
    }
    try {
      if (options.writeClipboardText) {
        await options.writeClipboardText(text);
        return true;
      }
      const clipboard = resolveClipboardApi();
      if (clipboard && typeof clipboard.writeText === "function") {
        await clipboard.writeText(text);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  async function copyBlobToClipboard(blob: Blob, mimeType: string): Promise<boolean> {
    try {
      if (options.writeClipboardBlob) {
        return await options.writeClipboardBlob(blob, mimeType);
      }
      const clipboard = resolveClipboardApi();
      const ItemCtor =
        options.clipboardItemCtor ??
        (typeof globalThis.ClipboardItem === "function" ? globalThis.ClipboardItem : undefined);
      if (!clipboard || typeof clipboard.write !== "function" || !ItemCtor) {
        return false;
      }
      const item = new ItemCtor({ [mimeType]: blob });
      await clipboard.write([item]);
      return true;
    } catch {
      return false;
    }
  }

  function mountAndClickAnchor<TAnchor extends ExportAnchorElementLike>(
    doc: ExportDocumentLike<TAnchor>,
    objectUrl: string,
    safeFileName: string
  ): void {
    const anchor = doc.createElement("a");
    anchor.href = objectUrl;
    anchor.download = safeFileName;
    if (anchor.style) {
      anchor.style.display = "none";
    }
    const mountTarget = doc.body ?? doc.documentElement;
    mountTarget?.appendChild(anchor);
    anchor.click();
    anchor.remove();
  }

  async function triggerBlobDownload(
    content: string | Uint8Array,
    mimeType: string,
    safeFileName: string
  ): Promise<boolean> {
    const BlobCtor = options.blobCtor ?? (typeof globalThis.Blob === "function" ? globalThis.Blob : undefined);
    if (!BlobCtor) {
      return false;
    }
    const blob = new BlobCtor([toCopiedUint8Array(content)], { type: mimeType });
    if (options.downloadBlob) {
      await options.downloadBlob(blob, safeFileName);
      return true;
    }
    const doc = resolveDocument();
    const urlApi = resolveUrlApi();
    if (!doc || !urlApi) {
      return false;
    }
    const objectUrl = urlApi.createObjectURL(blob);
    try {
      if (isDomDocument(doc)) {
        mountAndClickAnchor<HTMLAnchorElement>(doc, objectUrl, safeFileName);
      } else {
        mountAndClickAnchor(doc, objectUrl, safeFileName);
      }
    } finally {
      const revoke = (): void => {
        try {
          urlApi.revokeObjectURL(objectUrl);
        } catch {
        }
      };
      if (revokeDelayMs === 0) {
        revoke();
      } else {
        setTimeout(revoke, revokeDelayMs);
      }
    }
    return true;
  }

  async function exportViaDownload(
    payload: ExportArtifactPayload,
    safeFileName: string,
    mimeType: string
  ): Promise<ExportArtifactResult> {
    const safePath = buildSafeExportDownloadPath(payload.fileName, payload.format, payload.subdir);
    const shouldTryChrome = preferChromeDownloads || Boolean(payload.subdir);

    if (shouldTryChrome && (await canUseChromeDownloads())) {
      const downloadsApi = resolveDownloadsApi();
      if (downloadsApi) {
        try {
          const dataUrl = encodePayloadAsDataUrl(payload.content, mimeType, payload.format);
          const downloadId = await downloadsApi.download({
            url: dataUrl,
            filename: safePath,
            saveAs,
            conflictAction
          });
          return {
            ok: true,
            mode: "download",
            location: safePath,
            downloadId
          };
        } catch (error) {
          try {
            if (await triggerBlobDownload(payload.content, mimeType, safeFileName)) {
              return {
                ok: true,
                mode: "download",
                location: safeFileName
              };
            }
          } catch {
          }
          return {
            ok: false,
            error: readErrorMessage(error, "扩展下载失败"),
            fallbackRequired: true
          };
        }
      }
    }

    try {
      const downloaded = await triggerBlobDownload(payload.content, mimeType, safeFileName);
      if (downloaded) {
        return {
          ok: true,
          mode: "download",
          location: safeFileName
        };
      }
      return {
        ok: false,
        error: "当前环境不支持文件下载，请授予下载权限或切换到页面上下文重试",
        fallbackRequired: true
      };
    } catch (error) {
      return {
        ok: false,
        error: readErrorMessage(error, "浏览器下载失败"),
        fallbackRequired: true
      };
    }
  }

  async function exportViaClipboard(
    payload: ExportArtifactPayload,
    mimeType: string
  ): Promise<ExportArtifactResult> {
    if (typeof payload.content === "string") {
      const copied = await copyText(payload.content);
      return copied
        ? { ok: true, mode: "clipboard" }
        : {
            ok: false,
            error: "剪贴板写入失败或不可用",
            fallbackRequired: true
          };
    }

    if (isTextFormat(payload.format)) {
      const decoded = new TextDecoder().decode(payload.content);
      const copied = await copyText(decoded);
      return copied
        ? { ok: true, mode: "clipboard" }
        : {
            ok: false,
            error: "剪贴板写入失败或不可用",
            fallbackRequired: true
          };
    }

    if (payload.format === "png" || mimeType.toLowerCase().startsWith("image/")) {
      const BlobCtor =
        options.blobCtor ?? (typeof globalThis.Blob === "function" ? globalThis.Blob : undefined);
      if (!BlobCtor) {
        return {
          ok: false,
          error: "当前环境不支持图片剪贴板写入",
          fallbackRequired: true
        };
      }
      const blob = new BlobCtor([toCopiedUint8Array(payload.content)], { type: mimeType });
      const copied = await copyBlobToClipboard(blob, mimeType);
      return copied
        ? { ok: true, mode: "clipboard" }
        : {
            ok: false,
            error: "图片剪贴板写入失败或不可用",
            fallbackRequired: true
          };
    }

    return {
      ok: false,
      error: "剪贴板不支持二进制文件导出",
      fallbackRequired: true
    };
  }

  async function exportViaShare(
    payload: ExportArtifactPayload,
    safeFileName: string,
    mimeType: string
  ): Promise<ExportArtifactResult> {
    try {
      if (options.share) {
        await options.share(payload, safeFileName);
        return { ok: true, mode: "share", location: safeFileName };
      }
      const nav = typeof globalThis.navigator !== "undefined" ? globalThis.navigator : undefined;
      if (!nav || typeof nav.share !== "function") {
        return {
          ok: false,
          error: "当前环境不支持系统分享",
          fallbackRequired: true
        };
      }
      const shareData: ShareData = {
        ...(payload.title ? { title: payload.title } : {})
      };
      if (typeof payload.content === "string" && isTextFormat(payload.format)) {
        shareData.text = payload.content;
      } else if (typeof globalThis.File === "function") {
        const file = new globalThis.File([toCopiedUint8Array(payload.content)], safeFileName, {
          type: mimeType
        });
        if (typeof nav.canShare !== "function" || nav.canShare({ files: [file] })) {
          shareData.files = [file];
        } else {
          return {
            ok: false,
            error: "当前浏览器不支持分享该文件类型",
            fallbackRequired: true
          };
        }
      } else {
        return {
          ok: false,
          error: "当前环境不支持文件分享",
          fallbackRequired: true
        };
      }
      await nav.share(shareData);
      return { ok: true, mode: "share", location: safeFileName };
    } catch (error) {
      if (isAbortError(error)) {
        return {
          ok: false,
          error: "用户已取消分享",
          cancelled: true
        };
      }
      return {
        ok: false,
        error: readErrorMessage(error, "系统分享失败")
      };
    }
  }

  async function exportArtifact(payload: ExportArtifactPayload): Promise<ExportArtifactResult> {
    const isEmpty =
      typeof payload.content === "string"
        ? payload.content.length === 0
        : payload.content.byteLength === 0;
    if (isEmpty) {
      return {
        ok: false,
        error: "导出内容为空"
      };
    }

    const mode: ExportDeliveryMode = payload.mode ?? "download";
    const safeFileName = sanitizeExportFileName(payload.fileName, payload.format);
    const mimeType = payload.mimeType.trim() || defaultMimeTypeForFormat(payload.format);

    switch (mode) {
      case "download":
        return exportViaDownload(payload, safeFileName, mimeType);
      case "clipboard":
        return exportViaClipboard(payload, mimeType);
      case "share":
        return exportViaShare(payload, safeFileName, mimeType);
      default: {
        const _exhaustive: never = mode;
        return _exhaustive;
      }
    }
  }

  return {
    supportedModes,
    exportArtifact,
    copyText
  };
}
