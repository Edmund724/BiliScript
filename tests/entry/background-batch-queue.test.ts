import { describe, expect, it, vi } from "vitest";
import {
  createBackgroundBatchQueue, type BatchCheckpoint, type QueueEffects
} from "../../apps/extension/src/entry/background-batch-queue.js";
import type { BackgroundBatchPart, BatchSummarySnapshot } from "@biliscript/core/ai/batch-summary";

const selection = {
  providerId: "provider", model: "test",
  config: { prompt: "提取要点", existingSummaryPolicy: "skip", skipNoSubtitle: true }
} as const;
const parts: BackgroundBatchPart[] = [
  { bvid: "BV1abc123456", aid: "1", cid: "101", pageIndex: 1, index: 1, title: "上", duration: 15 },
  { bvid: "BV1abc123456", aid: "1", cid: "102", pageIndex: 2, index: 2, title: "下", duration: 30 }
];

function fixture() {
  let disk: BatchCheckpoint | null = null;
  let view: BatchSummarySnapshot | null = null;
  let failNextWrite = false;
  const calls: string[] = [];
  const saved = new Set<string>();
  const execute: QueueEffects["execute"] = async input => {
    calls.push(input.part.cid);
    await input.stage("summarizing");
    await input.stage("saving");
    saved.add(input.conversationId);
    return { outcome: "success", conversationId: input.conversationId };
  };
  const host = (work = execute) => createBackgroundBatchQueue({
    load: async () => structuredClone(disk),
    save: async value => {
      if (failNextWrite) {
        failNextWrite = false;
        throw new Error("写入任务失败");
      }
      disk = structuredClone(value);
    },
    saved: async id => saved.has(id),
    execute: work,
    publish: next => { view = next; },
    hold: run => run()
  });
  return {
    host, execute, calls, saved, view: () => view, id: () => view?.background.id ?? "",
    rejectNextWrite() { failNextWrite = true; },
    interrupted(stage: "transcribing" | "saving", updatedAt = Date.now()) {
      disk = {
        ...selection, id: "previous", parts, remaining: [0, 1], items: [], retry: false, status: "running", updatedAt,
        active: { stage, conversationId: "first-answer" }
      };
    }
  };
}

describe("离屏批量任务", () => {
  it("重启清理超过三十天的未完成批次，不重新发起转写", async () => {
    const env = fixture();
    env.interrupted("transcribing", Date.now() - 30 * 86400000);
    expect(await env.host().read()).toBeNull();
    expect(await env.host().read()).toBeNull();
    expect(env.calls).toEqual([]);
  });

  it("多个窗口同时提交只运行一批，前台对话期间暂停派发，恢复后按顺序完成", async () => {
    const env = fixture();
    const queue = env.host();
    queue.setForeground(true);
    const first = queue.submit(selection, parts);
    await expect(queue.submit(selection, parts)).rejects.toThrow("已有后台批量任务");
    await first;
    expect(env.calls).toEqual([]);
    await queue.control({ id: env.id(), action: "pause" });
    queue.setForeground(false);
    expect((await queue.read())?.status).toBe("paused");
    await queue.control({ id: env.id(), action: "resume" });
    await vi.waitFor(() => expect(env.view()?.status).toBe("completed"));
    expect(env.calls).toEqual(["101", "102"]);
    expect(env.view()?.successCount).toBe(2);
    await queue.control({ id: env.id(), action: "dismiss" });
    expect(await env.host().read()).toBeNull();
  });

  it("转写中断后只继续待办，人工重试才重发原请求并替换失败项", async () => {
    const env = fixture();
    env.interrupted("transcribing");
    const queue = env.host();
    expect(await queue.read()).toMatchObject({ status: "paused", failedCount: 1, background: { waiting: ["下"] } });
    await queue.control({ action: "resume", id: env.id() });
    await vi.waitFor(() => expect(env.view()?.status).toBe("completed"));
    expect(env.calls).toEqual(["102"]);
    const previous = env.id();
    await queue.control({ action: "retry", id: previous, indices: [0] });
    await expect(queue.control({ action: "stop", id: previous })).rejects.toThrow("已变更");
    await vi.waitFor(() => expect(env.view()?.successCount).toBe(2));
    expect(env.calls).toEqual(["102", "101"]);
    expect(env.view()?.items.map(item => item.url)).toEqual([
      "https://www.bilibili.com/video/BV1abc123456/", "https://www.bilibili.com/video/BV1abc123456/?p=2"
    ]);
    expect(env.view()).toMatchObject({ failedCount: 0, processedCount: 2, stopReason: "retry-complete" });
  });

  it("课程结果和待办标题使用可读标识，恢复批次后仍指向所选课时", async () => {
    const env = fixture();
    const queue = env.host();
    queue.setForeground(true);
    await queue.submit(selection, [{ ...parts[1]!, bvid: "cheese~321", title: "" }]);
    expect(env.view()?.background.waiting).toEqual(["cheese:ep321"]);
    queue.setForeground(false);
    await vi.waitFor(() => expect(env.view()?.status).toBe("completed"));
    expect(await env.host().read()).toMatchObject({
      items: [{ title: "cheese:ep321", url: "https://www.bilibili.com/cheese/play/ep321", outcome: "success" }]
    });
  });

  it("总结已写入而队列未更新时复用保存结果", async () => {
    const env = fixture();
    env.saved.add("first-answer");
    env.interrupted("saving");
    const queue = env.host();
    expect((await queue.read())?.items[0]).toMatchObject({ outcome: "success", conversationId: "first-answer" });
    await queue.control({ action: "resume", id: env.id() });
    await vi.waitFor(() => expect(env.view()?.status).toBe("completed"));
    expect(env.calls).toEqual(["102"]);
  });

  it("费用确认仅接受当前提示，停止会释放等待且不执行后续项", async () => {
    const env = fixture();
    const decisions: boolean[] = [];
    const queue = env.host(async input => {
      decisions.push(await input.approve("先确认费用"));
      input.signal.throwIfAborted();
      return env.execute(input);
    });
    await queue.submit(selection, parts);
    await vi.waitFor(() => expect(env.view()?.background.confirmation).toBe("先确认费用"));
    await expect(queue.control({ action: "resume", id: env.id() })).rejects.toThrow("费用提示已变更");
    await queue.control({ action: "stop", id: env.id() });
    await vi.waitFor(() => expect(env.view()?.status).toBe("stopped"));
    expect(decisions).toEqual([false]);
    expect(env.calls).toEqual([]);
    expect((await env.host().read())?.status).toBe("stopped");
  });

  it("确认费用后只完成当前项，暂停期间不派发下一项", async () => {
    const env = fixture();
    const decisions: boolean[] = [];
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => { release = resolve; });
    const queue = env.host(async input => {
      await input.stage("summarizing");
      decisions.push(await input.approve("确认本次费用"));
      await gate;
      return env.execute(input);
    });
    await queue.submit(selection, parts);
    await vi.waitFor(() => expect(env.view()?.background.confirmation).toBe("确认本次费用"));
    env.rejectNextWrite();
    await expect(queue.control({ id: env.id(), action: "resume", confirmation: "确认本次费用" })).rejects.toThrow("写入任务失败");
    expect(decisions).toEqual([]);
    expect(await queue.read()).toMatchObject({ status: "paused", background: { confirmation: "确认本次费用" } });
    await queue.control({ id: env.id(), action: "resume", confirmation: "确认本次费用" });
    await queue.control({ id: env.id(), action: "pause" });
    release();
    await vi.waitFor(() => expect(env.view()?.successCount).toBe(1));
    expect(decisions).toEqual([true]);
    expect(env.calls).toEqual(["101"]);
    expect(await queue.read()).toMatchObject({ status: "paused", background: { waiting: ["下"] } });
    await queue.control({ id: env.id(), action: "stop" });
  });
});
