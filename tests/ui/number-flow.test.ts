// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createNumberFlow } from "../../packages/reader/src/ui/number-flow.js";
import { getSpringLinearPreset } from "../../packages/reader/src/ui/spring-motion.js";
import { state } from "../../packages/reader/src/core/state.js";
import { ids } from "../../packages/reader/src/reader/state.js";
import { createSubtitleSearch } from "../../apps/extension/src/reader/subtitle-search.js";
import {
  startPlaybackRateButtons,
  stopPlaybackRateButtons
} from "../../apps/extension/src/bilibili/playback-rate.js";
import { createChatNoteDraftDrawer } from "../../apps/extension/src/reader/chat-note-draft-drawer.js";
import { createChatImageViewer } from "../../packages/reader/src/chat/chat-image-viewer.js";
import { createSourcePreviewController } from "../../packages/reader/src/chat/render/source-preview.js";
import { createThinkingBufferController } from "../../packages/reader/src/chat/render/thinking-buffer.js";
import { createThoughtChainController } from "../../packages/reader/src/chat/render/thought-chain.js";
import { createFakeIdbEnvironment } from "../helpers/fake-idb.js";
import { createSubtitleIdbStore } from "../../apps/extension/src/subtitle/idb-store.js";
import {
  configureSubtitleCacheStoreForTests,
  resetSubtitleStoreClientForTests
} from "../../apps/extension/src/subtitle/store-client.js";
import { clearTurnCapturedFrameCache } from "../../packages/reader/src/notes/turn-frame-cache.js";
import type { VideoNoteDraftTarget } from "../../apps/extension/src/notes/note-draft-store.js";

interface RecordedAnimation {
  target: Element;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  cancelled: boolean;
  finished: boolean;
  finish: () => void;
  cancel: () => void;
}

function installMockWaapi() {
  const recorded: RecordedAnimation[] = [];
  const original = Element.prototype.animate;

  Element.prototype.animate = function mockAnimate(
    this: Element,
    keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
    options?: number | KeyframeAnimationOptions
  ): Animation {
    const frames = Array.isArray(keyframes) ? keyframes : [];
    const opts: KeyframeAnimationOptions =
      typeof options === "number" ? { duration: options } : { ...(options ?? {}) };
    const entry: RecordedAnimation = {
      target: this,
      keyframes: frames,
      options: opts,
      cancelled: false,
      finished: false,
      finish: () => {},
      cancel: () => {}
    };
    const anim = {
      onfinish: null as ((this: Animation, ev: AnimationPlaybackEvent) => unknown) | null,
      oncancel: null as ((this: Animation, ev: AnimationPlaybackEvent) => unknown) | null,
      cancel(): void {
        if (entry.cancelled || entry.finished) return;
        entry.cancelled = true;
        if (typeof anim.oncancel === "function") {
          anim.oncancel.call(anim as unknown as Animation, {} as AnimationPlaybackEvent);
        }
      },
      finish(): void {
        if (entry.cancelled || entry.finished) return;
        entry.finished = true;
        if (typeof anim.onfinish === "function") {
          anim.onfinish.call(anim as unknown as Animation, {} as AnimationPlaybackEvent);
        }
      }
    };
    entry.finish = () => anim.finish();
    entry.cancel = () => anim.cancel();
    recorded.push(entry);
    return anim as unknown as Animation;
  };

  return {
    recorded,
    finishAll(): void {
      for (const item of [...recorded]) {
        item.finish();
      }
    },
    clear(): void {
      recorded.length = 0;
    },
    restore(): void {
      Element.prototype.animate = original;
    }
  };
}

describe("NumberFlow 按位数字滚动原语 (#168)", () => {
  let waapi: ReturnType<typeof installMockWaapi>;
  let clockMs = 1000;

  beforeEach(() => {
    document.body.innerHTML = "";
    waapi = installMockWaapi();
    clockMs = 1000;
    vi.spyOn(window.performance, "now").mockImplementation(() => clockMs);
  });

  afterEach(() => {
    waapi.restore();
    document.body.innerHTML = "";
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");
    vi.restoreAllMocks();
  });

  it("首次挂载静态直出零伪动画，并满足单源无障碍与无重复 textContent 契约", () => {
    const host = document.createElement("span");
    document.body.appendChild(host);

    const flow = createNumberFlow(host);
    flow.setValue("3 / 12");

    expect(waapi.recorded).toHaveLength(0);
    expect(host.classList.contains("biliscript-nf")).toBe(true);
    expect(host.textContent).toBe("3 / 12");

    const sr = host.querySelector<HTMLElement>(".biliscript-nf-sr");
    const visual = host.querySelector<HTMLElement>(".biliscript-nf-visual");
    expect(sr?.textContent).toBe("3 / 12");
    expect(visual?.getAttribute("aria-hidden")).toBe("true");
    expect(visual?.textContent).toBe("");

    flow.destroy();
  });

  it("按整体数值增减方向同向纵向滚动，消费临界阻尼弹簧曲线", () => {
    const host = document.createElement("span");
    document.body.appendChild(host);
    const crisp = getSpringLinearPreset("crisp");

    const flow = createNumberFlow(host);
    flow.setNumeric(1.25, (v) => `${v.toFixed(2)}x`);
    waapi.clear();

    clockMs += 300;
    flow.setNumeric(1.3, (v) => `${v.toFixed(2)}x`);

    expect(host.textContent).toBe("1.30x");
    expect(host.dataset.nfTrend).toBe("up");

    const currAnimsUp = waapi.recorded.filter((r) =>
      r.target.classList.contains("biliscript-nf-glyph-curr")
    );
    expect(currAnimsUp).toHaveLength(2);
    for (const anim of currAnimsUp) {
      expect(anim.keyframes[0]?.transform).toBe("translateY(100%)");
      expect(anim.keyframes[1]?.transform).toBe("translateY(0%)");
      expect(anim.options.easing).toBe(crisp.easing);
      expect(anim.options.duration).toBe(crisp.durationMs);
    }

    waapi.finishAll();
    expect(host.querySelectorAll(".biliscript-nf-glyph-prev")).toHaveLength(0);
    waapi.clear();

    clockMs += 300;
    flow.setNumeric(1.25, (v) => `${v.toFixed(2)}x`);
    expect(host.textContent).toBe("1.25x");
    expect(host.dataset.nfTrend).toBe("down");

    const currAnimsDown = waapi.recorded.filter((r) =>
      r.target.classList.contains("biliscript-nf-glyph-curr")
    );
    expect(currAnimsDown).toHaveLength(2);
    for (const anim of currAnimsDown) {
      expect(anim.keyframes[0]?.transform).toBe("translateY(-100%)");
      expect(anim.keyframes[1]?.transform).toBe("translateY(0%)");
    }

    flow.destroy();
  });

  it("位数增减伴随宽度与透明度平滑过渡，退出槽动画结束后彻底清理", () => {
    const host = document.createElement("span");
    document.body.appendChild(host);

    const flow = createNumberFlow(host);
    flow.setValue("9 字");
    waapi.clear();

    clockMs += 300;
    flow.setValue("10 字");
    expect(host.textContent).toBe("10 字");

    const enteringSlotAnim = waapi.recorded.find(
      (r) => r.target.classList.contains("biliscript-nf-slot") && r.keyframes[0]?.width === "0px"
    );
    expect(enteringSlotAnim).toBeTruthy();
    expect(enteringSlotAnim?.keyframes[0]?.opacity).toBe(0);
    expect(enteringSlotAnim?.keyframes[1]?.opacity).toBe(1);

    waapi.finishAll();
    waapi.clear();

    clockMs += 300;
    flow.setValue("9 字");
    expect(host.textContent).toBe("9 字");

    const exitingSlotAnim = waapi.recorded.find(
      (r) =>
        r.target.classList.contains("biliscript-nf-slot") &&
        (r.target as HTMLElement).dataset.nfExiting === "1"
    );
    expect(exitingSlotAnim).toBeTruthy();
    expect(exitingSlotAnim?.keyframes[1]?.width).toBe("0px");
    expect(exitingSlotAnim?.keyframes[1]?.opacity).toBe(0);

    waapi.finishAll();
    expect(host.querySelectorAll('[data-nf-exiting="1"]')).toHaveLength(0);
    expect(host.querySelectorAll(".biliscript-nf-slot")).toHaveLength(1);

    flow.destroy();
  });

  it("纯文字态与数字态之间走整块交叉淡入淡出，不将文字拆为数字槽", () => {
    const host = document.createElement("span");
    document.body.appendChild(host);

    const flow = createNumberFlow(host);
    flow.setValue("3 / 12");
    waapi.clear();

    clockMs += 300;
    flow.setValue("无匹配");
    expect(host.textContent).toBe("无匹配");
    expect(host.dataset.nfMode).toBe("text");
    expect(host.querySelector(".biliscript-nf-layer")?.querySelectorAll(".biliscript-nf-slot")).toHaveLength(0);
    expect(host.querySelector(".biliscript-nf-text")?.getAttribute("data-nf-char")).toBe("无匹配");

    const ghostAnim = waapi.recorded.find((r) => r.target.classList.contains("biliscript-nf-ghost"));
    const layerAnim = waapi.recorded.find((r) => r.target.classList.contains("biliscript-nf-layer"));
    expect(ghostAnim?.keyframes).toEqual([{ opacity: 1 }, { opacity: 0 }]);
    expect(layerAnim?.keyframes).toEqual([{ opacity: 0 }, { opacity: 1 }]);

    waapi.finishAll();
    expect(host.querySelector(".biliscript-nf-ghost")).toBeNull();
    expect(host.querySelectorAll(".biliscript-nf-slot")).toHaveLength(0);
    waapi.clear();

    clockMs += 300;
    flow.setValue("1 / 5");
    expect(host.textContent).toBe("1 / 5");
    expect(host.dataset.nfMode).toBe("numeric");
    expect(waapi.recorded.some((r) => r.target.classList.contains("biliscript-nf-ghost"))).toBe(true);

    flow.destroy();
  });

  it("高频更新 (<120ms)、explicit immediate、reduced-motion 与面板调宽期间均自动降级为瞬时更新", () => {
    const host = document.createElement("span");
    document.body.appendChild(host);

    const flow = createNumberFlow(host);
    flow.setValue("1 / 12");
    waapi.clear();

    clockMs += 50;
    flow.setValue("2 / 12");
    expect(host.textContent).toBe("2 / 12");
    expect(waapi.recorded).toHaveLength(0);

    clockMs += 300;
    flow.setValue("3 / 12", { immediate: true });
    expect(host.textContent).toBe("3 / 12");
    expect(waapi.recorded).toHaveLength(0);

    document.documentElement.setAttribute("data-biliscript-panel-resizing", "1");
    clockMs += 300;
    flow.setValue("4 / 12");
    expect(host.textContent).toBe("4 / 12");
    expect(waapi.recorded).toHaveLength(0);
    document.documentElement.removeAttribute("data-biliscript-panel-resizing");

    const originalMatchMedia = window.matchMedia;
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: query === "(prefers-reduced-motion: reduce)",
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false
    })) as unknown as typeof window.matchMedia;

    try {
      clockMs += 300;
      flow.setValue("5 / 12");
      expect(host.textContent).toBe("5 / 12");
      expect(waapi.recorded).toHaveLength(0);
    } finally {
      window.matchMedia = originalMatchMedia;
    }

    flow.destroy();
  });

  it("destroy 与跨文档 adoptNode 无动画句柄或幽灵节点残留", () => {
    const host = document.createElement("span");
    document.body.appendChild(host);

    const flow = createNumberFlow(host);
    flow.setValue("10");
    clockMs += 300;
    flow.setValue("9");
    expect(waapi.recorded.length).toBeGreaterThan(0);

    const detachedDoc = document.implementation.createHTMLDocument("Detached");
    detachedDoc.body.appendChild(detachedDoc.adoptNode(host));
    clockMs += 300;
    flow.setValue("12");
    expect(host.textContent).toBe("12");
    expect(host.querySelector(".biliscript-nf-sr")?.ownerDocument).toBe(detachedDoc);

    flow.destroy();
    expect(waapi.recorded.every((r) => r.cancelled || r.finished)).toBe(true);
    expect(host.querySelectorAll(".biliscript-nf-glyph-prev")).toHaveLength(0);
    expect(host.querySelectorAll('[data-nf-exiting="1"]')).toHaveLength(0);
  });
});

describe("四处关键读数 NumberFlow 接入集成校验 (#168)", () => {
  let waapi: ReturnType<typeof installMockWaapi>;
  let clockMs = 1000;

  beforeEach(() => {
    document.body.innerHTML = "";
    waapi = installMockWaapi();
    clockMs = 1000;
    vi.spyOn(window.performance, "now").mockImplementation(() => clockMs);
  });

  afterEach(() => {
    stopPlaybackRateButtons();
    clearTurnCapturedFrameCache();
    resetSubtitleStoreClientForTests();
    waapi.restore();
    document.body.innerHTML = "";
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("① 字幕搜索命中计数：上下跳按位滚动、无匹配交叉淡入淡出、高频连跳自动降级", () => {
    const input = document.createElement("input");
    input.id = ids.readingSearchInput;
    const countEl = document.createElement("span");
    countEl.id = ids.readingSearchCount;
    const list = document.createElement("div");
    list.id = ids.readingSubtitleList;
    document.body.append(input, countEl, list);

    state.clip.setSubtitleBody([
      { from: 0, to: 2, content: "命中词一" },
      { from: 2, to: 4, content: "命中词二" },
      { from: 4, to: 6, content: "命中词三" }
    ]);

    const search = createSubtitleSearch({
      getSearchInput: () => input,
      getSubtitleList: () => list,
      flushReadingSubtitleToIndex: () => {},
      noteManualReaderInteraction: () => {}
    });

    input.value = "命中词";
    search.refresh({ scroll: false });
    expect(countEl.textContent).toBe("1 / 3");
    expect(countEl.classList.contains("biliscript-nf")).toBe(true);
    expect(waapi.recorded).toHaveLength(0);

    clockMs += 300;
    search.move(1);
    expect(countEl.textContent).toBe("2 / 3");
    expect(countEl.dataset.nfTrend).toBe("up");
    expect(
      waapi.recorded.some((r) => r.target.classList.contains("biliscript-nf-glyph-curr"))
    ).toBe(true);

    waapi.finishAll();
    waapi.clear();
    clockMs += 40;
    search.move(1);
    expect(countEl.textContent).toBe("3 / 3");
    expect(waapi.recorded).toHaveLength(0);

    clockMs += 300;
    input.value = "不存在";
    search.refresh({ scroll: false });
    expect(countEl.textContent).toBe("无匹配");
    expect(waapi.recorded.some((r) => r.target.classList.contains("biliscript-nf-ghost"))).toBe(true);

    search.clear();
    expect(countEl.textContent).toBe("");
    state.clip.setSubtitleBody([]);
  });

  it("② B 站倍速浮层：预设/步进滚动，滑块拖拽瞬时跟手，底栏原生按钮保持纯文本无滚动", () => {
    const container = document.createElement("div");
    container.className = "bpx-player-control-bottom-right";
    const nativeRateBtn = document.createElement("div");
    nativeRateBtn.className = "bpx-player-ctrl-btn bpx-player-ctrl-playbackrate";
    const nativeResult = document.createElement("div");
    nativeResult.className = "bpx-player-ctrl-playbackrate-result";
    nativeResult.textContent = "倍速";
    nativeRateBtn.appendChild(nativeResult);
    container.appendChild(nativeRateBtn);
    document.body.appendChild(container);

    const video = document.createElement("video");
    video.src = "https://example.com/v1.mp4";
    document.body.appendChild(video);

    startPlaybackRateButtons();
    const valueEl = nativeRateBtn.querySelector<HTMLElement>(".biliscript-rate-value")!;
    const slider = nativeRateBtn.querySelector<HTMLInputElement>(".biliscript-rate-slider")!;
    const preset2 = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-preset="2"]')!;
    const incBtn = nativeRateBtn.querySelector<HTMLButtonElement>('[data-rate-step="0.05"]')!;

    expect(nativeResult.classList.contains("biliscript-nf")).toBe(false);
    expect(valueEl.classList.contains("biliscript-nf")).toBe(true);
    expect(waapi.recorded).toHaveLength(0);

    nativeRateBtn.dispatchEvent(new Event("pointerenter"));
    clockMs += 300;
    preset2.click();
    expect(valueEl.textContent).toBe("2.00x");
    expect(nativeResult.textContent).toBe("2.0x");
    expect(nativeResult.querySelector(".biliscript-nf-visual")).toBeNull();
    expect(waapi.recorded.length).toBeGreaterThan(0);

    waapi.finishAll();
    waapi.clear();
    clockMs += 300;
    incBtn.click();
    expect(valueEl.textContent).toBe("2.05x");
    expect(waapi.recorded.length).toBeGreaterThan(0);

    waapi.finishAll();
    waapi.clear();
    slider.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    clockMs += 300;
    slider.value = "2.5";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    expect(valueEl.textContent).toBe("2.50x");
    expect(waapi.recorded).toHaveLength(0);
  });

  it("③ 笔记草稿抽屉：打开态追加与清空触发滚动/交叉淡入淡出，高频打字降级瞬时更新", async () => {
    const fakeIdb = createFakeIdbEnvironment();
    const store = createSubtitleIdbStore({
      indexedDB: fakeIdb.factory,
      dbName: `biliscript-nf-draft-${Math.random().toString(36).slice(2)}`
    });
    configureSubtitleCacheStoreForTests(store);

    const host = document.createElement("div");
    host.innerHTML = `
      <button id="t" type="button" hidden><span id="b" hidden></span></button>
      <section id="d" hidden>
        <button id="bk" type="button"></button>
        <span id="cnt"></span>
        <button id="mp" type="button"></button>
        <button id="me" type="button"></button>
        <div id="pv"></div>
        <textarea id="ed" hidden></textarea>
        <button id="cl" type="button"></button>
        <button id="cp" type="button"></button>
        <button id="ex" type="button"></button>
      </section>
    `;
    document.body.appendChild(host);

    const target: VideoNoteDraftTarget = { site: "bilibili", bvid: "BV1nf000001", cid: "1" };
    const countEl = host.querySelector<HTMLElement>("#cnt")!;
    const editorEl = host.querySelector<HTMLTextAreaElement>("#ed")!;
    const drawer = createChatNoteDraftDrawer({
      els: {
        triggerBtn: host.querySelector("#t"),
        triggerBadge: host.querySelector("#b"),
        drawer: host.querySelector("#d"),
        backBtn: host.querySelector("#bk"),
        countEl,
        previewModeBtn: host.querySelector("#mp"),
        editModeBtn: host.querySelector("#me"),
        previewEl: host.querySelector("#pv"),
        editorEl,
        clearBtn: host.querySelector("#cl"),
        copyBtn: host.querySelector("#cp"),
        exportBtn: host.querySelector("#ex")
      },
      getDraftTarget: () => target,
      getTimestampNavDeps: () => ({
        contextUrl: "https://www.bilibili.com/video/BV1nf000001",
        isContextValid: () => true,
        notice: vi.fn(),
        seek: vi.fn(),
        getSubtitlePreview: () => null,
        tooltipContainer: host
      })
    });

    await drawer.open({ mode: "edit" });
    expect(countEl.textContent).toBe("空");
    expect(waapi.recorded).toHaveLength(0);

    clockMs += 300;
    editorEl.value = "一二三四五六七八九";
    editorEl.dispatchEvent(new Event("input"));
    expect(countEl.textContent).toBe("9 字");
    expect(waapi.recorded.some((r) => r.target.classList.contains("biliscript-nf-ghost"))).toBe(true);

    waapi.finishAll();
    waapi.clear();
    clockMs += 300;
    editorEl.value = "一二三四五六七八九十";
    editorEl.dispatchEvent(new Event("input"));
    expect(countEl.textContent).toBe("10 字");
    expect(waapi.recorded.some((r) => r.target.classList.contains("biliscript-nf-slot"))).toBe(true);

    waapi.finishAll();
    waapi.clear();
    clockMs += 40;
    editorEl.value = "一二三四五六七八九十一";
    editorEl.dispatchEvent(new Event("input"));
    expect(countEl.textContent).toBe("11 字");
    expect(waapi.recorded).toHaveLength(0);

    drawer.dispose();
  });

  it("④ 思考链顶栏：过程每秒读数，正文开始时定格到 0.1 秒，回放不启动计时器", () => {
    vi.useFakeTimers({ now: 1_000_000 });

    const messages = document.createElement("div");
    document.body.appendChild(messages);
    const controller = createThoughtChainController({
      messages,
      imageViewer: createChatImageViewer(),
      thinkingBuffer: createThinkingBufferController({ scrollToBottom: vi.fn() }),
      sourcePreview: createSourcePreviewController({ messages })
    });

    const node = document.createElement("div");
    messages.appendChild(node);

    controller.appendThinkingStep(node, "第一步分析", false);
    const summaryEl = node.querySelector<HTMLElement>(".chat-thought-chain-summary")!;
    expect(summaryEl.textContent).toBe("已用 0 秒");
    vi.advanceTimersByTime(20);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(980);
    expect(summaryEl.textContent).toBe("已用 1 秒");
    const durationEl = summaryEl.querySelector<HTMLElement>(".chat-thinking-duration-num")!;
    expect(durationEl.classList.contains("biliscript-nf")).toBe(true);

    waapi.finishAll();
    waapi.clear();
    vi.advanceTimersByTime(1000);
    expect(summaryEl.textContent).toBe("已用 2 秒");
    expect(summaryEl.querySelector(".chat-thinking-duration-num")).toBe(durationEl);
    expect(
      waapi.recorded.some((r) => r.target.classList.contains("biliscript-nf-glyph-curr"))
    ).toBe(true);

    waapi.finishAll();
    waapi.clear();
    vi.advanceTimersByTime(1000);
    expect(summaryEl.textContent).toBe("已用 3 秒");

    waapi.finishAll();
    waapi.clear();
    vi.advanceTimersByTime(400);
    controller.collapseOnBodyStart(node);

    expect(summaryEl.textContent).toBe("用时 3.4 秒");
    expect(summaryEl.querySelector(".chat-thinking-duration-num")).toBe(durationEl);
    expect(durationEl.textContent).toBe("3.4");
    expect(waapi.recorded.length).toBeGreaterThan(0);
    expect(vi.getTimerCount()).toBe(0);

    const node2 = document.createElement("div");
    messages.appendChild(node2);
    controller.appendThinkingStep(node2, "待清理思考", false);
    vi.advanceTimersByTime(20);
    expect(vi.getTimerCount()).toBe(1);
    controller.clearThoughtChain(node2);
    expect(vi.getTimerCount()).toBe(0);

    waapi.finishAll();
    waapi.clear();
    const historyNode = document.createElement("div");
    messages.appendChild(historyNode);
    controller.attachHistorySearchToThoughtChain(historyNode, {
      assistantIndex: 0,
      queries: ["q1"],
      resultCounts: [3],
      sources: [
        { title: "Doc 1", url: "https://github.com/a/b", snippet: "s1" },
        { title: "Doc 2", url: "https://arxiv.org/abs/1", snippet: "s2" }
      ]
    });
    expect(historyNode.querySelector(".chat-thought-chain-summary")?.textContent).toBe("");
    const historyHead = historyNode.querySelector<HTMLButtonElement>(".chat-thought-chain-head")!;
    expect(historyHead.getAttribute("aria-label")).toBe("展开过程");
    expect(controller.getElapsedMs(historyNode)).toBeUndefined();
    controller.restoreElapsedMs(historyNode, 0);
    expect(historyHead.textContent).toBe("用时 0 秒");

    const replay = document.createElement("div");
    messages.appendChild(replay);
    controller.restoreElapsedMs(replay, 1480);
    const replayChain = controller.applyTerminalThinkingFallback(replay, { mode: "message", thinking: "推理" });
    expect(replayChain?.querySelector(".chat-thought-chain-summary")?.textContent).toBe("用时 1.5 秒");
    expect(waapi.recorded).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);

    waapi.finishAll();
    waapi.clear();
    const accNode = document.createElement("div");
    messages.appendChild(accNode);
    controller.applySearchStatus(accNode, {
      type: "tool-status",
      tool: "capture_video_frame_at_time",
      status: "searching",
      query: "",
      callId: "f-1",
      targetTime: 10
    });
    vi.advanceTimersByTime(1000);
    expect(accNode.querySelector(".chat-thought-chain-summary")?.textContent).toBe("已用 1 秒");
    controller.applySearchStatus(accNode, {
      type: "tool-status",
      tool: "capture_video_frame_at_time",
      status: "done",
      query: "",
      callId: "f-1",
      resultCount: 1,
      expectedCount: 1,
      frames: []
    });
    vi.advanceTimersByTime(300);
    controller.applySearchStatus(accNode, {
      type: "tool-status",
      tool: "web_search",
      status: "searching",
      callId: "ws-a",
      query: "q1"
    });
    controller.applySearchStatus(accNode, {
      type: "tool-status",
      tool: "web_search",
      status: "done",
      callId: "ws-a",
      query: "q1",
      resultCount: 2,
      sources: [
        { title: "A", url: "https://github.com/a/1", snippet: "" },
        { title: "B", url: "https://arxiv.org/abs/1", snippet: "" }
      ]
    });
    vi.advanceTimersByTime(300);
    controller.applySearchStatus(accNode, {
      type: "tool-status",
      tool: "web_search",
      status: "searching",
      callId: "ws-b",
      query: "q2"
    });
    controller.applySearchStatus(accNode, {
      type: "tool-status",
      tool: "web_search",
      status: "done",
      callId: "ws-b",
      query: "q2",
      resultCount: 3,
      sources: [{ title: "C", url: "https://developer.mozilla.org/en-US/", snippet: "" }]
    });
    const accSummaryEl = accNode.querySelector<HTMLElement>(".chat-thought-chain-summary")!;
    controller.collapseOnBodyStart(accNode);
    expect(controller.getElapsedMs(accNode)).toBe(1600);
    expect(accSummaryEl.textContent).toBe("用时 1.6 秒");
    vi.advanceTimersByTime(1000);
    controller.settleTools(accNode, "cancelled");
    expect(controller.getElapsedMs(accNode)).toBe(1600);
    expect(vi.getTimerCount()).toBe(0);
    controller.clearThoughtChain(accNode);

    const detachedNode = document.createElement("div");
    messages.appendChild(detachedNode);
    controller.appendThinkingStep(detachedNode, "断连清理思考", false);
    vi.advanceTimersByTime(20);
    expect(vi.getTimerCount()).toBe(1);
    detachedNode.remove();
    vi.advanceTimersByTime(1000);
    expect(vi.getTimerCount()).toBe(0);
  });
});
