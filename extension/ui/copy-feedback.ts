import { isHtmlElement, resolveNodeDocument, resolveNodeWindow } from "../shared/cross-doc.js";
import { READING_CHECK_ICON } from "./reading-icons.js";

export const DEFAULT_COPY_FEEDBACK_MS = 2000;
export const DEFAULT_COPY_SWEEP_MS = 520;
export const COPY_ICON_STACK_CLASS = "biliscript-copy-icon-stack";
export const COPY_ICON_LAYER_CLASS = "biliscript-copy-icon-layer";
export const COPY_ICON_ORIGINAL_CLASS = "biliscript-copy-icon-original";
export const COPY_ICON_CHECK_CLASS = "biliscript-copy-icon-check";
export const COPY_SWEEP_CLASS = "is-copy-sweeping";

interface CopyFeedbackState {
  timer: ReturnType<typeof setTimeout>;
  win: Window | null;
  originalLabel: string;
  originalSvg?: string | undefined;
}

interface CopySweepState {
  timer: ReturnType<typeof setTimeout>;
  win: Window | null;
}

const copyStates = new WeakMap<HTMLElement, CopyFeedbackState>();
const sweepStates = new WeakMap<HTMLElement, CopySweepState>();

function safeClearTimeout(
  win: Window | null | undefined,
  timer: ReturnType<typeof setTimeout>
): void {
  try {
    if (win && !win.closed && typeof win.clearTimeout === "function") {
      win.clearTimeout(timer);
      return;
    }
  } catch {
  }
  try {
    globalThis.clearTimeout(timer);
  } catch {
  }
}

function safeSetTimeout(
  win: Window | null | undefined,
  fn: () => void,
  ms: number
): { timer: ReturnType<typeof setTimeout>; win: Window | null } {
  try {
    if (win && !win.closed && typeof win.setTimeout === "function") {
      return { timer: win.setTimeout(fn, ms), win };
    }
  } catch {
  }
  return { timer: globalThis.setTimeout(fn, ms), win: null };
}

export interface CopyFeedbackOptions {
  originalSvg: string;
  originalLabel?: string;
  copiedLabel?: string;
  durationMs?: number;
  sweepTarget?: HTMLElement | null;
}

export interface CopyFailureOptions {
  originalLabel?: string;
  failedLabel?: string;
  durationMs?: number;
}

export interface CopySweepOptions {
  durationMs?: number;
}

function findDirectChildByClass(parent: HTMLElement, className: string): HTMLElement | null {
  for (let i = 0; i < parent.children.length; i += 1) {
    const child = parent.children[i];
    if (isHtmlElement(child) && child.classList.contains(className)) {
      return child;
    }
  }
  return null;
}

function findDirectSvgChild(parent: HTMLElement): Element | null {
  for (let i = 0; i < parent.children.length; i += 1) {
    const child = parent.children[i];
    if (child && child.tagName.toLowerCase() === "svg") {
      return child;
    }
  }
  return null;
}

function hasNonWhitespaceText(node: HTMLElement): boolean {
  for (let i = 0; i < node.childNodes.length; i += 1) {
    const child = node.childNodes[i];
    if (child && child.nodeType === 3 && (child.textContent || "").trim().length > 0) {
      return true;
    }
  }
  return false;
}

function ensureDualIconStack(
  btn: HTMLElement,
  originalSvg: string
): { stack: HTMLElement; created: boolean } {
  const trimmedOriginal = originalSvg.trim();
  const existingStack = findDirectChildByClass(btn, COPY_ICON_STACK_CLASS);
  if (existingStack) {
    const originalLayer = findDirectChildByClass(existingStack, COPY_ICON_ORIGINAL_CLASS);
    const checkLayer = findDirectChildByClass(existingStack, COPY_ICON_CHECK_CLASS);
    if (originalLayer && checkLayer) {
      const prevState = copyStates.get(btn);
      if (!prevState || prevState.originalSvg !== trimmedOriginal) {
        if (originalLayer.innerHTML.trim() !== trimmedOriginal) {
          originalLayer.innerHTML = trimmedOriginal;
        }
      }
      return { stack: existingStack, created: false };
    }
    existingStack.remove();
  }

  const doc = resolveNodeDocument(btn);
  const stack = doc.createElement("span");
  stack.className = COPY_ICON_STACK_CLASS;
  stack.setAttribute("aria-hidden", "true");

  const originalLayer = doc.createElement("span");
  originalLayer.className = `${COPY_ICON_LAYER_CLASS} ${COPY_ICON_ORIGINAL_CLASS}`;
  originalLayer.innerHTML = trimmedOriginal;

  const checkLayer = doc.createElement("span");
  checkLayer.className = `${COPY_ICON_LAYER_CLASS} ${COPY_ICON_CHECK_CLASS}`;
  checkLayer.innerHTML = READING_CHECK_ICON.trim();

  stack.append(originalLayer, checkLayer);

  const directSvg = findDirectSvgChild(btn);
  if (directSvg) {
    btn.replaceChild(stack, directSvg);
  } else if (btn.children.length === 0 && !hasNonWhitespaceText(btn)) {
    btn.replaceChildren(stack);
  } else {
    btn.insertBefore(stack, btn.firstChild);
  }

  return { stack, created: true };
}

export function flashCopySweep(
  target: HTMLElement | null | undefined,
  options: CopySweepOptions = {}
): void {
  if (!target) {
    return;
  }
  const existing = sweepStates.get(target);
  if (existing) {
    safeClearTimeout(existing.win, existing.timer);
  }
  const win = resolveNodeWindow(target);
  const durationMs = options.durationMs ?? DEFAULT_COPY_SWEEP_MS;

  target.classList.remove(COPY_SWEEP_CLASS);
  void target.offsetWidth;
  target.classList.add(COPY_SWEEP_CLASS);

  const scheduled = safeSetTimeout(
    win,
    () => {
      target.classList.remove(COPY_SWEEP_CLASS);
      sweepStates.delete(target);
    },
    durationMs
  );

  sweepStates.set(target, scheduled);
}

export function flashCopySuccess(
  btn: HTMLElement,
  options: CopyFeedbackOptions
): void {
  const existing = copyStates.get(btn);
  if (existing) {
    safeClearTimeout(existing.win, existing.timer);
  }

  const win = resolveNodeWindow(btn);
  const {
    originalSvg,
    originalLabel = existing?.originalLabel ??
      (btn.getAttribute("aria-label") || btn.getAttribute("title") || "复制"),
    copiedLabel = "已复制",
    durationMs = DEFAULT_COPY_FEEDBACK_MS,
    sweepTarget
  } = options;

  const { stack, created } = ensureDualIconStack(btn, originalSvg);
  btn.classList.remove("is-copy-failed");
  if (created) {
    void stack.offsetWidth;
  }

  btn.setAttribute("aria-label", copiedLabel);
  btn.setAttribute("title", copiedLabel);
  btn.classList.add("is-copied");

  if (sweepTarget) {
    flashCopySweep(sweepTarget);
  }

  const scheduled = safeSetTimeout(
    win,
    () => {
      btn.setAttribute("aria-label", originalLabel);
      btn.setAttribute("title", originalLabel);
      btn.classList.remove("is-copied");
      copyStates.delete(btn);
    },
    durationMs
  );

  copyStates.set(btn, {
    timer: scheduled.timer,
    win: scheduled.win,
    originalLabel,
    originalSvg: originalSvg.trim()
  });
}

export function flashCopyFailure(
  btn: HTMLElement,
  options: CopyFailureOptions = {}
): void {
  const existing = copyStates.get(btn);
  if (existing) {
    safeClearTimeout(existing.win, existing.timer);
  }

  const win = resolveNodeWindow(btn);
  const {
    originalLabel = existing?.originalLabel ??
      (btn.getAttribute("aria-label") || btn.getAttribute("title") || "复制"),
    failedLabel = "复制失败",
    durationMs = DEFAULT_COPY_FEEDBACK_MS
  } = options;

  btn.classList.remove("is-copied");
  btn.setAttribute("aria-label", failedLabel);
  btn.setAttribute("title", failedLabel);
  btn.classList.add("is-copy-failed");

  const scheduled = safeSetTimeout(
    win,
    () => {
      btn.setAttribute("aria-label", originalLabel);
      btn.setAttribute("title", originalLabel);
      btn.classList.remove("is-copy-failed");
      copyStates.delete(btn);
    },
    durationMs
  );

  copyStates.set(btn, {
    timer: scheduled.timer,
    win: scheduled.win,
    originalLabel,
    originalSvg: existing?.originalSvg
  });
}
