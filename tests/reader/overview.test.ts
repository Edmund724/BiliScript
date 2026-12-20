import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountPlayerChain, mountReaderSkeleton } from "../helpers/reader-skeleton.js";
import type { OverviewAnalysis } from "../../apps/extension/src/ai/analysis.js";
import { getAsrFailureNotice } from "@biliscript/core/settings/asr-failure-notice";
import { makeStaleRunError } from "@biliscript/core/shared/error-helpers";
import type { TestState } from "./reader-test-env.d.ts";

const { loadAsrTrackMock } = vi.hoisted(() => ({
  loadAsrTrackMock: vi.fn(
    async (_options?: { runId: number; allowTranscribe?: boolean }) =>
      "done" as "done" | "skip" | "empty" | "error"
  )
}));

vi.mock("../../apps/extension/src/asr/active-fallback.js", () => ({
  loadActiveAsrFallback: vi.fn(async () => ({
    loadAsrTrack: loadAsrTrackMock,
    maybeRunAsrFallback: vi.fn(async () => "skip" as const),
    hasActiveAsrTranscribe: vi.fn(() => false),
    awaitActiveAsrTranscribe: vi.fn(async () => {}),
    cancelActiveAsrTranscribe: vi.fn(() => false)
  }))
}));

vi.mock("../../apps/extension/src/ai/analysis.js", async (importActual) => {
  const actual = await importActual<typeof import("../../apps/extension/src/ai/analysis.js")>();
  return { ...actual, runOverviewAnalysis: vi.fn(), loadCachedOverviewAnalysis: vi.fn(async () => null) };
});

vi.mock("../../apps/extension/src/subtitle/fetcher.js", async (importActual) => {
  const actual = await importActual<typeof import("../../apps/extension/src/subtitle/fetcher.js")>();
  return {
    ...actual,
    ensureSiteCommunitySignals: vi.fn(async () => ({
      hotComments: { comments: [], status: "empty" as const },
      danmaku: { digest: null, status: "empty" as const }
    }))
  };
});

vi.mock("../../apps/extension/src/subtitle/lazy.js", async (importActual) => {
  const actual = await importActual<typeof import("../../apps/extension/src/subtitle/lazy.js")>();
  return {
    ...actual,
    ensureSummarizeChain: vi.fn(async () => ({
      loadAsrSubtitle: vi.fn(async () => {}),
      refreshClip: vi.fn(async () => {})
    }))
  };
});

let state: TestState;
let transitionReaderShell: typeof import("@biliscript/reader/state/page-state").transitionReaderShell;
let reader: typeof import("../../apps/extension/src/reader/index.js");
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let statusBus: typeof import("@biliscript/core/shared/subtitle-status-bus");
let runOverviewMock: Mock;
let loadCachedOverviewMock: Mock;

interface ChromeStub {
  runtime: { sendMessage: Mock };
  storage: { local: { get: Mock; set: Mock; remove: Mock } };
}

function chromeStub(): ChromeStub {
  return globalThis.chrome as unknown as ChromeStub;
}

async function loadModules() {
  setLocationUrl(READER_MODE_URL);
  statusBus = await import("@biliscript/core/shared/subtitle-status-bus");
  const stateMod = await import("@biliscript/reader/state/page-state");
  state = stateMod.state as TestState;
  transitionReaderShell = stateMod.transitionReaderShell;
  reader = await import("../../apps/extension/src/reader/index.js");
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  const analysis = await import("../../apps/extension/src/ai/analysis.js");
  runOverviewMock = vi.mocked(analysis.runOverviewAnalysis);
  loadCachedOverviewMock = vi.mocked(analysis.loadCachedOverviewAnalysis);
}

function stubRuntimeMessages(extra?: (message: Record<string, unknown>) => unknown | undefined) {
  chromeStub().runtime.sendMessage.mockImplementation((message: Record<string, unknown>, callback?: (resp: unknown) => void) => {
    const respond = (resp: unknown) => {
      callback?.(resp);
      return undefined;
    };
    if (extra) {
      const overridden = extra(message);
      if (overridden !== undefined) {
        return respond(overridden);
      }
    }
    switch (message?.type) {
      case "resolve-ai-provider":
        return respond({
          ok: true,
          provider: [{ id: "prov-1", presetId: "custom", name: "测试平台", baseUrl: "https://api.test/v1", model: "test-model", enabled: true, hasSavedKey: true }][0],
          apiKey: "sk-test"
        });
      default:
        return respond({ ok: true });
    }
  });
}

const SAMPLE_ANALYSIS: OverviewAnalysis = {
  summary: "这支视频介绍测试的常见误区，并说明如何用有效反馈改进代码。",
  chapters: [
    { from: 0, to: 120, title: "开场", summary: "为什么测试难写" },
    { from: 120, to: 300, title: "误区一", summary: " mocking 一切" }
  ],
  quotes: [
    { from: 125, content: "测试不是目的，而是反馈。" }
  ]
};

function overviewBody(): HTMLElement {
  return document.getElementById(ids.readingOverviewBody) as HTMLElement;
}

function overviewText(): string {
  return overviewBody().textContent || "";
}

function bindOverviewDelegation() {
  overviewBody().addEventListener("click", (event) => {
    reader.onReadingOverviewClick(event as MouseEvent);
  });
}

function seedClip({ chapters = [] as unknown[] } = {}) {
  state.clip.bvid = "BV1test000000";
  state.clip.cid = "1000";
  state.clip.title = "测试视频";
  state.clip.author = "作者";
  state.clip.description = "视频简介";
  state.clip.videoDuration = 300;
  state.clip.selectedSubtitleId = "sub-1";
  state.clip.selectedSubtitleUrl = "https://subtitle.test/1";
  state.clip.selectedSubtitleLang = "中文（自动）";
  state.clip.subtitleBody = [
    { from: 0, to: 10, content: "大家好" },
    { from: 10, to: 300, content: "今天讲测试" }
  ];
  state.clip.chapters = chapters as TestState["clip"]["chapters"];
  transitionReaderShell("open");
}

beforeEach(async () => {
  resetModuleState();
  loadAsrTrackMock.mockReset();
  loadAsrTrackMock.mockResolvedValue("done");
  document.body.innerHTML = "";
  await loadModules();
  mountReaderSkeleton(ids);
  mountPlayerChain();
  chromeStub().storage.local.get.mockImplementation(async () => ({}));
  stubRuntimeMessages();
});

afterEach(() => {
  document.body.innerHTML = "";
  statusBus.publishSubtitleStatusPhase("idle");
  vi.restoreAllMocks();
});

describe("概览状态机与触发", () => {  it("无字幕：不触发生成，展示诚实空态（转写中给出预期文案）", async () => {
    seedClip();
    state.clip.subtitleBody = [];

    await reader.triggerReaderOverviewGeneration();

    expect(runOverviewMock).not.toHaveBeenCalled();
    expect(overviewText()).toContain("该视频没有可用字幕");

    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    reader.renderReadingOverview();
    expect(overviewText()).toContain("概览等字幕就绪后自动生成");
  });

  it("无字幕且字幕抓取中：loading 预期态文案，不误显「该视频没有可用字幕」", async () => {
    seedClip();
    state.clip.subtitleBody = [];
    state.clip.subtitleFetchState = "loading";

    await reader.triggerReaderOverviewGeneration();

    expect(runOverviewMock).not.toHaveBeenCalled();
    expect(overviewText()).toContain("字幕抓取中");
    expect(overviewText()).not.toContain("该视频没有可用字幕");
  });

  it("无字幕且已归因（noSubtitleReason）：空态跟着原因走（标题=病因、正文=补救），不带详情行", async () => {
    seedClip();
    state.clip.subtitleBody = [];
    state.clip.subtitleFetchState = "empty";
    state.clip.noSubtitleReason = "asr-auth";
    state.clip.noSubtitleDetail = "（错误详情：HTTP 401: invalid token）";

    await reader.triggerReaderOverviewGeneration();

    expect(runOverviewMock).not.toHaveBeenCalled();
    const notice = getAsrFailureNotice("asr-auth");
    const text = overviewText();
    expect(text).toContain(notice.cause.replace(/。+$/, ""));
    expect(text).toContain(notice.remedyText);
    expect(text).not.toContain("该视频没有可用字幕");
    expect(text).not.toContain("错误详情");
  });

  it("无字幕且原因为 null：维持通用兜底空态", async () => {
    seedClip();
    state.clip.subtitleBody = [];
    state.clip.subtitleFetchState = "empty";
    state.clip.noSubtitleReason = null;

    await reader.triggerReaderOverviewGeneration();

    expect(overviewText()).toContain("该视频没有可用字幕");
  });

  it("idle 触发 → 生成 → ready 渲染：章节/金句 + 上下文与 provider 入参正确", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);

    await reader.triggerReaderOverviewGeneration();

    expect(runOverviewMock).toHaveBeenCalledTimes(1);
    const args = runOverviewMock.mock.calls[0][0] as {
      provider: { apiKey?: string; baseUrl?: string; model?: string; presetId?: string };
      context: Record<string, unknown>;
      forceRefresh?: boolean;
      thinkingLevel?: string;
    };
    expect(args.provider).toEqual({ baseUrl: "https://api.test/v1", apiKey: "sk-test", model: "test-model", presetId: "custom" });
    expect(args.forceRefresh).toBe(false);
    expect(args.thinkingLevel).toBe("off");
    expect(args.context.bvid).toBe("BV1test000000");
    expect(args.context.selectedSubtitleId).toBe("sub-1");
    expect(Array.isArray(args.context.subtitleBody)).toBe(true);

    const text = overviewText();
    expect(text).toContain("开场");
    expect(text).toContain("为什么测试难写");
    expect(text).toContain("测试不是目的，而是反馈。");
    expect(overviewBody().querySelectorAll(".biliscript-reading-ov-chapter").length).toBe(2);
    expect(overviewBody().querySelectorAll(".biliscript-reading-ov-quote").length).toBe(1);
  });

  it("热评拉取失败：ready 产物上方挂概览自己的提示条（反馈归位概览 tab，不写全局状态行）", async () => {
    seedClip();
    state.settings.summaryIncludeComments = true;
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);

    await reader.triggerReaderOverviewGeneration();
    state.clip.hotCommentsNotice = "评论区获取失败（B 站风控校验失败（-352），拿不到热评目录）";
    reader.renderReadingOverview();

    const strip = overviewBody().querySelector(".biliscript-reading-ov-strip") as HTMLElement;
    expect(strip).not.toBeNull();
    expect(strip.classList.contains("is-generating")).toBe(false);
    expect(strip.classList.contains("is-error")).toBe(false);
    expect(strip.textContent).toContain("评论区获取失败");
    expect(strip.textContent).toContain("-352");
    expect(overviewText()).toContain("开场");

    state.settings.summaryIncludeComments = false;
    reader.renderReadingOverview();
    expect(overviewBody().querySelector(".biliscript-reading-ov-strip")).not.toBeNull();
  });

  it("热评提示条：字段为空（拉取成功）时 ready 产物不挂顶部提示条，文末保留重新生成入口且 Tab 导出按钮可见", async () => {
    seedClip();
    state.clip.hotCommentsNotice = "";
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);

    await reader.triggerReaderOverviewGeneration();

    const strips = overviewBody().querySelectorAll<HTMLElement>(".biliscript-reading-ov-strip");
    expect(strips.length).toBe(0);
    expect(overviewBody().querySelector(".biliscript-reading-ov-footer [data-overview-action='refresh']")).not.toBeNull();
    const exportBtn = document.getElementById(ids.readingOverviewExportBtn) as HTMLButtonElement | null;
    expect(exportBtn).not.toBeNull();
    expect(exportBtn?.hidden).toBe(false);
  });

  it("presetId 穿线：解析链带回记录的 presetId（preset 词表键），随 provider 进入概览管线", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    stubRuntimeMessages((message) => {
      if (message?.type === "resolve-ai-provider") {
        return {
          ok: true,
          provider: [{ id: "prov-1", presetId: "qwen", name: "反代百炼", baseUrl: "https://thinking-proxy.example.com/v1", model: "qwen3-max", enabled: true, hasSavedKey: true }][0],
          apiKey: "sk-test"
        };
      }
      return undefined;
    });

    await reader.triggerReaderOverviewGeneration();

    const args = runOverviewMock.mock.calls[0][0] as { provider: { presetId?: string; baseUrl?: string; model?: string } };
    expect(args.provider.presetId).toBe("qwen");
    expect(args.provider.baseUrl).toBe("https://thinking-proxy.example.com/v1");
    expect(args.provider.model).toBe("qwen3-max");
  });

  it("生成中重复触发：复用进行中 promise，管线只发起一次；落定后 ready", async () => {
    seedClip();
    let resolveRun!: (value: OverviewAnalysis) => void;
    runOverviewMock.mockImplementation(
      () => new Promise<OverviewAnalysis>((resolve) => {
        resolveRun = resolve;
      })
    );

    const first = reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));

    const second = reader.triggerReaderOverviewGeneration();
    expect(second).toBe(first);
    expect(runOverviewMock).toHaveBeenCalledTimes(1);
    expect(overviewText()).toContain("正在生成概览");

    resolveRun({ ...SAMPLE_ANALYSIS });
    await first;
    expect(overviewText()).toContain("开场");

    await reader.triggerReaderOverviewGeneration();
    expect(runOverviewMock).toHaveBeenCalledTimes(1);
  });

  it("切到新视频后旧 inflight 不复用：新视频换血重跑，旧回执按过期丢弃", async () => {
    seedClip();
    let resolveOld!: (value: OverviewAnalysis) => void;
    runOverviewMock.mockImplementation(
      () => new Promise<OverviewAnalysis>((resolve) => {
        resolveOld = resolve;
      })
    );

    const oldRun = reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));

    seedClip();
    state.clip.bvid = "BV1newvideo000";
    state.clip.cid = "2000";
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "新视频内容" }];
    runOverviewMock.mockClear();
    let resolveNew!: (value: OverviewAnalysis) => void;
    runOverviewMock.mockImplementation(
      () => new Promise<OverviewAnalysis>((resolve) => {
        resolveNew = resolve;
      })
    );

    const newRun = reader.triggerReaderOverviewGeneration();
    expect(newRun).not.toBe(oldRun);
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    expect(overviewText()).toContain("正在生成概览");

    resolveOld({
      summary: "",
      chapters: [{ from: 0, to: 120, title: "旧视频章节", summary: "" }],
      quotes: []
    });
    await oldRun;
    expect(overviewText()).toContain("正在生成概览");
    expect(overviewText()).not.toContain("旧视频章节");

    resolveNew({
      summary: "",
      chapters: [{ from: 0, to: 120, title: "新视频章节", summary: "" }],
      quotes: []
    });
    await newRun;
    expect(overviewText()).toContain("新视频章节");
  });

  it("分段进度文案（onProgress 注入）渲染进生成中状态条", async () => {
    seedClip();
    let resolveRun!: (value: OverviewAnalysis) => void;
    runOverviewMock.mockImplementation(
      (_args, deps?: { onProgress?: (notice: string) => void }) => {
        deps?.onProgress?.("正在整理第 2/3 段（67%）");
        return new Promise<OverviewAnalysis>((resolve) => {
          resolveRun = resolve;
        });
      }
    );

    const run = reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(overviewText()).toContain("正在整理第 2/3 段（67%）"));

    resolveRun({ ...SAMPLE_ANALYSIS });
    await run;
    expect(overviewText()).toContain("开场");
  });

  it("生成中状态条单槽：文案全面板只出现一次，未收到进度前回落「正在生成概览…」", async () => {
    seedClip();
    let resolveRun!: (value: OverviewAnalysis) => void;
    let notify!: (notice: string) => void;
    runOverviewMock.mockImplementation(
      (_args, deps?: { onProgress?: (notice: string) => void }) => {
        notify = (notice) => deps?.onProgress?.(notice);
        return new Promise<OverviewAnalysis>((resolve) => {
          resolveRun = resolve;
        });
      }
    );

    const run = reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));

    const occurrences = () => overviewText().split("正在生成概览").length - 1;
    expect(overviewText()).toContain("正在生成概览…");
    expect(occurrences()).toBe(1);
    expect(overviewBody().querySelector(".biliscript-reading-placeholder-title")).toBeNull();
    expect(overviewBody().querySelector(".biliscript-reading-placeholder.is-generating")).not.toBeNull();

    notify("正在生成概览…（已接收 1195 字）");
    expect(overviewText()).toContain("正在生成概览…（已接收 1195 字）");
    expect(occurrences()).toBe(1);

    resolveRun({ ...SAMPLE_ANALYSIS });
    await run;
  });

  it("AI 分章不标装饰胶囊，原生章节显示克制的次级来源元信息", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    await reader.triggerReaderOverviewGeneration();
    expect(overviewText()).not.toContain("AI 生成");
    expect(overviewText()).not.toContain("AI 精选");
    expect(overviewBody().querySelector(".biliscript-reading-ov-badge")).toBeNull();

    seedClip({ chapters: [{ title: "自带章节", from: 0 }] });
    runOverviewMock.mockClear();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    await reader.triggerReaderOverviewGeneration();
    expect(runOverviewMock).toHaveBeenCalledTimes(1);
    const chapterMeta = overviewBody().querySelector('[data-overview-chapter-source="native"]');
    expect(chapterMeta?.classList.contains("biliscript-reading-ov-meta")).toBe(true);
    expect(chapterMeta?.textContent).toBe("视频分段");
  });

  it("partial：失败区间标记条 + 重试失败区间按钮（forceRefresh 重跑）", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue({
      ...SAMPLE_ANALYSIS,
      failedRanges: [{ from: 120, to: 300 }]
    });

    await reader.triggerReaderOverviewGeneration();
    expect(overviewText()).toContain("1 个分段生成失败");
    expect(overviewText()).toContain("开场");

    runOverviewMock.mockClear();
    runOverviewMock.mockResolvedValue({ ...SAMPLE_ANALYSIS });
    const retryBtn = overviewBody().querySelector<HTMLButtonElement>("button[data-overview-action='retry-failed']");
    expect(retryBtn).not.toBe(null);
    bindOverviewDelegation();
    retryBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    expect((runOverviewMock.mock.calls[0][0] as { forceRefresh?: boolean }).forceRefresh).toBe(true);
    await vi.waitFor(() => expect(overviewText()).not.toContain("个分段生成失败"));
  });

  it("简介缺失：章节与金句照常展示，复用 partial 重试入口补简介", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue({
      ...SAMPLE_ANALYSIS,
      summary: "",
      summaryFailed: true
    });

    await reader.triggerReaderOverviewGeneration();
    expect(overviewText()).toContain("简介暂未生成");
    expect(overviewText()).toContain("全片简介未生成");
    expect(overviewText()).toContain("开场");
    expect(overviewText()).toContain("测试不是目的，而是反馈。");

    runOverviewMock.mockClear();
    runOverviewMock.mockResolvedValue({ ...SAMPLE_ANALYSIS });
    const retry = overviewBody().querySelector<HTMLButtonElement>("button[data-overview-action='retry-failed']");
    expect(retry?.textContent).toBe("重试简介");
    bindOverviewDelegation();
    retry!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(overviewText()).toContain(SAMPLE_ANALYSIS.summary));
    expect(overviewText()).not.toContain("简介暂未生成");
  });

  it("error：错误条带原因 + 重试按钮；error 态切 tab 不自动重跑", async () => {
    seedClip();
    runOverviewMock.mockRejectedValue(new Error("模型请求失败"));

    await reader.triggerReaderOverviewGeneration();
    expect(overviewText()).toContain("概览生成失败");
    expect(overviewText()).toContain("模型请求失败");

    reader.ensureReaderOverviewTab();
    await Promise.resolve();
    expect(runOverviewMock).toHaveBeenCalledTimes(1);

    runOverviewMock.mockClear();
    runOverviewMock.mockResolvedValue({ ...SAMPLE_ANALYSIS });
    const retryBtn = overviewBody().querySelector<HTMLButtonElement>("button[data-overview-action='retry']");
    expect(retryBtn).not.toBe(null);
    bindOverviewDelegation();
    retryBtn!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    expect((runOverviewMock.mock.calls[0][0] as { forceRefresh?: boolean }).forceRefresh).toBe(true);
    await vi.waitFor(() => expect(overviewText()).toContain("开场"));
  });

  it("provider 解析失败（未配置 AI 平台）落入 error 态并如实展示", async () => {
    seedClip();
    chromeStub().runtime.sendMessage.mockImplementation((message: Record<string, unknown>, callback?: (resp: unknown) => void) => {
      if (message?.type === "resolve-ai-provider") {
        callback?.({ ok: false, error: "还没有配置 AI 平台，请先在插件设置中添加并启用。" });
        return undefined;
      }
      callback?.({ ok: true });
      return undefined;
    });

    await reader.triggerReaderOverviewGeneration();

    expect(runOverviewMock).not.toHaveBeenCalled();
    expect(overviewText()).toContain("概览生成失败");
    expect(overviewText()).toContain("还没有配置 AI 平台");
  });
});

describe("章节与金句分区渲染（自带章节 / AI 分章 / 无章节）", () => {
  const GROUPED_ANALYSIS: OverviewAnalysis = {
    summary: "全片简介。",
    chapters: [
      { from: 100, to: 200, title: "章一", summary: "前半段" },
      { from: 200, to: 300, title: "章二", summary: "后半段" }
    ],
    quotes: [
      { from: 30, content: "开篇点题的金句" },
      { from: 120, content: "章一里的原话金句" },
      { from: 250, content: "章二里的原话金句" }
    ]
  };

  function quoteCard(seconds: number): HTMLElement | null {
    return overviewBody().querySelector<HTMLElement>(`.biliscript-reading-ov-quote[data-seconds='${seconds}']`);
  }

  function assertSectionsSplit(): void {
    const sections = Array.from(overviewBody().querySelectorAll(".biliscript-reading-ov-section"));
    expect(sections.length).toBe(3);
    const [summarySection, chapterSection, quoteSection] = sections;
    expect(summarySection.querySelector(".biliscript-reading-ov-h")).toBeNull();
    expect(summarySection.textContent).toContain("全片简介");
    expect(chapterSection.querySelector(".biliscript-reading-ov-h")?.textContent).toContain("章节");
    expect(quoteSection.querySelector(".biliscript-reading-ov-h")?.textContent).toContain("金句");
    expect(chapterSection.querySelectorAll(".biliscript-reading-ov-quote").length).toBe(0);
    expect(quoteSection.querySelectorAll(".biliscript-reading-ov-chapter").length).toBe(0);
  }

  it("自带章节视频：章节与金句分区呈现，时间戳与原话保真", async () => {
    seedClip({ chapters: [{ from: 100, title: "章一" }, { from: 200, title: "章二" }] });
    runOverviewMock.mockResolvedValue(GROUPED_ANALYSIS);

    await reader.triggerReaderOverviewGeneration();

    assertSectionsSplit();
    expect(quoteCard(30)?.textContent).toContain("开篇点题的金句");
    expect(quoteCard(120)?.textContent).toContain("章一里的原话金句");
    expect(quoteCard(250)?.textContent).toContain("章二里的原话金句");
    const text = overviewText();
    expect(text.indexOf("章一里的原话金句")).toBeLessThan(text.indexOf("章二里的原话金句"));
  });

  it("AI 分章视频：章节与金句同样分区且不渲染装饰胶囊", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue(GROUPED_ANALYSIS);

    await reader.triggerReaderOverviewGeneration();

    assertSectionsSplit();
    expect(overviewText()).not.toContain("AI 生成");
    expect(overviewText()).not.toContain("AI 精选");
  });

  it("orphan 金句（早于第一章）：按 from 平铺进金句 section，不丢弃", async () => {
    seedClip({ chapters: [{ from: 100, title: "章一" }] });
    runOverviewMock.mockResolvedValue({
      summary: "全片简介。",
      chapters: [{ from: 100, to: 300, title: "章一", summary: "" }],
      quotes: [
        { from: 30, content: "开篇点题的金句" },
        { from: 150, content: "章一里的原话金句" }
      ]
    });

    await reader.triggerReaderOverviewGeneration();

    assertSectionsSplit();
    const quotes = Array.from(overviewBody().querySelectorAll<HTMLElement>(".biliscript-reading-ov-quote"));
    expect(quotes.map((node) => node.dataset.seconds)).toEqual(["30", "150"]);
  });

  it("无章节视频：维持平铺——章节空态 + 独立金句 section（无装饰胶囊）", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue({
      chapters: [],
      quotes: [
        { from: 125, content: "平铺金句甲" },
        { from: 200, content: "平铺金句乙" }
      ]
    });

    await reader.triggerReaderOverviewGeneration();

    expect(overviewText()).toContain("没有可用的章节");
    const headings = Array.from(overviewBody().querySelectorAll(".biliscript-reading-ov-h")).map((node) => node.textContent?.trim() || "");
    expect(headings).toContain("金句");
    expect(overviewText()).not.toContain("AI 精选");
    const quotes = Array.from(overviewBody().querySelectorAll<HTMLElement>(".biliscript-reading-ov-quote"));
    expect(quotes.map((node) => node.dataset.seconds)).toEqual(["125", "200"]);
  });

  it("有章节但金句为空：章节照常呈现，金句空态不丢", async () => {
    seedClip({ chapters: [{ from: 100, title: "章一" }] });
    runOverviewMock.mockResolvedValue({
      chapters: [{ from: 100, to: 300, title: "章一", summary: "" }],
      quotes: []
    });

    await reader.triggerReaderOverviewGeneration();

    expect(overviewText()).toContain("章一");
    expect(overviewBody().querySelectorAll(".biliscript-reading-ov-quote").length).toBe(0);
    expect(overviewText()).toContain("没有可用的金句");
  });

  it("目录来源章节只留标题（summary 空串）：不渲染简介区块，金句照常", async () => {
    seedClip({ chapters: [{ from: 100, title: "章一" }] });
    runOverviewMock.mockResolvedValue({
      chapters: [
        { from: 100, to: 300, title: "评论区开场", summary: "" },
        { from: 300, to: 600, title: "评论区正题", summary: "" }
      ],
      quotes: [{ from: 150, content: "金句照常渲染" }]
    });

    await reader.triggerReaderOverviewGeneration();

    expect(overviewText()).toContain("评论区开场");
    expect(overviewText()).toContain("评论区正题");
    expect(overviewBody().querySelectorAll(".biliscript-reading-ov-chapter-desc").length).toBe(0);
    expect(overviewBody().querySelectorAll(".biliscript-reading-ov-quote").length).toBe(1);
  });
});

describe("章节完整标题渲染", () => {
  function chapterTitleTexts(): string[] {
    return Array.from(overviewBody().querySelectorAll(".biliscript-reading-ov-chapter-title")).map(
      (node) => node.textContent || ""
    );
  }

  it("时间轴标题含分隔符也完整保留，不拆成次级说明", async () => {
    seedClip();
    state.clip.description = "00:00 环境准备：安装与配置\n03:00 常见问题——答疑";
    runOverviewMock.mockResolvedValue({
      summary: "全片简介。",
      chapters: [
        { from: 0, to: 180, title: "环境准备：安装与配置", summary: "" },
        { from: 180, to: 300, title: "常见问题——答疑", summary: "" }
      ],
      quotes: []
    });

    await reader.triggerReaderOverviewGeneration();

    expect(chapterTitleTexts()).toEqual(["环境准备：安装与配置", "常见问题——答疑"]);
    expect(overviewBody().querySelectorAll(".biliscript-reading-ov-chapter-subtitle").length).toBe(0);
  });

  it("完整标题经安全转义，不产生注入元素", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue({
      summary: "全片简介。",
      chapters: [{ from: 0, to: 300, title: "主线<img>：细节&", summary: "" }],
      quotes: []
    });

    await reader.triggerReaderOverviewGeneration();

    expect(chapterTitleTexts()).toEqual(["主线<img>：细节&"]);
    expect(overviewBody().querySelectorAll(".biliscript-reading-ov-chapter img").length).toBe(0);
  });
});

describe("概览点击 seek（章节/金句跳播）与金句复制", () => {
  beforeEach(async () => {
    seedClip();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    await reader.triggerReaderOverviewGeneration();
    bindOverviewDelegation();
  });

  it("点击章节正文保持当前播放位置，点击章节跳播按钮才播放对应片段", () => {
    const video = document.querySelector("video") as HTMLVideoElement;
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];

    const chapter = overviewBody().querySelector<HTMLElement>(".biliscript-reading-ov-chapter[data-seconds='120']")!;
    chapter.querySelector<HTMLElement>(".biliscript-reading-ov-chapter-desc")!.click();
    expect(video.currentTime).toBe(0);
    expect(video.play).not.toHaveBeenCalled();

    chapter.querySelector<HTMLButtonElement>(".biliscript-reading-ov-chapter-seek")!.click();

    expect(video.currentTime).toBe(120);
    expect(video.play).toHaveBeenCalledTimes(1);
  });

  it("点击金句：右下角时间戳整卡可点，跳到金句时间", () => {
    const video = document.querySelector("video") as HTMLVideoElement;
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];

    const quote = overviewBody().querySelector<HTMLElement>(".biliscript-reading-ov-quote")!;
    quote.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(video.currentTime).toBe(125);
  });

  it("点击 Copy：剪贴板写入金句文本（含时间戳），反馈「金句已复制到剪贴板」；不触发跳播", async () => {
    const video = document.querySelector("video") as HTMLVideoElement;
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];
    const clipboardWriteText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: clipboardWriteText },
      configurable: true
    });

    const copyBtn = overviewBody().querySelector<HTMLElement>("[data-overview-action='copy-quote']")!;
    copyBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(clipboardWriteText).toHaveBeenCalledTimes(1));
    const copied = String(clipboardWriteText.mock.calls[0][0]);
    expect(copied).toContain("测试不是目的，而是反馈。");
    expect(copied).toMatch(/\d{1,2}:\d{2}/);
    expect(copyBtn.classList.contains("is-copied")).toBe(true);
    expect(copyBtn.closest(".biliscript-reading-ov-quote")!.classList.contains("is-copy-sweeping")).toBe(true);
    expect(video.currentTime).toBe(0);
    expect(video.play).not.toHaveBeenCalled();
  });

  it("点击 Copy 失败（剪贴板拒绝写入）：按钮闪现「复制失败」", async () => {
    const clipboardWriteText = vi.fn(async () => {
      throw new Error("denied");
    });
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: clipboardWriteText },
      configurable: true
    });

    const copyBtn = overviewBody().querySelector<HTMLElement>("[data-overview-action='copy-quote']")!;
    copyBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(copyBtn.classList.contains("is-copy-failed")).toBe(true));
    expect(copyBtn.getAttribute("aria-label")).toBe("复制失败");
  });

  it("金句卡选中文本（复制场景）时不跳转", () => {
    const video = document.querySelector("video") as HTMLVideoElement;
    const selectionSpy = vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "已选中的文字"
    } as unknown as Selection);

    const quote = overviewBody().querySelector<HTMLElement>(".biliscript-reading-ov-quote")!;
    quote.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(video.currentTime).toBe(0);
    selectionSpy.mockRestore();
  });
});

describe("概览划词防误跳与金句键盘可达性", () => {
  afterEach(async () => {
    const quoteShareModal = await import("@biliscript/reader/views/quote-share-modal");
    quoteShareModal.closeQuoteShareModal({ restoreFocus: false });
  });

  it("pointerdown 时存在文本选区、click 时已清空选区仍不跳播，下一次正常点击恢复跳播", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    await reader.triggerReaderOverviewGeneration();

    const overviewUi = await import("../../apps/extension/src/reader/overview/ui.js");
    overviewUi.bindReadingOverviewEvents();

    const video = document.querySelector("video") as HTMLVideoElement;
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];
    const seek = overviewBody().querySelector<HTMLButtonElement>(
      ".biliscript-reading-ov-chapter[data-seconds='120'] .biliscript-reading-ov-chapter-seek"
    )!;

    const selectionSpy = vi.spyOn(window, "getSelection").mockReturnValue({
      toString: () => "选中的概览文本"
    } as unknown as Selection);
    seek.dispatchEvent(new Event("pointerdown", { bubbles: true }));

    selectionSpy.mockReturnValue({
      toString: () => ""
    } as unknown as Selection);
    seek.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(video.currentTime).toBe(0);
    expect(video.play).not.toHaveBeenCalled();

    seek.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    seek.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(video.currentTime).toBe(120));
    expect(video.play).toHaveBeenCalledTimes(1);
    selectionSpy.mockRestore();
  });

  it("金句内嵌分享与复制按钮具有 tabindex=0，通过 Space / Enter 键盘触发时不跳播", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    await reader.triggerReaderOverviewGeneration();

    const overviewUi = await import("../../apps/extension/src/reader/overview/ui.js");
    const quoteShareModal = await import("@biliscript/reader/views/quote-share-modal");
    overviewUi.bindReadingOverviewEvents();

    const video = document.querySelector("video") as HTMLVideoElement;
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];

    const clipboardWriteText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: clipboardWriteText },
      configurable: true
    });

    const copyBtn = overviewBody().querySelector<HTMLElement>("[data-overview-action='copy-quote']")!;
    const shareBtn = overviewBody().querySelector<HTMLElement>("[data-overview-action='share-quote']")!;
    expect(copyBtn.getAttribute("tabindex")).toBe("0");
    expect(shareBtn.getAttribute("tabindex")).toBe("0");

    copyBtn.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(clipboardWriteText).toHaveBeenCalledTimes(1));
    expect(video.currentTime).toBe(0);
    expect(video.play).not.toHaveBeenCalled();

    shareBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(quoteShareModal.isQuoteShareModalOpen()).toBe(true));
    expect(video.currentTime).toBe(0);
    expect(video.play).not.toHaveBeenCalled();
  });
});

describe("概览 tab 切换接线（ui-renderer → ensureReaderOverviewTab）", () => {
  it("切到概览 tab：idle 自动触发生成并渲染结果", async () => {
    const uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
    uiRenderer.ensureUiReady({ forceRecreate: true });
    seedClip();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    transitionReaderShell("open");

    const tabButton = document.getElementById(ids.readingTabOverview) as HTMLButtonElement;
    tabButton.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(overviewText()).toContain("开场"));
  });

  it("换轨后旧产物退场：渲染收敛回未生成态，切 tab 按新签名重新生成", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    await reader.triggerReaderOverviewGeneration();
    expect(overviewText()).toContain("开场");

    state.clip.selectedSubtitleId = "sub-2";
    state.clip.selectedSubtitleUrl = "https://subtitle.test/2";
    reader.renderReadingOverview();
    expect(overviewText()).toContain("概览还未生成");

    runOverviewMock.mockClear();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    reader.ensureReaderOverviewTab();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(overviewText()).toContain("开场"));
  });

  it("简介出现时间轴目录后旧产物退场：分章来源从 AI 自由分章变时间轴，重新生成并标注「简介时间轴」", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    await reader.triggerReaderOverviewGeneration();
    expect(overviewText()).toContain("开场");
    expect(overviewBody().querySelector("[data-overview-chapter-source]")).toBeNull();

    state.clip.description = "视频简介\n00:00 评论区开场\n01:40 评论区正题\n02:30 评论区总结";
    state.clip.chapters = [
      { title: "评论区开场", from: 0, to: 100, source: "description" },
      { title: "评论区正题", from: 100, to: 150, source: "description" },
      { title: "评论区总结", from: 150, to: 180, source: "description" }
    ];
    reader.renderReadingOverview();
    expect(overviewText()).toContain("AI 概览未生成");
    expect(overviewText()).toContain("评论区开场");
    expect(overviewBody().querySelector("button[data-overview-action='generate']")).not.toBeNull();

    runOverviewMock.mockClear();
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);
    reader.ensureReaderOverviewTab();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(overviewText()).toContain("开场"));
    const chapterMeta = overviewBody().querySelector('[data-overview-chapter-source="description"]');
    expect(chapterMeta?.textContent).toBe("简介时间轴");
  });
});

describe("closeReadingView 清理", () => {
  it("关闭阅读视图：概览状态归位；进行中的生成不取消，落定回执不写入新会话", async () => {
    seedClip();
    let resolveRun!: (value: OverviewAnalysis) => void;
    runOverviewMock.mockImplementation(
      () => new Promise<OverviewAnalysis>((resolve) => {
        resolveRun = resolve;
      })
    );
    void reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    expect(overviewText()).toContain("正在生成概览");

    reader.closeReadingView();
    expect(state.reader.readingViewOpen).toBe(false);

    reader.renderReadingOverview();
    expect(overviewText()).toContain("概览还未生成");

    resolveRun({ ...SAMPLE_ANALYSIS });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(overviewText()).toContain("概览还未生成");

    transitionReaderShell("open");
    runOverviewMock.mockClear();
    runOverviewMock.mockResolvedValue({ ...SAMPLE_ANALYSIS });
    await reader.triggerReaderOverviewGeneration();
    expect(runOverviewMock).toHaveBeenCalledTimes(1);
    expect(overviewText()).toContain("开场");
  });
});

describe("取消生成与等待计时", () => {
  function cancelButton(): HTMLButtonElement | null {
    return overviewBody().querySelector<HTMLButtonElement>("button[data-overview-action='cancel']");
  }

  function regenerateButton(): HTMLButtonElement | null {
    return overviewBody().querySelector<HTMLButtonElement>("button[data-overview-action='retry']");
  }

  function clickButton(button: HTMLButtonElement): void {
    bindOverviewDelegation();
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  }

  function runSignal(index: number): AbortSignal | undefined {
    return (runOverviewMock.mock.calls[index]?.[0] as { signal?: AbortSignal } | undefined)?.signal;
  }

  function pendingRun(): void {
    runOverviewMock.mockImplementation(() => new Promise<OverviewAnalysis>(() => {}));
  }

  it("生成中出现「取消」：点击即中止在飞请求，状态条转「已取消」并给出「重新生成」", async () => {
    seedClip();
    pendingRun();

    void reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));

    const button = cancelButton();
    expect(button).not.toBe(null);
    expect(overviewText()).toContain("正在生成概览…");
    clickButton(button!);

    expect(runSignal(0)?.aborted).toBe(true);
    expect(overviewText()).toContain("已取消概览生成");
    expect(regenerateButton()).not.toBe(null);
  });

  it("取消后切 tab / 再 ensure 不自动重跑（cancelled 态进短路表）", async () => {
    seedClip();
    pendingRun();

    void reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    clickButton(cancelButton()!);

    reader.ensureReaderOverviewTab();
    await Promise.resolve();
    expect(runOverviewMock).toHaveBeenCalledTimes(1);
    expect(overviewText()).toContain("已取消概览生成");
  });

  it("取消后「重新生成」以 forceRefresh 重跑（绕过 cancelled 短路，换新信号）", async () => {
    seedClip();
    pendingRun();

    void reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    clickButton(cancelButton()!);
    expect(runSignal(0)?.aborted).toBe(true);

    runOverviewMock.mockClear();
    runOverviewMock.mockResolvedValue({ ...SAMPLE_ANALYSIS });
    clickButton(regenerateButton()!);

    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    expect((runOverviewMock.mock.calls[0][0] as { forceRefresh?: boolean }).forceRefresh).toBe(true);
    expect(runSignal(0)?.aborted).toBe(false);
    await vi.waitFor(() => expect(overviewText()).toContain("开场"));
    expect(cancelButton()).toBe(null);
  });

  it("取消后管线以 aborted 上浮：停在「已取消」，不落回 idle 触发自动重跑", async () => {
    seedClip();
    let rejectRun!: (reason: unknown) => void;
    runOverviewMock.mockImplementation(
      (args: { signal?: AbortSignal }) =>
        new Promise<OverviewAnalysis>((_resolve, reject) => {
          rejectRun = reject;
          args.signal?.addEventListener("abort", () => {
            reject(Object.assign(new Error("请求已中止"), { aborted: true }));
          });
        })
    );

    const run = reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    clickButton(cancelButton()!);
    rejectRun(Object.assign(new Error("请求已中止"), { aborted: true }));
    await run;

    expect(overviewText()).toContain("已取消概览生成");
    reader.ensureReaderOverviewTab();
    await Promise.resolve();
    expect(runOverviewMock).toHaveBeenCalledTimes(1);
  });

  it("closeReadingView 仍不取消在飞请求；重开同视频复用同一信号，取消键仍能取消它", async () => {
    seedClip();
    pendingRun();

    void reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    const firstSignal = runSignal(0);

    reader.closeReadingView();
    expect(firstSignal?.aborted).toBe(false);

    transitionReaderShell("open");
    void reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(2));
    expect(runSignal(1)).toBe(firstSignal);

    clickButton(cancelButton()!);
    expect(firstSignal?.aborted).toBe(true);
    expect(overviewText()).toContain("已取消概览生成");
  });
});

describe("重试/取消/失败期间的上一轮产物保留", () => {
  function chapterTitles(): string[] {
    return Array.from(overviewBody().querySelectorAll(".biliscript-reading-ov-chapter-title")).map(
      (node) => node.textContent || ""
    );
  }

  function quoteCount(): number {
    return overviewBody().querySelectorAll(".biliscript-reading-ov-quote").length;
  }

  function deferredRun(): {
    promise: Promise<OverviewAnalysis>;
    resolve: (value: OverviewAnalysis) => void;
    reject: (reason: unknown) => void;
  } {
    let resolve!: (value: OverviewAnalysis) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<OverviewAnalysis>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  it("重试进 generating 仍渲染旧产物；cancelled / error 落定也不清产物引用", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue({ ...SAMPLE_ANALYSIS });
    await reader.triggerReaderOverviewGeneration();
    expect(chapterTitles()).toContain("开场");
    expect(quoteCount()).toBe(1);

    const retry = deferredRun();
    runOverviewMock.mockClear();
    runOverviewMock.mockImplementation(() => retry.promise);
    void reader.triggerReaderOverviewGeneration({ forceRefresh: true });
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    expect(overviewText()).toContain("正在生成概览…");
    expect(chapterTitles()).toContain("开场");
    expect(quoteCount()).toBe(1);

    bindOverviewDelegation();
    overviewBody()
      .querySelector<HTMLButtonElement>("button[data-overview-action='cancel']")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    expect(overviewText()).toContain("已取消概览生成");
    const afterCancel = deferredRun();
    runOverviewMock.mockClear();
    runOverviewMock.mockImplementation(() => afterCancel.promise);
    void reader.triggerReaderOverviewGeneration({ forceRefresh: true });
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    expect(chapterTitles()).toContain("开场");
    expect(quoteCount()).toBe(1);

    afterCancel.reject(new Error("模型请求失败"));
    await vi.waitFor(() => expect(overviewText()).toContain("概览生成失败"));
    const afterError = deferredRun();
    runOverviewMock.mockClear();
    runOverviewMock.mockImplementation(() => afterError.promise);
    void reader.triggerReaderOverviewGeneration({ forceRefresh: true });
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    expect(chapterTitles()).toContain("开场");
    expect(quoteCount()).toBe(1);

    afterError.resolve({
      summary: "新一轮简介。",
      chapters: [{ from: 0, to: 120, title: "新一轮章节", summary: "" }],
      quotes: [{ from: 10, content: "新一轮金句" }]
    });
    await vi.waitFor(() => expect(chapterTitles()).toContain("新一轮章节"));
    expect(chapterTitles()).not.toContain("开场");
  });

  it("生成中刷新只更新状态条，保留旧结果的滚动位置、文本选区与按钮焦点", async () => {
    seedClip();
    runOverviewMock.mockResolvedValue({ ...SAMPLE_ANALYSIS });
    await reader.triggerReaderOverviewGeneration();
    expect(chapterTitles()).toContain("开场");
    expect(quoteCount()).toBe(1);

    let notifyProgress!: (notice: string) => void;
    const retry = deferredRun();
    runOverviewMock.mockClear();
    runOverviewMock.mockImplementation((_args, deps?: { onProgress?: (notice: string) => void }) => {
      notifyProgress = (notice: string) => deps?.onProgress?.(notice);
      return retry.promise;
    });

    void reader.triggerReaderOverviewGeneration({ forceRefresh: true });
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));

    const chapterEl = overviewBody().querySelector(".biliscript-reading-ov-chapter");
    const quoteEl = overviewBody().querySelector(".biliscript-reading-ov-quote");
    const cancelBtn = overviewBody().querySelector<HTMLButtonElement>("button[data-overview-action='cancel']");
    const stripTextEl = overviewBody().querySelector<HTMLElement>(".biliscript-reading-ov-strip-text");

    expect(chapterEl).not.toBeNull();
    expect(quoteEl).not.toBeNull();
    expect(cancelBtn).not.toBeNull();
    expect(stripTextEl?.textContent).toBe("正在生成概览…");

    cancelBtn!.focus();
    expect(document.activeElement).toBe(cancelBtn);

    overviewBody().scrollTop = 150;
    expect(overviewBody().scrollTop).toBe(150);

    const quoteTextNode = quoteEl!.querySelector(".biliscript-reading-ov-quote-text")!.firstChild!;
    const range = document.createRange();
    range.setStart(quoteTextNode, 0);
    range.setEnd(quoteTextNode, 4);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    expect(selection.toString()).toBe("测试不是");
    expect(selection.anchorNode).toBe(quoteTextNode);

    notifyProgress("正在整理第 1/3 段（33%）");

    expect(stripTextEl?.textContent).toBe("正在整理第 1/3 段（33%）");
    expect(overviewBody().querySelector(".biliscript-reading-ov-strip-text")).toBe(stripTextEl);

    expect(overviewBody().querySelector(".biliscript-reading-ov-chapter")).toBe(chapterEl);
    expect(overviewBody().querySelector(".biliscript-reading-ov-quote")).toBe(quoteEl);
    expect(overviewBody().querySelector("button[data-overview-action='cancel']")).toBe(cancelBtn);

    expect(document.activeElement).toBe(cancelBtn);

    expect(selection.toString()).toBe("测试不是");
    expect(selection.anchorNode).toBe(quoteTextNode);
    expect(quoteTextNode.isConnected).toBe(true);

    expect(overviewBody().scrollTop).toBe(150);

    notifyProgress("正在生成概览…（已接收 1200 字）");
    expect(stripTextEl?.textContent).toBe("正在生成概览…（已接收 1200 字）");
    expect(document.activeElement).toBe(cancelBtn);
    expect(selection.toString()).toBe("测试不是");
    expect(overviewBody().scrollTop).toBe(150);

    retry.resolve({
      summary: "第二轮简介。",
      chapters: [{ from: 0, to: 120, title: "第二轮章节", summary: "" }],
      quotes: [{ from: 20, content: "第二轮金句" }]
    });
    await vi.waitFor(() => expect(chapterTitles()).toContain("第二轮章节"));
    expect(chapterTitles()).not.toContain("开场");
  });

  it("首稿等待热评时收到长目录，继续本次生成并切换为只列标题", async () => {
    seedClip();
    const pending = deferredRun();
    runOverviewMock.mockReturnValue(pending.promise);
    const run = reader.triggerReaderOverviewGeneration();
    state.clip.hotComments = [{
      uname: "观众",
      like: 12,
      message: "0:00 开场\n0:30 选题\n1:00 场景\n1:30 假设\n2:00 验证\n2:30 记录\n3:00 对比\n3:30 复盘\n4:00 提问\n4:30 结束"
    }];
    reader.renderReadingOverview();
    expect(reader.getReaderOverviewSnapshot().phase).toBe("generating");
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    expect(reader.getReaderOverviewSnapshot()).toMatchObject({ phase: "generating", titlesOnly: true });
    pending.resolve(SAMPLE_ANALYSIS);
    await run;
    expect(overviewText()).toContain(SAMPLE_ANALYSIS.summary);
  });

  it("首稿按起点更新章节，重试清空预览，取消后不接收迟到的正文和成稿", async () => {
    seedClip();
    const pending = deferredRun();
    runOverviewMock.mockReturnValue(pending.promise);
    const run = reader.triggerReaderOverviewGeneration();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    const push = runOverviewMock.mock.calls[0][1].onSummaryDelta as NonNullable<
      import("@biliscript/core/ai/analysis-orchestrate").RunOverviewAnalysisDeps["onSummaryDelta"]
    >;
    push("第一版", false, { chapter: SAMPLE_ANALYSIS.chapters[1]!, hasConclusion: true });
    push("", false, { chapter: { ...SAMPLE_ANALYSIS.chapters[0]!, summary: "待修订" } });
    push("", false, { chapter: SAMPLE_ANALYSIS.chapters[0]! });
    await vi.waitFor(() => expect(overviewText()).toContain("为什么测试难写"));
    expect(chapterTitles()).toEqual(["开场", "误区一"]);
    expect(overviewText()).not.toContain("待修订");
    expect(reader.getReaderOverviewSnapshot().analysis).toBeNull();
    expect(document.getElementById(ids.readingOverviewExportBtn)?.hidden).toBe(true);

    push("重新", true);
    push("总结");
    await vi.waitFor(() => expect(overviewText()).toContain("重新总结"));
    expect(overviewText()).not.toContain("第一版");
    expect(overviewText()).not.toContain("核心结论");
    expect(chapterTitles()).toEqual([]);

    reader.cancelReaderOverview();
    push("迟到正文");
    pending.resolve(SAMPLE_ANALYSIS);
    await run;
    expect(overviewText()).toContain("已取消概览生成");
    expect(overviewText()).not.toContain("重新总结");
    expect(overviewText()).not.toContain("迟到正文");
    expect(overviewText()).not.toContain(SAMPLE_ANALYSIS.summary);
  });

  it("重新生成缺章或报错时，上次完整概览仍可阅读和导出", async () => {
    seedClip();
    runOverviewMock.mockResolvedValueOnce(SAMPLE_ANALYSIS).mockResolvedValueOnce({
      summary: "不完整的新稿",
      chapters: [{ from: 0, to: 300, title: "新章", summary: "", missingSummary: true }],
      quotes: []
    });
    await reader.triggerReaderOverviewGeneration();
    await reader.triggerReaderOverviewGeneration({ forceRefresh: true });
    expect(overviewText()).toContain("已保留上次概览");
    expect(overviewText()).toContain(SAMPLE_ANALYSIS.summary);
    expect(overviewText()).not.toContain("不完整的新稿");
    expect(document.getElementById(ids.readingOverviewExportBtn)?.hidden).toBe(false);

    runOverviewMock.mockRejectedValueOnce(new Error("平台连接失败"));
    await reader.triggerReaderOverviewGeneration({ forceRefresh: true });
    expect(overviewText()).toContain("平台连接失败");
    expect(overviewText()).toContain(SAMPLE_ANALYSIS.summary);
    expect(document.getElementById(ids.readingOverviewExportBtn)?.hidden).toBe(false);
  });

  it("取消重生成后旧稿仍可导出，切换分 P 后不再沿用", async () => {
    seedClip();
    const pending = deferredRun();
    runOverviewMock.mockResolvedValueOnce(SAMPLE_ANALYSIS).mockReturnValueOnce(pending.promise);
    await reader.triggerReaderOverviewGeneration();
    const run = reader.triggerReaderOverviewGeneration({ forceRefresh: true });
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(2));
    reader.cancelReaderOverview();
    expect(overviewText()).toContain(SAMPLE_ANALYSIS.summary);
    expect(document.getElementById(ids.readingOverviewExportBtn)?.hidden).toBe(false);

    state.clip.cid = "1001";
    reader.renderReadingOverview();
    pending.resolve(SAMPLE_ANALYSIS);
    await run;
    expect(overviewText()).not.toContain(SAMPLE_ANALYSIS.summary);
    expect(document.getElementById(ids.readingOverviewExportBtn)?.hidden).toBe(true);
  });
});

describe("手动生成开关与 AI 模块选择", () => {
  it("关闭自动生成且无本地章节时，进入概览不调 AI，点击「生成概览」按钮后才触发生成", async () => {
    seedClip();
    bindOverviewDelegation();
    state.settings.autoGenerateOverview = false;
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);

    reader.ensureReaderOverviewTab();
    await vi.waitFor(() => expect(loadCachedOverviewMock).toHaveBeenCalledTimes(1));
    expect(runOverviewMock).not.toHaveBeenCalled();
    expect(overviewText()).toContain("概览还未生成");
    const generateBtn = overviewBody().querySelector<HTMLButtonElement>("button[data-overview-action='generate']");
    expect(generateBtn?.textContent).toContain("生成概览");

    generateBtn!.click();
    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(overviewText()).toContain("开场"));
  });

  it("关闭自动生成且视频自带本地章节时，先展示本地章节与「生成 AI 概览」按钮", async () => {
    seedClip();
    state.clip.chapters = [
      { title: "本地开场", from: 0, to: 80, source: "description" },
      { title: "本地核心", from: 80, to: 140, source: "description" },
      { title: "本地总结", from: 140, to: 180, source: "description" }
    ];
    state.settings.autoGenerateOverview = false;
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);

    reader.ensureReaderOverviewTab();
    await vi.waitFor(() => expect(loadCachedOverviewMock).toHaveBeenCalledTimes(1));
    expect(runOverviewMock).not.toHaveBeenCalled();
    expect(overviewText()).toContain("本地开场");
    expect(overviewText()).toContain("本地核心");
    expect(overviewBody().querySelector("button[data-overview-action='generate']")?.textContent).toContain("生成 AI 概览");
  });

  it("关闭金句与章节 AI 后，结果页隐藏未启用的空白区块", async () => {
    seedClip();
    state.settings.overviewAiSummary = true;
    state.settings.overviewAiChapters = false;
    state.settings.overviewAiQuotes = false;
    runOverviewMock.mockResolvedValue({
      summary: "只要这一段简介。",
      chapters: [],
      quotes: []
    });

    await reader.triggerReaderOverviewGeneration({ manual: true });
    expect(overviewText()).toContain("只要这一段简介。");
    expect(overviewText()).not.toContain("没有可用的章节");
    expect(overviewText()).not.toContain("没有可用的金句");
  });
});

describe("零 Token 原生与简介章节骨架 (#94)", () => {
  it("关闭自动生成时，原生分段展示「视频分段」骨架，支持点击跳播与播放进度高亮", async () => {
    seedClip();
    bindOverviewDelegation();
    const video = document.querySelector("video") as HTMLVideoElement;
    video.currentTime = 0;
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];
    state.reader.readingVideoEl = video;
    state.settings.autoGenerateOverview = false;
    state.clip.chapters = [
      { title: "开场导览", from: 0, to: 45, source: "native" },
      { title: "核心架构", from: 45, to: 110, source: "native" },
      { title: "收尾总结", from: 110, to: 180, source: "native" }
    ];

    reader.ensureReaderOverviewTab();
    await vi.waitFor(() => expect(loadCachedOverviewMock).toHaveBeenCalledTimes(1));
    expect(runOverviewMock).not.toHaveBeenCalled();

    const skeleton = overviewBody().querySelector<HTMLElement>("[data-chapter-skeleton='1']");
    expect(skeleton?.dataset.chapterSource).toBe("native");
    expect(skeleton?.querySelector(".biliscript-reading-ov-h")?.textContent).toBe("视频分段");

    const cards = Array.from(overviewBody().querySelectorAll<HTMLElement>(".biliscript-reading-ov-chapter"));
    expect(cards).toHaveLength(3);
    expect(cards[0]?.classList.contains("is-active")).toBe(true);

    cards[1]!.querySelector<HTMLButtonElement>(".biliscript-reading-ov-chapter-seek")!.click();
    expect(video.currentTime).toBe(45);
    const { syncReadingOverviewActiveChapter } = await import("../../apps/extension/src/reader/sync.js");
    syncReadingOverviewActiveChapter(60);
    expect(cards[0]?.classList.contains("is-active")).toBe(false);
    expect(cards[1]?.classList.contains("is-active")).toBe(true);
  });

  it("简介时间轴展示「简介时间轴」骨架，触发 AI 概览完成后骨架退场不重复", async () => {
    seedClip();
    bindOverviewDelegation();
    state.settings.autoGenerateOverview = false;
    state.clip.chapters = [
      { title: "简介前言", from: 0, to: 40, source: "description" },
      { title: "简介实战", from: 40, to: 100, source: "description" },
      { title: "简介复盘", from: 100, to: 180, source: "description" }
    ];
    runOverviewMock.mockResolvedValue(SAMPLE_ANALYSIS);

    reader.ensureReaderOverviewTab();
    await vi.waitFor(() => expect(loadCachedOverviewMock).toHaveBeenCalledTimes(1));

    const skeleton = overviewBody().querySelector<HTMLElement>("[data-chapter-skeleton='1']");
    expect(skeleton?.dataset.chapterSource).toBe("description");
    expect(skeleton?.querySelector(".biliscript-reading-ov-h")?.textContent).toBe("简介时间轴");

    const generateBtn = overviewBody().querySelector<HTMLButtonElement>("button[data-overview-action='generate']");
    expect(generateBtn?.textContent).toContain("生成 AI 概览");
    generateBtn!.click();

    await vi.waitFor(() => expect(runOverviewMock).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(overviewText()).toContain(SAMPLE_ANALYSIS.summary));
    expect(overviewBody().querySelector("[data-chapter-skeleton='1']")).toBeNull();
    expect(overviewText()).not.toContain("简介前言");
    expect(overviewText()).toContain("开场");
  });

  it("AI 概览首配缺密钥或请求报错时，顶部保留恢复条且下方继续保留零 Token 章节骨架兜底", async () => {
    seedClip();
    state.clip.chapters = [
      { title: "原生一", from: 0, to: 60, source: "native" },
      { title: "原生二", from: 60, to: 120, source: "native" },
      { title: "原生三", from: 120, to: 180, source: "native" }
    ];
    runOverviewMock.mockRejectedValue(new Error("该平台 API Key 未配置"));

    await reader.triggerReaderOverviewGeneration({ manual: true });

    expect(overviewBody().querySelector(".biliscript-reading-ov-strip.is-error")).not.toBeNull();
    expect(overviewBody().querySelector("button[data-overview-action='setup']")).not.toBeNull();
    const skeleton = overviewBody().querySelector<HTMLElement>("[data-chapter-skeleton='1']");
    expect(skeleton?.querySelector(".biliscript-reading-ov-h")?.textContent).toBe("视频分段");
    expect(overviewText()).toContain("原生一");
    expect(overviewText()).toContain("原生三");
  });

  it("关闭全部 AI 概览开关后，有章节视频在静态骨架上方展示关闭提示条与前往设置按钮，无章节视频保持原占位", async () => {
    seedClip();
    state.settings.overviewAiSummary = false;
    state.settings.overviewAiChapters = false;
    state.settings.overviewAiQuotes = false;
    state.clip.subtitleBody = [];
    state.clip.chapters = [
      { title: "纯本地一", from: 0, to: 50, source: "description" },
      { title: "纯本地二", from: 50, to: 100, source: "description" },
      { title: "纯本地三", from: 100, to: 150, source: "description" }
    ];

    reader.ensureReaderOverviewTab();
    expect(runOverviewMock).not.toHaveBeenCalled();
    const strip = overviewBody().querySelector<HTMLElement>(".biliscript-reading-ov-strip");
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain("已关闭全部 AI 概览内容");
    expect(strip?.querySelector("button[data-overview-action='open-overview-settings']")?.textContent).toBe("前往设置");
    expect(overviewBody().querySelector("button[data-overview-action='generate']")).toBeNull();
    const skeleton = overviewBody().querySelector<HTMLElement>("[data-chapter-skeleton='1']");
    expect(skeleton?.dataset.chapterSource).toBe("description");
    expect(Boolean(strip && skeleton && (strip.compareDocumentPosition(skeleton) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
    expect(overviewText()).toContain("简介时间轴");
    expect(overviewText()).toContain("纯本地一");

    await reader.triggerReaderOverviewGeneration({ manual: true });
    expect(runOverviewMock).not.toHaveBeenCalled();
    const toast = document.getElementById("biliscript-unsupported-toast");
    expect(toast?.textContent).toContain("已关闭全部 AI 概览内容");

    state.clip.chapters = [];
    state.clip.subtitleBody = [{ from: 0, to: 10, content: "字幕" }];
    reader.renderReadingOverview();
    expect(overviewBody().querySelector("[data-chapter-skeleton='1']")).toBeNull();
    expect(overviewText()).toContain("已关闭全部 AI 概览内容");
    expect(overviewBody().querySelector("button[data-overview-action='open-overview-settings']")).not.toBeNull();
  });

  it("关闭全部 AI 概览开关且无字幕无章节时，在无字幕空态上方一并展示关闭提示条与前往设置入口", async () => {
    seedClip();
    state.settings.overviewAiSummary = false;
    state.settings.overviewAiChapters = false;
    state.settings.overviewAiQuotes = false;
    state.clip.subtitleBody = [];
    state.clip.subtitleFetchState = "empty";
    state.clip.chapters = [];

    reader.ensureReaderOverviewTab();
    expect(runOverviewMock).not.toHaveBeenCalled();

    const strip = overviewBody().querySelector<HTMLElement>(".biliscript-reading-ov-strip");
    const emptyCard = overviewBody().querySelector<HTMLElement>(".biliscript-reading-ov-empty-card");
    expect(strip).not.toBeNull();
    expect(emptyCard).not.toBeNull();
    expect(strip?.textContent).toContain("已关闭全部 AI 概览内容");
    expect(strip?.querySelector("button[data-overview-action='open-overview-settings']")?.textContent).toBe("前往设置");
    expect(emptyCard?.textContent).toContain("该视频没有可用字幕");
    expect(
      Boolean(strip && emptyCard && (strip.compareDocumentPosition(emptyCard) & Node.DOCUMENT_POSITION_FOLLOWING))
    ).toBe(true);

    await reader.triggerReaderOverviewGeneration({ manual: true });
    expect(runOverviewMock).not.toHaveBeenCalled();
    const toast = document.getElementById("biliscript-unsupported-toast");
    expect(toast?.textContent).toContain("已关闭全部 AI 概览内容");
  });

  it("开启 AI 概览但视频无字幕时，空态提示下方继续保留零 Token 章节骨架兜底", () => {
    seedClip();
    state.clip.subtitleBody = [];
    state.clip.subtitleFetchState = "empty";
    state.clip.chapters = [
      { title: "无字幕章一", from: 0, to: 60, source: "native" },
      { title: "无字幕章二", from: 60, to: 120, source: "native" },
      { title: "无字幕章三", from: 120, to: 180, source: "native" }
    ];

    reader.ensureReaderOverviewTab();
    expect(overviewText()).toContain("该视频没有可用字幕");
    const skeleton = overviewBody().querySelector<HTMLElement>("[data-chapter-skeleton='1']");
    expect(skeleton?.querySelector(".biliscript-reading-ov-h")?.textContent).toBe("视频分段");
    expect(overviewText()).toContain("无字幕章一");
    expect(overviewText()).toContain("无字幕章三");
  });

  it("切换多 P 非首 P 后即使保留共享简介文本，零 Token 章节骨架也不二次解析串章", () => {
    seedClip();
    state.settings.autoGenerateOverview = false;
    state.clip.description = "00:00 P1 章节一\n01:00 P1 章节二\n02:00 P1 章节三";
    state.clip.chapters = [
      { title: "P1 章节一", from: 0, to: 60, source: "description" },
      { title: "P1 章节二", from: 60, to: 120, source: "description" },
      { title: "P1 章节三", from: 120, to: 180, source: "description" }
    ];

    reader.renderReadingOverview();
    expect(overviewText()).toContain("P1 章节一");

    state.clip.cid = "22222";
    state.clip.chapters = [];
    reader.renderReadingOverview();
    expect(overviewBody().querySelector("[data-chapter-skeleton='1']")).toBeNull();
    expect(overviewText()).not.toContain("P1 章节一");
    expect(overviewText()).toContain("概览还未生成");
  });

  it("弹幕拉取失败或遇风控时在概览提示条清晰展示，与评论区提示并存且关闭开关或非 B 站时隐藏", async () => {
    seedClip();
    state.clip.site = "bilibili";
    state.settings.summaryIncludeComments = true;
    state.settings.summaryIncludeDanmaku = true;
    runOverviewMock.mockResolvedValueOnce({
      ...SAMPLE_ANALYSIS,
      communitySupplement: ["弹幕补充：实测需要关闭缓存再试。"]
    });

    await reader.triggerReaderOverviewGeneration({ manual: true });

    state.clip.hotCommentsNotice = "评论区获取失败（触发风控）";
    state.clip.danmakuNotice = "弹幕获取失败（接口风控 -352）";
    reader.renderReadingOverview();

    const strips = Array.from(overviewBody().querySelectorAll(".biliscript-reading-ov-strip-text")).map(
      (el) => el.textContent || ""
    );
    expect(strips).toContain("评论区获取失败（触发风控）");
    expect(strips).toContain("弹幕获取失败（接口风控 -352）");
    expect(overviewText()).toContain("社区补充");
    expect(overviewText()).toContain("弹幕补充：实测需要关闭缓存再试。");

    state.settings.summaryIncludeDanmaku = false;
    state.settings.summaryIncludeComments = false;
    reader.renderReadingOverview();
    const afterDisable = Array.from(overviewBody().querySelectorAll(".biliscript-reading-ov-strip-text")).map(
      (el) => el.textContent || ""
    );
    expect(afterDisable).toContain("评论区获取失败（触发风控）");
    expect(afterDisable).toContain("弹幕获取失败（接口风控 -352）");

    state.clip.site = "youtube";
    reader.renderReadingOverview();
    const onYoutube = Array.from(overviewBody().querySelectorAll(".biliscript-reading-ov-strip-text")).map(
      (el) => el.textContent || ""
    );
    expect(onYoutube).not.toContain("弹幕获取失败（接口风控 -352）");
  });
});

describe("概览空态手动语音转写（manual-asr）", () => {
  async function mountOverviewManualAsrButton(): Promise<HTMLButtonElement> {
    seedClip();
    state.settings.asrAutoFallback = "manual";
    state.clip.fetchRunId = 9;
    state.clip.subtitleBody = [];
    state.clip.subtitleFetchState = "empty";
    state.clip.noSubtitleReason = "asr-disabled";
    await reader.triggerReaderOverviewGeneration();
    bindOverviewDelegation();
    const button = overviewBody().querySelector<HTMLButtonElement>("button[data-overview-action='manual-asr']");
    expect(button).not.toBeNull();
    return button!;
  }

  it("在飞防重入与转写中守卫：连点仅触发一次 loadAsrSubtitle 且结束后恢复按钮状态", async () => {
    let releaseAsr!: () => void;
    loadAsrTrackMock.mockImplementation(
      () =>
        new Promise<"done">((resolve) => {
          releaseAsr = () => resolve("done");
        })
    );
    const manualBtn = await mountOverviewManualAsrButton();

    manualBtn.click();
    expect(manualBtn.disabled).toBe(true);
    expect(manualBtn.getAttribute("aria-busy")).toBe("true");
    reader.onReadingOverviewClick({ target: manualBtn } as unknown as MouseEvent);

    await vi.waitFor(() => expect(loadAsrTrackMock).toHaveBeenCalledTimes(1));
    expect(loadAsrTrackMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: 9,
        allowTranscribe: true
      })
    );

    releaseAsr();
    await vi.waitFor(() => expect(manualBtn.disabled).toBe(false));
    expect(manualBtn.getAttribute("aria-busy")).toBeNull();

    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    manualBtn.click();
    await vi.waitFor(() => expect(manualBtn.disabled).toBe(false));
    expect(loadAsrTrackMock).toHaveBeenCalledTimes(1);
  });

  it("未配置分流至 openTranscribeSettings；普通错误在概览页展示错误条且 stale 错误静默过滤", async () => {
    const manualBtn = await mountOverviewManualAsrButton();
    const openTranscribeSettings = vi.fn();
    const overviewUi = await import("../../apps/extension/src/reader/overview/ui.js");
    const actions = {
      retry: vi.fn(),
      cancel: vi.fn(),
      setup: vi.fn(),
      openTranscribeSettings
    };

    loadAsrTrackMock.mockResolvedValueOnce("skip");
    overviewUi.onReadingOverviewClick({ target: manualBtn } as unknown as MouseEvent, actions);
    await vi.waitFor(() => expect(openTranscribeSettings).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(manualBtn.disabled).toBe(false));
    expect(overviewBody().querySelector("[data-overview-manual-asr-error='1']")).toBeNull();

    loadAsrTrackMock.mockRejectedValueOnce(new Error("音频提取失败"));
    overviewUi.onReadingOverviewClick({ target: manualBtn } as unknown as MouseEvent, actions);
    await vi.waitFor(() => {
      const strip = overviewBody().querySelector<HTMLElement>("[data-overview-manual-asr-error='1']");
      expect(strip).not.toBeNull();
      expect(strip?.textContent).toContain("音频提取失败");
    });
    expect(manualBtn.disabled).toBe(false);

    loadAsrTrackMock.mockRejectedValueOnce(makeStaleRunError());
    overviewUi.onReadingOverviewClick({ target: manualBtn } as unknown as MouseEvent, actions);
    await vi.waitFor(() => expect(loadAsrTrackMock).toHaveBeenCalledTimes(3));
    await vi.waitFor(() => expect(manualBtn.disabled).toBe(false));
    expect(overviewBody().querySelector("[data-overview-manual-asr-error='1']")).toBeNull();
  });

  it("按需自动（on-demand）策略下无字幕空态呈现「生成概览」与「前往设置」，从不自动（manual）呈现「使用语音转写」", async () => {
    seedClip();
    state.settings.asrAutoFallback = "on-demand";
    state.clip.subtitleBody = [];
    state.clip.subtitleFetchState = "empty";
    state.clip.noSubtitleReason = "asr-disabled";

    await reader.triggerReaderOverviewGeneration({ manual: false });
    expect(overviewBody().querySelector("button[data-overview-action='generate']")?.textContent).toBe("生成概览");
    expect(overviewBody().querySelector("button[data-overview-action='open-transcribe-settings']")?.textContent).toBe("前往设置");
    expect(overviewBody().querySelector("button[data-overview-action='manual-asr']")).toBeNull();

    state.settings.asrAutoFallback = "manual";
    reader.renderReadingOverview();
    expect(overviewBody().querySelector("button[data-overview-action='manual-asr']")?.textContent).toBe("使用语音转写");
    expect(overviewBody().querySelector("button[data-overview-action='open-transcribe-settings']")?.textContent).toBe("前往设置");
  });
});

