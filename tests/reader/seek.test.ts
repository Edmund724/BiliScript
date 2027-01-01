import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mockPlayerRects, mountPlayerChain, mountReaderSkeleton } from "../helpers/reader-skeleton.js";
import type { TestState } from "./reader-test-env.js";

let state: TestState;
let transitionReaderShell: typeof import("@biliscript/reader/state/page-state").transitionReaderShell;
let shell: typeof import("../../apps/extension/src/reader/index.js");
let subtitleScrollFollow: typeof import("../../apps/extension/src/reader/subtitle/scroll-follow.js").subtitleScrollFollow;
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let video: HTMLVideoElement;

async function loadReaderModules() {
  setLocationUrl(READER_MODE_URL);
  const coreState = await import("@biliscript/reader/state/page-state");
  state = coreState.state as TestState;
  transitionReaderShell = coreState.transitionReaderShell;
  shell = await import("../../apps/extension/src/reader/index.js");
  subtitleScrollFollow = (await import("../../apps/extension/src/reader/subtitle/scroll-follow.js")).subtitleScrollFollow;
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  await loadReaderModules();
  mountReaderSkeleton(ids);
  video = mountPlayerChain();
  mockPlayerRects();
  state.clip.chapters = [{ title: "开场", from: 0 }];
  state.clip.subtitleBody = [
    { from: 0, to: 10, content: "大家好" },
    { from: 10, to: 30, content: "第二句" },
    { from: 30, to: 60, content: "第三句" }
  ];
  (await import("@biliscript/reader/state/tab-state")).setReaderActiveScriptTab("subtitle");
  transitionReaderShell("open");
  shell.renderReadingView();
  shell.bindReadingViewVideo(video);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

interface CurrentTimeLogEntry {
  pausedAtAssign: boolean;
  next: number;
}

function recordCurrentTimeAssignments(targetVideo: HTMLVideoElement) {
  const log: CurrentTimeLogEntry[] = [];
  let value = targetVideo.currentTime;
  Object.defineProperty(targetVideo, "currentTime", {
    configurable: true,
    get: () => value,
    set: (next: number) => {
      log.push({ pausedAtAssign: subtitleScrollFollow.isManualPaused(), next });
      value = next;
      targetVideo.dispatchEvent(new Event("timeupdate"));
    }
  });
  return log;
}

describe("seekReadingTarget 规范序", () => {
  it("清手动滚动暂停先于 currentTime 赋值（timeupdate 落在干净状态上）", () => {
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    shell.noteManualReaderInteraction(5000);
    expect(subtitleScrollFollow.isManualPaused()).toBe(true);

    const subtitleList = document.getElementById(ids.readingSubtitleList) as HTMLElement;
    Object.defineProperty(subtitleList, "clientHeight", { value: 400, configurable: true });
    Object.defineProperty(subtitleList, "scrollHeight", { value: 1200, configurable: true });
    const listScrollToSpy = vi.fn();
    subtitleList.scrollTo = listScrollToSpy;
    const scrollToSpy = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const log = recordCurrentTimeAssignments(video);
    shell.seekReadingTarget(12, { resumePlayback: false });

    expect(log).toEqual([{ pausedAtAssign: false, next: 12 }]);
    expect(readingView.getAttribute("data-biliscript-reader-follow")).toBe("auto");
    expect(listScrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ behavior: "auto" }));
    expect(scrollToSpy).not.toHaveBeenCalled();
    expect(state.reader.readingActiveSubtitleIndex).toBe(1);
  });

  it("未清暂停时同型同步会吞掉跟随滚动（回归对照：bug 形态可观察）", () => {
    const readingView = document.getElementById(ids.readingView) as HTMLElement;
    shell.noteManualReaderInteraction(5000);
    expect(subtitleScrollFollow.isManualPaused()).toBe(true);

    video.currentTime = 12;
    video.dispatchEvent(new Event("seeked"));

    expect(readingView.getAttribute("data-biliscript-reader-follow")).toBe("manual");
    expect(state.reader.readingActiveSubtitleIndex).toBe(1);
  });
});

describe("seekReadingTarget 播放策略（resumePlayback 参数化）", () => {
  it("resumePlayback:true：暂停中自动播放（阅读视图点击语义）", () => {
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];
    expect(video.paused).toBe(true);

    const seekedTo = shell.seekReadingTarget(30, { resumePlayback: true });

    expect(seekedTo).toBe(30);
    expect(video.currentTime).toBe(30);
    expect(video.play).toHaveBeenCalledTimes(1);
  });

  it("resumePlayback:false：暂停中不自动播放（侧栏 seek 语义）", () => {
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];

    shell.seekReadingTarget(30, { resumePlayback: false });

    expect(video.currentTime).toBe(30);
    expect(video.play).not.toHaveBeenCalled();
  });

  it("resumePlayback:true：正在播放时不重复 play", () => {
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];
    Object.defineProperty(video, "paused", { configurable: true, value: false });

    shell.seekReadingTarget(30, { resumePlayback: true });

    expect(video.play).not.toHaveBeenCalled();
  });

  it("jumpReadingTarget 委托深入口：等价 resumePlayback:true", () => {
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];

    shell.jumpReadingTarget(45);

    expect(video.currentTime).toBe(45);
    expect(video.play).toHaveBeenCalledTimes(1);
    expect(state.reader.readingActiveSubtitleIndex).toBe(2);
  });

  it("负数与非有限时间截断为 0，返回截断值", () => {
    expect(shell.seekReadingTarget(-5, { resumePlayback: false })).toBe(0);
    expect(video.currentTime).toBe(0);
    expect(shell.seekReadingTarget(Number.NaN, { resumePlayback: false })).toBe(0);
  });

  it("无可用视频：返回 null 并写字幕提示节点，不抛错", () => {
    document.getElementById("playerWrap")?.remove();

    const seekedTo = shell.seekReadingTarget(12, { resumePlayback: false });

    expect(seekedTo).toBeNull();
    const notice = document.getElementById(ids.readingSubtitleNotice) as HTMLElement;
    expect(notice.textContent).toBe("当前页面没有找到可联动的视频播放器。");
  });
});

describe("timestampSeekAutoPlay 统一开关与全入口行为", () => {
  it("暂停态且开关开启（默认）：seekReadingTarget、jumpReadingTarget、字幕点击均自动播放", () => {
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];
    state.patchSettings({ timestampSeekAutoPlay: true });

    shell.seekReadingTarget(15);
    expect(video.currentTime).toBe(15);
    expect(video.play).toHaveBeenCalledTimes(1);

    shell.jumpReadingTarget(35);
    expect(video.currentTime).toBe(35);
    expect(video.play).toHaveBeenCalledTimes(2);

    const subtitleItem = document.querySelector<HTMLElement>(".biliscript-reading-item[data-seconds='10']")!;
    shell.onReadingSubtitleClick(new MouseEvent("click", { bubbles: true }));
    subtitleItem.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    shell.onReadingSubtitleClick({ target: subtitleItem } as unknown as MouseEvent);
    expect(video.currentTime).toBe(10);
    expect(video.play).toHaveBeenCalledTimes(3);
  });

  it("暂停态且开关关闭：seekReadingTarget、jumpReadingTarget、字幕点击仅跳转不自动播放", () => {
    video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];
    state.patchSettings({ timestampSeekAutoPlay: false });

    shell.seekReadingTarget(15);
    expect(video.currentTime).toBe(15);
    expect(video.play).not.toHaveBeenCalled();

    shell.jumpReadingTarget(35);
    expect(video.currentTime).toBe(35);
    expect(video.play).not.toHaveBeenCalled();

    const subtitleItem = document.querySelector<HTMLElement>(".biliscript-reading-item[data-seconds='10']")!;
    shell.onReadingSubtitleClick({ target: subtitleItem } as unknown as MouseEvent);
    expect(video.currentTime).toBe(10);
    expect(video.play).not.toHaveBeenCalled();
  });

  it("播放态下无论开关开/关：跳转后均保持播放，不暂停也不重复调用 play", () => {
    const playSpy = vi.fn(() => Promise.resolve());
    const pauseSpy = vi.fn();
    video.play = playSpy as unknown as HTMLVideoElement["play"];
    video.pause = pauseSpy as unknown as HTMLVideoElement["pause"];
    Object.defineProperty(video, "paused", { configurable: true, value: false });

    state.patchSettings({ timestampSeekAutoPlay: false });
    shell.seekReadingTarget(20);
    shell.jumpReadingTarget(40);

    state.patchSettings({ timestampSeekAutoPlay: true });
    shell.seekReadingTarget(12);
    shell.jumpReadingTarget(30);

    expect(video.currentTime).toBe(30);
    expect(video.paused).toBe(false);
    expect(pauseSpy).not.toHaveBeenCalled();
    expect(playSpy).not.toHaveBeenCalled();
  });

  it("开关关闭时，单句/区间循环复读与 AI 主动播放控制不受影响", async () => {
    const { startSubtitleRangeLoop, disposeReaderPlayerSession } = await import("../../apps/extension/src/reader/player-session.js");
    const { createVideoPlayerController } = await import("../../apps/extension/src/reader/video-player-controller.js");
    let paused = true;
    const playSpy = vi.fn(() => {
      paused = false;
      return Promise.resolve();
    });
    video.play = playSpy as unknown as HTMLVideoElement["play"];
    Object.defineProperty(video, "paused", { configurable: true, get: () => paused });
    Object.defineProperty(video, "readyState", { configurable: true, value: 4 });
    Object.defineProperty(video, "duration", { configurable: true, value: 120 });

    state.patchSettings({ timestampSeekAutoPlay: false });

    const loopResult = await startSubtitleRangeLoop(1, 1);
    expect(loopResult?.ok).toBe(true);
    expect(video.currentTime).toBe(10);
    expect(playSpy).toHaveBeenCalledTimes(1);
    disposeReaderPlayerSession();

    paused = true;
    const controller = createVideoPlayerController({
      getVideo: () => video,
      getSite: () => "bilibili",
      getVideoKey: () => "BV1test:1"
    });
    const aiPlayResult = await controller.executeCommand({ action: "play" });
    expect(aiPlayResult.ok).toBe(true);
    expect(playSpy).toHaveBeenCalledTimes(2);
    controller.dispose();
  });
});
