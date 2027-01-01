import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { mountPlayerChain, mountReaderSkeleton } from "../helpers/reader-skeleton.js";
import { DEFAULT_SETTINGS } from "@biliscript/core/settings/defaults";
import type { TestState } from "./reader-test-env.js";

let state: TestState;
let clipState: typeof import("@biliscript/reader/state/page-state").clipState;
let shell: typeof import("../../apps/extension/src/reader/index.js");
let ids: typeof import("@biliscript/reader/shared/dom-ids").ids;
let readerState: typeof import("@biliscript/reader/state/tab-state");
let uiRenderer: typeof import("../../apps/extension/src/ui/ui-renderer.js");
let video: HTMLVideoElement;

let rafPending: Map<number, (time: number) => void>;
let rafNextId: number;
let originalRaf: typeof window.requestAnimationFrame;
let originalCancelRaf: typeof window.cancelAnimationFrame;

function installFakeRaf() {
  rafPending = new Map();
  rafNextId = 0;
  originalRaf = window.requestAnimationFrame;
  originalCancelRaf = window.cancelAnimationFrame;
  window.requestAnimationFrame = (cb: (time: number) => void) => {
    rafNextId += 1;
    rafPending.set(rafNextId, cb);
    return rafNextId;
  };
  window.cancelAnimationFrame = (id: number) => {
    rafPending.delete(id);
  };
}

function flushAnimationFrames(maxRounds = 30) {
  let rounds = 0;
  while (rafPending.size > 0 && rounds < maxRounds) {
    const entries = [...rafPending.entries()];
    entries.forEach(([id, cb]) => {
      rafPending.delete(id);
      cb(0);
    });
    rounds += 1;
  }
  if (rafPending.size > 0) {
    throw new Error(`rAF queue did not drain after ${maxRounds} rounds`);
  }
}

async function loadReaderModules() {
  setLocationUrl(READER_MODE_URL);
  const coreState = await import("@biliscript/reader/state/page-state");
  state = coreState.state as TestState;
  clipState = coreState.clipState;
  shell = await import("../../apps/extension/src/reader/index.js");
  readerState = await import("@biliscript/reader/state/tab-state");
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  uiRenderer = await import("../../apps/extension/src/ui/ui-renderer.js");
}

function switchReaderScriptTab(tab: "subtitle" | "overview"): void {
  readerState.setReaderActiveScriptTab(tab);
  uiRenderer.setReaderScriptTab(tab);
}

function subtitleList(): HTMLElement {
  return document.getElementById(ids.readingSubtitleList) as HTMLElement;
}

function renderedItemCount(): number {
  return subtitleList().querySelectorAll(".biliscript-reading-item").length;
}

function searchMarks(): NodeListOf<HTMLElement> {
  return subtitleList().querySelectorAll("mark.biliscript-reading-search-hit");
}

function currentMark(): HTMLElement | null {
  return subtitleList().querySelector("mark.biliscript-reading-search-hit.search-current");
}

function searchInput(): HTMLInputElement {
  return document.getElementById(ids.readingSearchInput) as HTMLInputElement;
}

function searchCount(): string {
  return (document.getElementById(ids.readingSearchCount) as HTMLElement).textContent || "";
}

function seedBody() {
  state.clip.subtitleBody = [
    { from: 0, to: 2, content: "开场白普通句" },
    { from: 2, to: 4, content: "这里提到目标词甲" },
    { from: 4, to: 6, content: "目标词乙也在这里" }
  ];
}

function mountBindExtras() {
  const readingView = document.getElementById(ids.readingView) as HTMLElement;
  const readingThemeSelect = document.createElement("button");
  readingThemeSelect.id = ids.readingThemeSelect;
  readingView.appendChild(readingThemeSelect);
  const readingCloseBtn = document.createElement("button");
  readingCloseBtn.id = ids.readingCloseBtn;
  readingView.appendChild(readingCloseBtn);

  const panel = document.createElement("div");
  panel.id = "biliscript-panel";
  document.body.appendChild(panel);
  (
    [
      ["biliscript-close-btn", "button"],
      ["biliscript-refresh-btn", "button"],
      ["biliscript-subtitle-select", "select"],
      ["biliscript-copy-btn", "button"],
      ["biliscript-download-btn", "button"],
      ["biliscript-settings-btn", "button"]
    ] as [string, keyof HTMLElementTagNameMap][]
  ).forEach(([id, tag]) => {
    const node = document.createElement(tag);
    node.id = id;
    panel.appendChild(node);
  });
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  await loadReaderModules();
  mountReaderSkeleton(ids);
  readerState.setReaderActiveScriptTab("subtitle");
  video = mountPlayerChain();
  installFakeRaf();
  Element.prototype.scrollIntoView = () => {};
  seedBody();
});

afterEach(() => {
  window.requestAnimationFrame = originalRaf;
  window.cancelAnimationFrame = originalCancelRaf;
  document.body.innerHTML = "";
  clipState?.clearSecondarySubtitle();
  state?.setSettings({ ...DEFAULT_SETTINGS });
  vi.restoreAllMocks();
});

describe("字幕句内搜索", () => {
  it("大小写不敏感字面量匹配：命中计数 + 当前命中 mark + 控件可用", () => {
    state.clip.subtitleBody = [
      { from: 0, to: 2, content: "Alpha 命中" },
      { from: 2, to: 4, content: "alpha 也命中" },
      { from: 4, to: 6, content: "不含该词" }
    ];
    shell.renderReadingView();
    searchInput().value = "ALPHA";
    shell.refreshReadingSubtitleSearch();

    expect(searchMarks().length).toBe(2);
    expect(currentMark()?.textContent).toBe("Alpha");
    expect(searchCount()).toBe("1 / 2");
    expect((document.getElementById(ids.readingSearchPrevBtn) as HTMLButtonElement).disabled).toBe(false);
    expect((document.getElementById(ids.readingSearchNextBtn) as HTMLButtonElement).disabled).toBe(false);
  });

  it("正则元字符按字面量匹配：a.b 不命中 axb", () => {
    state.clip.subtitleBody = [
      { from: 0, to: 2, content: "字面 a.b 出现" },
      { from: 2, to: 4, content: "中间 axb 不算" }
    ];
    shell.renderReadingView();
    searchInput().value = "a.b";
    shell.refreshReadingSubtitleSearch();

    expect(searchMarks().length).toBe(1);
    expect(currentMark()?.textContent).toBe("a.b");
    expect(searchCount()).toBe("1 / 1");
  });

  it("无匹配：计数显示「无匹配」，上/下一条禁用", () => {
    shell.renderReadingView();
    searchInput().value = "不存在的词";
    shell.refreshReadingSubtitleSearch();

    expect(searchMarks().length).toBe(0);
    expect(searchCount()).toBe("无匹配");
    expect((document.getElementById(ids.readingSearchPrevBtn) as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById(ids.readingSearchNextBtn) as HTMLButtonElement).disabled).toBe(true);
  });

  it("搜索覆盖未渲染条目：800 条里未上屏的命中也计入，下一条先同步补渲染", () => {
    const body = [];
    for (let i = 0; i < 800; i += 1) {
      const content = i === 5 ? "独特目标词甲" : i === 600 ? "独特目标词乙" : `普通句${i}`;
      body.push({ from: i * 2, to: i * 2 + 1.9, content });
    }
    state.clip.subtitleBody = body;
    shell.renderReadingView();
    expect(renderedItemCount()).toBe(120);

    searchInput().value = "目标词";
    shell.refreshReadingSubtitleSearch();
    expect(searchCount()).toBe("1 / 2");

    shell.moveReadingSubtitleSearch(1);
    expect(renderedItemCount()).toBe(320);
    expect(searchCount()).toBe("2 / 2");
    expect(subtitleList().querySelector(".search-current")).toBeNull();

    flushAnimationFrames();
    const hitMark = subtitleList().querySelector(
      '[data-index="600"] mark.biliscript-reading-search-hit'
    );
    expect(hitMark?.textContent).toBe("目标词");

    shell.refreshReadingSubtitleSearch({ preserveIndex: true, scroll: false });
    const hit = subtitleList().querySelector(
      '[data-index="600"] mark.biliscript-reading-search-hit.search-current'
    );
    expect(hit?.textContent).toBe("目标词");
  });

  it("搜索激活期间后续批次渲染的条目自动带高亮", () => {
    const body = [];
    for (let i = 0; i < 800; i += 1) {
      body.push({ from: i * 2, to: i * 2 + 1.9, content: `关键词第${i}条` });
    }
    state.clip.subtitleBody = body;
    shell.renderReadingView();
    searchInput().value = "关键词";
    shell.refreshReadingSubtitleSearch();
    expect(searchMarks().length).toBe(120);

    flushAnimationFrames();
    expect(renderedItemCount()).toBe(800);
    expect(searchMarks().length).toBe(800);
    expect(subtitleList().querySelector('[data-index="700"] mark.biliscript-reading-search-hit')).not.toBe(null);
  }, 20000);

  it("清除搜索恢复原文本：无 mark 残留，textContent 逐字还原", () => {
    shell.renderReadingView();
    searchInput().value = "目标词";
    shell.refreshReadingSubtitleSearch();
    expect(searchMarks().length).toBeGreaterThan(0);

    searchInput().value = "";
    shell.refreshReadingSubtitleSearch();
    expect(searchMarks().length).toBe(0);
    expect(searchCount()).toBe("");
    expect(
      (subtitleList().querySelector('[data-index="1"] .biliscript-reading-text') as HTMLElement).textContent
    ).toBe("这里提到目标词甲");
  });

  it("renderReadingView 重渲后搜索重放：高亮与计数保持", () => {
    shell.renderReadingView();
    searchInput().value = "目标词";
    shell.refreshReadingSubtitleSearch();
    expect(searchCount()).toBe("1 / 2");

    shell.renderReadingView();
    expect(searchMarks().length).toBeGreaterThan(0);
    expect(searchCount()).toBe("1 / 2");
    expect(currentMark()).not.toBe(null);
  });

  it("字幕 tab 隐藏时搜索状态维持，切回原样", () => {
    shell.renderReadingView();
    searchInput().value = "目标词";
    shell.refreshReadingSubtitleSearch();
    const marksBefore = searchMarks().length;

    switchReaderScriptTab("overview");
    expect(searchInput().value).toBe("目标词");
    expect(searchMarks().length).toBe(marksBefore);
    expect(searchCount()).toBe("1 / 2");

    switchReaderScriptTab("subtitle");
    expect(searchMarks().length).toBe(marksBefore);
    expect(currentMark()).not.toBe(null);
  });

  it("真实事件绑定：input 刷新 + Enter 循环导航", async () => {
    shell.renderReadingView();
    mountBindExtras();
    uiRenderer.bindUiEvents();

    searchInput().value = "目标词";
    searchInput().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(searchCount()).toBe("1 / 2"));

    searchInput().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    );
    await vi.waitFor(() => expect(searchCount()).toBe("2 / 2"));
    expect(
      subtitleList().querySelector('[data-index="2"] mark.biliscript-reading-search-hit.search-current')
    ).not.toBe(null);
  });

  it("真实事件绑定：Escape 清输入恢复文本", async () => {
    shell.renderReadingView();
    mountBindExtras();
    uiRenderer.bindUiEvents();

    searchInput().value = "目标词";
    searchInput().dispatchEvent(new Event("input", { bubbles: true }));
    await vi.waitFor(() => expect(searchMarks().length).toBeGreaterThan(0));

    searchInput().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
    await vi.waitFor(() => expect(searchMarks().length).toBe(0));
    expect(searchInput().value).toBe("");
  });
});

describe("字幕句内搜索防抖接线", () => {
  function flushDebounceWindow(): void {
    vi.runAllTimers();
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function settle(): Promise<void> {
    for (let i = 0; i < 50; i += 1) {
      await Promise.resolve();
    }
  }

  async function bindRealEvents() {
    shell.renderReadingView();
    mountBindExtras();
    uiRenderer.bindUiEvents();
  }

  it("input 停顿 180ms 后 refresh 恰一次（非逐键）", async () => {
    await bindRealEvents();
    searchInput().value = "目标词";
    searchInput().dispatchEvent(new Event("input", { bubbles: true }));
    vi.advanceTimersByTime(179);
    expect(searchCount()).toBe("");
    vi.advanceTimersByTime(1);
    await settle();
    expect(searchCount()).toBe("1 / 2");
  });

  it("防抖窗口内多键合并为停顿后一次", async () => {
    await bindRealEvents();
    for (const ch of ["目", "标", "词"]) {
      searchInput().value = searchInput().value + ch;
      searchInput().dispatchEvent(new Event("input", { bubbles: true }));
      vi.advanceTimersByTime(100);
    }
    expect(searchCount()).toBe("");
    vi.advanceTimersByTime(80);
    await settle();
    expect(searchCount()).toBe("1 / 2");
  });

  it("防抖窗口内按 Enter：先冲刷新词再导航（不作用于旧词 matches）", async () => {
    await bindRealEvents();
    searchInput().value = "目标词";
    searchInput().dispatchEvent(new Event("input", { bubbles: true }));
    flushDebounceWindow();
    await settle();
    expect(searchCount()).toBe("1 / 2");

    searchInput().value = "目标词乙";
    searchInput().dispatchEvent(new Event("input", { bubbles: true }));
    searchInput().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })
    );
    await settle();
    expect(searchCount()).toBe("1 / 1");
    expect(
      subtitleList().querySelector('[data-index="2"] mark.biliscript-reading-search-hit.search-current')
    ).not.toBe(null);
    flushDebounceWindow();
    await settle();
    expect(searchCount()).toBe("1 / 1");
  });

  it("防抖窗口内按 prev/next：先冲刷新词再导航", async () => {
    await bindRealEvents();
    searchInput().value = "目标词";
    searchInput().dispatchEvent(new Event("input", { bubbles: true }));
    flushDebounceWindow();
    await settle();
    expect(searchCount()).toBe("1 / 2");

    searchInput().value = "目标词乙";
    searchInput().dispatchEvent(new Event("input", { bubbles: true }));
    (document.getElementById(ids.readingSearchNextBtn) as HTMLButtonElement).click();
    await settle();
    await settle();
    expect(searchCount()).toBe("1 / 1");
  });

  it("防抖窗口内按 Escape：冲刷后清空（高亮与计时器无残留）", async () => {
    await bindRealEvents();
    searchInput().value = "目标词乙";
    searchInput().dispatchEvent(new Event("input", { bubbles: true }));
    searchInput().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
    );
    await settle();
    expect(searchInput().value).toBe("");
    expect(searchMarks().length).toBe(0);
    expect(searchCount()).toBe("");
    flushDebounceWindow();
    await settle();
    expect(searchMarks().length).toBe(0);
  });
});

describe("字幕句内搜索空查询快速路径", () => {
  it("持续空态：稳态重渲与 refresh 不触发高亮扫描、列表 normalize 或当前命中扫描，且控制区保持收敛", () => {
    shell.renderReadingView();
    expect(searchInput().value).toBe("");
    expect(searchCount()).toBe("");
    expect((document.getElementById(ids.readingSearchPrevBtn) as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById(ids.readingSearchNextBtn) as HTMLButtonElement).disabled).toBe(true);

    const list = subtitleList();
    const normalizeSpy = vi.spyOn(list, "normalize");
    const querySpy = vi.spyOn(list, "querySelectorAll");

    shell.refreshReadingSubtitleSearch({ scroll: false });
    shell.refreshReadingSubtitleSearch({ scroll: false });

    expect(normalizeSpy).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
    expect(searchCount()).toBe("");
    expect((document.getElementById(ids.readingSearchPrevBtn) as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById(ids.readingSearchNextBtn) as HTMLButtonElement).disabled).toBe(true);
  });

  it("非空后清空：完整清理主行、副行、mark 和当前命中类名，后续稳态重渲进入快速路径", () => {
    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true, secondarySubtitleLang: "en-US" });
    clipState.applySecondarySubtitle({
      id: "en",
      url: "https://sub/ai-en.json",
      body: [{ from: 2, to: 4, content: "secondary 目标词 hit" }]
    });
    shell.renderReadingView();

    searchInput().value = "目标词";
    shell.refreshReadingSubtitleSearch();

    expect(searchMarks().length).toBeGreaterThanOrEqual(2);
    expect(subtitleList().querySelector(".search-current")).not.toBeNull();
    expect(searchCount()).toContain("1 /");

    searchInput().value = "";
    shell.refreshReadingSubtitleSearch();

    expect(searchMarks().length).toBe(0);
    expect(subtitleList().querySelector(".search-current")).toBeNull();
    expect(searchCount()).toBe("");
    expect((document.getElementById(ids.readingSearchPrevBtn) as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById(ids.readingSearchNextBtn) as HTMLButtonElement).disabled).toBe(true);

    const item1 = subtitleList().querySelector('[data-index="1"]') as HTMLElement;
    expect(item1.querySelector(".biliscript-reading-text")?.textContent).toContain("这里提到目标词甲");
    const subtext = item1.querySelector(".biliscript-reading-subtext") as HTMLElement;
    expect(subtext).not.toBeNull();
    expect(subtext.getAttribute("data-state")).toBe("ready");
    expect(subtext.textContent).toBe("secondary 目标词 hit");
    expect(subtext.querySelectorAll("mark").length).toBe(0);

    const list = subtitleList();
    const normalizeSpy = vi.spyOn(list, "normalize");
    const querySpy = vi.spyOn(list, "querySelectorAll");

    shell.refreshReadingSubtitleSearch({ scroll: false });
    expect(normalizeSpy).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
  });

  it("无结果后清空：无匹配态清空后控制区正确恢复，后续稳态重渲进入快速路径", () => {
    shell.renderReadingView();

    searchInput().value = "绝对不存在的搜索词xyz";
    shell.refreshReadingSubtitleSearch();

    expect(searchMarks().length).toBe(0);
    expect(searchCount()).toBe("无匹配");
    expect((document.getElementById(ids.readingSearchPrevBtn) as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById(ids.readingSearchNextBtn) as HTMLButtonElement).disabled).toBe(true);

    searchInput().value = "";
    shell.refreshReadingSubtitleSearch();

    expect(searchCount()).toBe("");
    expect((document.getElementById(ids.readingSearchPrevBtn) as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById(ids.readingSearchNextBtn) as HTMLButtonElement).disabled).toBe(true);

    const list = subtitleList();
    const normalizeSpy = vi.spyOn(list, "normalize");
    const querySpy = vi.spyOn(list, "querySelectorAll");

    shell.refreshReadingSubtitleSearch({ scroll: false });
    expect(normalizeSpy).not.toHaveBeenCalled();
    expect(querySpy).not.toHaveBeenCalled();
  });
});

describe("字幕句内搜索条目索引与命中范围复用", () => {
  it("首批渲染同步维护条目索引，查找命中条目不走全兄弟属性扫描", () => {
    shell.renderReadingView();
    searchInput().value = "目标词";

    const list = subtitleList();
    const querySpy = vi.spyOn(list, "querySelector");
    shell.refreshReadingSubtitleSearch({ scroll: false });

    expect(querySpy).not.toHaveBeenCalled();
    expect(searchMarks().length).toBe(2);
  });

  it("同条目多个命中（含双语副行）时顺序与 DOM mark 保持一致，循环导航依次推进", () => {
    state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: true, secondarySubtitleLang: "en-US" });
    state.clip.subtitleBody = [
      { from: 0, to: 2, content: "目标词首部 与 目标词尾部" }
    ];
    clipState.applySecondarySubtitle({
      id: "en",
      url: "https://sub/ai-en.json",
      body: [{ from: 0, to: 2, content: "target 目标词 one and 目标词 two" }]
    });

    shell.renderReadingView();
    searchInput().value = "目标词";
    shell.refreshReadingSubtitleSearch({ scroll: false });

    expect(searchCount()).toBe("1 / 4");
    expect(searchMarks().length).toBe(4);

    const marks = Array.from(searchMarks());
    expect(currentMark()).toBe(marks[0]);

    shell.moveReadingSubtitleSearch(1);
    expect(searchCount()).toBe("2 / 4");
    expect(currentMark()).toBe(marks[1]);

    shell.moveReadingSubtitleSearch(1);
    expect(searchCount()).toBe("3 / 4");
    expect(currentMark()).toBe(marks[2]);

    shell.moveReadingSubtitleSearch(1);
    expect(searchCount()).toBe("4 / 4");
    expect(currentMark()).toBe(marks[3]);

    shell.moveReadingSubtitleSearch(1);
    expect(searchCount()).toBe("1 / 4");
    expect(currentMark()).toBe(marks[0]);
  });

  it("整表重建清除上一代索引与当前命中引用，不会返回失效节点", () => {
    shell.renderReadingView();
    searchInput().value = "目标词";
    shell.refreshReadingSubtitleSearch({ scroll: false });

    const oldFirstItem = subtitleList().querySelector('[data-index="1"]') as HTMLElement;
    expect(oldFirstItem).not.toBeNull();

    shell.renderReadingView();

    const newFirstItem = subtitleList().querySelector('[data-index="1"]') as HTMLElement;
    expect(newFirstItem).not.toBeNull();
    expect(newFirstItem).not.toBe(oldFirstItem);

    shell.refreshReadingSubtitleSearch({ scroll: false });
    expect(currentMark()?.closest('[data-index="1"]')).toBe(newFirstItem);
    expect(oldFirstItem.classList.contains("search-current")).toBe(false);
  });
});

describe("转写预览期感知骨架的面板关键词搜索 (#116)", () => {
  let statusBus: typeof import("@biliscript/core/shared/subtitle-status-bus");
  let previewSessionMod: typeof import("../../apps/extension/src/asr/preview-session.js");
  let pipelineMod: typeof import("../../apps/extension/src/asr/pipeline.js");
  let readerBusMod: typeof import("../../apps/extension/src/reader/event-bus.js");
  let commitMod: typeof import("../../apps/extension/src/subtitle/commit.js");
  let transitionReaderShell: typeof import("@biliscript/reader/state/page-state").transitionReaderShell;

  beforeEach(async () => {
    statusBus = await import("@biliscript/core/shared/subtitle-status-bus");
    previewSessionMod = await import("../../apps/extension/src/asr/preview-session.js");
    pipelineMod = await import("../../apps/extension/src/asr/pipeline.js");
    readerBusMod = await import("../../apps/extension/src/reader/event-bus.js");
    commitMod = await import("../../apps/extension/src/subtitle/commit.js");
    transitionReaderShell = (await import("@biliscript/reader/state/page-state")).transitionReaderShell;

    commitMod.configureCommitUi({ setStatus: (msg) => state.ui.setStatusText(msg) });
    clipState.setSite("bilibili");
    clipState.setBvid("BV1searchpreview");
    clipState.setCid("4001");
    clipState.setFetchRunId(88);
    clipState.setSubtitleBody([]);
    clipState.setAsrPreviewSession(null);
    clipState.setSubtitleFetchState("empty");
    clipState.setVideoDuration(600);
    transitionReaderShell("open");
    statusBus.publishSubtitleStatusPhase("asr-transcribing");
    shell.renderReadingView();
  });

  afterEach(() => {
    statusBus.publishSubtitleStatusPhase("idle");
    clipState.setAsrPreviewSession(null);
    transitionReaderShell("closed");
  });

  function createPreviewHarness() {
    const ac = new AbortController();
    const merger = pipelineMod.createProgressiveChunkMerger();
    const controller = previewSessionMod.createAsrPreviewSessionController({
      runId: 88,
      clipKey: "bilibili|BV1searchpreview|4001",
      plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
      sourceLabel: "语音转写",
      signal: ac.signal,
      isActive: () => true,
      onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
    });
    return {
      ac,
      pushChunk(index: number, startSec: number, durationSec: number, segments: { start: number; end: number; text: string }[]) {
        const chunk = { index, startSec, durationSec, overlapLeadSec: 0, result: { segments } };
        const snap = merger.push(chunk);
        controller.handleStreamEvent({
          type: "chunk-result",
          record: chunk,
          items: snap.chunkItems.get(index) ?? [],
          snapshot: snap
        });
      }
    };
  }

  function skeletonCount(): number {
    return subtitleList().querySelectorAll("[data-skeleton-stage]").length;
  }

  function searchEmptyNode(): HTMLElement | null {
    return subtitleList().querySelector<HTMLElement>(".biliscript-reading-search-empty");
  }

  it("Stage 1 尚未到达分片时输入关键词：隐藏全部骨架槽、显示转写中空态提示，清空后恢复 Stage 1 骨架", () => {
    expect(skeletonCount()).toBeGreaterThan(0);

    searchInput().value = "量子";
    shell.refreshReadingSubtitleSearch({ scroll: false });

    expect(skeletonCount()).toBe(0);
    expect(renderedItemCount()).toBe(0);
    expect(searchEmptyNode()?.textContent).toBe("已转写片段暂无匹配，后续片段转写中…");
    expect(searchCount()).toBe("转写中…");
    expect((document.getElementById(ids.readingSearchPrevBtn) as HTMLButtonElement).disabled).toBe(true);
    expect((document.getElementById(ids.readingSearchNextBtn) as HTMLButtonElement).disabled).toBe(true);

    shell.clearReadingSubtitleSearch();

    expect(searchEmptyNode()).toBeNull();
    expect(skeletonCount()).toBeGreaterThan(0);
    expect(searchCount()).toBe("");
  });

  it("Stage 2 混排视图输入关键词：隐藏全部骨架槽并仅渲染命中行，清空后恢复真实预览与骨架混排视图", () => {
    const harness = createPreviewHarness();
    harness.pushChunk(0, 0, 15, [
      { start: 0, end: 5, text: "开场白介绍视频背景。" },
      { start: 5.5, end: 11, text: "这里首次提到神经网络架构。" }
    ]);
    harness.pushChunk(2, 75, 60, [
      { start: 0.2, end: 6, text: "第三片段再次深入神经网络训练。" }
    ]);

    expect(skeletonCount()).toBeGreaterThan(0);
    const totalPreviewBeforeSearch = renderedItemCount();
    expect(totalPreviewBeforeSearch).toBeGreaterThanOrEqual(3);

    searchInput().value = "神经网络";
    shell.refreshReadingSubtitleSearch({ scroll: false });

    expect(skeletonCount()).toBe(0);
    expect(searchEmptyNode()).toBeNull();
    expect(renderedItemCount()).toBe(2);
    expect(searchMarks().length).toBe(2);
    expect(searchCount()).toBe("1 / 2");
    expect((document.getElementById(ids.readingSearchPrevBtn) as HTMLButtonElement).disabled).toBe(false);
    expect((document.getElementById(ids.readingSearchNextBtn) as HTMLButtonElement).disabled).toBe(false);

    shell.updateReadingTranscribeBanner();
    expect(skeletonCount()).toBe(0);
    expect(renderedItemCount()).toBe(2);
    expect(searchMarks().length).toBe(2);

    searchInput().value = "";
    shell.refreshReadingSubtitleSearch({ scroll: false });

    expect(skeletonCount()).toBeGreaterThan(0);
    expect(renderedItemCount()).toBe(totalPreviewBeforeSearch);
    expect(searchMarks().length).toBe(0);
    expect(searchCount()).toBe("");
  });

  it("转写中零命中诚实引导：后续分片到达命中关键词时无需重输自动上屏高亮，保留至 asr-done 平滑延续", async () => {
    const harness = createPreviewHarness();
    harness.pushChunk(0, 0, 15, [
      { start: 0, end: 6, text: "第一片段只有普通寒暄内容。" }
    ]);

    searchInput().value = "超导材料";
    shell.refreshReadingSubtitleSearch({ scroll: false });

    expect(skeletonCount()).toBe(0);
    expect(renderedItemCount()).toBe(0);
    expect(searchEmptyNode()?.textContent).toBe("已转写片段暂无匹配，后续片段转写中…");
    expect(searchCount()).toBe("转写中…");

    harness.pushChunk(1, 15, 60, [
      { start: 0.5, end: 7, text: "室温超导材料一直是凝聚态物理热点。" }
    ]);

    expect(skeletonCount()).toBe(0);
    expect(searchEmptyNode()).toBeNull();
    expect(renderedItemCount()).toBe(1);
    expect(searchMarks().length).toBe(1);
    expect(currentMark()?.textContent).toBe("超导材料");
    expect(searchCount()).toBe("1 / 1");

    statusBus.publishSubtitleStatusPhase("asr-done");
    await commitMod.acceptSubtitle({
      body: [
        { from: 0, to: 6, content: "第一片段只有普通寒暄内容。" },
        { from: 15.5, to: 22, content: "室温超导材料一直是凝聚态物理热点。" },
        { from: 80, to: 88, content: "结尾回顾超导材料的工程挑战。" }
      ],
      selectedSubtitleId: "asr",
      selectedSubtitleUrl: "",
      selectedSubtitleLang: "语音转写",
      skipHotComments: true
    });

    expect(shell.isReaderTranscribing()).toBe(false);
    expect(skeletonCount()).toBe(0);
    expect(searchEmptyNode()).toBeNull();
    expect(renderedItemCount()).toBe(3);
    expect(searchMarks().length).toBe(2);
    expect(searchCount()).toBe("1 / 2");
  });

  it("转写中零命中持续至 asr-done 全部完成仍无匹配：移除转写中提示并回落常规无匹配提示", async () => {
    const harness = createPreviewHarness();
    harness.pushChunk(0, 0, 15, [
      { start: 0, end: 6, text: "第一片段讲述基础概念。" }
    ]);

    searchInput().value = "全片不存在的关键词";
    shell.refreshReadingSubtitleSearch({ scroll: false });

    expect(searchEmptyNode()?.textContent).toBe("已转写片段暂无匹配，后续片段转写中…");
    expect(searchCount()).toBe("转写中…");

    statusBus.publishSubtitleStatusPhase("asr-done");
    await commitMod.acceptSubtitle({
      body: [
        { from: 0, to: 6, content: "第一片段讲述基础概念。" },
        { from: 6, to: 12, content: "第二片段总结全部要点。" }
      ],
      selectedSubtitleId: "asr",
      selectedSubtitleUrl: "",
      selectedSubtitleLang: "语音转写",
      skipHotComments: true
    });

    expect(shell.isReaderTranscribing()).toBe(false);
    expect(searchEmptyNode()).toBeNull();
    expect(renderedItemCount()).toBe(2);
    expect(searchMarks().length).toBe(0);
    expect(searchCount()).toBe("无匹配");
  });
});
