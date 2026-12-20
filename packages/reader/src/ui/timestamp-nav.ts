import { getActiveReaderDocument } from "../shared/active-host.js";
import { formatClock, parseClock } from "@biliscript/core/shared/clock-text";
import {
  findDanmakuPreviewAtTime,
  type DanmakuPreviewItem
} from "@biliscript/core/shared/danmaku-digest";
import { isNode, isTextNode, resolveNodeDocument } from "../shared/cross-doc.js";
import { readErrorMessage } from "@biliscript/core/shared/error-helpers";
import { animateTriggerEnter, animateTriggerExit, cancelTriggerExit } from "./trigger-motion.js";

export { findDanmakuPreviewAtTime, type DanmakuPreviewItem };

export interface SubtitlePreviewItem {
  from?: unknown;
  to?: unknown;
  content?: unknown;
}

export interface SubtitlePreviewMatch {
  time: string;
  text: string;
}

export interface TimestampNavDeps {
  contextUrl?: string;
  isContextValid?: () => boolean;
  notice?: (message: string, autoHideMs?: number) => void;
  seek?: (seconds: number) => number | null;
  getSubtitlePreview?: (seconds: number) => SubtitlePreviewMatch | null;
  getDanmakuPreview?: (seconds: number) => readonly DanmakuPreviewItem[] | null | undefined;
  tooltipContainer?: HTMLElement | null;
}

interface TimestampTooltipContent {
  time: string;
  subtitleText: string | null;
  danmakuItems: readonly DanmakuPreviewItem[];
}

const TIMESTAMP_CITATION_PATTERN = /(\[|【)?(\d{1,3}:\d{2}(?::\d{2})?)(\]|】)?/g;
const WORD_CHAR_RE = /\w/;
const SUBTITLE_PREVIEW_MAX_CHARS = 140;
const SUBTITLE_NEARBY_MAX_DIFF_SEC = 8;
const TOOLTIP_HIDE_DELAY_MS = 120;

let nextTooltipId = 0;

interface TooltipHostState {
  activeTip: HTMLElement | null;
  activeAnchor: HTMLElement | null;
  hideTimer: number;
}

const tooltipHostStates = new WeakMap<HTMLElement, TooltipHostState>();
const boundTooltipHosts = new WeakSet<HTMLElement>();

function getTooltipHostState(host: HTMLElement): TooltipHostState {
  let state = tooltipHostStates.get(host);
  if (!state) {
    state = { activeTip: null, activeAnchor: null, hideTimer: 0 };
    tooltipHostStates.set(host, state);
  }
  return state;
}

function clearTooltipHideTimer(state: TooltipHostState): void {
  if (state.hideTimer) {
    window.clearTimeout(state.hideTimer);
    state.hideTimer = 0;
  }
}

function hideTimestampTooltip(host: HTMLElement, immediate = false): void {
  const state = tooltipHostStates.get(host);
  if (!state) {
    return;
  }
  clearTooltipHideTimer(state);
  const tip = state.activeTip;
  const anchor = state.activeAnchor;
  state.activeTip = null;
  state.activeAnchor = null;
  if (anchor && tip && anchor.getAttribute("aria-describedby") === tip.id) {
    anchor.removeAttribute("aria-describedby");
  }
  if (!tip) {
    return;
  }
  if (immediate) {
    cancelTriggerExit(tip);
    tip.remove();
    return;
  }
  animateTriggerExit({
    target: tip,
    fallbackOrigin: "bottom left",
    toScale: 0.96,
    durationMs: 110,
    onFinish: () => tip.remove()
  });
}

function scheduleHideTimestampTooltip(host: HTMLElement): void {
  const state = getTooltipHostState(host);
  clearTooltipHideTimer(state);
  state.hideTimer = window.setTimeout(() => {
    state.hideTimer = 0;
    hideTimestampTooltip(host);
  }, TOOLTIP_HIDE_DELAY_MS);
}

function ensureTooltipHostListeners(host: HTMLElement): void {
  if (boundTooltipHosts.has(host)) {
    return;
  }
  boundTooltipHosts.add(host);
  host.addEventListener("scroll", (event) => {
    if (event.target === tooltipHostStates.get(host)?.activeTip) return;
    if (event.target === host && tooltipHostStates.get(host)?.activeAnchor?.matches(":hover")) {
      return;
    }
    hideTimestampTooltip(host, true);
  }, { passive: true, capture: true });
  host.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") {
      return;
    }
    const state = tooltipHostStates.get(host);
    if (!state?.activeTip) {
      return;
    }
    if (state.activeTip.contains(host.ownerDocument.activeElement)) state.activeAnchor?.focus({ preventScroll: true });
    hideTimestampTooltip(host, true);
    event.preventDefault();
    event.stopPropagation();
  });
}

function showTimestampTooltip(
  host: HTMLElement,
  anchor: HTMLElement,
  preview: TimestampTooltipContent
): void {
  ensureTooltipHostListeners(host);
  const state = getTooltipHostState(host);
  clearTooltipHideTimer(state);
  if (state.activeTip && state.activeAnchor === anchor) {
    return;
  }
  hideTimestampTooltip(host, true);

  const doc = resolveNodeDocument(host);
  const tip = doc.createElement("div");
  tip.className = "chat-timestamp-tooltip";
  tip.id = `biliscript-ts-tip-${++nextTooltipId}`;
  const interactive = preview.danmakuItems.some(item => item.variants?.length);
  tip.setAttribute("role", interactive ? "dialog" : "tooltip");
  if (interactive) tip.setAttribute("aria-label", `${preview.time} 字幕与弹幕预览`);
  tip.setAttribute("data-chat-timestamp-tooltip", "");

  const head = doc.createElement("div");
  head.className = "chat-timestamp-tooltip-head";
  const timeEl = doc.createElement("span");
  timeEl.className = "chat-timestamp-tooltip-time";
  timeEl.textContent = preview.time;
  const hintEl = doc.createElement("span");
  hintEl.className = "chat-timestamp-tooltip-hint";
  hintEl.textContent = "点击跳转";
  head.append(timeEl, hintEl);
  tip.append(head);

  const hasSubtitle = Boolean(preview.subtitleText);
  if (preview.subtitleText) {
    const textEl = doc.createElement("div");
    textEl.className = "chat-timestamp-tooltip-text";
    textEl.textContent = preview.subtitleText;
    tip.append(textEl);
  }

  if (preview.danmakuItems.length > 0) {
    const danmakuBox = doc.createElement("div");
    danmakuBox.className = "chat-timestamp-tooltip-danmaku";
    if (hasSubtitle) {
      danmakuBox.dataset.hasSubtitle = "1";
    }
    const labelEl = doc.createElement("div");
    labelEl.className = "chat-timestamp-tooltip-danmaku-label";
    labelEl.textContent = "弹幕";
    const listEl = doc.createElement("ul");
    listEl.className = "chat-timestamp-tooltip-danmaku-list";
    for (const item of preview.danmakuItems) {
      const li = doc.createElement("li");
      li.className = "chat-timestamp-tooltip-danmaku-item";
      const dmTime = doc.createElement("span");
      dmTime.className = "chat-timestamp-tooltip-danmaku-time";
      dmTime.textContent = item.time;
      li.append(dmTime);
      if (item.isUp) {
        const upTag = doc.createElement("span");
        upTag.className = "chat-timestamp-tooltip-danmaku-up";
        upTag.textContent = "[UP]";
        li.append(upTag);
      }
      const dmText = doc.createElement("span");
      dmText.className = "chat-timestamp-tooltip-danmaku-text";
      dmText.textContent = item.content;
      li.append(dmText);
      if (item.likes !== undefined || item.count > 1) {
        const countEl = doc.createElement("span");
        countEl.className = "chat-timestamp-tooltip-danmaku-count";
        const stats = [];
        if (item.likes !== undefined) stats.push(`${item.likes} 赞`);
        if (item.count > 1) stats.push(`×${item.count}`);
        countEl.textContent = stats.join(" · ");
        li.append(countEl);
      }
      if (item.variants?.length) {
        const details = doc.createElement("details");
        const summary = doc.createElement("summary");
        summary.title = "查看合并前的不同原文";
        summary.append(...Array.from(li.childNodes));
        details.append(summary);
        for (const variant of item.variants) {
          const row = doc.createElement("div");
          row.textContent = `${formatClock(variant.timeSec, { hours: "auto" })} ${variant.content}`;
          details.append(row);
        }
        li.append(details);
      }
      listEl.append(li);
    }
    danmakuBox.append(labelEl, listEl);
    tip.append(danmakuBox);
  }

  tip.addEventListener("mouseenter", () => clearTooltipHideTimer(state));
  tip.addEventListener("mouseleave", () => {
    if (!tip.contains(doc.activeElement)) scheduleHideTimestampTooltip(host);
  });
  if (interactive) {
    tip.addEventListener("focusin", () => clearTooltipHideTimer(state));
    tip.addEventListener("focusout", event => {
      if (event.relatedTarget !== anchor && (!isNode(event.relatedTarget) || !tip.contains(event.relatedTarget))) {
        scheduleHideTimestampTooltip(host);
      }
    });
  }

  host.appendChild(tip);
  anchor.setAttribute("aria-describedby", tip.id);
  state.activeTip = tip;
  state.activeAnchor = anchor;

  const anchorRect = anchor.getBoundingClientRect();
  const boxRect = host.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();
  const minLeft = host.scrollLeft + 4;
  const left = Math.min(
    Math.max(anchorRect.left - boxRect.left + host.scrollLeft - 12, minLeft),
    Math.max(host.scrollLeft + boxRect.width - tipRect.width - 4, minLeft)
  );
  const aboveTop = anchorRect.top - boxRect.top + host.scrollTop - tipRect.height - 6;
  const belowTop = anchorRect.bottom - boxRect.top + host.scrollTop + 6;
  const aboveFits = anchorRect.top - 6 - tipRect.height >= boxRect.top;
  const belowFits = anchorRect.bottom + 6 + tipRect.height <= boxRect.bottom;
  const preferAbove = aboveFits || (!belowFits && anchorRect.top - boxRect.top >= boxRect.bottom - anchorRect.bottom);
  const minTop = host.scrollTop + 4;
  const viewportHeight = host.clientHeight || boxRect.height;
  const maxTop = Math.max(host.scrollTop + viewportHeight - tipRect.height - 4, minTop);
  const top = Math.min(Math.max(preferAbove ? aboveTop : belowTop, minTop), maxTop);
  tip.style.left = `${left}px`;
  tip.style.top = `${top}px`;
  if (interactive) {
    const available = preferAbove ? anchorRect.top - boxRect.top : boxRect.bottom - anchorRect.bottom;
    tip.style.maxHeight = `${Math.max(tipRect.height, available - 10)}px`;
    tip.addEventListener("toggle", () => {
      const height = tip.offsetHeight;
      const preferredTop = preferAbove ? aboveTop + tipRect.height - height : belowTop;
      const bottom = host.scrollTop + viewportHeight - height - 4;
      tip.style.top = `${Math.max(minTop, Math.min(preferredTop, bottom))}px`;
    }, true);
  }

  animateTriggerEnter({
    target: tip,
    trigger: anchor,
    fallbackOrigin: preferAbove ? "bottom left" : "top left",
    fromScale: 0.94,
    durationMs: 140
  });
}

export function findSubtitlePreviewAtTime(
  subtitleBody: readonly SubtitlePreviewItem[] | null | undefined,
  seconds: number
): SubtitlePreviewMatch | null {
  if (!Array.isArray(subtitleBody) || subtitleBody.length === 0 || !Number.isFinite(seconds) || seconds < 0) {
    return null;
  }
  const normalized: Array<{ from: number; to: number; content: string }> = [];
  for (const item of subtitleBody) {
    const content = String(item?.content ?? "").replace(/\s+/g, " ").trim();
    const from = Number(item?.from);
    const rawTo = Number(item?.to);
    if (!content || !Number.isFinite(from)) {
      continue;
    }
    const to = Number.isFinite(rawTo) && rawTo >= from ? rawTo : from;
    normalized.push({ from, to, content });
  }
  if (normalized.length === 0) {
    return null;
  }

  let hitIndex = -1;
  for (const [i, item] of normalized.entries()) {
    if (item.from <= seconds && seconds <= item.to) {
      hitIndex = i;
      break;
    }
  }
  if (hitIndex < 0) {
    let bestDiff = Infinity;
    for (const [i, item] of normalized.entries()) {
      const diff = Math.min(Math.abs(item.from - seconds), Math.abs(item.to - seconds));
      if (diff < bestDiff) {
        bestDiff = diff;
        hitIndex = i;
      }
    }
    if (bestDiff > SUBTITLE_NEARBY_MAX_DIFF_SEC) {
      return null;
    }
  }

  const hit = normalized[hitIndex];
  if (!hit) {
    return null;
  }
  let excerpt = hit.content;
  if (excerpt.length < 24) {
    const next = normalized[hitIndex + 1];
    if (next && next.from - hit.to <= 4) {
      excerpt = `${excerpt} ${next.content}`;
    }
  }
  if (excerpt.length > SUBTITLE_PREVIEW_MAX_CHARS) {
    excerpt = `${excerpt.slice(0, SUBTITLE_PREVIEW_MAX_CHARS).trimEnd()}…`;
  }
  return {
    time: formatClock(hit.from, { hours: "auto" }),
    text: excerpt
  };
}

export function linkifyAssistantTimestamps(root: Node | null | undefined, deps: TimestampNavDeps): number {
  if (!root) {
    return 0;
  }
  const doc = resolveNodeDocument(root);
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const textNodes: Text[] = [];
  while (walker.nextNode()) {
    const current = walker.currentNode;
    if (!isTextNode(current)) {
      continue;
    }
    const parent = current.parentElement;
    if (!parent || parent.closest("a, code, pre, button, .biliscript-nw-diagram")) {
      continue;
    }
    TIMESTAMP_CITATION_PATTERN.lastIndex = 0;
    if (!TIMESTAMP_CITATION_PATTERN.test(current.textContent || "")) {
      continue;
    }
    textNodes.push(current);
  }

  const uniqueSeconds = new Set<number>();

  textNodes.forEach((node) => {
    const text = node.textContent || "";
    const fragment = doc.createDocumentFragment();
    let lastIndex = 0;
    let hasMatch = false;
    TIMESTAMP_CITATION_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = TIMESTAMP_CITATION_PATTERN.exec(text))) {
      const openBracket = match[1] || "";
      const timestamp = match[2];
      if (!timestamp) {
        continue;
      }
      const closeBracket = match[3] || "";
      const pairedBrackets =
        (openBracket === "[" && closeBracket === "]") ||
        (openBracket === "【" && closeBracket === "】");

      const tsStart = match.index + openBracket.length;
      const tsEnd = tsStart + timestamp.length;
      const beforeTs = tsStart > 0 ? text[tsStart - 1] ?? "" : "";
      const afterTs = tsEnd < text.length ? text[tsEnd] ?? "" : "";
      if (WORD_CHAR_RE.test(beforeTs) || WORD_CHAR_RE.test(afterTs)) {
        continue;
      }

      const replaceStart = pairedBrackets ? match.index : tsStart;
      const replaceEnd = pairedBrackets ? match.index + match[0].length : tsEnd;
      const seconds = parseClock(timestamp);
      if (seconds === null) {
        continue;
      }

      hasMatch = true;
      uniqueSeconds.add(seconds);
      if (replaceStart > lastIndex) {
        fragment.append(doc.createTextNode(text.slice(lastIndex, replaceStart)));
      }

      const button = doc.createElement("button");
      button.type = "button";
      button.className = "chat-timestamp-link";
      button.dataset.timestampSeconds = String(seconds);
      button.textContent = timestamp;
      button.setAttribute("aria-label", `跳转到视频 ${timestamp}`);
      const hasPreview = Boolean(deps.getSubtitlePreview || deps.getDanmakuPreview);
      const resolveHost = (): HTMLElement => {
        if (deps.tooltipContainer && deps.tooltipContainer.contains(button)) {
          return deps.tooltipContainer;
        }
        return (
          button.closest<HTMLElement>(
            ".chat-messages, .chat-note-draft-preview, .biliscript-reading-chat"
          ) ||
          deps.tooltipContainer ||
          getActiveReaderDocument().body
        );
      };
      if (!hasPreview) {
        button.setAttribute("title", `跳转到 ${timestamp}`);
      } else {
        const triggerShow = () => {
          const subtitle = deps.getSubtitlePreview?.(seconds) ?? null;
          const danmakuItems = (deps.getDanmakuPreview?.(seconds) ?? []).filter(
            (item): item is DanmakuPreviewItem => Boolean(item && item.content)
          );
          if (!subtitle && danmakuItems.length === 0) {
            return;
          }
          showTimestampTooltip(resolveHost(), button, {
            time: subtitle?.time || formatClock(seconds, { hours: "auto" }),
            subtitleText: subtitle?.text ?? null,
            danmakuItems
          });
        };
        const triggerScheduleHide = () => {
          scheduleHideTimestampTooltip(resolveHost());
        };
        button.addEventListener("mouseenter", triggerShow);
        button.addEventListener("mouseleave", triggerScheduleHide);
        button.addEventListener("focus", triggerShow);
        button.addEventListener("keydown", event => {
          if (event.key !== "ArrowDown") return;
          const state = tooltipHostStates.get(resolveHost());
          if (state?.activeAnchor !== button) return;
          const summary = state.activeTip?.querySelector("summary");
          if (summary) {
            event.preventDefault();
            summary.focus({ preventScroll: true });
          }
        });
        button.addEventListener("blur", event => {
          const host = resolveHost();
          if (!isNode(event.relatedTarget) || !tooltipHostStates.get(host)?.activeTip?.contains(event.relatedTarget)) {
            hideTimestampTooltip(host, true);
          }
        });
      }
      button.addEventListener("click", () => {
        if (hasPreview) {
          hideTimestampTooltip(resolveHost(), true);
        }
        void jumpToAssistantTimestamp(seconds, timestamp, deps);
      });
      fragment.append(button);
      lastIndex = replaceEnd;
    }
    if (!hasMatch) {
      return;
    }
    if (lastIndex < text.length) {
      fragment.append(doc.createTextNode(text.slice(lastIndex)));
    }
    node.replaceWith(fragment);
  });

  return uniqueSeconds.size;
}

async function jumpToAssistantTimestamp(
  seconds: number,
  label = "",
  deps: TimestampNavDeps = {}
): Promise<void> {
  if (deps.isContextValid && !deps.isContextValid()) {
    deps.notice?.("当前播放页与该对话所属视频不一致，无法跳转进度。", 2600);
    return;
  }
  const safeSeconds = Math.max(0, Number(seconds || 0) || 0);
  const targetUrl = String(deps.contextUrl || "").trim();
  if (!targetUrl) {
    deps.notice?.("当前没有可跳转的视频上下文。", 2200);
    return;
  }

  deps.notice?.(`正在跳转到 ${label || formatClock(safeSeconds, { hours: "auto" })}...`, 1800);

  try {
    const seekedTo = deps.seek?.(safeSeconds);
    if (seekedTo === null) {
      throw new Error("视频时间跳转失败");
    }
  } catch (error) {
    deps.notice?.(`时间跳转失败：${readErrorMessage(error) ?? String(error)}`, 2600);
  }
}
