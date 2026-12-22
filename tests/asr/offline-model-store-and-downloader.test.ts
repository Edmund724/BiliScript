// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createOfflineModelDownloader } from "../../apps/extension/src/asr/offline-model-downloader.js";
import {
  OCR_MODEL_SPEC,
  SENSEVOICE_SMALL_INT8_MODEL_ID,
  SENSEVOICE_SMALL_INT8_SPEC,
  getAlternateOfflineModelSource,
  getOfflineModelSourcePermissionOrigins,
  resolveOfflineModelFileUrl,
  type OfflineModelSpec
} from "../../apps/extension/src/asr/offline-model-registry.js";
import {
  createOfflineModelStore,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
  type OpfsWritableStreamLike
} from "../../apps/extension/src/asr/offline-model-store.js";
import { sha256Hex } from "../../apps/extension/src/asr/sha256-stream.js";
import type { OfflineModelStatusSnapshot } from "../../apps/extension/src/asr/offline-model-protocol.js";

function createNotFoundError(name: string): DOMException {
  return new DOMException(`Entry not found: ${name}`, "NotFoundError");
}

function createMemoryOpfsRoot(options: { supportMove?: boolean } = {}): {
  root: OpfsDirectoryHandleLike;
  listAllPaths: () => string[];
} {
  const supportMove = options.supportMove !== false;

  interface MemDir {
    kind: "dir";
    entries: Map<string, MemDir | MemFile>;
  }
  interface MemFile {
    kind: "file";
    bytes: Uint8Array;
  }

  const rootNode: MemDir = { kind: "dir", entries: new Map() };

  function makeFileHandle(dir: MemDir, name: string, file: MemFile): OpfsFileHandleLike {
    const handle: OpfsFileHandleLike = {
      name,
      async getFile() {
        const snapshot = new Uint8Array(file.bytes);
        return {
          size: snapshot.byteLength,
          async arrayBuffer() {
            return snapshot.buffer.slice(
              snapshot.byteOffset,
              snapshot.byteOffset + snapshot.byteLength
            );
          },
          async text() {
            return new TextDecoder().decode(snapshot);
          },
          stream() {
            return new ReadableStream<Uint8Array>({
              start(controller) {
                if (snapshot.byteLength > 0) {
                  controller.enqueue(snapshot);
                }
                controller.close();
              }
            });
          }
        };
      },
      async createWritable(): Promise<OpfsWritableStreamLike> {
        const chunks: Uint8Array[] = [];
        let aborted = false;
        return {
          async write(data) {
            if (typeof data === "string") {
              chunks.push(new TextEncoder().encode(data));
            } else {
              chunks.push(new Uint8Array(data));
            }
          },
          async close() {
            if (aborted) return;
            const total = chunks.reduce((sum, item) => sum + item.byteLength, 0);
            const merged = new Uint8Array(total);
            let offset = 0;
            for (const chunk of chunks) {
              merged.set(chunk, offset);
              offset += chunk.byteLength;
            }
            file.bytes = merged;
          },
          async abort() {
            aborted = true;
            chunks.length = 0;
          }
        };
      },
      ...(supportMove
        ? {
            async move(newName: string) {
              dir.entries.delete(name);
              dir.entries.set(newName, file);
            }
          }
        : {})
    };
    return handle;
  }

  function makeDirHandle(dir: MemDir): OpfsDirectoryHandleLike {
    return {
      async getDirectoryHandle(name, opts) {
        const existing = dir.entries.get(name);
        if (existing) {
          if (existing.kind !== "dir") {
            throw new Error(`Not a directory: ${name}`);
          }
          return makeDirHandle(existing);
        }
        if (!opts?.create) {
          throw createNotFoundError(name);
        }
        const created: MemDir = { kind: "dir", entries: new Map() };
        dir.entries.set(name, created);
        return makeDirHandle(created);
      },
      async getFileHandle(name, opts) {
        const existing = dir.entries.get(name);
        if (existing) {
          if (existing.kind !== "file") {
            throw new Error(`Not a file: ${name}`);
          }
          return makeFileHandle(dir, name, existing);
        }
        if (!opts?.create) {
          throw createNotFoundError(name);
        }
        const created: MemFile = { kind: "file", bytes: new Uint8Array(0) };
        dir.entries.set(name, created);
        return makeFileHandle(dir, name, created);
      },
      async removeEntry(name) {
        if (!dir.entries.has(name)) {
          throw createNotFoundError(name);
        }
        dir.entries.delete(name);
      },
      async *keys() {
        for (const key of dir.entries.keys()) {
          yield key;
        }
      }
    };
  }

  function listAllPaths(): string[] {
    const paths: string[] = [];
    const walk = (node: MemDir, prefix: string) => {
      for (const [name, entry] of node.entries.entries()) {
        const full = prefix ? `${prefix}/${name}` : name;
        if (entry.kind === "dir") {
          walk(entry, full);
        } else {
          paths.push(full);
        }
      }
    };
    walk(rootNode, "");
    return paths.sort();
  }

  return { root: makeDirHandle(rootNode), listAllPaths };
}

function makeStreamingResponse(bytes: Uint8Array, chunkSize = 16): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
        controller.enqueue(bytes.subarray(offset, Math.min(offset + chunkSize, bytes.byteLength)));
      }
      controller.close();
    }
  });
  return new Response(stream, { status: 200 });
}

describe("SenseVoice 模型清单与 OPFS 隔离存储（offline-model-registry & store）", () => {
  it("SENSEVOICE_SMALL_INT8_SPEC 文件总字节、URL 与按需授权域名完整一致", () => {
    expect(SENSEVOICE_SMALL_INT8_SPEC.id).toBe(SENSEVOICE_SMALL_INT8_MODEL_ID);
    expect(SENSEVOICE_SMALL_INT8_SPEC.files).toHaveLength(4);
    expect(
      SENSEVOICE_SMALL_INT8_SPEC.files.reduce((sum, f) => sum + f.bytes, 0)
    ).toBe(SENSEVOICE_SMALL_INT8_SPEC.totalBytes);
    expect(
      resolveOfflineModelFileUrl(SENSEVOICE_SMALL_INT8_SPEC, "modelscope", "model_quant.onnx")
    ).toBe("https://www.modelscope.cn/models/iic/SenseVoiceSmall-onnx/resolve/master/model_quant.onnx");
    expect(
      resolveOfflineModelFileUrl(SENSEVOICE_SMALL_INT8_SPEC, "huggingface", "tokens.json")
    ).toBe("https://huggingface.co/haixuantao/SenseVoiceSmall-onnx/resolve/main/tokens.json");
    expect(
      resolveOfflineModelFileUrl(SENSEVOICE_SMALL_INT8_SPEC, "hf-mirror", "tokens.json")
    ).toBe("https://hf-mirror.com/haixuantao/SenseVoiceSmall-onnx/resolve/main/tokens.json");
    expect(
      resolveOfflineModelFileUrl(OCR_MODEL_SPEC, "hf-mirror", "det.onnx")
    ).toBe(
      "https://hf-mirror.com/PaddlePaddle/PP-OCRv6_tiny_det_onnx/resolve/2ba1506c0380b8f0b03dd142459aac66d4421f6c/inference.onnx"
    );
    expect(getOfflineModelSourcePermissionOrigins(SENSEVOICE_SMALL_INT8_SPEC, "modelscope")).toEqual([
      "https://www.modelscope.cn/*",
      "https://*.modelscope.cn/*"
    ]);
    expect(getOfflineModelSourcePermissionOrigins(SENSEVOICE_SMALL_INT8_SPEC, "huggingface")).toEqual([
      "https://huggingface.co/*",
      "https://*.hf.co/*",
      "https://*.huggingface.co/*"
    ]);
    expect(getOfflineModelSourcePermissionOrigins(SENSEVOICE_SMALL_INT8_SPEC, "hf-mirror")).toEqual([
      "https://hf-mirror.com/*",
      "https://*.hf.co/*"
    ]);
    expect(getAlternateOfflineModelSource(SENSEVOICE_SMALL_INT8_SPEC, "modelscope")).toBe("hf-mirror");
    expect(getAlternateOfflineModelSource(SENSEVOICE_SMALL_INT8_SPEC, "hf-mirror")).toBe("huggingface");
    expect(getAlternateOfflineModelSource(SENSEVOICE_SMALL_INT8_SPEC, "huggingface")).toBe("modelscope");
  });

  it("OPFS 写入 .part、提交、校验、读取与删除闭环在有无 move() 下均正常", async () => {
    for (const supportMove of [true, false]) {
      const mem = createMemoryOpfsRoot({ supportMove });
      const store = createOfflineModelStore({
        getRootDirectory: async () => mem.root,
        now: () => 1_700_000_000_000
      });
      const fileA = new TextEncoder().encode("fake-onnx-binary-content");
      const fileB = new TextEncoder().encode('["<blank>","你好"]');
      const spec: OfflineModelSpec = {
        ...SENSEVOICE_SMALL_INT8_SPEC,
        id: "test-mini-model",
        totalBytes: fileA.byteLength + fileB.byteLength,
        files: [
          { name: "model_quant.onnx", bytes: fileA.byteLength, sha256: sha256Hex(fileA) },
          { name: "tokens.json", bytes: fileB.byteLength, sha256: sha256Hex(fileB) }
        ]
      };

      expect((await store.getStatus(spec)).installed).toBe(false);

      for (const [name, data] of [
        ["model_quant.onnx", fileA],
        ["tokens.json", fileB]
      ] as const) {
        const writer = await store.openPartWriter(spec.id, name);
        await writer.write(new Uint8Array(data));
        await writer.close();
        await store.commitPartFile(spec.id, name);
      }
      await store.writeManifest(spec, "modelscope");

      const status = await store.getStatus(spec);
      expect(status).toEqual({
        modelId: "test-mini-model",
        installed: true,
        installedBytes: spec.totalBytes,
        totalBytes: spec.totalBytes,
        sourceId: "modelscope",
        installedAt: 1_700_000_000_000
      });
      expect(await store.verifyIntegrity(spec)).toBe(true);
      expect(await store.readFileBytes(spec.id, "model_quant.onnx")).toEqual(fileA);
      expect(await store.readFileText(spec.id, "tokens.json")).toBe('["<blank>","你好"]');
      expect(mem.listAllPaths().some((p) => p.endsWith(".part"))).toBe(false);

      await store.deleteModel(spec.id);
      expect((await store.getStatus(spec)).installed).toBe(false);
      expect(mem.listAllPaths()).toEqual([]);
    }
  });
});

describe("流式模型下载器（asr/offline-model-downloader）", () => {
  it("端到端流式下载全部文件、逐块计算 SHA-256、校验提交至 OPFS 并可完整读取与删除", async () => {
    const mem = createMemoryOpfsRoot();
    const store = createOfflineModelStore({
      getRootDirectory: async () => mem.root,
      now: () => 1_700_000_001_000
    });
    const payloads = new Map<string, Uint8Array>([
      ["model_quant.onnx", new Uint8Array(1024).fill(7)],
      ["tokens.json", new TextEncoder().encode('["<blank>","测","试"]')],
      ["am.mvn", new TextEncoder().encode("<AddShift> [ 0 0 ]\n<Rescale> [ 1 1 ]")],
      ["config.yaml", new TextEncoder().encode("frontend: wav_frontend\n")]
    ]);
    const files = [...payloads.entries()].map(([name, bytes]) => ({
      name,
      bytes: bytes.byteLength,
      sha256: sha256Hex(bytes)
    }));
    const miniSpec: OfflineModelSpec = {
      ...SENSEVOICE_SMALL_INT8_SPEC,
      id: "mini-sensevoice",
      totalBytes: files.reduce((sum, f) => sum + f.bytes, 0),
      files
    };

    const observedPhases: string[] = [];
    const downloader = createOfflineModelDownloader({
      store,
      resolveSpec: (id) => (id === miniSpec.id ? miniSpec : null),
      progressIntervalMs: 0,
      maxRetriesPerSource: 0,
      fetchFn: async (url) => {
        const fileName = url.split("/").pop() ?? "";
        const data = payloads.get(fileName);
        if (!data) return new Response(null, { status: 404 });
        return makeStreamingResponse(data, 64);
      }
    });

    const result = await downloader.download({
      modelId: miniSpec.id,
      sourceId: "modelscope",
      onProgress: (snap) => {
        if (observedPhases[observedPhases.length - 1] !== snap.phase) {
          observedPhases.push(snap.phase);
        }
      }
    });

    expect(result.phase).toBe("ready");
    expect(result.installedBytes).toBe(miniSpec.totalBytes);
    expect(result.progress).toBe(1);
    expect(result.installedAt).toBe(1_700_000_001_000);
    expect(observedPhases).toEqual(["downloading", "verifying", "ready"]);
    expect(await store.verifyIntegrity(miniSpec)).toBe(true);
    expect((await downloader.getStatus(miniSpec.id)).phase).toBe("ready");
    expect(mem.listAllPaths().some((p) => p.endsWith(".part"))).toBe(false);

    const afterDelete = await downloader.deleteModel(miniSpec.id);
    expect(afterDelete.phase).toBe("not-installed");
    expect((await downloader.getStatus(miniSpec.id)).phase).toBe("not-installed");
  });

  it("字节数一致但 SHA-256 不匹配时拒绝提交并清理 .part", async () => {
    const mem = createMemoryOpfsRoot();
    const store = createOfflineModelStore({ getRootDirectory: async () => mem.root });
    const expected = new Uint8Array([10, 20, 30, 40]);
    const corrupted = new Uint8Array([10, 20, 30, 99]);
    const miniSpec: OfflineModelSpec = {
      ...SENSEVOICE_SMALL_INT8_SPEC,
      id: "mini-corrupt",
      totalBytes: expected.byteLength,
      files: [{ name: "config.yaml", bytes: expected.byteLength, sha256: sha256Hex(expected) }]
    };

    const downloader = createOfflineModelDownloader({
      store,
      resolveSpec: (id) => (id === miniSpec.id ? miniSpec : null),
      maxRetriesPerSource: 0,
      fetchFn: async () => makeStreamingResponse(corrupted, 2)
    });

    const result = await downloader.download({
      modelId: miniSpec.id,
      allowFallback: false
    });

    expect(result.phase).toBe("error");
    expect(result.error).toContain("SHA-256 校验失败");
    expect((await store.getStatus(miniSpec)).installed).toBe(false);
    expect(mem.listAllPaths().some((p) => p.endsWith(".part"))).toBe(false);
  });

  it("流式校验失败时拒绝提交并清理 .part 文件，主源失败且备用源已授权时自动回退", async () => {
    const mem = createMemoryOpfsRoot();
    const store = createOfflineModelStore({ getRootDirectory: async () => mem.root });
    const badBytes = new Uint8Array([1, 2, 3, 4]);
    const requestedUrls: string[] = [];

    const downloader = createOfflineModelDownloader({
      store,
      maxRetriesPerSource: 0,
      hasSourcePermission: async (_spec, sourceId) => sourceId === "modelscope",
      fetchFn: async (url) => {
        requestedUrls.push(url);
        return makeStreamingResponse(badBytes);
      }
    });

    const failed = await downloader.download({
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
      sourceId: "modelscope",
      allowFallback: true
    });

    expect(failed.phase).toBe("error");
    expect(failed.error).toContain("大小校验失败");
    expect(failed.error).toContain("HF 镜像");
    expect(requestedUrls).toHaveLength(1);
    expect(mem.listAllPaths().some((p) => p.endsWith(".part"))).toBe(false);
  });

  it("取消下载中止 fetch、清理 .part 并恢复未安装状态", async () => {
    const mem = createMemoryOpfsRoot();
    const store = createOfflineModelStore({ getRootDirectory: async () => mem.root });
    let abortSeen = false;
    const fetchEntered: { resolve?: () => void } = {};
    const waitFetchEntered = new Promise<void>((resolve) => {
      fetchEntered.resolve = resolve;
    });

    const downloader = createOfflineModelDownloader({
      store,
      maxRetriesPerSource: 0,
      fetchFn: async (_url, init) => {
        const signal = init?.signal;
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array(32));
              fetchEntered.resolve?.();
              signal?.addEventListener("abort", () => {
                abortSeen = true;
                controller.error(new DOMException("aborted", "AbortError"));
              });
            }
          }),
          { status: 200 }
        );
      }
    });

    const events: OfflineModelStatusSnapshot[] = [];
    downloader.subscribe((snap) => events.push(snap));

    const started = downloader.startDownload({
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
      sourceId: "modelscope",
      allowFallback: false
    });
    expect(started.initialStatus.phase).toBe("downloading");

    await waitFetchEntered;
    const cancelled = await downloader.cancel(SENSEVOICE_SMALL_INT8_MODEL_ID);
    const settled = await started.done;

    expect(abortSeen).toBe(true);
    expect(cancelled.phase).toBe("not-installed");
    expect(settled.phase).toBe("not-installed");
    expect(mem.listAllPaths().some((p) => p.endsWith(".part"))).toBe(false);
    expect(events.some((e) => e.phase === "downloading")).toBe(true);
    expect(events[events.length - 1]?.phase).toBe("not-installed");
  });

  it("主源网络失败且备用源已授权时依次回退至 HF 镜像和 HuggingFace 并标记 fallbackUsed", async () => {
    const mem = createMemoryOpfsRoot();
    const store = createOfflineModelStore({ getRootDirectory: async () => mem.root });
    const attemptedHosts: string[] = [];

    const downloader = createOfflineModelDownloader({
      store,
      maxRetriesPerSource: 0,
      hasSourcePermission: async () => true,
      fetchFn: async (url) => {
        attemptedHosts.push(new URL(url).hostname);
        if (url.includes("modelscope.cn")) {
          return new Response(null, { status: 503 });
        }
        return new Response(null, { status: 502 });
      }
    });

    const result = await downloader.download({
      modelId: SENSEVOICE_SMALL_INT8_MODEL_ID,
      sourceId: "modelscope",
      allowFallback: true
    });

    expect(attemptedHosts).toEqual(["www.modelscope.cn", "hf-mirror.com", "huggingface.co"]);
    expect(result.phase).toBe("error");
    expect(result.sourceId).toBe("huggingface");
    expect(result.fallbackUsed).toBe(true);
    expect(result.error).toContain("HTTP 502");
  });

  it("主源网络失败时自动切换至 HF 镜像并完成下载", async () => {
    const mem = createMemoryOpfsRoot();
    const store = createOfflineModelStore({
      getRootDirectory: async () => mem.root,
      now: () => 1_700_000_002_000
    });
    const bytes = new Uint8Array(64).fill(3);
    const miniSpec: OfflineModelSpec = {
      ...SENSEVOICE_SMALL_INT8_SPEC,
      id: "mini-fallback-mirror",
      totalBytes: bytes.byteLength,
      files: [{ name: "model_quant.onnx", bytes: bytes.byteLength, sha256: sha256Hex(bytes) }]
    };
    const requestedUrls: string[] = [];

    const downloader = createOfflineModelDownloader({
      store,
      resolveSpec: (id) => (id === miniSpec.id ? miniSpec : null),
      progressIntervalMs: 0,
      maxRetriesPerSource: 0,
      hasSourcePermission: async () => true,
      fetchFn: async (url) => {
        requestedUrls.push(url);
        if (url.includes("modelscope.cn")) {
          return new Response(null, { status: 503 });
        }
        if (url.includes("hf-mirror.com")) {
          return makeStreamingResponse(bytes, 16);
        }
        return new Response(null, { status: 500 });
      }
    });

    const result = await downloader.download({
      modelId: miniSpec.id,
      sourceId: "modelscope",
      allowFallback: true
    });

    expect(requestedUrls).toEqual([
      "https://www.modelscope.cn/models/iic/SenseVoiceSmall-onnx/resolve/master/model_quant.onnx",
      "https://hf-mirror.com/haixuantao/SenseVoiceSmall-onnx/resolve/main/model_quant.onnx"
    ]);
    expect(result.phase).toBe("ready");
    expect(result.sourceId).toBe("hf-mirror");
    expect(result.fallbackUsed).toBe(true);
    expect(await store.verifyIntegrity(miniSpec)).toBe(true);
  });

  it("同模型并发 startDownload 自动去重并共享进行中任务", async () => {
    const mem = createMemoryOpfsRoot();
    const store = createOfflineModelStore({ getRootDirectory: async () => mem.root });
    const fetchEntered: { resolve?: () => void } = {};
    const waitFetchEntered = new Promise<void>((resolve) => {
      fetchEntered.resolve = resolve;
    });
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      fetchEntered.resolve?.();
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            init?.signal?.addEventListener("abort", () => {
              controller.error(new DOMException("aborted", "AbortError"));
            });
          }
        }),
        { status: 200 }
      );
    });

    const downloader = createOfflineModelDownloader({
      store,
      maxRetriesPerSource: 0,
      fetchFn: fetchMock
    });

    const first = downloader.startDownload({ modelId: SENSEVOICE_SMALL_INT8_MODEL_ID });
    const second = downloader.startDownload({ modelId: SENSEVOICE_SMALL_INT8_MODEL_ID });

    expect(second.done).toBe(first.done);
    await waitFetchEntered;
    await downloader.cancel(SENSEVOICE_SMALL_INT8_MODEL_ID);
    await first.done;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
