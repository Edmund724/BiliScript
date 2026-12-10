import { onActiveHostChange } from "../shared/active-host.js";
import {
  dispatchCrossDocEvent,
  isHtmlElement,
  isNode,
  resolveNodeDocument,
  resolveNodeWindow,
  safeRemoveListener,
} from "../shared/cross-doc.js";
import { trySetPointerCapture } from "../shared/dom-utils.js";
import { ensureToggleSwitchStyles } from "../shared/style-injector.js";
import {
  createSpringDriver,
  isPanelResizing,
  prefersReducedMotion,
  SPRING_PRESETS,
} from "./spring-motion.js";

ensureToggleSwitchStyles();

const VELOCITY_PROJECTION_MS = 120;
const DRAG_THRESHOLD_PX = 3;
const FALLBACK_TRAVEL_PX = 16;
const PRESS_STRETCH_PX = 2.6;
const POS_EPSILON = 0.05;
const POS_VELOCITY_EPSILON = 2;
const STRETCH_EPSILON = 0.02;
const STRETCH_VELOCITY_EPSILON = 1;

const shellOps = new WeakMap<HTMLInputElement, { sync: () => void }>();

export function syncToggleSwitch(input: HTMLInputElement): void {
  shellOps.get(input)?.sync();
}

export function initToggleSwitch(input: HTMLInputElement): void {
  if (input.dataset.toggleSwitchInitialized === "1") return;
  const track = input.nextElementSibling;
  if (!isHtmlElement(track) || !track.classList.contains("biliscript-toggle-track")) {
    return;
  }
  const thumb = track.firstElementChild;
  if (!isHtmlElement(thumb)) return;
  input.dataset.toggleSwitchInitialized = "1";
  const label = input.closest("label");

  let knownTravel = FALLBACK_TRAVEL_PX;
  const travel = (): number => {
    const rect = thumb.getBoundingClientRect();
    const baseThumbWidth = rect.height > 0 ? rect.height : rect.width;
    const measured = track.clientWidth - baseThumbWidth - 3.2;
    const resolved = measured > 0 ? measured : FALLBACK_TRAVEL_PX;
    knownTravel = resolved;
    return resolved;
  };

  let pos = input.checked ? travel() : 0;
  let stretch = 0;
  let settlingImmediate = false;

  const isInstant = (): boolean => prefersReducedMotion(input) || isPanelResizing(input);

  const apply = (): void => {
    thumb.style.transform = pos === 0 ? "none" : `translateX(${pos}px)`;
    if (stretch > STRETCH_EPSILON) {
      const range = knownTravel > 0 ? knownTravel : FALLBACK_TRAVEL_PX;
      const anchor = Math.min(Math.max(pos / range, 0), 1);
      thumb.style.width = `calc(var(--toggle-thumb-size, 20.8px) + ${stretch.toFixed(2)}px)`;
      thumb.style.marginLeft = anchor > 0 ? `${(-stretch * anchor).toFixed(2)}px` : "";
      track.dataset.stretching = "1";
    } else {
      thumb.style.width = "";
      thumb.style.marginLeft = "";
      track.removeAttribute("data-stretching");
    }
  };
  apply();

  const posDriver = createSpringDriver({
    initial: pos,
    spring: SPRING_PRESETS.crisp,
    element: input,
    positionEpsilon: POS_EPSILON,
    velocityEpsilon: POS_VELOCITY_EPSILON,
    onUpdate: (nextPos) => {
      if (settlingImmediate) return;
      if (!input.isConnected) {
        posDriver.cancel();
        stretchDriver.cancel();
        return;
      }
      if (isPanelResizing(input)) {
        settlingImmediate = true;
        const finalTarget = posDriver.getTarget();
        posDriver.snap(finalTarget);
        stretchDriver.snap(0);
        track.removeAttribute("data-pressed");
        pos = finalTarget;
        stretch = 0;
        apply();
        settlingImmediate = false;
        return;
      }
      pos = nextPos;
      apply();
    },
    onComplete: (finalPos) => {
      if (settlingImmediate) return;
      pos = finalPos;
      apply();
    },
  });

  const stretchDriver = createSpringDriver({
    initial: 0,
    spring: SPRING_PRESETS.crisp,
    element: input,
    positionEpsilon: STRETCH_EPSILON,
    velocityEpsilon: STRETCH_VELOCITY_EPSILON,
    onUpdate: (nextStretch) => {
      if (settlingImmediate) return;
      if (!input.isConnected) {
        posDriver.cancel();
        stretchDriver.cancel();
        return;
      }
      if (isInstant()) {
        settlingImmediate = true;
        stretchDriver.snap(0);
        track.removeAttribute("data-pressed");
        stretch = 0;
        apply();
        settlingImmediate = false;
        return;
      }
      stretch = Math.max(0, nextStretch);
      apply();
    },
    onComplete: (finalStretch) => {
      if (settlingImmediate) return;
      stretch = Math.max(0, finalStretch);
      apply();
    },
  });

  const settlePos = (): void => {
    posDriver.cancel();
  };

  const setPressed = (pressed: boolean, immediate = false): void => {
    if (pressed && !input.disabled && !isInstant()) {
      track.dataset.pressed = "1";
      stretchDriver.setTarget(PRESS_STRETCH_PX, { spring: SPRING_PRESETS.crisp });
      return;
    }
    track.removeAttribute("data-pressed");
    if (immediate || isInstant()) {
      settlingImmediate = true;
      stretchDriver.snap(0);
      stretch = 0;
      apply();
      settlingImmediate = false;
      return;
    }
    stretchDriver.setTarget(0, { spring: SPRING_PRESETS.crisp });
  };

  const springTo = (target: number, initialVel = 0): void => {
    if (isInstant()) {
      settlingImmediate = true;
      posDriver.snap(target);
      stretchDriver.snap(0);
      track.removeAttribute("data-pressed");
      pos = target;
      stretch = 0;
      apply();
      settlingImmediate = false;
      return;
    }
    const clampedPos = Math.min(Math.max(pos, 0), knownTravel);
    if (clampedPos !== pos) {
      settlingImmediate = true;
      posDriver.snap(clampedPos);
      pos = clampedPos;
      settlingImmediate = false;
    }
    posDriver.setTarget(target, { velocity: initialVel, spring: SPRING_PRESETS.crisp });
  };

  const sync = (): void => springTo(input.checked ? travel() : 0);

  let dragHandledChange = false;
  input.addEventListener("change", () => {
    if (dragHandledChange) return;
    sync();
  });

  let dragging = false;
  let moved = false;
  let startClientX = 0;
  let startPos = 0;
  let cachedTravel: number | null = null;
  let dragObserver: ResizeObserver | null = null;
  let dragWin: Window | null = null;
  let stopHostWatch: (() => void) | null = null;
  const onDragResize = (): void => {
    if (dragging) {
      cachedTravel = travel();
    }
  };
  let samples: { x: number; t: number }[] = [];

  const teardownDragTracking = (): void => {
    stopHostWatch?.();
    stopHostWatch = null;
    safeRemoveListener(dragWin, "resize", onDragResize);
    dragWin = null;
    if (dragObserver) {
      try {
        dragObserver.disconnect();
      } catch {
      }
      dragObserver = null;
    }
  };

  const releaseVelocity = (): number => {
    const end = samples[samples.length - 1];
    const prev = samples[samples.length - 2];
    if (!end || !prev) return 0;
    const dt = end.t - prev.t;
    if (dt <= 0) return 0;
    return (end.x - prev.x) / dt;
  };

  track.addEventListener("pointerdown", (e) => {
    if (input.disabled) return;
    dragging = true;
    moved = false;
    startClientX = e.clientX;
    startPos = pos;
    samples = [{ x: e.clientX, t: e.timeStamp }];
    settlePos();
    cachedTravel = travel();
    setPressed(true);
    dragWin = resolveNodeWindow(input);
    dragWin?.addEventListener("resize", onDragResize);
    const Obs =
      (dragWin as (Window & { ResizeObserver?: typeof ResizeObserver }) | null)?.ResizeObserver ??
      (typeof ResizeObserver !== "undefined" ? ResizeObserver : undefined);
    if (Obs) {
      dragObserver = new Obs(onDragResize);
      dragObserver.observe(track);
    }
    stopHostWatch?.();
    stopHostWatch = onActiveHostChange(() => {
      if (!dragging) return;
      dragging = false;
      teardownDragTracking();
      const currentTravel = cachedTravel ?? travel();
      cachedTravel = null;
      setPressed(false, true);
      if (moved) {
        springTo(input.checked ? currentTravel : 0);
      }
    });
    trySetPointerCapture(track, e.pointerId);
  });

  track.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - startClientX;
    if (!moved && Math.abs(dx) < DRAG_THRESHOLD_PX) return;
    moved = true;
    const currentTravel = cachedTravel ?? travel();
    pos = Math.min(Math.max(startPos + dx, 0), currentTravel);
    settlingImmediate = true;
    posDriver.snap(pos);
    settlingImmediate = false;
    apply();
    samples.push({ x: e.clientX, t: e.timeStamp });
    if (samples.length > 4) samples.shift();
  });

  const finishDrag = (e: PointerEvent): void => {
    if (!dragging) return;
    dragging = false;
    teardownDragTracking();
    const currentTravel = cachedTravel ?? travel();
    cachedTravel = null;
    setPressed(false);
    if (!moved) return;
    if (e.type === "pointercancel") {
      springTo(input.checked ? currentTravel : 0);
      return;
    }
    samples.push({ x: e.clientX ?? samples[samples.length - 1]?.x ?? 0, t: e.timeStamp });
    const vPxMs = releaseVelocity();
    const range = currentTravel;
    const projected = pos + vPxMs * VELOCITY_PROJECTION_MS;
    const target = projected >= range / 2 ? range : 0;
    if (e.type === "pointerup") {
      const clickDoc = resolveNodeDocument(input);
      let cleanupTimer: ReturnType<typeof setTimeout> | null = null;
      const cleanup = (): void => {
        safeRemoveListener(clickDoc, "click", suppress, true);
        if (cleanupTimer !== null) {
          clearTimeout(cleanupTimer);
          cleanupTimer = null;
        }
      };
      const suppress = (clickEvent: Event): void => {
        cleanup();
        if (label && isNode(clickEvent.target) && label.contains(clickEvent.target)) {
          clickEvent.preventDefault();
          clickEvent.stopPropagation();
        }
      };
      clickDoc.addEventListener("click", suppress, { capture: true });
      cleanupTimer = setTimeout(cleanup, 0);
    }
    const nextChecked = target === range;
    if (input.checked !== nextChecked) {
      dragHandledChange = true;
      input.checked = nextChecked;
      dispatchCrossDocEvent(input, "change", { bubbles: true });
      dragHandledChange = false;
    }
    springTo(target, vPxMs * 1000);
  };

  track.addEventListener("pointerup", finishDrag);
  track.addEventListener("pointercancel", finishDrag);

  shellOps.set(input, { sync });
}
