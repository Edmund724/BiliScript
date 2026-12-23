import { clipState, state } from "../state/page-state.js";
import { isReaderTranscribing } from "../state/transcribing.js";
import { activeById } from "../shared/active-host.js";
import { resolveNodeDocument } from "../shared/cross-doc.js";
import { getRenderableReadingSubtitleItems } from "../subtitle/items.js";
import { secondaryAlignmentFor } from "../subtitle/alignment.js";
import type { SecondaryAlignment } from "../subtitle/alignment.js";
import { ids } from "../shared/dom-ids.js";
import { createNumberFlow, type NumberFlowController } from "../ui/number-flow.js";
import {
  findSubtitleItem,
  getSubtextNode,
  isSubtextReady,
  replaceMainLineContent
} from "./subtitle-item-dom.js";

const SEARCH_HIT_MARK_CLASS = "biliscript-reading-search-hit";
const SEARCH_CURRENT_CLASS = "search-current";
export const TRANSCRIBING_SEARCH_EMPTY_CLASS = "biliscript-reading-search-empty";
export const TRANSCRIBING_SEARCH_EMPTY_TEXT = "已转写片段暂无匹配，后续片段转写中…";
export const TRANSCRIBING_SEARCH_COUNT_TEXT = "转写中…";

interface SearchRange {
  start: number;
  end: number;
}

interface SearchMatch {
  itemIndex: number;
  ordinal: number;
}

interface ItemHighlightRanges {
  mainText: string;
  mainRanges: SearchRange[];
  secondaryText: string | null;
  secondaryRanges: SearchRange[];
}

export interface SubtitleSearchDeps {
  scrollToMatch?(list: HTMLElement, targetTop: number): void;
  getSearchInput(): HTMLInputElement | null;
  getSubtitleList(): HTMLElement | null;
  flushReadingSubtitleToIndex(itemIndex: number): void;
  noteManualReaderInteraction(): void;
  projectTranscribeSearchList?: (searchQuery: string) => void;
}

export interface SubtitleSearch {
  dispose(): void;
  refresh(options?: { preserveIndex?: boolean; scroll?: boolean }): void;
  move(direction: 1 | -1): void;
  clear(): void;
  handleRangeAppended(fromIndex: number, toIndex: number): void;
}

export function compileSubtitleQuery(needle: string, flags: "gi" | "i"): RegExp {
  return new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), flags);
}

function findLiteralMatches(text: string, matcher: RegExp): SearchRange[] {
  const ranges: SearchRange[] = [];
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(text)) !== null) {
    ranges.push({ start: match.index, end: matcher.lastIndex });
  }
  return ranges;
}

function resolveSecondarySearchAlignment(): SecondaryAlignment | null {
  if (!state.settings.bilingualSubtitles) {
    return null;
  }
  const slot = clipState.secondarySubtitle;
  if (!slot || slot.state !== "ready" || !Array.isArray(slot.body) || slot.body.length === 0) {
    return null;
  }
  return secondaryAlignmentFor(slot.body);
}

function buildHighlightFragment(
  source: string,
  ranges: SearchRange[],
  doc: Document
): DocumentFragment {
  const fragment = doc.createDocumentFragment();
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) {
      fragment.appendChild(doc.createTextNode(source.slice(cursor, range.start)));
    }
    const mark = doc.createElement("mark");
    mark.className = SEARCH_HIT_MARK_CLASS;
    mark.textContent = source.slice(range.start, range.end);
    fragment.appendChild(mark);
    cursor = range.end;
  }
  if (cursor < source.length) {
    fragment.appendChild(doc.createTextNode(source.slice(cursor)));
  }
  return fragment;
}

export function createSubtitleSearch(deps: SubtitleSearchDeps): SubtitleSearch {
  let query = "";
  let matches: SearchMatch[] = [];
  let itemRanges = new Map<number, ItemHighlightRanges>();
  let currentIndex = -1;

  let currentActiveItemNode: HTMLElement | null = null;
  let currentActiveMarkNode: HTMLElement | null = null;
  let countFlowEl: HTMLElement | null = null;
  let countFlow: NumberFlowController | null = null;

  function getItemNode(itemIndex: number): HTMLElement | null {
    return findSubtitleItem(deps.getSubtitleList(), itemIndex);
  }

  function clearCurrentMatchHighlight(): void {
    if (currentActiveItemNode) {
      currentActiveItemNode.classList.remove(SEARCH_CURRENT_CLASS);
      currentActiveItemNode = null;
    }
    if (currentActiveMarkNode) {
      currentActiveMarkNode.classList.remove(SEARCH_CURRENT_CLASS);
      currentActiveMarkNode = null;
    }
  }

  function computeMatches(needle: string): void {
    const matcher = compileSubtitleQuery(needle, "gi");
    const secondary = resolveSecondarySearchAlignment();
    for (const item of getRenderableReadingSubtitleItems()) {
      const mainRanges = findLiteralMatches(item.content, matcher);
      const secondaryText = secondary ? secondary.query(item) : null;
      const secondaryRanges = secondaryText ? findLiteralMatches(secondaryText, matcher) : [];
      const total = mainRanges.length + secondaryRanges.length;
      if (total === 0) {
        continue;
      }
      itemRanges.set(item.index, {
        mainText: item.content,
        mainRanges,
        secondaryText,
        secondaryRanges
      });
      for (let ordinal = 0; ordinal < total; ordinal += 1) {
        matches.push({ itemIndex: item.index, ordinal });
      }
    }
  }

  function highlightItemNode(node: HTMLElement, itemIndex: number): boolean {
    const ranges = itemRanges.get(itemIndex);
    if (!ranges) {
      return false;
    }
    const { mainText, mainRanges, secondaryText, secondaryRanges } = ranges;
    const subtextSpan = getSubtextNode(node);
    if (subtextSpan && isSubtextReady(node) && secondaryRanges.length > 0) {
      const subtextRaw = secondaryText ?? subtextSpan.textContent ?? "";
      const speech = Array.from(subtextSpan.children).find((child) =>
        child.classList.contains("biliscript-speech-btn")
      );
      const fragment = buildHighlightFragment(subtextRaw, secondaryRanges, resolveNodeDocument(node));
      if (speech) {
        subtextSpan.replaceChildren(fragment, speech);
      } else {
        subtextSpan.replaceChildren(fragment);
      }
    }
    return replaceMainLineContent(node, buildHighlightFragment(mainText, mainRanges, resolveNodeDocument(node)));
  }

  function clearSearchHighlights(): void {
    clearCurrentMatchHighlight();
    const list = deps.getSubtitleList();
    if (!list) {
      return;
    }
    const parents = new Set<Element>();
    list.querySelectorAll(`mark.${SEARCH_HIT_MARK_CLASS}`).forEach((mark) => {
      if (mark.parentElement) parents.add(mark.parentElement);
      mark.replaceWith(resolveNodeDocument(mark).createTextNode(mark.textContent || ""));
    });
    for (const parent of parents) parent.normalize();
  }

  function applyHighlightsToRendered(needle: string): void {
    if (!needle || matches.length === 0) {
      return;
    }
    for (const itemIndex of itemRanges.keys()) {
      const node = getItemNode(itemIndex);
      if (node) {
        highlightItemNode(node, itemIndex);
      }
    }
  }

  function revealCurrentMatch({ scroll = true }: { scroll?: boolean } = {}): void {
    clearCurrentMatchHighlight();
    const list = deps.getSubtitleList();
    if (!list) {
      return;
    }
    const match = matches[currentIndex];
    if (!match) {
      return;
    }
    let node = getItemNode(match.itemIndex);
    if (!node) {
      deps.flushReadingSubtitleToIndex(match.itemIndex);
      node = getItemNode(match.itemIndex);
    }
    if (!node) {
      return;
    }
    const mark = node.querySelectorAll<HTMLElement>(`mark.${SEARCH_HIT_MARK_CLASS}`)[match.ordinal];
    if (mark) {
      mark.classList.add(SEARCH_CURRENT_CLASS);
      currentActiveMarkNode = mark;
    }
    node.classList.add(SEARCH_CURRENT_CLASS);
    currentActiveItemNode = node;
    if (scroll) {
      deps.noteManualReaderInteraction();
      const listRect = list.getBoundingClientRect();
      const nodeRect = node.getBoundingClientRect();
      const targetTop =
        listRect.height > 0 && nodeRect.height > 0
          ? Math.max(
              0,
              Math.round(
                list.scrollTop + (nodeRect.top - listRect.top) - Math.max(0, (list.clientHeight - node.clientHeight) / 2)
              )
            )
          : Math.max(
              0,
              Math.round(node.offsetTop - list.offsetTop - Math.max(0, (list.clientHeight - node.clientHeight) / 2))
            );
      if (deps.scrollToMatch) {
        deps.scrollToMatch(list, targetTop);
      } else {
        list.scrollTo?.({ top: targetTop, behavior: "smooth" });
      }
    }
  }

  function updateSearchControls(): void {
    const clearBtn = activeById(ids.readingSearchClearBtn, "button");
    const countNode = activeById(ids.readingSearchCount);
    const prev = activeById(ids.readingSearchPrevBtn, "button");
    const next = activeById(ids.readingSearchNextBtn, "button");
    if (clearBtn) {
      clearBtn.hidden = !query;
    }
    if (countNode) {
      if (countFlowEl !== countNode) {
        countFlow?.destroy();
        countFlowEl = countNode;
        countFlow = createNumberFlow(countNode);
      }
      const countText = !query
        ? ""
        : matches.length > 0
          ? `${currentIndex + 1} / ${matches.length}`
          : isReaderTranscribing()
            ? TRANSCRIBING_SEARCH_COUNT_TEXT
            : "无匹配";
      countFlow?.setValue(countText);
    } else if (countFlow) {
      countFlow.destroy();
      countFlow = null;
      countFlowEl = null;
    }
    if (prev) {
      prev.disabled = matches.length === 0;
    }
    if (next) {
      next.disabled = matches.length === 0;
    }
  }

  function refresh(
    {
      preserveIndex = false,
      scroll = true
    }: { preserveIndex?: boolean; scroll?: boolean } = {}
  ): void {
    const input = deps.getSearchInput();
    const nextQuery = String(input?.value || "").trim();
    const transcribing = isReaderTranscribing();
    const queryChanged = nextQuery !== query;
    if (!nextQuery && !query) {
      clearCurrentMatchHighlight();
      matches = [];
      itemRanges = new Map();
      currentIndex = -1;
      updateSearchControls();
      return;
    }
    const previousIndex = currentIndex;
    clearSearchHighlights();
    matches = [];
    itemRanges = new Map();
    currentIndex = -1;
    query = nextQuery;
    if (!query) {
      if (transcribing && queryChanged) {
        deps.projectTranscribeSearchList?.("");
      }
      updateSearchControls();
      return;
    }
    computeMatches(query);
    if (transcribing && queryChanged) {
      deps.projectTranscribeSearchList?.(query);
    }
    applyHighlightsToRendered(query);
    if (matches.length > 0) {
      currentIndex = preserveIndex ? Math.min(Math.max(previousIndex, 0), matches.length - 1) : 0;
      revealCurrentMatch({ scroll });
    }
    updateSearchControls();
  }

  function move(direction: 1 | -1): void {
    if (matches.length === 0) {
      return;
    }
    currentIndex = (currentIndex + direction + matches.length) % matches.length;
    revealCurrentMatch();
    updateSearchControls();
  }

  function clear(): void {
    const hadQuery = Boolean(query);
    const input = deps.getSearchInput();
    if (input) {
      input.value = "";
    }
    if (query) {
      clearSearchHighlights();
    } else {
      clearCurrentMatchHighlight();
    }
    matches = [];
    itemRanges = new Map();
    currentIndex = -1;
    query = "";
    if (hadQuery && isReaderTranscribing()) {
      deps.projectTranscribeSearchList?.("");
    }
    updateSearchControls();
  }

  function handleRangeAppended(fromIndex: number, toIndex: number): void {
    if (!query || matches.length === 0) {
      return;
    }
    let lo = 0;
    let hi = matches.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const midMatch = matches[mid];
      if (midMatch && midMatch.itemIndex < fromIndex) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    let lastItemIndex = -1;
    for (let i = lo; i < matches.length; i += 1) {
      const match = matches[i];
      if (!match || match.itemIndex >= toIndex) {
        break;
      }
      const itemIndex = match.itemIndex;
      if (itemIndex === lastItemIndex) {
        continue;
      }
      lastItemIndex = itemIndex;
      const node = getItemNode(itemIndex);
      if (node) {
        highlightItemNode(node, itemIndex);
      }
    }
  }

  function dispose(): void {
    clearCurrentMatchHighlight();
    countFlow?.destroy();
  }

  return { refresh, move, clear, handleRangeAppended, dispose };
}
