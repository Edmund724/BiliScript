import { onActiveHostChange } from "../shared/active-host.js";
import {
  isElementNode,
  prefersActiveReducedMotion,
  resolveNodeDocument,
  resolveNodeWindow
} from "../shared/cross-doc.js";

export type SpringPresetName = "crisp" | "gentle" | "bouncy";

export interface SpringConfig {
  stiffness: number;
  damping: number;
  mass?: number;
}

export interface ResolvedSpringConfig {
  readonly stiffness: number;
  readonly damping: number;
  readonly mass: number;
}

export type SpringConfigInput = SpringPresetName | SpringConfig;

export interface SpringStepState {
  displacement: number;
  velocity: number;
}

export interface SpringLinearSampleOptions {
  samples?: number;
  settleThreshold?: number;
  maxDurationMs?: number;
  precision?: number;
}

export interface SpringLinearSample {
  readonly easing: string;
  readonly durationMs: number;
  readonly points: readonly number[];
}

export interface SpringDriverTargetOptions {
  spring?: SpringConfigInput;
  velocity?: number;
  immediate?: boolean;
}

export interface SpringDriverOptions {
  initial?: number;
  target?: number;
  velocity?: number;
  spring?: SpringConfigInput;
  element?: Node | null;
  window?: Window | null;
  positionEpsilon?: number;
  velocityEpsilon?: number;
  maxDtSec?: number;
  firstFrameMaxDtSec?: number;
  onUpdate: (value: number, velocity: number) => void;
  onComplete?: (value: number) => void;
}

export interface SpringDriver {
  setTarget(target: number, options?: SpringDriverTargetOptions): void;
  snap(value: number): void;
  setVelocity(velocity: number): void;
  getValue(): number;
  getVelocity(): number;
  getTarget(): number;
  isRunning(): boolean;
  cancel(): void;
  destroy(): void;
}

export const SPRING_PRESETS: Readonly<Record<SpringPresetName, ResolvedSpringConfig>> = {
  crisp: { stiffness: 1024, damping: 64, mass: 1 },
  gentle: { stiffness: 400, damping: 40, mass: 1 },
  bouncy: { stiffness: 520, damping: 32, mass: 1 }
};

const DEFAULT_SAMPLES = 24;
const DEFAULT_SETTLE_THRESHOLD = 0.0015;
const DEFAULT_MAX_DURATION_MS = 2000;
const DEFAULT_PRECISION = 4;
const SCAN_STEP_MS = 2;
const QUIET_WINDOW_MS = 30;
const DEFAULT_POSITION_EPSILON = 0.5;
const DEFAULT_VELOCITY_EPSILON = 5;
const DEFAULT_MAX_DT_SEC = 0.05;
const DEFAULT_FIRST_FRAME_MAX_DT_SEC = 1 / 60;

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function matchMediaSafe(win: Window | null | undefined, query: string): boolean {
  try {
    if (!win || win.closed || typeof win.matchMedia !== "function") {
      return false;
    }
    return Boolean(win.matchMedia(query)?.matches);
  } catch {
    return false;
  }
}

export function resolveSpringConfig(input?: SpringConfigInput): ResolvedSpringConfig {
  if (!input) {
    return SPRING_PRESETS.crisp;
  }
  if (typeof input === "string") {
    return SPRING_PRESETS[input];
  }
  const stiffness = Number.isFinite(input.stiffness) ? Math.max(0.01, input.stiffness) : SPRING_PRESETS.crisp.stiffness;
  const damping = Number.isFinite(input.damping) ? Math.max(0.01, input.damping) : SPRING_PRESETS.crisp.damping;
  const rawMass = input.mass ?? 1;
  const mass = Number.isFinite(rawMass) ? Math.max(0.01, rawMass) : 1;
  return { stiffness, damping, mass };
}

export function springFromResponse(
  responseSec: number,
  dampingRatio: number,
  mass = 1
): ResolvedSpringConfig {
  const safeResponse = Number.isFinite(responseSec) ? Math.max(0.02, responseSec) : 0.25;
  const safeZeta = Number.isFinite(dampingRatio) ? Math.max(0.01, dampingRatio) : 1;
  const safeMass = Number.isFinite(mass) ? Math.max(0.01, mass) : 1;
  const omega = (Math.PI * 2) / safeResponse;
  return {
    stiffness: omega * omega * safeMass,
    damping: 2 * safeZeta * omega * safeMass,
    mass: safeMass
  };
}

export function stepSpringAnalytical(
  displacement: number,
  velocity: number,
  config: SpringConfigInput,
  dtSec: number
): SpringStepState {
  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return { displacement, velocity };
  }
  const resolved = resolveSpringConfig(config);
  const omega = Math.sqrt(resolved.stiffness / resolved.mass);
  const zeta = resolved.damping / (2 * Math.sqrt(resolved.stiffness * resolved.mass));

  if (Math.abs(zeta - 1) <= 1e-4) {
    const decay = Math.exp(-omega * dtSec);
    const b = velocity + omega * displacement;
    return {
      displacement: decay * (displacement + b * dtSec),
      velocity: decay * (velocity - omega * b * dtSec)
    };
  }

  if (zeta < 1) {
    const omegaD = omega * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * omega * dtSec);
    const cos = Math.cos(omegaD * dtSec);
    const sin = Math.sin(omegaD * dtSec);
    const b = (velocity + zeta * omega * displacement) / omegaD;
    return {
      displacement: decay * (displacement * cos + b * sin),
      velocity:
        decay *
        ((b * omegaD - displacement * zeta * omega) * cos -
          (displacement * omegaD + b * zeta * omega) * sin)
    };
  }

  const gamma = omega * Math.sqrt(zeta * zeta - 1);
  const r1 = -zeta * omega + gamma;
  const r2 = -zeta * omega - gamma;
  const c1 = (velocity - r2 * displacement) / (r1 - r2);
  const c2 = displacement - c1;
  const e1 = Math.exp(r1 * dtSec);
  const e2 = Math.exp(r2 * dtSec);
  return {
    displacement: c1 * e1 + c2 * e2,
    velocity: c1 * r1 * e1 + c2 * r2 * e2
  };
}

function formatLinearPoint(value: number, precision: number): string {
  const fixed = value.toFixed(precision);
  const trimmed = fixed.replace(/\.?0+$/, "");
  return trimmed === "-0" || trimmed === "" ? "0" : trimmed;
}

export function sampleSpringLinear(
  config: SpringConfigInput = "crisp",
  options: SpringLinearSampleOptions = {}
): SpringLinearSample {
  const resolved = resolveSpringConfig(config);
  const samples = Math.max(2, Math.round(options.samples ?? DEFAULT_SAMPLES));
  const settleThreshold = Math.max(1e-5, options.settleThreshold ?? DEFAULT_SETTLE_THRESHOLD);
  const maxDurationMs = Math.max(60, Math.round(options.maxDurationMs ?? DEFAULT_MAX_DURATION_MS));
  const precision = Math.max(2, Math.min(6, Math.round(options.precision ?? DEFAULT_PRECISION)));

  let settledAtMs = maxDurationMs;
  let quietMs = 0;
  for (let tMs = SCAN_STEP_MS; tMs <= maxDurationMs; tMs += SCAN_STEP_MS) {
    const state = stepSpringAnalytical(-1, 0, resolved, tMs * 0.001);
    if (
      Math.abs(state.displacement) <= settleThreshold &&
      Math.abs(state.velocity) <= settleThreshold * 10
    ) {
      quietMs += SCAN_STEP_MS;
      if (quietMs >= QUIET_WINDOW_MS) {
        settledAtMs = tMs - QUIET_WINDOW_MS + SCAN_STEP_MS;
        break;
      }
    } else {
      quietMs = 0;
    }
  }

  const durationMs = Math.max(60, Math.ceil(settledAtMs / 10) * 10);
  const durationSec = durationMs * 0.001;
  const points: number[] = [];
  const formatted: string[] = [];

  for (let i = 0; i <= samples; i += 1) {
    let val: number;
    if (i === 0) {
      val = 0;
    } else if (i === samples) {
      val = 1;
    } else {
      const tSec = (i / samples) * durationSec;
      const state = stepSpringAnalytical(-1, 0, resolved, tSec);
      val = 1 + state.displacement;
    }
    const text = formatLinearPoint(val, precision);
    points.push(Number(text));
    formatted.push(text);
  }

  return {
    easing: `linear(${formatted.join(", ")})`,
    durationMs,
    points
  };
}

const linearPresetCache: Partial<Record<SpringPresetName, SpringLinearSample>> = {};

export function getSpringLinearPreset(preset: SpringPresetName): SpringLinearSample {
  const cached = linearPresetCache[preset];
  if (cached) {
    return cached;
  }
  const computed = sampleSpringLinear(SPRING_PRESETS[preset]);
  linearPresetCache[preset] = computed;
  return computed;
}

export const SPRING_LINEAR_PRESETS: Readonly<Record<SpringPresetName, SpringLinearSample>> = {
  get crisp(): SpringLinearSample {
    return getSpringLinearPreset("crisp");
  },
  get gentle(): SpringLinearSample {
    return getSpringLinearPreset("gentle");
  },
  get bouncy(): SpringLinearSample {
    return getSpringLinearPreset("bouncy");
  }
};

export function prefersReducedMotion(target?: Node | null): boolean {
  return prefersActiveReducedMotion(target);
}

export function prefersReducedTransparency(target?: Node | null): boolean {
  const win = resolveNodeWindow(target);
  if (matchMediaSafe(win, "(prefers-reduced-transparency: reduce)")) {
    return true;
  }
  const doc = resolveNodeDocument(target);
  if (isElementNode(target)) {
    const scope = target.closest("[data-biliscript-reduce-transparency]");
    if (scope?.getAttribute("data-biliscript-reduce-transparency") === "1") {
      return true;
    }
  }
  if (doc.getElementById("biliscript-reading-view")?.getAttribute("data-biliscript-reduce-transparency") === "1") {
    return true;
  }
  return doc.documentElement?.getAttribute("data-biliscript-reduce-transparency") === "1";
}

export function isForcedColors(target?: Node | null): boolean {
  const win = resolveNodeWindow(target);
  return matchMediaSafe(win, "(forced-colors: active)");
}

export function resolveMotionPalette(target?: Node | null): "flyme" | "editorial" {
  const doc = resolveNodeDocument(target);
  const candidates: Array<Element | null> = [];
  if (isElementNode(target)) {
    candidates.push(target.closest("[data-palette], [data-biliscript-reader-palette]"));
  }
  candidates.push(
    doc.getElementById("biliscript-reading-view"),
    doc.body,
    doc.documentElement
  );
  for (const el of candidates) {
    if (!el) continue;
    const palette =
      el.getAttribute("data-palette") ?? el.getAttribute("data-biliscript-reader-palette");
    if (palette === "editorial") {
      return "editorial";
    }
    if (palette) {
      return "flyme";
    }
  }
  return "flyme";
}

export function isPanelResizing(target?: Node | null): boolean {
  const doc = resolveNodeDocument(target);
  if (doc.documentElement?.getAttribute("data-biliscript-panel-resizing") === "1") {
    return true;
  }
  if (isElementNode(target)) {
    const scope = target.closest("[data-biliscript-script-resizing]");
    if (scope?.getAttribute("data-biliscript-script-resizing") === "1") {
      return true;
    }
  }
  return doc.getElementById("biliscript-reading-view")?.getAttribute("data-biliscript-script-resizing") === "1";
}

export function canUseTransientBlur(target?: Node | null): boolean {
  if (prefersReducedMotion(target)) {
    return false;
  }
  if (isForcedColors(target)) {
    return false;
  }
  if (isPanelResizing(target)) {
    return false;
  }
  return true;
}

export const SCROLL_TOP_ACTIVE_ATTR = "data-scroll-top";
export const SCROLL_TOP_THRESHOLD_PX = 2;

const scrollTopBound = new WeakSet<Element>();

export function syncScrollTopRecedeState(container: unknown): boolean {
  if (
    typeof container !== "object" ||
    container === null ||
    !("scrollTop" in container) ||
    typeof container.scrollTop !== "number" ||
    !("hasAttribute" in container) ||
    typeof container.hasAttribute !== "function" ||
    !("setAttribute" in container) ||
    typeof container.setAttribute !== "function" ||
    !("removeAttribute" in container) ||
    typeof container.removeAttribute !== "function"
  ) {
    return false;
  }
  const active = container.scrollTop > SCROLL_TOP_THRESHOLD_PX;
  if (active !== container.hasAttribute(SCROLL_TOP_ACTIVE_ATTR)) {
    if (active) {
      container.setAttribute(SCROLL_TOP_ACTIVE_ATTR, "1");
    } else {
      container.removeAttribute(SCROLL_TOP_ACTIVE_ATTR);
    }
  }
  return active;
}

export function bindScrollTopRecede(container: Element | null | undefined): void {
  if (!container) {
    return;
  }
  syncScrollTopRecedeState(container);
  if (scrollTopBound.has(container)) {
    return;
  }
  scrollTopBound.add(container);
  container.addEventListener("scroll", () => syncScrollTopRecedeState(container), { passive: true });
}

function isLiveWindow(win: Window | null | undefined): win is Window {
  if (!win) return false;
  try {
    return win.closed !== true && typeof win.requestAnimationFrame === "function";
  } catch {
    return false;
  }
}

function nowFromWindow(win: Window): number {
  try {
    if (typeof win.performance?.now === "function") {
      return win.performance.now();
    }
  } catch {
  }
  return Date.now();
}

export function createSpringDriver(options: SpringDriverOptions): SpringDriver {
  const positionEpsilon = Math.max(1e-5, options.positionEpsilon ?? DEFAULT_POSITION_EPSILON);
  const velocityEpsilon = Math.max(1e-5, options.velocityEpsilon ?? DEFAULT_VELOCITY_EPSILON);
  const maxDtSec = Math.max(0.005, options.maxDtSec ?? DEFAULT_MAX_DT_SEC);
  const firstFrameMaxDtSec = Math.max(0.001, options.firstFrameMaxDtSec ?? DEFAULT_FIRST_FRAME_MAX_DT_SEC);

  let boundWindow = options.window ?? null;
  let boundElement = options.element ?? null;
  let onUpdate: ((value: number, velocity: number) => void) | null = options.onUpdate;
  let onComplete: ((value: number) => void) | null = options.onComplete ?? null;
  let springConfig = resolveSpringConfig(options.spring);
  let value = options.initial ?? 0;
  let target = options.target ?? value;
  let velocity = options.velocity ?? 0;
  let destroyed = false;
  let rafId: number | null = null;
  let rafWin: Window | null = null;
  let stopHostWatch: (() => void) | null = null;
  let lastFrameTime = 0;
  let firstLoopFrame = false;
  let runToken = 0;

  function resolveDriverWindow(): Window | null {
    if (boundWindow) {
      return isLiveWindow(boundWindow) ? boundWindow : null;
    }
    const candidate = resolveNodeWindow(boundElement);
    return isLiveWindow(candidate) ? candidate : null;
  }

  function clearHostWatch(): void {
    if (stopHostWatch) {
      stopHostWatch();
      stopHostWatch = null;
    }
  }

  function ensureHostWatch(): void {
    if (!boundElement || stopHostWatch || destroyed) return;
    stopHostWatch = onActiveHostChange((ctx) => {
      if (destroyed || rafId === null) {
        clearHostWatch();
        return;
      }
      const nextWin = resolveDriverWindow();
      if (rafWin === ctx.win && nextWin === rafWin && isLiveWindow(rafWin)) {
        return;
      }
      settleImmediate(target, true);
    });
  }

  function isDriverReducedMotion(): boolean {
    if (boundWindow && isLiveWindow(boundWindow)) {
      return matchMediaSafe(boundWindow, "(prefers-reduced-motion: reduce)");
    }
    return prefersReducedMotion(boundElement);
  }

  function cancel(): void {
    runToken += 1;
    clearHostWatch();
    if (rafId !== null) {
      const id = rafId;
      const win = rafWin;
      rafId = null;
      rafWin = null;
      try {
        win?.cancelAnimationFrame(id);
      } catch {
      }
    }
    lastFrameTime = 0;
    firstLoopFrame = false;
  }

  function settleImmediate(nextValue: number, notifyComplete: boolean): void {
    cancel();
    value = nextValue;
    target = nextValue;
    velocity = 0;
    onUpdate?.(value, 0);
    if (notifyComplete && !destroyed) {
      onComplete?.(value);
    }
  }

  function isSettled(): boolean {
    return Math.abs(target - value) <= positionEpsilon && Math.abs(velocity) <= velocityEpsilon;
  }

  function scheduleNextFrame(token: number): void {
    if (destroyed || token !== runToken) return;
    const win = resolveDriverWindow();
    if (!win) {
      settleImmediate(target, true);
      return;
    }
    if (rafId !== null && (!isLiveWindow(rafWin) || rafWin !== win)) {
      cancel();
      if (destroyed) return;
      startLoop();
      return;
    }
    ensureHostWatch();
    rafWin = win;
    try {
      rafId = win.requestAnimationFrame((now: number) => {
        rafId = null;
        rafWin = null;
        if (destroyed || token !== runToken) {
          clearHostWatch();
          return;
        }
        const currentWin = resolveDriverWindow();
        if (!currentWin || currentWin !== win) {
          settleImmediate(target, true);
          return;
        }

        const rawDt = (now - lastFrameTime) * 0.001;
        const dtSec = firstLoopFrame
          ? clamp(rawDt, 0.001, firstFrameMaxDtSec)
          : clamp(rawDt, 0.001, maxDtSec);
        firstLoopFrame = false;
        lastFrameTime = now;

        const stepped = stepSpringAnalytical(value - target, velocity, springConfig, dtSec);
        value = target + stepped.displacement;
        velocity = stepped.velocity;

        if (isSettled()) {
          clearHostWatch();
          value = target;
          velocity = 0;
          onUpdate?.(value, 0);
          if (!destroyed && token === runToken) {
            onComplete?.(value);
          }
          return;
        }

        onUpdate?.(value, velocity);
        if (!destroyed && token === runToken && rafId === null) {
          scheduleNextFrame(token);
        }
      });
    } catch {
      rafId = null;
      rafWin = null;
      settleImmediate(target, true);
    }
  }

  function startLoop(): void {
    if (destroyed) return;
    const win = resolveDriverWindow();
    if (!win) {
      settleImmediate(target, true);
      return;
    }
    if (rafId !== null) {
      if (rafWin === win && isLiveWindow(rafWin)) {
        return;
      }
      cancel();
      if (destroyed) return;
    }
    const token = runToken;
    lastFrameTime = nowFromWindow(win);
    firstLoopFrame = true;
    scheduleNextFrame(token);
  }

  return {
    setTarget(nextTarget: number, targetOptions?: SpringDriverTargetOptions): void {
      if (destroyed) return;
      if (targetOptions?.spring !== undefined) {
        springConfig = resolveSpringConfig(targetOptions.spring);
      }
      if (targetOptions?.velocity !== undefined && Number.isFinite(targetOptions.velocity)) {
        velocity = targetOptions.velocity;
      }
      target = nextTarget;

      if (rafId !== null) {
        const currentWin = resolveDriverWindow();
        if (!isLiveWindow(rafWin) || !currentWin || rafWin !== currentWin) {
          cancel();
        }
      }

      if (targetOptions?.immediate || isDriverReducedMotion()) {
        settleImmediate(target, true);
        return;
      }

      if (isSettled()) {
        settleImmediate(target, true);
        return;
      }

      startLoop();
    },
    snap(nextValue: number): void {
      if (destroyed) return;
      settleImmediate(nextValue, false);
    },
    setVelocity(nextVelocity: number): void {
      if (destroyed || !Number.isFinite(nextVelocity)) return;
      velocity = nextVelocity;
    },
    getValue(): number {
      return value;
    },
    getVelocity(): number {
      return velocity;
    },
    getTarget(): number {
      return target;
    },
    isRunning(): boolean {
      return rafId !== null && isLiveWindow(rafWin);
    },
    cancel,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      cancel();
      boundWindow = null;
      boundElement = null;
      onUpdate = null;
      onComplete = null;
    }
  };
}
