import { isElementNode, resolveCreationDocument, resolveNodeDocument, resolveNodeWindow } from "../shared/cross-doc.js";
import {
  createSegmentedGlassRenderer,
  type SegmentedGlassRenderer,
  type SegmentedGlassScene,
  type SegmentedGlassTabSpec
} from "./segmented-glass-gl.js";
import {
  isForcedColors,
  isPanelResizing,
  prefersReducedMotion,
  prefersReducedTransparency,
  resolveMotionPalette,
  SPRING_PRESETS,
  springFromResponse,
  stepSpringAnalytical,
  type ResolvedSpringConfig
} from "./spring-motion.js";

export type SegmentedSelectSource = "click" | "drag" | "keyboard";

export interface SegmentedSelectEvent {
  moveFocus: boolean;
  source: SegmentedSelectSource;
}

export interface SegmentedControlOptions {
  tablist: HTMLElement;
  getTabs: () => HTMLButtonElement[];
  getActiveIndex: () => number | null;
  onSelect: (index: number, event: SegmentedSelectEvent) => void;
  enableKeyboard?: boolean;
  glass?: boolean;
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
const CLICK_SPRING: ResolvedSpringConfig = SPRING_PRESETS.crisp;
const DRAG_SPRING: ResolvedSpringConfig = springFromResponse(0.27, 0.82);
const CLICK_MOTION_SCALE = 0.38;
const FIRST_FRAME_MAX_DT = 1 / 60;
const PROJECTION_DECEL = 0.992;
const POSITION_EPSILON = 0.45;
const VELOCITY_EPSILON = 6.0;
const PRESS_EPSILON = 0.015;
const GLASS_EPSILON = 0.012;
const GLASS_ACTIVE_THRESHOLD = 0.004;
const GLASS_SNAP_THRESHOLD = 0.005;
const VELOCITY_WINDOW_MS = 85;
const LIGHT_FALLBACK_BACKDROP = "rgb(248, 251, 255)";
const DARK_FALLBACK_BACKDROP = "rgb(22, 29, 41)";

const attachedControls = new WeakMap<HTMLElement, SegmentedControlHandle>();

function clamp(value: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, value));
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

function resolveIsDarkTheme(tablist: HTMLElement): boolean {
  const doc = resolveNodeDocument(tablist);
  const scopeRoot =
    tablist.closest<HTMLElement>("[data-palette], [data-theme]") ??
    doc.getElementById("biliscript-reading-view") ??
    doc.documentElement;
  const theme =
    scopeRoot?.getAttribute("data-theme") ??
    scopeRoot?.getAttribute("data-biliscript-reader-theme") ??
    "light";
  return theme === "dark";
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
  const { tablist, getTabs, getActiveIndex, onSelect, enableKeyboard = true, glass = true } = options;

  attachedControls.get(tablist)?.destroy();

  const getDoc = (): Document => resolveNodeDocument(tablist);
  const getWin = (): Window => resolveNodeWindow(tablist);
  const initialDoc = getDoc();

  tablist.setAttribute("data-segmented-control", "1");

  let indicator = tablist.querySelector<HTMLElement>(":scope > .biliscript-seg-indicator");
  if (!indicator) {
    indicator = resolveCreationDocument(tablist).createElement("span");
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
  let rafWin: Window | null = null;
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
  let activeSpring: ResolvedSpringConfig = CLICK_SPRING;
  let motionMode: "click" | "drag" = "click";

  let press = 0;
  let pressTarget = 0;
  let glassAmount = 0;
  let glassTarget = 0;

  let pointerDown = false;
  let pointerDownOnPill = false;
  let activePointerId: number | null = null;
  let dragging = false;
  let startClientX = 0;
  let grabOffsetX = 0;
  let suppressClickUntil = 0;
  let velocitySamples: VelocitySample[] = [];
  let previewIndex: number | null = null;

  function isReducedMotion(): boolean {
    return prefersReducedMotion(tablist);
  }

  function isMotionSuppressed(): boolean {
    return isReducedMotion() || isPanelResizing(tablist);
  }

  function canUseWebGL(): boolean {
    if (!glass || destroyed || glDisabled) return false;
    if (isMotionSuppressed() || prefersReducedTransparency(tablist) || isForcedColors(tablist)) return false;
    if (resolveMotionPalette(tablist) === "editorial") return false;
    return Boolean(metrics && metrics.trackWidth > 0 && metrics.trackHeight > 0);
  }

  function ensureGlRenderer(): SegmentedGlassRenderer | null {
    if (!canUseWebGL()) return null;
    const currentDoc = getDoc();
    const currentWin = getWin();
    if (canvas && canvas.ownerDocument !== currentDoc) {
      releaseGlRenderer();
      glSceneDirty = true;
    }
    if (glRenderer?.supported) return glRenderer;
    if (glRenderer) {
      glRenderer.destroy();
      glRenderer = null;
    }
    if (!canvas) {
      canvas = currentDoc.createElement("canvas");
      canvas.className = "biliscript-seg-glass";
      canvas.setAttribute("aria-hidden", "true");
      tablist.appendChild(canvas);
    }
    const created = createSegmentedGlassRenderer(canvas, currentWin, {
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
    return clamp(getActiveIndex() ?? 0, 0, count - 1);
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
    const currentWin = getWin();
    const dark = resolveIsDarkTheme(tablist);
    const trackStyle = currentWin.getComputedStyle(tablist);
    const indicatorStyle = indicator ? currentWin.getComputedStyle(indicator) : null;
    const restIndicatorFill =
      indicatorStyle?.backgroundColor &&
      indicatorStyle.backgroundColor !== "rgba(0, 0, 0, 0)" &&
      indicatorStyle.backgroundColor !== "transparent"
        ? indicatorStyle.backgroundColor
        : dark
          ? "rgba(61, 155, 255, 0.16)"
          : "rgba(0, 108, 216, 0.12)";
    const rawTrackBg = trackStyle.backgroundColor?.trim() ?? "";
    const isExplicitTransparentTrack =
      rawTrackBg === "transparent" || rawTrackBg === "rgba(0, 0, 0, 0)";
    const resolvedTrackFill = isExplicitTransparentTrack
      ? "transparent"
      : rawTrackBg
        ? rawTrackBg
        : dark
          ? "rgb(24, 27, 31)"
          : "rgb(255, 255, 255)";
    const activeTab =
      m.tabs.find((tab) => tab.classList.contains("is-seg-preview")) ??
      m.tabs[resolveClampedActiveIndex(m.tabs.length)] ??
      m.tabs[0];
    if (!activeTab) {
      const fallbackText = dark ? "rgb(234, 236, 239)" : "rgb(11, 12, 16)";
      return {
        trackWidth: m.trackWidth,
        trackHeight: m.trackHeight,
        trackRadius: m.trackHeight * 0.5,
        borderLeft: m.borderLeft,
        borderTop: m.borderTop,
        fontSizePx: 14,
        dark,
        font: "600 14px sans-serif",
        textColor: fallbackText,
        activeTextColor: fallbackText,
        trackFill: resolvedTrackFill,
        trackStroke: dark ? "rgba(255, 255, 255, 0.10)" : "rgba(20, 23, 28, 0.10)",
        restIndicatorFill,
        backdropColor: resolveBackdropColor(tablist, currentWin, dark),
        tabs: []
      };
    }
    const tabStyle = currentWin.getComputedStyle(activeTab);
    const readingRoot = tablist.closest<HTMLElement>("#biliscript-reading-view");
    const rootColor = readingRoot ? currentWin.getComputedStyle(readingRoot).color : "";

    const fontWeight = tabStyle.fontWeight || "600";
    const fontSize = tabStyle.fontSize || "14px";
    const parsedFontSize = parseFloat(fontSize);
    const fontSizePx = Number.isFinite(parsedFontSize) && parsedFontSize > 0 ? parsedFontSize : 14;
    const fontFamily = tabStyle.fontFamily || "sans-serif";
    const textColor =
      trackStyle.getPropertyValue("--pill-text").trim() ||
      rootColor ||
      tabStyle.color ||
      (dark ? "rgb(234, 236, 239)" : "rgb(11, 12, 16)");
    const activeTextColor = trackStyle.getPropertyValue("--pill-active-text").trim() || tabStyle.color || textColor;
    const trackFill = resolvedTrackFill;
    const trackStroke =
      trackStyle.borderTopColor && trackStyle.borderTopWidth !== "0px"
        ? trackStyle.borderTopColor
        : dark
          ? "rgba(255, 255, 255, 0.10)"
          : "rgba(20, 23, 28, 0.10)";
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
      activeTextColor,
      trackFill,
      trackStroke,
      restIndicatorFill,
      backdropColor: resolveBackdropColor(tablist, currentWin, dark),
      tabs: tabsSpec
    };
  }

  function updateDomIndicator(stretchX: number, stretchY: number): void {
    const left = currentX - currentW * 0.5;
    if (indicator) {
      indicator.style.width = `${currentW}px`;
      indicator.style.transform = `translate3d(${left.toFixed(2)}px, 0, 0) scaleX(${stretchX.toFixed(4)}) scaleY(${stretchY.toFixed(4)})`;
    }
  }

  function applyVisualFrame(m: SlotMetrics): void {
    if (!glass) {
      updateDomIndicator(1, 1);
      return;
    }
    const vNorm = clamp(renderVelNorm, -1, 1);
    const absV = Math.abs(vNorm);
    const reduced = isMotionSuppressed();
    const g = reduced ? 0 : clamp(glassAmount, 0, 1);
    const shouldUseGlass =
      !reduced &&
      (g > GLASS_ACTIVE_THRESHOLD || glassTarget > GLASS_ACTIVE_THRESHOLD || dragging || pointerDownOnPill);

    if (shouldUseGlass && canUseWebGL()) {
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
        const activeCenterX = previewIndex === null ? targetX : m.slotCenters[previewIndex];
        if (ready && activeCenterX !== undefined) {
          const baseHalfW = currentW * 0.5;
          const baseHalfH = Math.max(4, m.slotHeight * 0.5);
          const ok = renderer.render({
            centerX: currentX,
            centerY: m.slotCenterYs[0] ?? m.trackHeight * 0.5,
            activeCenterX,
            activeWidth: targetW,
            halfWidth: Math.max(4, baseHalfW * (1 + 0.10 * g) * (1 + 0.12 * absV * g)),
            halfHeight: Math.max(4, baseHalfH * (1 + 0.30 * g) * (1 - 0.04 * absV * g)),
            velocityNorm: vNorm,
            pressAmount: press,
            glassAmount: g
          });
          if (ok) {
            setGlActive(true);
            return;
          }
        }
      }
    }

    const stretchX = reduced ? 1 : 1 + 0.20 * absV + 0.025 * press;
    const stretchY = reduced ? 1 : 1 - 0.05 * absV - 0.03 * press;
    updateDomIndicator(stretchX, stretchY);
    setGlActive(false);
  }

  function stopLoop(): void {
    if (rafId !== null) {
      const id = rafId;
      const activeWin = rafWin;
      rafId = null;
      rafWin = null;
      try {
        activeWin?.cancelAnimationFrame(id);
      } catch {
      }
    }
    lastFrameTime = 0;
    firstLoopFrame = false;
  }

  function startLoop(): void {
    if (destroyed || rafId !== null) return;
    const currentWin = getWin();
    if (!currentWin || currentWin.closed || typeof currentWin.requestAnimationFrame !== "function") {
      return;
    }
    lastFrameTime = currentWin.performance?.now() ?? Date.now();
    firstLoopFrame = true;
    rafWin = currentWin;
    rafId = currentWin.requestAnimationFrame(step);
  }

  function step(now: number): void {
    rafId = null;
    rafWin = null;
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

    if (isMotionSuppressed()) {
      currentX = targetX;
      currentW = targetW;
      velocityX = 0;
      renderVelNorm = 0;
      press = 0;
      pressTarget = 0;
      glassAmount = 0;
      glassTarget = 0;
      pointerDownOnPill = false;
      applyVisualFrame(m);
      return;
    }

    if (!dragging) {
      const next = stepSpringAnalytical(currentX - targetX, velocityX, activeSpring, dt);
      currentX = targetX + next.displacement;
      velocityX = next.velocity;

      const widthLerp = 1 - Math.exp(-18 * dt);
      currentW += (targetW - currentW) * widthLerp;
    } else {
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

    if (glass) stepGlassMotion(m, dt);

    const posDone = !dragging && Math.abs(targetX - currentX) < POSITION_EPSILON;
    const dragFollowDone = dragging && Math.abs(dragTargetX - currentX) < POSITION_EPSILON;
    const velDone = Math.abs(velocityX) < VELOCITY_EPSILON && Math.abs(renderVelNorm) < 0.012;
    const widthDone = Math.abs(targetW - currentW) < 0.25;
    const pressSettled = Math.abs(press - pressTarget) < PRESS_EPSILON;
    const pressDone = !pointerDown && pressSettled && press < PRESS_EPSILON;
    const glassNeedsSettle = glActive || canUseWebGL();
    const glassSettled = !glassNeedsSettle || Math.abs(glassAmount - glassTarget) < GLASS_EPSILON;
    const glassDone = !glassNeedsSettle
      ? true
      : !pointerDownOnPill && !dragging && Math.abs(glassAmount - glassTarget) < GLASS_EPSILON && glassAmount < GLASS_EPSILON;

    if (posDone && velDone && widthDone && pressDone && glassDone) {
      currentX = targetX;
      currentW = targetW;
      velocityX = 0;
      renderVelNorm = 0;
      press = 0;
      pressTarget = 0;
      glassAmount = 0;
      glassTarget = 0;
      updateDomIndicator(1, 1);
      setGlActive(false);
      return;
    }

    applyVisualFrame(m);

    if ((dragging ? dragFollowDone : posDone) && velDone && widthDone && pressSettled && glassSettled) {
      return;
    }

    const nextWin = getWin();
    if (!nextWin || nextWin.closed || typeof nextWin.requestAnimationFrame !== "function") {
      return;
    }
    rafWin = nextWin;
    rafId = nextWin.requestAnimationFrame(step);
  }

  function stepGlassMotion(m: SlotMetrics, dt: number): void {
    const pressRate = 1 - Math.exp(-20 * dt);
    press += (pressTarget - press) * pressRate;
    if (Math.abs(press - pressTarget) < 0.002) {
      press = pressTarget;
    }

    const motionGain = motionMode === "drag" ? 1 : CLICK_MOTION_SCALE;
    const targetVelNorm = clamp(velocityX / Math.max(m.trackWidth * 2.1, 320), -1, 1) * motionGain;
    const velLerp = 1 - Math.exp(-36 * dt);
    renderVelNorm += (targetVelNorm - renderVelNorm) * velLerp;
    if (Math.abs(renderVelNorm) < 0.006 && Math.abs(targetVelNorm) < 0.006) {
      renderVelNorm = 0;
    }

    const traveling = !dragging && Math.abs(targetX - currentX) > Math.max(targetW * 0.08, 6);
    glassTarget = dragging || pointerDownOnPill || traveling ? 1 : 0;
    const glassRate = 1 - Math.exp(-(glassTarget > glassAmount ? 32 : 26) * dt);
    glassAmount += (glassTarget - glassAmount) * glassRate;
    if (glassTarget === 0 && glassAmount < GLASS_SNAP_THRESHOLD) {
      glassAmount = 0;
    } else if (glassTarget === 1 && 1 - glassAmount < GLASS_SNAP_THRESHOLD) {
      glassAmount = 1;
    }
  }

  function snapToActive(animate: boolean): void {
    const visibleTabs = getVisibleTabs();
    const count = visibleTabs.length;
    tablist.setAttribute("data-segment-count", String(count));
    if (getActiveIndex() === null) {
      stopLoop();
      initializedPosition = false;
      glassAmount = glassTarget = press = pressTarget = velocityX = 0;
      setGlActive(false);
      tablist.removeAttribute("data-active-index");
      return;
    }
    const activeIndex = resolveClampedActiveIndex(count);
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
    if (rafId !== null && targetX === nextX && targetW === nextW && !isMotionSuppressed()) return;
    targetX = nextX;
    targetW = nextW;

    const shouldAnimate =
      animate &&
      initializedPosition &&
      !isMotionSuppressed() &&
      (Math.abs(nextX - currentX) > POSITION_EPSILON ||
        Math.abs(nextW - currentW) > 0.5 ||
        Math.abs(velocityX) > VELOCITY_EPSILON ||
        press > PRESS_EPSILON ||
        glassAmount > GLASS_ACTIVE_THRESHOLD);

    if (!shouldAnimate) {
      stopLoop();
      currentX = nextX;
      currentW = nextW;
      dragTargetX = nextX;
      velocityX = 0;
      renderVelNorm = 0;
      press = 0;
      pressTarget = 0;
      glassAmount = 0;
      glassTarget = 0;
      pointerDownOnPill = false;
      motionMode = "click";
      activeSpring = CLICK_SPRING;
      initializedPosition = true;
      applyVisualFrame(m);
      return;
    }

    initializedPosition = true;
    motionMode = "click";
    activeSpring = CLICK_SPRING;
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
    const hitTab = event.target.closest("button");
    if (!hitTab) return;

    const m = measure();
    metrics = m;
    if (!m || m.tabs.length <= 1 || !m.tabs.includes(hitTab)) return;

    if (!initializedPosition) {
      const activeIdx = getActiveIndex() === null ? m.tabs.indexOf(hitTab) : resolveClampedActiveIndex(m.tabs.length);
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
    pointerDownOnPill = false;
    activePointerId = event.pointerId;
    dragging = false;
    startClientX = event.clientX;
    velocitySamples = [];

    const onPill = Math.abs(localX - currentX) <= currentW * 0.55;
    grabOffsetX = onPill ? localX - currentX : 0;
    dragTargetX = currentX;

    if (glass && onPill && !isMotionSuppressed()) {
      pointerDownOnPill = true;
      pressTarget = 1;
      glassTarget = 1;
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
      motionMode = "drag";
      if (glass) {
        pressTarget = 1;
        glassTarget = 1;
      }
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

    const now = getWin().performance?.now() ?? Date.now();
    dragTargetX = nextX;
    dragMovedSinceLastFrame = true;
    pushVelocitySample(nextX, now);

    const nearest = findNearestIndex(m, clamp(nextX, minCenter, maxCenter));
    const nearestWidth = m.slotWidths[nearest];
    if (nearestWidth !== undefined) {
      targetW = nearestWidth;
    }
    setPreviewIndex(nearest);

    if (isReducedMotion()) {
      currentX = nextX;
      if (nearestWidth !== undefined) {
        currentW = nearestWidth;
      }
      renderVelNorm = 0;
      glassAmount = 0;
      glassTarget = 0;
      applyVisualFrame(m);
    } else {
      startLoop();
    }
  }

  function finishPointer(event: PointerEvent, cancelled: boolean): void {
    if (!pointerDown || event.pointerId !== activePointerId) return;
    const wasDragging = dragging;
    pointerDown = false;
    pointerDownOnPill = false;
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
      glassTarget = 0;
      if (m && (press > PRESS_EPSILON || glassAmount > GLASS_ACTIVE_THRESHOLD || glActive)) {
        if (isMotionSuppressed()) {
          press = 0;
          glassAmount = 0;
          applyVisualFrame(m);
        } else {
          startLoop();
        }
      }
      return;
    }

    const now = getWin().performance?.now() ?? Date.now();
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

    if (!cancelled && (getActiveIndex() === null || nextIndex !== currentActive)) {
      onSelect(nextIndex, { moveFocus: false, source: "drag" });
    }

    const nextCenter = m.slotCenters[nextIndex];
    const nextWidth = m.slotWidths[nextIndex];
    if (nextCenter === undefined || nextWidth === undefined) return;

    motionMode = "drag";
    activeSpring = DRAG_SPRING;
    velocityX = releaseVx;
    targetX = nextCenter;
    targetW = nextWidth;

    if (isMotionSuppressed()) {
      currentX = targetX;
      currentW = targetW;
      velocityX = 0;
      renderVelNorm = 0;
      press = 0;
      pressTarget = 0;
      glassAmount = 0;
      glassTarget = 0;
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
    const now = getWin().performance?.now() ?? Date.now();
    if (now < suppressClickUntil) {
      event.preventDefault();
      event.stopImmediatePropagation();
      suppressClickUntil = 0;
    }
  }

  function handleKeyDown(event: KeyboardEvent): void {
    if (!enableKeyboard || destroyed) return;
    const key = event.key;
    const radio = tablist.getAttribute("role") === "radiogroup";
    const next = key === "ArrowRight" || (radio && key === "ArrowDown");
    const previous = key === "ArrowLeft" || (radio && key === "ArrowUp");
    if (!next && !previous && key !== "Home" && key !== "End") {
      return;
    }
    const tabs = getVisibleTabs();
    if (tabs.length <= 1) return;

    const activeIdx = getActiveIndex() === null ? tabs.findIndex(tab => tab === event.target) : resolveClampedActiveIndex(tabs.length);
    let nextIndex = activeIdx;
    if (next) {
      nextIndex = (activeIdx + 1) % tabs.length;
    } else if (previous) {
      nextIndex = (activeIdx - 1 + tabs.length) % tabs.length;
    } else if (key === "Home") {
      nextIndex = 0;
    } else if (key === "End") {
      nextIndex = tabs.length - 1;
    }

    event.preventDefault();
    if (nextIndex !== activeIdx || getActiveIndex() === null) {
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

  function refreshLayout(): void {
    if (destroyed || dragging) return;
    const isAnimating = rafId !== null;
    if (!isAnimating || isMotionSuppressed() || getActiveIndex() === null) {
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
      velocityX *= ratio;
    }
    targetX = nextX;
    targetW = nextW;
  }

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver === "function") {
    const observer = new ResizeObserver(refreshLayout);
    observer.observe(tablist);
    resizeObserver = observer;
  }

  let themeObserver: MutationObserver | null = null;
  const themeRoot =
    tablist.closest<HTMLElement>("[data-palette], [data-theme]") ??
    initialDoc.getElementById("biliscript-reading-view") ??
    initialDoc.documentElement;
  if (glass && themeRoot && typeof MutationObserver === "function") {
    const observer = new MutationObserver(() => {
      if (destroyed) return;
      glSceneDirty = true;
      if (!canUseWebGL()) {
        releaseGlRenderer();
      }
      refreshLayout();
    });
    observer.observe(themeRoot, {
      attributes: true,
      attributeFilter: [
        "data-theme",
        "data-palette",
        "data-biliscript-reader-theme",
        "data-biliscript-reader-palette",
        "data-biliscript-reduce-transparency",
        "data-biliscript-script-resizing"
      ]
    });
    themeObserver = observer;
  }

  if (initialDoc.fonts?.ready) {
    void initialDoc.fonts.ready.then(() => {
      if (destroyed) return;
      glSceneDirty = true;
      if (!dragging && metrics && (glActive || glassAmount > GLASS_ACTIVE_THRESHOLD)) {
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
