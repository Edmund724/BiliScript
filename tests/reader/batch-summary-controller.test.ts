// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  doesBatchItemMatchVideo,
  hasIdentifiableBatchVideo,
  type BatchSummaryConfig,
  type BatchSummarySnapshot
} from "@biliscript/core/ai/batch-summary";
import { computeCurrentClipSignature, resolveSafeVideoNavigationUrl } from "@biliscript/core/bilibili/video-id-shared";
import { resolvePageContext } from "../../apps/extension/src/reader/page-context.js";
import type { AsrAutoFallbackMode } from "@biliscript/core/settings/defaults";
import {
  createBatchSummaryController,
  type BatchHostClipSnapshot,
  type BatchHostEventHandlers,
  type BatchSummarySendVerdict,
  type BatchSummaryTurnCommitInfo,
  type CreateBatchSummaryControllerDeps
} from "../../apps/extension/src/reader/chat/batch-summary-controller.js";
import type { EnsureOnDemandAsrResult } from "../../apps/extension/src/asr/asr-trigger.js";

function makeClip(
  index: number,
  overrides: Partial<BatchHostClipSnapshot> = {}
): BatchHostClipSnapshot {
  const bvid = overrides.bvid ?? `BV1batch0000${index}`;
  const pageIndex = overrides.pageIndex ?? 1;
  const url =
    overrides.url ??
    `https://www.bilibili.com/video/${bvid}/${pageIndex > 1 ? `?p=${pageIndex}` : ""}`;
  return {
    url,
    preferClipSignature: false,
    bvid,
    aid: String(1000 + index),
    cid: String(2000 + index),
    pageIndex,
    title: `测试视频 ${index}`,
    currentUrl: url,
    currentClipSignature: `${bvid}|${pageIndex}`,
    liveContextKey: `bilibili:${bvid}:p${pageIndex}`,
    subtitleFetchState: "ready",
    noSubtitleReason: null,
    hasSubtitles: true,
    isTranscribing: false,
    sessionClosed: false,
    ...overrides
  };
}

interface HostHarnessOptions {
  loopToIndex?: number;
  asrAutoFallback?: AsrAutoFallbackMode;
  existingByBvid?: Record<string, string>;
  asrBehavior?: (
    clip: BatchHostClipSnapshot,
    opts?: { signal?: AbortSignal }
  ) => Promise<EnsureOnDemandAsrResult>;
  onSendTurn?: (
    clip: BatchHostClipSnapshot,
    prompt: string,
    actions: {
      commit: (info: BatchSummaryTurnCommitInfo) => void;
      fail: (error: string) => void;
    }
  ) => Promise<BatchSummarySendVerdict> | BatchSummarySendVerdict;
  switchStalls?: boolean;
  onAdvance?: (nextIndex: number) => void;
  navigateResult?: boolean;
  onNavigate?: (safeUrl: string) => Promise<boolean> | boolean;
  autoAdvanceAfterTurnIndex?: number;
  advanceTimeoutMs?: number;
  contextReadyTimeoutMs?: number;
  syncContext?: (attempt: number) => Promise<boolean>;
}

function makeHostHarness(playlist: BatchHostClipSnapshot[], options: HostHarnessOptions = {}) {
  let cursor = 0;
  let currentClip: BatchHostClipSnapshot = { ...playlist[0]! };
  let suppressedFlag = false;
  let handlers: BatchHostEventHandlers | null = null;
  let advanceClicks = 0;
  let subtitleFetchStarts = 0;
  let contextSyncCalls = 0;

  const snapshots: Array<BatchSummarySnapshot | null> = [];
  const suppressEvents: boolean[] = [];
  const startFreshCalls: string[] = [];
  const turnCalls: Array<{ bvid: string; cid: string; prompt: string }> = [];
  const asrCalls: string[] = [];
  const navigatedUrls: string[] = [];
  const openedConversations: string[] = [];
  const stopActiveTurn = vi.fn(async () => {});

  const emitHostUrlChange = () => handlers?.onHostUrlChange();
  const emitClipSwitchStart = (signature?: string) => handlers?.onClipSwitchStart(signature);
  const emitClipSwitchSettled = (signature?: string) => handlers?.onClipSwitchSettled(signature);
  const emitSubtitleStateChange = () => handlers?.onSubtitleStateChange();

  const applyClip = (next: BatchHostClipSnapshot, emitSwitch = false) => {
    currentClip = { ...next };
    const matchedIndex = playlist.findIndex(
      (item) => item.bvid && item.bvid === next.bvid && item.pageIndex === next.pageIndex
    );
    if (matchedIndex >= 0) {
      cursor = matchedIndex;
    }
    if (emitSwitch) {
      emitClipSwitchStart(next.currentClipSignature);
      emitHostUrlChange();
      emitClipSwitchSettled(next.currentClipSignature);
    }
  };

  let controller!: ReturnType<typeof createBatchSummaryController>;

  const deps: CreateBatchSummaryControllerDeps = {
    player: {
      canAdvanceToNextVideo: async () =>
        cursor + 1 < playlist.length || options.loopToIndex !== undefined,
      advanceToNextVideo: async () => {
        let nextIndex = -1;
        if (cursor + 1 < playlist.length) {
          nextIndex = cursor + 1;
        } else if (options.loopToIndex !== undefined) {
          nextIndex = options.loopToIndex;
        }
        if (nextIndex < 0) {
          return { triggered: false, reason: "no-next-button" };
        }
        advanceClicks += 1;
        cursor = nextIndex;
        if (options.onAdvance) {
          options.onAdvance(nextIndex);
        } else if (!options.switchStalls) {
          applyClip(playlist[nextIndex]!, true);
        }
        return { triggered: true };
      }
    },
    readHostClip: () => currentClip,
    readSettings: async () => ({ asrAutoFallback: options.asrAutoFallback ?? "on-demand" }),
    startSubtitleFetch: () => {
      subtitleFetchStarts += 1;
      currentClip = { ...currentClip, subtitleFetchState: "loading" };
    },
    syncContext: async () => {
      contextSyncCalls += 1;
      return options.syncContext?.(contextSyncCalls) ?? true;
    },
    findExistingSummary: async (video) => options.existingByBvid?.[video.bvid ?? ""] ?? null,
    collectReplaceableSummaries: async () => [],
    ensureOnDemandAsr: async (opts) => {
      asrCalls.push(currentClip.bvid);
      if (options.asrBehavior) {
        return options.asrBehavior(currentClip, opts);
      }
      currentClip = {
        ...currentClip,
        hasSubtitles: true,
        subtitleFetchState: "ready",
        noSubtitleReason: null
      };
      return { ok: true, status: "transcribed" };
    },
    startFreshConversation: async () => {
      startFreshCalls.push(currentClip.bvid);
    },
    sendSummaryTurn: async ({ prompt }) => {
      const turnIndex = turnCalls.length;
      const clipAtSend = { ...currentClip };
      turnCalls.push({ bvid: clipAtSend.bvid, cid: clipAtSend.cid, prompt });
      if (options.autoAdvanceAfterTurnIndex === turnIndex && cursor + 1 < playlist.length) {
        cursor += 1;
        currentClip = { ...playlist[cursor]! };
      }
      if (options.onSendTurn) {
        return options.onSendTurn(clipAtSend, prompt, {
          commit: (info) => controller.handleTurnCommitted(info),
          fail: (err) => controller.handleTurnFailed(err)
        });
      }
      queueMicrotask(() => {
        controller.handleTurnCommitted({
          stopped: false,
          conversationId: `conv-${clipAtSend.bvid}-p${clipAtSend.pageIndex}`
        });
      });
      return "accepted";
    },
    stopActiveTurn,
    openConversation: async (conversationId, verify) => {
      if (!verify()) {
        return false;
      }
      openedConversations.push(conversationId);
      return true;
    },
    navigateToUrl: async (safeUrl) => {
      navigatedUrls.push(safeUrl);
      if (options.onNavigate) {
        return options.onNavigate(safeUrl);
      }
      return options.navigateResult ?? true;
    },
    subscribeHostEvents: (nextHandlers) => {
      handlers = nextHandlers;
      return () => {
        if (handlers === nextHandlers) {
          handlers = null;
        }
      };
    },
    setAutoAsrSuppressed: (suppressed) => {
      suppressedFlag = suppressed;
      suppressEvents.push(suppressed);
    },
    isAutoAsrSuppressed: () => suppressedFlag,
    onSnapshot: (snap) => {
      snapshots.push(snap);
    },
    pollIntervalMs: 0,
    ...(options.advanceTimeoutMs !== undefined ? { advanceTimeoutMs: options.advanceTimeoutMs } : {}),
    ...(options.contextReadyTimeoutMs !== undefined
      ? { contextReadyTimeoutMs: options.contextReadyTimeoutMs }
      : {})
  };

  controller = createBatchSummaryController(deps);
  return {
    controller,
    deps,
    snapshots,
    suppressEvents,
    startFreshCalls,
    turnCalls,
    asrCalls,
    navigatedUrls,
    openedConversations,
    stopActiveTurn,
    getClip: () => currentClip,
    setClip: (next: Partial<BatchHostClipSnapshot>) => {
      currentClip = { ...currentClip, ...next };
    },
    applyClip,
    emitHostUrlChange,
    emitClipSwitchStart,
    emitClipSwitchSettled,
    emitSubtitleStateChange,
    getAdvanceClicks: () => advanceClicks,
    getSubtitleFetchStarts: () => subtitleFetchStarts,
    getContextSyncCalls: () => contextSyncCalls
  };
}

const BASE_CONFIG: BatchSummaryConfig = {
  prompt: "当次批量总结提示词",
  maxCount: null,
  stopBvid: null,
  existingSummaryPolicy: "skip",
  skipNoSubtitle: false
};

describe("批量总结的字幕与上下文准备", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("稍后再看没有 p 参数时按 oid 解析出的分 P 总结，保留清单页码", async () => {
    const bvid = "BV1xx411c7mD";
    const url = `https://www.bilibili.com/list/watchlater?bvid=${bvid}&oid=102`;
    const { pageIndex, cid } = resolvePageContext(url, {
      pages: [
        { cid: "101", page: 1, part: "第一集", duration: 300 },
        { cid: "102", page: 2, part: "第二集", duration: 400 }
      ]
    });
    const clip = makeClip(1, {
      bvid, url, pageIndex, cid, currentClipSignature: computeCurrentClipSignature(url)
    });
    const h = makeHostHarness([clip]);
    h.controller.start(BASE_CONFIG);
    await vi.runAllTimersAsync();
    expect(h.controller.getSnapshot()?.items).toMatchObject([{ outcome: "success", pageIndex: 2 }]);
    expect(h.turnCalls).toMatchObject([{ bvid, cid: "102" }]);
  });

  it("抓取失败清空 BV 和 CID 后重试原生字幕，恢复后只发一次总结", async () => {
    const clip = makeClip(1);
    const h = makeHostHarness([clip]);
    h.setClip({ bvid: "", cid: "", subtitleFetchState: "error", hasSubtitles: false });
    h.controller.start(BASE_CONFIG);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.getSubtitleFetchStarts()).toBe(1);
    h.setClip(clip);
    h.emitSubtitleStateChange();
    await vi.runAllTimersAsync();
    expect(h.controller.getSnapshot()?.items).toMatchObject([{ outcome: "success" }]);
    expect(h.turnCalls).toHaveLength(1);
    expect(h.asrCalls).toEqual([]);
  });

  it("已有字幕但首次同步上下文失败时只重试同步，仍只发送一次", async () => {
    const h = makeHostHarness([makeClip(1)], { syncContext: async (attempt) => attempt === 2 });
    h.controller.start(BASE_CONFIG);
    await vi.runAllTimersAsync();
    expect(h.controller.getSnapshot()?.items).toMatchObject([{ outcome: "success" }]);
    expect(h.turnCalls).toHaveLength(1);
    expect(h.getSubtitleFetchStarts()).toBe(0);
    expect(h.asrCalls).toEqual([]);
  });

  it("原生字幕超过 30 秒才就绪时仍总结一次，不触发转写", async () => {
    const h = makeHostHarness([makeClip(1, { subtitleFetchState: "loading", hasSubtitles: false })]);
    h.controller.start(BASE_CONFIG);
    await vi.advanceTimersByTimeAsync(31_000);
    h.setClip({ subtitleFetchState: "ready", hasSubtitles: true });
    h.emitSubtitleStateChange();
    await vi.runAllTimersAsync();
    expect(h.controller.getSnapshot()?.items).toMatchObject([{ outcome: "success" }]);
    expect(h.turnCalls).toHaveLength(1);
    expect(h.getSubtitleFetchStarts()).toBe(0);
    expect(h.asrCalls).toEqual([]);
  });

  it("抓取重试仍失败时记一次失败并继续下一集，不把异常当无字幕转写", async () => {
    const failed = makeClip(1, { subtitleFetchState: "error", hasSubtitles: false });
    const h = makeHostHarness([failed, makeClip(2)]);
    h.controller.start(BASE_CONFIG);
    await vi.advanceTimersByTimeAsync(2_000);
    h.setClip(failed);
    h.emitSubtitleStateChange();
    await vi.runAllTimersAsync();
    expect(h.controller.getSnapshot()?.items).toMatchObject([
      { outcome: "failed", reason: expect.stringContaining("抓取字幕") },
      { outcome: "success", bvid: "BV1batch00002" }
    ]);
    expect(h.getSubtitleFetchStarts()).toBe(1);
    expect(h.asrCalls).toEqual([]);
    expect(h.turnCalls).toMatchObject([{ bvid: "BV1batch00002" }]);
  });

  it("切集后宿主一直空闲时补抓字幕，停止批次取消待执行的重试", async () => {
    const h = makeHostHarness([makeClip(1), makeClip(2, { subtitleFetchState: "idle", hasSubtitles: false })]);
    h.controller.start(BASE_CONFIG);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(h.getSubtitleFetchStarts()).toBe(1);
    h.setClip({ subtitleFetchState: "error" });
    h.emitSubtitleStateChange();
    await h.controller.stop();
    await vi.runAllTimersAsync();
    expect(h.getSubtitleFetchStarts()).toBe(1);
    expect(h.controller.getSnapshot()).toMatchObject({ status: "stopped", failedCount: 0 });
  });

  it("在途字幕超过一分钟后只记一次超时，不并发抓取", async () => {
    const h = makeHostHarness([makeClip(1, { subtitleFetchState: "loading", hasSubtitles: false })]);
    h.controller.start(BASE_CONFIG);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.controller.getSnapshot()?.items).toMatchObject([
      { outcome: "failed", reason: expect.stringContaining("超时") }
    ]);
    expect(h.getSubtitleFetchStarts()).toBe(0);
    expect(h.asrCalls).toEqual([]);
  });
});

describe("batch-summary-controller 核心编排、异步竞态与跨视频定位", () => {
  it("无上限连播片单：依次为各视频新建会话总结并切集，末尾无下一集正常结束", async () => {
    const h = makeHostHarness([
      makeClip(1, { pageIndex: 1 }),
      makeClip(1, { bvid: "BV1batch00001", cid: "2012", pageIndex: 2, title: "分P二" }),
      makeClip(3)
    ]);

    expect(h.controller.start(BASE_CONFIG)).toBe(true);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));

    const final = h.controller.getSnapshot()!;
    expect(final.stopReason).toBe("no-next-video");
    expect(final.successCount).toBe(3);
    expect(final.skippedCount).toBe(0);
    expect(final.failedCount).toBe(0);
    expect(h.turnCalls).toEqual([
      { bvid: "BV1batch00001", cid: "2001", prompt: "当次批量总结提示词" },
      { bvid: "BV1batch00001", cid: "2012", prompt: "当次批量总结提示词" },
      { bvid: "BV1batch00003", cid: "2003", prompt: "当次批量总结提示词" }
    ]);
    expect(h.startFreshCalls).toHaveLength(3);
    expect(h.getAdvanceClicks()).toBe(2);
  });

  it("设定次数上限（maxCount）与截止 BV 号（包含语义）在准确位置停止且不再切集", async () => {
    const maxHarness = makeHostHarness([makeClip(1), makeClip(2), makeClip(3)]);
    maxHarness.controller.start({ ...BASE_CONFIG, maxCount: 2 });
    await vi.waitFor(() => expect(maxHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(maxHarness.controller.getSnapshot()?.stopReason).toBe("max-count");
    expect(maxHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001", "BV1batch00002"]);
    expect(maxHarness.getAdvanceClicks()).toBe(1);

    const stopHarness = makeHostHarness([
      makeClip(1),
      makeClip(2, { bvid: "BV1StopHere02" }),
      makeClip(3)
    ]);
    stopHarness.controller.start({ ...BASE_CONFIG, stopBvid: "BV1StopHere02" });
    await vi.waitFor(() => expect(stopHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(stopHarness.controller.getSnapshot()?.stopReason).toBe("stop-bvid");
    expect(stopHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001", "BV1StopHere02"]);
    expect(stopHarness.getAdvanceClicks()).toBe(1);
  });

  it("列表循环回到已处理视频时触发 loop-detected 停止，切集超时触发 advance-timeout 停止", async () => {
    const loopHarness = makeHostHarness([makeClip(1), makeClip(2)], { loopToIndex: 0 });
    loopHarness.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(loopHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(loopHarness.controller.getSnapshot()?.stopReason).toBe("loop-detected");
    expect(loopHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001", "BV1batch00002"]);

    const timeoutHarness = makeHostHarness([makeClip(1), makeClip(2)], {
      switchStalls: true,
      advanceTimeoutMs: 25
    });
    timeoutHarness.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(timeoutHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(timeoutHarness.controller.getSnapshot()?.stopReason).toBe("advance-timeout");
    expect(timeoutHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001"]);
  });

  it("覆盖时等待落盘，写入失败计为失败", async () => {
    const h = makeHostHarness([makeClip(1)], {
      onSendTurn: (_, __, actions) => {
        actions.commit({ stopped: false, conversationId: "new", persistPromise: Promise.reject(new Error("quota")) });
        return "accepted";
      }
    });
    h.controller.start({ ...BASE_CONFIG, existingSummaryPolicy: "overwrite" });
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));
    expect(h.controller.getSnapshot()?.items[0]).toMatchObject({ outcome: "failed", reason: expect.stringContaining("保存") });
  });

  it("已有总结支持跳过、保留旧对话重新生成、安全覆盖三种策略", async () => {
    const skipHarness = makeHostHarness([makeClip(1), makeClip(2)], {
      existingByBvid: { BV1batch00001: "old-conv-1" }
    });
    skipHarness.controller.start({ ...BASE_CONFIG, maxCount: 1, existingSummaryPolicy: "skip" });
    await vi.waitFor(() => expect(skipHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(skipHarness.controller.getSnapshot()).toMatchObject({
      stopReason: "max-count",
      successCount: 1,
      skippedCount: 1
    });
    expect(skipHarness.controller.getSnapshot()?.items[0]).toMatchObject({
      bvid: "BV1batch00001",
      outcome: "skipped",
      reason: "已有总结已跳过",
      conversationId: "old-conv-1"
    });
    expect(skipHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00002"]);

    const regenerateHarness = makeHostHarness([makeClip(1)], {
      existingByBvid: { BV1batch00001: "old-conv-1" }
    });
    regenerateHarness.controller.start({ ...BASE_CONFIG, existingSummaryPolicy: "regenerate" });
    await vi.waitFor(() => expect(regenerateHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(regenerateHarness.controller.getSnapshot()?.successCount).toBe(1);
    expect(regenerateHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001"]);

    const overwriteHarness = makeHostHarness([makeClip(1)], {
      existingByBvid: { BV1batch00001: "old-conv-1" }
    });
    overwriteHarness.controller.start({ ...BASE_CONFIG, existingSummaryPolicy: "overwrite" });
    await vi.waitFor(() => expect(overwriteHarness.controller.getSnapshot()?.status).toBe("completed"));
    expect(overwriteHarness.controller.getSnapshot()?.successCount).toBe(1);
    expect(overwriteHarness.turnCalls.map((c) => c.bvid)).toEqual(["BV1batch00001"]);
  });

  it("按原顺序仅重试失败的分 P，原位更新统计，不继续点下一集", async () => {
    const first = makeClip(1);
    const second = makeClip(2, { bvid: first.bvid, pageIndex: 2 });
    const third = makeClip(3);
    const send = vi.fn<NonNullable<HostHarnessOptions["onSendTurn"]>>()
      .mockReturnValueOnce("blocked")
      .mockImplementationOnce((_, __, actions) => {
        actions.commit({ stopped: false, conversationId: "original" });
        return "accepted";
      })
      .mockReturnValueOnce("blocked")
      .mockImplementation((clip, _, actions) => {
        actions.commit({ stopped: false, conversationId: clip.cid });
        return "accepted";
      });
    const h = makeHostHarness([first, second, third], {
      onSendTurn: send,
      onNavigate: url => {
        h.applyClip(url === first.url ? first : third, true);
        return true;
      }
    });
    h.controller.start({ ...BASE_CONFIG, maxCount: 3 });
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));
    expect(h.controller.retry([1])).toBe(false);
    expect(h.controller.retry([0, 2])).toBe(true);
    expect(h.controller.retry([0])).toBe(false);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));
    expect(h.navigatedUrls).toEqual([first.url, third.url]);
    expect(h.turnCalls.slice(3).map(c => [c.cid, c.prompt])).toEqual([
      [first.cid, BASE_CONFIG.prompt], [third.cid, BASE_CONFIG.prompt]
    ]);
    expect(h.getAdvanceClicks()).toBe(2);
    expect(h.controller.getSnapshot()).toMatchObject({
      processedCount: 3, successCount: 3, failedCount: 0,
      items: [{ conversationId: first.cid }, { conversationId: "original" }, { conversationId: third.cid }]
    });
  });

  it("重试时跳到另一集，保留原失败项且不发送请求", async () => {
    const first = makeClip(1);
    const h = makeHostHarness([first], {
      onSendTurn: () => "blocked",
      onNavigate: () => {
        h.applyClip(makeClip(3), true);
        return true;
      }
    });
    h.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));
    h.applyClip(makeClip(2), true);
    h.controller.retry([0]);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));
    expect(h.turnCalls).toHaveLength(1);
    expect(h.controller.getSnapshot()?.items).toMatchObject([
      { outcome: "failed", bvid: first.bvid, reason: expect.stringContaining("目标不符") }
    ]);
  });

  it("无字幕视频严格联动三档 ASR 策略与「跳过无字幕视频」开关", async () => {
    const noSub = () =>
      makeClip(1, {
        hasSubtitles: false,
        subtitleFetchState: "empty",
        noSubtitleReason: "asr-disabled"
      });

    const onDemandRun = makeHostHarness([noSub()], { asrAutoFallback: "on-demand" });
    onDemandRun.controller.start({ ...BASE_CONFIG, skipNoSubtitle: false });
    await vi.waitFor(() => expect(onDemandRun.controller.getSnapshot()?.status).toBe("completed"));
    expect(onDemandRun.asrCalls).toEqual(["BV1batch00001"]);
    expect(onDemandRun.controller.getSnapshot()?.successCount).toBe(1);

    const alwaysRun = makeHostHarness([noSub()], { asrAutoFallback: "always" });
    alwaysRun.controller.start({ ...BASE_CONFIG, skipNoSubtitle: false });
    await vi.waitFor(() => expect(alwaysRun.controller.getSnapshot()?.status).toBe("completed"));
    expect(alwaysRun.asrCalls).toEqual(["BV1batch00001"]);
    expect(alwaysRun.controller.getSnapshot()?.successCount).toBe(1);

    const manualSkip = makeHostHarness([noSub()], { asrAutoFallback: "manual" });
    manualSkip.controller.start({ ...BASE_CONFIG, skipNoSubtitle: false });
    await vi.waitFor(() => expect(manualSkip.controller.getSnapshot()?.status).toBe("completed"));
    expect(manualSkip.asrCalls).toEqual([]);
    expect(manualSkip.controller.getSnapshot()?.items[0]).toMatchObject({
      outcome: "skipped",
      reason: "手动转写策略，已跳过"
    });

    const explicitSkip = makeHostHarness([noSub()], { asrAutoFallback: "on-demand" });
    explicitSkip.controller.start({ ...BASE_CONFIG, skipNoSubtitle: true });
    await vi.waitFor(() => expect(explicitSkip.controller.getSnapshot()?.status).toBe("completed"));
    expect(explicitSkip.asrCalls).toEqual([]);
    expect(explicitSkip.controller.getSnapshot()?.items[0]).toMatchObject({
      outcome: "skipped",
      reason: "无字幕已跳过"
    });
  });

  it("遇受限视频、接口限流报错与被拒绝回合均记入失败清单并继续下一集", async () => {
    const playlist = [
      makeClip(1, {
        hasSubtitles: false,
        subtitleFetchState: "empty",
        noSubtitleReason: "upower-exclusive"
      }),
      makeClip(2),
      makeClip(3),
      makeClip(4)
    ];
    const h = makeHostHarness(playlist, {
      onSendTurn: async (clip, _prompt, actions) => {
        if (clip.bvid === "BV1batch00002") {
          queueMicrotask(() => actions.fail("HTTP 429 请求过于频繁"));
          return "accepted";
        }
        if (clip.bvid === "BV1batch00003") {
          return "blocked";
        }
        queueMicrotask(() =>
          actions.commit({ stopped: false, conversationId: `conv-${clip.bvid}` })
        );
        return "accepted";
      }
    });

    h.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));

    const final = h.controller.getSnapshot()!;
    expect(final.stopReason).toBe("no-next-video");
    expect(final.successCount).toBe(1);
    expect(final.failedCount).toBe(3);
    expect(final.items.map((item) => [item.bvid, item.outcome])).toEqual([
      ["BV1batch00001", "failed"],
      ["BV1batch00002", "failed"],
      ["BV1batch00003", "failed"],
      ["BV1batch00004", "success"]
    ]);
    expect(final.items[1]!.reason).toContain("429");
    expect(final.items[2]!.reason).toContain("无法发送");
  });

  it("设定次数上限时失败项同样计入总次数，全部失败达到上限后立即停止而不顺延后续视频", async () => {
    const playlist = [
      makeClip(1, { hasSubtitles: false, subtitleFetchState: "empty", noSubtitleReason: null }),
      makeClip(2, { hasSubtitles: false, subtitleFetchState: "empty", noSubtitleReason: null }),
      makeClip(3),
      makeClip(4)
    ];
    const h = makeHostHarness(playlist, {
      asrAutoFallback: "on-demand",
      asrBehavior: async () => ({ ok: false, status: "error", reason: "asr-auth" })
    });

    h.controller.start({ ...BASE_CONFIG, maxCount: 2 });
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));

    const final = h.controller.getSnapshot()!;
    expect(final).toMatchObject({
      stopReason: "max-count",
      processedCount: 2,
      successCount: 0,
      skippedCount: 0,
      failedCount: 2
    });
    expect(final.items.map((item) => [item.bvid, item.outcome])).toEqual([
      ["BV1batch00001", "failed"],
      ["BV1batch00002", "failed"]
    ]);
    expect(h.asrCalls).toEqual(["BV1batch00001", "BV1batch00002"]);
    expect(h.turnCalls).toEqual([]);
    expect(h.getAdvanceClicks()).toBe(1);
  });

  it("暂停完成当前视频后停步、继续后接力；停止立即中止当前生成并复位切集/转写等待信号", async () => {
    let releaseFirstTurn!: () => void;
    const pauseHarness = makeHostHarness([makeClip(1), makeClip(2)], {
      onSendTurn: (clip, _prompt, actions) => {
        if (clip.bvid === "BV1batch00001") {
          releaseFirstTurn = () =>
            actions.commit({ stopped: false, conversationId: "conv-1" });
          return "accepted";
        }
        queueMicrotask(() => actions.commit({ stopped: false, conversationId: "conv-2" }));
        return "accepted";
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

    let capturedAsrSignal: AbortSignal | undefined;
    const stopAsrHarness = makeHostHarness(
      [makeClip(1, { hasSubtitles: false, subtitleFetchState: "empty", noSubtitleReason: null })],
      {
        asrAutoFallback: "on-demand",
        asrBehavior: (_clip, opts) => {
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

    stopAsrHarness.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(capturedAsrSignal).toBeDefined());
    expect(capturedAsrSignal?.aborted).toBe(false);

    await stopAsrHarness.controller.stop();
    expect(capturedAsrSignal?.aborted).toBe(true);
    expect(stopAsrHarness.controller.getSnapshot()?.status).toBe("stopped");
    expect(stopAsrHarness.controller.getSnapshot()?.stopReason).toBe("user-stopped");
    expect(stopAsrHarness.stopActiveTurn).toHaveBeenCalledTimes(1);
  });

  it("同 BV 分 P（P1→P2）异步切集期间拒绝消费 P1 残留 ready 态与旧 cid，待 switch-settled 且 P2 就绪后总结", async () => {
    const p1 = makeClip(1, { bvid: "BV1multiP0001", cid: "201", pageIndex: 1, title: "多P第一集" });
    const p2 = makeClip(2, { bvid: "BV1multiP0001", cid: "202", pageIndex: 2, title: "多P第二集" });
    const h = makeHostHarness([p1, p2], {
      onAdvance: () => {
        h.setClip({
          url: p2.url,
          currentUrl: p2.url,
          currentClipSignature: p2.currentClipSignature
        });
        h.emitHostUrlChange();
        h.emitClipSwitchStart(p2.currentClipSignature);
      }
    });

    h.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(h.getAdvanceClicks()).toBe(1));

    await Promise.resolve();
    expect(h.turnCalls).toHaveLength(1);

    h.setClip({ bvid: "", cid: "", pageIndex: 1, subtitleFetchState: "idle", hasSubtitles: false });
    h.emitClipSwitchSettled(p2.currentClipSignature);
    expect(h.getSubtitleFetchStarts()).toBe(0);
    expect(h.turnCalls).toHaveLength(1);

    h.setClip({ bvid: p2.bvid, cid: p1.cid, pageIndex: 2, subtitleFetchState: "ready", hasSubtitles: true });
    h.emitSubtitleStateChange();
    await Promise.resolve();
    expect(h.turnCalls).toHaveLength(1);

    h.setClip({ cid: p2.cid, title: p2.title, liveContextKey: p2.liveContextKey });
    h.emitSubtitleStateChange();

    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));
    expect(h.turnCalls.map((t) => [t.bvid, t.cid])).toEqual([
      ["BV1multiP0001", "201"],
      ["BV1multiP0001", "202"]
    ]);
    expect(h.getSubtitleFetchStarts()).toBe(0);
  });

  it("裸播单页占位态不污染 visitedKeys，等真实 BV 与字幕就绪后依次完成总结", async () => {
    const v1 = makeClip(1, {
      bvid: "BV1wl0000001",
      cid: "301",
      url: "https://www.bilibili.com/list/watchlater",
      preferClipSignature: true
    });
    const v2 = makeClip(2, {
      bvid: "BV1wl0000002",
      cid: "302",
      url: "https://www.bilibili.com/list/watchlater",
      preferClipSignature: true
    });
    const placeholder = makeClip(0, {
      bvid: "",
      aid: "",
      cid: "",
      title: "",
      url: "https://www.bilibili.com/list/watchlater",
      currentUrl: "https://www.bilibili.com/list/watchlater",
      currentClipSignature: "",
      preferClipSignature: true,
      liveContextKey: "",
      subtitleFetchState: "loading",
      hasSubtitles: false
    });
    const h = makeHostHarness([placeholder, v2], {
      onAdvance: () => {
        h.setClip(placeholder);
        h.emitClipSwitchStart(v2.currentClipSignature);
        queueMicrotask(() => {
          h.applyClip(v2, true);
          h.emitSubtitleStateChange();
        });
      }
    });

    h.controller.start(BASE_CONFIG);
    await Promise.resolve();
    expect(h.turnCalls).toHaveLength(0);

    h.setClip(v1);
    h.emitSubtitleStateChange();

    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));
    expect(h.turnCalls.map((t) => t.bvid)).toEqual(["BV1wl0000001", "BV1wl0000002"]);
  });

  it("原生连播已自动切至下一集时不再二次点击下一集；回合生成中切视频立即中止当轮", async () => {
    const autoAdv = makeHostHarness([makeClip(1), makeClip(2)], {
      autoAdvanceAfterTurnIndex: 0
    });
    autoAdv.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(autoAdv.controller.getSnapshot()?.status).toBe("completed"));
    expect(autoAdv.getAdvanceClicks()).toBe(0);
    expect(autoAdv.turnCalls.map((t) => t.bvid)).toEqual(["BV1batch00001", "BV1batch00002"]);

    const v1 = makeClip(1);
    const v2 = makeClip(2);
    const switchMidTurn = makeHostHarness([v1, v2], {
      onSendTurn: (clip, _prompt, actions) => {
        if (clip.bvid === v1.bvid) {
          return "accepted";
        }
        queueMicrotask(() => actions.commit({ stopped: false, conversationId: "conv-v2" }));
        return "accepted";
      }
    });
    switchMidTurn.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(switchMidTurn.turnCalls).toHaveLength(1));

    switchMidTurn.applyClip(v2, true);
    await vi.waitFor(() => expect(switchMidTurn.controller.getSnapshot()?.status).toBe("completed"));
    expect(switchMidTurn.controller.getSnapshot()?.items[0]).toMatchObject({
      bvid: v1.bvid,
      outcome: "failed",
      reason: "视频已切换，总结中止"
    });
    expect(switchMidTurn.controller.getSnapshot()?.items[1]).toMatchObject({
      bvid: v2.bvid,
      outcome: "success"
    });
  });

  it("always 策略勾选跳过无字幕时抑制自动 ASR 并在结束或 closeSession 时同步复位", async () => {
    const playlist = [
      makeClip(1, { hasSubtitles: false, subtitleFetchState: "empty", noSubtitleReason: null }),
      makeClip(2, { hasSubtitles: false, subtitleFetchState: "empty", noSubtitleReason: "asr-empty" }),
      makeClip(3, { hasSubtitles: false, subtitleFetchState: "empty", noSubtitleReason: "upower-exclusive" }),
      makeClip(4)
    ];
    const h = makeHostHarness(playlist, { asrAutoFallback: "always" });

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

    const closeHarness = makeHostHarness([makeClip(1, { subtitleFetchState: "loading", hasSubtitles: false })]);
    closeHarness.controller.start({ ...BASE_CONFIG, skipNoSubtitle: true });
    expect(closeHarness.controller.isActive()).toBe(true);
    expect(closeHarness.suppressEvents).toEqual([true]);

    closeHarness.controller.closeSession();
    expect(closeHarness.controller.isActive()).toBe(false);
    expect(closeHarness.controller.getSnapshot()).toBeNull();
    expect(closeHarness.suppressEvents).toEqual([true, false]);
  });

  it("跨视频 selectItem：原位打开当前视频、跨视频等 switch-settled 与 liveContextSynced 双就绪后精准打开，忽略源视频迟到事件", async () => {
    const v1 = makeClip(1, { preferClipSignature: true });
    const v2 = makeClip(2, { preferClipSignature: true });
    const h = makeHostHarness([v1, v2], {
      existingByBvid: { [v1.bvid]: "conv-existing-v1" }
    });

    h.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));
    const items = h.controller.getSnapshot()!.items;

    h.controller.selectItem(items[1]!);
    await vi.waitFor(() => expect(h.openedConversations).toEqual(["conv-BV1batch00002-p1"]));
    expect(h.navigatedUrls).toEqual([]);

    h.controller.selectItem(items[0]!);
    expect(h.navigatedUrls).toEqual([v1.url]);

    h.controller.handleLiveContextSynced();
    h.emitClipSwitchSettled(v2.currentClipSignature);
    await Promise.resolve();
    expect(h.openedConversations).toEqual(["conv-BV1batch00002-p1"]);

    h.setClip(v1);
    h.emitClipSwitchStart(v1.currentClipSignature);
    h.emitHostUrlChange();
    h.controller.handleLiveContextSynced();
    await Promise.resolve();
    expect(h.openedConversations).toEqual(["conv-BV1batch00002-p1"]);

    h.emitClipSwitchSettled(v1.currentClipSignature);
    await vi.waitFor(() =>
      expect(h.openedConversations).toEqual(["conv-BV1batch00002-p1", "conv-existing-v1"])
    );
  });

  it("跨视频 selectItem：途中切往清单外视频、dismiss、导航失败或非法协议 URL 均清空待定位意图", async () => {
    const v1 = makeClip(1, { preferClipSignature: true });
    const v2 = makeClip(2, { preferClipSignature: true });
    const external = makeClip(99, { bvid: "BV1ext0000099", cid: "2099", preferClipSignature: true });
    let nextNavOk = true;
    let lastNavPromise: Promise<boolean> = Promise.resolve(true);
    const h = makeHostHarness([v1, v2], {
      onNavigate: () => {
        lastNavPromise = Promise.resolve(nextNavOk);
        return lastNavPromise;
      }
    });

    h.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));
    const itemV1 = h.controller.getSnapshot()!.items[0]!;

    h.controller.selectItem(itemV1);
    h.applyClip(external, true);
    h.controller.handleLiveContextSynced();
    h.applyClip(v1, true);
    h.controller.handleLiveContextSynced();
    await Promise.resolve();
    expect(h.openedConversations).toEqual([]);

    h.applyClip(v2, true);
    nextNavOk = false;
    h.controller.selectItem(itemV1);
    await lastNavPromise;
    await Promise.resolve();
    await Promise.resolve();
    h.applyClip(v1, true);
    h.controller.handleLiveContextSynced();
    await Promise.resolve();
    expect(h.openedConversations).toEqual([]);

    nextNavOk = true;
    h.applyClip(v2, true);
    const navCountBefore = h.navigatedUrls.length;
    h.controller.selectItem({ ...itemV1, url: "javascript:alert(1)" });
    expect(h.navigatedUrls).toHaveLength(navCountBefore);

    h.controller.selectItem(itemV1);
    h.controller.dismiss();
    h.applyClip(v1, true);
    h.controller.handleLiveContextSynced();
    await Promise.resolve();
    expect(h.openedConversations).toEqual([]);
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
    expect(
      hasIdentifiableBatchVideo({ site: "bilibili", url: "https://www.bilibili.com/list/watchlater" })
    ).toBe(false);
    expect(hasIdentifiableBatchVideo({ site: "bilibili", bvid: "BV1batch00001" })).toBe(true);
  });

  it("列表末尾命中已有总结时自动打开历史会话", async () => {
    const v1 = makeClip(1);
    const h = makeHostHarness([v1], {
      existingByBvid: { [v1.bvid]: "conv-existing-v1" }
    });

    h.controller.start(BASE_CONFIG);
    await vi.waitFor(() => expect(h.controller.getSnapshot()?.status).toBe("completed"));
    expect(h.controller.getSnapshot()?.stopReason).toBe("no-next-video");
    expect(h.openedConversations).toEqual(["conv-existing-v1"]);
  });
});
