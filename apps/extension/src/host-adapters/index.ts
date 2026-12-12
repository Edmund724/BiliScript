import type {
  AudioDecodePort,
  AuthPort,
  ExportPort,
  HttpStreamPort,
  KeepAlivePort,
  StoragePort
} from "@biliscript/core/ports";
import {
  createExtensionAudioDecodePort,
  DEFAULT_AUDIO_TARGET_CHANNELS,
  DEFAULT_AUDIO_TARGET_SAMPLE_RATE,
  type AudioBufferLike,
  type AudioContextConstructorLike,
  type AudioContextLike,
  type DecodeAudioSegmentFn,
  type ExtensionAudioDecodePortOptions,
  type OfflineAudioContextConstructorLike,
  type OfflineAudioContextLike
} from "./audio-decode-port.js";
import {
  createExtensionAuthPort,
  YOUTUBE_DEFAULT_REFERRER,
  type ExtensionAuthPortOptions
} from "./auth-port.js";
import {
  buildSafeExportDownloadPath,
  createExtensionExportPort,
  sanitizeExportFileName,
  type ExportAnchorElementLike,
  type ExportClipboardApiLike,
  type ExportDocumentLike,
  type ExportDownloadsApiLike,
  type ExportPermissionsApiLike,
  type ExportUrlApiLike,
  type ExtensionExportPortOptions
} from "./export-port.js";
import {
  createExtensionHttpStreamPort,
  type ExtensionHttpStreamPortOptions
} from "./http-stream-port.js";
import {
  createExtensionKeepAlivePort,
  type ExtensionKeepAlivePort,
  type ExtensionKeepAlivePortOptions,
  type KeepAliveTaskSnapshot
} from "./keep-alive-port.js";
import {
  createExtensionStoragePort,
  EXTENSION_CACHE_DATA_PREFIX,
  EXTENSION_CACHE_META_PREFIX,
  EXTENSION_USER_ASSET_PREFIX,
  type ExtensionStorageAreaLike,
  type ExtensionStorageOnChangedLike,
  type ExtensionStoragePortOptions
} from "./storage-port.js";

export {
  buildSafeExportDownloadPath,
  createExtensionAudioDecodePort,
  createExtensionAuthPort,
  createExtensionExportPort,
  createExtensionHttpStreamPort,
  createExtensionKeepAlivePort,
  createExtensionStoragePort,
  DEFAULT_AUDIO_TARGET_CHANNELS,
  DEFAULT_AUDIO_TARGET_SAMPLE_RATE,
  EXTENSION_CACHE_DATA_PREFIX,
  EXTENSION_CACHE_META_PREFIX,
  EXTENSION_USER_ASSET_PREFIX,
  sanitizeExportFileName,
  YOUTUBE_DEFAULT_REFERRER
};

export type {
  AudioBufferLike,
  AudioContextConstructorLike,
  AudioContextLike,
  AudioDecodePort,
  AuthPort,
  DecodeAudioSegmentFn,
  ExportAnchorElementLike,
  ExportClipboardApiLike,
  ExportDocumentLike,
  ExportDownloadsApiLike,
  ExportPermissionsApiLike,
  ExportPort,
  ExportUrlApiLike,
  ExtensionAudioDecodePortOptions,
  ExtensionAuthPortOptions,
  ExtensionExportPortOptions,
  ExtensionHttpStreamPortOptions,
  ExtensionKeepAlivePort,
  ExtensionKeepAlivePortOptions,
  ExtensionStorageAreaLike,
  ExtensionStorageOnChangedLike,
  ExtensionStoragePortOptions,
  HttpStreamPort,
  KeepAlivePort,
  KeepAliveTaskSnapshot,
  OfflineAudioContextConstructorLike,
  OfflineAudioContextLike,
  StoragePort
};

export interface ExtensionHostPorts {
  readonly storage: StoragePort;
  readonly http: HttpStreamPort;
  readonly audioDecode: AudioDecodePort;
  readonly auth: AuthPort;
  readonly export: ExportPort;
  readonly keepAlive: ExtensionKeepAlivePort;
}

export interface ExtensionHostPortsOptions {
  readonly storage?: StoragePort | ExtensionStoragePortOptions;
  readonly http?: HttpStreamPort | ExtensionHttpStreamPortOptions;
  readonly audioDecode?: AudioDecodePort | ExtensionAudioDecodePortOptions;
  readonly auth?: AuthPort | ExtensionAuthPortOptions;
  readonly export?: ExportPort | ExtensionExportPortOptions;
  readonly keepAlive?: ExtensionKeepAlivePort | ExtensionKeepAlivePortOptions;
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStoragePort(value: unknown): value is StoragePort {
  return (
    isObjectRecord(value) &&
    typeof value.get === "function" &&
    typeof value.writeCacheEntry === "function" &&
    typeof value.acquireActiveClipLock === "function"
  );
}

function isHttpStreamPort(value: unknown): value is HttpStreamPort {
  return (
    isObjectRecord(value) &&
    typeof value.supportsStreaming === "boolean" &&
    typeof value.request === "function"
  );
}

function isAudioDecodePort(value: unknown): value is AudioDecodePort {
  return (
    isObjectRecord(value) &&
    typeof value.targetSampleRate === "number" &&
    typeof value.openAudioSource === "function" &&
    typeof value.createAudioDecoder === "function"
  );
}

function isAuthPort(value: unknown): value is AuthPort {
  return (
    isObjectRecord(value) &&
    typeof value.getAuthState === "function" &&
    typeof value.getRequestHeaders === "function"
  );
}

function isExportPort(value: unknown): value is ExportPort {
  return (
    isObjectRecord(value) &&
    Array.isArray(value.supportedModes) &&
    typeof value.exportArtifact === "function"
  );
}

function isExtensionKeepAlivePort(value: unknown): value is ExtensionKeepAlivePort {
  return (
    isObjectRecord(value) &&
    typeof value.acquire === "function" &&
    typeof value.isActive === "function" &&
    typeof value.getActiveLeaseCount === "function" &&
    typeof value.listActiveTasks === "function" &&
    typeof value.releaseAll === "function"
  );
}

export function createExtensionHostPorts(
  options: ExtensionHostPortsOptions = {}
): ExtensionHostPorts {
  const http = isHttpStreamPort(options.http)
    ? options.http
    : createExtensionHttpStreamPort(options.http);
  const storage = isStoragePort(options.storage)
    ? options.storage
    : createExtensionStoragePort(options.storage);
  const audioDecode = isAudioDecodePort(options.audioDecode)
    ? options.audioDecode
    : createExtensionAudioDecodePort({
        http,
        ...(options.audioDecode ?? {})
      });
  const auth = isAuthPort(options.auth)
    ? options.auth
    : createExtensionAuthPort({
        http,
        ...(options.auth ?? {})
      });
  const exportPort = isExportPort(options.export)
    ? options.export
    : createExtensionExportPort(options.export);
  const keepAlive = isExtensionKeepAlivePort(options.keepAlive)
    ? options.keepAlive
    : createExtensionKeepAlivePort(options.keepAlive);

  return {
    storage,
    http,
    audioDecode,
    auth,
    export: exportPort,
    keepAlive
  };
}
