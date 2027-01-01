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
let previewSessionMod: typeof import("../../apps/extension/src/asr/preview-session.js");
let readerBusMod: typeof import("../../apps/extension/src/reader/event-bus.js");
let scrollFollowMod: typeof import("../../apps/extension/src/reader/subtitle/scroll-follow.js");
let detachedMod: typeof import("../../apps/extension/src/reader/window/detached.js");
let video: HTMLVideoElement;

const ITEM_HEIGHT = 48;
const SKELETON_HEIGHT = 36;
const VIEWPORT_HEIGHT = 200;

function makeRect(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    top,
    bottom: top + height,
    left: 0,
    right: 320,
    width: 320,
    height,
    toJSON: () => ({})
  } as DOMRect;
}

function getRowHeight(el: Element): number {
  return el.classList.contains("biliscript-reading-item") ? ITEM_HEIGHT : SKELETON_HEIGHT;
}

function attachVirtualListLayout(listEl: HTMLElement) {
  let scrollTopValue = 0;
  const scrollToSpy = vi.fn((options?: ScrollToOptions | number, y?: number) => {
    const nextTop = typeof options === "number" ? (y ?? 0) : (options?.top ?? 0);
    const maxTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
    scrollTopValue = Math.min(maxTop, Math.max(0, nextTop));
  });

  Object.defineProperty(listEl, "clientHeight", {
    configurable: true,
    get: () => VIEWPORT_HEIGHT
  });
  Object.defineProperty(listEl, "scrollHeight", {
    configurable: true,
    get: () => {
      let total = 0;
      for (const child of Array.from(listEl.children)) {
        total += getRowHeight(child);
      }
      return total;
    }
  });
  Object.defineProperty(listEl, "scrollTop", {
    configurable: true,
    get: () => scrollTopValue,
    set: (val: number) => {
      const maxTop = Math.max(0, listEl.scrollHeight - listEl.clientHeight);
      scrollTopValue = Math.min(maxTop, Math.max(0, Number(val) || 0));
    }
  });
  listEl.scrollTo = scrollToSpy as unknown as HTMLElement["scrollTo"];
  listEl.getBoundingClientRect = () => makeRect(0, VIEWPORT_HEIGHT);

  const computeChildRect = (target: Element): DOMRect => {
    let offsetY = 0;
    for (const child of Array.from(listEl.children)) {
      const h = getRowHeight(child);
      if (child === target) {
        return makeRect(offsetY - scrollTopValue, h);
      }
      offsetY += h;
    }
    return makeRect(0, 0);
  };

  const syncChildRects = () => {
    for (const child of Array.from(listEl.children)) {
      (child as HTMLElement).getBoundingClientRect = () => computeChildRect(child);
    }
  };

  const proto = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML")!;
  Object.defineProperty(listEl, "innerHTML", {
    configurable: true,
    get() {
      return proto.get!.call(this);
    },
    set(html: string) {
      proto.set!.call(this, html);
      syncChildRects();
    }
  });
  const origInsertBefore = listEl.insertBefore.bind(listEl);
  listEl.insertBefore = (<T extends Node>(node: T, child: Node | null): T => {
    const inserted = origInsertBefore(node, child);
    syncChildRects();
    return inserted;
  }) as typeof listEl.insertBefore;

  syncChildRects();
  return { scrollToSpy, syncChildRects };
}

function makeChunkSegments(
  startSec: number,
  absoluteItems: Array<{ from: number; to: number; text: string }>
) {
  return absoluteItems.map((item) => ({
    start: item.from - startSec,
    end: item.to - startSec,
    text: item.text
  }));
}

function createPreviewController() {
  clipState.setSite("bilibili");
  clipState.setBvid("BV1preview115");
  clipState.setCid("11501");
  clipState.setFetchRunId(115);
  clipState.setVideoDuration(300);
  clipState.setSubtitleBody([]);
  statusBus.publishSubtitleStatusPhase("asr-transcribing");

  const ac = new AbortController();
  return previewSessionMod.createAsrPreviewSessionController({
    runId: 115,
    clipKey: "bilibili|BV1preview115|11501",
    plan: { firstChunkSeconds: 15, chunkSeconds: 60 },
    sourceLabel: "语音转写",
    signal: ac.signal,
    isActive: () => true,
    onUpdate: () => readerBusMod.notifyReaderPresenter({ kind: "asr-preview-updated" })
  });
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  setLocationUrl(READER_MODE_URL);

  statusBus = await import("@biliscript/core/shared/subtitle-status-bus");
  const stateMod = await import("@biliscript/reader/state/page-state");
  state = stateMod.state as TestState;
  clipState = stateMod.clipState;
  transitionReaderShell = stateMod.transitionReaderShell;
  shell = await import("../../apps/extension/src/reader/index.js");
  ids = (await import("@biliscript/reader/shared/dom-ids")).ids;
  previewSessionMod = await import("../../apps/extension/src/asr/preview-session.js");
  readerBusMod = await import("../../apps/extension/src/reader/event-bus.js");
  scrollFollowMod = await import("../../apps/extension/src/reader/subtitle/scroll-follow.js");
  detachedMod = await import("../../apps/extension/src/reader/window/detached.js");

  mountReaderSkeleton(ids);
  video = mountPlayerChain();
  video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement["play"];
  scrollFollowMod.subtitleScrollFollow.resetForVideoSwitch();
  (await import("@biliscript/reader/state/tab-state")).setReaderActiveScriptTab("subtitle");
  transitionReaderShell("open");
  shell.bindReadingViewVideo(video);
  statusBus.publishSubtitleStatusPhase("idle");
});

afterEach(() => {
  shell?.stopReadingViewSync();
  scrollFollowMod?.subtitleScrollFollow.resetForVideoSwitch();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("转写预览期播放高亮同步与无偏置点击跳转", () => {
  it("乱序到达时已上屏真实预览字幕随 currentTime 切换高亮，点击骨架下方真实行按 data-subtitle-index 精准 seek，点击骨架槽静默无响应", () => {
    const controller = createPreviewController();
    const listEl = document.getElementById(ids.readingSubtitleList) as HTMLElement;
    listEl.addEventListener("click", shell.onReadingSubtitleClick);

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 2,
        startSec: 75,
        durationSec: 60,
        result: {
          segments: makeChunkSegments(75, [
            { from: 75, to: 90, text: "第二片第一句。" },
            { from: 90, to: 110, text: "第二片第二句。" },
            { from: 110, to: 135, text: "第二片第三句。" }
          ])
        }
      }
    });

    const skeletonSlots = listEl.querySelectorAll<HTMLElement>('[data-skeleton-stage="2"]');
    const realItems = listEl.querySelectorAll<HTMLElement>(".biliscript-reading-item");
    expect(skeletonSlots.length).toBeGreaterThanOrEqual(2);
    expect(realItems).toHaveLength(3);
    expect(listEl.children[0]?.getAttribute("data-skeleton-stage")).toBe("2");
    expect(listEl.children[1]?.getAttribute("data-skeleton-stage")).toBe("2");
    expect(listEl.children[2]).toBe(realItems[0]);
    expect(realItems[0]?.dataset.subtitleIndex).toBe("0");
    expect(realItems[1]?.dataset.subtitleIndex).toBe("1");
    expect(realItems[2]?.dataset.subtitleIndex).toBe("2");

    video.currentTime = 95;
    shell.syncReadingViewPlayback();
    expect(realItems[1]?.classList.contains("is-active")).toBe(true);
    expect(state.reader.readingActiveSubtitleIndex).toBe(1);

    video.currentTime = 120;
    shell.syncReadingViewPlayback();
    expect(realItems[1]?.classList.contains("is-active")).toBe(false);
    expect(realItems[2]?.classList.contains("is-active")).toBe(true);
    expect(state.reader.readingActiveSubtitleIndex).toBe(2);

    (video.play as ReturnType<typeof vi.fn>).mockClear();
    video.currentTime = 120;
    skeletonSlots[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(video.currentTime).toBe(120);
    expect(video.play).not.toHaveBeenCalled();

    realItems[1]!.dataset.seconds = "999";
    realItems[1]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(video.currentTime).toBe(90);
    expect(video.play).toHaveBeenCalledTimes(1);
    expect(state.reader.readingActiveSubtitleIndex).toBe(1);
  });
});

describe("转写预览期双模式乱序回填滚动锚点保护", () => {
  it("auto 模式：上方乱序分片回填撑高列表时自动补偿 scrollTop 保持高亮行视口位置不跳变", () => {
    const listEl = document.getElementById(ids.readingSubtitleList) as HTMLElement;
    const { scrollToSpy } = attachVirtualListLayout(listEl);
    const controller = createPreviewController();

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 2,
        startSec: 75,
        durationSec: 60,
        result: {
          segments: makeChunkSegments(75, [
            { from: 75, to: 85, text: "片二句一。" },
            { from: 85, to: 95, text: "片二句二。" },
            { from: 95, to: 105, text: "片二句三。" },
            { from: 105, to: 115, text: "片二句四。" },
            { from: 115, to: 125, text: "片二句五。" }
          ])
        }
      }
    });

    video.currentTime = 98;
    shell.syncReadingViewPlayback(true);
    const activeBefore = listEl.querySelector<HTMLElement>(".biliscript-reading-item.is-active");
    expect(activeBefore?.textContent).toContain("片二句三");
    const offsetBefore =
      activeBefore!.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
    const scrollTopBefore = listEl.scrollTop;
    scrollToSpy.mockClear();

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 0,
        startSec: 0,
        durationSec: 15,
        result: {
          segments: makeChunkSegments(0, [
            { from: 0, to: 3, text: "片零句一。" },
            { from: 3, to: 7, text: "片零句二。" },
            { from: 7, to: 11, text: "片零句三。" },
            { from: 11, to: 15, text: "片零句四。" }
          ])
        }
      }
    });

    const activeAfter = listEl.querySelector<HTMLElement>(".biliscript-reading-item.is-active");
    expect(activeAfter?.textContent).toContain("片二句三");
    const offsetAfter =
      activeAfter!.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
    expect(listEl.scrollTop).toBe(scrollTopBefore + (4 * ITEM_HEIGHT - SKELETON_HEIGHT));
    expect(offsetAfter).toBe(offsetBefore);
    expect(scrollToSpy).not.toHaveBeenCalled();
    expect(scrollFollowMod.subtitleScrollFollow.getMode()).toBe("auto");
  });

  it("auto 模式：播放进度落入未到达骨架空洞区间时原地静候不乱跳，空洞分片到达后立即平滑吸附高亮", () => {
    const listEl = document.getElementById(ids.readingSubtitleList) as HTMLElement;
    const { scrollToSpy } = attachVirtualListLayout(listEl);
    const controller = createPreviewController();

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 0,
        startSec: 0,
        durationSec: 15,
        result: {
          segments: makeChunkSegments(0, [
            { from: 0, to: 5, text: "片零句一。" },
            { from: 5, to: 10, text: "片零句二。" },
            { from: 10, to: 15, text: "片零句三。" }
          ])
        }
      }
    });
    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 2,
        startSec: 75,
        durationSec: 60,
        result: {
          segments: makeChunkSegments(75, [
            { from: 75, to: 90, text: "片二句一。" },
            { from: 90, to: 110, text: "片二句二。" },
            { from: 110, to: 135, text: "片二句三。" }
          ])
        }
      }
    });

    video.currentTime = 40;
    listEl.scrollTop = 60;
    scrollToSpy.mockClear();
    shell.syncReadingViewPlayback();

    expect(listEl.querySelector(".biliscript-reading-item.is-active")).toBeNull();
    expect(state.reader.readingActiveSubtitleIndex).toBe(-1);
    expect(listEl.scrollTop).toBe(60);
    expect(scrollToSpy).not.toHaveBeenCalled();

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 1,
        startSec: 15,
        durationSec: 60,
        result: {
          segments: makeChunkSegments(15, [
            { from: 15, to: 30, text: "片一句一。" },
            { from: 30, to: 45, text: "片一句二（命中40s）。" },
            { from: 45, to: 60, text: "片一句三。" },
            { from: 60, to: 75, text: "片一句四。" }
          ])
        }
      }
    });

    const activeAfter = listEl.querySelector<HTMLElement>(".biliscript-reading-item.is-active");
    expect(activeAfter?.textContent).toContain("片一句二（命中 40s）");
    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    expect(scrollToSpy).toHaveBeenCalledWith(
      expect.objectContaining({ behavior: "smooth" })
    );
  });

  it("manual 模式：视口顶部为真实预览行或骨架槽时，上方乱序回填重绘后像素位置锁定且模式稳定维持 manual", () => {
    const listEl = document.getElementById(ids.readingSubtitleList) as HTMLElement;
    attachVirtualListLayout(listEl);
    const controller = createPreviewController();

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 3,
        startSec: 135,
        durationSec: 60,
        result: {
          segments: makeChunkSegments(135, [
            { from: 135, to: 150, text: "片三句一。" },
            { from: 150, to: 165, text: "片三句二。" },
            { from: 165, to: 180, text: "片三句三。" },
            { from: 180, to: 195, text: "片三句四。" }
          ])
        }
      }
    });

    scrollFollowMod.subtitleScrollFollow.pauseManual();
    listEl.scrollTop = 60;
    const skeletonAnchorBefore = listEl.querySelector<HTMLElement>(
      '[data-skeleton-stage="2"][data-skeleton-chunk-index="2"]'
    )!;
    const skeletonOffsetBefore =
      skeletonAnchorBefore.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
    expect(skeletonOffsetBefore).toBe(12);

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 0,
        startSec: 0,
        durationSec: 15,
        result: {
          segments: makeChunkSegments(0, [
            { from: 0, to: 4, text: "片零句一。" },
            { from: 4, to: 8, text: "片零句二。" },
            { from: 8, to: 12, text: "片零句三。" },
            { from: 12, to: 15, text: "片零句四。" }
          ])
        }
      }
    });

    const scrollIgnored = scrollFollowMod.subtitleScrollFollow.handleScroll({
      scrollTop: listEl.scrollTop
    });
    expect(scrollIgnored).toBe(false);
    expect(scrollFollowMod.subtitleScrollFollow.getMode()).toBe("manual");

    const skeletonAnchorAfter = listEl.querySelector<HTMLElement>(
      '[data-skeleton-stage="2"][data-skeleton-chunk-index="2"]'
    )!;
    const skeletonOffsetAfter =
      skeletonAnchorAfter.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
    expect(listEl.scrollTop).toBe(60 + (4 * ITEM_HEIGHT - SKELETON_HEIGHT));
    expect(skeletonOffsetAfter).toBe(skeletonOffsetBefore);

    const itemAnchorBefore = Array.from(
      listEl.querySelectorAll<HTMLElement>(".biliscript-reading-item")
    ).find((el) => el.textContent?.includes("片三句一"))!;
    const itemYBefore =
      itemAnchorBefore.getBoundingClientRect().top + listEl.scrollTop;
    listEl.scrollTop = itemYBefore - 24;
    const itemOffsetBefore =
      itemAnchorBefore.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
    expect(itemOffsetBefore).toBe(24);
    const scrollTopBeforeChunk1 = listEl.scrollTop;

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 1,
        startSec: 15,
        durationSec: 60,
        result: {
          segments: makeChunkSegments(15, [
            { from: 15, to: 35, text: "片一句一。" },
            { from: 35, to: 55, text: "片一句二。" },
            { from: 55, to: 75, text: "片一句三。" }
          ])
        }
      }
    });

    const itemAnchorAfter = Array.from(
      listEl.querySelectorAll<HTMLElement>(".biliscript-reading-item")
    ).find((el) => el.textContent?.includes("片三句一"))!;
    const itemOffsetAfter =
      itemAnchorAfter.getBoundingClientRect().top - listEl.getBoundingClientRect().top;
    expect(listEl.scrollTop).toBe(scrollTopBeforeChunk1 + (3 * ITEM_HEIGHT - SKELETON_HEIGHT));
    expect(itemOffsetAfter).toBe(itemOffsetBefore);
    expect(scrollFollowMod.subtitleScrollFollow.getMode()).toBe("manual");
  });
});

describe("独立分离窗口宿主下预览高亮、无偏置跳转与滚动锚点一致性", () => {
  it("mountViewInDetachedHost 后播放高亮、点击 seek 与双模式滚动锚点补偿行为与页内一致", () => {
    const detachedDoc = document.implementation.createHTMLDocument("detached-preview-115");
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
      { title: "分离窗口预览交互" }
    );

    const detachedList = detachedDoc.getElementById(ids.readingSubtitleList) as HTMLElement;
    attachVirtualListLayout(detachedList);
    detachedList.addEventListener("click", shell.onReadingSubtitleClick);

    const controller = createPreviewController();
    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 2,
        startSec: 75,
        durationSec: 60,
        result: {
          segments: makeChunkSegments(75, [
            { from: 75, to: 90, text: "分离窗口片二句一。" },
            { from: 90, to: 110, text: "分离窗口片二句二。" },
            { from: 110, to: 135, text: "分离窗口片二句三。" },
            { from: 135, to: 150, text: "分离窗口片二句四。" }
          ])
        }
      }
    });

    video.currentTime = 95;
    shell.syncReadingViewPlayback(true);
    const activeBefore = detachedList.querySelector<HTMLElement>(".biliscript-reading-item.is-active");
    expect(activeBefore?.textContent).toContain("分离窗口片二句二");
    const offsetBefore =
      activeBefore!.getBoundingClientRect().top - detachedList.getBoundingClientRect().top;
    const scrollTopBefore = detachedList.scrollTop;

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 0,
        startSec: 0,
        durationSec: 15,
        result: {
          segments: makeChunkSegments(0, [
            { from: 0, to: 5, text: "分离窗口片零句一。" },
            { from: 5, to: 10, text: "分离窗口片零句二。" },
            { from: 10, to: 15, text: "分离窗口片零句三。" }
          ])
        }
      }
    });
    const activeAfter = detachedList.querySelector<HTMLElement>(".biliscript-reading-item.is-active");
    expect(activeAfter?.textContent).toContain("分离窗口片二句二");
    expect(detachedList.scrollTop).toBe(scrollTopBefore + (3 * ITEM_HEIGHT - SKELETON_HEIGHT));
    expect(
      activeAfter!.getBoundingClientRect().top - detachedList.getBoundingClientRect().top
    ).toBe(offsetBefore);

    const gapSlot = detachedList.querySelector<HTMLElement>(
      '[data-skeleton-stage="2"][data-skeleton-chunk-index="1"]'
    )!;
    const MouseEventCtor = (detachedDoc.defaultView?.MouseEvent ?? MouseEvent) as typeof MouseEvent;
    gapSlot.dispatchEvent(new MouseEventCtor("click", { bubbles: true }));
    expect(video.currentTime).toBe(95);

    const targetItem = Array.from(
      detachedList.querySelectorAll<HTMLElement>(".biliscript-reading-item")
    ).find((el) => el.textContent?.includes("分离窗口片二句三"))!;
    targetItem.dispatchEvent(new MouseEventCtor("click", { bubbles: true }));
    expect(video.currentTime).toBe(110);

    scrollFollowMod.subtitleScrollFollow.pauseManual();
    const gapBefore = detachedList.querySelector<HTMLElement>(
      '[data-skeleton-stage="2"][data-skeleton-chunk-index="1"]'
    )!;
    const gapY = gapBefore.getBoundingClientRect().top + detachedList.scrollTop;
    detachedList.scrollTop = gapY - 16;
    expect(gapBefore.getBoundingClientRect().top - detachedList.getBoundingClientRect().top).toBe(16);

    controller.handleStreamEvent({
      type: "chunk-result",
      record: {
        index: 1,
        startSec: 15,
        durationSec: 60,
        result: {
          segments: makeChunkSegments(15, [
            { from: 15, to: 35, text: "分离窗口片一句一。" },
            { from: 35, to: 55, text: "分离窗口片一句二。" }
          ])
        }
      }
    });
    const replacedItem = Array.from(
      detachedList.querySelectorAll<HTMLElement>(".biliscript-reading-item")
    ).find((el) => el.textContent?.includes("分离窗口片一句一"))!;
    expect(
      replacedItem.getBoundingClientRect().top - detachedList.getBoundingClientRect().top
    ).toBe(16);
    expect(scrollFollowMod.subtitleScrollFollow.getMode()).toBe("manual");

    detachedMod.teardownDetachedViewHost({
      readingView,
      rootId: ids.root,
      closeWindow: false,
      detachedDoc
    });
  });
});
