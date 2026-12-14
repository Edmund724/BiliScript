// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  doesBatchItemMatchVideo,
  hasIdentifiableBatchVideo,
  type BatchSummaryConfig,
  type BatchSummarySnapshot
} from "@biliscript/core/ai/batch-summary";
import { resolveSafeVideoNavigationUrl } from "@biliscript/core/bilibili/video-id-shared";
import type { AsrAutoFallbackMode } from "@biliscript/core/settings/defaults";
import {
  createBatchSummaryController,
  type BatchCurrentVideoState,
  type BatchSummaryTurnResult,
  type CreateBatchSummaryControllerDeps
} from "../../apps/extension/src/reader/batch-summary-controller.js";
import type { EnsureOnDemandAsrResult } from "../../apps/extension/src/reader/on-demand-asr.js";

function makeVideo(
  index: number,
  overrides: Partial<BatchCurrentVideoState> = {}
): BatchCurrentVideoState {
  const bvid = overrides.bvid ?? `BV1batch0000${index}`;
  const pageIndex = overrides.pageIndex ?? 1;
  return {
    site: "bilibili",
    bvid,
    aid: String(1000 + index),
    cid: String(2000 + index),
    pageIndex,
    title: `测试视频 ${index}`,
    url: `https://www.bilibili.com/video/${bvid}/${pageIndex > 1 ? `?p=${pageIndex}` : ""}`,
    signature: `${bvid}|${pageIndex}`,
    contextKey: `bilibili:${bvid}:p${pageIndex}`,
    subtitleFetchState: "ready",
    noSubtitleReason: null,
    hasSubtitles: true,
    ...overrides
  };
}

function makePlaylistHarness(
  playlist: BatchCurrentVideoState[],
  options: {
    loopToIndex?: number;
    asrAutoFallback?: AsrAutoFallbackMode;
    existingByBvid?: Record<string, string>;
    asrBehavior?: (
      video: BatchCurrentVideoState,
      opts?: { signal?: AbortSignal }
    ) => Promise<EnsureOnDemandAsrResult>;
    turnBehavior?: (video: BatchCurrentVideoState, prompt: string) => Promise<BatchSummaryTurnResult>;
    switchReturns?: boolean;
    onWaitForSwitch?: (opts: { signal?: AbortSignal }) => Promise<boolean>;
    autoAdvanceAfterTurnIndex?: number;
  } = {}
) {
  let cursor = 0;
  const snapshots: Array<BatchSummarySnapshot | null> = [];
  const suppressEvents: boolean[] = [];
  const startFreshCalls: string[] = [];
  const turnCalls: Array<{ bvid: string; prompt: string }> = [];
  const asrCalls: string[] = [];
  let advanceClicks = 0;

  const deps: CreateBatchSummaryControllerDeps = {
    player: {
      canAdvanceToNextVideo: async () =>
        cursor + 1 < playlist.length || options.loopToIndex !== undefined,
      advanceToNextVideo: async () => {
        if (cursor + 1 < playlist.length) {
          advanceClicks += 1;
          cursor += 1;
          return { triggered: true };
        }
        if (options.loopToIndex !== undefined) {
          advanceClicks += 1;
          cursor = options.loopToIndex;
          return { triggered: true };
        }
        return { triggered: false, reason: "no-next-button" };
      }
    },
    getCurrentVideo: () => playlist[cursor]!,
    readSettings: async () => ({ asrAutoFallback: options.asrAutoFallback ?? "on-demand" }),
    ensureContextReady: async () => true,
    reloadContext: async () => true,
    findExistingSummary: async (video) => options.existingByBvid?.[video.bvid ?? ""] ?? null,
    ensureOnDemandAsr: async (opts) => {
      const current = playlist[cursor]!;
      asrCalls.push(current.bvid ?? "");
      if (options.asrBehavior) {
        return options.asrBehavior(current, opts);
      }
      playlist[cursor] = { ...current, hasSubtitles: true, subtitleFetchState: "ready", noSubtitleReason: null };
      return { ok: true, status: "transcribed" };
    },
    startFreshConversation: async () => {
      startFreshCalls.push(playlist[cursor]!.bvid ?? "");
    },
    runSummaryTurn: async ({ prompt }) => {
      const current = playlist[cursor]!;
      const turnIndex = turnCalls.length;
      turnCalls.push({ bvid: current.bvid ?? "", prompt });
      if (options.autoAdvanceAfterTurnIndex === turnIndex && cursor + 1 < playlist.length) {
        cursor += 1;
      }
      if (options.turnBehavior) {
        return options.turnBehavior(current, prompt);
      }
      return { ok: true, conversationId: `conv-${current.bvid}` };
    },
    stopActiveTurn: vi.fn(async () => {}),
    waitForVideoSwitch: async (opts) =>
      options.onWaitForSwitch ? options.onWaitForSwitch(opts) : (options.switchReturns ?? true),
    onSnapshot: (snap) => {
      snapshots.push(snap);
    },
    onSuppressAutoAsrChange: (suppressed) => {
      suppressEvents.push(suppressed);
    }
  };

  const controller = createBatchSummaryController(deps);
  return {
    controller,
    deps,
    snapshots,
    suppressEvents,
    startFreshCalls,
    turnCalls,
    asrCalls,
    getAdvanceClicks: () => advanceClicks,
    getCursor: () => cursor
  };
}

const BASE_CONFIG: BatchSummaryConfig = {
  prompt: "当次批量总结提示词",
  maxCount: null,
  stopBvid: null,
  overwriteExisting: false,
  skipNoSubtitle: false
};

function makePlaceholderPlaylistHarness(resolvedVideos: BatchCurrentVideoState[]) {
  let cursor = 0;
  let resolved = false;
  const summarized: string[] = [];
  const controller = createBatchSummaryController({
    player: {
      canAdvanceToNextVideo: async () => cursor + 1 < resolvedVideos.length,
      advanceToNextVideo: async () => {
        if (cursor + 1 >= resolvedVideos.length) {
          return { triggered: false, reason: "no-next-button" };
        }
        cursor += 1;
        resolved = false;
        return { triggered: true };
      }
    },
    getCurrentVideo: () =>
      resolved
        ? resolvedVideos[cursor]!
        : {
            site: "bilibili",
            bvid: "",
            aid: "",
            cid: "",
            pageIndex: 1,
            title: "",
            url: "https://www.bilibili.com/list/watchlater",
            signature: "",
            contextKey: "",
            subtitleFetchState: "idle",
            noSubtitleReason: null,
            hasSubtitles: false
          },
    readSettings: async () => ({ asrAutoFallback: "on-demand" }),
    ensureContextReady: async () => {
      resolved = true;
      return true;
    },
    reloadContext: async () => true,
    findExistingSummary: async () => null,
    ensureOnDemandAsr: async () => ({ ok: false, status: "error", reason: null }),
    startFreshConversation: async () => {},
    runSummaryTurn: async () => {
      const current = resolvedVideos[cursor]!;
      summarized.push(current.bvid ?? "");
      return { ok: true, conversationId: `conv-${current.bvid}` };
    },
    stopActiveTurn: vi.fn(async () => {}),
    waitForVideoSwitch: async () => true,
    onSnapshot: () => {}
  });
  return { controller, summarized };
}

describe("batch-summary-controller 编排与全终止条件", () => {
  it("无上限连播片单：依次为各视频新建会话总结并切集，末尾无下一集正常结束", async () => {
    const playlist = [
      makeVideo(1, { pageIndex: 1 }),
      makeVideo(1, { bvid: "BV1batch00001", pageIndex: 2, title: "分P二" }),
      makeVideo(3)
    ];
    const h = makePlaylistHarness(playlist);

    expect(h.controller.start(BASE_CONFIG)).toBe(true);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));

    const final = h.controller.getSnapshot()!;
    expect(final.stopReason).toBe("no-next-video");
    expect(final.successCount).toBe(3);
    expect(final.skippedCount).toBe(0);
    expect(final.failedCount).toBe(0);
    expect(h.turnCalls).toEqual([
      { bvid: "BV1batch00001", prompt: "当次批量总结提示词" },
      { bvid: "BV1batch00001", prompt: "当次批量总结提示词" },
      { bvid: "BV1batch00003", prompt: "当次批量总结提示词" }
    ]);
    expect(h.startFreshCalls).toHaveLength(3);
    expect(h.getAdvanceClicks()).toBe(2);
  });

  it("设定次数上限（maxCount）与截止 BV 号（包含语义）在准确位置停止且不再切集", async () => {
    const maxPlaylist = [makeVideo(1), makeVideo(2), makeVideo(3)];
    const maxHarness = makePlaylistHarness(maxPlaylist);
    maxHarness.controller.start({ ...BASE_CONFIG, maxCount: 2 });
    await vi.waitFor(() => expect(maxHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(maxHarness.controller.getSnapshot()?.stopReason).toBe("max-count");
    expect(maxHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001", "BV1batch00002"]);
    expect(maxHarness.getAdvanceClicks()).toBe(1);

    const stopPlaylist = [makeVideo(1), makeVideo(2, { bvid: "BV1StopHere02" }), makeVideo(3)];
    const stopHarness = makePlaylistHarness(stopPlaylist);
    stopHarness.controller.start({ ...BASE_CONFIG, stopBvid: "BV1StopHere02" });
    await vi.waitFor(() => expect(stopHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(stopHarness.controller.getSnapshot()?.stopReason).toBe("stop-bvid");
    expect(stopHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001", "BV1StopHere02"]);
    expect(stopHarness.getAdvanceClicks()).toBe(1);
  });

  it("列表循环回到已处理视频时触发 loop-detected 停止，切集超时触发 advance-timeout 停止", async () => {
    const loopHarness = makePlaylistHarness([makeVideo(1), makeVideo(2)], { loopToIndex: 0 });
    loopHarness.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(loopHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(loopHarness.controller.getSnapshot()?.stopReason).toBe("loop-detected");
    expect(loopHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001", "BV1batch00002"]);

    const timeoutHarness = makePlaylistHarness([makeVideo(1), makeVideo(2)], { switchReturns: false });
    timeoutHarness.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(timeoutHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(timeoutHarness.controller.getSnapshot()?.stopReason).toBe("advance-timeout");
    expect(timeoutHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001"]);
  });

  it("已有历史总结默认跳过且不消耗次数上限，勾选覆盖后重新生成", async () => {
    const skipHarness = makePlaylistHarness([makeVideo(1), makeVideo(2)], {
      existingByBvid: { BV1batch00001: "old-conv-1" }
    });
    skipHarness.controller.start({ ...BASE_CONFIG, maxCount: 1, overwriteExisting: false });
    await vi.waitFor(() => expect(skipHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(skipHarness.controller.getSnapshot()).toMatchObject({
      stopReason: "max-count",
      successCount: 1,
      skippedCount: 1
    });
    expect(skipHarness.controller.getSnapshot()?.items[0]).toMatchObject({
      bvid: "BV1batch00001",
      outcome: "skipped",
      reason: "已有历史总结",
      conversationId: "old-conv-1"
    });
    expect(skipHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00002"]);

    const overwriteHarness = makePlaylistHarness([makeVideo(1)], {
      existingByBvid: { BV1batch00001: "old-conv-1" }
    });
    overwriteHarness.controller.start({ ...BASE_CONFIG, overwriteExisting: true });
    await vi.waitFor(() => expect(overwriteHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(overwriteHarness.controller.getSnapshot()?.successCount).toBe(1);
    expect(overwriteHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001"]);
  });

  it("无字幕视频严格联动三档 ASR 策略与「跳过无字幕视频」开关", async () => {
    const noSubVideo = () =>
      makeVideo(1, {
        hasSubtitles: false,
        subtitleFetchState: "empty",
        noSubtitleReason: "asr-disabled"
      });

    const onDemandRun = makePlaylistHarness([noSubVideo()], { asrAutoFallback: "on-demand" });
    onDemandRun.controller.start({ ...BASE_CONFIG, skipNoSubtitle: false });
    await vi.waitFor(() => expect(onDemandRun.controller.getSnapshot()?.status).toBe("completed"));
    expect(onDemandRun.asrCalls).toEqual(["BV1batch00001"]);
    expect(onDemandRun.controller.getSnapshot()?.successCount).toBe(1);

    const alwaysRun = makePlaylistHarness([noSubVideo()], { asrAutoFallback: "always" });
    alwaysRun.controller.start({ ...BASE_CONFIG, skipNoSubtitle: false });
    await vi.waitFor(() => expect(alwaysRun.controller.getSnapshot()?.status).toBe("completed"));
    expect(alwaysRun.asrCalls).toEqual(["BV1batch00001"]);
    expect(alwaysRun.controller.getSnapshot()?.successCount).toBe(1);

    const manualSkip = makePlaylistHarness([noSubVideo()], { asrAutoFallback: "manual" });
    manualSkip.controller.start({ ...BASE_CONFIG, skipNoSubtitle: false });
    await vi.waitFor(() => expect(manualSkip.controller.getSnapshot()?.status).toBe("completed"));
    expect(manualSkip.asrCalls).toEqual([]);
    expect(manualSkip.controller.getSnapshot()?.items[0]).toMatchObject({
      outcome: "skipped",
      reason: "手动转写策略，已跳过"
    });

    const explicitSkip = makePlaylistHarness([noSubVideo()], { asrAutoFallback: "on-demand" });
    explicitSkip.controller.start({ ...BASE_CONFIG, skipNoSubtitle: true });
    await vi.waitFor(() => expect(explicitSkip.controller.getSnapshot()?.status).toBe("completed"));
    expect(explicitSkip.asrCalls).toEqual([]);
    expect(explicitSkip.controller.getSnapshot()?.items[0]).toMatchObject({
      outcome: "skipped",
      reason: "无字幕已跳过"
    });
  });

  it("遇受限视频与接口限流报错记入失败清单并自动跳往下一集，不中断整批任务", async () => {
    const playlist = [
      makeVideo(1, {
        hasSubtitles: false,
        subtitleFetchState: "empty",
        noSubtitleReason: "upower-exclusive"
      }),
      makeVideo(2),
      makeVideo(3)
    ];
    const h = makePlaylistHarness(playlist, {
      turnBehavior: async (video) => {
        if (video.bvid === "BV1batch00002") {
          return { ok: false, error: "HTTP 429 请求过于频繁" };
        }
        return { ok: true, conversationId: `conv-${video.bvid}` };
      }
    });

    h.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));

    const final = h.controller.getSnapshot()!;
    expect(final.stopReason).toBe("no-next-video");
    expect(final.successCount).toBe(1);
    expect(final.failedCount).toBe(2);
    expect(final.items.map((item) => [item.bvid, item.outcome])).toEqual([
      ["BV1batch00001", "failed"],
      ["BV1batch00002", "failed"],
      ["BV1batch00003", "success"]
    ]);
    expect(final.items[1]!.reason).toContain("429");
  });

  it("运行中支持随时暂停与继续（暂停后完成当前视频再停步），停止立即中止当前生成并不切集", async () => {
    let releaseFirstTurn!: () => void;
    const pauseHarness = makePlaylistHarness([makeVideo(1), makeVideo(2)], {
      turnBehavior: async (video) => {
        if (video.bvid === "BV1batch00001") {
          await new Promise<void>((resolve) => {
            releaseFirstTurn = resolve;
          });
        }
        return { ok: true, conversationId: `conv-${video.bvid}` };
      }
    });

    pauseHarness.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(pauseHarness.turnCalls).toHaveLength(1));

    pauseHarness.controller.pause();
    expect(pauseHarness.controller.getSnapshot()?.status).toBe("paused");
    releaseFirstTurn();
    await vi.waitFor(() => expect(pauseHarness.controller.getSnapshot()?.successCount).toBe(1));
    expect(pauseHarness.getAdvanceClicks()).toBe(0);

    pauseHarness.controller.resume();
    await vi.waitFor(() => expect(pauseHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(pauseHarness.controller.getSnapshot()?.successCount).toBe(2);
    expect(pauseHarness.getAdvanceClicks()).toBe(1);

    const stopHarness = makePlaylistHarness([makeVideo(1), makeVideo(2)], {
      turnBehavior: () => new Promise<BatchSummaryTurnResult>(() => {})
    });
    stopHarness.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(stopHarness.turnCalls).toHaveLength(1));

    await stopHarness.controller.stop();
    expect(stopHarness.controller.getSnapshot()?.status).toBe("stopped");
    expect(stopHarness.controller.getSnapshot()?.stopReason).toBe("user-stopped");
    expect(stopHarness.deps.stopActiveTurn).toHaveBeenCalledTimes(1);
    expect(stopHarness.getAdvanceClicks()).toBe(0);
  });

  it("原生连播在总结期间已自动切至下一集时不再二次点击下一集，直接续跑新视频", async () => {
    const h = makePlaylistHarness([makeVideo(1), makeVideo(2)], {
      autoAdvanceAfterTurnIndex: 0
    });

    h.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));

    expect(h.getAdvanceClicks()).toBe(0);
    expect(h.turnCalls.map((item) => item.bvid)).toEqual(["BV1batch00001", "BV1batch00002"]);
    expect(h.controller.getSnapshot()?.successCount).toBe(2);
  });

  it("停止批次时同步中止切集等待器上的 AbortSignal", async () => {
    let capturedSignal: AbortSignal | undefined;
    const h = makePlaylistHarness([makeVideo(1), makeVideo(2)], {
      onWaitForSwitch: ({ signal }) => {
        capturedSignal = signal;
        return new Promise<boolean>((resolve) => {
          signal?.addEventListener("abort", () => resolve(false), { once: true });
        });
      }
    });

    h.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(capturedSignal).toBeDefined());
    expect(capturedSignal?.aborted).toBe(false);

    await h.controller.stop();
    expect(capturedSignal?.aborted).toBe(true);
    expect(h.controller.getSnapshot()?.stopReason).toBe("user-stopped");
  });

  it("裸播单页加载前占位键不污染 visitedKeys，上下文就绪解析出真实 BV 后再判重与总结", async () => {
    const h = makePlaceholderPlaylistHarness([
      makeVideo(1, { bvid: "BV1wl0000001", url: "https://www.bilibili.com/list/watchlater" }),
      makeVideo(2, { bvid: "BV1wl0000002", url: "https://www.bilibili.com/list/watchlater" })
    ]);

    h.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));

    expect(h.controller.getSnapshot()?.stopReason).toBe("no-next-video");
    expect(h.summarized).toEqual(["BV1wl0000001", "BV1wl0000002"]);
    expect(h.controller.getSnapshot()?.successCount).toBe(2);
  });

  it("always 策略勾选跳过无字幕时抑制自动 ASR、将无字幕/ASR失败原因记为 skipped（受限视频仍记 failed），结束恢复抑制", async () => {
    const playlist = [
      makeVideo(1, { hasSubtitles: false, subtitleFetchState: "empty", noSubtitleReason: null }),
      makeVideo(2, { hasSubtitles: false, subtitleFetchState: "empty", noSubtitleReason: "asr-empty" }),
      makeVideo(3, { hasSubtitles: false, subtitleFetchState: "empty", noSubtitleReason: "upower-exclusive" }),
      makeVideo(4)
    ];
    const h = makePlaylistHarness(playlist, { asrAutoFallback: "always" });

    h.controller.start({ ...BASE_CONFIG, skipNoSubtitle: true });
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));

    expect(h.asrCalls).toEqual([]);
    expect(h.suppressEvents).toEqual([true, false]);
    expect(h.controller.getSnapshot()?.items.map((item) => [item.bvid, item.outcome])).toEqual([
      ["BV1batch00001", "skipped"],
      ["BV1batch00002", "skipped"],
      ["BV1batch00003", "failed"],
      ["BV1batch00004", "success"]
    ]);
  });

  it("转写阶段点击停止时同步中止传入 ensureOnDemandAsr 的 AbortSignal", async () => {
    let capturedAsrSignal: AbortSignal | undefined;
    const h = makePlaylistHarness(
      [makeVideo(1, { hasSubtitles: false, subtitleFetchState: "empty", noSubtitleReason: null })],
      {
        asrAutoFallback: "on-demand",
        asrBehavior: (_video, opts) => {
          capturedAsrSignal = opts?.signal;
          return new Promise<EnsureOnDemandAsrResult>((resolve) => {
            opts?.signal?.addEventListener(
              "abort",
              () => resolve({ ok: false, status: "stale", reason: null }),
              { once: true }
            );
          });
        }
      }
    );

    h.controller.start({ ...BASE_CONFIG, skipNoSubtitle: false });
    await vi.waitFor(() => expect(capturedAsrSignal).toBeDefined());
    expect(capturedAsrSignal?.aborted).toBe(false);

    await h.controller.stop();
    expect(capturedAsrSignal?.aborted).toBe(true);
    expect(h.controller.getSnapshot()?.status).toBe("stopped");
    expect(h.controller.getSnapshot()?.stopReason).toBe("user-stopped");
  });

  it("跳过已存在总结的批次条目必须携带命中的 conversationId（#233）", async () => {
    const playlist = [makeVideo(1), makeVideo(2)];
    const h = makePlaylistHarness(playlist, {
      existingByBvid: { BV1batch00001: "conv-existing-1" }
    });

    h.controller.start({ ...BASE_CONFIG, overwriteExisting: false });
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));

    const items = h.controller.getSnapshot()?.items ?? [];
    expect(items).toHaveLength(2);
    expect(items[0]).toMatchObject({
      bvid: "BV1batch00001",
      outcome: "skipped",
      reason: "已有历史总结",
      conversationId: "conv-existing-1"
    });
    expect(items[1]).toMatchObject({
      bvid: "BV1batch00002",
      outcome: "success",
      conversationId: "conv-BV1batch00002"
    });
  });

  it("resolveSafeVideoNavigationUrl 与 doesBatchItemMatchVideo 校验安全协议并准确区分分 P 与站点（#233）", () => {
    expect(resolveSafeVideoNavigationUrl("https://www.bilibili.com/video/BV1batch00001/?p=2")).toBe(
      "https://www.bilibili.com/video/BV1batch00001/?p=2"
    );
    expect(resolveSafeVideoNavigationUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBe(
      "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    );
    expect(resolveSafeVideoNavigationUrl("javascript:alert(1)")).toBeNull();
    expect(resolveSafeVideoNavigationUrl("data:text/html,1")).toBeNull();
    expect(resolveSafeVideoNavigationUrl("http://www.bilibili.com/video/BV1batch00001/")).toBeNull();
    expect(resolveSafeVideoNavigationUrl("https://user@www.bilibili.com/video/BV1batch00001/")).toBeNull();
    expect(resolveSafeVideoNavigationUrl("https://www.bilibili.com:8443/video/BV1batch00001/")).toBeNull();
    expect(resolveSafeVideoNavigationUrl("https://evil.example.com/video/BV1batch00001/")).toBeNull();
    expect(resolveSafeVideoNavigationUrl("")).toBeNull();

    const biliP1 = {
      videoKey: "bilibili:BV1batch00001:p1",
      bvid: "BV1batch00001",
      pageIndex: 1,
      url: "https://www.bilibili.com/video/BV1batch00001/?p=1"
    };
    expect(
      doesBatchItemMatchVideo(biliP1, {
        site: "bilibili",
        bvid: "BV1batch00001",
        pageIndex: 1,
        url: "https://www.bilibili.com/video/BV1batch00001/?spm_id_from=333"
      })
    ).toBe(true);
    expect(
      doesBatchItemMatchVideo(biliP1, {
        site: "bilibili",
        bvid: "BV1batch00001",
        pageIndex: 2,
        url: "https://www.bilibili.com/video/BV1batch00001/?p=2"
      })
    ).toBe(false);

    const ytItem = {
      videoKey: "youtube:dQw4w9WgXcQ",
      bvid: "dQw4w9WgXcQ",
      pageIndex: 1,
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ"
    };
    expect(
      doesBatchItemMatchVideo(ytItem, {
        site: "youtube",
        url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=42s"
      })
    ).toBe(true);
    expect(
      doesBatchItemMatchVideo(ytItem, {
        site: "youtube",
        url: "https://www.youtube.com/shorts/otherVideoId"
      })
    ).toBe(false);
    expect(hasIdentifiableBatchVideo({ site: "bilibili", url: "https://www.bilibili.com/list/watchlater" })).toBe(
      false
    );
    expect(hasIdentifiableBatchVideo({ site: "bilibili", bvid: "BV1batch00001" })).toBe(true);
  });
});
