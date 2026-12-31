import { describe, expect, it, vi, type Mock } from "vitest";
import type { OverviewAnalysis } from "../../apps/extension/src/ai/analysis.js";
import type { SubtitleBodyItem } from "@biliscript/reader/state/page-state";
import type { AiProvider, ChapterItem } from "@biliscript/core/ai/types";
import { ids } from "@biliscript/reader/shared/dom-ids";
import {
  createOverviewCoordinator,
  type CreateOverviewCoordinatorDeps,
  type ReaderOverviewCoordinator,
  type ReaderOverviewPhase,
  type ReaderOverviewSnapshot
} from "../../apps/extension/src/reader/overview/coordinator.js";

function expectSnapshotPhase<P extends ReaderOverviewPhase>(
  snapshot: ReaderOverviewSnapshot,
  phase: P
): Extract<ReaderOverviewSnapshot, { phase: P }> {
  expect(snapshot.phase).toBe(phase);
  return snapshot as Extract<ReaderOverviewSnapshot, { phase: P }>;
}

const BODY: SubtitleBodyItem[] = [
  { from: 0, to: 10, content: "大家好" },
  { from: 10, to: 300, content: "今天讲测试" }
];

const SAMPLE_ANALYSIS: OverviewAnalysis = {
  summary: "全片简介。",
  chapters: [
    { from: 0, to: 120, title: "开场", summary: "为什么测试难写" },
    { from: 120, to: 300, title: "误区一", summary: " mocking 一切\n\n> [2:05] 测试不是目的，而是反馈。" }
  ]
};

const PROVIDER = {
  id: "prov-1",
  presetId: "custom",
  name: "测试平台",
  baseUrl: "https://api.test/v1",
  model: "test-model",
  enabled: true,
  hasSavedKey: true
} as unknown as AiProvider;

interface RunArgs {
  provider?: unknown;
  context?: Record<string, unknown>;
  forceRefresh?: boolean;
  deep?: boolean;
  sections?: unknown;
  thinkingLevel?: string;
  signal?: AbortSignal;
}

interface RunHandlers {
  onProgress?: (notice: string) => void;
  askCostGuard?: (message: string) => Promise<boolean>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function abortedMarkerError(): Error {
  return Object.assign(new Error("请求已中止"), { aborted: true });
}

interface Harness {
  clip: ReturnType<typeof seedClip>;
  coordinator: ReaderOverviewCoordinator;
  deps: CreateOverviewCoordinatorDeps;
  runOverviewAnalysis: Mock;
  confirm: Mock;
  registerUiActions: Mock;
  intervals: Map<number, () => void>;
  advance(ms: number): void;
  fireTick(): void;
  setReadingViewOpen(open: boolean): void;
}

function seedClip() {
  return {
    bvid: "BV1test000000",
    cid: "1000",
    aid: "",
    title: "测试视频",
    author: "作者",
    description: "视频简介",
    hotComments: [],
    videoDuration: 300,
    selectedSubtitleLang: "中文（自动）",
    selectedSubtitleId: "sub-1",
    selectedSubtitleUrl: "https://subtitle.test/1",
    subtitleBody: [...BODY],
    chapters: [] as ChapterItem[]
  };
}

function makeHarness(overrides: Partial<CreateOverviewCoordinatorDeps> = {}): Harness {
  const clip = seedClip();
  const runOverviewAnalysis = vi.fn();
  const confirm = vi.fn(async () => true);
  const registerUiActions = vi.fn();
  const intervals = new Map<number, () => void>();
  let readingViewOpen = false;
  let now = 0;
  let nextIntervalId = 1;
  const deps: CreateOverviewCoordinatorDeps = {
    getClip: () => clip,
    isReadingViewOpen: () => readingViewOpen,
    resolveProvider: async () => PROVIDER,
    loadAnalysis: async () =>
      ({ runOverviewAnalysis }) as unknown as Promise<typeof import("../../apps/extension/src/ai/analysis.js")>,
    confirm,
    registerUiActions,
    now: () => now,
    setInterval: ((cb: () => void) => {
      const id = nextIntervalId;
      nextIntervalId += 1;
      intervals.set(id, cb);
      return id;
    }) as unknown as typeof setInterval,
    clearInterval: ((id: number) => {
      intervals.delete(id);
    }) as unknown as typeof clearInterval,
    ...overrides
  };
  const coordinator = createOverviewCoordinator(deps);
  return {
    clip,
    coordinator,
    deps,
    runOverviewAnalysis,
    confirm,
    registerUiActions,
    intervals,
    advance: (ms) => {
      now += ms;
    },
    fireTick: () => {
      const cb = [...intervals.values()].at(-1);
      cb?.();
    },
    setReadingViewOpen: (open: boolean) => {
      readingViewOpen = open;
    }
  };
}

function pendingRun(h: Harness): { resolve: (v: OverviewAnalysis) => void; reject: (e: unknown) => void } {
  const d = deferred<OverviewAnalysis>();
  h.runOverviewAnalysis.mockImplementation(() => d.promise);
  return d;
}

async function waitForRunStarted(h: Harness, times = 1): Promise<void> {
  await vi.waitFor(() => expect(h.runOverviewAnalysis).toHaveBeenCalledTimes(times));
}

it("章节热点按需补取，同一分 P 只请求一次，切换分 P 后丢弃旧返回", async () => {
  const clip = { ...seedClip(), site: "bilibili" as const, chapters: [{ from: 0, title: "第一章" }] };
  const first = deferred<NonNullable<ReaderOverviewSnapshot["chapterDanmaku"]>>();
  const second = deferred<NonNullable<ReaderOverviewSnapshot["chapterDanmaku"]>>();
  let enabled = false;
  const requested: string[] = [];
  const h = makeHarness({
    getClip: () => clip,
    getOverviewConfig: () => ({ autoGenerate: false, summaryMode: "fast", sections: { chapters: false, summary: false } }),
    isOverviewTabActive: () => true,
    shouldShowChapterHotspots: () => enabled,
    loadChapterDanmaku: ({ cid }) => {
      requested.push(cid);
      return cid === "1000" ? first.promise : second.promise;
    }
  });
  h.setReadingViewOpen(true);
  h.coordinator.ensureTab();
  await Promise.resolve();
  expect(requested).toEqual([]);
  enabled = true;
  h.coordinator.ensureTab();
  h.coordinator.render();
  await vi.waitFor(() => expect(requested).toEqual(["1000"]));
  clip.cid = "2000";
  h.coordinator.ensureTab();
  await vi.waitFor(() => expect(requested).toEqual(["1000", "2000"]));
  const digest = {
    upItems: [], featuredItems: [], sampledSegments: 1, totalSegments: 1, totalRawCount: 45,
    hotspots: [{ startSec: 40, endSec: 50, count: 26, repetitive: false, examples: [] }]
  };
  second.resolve(digest);
  await vi.waitFor(() => expect(h.coordinator.getSnapshot().chapterDanmaku).toEqual(digest));
  first.resolve({ ...digest, totalRawCount: 60 });
  await first.promise;
  expect(h.coordinator.getSnapshot().chapterDanmaku).toEqual(digest);
  enabled = false;
  expect(h.coordinator.getSnapshot().chapterDanmaku).toBeUndefined();
});

describe("相位迁移", () => {
  it("idle 触发 → generating → ready：产物入槽、相位与快照同步", async () => {
    const h = makeHarness();
    h.runOverviewAnalysis.mockResolvedValue(SAMPLE_ANALYSIS);

    const run = h.coordinator.trigger();
    expect(h.coordinator.getPhase()).toBe("generating");
    expect(h.coordinator.getSnapshot().phase).toBe("generating");

    await run;
    expect(h.coordinator.getPhase()).toBe("ready");
    const snapshot = expectSnapshotPhase(h.coordinator.getSnapshot(), "ready");
    expect(snapshot.analysis.chapters.length).toBe(2);
    expect("progressText" in snapshot).toBe(false);
    expect("errorText" in snapshot).toBe(false);

    const args = h.runOverviewAnalysis.mock.calls[0][0] as RunArgs;
    expect(args.provider).toBe(PROVIDER);
    expect(args.thinkingLevel).toBe("off");
    expect(args.forceRefresh).toBe(false);
    expect(args.signal).toBeInstanceOf(AbortSignal);
    expect(args.context?.bvid).toBe("BV1test000000");
  });

  it("YouTube 片段触发概览时透传 site=\"youtube\" 与 hotComments", async () => {
    const h = makeHarness();
    const ytHotComments = [{ uname: "u", like: 5, message: "youtube top comment" }];
    Object.assign(h.clip, {
      site: "youtube",
      bvid: "_a_b-C12_34",
      cid: "yt",
      hotComments: ytHotComments
    });
    h.runOverviewAnalysis.mockResolvedValue(SAMPLE_ANALYSIS);

    await h.coordinator.trigger();

    const args = h.runOverviewAnalysis.mock.calls[0][0] as RunArgs;
    expect(args.context?.site).toBe("youtube");
    expect(args.context?.bvid).toBe("_a_b-C12_34");
    expect(args.context?.cid).toBe("yt");
    expect(args.context?.hotComments).toEqual(ytHotComments);
  });

  it("failedRanges 非空 → partial", async () => {
    const h = makeHarness();
    h.runOverviewAnalysis.mockResolvedValue({ ...SAMPLE_ANALYSIS, failedRanges: [{ from: 120, to: 300 }] });

    await h.coordinator.trigger();

    expect(h.coordinator.getPhase()).toBe("partial");
    expect(h.coordinator.getSnapshot().analysis?.chapters.length).toBe(2);
  });

  it("简介归并失败 → partial：章节与金句产物保留", async () => {
    const h = makeHarness();
    h.runOverviewAnalysis.mockResolvedValue({ ...SAMPLE_ANALYSIS, summary: "", summaryFailed: true });

    await h.coordinator.trigger();

    expect(h.coordinator.getPhase()).toBe("partial");
    expect(h.coordinator.getSnapshot().analysis?.chapters).toHaveLength(2);
  });

  it("管线拒绝 → error：错误文本带默认前缀与原因", async () => {
    const h = makeHarness();
    h.runOverviewAnalysis.mockRejectedValue(new Error("模型请求失败"));

    await h.coordinator.trigger();

    expect(h.coordinator.getPhase()).toBe("error");
    const snapshot = expectSnapshotPhase(h.coordinator.getSnapshot(), "error");
    expect(snapshot.errorText).toBe("模型请求失败");
  });

  it("无字幕 → empty（不触发生成）；字幕到场 → empty 退场回 idle", async () => {
    const h = makeHarness();
    h.clip.subtitleBody = [];

    await h.coordinator.trigger();

    expect(h.runOverviewAnalysis).not.toHaveBeenCalled();
    expect(h.coordinator.getPhase()).toBe("empty");

    h.clip.subtitleBody = [...BODY];
    expect(h.coordinator.getPhase()).toBe("idle");
  });

  it("快速默认保持 thinkingLevel=off 且不标记 deep", async () => {
    const h = makeHarness();
    h.runOverviewAnalysis.mockResolvedValue(SAMPLE_ANALYSIS);

    await h.coordinator.trigger();

    const args = h.runOverviewAnalysis.mock.calls[0][0] as RunArgs;
    expect(args.thinkingLevel).toBe("off");
    expect(args).not.toHaveProperty("deep");
  });

  it("深入总结一次使用 forceRefresh+deep，并按对话档位解析深入思考档位", async () => {
    const deepseek = {
      ...PROVIDER,
      presetId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-v4-pro"
    } as unknown as AiProvider;
    const h = makeHarness({
      resolveProvider: async () => deepseek,
      getChatThinkingLevel: () => "max"
    });
    h.runOverviewAnalysis.mockResolvedValue(SAMPLE_ANALYSIS);

    const actions = h.registerUiActions.mock.calls[0]?.[0] as { deep: () => void };
    actions.deep();

    await waitForRunStarted(h);
    const args = h.runOverviewAnalysis.mock.calls[0][0] as RunArgs;
    expect(args.forceRefresh).toBe(true);
    expect(args.deep).toBe(true);
    expect(args.thinkingLevel).toBe("max");
  });

  it("总结默认设为深入时普通触发也走 deep，并保底到模型支持的中档以上", async () => {
    const deepseek = {
      ...PROVIDER,
      presetId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-v4-pro"
    } as unknown as AiProvider;
    const h = makeHarness({
      getOverviewConfig: () => ({
        autoGenerate: false,
        summaryMode: "deep",
        sections: { summary: true, chapters: true },
        includeComments: false,
        includeDanmaku: false
      }),
      resolveProvider: async () => deepseek,
      getChatThinkingLevel: () => "low"
    });
    h.runOverviewAnalysis.mockResolvedValue(SAMPLE_ANALYSIS);

    await h.coordinator.trigger({ manual: true });

    const args = h.runOverviewAnalysis.mock.calls[0][0] as RunArgs;
    expect(args.deep).toBe(true);
    expect(args.thinkingLevel).toBe("high");
  });

  it("深入失败后重试仍保留 deep 与深入思考档位", async () => {
    const deepseek = {
      ...PROVIDER,
      presetId: "deepseek",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-v4-pro"
    } as unknown as AiProvider;
    const h = makeHarness({
      resolveProvider: async () => deepseek,
      getChatThinkingLevel: () => "high"
    });
    const actions = h.registerUiActions.mock.calls[0]?.[0] as { deep: () => void; retry: () => void };
    h.runOverviewAnalysis.mockRejectedValueOnce(new Error("临时失败"));
    actions.deep();
    await vi.waitFor(() => expect(h.coordinator.getPhase()).toBe("error"));

    h.runOverviewAnalysis.mockResolvedValueOnce(SAMPLE_ANALYSIS);
    actions.retry();
    await waitForRunStarted(h, 2);

    const args = h.runOverviewAnalysis.mock.calls[1]?.[0] as RunArgs;
    expect(args.deep).toBe(true);
    expect(args.forceRefresh).toBe(true);
    expect(args.thinkingLevel).toBe("high");
  });
});

describe("去重与纪元校验", () => {
  it("同 key inflight 复用：第二次 trigger 返回同一 promise，管线只发起一次", async () => {
    const h = makeHarness();
    const d = pendingRun(h);

    const first = h.coordinator.trigger();
    await waitForRunStarted(h);
    const second = h.coordinator.trigger();

    expect(second).toBe(first);
    expect(h.runOverviewAnalysis).toHaveBeenCalledTimes(1);

    d.resolve(SAMPLE_ANALYSIS);
    await first;
    expect(h.coordinator.getPhase()).toBe("ready");

    await h.coordinator.trigger();
    expect(h.runOverviewAnalysis).toHaveBeenCalledTimes(1);
  });

  it("换 key 触发新编排：旧回执按纪元校验丢弃，不串片", async () => {
    const h = makeHarness();
    const oldRun = pendingRun(h);

    const first = h.coordinator.trigger();
    await waitForRunStarted(h);

    h.clip.bvid = "BV1newvideo000";
    h.clip.cid = "2000";
    const newRun = pendingRun(h);
    const second = h.coordinator.trigger();
    expect(second).not.toBe(first);
    await waitForRunStarted(h);

    oldRun.resolve({
      summary: "",
      chapters: [{ from: 0, to: 120, title: "旧视频章节", summary: "" }]
    });
    await first;
    expect(h.coordinator.getPhase()).toBe("generating");
    expect(h.coordinator.getSnapshot().analysis).toBeNull();

    newRun.resolve({
      summary: "",
      chapters: [{ from: 0, to: 120, title: "新视频章节", summary: "" }]
    });
    await second;
    expect(h.coordinator.getPhase()).toBe("ready");
    expect(h.coordinator.getSnapshot().analysis?.chapters[0]?.title).toBe("新视频章节");
  });
});

describe("cancel 矩阵", () => {
  it("生成中 cancel：中止信号、相位转 cancelled；aborted 上浮后停在 cancelled", async () => {
    const h = makeHarness();
    const d = pendingRun(h);

    const run = h.coordinator.trigger();
    await waitForRunStarted(h);
    const signal = (h.runOverviewAnalysis.mock.calls[0][0] as RunArgs).signal;

    h.coordinator.cancel();
    expect(signal?.aborted).toBe(true);
    expect(h.coordinator.getPhase()).toBe("cancelled");

    d.reject(abortedMarkerError());
    await run;
    expect(h.coordinator.getPhase()).toBe("cancelled");
  });

  it("无取消的 aborted 上浮：回落 idle（不自动重跑的安全空态）", async () => {
    const h = makeHarness();
    const d = pendingRun(h);

    const run = h.coordinator.trigger();
    await waitForRunStarted(h);

    d.reject(abortedMarkerError());
    await run;
    expect(h.coordinator.getPhase()).toBe("idle");
  });

  it("cancelled 进短路表：再触发不重跑；forceRefresh 绕过换新信号", async () => {
    const h = makeHarness();
    const d = pendingRun(h);

    const run = h.coordinator.trigger();
    await waitForRunStarted(h);
    const firstSignal = (h.runOverviewAnalysis.mock.calls[0][0] as RunArgs).signal;
    h.coordinator.cancel();
    d.reject(abortedMarkerError());
    await run;

    await h.coordinator.trigger();
    expect(h.runOverviewAnalysis).toHaveBeenCalledTimes(1);

    h.runOverviewAnalysis.mockResolvedValue(SAMPLE_ANALYSIS);
    await h.coordinator.trigger({ forceRefresh: true });
    expect(h.runOverviewAnalysis).toHaveBeenCalledTimes(2);
    const args = h.runOverviewAnalysis.mock.calls[1][0] as RunArgs;
    expect(args.forceRefresh).toBe(true);
    expect(args.signal).not.toBe(firstSignal);
    expect(args.signal?.aborted).toBe(false);
    expect(h.coordinator.getPhase()).toBe("ready");
  });

  it("装配即注册 UI 动作：cancel 直通取消、retry 以 forceRefresh 重跑", async () => {
    const h = makeHarness();
    expect(h.registerUiActions).toHaveBeenCalledTimes(1);
    const actions = h.registerUiActions.mock.calls[0][0] as {
      retry: () => void;
      cancel: () => void;
    };
    const d = pendingRun(h);

    void h.coordinator.trigger();
    await waitForRunStarted(h);

    actions.cancel();
    expect(h.coordinator.getPhase()).toBe("cancelled");
    d.reject(abortedMarkerError());
    await Promise.resolve();
    await Promise.resolve();

    h.runOverviewAnalysis.mockResolvedValue(SAMPLE_ANALYSIS);
    actions.retry();
    await waitForRunStarted(h, 2);
    expect((h.runOverviewAnalysis.mock.calls[1][0] as RunArgs).forceRefresh).toBe(true);
    expect(h.coordinator.getPhase()).toBe("ready");
  });
});

describe("wait ticker（假 now + 捕获 interval 回调）", () => {
  it("首字节未至：等满 10 秒状态条给出等待计时", async () => {
    const h = makeHarness();
    pendingRun(h);

    void h.coordinator.trigger();
    await waitForRunStarted(h);
    expect(h.intervals.size).toBe(1);

    h.advance(9_000);
    h.fireTick();
    expect(expectSnapshotPhase(h.coordinator.getSnapshot(), "generating").stripText).toBe("");

    h.advance(2_000);
    h.fireTick();
    expect(expectSnapshotPhase(h.coordinator.getSnapshot(), "generating").stripText).toBe(
      "正在等待平台响应…（已等待 11 秒）"
    );
  });

  it("已有进度时不叠加等待计时（管线文案优先）", async () => {
    const h = makeHarness();
    let notify!: (notice: string) => void;
    h.runOverviewAnalysis.mockImplementation((_args: RunArgs, handlers: RunHandlers) => {
      notify = (notice) => handlers.onProgress?.(notice);
      return new Promise<OverviewAnalysis>(() => {});
    });

    void h.coordinator.trigger();
    await waitForRunStarted(h);
    notify("正在生成概览…（已接收 1195 字）");

    h.advance(11_000);
    h.fireTick();
    const stripText = expectSnapshotPhase(h.coordinator.getSnapshot(), "generating").stripText;
    expect(stripText).toContain("已接收 1195 字");
    expect(stripText).not.toContain("正在等待平台响应");
  });

  it("非 generating 相位 tick 自停并清 interval", async () => {
    const h = makeHarness();
    const d = pendingRun(h);

    void h.coordinator.trigger();
    await waitForRunStarted(h);
    expect(h.intervals.size).toBe(1);

    d.resolve(SAMPLE_ANALYSIS);
    await vi.waitFor(() => expect(h.coordinator.getPhase()).toBe("ready"));
    expect(h.intervals.size).toBe(0);

    h.fireTick();
    expect(h.intervals.size).toBe(0);
    const settledSnapshot = expectSnapshotPhase(h.coordinator.getSnapshot(), "ready");
    expect("stripText" in settledSnapshot).toBe(false);
  });

  it("等待计时只改状态条文案节点，不重建整块 DOM", async () => {
    const h = makeHarness();
    h.setReadingViewOpen(true);
    document.body.innerHTML = `<div id="${ids.readingOverviewBody}"></div>`;
    try {
      pendingRun(h);
      void h.coordinator.trigger();
      await waitForRunStarted(h);

      const stripText = document.querySelector<HTMLElement>(".biliscript-reading-ov-strip-text");
      const cancelBtn = document.querySelector<HTMLElement>("button[data-overview-action='cancel']");
      expect(stripText?.textContent).toBe("正在生成概览…");
      expect(cancelBtn).not.toBeNull();

      h.advance(11_000);
      h.fireTick();

      expect(document.querySelector(".biliscript-reading-ov-strip-text")).toBe(stripText);
      expect(document.querySelector("button[data-overview-action='cancel']")).toBe(cancelBtn);
      expect(stripText?.textContent).toContain("正在等待平台响应…（已等待 11 秒）");
    } finally {
      document.body.innerHTML = "";
    }
  });

  it("进度通知（onProgress）只改状态条文案节点，已有结果 DOM 节点身份保持不变", async () => {
    const h = makeHarness();
    h.setReadingViewOpen(true);
    document.body.innerHTML = `<div id="${ids.readingOverviewBody}"></div>`;
    try {
      h.runOverviewAnalysis.mockResolvedValue(SAMPLE_ANALYSIS);
      await h.coordinator.trigger();
      expect(h.coordinator.getPhase()).toBe("ready");

      const initialChapter = document.querySelector(".biliscript-reading-ov-chapter");
      const initialQuote = document.querySelector(".biliscript-reading-ov-quote");
      expect(initialChapter).not.toBeNull();
      expect(initialQuote).not.toBeNull();

      let notify!: (notice: string) => void;
      h.runOverviewAnalysis.mockImplementation((_args: RunArgs, handlers: RunHandlers) => {
        notify = (notice) => handlers.onProgress?.(notice);
        return new Promise<OverviewAnalysis>(() => {});
      });

      void h.coordinator.trigger({ forceRefresh: true });
      await waitForRunStarted(h, 2);
      expect(h.coordinator.getPhase()).toBe("generating");

      const stripTextNode = document.querySelector<HTMLElement>(".biliscript-reading-ov-strip-text");
      const cancelBtn = document.querySelector<HTMLElement>("button[data-overview-action='cancel']");
      const chapterNode = document.querySelector(".biliscript-reading-ov-chapter");
      const quoteNode = document.querySelector(".biliscript-reading-ov-quote");

      expect(stripTextNode).not.toBeNull();
      expect(cancelBtn).not.toBeNull();
      expect(chapterNode).not.toBeNull();
      expect(quoteNode).not.toBeNull();

      notify("正在整理第 1/2 段（50%）");

      expect(document.querySelector(".biliscript-reading-ov-strip-text")).toBe(stripTextNode);
      expect(stripTextNode?.textContent).toBe("正在整理第 1/2 段（50%）");
      expect(document.querySelector("button[data-overview-action='cancel']")).toBe(cancelBtn);
      expect(document.querySelector(".biliscript-reading-ov-chapter")).toBe(chapterNode);
      expect(document.querySelector(".biliscript-reading-ov-quote")).toBe(quoteNode);
    } finally {
      document.body.innerHTML = "";
    }
  });

  it("状态条节点缺失时，onProgress 回退到整区渲染", async () => {
    const h = makeHarness();
    h.setReadingViewOpen(true);
    document.body.innerHTML = `<div id="${ids.readingOverviewBody}"></div>`;
    try {
      let notify!: (notice: string) => void;
      h.runOverviewAnalysis.mockImplementation((_args: RunArgs, handlers: RunHandlers) => {
        notify = (notice) => handlers.onProgress?.(notice);
        return new Promise<OverviewAnalysis>(() => {});
      });

      void h.coordinator.trigger();
      await waitForRunStarted(h);

      const oldStrip = document.querySelector(".biliscript-reading-ov-strip");
      expect(oldStrip).not.toBeNull();
      oldStrip?.remove();
      expect(document.querySelector(".biliscript-reading-ov-strip")).toBeNull();

      notify("正在整理第 2/2 段（100%）");

      const newStripText = document.querySelector<HTMLElement>(".biliscript-reading-ov-strip-text");
      expect(newStripText).not.toBeNull();
      expect(newStripText?.textContent).toBe("正在整理第 2/2 段（100%）");
      expect(document.querySelector("button[data-overview-action='cancel']")).not.toBeNull();
    } finally {
      document.body.innerHTML = "";
    }
  });
});

describe("reset 会话收尾", () => {
  it("reset 不取消在飞请求；落定回执不写入新会话", async () => {
    const h = makeHarness();
    const d = pendingRun(h);

    const run = h.coordinator.trigger();
    await waitForRunStarted(h);
    const signal = (h.runOverviewAnalysis.mock.calls[0][0] as RunArgs).signal;

    h.coordinator.reset();
    expect(h.coordinator.getPhase()).toBe("idle");
    expect(signal?.aborted).toBe(false);

    d.resolve(SAMPLE_ANALYSIS);
    await run;
    expect(h.coordinator.getPhase()).toBe("idle");
    expect(h.coordinator.getSnapshot().analysis).toBeNull();
    expect(h.intervals.size).toBe(0);
  });
});

describe("变更订阅（伴看上下文同步）", () => {
  it("触发与完成各通知一次；进度通知不触发上下文变更", async () => {
    const h = makeHarness();
    const listener = vi.fn();
    h.coordinator.subscribe(listener);
    const d = pendingRun(h);

    const run = h.coordinator.trigger();
    await waitForRunStarted(h);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(h.coordinator.getPhase()).toBe("generating");

    const handlers = h.runOverviewAnalysis.mock.calls[0][1] as RunHandlers;
    handlers.onProgress?.("正在整理第 1/2 段（50%）");
    expect(listener).toHaveBeenCalledTimes(1);

    d.resolve(SAMPLE_ANALYSIS);
    await run;
    expect(listener).toHaveBeenCalledTimes(2);
    expect(h.coordinator.getPhase()).toBe("ready");
  });

  it("退订后不再收到通知", async () => {
    const h = makeHarness();
    const listener = vi.fn();
    const unsubscribe = h.coordinator.subscribe(listener);
    h.runOverviewAnalysis.mockResolvedValue(SAMPLE_ANALYSIS);

    unsubscribe();
    await h.coordinator.trigger();

    expect(listener).not.toHaveBeenCalled();
  });

  it("换视频后旧编排的迟到回执不通知新会话", async () => {
    const h = makeHarness();
    const listener = vi.fn();
    h.coordinator.subscribe(listener);
    const oldRun = pendingRun(h);

    const first = h.coordinator.trigger();
    await waitForRunStarted(h);
    expect(listener).toHaveBeenCalledTimes(1);

    h.clip.bvid = "BV1newvideo000";
    h.clip.cid = "2000";
    const newRun = pendingRun(h);
    const second = h.coordinator.trigger();
    await waitForRunStarted(h);
    const notificationsAfterSwitch = listener.mock.calls.length;

    oldRun.resolve({ summary: "旧视频总结", chapters: [] });
    await first;
    expect(listener).toHaveBeenCalledTimes(notificationsAfterSwitch);
    expect(h.coordinator.getSnapshot().analysis).toBeNull();

    newRun.resolve({ summary: "新视频总结", chapters: [] });
    await second;
    expect(listener).toHaveBeenCalledTimes(notificationsAfterSwitch + 1);
    expect(h.coordinator.getSnapshot().analysis?.summary).toBe("新视频总结");
  });

  it("取消与 reset 都通知，且 reset 后的迟到回执不重复通知", async () => {
    const h = makeHarness();
    const listener = vi.fn();
    h.coordinator.subscribe(listener);
    const d = pendingRun(h);

    const run = h.coordinator.trigger();
    await waitForRunStarted(h);
    expect(listener).toHaveBeenCalledTimes(1);

    h.coordinator.cancel();
    expect(listener).toHaveBeenCalledTimes(2);

    d.reject(abortedMarkerError());
    await run;
    expect(listener).toHaveBeenCalledTimes(2);
    expect(h.coordinator.getPhase()).toBe("cancelled");

    h.coordinator.reset();
    expect(listener).toHaveBeenCalledTimes(3);
    h.coordinator.reset();
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe("自动生成开关与本地缓存复用", () => {
  it("关闭自动生成时，若已有本地缓存直接展示缓存且不调用 AI", async () => {
    const clip = seedClip();
    const runOverviewAnalysis = vi.fn();
    const loadCachedOverviewAnalysis = vi.fn(async () => SAMPLE_ANALYSIS);
    const resolveProvider = vi.fn(async () => PROVIDER);
    const coordinator = createOverviewCoordinator({
      getClip: () => clip,
      getOverviewConfig: () => ({
        autoGenerate: false,
        summaryMode: "fast",
        sections: { summary: true, chapters: true }
      }),
      isReadingViewOpen: () => false,
      resolveProvider,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: () => {},
      now: () => 0,
      setInterval: (() => 1) as unknown as typeof setInterval,
      clearInterval: (() => {}) as unknown as typeof clearInterval
    });

    await coordinator.trigger();
    expect(loadCachedOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(resolveProvider).not.toHaveBeenCalled();
    expect(runOverviewAnalysis).not.toHaveBeenCalled();
    expect(coordinator.getPhase()).toBe("ready");
    expect(coordinator.getSnapshot().analysis).toEqual(SAMPLE_ANALYSIS);
  });

  it("关闭自动生成且无缓存时停在 idle；手动触发才调用 AI", async () => {
    const clip = seedClip();
    const runOverviewAnalysis = vi.fn(async (_args?: RunArgs) => SAMPLE_ANALYSIS);
    const loadCachedOverviewAnalysis = vi.fn(async () => null);
    const resolveProvider = vi.fn(async () => PROVIDER);
    const coordinator = createOverviewCoordinator({
      getClip: () => clip,
      getOverviewConfig: () => ({
        autoGenerate: false,
        summaryMode: "fast",
        sections: { summary: true, chapters: false }
      }),
      isReadingViewOpen: () => false,
      resolveProvider,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: () => {},
      now: () => 0,
      setInterval: (() => 1) as unknown as typeof setInterval,
      clearInterval: (() => {}) as unknown as typeof clearInterval
    });

    await coordinator.trigger();
    expect(coordinator.getPhase()).toBe("idle");
    expect(runOverviewAnalysis).not.toHaveBeenCalled();

    await coordinator.trigger({ manual: true });
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(runOverviewAnalysis.mock.calls[0]?.[0]?.sections).toEqual({
      summary: true,
      chapters: false
    });
    expect(coordinator.getPhase()).toBe("ready");
  });

  it("关闭自动生成且字幕未就绪时提前手动触发会挂起，字幕就绪后自动续跑且切视频 reset 不串片", async () => {
    const clip = seedClip();
    clip.subtitleBody = [];
    const runOverviewAnalysis = vi.fn(async (_args?: RunArgs) => SAMPLE_ANALYSIS);
    const loadCachedOverviewAnalysis = vi.fn(async () => null);
    const resolveProvider = vi.fn(async () => PROVIDER);
    const coordinator = createOverviewCoordinator({
      getClip: () => clip,
      getOverviewConfig: () => ({
        autoGenerate: false,
        summaryMode: "fast",
        sections: { summary: true, chapters: true }
      }),
      isReadingViewOpen: () => false,
      resolveProvider,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: () => {},
      now: () => 0,
      setInterval: (() => 1) as unknown as typeof setInterval,
      clearInterval: (() => {}) as unknown as typeof clearInterval
    });

    await coordinator.trigger({ manual: true });
    expect(coordinator.getPhase()).toBe("empty");
    expect(runOverviewAnalysis).not.toHaveBeenCalled();

    clip.subtitleBody = [...BODY];
    await coordinator.trigger();
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(coordinator.getPhase()).toBe("ready");

    clip.bvid = "BV1next000001";
    clip.cid = "2002";
    clip.subtitleBody = [];
    coordinator.reset();
    await coordinator.trigger({ manual: true });
    coordinator.reset();
    clip.subtitleBody = [...BODY];
    await coordinator.trigger();
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(coordinator.getPhase()).toBe("idle");
  });

  it("全部 AI 概览模块关闭时，自动触发不调用 AI 且不弹提示，手动触发（含无字幕骨架态）触发禁用反馈", async () => {
    const clip = seedClip();
    const runOverviewAnalysis = vi.fn();
    const resolveProvider = vi.fn(async () => PROVIDER);
    const onAllAiSectionsDisabled = vi.fn();
    const coordinator = createOverviewCoordinator({
      getClip: () => clip,
      getOverviewConfig: () => ({
        autoGenerate: true,
        summaryMode: "fast",
        sections: { summary: false, chapters: false }
      }),
      isReadingViewOpen: () => false,
      resolveProvider,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: async () => null
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: () => {},
      onAllAiSectionsDisabled,
      now: () => 0,
      setInterval: (() => 1) as unknown as typeof setInterval,
      clearInterval: (() => {}) as unknown as typeof clearInterval
    });

    await coordinator.trigger();
    expect(onAllAiSectionsDisabled).not.toHaveBeenCalled();

    await coordinator.trigger({ manual: true });
    expect(onAllAiSectionsDisabled).toHaveBeenCalledTimes(1);
    expect(resolveProvider).not.toHaveBeenCalled();
    expect(runOverviewAnalysis).not.toHaveBeenCalled();
    expect(coordinator.getPhase()).toBe("idle");

    clip.subtitleBody = [];
    await coordinator.trigger({ manual: true });
    expect(onAllAiSectionsDisabled).toHaveBeenCalledTimes(2);
    expect(coordinator.getPhase()).toBe("empty");
  });

  it("B 站开启弹幕开关时拉取弹幕并透传上下文；切换开关隔离缓存键；非 B 站或开关关闭不拉取弹幕", async () => {
    const clip: ReturnType<typeof seedClip> & {
      site: "bilibili" | "youtube";
      danmakuDigest: {
        upItems: Array<{ timeSec: number; content: string; weight: number; isUp: boolean; count: number }>;
        featuredItems: Array<{ timeSec: number; content: string; weight: number; isUp: boolean; count: number }>;
        sampledSegments: number;
        totalSegments: number;
        totalRawCount: number;
      } | null;
      danmakuStatus: "present" | "empty" | "fetch_failed";
      danmakuNotice: string;
    } = {
      ...seedClip(),
      site: "bilibili",
      danmakuDigest: null,
      danmakuStatus: "empty",
      danmakuNotice: ""
    };
    let includeDanmaku = false;
    const runOverviewAnalysis = vi.fn(async (_args: RunArgs) => SAMPLE_ANALYSIS);
    const ensureCommunitySignals = vi.fn(async () => {
      clip.danmakuDigest = {
        upItems: [{ timeSec: 12, content: "UP 补充说明", weight: 10, isUp: true, count: 1 }],
        featuredItems: [{ timeSec: 25, content: "高权弹幕纠错", weight: 9, isUp: false, count: 3 }],
        sampledSegments: 1,
        totalSegments: 1,
        totalRawCount: 20
      };
      clip.danmakuStatus = "present";
      clip.danmakuNotice = "";
    });
    const coordinator = createOverviewCoordinator({
      getClip: () => clip,
      getOverviewConfig: () => ({
        autoGenerate: true,
        summaryMode: "fast",
        sections: { summary: true, chapters: true },
        includeComments: false,
        includeDanmaku
      }),
      ensureCommunitySignals,
      isReadingViewOpen: () => true,
      resolveProvider: async () => PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: async () => null
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: () => {},
      now: () => 0,
      setInterval: (() => 1) as unknown as typeof setInterval,
      clearInterval: (() => {}) as unknown as typeof clearInterval
    });

    await coordinator.trigger();
    expect(ensureCommunitySignals).toHaveBeenCalledTimes(1);
    expect(ensureCommunitySignals).toHaveBeenCalledWith({
      site: "bilibili",
      videoId: clip.bvid,
      cid: clip.cid,
      durationSeconds: clip.videoDuration,
      includeComments: true,
      includeDanmaku: true,
      refresh: false
    });
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    const firstKey = coordinator.getSnapshot().generatedFor;
    expect(firstKey).toContain("_cm1_dm1");
    const firstCall = runOverviewAnalysis.mock.calls[0]?.[0];
    expect(firstCall?.context?.summaryIncludeDanmaku).toBe(true);
    expect(firstCall?.context?.danmakuStatus).toBe("present");

    includeDanmaku = true;
    expect(coordinator.getPhase()).toBe("ready");
    await coordinator.trigger();
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(coordinator.getSnapshot().generatedFor).toBe(firstKey);

    clip.site = "youtube";
    clip.bvid = "yt_abc12345678";
    clip.cid = "yt_abc12345678";
    clip.danmakuDigest = null;
    clip.danmakuStatus = "empty";
    await coordinator.trigger();
    expect(ensureCommunitySignals).toHaveBeenCalledTimes(2);
    expect(ensureCommunitySignals).toHaveBeenNthCalledWith(2, {
      site: "youtube",
      videoId: clip.bvid,
      cid: clip.cid,
      durationSeconds: clip.videoDuration,
      includeComments: true,
      includeDanmaku: false,
      refresh: false
    });
    const thirdKey = coordinator.getSnapshot().generatedFor;
    expect(thirdKey).toContain("_cm1");
    expect(thirdKey).not.toContain("_dm1");
  });

  it("includeComments 在 forceRefresh 或热评状态非 present 时重抓，并向 AI 传递去前缀后的原始错误", async () => {
    const clip = {
      ...seedClip(),
      site: "bilibili" as const,
      hotComments: [{ uname: "观众A", like: 10, message: "已有热评" }] as {
        uname: string;
        like: number;
        message: string;
        isAuthor?: boolean;
      }[],
      hotCommentsStatus: "present" as "present" | "empty" | "fetch_failed",
      hotCommentsNotice: "",
      danmakuDigest: null,
      danmakuStatus: "fetch_failed" as "present" | "empty" | "fetch_failed",
      danmakuNotice: "弹幕获取失败（HTTP 412）"
    };
    const runOverviewAnalysis = vi.fn(async (_args: RunArgs) => SAMPLE_ANALYSIS);
    const ensureCommunitySignals = vi.fn(async (opts: { includeComments: boolean }) => {
      if (!opts.includeComments) return;
      clip.hotComments = [{ uname: "UP主", like: 99, message: "刷新后热评", isAuthor: true }];
      clip.hotCommentsStatus = "present";
      clip.hotCommentsNotice = "";
    });
    const coordinator = createOverviewCoordinator({
      getClip: () => clip,
      getOverviewConfig: () => ({
        autoGenerate: true,
        summaryMode: "fast",
        sections: { summary: true, chapters: true },
        includeComments: true,
        includeDanmaku: true
      }),
      ensureCommunitySignals,
      isReadingViewOpen: () => true,
      resolveProvider: async () => PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: async () => null
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: () => {},
      now: () => 0,
      setInterval: (() => 1) as unknown as typeof setInterval,
      clearInterval: (() => {}) as unknown as typeof clearInterval
    });

    await coordinator.trigger();
    expect(ensureCommunitySignals).toHaveBeenCalledTimes(1);
    expect(ensureCommunitySignals).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        includeComments: false,
        includeDanmaku: true,
        refresh: false
      })
    );
    expect(runOverviewAnalysis.mock.calls[0]?.[0]?.context?.danmakuError).toBe("HTTP 412");

    await coordinator.trigger({ manual: true, forceRefresh: true });
    expect(ensureCommunitySignals).toHaveBeenCalledTimes(2);
    expect(ensureCommunitySignals).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        includeComments: true,
        includeDanmaku: true,
        refresh: true
      })
    );

    clip.hotCommentsStatus = "fetch_failed";
    clip.hotCommentsNotice = "评论区获取失败（HTTP 429）";
    coordinator.reset();
    ensureCommunitySignals.mockImplementationOnce(async () => {});
    await coordinator.trigger({ manual: true });
    expect(ensureCommunitySignals).toHaveBeenCalledTimes(3);
    expect(ensureCommunitySignals).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({
        includeComments: true,
        includeDanmaku: true,
        refresh: false
      })
    );
    expect(runOverviewAnalysis.mock.calls[2]?.[0]?.context?.hotCommentsError).toBe("HTTP 429");
  });

  it("优先走统一 ensureCommunitySignals 回调，按站点能力恒定拉取不受对话开关门控", async () => {
    const clip = {
      ...seedClip(),
      site: "bilibili" as const,
      authorMid: "42"
    };
    const runOverviewAnalysis = vi.fn(async (_args: RunArgs) => SAMPLE_ANALYSIS);
    const ensureCommunitySignals = vi.fn(async () => {});
    const coordinator = createOverviewCoordinator({
      getClip: () => clip,
      getOverviewConfig: () => ({
        autoGenerate: true,
        summaryMode: "fast",
        sections: { summary: true, chapters: true },
        includeComments: false,
        includeDanmaku: false
      }),
      ensureCommunitySignals,
      isReadingViewOpen: () => true,
      resolveProvider: async () => PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: async () => null
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: () => {},
      now: () => 0,
      setInterval: (() => 1) as unknown as typeof setInterval,
      clearInterval: (() => {}) as unknown as typeof clearInterval
    });

    await coordinator.trigger();
    expect(ensureCommunitySignals).toHaveBeenCalledTimes(1);
    expect(ensureCommunitySignals).toHaveBeenNthCalledWith(1, {
      site: "bilibili",
      videoId: clip.bvid,
      cid: clip.cid,
      durationSeconds: clip.videoDuration,
      authorMid: "42",
      includeComments: true,
      includeDanmaku: true,
      refresh: false
    });

    await coordinator.trigger({ manual: true, forceRefresh: true });
    expect(ensureCommunitySignals).toHaveBeenCalledTimes(2);
    expect(ensureCommunitySignals).toHaveBeenNthCalledWith(2, {
      site: "bilibili",
      videoId: clip.bvid,
      cid: clip.cid,
      durationSeconds: clip.videoDuration,
      authorMid: "42",
      includeComments: true,
      includeDanmaku: true,
      refresh: true
    });
  });

  it("按需转写收口：被动打开无字幕视频不触发 ASR，显式点击生成（含抓取中点击）自动转写并续跑概览，manual 策略不触发生成", async () => {
    const clip = {
      ...seedClip(),
      subtitleBody: [] as SubtitleBodyItem[],
      subtitleFetchState: "empty" as "idle" | "loading" | "empty" | "ready",
      noSubtitleReason: "asr-disabled" as "asr-disabled" | null
    };
    const runOverviewAnalysis = vi.fn(async (_args: RunArgs) => SAMPLE_ANALYSIS);
    const ensureOnDemandAsr = vi.fn<NonNullable<CreateOverviewCoordinatorDeps["ensureOnDemandAsr"]>>(async () => {
      clip.subtitleBody = [...BODY];
      clip.subtitleFetchState = "ready";
      clip.noSubtitleReason = null;
      return { ok: true, status: "transcribed" };
    });
    const coordinator = createOverviewCoordinator({
      getClip: () => clip,
      ensureOnDemandAsr,
      isReadingViewOpen: () => true,
      resolveProvider: async () => PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: async () => null
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: () => {},
      now: () => 0,
      setInterval: (() => 1) as unknown as typeof setInterval,
      clearInterval: (() => {}) as unknown as typeof clearInterval
    });

    await coordinator.trigger({ manual: false });
    expect(ensureOnDemandAsr).not.toHaveBeenCalled();
    expect(runOverviewAnalysis).not.toHaveBeenCalled();
    expect(coordinator.getPhase()).toBe("empty");

    await coordinator.trigger({ manual: true });
    expect(ensureOnDemandAsr).toHaveBeenCalledTimes(1);
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(1);
    expect(coordinator.getPhase()).toBe("ready");

    clip.bvid = "BV1cold000001";
    clip.cid = "2001";
    clip.subtitleBody = [];
    clip.subtitleFetchState = "loading";
    clip.noSubtitleReason = null;
    await coordinator.trigger({ manual: true });
    expect(ensureOnDemandAsr).toHaveBeenCalledTimes(1);
    expect(coordinator.getSnapshot()).toMatchObject({ phase: "empty", pendingManualOverview: true });

    clip.subtitleFetchState = "empty";
    clip.noSubtitleReason = "asr-disabled";
    await coordinator.trigger();
    expect(ensureOnDemandAsr).toHaveBeenCalledTimes(2);
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(2);
    expect(coordinator.getPhase()).toBe("ready");

    clip.bvid = "BV1manual0002";
    clip.cid = "2002";
    clip.subtitleBody = [];
    clip.subtitleFetchState = "empty";
    clip.noSubtitleReason = "asr-disabled";
    ensureOnDemandAsr.mockResolvedValueOnce({
      ok: false as const,
      status: "manual-only" as const,
      reason: "asr-disabled" as const
    });
    await coordinator.trigger({ manual: true });
    expect(ensureOnDemandAsr).toHaveBeenCalledTimes(3);
    expect(runOverviewAnalysis).toHaveBeenCalledTimes(2);
    expect(coordinator.getPhase()).toBe("empty");
  });

  it("按需转写进行中调用 cancel() 后，即使转写后续完成也不自动拉起已取消的概览生成", async () => {
    const clip = {
      ...seedClip(),
      subtitleBody: [] as SubtitleBodyItem[],
      subtitleFetchState: "empty" as "empty" | "ready",
      noSubtitleReason: "asr-disabled" as "asr-disabled" | null
    };
    const asrDeferred = deferred<{ ok: true; status: "transcribed" }>();
    const runOverviewAnalysis = vi.fn(async (_args: RunArgs) => SAMPLE_ANALYSIS);
    const ensureOnDemandAsr = vi.fn<NonNullable<CreateOverviewCoordinatorDeps["ensureOnDemandAsr"]>>(
      () => asrDeferred.promise
    );
    const coordinator = createOverviewCoordinator({
      getClip: () => clip,
      ensureOnDemandAsr,
      isReadingViewOpen: () => true,
      resolveProvider: async () => PROVIDER,
      loadAnalysis: async () =>
        ({
          runOverviewAnalysis,
          loadCachedOverviewAnalysis: async () => null
        }) as unknown as typeof import("../../apps/extension/src/ai/analysis.js"),
      confirm: async () => true,
      registerUiActions: () => {},
      now: () => 0,
      setInterval: (() => 1) as unknown as typeof setInterval,
      clearInterval: (() => {}) as unknown as typeof clearInterval
    });

    const pending = coordinator.trigger({ manual: true });
    await vi.waitFor(() => expect(ensureOnDemandAsr).toHaveBeenCalledTimes(1));
    expect(coordinator.getSnapshot()).toMatchObject({ phase: "empty", pendingManualOverview: true });

    coordinator.cancel();
    const cancelledSnapshot = coordinator.getSnapshot();
    expect(cancelledSnapshot.phase).toBe("empty");
    expect("pendingManualOverview" in cancelledSnapshot ? cancelledSnapshot.pendingManualOverview : undefined).toBeUndefined();

    clip.subtitleBody = [...BODY];
    clip.subtitleFetchState = "ready";
    clip.noSubtitleReason = null;
    asrDeferred.resolve({ ok: true, status: "transcribed" });
    await pending;

    expect(runOverviewAnalysis).not.toHaveBeenCalled();
    expect(coordinator.getPhase()).toBe("idle");
  });
});
