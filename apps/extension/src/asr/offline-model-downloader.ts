import { getErrorMessage } from "@biliscript/core/shared/error-helpers";
import {
  getAlternateOfflineModelSource,
  getOfflineModelSource,
  getOfflineModelSpec,
  resolveOfflineModelFileUrl,
  SENSEVOICE_SMALL_INT8_MODEL_ID,
  type OfflineModelFileSpec,
  type OfflineModelSourceId,
  type OfflineModelSpec
} from "./offline-model-registry.js";
import { createOfflineModelStore, type OfflineModelStore } from "./offline-model-store.js";
import type { OfflineModelStatusSnapshot } from "./offline-model-protocol.js";
import { createSha256Hasher } from "./sha256-stream.js";

export type OfflineModelProgressListener = (snapshot: OfflineModelStatusSnapshot) => void;

export interface OfflineModelDownloadOptions {
  readonly modelId?: string;
  readonly sourceId?: OfflineModelSourceId;
  readonly allowFallback?: boolean;
  readonly onProgress?: OfflineModelProgressListener;
}

export interface OfflineModelDownloaderDeps {
  readonly store?: OfflineModelStore;
  readonly resolveSpec?: (modelId: string) => OfflineModelSpec | null;
  readonly fetchFn?: (input: string, init?: RequestInit) => Promise<Response>;
  readonly hasSourcePermission?: (
    spec: OfflineModelSpec,
    sourceId: OfflineModelSourceId
  ) => Promise<boolean>;
  readonly now?: () => number;
  readonly progressIntervalMs?: number;
  readonly maxRetriesPerSource?: number;
}

export interface OfflineModelDownloader {
  getStatus(modelId?: string): Promise<OfflineModelStatusSnapshot>;
  download(options?: OfflineModelDownloadOptions): Promise<OfflineModelStatusSnapshot>;
  startDownload(options?: OfflineModelDownloadOptions): {
    readonly initialStatus: OfflineModelStatusSnapshot;
    readonly done: Promise<OfflineModelStatusSnapshot>;
  };
  cancel(modelId?: string): Promise<OfflineModelStatusSnapshot>;
  deleteModel(modelId?: string): Promise<OfflineModelStatusSnapshot>;
  subscribe(listener: OfflineModelProgressListener): () => void;
}

interface ActiveDownloadJob {
  readonly modelId: string;
  readonly controller: AbortController;
  snapshot: OfflineModelStatusSnapshot;
  promise: Promise<OfflineModelStatusSnapshot>;
}

const DEFAULT_PROGRESS_INTERVAL_MS = 120;
const DEFAULT_MAX_RETRIES_PER_SOURCE = 1;

function toWritableBytes(chunk: Uint8Array): Uint8Array<ArrayBuffer> {
  if (chunk.buffer instanceof ArrayBuffer) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  const copy = new Uint8Array(chunk.byteLength);
  copy.set(chunk);
  return copy;
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (error instanceof DOMException && error.name === "AbortError") return true;
  if (error instanceof Error && error.name === "AbortError") return true;
  return false;
}

function clampProgress(downloadedBytes: number, totalBytes: number): number {
  if (totalBytes <= 0) return 0;
  const ratio = downloadedBytes / totalBytes;
  if (ratio <= 0) return 0;
  if (ratio >= 1) return 1;
  return ratio;
}

function listAlternateSources(
  spec: OfflineModelSpec,
  primarySource: OfflineModelSourceId
): readonly OfflineModelSourceId[] {
  const sources: OfflineModelSourceId[] = [];
  const seen = new Set<OfflineModelSourceId>([primarySource]);
  let next = getAlternateOfflineModelSource(spec, primarySource);
  while (next && !seen.has(next)) {
    sources.push(next);
    seen.add(next);
    next = getAlternateOfflineModelSource(spec, next);
  }
  return sources;
}

function buildIdleSnapshot(
  spec: OfflineModelSpec,
  storageStatus: Awaited<ReturnType<OfflineModelStore["getStatus"]>>,
  fallbackSource?: OfflineModelSourceId
): OfflineModelStatusSnapshot {
  if (storageStatus.installed) {
    return {
      modelId: spec.id,
      phase: "ready",
      sourceId: storageStatus.sourceId ?? fallbackSource ?? spec.defaultSource,
      installedBytes: storageStatus.installedBytes,
      totalBytes: spec.totalBytes,
      downloadedBytes: spec.totalBytes,
      currentFile: "",
      progress: 1,
      speedBytesPerSec: 0,
      ...(storageStatus.installedAt !== undefined ? { installedAt: storageStatus.installedAt } : {})
    };
  }
  return {
    modelId: spec.id,
    phase: "not-installed",
    sourceId: fallbackSource ?? spec.defaultSource,
    installedBytes: 0,
    totalBytes: spec.totalBytes,
    downloadedBytes: 0,
    currentFile: "",
    progress: 0,
    speedBytesPerSec: 0
  };
}

export function createOfflineModelDownloader(
  deps: OfflineModelDownloaderDeps = {}
): OfflineModelDownloader {
  const store = deps.store ?? createOfflineModelStore();
  const resolveSpec = deps.resolveSpec ?? getOfflineModelSpec;
  const fetchFn = deps.fetchFn ?? ((input: string, init?: RequestInit) => fetch(input, init));
  const hasSourcePermission = deps.hasSourcePermission ?? (async () => true);
  const now = deps.now ?? Date.now;
  const progressIntervalMs = deps.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS;
  const maxRetriesPerSource = deps.maxRetriesPerSource ?? DEFAULT_MAX_RETRIES_PER_SOURCE;

  const activeJobs = new Map<string, ActiveDownloadJob>();
  const lastSnapshots = new Map<string, OfflineModelStatusSnapshot>();
  const listeners = new Set<OfflineModelProgressListener>();

  function requireSpec(modelId?: string): OfflineModelSpec {
    const id = (modelId ?? SENSEVOICE_SMALL_INT8_MODEL_ID).trim() || SENSEVOICE_SMALL_INT8_MODEL_ID;
    const spec = resolveSpec(id);
    if (!spec) {
      throw new Error(`未知的离线模型：${id}`);
    }
    return spec;
  }

  function emitSnapshot(
    snapshot: OfflineModelStatusSnapshot,
    extraListener?: OfflineModelProgressListener
  ): void {
    lastSnapshots.set(snapshot.modelId, snapshot);
    extraListener?.(snapshot);
    for (const listener of listeners) {
      try {
        listener(snapshot);
      } catch {
      }
    }
  }

  async function downloadSingleFile(
    spec: OfflineModelSpec,
    sourceId: OfflineModelSourceId,
    fileSpec: OfflineModelFileSpec,
    completedBytesBeforeFile: number,
    signal: AbortSignal,
    onChunkProgress: (fileBytes: number) => void
  ): Promise<void> {
    const url = resolveOfflineModelFileUrl(spec, sourceId, fileSpec.name);
    const response = await fetchFn(url, {
      method: "GET",
      credentials: "omit",
      redirect: "follow",
      signal
    });
    if (!response.ok) {
      throw new Error(`下载 ${fileSpec.name} 失败（HTTP ${response.status}）`);
    }

    const writer = await store.openPartWriter(spec.id, fileSpec.name);
    const hasher = createSha256Hasher();
    let writtenBytes = 0;

    try {
      if (response.body && typeof response.body.getReader === "function") {
        const reader = response.body.getReader();
        try {
          for (;;) {
            if (signal.aborted) {
              throw new DOMException("下载已取消", "AbortError");
            }
            const chunk = await reader.read();
            if (chunk.done) break;
            if (chunk.value && chunk.value.byteLength > 0) {
              hasher.update(chunk.value);
              await writer.write(toWritableBytes(chunk.value));
              writtenBytes += chunk.value.byteLength;
              onChunkProgress(completedBytesBeforeFile + writtenBytes);
            }
          }
        } finally {
          reader.releaseLock();
        }
      } else {
        const buffer = new Uint8Array(await response.arrayBuffer());
        if (signal.aborted) {
          throw new DOMException("下载已取消", "AbortError");
        }
        hasher.update(buffer);
        await writer.write(buffer);
        writtenBytes = buffer.byteLength;
        onChunkProgress(completedBytesBeforeFile + writtenBytes);
      }

      if (writtenBytes !== fileSpec.bytes) {
        throw new Error(
          `文件 ${fileSpec.name} 大小校验失败（期望 ${fileSpec.bytes} B，实际 ${writtenBytes} B）`
        );
      }

      const actualHash = hasher.digestHex();
      if (actualHash.toLowerCase() !== fileSpec.sha256.toLowerCase()) {
        throw new Error(`文件 ${fileSpec.name} SHA-256 校验失败`);
      }

      await writer.close();
    } catch (error) {
      if (typeof writer.abort === "function") {
        await writer.abort(error).catch(() => {});
      } else {
        await writer.close().catch(() => {});
      }
      await store.removePartFile(spec.id, fileSpec.name).catch(() => {});
      throw error;
    }
  }

  async function downloadAllFilesFromSource(
    spec: OfflineModelSpec,
    sourceId: OfflineModelSourceId,
    fallbackUsed: boolean,
    job: ActiveDownloadJob,
    extraListener?: OfflineModelProgressListener
  ): Promise<OfflineModelStatusSnapshot> {
    const signal = job.controller.signal;
    const startedAt = now();
    let lastEmitAt = 0;
    let completedBytes = 0;

    const updateProgress = (
      phase: "downloading" | "verifying",
      downloadedBytes: number,
      currentFile: string,
      force: boolean
    ): void => {
      const currentTime = now();
      if (!force && currentTime - lastEmitAt < progressIntervalMs) {
        return;
      }
      lastEmitAt = currentTime;
      const elapsedSec = Math.max((currentTime - startedAt) / 1000, 0.001);
      const speedBytesPerSec =
        phase === "downloading" ? Math.round(downloadedBytes / elapsedSec) : 0;
      const snapshot: OfflineModelStatusSnapshot = {
        modelId: spec.id,
        phase,
        sourceId,
        installedBytes: 0,
        totalBytes: spec.totalBytes,
        downloadedBytes,
        currentFile,
        progress: clampProgress(downloadedBytes, spec.totalBytes),
        speedBytesPerSec,
        ...(fallbackUsed ? { fallbackUsed: true } : {})
      };
      job.snapshot = snapshot;
      emitSnapshot(snapshot, extraListener);
    };

    await store.cleanupPartFiles(spec.id).catch(() => {});

    for (const fileSpec of spec.files) {
      if (signal.aborted) {
        throw new DOMException("下载已取消", "AbortError");
      }
      updateProgress("downloading", completedBytes, fileSpec.name, true);
      await downloadSingleFile(
        spec,
        sourceId,
        fileSpec,
        completedBytes,
        signal,
        (totalDownloaded) => {
          updateProgress("downloading", totalDownloaded, fileSpec.name, false);
        }
      );
      completedBytes += fileSpec.bytes;
      updateProgress("downloading", completedBytes, fileSpec.name, true);
    }

    if (signal.aborted) {
      throw new DOMException("下载已取消", "AbortError");
    }

    updateProgress("verifying", spec.totalBytes, "", true);

    for (const fileSpec of spec.files) {
      if (signal.aborted) {
        throw new DOMException("下载已取消", "AbortError");
      }
      await store.commitPartFile(spec.id, fileSpec.name);
    }

    const manifest = await store.writeManifest(spec, sourceId);
    const readySnapshot: OfflineModelStatusSnapshot = {
      modelId: spec.id,
      phase: "ready",
      sourceId,
      installedBytes: spec.totalBytes,
      totalBytes: spec.totalBytes,
      downloadedBytes: spec.totalBytes,
      currentFile: "",
      progress: 1,
      speedBytesPerSec: 0,
      installedAt: manifest.installedAt,
      ...(fallbackUsed ? { fallbackUsed: true } : {})
    };
    job.snapshot = readySnapshot;
    emitSnapshot(readySnapshot, extraListener);
    return readySnapshot;
  }

  async function downloadWithRetriesForSource(
    spec: OfflineModelSpec,
    sourceId: OfflineModelSourceId,
    fallbackUsed: boolean,
    job: ActiveDownloadJob,
    extraListener?: OfflineModelProgressListener
  ): Promise<OfflineModelStatusSnapshot> {
    const attempts = Math.max(1, maxRetriesPerSource + 1);
    let lastError: unknown;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try {
        return await downloadAllFilesFromSource(
          spec,
          sourceId,
          fallbackUsed,
          job,
          extraListener
        );
      } catch (error) {
        lastError = error;
        await store.cleanupPartFiles(spec.id).catch(() => {});
        if (isAbortError(error, job.controller.signal)) {
          throw error;
        }
      }
    }
    throw lastError;
  }

  function startDownload(options: OfflineModelDownloadOptions = {}): {
    readonly initialStatus: OfflineModelStatusSnapshot;
    readonly done: Promise<OfflineModelStatusSnapshot>;
  } {
    const spec = requireSpec(options.modelId);
    const existing = activeJobs.get(spec.id);
    if (existing) {
      return {
        initialStatus: existing.snapshot,
        done: existing.promise
      };
    }

    const primarySource: OfflineModelSourceId = options.sourceId ?? spec.defaultSource;
    const primary = getOfflineModelSource(spec, primarySource);
    const allowFallback = options.allowFallback !== false;
    const controller = new AbortController();
    const initialStatus: OfflineModelStatusSnapshot = {
      modelId: spec.id,
      phase: "downloading",
      sourceId: primarySource,
      installedBytes: 0,
      totalBytes: spec.totalBytes,
      downloadedBytes: 0,
      currentFile: spec.files[0]?.name ?? "",
      progress: 0,
      speedBytesPerSec: 0
    };

    const job: ActiveDownloadJob = {
      modelId: spec.id,
      controller,
      snapshot: initialStatus,
      promise: Promise.resolve(initialStatus)
    };

    activeJobs.set(spec.id, job);
    emitSnapshot(initialStatus, options.onProgress);

    const run = (async (): Promise<OfflineModelStatusSnapshot> => {
      try {
        const primaryAllowed = await hasSourcePermission(spec, primarySource);
        if (!primaryAllowed) {
          throw new Error(`未授予 ${primary.label} 下载域名权限`);
        }

        try {
          return await downloadWithRetriesForSource(
            spec,
            primarySource,
            false,
            job,
            options.onProgress
          );
        } catch (primaryError) {
          if (isAbortError(primaryError, controller.signal)) {
            throw primaryError;
          }
          const alternateSources = allowFallback
            ? listAlternateSources(spec, primarySource)
            : [];
          if (alternateSources.length === 0) {
            throw primaryError;
          }
          let lastError: unknown = primaryError;
          const deniedSources = new Set<OfflineModelSourceId>();
          for (const alternateSource of alternateSources) {
            const alternateAllowed = await hasSourcePermission(spec, alternateSource);
            if (!alternateAllowed) {
              deniedSources.add(alternateSource);
              continue;
            }
            try {
              return await downloadWithRetriesForSource(
                spec,
                alternateSource,
                true,
                job,
                options.onProgress
              );
            } catch (alternateError) {
              if (isAbortError(alternateError, controller.signal)) {
                throw alternateError;
              }
              lastError = alternateError;
            }
          }
          const nextSource = getAlternateOfflineModelSource(spec, job.snapshot.sourceId);
          if (nextSource && deniedSources.has(nextSource)) {
            throw new Error(
              `${getErrorMessage(lastError)}；可切换至 ${getOfflineModelSource(spec, nextSource).label} 并授权后重试`
            );
          }
          throw lastError;
        }
      } catch (error) {
        await store.cleanupPartFiles(spec.id).catch(() => {});
        if (isAbortError(error, controller.signal)) {
          const storageStatus = await store.getStatus(spec).catch(() => ({
            modelId: spec.id,
            installed: false,
            installedBytes: 0,
            totalBytes: spec.totalBytes
          }));
          const cancelledSnapshot = buildIdleSnapshot(spec, storageStatus, primarySource);
          job.snapshot = cancelledSnapshot;
          emitSnapshot(cancelledSnapshot, options.onProgress);
          return cancelledSnapshot;
        }
        const errorSnapshot: OfflineModelStatusSnapshot = {
          modelId: spec.id,
          phase: "error",
          sourceId: job.snapshot.sourceId,
          installedBytes: 0,
          totalBytes: spec.totalBytes,
          downloadedBytes: job.snapshot.downloadedBytes,
          currentFile: job.snapshot.currentFile,
          progress: job.snapshot.progress,
          speedBytesPerSec: 0,
          error: getErrorMessage(error),
          ...(job.snapshot.fallbackUsed ? { fallbackUsed: true } : {})
        };
        job.snapshot = errorSnapshot;
        emitSnapshot(errorSnapshot, options.onProgress);
        return errorSnapshot;
      } finally {
        if (activeJobs.get(spec.id) === job) {
          activeJobs.delete(spec.id);
        }
      }
    })();

    job.promise = run;
    return {
      initialStatus,
      done: run
    };
  }

  return {
    async getStatus(modelId?: string): Promise<OfflineModelStatusSnapshot> {
      const spec = requireSpec(modelId);
      const active = activeJobs.get(spec.id);
      if (active) {
        return active.snapshot;
      }
      const storageStatus = await store.getStatus(spec);
      if (storageStatus.installed) {
        const ready = buildIdleSnapshot(spec, storageStatus);
        lastSnapshots.set(spec.id, ready);
        return ready;
      }
      const previous = lastSnapshots.get(spec.id);
      if (previous && previous.phase === "error") {
        return previous;
      }
      const idle = buildIdleSnapshot(spec, storageStatus, previous?.sourceId);
      lastSnapshots.set(spec.id, idle);
      return idle;
    },

    startDownload,

    async download(options: OfflineModelDownloadOptions = {}): Promise<OfflineModelStatusSnapshot> {
      return startDownload(options).done;
    },

    async cancel(modelId?: string): Promise<OfflineModelStatusSnapshot> {
      const spec = requireSpec(modelId);
      const active = activeJobs.get(spec.id);
      if (active) {
        active.controller.abort();
        return active.promise;
      }
      await store.cleanupPartFiles(spec.id).catch(() => {});
      const storageStatus = await store.getStatus(spec);
      const idle = buildIdleSnapshot(spec, storageStatus, lastSnapshots.get(spec.id)?.sourceId);
      emitSnapshot(idle);
      return idle;
    },

    async deleteModel(modelId?: string): Promise<OfflineModelStatusSnapshot> {
      const spec = requireSpec(modelId);
      const active = activeJobs.get(spec.id);
      if (active) {
        active.controller.abort();
        await active.promise.catch(() => {});
      }
      await store.deleteModel(spec.id);
      const snapshot: OfflineModelStatusSnapshot = {
        modelId: spec.id,
        phase: "not-installed",
        sourceId: lastSnapshots.get(spec.id)?.sourceId ?? spec.defaultSource,
        installedBytes: 0,
        totalBytes: spec.totalBytes,
        downloadedBytes: 0,
        currentFile: "",
        progress: 0,
        speedBytesPerSec: 0
      };
      emitSnapshot(snapshot);
      return snapshot;
    },

    subscribe(listener: OfflineModelProgressListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}
