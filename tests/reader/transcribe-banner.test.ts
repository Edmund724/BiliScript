import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountPlayerChain, mountReaderSkeleton } from "../helpers/reader-skeleton.js";
import type { TestState } from "./reader-test-env.js";

let state: TestState;
let clipState: typeof import("@biliscript/reader/state/page-state").clipState;
let transitionReaderShell: typeof import("@biliscript/reader/state/page-state").transitionReaderShell;
let shell: typeof import("../../apps/extension/src/reader/index.js");
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let statusBus: typeof import("@biliscript/core/shared/subtitle-status-bus");
let bannerCopy: typeof import("../../apps/extension/src/reader/subtitle/transcribe-banner.js");
let detachedMod: typeof import("../../apps/extension/src/reader/window/detached.js");
let commitMod: typeof import("../../apps/extension/src/subtitle/commit.js");
let clockMod: typeof import("@biliscript/core/shared/clock-text");
let video: HTMLVideoElement;

async function loadReaderModules() {
  setLocationUrl(READER_MODE_URL);
  statusBus = await import("@biliscript/core/shared/subtitle-status-bus");
  const stateMod = await import("@biliscript/reader/state/page-state");
  state = stateMod.state as TestState;
  clipState = stateMod.clipState;
  transitionReaderShell = stateMod.transitionReaderShell;
  shell = await import("../../apps/extension/src/reader/index.js");
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  bannerCopy = await import("../../apps/extension/src/reader/subtitle/transcribe-banner.js");
  detachedMod = await import("../../apps/extension/src/reader/window/detached.js");
  commitMod = await import("../../apps/extension/src/subtitle/commit.js");
  clockMod = await import("@biliscript/core/shared/clock-text");
}

function banner(doc: Document = document): HTMLElement {
  return doc.getElementById(ids.readingTranscribeBanner) as HTMLElement;
}

function tabBodySubtitle(doc: Document = document): HTMLElement {
  return doc.getElementById(ids.readingTabBodySubtitle) as HTMLElement;
}

function subtitleList(doc: Document = document): HTMLElement {
  return doc.getElementById(ids.readingSubtitleList) as HTMLElement;
}

function progressText(doc: Document = document): string {
  return (doc.getElementById(ids.readingTranscribeProgress) as HTMLElement).textContent || "";
}

function bannerTitleText(doc: Document = document): string {
  return (doc.getElementById(ids.readingTranscribeBannerTitle) as HTMLElement).textContent || "";
}

function skeletonRows(doc: Document = document): HTMLElement[] {
  return Array.from(
    subtitleList(doc).querySelectorAll<HTMLElement>(".biliscript-reading-skeleton-row")
  );
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  await loadReaderModules();
  mountReaderSkeleton(ids);
  video = mountPlayerChain();
  clipState.setVideoDuration(600);
  statusBus.publishSubtitleStatusPhase("idle");
});

afterEach(() => {
  shell?.stopReadingViewSync();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("字幕状态相位总线（shared/subtitle-status-bus）", () => {
  it("publish 通知订阅者，get 返回最后相位，退订后不再通知", () => {
    const seen: string[] = [];
    const unsubscribe = statusBus.subscribeSubtitleStatusPhase((phase) => seen.push(phase));
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    expect(seen).toEqual(["asr-transcribing"]);
    expect(statusBus.getSubtitleStatusPhase()).toBe("asr-transcribing");

    unsubscribe();
    statusBus.publishSubtitleStatusPhase("asr-done");
    expect(seen).toEqual(["asr-transcribing"]);
    expect(statusBus.getSubtitleStatusPhase()).toBe("asr-done");
  });

  it("订阅者回调抛错不影响其他订阅者", () => {
    const seen: string[] = [];
    statusBus.subscribeSubtitleStatusPhase(() => {
      throw new Error("呈现回调异常");
    });
    statusBus.subscribeSubtitleStatusPhase((phase) => seen.push(phase));
    expect(() => statusBus.publishSubtitleStatusPhase("asr-transcribing")).not.toThrow();
    expect(seen).toEqual(["asr-transcribing"]);
  });
});

describe("无字幕视频的本地字幕入口", () => {
  it.each([
    ["moz-extension", "asr-disabled", ["识别画面字幕", "导入 SRT"]],
    ["chrome-extension", "asr-disabled", ["识别画面字幕", "导入 SRT"]],
    ["moz-extension", "upower-exclusive", ["导入 SRT"]]
  ] as const)("%s 遇到 %s 时只显示可用的本地字幕操作", (scheme, reason, expected) => {
    vi.spyOn(chrome.runtime, "getURL").mockImplementation(path => `${scheme}://test/${path}`);
    clipState.setBvid("BV1test000000");
    clipState.setCid("101");
    clipState.setSubtitleFetchState("empty");
    clipState.setNoSubtitleReason(reason);
    shell.renderReadingView();

    const buttons = subtitleList().querySelectorAll("#biliscript-reading-ocr-empty:not([hidden]) button");
    expect(Array.from(buttons, button => button.textContent)).toEqual(expected);
  });

  it("YouTube 无字幕时只提供本地 SRT 导入", () => {
    clipState.setSite("youtube");
    clipState.setBvid("ytDemo01234");
    clipState.setCid("yt");
    clipState.setSubtitleFetchState("empty");
    clipState.setNoSubtitleReason("youtube-no-subtitles");
    shell.renderReadingView();

    const buttons = subtitleList().querySelectorAll("#biliscript-reading-ocr-empty:not([hidden]) button");
    expect(Array.from(buttons, button => button.textContent)).toEqual(["导入 SRT"]);
  });
});

describe("转写中间态精简横幅与首屏时间轴骨架屏", () => {
  it("原生字幕与本地缓存探测期（loading）严禁渲染任何骨架节点", () => {
    clipState.setSubtitleFetchState("loading");
    clipState.setSubtitleBody([]);
    statusBus.publishSubtitleStatusPhase("idle");
    shell.renderReadingView();

    expect(banner().hidden).toBe(true);
    expect(tabBodySubtitle().classList.contains("is-transcribing")).toBe(false);
    expect(skeletonRows()).toHaveLength(0);
    expect(subtitleList().querySelector(".biliscript-reading-empty")).not.toBeNull();
  });

  it("asr-transcribing 且字幕体为空：精简横幅显示（无冗长副文案）+ 首屏骨架渲染 + 进度行显示状态栏文本", () => {
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    state.ui.setStatusText("音频下载与解码中…");
    shell.updateReadingTranscribeBanner();

    expect(banner().hidden).toBe(false);
    expect(banner().getAttribute("role")).toBe("status");
    expect(banner().getAttribute("aria-live")).toBe("polite");
    expect(banner().querySelector(".biliscript-reading-asr-copy")).toBeNull();
    expect(banner().querySelector(".biliscript-reading-asr-track")).not.toBeNull();
    expect(banner().querySelector(".biliscript-reading-asr-fill")).not.toBeNull();
    expect(tabBodySubtitle().classList.contains("is-transcribing")).toBe(true);
    expect(progressText()).toBe("音频下载与解码中…");
    expect(skeletonRows().length).toBeGreaterThanOrEqual(6);
    expect(skeletonRows().length).toBeLessThanOrEqual(8);
  });

  it("asr-done：横幅隐藏、骨架原子清空并恢复占位视图", () => {
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.updateReadingTranscribeBanner();
    expect(banner().hidden).toBe(false);
    expect(skeletonRows().length).toBeGreaterThanOrEqual(6);

    statusBus.publishSubtitleStatusPhase("asr-done");
    shell.updateReadingTranscribeBanner();
    expect(banner().hidden).toBe(true);
    expect(tabBodySubtitle().classList.contains("is-transcribing")).toBe(false);
    expect(skeletonRows()).toHaveLength(0);
  });

  it("相位残留防御：字幕体已就绪（非空）时强制隐藏横幅且不渲染骨架", () => {
    state.clip.subtitleBody = [{ from: 0, to: 2, content: "已成稿字幕" }];
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.renderReadingView();

    expect(banner().hidden).toBe(true);
    expect(tabBodySubtitle().classList.contains("is-transcribing")).toBe(false);
    expect(skeletonRows()).toHaveLength(0);
    expect(subtitleList().querySelectorAll(".biliscript-reading-item")).toHaveLength(1);
  });

  it("相位订阅驱动：视图开着时 publish 直接收敛横幅并切入骨架屏", () => {
    transitionReaderShell("open");
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    expect(banner().hidden).toBe(false);
    expect(tabBodySubtitle().classList.contains("is-transcribing")).toBe(true);
    expect(skeletonRows().length).toBeGreaterThanOrEqual(6);
  });

  it("横幅文案按相位取：主标题写入 id 节点，无副文案节点", () => {
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.updateReadingTranscribeBanner();

    expect(bannerTitleText()).toBe(bannerCopy.TRANSCRIBE_BANNER_COPY["asr-transcribing"].title);
    expect(bannerTitleText()).toBe("当前视频无字幕，正在进行语音转写…");
    expect(banner().querySelector(".biliscript-reading-asr-copy")).toBeNull();
  });

  it("横幅文案幂等：同相位重复收敛不改写节点（脏检查）", () => {
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.updateReadingTranscribeBanner();
    const titleNode = document.getElementById(ids.readingTranscribeBannerTitle) as HTMLElement;
    const firstSkeletonRoot = subtitleList().querySelector(".biliscript-reading-skeleton");

    shell.updateReadingTranscribeBanner();

    expect(titleNode.textContent).toBe(bannerCopy.TRANSCRIBE_BANNER_COPY["asr-transcribing"].title);
    expect(subtitleList().querySelector(".biliscript-reading-skeleton")).toBe(firstSkeletonRoot);
  });

  it("renderReadingView 恢复呈现：打开视图晚于转写发起（相位先于渲染发布）", () => {
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.renderReadingView();

    expect(banner().hidden).toBe(false);
    expect(tabBodySubtitle().classList.contains("is-transcribing")).toBe(true);
    expect(skeletonRows().length).toBeGreaterThanOrEqual(6);
  });

  it("sync tick 收敛进度行：onProgress 改写状态栏文本后 250ms 拍内刷新", () => {
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.renderReadingView();
    transitionReaderShell("open");
    shell.bindReadingViewVideo(video);

    state.ui.setStatusText("音频下载与解码中…");
    shell.updateReadingTranscribeBanner();
    expect(progressText()).toBe("音频下载与解码中…");

    state.ui.setStatusText("语音识别中 2 片…");
    shell.syncReadingViewPlayback();
    expect(progressText()).toBe("语音识别中 2 片…");
  });

  it("videoDuration > 0：渲染 6–8 行首屏递增时间戳骨架，超过 1 小时带小时位，短视频受总时长截断", () => {
    clipState.setVideoDuration(600);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.renderReadingView();

    const rows = skeletonRows();
    expect(rows.length).toBeGreaterThanOrEqual(6);
    expect(rows.length).toBeLessThanOrEqual(8);
    const parsedSeconds = rows.map((row) => {
      const timeEl = row.querySelector<HTMLElement>(".biliscript-reading-skeleton-time");
      expect(timeEl).not.toBeNull();
      return clockMod.parseClock(timeEl!.textContent);
    });
    expect(parsedSeconds[0]).toBe(0);
    for (let i = 1; i < parsedSeconds.length; i += 1) {
      const diff = (parsedSeconds[i] ?? 0) - (parsedSeconds[i - 1] ?? 0);
      expect(diff).toBeGreaterThanOrEqual(5);
      expect(diff).toBeLessThanOrEqual(10);
      expect(parsedSeconds[i]!).toBeLessThanOrEqual(600);
    }
    const barWidths = new Set(
      Array.from(subtitleList().querySelectorAll<HTMLElement>(".biliscript-reading-skeleton-bar"))
        .map((bar) => bar.style.width)
    );
    expect(barWidths.size).toBeGreaterThanOrEqual(3);

    clipState.setVideoDuration(4200);
    shell.renderReadingView();
    const hourTime = skeletonRows()[0]?.querySelector(".biliscript-reading-skeleton-time")?.textContent;
    expect(hourTime).toBe("0:00:00");

    clipState.setVideoDuration(20);
    shell.renderReadingView();
    const shortRows = skeletonRows();
    expect(shortRows.length).toBe(6);
    const shortSeconds = shortRows.map((row) =>
      clockMod.parseClock(row.querySelector(".biliscript-reading-skeleton-time")?.textContent)
    );
    expect(shortSeconds[0]).toBe(0);
    expect(shortSeconds[shortSeconds.length - 1]).toBeLessThanOrEqual(20);
    for (let i = 1; i < shortSeconds.length; i += 1) {
      expect(shortSeconds[i]!).toBeGreaterThanOrEqual(shortSeconds[i - 1]!);
    }
  });

  it("videoDuration <= 0：降级渲染 6 行无时间戳几何骨架行", () => {
    clipState.setVideoDuration(0);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.renderReadingView();

    const skeletonRoot = subtitleList().querySelector<HTMLElement>(".biliscript-reading-skeleton");
    expect(skeletonRoot?.classList.contains("is-timeless")).toBe(true);
    const rows = skeletonRows();
    expect(rows).toHaveLength(6);
    rows.forEach((row) => {
      expect(row.querySelector(".biliscript-reading-skeleton-time")).toBeNull();
      expect(row.querySelectorAll(".biliscript-reading-skeleton-bar").length).toBeGreaterThanOrEqual(1);
    });
  });

  it("骨架节点纯静态占位：aria-hidden=true、不挂真实字幕类名、点击不 seek、划词不弹窗、CSS 无变暗遮罩且适配 reduced-motion", () => {
    clipState.setVideoDuration(300);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.renderReadingView();
    transitionReaderShell("open");
    shell.bindReadingViewVideo(video);
    video.currentTime = 42;

    const skeletonRoot = subtitleList().querySelector<HTMLElement>(".biliscript-reading-skeleton")!;
    expect(skeletonRoot.getAttribute("aria-hidden")).toBe("true");
    const rows = skeletonRows();
    expect(subtitleList().querySelectorAll(".biliscript-reading-item")).toHaveLength(0);
    rows.forEach((row) => {
      expect(row.getAttribute("aria-hidden")).toBe("true");
      expect(row.classList.contains("biliscript-reading-item")).toBe(false);
    });

    const firstRow = rows[0]!;
    const clickEvent = new MouseEvent("click", { bubbles: true, cancelable: true });
    Object.defineProperty(clickEvent, "target", { value: firstRow });
    shell.onReadingSubtitleClick(clickEvent);
    expect(video.currentTime).toBe(42);

    const explainPop = document.getElementById(ids.readingExplainPop) as HTMLElement;
    const range = document.createRange();
    range.selectNodeContents(firstRow);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(explainPop.hidden).toBe(true);

    const readerCss = readFileSync(
      resolve(process.cwd(), "packages/reader/src/styles/reader.css"),
      "utf8"
    );
    expect(readerCss).not.toMatch(/\.biliscript-reading-tab-body\.is-transcribing\s+\.biliscript-reading-main/);
    expect(readerCss).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*\.biliscript-reading-skeleton-bar[\s\S]*animation:\s*none/);
  });

  it("双宿主切换（页内面板 <-> 独立分离窗口）期间横幅与骨架一致同步，且概览等待态不受影响", () => {
    clipState.setVideoDuration(300);
    transitionReaderShell("open");
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.renderReadingView();

    expect(banner().hidden).toBe(false);
    expect(skeletonRows().length).toBeGreaterThanOrEqual(6);

    const detachedDoc = document.implementation.createHTMLDocument("detached");
    const detachedWin = {
      document: detachedDoc,
      closed: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      focus: vi.fn(),
      getSelection: () => null
    } as unknown as Window;
    const readingView = document.getElementById(ids.readingView) as HTMLElement;

    detachedMod.mountViewInDetachedHost(
      readingView,
      { window: detachedWin, document: detachedDoc, actualMode: "popup" },
      { title: "分离窗口转写测试" }
    );

    state.ui.setStatusText("语音识别中 3 片…");
    shell.updateReadingTranscribeBanner();
    expect(banner(detachedDoc).hidden).toBe(false);
    expect(progressText(detachedDoc)).toBe("语音识别中 3 片…");
    expect(skeletonRows(detachedDoc).length).toBeGreaterThanOrEqual(6);

    const overviewBody = detachedDoc.getElementById(ids.readingOverviewBody) as HTMLElement;
    expect(overviewBody.querySelector(".biliscript-reading-skeleton")).toBeNull();

    detachedMod.teardownDetachedViewHost({
      readingView,
      rootId: ids.root,
      closeWindow: false,
      detachedDoc
    });

    statusBus.publishSubtitleStatusPhase("asr-done");
    expect(banner(document).hidden).toBe(true);
    expect(skeletonRows(document)).toHaveLength(0);
  });

  it("终态原子回滚清理：acceptSubtitle 提交正式字幕或 commitNoSubtitle 落入 NoSubtitleReason 时彻底移除骨架节点", async () => {
    commitMod.configureCommitUi({ setStatus: (msg) => state.ui.setStatusText(msg) });
    clipState.setBvid("BV1skeleton001");
    clipState.setCid("1001");
    clipState.setVideoDuration(300);
    transitionReaderShell("open");

    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    expect(skeletonRows().length).toBeGreaterThanOrEqual(6);

    await commitMod.acceptSubtitle({
      body: [
        { from: 0, to: 3, content: "第一句正式字幕。" },
        { from: 3, to: 6, content: "第二句正式字幕。" }
      ],
      selectedSubtitleId: "asr",
      selectedSubtitleUrl: "",
      selectedSubtitleLang: "语音转写",
      skipHotComments: true
    });
    expect(banner().hidden).toBe(true);
    expect(skeletonRows()).toHaveLength(0);
    expect(subtitleList().querySelectorAll(".biliscript-reading-item")).toHaveLength(2);

    clipState.setSubtitleBody([]);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    expect(skeletonRows().length).toBeGreaterThanOrEqual(6);

    statusBus.publishSubtitleStatusPhase("asr-failed");
    await commitMod.commitNoSubtitle({ noSubtitleReason: "asr-network" });
    expect(banner().hidden).toBe(true);
    expect(skeletonRows()).toHaveLength(0);
    expect(subtitleList().querySelector(".biliscript-reading-empty")).not.toBeNull();
  });
});

describe("Stage 2 乱序分片流式预览、连续岛屿断句、确定性进度与门控隔离 (#114)", () => {
  let previewSessionMod: typeof import("../../apps/extension/src/asr/preview-session.js");
  let pipelineMod: typeof import("../../apps/extension/src/asr/pipeline.js");
  let secondarySubtitleMod: typeof import("../../apps/extension/src/reader/subtitle/secondary-track.js");
  let subtitleTabUiMod: typeof import("../../apps/extension/src/reader/subtitle/tab-ui.js");
  let readerBusMod: typeof import("../../apps/extension/src/reader/event-bus.js");

  beforeEach(async () => {
    resetModuleState();
    await loadReaderModules();
    previewSessionMod = await import("../../apps/extension/src/asr/preview-session.js");
    pipelineMod = await import("../../apps/extension/src/asr/pipeline.js");
    secondarySubtitleMod = await import("../../apps/extension/src/reader/subtitle/secondary-track.js");
    subtitleTabUiMod = await import("../../apps/extension/src/reader/subtitle/tab-ui.js");
    readerBusMod = await import("../../apps/extension/src/reader/event-bus.js");
    document.body.innerHTML = "";
    mountReaderSkeleton(ids);
    video = mountPlayerChain();
    state.reader.readingVideoEl = video;
    clipState.setSite("bilibili");
    clipState.setBvid("BV1stage2test");
    clipState.setCid("2001");
    clipState.setFetchRunId(42);
    clipState.setSubtitleBody([]);
    clipState.setAsrPreviewSession(null);
    clipState.setSubtitleFetchState("empty");
    clipState.setNoSubtitleReason(null);
    clipState.setNoSubtitleDetail("");
    clipState.setVideoDuration(900);
    state.ui.setStatusText("正在准备转写…");
    transitionReaderShell("open");
    shell.renderReadingView();
  });

  afterEach(() => {
    shell.stopReadingViewSync();
    statusBus.publishSubtitleStatusPhase("idle");
    clipState.setAsrPreviewSession(null);
    transitionReaderShell("closed");
  });

  function progressFill(doc: Document = document): HTMLElement {
    return banner(doc).querySelector(".biliscript-reading-asr-fill") as HTMLElement;
  }

  it("10 并发乱序返回（第 0 片与第 2 片先到、第 1 片缺失）：按时间序混排、不跨空洞误缝合、尾部封顶 12 槽，回填第 1 片后与 acceptSubtitle 零跳变对齐", async () => {
    commitMod.configureCommitUi({ setStatus: (msg) => state.ui.setStatusText(msg) });
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    const ac = new AbortController();
    const merger = pipelineMod.createProgressiveChunkMerger();
    const controller = previewSessionMod.createAsrPreviewSessionController({
      runId: 42,
      clipKey: "bilibili|BV1stage2test|2001",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac.signal,
      isActive: () => true,
      onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
    });

    const chunk0 = {
      index: 0,
      startSec: 0,
      durationSec: 15,
      overlapLeadSec: 0,
      result: {
        segments: [
          { start: 0, end: 5, text: "大家好欢迎来到本期视频。" },
          { start: 13.5, end: 14.9, text: "今天我们主要聊聊" }
        ]
      }
    };
    const chunk2 = {
      index: 2,
      startSec: 75,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        segments: [
          { start: 0.1, end: 4, text: "第三个片段正式开始。" }
        ]
      }
    };

    const snap0 = merger.push(chunk0);
    controller.handleStreamEvent({ type: "chunk-result", record: chunk0, snapshot: snap0 });
    const snap2 = merger.push(chunk2);
    controller.handleStreamEvent({ type: "chunk-result", record: chunk2, snapshot: snap2 });

    expect(state.clip.subtitleBody).toHaveLength(0);
    expect(shell.isReaderTranscribing()).toBe(true);
    const previewItems = shell.getRenderableSubtitleItems(state);
    expect(previewItems.length).toBeGreaterThanOrEqual(2);

    expect(previewItems.some((item) => item.content.includes("聊聊第三个片段"))).toBe(false);

    const children = Array.from(subtitleList().children) as HTMLElement[];
    const firstGapIdx = children.findIndex(
      (el) => el.dataset.skeletonStage === "2" && el.dataset.skeletonChunkIndex === "1"
    );
    expect(firstGapIdx).toBeGreaterThan(0);
    const gapNode = children[firstGapIdx]!;
    expect(gapNode.getAttribute("aria-hidden")).toBe("true");
    expect(gapNode.classList.contains("biliscript-reading-item")).toBe(false);
    expect(gapNode.dataset.subtitleIndex).toBeUndefined();
    expect(gapNode.querySelector(".biliscript-reading-skeleton-time")?.textContent).toBe(
      clockMod.formatClock(15, { hours: "never" })
    );

    const realItems = Array.from(
      subtitleList().querySelectorAll<HTMLElement>(".biliscript-reading-item")
    );
    expect(realItems.map((el) => Number(el.dataset.subtitleIndex))).toEqual(
      previewItems.map((_, idx) => idx)
    );

    const chunk2DomIdx = children.findIndex(
      (el) => el.classList.contains("biliscript-reading-item") && el.textContent?.includes("第三个片段")
    );
    expect(chunk2DomIdx).toBeGreaterThan(firstGapIdx);

    const tailGaps = children.slice(chunk2DomIdx + 1).filter((el) => el.dataset.skeletonStage === "2");
    expect(tailGaps).toHaveLength(12);

    const chunk1 = {
      index: 1,
      startSec: 15,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        segments: [
          { start: 0.1, end: 3.0, text: "音频分片架构。" },
          { start: 10, end: 15, text: "这部分非常关键。" }
        ]
      }
    };
    const snap1 = merger.push(chunk1);
    controller.handleStreamEvent({ type: "chunk-result", record: chunk1, snapshot: snap1 });

    expect(subtitleList().querySelector('[data-skeleton-chunk-index="1"]')).toBeNull();
    const previewFinalTexts = shell.getRenderableSubtitleItems(state).map((item) => item.content);
    expect(previewFinalTexts.some((text) => text.includes("今天我们主要聊聊音频分片架构"))).toBe(true);

    const mergedAll = pipelineMod.mergeChunkResults([chunk0, chunk1, chunk2]);
    await commitMod.acceptSubtitle({
      body: mergedAll,
      selectedSubtitleId: "asr",
      selectedSubtitleUrl: "",
      selectedSubtitleLang: "语音转写",
      skipHotComments: true
    });
    expect(state.clip.asrPreviewSession).toBeNull();
    expect(state.clip.subtitleBody.map((item) => item.content)).toEqual(previewFinalTexts);
  });

  it("确定性进度条上限 95% 且分母防倒挂：slicingDone 前展示 约 Y 片，结束后立即切为精确 Y 片；未知时长降级 6 行无时间戳槽", () => {
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    const ac = new AbortController();
    const controller = previewSessionMod.createAsrPreviewSessionController({
      runId: 42,
      clipKey: "bilibili|BV1stage2test|2001",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac.signal,
      isActive: () => true,
      onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
    });

    clipState.setVideoDuration(70);
    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 0,
        startSec: 0,
        durationSec: 12,
        result: { text: "片零。" }
      }
    });
    expect(progressFill().classList.contains("is-determinate")).toBe(true);
    expect(progressFill().style.width).toBe("17%");
    expect(progressText()).toBe("已完成 1 / 约 2 片");

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 2,
        startSec: 55,
        durationSec: 15,
        result: { text: "片二。" }
      }
    });
    expect(progressText()).toBe("已完成 2 / 约 3 片");

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 1,
        startSec: 12,
        durationSec: 43,
        result: { text: "片一。" }
      }
    });
    expect(progressFill().style.width).toBe("95%");
    expect(progressText()).toBe("已完成 3 / 约 3 片");

    controller.handleStreamEvent({ type: "slicing-done", totalChunks: 4 });
    expect(progressText()).toBe("已完成 3 / 4 片");

    clipState.setVideoDuration(0);
    const ac2 = new AbortController();
    const controller2 = previewSessionMod.createAsrPreviewSessionController({
      runId: 42,
      clipKey: "bilibili|BV1stage2test|2001",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac2.signal,
      isActive: () => true,
      onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
    });
    controller2.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 0,
        startSec: 0,
        durationSec: 15,
        result: { text: "未知时长首片。" }
      }
    });
    expect(progressFill().classList.contains("is-determinate")).toBe(false);
    expect(progressFill().style.width).toBe("");
    expect(progressText()).toBe("已转写 1 片…");
    const timelessGaps = subtitleList().querySelectorAll(
      ".biliscript-reading-skeleton-row.is-timeless"
    );
    expect(timelessGaps).toHaveLength(6);
  });

  it("Stage 2 零空洞终态幂等：全部分片到达且无剩余骨架槽时，周期性 syncTranscribeStatus 不重绘列表 DOM", () => {
    clipState.setVideoDuration(15);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    const ac = new AbortController();
    const controller = previewSessionMod.createAsrPreviewSessionController({
      runId: 42,
      clipKey: "bilibili|BV1stage2test|2001",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac.signal,
      isActive: () => true,
      onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
    });

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 0,
        startSec: 0,
        durationSec: 15,
        result: { text: "唯一分片已全部转写完成。" }
      }
    });
    controller.handleStreamEvent({ type: "slicing-done", totalChunks: 1 });

    expect(subtitleList().querySelectorAll('[data-skeleton-stage="2"]')).toHaveLength(0);
    const firstItemBefore = subtitleList().querySelector<HTMLElement>(".biliscript-reading-item");
    expect(firstItemBefore).not.toBeNull();

    bannerCopy.syncTranscribeStatus();
    shell.syncReadingViewPlayback();

    const firstItemAfter = subtitleList().querySelector<HTMLElement>(".biliscript-reading-item");
    expect(firstItemAfter).toBe(firstItemBefore);
  });

  it("流式预览期间下游能力严格锁定、切 P 竞态迟到分片被丢弃，且分离窗口热切换完整同步 Stage 2 状态", () => {
    clipState.setSubtitles([
      { id: "zh-CN", lan: "zh-CN", lanDoc: "中文", subtitleUrl: "https://example.com/zh.json" }
    ]);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    const ac = new AbortController();
    const controller = previewSessionMod.createAsrPreviewSessionController({
      runId: 42,
      clipKey: "bilibili|BV1stage2test|2001",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac.signal,
      isActive: () => true,
      onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
    });
    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 0,
        startSec: 0,
        durationSec: 15,
        result: { text: "预览字幕第一句。" }
      }
    });

    const tabBody = tabBodySubtitle();
    const selectEl =
      (document.getElementById(ids.readingSubtitleSelect) as HTMLSelectElement | null) ??
      (() => {
        const el = document.createElement("select");
        el.id = ids.readingSubtitleSelect;
        tabBody.append(el);
        return el;
      })();
    const copyBtn =
      (document.getElementById(ids.readingCopySubtitleBtn) as HTMLButtonElement | null) ??
      (() => {
        const el = document.createElement("button");
        el.id = ids.readingCopySubtitleBtn;
        tabBody.append(el);
        return el;
      })();
    const exportBtn =
      (document.getElementById(ids.readingExportSubtitleBtn) as HTMLButtonElement | null) ??
      (() => {
        const el = document.createElement("button");
        el.id = ids.readingExportSubtitleBtn;
        tabBody.append(el);
        return el;
      })();

    subtitleTabUiMod.renderReadingSubtitleTrackPicker();
    expect(selectEl.disabled).toBe(true);
    expect(copyBtn.disabled).toBe(true);
    expect(exportBtn.disabled).toBe(true);
    expect(secondarySubtitleMod.resolveBilingualPickerView().switchDisabled).toBe(true);

    const detachedDoc = document.implementation.createHTMLDocument("detached-stage2");
    const detachedWin = {
      document: detachedDoc,
      closed: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      focus: vi.fn(),
      getSelection: () => null
    } as unknown as Window;
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    detachedMod.mountViewInDetachedHost(
      readingView,
      { window: detachedWin, document: detachedDoc, actualMode: "popup" },
      { title: "分离窗口 Stage 2" }
    );
    shell.renderReadingView();
    expect(subtitleList(detachedDoc).querySelectorAll(".biliscript-reading-item")).toHaveLength(1);
    expect(
      subtitleList(detachedDoc).querySelectorAll('[data-skeleton-stage="2"]').length
    ).toBeGreaterThan(0);
    expect(progressFill(detachedDoc).classList.contains("is-determinate")).toBe(true);
    expect(progressText(detachedDoc)).toContain("已完成 1 / 约");

    detachedMod.teardownDetachedViewHost({
      readingView,
      rootId: ids.root,
      closeWindow: false,
      detachedDoc
    });

    clipState.setCid("2002");
    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 1,
        startSec: 15,
        durationSec: 60,
        result: { text: "旧分 P 迟到分片，绝不应写入。" }
      }
    });
    expect(shell.getActiveAsrPreviewSession(state)).toBeNull();
    expect(shell.getRenderableSubtitleItems(state)).toEqual([]);
  });

  it("Stage 2 顺序尾分片追加与无变更入队：复用已有 DOM 节点且不改写手动滚动位置", async () => {
    const { subtitleScrollFollow } = await import("../../apps/extension/src/reader/subtitle/scroll-follow.js");
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    const ac = new AbortController();
    const merger = pipelineMod.createProgressiveChunkMerger();
    const controller = previewSessionMod.createAsrPreviewSessionController({
      runId: 42,
      clipKey: "bilibili|BV1stage2test|2001",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac.signal,
      isActive: () => true,
      onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
    });

    const chunk0 = {
      index: 0,
      startSec: 0,
      durationSec: 15,
      overlapLeadSec: 0,
      result: {
        segments: [
          { start: 0, end: 5, text: "第一段开场白。" },
          { start: 6, end: 12, text: "第二句说明背景。" }
        ]
      }
    };
    const chunk1 = {
      index: 1,
      startSec: 15,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        segments: [
          { start: 0.2, end: 6, text: "第三句展开细节。" },
          { start: 10, end: 18, text: "第四句继续讨论。" }
        ]
      }
    };
    controller.handleStreamEvent({ type: "chunk-result", record: chunk0, snapshot: merger.push(chunk0) });
    controller.handleStreamEvent({ type: "chunk-result", record: chunk1, snapshot: merger.push(chunk1) });

    const list = subtitleList();
    let currentScrollTop = 100;
    const scrollTopWrites: number[] = [];
    const rowHeight = 60;
    const listHeight = 300;
    const bindGeometry = () => {
      Object.defineProperty(list, "clientHeight", { value: listHeight, configurable: true });
      Object.defineProperty(list, "scrollHeight", {
        value: Math.max(listHeight, list.children.length * rowHeight),
        configurable: true
      });
      Object.defineProperty(list, "scrollTop", {
        configurable: true,
        get: () => currentScrollTop,
        set: (val: number) => {
          scrollTopWrites.push(val);
          currentScrollTop = val;
        }
      });
      list.getBoundingClientRect = () =>
        ({
          top: 100,
          bottom: 100 + listHeight,
          left: 0,
          right: 360,
          width: 360,
          height: listHeight,
          x: 0,
          y: 100,
          toJSON() {
            return this;
          }
        }) as DOMRect;
      Array.from(list.children).forEach((child, idx) => {
        (child as HTMLElement).getBoundingClientRect = () => {
          const top = 100 + idx * rowHeight - currentScrollTop;
          return {
            top,
            bottom: top + rowHeight,
            left: 0,
            right: 340,
            width: 340,
            height: rowHeight,
            x: 0,
            y: top,
            toJSON() {
              return this;
            }
          } as DOMRect;
        };
      });
    };

    bindGeometry();
    subtitleScrollFollow.pauseManual();
    const anchoredItemBefore = list.querySelector<HTMLElement>('[data-subtitle-index="2"]');
    expect(anchoredItemBefore).not.toBeNull();

    controller.handleStreamEvent({
      type: "chunk-queued",
      chunk: { index: 14, startSec: 795, durationSec: 60 }
    });
    const chunk2 = {
      index: 2,
      startSec: 75,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        segments: [{ start: 0.2, end: 5, text: "第五句追加在尾部。" }]
      }
    };
    controller.handleStreamEvent({ type: "chunk-result", record: chunk2, snapshot: merger.push(chunk2) });

    expect(list.querySelector<HTMLElement>('[data-subtitle-index="2"]')).toBe(anchoredItemBefore);
    expect(scrollTopWrites).toEqual([]);
    expect(currentScrollTop).toBe(100);
    expect(subtitleScrollFollow.isManualPaused()).toBe(true);
  });

  it("Stage 2 视口上方乱序回填：复用下游节点并同步补偿滚动，单帧稳定不抢控用户滚动", async () => {
    const { subtitleScrollFollow } = await import("../../apps/extension/src/reader/subtitle/scroll-follow.js");
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    const rafQueue: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = () => {};

    try {
      const ac = new AbortController();
      const merger = pipelineMod.createProgressiveChunkMerger();
      const controller = previewSessionMod.createAsrPreviewSessionController({
        runId: 42,
        clipKey: "bilibili|BV1stage2test|2001",
        plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
        sourceLabel: "语音转写",
        signal: ac.signal,
        isActive: () => true,
        onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
      });

      const chunk0 = {
        index: 0,
        startSec: 0,
        durationSec: 15,
        overlapLeadSec: 0,
        result: { segments: [{ start: 0, end: 5, text: "零片正文。" }] }
      };
      const chunk2 = {
        index: 2,
        startSec: 75,
        durationSec: 60,
        overlapLeadSec: 0,
        result: { segments: [{ start: 0.1, end: 4, text: "二片锚点正文。" }] }
      };
      controller.handleStreamEvent({ type: "chunk-result", record: chunk0, snapshot: merger.push(chunk0) });
      controller.handleStreamEvent({ type: "chunk-result", record: chunk2, snapshot: merger.push(chunk2) });

      const list = subtitleList();
      let currentScrollTop = 100;
      let postFrameLayoutDelta = 0;
      const rowHeight = 60;
      const listHeight = 300;
      const attachGeometry = () => {
        Object.defineProperty(list, "clientHeight", { value: listHeight, configurable: true });
        Object.defineProperty(list, "scrollHeight", {
          value: Math.max(listHeight, list.children.length * rowHeight + 400),
          configurable: true
        });
        Object.defineProperty(list, "scrollTop", {
          configurable: true,
          get: () => currentScrollTop,
          set: (val: number) => {
            currentScrollTop = val;
          }
        });
        list.getBoundingClientRect = () =>
          ({
            top: 100,
            bottom: 100 + listHeight,
            left: 0,
            right: 360,
            width: 360,
            height: listHeight,
            x: 0,
            y: 100,
            toJSON() {
              return this;
            }
          }) as DOMRect;
        Array.from(list.children).forEach((child, idx) => {
          (child as HTMLElement).getBoundingClientRect = () => {
            const top = 100 + idx * rowHeight + postFrameLayoutDelta - currentScrollTop;
            return {
              top,
              bottom: top + rowHeight,
              left: 0,
              right: 340,
              width: 340,
              height: rowHeight,
              x: 0,
              y: top,
              toJSON() {
                return this;
              }
            } as DOMRect;
          };
        });
      };

      attachGeometry();
      subtitleScrollFollow.pauseManual();
      const chunk2NodeBefore = Array.from(list.querySelectorAll<HTMLElement>(".biliscript-reading-item")).find(
        (el) => el.textContent?.includes("二片锚点正文")
      );
      expect(chunk2NodeBefore).not.toBeNull();
      const expectedOffset = chunk2NodeBefore!.getBoundingClientRect().top - list.getBoundingClientRect().top;
      expect(expectedOffset).toBe(20);

      const origInsertBefore = list.insertBefore.bind(list);
      vi.spyOn(list, "insertBefore").mockImplementation(<T extends Node>(node: T, ref: Node | null): T => {
        const res = origInsertBefore(node, ref);
        attachGeometry();
        return res;
      });

      rafQueue.length = 0;
      const chunk1 = {
        index: 1,
        startSec: 15,
        durationSec: 60,
        overlapLeadSec: 0,
        result: {
          segments: [
            { start: 0.2, end: 4, text: "一片补齐第一句。" },
            { start: 6, end: 11, text: "一片补齐第二句。" },
            { start: 12, end: 18, text: "一片补齐第三句。" }
          ]
        }
      };
      controller.handleStreamEvent({ type: "chunk-result", record: chunk1, snapshot: merger.push(chunk1) });

      const chunk2NodeAfter = Array.from(list.querySelectorAll<HTMLElement>(".biliscript-reading-item")).find(
        (el) => el.textContent?.includes("二片锚点正文")
      );
      expect(chunk2NodeAfter).toBe(chunk2NodeBefore);
      expect(chunk2NodeAfter?.dataset.subtitleIndex).toBe("4");
      expect(chunk2NodeAfter!.getBoundingClientRect().top - list.getBoundingClientRect().top).toBe(20);
      expect(rafQueue).toHaveLength(1);

      postFrameLayoutDelta = -30;
      rafQueue.shift()!(0);
      expect(chunk2NodeAfter!.getBoundingClientRect().top - list.getBoundingClientRect().top).toBe(20);
      expect(subtitleScrollFollow.isManualPaused()).toBe(true);

      postFrameLayoutDelta = 0;
      rafQueue.length = 0;
      const chunk3 = {
        index: 3,
        startSec: 135,
        durationSec: 60,
        overlapLeadSec: 0,
        result: { segments: [{ start: 0.2, end: 4, text: "三片尾部句。" }] }
      };
      controller.handleStreamEvent({ type: "chunk-result", record: chunk3, snapshot: merger.push(chunk3) });
      expect(rafQueue).toHaveLength(0);
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    }
  });

  it("createThrottledPreviewNotifier 支持 leading 立即触发、窗口内合并 trailing、flush 同步落盘与 cancel 取消", () => {
    let fakeNow = 1000;
    const timers: Array<{ id: number; delay: number; cb: () => void; cleared: boolean }> = [];
    const notified: number[] = [];
    const notifier = previewSessionMod.createThrottledPreviewNotifier(
      () => {
        notified.push(fakeNow);
      },
      {
        intervalMs: 180,
        now: () => fakeNow,
        setTimer: (cb, ms) => {
          const entry = { id: timers.length + 1, delay: ms, cb, cleared: false };
          timers.push(entry);
          return entry.id as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimer: (id) => {
          const found = timers.find((t) => t.id === (id as unknown as number));
          if (found) found.cleared = true;
        }
      }
    );

    notifier.schedule();
    expect(notified).toEqual([1000]);

    fakeNow = 1040;
    notifier.schedule();
    fakeNow = 1090;
    notifier.schedule();
    expect(notified).toEqual([1000]);
    expect(timers).toHaveLength(1);
    expect(timers[0]?.delay).toBe(140);

    fakeNow = 1180;
    timers[0]!.cb();
    expect(notified).toEqual([1000, 1180]);

    fakeNow = 1220;
    notifier.schedule();
    expect(timers).toHaveLength(2);
    fakeNow = 1250;
    notifier.flush();
    expect(notified).toEqual([1000, 1180, 1250]);
    expect(timers[1]?.cleared).toBe(true);

    fakeNow = 1280;
    notifier.schedule();
    notifier.cancel();
    expect(timers[2]?.cleared).toBe(true);
    expect(notified).toEqual([1000, 1180, 1250]);
  });

  it("Stage 2 增量 DOM 索引在尾部追加与乱序回填平移后均与真实 DOM 节点一一对应", async () => {
    const { findSubtitleItem } = await import("@biliscript/reader/views/subtitle-item-dom");
    statusBus.publishSubtitleStatusPhase("asr-transcribing");

    const ac = new AbortController();
    const merger = pipelineMod.createProgressiveChunkMerger();
    const controller = previewSessionMod.createAsrPreviewSessionController({
      runId: 42,
      clipKey: "bilibili|BV1stage2test|2001",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac.signal,
      isActive: () => true,
      onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
    });

    const chunk0 = {
      index: 0,
      startSec: 0,
      durationSec: 15,
      overlapLeadSec: 0,
      result: { segments: [{ start: 0.2, end: 4, text: "零片句。" }] }
    };
    const chunk2 = {
      index: 2,
      startSec: 75,
      durationSec: 60,
      overlapLeadSec: 0,
      result: { segments: [{ start: 0.2, end: 4, text: "二片句。" }] }
    };
    controller.handleStreamEvent({ type: "chunk-result", record: chunk0, snapshot: merger.push(chunk0) });
    controller.handleStreamEvent({ type: "chunk-result", record: chunk2, snapshot: merger.push(chunk2) });

    const list = document.getElementById(ids.readingSubtitleList)!;
    const chunk2ElBefore = findSubtitleItem(list, 1);
    expect(chunk2ElBefore?.textContent).toContain("二片句。");

    const chunk1 = {
      index: 1,
      startSec: 15,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        segments: [
          { start: 0.2, end: 3, text: "一片甲。" },
          { start: 4.0, end: 7, text: "一片乙。" }
        ]
      }
    };
    controller.handleStreamEvent({ type: "chunk-result", record: chunk1, snapshot: merger.push(chunk1) });

    expect(findSubtitleItem(list, 0)?.textContent).toContain("零片句。");
    expect(findSubtitleItem(list, 1)?.textContent).toContain("一片甲。");
    expect(findSubtitleItem(list, 2)?.textContent).toContain("一片乙。");
    expect(findSubtitleItem(list, 3)).toBe(chunk2ElBefore);
    expect(findSubtitleItem(list, 4)).toBeNull();
  });

  it("syncTranscribeStatus({ syncAuxiliaryBanners: false }) 仅同步主横幅不触发异步存储读取", () => {
    const syncGetSpy = vi.spyOn(chrome.storage.sync, "get");
    const localGetSpy = vi.spyOn(chrome.storage.local, "get");
    syncGetSpy.mockClear();
    localGetSpy.mockClear();

    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    syncGetSpy.mockClear();
    localGetSpy.mockClear();

    bannerCopy.syncTranscribeStatus({ syncAuxiliaryBanners: false });
    expect(syncGetSpy).not.toHaveBeenCalled();
    expect(localGetSpy).not.toHaveBeenCalled();
  });

  it("字幕列表同步 data-surface-mode 与 >=120 条 data-scroll-exit-lite 阈值（常规/分批/搜索/Stage 2/清空）", async () => {
    const {
      SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD,
      cancelReadingSubtitleAppend,
      startReadingSubtitleAppendTask
    } = await import("@biliscript/reader/views/batched-render");
    const list = subtitleList();

    clipState.setSubtitleFetchState("empty");
    clipState.setSubtitleBody([]);
    statusBus.publishSubtitleStatusPhase("idle");
    bannerCopy.projectSubtitleList();
    expect(list.getAttribute("data-surface-mode")).toBe("empty");
    expect(list.hasAttribute("data-scroll-exit-lite")).toBe(false);

    const makeItems = (count: number, prefix = "字幕句") =>
      Array.from({ length: count }, (_, idx) => ({
        from: idx * 2,
        to: idx * 2 + 1.8,
        content: `${prefix}${idx}`
      }));

    clipState.setSubtitleFetchState("ready");
    clipState.setSubtitleBody(makeItems(SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD - 1));
    bannerCopy.projectSubtitleList();
    expect(list.getAttribute("data-surface-mode")).toBe("regular");
    expect(list.hasAttribute("data-scroll-exit-lite")).toBe(false);

    clipState.setSubtitleBody(makeItems(SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD));
    bannerCopy.projectSubtitleList();
    expect(list.getAttribute("data-surface-mode")).toBe("regular");
    expect(list.getAttribute("data-scroll-exit-lite")).toBe("1");

    clipState.setSubtitleBody(makeItems(SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD + 40));
    bannerCopy.projectSubtitleList();
    expect(list.getAttribute("data-scroll-exit-lite")).toBe("1");
    cancelReadingSubtitleAppend();

    bannerCopy.clearSubtitleListSurface(list);
    expect(list.hasAttribute("data-surface-mode")).toBe(false);
    expect(list.hasAttribute("data-scroll-exit-lite")).toBe(false);

    const origRaf = window.requestAnimationFrame;
    const rafQueue: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    try {
      const appendItems = makeItems(SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD).map((item, idx) => ({
        index: idx,
        ...item
      }));
      startReadingSubtitleAppendTask({
        listEl: list,
        items: appendItems,
        cursor: 0,
        withHours: false
      });
      expect(list.hasAttribute("data-scroll-exit-lite")).toBe(false);
      rafQueue.shift()!(0);
      expect(list.children.length).toBe(SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD);
      expect(list.getAttribute("data-scroll-exit-lite")).toBe("1");
      cancelReadingSubtitleAppend();
    } finally {
      window.requestAnimationFrame = origRaf;
    }

    clipState.setSubtitleBody([]);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    bannerCopy.projectSubtitleList();
    expect(list.getAttribute("data-surface-mode")).toBe("transcribe-stage1");
    expect(list.hasAttribute("data-scroll-exit-lite")).toBe(false);

    const ac = new AbortController();
    const merger = pipelineMod.createProgressiveChunkMerger();
    const controller = previewSessionMod.createAsrPreviewSessionController({
      runId: 42,
      clipKey: "bilibili|BV1stage2test|2001",
      plan: { firstChunkSeconds: 600, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac.signal,
      isActive: () => true,
      onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
    });

    const chunk0 = {
      index: 0,
      startSec: 0,
      durationSec: 600,
      overlapLeadSec: 0,
      result: {
        segments: Array.from({ length: SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD - 1 }, (_, i) => ({
          start: i * 5,
          end: i * 5 + 3,
          text: `命中片段${i}的完整正文内容。`
        }))
      }
    };
    controller.handleStreamEvent({ type: "chunk-result", record: chunk0, snapshot: merger.push(chunk0) });
    expect(list.getAttribute("data-surface-mode")).toBe("transcribe-stage2");
    expect(list.querySelectorAll(".biliscript-reading-item")).toHaveLength(
      SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD - 1
    );
    expect(list.hasAttribute("data-scroll-exit-lite")).toBe(false);

    const chunk1 = {
      index: 1,
      startSec: 600,
      durationSec: 60,
      overlapLeadSec: 0,
      result: {
        segments: [{ start: 1, end: 4, text: "命中片段增量完整正文。" }]
      }
    };
    controller.handleStreamEvent({ type: "chunk-result", record: chunk1, snapshot: merger.push(chunk1) });
    expect(list.getAttribute("data-surface-mode")).toBe("transcribe-stage2");
    expect(list.querySelectorAll(".biliscript-reading-item")).toHaveLength(
      SUBTITLE_SCROLL_EXIT_LITE_THRESHOLD
    );
    expect(list.getAttribute("data-scroll-exit-lite")).toBe("1");

    bannerCopy.projectSubtitleList({ searchQuery: "命中片段增量" });
    expect(list.getAttribute("data-surface-mode")).toBe("transcribe-search");
    expect(list.hasAttribute("data-scroll-exit-lite")).toBe(false);

    bannerCopy.projectSubtitleList({ searchQuery: "命中片段" });
    expect(list.getAttribute("data-surface-mode")).toBe("transcribe-search");
    expect(list.getAttribute("data-scroll-exit-lite")).toBe("1");

    bannerCopy.projectSubtitleList({ searchQuery: "不存在的词" });
    expect(list.getAttribute("data-surface-mode")).toBe("transcribe-search");
    expect(list.hasAttribute("data-scroll-exit-lite")).toBe(false);
  });
});
