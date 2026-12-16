import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TokenBatcher } from "@biliscript/core/ai/token-batcher";

describe("TokenBatcher 合帧窗口", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("首字立即发送，窗口内后续 token 在首字发出 40ms 后合批", () => {
    const batches: string[][] = [];
    const batcher = new TokenBatcher({ onFlush: (tokens) => batches.push(tokens) });

    batcher.push("a");
    expect(batches).toEqual([["a"]]);
    vi.advanceTimersByTime(39);
    batcher.push("b");
    batcher.push("c");
    expect(batches).toEqual([["a"]]);
    vi.advanceTimersByTime(1);
    expect(batches).toEqual([["a"], ["b", "c"]]);
    batcher.push("d");
    vi.advanceTimersByTime(39);
    batcher.push("e");
    expect(batches).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(batches).toEqual([["a"], ["b", "c"], ["d", "e"]]);
  });

  it("空闲后立即发送下一个 token，窗口结束时不发空批次", () => {
    const batches: string[][] = [];
    const batcher = new TokenBatcher({ onFlush: (tokens) => batches.push(tokens), windowMs: 30 });

    batcher.push("t1");
    vi.advanceTimersByTime(30);
    batcher.push("t2");
    expect(batches).toEqual([["t1"], ["t2"]]);
    vi.advanceTimersByTime(30);
    expect(batches).toHaveLength(2);
  });

  it("达到积压上限立即发送，剩余 token 继续按原窗口合批", () => {
    const batches: string[][] = [];
    const batcher = new TokenBatcher({ onFlush: (tokens) => batches.push(tokens), maxPending: 2 });

    batcher.push("t0");
    batcher.push("t1");
    vi.advanceTimersByTime(20);
    batcher.push("t2");
    batcher.push("t3");
    expect(batches).toEqual([["t0"], ["t1", "t2"]]);
    vi.advanceTimersByTime(20);
    expect(batches).toEqual([["t0"], ["t1", "t2"], ["t3"]]);
  });

  it("手动 flush 同步收尾并结束窗口，新流首字立即发送", () => {
    const batches: string[][] = [];
    const batcher = new TokenBatcher({ onFlush: (tokens) => batches.push(tokens) });

    batcher.push("x");
    batcher.push("y");
    batcher.flush();
    expect(batches).toEqual([["x"], ["y"]]);
    batcher.push("z");
    expect(batches).toEqual([["x"], ["y"], ["z"]]);
    batcher.flush();
    expect(vi.getTimerCount()).toBe(0);
    expect(batches).toHaveLength(3);
  });
});
