import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";

let mod: typeof import("../../apps/extension/src/ai/pool.js");

async function importModules() {
  vi.resetModules();
  resetModuleState();
  mod = await import("../../apps/extension/src/ai/pool.js");
}

beforeEach(async () => {
  await importModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("并发上限", () => {
  it("峰值 ≤ DEFAULT_MAP_CONCURRENCY（=3），全部项完成且结果齐全", async () => {
    const items = [0, 1, 2, 3, 4, 5, 6, 7];
    let inFlight = 0;
    let peak = 0;
    const done: number[] = [];
    const worker = vi.fn(async (item, index) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      done.push(index);
      return item * 10;
    });

    const results = await mod.runMapBounded({ items, worker });

    expect(peak).toBeLessThanOrEqual(mod.DEFAULT_MAP_CONCURRENCY);
    expect(mod.DEFAULT_MAP_CONCURRENCY).toBe(3);
    expect(peak).toBe(3);
    expect(results).toEqual([0, 10, 20, 30, 40, 50, 60, 70]);
    expect(worker).toHaveBeenCalledTimes(8);
    expect(done).toHaveLength(8);
  });

  it("concurrency=1 时峰值 ≤1（串行）", async () => {
    const items = [0, 1, 2, 3];
    let inFlight = 0;
    let peak = 0;
    const worker = vi.fn(async (item) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return item;
    });

    const results = await mod.runMapBounded({ items, worker, concurrency: 1 });

    expect(peak).toBeLessThanOrEqual(1);
    expect(results).toEqual([0, 1, 2, 3]);
  });
});

describe("原始下标与完成顺序", () => {
  it("完成顺序可乱（手动 resolution），results 仍按原始下标排布、onItemDone 收到原始 index", async () => {
    const items = ["a", "b", "c"];
    const release: Array<(value?: unknown) => void> = [];
    const gates = items.map(
      () =>
        new Promise((resolve) => {
          release.push(resolve);
        })
    );
    const worker = vi.fn(async (item, index) => {
      await gates[index];
      return item.toUpperCase();
    });
    const doneIndexes: number[] = [];
    const onItemDone = vi.fn((result, index) => {
      doneIndexes.push(index);
    });

    const promise = mod.runMapBounded({ items, worker, onItemDone });

    await new Promise((resolve) => setTimeout(resolve, 10));
    for (let i = 2; i >= 0; i--) {
      release[i]();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    const results = await promise;
    expect(results).toEqual(["A", "B", "C"]);
    expect(doneIndexes).toEqual([2, 1, 0]);
    const byIndex = new Map(onItemDone.mock.calls.map(([result, index]) => [index, result]));
    expect(byIndex.get(0)).toBe("A");
    expect(byIndex.get(2)).toBe("C");
  });

  it("并发完成顺序错乱时 onItemDone 的 index 仍对应该项原始下标", async () => {
    const items = [10, 20, 30];
    const worker = vi.fn(async (item) => {
      await new Promise((resolve) => setTimeout(resolve, 40 - item));
      return item + 1;
    });
    const seen: Array<{ index: number; result: number }> = [];
    const results = await mod.runMapBounded({
      items,
      worker,
      onItemDone: (result, index) => seen.push({ index, result })
    });

    expect(results).toEqual([11, 21, 31]);
    const indexOf = (index: number) => seen.find((s) => s.index === index)!.result;
    expect(indexOf(0)).toBe(11);
    expect(indexOf(1)).toBe(21);
    expect(indexOf(2)).toBe(31);
  });
});

describe("signal 中止", () => {
  it("abort 后不再启动新项；已启动的照常收尾，返回已完成的 results", async () => {
    const items = [0, 1, 2, 3, 4, 5];
    const controller = new AbortController();
    const started: number[] = [];
    let startedCount = 0;
    const worker = vi.fn(async (item, index) => {
      startedCount += 1;
      started.push(index);
      await new Promise((resolve) => setTimeout(resolve, 20));
      return item;
    });
    const promise = mod.runMapBounded({ items, worker, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();

    const results = await promise;
    expect(startedCount).toBeLessThan(items.length);
    const finished = results.filter((r) => r != null);
    expect(finished).toHaveLength(started.length);
    for (const index of started) {
      expect(results[index]).toBe(index);
    }
  });

  it("abort 时若已启动的 worker 抛 aborted 标记错误，整体 rethrow 该错误", async () => {
    const items = [0, 1, 2, 3];
    const controller = new AbortController();
    const abortError: Error & { aborted?: boolean } = new Error("已停止生成");
    abortError.aborted = true;
    const worker = vi.fn(async (item) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw abortError;
    });
    const promise = mod.runMapBounded({ items, worker, signal: controller.signal });
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();

    await expect(promise).rejects.toBe(abortError);
    expect(worker).toHaveBeenCalledTimes(3);
  });
});

describe("重试语义", () => {
  it("先失败 1 次再成功 → 最终拿到成功结果且调用次数正确", async () => {
    const items = ["x", "y"];
    const calls = new Map();
    const worker = vi.fn(async (item, index) => {
      const count = (calls.get(index) || 0) + 1;
      calls.set(index, count);
      if (count === 1) {
        throw new Error("网络错误：boom");
      }
      return item + "!";
    });

    const results = await mod.runMapBounded({ items, worker });

    expect(results).toEqual(["x!", "y!"]);
    expect(calls.get(0)).toBe(2);
    expect(calls.get(1)).toBe(2);
  });

  it("连续失败超过 MAX_MAP_RETRIES → rethrow 最后错误", async () => {
    const items = ["x"];
    const failError = new Error("HTTP 500");
    const worker = vi.fn(async () => {
      throw failError;
    });

    await expect(mod.runMapBounded({ items, worker })).rejects.toBe(failError);
    expect(worker).toHaveBeenCalledTimes(mod.MAX_MAP_RETRIES + 1);
    expect(mod.MAX_MAP_RETRIES).toBe(2);
  });

  it("带 aborted 标记的错误不重试、直接 rethrow", async () => {
    const items = ["x"];
    const abortError: Error & { aborted?: boolean } = new Error("已停止生成");
    abortError.aborted = true;
    const worker = vi.fn(async () => {
      throw abortError;
    });

    await expect(mod.runMapBounded({ items, worker })).rejects.toBe(abortError);
    expect(worker).toHaveBeenCalledTimes(1);
  });

  it("单段重试耗尽（rethrow）前，先完成的其它段已通过 onItemDone 回吐", async () => {
    const items = ["ok1", "bad", "ok2"];
    const badError = new Error("boom");
    const release: Array<(value?: unknown) => void> = [];
    const gates = items.map(() => new Promise((resolve) => release.push(resolve)));
    const doneResults: string[] = [];
    const worker = vi.fn(async (item) => {
      await gates[items.indexOf(item)];
      if (item === "bad") throw badError;
      return item;
    });

    const promise = mod.runMapBounded({
      items,
      worker,
      onItemDone: (result) => doneResults.push(result)
    });

    await new Promise((resolve) => setTimeout(resolve, 10));
    release[0]();
    release[2]();
    await new Promise((resolve) => setTimeout(resolve, 10));
    release[1]();

    await expect(promise).rejects.toBe(badError);
    expect(doneResults).toEqual(["ok1", "ok2"]);
  });
});

describe("runCachedMap（缓存短路并发 map，arch-review-2026-09 候选 2 第二步）", () => {
  it("缓存命中：不调 run，结果直接取缓存值", async () => {
    const items = ["a", "b"];
    const loadCached = vi.fn(async (item: string) => (item === "a" ? "cached-a" : null));
    const run = vi.fn(async (item: string) => `computed-${item}`);

    const results = await mod.runCachedMap({ items, loadCached, run });

    expect(results).toEqual(["cached-a", "computed-b"]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("b", 1);
    expect(loadCached).toHaveBeenCalledTimes(2);
  });

  it("load 返回 undefined 视为未命中", async () => {
    const loadCached = vi.fn(async () => undefined as string | undefined);
    const run = vi.fn(async (item: string) => `computed-${item}`);

    const results = await mod.runCachedMap({ items: ["x"], loadCached, run });

    expect(results).toEqual(["computed-x"]);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("先落盘再返回由 run 闭包保证：run 未落定前 onItemDone 不触发", async () => {
    const release: Array<(value?: unknown) => void> = [];
    const gate = new Promise((resolve) => release.push(resolve));
    const onItemDone = vi.fn();

    const promise = mod.runCachedMap({
      items: ["only"],
      loadCached: async () => null,
      run: async () => {
        await gate;
        return "result";
      },
      onItemDone
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(onItemDone).not.toHaveBeenCalled();
    release[0]();
    await promise;
    expect(onItemDone).toHaveBeenCalledTimes(1);
    expect(onItemDone).toHaveBeenCalledWith("result", 0);
  });

  it("缓存命中项也照常触发 onItemDone（进度口径与池层一致）", async () => {
    const onItemDone = vi.fn();
    await mod.runCachedMap({
      items: ["a", "b"],
      loadCached: async () => "hit",
      run: async () => "computed",
      onItemDone
    });
    expect(onItemDone).toHaveBeenCalledTimes(2);
  });

  it("run 抛错：按池语义重试后上抛", async () => {
    const failError = new Error("boom");
    let calls = 0;
    await expect(
      mod.runCachedMap({
        items: ["x"],
        loadCached: async () => null,
        run: async () => {
          calls += 1;
          throw failError;
        }
      })
    ).rejects.toBe(failError);
    expect(calls).toBe(mod.MAX_MAP_RETRIES + 1);
  });
});

describe("溢出错误不重试（同素材重发必然再溢出，交上层放宽预算重跑）", () => {
  it("worker 抛 overflow 标记错误 → 不重试（调用 1 次）、整体 rethrow", async () => {
    const overflowError: Error & { overflow?: boolean } = new Error("上下文超出模型限制");
    overflowError.overflow = true;
    let calls = 0;
    const worker = vi.fn(async () => {
      calls += 1;
      throw overflowError;
    });

    await expect(mod.runMapBounded({ items: [1], worker })).rejects.toBe(overflowError);
    expect(calls).toBe(1);
    expect(worker).toHaveBeenCalledTimes(1);
  });

  it("对照：普通错误仍按 MAX_MAP_RETRIES 重试", async () => {
    let calls = 0;
    const worker = vi.fn(async () => {
      calls += 1;
      throw new Error("网络错误");
    });

    await expect(mod.runMapBounded({ items: [1], worker })).rejects.toBeTruthy();
    expect(calls).toBe(3);
  });
});

describe("局部容错与全局致命错误快速熔断（#106）", () => {
  it("allowPartialFailure=true：单段重试耗尽后记录失败，其余项照常完成并回调 onItemDone", async () => {
    const items = ["a", "b", "c", "d"];
    const errB = Object.assign(new Error("HTTP 400: content_filter"), { status: 400 });
    const doneIndexes: number[] = [];
    const errorIndexes: number[] = [];
    const worker = vi.fn(async (item: string) => {
      if (item === "b") {
        throw errB;
      }
      return item.toUpperCase();
    });

    const outcomes = await mod.runMapBounded({
      items,
      worker,
      allowPartialFailure: true,
      onItemDone: (_res, index) => doneIndexes.push(index),
      onItemError: (_err, index) => errorIndexes.push(index)
    });

    expect(outcomes).toEqual([
      { ok: true, value: "A", index: 0 },
      { ok: false, error: errB, index: 1 },
      { ok: true, value: "C", index: 2 },
      { ok: true, value: "D", index: 3 }
    ]);
    expect(doneIndexes.sort((a, b) => a - b)).toEqual([0, 2, 3]);
    expect(errorIndexes).toEqual([1]);
    expect(worker).toHaveBeenCalledTimes(3 + (mod.MAX_MAP_RETRIES + 1));
  });

  it.each([
    ["HTTP 401 鉴权失败", Object.assign(new Error("HTTP 401: Unauthorized"), { status: 401 })],
    ["HTTP 403 鉴权失败", Object.assign(new Error("HTTP 403: Forbidden"), { status: 403 })],
    ["宿主权限未授权", Object.assign(new Error("该平台域名未授权，请在保存时允许权限"), { hostPermissionStatus: "denied" })],
    ["上下文溢出", Object.assign(new Error("maximum context length exceeded"), { overflow: true })],
    ["AbortError 取消", Object.assign(new Error("The operation was aborted"), { name: "AbortError" })]
  ])("allowPartialFailure=true 遇到 %s 立即熔断：不重试、中止在途任务、停止派发排队项并原样上抛", async (_label, fatalError) => {
    const started: number[] = [];
    const observedSignals: AbortSignal[] = [];
    let releaseInFlight: () => void = () => {};
    const inFlightGate = new Promise<void>((resolve) => {
      releaseInFlight = resolve;
    });

    const worker = vi.fn(async (_item: number, index: number, poolSignal: AbortSignal) => {
      started.push(index);
      observedSignals.push(poolSignal);
      if (index === 0) {
        throw fatalError;
      }
      await inFlightGate;
      return index;
    });

    await expect(
      mod.runMapBounded({
        items: [0, 1, 2, 3, 4, 5],
        worker,
        concurrency: 3,
        allowPartialFailure: true
      })
    ).rejects.toBe(fatalError);

    expect(started).toEqual([0, 1, 2]);
    expect(observedSignals[1]?.aborted).toBe(true);
    expect(observedSignals[2]?.aborted).toBe(true);
    expect(worker).toHaveBeenCalledTimes(3);
    releaseInFlight();
  });

  it("runCachedMap 开启 allowPartialFailure：命中缓存跳过 run，单段失败不阻塞其余段", async () => {
    const loadCached = vi.fn(async (item: string) => (item === "s1" ? "cached-1" : null));
    const errS2 = new Error("HTTP 500: upstream error");
    const run = vi.fn(async (item: string) => {
      if (item === "s2") throw errS2;
      return `fresh-${item}`;
    });

    const outcomes = await mod.runCachedMap({
      items: ["s1", "s2", "s3"],
      loadCached,
      run,
      allowPartialFailure: true
    });

    expect(outcomes).toEqual([
      { ok: true, value: "cached-1", index: 0 },
      { ok: false, error: errS2, index: 1 },
      { ok: true, value: "fresh-s3", index: 2 }
    ]);
  });
});
