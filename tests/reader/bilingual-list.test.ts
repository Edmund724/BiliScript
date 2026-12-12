import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { READER_MODE_URL, resetModuleState, setLocationUrl } from "../setup.js";
import { DEFAULT_SETTINGS } from "../../apps/extension/src/core/defaults.js";
import { escapeHtml } from "../../apps/extension/src/shared/string-utils.js";
import { formatClock } from "../../apps/extension/src/shared/clock-text.js";
import type { SubtitleBodyItem } from "../../apps/extension/src/core/state.js";
import type { ReadingSubtitleItem } from "../../apps/extension/src/subtitle/core.js";
import type { TestState } from "./reader-test-env.js";

vi.mock("../../apps/extension/src/subtitle/alignment.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../apps/extension/src/subtitle/alignment.js")>();
  return { ...actual, secondaryAlignmentFor: vi.fn(actual.secondaryAlignmentFor) };
});

const SUBTEXT_SELECTOR = ".biliscript-reading-subtext";
const MARK_SELECTOR = "mark.biliscript-reading-search-hit";

function singleTrackItemHtml(item: ReadingSubtitleItem, withHours: boolean): string {
  return `
    <button
      type="button"
      class="biliscript-reading-item"
      data-index="${item.index}"
      data-subtitle-index="${item.index}"
      data-seconds="${item.from}"
    >
      <span class="biliscript-reading-time">${escapeHtml(
        formatClock(item.from, { hours: withHours ? "always" : "never" })
      )}</span>
      <span class="biliscript-reading-text">${escapeHtml(item.content)}</span>
    </button>
  `;
}

let state: TestState;
let clipState: typeof import("../../apps/extension/src/core/state.js").clipState;
let ids: typeof import("../../apps/extension/src/reader/state.js").ids;
let core: typeof import("../../apps/extension/src/subtitle/core.js");
let alignment: typeof import("../../apps/extension/src/subtitle/alignment.js");
let render: typeof import("../../apps/extension/src/reader/batched-render.js");
let search: ReturnType<
  typeof import("../../apps/extension/src/reader/subtitle-search.js").createSubtitleSearch
>;

const MAIN_BODY: SubtitleBodyItem[] = [
  { from: 0, to: 5, content: "第一句" },
  { from: 5, to: 9, content: "第二句" },
  { from: 20, to: 24, content: "独行" }
];
const SECONDARY_MERGED: SubtitleBodyItem[] = [{ from: 0, to: 9, content: "First and second" }];

function setBilingual(on: boolean): void {
  state.setSettings({ ...DEFAULT_SETTINGS, bilingualSubtitles: on, secondarySubtitleLang: "en-US" });
}

function seedSecondaryReady(body: SubtitleBodyItem[]): void {
  clipState.applySecondarySubtitle({ id: "en", url: "https://sub/ai-en.json", body });
}

function ensureList(): HTMLElement {
  const existing = document.getElementById(ids.readingSubtitleList);
  if (existing) {
    return existing;
  }
  const list = document.createElement("div");
  list.id = ids.readingSubtitleList;
  document.body.appendChild(list);
  return list;
}

function renderList(items: ReadingSubtitleItem[]): void {
  ensureList().innerHTML = items.map((item) => render.buildReadingSubtitleItemHtml(item, false)).join("");
}

function renderBody(body: SubtitleBodyItem[]): ReadingSubtitleItem[] {
  clipState.setSubtitleBody(body);
  const items = core.getReadingSubtitleItems(body);
  renderList(items);
  return items;
}

function mountSearchShell(): void {
  const input = document.createElement("input");
  input.id = ids.readingSearchInput;
  document.body.appendChild(input);
  const count = document.createElement("span");
  count.id = ids.readingSearchCount;
  document.body.appendChild(count);
  const prev = document.createElement("button");
  prev.id = ids.readingSearchPrevBtn;
  document.body.appendChild(prev);
  const next = document.createElement("button");
  next.id = ids.readingSearchNextBtn;
  document.body.appendChild(next);
}

function listEl(): HTMLElement {
  return document.getElementById(ids.readingSubtitleList) as HTMLElement;
}

function row(index: number): HTMLElement {
  return listEl().querySelector(`[data-index="${index}"]`) as HTMLElement;
}

function textSpan(index: number): HTMLElement {
  return row(index).querySelector(".biliscript-reading-text") as HTMLElement;
}

function subtextOf(index: number): HTMLElement | null {
  return row(index).querySelector<HTMLElement>(SUBTEXT_SELECTOR);
}

function subtextNodes(): HTMLElement[] {
  return [...listEl().querySelectorAll<HTMLElement>(SUBTEXT_SELECTOR)];
}

function marks(): HTMLElement[] {
  return [...listEl().querySelectorAll<HTMLElement>(MARK_SELECTOR)];
}

function currentMark(): HTMLElement | null {
  return listEl().querySelector<HTMLElement>(`${MARK_SELECTOR}.search-current`);
}

function searchInput(): HTMLInputElement {
  return document.getElementById(ids.readingSearchInput) as HTMLInputElement;
}

function searchCount(): string {
  return (document.getElementById(ids.readingSearchCount) as HTMLElement).textContent || "";
}

function runSearch(needle: string): void {
  searchInput().value = needle;
  search.refresh({ scroll: false });
}

function alignmentInstances(): Set<unknown> {
  return new Set(vi.mocked(alignment.secondaryAlignmentFor).mock.results.map((result) => result.value));
}

function expectNoRetryAffordance(node: HTMLElement): void {
  expect(node.tagName).toBe("SPAN");
  expect(node.getAttribute("role")).toBeNull();
  expect(node.hasAttribute("tabindex")).toBe(false);
  expect(node.querySelector("button, a, [role='button']")).toBeNull();
  expect(node.textContent).not.toContain("重试");
}

beforeEach(async () => {
  resetModuleState();
  document.body.innerHTML = "";
  setLocationUrl(READER_MODE_URL);
  Element.prototype.scrollIntoView = () => {};

  const coreState = await import("../../apps/extension/src/core/state.js");
  state = coreState.state as TestState;
  clipState = coreState.clipState;
  ids = (await import("../../apps/extension/src/reader/state.js")).ids;
  core = await import("../../apps/extension/src/subtitle/core.js");
  alignment = await import("../../apps/extension/src/subtitle/alignment.js");
  vi.mocked(alignment.secondaryAlignmentFor).mockClear();
  render = await import("../../apps/extension/src/reader/batched-render.js");
  const searchMod = await import("../../apps/extension/src/reader/subtitle-search.js");
  mountSearchShell();
  search = searchMod.createSubtitleSearch({
    getSearchInput: () =>
      document.getElementById(ids.readingSearchInput) as HTMLInputElement | null,
    getSubtitleList: () => document.getElementById(ids.readingSubtitleList),
    flushReadingSubtitleToIndex: (itemIndex) =>
      render.ensureReadingSubtitleRenderedUpTo(itemIndex),
    noteManualReaderInteraction: () => {}
  });
});

afterEach(() => {
  document.body.innerHTML = "";
  clipState.clearSecondarySubtitle();
  state.setSettings({ ...DEFAULT_SETTINGS });
});

describe("06 双语列表：双语关零行为差", () => {
  it("副轨就绪但双语关：条目 HTML 与单轨模板逐字节相同（两档 withHours + 转义）", () => {
    setBilingual(false);
    seedSecondaryReady(SECONDARY_MERGED);

    const items: ReadingSubtitleItem[] = [
      { index: 0, from: 0, to: 5, content: "普通句" },
      { index: 3, from: 65, to: 70, content: "中途句" },
      { index: 7, from: 3661, to: 3670, content: 'a<b>&"c"' }
    ];
    for (const item of items) {
      expect(render.buildReadingSubtitleItemHtml(item, false)).toBe(singleTrackItemHtml(item, false));
      expect(render.buildReadingSubtitleItemHtml(item, true)).toBe(singleTrackItemHtml(item, true));
    }
    expect(render.buildReadingSubtitleItemHtml(items[0], false)).not.toContain(SUBTEXT_SELECTOR);
  });

  it("双语关：渲染行只有「时间戳 + 主文」两个子节点，主文 span 恰一个文本节点", () => {
    setBilingual(false);
    seedSecondaryReady(SECONDARY_MERGED);
    renderBody(MAIN_BODY);

    expect(subtextNodes().length).toBe(0);
    expect(row(0).children.length).toBe(2);
    expect(row(0).querySelector(".biliscript-reading-time")?.nextElementSibling).toBe(textSpan(0));
    expect(textSpan(0).childNodes.length).toBe(1);
    expect(textSpan(0).textContent).toBe("第一句");
  });

  it("双语关：搜索命中集合与单轨态逐项相同（副轨正文不参与）", () => {
    setBilingual(false);
    seedSecondaryReady([{ from: 0, to: 5, content: "target in secondary" }]);
    renderBody([{ from: 0, to: 5, content: "target in main" }]);

    runSearch("target");
    expect(searchCount()).toBe("1 / 1");
    expect(marks().length).toBe(1);
    expect(currentMark()?.closest(SUBTEXT_SELECTOR)).toBeNull();
    expect(subtextNodes().length).toBe(0);
  });
});

describe("06 双语列表：副行渲染（ready / 折叠 / 占位）", () => {
  it("副行内嵌在主文 span 内、主文之后（grid 两列与时间戳落位不动）", () => {
    setBilingual(true);
    seedSecondaryReady(SECONDARY_MERGED);
    renderBody(MAIN_BODY);

    expect(textSpan(0).parentElement).toBe(row(0));
    expect(row(0).querySelector(".biliscript-reading-time")?.nextElementSibling).toBe(textSpan(0));
    expect(
      render.buildReadingSubtitleItemHtml(core.getReadingSubtitleItems(MAIN_BODY)[0], false)
    ).toContain(
      '<span class="biliscript-reading-text">第一句<span class="biliscript-reading-subtext" data-state="ready">First and second</span></span>'
    );
  });

  it("合并段（2 主段 ↔ 1 副段）：两行显示同一句；无重叠的行没有副行节点", () => {
    setBilingual(true);
    seedSecondaryReady(SECONDARY_MERGED);
    renderBody(MAIN_BODY);

    expect(subtextOf(0)?.textContent).toBe("First and second");
    expect(subtextOf(1)?.textContent).toBe("First and second");
    expect(subtextOf(0)?.getAttribute("data-state")).toBe("ready");
    expect(subtextOf(1)?.getAttribute("data-state")).toBe("ready");
    expect(subtextOf(2)).toBeNull();
    expect(subtextNodes().length).toBe(2);
  });

  it("副轨槽 idle：双语开着也不出副行节点（不发光秃 span 占位）", () => {
    setBilingual(true);
    clipState.clearSecondarySubtitle();
    renderBody(MAIN_BODY);

    expect(subtextNodes().length).toBe(0);
    expect(render.buildReadingSubtitleItemHtml(core.getReadingSubtitleItems(MAIN_BODY)[0], false)).not.toContain(
      SUBTEXT_SELECTOR
    );
  });

  it("副轨 loading：每行出占位、data-state=loading，占位不可点", () => {
    setBilingual(true);
    clipState.markSecondarySubtitleLoading({ id: "en", url: "https://sub/ai-en.json" });
    renderBody(MAIN_BODY);

    for (const index of [0, 1, 2]) {
      const node = subtextOf(index);
      expect(node?.textContent).toBe("译文加载中…");
      expect(node?.getAttribute("data-state")).toBe("loading");
      expectNoRetryAffordance(node!);
    }
    expect(textSpan(2).firstChild?.textContent).toBe("独行");
  });

  it("副轨 error：每行出失败占位、data-state=fail，占位不可点", () => {
    setBilingual(true);
    clipState.markSecondarySubtitleLoading({ id: "en", url: "https://sub/ai-en.json" });
    clipState.markSecondarySubtitleError();
    renderBody(MAIN_BODY);

    for (const index of [0, 1, 2]) {
      const node = subtextOf(index);
      expect(node?.textContent).toBe("译文加载失败");
      expect(node?.getAttribute("data-state")).toBe("fail");
      expectNoRetryAffordance(node!);
    }
  });

  it("配对索引一批只建一次（300 行渲染 + 300 行匹配都不是平方级）", () => {
    setBilingual(true);
    const body: SubtitleBodyItem[] = [];
    for (let i = 0; i < 300; i += 1) {
      body.push({ from: i * 2, to: i * 2 + 1, content: `主文${i}` });
    }
    seedSecondaryReady([{ from: 0, to: 600, content: "整段译文" }]);
    renderBody(body);
    expect(alignmentInstances().size).toBe(1);

    runSearch("整段译文");
    expect(searchCount()).toBe("1 / 300");
    expect(alignmentInstances().size).toBe(1);
  });

  it("副轨 body 换成新引用后重建索引（memo 键 = body 引用，写路径整体替换引用）", () => {
    setBilingual(true);
    seedSecondaryReady([{ from: 0, to: 5, content: "old translation" }]);
    renderBody(MAIN_BODY);
    expect(alignmentInstances().size).toBe(1);
    expect(subtextOf(0)?.textContent).toBe("old translation");

    seedSecondaryReady([{ from: 0, to: 9, content: "new translation" }]);
    renderBody(MAIN_BODY);
    expect(alignmentInstances().size).toBe(2);
    expect(subtextOf(0)?.textContent).toBe("new translation");
  });
});

describe("06 双语列表：双轨搜索", () => {
  it("只存在于副行的命中：被找到、被计数、可导航，副行结构在高亮重建后仍在", () => {
    setBilingual(true);
    seedSecondaryReady([
      { from: 0, to: 5, content: "hello target" },
      { from: 5, to: 10, content: "second target" }
    ]);
    renderBody([
      { from: 0, to: 5, content: "第一句" },
      { from: 5, to: 10, content: "第二句" }
    ]);
    const subtextBefore = subtextOf(0);

    runSearch("target");
    expect(searchCount()).toBe("1 / 2");
    expect(marks().length).toBe(2);
    expect(marks()[0].closest(SUBTEXT_SELECTOR)).toBe(subtextBefore);
    expect(currentMark()).toBe(marks()[0]);
    expect(subtextOf(0)).toBe(subtextBefore);
    expect(subtextBefore?.getAttribute("data-state")).toBe("ready");
    expect(subtextBefore?.textContent).toBe("hello target");

    search.move(1);
    expect(searchCount()).toBe("2 / 2");
    expect(currentMark()?.closest(SUBTEXT_SELECTOR)).toBe(subtextOf(1));
    expect(currentMark()?.textContent).toBe("target");
  });

  it("同一行主行 + 副行都命中：DOM 顺序 = match 顺序（主行 ordinal 更低）", () => {
    setBilingual(true);
    seedSecondaryReady([{ from: 0, to: 5, content: "target in sub" }]);
    renderBody([
      { from: 0, to: 5, content: "target in main" },
      { from: 5, to: 10, content: "不含该词" }
    ]);

    runSearch("target");
    expect(searchCount()).toBe("1 / 2");
    const rowMarks = [...row(0).querySelectorAll<HTMLElement>(MARK_SELECTOR)];
    expect(rowMarks.length).toBe(2);
    expect(rowMarks[0].parentElement).toBe(textSpan(0));
    expect(rowMarks[1].closest(SUBTEXT_SELECTOR)).not.toBeNull();
    expect(currentMark()).toBe(rowMarks[0]);
    expect(currentMark()?.closest(SUBTEXT_SELECTOR)).toBeNull();

    search.move(1);
    expect(searchCount()).toBe("2 / 2");
    expect(currentMark()).toBe(rowMarks[1]);
    expect(currentMark()?.closest(SUBTEXT_SELECTOR)).not.toBeNull();
  });

  it("占位文案不产生命中：loading / fail 文案搜不到，主行命中照常", () => {
    setBilingual(true);
    clipState.markSecondarySubtitleLoading({ id: "en", url: "https://sub/ai-en.json" });
    renderBody([{ from: 0, to: 5, content: "主行正文" }]);
    expect(subtextOf(0)?.getAttribute("data-state")).toBe("loading");

    runSearch("译文");
    expect(searchCount()).toBe("无匹配");
    expect(marks().length).toBe(0);
    runSearch("加载");
    expect(searchCount()).toBe("无匹配");
    expect(marks().length).toBe(0);

    runSearch("主行");
    expect(searchCount()).toBe("1 / 1");
    expect(marks()[0].closest(SUBTEXT_SELECTOR)).toBeNull();
    expect(subtextOf(0)?.querySelectorAll("mark").length).toBe(0);

    clipState.markSecondarySubtitleError();
    renderBody([{ from: 0, to: 5, content: "主行正文" }]);
    runSearch("失败");
    expect(searchCount()).toBe("无匹配");
    expect(marks().length).toBe(0);
    runSearch("主行");
    expect(searchCount()).toBe("1 / 1");
    expect(subtextOf(0)?.querySelectorAll("mark").length).toBe(0);
  });

  it("批次回执：后上屏的条目由 hook 补高亮，副行 span 保持", () => {
    setBilingual(true);
    seedSecondaryReady([
      { from: 0, to: 5, content: "hello target" },
      { from: 5, to: 10, content: "second target" }
    ]);
    const items = renderBody([
      { from: 0, to: 5, content: "第一句" },
      { from: 5, to: 10, content: "第二句" }
    ]);
    renderList([items[0]]);
    runSearch("target");
    expect(marks().length).toBe(1);

    listEl().insertAdjacentHTML("beforeend", render.buildReadingSubtitleItemHtml(items[1], false));
    expect(marks().length).toBe(1);
    search.handleRangeAppended(1, 2);
    expect(marks().length).toBe(2);
    expect(row(1).querySelector<HTMLElement>(MARK_SELECTOR)?.closest(SUBTEXT_SELECTOR)).not.toBeNull();
    expect(subtextOf(1)?.getAttribute("data-state")).toBe("ready");
    expect(subtextOf(1)?.textContent).toBe("second target");
  });

  it("清除搜索：两行文本逐字还原，副行节点仍在", () => {
    setBilingual(true);
    seedSecondaryReady([{ from: 0, to: 5, content: "target in sub" }]);
    renderBody([{ from: 0, to: 5, content: "target in main" }]);

    runSearch("target");
    expect(marks().length).toBe(2);
    search.clear();
    expect(marks().length).toBe(0);
    expect(searchCount()).toBe("");
    expect(textSpan(0).textContent).toBe("target in maintarget in sub");
    const subtext = subtextOf(0);
    expect(subtext?.textContent).toBe("target in sub");
    expect(subtext?.getAttribute("data-state")).toBe("ready");
    expect(subtext?.querySelectorAll("mark").length).toBe(0);
  });

  it("双语开后又关：命中集合 / 高亮回到单轨结果，重渲后没有副行节点", () => {
    setBilingual(true);
    seedSecondaryReady([{ from: 0, to: 5, content: "target in sub" }]);
    const body: SubtitleBodyItem[] = [{ from: 0, to: 5, content: "target in main" }];
    const items = renderBody(body);
    runSearch("target");
    expect(searchCount()).toBe("1 / 2");

    setBilingual(false);
    const staleSubtext = subtextOf(0);
    search.refresh({ scroll: false });
    expect(searchCount()).toBe("1 / 1");
    expect(marks().length).toBe(1);
    expect(marks()[0].closest(SUBTEXT_SELECTOR)).toBeNull();
    expect(staleSubtext?.querySelectorAll("mark").length).toBe(0);
    expect(staleSubtext?.textContent).toBe("target in sub");

    renderList(items);
    expect(subtextNodes().length).toBe(0);
    search.refresh({ scroll: false });
    expect(searchCount()).toBe("1 / 1");
    expect(marks().length).toBe(1);
    expect(textSpan(0).textContent).toBe("target in main");
  });
});
