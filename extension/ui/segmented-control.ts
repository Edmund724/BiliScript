import { isElementNode, resolveNodeDocument, resolveNodeWindow } from "../shared/cross-doc.js";
import {
  createSegmentedGlassRenderer,
  type SegmentedGlassRenderer,
  type SegmentedGlassScene,
  type SegmentedGlassTabSpec
} from "./segmented-glass-gl.js";

export type SegmentedSelectSource = "click" | "drag" | "keyboard";

export interface SegmentedSelectEvent {
  moveFocus: boolean;
  source: SegmentedSelectSource;
}

export interface SegmentedControlOptions {
  tablist: HTMLElement;
  getTabs: () => HTMLButtonElement[];
  getActiveIndex: () => number;
  onSelect: (index: number, event: SegmentedSelectEvent) => void;
  enableKeyboard?: boolean;
}

export interface SegmentedControlHandle {
  sync(options?: { animate?: boolean }): void;
  destroy(): void;
}

interface SlotMetrics {
  trackWidth: number;
  trackHeight: number;
  scaleX: number;
  borderLeft: number;
  borderTop: number;
  padY: number;
  slotLefts: number[];
  slotWidths: number[];
  slotCenters: number[];
  slotCenterYs: number[];
  slotHeight: number;
  tabs: HTMLButtonElement[];
}

interface VelocitySample {
  x: number;
  t: number;
}

const DRAG_THRESHOLD_PX = 6;
const CLICK_DURATION_SEC = 0.24;
const CLICK_DAMPING_RATIO = 1.0;
const DRAG_DAMPING_RATIO = 0.82;
const SPRING_RESPONSE_SEC = 0.27;
const FIRST_FRAME_MAX_DT = 1 / 60;
const PROJECTION_DECEL = 0.992;
const POSITION_EPSILON = 0.45;
const VELOCITY_EPSILON = 6.0;
const PRESS_EPSILON = 0.015;
const VELOCITY_WINDOW_MS = 85;
const LIGHT_FALLBACK_BACKDROP = "rgb(248, 251, 255)";
const DARK_FALLBACK_BACKDROP = "rgb(22, 29, 41)";

const attachedControls = new WeakMap<HTMLElement, SegmentedControlHandle>();

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
}

function evaluateClickEase(progress: number): number {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  let u = progress;
  for (let i = 0; i < 6; i += 1) {
    const x = ((1.96 * u - 1.92) * u + 0.96) * u - progress;
    const dx = (5.88 * u - 3.84) * u + 0.96;
    u = clamp(u - x / dx, 0, 1);
  }
  return ((0.16 * u - 1.32) * u + 2.16) * u;
}

function stepSpring(
  disp: number,
  vel: number,
  omega: number,
  dampingRatio: number,
  dt: number
): { disp: number; vel: number } {
  const zeta = Math.max(0.01, dampingRatio);
  if (Math.abs(zeta - 1) <= 1e-4) {
    const decay = Math.exp(-omega * dt);
    const b = vel + omega * disp;
    return {
      disp: decay * (disp + b * dt),
      vel: decay * (vel - omega * b * dt)
    };
  }
  if (zeta < 1) {
    const omegaD = omega * Math.sqrt(1 - zeta * zeta);
    const decay = Math.exp(-zeta * omega * dt);
    const cos = Math.cos(omegaD * dt);
    const sin = Math.sin(omegaD * dt);
    const b = (vel + zeta * omega * disp) / omegaD;
    return {
      disp: decay * (disp * cos + b * sin),
      vel: decay * ((b * omegaD - disp * zeta * omega) * cos - (disp * omegaD + b * zeta * omega) * sin)
    };
  }
  const gamma = omega * Math.sqrt(zeta * zeta - 1);
  const r1 = -zeta * omega + gamma;
  const r2 = -zeta * omega - gamma;
  const c1 = (vel - r2 * disp) / (r1 - r2);
  const c2 = disp - c1;
  const e1 = Math.exp(r1 * dt);
  const e2 = Math.exp(r2 * dt);
  return {
    disp: c1 * e1 + c2 * e2,
    vel: c1 * r1 * e1 + c2 * r2 * e2
  };
}

function hasSameMetricsLayout(prev: SlotMetrics | null, next: SlotMetrics): boolean {
  if (!prev) return false;
  if (
    Math.abs(prev.trackWidth - next.trackWidth) > 0.25 ||
    Math.abs(prev.trackHeight - next.trackHeight) > 0.25 ||
    Math.abs(prev.borderLeft - next.borderLeft) > 0.25 ||
    Math.abs(prev.borderTop - next.borderTop) > 0.25 ||
    prev.tabs.length !== next.tabs.length
  ) {
    return false;
  }
  for (let i = 0; i < next.tabs.length; i += 1) {
    if (
      Math.abs((prev.slotCenters[i] ?? 0) - (next.slotCenters[i] ?? 0)) > 0.25 ||
      Math.abs((prev.slotCenterYs[i] ?? 0) - (next.slotCenterYs[i] ?? 0)) > 0.25 ||
      Math.abs((prev.slotWidths[i] ?? 0) - (next.slotWidths[i] ?? 0)) > 0.25 ||
      (prev.tabs[i]?.textContent ?? "").trim() !== (next.tabs[i]?.textContent ?? "").trim()
    ) {
      return false;
    }
  }
  return true;
}

function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  const dim = Math.max(12, dimension);
  return (overshoot * dim * constant) / (dim + constant * Math.abs(overshoot));
}

function projectMomentum(velocityPxPerSec: number, decelerationRate = PROJECTION_DECEL): number {
  return ((velocityPxPerSec / 1000) * decelerationRate) / (1 - decelerationRate);
}

function matchMediaSafe(win: Window, query: string): boolean {
  try {
    return Boolean(win.matchMedia?.(query)?.matches);
  } catch {
    return false;
  }
}

function isOpaqueCssColor(color: string | null | undefined): boolean {
  if (!color) return false;
  const trimmed = color.trim().toLowerCase();
  if (!trimmed || trimmed === "transparent") return false;
  if (trimmed === "rgba(0, 0, 0, 0)") return false;
  const rgbaMatch = trimmed.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)$/);
  if (rgbaMatch && Number(rgbaMatch[1]) < 0.75) return false;
  return true;
}

function resolvePaletteAndTheme(tablist: HTMLElement): { palette: string; dark: boolean } {
  const scopeRoot =
    tablist.closest<HTMLElement>("[data-palette], [data-theme]") ??
    tablist.ownerDocument.getElementById("biliscript-reading-view") ??
    tablist.ownerDocument.documentElement;
  const palette =
    scopeRoot?.getAttribute("data-palette") ??
    scopeRoot?.getAttribute("data-biliscript-reader-palette") ??
    "flyme";
  const theme =
    scopeRoot?.getAttribute("data-theme") ??
    scopeRoot?.getAttribute("data-biliscript-reader-theme") ??
    "light";
  return { palette, dark: theme === "dark" };
}

function resolveBackdropColor(tablist: HTMLElement, win: Window, dark: boolean): string {
  let cursor: HTMLElement | null = tablist.parentElement;
  let hops = 0;
  while (cursor && hops < 6) {
    try {
      const bg = win.getComputedStyle(cursor).backgroundColor;
      if (isOpaqueCssColor(bg)) {
        return bg;
      }
    } catch {
      break;
    }
    if (cursor.id === "biliscript-reading-view") break;
    cursor = cursor.parentElement;
    hops += 1;
  }
  return dark ? DARK_FALLBACK_BACKDROP : LIGHT_FALLBACK_BACKDROP;
}

export function attachSegmentedControl(options: SegmentedControlOptions): SegmentedControlHandle {
  const { tablist, getTabs, getActiveIndex, onSelect, enableKeyboard = true } = options;

  attachedControls.get(tablist)?.destroy();

  const doc = resolveNodeDocument(tablist);
  const win = resolveNodeWindow(tablist);

  tablist.setAttribute("data-segmented-control", "1");

  let indicator = tablist.querySelector<HTMLElement>(":scope > .biliscript-seg-indicator");
  if (!indicator) {
    indicator = doc.createElement("span");
    indicator.className = "biliscript-seg-indicator";
    indicator.setAttribute("aria-hidden", "true");
    tablist.prepend(indicator);
  }

  let canvas: HTMLCanvasElement | null = null;
  let glRenderer: SegmentedGlassRenderer | null = null;
  let glDisabled = false;
  let glActive = false;
  let glSceneDirty = true;

  let destroyed = false;
  let rafId: number | null = null;
  let lastFrameTime = 0;
  let firstLoopFrame = false;
  let initializedPosition = false;
  let dragMovedSinceLastFrame = false;

  let metrics: SlotMetrics | null = null;
  let currentX = 0;
  let currentW = 0;
  let velocityX = 0;
  let renderVelNorm = 0;
  let targetX = 0;
  let targetW = 0;
  let dragTargetX = 0;
  let activeDamping = CLICK_DAMPING_RATIO;
  let motionMode: "click" | "drag" = "click";
  let clickTweenActive = false;
  let clickStartX = 0;
  let clickStartW = 0;
  let clickElapsedSec = 0;

  let press = 0;
  let pressTarget = 0;

  let pointerDown = false;
  let activePointerId: number | null = null;
  let dragging = false;
  let startClientX = 0;
  let grabOffsetX = 0;
  let suppressClickUntil = 0;
  let velocitySamples: VelocitySample[] = [];
  let previewIndex: number | null = null;

  function prefersReducedMotion(): boolean {
    return matchMediaSafe(win, "(prefers-reduced-motion: reduce)");
  }

  function prefersReducedTransparency(): boolean {
    if (matchMediaSafe(win, "(prefers-reduced-transparency: reduce)")) return true;
    const scope =
      tablist.closest<HTMLElement>("[data-biliscript-reduce-transparency]") ??
      doc.getElementById("biliscript-reading-view");
    return scope?.getAttribute("data-biliscript-reduce-transparency") === "1";
  }

  function isForcedColors(): boolean {
    return matchMediaSafe(win, "(forced-colors: active)");
  }

  function canUseWebGL(): boolean {
    if (destroyed || glDisabled) return false;
    if (prefersReducedMotion() || prefersReducedTransparency() || isForcedColors()) return false;
    const { palette } = resolvePaletteAndTheme(tablist);
    if (palette === "editorial") return false;
    return Boolean(metrics && metrics.trackWidth > 0 && metrics.trackHeight > 0);
  }

  function ensureGlRenderer(): SegmentedGlassRenderer | null {
    if (!canUseWebGL()) return null;
    if (glRenderer?.supported) return glRenderer;
    if (glRenderer) {
      glRenderer.destroy();
      glRenderer = null;
    }
    if (!canvas) {
      canvas = doc.createElement("canvas");
      canvas.className = "biliscript-seg-glass";
      canvas.setAttribute("aria-hidden", "true");
      tablist.appendChild(canvas);
    }
    const created = createSegmentedGlassRenderer(canvas, win, {
      onContextLost: () => {
        glDisabled = true;
        setGlActive(false);
        if (!destroyed && metrics) {
          applyVisualFrame(metrics);
        }
      }
    });
    if (!created.supported) {
      created.destroy();
      canvas.remove();
      canvas = null;
      glDisabled = true;
      return null;
    }
    glRenderer = created;
    return glRenderer;
  }

  function releaseGlRenderer(): void {
    setGlActive(false);
    if (glRenderer) {
      glRenderer.destroy();
      glRenderer = null;
    }
    if (canvas) {
      canvas.remove();
      canvas = null;
    }
  }

  function setGlActive(next: boolean): void {
    if (glActive === next) return;
    glActive = next;
    if (next) {
      tablist.setAttribute("data-seg-gl-active", "1");
    } else {
      tablist.removeAttribute("data-seg-gl-active");
      glRenderer?.clear();
    }
  }

  function getVisibleTabs(): HTMLButtonElement[] {
    return getTabs().filter((tab) => !tab.hidden);
  }

  function measure(): SlotMetrics | null {
    const tabs = getVisibleTabs();
    if (tabs.length === 0) return null;
    const trackRect = tablist.getBoundingClientRect();
    if (trackRect.width <= 0 || trackRect.height <= 0) return null;

    const rawScaleX = tablist.offsetWidth > 0 ? trackRect.width / tablist.offsetWidth : 1;
    const rawScaleY = tablist.offsetHeight > 0 ? trackRect.height / tablist.offsetHeight : 1;
    const scaleX = rawScaleX > 0.05 ? rawScaleX : 1;
    const scaleY = rawScaleY > 0.05 ? rawScaleY : 1;
    const trackWidth = trackRect.width / scaleX;
    const trackHeight = trackRect.height / scaleY;

    const slotLefts: number[] = [];
    const slotWidths: number[] = [];
    const slotCenters: number[] = [];
    const slotCenterYs: number[] = [];
    let slotHeight = 0;
    let padY = 4;

    for (let i = 0; i < tabs.length; i += 1) {
      const tab = tabs[i];
      if (!tab) return null;
      const rect = tab.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return null;
      const left = (rect.left - trackRect.left) / scaleX;
      const width = rect.width / scaleX;
      const top = (rect.top - trackRect.top) / scaleY;
      const height = rect.height / scaleY;
      slotLefts.push(left);
      slotWidths.push(width);
      slotCenters.push(left + width * 0.5);
      slotCenterYs.push(top + height * 0.5);
      if (i === 0) {
        slotHeight = height;
        padY = Math.max(0, top);
      }
    }

    return {
      trackWidth,
      trackHeight,
      scaleX,
      borderLeft: tablist.clientLeft || 0,
      borderTop: tablist.clientTop || 0,
      padY,
      slotLefts,
      slotWidths,
      slotCenters,
      slotCenterYs,
      slotHeight,
      tabs
    };
  }

  function resolveClampedActiveIndex(count: number): number {
    if (count <= 0) return 0;
    return clamp(getActiveIndex(), 0, count - 1);
  }

  function setPreviewIndex(next: number | null): void {
    if (previewIndex === next) return;
    previewIndex = next;
    if (next === null) {
      tablist.removeAttribute("data-seg-preview-index");
    } else {
      tablist.setAttribute("data-seg-preview-index", String(next));
    }
    const tabs = getVisibleTabs();
    tabs.forEach((tab, idx) => {
      tab.classList.toggle("is-seg-preview", next !== null && idx === next);
    });
  }

  function buildGlScene(m: SlotMetrics): SegmentedGlassScene {
    const { dark } = resolvePaletteAndTheme(tablist);
    const trackStyle = win.getComputedStyle(tablist);
    const activeTab = m.tabs[resolveClampedActiveIndex(m.tabs.length)] ?? m.tabs[0];
    if (!activeTab) {
      return {
        trackWidth: m.trackWidth,
        trackHeight: m.trackHeight,
        trackRadius: m.trackHeight * 0.5,
        borderLeft: m.borderLeft,
        borderTop: m.borderTop,
        fontSizePx: 14,
        dark,
        font: "600 14px sans-serif",
        textColor: dark ? "rgb(234, 236, 239)" : "rgb(11, 12, 16)",
        trackFill: dark ? "rgba(255, 255, 255, 0.06)" : "rgba(15, 23, 42, 0.045)",
        trackStroke: dark ? "rgba(255, 255, 255, 0.09)" : "rgba(15, 23, 42, 0.07)",
        backdropColor: resolveBackdropColor(tablist, win, dark),
        tabs: []
      };
    }
    const tabStyle = win.getComputedStyle(activeTab);
    const readingRoot = tablist.closest<HTMLElement>("#biliscript-reading-view");
    const rootColor = readingRoot ? win.getComputedStyle(readingRoot).color : "";

    const fontWeight = tabStyle.fontWeight || "600";
    const fontSize = tabStyle.fontSize || "14px";
    const parsedFontSize = parseFloat(fontSize);
    const fontSizePx = Number.isFinite(parsedFontSize) && parsedFontSize > 0 ? parsedFontSize : 14;
    const fontFamily = tabStyle.fontFamily || "sans-serif";
    const textColor =
      rootColor ||
      tabStyle.color ||
      (dark ? "rgb(234, 236, 239)" : "rgb(11, 12, 16)");
    const trackFill =
      trackStyle.backgroundColor && trackStyle.backgroundColor !== "rgba(0, 0, 0, 0)"
        ? trackStyle.backgroundColor
        : dark
          ? "rgba(255, 255, 255, 0.06)"
          : "rgba(15, 23, 42, 0.045)";
    const trackStroke =
      trackStyle.borderTopColor && trackStyle.borderTopWidth !== "0px"
        ? trackStyle.borderTopColor
        : dark
          ? "rgba(255, 255, 255, 0.09)"
          : "rgba(15, 23, 42, 0.07)";
    const parsedRadius = parseFloat(trackStyle.borderTopLeftRadius);
    const trackRadius = Number.isFinite(parsedRadius) && parsedRadius > 0
      ? Math.min(parsedRadius, m.trackHeight * 0.5)
      : m.trackHeight * 0.5;

    const tabsSpec: SegmentedGlassTabSpec[] = m.tabs.map((tab, i) => ({
      centerX: m.slotCenters[i] ?? 0,
      centerY: m.slotCenterYs[i] ?? m.trackHeight * 0.5,
      width: m.slotWidths[i] ?? 0,
      height: m.slotHeight,
      label: (tab.textContent ?? "").trim()
    }));

    return {
      trackWidth: m.trackWidth,
      trackHeight: m.trackHeight,
      trackRadius,
      borderLeft: m.borderLeft,
      borderTop: m.borderTop,
      fontSizePx,
      dark,
      font: `${fontWeight} ${fontSize} ${fontFamily}`,
      textColor,
      trackFill,
      trackStroke,
      backdropColor: resolveBackdropColor(tablist, win, dark),
      tabs: tabsSpec
    };
  }

  function applyVisualFrame(m: SlotMetrics): void {
    const vNorm = clamp(renderVelNorm, -1, 1);
    const absV = Math.abs(vNorm);
    const reduced = prefersReducedMotion();
    const isDragMotion = motionMode === "drag";
    const stretchX = reduced ? 1 : 1 + (isDragMotion ? 0.20 * absV : 0) + 0.025 * press;
    const stretchY = reduced ? 1 : 1 - (isDragMotion ? 0.05 * absV : 0) - 0.03 * press;

    if (canUseWebGL()) {
      const renderer = ensureGlRenderer();
      if (renderer) {
        let ready = !glSceneDirty;
        if (glSceneDirty) {
          const scene = buildGlScene(m);
          ready = renderer.syncBackdrop(scene);
          if (ready) {
            glSceneDirty = false;
          }
        }
        if (ready) {
          const baseHalfW = currentW * 0.5 + Math.min(2.0, Math.max(0, m.padY * 0.5));
          const baseHalfH = Math.max(4, m.trackHeight * 0.5 - 1.0);
          const ok = renderer.render({
            centerX: currentX,
            centerY: m.slotCenterYs[0] ?? m.trackHeight * 0.5,
            halfWidth: Math.max(4, baseHalfW * stretchX),
            halfHeight: Math.max(4, baseHalfH * stretchY),
            velocityNorm: isDragMotion ? vNorm : 0,
            pressAmount: press
          });
          if (ok) {
            setGlActive(true);
            return;
          }
        }
      }
    }

    const left = currentX - currentW * 0.5;
    if (indicator) {
      indicator.style.width = `${currentW}px`;
      indicator.style.transform = `translate3d(${left.toFixed(2)}px, 0, 0) scaleX(${stretchX.toFixed(4)}) scaleY(${stretchY.toFixed(4)})`;
    }
    setGlActive(false);
  }

  function stopLoop(): void {
    if (rafId !== null) {
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
      }
      rafId = null;
    }
    lastFrameTime = 0;
    firstLoopFrame = false;
  }

  function startLoop(): void {
    if (destroyed || rafId !== null) return;
    lastFrameTime = win.performance?.now() ?? Date.now();
    firstLoopFrame = true;
    rafId = win.requestAnimationFrame(step);
  }

  function step(now: number): void {
    rafId = null;
    if (destroyed) return;

    const rawDt = (now - lastFrameTime) * 0.001;
    const dt = firstLoopFrame
      ? clamp(rawDt, 0.001, FIRST_FRAME_MAX_DT)
      : clamp(rawDt, 0.001, 0.05);
    firstLoopFrame = false;
    lastFrameTime = now;

    const m = metrics ?? measure();
    if (!m) {
      setGlActive(false);
      return;
    }
    metrics = m;

    const pressRate = 1 - Math.exp(-20 * dt);
    press += (pressTarget - press) * pressRate;
    if (Math.abs(press - pressTarget) < 0.002) {
      press = pressTarget;
    }

    if (!dragging) {
      if (clickTweenActive) {
        clickElapsedSec += dt;
        const progress = clamp(clickElapsedSec / CLICK_DURATION_SEC, 0, 1);
        const eased = evaluateClickEase(progress);
        const prevX = currentX;
        currentX = clickStartX + (targetX - clickStartX) * eased;
        currentW = clickStartW + (targetW - clickStartW) * eased;
        if (progress >= 1) {
          clickTweenActive = false;
          currentX = targetX;
          currentW = targetW;
          velocityX = 0;
          renderVelNorm = 0;
        } else {
          velocityX = (currentX - prevX) / Math.max(dt, 0.004);
        }
      } else {
        const omega = (Math.PI * 2) / SPRING_RESPONSE_SEC;
        const next = stepSpring(currentX - targetX, velocityX, omega, activeDamping, dt);
        currentX = targetX + next.disp;
        velocityX = next.vel;

        const widthLerp = 1 - Math.exp(-18 * dt);
        currentW += (targetW - currentW) * widthLerp;
      }
    } else {
      clickTweenActive = false;
      const prevX = currentX;
      const follow = 1 - Math.exp(-22 * dt);
      currentX += (dragTargetX - currentX) * follow;
      if (Math.abs(dragTargetX - currentX) < 0.15) {
        currentX = dragTargetX;
      }
      velocityX = clamp((currentX - prevX) / Math.max(dt, 0.004), -2400, 2400);
      if (!dragMovedSinceLastFrame && Math.abs(dragTargetX - currentX) < 0.2) {
        velocityX *= Math.exp(-24 * dt);
        if (Math.abs(velocityX) < VELOCITY_EPSILON) {
          velocityX = 0;
        }
      }
      const widthLerp = 1 - Math.exp(-18 * dt);
      currentW += (targetW - currentW) * widthLerp;
    }
    dragMovedSinceLastFrame = false;

    const targetVelNorm = motionMode === "drag"
      ? clamp(velocityX / Math.max(m.trackWidth * 2.1, 320), -1, 1)
      : 0;
    const velLerp = 1 - Math.exp(-24 * dt);
    renderVelNorm += (targetVelNorm - renderVelNorm) * velLerp;
    if (Math.abs(renderVelNorm) < 0.004 && Math.abs(targetVelNorm) < 0.004) {
      renderVelNorm = 0;
    }

    const posDone = !dragging && !clickTweenActive && Math.abs(targetX - currentX) < POSITION_EPSILON;
    const dragFollowDone = dragging && Math.abs(dragTargetX - currentX) < POSITION_EPSILON;
    const velDone = !clickTweenActive && Math.abs(velocityX) < VELOCITY_EPSILON && Math.abs(renderVelNorm) < 0.005;
    const widthDone = !clickTweenActive && Math.abs(targetW - currentW) < 0.25;
    const pressSettled = Math.abs(press - pressTarget) < PRESS_EPSILON;
    const pressDone = !pointerDown && pressSettled && press < PRESS_EPSILON;

    if (posDone && velDone && widthDone && pressDone) {
      currentX = targetX;
      currentW = targetW;
      velocityX = 0;
      renderVelNorm = 0;
      press = 0;
      applyVisualFrame(m);
      return;
    }

    applyVisualFrame(m);

    if ((dragging ? dragFollowDone : posDone) && velDone && widthDone && pressSettled) {
      return;
    }

    rafId = win.requestAnimationFrame(step);
  }

  function snapToActive(animate: boolean): void {
    const visibleTabs = getVisibleTabs();
    const count = visibleTabs.length;
    const activeIndex = resolveClampedActiveIndex(count);
    tablist.setAttribute("data-segment-count", String(count));
    tablist.setAttribute("data-active-index", String(activeIndex));

    const prevMetrics = metrics;
    const m = measure();
    metrics = m;
    if (!m) {
      glSceneDirty = true;
      if (indicator) {
        indicator.style.width = "";
        indicator.style.transform = "";
      }
      setGlActive(false);
      return;
    }
    if (!hasSameMetricsLayout(prevMetrics, m)) {
      glSceneDirty = true;
    }

    const nextX = m.slotCenters[activeIndex];
    const nextW = m.slotWidths[activeIndex];
    if (nextX === undefined || nextW === undefined) return;
    targetX = nextX;
    targetW = nextW;

    const shouldAnimate =
      animate &&
      initializedPosition &&
      !prefersReducedMotion() &&
      (Math.abs(nextX - currentX) > POSITION_EPSILON || Math.abs(nextW - currentW) > 0.5 || Math.abs(velocityX) > VELOCITY_EPSILON);

    if (!shouldAnimate) {
      stopLoop();
      clickTweenActive = false;
      currentX = nextX;
      currentW = nextW;
      dragTargetX = nextX;
      velocityX = 0;
      renderVelNorm = 0;
      press = 0;
      pressTarget = 0;
      motionMode = "click";
      initializedPosition = true;
      applyVisualFrame(m);
      return;
    }

    initializedPosition = true;
    motionMode = "click";
    activeDamping = CLICK_DAMPING_RATIO;
    clickTweenActive = true;
    clickStartX = currentX;
    clickStartW = currentW;
    clickElapsedSec = 0;
    velocityX = 0;
    renderVelNorm = 0;
    startLoop();
  }

  function findNearestIndex(m: SlotMetrics, x: number): number {
    let bestIndex = 0;
    let bestDist = Infinity;
    for (let i = 0; i < m.slotCenters.length; i += 1) {
      const center = m.slotCenters[i];
      if (center === undefined) continue;
      const dist = Math.abs(x - center);
      if (dist < bestDist) {
        bestDist = dist;
        bestIndex = i;
      }
    }
    return bestIndex;
  }

  function pushVelocitySample(x: number, t: number): void {
    velocitySamples.push({ x, t });
    const cutoff = t - VELOCITY_WINDOW_MS;
    while (velocitySamples.length > 2) {
      const head = velocitySamples[0];
      if (!head || head.t >= cutoff) break;
      velocitySamples.shift();
    }
  }

  function computeReleaseVelocity(): number {
    const first = velocitySamples[0];
    const last = velocitySamples[velocitySamples.length - 1];
    if (!first || !last || velocitySamples.length < 2) return 0;
    const dtSec = (last.t - first.t) * 0.001;
    if (dtSec <= 0.004) return 0;
    return clamp((last.x - first.x) / dtSec, -2600, 2600);
  }

  function handlePointerDown(event: PointerEvent): void {
    if (destroyed || event.button !== 0) return;
    if (!isElementNode(event.target)) return;
    const hitTab = event.target.closest<HTMLButtonElement>('[role="tab"]');
    if (!hitTab || !tablist.contains(hitTab)) return;

    const m = measure();
    metrics = m;
    if (!m || m.tabs.length <= 1) return;

    if (!initializedPosition) {
      const activeIdx = resolveClampedActiveIndex(m.tabs.length);
      const initCenter = m.slotCenters[activeIdx];
      const initWidth = m.slotWidths[activeIdx];
      if (initCenter === undefined || initWidth === undefined) return;
      currentX = initCenter;
      currentW = initWidth;
      targetX = currentX;
      targetW = currentW;
      initializedPosition = true;
    }

    const trackRect = tablist.getBoundingClientRect();
    const localX = (event.clientX - trackRect.left) / m.scaleX;

    pointerDown = true;
    activePointerId = event.pointerId;
    dragging = false;
    startClientX = event.clientX;
    velocitySamples = [];

    const onPill = Math.abs(localX - currentX) <= currentW * 0.55;
    grabOffsetX = onPill ? localX - currentX : 0;
    dragTargetX = currentX;

    if (onPill && !prefersReducedMotion()) {
      pressTarget = 1;
      startLoop();
    }
  }

  function handlePointerMove(event: PointerEvent): void {
    if (!pointerDown || event.pointerId !== activePointerId) return;
    const m = metrics ?? measure();
    if (!m || m.tabs.length <= 1) return;
    metrics = m;

    const deltaX = event.clientX - startClientX;
    if (!dragging) {
      if (Math.abs(deltaX) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      clickTweenActive = false;
      motionMode = "drag";
      pressTarget = 1;
      tablist.setAttribute("data-seg-dragging", "1");
      try {
        tablist.setPointerCapture(event.pointerId);
      } catch {
      }
    }

    const trackRect = tablist.getBoundingClientRect();
    const rawCenterX = (event.clientX - trackRect.left) / m.scaleX - grabOffsetX;
    const minCenter = m.slotCenters[0];
    const maxCenter = m.slotCenters[m.slotCenters.length - 1];
    const firstWidth = m.slotWidths[0];
    const lastWidth = m.slotWidths[m.slotWidths.length - 1];
    if (
      minCenter === undefined ||
      maxCenter === undefined ||
      firstWidth === undefined ||
      lastWidth === undefined
    ) {
      return;
    }

    let nextX = rawCenterX;
    if (rawCenterX < minCenter) {
      nextX = minCenter - rubberband(minCenter - rawCenterX, firstWidth * 0.65);
    } else if (rawCenterX > maxCenter) {
      nextX = maxCenter + rubberband(rawCenterX - maxCenter, lastWidth * 0.65);
    }

    const now = win.performance?.now() ?? Date.now();
    dragTargetX = nextX;
    dragMovedSinceLastFrame = true;
    pushVelocitySample(nextX, now);

    const nearest = findNearestIndex(m, clamp(nextX, minCenter, maxCenter));
    const nearestWidth = m.slotWidths[nearest];
    if (nearestWidth !== undefined) {
      targetW = nearestWidth;
    }
    setPreviewIndex(nearest);

    if (prefersReducedMotion()) {
      currentX = nextX;
      if (nearestWidth !== undefined) {
        currentW = nearestWidth;
      }
      renderVelNorm = 0;
      applyVisualFrame(m);
    } else {
      startLoop();
    }
  }

  function finishPointer(event: PointerEvent, cancelled: boolean): void {
    if (!pointerDown || event.pointerId !== activePointerId) return;
    const wasDragging = dragging;
    pointerDown = false;
    dragging = false;
    activePointerId = null;
    pressTarget = 0;
    tablist.removeAttribute("data-seg-dragging");
    setPreviewIndex(null);

    try {
      if (tablist.hasPointerCapture?.(event.pointerId)) {
        tablist.releasePointerCapture(event.pointerId);
      }
    } catch {
    }

    const m = metrics ?? measure();
    if (!wasDragging || !m || m.tabs.length === 0) {
      if (!prefersReducedMotion() && m && press > PRESS_EPSILON) {
        startLoop();
      }
      return;
    }

    const now = win.performance?.now() ?? Date.now();
    suppressClickUntil = now + 260;

    const releaseVx = cancelled ? 0 : computeReleaseVelocity();
    const minCenter = m.slotCenters[0];
    const maxCenter = m.slotCenters[m.slotCenters.length - 1];
    const currentActive = resolveClampedActiveIndex(m.tabs.length);
    const activeCenter = m.slotCenters[currentActive];
    if (minCenter === undefined || maxCenter === undefined || activeCenter === undefined) {
      return;
    }
    const projectedX = cancelled
      ? activeCenter
      : clamp(dragTargetX + projectMomentum(releaseVx), minCenter, maxCenter);
    const nextIndex = findNearestIndex(m, projectedX);

    if (!cancelled && nextIndex !== currentActive) {
      onSelect(nextIndex, { moveFocus: false, source: "drag" });
    }

    const nextCenter = m.slotCenters[nextIndex];
    const nextWidth = m.slotWidths[nextIndex];
    if (nextCenter === undefined || nextWidth === undefined) return;

    clickTweenActive = false;
    motionMode = "drag";
    activeDamping = DRAG_DAMPING_RATIO;
    velocityX = releaseVx;
    targetX = nextCenter;
    targetW = nextWidth;

    if (prefersReducedMotion()) {
      currentX = targetX;
      currentW = targetW;
      velocityX = 0;
      renderVelNorm = 0;
      press = 0;
      applyVisualFrame(m);
    } else {
      startLoop();
    }
  }

  function handlePointerUp(event: PointerEvent): void {
    finishPointer(event, false);
  }

  function handlePointerCancel(event: PointerEvent): void {
    finishPointer(event, true);
  }

  function handleClickCapture(event: MouseEvent): void {
    const now = win.performance?.now() ?? Date.now();
    if (now < suppressClickUntil) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClickUntil = 0;
    }
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (!enableKeyboard || destroyed) return;
    const key = event.key;
    if (key !== "ArrowRight" && key !== "ArrowLeft" && key !== "Home" && key !== "End") {
      return;
    }
    const tabs = getVisibleTabs();
    if (tabs.length <= 1) return;

    const activeIdx = resolveClampedActiveIndex(tabs.length);
    let nextIndex = activeIdx;
    if (key === "ArrowRight") {
      nextIndex = (activeIdx + 1) % tabs.length;
    } else if (key === "ArrowLeft") {
      nextIndex = (activeIdx - 1 + tabs.length) % tabs.length;
    } else if (key === "Home") {
      nextIndex = 0;
    } else if (key === "End") {
      nextIndex = tabs.length - 1;
    }

    event.preventDefault();
    if (nextIndex !== activeIdx) {
      onSelect(nextIndex, { moveFocus: true, source: "keyboard" });
    } else {
      tabs[nextIndex]?.focus({ preventScroll: true });
    }
  }

  tablist.addEventListener("pointerdown", handlePointerDown);
  tablist.addEventListener("pointermove", handlePointerMove);
  tablist.addEventListener("pointerup", handlePointerUp);
  tablist.addEventListener("pointercancel", handlePointerCancel);
  tablist.addEventListener("click", handleClickCapture, true);
  if (enableKeyboard) {
    tablist.addEventListener("keydown", handleKeyDown);
  }

  function handleTrackResize(): void {
    if (destroyed || dragging) return;
    const isAnimating = clickTweenActive || rafId !== null;
    if (!isAnimating) {
      snapToActive(false);
      return;
    }

    const prevMetrics = metrics;
    const m = measure();
    if (!m) {
      snapToActive(false);
      return;
    }

    const count = m.tabs.length;
    const activeIndex = resolveClampedActiveIndex(count);
    const nextX = m.slotCenters[activeIndex];
    const nextW = m.slotWidths[activeIndex];
    if (nextX === undefined || nextW === undefined) {
      snapToActive(false);
      return;
    }

    metrics = m;
    tablist.setAttribute("data-segment-count", String(count));
    tablist.setAttribute("data-active-index", String(activeIndex));
    if (!hasSameMetricsLayout(prevMetrics, m)) {
      glSceneDirty = true;
    }

    if (prevMetrics && prevMetrics.trackWidth > 0 && m.trackWidth > 0) {
      const ratio = m.trackWidth / prevMetrics.trackWidth;
      currentX *= ratio;
      currentW *= ratio;
      clickStartX *= ratio;
      clickStartW *= ratio;
      velocityX *= ratio;
    }
    targetX = nextX;
    targetW = nextW;
  }

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(() => {
      handleTrackResize();
    });
    observer.observe(tablist);
    resizeObserver = observer;
  }

  let themeObserver: MutationObserver | null = null;
  const themeRoot =
    tablist.closest<HTMLElement>("[data-palette], [data-theme]") ??
    doc.getElementById("biliscript-reading-view") ??
    doc.documentElement;
  if (themeRoot && typeof MutationObserver === "function") {
    const observer = new MutationObserver(() => {
      if (destroyed) return;
      glSceneDirty = true;
      if (!canUseWebGL()) {
        releaseGlRenderer();
      }
      if (!dragging) {
        if (doc.fonts?.ready) {
    void doc.fonts.ready.then(() => {
      if (destroyed) return;
      glSceneDirty = true;
      if (!dragging && metrics) {
        applyVisualFrame(metrics);
      }
    });
  }

  snapToActive(false);
      }
    });
    observer.observe(themeRoot, {
      attributes: true,
      attributeFilter: [
        "data-theme",
        "data-palette",
        "data-biliscript-reader-theme",
        "data-biliscript-reader-palette",
        "data-biliscript-reduce-transparency",
        "style"
      ]
    });
    themeObserver = observer;
  }

  if (doc.fonts?.ready) {
    void doc.fonts.ready.then(() => {
      if (destroyed) return;
      glSceneDirty = true;
      if (!dragging && metrics) {
        applyVisualFrame(metrics);
      }
    });
  }

  snapToActive(false);

  const handle: SegmentedControlHandle = {
    sync({ animate = true } = {}) {
      if (destroyed) return;
      if (dragging) return;
      snapToActive(animate);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stopLoop();
      releaseGlRenderer();
      resizeObserver?.disconnect();
      resizeObserver = null;
      themeObserver?.disconnect();
      themeObserver = null;
      tablist.removeEventListener("pointerdown", handlePointerDown);
      tablist.removeEventListener("pointermove", handlePointerMove);
      tablist.removeEventListener("pointerup", handlePointerUp);
      tablist.removeEventListener("pointercancel", handlePointerCancel);
      tablist.removeEventListener("click", handleClickCapture, true);
      if (enableKeyboard) {
        tablist.removeEventListener("keydown", handleKeyDown);
      }
      tablist.removeAttribute("data-seg-dragging");
      tablist.removeAttribute("data-seg-preview-index");
      tablist.removeAttribute("data-seg-gl-active");
      setPreviewIndex(null);
      if (attachedControls.get(tablist) === handle) {
        attachedControls.delete(tablist);
      }
    }
  };

  attachedControls.set(tablist, handle);
  return handle;
}
