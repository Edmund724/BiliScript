import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import { clipState, state } from "../../extension/core/state.js";
import {
  bindReadingExplainEvents,
  buildExplainCardHostHtml,
  buildExplainPopHtml,
  unbindReadingExplainEvents
} from "../../extension/reader/explain-pop-ui.js";
import {
  disposeReaderPlayerSession,
  ensureReaderPlayerSession,
  startSubtitleRangeLoop,
  toggleCurrentSubtitleLoop
} from "../../extension/reader/player-session.js";

vi.mock("../../extension/ui/reader-gate.js", () => ({
  withReader: (_label: string | null, fn: (reader: { startSubtitleRangeLoop: typeof startSubtitleRangeLoop }) => unknown) => {
    void fn({ startSubtitleRangeLoop });
  }
}));
import { ids } from "../../extension/reader/state.js";
import { onReadingSubtitleClick } from "../../extension/reader/sync.js";
import { getActiveVideoPlayerController } from "../../extension/reader/video-player-controller.js";
import {
  resetActiveReaderHost,
  setActiveReaderHost
} from "../../extension/shared/active-host.js";

function createFakeVideo(doc: Document = document, duration = 120): HTMLVideoElement {
  const video = doc.createElement("video");
  let currentTime = 0;
  let paused = true;
  Object.defineProperty(video, "readyState", { value: 4, configurable: true });
  Object.defineProperty(video, "duration", { value: duration, configurable: true });
  Object.defineProperty(video, "paused", {
    get: () => paused,
    configurable: true
  });
  Object.defineProperty(video, "currentTime", {
    get: () => currentTime,
    set: (v: number) => {
      currentTime = Number(v);
    },
    configurable: true
  });
  video.play = vi.fn(async () => {
    paused = false;
  });
  video.pause = vi.fn(() => {
    paused = true;
  });
  doc.body.appendChild(video);
  return video;
}

function mountReaderSubtitleDom(doc: Document = document): void {
  doc.body.innerHTML = `
    <section id="${ids.readingView}">
      <aside id="${ids.readingScriptPanel}">
        <header class="biliscript-reading-header"></header>
        <div id="${ids.readingTabBodySubtitle}" class="biliscript-reading-tab-body is-active">
          <div id="${ids.readingSubtitleList}">
            <button type="button" class="biliscript-reading-item" data-index="0" data-seconds="10">
              <span class="biliscript-reading-time">00:10</span>
              <span class="biliscript-reading-text">First sentence here</span>
            </button>
            <button type="button" class="biliscript-reading-item" data-index="1" data-seconds="14">
              <span class="biliscript-reading-time">00:14</span>
              <span class="biliscript-reading-text">Second sentence here</span>
            </button>
            <button type="button" class="biliscript-reading-item" data-index="2" data-seconds="17.05">
              <span class="biliscript-reading-time">00:17</span>
              <span class="biliscript-reading-text">Third sentence close</span>
            </button>
            <button type="button" class="biliscript-reading-item" data-index="3" data-seconds="25">
              <span class="biliscript-reading-time">00:25</span>
              <span class="biliscript-reading-text">Fourth sentence far away</span>
            </button>
          </div>
        </div>
        <div id="${ids.readingTabBodyOverview}" class="biliscript-reading-tab-body" hidden>
          <div id="${ids.readingOverviewBody}"></div>
        </div>
        ${buildExplainPopHtml()}
        ${buildExplainCardHostHtml()}
      </aside>
    </section>
  `;
}

describe("字幕划词区间复读、句尾防吞音垫片与点外自动解绑（#87）", () => {
  beforeEach(() => {
    resetModuleState();
    resetActiveReaderHost();
    document.body.innerHTML = "";
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
  });

  afterEach(() => {
    unbindReadingExplainEvents();
    disposeReaderPlayerSession("panel-close");
    resetActiveReaderHost();
  });

  it("跨多句划词点击区间复读启动 ab-loop、展示状态条并施加 +0.2s 垫片与下一句边界钳制", async () => {
    mountReaderSubtitleDom();
    const video = createFakeVideo(document, 30);
    state.reader.readingVideoEl = video;
    clipState.setSite("bilibili");
    clipState.setBvid("BV1loop00001");
    clipState.setSubtitleBody([
      { from: 10, to: 13.5, content: "First sentence here" },
      { from: 14, to: 17.0, content: "Second sentence here" },
      { from: 17.05, to: 19.9, content: "Third sentence close" },
      { from: 25, to: 29.95, content: "Fourth sentence far away" }
    ]);

    ensureReaderPlayerSession();
    bindReadingExplainEvents();

    // 1. 拖选第 0 句到第 1 句：第 1 句 rawTo = 17.0，下一句 from = 17.05，钳制为 min(17.2, 17.05 + 0.08) = 17.13
    const texts = document.querySelectorAll(".biliscript-reading-text");
    const range = document.createRange();
    range.setStart(texts[0]!.firstChild as Text, 0);
    range.setEnd(texts[1]!.firstChild as Text, 6);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));

    const pop = document.getElementById(ids.readingExplainPop)!;
    expect(pop.hidden).toBe(false);
    pop.querySelector<HTMLButtonElement>('[data-selection-action="ab-loop"]')!.click();

    await vi.waitFor(
      () => {
        const state = getActiveVideoPlayerController()?.getRangeState();
        expect(state?.mode).toBe("ab-loop");
      },
      { timeout: 5000 }
    );

    const loopState = getActiveVideoPlayerController()!.getRangeState();
    expect(loopState.mode).toBe("ab-loop");
    if (loopState.mode === "ab-loop") {
      expect(loopState.from).toBeCloseTo(10, 5);
      expect(loopState.to).toBeCloseTo(17.13, 5);
    }
    expect(video.currentTime).toBeCloseTo(10, 5);
    expect(video.paused).toBe(false);

    const loopBar = document.querySelector<HTMLElement>(".chat-player-loop-bar");
    expect(loopBar).not.toBeNull();
    expect(loopBar?.hidden).toBe(false);
    expect(loopBar?.textContent).toContain("AB 复读中 00:10 - 00:17");

    // 确认逐行字幕零新增按钮节点
    document.querySelectorAll(".biliscript-reading-item").forEach((item) => {
      expect(item.querySelectorAll("button").length).toBe(0);
    });

    // 2. 第 0 句单句：rawTo = 13.5，下一句 from = 14.0 -> 13.5 + 0.2 = 13.7 <= 14.08
    await startSubtitleRangeLoop(0, 0);
    const singleState = getActiveVideoPlayerController()!.getRangeState();
    expect(singleState.mode).toBe("ab-loop");
    if (singleState.mode === "ab-loop") {
      expect(singleState.from).toBeCloseTo(10, 5);
      expect(singleState.to).toBeCloseTo(13.7, 5);
    }

    // 3. 尾句贴近视频总时长 30s：rawTo = 29.95 -> 钳制为 30
    await startSubtitleRangeLoop(3, 3);
    const tailState = getActiveVideoPlayerController()!.getRangeState();
    expect(tailState.mode).toBe("ab-loop");
    if (tailState.mode === "ab-loop") {
      expect(tailState.from).toBeCloseTo(25, 5);
      expect(tailState.to).toBeCloseTo(30, 5);
    }
  });

  it("ab-loop 激活期间点击区间内字幕保留循环，点击区间外字幕自动退出循环并跳播", async () => {
    mountReaderSubtitleDom();
    const video = createFakeVideo(document, 120);
    state.reader.readingVideoEl = video;
    clipState.setSite("bilibili");
    clipState.setBvid("BV1loop00002");
    clipState.setSubtitleBody([
      { from: 10, to: 13.5, content: "First sentence here" },
      { from: 14, to: 17.0, content: "Second sentence here" },
      { from: 17.05, to: 19.9, content: "Third sentence close" },
      { from: 25, to: 28, content: "Fourth sentence far away" }
    ]);

    ensureReaderPlayerSession();
    await startSubtitleRangeLoop(0, 1);
    expect(getActiveVideoPlayerController()?.getRangeState().mode).toBe("ab-loop");

    const items = document.querySelectorAll<HTMLElement>(".biliscript-reading-item");

    // 点击区间内第 1 句（from = 14，在 [10 - 0.05, 17.13 + 0.05] 内）-> 跳播但保留 ab-loop
    onReadingSubtitleClick({ target: items[1]! } as unknown as MouseEvent);
    expect(video.currentTime).toBeCloseTo(14, 5);
    expect(getActiveVideoPlayerController()?.getRangeState().mode).toBe("ab-loop");

    // 点击区间外第 3 句（from = 25，在区间外）-> 自动退出 ab-loop 并跳播到 25
    onReadingSubtitleClick({ target: items[3]! } as unknown as MouseEvent);
    expect(getActiveVideoPlayerController()?.getRangeState()).toEqual({ mode: "idle" });
    expect(video.currentTime).toBeCloseTo(25, 5);
    expect(document.querySelector<HTMLElement>(".chat-player-loop-bar")?.hidden).toBe(true);
  });

  it("独立窗口双宿主下跨文档同步循环状态条并支持点击区间外字幕自动解绑", async () => {
    const video = createFakeVideo(document, 120);
    state.reader.readingVideoEl = video;
    clipState.setSite("bilibili");
    clipState.setBvid("BV1loop00003");
    clipState.setSubtitleBody([
      { from: 10, to: 13.5, content: "First sentence here" },
      { from: 14, to: 17.0, content: "Second sentence here" },
      { from: 17.05, to: 19.9, content: "Third sentence close" },
      { from: 25, to: 28, content: "Fourth sentence far away" }
    ]);

    const detachedDoc = document.implementation.createHTMLDocument("detached");
    mountReaderSubtitleDom(detachedDoc);
    const fakeDetachedWin = {
      document: detachedDoc,
      getSelection: () => detachedDoc.getSelection?.() ?? null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      focus: vi.fn(),
      innerWidth: 520,
      innerHeight: 800
    } as unknown as Window;
    setActiveReaderHost(detachedDoc, fakeDetachedWin);

    ensureReaderPlayerSession();
    await startSubtitleRangeLoop(0, 1);

    const detachedBar = detachedDoc.querySelector<HTMLElement>(".chat-player-loop-bar");
    expect(detachedBar).not.toBeNull();
    expect(detachedBar?.ownerDocument).toBe(detachedDoc);
    expect(detachedBar?.hidden).toBe(false);
    expect(video.currentTime).toBeCloseTo(10, 5);

    const detachedItems = detachedDoc.querySelectorAll<HTMLElement>(".biliscript-reading-item");
    onReadingSubtitleClick({ target: detachedItems[3]! } as unknown as MouseEvent);
    expect(getActiveVideoPlayerController()?.getRangeState()).toEqual({ mode: "idle" });
    expect(detachedBar?.hidden).toBe(true);
    expect(video.currentTime).toBeCloseTo(25, 5);
  });
});

describe("Alt+L 单句复读 / 退出复读切换状态机（#93）", () => {
  beforeEach(() => {
    resetModuleState();
    resetActiveReaderHost();
    document.body.innerHTML = "";
  });

  afterEach(() => {
    disposeReaderPlayerSession("panel-close");
    resetActiveReaderHost();
  });

  it("在句中触发锁入单句 ab-loop 并恢复播放，再次触发立即退出；句间暂停自动回退最近上一句", async () => {
    mountReaderSubtitleDom();
    const video = createFakeVideo(document, 120);
    state.reader.readingVideoEl = video;
    clipState.setSite("bilibili");
    clipState.setBvid("BV1loop00093");
    clipState.setSubtitleBody([
      { from: 10, to: 13.5, content: "First sentence here" },
      { from: 14, to: 17.0, content: "Second sentence here" },
      { from: 17.05, to: 19.9, content: "Third sentence close" }
    ]);

    // 1. 句中暂停于 11.2s -> 锁入第 0 句 [10, 13.7]，并自动恢复播放
    video.currentTime = 11.2;
    expect(video.paused).toBe(true);
    const enterRes = await toggleCurrentSubtitleLoop();
    expect(enterRes.status).toBe("started");
    const state1 = getActiveVideoPlayerController()!.getRangeState();
    expect(state1.mode).toBe("ab-loop");
    if (state1.mode === "ab-loop") {
      expect(state1.from).toBeCloseTo(10, 5);
      expect(state1.to).toBeCloseTo(13.7, 5);
    }
    expect(video.currentTime).toBeCloseTo(10, 5);
    expect(video.paused).toBe(false);
    expect(document.querySelector<HTMLElement>(".chat-player-loop-bar")?.hidden).toBe(false);

    // 2. 再次触发 -> 退出循环，状态条隐藏
    const exitRes = await toggleCurrentSubtitleLoop();
    expect(exitRes.status).toBe("stopped");
    expect(getActiveVideoPlayerController()!.getRangeState()).toEqual({ mode: "idle" });
    expect(document.querySelector<HTMLElement>(".chat-player-loop-bar")?.hidden).toBe(true);

    // 3. 暂停在两句空隙 13.8s（第 0 句 13.5s 结束，第 1 句 14.0s 开始）-> 回退锁入最近上一句（第 0 句）
    video.pause();
    video.currentTime = 13.8;
    const gapRes = await toggleCurrentSubtitleLoop();
    expect(gapRes.status).toBe("started");
    const state2 = getActiveVideoPlayerController()!.getRangeState();
    expect(state2.mode).toBe("ab-loop");
    if (state2.mode === "ab-loop") {
      expect(state2.from).toBeCloseTo(10, 5);
      expect(state2.to).toBeCloseTo(13.7, 5);
    }
    expect(video.paused).toBe(false);

    // 4. 退出后测试首句前 2s 内（8.5s，首句 10s）-> 锁入首句
    await toggleCurrentSubtitleLoop();
    video.currentTime = 8.5;
    const preFirstRes = await toggleCurrentSubtitleLoop();
    expect(preFirstRes.status).toBe("started");
    const state3 = getActiveVideoPlayerController()!.getRangeState();
    expect(state3.mode).toBe("ab-loop");
    if (state3.mode === "ab-loop") {
      expect(state3.from).toBeCloseTo(10, 5);
    }
  });

  it("无字幕视频触发给出轻量提示不抛错；若正处于对话触发的 ab-loop 仍可一键退出", async () => {
    mountReaderSubtitleDom();
    const video = createFakeVideo(document, 120);
    state.reader.readingVideoEl = video;
    clipState.setSite("bilibili");
    clipState.setBvid("BV1nosub0093");
    clipState.setSubtitleBody([]);

    const noSubRes = await toggleCurrentSubtitleLoop();
    expect(noSubRes.status).toBe("no-subtitle");
    expect(getActiveVideoPlayerController()?.getRangeState()).toEqual({ mode: "idle" });

    // 模拟对话工具在无字幕视频上启动了 ab-loop
    const { controller } = ensureReaderPlayerSession();
    await controller.startAbLoop({ from: 20, to: 30, label: "AI 复读片段" });
    expect(controller.getRangeState().mode).toBe("ab-loop");

    // 此时按 Alt+L 仍可正常退出
    const exitRes = await toggleCurrentSubtitleLoop();
    expect(exitRes.status).toBe("stopped");
    expect(controller.getRangeState()).toEqual({ mode: "idle" });
  });
});
