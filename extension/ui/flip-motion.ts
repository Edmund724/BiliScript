import { isElementNode, isHtmlElement } from "../shared/cross-doc.js";
import {
  getSpringLinearPreset,
  isPanelResizing,
  prefersReducedMotion,
  sampleSpringLinear,
  type SpringConfigInput
} from "./spring-motion.js";

export type FlipAxis = "both" | "x" | "y";

export interface FlipRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface FlipPlayOptions {
  spring?: SpringConfigInput;
  durationMs?: number;
  axis?: FlipAxis;
}

export interface FlipEnterOptions {
  spring?: SpringConfigInput;
  durationMs?: number;
  offsetY?: number;
  scaleFrom?: number;
}

export interface FlipExitOptions {
  host?: Element | null;
  scope?: Element | null;
  guardTarget?: Element | null;
  rect?: FlipRect | null;
  durationMs?: number;
  scaleTo?: number;
}

export interface FlipSnapshot {
  readonly size: number;
  play(options?: FlipPlayOptions): Animation[];
  cancel(): void;
}

export interface KeyedFlipSnapshot {
  readonly size: number;
  getRect(key: string): FlipRect | null;
  play(
    nextEntries: Iterable<readonly [string, Element | null | undefined]>,
    options?: FlipPlayOptions
  ): Animation[];
  cancel(): void;
}

export const FLIP_MIN_DELTA_PX = 0.5;
const DEFAULT_EXIT_DURATION_MS = 180;
const DEFAULT_EXIT_SCALE = 0.96;
const DEFAULT_ENTER_OFFSET_Y = -6;
const DEFAULT_ENTER_SCALE = 0.98;
const EXIT_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
const MAX_ACTIVE_EXIT_GHOSTS = 6;
const GHOST_STRIP_ATTRS = [
  "id",
  "name",
  "data-id",
  "data-provider-id",
  "data-subtitle-action",
  "data-index",
  "role",
  "tabindex",
  "aria-current",
  "aria-selected",
  "aria-checked",
  "aria-live",
  "aria-atomic"
] as const;

interface CapturedFlipEntry {
  readonly el: Element;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly ownerDocument: Document | null;
}

interface ActiveExitGhost {
  readonly ghost: Element;
  readonly anim: Animation;
  readonly cleanup: () => void;
}

interface ResolvedFlipTiming {
  readonly easing: string;
  readonly durationMs: number;
}

const activeFlipAnimations = new WeakMap<Element, Animation>();
const activeFlipTokens = new WeakMap<Element, number>();
const activeExitGhosts = new WeakMap<Element, Set<ActiveExitGhost>>();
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

function safeGetBoundingClientRect(el: Element): FlipRect | null {
  if (typeof el.getBoundingClientRect !== "function") {
    return null;
  }
  try {
    const rect = el.getBoundingClientRect();
    if (
      !rect ||
      !Number.isFinite(rect.left) ||
      !Number.isFinite(rect.top) ||
      !Number.isFinite(rect.width) ||
      !Number.isFinite(rect.height)
    ) {
      return null;
    }
    return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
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
      width: rect.width,
      height: rect.height,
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

export function captureKeyedFlipSnapshot(
  entries: Iterable<readonly [string, Element | null | undefined]>
): KeyedFlipSnapshot {
  const captured = new Map<string, CapturedFlipEntry>();

  for (const [key, raw] of entries) {
    if (!key || !isElementNode(raw) || captured.has(key)) {
      continue;
    }
    if (!raw.isConnected || isDocumentClosed(raw.ownerDocument) || shouldSuppressFlip(raw)) {
      cancelFlipAnimation(raw);
      continue;
    }
    const rect = safeGetBoundingClientRect(raw);
    if (!rect) {
      cancelFlipAnimation(raw);
      continue;
    }
    captured.set(key, {
      el: raw,
      left: rect.left,
      top: rect.top,
      width: rect.width,
      height: rect.height,
      ownerDocument: raw.ownerDocument
    });
  }

  let played = false;

  return {
    get size(): number {
      return captured.size;
    },
    getRect(key: string): FlipRect | null {
      const entry = captured.get(key);
      if (!entry) {
        return null;
      }
      return {
        left: entry.left,
        top: entry.top,
        width: entry.width,
        height: entry.height
      };
    },
    play(
      nextEntries: Iterable<readonly [string, Element | null | undefined]>,
      options?: FlipPlayOptions
    ): Animation[] {
      if (played || captured.size === 0) {
        return [];
      }
      played = true;

      for (const entry of captured.values()) {
        cancelFlipAnimation(entry.el);
      }

      const resolvedNext: Array<readonly [string, Element]> = [];
      const seenNext = new Set<Element>();
      for (const [key, raw] of nextEntries) {
        if (!key || !isElementNode(raw) || seenNext.has(raw)) {
          continue;
        }
        seenNext.add(raw);
        cancelFlipAnimation(raw);
        resolvedNext.push([key, raw]);
      }

      const axis = options?.axis ?? "both";
      const pending: Array<{ el: Element; dx: number; dy: number }> = [];

      for (const [key, nextEl] of resolvedNext) {
        const prev = captured.get(key);
        if (!prev) {
          continue;
        }
        if (!nextEl.isConnected) {
          continue;
        }
        if (nextEl.ownerDocument !== prev.ownerDocument) {
          continue;
        }
        if (isDocumentClosed(prev.ownerDocument) || shouldSuppressFlip(nextEl)) {
          continue;
        }
        if (typeof nextEl.animate !== "function") {
          continue;
        }
        const lastRect = safeGetBoundingClientRect(nextEl);
        if (!lastRect) {
          continue;
        }
        const { dx, dy } = applyAxisFilter(
          prev.left - lastRect.left,
          prev.top - lastRect.top,
          axis
        );
        if (Math.hypot(dx, dy) < FLIP_MIN_DELTA_PX) {
          continue;
        }
        pending.push({ el: nextEl, dx, dy });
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
      for (const entry of captured.values()) {
        cancelFlipAnimation(entry.el);
      }
      captured.clear();
    }
  };
}

export function animateFlipEnter(
  element: Element | null | undefined,
  options?: FlipEnterOptions
): Animation | null {
  if (!isElementNode(element)) {
    return null;
  }
  cancelFlipAnimation(element);
  if (!element.isConnected || isDocumentClosed(element.ownerDocument) || shouldSuppressFlip(element)) {
    return null;
  }
  if (typeof element.animate !== "function") {
    return null;
  }
  const offsetY = options?.offsetY ?? DEFAULT_ENTER_OFFSET_Y;
  const scaleFrom = options?.scaleFrom ?? DEFAULT_ENTER_SCALE;
  const timing = resolveFlipTiming({
    ...(options?.spring !== undefined ? { spring: options.spring } : { spring: "crisp" }),
    ...(options?.durationMs !== undefined ? { durationMs: options.durationMs } : {})
  });
  let anim: Animation | undefined;
  try {
    anim = element.animate(
      [
        {
          opacity: 0,
          transform: `translate3d(0px, ${formatPx(offsetY)}, 0) scale(${scaleFrom})`
        },
        {
          opacity: 1,
          transform: "translate3d(0px, 0px, 0) scale(1)"
        }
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
  activeFlipAnimations.set(element, anim);
  activeFlipTokens.set(element, token);
  attachFlipCleanup(element, anim, token);
  return anim;
}

function sanitizeGhostNode(node: Element): void {
  for (const attr of GHOST_STRIP_ATTRS) {
    node.removeAttribute(attr);
  }
  const tag = node.tagName.toUpperCase();
  if (tag === "INPUT" || tag === "BUTTON" || tag === "SELECT" || tag === "TEXTAREA") {
    node.setAttribute("disabled", "");
  }
  const descendants = node.querySelectorAll("*");
  for (let i = 0; i < descendants.length; i += 1) {
    const child = descendants[i];
    if (!child) continue;
    for (const attr of GHOST_STRIP_ATTRS) {
      child.removeAttribute(attr);
    }
    const childTag = child.tagName.toUpperCase();
    if (
      childTag === "INPUT" ||
      childTag === "BUTTON" ||
      childTag === "SELECT" ||
      childTag === "TEXTAREA"
    ) {
      child.setAttribute("disabled", "");
    }
  }
}

function attachExitGhostCleanup(anim: Animation, cleanup: () => void): void {
  if (typeof anim.addEventListener === "function") {
    try {
      anim.addEventListener("finish", cleanup, { once: true });
      anim.addEventListener("cancel", cleanup, { once: true });
      return;
    } catch {
    }
  }
  const prevOnFinish = anim.onfinish;
  anim.onfinish = function onExitFinish(this: Animation, event: AnimationPlaybackEvent): void {
    cleanup();
    if (typeof prevOnFinish === "function") {
      prevOnFinish.call(this, event);
    }
  };
  const prevOnCancel = anim.oncancel;
  anim.oncancel = function onExitCancel(this: Animation, event: AnimationPlaybackEvent): void {
    cleanup();
    if (typeof prevOnCancel === "function") {
      prevOnCancel.call(this, event);
    }
  };
}

function isPositionedHost(host: Element, doc: Document): boolean {
  try {
    const pos = doc.defaultView?.getComputedStyle?.(host)?.position;
    return pos === "relative" || pos === "absolute" || pos === "fixed" || pos === "sticky";
  } catch {
    return false;
  }
}

export function cancelFlipExitGhosts(scope: Element | null | undefined): void {
  if (!isElementNode(scope)) {
    return;
  }
  const set = activeExitGhosts.get(scope);
  if (!set) {
    return;
  }
  const entries = Array.from(set);
  set.clear();
  activeExitGhosts.delete(scope);
  for (const entry of entries) {
    safeCancelAnimation(entry.anim);
    entry.cleanup();
  }
}

export function animateFlipExit(
  element: Element | null | undefined,
  options?: FlipExitOptions
): Animation | null {
  if (!isElementNode(element)) {
    return null;
  }
  const guardTarget = options?.guardTarget ?? options?.scope ?? options?.host ?? element;
  if (!isElementNode(guardTarget) || !guardTarget.isConnected) {
    return null;
  }
  const doc = guardTarget.ownerDocument;
  if (!doc || element.ownerDocument !== doc || isDocumentClosed(doc) || shouldSuppressFlip(guardTarget)) {
    return null;
  }
  const rect = options?.rect ?? (element.isConnected ? safeGetBoundingClientRect(element) : null);
  if (!rect || rect.width <= 0 || rect.height <= 0) {
    return null;
  }
  const host = options?.host ?? null;
  if (!isElementNode(host) || !host.isConnected || host.ownerDocument !== doc) {
    return null;
  }

  let cloned: Node;
  try {
    cloned = element.cloneNode(true);
  } catch {
    return null;
  }
  if (!isHtmlElement(cloned)) {
    return null;
  }
  const ghost = cloned;
  if (typeof ghost.animate !== "function") {
    return null;
  }

  sanitizeGhostNode(ghost);
  ghost.setAttribute("aria-hidden", "true");
  ghost.setAttribute("data-biliscript-flip-ghost", "1");

  const hostRect = isPositionedHost(host, doc) ? safeGetBoundingClientRect(host) : null;
  if (hostRect) {
    const left = rect.left - hostRect.left + (host.scrollLeft || 0);
    const top = rect.top - hostRect.top + (host.scrollTop || 0);
    ghost.style.position = "absolute";
    ghost.style.left = formatPx(left);
    ghost.style.top = formatPx(top);
  } else {
    ghost.style.position = "fixed";
    ghost.style.left = formatPx(rect.left);
    ghost.style.top = formatPx(rect.top);
  }
  ghost.style.width = formatPx(rect.width);
  ghost.style.height = formatPx(rect.height);
  ghost.style.margin = "0";
  ghost.style.boxSizing = "border-box";
  ghost.style.pointerEvents = "none";
  ghost.style.zIndex = "2";
  ghost.style.transformOrigin = "center center";

  const scopeKey = isElementNode(options?.scope) ? options.scope : host;
  let ghostSet = activeExitGhosts.get(scopeKey);
  if (!ghostSet) {
    ghostSet = new Set<ActiveExitGhost>();
    activeExitGhosts.set(scopeKey, ghostSet);
  }
  while (ghostSet.size >= MAX_ACTIVE_EXIT_GHOSTS) {
    let oldest: ActiveExitGhost | undefined;
    for (const candidate of ghostSet) {
      oldest = candidate;
      break;
    }
    if (!oldest) break;
    ghostSet.delete(oldest);
    safeCancelAnimation(oldest.anim);
    oldest.cleanup();
  }

  host.appendChild(ghost);

  const rawDuration = options?.durationMs;
  const durationMs =
    typeof rawDuration === "number" && Number.isFinite(rawDuration) && rawDuration > 0
      ? rawDuration
      : DEFAULT_EXIT_DURATION_MS;
  const scaleTo = options?.scaleTo ?? DEFAULT_EXIT_SCALE;

  let anim: Animation | undefined;
  try {
    anim = ghost.animate(
      [
        { opacity: 1, transform: "scale(1)" },
        { opacity: 0, transform: `scale(${scaleTo})` }
      ],
      {
        duration: durationMs,
        easing: EXIT_EASING,
        fill: "forwards"
      }
    );
  } catch {
    ghost.remove();
    return null;
  }
  if (!anim) {
    ghost.remove();
    return null;
  }

  let cleaned = false;
  const entry: ActiveExitGhost = {
    ghost,
    anim,
    cleanup: () => {
      if (cleaned) return;
      cleaned = true;
      ghost.remove();
      const currentSet = activeExitGhosts.get(scopeKey);
      if (currentSet) {
        currentSet.delete(entry);
        if (currentSet.size === 0) {
          activeExitGhosts.delete(scopeKey);
        }
      }
    }
  };
  ghostSet.add(entry);
  attachExitGhostCleanup(anim, entry.cleanup);
  return anim;
}
