import { isElementNode } from "../shared/cross-doc.js";
import {
  getSpringLinearPreset,
  isPanelResizing,
  prefersReducedMotion,
  sampleSpringLinear,
  type SpringConfigInput
} from "./spring-motion.js";

export type FlipAxis = "both" | "x" | "y";

export interface FlipPlayOptions {
  spring?: SpringConfigInput;
  durationMs?: number;
  axis?: FlipAxis;
}

export interface FlipSnapshot {
  readonly size: number;
  play(options?: FlipPlayOptions): Animation[];
  cancel(): void;
}

export const FLIP_MIN_DELTA_PX = 0.5;

interface CapturedFlipEntry {
  readonly el: Element;
  readonly left: number;
  readonly top: number;
  readonly ownerDocument: Document | null;
}

interface ResolvedFlipTiming {
  readonly easing: string;
  readonly durationMs: number;
}

const activeFlipAnimations = new WeakMap<Element, Animation>();
const activeFlipTokens = new WeakMap<Element, number>();
let nextFlipToken = 0;

function isDocumentClosed(doc: Document | null): boolean {
  if (!doc) {
    return true;
  }
  try {
    return doc.defaultView?.closed === true;
  } catch {
    return true;
  }
}

function shouldSuppressFlip(el: Element): boolean {
  return prefersReducedMotion(el) || isPanelResizing(el);
}

function safeGetBoundingClientRect(el: Element): { left: number; top: number } | null {
  if (typeof el.getBoundingClientRect !== "function") {
    return null;
  }
  try {
    const rect = el.getBoundingClientRect();
    if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.top)) {
      return null;
    }
    return { left: rect.left, top: rect.top };
  } catch {
    return null;
  }
}

function safeCancelAnimation(anim: Animation): void {
  try {
    if (typeof anim.cancel === "function") {
      anim.cancel();
    }
  } catch {
  }
}

function formatPx(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${Object.is(rounded, -0) ? 0 : rounded}px`;
}

function applyAxisFilter(dx: number, dy: number, axis: FlipAxis): { dx: number; dy: number } {
  switch (axis) {
    case "both":
      return { dx, dy };
    case "x":
      return { dx, dy: 0 };
    case "y":
      return { dx: 0, dy };
    default: {
      const exhaustive: never = axis;
      return exhaustive;
    }
  }
}

function resolveFlipTiming(options?: FlipPlayOptions): ResolvedFlipTiming {
  const springInput = options?.spring ?? "crisp";
  const sample =
    typeof springInput === "string"
      ? getSpringLinearPreset(springInput)
      : sampleSpringLinear(springInput);
  const rawDuration = options?.durationMs;
  const durationMs =
    typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration > 0
      ? rawDuration
      : sample.durationMs;
  return {
    easing: sample.easing,
    durationMs
  };
}

function attachFlipCleanup(el: Element, anim: Animation, token: number): void {
  const clearIfCurrent = (): void => {
    if (activeFlipTokens.get(el) === token && activeFlipAnimations.get(el) === anim) {
      activeFlipAnimations.delete(el);
      activeFlipTokens.delete(el);
    }
  };
  if (typeof anim.addEventListener === "function") {
    try {
      anim.addEventListener("finish", clearIfCurrent, { once: true });
      anim.addEventListener("cancel", clearIfCurrent, { once: true });
      return;
    } catch {
    }
  }
  const prevOnFinish = anim.onfinish;
  anim.onfinish = function onFlipFinish(this: Animation, event: AnimationPlaybackEvent): void {
    clearIfCurrent();
    if (typeof prevOnFinish === "function") {
      prevOnFinish.call(this, event);
    }
  };
  const prevOnCancel = anim.oncancel;
  anim.oncancel = function onFlipCancel(this: Animation, event: AnimationPlaybackEvent): void {
    clearIfCurrent();
    if (typeof prevOnCancel === "function") {
      prevOnCancel.call(this, event);
    }
  };
}

function startFlipAnimation(
  el: Element,
  dx: number,
  dy: number,
  timing: ResolvedFlipTiming
): Animation | null {
  if (typeof el.animate !== "function") {
    return null;
  }
  let anim: Animation | undefined;
  try {
    anim = el.animate(
      [
        { transform: `translate3d(${formatPx(dx)}, ${formatPx(dy)}, 0)` },
        { transform: "translate3d(0px, 0px, 0)" }
      ],
      {
        duration: timing.durationMs,
        easing: timing.easing,
        fill: "none"
      }
    );
  } catch {
    return null;
  }
  if (!anim) {
    return null;
  }
  const token = ++nextFlipToken;
  activeFlipAnimations.set(el, anim);
  activeFlipTokens.set(el, token);
  attachFlipCleanup(el, anim, token);
  return anim;
}

export function hasActiveFlipAnimation(element: Element | null | undefined): boolean {
  if (!isElementNode(element)) {
    return false;
  }
  return activeFlipAnimations.has(element);
}

export function cancelFlipAnimation(element: Element | null | undefined): void {
  if (!isElementNode(element)) {
    return;
  }
  const active = activeFlipAnimations.get(element);
  activeFlipAnimations.delete(element);
  activeFlipTokens.delete(element);
  if (active) {
    safeCancelAnimation(active);
  }
}

export function cancelFlipAnimations(
  elements: Iterable<Element | null | undefined> | null | undefined
): void {
  if (!elements) {
    return;
  }
  for (const el of elements) {
    cancelFlipAnimation(el);
  }
}

export function captureFlipSnapshot(
  elements: Iterable<Element | null | undefined>
): FlipSnapshot {
  const entries: CapturedFlipEntry[] = [];
  const seen = new Set<Element>();

  for (const raw of elements) {
    if (!isElementNode(raw) || seen.has(raw)) {
      continue;
    }
    seen.add(raw);
    if (!raw.isConnected || isDocumentClosed(raw.ownerDocument) || shouldSuppressFlip(raw)) {
      cancelFlipAnimation(raw);
      continue;
    }
    const rect = safeGetBoundingClientRect(raw);
    if (!rect) {
      cancelFlipAnimation(raw);
      continue;
    }
    entries.push({
      el: raw,
      left: rect.left,
      top: rect.top,
      ownerDocument: raw.ownerDocument
    });
  }

  let played = false;

  return {
    get size(): number {
      return entries.length;
    },
    play(options?: FlipPlayOptions): Animation[] {
      if (played || entries.length === 0) {
        return [];
      }
      played = true;

      for (const entry of entries) {
        cancelFlipAnimation(entry.el);
      }

      const axis = options?.axis ?? "both";
      const pending: Array<{ el: Element; dx: number; dy: number }> = [];

      for (const entry of entries) {
        if (!entry.el.isConnected) {
          continue;
        }
        if (entry.el.ownerDocument !== entry.ownerDocument) {
          continue;
        }
        if (isDocumentClosed(entry.ownerDocument) || shouldSuppressFlip(entry.el)) {
          continue;
        }
        if (typeof entry.el.animate !== "function") {
          continue;
        }
        const lastRect = safeGetBoundingClientRect(entry.el);
        if (!lastRect) {
          continue;
        }
        const { dx, dy } = applyAxisFilter(
          entry.left - lastRect.left,
          entry.top - lastRect.top,
          axis
        );
        if (Math.hypot(dx, dy) < FLIP_MIN_DELTA_PX) {
          continue;
        }
        pending.push({ el: entry.el, dx, dy });
      }

      if (pending.length === 0) {
        return [];
      }

      const timing = resolveFlipTiming(options);
      const started: Animation[] = [];
      for (const item of pending) {
        const anim = startFlipAnimation(item.el, item.dx, item.dy, timing);
        if (anim) {
          started.push(anim);
        }
      }
      return started;
    },
    cancel(): void {
      played = true;
      for (const entry of entries) {
        cancelFlipAnimation(entry.el);
      }
      entries.length = 0;
    }
  };
}

export function animateFlip<T>(
  elements: Iterable<Element | null | undefined>,
  mutate: () => T,
  options?: FlipPlayOptions
): T {
  const snapshot = captureFlipSnapshot(elements);
  const result = mutate();
  snapshot.play(options);
  return result;
}
