import { state } from "@biliscript/reader/state/page-state";
import { getRenderableSubtitleItems } from "@biliscript/reader/state/transcribing";
import { activeById } from "@biliscript/reader/shared/active-host";
import { formatClock } from "@biliscript/core/shared/clock-text";
import {
  isElementNode,
  requireActiveById,
  resolveNodeWindow,
  writeActiveClipboardText
} from "@biliscript/reader/shared/cross-doc";
import { shouldShowHoursInNote } from "@biliscript/core/notes/section-lines";
import type { NoteHighlightSource } from "../notes/highlights-store.js";
import { withReader } from "../ui/reader-gate.js";
import { flashCopySweep } from "@biliscript/reader/ui/copy-feedback";
import { captureTriggerRect } from "@biliscript/reader/ui/trigger-motion";
import { createSelectionPopover, elementFromNode } from "./selection-popover.js";
import { ids } from "@biliscript/reader/shared/dom-ids";
import {
  closestSubtitleItem,
  findSubtitleItem,
  getMainLineText,
  getSubtextNode,
  SUBTITLE_SUBTEXT_CLASS
} from "@biliscript/reader/views/subtitle-item-dom";
import { addSubtitleItemHighlight } from "./subtitle/highlights-ui.js";
import { speechButton } from "@biliscript/reader/ui/speech-button";
import { stopReadingSpeech, toggleReadingSpeech } from "./speech.js";

export type SelectionToolbarAction =
  | "highlight"
  | "explain"
  | "quote-card"
  | "copy-timestamp"
  | "ab-loop";

interface SelectionSnapshot {
  source: NoteHighlightSource;
  selection: string;
  line: string;
  from: number | null;
  itemIndex: string;
  endItemIndex: string;
  inReadySubtext: boolean;
}

interface PendingPlacementTarget {
  anchorEl: HTMLElement;
  range: Range;
  snapshot: SelectionSnapshot;
}

export function buildExplainPopHtml(): string {
  return `
            <div id="${ids.readingExplainPop}" class="biliscript-reading-explain-pop" role="toolbar" aria-label="划词快捷操作" hidden>
              ${speechButton("selection", "biliscript-selection-pill-btn")}
              <button type="button" class="biliscript-selection-pill-btn" data-selection-action="highlight">高亮存笔记</button>
              <button type="button" class="biliscript-selection-pill-btn biliscript-reading-explain-btn" data-selection-action="explain">AI 解释</button>
              <button type="button" class="biliscript-selection-pill-btn" data-selection-action="quote-card">生成金句卡</button>
              <button type="button" class="biliscript-selection-pill-btn" data-selection-action="copy-timestamp">复制带时间戳</button>
              <button type="button" class="biliscript-selection-pill-btn" data-selection-action="ab-loop" title="循环播放所选字幕对应的视频片段">区间复读</button>
            </div>
  `;
}

export function buildExplainCardHostHtml(): string {
  return `
            <div id="${ids.readingExplainCard}" class="biliscript-reading-explain-card" hidden></div>
  `;
}

export function formatSelectionTimestampCopy(
  selection: string,
  from: number | null,
  withHours: boolean
): string {
  const cleanText = String(selection || "").trim();
  if (!cleanText) {
    return "";
  }
  if (from === null || !Number.isFinite(from) || from < 0) {
    return cleanText;
  }
  return `[${formatClock(from, { hours: withHours ? "always" : "never" })}] ${cleanText}`;
}

export { computeSelectionPopPosition } from "./selection-popover.js";

type ExplainCardClickHandler = (event: MouseEvent) => void;

let cleanupExplainHostBindings: (() => void) | null = null;
let registeredExplainCardClickHandler: ExplainCardClickHandler | null = null;

export function registerExplainCardClickHandler(handler: ExplainCardClickHandler): void {
  registeredExplainCardClickHandler = handler;
}

export function unbindReadingExplainEvents(): void {
  cleanupExplainHostBindings?.();
  cleanupExplainHostBindings = null;
}

const SELECTION_TOOLBAR_LABELS: Record<SelectionToolbarAction, string> = {
  highlight: "高亮存笔记",
  explain: "AI 解释",
  "quote-card": "生成金句卡",
  "copy-timestamp": "复制带时间戳",
  "ab-loop": "区间复读"
};

function isSelectionToolbarAction(value: string | undefined): value is SelectionToolbarAction {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SELECTION_TOOLBAR_LABELS, value);
}

export function bindReadingExplainEvents(): void {
  unbindReadingExplainEvents();

  const readingExplainPop = requireActiveById(ids.readingExplainPop);
  const popContainer = readingExplainPop.parentElement ?? requireActiveById(ids.readingScriptPanel);
  const subtitleList = requireActiveById(ids.readingSubtitleList);
  const overviewBody = activeById(ids.readingOverviewBody);

  let feedbackTimer: ReturnType<typeof setTimeout> | null = null;

  const clearFeedbackTimer = () => {
    if (feedbackTimer !== null) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
    }
  };

  const resetActionButtonLabels = () => {
    readingExplainPop.querySelectorAll<HTMLButtonElement>("[data-selection-action].is-feedback").forEach((btn) => {
      const action = btn.dataset.selectionAction;
      if (isSelectionToolbarAction(action)) {
        btn.textContent = SELECTION_TOOLBAR_LABELS[action];
      }
      btn.classList.remove("is-feedback");
    });
  };

  const resolveSubtitleSelection = (
    range: Range,
    startEl: Element | null,
    endEl: Element | null,
    text: string
  ): PendingPlacementTarget | null => {
    const startItem = closestSubtitleItem(startEl);
    const endItem = closestSubtitleItem(endEl);
    if (
      !startItem ||
      !endItem ||
      !subtitleList.contains(startItem) ||
      !subtitleList.contains(endItem)
    ) {
      return null;
    }

    const touchesTime = Boolean(
      startEl?.closest(".biliscript-reading-time") ||
      endEl?.closest(".biliscript-reading-time") ||
      (startItem === endItem &&
        (() => {
          const timeEl = startItem.querySelector<HTMLElement>(".biliscript-reading-time");
          return Boolean(timeEl && typeof range.intersectsNode === "function" && range.intersectsNode(timeEl));
        })())
    );
    if (touchesTime) {
      return null;
    }

    const startSub = startEl?.closest<HTMLElement>(`.${SUBTITLE_SUBTEXT_CLASS}`) ?? null;
    const endSub = endEl?.closest<HTMLElement>(`.${SUBTITLE_SUBTEXT_CLASS}`) ?? null;
    const subEl = startItem === endItem ? getSubtextNode(startItem) : null;
    const subNotReady = Boolean(subEl && subEl.dataset.state !== "ready");
    const touchesInvalidSubtext =
      Boolean((startSub && startSub.dataset.state !== "ready") || (endSub && endSub.dataset.state !== "ready")) ||
      Boolean(subNotReady && subEl && typeof range.intersectsNode === "function" && range.intersectsNode(subEl));
    if (touchesInvalidSubtext) {
      return null;
    }

    const inReadySubtext = Boolean(
      (startSub && startSub.dataset.state === "ready") || (endSub && endSub.dataset.state === "ready")
    );
    const rawStartIdx = Number(startItem.dataset.index);
    const rawEndIdx = Number(endItem.dataset.index);
    const hasOrderedIndices = Number.isInteger(rawStartIdx) && Number.isInteger(rawEndIdx);
    const firstItem = hasOrderedIndices && rawStartIdx > rawEndIdx ? endItem : startItem;
    const lastItem = hasOrderedIndices && rawStartIdx > rawEndIdx ? startItem : endItem;
    const mainLine = getMainLineText(firstItem).trim();
    const subLine = inReadySubtext ? getSubtextNode(firstItem)?.textContent?.trim() || "" : "";
    const line =
      firstItem === lastItem
        ? mainLine && subLine
          ? `${mainLine}（${subLine}）`
          : mainLine
        : text;
    const fromSeconds = Number(firstItem.dataset.seconds);
    return {
      anchorEl: firstItem,
      range,
      snapshot: {
        source: "subtitle",
        selection: text,
        line: line || text,
        from: Number.isFinite(fromSeconds) && fromSeconds >= 0 ? fromSeconds : 0,
        itemIndex: firstItem.dataset.index || "",
        endItemIndex: lastItem.dataset.index || firstItem.dataset.index || "",
        inReadySubtext
      }
    };
  };

  const resolveOverviewSelection = (
    range: Range,
    startEl: Element | null,
    endEl: Element | null,
    text: string
  ): PendingPlacementTarget | null => {
    const currentOverviewBody = overviewBody ?? activeById(ids.readingOverviewBody);
    if (!currentOverviewBody || currentOverviewBody.closest("[hidden]")) {
      return null;
    }
    if (!startEl || !endEl || !currentOverviewBody.contains(startEl) || !currentOverviewBody.contains(endEl)) {
      return null;
    }
    const disallowed = ".biliscript-reading-ov-strip, .biliscript-reading-ov-footer, .biliscript-reading-placeholder, .biliscript-reading-time";
    if (startEl.closest(disallowed) || endEl.closest(disallowed)) {
      return null;
    }
    const anchorBlock =
      startEl.closest<HTMLElement>(
        ".biliscript-reading-ov-chapter, .biliscript-reading-ov-quote, .biliscript-reading-ov-summary"
      ) ?? null;
    if (!anchorBlock || !currentOverviewBody.contains(anchorBlock)) {
      return null;
    }

    const rawSeconds = anchorBlock.dataset.seconds;
    const parsedSeconds = rawSeconds !== undefined && rawSeconds !== "" ? Number(rawSeconds) : NaN;
    const from = Number.isFinite(parsedSeconds) && parsedSeconds >= 0 ? parsedSeconds : null;
    const blockText = Array.from(anchorBlock.querySelectorAll(
      ":scope > .biliscript-reading-ov-quote-text, .biliscript-reading-ov-chapter-title, .biliscript-reading-ov-chapter-desc"
    ), (part) => part.textContent?.trim()).join("\n") || anchorBlock.textContent?.trim() || text;

    return {
      anchorEl: anchorBlock,
      range,
      snapshot: {
        source: "overview",
        selection: text,
        line: blockText,
        from,
        itemIndex: "",
        endItemIndex: "",
        inReadySubtext: false
      }
    };
  };

  const popover = createSelectionPopover<PendingPlacementTarget>({
    pop: readingExplainPop,
    container: popContainer,
    fallbackWidth: 388,
    scrollTargets: [subtitleList, overviewBody, requireActiveById(ids.readingTabBodyOverview)],
    resolveTarget(selection) {
      if (state.reader.readingSettingsExpanded || !selection?.rangeCount) return null;
      const text = selection.toString().trim();
      if (!text) return null;
      const range = selection.getRangeAt(0);
      const startEl = elementFromNode(range.startContainer);
      const endEl = elementFromNode(range.endContainer);
      return resolveSubtitleSelection(range, startEl, endEl, text) ??
        resolveOverviewSelection(range, startEl, endEl, text);
    },
    prepare({ snapshot }) {
      clearFeedbackTimer();
      resetActionButtonLabels();
      if (readingExplainPop.dataset.source !== snapshot.source) {
        const quoteBtn = readingExplainPop.querySelector<HTMLButtonElement>('[data-selection-action="quote-card"]');
        if (quoteBtn) quoteBtn.hidden = snapshot.source !== "overview";
        const abLoopBtn = readingExplainPop.querySelector<HTMLButtonElement>('[data-selection-action="ab-loop"]');
        if (abLoopBtn) abLoopBtn.hidden = snapshot.source !== "subtitle";
        readingExplainPop.dataset.source = snapshot.source;
      }
      readingExplainPop.dataset.itemIndex = snapshot.itemIndex;
    },
    onHide() {
      stopReadingSpeech(readingExplainPop);
      clearFeedbackTimer();
      delete readingExplainPop.dataset.itemIndex;
      delete readingExplainPop.dataset.source;
    },
    onHidden: resetActionButtonLabels
  });
  const signal = popover.bind();
  cleanupExplainHostBindings = popover.unbind;

  const flashButtonAndClose = (btn: HTMLButtonElement, message: string) => {
    clearFeedbackTimer();
    btn.textContent = message;
    btn.classList.add("is-feedback");
    resolveNodeWindow(readingExplainPop).getSelection?.()?.removeAllRanges();
    feedbackTimer = setTimeout(() => {
      feedbackTimer = null;
      popover.hide();
    }, 450);
  };

  readingExplainPop.addEventListener("click", (event) => {
    const speech = isElementNode(event.target)
      ? event.target.closest<HTMLButtonElement>('button[data-speech-action="selection"]')
      : null;
    if (speech) {
      const selected = popover.getTarget()?.snapshot.selection;
      if (selected) toggleReadingSpeech(speech, selected);
      return;
    }
    const btn = isElementNode(event.target)
      ? event.target.closest<HTMLButtonElement>(
          "[data-selection-action], .biliscript-reading-explain-btn"
        )
      : null;
    if (!btn) {
      return;
    }
    const rawAction =
      btn.dataset.selectionAction ||
      (btn.classList.contains("biliscript-reading-explain-btn") ? "explain" : "");
    const action: SelectionToolbarAction | "" = isSelectionToolbarAction(rawAction) ? rawAction : "";
    const snapshot = popover.getTarget()?.snapshot;
    if (!action || !snapshot) {
      popover.hide();
      return;
    }

    if (action === "explain") {
      const itemIndex = snapshot.itemIndex !== "" ? Number(snapshot.itemIndex) : -1;
      const itemNode =
        snapshot.source === "subtitle" && Number.isFinite(itemIndex) && itemIndex >= 0
          ? findSubtitleItem(subtitleList, itemIndex)
          : null;
      let line = snapshot.line;
      let from = snapshot.from ?? 0;
      if (itemNode) {
        const mainLine = getMainLineText(itemNode).trim();
        const subLine = snapshot.inReadySubtext ? getSubtextNode(itemNode)?.textContent?.trim() || "" : "";
        line = mainLine && subLine ? `${mainLine}（${subLine}）` : mainLine || line;
        from = Number(itemNode.dataset.seconds || 0) || 0;
      }
      if (!line) {
        popover.hide();
        return;
      }
      const payload = {
        selection: snapshot.selection,
        line,
        from,
        index: itemNode ? itemIndex : -1
      };
      resolveNodeWindow(readingExplainPop).getSelection?.()?.removeAllRanges();
      popover.hide();
      withReader("open explain card", (reader) => reader.openReaderExplainCard(payload));
      return;
    }

    if (action === "quote-card") {
      const content = snapshot.selection;
      const fallbackReturnFocus = popover.getTarget()?.anchorEl ?? null;
      const triggerRect = captureTriggerRect(btn);
      resolveNodeWindow(readingExplainPop).getSelection?.()?.removeAllRanges();
      popover.hide();
      withReader("open quote share modal", (reader) =>
        reader.openQuoteShareModal({
          content,
          triggerEl: btn,
          ...(triggerRect ? { triggerRect } : {}),
          ...(fallbackReturnFocus ? { fallbackReturnFocus } : {})
        })
      );
      return;
    }

    if (action === "copy-timestamp") {
      const body = [...getRenderableSubtitleItems()];
      const withHours = shouldShowHoursInNote(state.clip, body);
      const copyText = formatSelectionTimestampCopy(snapshot.selection, snapshot.from, withHours);
      const startIndex = snapshot.itemIndex !== "" ? Number(snapshot.itemIndex) : -1;
      const endIndex = snapshot.endItemIndex !== "" ? Number(snapshot.endItemIndex) : startIndex;
      void (async () => {
        try {
          await writeActiveClipboardText(copyText, resolveNodeWindow(readingExplainPop));
          if (popover.getTarget()?.snapshot !== snapshot) return;
          if (snapshot.source === "subtitle" && Number.isInteger(startIndex) && startIndex >= 0) {
            const lastIndex =
              Number.isInteger(endIndex) && endIndex >= startIndex ? endIndex : startIndex;
            if (lastIndex - startIndex < 6) {
              for (let idx = startIndex; idx <= lastIndex; idx += 1) {
                flashCopySweep(findSubtitleItem(subtitleList, idx));
              }
            }
          }
          flashButtonAndClose(btn, "已复制 ✓");
        } catch {
          if (popover.getTarget()?.snapshot === snapshot) flashButtonAndClose(btn, "复制失败");
        }
      })();
      return;
    }

    if (action === "ab-loop") {
      const startIndex = snapshot.itemIndex !== "" ? Number(snapshot.itemIndex) : -1;
      const endIndex = snapshot.endItemIndex !== "" ? Number(snapshot.endItemIndex) : startIndex;
      resolveNodeWindow(readingExplainPop).getSelection?.()?.removeAllRanges();
      popover.hide();
      if (
        snapshot.source === "subtitle" &&
        Number.isInteger(startIndex) &&
        startIndex >= 0 &&
        Number.isInteger(endIndex) &&
        endIndex >= 0
      ) {
        withReader("start subtitle ab-loop", (reader) =>
          reader.startSubtitleRangeLoop(startIndex, endIndex)
        );
      }
      return;
    }

    if (action === "highlight") {
      const parsedIdx = snapshot.itemIndex !== "" ? Number(snapshot.itemIndex) : undefined;
      const subtitleIndex =
        snapshot.source === "subtitle" && parsedIdx !== undefined && Number.isInteger(parsedIdx) && parsedIdx >= 0
          ? parsedIdx
          : undefined;
      resolveNodeWindow(readingExplainPop).getSelection?.()?.removeAllRanges();
      popover.hide();
      void addSubtitleItemHighlight({
        text: snapshot.selection,
        from: snapshot.from,
        source: snapshot.source,
        ...(subtitleIndex !== undefined ? { subtitleIndex } : {})
      });
    }
  }, { signal });

  const readingExplainCard = requireActiveById(ids.readingExplainCard);
  readingExplainCard.addEventListener("click", (event) => {
    if (registeredExplainCardClickHandler) {
      registeredExplainCardClickHandler(event as MouseEvent);
      return;
    }
    withReader("explain card click", (reader) => reader.onReaderExplainCardClick(event as MouseEvent));
  }, { signal });
}
