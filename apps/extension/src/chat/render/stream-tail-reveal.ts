import { isElementNode, isTextNode, resolveNodeDocument, resolveNodeWindow } from "@biliscript/reader/shared/cross-doc";
import { canUseTransientBlur, isPanelResizing, prefersReducedMotion } from "@biliscript/reader/ui/spring-motion";

export const STREAM_REVEAL_DURATION_MS = 140;
export const STREAM_REVEAL_CLASS = "chat-stream-reveal";

const STREAM_REVEAL_CLEANUP_BUFFER_MS = 24;
const MAX_ACTIVE_REVEAL_SEGMENTS = 12;

const FORBIDDEN_TAGS = new Set([
  "PRE",
  "CODE",
  "MATH",
  "SVG",
  "TABLE",
  "SCRIPT",
  "STYLE",
  "TEXTAREA",
  "BUTTON"
]);

const FORBIDDEN_CLASS_SELECTOR =
  ".chat-msg-cursor, .katex, .biliscript-md-math, .biliscript-md-mermaid, .biliscript-md-svg, .biliscript-md-widget, .biliscript-md-code-block, .biliscript-md-table-wrap";

export interface StreamRevealSegment {
  start: number;
  end: number;
  startedAt: number;
}

export interface StreamTailRevealState {
  lastPlainText: string;
  lastStableCut: number;
  segments: StreamRevealSegment[];
  cleanupTimerId: ReturnType<typeof setTimeout> | null;
  cleanupTimerWin: Window | null;
}

export interface ApplyStreamTailRevealOptions {
  tailText: string;
  stableCut: number;
  prevStableCut: number;
  deltaLength: number;
}

interface TextEntry {
  node: Text;
  start: number;
  end: number;
  eligible: boolean;
}

export function freshStreamTailRevealState(): StreamTailRevealState {
  return {
    lastPlainText: "",
    lastStableCut: -2,
    segments: [],
    cleanupTimerId: null,
    cleanupTimerWin: null
  };
}

function resolveNow(node: Node): number {
  try {
    const win = resolveNodeWindow(node);
    if (win && !win.closed && typeof win.performance?.now === "function") {
      return win.performance.now();
    }
  } catch {
  }
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

export function cancelStreamTailRevealTimer(state: StreamTailRevealState): void {
  if (state.cleanupTimerId === null) {
    return;
  }
  const timerId = state.cleanupTimerId;
  const timerWin = state.cleanupTimerWin;
  state.cleanupTimerId = null;
  state.cleanupTimerWin = null;
  try {
    if (timerWin && !timerWin.closed && typeof timerWin.clearTimeout === "function") {
      timerWin.clearTimeout(timerId);
      return;
    }
  } catch {
  }
  clearTimeout(timerId);
}

export function unwrapStreamTailReveal(tailEl: HTMLElement | null | undefined): void {
  if (!tailEl) {
    return;
  }
  const spans = tailEl.querySelectorAll<HTMLSpanElement>(`span.${STREAM_REVEAL_CLASS}`);
  if (spans.length === 0) {
    return;
  }
  const parents = new Set<Node>();
  spans.forEach((span) => {
    const parent = span.parentNode;
    if (!parent) {
      return;
    }
    parents.add(parent);
    while (span.firstChild) {
      parent.insertBefore(span.firstChild, span);
    }
    parent.removeChild(span);
  });
  parents.forEach((parent) => {
    if (typeof parent.normalize === "function") {
      parent.normalize();
    }
  });
}

export function clearStreamTailReveal(
  tailEl: HTMLElement | null | undefined,
  state: StreamTailRevealState
): void {
  cancelStreamTailRevealTimer(state);
  unwrapStreamTailReveal(tailEl);
  state.lastPlainText = "";
  state.lastStableCut = -2;
  state.segments = [];
}

export function hasUnclosedStructuredMarkdown(tailText: string): boolean {
  if (!tailText) {
    return false;
  }
  const lines = tailText.split(/\r?\n/);
  let openFenceChar = "";
  let openFenceLen = 0;
  const nonFenceLines: string[] = [];

  for (const line of lines) {
    const fenceMatch = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (fenceMatch) {
      const marker = fenceMatch[1] ?? "";
      const rest = fenceMatch[2] ?? "";
      const ch = marker[0] ?? "";
      if (!openFenceChar && ch) {
        if (ch !== "`" || !rest.includes("`")) {
          openFenceChar = ch;
          openFenceLen = marker.length;
          continue;
        }
      } else if (ch === openFenceChar && marker.length >= openFenceLen && /^[ \t]*$/.test(rest)) {
        openFenceChar = "";
        openFenceLen = 0;
        continue;
      }
    }
    if (!openFenceChar) {
      nonFenceLines.push(line);
    }
  }

  if (openFenceChar) {
    return true;
  }

  const prose = nonFenceLines.join("\n").replace(/`[^`]*`/g, "");
  let dollarBlockCount = 0;
  for (let i = 0; i < prose.length - 1; i += 1) {
    if (prose[i] === "\\") {
      i += 1;
      continue;
    }
    if (prose[i] === "$" && prose[i + 1] === "$") {
      dollarBlockCount += 1;
      i += 1;
    }
  }
  if (dollarBlockCount % 2 === 1) {
    return true;
  }

  let openDisplayBracket = 0;
  for (let i = 0; i < prose.length - 1; i += 1) {
    if (prose[i] === "\\") {
      const next = prose[i + 1];
      if (next === "[") {
        openDisplayBracket += 1;
        i += 1;
      } else if (next === "]") {
        openDisplayBracket = Math.max(0, openDisplayBracket - 1);
        i += 1;
      } else if (next === "\\") {
        i += 1;
      }
    }
  }
  return openDisplayBracket > 0;
}

function hasActiveSelectionInside(tailEl: HTMLElement): boolean {
  try {
    const win = resolveNodeWindow(tailEl);
    const sel = win?.getSelection?.();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      return false;
    }
    if (typeof sel.containsNode === "function" && sel.containsNode(tailEl, true)) {
      return true;
    }
    return (
      (sel.anchorNode !== null && tailEl.contains(sel.anchorNode)) ||
      (sel.focusNode !== null && tailEl.contains(sel.focusNode))
    );
  } catch {
    return false;
  }
}

function isForbiddenElement(el: Element): boolean {
  if (FORBIDDEN_TAGS.has(el.tagName.toUpperCase())) {
    return true;
  }
  try {
    return typeof el.matches === "function" && el.matches(FORBIDDEN_CLASS_SELECTOR);
  } catch {
    return false;
  }
}

function collectTextEntries(tailEl: HTMLElement): { entries: TextEntry[]; fullText: string } {
  const entries: TextEntry[] = [];
  const parts: string[] = [];
  let offset = 0;

  function walk(node: Node, inForbidden: boolean): void {
    if (isTextNode(node)) {
      const len = node.data.length;
      if (len > 0) {
        entries.push({
          node,
          start: offset,
          end: offset + len,
          eligible: !inForbidden
        });
        parts.push(node.data);
        offset += len;
      }
      return;
    }
    if (!isElementNode(node)) {
      return;
    }
    if (node.classList?.contains("chat-msg-cursor")) {
      return;
    }
    const nextForbidden = inForbidden || isForbiddenElement(node);
    let child = node.firstChild;
    while (child) {
      const next = child.nextSibling;
      walk(child, nextForbidden);
      child = next;
    }
  }

  let child = tailEl.firstChild;
  while (child) {
    const next = child.nextSibling;
    walk(child, false);
    child = next;
  }

  return { entries, fullText: parts.join("") };
}

function scheduleCleanupTimer(
  tailEl: HTMLElement,
  state: StreamTailRevealState,
  delayMs: number
): void {
  cancelStreamTailRevealTimer(state);
  const safeDelay = Math.max(16, Math.ceil(delayMs) + STREAM_REVEAL_CLEANUP_BUFFER_MS);
  const win = resolveNodeWindow(tailEl);
  const onCleanup = () => {
    state.cleanupTimerId = null;
    state.cleanupTimerWin = null;
    state.segments = [];
    unwrapStreamTailReveal(tailEl);
  };
  try {
    if (win && !win.closed && typeof win.setTimeout === "function") {
      state.cleanupTimerWin = win;
      state.cleanupTimerId = win.setTimeout(onCleanup, safeDelay);
      return;
    }
  } catch {
  }
  state.cleanupTimerWin = null;
  state.cleanupTimerId = setTimeout(onCleanup, safeDelay);
}

export function applyStreamTailReveal(
  tailEl: HTMLElement,
  state: StreamTailRevealState,
  opts: ApplyStreamTailRevealOptions
): void {
  cancelStreamTailRevealTimer(state);

  if (prefersReducedMotion(tailEl) || isPanelResizing(tailEl)) {
    unwrapStreamTailReveal(tailEl);
    state.lastPlainText = "";
    state.lastStableCut = opts.stableCut;
    state.segments = [];
    return;
  }

  if (hasUnclosedStructuredMarkdown(opts.tailText) || hasActiveSelectionInside(tailEl)) {
    state.lastPlainText = "";
    state.lastStableCut = opts.stableCut;
    state.segments = [];
    return;
  }

  const { entries, fullText } = collectTextEntries(tailEl);
  const now = resolveNow(tailEl);
  state.segments = state.segments.filter((seg) => now - seg.startedAt < STREAM_REVEAL_DURATION_MS);

  const stableAdvanced = opts.stableCut !== opts.prevStableCut;
  if (stableAdvanced) {
    state.segments = [];
    if (fullText.length > 0 && opts.deltaLength > 0 && fullText.length <= opts.deltaLength) {
      state.segments.push({ start: 0, end: fullText.length, startedAt: now });
    }
  } else if (fullText.startsWith(state.lastPlainText)) {
    if (fullText.length > state.lastPlainText.length) {
      state.segments.push({
        start: state.lastPlainText.length,
        end: fullText.length,
        startedAt: now
      });
    }
  } else {
    state.segments = [];
  }

  state.lastPlainText = fullText;
  state.lastStableCut = opts.stableCut;

  if (state.segments.length > MAX_ACTIVE_REVEAL_SEGMENTS) {
    state.segments = state.segments.slice(state.segments.length - MAX_ACTIVE_REVEAL_SEGMENTS);
  }

  if (state.segments.length === 0) {
    return;
  }

  const softBlur = canUseTransientBlur(tailEl);
  const doc = resolveNodeDocument(tailEl);
  let wrappedAny = false;
  let maxRemainingMs = 0;

  for (const entry of entries) {
    if (!entry.eligible || !entry.node.parentNode) {
      continue;
    }
    const overlapping = state.segments.filter(
      (seg) => seg.end > entry.start && seg.start < entry.end
    );
    if (overlapping.length === 0) {
      continue;
    }

    const frag = doc.createDocumentFragment();
    const text = entry.node.data;
    let cursor = entry.start;

    for (const seg of overlapping) {
      const segStart = Math.max(cursor, seg.start);
      const segEnd = Math.min(entry.end, seg.end);
      if (segEnd <= segStart) {
        continue;
      }
      if (segStart > cursor) {
        frag.appendChild(doc.createTextNode(text.slice(cursor - entry.start, segStart - entry.start)));
      }
      const span = doc.createElement("span");
      span.className = STREAM_REVEAL_CLASS;
      if (softBlur) {
        span.dataset.softBlur = "1";
      }
      const elapsed = Math.max(0, now - seg.startedAt);
      if (elapsed > 0) {
        span.style.animationDelay = `-${Math.round(elapsed)}ms`;
      }
      const remaining = Math.max(0, STREAM_REVEAL_DURATION_MS - elapsed);
      if (remaining > maxRemainingMs) {
        maxRemainingMs = remaining;
      }
      span.textContent = text.slice(segStart - entry.start, segEnd - entry.start);
      frag.appendChild(span);
      wrappedAny = true;
      cursor = segEnd;
    }

    if (cursor < entry.end) {
      frag.appendChild(doc.createTextNode(text.slice(cursor - entry.start)));
    }

    entry.node.parentNode.replaceChild(frag, entry.node);
  }

  if (wrappedAny) {
    scheduleCleanupTimer(tailEl, state, maxRemainingMs);
  }
}
