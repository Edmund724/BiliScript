import { describe, expect, it } from "vitest";
import {
  BATCH_STAGE_LABELS,
  buildBatchVideoKey,
  createBatchSummaryStateMachine,
  doesVideoMatchStopBvid,
  parseBatchMaxCount,
  parseBatchStopBvid,
  shouldSkipNoSubtitleInBatch,
  validateBatchSummaryConfig
} from "@biliscript/core/ai/batch-summary";

describe("batch-summary 配置校验与归一化", () => {
  it("parseBatchStopBvid 支持空值、裸 BV、大小写前缀及完整链接，拦截非法输入", () => {
    expect(parseBatchStopBvid("")).toEqual({ ok: true, bvid: null });
    expect(parseBatchStopBvid("   ")).toEqual({ ok: true, bvid: null });
    expect(parseBatchStopBvid("BV1xx411c7mD")).toEqual({ ok: true, bvid: "BV1xx411c7mD" });
    expect(parseBatchStopBvid("bv1xx411c7mD")).toEqual({ ok: true, bvid: "BV1xx411c7mD" });
    expect(parseBatchStopBvid("https://www.bilibili.com/video/BV1Ab411c7mD/?p=2")).toEqual({
      ok: true,
      bvid: "BV1Ab411c7mD"
    });
    expect(parseBatchStopBvid("https://www.bilibili.com/list/watchlater?bvid=BV1Wl411c7mD")).toEqual({
      ok: true,
      bvid: "BV1Wl411c7mD"
    });
    expect(parseBatchStopBvid("not-a-bvid")).toMatchObject({ ok: false });
  });

  it("parseBatchMaxCount 支持留空不限与正整数，拦截 0/负数/小数", () => {
    expect(parseBatchMaxCount("")).toEqual({ ok: true, maxCount: null });
    expect(parseBatchMaxCount(null)).toEqual({ ok: true, maxCount: null });
    expect(parseBatchMaxCount("5")).toEqual({ ok: true, maxCount: 5 });
    expect(parseBatchMaxCount(12)).toEqual({ ok: true, maxCount: 12 });
    expect(parseBatchMaxCount("0")).toMatchObject({ ok: false });
    expect(parseBatchMaxCount("-3")).toMatchObject({ ok: false });
    expect(parseBatchMaxCount("2.5")).toMatchObject({ ok: false });
    expect(parseBatchMaxCount("abc")).toMatchObject({ ok: false });
  });

  it("validateBatchSummaryConfig 空提示词回退传入默认提示词，默认手动切换且关闭覆盖与跳过无字幕", () => {
    const result = validateBatchSummaryConfig({ prompt: "   " }, "全局默认总结词");
    expect(result).toEqual({
      ok: true,
      config: {
        prompt: "全局默认总结词",
        maxCount: null,
        stopBvid: null,
        overwriteExisting: false,
        skipNoSubtitle: false,
        advanceMode: "manual"
      }
    });

    const invalidMode = validateBatchSummaryConfig(
      { prompt: "总结", advanceMode: "invalid" },
      "全局默认总结词"
    );
    expect(invalidMode).toEqual({
      ok: true,
      config: {
        prompt: "总结",
        maxCount: null,
        stopBvid: null,
        overwriteExisting: false,
        skipNoSubtitle: false,
        advanceMode: "manual"
      }
    });

    const custom = validateBatchSummaryConfig(
      {
        prompt: "当次临时提示词",
        maxCount: "3",
        stopBvid: "BV1Stop00001",
        overwriteExisting: true,
        skipNoSubtitle: true,
        advanceMode: "auto"
      },
      "全局默认总结词"
    );
    expect(custom).toEqual({
      ok: true,
      config: {
        prompt: "当次临时提示词",
        maxCount: 3,
        stopBvid: "BV1Stop00001",
        overwriteExisting: true,
        skipNoSubtitle: true,
        advanceMode: "auto"
      }
    });
  });
});

describe("batch-summary 无字幕策略联动与视频身份键", () => {
  it("shouldSkipNoSubtitleInBatch 与三档 ASR 策略联动：勾选跳过或 manual 策略跳过，always/on-demand 未勾选时放行转写", () => {
    expect(shouldSkipNoSubtitleInBatch({ skipNoSubtitle: true, asrAutoFallback: "always" })).toEqual({
      skip: true,
      reason: "no-subtitle-skipped"
    });
    expect(shouldSkipNoSubtitleInBatch({ skipNoSubtitle: true, asrAutoFallback: "on-demand" })).toEqual({
      skip: true,
      reason: "no-subtitle-skipped"
    });
    expect(shouldSkipNoSubtitleInBatch({ skipNoSubtitle: false, asrAutoFallback: "manual" })).toEqual({
      skip: true,
      reason: "asr-manual-only"
    });
    expect(shouldSkipNoSubtitleInBatch({ skipNoSubtitle: false, asrAutoFallback: "on-demand" })).toEqual({
      skip: false
    });
    expect(shouldSkipNoSubtitleInBatch({ skipNoSubtitle: false, asrAutoFallback: "always" })).toEqual({
      skip: false
    });
  });

  it("buildBatchVideoKey 区分分 P，doesVideoMatchStopBvid 按包含语义精确匹配 BV 号", () => {
    expect(buildBatchVideoKey({ site: "bilibili", bvid: "BV1part00001", pageIndex: 1 })).toBe(
      "bilibili:BV1part00001:p1"
    );
    expect(buildBatchVideoKey({ site: "bilibili", bvid: "BV1part00001", pageIndex: 2 })).toBe(
      "bilibili:BV1part00001:p2"
    );
    expect(doesVideoMatchStopBvid("BV1stop00001", { bvid: "BV1stop00001" })).toBe(true);
    expect(doesVideoMatchStopBvid("BV1stop00001", { url: "https://www.bilibili.com/video/BV1stop00001/?p=2" })).toBe(
      true
    );
    expect(doesVideoMatchStopBvid("BV1stop00001", { bvid: "BV1other0002" })).toBe(false);
    expect(doesVideoMatchStopBvid(null, { bvid: "BV1stop00001" })).toBe(false);
  });
});

describe("batch-summary 状态机：上限、截止 BV、循环检测与暂停恢复", () => {
  it("跳过项不消耗次数上限，失败项计入次数上限，成功与失败合计达到 maxCount 时返回 max-count 停止", () => {
    const machine = createBatchSummaryStateMachine({
      prompt: "总结",
      maxCount: 2,
      stopBvid: null,
      overwriteExisting: false,
      skipNoSubtitle: false,
      advanceMode: "auto"
    });

    machine.beginVideo({ bvid: "BV1v00000001", pageIndex: 1, title: "视频1", url: "https://www.bilibili.com/video/BV1v00000001/" });
    machine.recordOutcome({ outcome: "skipped", reason: "已有历史总结" });
    expect(machine.shouldStopAfterLastItem()).toBeNull();

    machine.beginVideo({ bvid: "BV1v00000002", pageIndex: 1, title: "视频2", url: "https://www.bilibili.com/video/BV1v00000002/" });
    machine.recordOutcome({ outcome: "success", conversationId: "c2" });
    expect(machine.shouldStopAfterLastItem()).toBeNull();

    machine.beginVideo({ bvid: "BV1v00000003", pageIndex: 1, title: "视频3", url: "https://www.bilibili.com/video/BV1v00000003/" });
    machine.recordOutcome({ outcome: "failed", reason: "HTTP 429" });
    expect(machine.shouldStopAfterLastItem()).toBe("max-count");

    const final = machine.finish("max-count");
    expect(final).toMatchObject({
      status: "completed",
      stopReason: "max-count",
      processedCount: 3,
      successCount: 1,
      skippedCount: 1,
      failedCount: 1,
      currentItem: null
    });

    const allFailedMachine = createBatchSummaryStateMachine({
      prompt: "总结",
      maxCount: 2,
      stopBvid: null,
      overwriteExisting: false,
      skipNoSubtitle: false,
      advanceMode: "auto"
    });
    allFailedMachine.beginVideo({ bvid: "BV1f00000001", pageIndex: 1, title: "失败1", url: "https://www.bilibili.com/video/BV1f00000001/" });
    allFailedMachine.recordOutcome({ outcome: "failed", reason: "ASR 失败" });
    expect(allFailedMachine.shouldStopAfterLastItem()).toBeNull();

    allFailedMachine.beginVideo({ bvid: "BV1f00000002", pageIndex: 1, title: "失败2", url: "https://www.bilibili.com/video/BV1f00000002/" });
    allFailedMachine.recordOutcome({ outcome: "failed", reason: "ASR 失败" });
    expect(allFailedMachine.shouldStopAfterLastItem()).toBe("max-count");
  });

  it("命中截止 BV 号（包含语义）后立即返回 stop-bvid，并支持已访问循环检测与暂停恢复", () => {
    const machine = createBatchSummaryStateMachine({
      prompt: "总结",
      maxCount: 10,
      stopBvid: "BV1target002",
      overwriteExisting: false,
      skipNoSubtitle: false,
      advanceMode: "manual"
    });

    const preview = machine.previewLoadingVideo({
      url: "https://www.bilibili.com/list/watchlater",
      title: "稍后再看"
    });
    expect(machine.hasVisited(preview.videoKey)).toBe(false);
    expect(BATCH_STAGE_LABELS["waiting-next"]).toBe("等待切换下一集");
    const waitingPreview = machine.previewLoadingVideo(
      { bvid: "BV1first0001", pageIndex: 1, title: "第一集", url: "" },
      "waiting-next"
    );
    expect(waitingPreview.stage).toBe("waiting-next");
    expect(machine.hasVisited(waitingPreview.videoKey)).toBe(false);

    const first = machine.beginVideo({ bvid: "BV1first0001", pageIndex: 1, title: "第一集", url: "" });
    expect(machine.hasVisited(first.videoKey)).toBe(true);
    expect(machine.pause()).toBe(true);
    expect(machine.getSnapshot().status).toBe("paused");
    expect(machine.resume()).toBe(true);
    expect(machine.getSnapshot().status).toBe("running");

    machine.recordOutcome({ outcome: "success" });
    expect(machine.shouldStopAfterLastItem()).toBeNull();

    machine.beginVideo({ bvid: "BV1target002", pageIndex: 1, title: "目标集", url: "" });
    machine.recordOutcome({ outcome: "success" });
    expect(machine.shouldStopAfterLastItem()).toBe("stop-bvid");

    const stopped = machine.finish("user-stopped");
    expect(stopped.status).toBe("stopped");
    expect(stopped.stopReason).toBe("user-stopped");
  });
});
