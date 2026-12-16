import { getActiveReaderDocument } from "../shared/active-host.js";
import { isElementNode, prefersActiveReducedMotion, resolveNodeWindow } from "../shared/cross-doc.js";
import { logWarn } from "@biliscript/core/shared/logging";
import { canUseTransientBlur, getSpringLinearPreset, isPanelResizing } from "./spring-motion.js";

export interface TriggerOffset {
  readonly x: number;
  readonly y: number;
}

export interface TriggerEnterOptions {
  target: HTMLElement;
  trigger?: Element | DOMRect | null;
  fallbackOrigin?: string;
  mask?: HTMLElement | null;
  fromScale?: number;
  offsetPx?: number;
  durationMs?: number;
  easing?: string;
  transientBlur?: boolean;
  onFinish?: () => void;
}

export interface TriggerExitOptions {
  target: HTMLElement;
  host?: HTMLElement | null;
  mask?: HTMLElement | null;
  trigger?: Element | DOMRect | null;
  fallbackOrigin?: string;
  toScale?: number;
  offsetPx?: number;
  durationMs?: number;
  easing?: string;
  transientBlur?: boolean;
  onFinish: () => void;
}

interface VisualPose {
  readonly opacity: number;
  readonly scale: number;
  readonly tx: number;
  readonly ty: number;
  readonly blurPx: number | null;
}

interface TrackedMotion {
  animations: Animation[];
  primary: Animation | null;
  fromPose: VisualPose;
  toPose: VisualPose;
}

interface ExitHandle {
  finish: () => void;
  abortForReenter: () => void;
}

const CRISP_SPRING = getSpringLinearPreset("crisp");

export const TRIGGER_ENTER_EASING = CRISP_SPRING.easing;
export const TRIGGER_EXIT_EASING = "cubic-bezier(0.32, 0.72, 0, 1)";
export const TRIGGER_ENTER_DURATION_MS = CRISP_SPRING.durationMs;
export const TRIGGER_EXIT_DURATION_MS = 130;
export const TRIGGER_FROM_SCALE = 0.95;
export const TRIGGER_TO_SCALE = 0.95;
export const TRIGGER_MICRO_OFFSET_PX = 5;
export const TRIGGER_TRANSIENT_BLUR_PX = 3;

const activeMotions = new WeakMap<HTMLElement, TrackedMotion>();
const savedTriggerRects = new WeakMap<HTMLElement, DOMRect>();
const exitCleanups = new WeakMap<Element, ExitHandle>();

export function prefersReducedMotion(target?: Element | null): boolean {
  return prefersActiveReducedMotion(target);
}

export function resolveTriggerElement(explicit?: Element | null): Element | null {
  if (explicit && explicit.isConnected) {
    return explicit;
  }
  const doc = getActiveReaderDocument();
  const active = doc.activeElement;
  if (isElementNode(active) && active !== doc.body && active !== doc.documentElement) {
    return active;
  }
  return null;
}

function isRectUsable(rect: { left: number; top: number; width: number; height: number } | null | undefined): boolean {
  if (!rect) return false;
  return rect.width > 0 || rect.height > 0 || rect.left !== 0 || rect.top !== 0;
}

function cloneTriggerRect(rect: {
  left: number;
  top: number;
  width: number;
  height: number;
  right?: number;
  bottom?: number;
  x?: number;
  y?: number;
}): DOMRect {
  const left = Number(rect.left) || 0;
  const top = Number(rect.top) || 0;
  const width = Number(rect.width) || 0;
  const height = Number(rect.height) || 0;
  const right = typeof rect.right === "number" ? rect.right : left + width;
  const bottom = typeof rect.bottom === "number" ? rect.bottom : top + height;
  const x = typeof rect.x === "number" ? rect.x : left;
  const y = typeof rect.y === "number" ? rect.y : top;
  return {
    left,
    top,
    width,
    height,
    right,
    bottom,
    x,
    y,
    toJSON() {
      return { left, top, width, height, right, bottom, x, y };
    }
  };
}

export function captureTriggerRect(trigger?: Element | DOMRect | null): DOMRect | null {
  if (!trigger) {
    return null;
  }
  if (isElementNode(trigger)) {
    if (!trigger.isConnected || typeof trigger.getBoundingClientRect !== "function") {
      return null;
    }
    const rect = trigger.getBoundingClientRect();
    return isRectUsable(rect) ? cloneTriggerRect(rect) : null;
  }
  return isRectUsable(trigger) ? cloneTriggerRect(trigger) : null;
}

export function computeRelativeOrigin(
  targetRect: { left: number; top: number; width: number; height: number },
  triggerRect: DOMRect | null,
  fallback = "top right"
): string {
  if (!triggerRect || (targetRect.width <= 0 && targetRect.height <= 0)) {
    return fallback;
  }
  const cx = triggerRect.left + triggerRect.width / 2;
  const cy = triggerRect.top + triggerRect.height / 2;
  const padX = Math.max(48, targetRect.width * 0.25);
  const padY = Math.max(48, targetRect.height * 0.25);
  const ox = Math.max(-padX, Math.min(targetRect.width + padX, cx - targetRect.left));
  const oy = Math.max(-padY, Math.min(targetRect.height + padY, cy - targetRect.top));
  return `${Math.round(ox)}px ${Math.round(oy)}px`;
}

function offsetFromFallbackOrigin(fallback: string, dist: number): TriggerOffset {
  const lower = fallback.trim().toLowerCase();
  if (lower.includes("top")) {
    return { x: 0, y: -dist };
  }
  if (lower.includes("bottom")) {
    return { x: 0, y: dist };
  }
  if (lower.includes("left")) {
    return { x: -dist, y: 0 };
  }
  if (lower.includes("right")) {
    return { x: dist, y: 0 };
  }
  return { x: 0, y: 0 };
}

export function computeRelativeOffset(
  targetRect: { left: number; top: number; width: number; height: number } | null | undefined,
  triggerRect: DOMRect | null,
  fallback = "top right",
  offsetPx = TRIGGER_MICRO_OFFSET_PX
): TriggerOffset {
  if (!Number.isFinite(offsetPx) || offsetPx <= 0) {
    return { x: 0, y: 0 };
  }
  if (!triggerRect || !targetRect || (targetRect.width <= 0 && targetRect.height <= 0)) {
    return offsetFromFallbackOrigin(fallback, offsetPx);
  }
  const targetRight = targetRect.left + targetRect.width;
  const targetBottom = targetRect.top + targetRect.height;
  const triggerRight = triggerRect.left + triggerRect.width;
  const triggerBottom = triggerRect.top + triggerRect.height;

  if (targetRect.top >= triggerBottom - 4) {
    return { x: 0, y: -offsetPx };
  }
  if (targetBottom <= triggerRect.top + 4) {
    return { x: 0, y: offsetPx };
  }
  if (targetRect.left >= triggerRight - 4) {
    return { x: -offsetPx, y: 0 };
  }
  if (targetRight <= triggerRect.left + 4) {
    return { x: offsetPx, y: 0 };
  }

  const dx = triggerRect.left + triggerRect.width / 2 - (targetRect.left + targetRect.width / 2);
  const dy = triggerRect.top + triggerRect.height / 2 - (targetRect.top + targetRect.height / 2);
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) {
    return offsetFromFallbackOrigin(fallback, offsetPx);
  }
  if (Math.abs(dy) >= Math.abs(dx)) {
    return { x: 0, y: dy < 0 ? -offsetPx : offsetPx };
  }
  return { x: dx < 0 ? -offsetPx : offsetPx, y: 0 };
}

function formatPx(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${Object.is(rounded, -0) ? 0 : rounded}px`;
}

function formatScale(value: number): string {
  const rounded = Math.round(value * 1000) / 1000;
  return String(rounded);
}

function buildKeyframe(pose: VisualPose, includeBlur: boolean): Keyframe {
  const frame: Keyframe = {
    opacity: pose.opacity,
    scale: formatScale(pose.scale),
    translate: `${formatPx(pose.tx)} ${formatPx(pose.ty)}`
  };
  if (includeBlur && pose.blurPx !== null) {
    frame.filter = `blur(${formatPx(Math.max(0, pose.blurPx))})`;
  }
  return frame;
}

function parseComputedScale(raw: string | undefined): number | null {
  if (!raw || raw === "none") return null;
  const token = raw.trim().split(/\s+/)[0];
  if (!token) return null;
  const value = Number.parseFloat(token);
  return Number.isFinite(value) && value > 0 ? value : null;
}

function parseComputedTranslate(raw: string | undefined): { tx: number; ty: number } | null {
  if (!raw || raw === "none") return null;
  const parts = raw.trim().split(/\s+/);
  const tx = Number.parseFloat(parts[0] ?? "");
  const ty = parts[1] !== undefined ? Number.parseFloat(parts[1]) : 0;
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) return null;
  return { tx, ty };
}

function parseComputedBlur(raw: string | undefined): number | null {
  if (!raw || raw === "none") return null;
  const match = raw.match(/blur\(\s*([0-9.+-]+)px\s*\)/i);
  if (!match?.[1]) return null;
  const value = Number.parseFloat(match[1]);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function readAnimationProgress(anim: Animation | null): number | null {
  if (!anim) return null;
  try {
    const effect = anim.effect;
    if (!effect || typeof effect.getComputedTiming !== "function") {
      return null;
    }
    const progress = effect.getComputedTiming().progress;
    if (typeof progress !== "number" || !Number.isFinite(progress)) {
      return null;
    }
    return Math.max(0, Math.min(1, progress));
  } catch {
    return null;
  }
}

function readLivePose(
  target: HTMLElement,
  fallbackPose: VisualPose,
  allowBlur: boolean,
  readUnanimatedComputed: boolean
): VisualPose {
  const tracked = activeMotions.get(target);
  if (!tracked && !readUnanimatedComputed) {
    return fallbackPose;
  }

  let computedOpacity: number | null = null;
  let computedScale: number | null = null;
  let computedTranslate: { tx: number; ty: number } | null = null;
  let computedBlur: number | null = null;

  const targetWin = resolveNodeWindow(target);
  if (typeof targetWin?.getComputedStyle === "function") {
    try {
      const computed = targetWin.getComputedStyle(target);
      if (computed.opacity) {
        const parsedOpacity = Number.parseFloat(computed.opacity);
        if (Number.isFinite(parsedOpacity)) {
          computedOpacity = Math.max(0, Math.min(1, parsedOpacity));
        }
      }
      computedScale = parseComputedScale(computed.scale);
      computedTranslate = parseComputedTranslate(computed.translate);
      if (allowBlur) {
        computedBlur = parseComputedBlur(computed.filter);
      }
    } catch {
    }
  }

  if (tracked) {
    const progress = readAnimationProgress(tracked.primary);
    const hasAnimatedOpacity =
      computedOpacity !== null &&
      computedOpacity < 0.995 &&
      Math.abs(computedOpacity - tracked.toPose.opacity) > 0.005;
    const hasLiveComputed =
      computedScale !== null ||
      computedTranslate !== null ||
      computedBlur !== null ||
      hasAnimatedOpacity;

    if (progress !== null && !hasLiveComputed) {
      const blurPx = allowBlur
        ? tracked.fromPose.blurPx !== null && tracked.toPose.blurPx !== null
          ? lerp(tracked.fromPose.blurPx, tracked.toPose.blurPx, progress)
          : fallbackPose.blurPx
        : null;
      return {
        opacity: lerp(tracked.fromPose.opacity, tracked.toPose.opacity, progress),
        scale: lerp(tracked.fromPose.scale, tracked.toPose.scale, progress),
        tx: lerp(tracked.fromPose.tx, tracked.toPose.tx, progress),
        ty: lerp(tracked.fromPose.ty, tracked.toPose.ty, progress),
        blurPx
      };
    }

    if (hasLiveComputed) {
      return {
        opacity: computedOpacity ?? fallbackPose.opacity,
        scale: computedScale ?? fallbackPose.scale,
        tx: computedTranslate ? computedTranslate.tx : fallbackPose.tx,
        ty: computedTranslate ? computedTranslate.ty : fallbackPose.ty,
        blurPx: allowBlur ? (computedBlur ?? fallbackPose.blurPx) : null
      };
    }

    return fallbackPose;
  }

  return {
    opacity: computedOpacity ?? fallbackPose.opacity,
    scale: computedScale ?? fallbackPose.scale,
    tx: computedTranslate ? computedTranslate.tx : fallbackPose.tx,
    ty: computedTranslate ? computedTranslate.ty : fallbackPose.ty,
    blurPx: allowBlur ? (computedBlur ?? fallbackPose.blurPx) : null
  };
}

function readLiveMaskOpacity(mask: HTMLElement | null, fallbackOpacity: number): number {
  if (!mask) return fallbackOpacity;
  const tracked = activeMotions.get(mask);
  const progress = tracked ? readAnimationProgress(tracked.primary) : null;
  const maskWin = resolveNodeWindow(mask);
  if (typeof maskWin?.getComputedStyle === "function") {
    try {
      const maskComputed = maskWin.getComputedStyle(mask);
      if (maskComputed.opacity) {
        const parsed = Number.parseFloat(maskComputed.opacity);
        if (Number.isFinite(parsed)) {
          if (!tracked || Math.abs(parsed - tracked.toPose.opacity) > 0.005 || progress === null) {
            return Math.max(0, Math.min(1, parsed));
          }
        }
      }
    } catch {
    }
  }
  if (tracked && progress !== null) {
    return lerp(tracked.fromPose.opacity, tracked.toPose.opacity, progress);
  }
  return fallbackOpacity;
}

function cancelAnimations(animations: readonly Animation[]): void {
  for (const anim of animations) {
    try {
      anim.cancel();
    } catch (error) {
      logWarn("[BILISCRIPT] trigger-motion animation cancel failed", error);
    }
  }
}

export function cancelTriggerAnimations(el: HTMLElement | null | undefined): void {
  if (!el) return;
  const tracked = activeMotions.get(el);
  if (tracked) {
    activeMotions.delete(el);
    cancelAnimations(tracked.animations);
  }
}

function untrackAnimation(el: HTMLElement, anim: Animation): void {
  const tracked = activeMotions.get(el);
  if (!tracked) return;
  const next = tracked.animations.filter((item) => item !== anim);
  if (next.length === 0) {
    activeMotions.delete(el);
  } else {
    tracked.animations = next;
    if (tracked.primary === anim) {
      tracked.primary = next[0] ?? null;
    }
  }
}

function trackAnimation(
  el: HTMLElement,
  anim: Animation,
  fromPose: VisualPose,
  toPose: VisualPose,
  autoUntrack: boolean
): void {
  const existing = activeMotions.get(el);
  if (existing) {
    existing.animations.push(anim);
    if (!existing.primary) {
      existing.primary = anim;
    }
    existing.fromPose = fromPose;
    existing.toPose = toPose;
  } else {
    activeMotions.set(el, {
      animations: [anim],
      primary: anim,
      fromPose,
      toPose
    });
  }
  if (autoUntrack && typeof anim.addEventListener === "function") {
    const release = () => untrackAnimation(el, anim);
    anim.addEventListener("finish", release, { once: true });
    anim.addEventListener("cancel", release, { once: true });
  }
}

function startAnimation(
  el: HTMLElement,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
  fromPose: VisualPose,
  toPose: VisualPose,
  autoUntrack = true
): Animation | null {
  try {
    const anim = el.animate(keyframes, options);
    if (!anim) return null;
    trackAnimation(el, anim, fromPose, toPose, autoUntrack);
    return anim;
  } catch (error) {
    logWarn("[BILISCRIPT] trigger-motion animation failed", error);
    return null;
  }
}

export function getSavedTriggerRect(target: HTMLElement): DOMRect | null {
  return savedTriggerRects.get(target) ?? null;
}

function resolveTriggerRect(target: HTMLElement, trigger?: Element | DOMRect | null): DOMRect | null {
  const rect = captureTriggerRect(trigger);
  if (rect) savedTriggerRects.set(target, rect);
  return rect ?? savedTriggerRects.get(target) ?? null;
}

function setTriggerOrigin(
  target: HTMLElement,
  targetRect: DOMRect | null,
  triggerRect: DOMRect | null,
  fallback: string
): string {
  const origin = targetRect ? computeRelativeOrigin(targetRect, triggerRect, fallback) : fallback;
  target.style.transformOrigin = origin;
  return origin;
}

export function applyElementTriggerOrigin(
  target: HTMLElement,
  trigger?: Element | DOMRect | null,
  fallback = "top right"
): string {
  const rect = target.getBoundingClientRect?.() ?? null;
  return setTriggerOrigin(target, rect, resolveTriggerRect(target, trigger), fallback);
}

export function cancelTriggerExit(hostOrTarget: Element | null | undefined): void {
  if (!hostOrTarget) return;
  const handle = exitCleanups.get(hostOrTarget);
  if (handle) {
    exitCleanups.delete(hostOrTarget);
    handle.finish();
  }
}

export function animateTriggerEnter(options: TriggerEnterOptions): DOMRect | null {
  const {
    target,
    trigger,
    fallbackOrigin = "top right",
    mask = null,
    fromScale = TRIGGER_FROM_SCALE,
    offsetPx = TRIGGER_MICRO_OFFSET_PX,
    durationMs = TRIGGER_ENTER_DURATION_MS,
    easing = TRIGGER_ENTER_EASING,
    transientBlur = true,
    onFinish
  } = options;

  const allowBlur = transientBlur && canUseTransientBlur(target);
  const resolvedRect = resolveTriggerRect(target, trigger);

  const targetRect = target.getBoundingClientRect?.() ?? null;
  setTriggerOrigin(target, targetRect, resolvedRect, fallbackOrigin);
  const offset = computeRelativeOffset(targetRect, resolvedRect, fallbackOrigin, offsetPx);

  const defaultFromPose: VisualPose = {
    opacity: 0,
    scale: fromScale,
    tx: offset.x,
    ty: offset.y,
    blurPx: allowBlur ? TRIGGER_TRANSIENT_BLUR_PX : null
  };
  const toPose: VisualPose = {
    opacity: 1,
    scale: 1,
    tx: 0,
    ty: 0,
    blurPx: allowBlur ? 0 : null
  };

  const hasInFlight = activeMotions.has(target) || exitCleanups.has(target);
  const startPose = hasInFlight
    ? readLivePose(target, defaultFromPose, allowBlur, false)
    : defaultFromPose;
  const maskStartOpacity = mask && activeMotions.has(mask) ? readLiveMaskOpacity(mask, 0) : 0;

  const pendingExit = exitCleanups.get(target);
  if (pendingExit) {
    pendingExit.abortForReenter();
  }

  cancelTriggerAnimations(target);
  cancelTriggerAnimations(mask);
  target.removeAttribute("data-biliscript-closing");
  target.inert = false;
  target.style.pointerEvents = "";
  if (target.getAttribute("aria-hidden") === "true") {
    target.removeAttribute("aria-hidden");
  }

  if (prefersReducedMotion(target) || isPanelResizing(target) || typeof target.animate !== "function") {
    onFinish?.();
    return resolvedRect;
  }

  const primaryAnim = startAnimation(
    target,
    [buildKeyframe(startPose, allowBlur), buildKeyframe(toPose, allowBlur)],
    { duration: durationMs, easing, fill: "none" },
    startPose,
    toPose
  );
  if (onFinish) {
    if (!primaryAnim || typeof primaryAnim.addEventListener !== "function") {
      onFinish();
    } else {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        onFinish();
      };
      primaryAnim.addEventListener("finish", done, { once: true });
      primaryAnim.addEventListener("cancel", done, { once: true });
    }
  }

  if (mask && typeof mask.animate === "function") {
    const maskFrom: VisualPose = { opacity: maskStartOpacity, scale: 1, tx: 0, ty: 0, blurPx: null };
    const maskTo: VisualPose = { opacity: 1, scale: 1, tx: 0, ty: 0, blurPx: null };
    startAnimation(
      mask,
      [{ opacity: maskStartOpacity }, { opacity: 1 }],
      { duration: Math.min(durationMs, 160), easing: "ease-out", fill: "none" },
      maskFrom,
      maskTo
    );
  }

  return resolvedRect;
}

export function animateTriggerExit(options: TriggerExitOptions): void {
  const {
    target,
    host = null,
    mask = null,
    trigger,
    fallbackOrigin = "top right",
    toScale = TRIGGER_TO_SCALE,
    offsetPx = TRIGGER_MICRO_OFFSET_PX,
    durationMs = TRIGGER_EXIT_DURATION_MS,
    easing = TRIGGER_EXIT_EASING,
    transientBlur = true,
    onFinish
  } = options;

  const closingEl = host ?? target;
  cancelTriggerExit(closingEl);
  if (closingEl !== target) {
    cancelTriggerExit(target);
  }

  const resolvedRect = resolveTriggerRect(target, trigger);

  if (prefersReducedMotion(target) || isPanelResizing(target) || typeof target.animate !== "function") {
    cancelTriggerAnimations(target);
    cancelTriggerAnimations(mask);
    const rect = target.getBoundingClientRect?.() ?? null;
    setTriggerOrigin(target, rect, resolvedRect, fallbackOrigin);
    onFinish();
    return;
  }

  closingEl.setAttribute("data-biliscript-closing", "1");

  const allowBlur = transientBlur && canUseTransientBlur(target);
  const targetRect = target.getBoundingClientRect?.() ?? null;
  setTriggerOrigin(target, targetRect, resolvedRect, fallbackOrigin);
  const offset = computeRelativeOffset(targetRect, resolvedRect, fallbackOrigin, offsetPx);

  const defaultFromPose: VisualPose = {
    opacity: 1,
    scale: 1,
    tx: 0,
    ty: 0,
    blurPx: allowBlur ? 0 : null
  };
  const toPose: VisualPose = {
    opacity: 0,
    scale: toScale,
    tx: offset.x,
    ty: offset.y,
    blurPx: allowBlur ? TRIGGER_TRANSIENT_BLUR_PX : null
  };

  const startPose = readLivePose(target, defaultFromPose, allowBlur, true);
  const startMaskOpacity = readLiveMaskOpacity(mask, 1);

  cancelTriggerAnimations(target);
  cancelTriggerAnimations(mask);

  closingEl.inert = true;
  closingEl.style.pointerEvents = "none";
  closingEl.setAttribute("aria-hidden", "true");

  let settled = false;
  let fallbackTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  const animations: Animation[] = [];

  const cleanupExitState = () => {
    if (fallbackTimer !== null) {
      globalThis.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    exitCleanups.delete(closingEl);
    if (closingEl !== target) {
      exitCleanups.delete(target);
    }
    cancelAnimations(animations);
    activeMotions.delete(target);
    if (mask) activeMotions.delete(mask);
    closingEl.removeAttribute("data-biliscript-closing");
    closingEl.inert = false;
    closingEl.style.pointerEvents = "";
    closingEl.removeAttribute("aria-hidden");
  };

  const finish = () => {
    if (settled) return;
    settled = true;
    cleanupExitState();
    onFinish();
  };

  const abortForReenter = () => {
    if (settled) return;
    settled = true;
    cleanupExitState();
  };

  const handle: ExitHandle = { finish, abortForReenter };
  exitCleanups.set(closingEl, handle);
  if (closingEl !== target) {
    exitCleanups.set(target, handle);
  }

  const anim = startAnimation(
    target,
    [buildKeyframe(startPose, allowBlur), buildKeyframe(toPose, allowBlur)],
    { duration: durationMs, easing, fill: "forwards" },
    startPose,
    toPose,
    false
  );
  if (!anim) {
    finish();
    return;
  }
  animations.push(anim);
  if (mask && typeof mask.animate === "function") {
    const maskFrom: VisualPose = { opacity: startMaskOpacity, scale: 1, tx: 0, ty: 0, blurPx: null };
    const maskTo: VisualPose = { opacity: 0, scale: 1, tx: 0, ty: 0, blurPx: null };
    const maskAnim = startAnimation(
      mask,
      [{ opacity: startMaskOpacity }, { opacity: 0 }],
      { duration: durationMs, easing: "ease-out", fill: "forwards" },
      maskFrom,
      maskTo,
      false
    );
    if (maskAnim) {
      animations.push(maskAnim);
    }
  }
  anim.addEventListener("finish", finish, { once: true });
  anim.addEventListener("cancel", finish, { once: true });
  if (!settled) {
    fallbackTimer = globalThis.setTimeout(finish, durationMs + 80);
  }
}
