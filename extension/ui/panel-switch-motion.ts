import { onActiveHostChange } from "../shared/active-host.js";
import { resolveNodeWindow } from "../shared/cross-doc.js";
import {
  canUseTransientBlur,
  isPanelResizing,
  prefersReducedMotion,
  SPRING_LINEAR_PRESETS
} from "./spring-motion.js";

export type PanelSwitchDirection = "forward" | "backward";

export const PANEL_SWITCH_EXIT_DURATION_MS = 110;
export const PANEL_SWITCH_EXIT_EASING = "cubic-bezier(0.4, 0, 1, 1)";
export const PANEL_SWITCH_ENTER_OFFSET_PX = 14;
export const PANEL_SWITCH_EXIT_OFFSET_PX = 10;
export const PANEL_SWITCH_TRANSIENT_BLUR_PX = 2;

export interface PanelOverlapTransitionOptions {
  scope: HTMLElement;
  outgoing: HTMLElement | null;
  incoming: HTMLElement | null;
  direction: PanelSwitchDirection;
  enterOffsetPx?: number;
  exitOffsetPx?: number;
  exitDurationMs?: number;
  enterDurationMs?: number;
  transientBlurPx?: number;
  onExitDone?: () => void;
  onAllDone?: () => void;
}

interface ActivePanelMotion {
  anim: Animation;
  fromOpacity: number;
  toOpacity: number;
  fromTx: number;
  toTx: number;
  fromBlur: number | null;
  toBlur: number | null;
  startedAt: number;
  durationMs: number;
}

interface ActiveScopeEntry {
  scope: HTMLElement;
  cleanup: () => void;
}

interface PanelPose {
  opacity: number;
  tx: number;
  blurPx: number | null;
}

const activeMotions = new WeakMap<HTMLElement, ActivePanelMotion>();
const activeScopes = new WeakMap<HTMLElement, ActiveScopeEntry>();
const liveScopeEntries = new Set<ActiveScopeEntry>();

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function readNow(el: HTMLElement): number {
  const win = resolveNodeWindow(el);
  try {
    if (typeof win.performance?.now === "function") {
      return win.performance.now();
    }
  } catch {}
  return Date.now();
}

function isWindowAlive(win: Window | null | undefined): win is Window {
  if (!win) return false;
  try {
    return win.closed !== true;
  } catch {
    return false;
  }
}

function parseComputedTx(transform: string | null | undefined): number | null {
  if (!transform || transform === "none") return null;
  const m2d = transform.match(/^matrix\(([^)]+)\)$/);
  if (m2d && m2d[1]) {
    const parts = m2d[1].split(",").map((part) => Number.parseFloat(part.trim()));
    if (parts.length >= 6 && Number.isFinite(parts[4])) {
      return parts[4] ?? null;
    }
  }
  const m3d = transform.match(/^matrix3d\(([^)]+)\)$/);
  if (m3d && m3d[1]) {
    const parts = m3d[1].split(",").map((part) => Number.parseFloat(part.trim()));
    if (parts.length >= 16 && Number.isFinite(parts[12])) {
      return parts[12] ?? null;
    }
  }
  return null;
}

function parseComputedBlur(filter: string | null | undefined): number | null {
  if (!filter || filter === "none") return null;
  const match = filter.match(/blur\(([0-9.]+)px\)/);
  if (!match || !match[1]) return null;
  const parsed = Number.parseFloat(match[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

function readLivePose(el: HTMLElement, fallback: PanelPose, allowBlur: boolean): PanelPose {
  const motion = activeMotions.get(el);
  if (!motion) {
    return fallback;
  }
  const elapsed = Math.max(0, readNow(el) - motion.startedAt);
  const progress = motion.durationMs > 0 ? clamp(elapsed / motion.durationMs, 0, 1) : 1;

  let opacity = motion.fromOpacity + (motion.toOpacity - motion.fromOpacity) * progress;
  let tx = motion.fromTx + (motion.toTx - motion.fromTx) * progress;
  let blurPx: number | null = allowBlur
    ? motion.fromBlur !== null && motion.toBlur !== null
      ? motion.fromBlur + (motion.toBlur - motion.fromBlur) * progress
      : fallback.blurPx
    : null;

  const win = resolveNodeWindow(el);
  if (isWindowAlive(win) && typeof win.getComputedStyle === "function") {
    try {
      const style = win.getComputedStyle(el);
      const parsedOpacity = Number.parseFloat(style.opacity);
      if (
        Number.isFinite(parsedOpacity) &&
        parsedOpacity >= 0 &&
        parsedOpacity < 0.995 &&
        Math.abs(parsedOpacity - motion.toOpacity) > 0.005
      ) {
        opacity = parsedOpacity;
      }
      const parsedTx = parseComputedTx(style.transform);
      if (parsedTx !== null) {
        tx = parsedTx;
      }
      if (allowBlur) {
        const parsedBlur = parseComputedBlur(style.filter);
        if (parsedBlur !== null) {
          blurPx = parsedBlur;
        }
      }
    } catch {}
  }

  return { opacity, tx, blurPx };
}

function buildKeyframe(pose: PanelPose, allowBlur: boolean): Keyframe {
  const frame: Keyframe = {
    opacity: Number(pose.opacity.toFixed(4)),
    transform: `translate3d(${Number(pose.tx.toFixed(2))}px, 0, 0)`
  };
  if (allowBlur && pose.blurPx !== null) {
    frame.filter = `blur(${Number(Math.max(0, pose.blurPx).toFixed(2))}px)`;
  }
  return frame;
}

function safeCancelAnimation(anim: Animation | null): void {
  if (!anim) return;
  try {
    anim.cancel();
  } catch {}
}

function blurActiveInside(el: HTMLElement): void {
  const active = el.ownerDocument?.activeElement;
  if (!active || !el.contains(active)) return;
  if ("blur" in active && typeof active.blur === "function") {
    try {
      active.blur();
    } catch {}
  }
}

export function cleanupClosingPanel(el: HTMLElement | null | undefined): void {
  if (!el) return;
  const active = activeMotions.get(el);
  if (active) {
    activeMotions.delete(el);
    safeCancelAnimation(active.anim);
  }
  el.removeAttribute("data-biliscript-closing");
  el.inert = false;
  el.style.pointerEvents = "";
  if (el.getAttribute("aria-hidden") === "true") {
    el.removeAttribute("aria-hidden");
  }
}

export function cancelPanelOverlapTransition(scope: HTMLElement | null | undefined): void {
  if (!scope) return;
  const entry = activeScopes.get(scope);
  if (!entry) return;
  activeScopes.delete(scope);
  liveScopeEntries.delete(entry);
  entry.cleanup();
}

export function cancelAllPanelOverlapTransitions(root?: ParentNode | null): void {
  const snapshot = Array.from(liveScopeEntries);
  for (const entry of snapshot) {
    if (root && entry.scope !== root && !root.contains(entry.scope)) {
      continue;
    }
    cancelPanelOverlapTransition(entry.scope);
  }
}

export function runPanelOverlapTransition(options: PanelOverlapTransitionOptions): boolean {
  const {
    scope,
    outgoing,
    incoming,
    direction,
    enterOffsetPx = PANEL_SWITCH_ENTER_OFFSET_PX,
    exitOffsetPx = PANEL_SWITCH_EXIT_OFFSET_PX,
    exitDurationMs = PANEL_SWITCH_EXIT_DURATION_MS,
    transientBlurPx = PANEL_SWITCH_TRANSIENT_BLUR_PX,
    onExitDone,
    onAllDone
  } = options;

  const probe = incoming ?? outgoing ?? scope;
  const allowBlur =
    Boolean(incoming) &&
    transientBlurPx > 0 &&
    canUseTransientBlur(incoming);

  const exitSign = direction === "forward" ? -1 : 1;
  const enterSign = direction === "forward" ? 1 : -1;

  const defaultOutgoingFrom: PanelPose = {
    opacity: 1,
    tx: 0,
    blurPx: null
  };
  const defaultIncomingFrom: PanelPose = {
    opacity: 0,
    tx: enterSign * enterOffsetPx,
    blurPx: allowBlur ? transientBlurPx : null
  };

  const outgoingFrom = outgoing ? readLivePose(outgoing, defaultOutgoingFrom, false) : defaultOutgoingFrom;
  const incomingFrom = incoming ? readLivePose(incoming, defaultIncomingFrom, allowBlur) : defaultIncomingFrom;

  cancelPanelOverlapTransition(scope);
  cleanupClosingPanel(incoming);

  if (
    !outgoing ||
    !incoming ||
    outgoing === incoming ||
    !scope.isConnected ||
    !outgoing.isConnected ||
    !incoming.isConnected ||
    prefersReducedMotion(probe) ||
    isPanelResizing(probe) ||
    typeof outgoing.animate !== "function" ||
    typeof incoming.animate !== "function"
  ) {
    cleanupClosingPanel(outgoing);
    onExitDone?.();
    onAllDone?.();
    return false;
  }

  const timerWin = resolveNodeWindow(scope);
  if (!isWindowAlive(timerWin)) {
    cleanupClosingPanel(outgoing);
    onExitDone?.();
    onAllDone?.();
    return false;
  }

  const crisp = SPRING_LINEAR_PRESETS.crisp;
  const enterDurationMs = options.enterDurationMs ?? crisp.durationMs;

  const outgoingTo: PanelPose = {
    opacity: 0,
    tx: exitSign * exitOffsetPx,
    blurPx: null
  };
  const incomingTo: PanelPose = {
    opacity: 1,
    tx: 0,
    blurPx: allowBlur ? 0 : null
  };

  blurActiveInside(outgoing);
  outgoing.setAttribute("data-biliscript-closing", "1");
  outgoing.inert = true;
  outgoing.style.pointerEvents = "none";
  outgoing.setAttribute("aria-hidden", "true");

  let exitSettled = false;
  let enterSettled = false;
  let allSettled = false;
  let exitTimer: number | null = null;
  let enterTimer: number | null = null;
  let outgoingAnim: Animation | null = null;
  let incomingAnim: Animation | null = null;
  let stopHostWatch: (() => void) | null = null;

  const clearHostWatch = () => {
    const unsub = stopHostWatch;
    stopHostWatch = null;
    unsub?.();
  };

  const clearExitTimer = () => {
    if (exitTimer === null) return;
    const id = exitTimer;
    exitTimer = null;
    try {
      timerWin.clearTimeout(id);
    } catch {}
  };

  const clearEnterTimer = () => {
    if (enterTimer === null) return;
    const id = enterTimer;
    enterTimer = null;
    try {
      timerWin.clearTimeout(id);
    } catch {}
  };

  const settleAllIfReady = () => {
    if (allSettled || !exitSettled || !enterSettled) return;
    allSettled = true;
    clearHostWatch();
    if (activeScopes.get(scope) === entry) {
      activeScopes.delete(scope);
    }
    liveScopeEntries.delete(entry);
    onAllDone?.();
  };

  const settleExit = () => {
    if (exitSettled) return;
    exitSettled = true;
    clearExitTimer();
    const anim = outgoingAnim;
    outgoingAnim = null;
    if (activeMotions.get(outgoing)?.anim === anim) {
      activeMotions.delete(outgoing);
    }
    safeCancelAnimation(anim);
    outgoing.removeAttribute("data-biliscript-closing");
    outgoing.inert = false;
    outgoing.style.pointerEvents = "";
    if (outgoing.getAttribute("aria-hidden") === "true") {
      outgoing.removeAttribute("aria-hidden");
    }
    onExitDone?.();
    settleAllIfReady();
  };

  const settleEnter = () => {
    if (enterSettled) return;
    enterSettled = true;
    clearEnterTimer();
    const anim = incomingAnim;
    incomingAnim = null;
    if (activeMotions.get(incoming)?.anim === anim) {
      activeMotions.delete(incoming);
    }
    settleAllIfReady();
  };

  const cleanup = () => {
    clearHostWatch();
    clearExitTimer();
    clearEnterTimer();
    const inAnim = incomingAnim;
    incomingAnim = null;
    if (activeMotions.get(incoming)?.anim === inAnim) {
      activeMotions.delete(incoming);
    }
    safeCancelAnimation(inAnim);
    enterSettled = true;
    settleExit();
    settleAllIfReady();
  };

  const entry: ActiveScopeEntry = { scope, cleanup };
  activeScopes.set(scope, entry);
  liveScopeEntries.add(entry);
  stopHostWatch = onActiveHostChange(() => {
    cancelPanelOverlapTransition(scope);
  });

  try {
    outgoingAnim = outgoing.animate(
      [buildKeyframe(outgoingFrom, false), buildKeyframe(outgoingTo, false)],
      {
        duration: exitDurationMs,
        easing: PANEL_SWITCH_EXIT_EASING,
        fill: "forwards"
      }
    );
  } catch {
    outgoingAnim = null;
  }

  try {
    incomingAnim = incoming.animate(
      [buildKeyframe(incomingFrom, allowBlur), buildKeyframe(incomingTo, allowBlur)],
      {
        duration: enterDurationMs,
        easing: crisp.easing,
        fill: "none"
      }
    );
  } catch {
    incomingAnim = null;
  }

  const now = readNow(probe);
  const outAnim = outgoingAnim;
  if (outAnim) {
    activeMotions.set(outgoing, {
      anim: outAnim,
      fromOpacity: outgoingFrom.opacity,
      toOpacity: outgoingTo.opacity,
      fromTx: outgoingFrom.tx,
      toTx: outgoingTo.tx,
      fromBlur: null,
      toBlur: null,
      startedAt: now,
      durationMs: exitDurationMs
    });
    if (typeof outAnim.addEventListener === "function") {
      outAnim.addEventListener("finish", settleExit, { once: true });
      if (!exitSettled) {
        outAnim.addEventListener("cancel", settleExit, { once: true });
      }
    }
    if (!exitSettled) {
      try {
        exitTimer = timerWin.setTimeout(settleExit, exitDurationMs + 80);
      } catch {
        settleExit();
      }
    }
  } else {
    settleExit();
  }

  const inAnim = incomingAnim;
  if (inAnim) {
    activeMotions.set(incoming, {
      anim: inAnim,
      fromOpacity: incomingFrom.opacity,
      toOpacity: incomingTo.opacity,
      fromTx: incomingFrom.tx,
      toTx: incomingTo.tx,
      fromBlur: incomingFrom.blurPx,
      toBlur: incomingTo.blurPx,
      startedAt: now,
      durationMs: enterDurationMs
    });
    if (typeof inAnim.addEventListener === "function") {
      inAnim.addEventListener("finish", settleEnter, { once: true });
      if (!enterSettled) {
        inAnim.addEventListener("cancel", settleEnter, { once: true });
      }
    }
    if (!enterSettled) {
      try {
        enterTimer = timerWin.setTimeout(settleEnter, enterDurationMs + 100);
      } catch {
        settleEnter();
      }
    }
  } else {
    settleEnter();
  }

  return Boolean(outAnim || inAnim);
}
