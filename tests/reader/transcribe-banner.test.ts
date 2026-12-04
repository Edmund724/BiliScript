import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountPlayerChain, mountReaderSkeleton } from "../helpers/reader-skeleton.js";
import type { TestState } from "./reader-test-env.js";

let state: TestState;
let clipState: typeof import("../../extension/core/state.js").clipState;
let transitionReaderShell: typeof import("../../extension/core/state.js").transitionReaderShell;
let shell: typeof import("../../extension/reader/index.js");
let ids: typeof import("../../extension/reader/state.js").ids;
let statusBus: typeof import("../../extension/shared/subtitle-status-bus.js");
let bannerCopy: typeof import("../../extension/reader/transcribe-banner.js");
let skeletonMod: typeof import("../../extension/reader/transcribe-skeleton.js");
let detachedMod: typeof import("../../extension/reader/detached-window.js");
let commitMod: typeof import("../../extension/subtitle/commit.js");
let clockMod: typeof import("../../extension/shared/clock-text.js");
let video: HTMLVideoElement;

async function loadReaderModules() {
  setLocationUrl(READER_MODE_URL);
  statusBus = await import("../../extension/shared/subtitle-status-bus.js");
  const stateMod = await import("../../extension/core/state.js");
  state = stateMod.state as TestState;
  clipState = stateMod.clipState;
  transitionReaderShell = stateMod.transitionReaderShell;
  shell = await import("../../extension/reader/index.js");
  ids = (await import("../../extension/reader/state.js")).ids;
  bannerCopy = await import("../../extension/reader/transcribe-banner.js");
  skeletonMod = await import("../../extension/reader/transcribe-skeleton.js");
  detachedMod = await import("../../extension/reader/detached-window.js");
  commitMod = await import("../../extension/subtitle/commit.js");
  clockMod = await import("../../extension/shared/clock-text.js");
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
    subtitleList(doc).querySelectorAll<HTMLElement>(`.${skeletonMod.TRANSCRIBE_SKELETON_ROW_CLASS}`)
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
    const firstSkeletonRoot = subtitleList().querySelector(`.${skeletonMod.TRANSCRIBE_SKELETON_CLASS}`);

    shell.updateReadingTranscribeBanner();

    expect(titleNode.textContent).toBe(bannerCopy.TRANSCRIBE_BANNER_COPY["asr-transcribing"].title);
    expect(subtitleList().querySelector(`.${skeletonMod.TRANSCRIBE_SKELETON_CLASS}`)).toBe(firstSkeletonRoot);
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
      const timeEl = row.querySelector<HTMLElement>(`.${skeletonMod.TRANSCRIBE_SKELETON_TIME_CLASS}`);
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
      Array.from(subtitleList().querySelectorAll<HTMLElement>(`.${skeletonMod.TRANSCRIBE_SKELETON_BAR_CLASS}`))
        .map((bar) => bar.style.width)
    );
    expect(barWidths.size).toBeGreaterThanOrEqual(3);

    clipState.setVideoDuration(4200);
    shell.renderReadingView();
    const hourTime = skeletonRows()[0]?.querySelector(`.${skeletonMod.TRANSCRIBE_SKELETON_TIME_CLASS}`)?.textContent;
    expect(hourTime).toBe("0:00:00");

    clipState.setVideoDuration(20);
    shell.renderReadingView();
    const shortRows = skeletonRows();
    expect(shortRows.length).toBe(6);
    const shortSeconds = shortRows.map((row) =>
      clockMod.parseClock(row.querySelector(`.${skeletonMod.TRANSCRIBE_SKELETON_TIME_CLASS}`)?.textContent)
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

    const skeletonRoot = subtitleList().querySelector<HTMLElement>(`.${skeletonMod.TRANSCRIBE_SKELETON_CLASS}`);
    expect(skeletonRoot?.classList.contains(skeletonMod.TRANSCRIBE_SKELETON_TIMELESS_CLASS)).toBe(true);
    const rows = skeletonRows();
    expect(rows).toHaveLength(6);
    rows.forEach((row) => {
      expect(row.querySelector(`.${skeletonMod.TRANSCRIBE_SKELETON_TIME_CLASS}`)).toBeNull();
      expect(row.querySelectorAll(`.${skeletonMod.TRANSCRIBE_SKELETON_BAR_CLASS}`).length).toBeGreaterThanOrEqual(1);
    });
  });

  it("骨架节点纯静态占位：aria-hidden=true、不挂真实字幕类名、点击不 seek、划词不弹窗、CSS 无变暗遮罩且适配 reduced-motion", () => {
    clipState.setVideoDuration(300);
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.renderReadingView();
    transitionReaderShell("open");
    shell.bindReadingViewVideo(video);
    video.currentTime = 42;

    const skeletonRoot = subtitleList().querySelector<HTMLElement>(`.${skeletonMod.TRANSCRIBE_SKELETON_CLASS}`)!;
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
      resolve(process.cwd(), "extension/entry/styles/reader.css"),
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
    expect(overviewBody.querySelector(`.${skeletonMod.TRANSCRIBE_SKELETON_CLASS}`)).toBeNull();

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
