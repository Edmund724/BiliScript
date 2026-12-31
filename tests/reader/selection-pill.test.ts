import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetModuleState } from "../setup.js";
import {
  bindReadingExplainEvents,
  buildExplainCardHostHtml,
  buildExplainPopHtml,
  computeSelectionPopPosition,
  formatSelectionTimestampCopy,
  unbindReadingExplainEvents
} from "../../apps/extension/src/reader/explain-pop-ui.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import { clipState } from "@biliscript/reader/state/page-state";
import {
  addVideoHighlight,
  loadVideoHighlights,
  resetHighlightMemoryStoreForTests
} from "../../apps/extension/src/notes/highlights-store.js";
import {
  getCachedHighlightedSubtitleIndexes,
  refreshSubtitleHighlightsFromStore,
  removeSubtitleItemHighlight,
  resetSubtitleHighlightsUiForTests
} from "../../apps/extension/src/reader/subtitle/highlights-ui.js";
import { resolveActiveSubtitleStore } from "../../apps/extension/src/subtitle/store-client.js";

const readerMocks = vi.hoisted(() => ({
  openReaderExplainCard: vi.fn(),
  onReaderExplainCardClick: vi.fn(),
  openQuoteShareModal: vi.fn(),
  startSubtitleRangeLoop: vi.fn()
}));

vi.mock("../../apps/extension/src/ui/reader-gate.js", () => ({
  withReader: (_label: string | null, fn: (reader: typeof readerMocks) => void) => {
    fn(readerMocks);
  }
}));

function mountSelectionDom(): void {
  document.body.innerHTML = `
    <section id="${ids.readingView}">
      <aside id="${ids.readingScriptPanel}">
        <div id="${ids.readingTabBodySubtitle}">
          <p id="${ids.readingSubtitleNotice}" class="biliscript-reading-subtitle-notice" role="alert" hidden></p>
          <div id="${ids.readingSubtitleList}">
            <button type="button" class="biliscript-reading-item" data-index="0" data-seconds="85">
              <span class="biliscript-reading-time">01:25</span>
              <span class="biliscript-reading-text">这是第一句很重要的字幕</span>
            </button>
            <button type="button" class="biliscript-reading-item" data-index="1" data-seconds="91">
              <span class="biliscript-reading-time">01:31</span>
              <span class="biliscript-reading-text">这是紧接着的第二句字幕</span>
            </button>
          </div>
        </div>
        <div id="${ids.readingTabBodyOverview}">
          <div id="${ids.readingOverviewBody}">
            <p class="biliscript-reading-ov-summary">这里是全片核心简介文本</p>
            <button type="button" class="biliscript-reading-ov-chapter" data-seconds="130">
              <span class="biliscript-reading-ov-chapter-copy">第二章原理推导</span>
            </button>
          </div>
        </div>
        ${buildExplainPopHtml()}
        ${buildExplainCardHostHtml()}
      </aside>
    </section>
  `;
}

function selectTextNode(node: Text, start = 0, end = node.data.length): void {
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
  document.dispatchEvent(new Event("selectionchange"));
}

describe("computeSelectionPopPosition 视口与面板边界防裁切", () => {
  it("上方空间充足时优先置于选区上方并水平居中", () => {
    const pos = computeSelectionPopPosition({
      containerRect: { left: 800, top: 0, width: 480, height: 800 },
      selectionRect: { left: 960, top: 200, right: 1080, bottom: 220, width: 120, height: 20 },
      popWidth: 280,
      popHeight: 34,
      viewportWidth: 1280,
      viewportHeight: 800
    });
    expect(pos.placedAbove).toBe(true);
    expect(pos.top).toBe(200 - 34 - 4);
    expect(pos.left).toBe(80);
  });

  it("选区贴近顶部时自动翻转至选区下方，贴右侧时向左收敛防裁切", () => {
    const pos = computeSelectionPopPosition({
      containerRect: { left: 800, top: 0, width: 400, height: 800 },
      selectionRect: { left: 1120, top: 18, right: 1190, bottom: 38, width: 70, height: 20 },
      popWidth: 280,
      popHeight: 34,
      viewportWidth: 1200,
      viewportHeight: 800
    });
    expect(pos.placedAbove).toBe(false);
    expect(pos.top).toBe(38 + 4);
    expect(pos.left).toBeLessThanOrEqual(400 - 280 - 8);
  });
});

describe("formatSelectionTimestampCopy", () => {
  it("带时间戳输出 [M:SS] 文本；无时间戳（简介）仅输出纯文本", () => {
    expect(formatSelectionTimestampCopy("核心观点", 85, false)).toBe("[1:25] 核心观点");
    expect(formatSelectionTimestampCopy("长视频片段", 3661, true)).toBe("[1:01:01] 长视频片段");
    expect(formatSelectionTimestampCopy("全片简介句子", null, false)).toBe("全片简介句子");
  });
});

describe("划词工具条的操作与自动关闭", () => {
  const writeText = vi.fn(async () => {});

  beforeEach(() => {
    resetModuleState();
    resetHighlightMemoryStoreForTests();
    resetSubtitleHighlightsUiForTests();
    const localBag: Record<string, unknown> = {};
    if (typeof chrome !== "undefined" && chrome?.storage?.local) {
      vi.spyOn(chrome.storage.local, "get").mockImplementation(async (keys?: unknown) => {
        if (typeof keys === "string") {
          return keys in localBag ? { [keys]: localBag[keys] } : {};
        }
        return { ...localBag };
      });
      vi.spyOn(chrome.storage.local, "set").mockImplementation(async (items: Record<string, unknown>) => {
        Object.assign(localBag, items);
      });
    }
    readerMocks.openReaderExplainCard.mockClear();
    readerMocks.openQuoteShareModal.mockClear();
    readerMocks.startSubtitleRangeLoop.mockClear();
    writeText.mockClear();
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true
    });
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    mountSelectionDom();
    bindReadingExplainEvents();
  });

  afterEach(() => {
    unbindReadingExplainEvents();
    resetSubtitleHighlightsUiForTests();
    resetHighlightMemoryStoreForTests();
    vi.restoreAllMocks();
  });

  it("解除绑定后悬浮条不再拦截按下事件", () => {
    const pop = document.getElementById(ids.readingExplainPop)!;
    unbindReadingExplainEvents();
    const press = new MouseEvent("mousedown", { cancelable: true });
    pop.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(false);
  });

  it("首帧按实际按钮宽度在选区上方居中", () => {
    const frames: FrameRequestCallback[] = [];
    vi.mocked(window.requestAnimationFrame).mockImplementation((callback) => frames.push(callback));
    const pop = document.getElementById(ids.readingExplainPop)!;
    const item = document.querySelector<HTMLElement>(".biliscript-reading-item")!;
    vi.spyOn(pop.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 600, 400));
    vi.spyOn(item, "getBoundingClientRect").mockReturnValue(new DOMRect(200, 180, 100, 20));
    Object.defineProperties(pop, { offsetWidth: { value: 220 }, offsetHeight: { value: 40 } });

    selectTextNode(item.querySelector(".biliscript-reading-text")!.firstChild as Text);
    frames[0]!(16);

    expect(pop.hidden).toBe(false);
    expect(pop.style.visibility).not.toBe("hidden");
    expect(pop.style.left).toBe("140px");
    expect(pop.style.top).toBe("136px");
  });

  it("字幕划词支持高亮、解释、复制带时间戳和区间复读", async () => {
    clipState.setBvid("BV1sel00001");
    clipState.setSubtitleBody([{ from: 85, to: 90, content: "这是第一句很重要的字幕" }]);

    const textNode = document.querySelector(".biliscript-reading-text")!.firstChild as Text;
    const pop = document.getElementById(ids.readingExplainPop)!;

    selectTextNode(textNode, 4, 11);
    expect(pop.hidden).toBe(false);
    pop.querySelector<HTMLButtonElement>('[data-selection-action="highlight"]')!.click();
    await vi.waitFor(async () => {
      const saved = await loadVideoHighlights("BV1sel00001");
      expect(saved).toHaveLength(1);
      expect(saved[0].text).toBe("句很重要的字幕");
      expect(saved[0].from).toBe(85);
    });
    const item = document.querySelector<HTMLElement>(".biliscript-reading-item")!;
    expect(item.classList.contains("is-note-highlighted")).toBe(true);
    expect(item.querySelector(".biliscript-reading-note-badge")).not.toBeNull();

    selectTextNode(textNode, 0, 5);
    pop.querySelector<HTMLButtonElement>('[data-selection-action="explain"]')!.click();
    expect(readerMocks.openReaderExplainCard).toHaveBeenCalledWith(
      expect.objectContaining({ selection: "这是第一句", from: 85, index: 0 })
    );

    selectTextNode(textNode, 5, 11);
    pop.querySelector<HTMLButtonElement>('[data-selection-action="copy-timestamp"]')!.click();
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("[1:25] 很重要的字幕");
    });
    expect(document.querySelector(".biliscript-reading-item")!.classList.contains("is-copy-sweeping")).toBe(true);

    const secondTextNode = document.querySelectorAll(".biliscript-reading-text")[1]!.firstChild as Text;
    const multiRange = document.createRange();
    multiRange.setStart(textNode, 2);
    multiRange.setEnd(secondTextNode, 6);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(multiRange);
    document.dispatchEvent(new Event("selectionchange"));
    const abLoopBtn = pop.querySelector<HTMLButtonElement>('[data-selection-action="ab-loop"]')!;
    expect(pop.hidden).toBe(false);
    expect(abLoopBtn.hidden).toBe(false);
    abLoopBtn.click();
    expect(readerMocks.startSubtitleRangeLoop).toHaveBeenCalledWith(0, 1);
    expect(pop.hidden).toBe(true);
  });

  it("从字幕切换到概览选区时，用生成金句卡替换区间复读", () => {
    const pop = document.getElementById(ids.readingExplainPop)!;
    const quote = pop.querySelector<HTMLButtonElement>('[data-selection-action="quote-card"]')!;
    const loop = pop.querySelector<HTMLButtonElement>('[data-selection-action="ab-loop"]')!;
    selectTextNode(document.querySelector(".biliscript-reading-text")!.firstChild as Text);
    expect(quote.hidden).toBe(true);
    expect(loop.hidden).toBe(false);

    selectTextNode(document.querySelector(".biliscript-reading-ov-summary")!.firstChild as Text, 3, 9);
    expect(quote.hidden).toBe(false);
    expect(loop.hidden).toBe(true);
    quote.click();
    expect(readerMocks.openQuoteShareModal).toHaveBeenCalledWith(
      expect.objectContaining({ content: "全片核心简介" })
    );
  });

  it("概览简介选区复制时省略时间戳；Esc 与点击外部自动关闭", async () => {
    const summaryText = document.querySelector(".biliscript-reading-ov-summary")!.firstChild as Text;
    const pop = document.getElementById(ids.readingExplainPop)!;

    selectTextNode(summaryText, 3, 9);
    expect(pop.hidden).toBe(false);
    pop.querySelector<HTMLButtonElement>('[data-selection-action="copy-timestamp"]')!.click();
    await vi.waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("全片核心简介");
    });

    selectTextNode(summaryText, 0, 5);
    expect(pop.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(pop.hidden).toBe(true);

    selectTextNode(summaryText, 0, 5);
    expect(pop.hidden).toBe(false);
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(pop.hidden).toBe(true);
  });
});

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
}

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("字幕与划词高亮零延迟乐观反馈及失败回滚", () => {
  beforeEach(() => {
    resetModuleState();
    resetHighlightMemoryStoreForTests();
    resetSubtitleHighlightsUiForTests();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    mountSelectionDom();
    bindReadingExplainEvents();
    clipState.setBvid("BV1opt00001");
    clipState.setSubtitleBody([
      { from: 85, to: 90, content: "这是第一句很重要的字幕" },
      { from: 91, to: 96, content: "这是紧接着的第二句字幕" }
    ]);
  });

  afterEach(() => {
    resetSubtitleHighlightsUiForTests();
    resetHighlightMemoryStoreForTests();
    vi.restoreAllMocks();
  });

  it("划词点击高亮存笔记在存储 Promise 未决议前立即点亮字幕行、更新缓存并收起胶囊", async () => {
    const store = resolveActiveSubtitleStore();
    const rawPut = store.putNoteHighlights.bind(store);
    const writeGate = createDeferred<void>();
    vi.spyOn(store, "putNoteHighlights").mockImplementation(async (record) => {
      await writeGate.promise;
      await rawPut(record);
    });

    const textNode = document.querySelector(".biliscript-reading-text")!.firstChild as Text;
    const pop = document.getElementById(ids.readingExplainPop)!;
    const item = document.querySelector<HTMLElement>('.biliscript-reading-item[data-index="0"]')!;

    selectTextNode(textNode, 4, 11);
    expect(pop.hidden).toBe(false);

    pop.querySelector<HTMLButtonElement>('[data-selection-action="highlight"]')!.click();

    expect(pop.hidden).toBe(true);
    expect(getCachedHighlightedSubtitleIndexes().has(0)).toBe(true);
    expect(item.classList.contains("is-note-highlighted")).toBe(true);
    expect(item.querySelector(".biliscript-reading-note-badge")).not.toBeNull();
    expect(await loadVideoHighlights("BV1opt00001")).toEqual([]);

    writeGate.resolve();
    await vi.waitFor(async () => {
      const saved = await loadVideoHighlights("BV1opt00001");
      expect(saved).toHaveLength(1);
      expect(saved[0].text).toBe("句很重要的字幕");
    });
    expect(getCachedHighlightedSubtitleIndexes().has(0)).toBe(true);
    expect(item.classList.contains("is-note-highlighted")).toBe(true);
  });

  it("快速连续取消多行高亮在 Promise 未决议前立即隐藏样式，且先序决议不闪烁恢复后续行", async () => {
    await addVideoHighlight("BV1opt00001", { text: "第一句", from: 85, source: "subtitle", subtitleIndex: 0 });
    await addVideoHighlight("BV1opt00001", { text: "第二句", from: 91, source: "subtitle", subtitleIndex: 1 });
    await refreshSubtitleHighlightsFromStore();

    const item0 = document.querySelector<HTMLElement>('.biliscript-reading-item[data-index="0"]')!;
    const item1 = document.querySelector<HTMLElement>('.biliscript-reading-item[data-index="1"]')!;
    expect(item0.classList.contains("is-note-highlighted")).toBe(true);
    expect(item1.classList.contains("is-note-highlighted")).toBe(true);

    const store = resolveActiveSubtitleStore();
    const rawPut = store.putNoteHighlights.bind(store);
    const rawDelete = store.deleteNoteHighlights.bind(store);
    const firstGate = createDeferred<void>();
    const secondGate = createDeferred<void>();
    vi.spyOn(store, "putNoteHighlights").mockImplementation(async (record) => {
      await firstGate.promise;
      await rawPut(record);
    });
    vi.spyOn(store, "deleteNoteHighlights").mockImplementation(async (videoKey) => {
      await secondGate.promise;
      return rawDelete(videoKey);
    });

    const p0 = removeSubtitleItemHighlight(0);
    const p1 = removeSubtitleItemHighlight(1);

    expect(getCachedHighlightedSubtitleIndexes().size).toBe(0);
    expect(item0.classList.contains("is-note-highlighted")).toBe(false);
    expect(item0.querySelector(".biliscript-reading-note-badge")).toBeNull();
    expect(item1.classList.contains("is-note-highlighted")).toBe(false);
    expect(item1.querySelector(".biliscript-reading-note-badge")).toBeNull();

    firstGate.resolve();
    expect(await p0).toBe(true);
    expect(getCachedHighlightedSubtitleIndexes().size).toBe(0);
    expect(item1.classList.contains("is-note-highlighted")).toBe(false);
    expect(item1.querySelector(".biliscript-reading-note-badge")).toBeNull();

    secondGate.resolve();
    expect(await p1).toBe(true);
    expect(await loadVideoHighlights("BV1opt00001")).toEqual([]);
  });

  it("划词高亮写入失败时回滚样式、徽标与内存缓存并展示错误提示，且不误撤该行已有高亮", async () => {
    const store = resolveActiveSubtitleStore();
    const writeGate = createDeferred<void>();
    vi.spyOn(store, "putNoteHighlights").mockImplementationOnce(async () => {
      await writeGate.promise;
      throw new Error("IDB write failed");
    });

    const textNode = document.querySelector(".biliscript-reading-text")!.firstChild as Text;
    const pop = document.getElementById(ids.readingExplainPop)!;
    const item = document.querySelector<HTMLElement>('.biliscript-reading-item[data-index="0"]')!;
    const notice = document.getElementById(ids.readingSubtitleNotice)!;

    selectTextNode(textNode, 0, 5);
    pop.querySelector<HTMLButtonElement>('[data-selection-action="highlight"]')!.click();
    expect(item.classList.contains("is-note-highlighted")).toBe(true);
    expect(getCachedHighlightedSubtitleIndexes().has(0)).toBe(true);

    writeGate.reject(new Error("IDB write failed"));
    await vi.waitFor(() => {
      expect(notice.hidden).toBe(false);
    });
    expect(notice.textContent).toContain("失败");
    expect(getCachedHighlightedSubtitleIndexes().has(0)).toBe(false);
    expect(item.classList.contains("is-note-highlighted")).toBe(false);
    expect(item.querySelector(".biliscript-reading-note-badge")).toBeNull();

    await addVideoHighlight("BV1opt00001", { text: "已有高亮", from: 85, source: "subtitle", subtitleIndex: 0 });
    await refreshSubtitleHighlightsFromStore();
    expect(item.classList.contains("is-note-highlighted")).toBe(true);

    vi.spyOn(store, "putNoteHighlights").mockRejectedValueOnce(new Error("IDB write failed again"));
    selectTextNode(textNode, 4, 11);
    pop.querySelector<HTMLButtonElement>('[data-selection-action="highlight"]')!.click();
    await vi.waitFor(() => {
      expect(notice.textContent).toContain("失败");
    });
    expect(getCachedHighlightedSubtitleIndexes().has(0)).toBe(true);
    expect(item.classList.contains("is-note-highlighted")).toBe(true);
    expect(item.querySelector(".biliscript-reading-note-badge")).not.toBeNull();
  });

  it("取消字幕行高亮写入失败时回滚样式、徽标与内存缓存并展示非阻塞错误提示", async () => {
    await addVideoHighlight("BV1opt00001", { text: "第一句", from: 85, source: "subtitle", subtitleIndex: 0 });
    await refreshSubtitleHighlightsFromStore();

    const store = resolveActiveSubtitleStore();
    const deleteGate = createDeferred<void>();
    vi.spyOn(store, "deleteNoteHighlights").mockImplementationOnce(async () => {
      await deleteGate.promise;
      throw new Error("IDB delete failed");
    });

    const item0 = document.querySelector<HTMLElement>('.biliscript-reading-item[data-index="0"]')!;
    const notice = document.getElementById(ids.readingSubtitleNotice)!;

    const removePromise = removeSubtitleItemHighlight(0);
    expect(getCachedHighlightedSubtitleIndexes().has(0)).toBe(false);
    expect(item0.classList.contains("is-note-highlighted")).toBe(false);
    expect(item0.querySelector(".biliscript-reading-note-badge")).toBeNull();

    deleteGate.reject(new Error("IDB delete failed"));
    expect(await removePromise).toBe(false);

    expect(getCachedHighlightedSubtitleIndexes().has(0)).toBe(true);
    expect(item0.classList.contains("is-note-highlighted")).toBe(true);
    expect(item0.querySelector(".biliscript-reading-note-badge")).not.toBeNull();
    expect(notice.hidden).toBe(false);
    expect(notice.textContent).toContain("失败");
  });
});
