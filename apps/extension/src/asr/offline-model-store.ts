import {
  isOfflineModelSourceId,
  type OfflineModelSourceId,
  type OfflineModelSpec
} from "./offline-model-registry.js";
import { createSha256Hasher } from "./sha256-stream.js";

export const OFFLINE_MODELS_OPFS_DIR = "biliscript-offline-models" as const;
export const OFFLINE_MODEL_MANIFEST_FILE = "manifest.json" as const;
export const OFFLINE_MODEL_PART_SUFFIX = ".part" as const;

export interface OpfsWritableStreamLike {
  write(data: Uint8Array<ArrayBuffer> | string): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
}

export interface OpfsFileLike {
  readonly size: number;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  stream?: () => ReadableStream<Uint8Array>;
}

export interface OpfsFileHandleLike {
  readonly name: string;
  getFile(): Promise<OpfsFileLike>;
  createWritable(): Promise<OpfsWritableStreamLike>;
  move?(newName: string): Promise<void>;
}

export interface OpfsDirectoryHandleLike {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  keys?: () => AsyncIterable<string>;
}

export interface OfflineModelManifestFileRecord {
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface OfflineModelManifest {
  readonly version: 1;
  readonly modelId: string;
  readonly sourceId: OfflineModelSourceId;
  readonly totalBytes: number;
  readonly installedAt: number;
  readonly files: readonly OfflineModelManifestFileRecord[];
}

export interface OfflineModelStorageStatus {
  readonly modelId: string;
  readonly installed: boolean;
  readonly installedBytes: number;
  readonly totalBytes: number;
  readonly sourceId?: OfflineModelSourceId;
  readonly installedAt?: number;
}

export interface OfflineModelStoreDeps {
  getRootDirectory?: () => Promise<OpfsDirectoryHandleLike>;
  now?: () => number;
}

export interface OfflineModelStore {
  getStatus(spec: OfflineModelSpec): Promise<OfflineModelStorageStatus>;
  openPartWriter(modelId: string, fileName: string): Promise<OpfsWritableStreamLike>;
  commitPartFile(modelId: string, fileName: string): Promise<void>;
  removePartFile(modelId: string, fileName: string): Promise<void>;
  cleanupPartFiles(modelId: string): Promise<void>;
  writeManifest(spec: OfflineModelSpec, sourceId: OfflineModelSourceId): Promise<OfflineModelManifest>;
  verifyIntegrity(spec: OfflineModelSpec): Promise<boolean>;
  readFileBytes(modelId: string, fileName: string): Promise<Uint8Array>;
  readFileText(modelId: string, fileName: string): Promise<string>;
  deleteModel(modelId: string): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNotFoundError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === "NotFoundError") {
    return true;
  }
  if (isRecord(error) && error.name === "NotFoundError") {
    return true;
  }
  return false;
}

function parseManifest(raw: string, spec: OfflineModelSpec): OfflineModelManifest | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.version !== 1) return null;
  if (parsed.modelId !== spec.id) return null;
  if (!isOfflineModelSourceId(parsed.sourceId) || !spec.sources[parsed.sourceId]) return null;
  if (typeof parsed.totalBytes !== "number" || !Number.isFinite(parsed.totalBytes)) return null;
  if (typeof parsed.installedAt !== "number" || !Number.isFinite(parsed.installedAt)) return null;
  if (!Array.isArray(parsed.files)) return null;

  const files: OfflineModelManifestFileRecord[] = [];
  for (const item of parsed.files) {
    if (!isRecord(item)) return null;
    if (
      typeof item.name !== "string" ||
      typeof item.bytes !== "number" ||
      typeof item.sha256 !== "string"
    ) {
      return null;
    }
    files.push({ name: item.name, bytes: item.bytes, sha256: item.sha256 });
  }

  for (const expected of spec.files) {
    const match = files.find(
      (record) =>
        record.name === expected.name &&
        record.bytes === expected.bytes &&
        record.sha256.toLowerCase() === expected.sha256.toLowerCase()
    );
    if (!match) {
      return null;
    }
  }

  return {
    version: 1,
    modelId: spec.id,
    sourceId: parsed.sourceId,
    totalBytes: parsed.totalBytes,
    installedAt: parsed.installedAt,
    files
  };
}

async function defaultGetRootDirectory(): Promise<OpfsDirectoryHandleLike> {
  if (
    typeof navigator === "undefined" ||
    !navigator.storage ||
    typeof navigator.storage.getDirectory !== "function"
  ) {
    throw new Error("当前运行环境不支持 OPFS 本地存储");
  }
  return navigator.storage.getDirectory();
}

function toArrayBufferBytes(chunk: Uint8Array): Uint8Array<ArrayBuffer> {
  if (chunk.buffer instanceof ArrayBuffer) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  const copy = new Uint8Array(chunk.byteLength);
  copy.set(chunk);
  return copy;
}

async function copyFileHandleContent(
  source: OpfsFileHandleLike,
  dest: OpfsFileHandleLike
): Promise<void> {
  const file = await source.getFile();
  const writer = await dest.createWritable();
  try {
    if (typeof file.stream === "function") {
      const reader = file.stream().getReader();
      try {
        for (;;) {
          const chunk = await reader.read();
          if (chunk.done) break;
          if (chunk.value && chunk.value.byteLength > 0) {
            await writer.write(toArrayBufferBytes(chunk.value));
          }
        }
      } finally {
        reader.releaseLock();
      }
    } else {
      const buffer = await file.arrayBuffer();
      await writer.write(new Uint8Array(buffer));
    }
    await writer.close();
  } catch (error) {
    if (typeof writer.abort === "function") {
      await writer.abort(error).catch(() => {});
    }
    throw error;
  }
}

async function hashOpfsFile(file: OpfsFileLike): Promise<{ bytes: number; sha256: string }> {
  const hasher = createSha256Hasher();
  let bytes = 0;
  if (typeof file.stream === "function") {
    const reader = file.stream().getReader();
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (chunk.value && chunk.value.byteLength > 0) {
          hasher.update(chunk.value);
          bytes += chunk.value.byteLength;
        }
      }
    } finally {
      reader.releaseLock();
    }
  } else {
    const buffer = new Uint8Array(await file.arrayBuffer());
    hasher.update(buffer);
    bytes = buffer.byteLength;
  }
  return { bytes, sha256: hasher.digestHex() };
}

export function createOfflineModelStore(deps: OfflineModelStoreDeps = {}): OfflineModelStore {
  const getRootDirectory = deps.getRootDirectory ?? defaultGetRootDirectory;
  const now = deps.now ?? Date.now;

  async function getBaseDir(create: boolean): Promise<OpfsDirectoryHandleLike | null> {
    const root = await getRootDirectory();
    try {
      return await root.getDirectoryHandle(OFFLINE_MODELS_OPFS_DIR, { create });
    } catch (error) {
      if (!create && isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  async function getModelDir(
    modelId: string,
    create: boolean
  ): Promise<OpfsDirectoryHandleLike | null> {
    const baseDir = await getBaseDir(create);
    if (!baseDir) return null;
    try {
      return await baseDir.getDirectoryHandle(modelId, { create });
    } catch (error) {
      if (!create && isNotFoundError(error)) {
        return null;
      }
      throw error;
    }
  }

  async function removeEntryIfExists(
    dir: OpfsDirectoryHandleLike,
    name: string,
    recursive = false
  ): Promise<void> {
    try {
      await dir.removeEntry(name, recursive ? { recursive: true } : undefined);
    } catch (error) {
      if (!isNotFoundError(error)) {
        throw error;
      }
    }
  }

  return {
    async getStatus(spec: OfflineModelSpec): Promise<OfflineModelStorageStatus> {
      const modelDir = await getModelDir(spec.id, false);
      if (!modelDir) {
        return {
          modelId: spec.id,
          installed: false,
          installedBytes: 0,
          totalBytes: spec.totalBytes
        };
      }
      let manifest: OfflineModelManifest | null = null;
      try {
        const manifestHandle = await modelDir.getFileHandle(OFFLINE_MODEL_MANIFEST_FILE, {
          create: false
        });
        const manifestFile = await manifestHandle.getFile();
        manifest = parseManifest(await manifestFile.text(), spec);
      } catch (error) {
        if (!isNotFoundError(error)) {
          throw error;
        }
        manifest = null;
      }
      if (!manifest) {
        return {
          modelId: spec.id,
          installed: false,
          installedBytes: 0,
          totalBytes: spec.totalBytes
        };
      }

      let actualBytes = 0;
      for (const fileSpec of spec.files) {
        try {
          const handle = await modelDir.getFileHandle(fileSpec.name, { create: false });
          const file = await handle.getFile();
          if (file.size !== fileSpec.bytes) {
            return {
              modelId: spec.id,
              installed: false,
              installedBytes: 0,
              totalBytes: spec.totalBytes
            };
          }
          actualBytes += file.size;
        } catch (error) {
          if (isNotFoundError(error)) {
            return {
              modelId: spec.id,
              installed: false,
              installedBytes: 0,
              totalBytes: spec.totalBytes
            };
          }
          throw error;
        }
      }

      return {
        modelId: spec.id,
        installed: true,
        installedBytes: actualBytes,
        totalBytes: spec.totalBytes,
        sourceId: manifest.sourceId,
        installedAt: manifest.installedAt
      };
    },

    async openPartWriter(modelId: string, fileName: string): Promise<OpfsWritableStreamLike> {
      const modelDir = await getModelDir(modelId, true);
      if (!modelDir) {
        throw new Error(`无法创建离线模型目录：${modelId}`);
      }
      const partHandle = await modelDir.getFileHandle(`${fileName}${OFFLINE_MODEL_PART_SUFFIX}`, {
        create: true
      });
      return partHandle.createWritable();
    },

    async commitPartFile(modelId: string, fileName: string): Promise<void> {
      const modelDir = await getModelDir(modelId, false);
      if (!modelDir) {
        throw new Error(`找不到离线模型目录：${modelId}`);
      }
      const partName = `${fileName}${OFFLINE_MODEL_PART_SUFFIX}`;
      const partHandle = await modelDir.getFileHandle(partName, { create: false });
      if (typeof partHandle.move === "function") {
        await partHandle.move(fileName);
        return;
      }
      const destHandle = await modelDir.getFileHandle(fileName, { create: true });
      await copyFileHandleContent(partHandle, destHandle);
      await removeEntryIfExists(modelDir, partName);
    },

    async removePartFile(modelId: string, fileName: string): Promise<void> {
      const modelDir = await getModelDir(modelId, false);
      if (!modelDir) return;
      await removeEntryIfExists(modelDir, `${fileName}${OFFLINE_MODEL_PART_SUFFIX}`);
    },

    async cleanupPartFiles(modelId: string): Promise<void> {
      const modelDir = await getModelDir(modelId, false);
      if (!modelDir || typeof modelDir.keys !== "function") return;
      const toRemove: string[] = [];
      for await (const entryName of modelDir.keys()) {
        if (entryName.endsWith(OFFLINE_MODEL_PART_SUFFIX)) {
          toRemove.push(entryName);
        }
      }
      for (const name of toRemove) {
        await removeEntryIfExists(modelDir, name);
      }
    },

    async writeManifest(
      spec: OfflineModelSpec,
      sourceId: OfflineModelSourceId
    ): Promise<OfflineModelManifest> {
      const modelDir = await getModelDir(spec.id, true);
      if (!modelDir) {
        throw new Error(`无法创建离线模型目录：${spec.id}`);
      }
      const manifest: OfflineModelManifest = {
        version: 1,
        modelId: spec.id,
        sourceId,
        totalBytes: spec.totalBytes,
        installedAt: now(),
        files: spec.files.map((file) => ({
          name: file.name,
          bytes: file.bytes,
          sha256: file.sha256
        }))
      };
      const partName = `${OFFLINE_MODEL_MANIFEST_FILE}${OFFLINE_MODEL_PART_SUFFIX}`;
      const partHandle = await modelDir.getFileHandle(partName, { create: true });
      const writer = await partHandle.createWritable();
      try {
        await writer.write(JSON.stringify(manifest, null, 2));
        await writer.close();
      } catch (error) {
        if (typeof writer.abort === "function") {
          await writer.abort(error).catch(() => {});
        }
        throw error;
      }
      if (typeof partHandle.move === "function") {
        await partHandle.move(OFFLINE_MODEL_MANIFEST_FILE);
      } else {
        const destHandle = await modelDir.getFileHandle(OFFLINE_MODEL_MANIFEST_FILE, {
          create: true
        });
        await copyFileHandleContent(partHandle, destHandle);
        await removeEntryIfExists(modelDir, partName);
      }
      return manifest;
    },

    async verifyIntegrity(spec: OfflineModelSpec): Promise<boolean> {
      const status = await this.getStatus(spec);
      if (!status.installed) return false;
      const modelDir = await getModelDir(spec.id, false);
      if (!modelDir) return false;
      for (const fileSpec of spec.files) {
        try {
          const handle = await modelDir.getFileHandle(fileSpec.name, { create: false });
          const file = await handle.getFile();
          const digest = await hashOpfsFile(file);
          if (
            digest.bytes !== fileSpec.bytes ||
            digest.sha256.toLowerCase() !== fileSpec.sha256.toLowerCase()
          ) {
            return false;
          }
        } catch (error) {
          if (isNotFoundError(error)) {
            return false;
          }
          throw error;
        }
      }
      return true;
    },

    async readFileBytes(modelId: string, fileName: string): Promise<Uint8Array> {
      const modelDir = await getModelDir(modelId, false);
      if (!modelDir) {
        throw new Error(`离线模型尚未下载：${modelId}`);
      }
      const handle = await modelDir.getFileHandle(fileName, { create: false });
      const file = await handle.getFile();
      return new Uint8Array(await file.arrayBuffer());
    },

    async readFileText(modelId: string, fileName: string): Promise<string> {
      const modelDir = await getModelDir(modelId, false);
      if (!modelDir) {
        throw new Error(`离线模型尚未下载：${modelId}`);
      }
      const handle = await modelDir.getFileHandle(fileName, { create: false });
      const file = await handle.getFile();
      return file.text();
    },

    async deleteModel(modelId: string): Promise<void> {
      const baseDir = await getBaseDir(false);
      if (!baseDir) return;
      await removeEntryIfExists(baseDir, modelId, true);
    }
  };
}
