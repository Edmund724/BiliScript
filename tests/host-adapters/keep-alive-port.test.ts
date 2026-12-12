import { describe, expect, it, vi } from "vitest";
import {
  createExtensionKeepAlivePort,
  type KeepAliveTaskSnapshot
} from "../../apps/extension/src/host-adapters/keep-alive-port.js";
import type { SwKeepaliveHandle } from "../../apps/extension/src/ai/sw-keepalive.js";

function createDeferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolveFn: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: resolveFn };
}

describe("host-adapters/keep-alive-port", () => {
  it("多任务并发租约共享单一底层保活并在计数归零时立即释放，后续任务可重新获取", async () => {
    const releaseFns: Array<ReturnType<typeof vi.fn>> = [];
    const acquireBackend = vi.fn((): SwKeepaliveHandle => {
      const release = vi.fn();
      releaseFns.push(release);
      return { release };
    });

    const port = createExtensionKeepAlivePort({ acquireBackend });

    const leaseOverview = await port.acquire({
      taskId: "overview-1",
      clipKey: "bilibili|BV1a|1",
      kind: "overview",
      title: "生成章节概览"
    });
    const leaseAsr = await port.acquire({
      taskId: "asr-1",
      clipKey: "bilibili|BV1b|2",
      kind: "asr",
      title: "语音转写"
    });

    expect(acquireBackend).toHaveBeenCalledTimes(1);
    expect(port.getActiveLeaseCount()).toBe(2);
    expect(port.isActive("overview-1")).toBe(true);
    expect(port.isActive("asr-1")).toBe(true);
    expect(releaseFns[0]).not.toHaveBeenCalled();

    leaseOverview.release();
    expect(port.getActiveLeaseCount()).toBe(1);
    expect(port.isActive("overview-1")).toBe(false);
    expect(port.isActive("asr-1")).toBe(true);
    expect(releaseFns[0]).not.toHaveBeenCalled();

    leaseAsr.release();
    expect(port.getActiveLeaseCount()).toBe(0);
    expect(port.isActive("asr-1")).toBe(false);
    expect(releaseFns[0]).toHaveBeenCalledTimes(1);

    const leaseNext = await port.acquire({
      taskId: "translation-1",
      clipKey: "youtube|vid1|yt",
      kind: "translation"
    });
    expect(acquireBackend).toHaveBeenCalledTimes(2);
    expect(port.getActiveLeaseCount()).toBe(1);

    leaseNext.release();
    expect(releaseFns[1]).toHaveBeenCalledTimes(1);
    expect(port.getActiveLeaseCount()).toBe(0);
  });

  it("重复释放同一租约保持幂等，同 taskId 重入租约按独立句柄计数", async () => {
    const backendRelease = vi.fn();
    const acquireBackend = vi.fn((): SwKeepaliveHandle => ({ release: backendRelease }));
    const port = createExtensionKeepAlivePort({ acquireBackend });

    const first = await port.acquire({
      taskId: "asr-shared",
      clipKey: "bilibili|BV1dup|1",
      kind: "asr"
    });
    const second = await port.acquire({
      taskId: "asr-shared",
      clipKey: "bilibili|BV1dup|1",
      kind: "asr"
    });

    expect(port.getActiveLeaseCount()).toBe(2);
    expect(port.listActiveTasks()).toEqual([
      {
        taskId: "asr-shared",
        clipKey: "bilibili|BV1dup|1",
        kind: "asr",
        leaseCount: 2
      }
    ]);

    first.release();
    first.release();
    first.release();

    expect(port.getActiveLeaseCount()).toBe(1);
    expect(port.isActive("asr-shared")).toBe(true);
    expect(backendRelease).not.toHaveBeenCalled();

    second.release();
    second.release();

    expect(port.getActiveLeaseCount()).toBe(0);
    expect(port.isActive("asr-shared")).toBe(false);
    expect(backendRelease).toHaveBeenCalledTimes(1);
  });

  it("update 更新任务进度与详情并在释放后安全忽略", async () => {
    const progressEvents: KeepAliveTaskSnapshot[] = [];
    const stateSnapshots: Array<readonly KeepAliveTaskSnapshot[]> = [];
    const port = createExtensionKeepAlivePort({
      acquireBackend: () => ({ release: vi.fn() }),
      onTaskProgress: (task) => progressEvents.push(task),
      onStateChange: (snapshot) => stateSnapshots.push(snapshot)
    });

    const lease = await port.acquire({
      taskId: "download-1",
      clipKey: "bilibili|BV1dl|1",
      kind: "download",
      title: "下载离线模型"
    });

    lease.update({ progress: 0.45, detail: "45%" });
    expect(progressEvents).toEqual([
      {
        taskId: "download-1",
        clipKey: "bilibili|BV1dl|1",
        kind: "download",
        title: "下载离线模型",
        detail: "45%",
        progress: 0.45,
        leaseCount: 1
      }
    ]);
    expect(port.listActiveTasks()[0]?.progress).toBe(0.45);

    lease.release();
    lease.update({ progress: 0.99, detail: "ignored" });
    expect(progressEvents).toHaveLength(1);
    expect(stateSnapshots.at(-1)).toEqual([]);
  });

  it("异步获取底层保活句柄期间若租约已全部释放则立即回收晚到句柄", async () => {
    const deferred = createDeferred<SwKeepaliveHandle>();
    const lateRelease = vi.fn();
    const acquireBackend = vi.fn(() => deferred.promise);
    const port = createExtensionKeepAlivePort({ acquireBackend });

    const acquirePromise = port.acquire({
      taskId: "live-1",
      clipKey: "bilibili|BV1live|1",
      kind: "live"
    });

    expect(port.getActiveLeaseCount()).toBe(1);
    port.releaseAll();
    expect(port.getActiveLeaseCount()).toBe(0);

    deferred.resolve({ release: lateRelease });
    await acquirePromise;

    expect(lateRelease).toHaveBeenCalledTimes(1);
    expect(port.getActiveLeaseCount()).toBe(0);
  });

  it("拒绝空的 taskId 或 clipKey", async () => {
    const port = createExtensionKeepAlivePort({
      acquireBackend: () => ({ release: vi.fn() })
    });

    await expect(
      port.acquire({ taskId: "   ", clipKey: "clip-1", kind: "overview" })
    ).rejects.toThrow("taskId");
    await expect(
      port.acquire({ taskId: "task-1", clipKey: "", kind: "overview" })
    ).rejects.toThrow("clipKey");
  });
});
