import { onActiveHostChange } from "../shared/active-host.js";
import { resolveNodeDocument } from "../shared/cross-doc.js";
import { logWarn } from "@biliscript/core/shared/logging";
import {
  createSpringDriver,
  isPanelResizing,
  prefersReducedMotion,
  sampleSpringLinear,
  springFromResponse,
  type SpringDriver
} from "./spring-motion.js";
import {
  animateTriggerEnter,
  animateTriggerExit,
  cancelTriggerAnimations,
  cancelTriggerExit
} from "./trigger-motion.js";

export type SuggestionNavSource = "keyboard" | "pointer" | "initial";

export interface SuggestionMenuMotionOptions {
  menu: HTMLElement;
  trigger?: Element | (() => Element | null) | null;
  fallbackOrigin?: string | (() => string);
  activeItemSelector: string;
}

export interface SuggestionMenuCloseOptions {
  immediate?: boolean;
  onSettled?: () => void;
}

export interface SuggestionMenuMotionController {
  open: (renderContent: () => void) => void;
  updateContent: (renderContent: () => void) => void;
  close: (options?: SuggestionMenuCloseOptions) => void;
  syncActiveIndicator: (source: SuggestionNavSource, item?: HTMLElement) => void;
  destroy: () => void;
}

interface MeasuredBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const GLIDE_SPRING = springFromResponse(0.16, 1);

export const SUGGESTION_HEIGHT_DURATION_MS = 140;
export const SUGGESTION_HEIGHT_EASING = sampleSpringLinear(springFromResponse(0.11, 1), {
  samples: 24
}).easing;
export const SUGGESTION_GLIDE_INDICATOR_CLASS = "chat-suggestion-glide-indicator";

function formatPx(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return `${Object.is(rounded, -0) ? 0 : rounded}px`;
}

function measureMenuHeight(menu: HTMLElement): number {
  const rectHeight = typeof menu.getBoundingClientRect === "function" ? menu.getBoundingClientRect().height : 0;
  if (Number.isFinite(rectHeight) && rectHeight > 0) return rectHeight;
  return Number.isFinite(menu.offsetHeight) && menu.offsetHeight > 0 ? menu.offsetHeight : 0;
}

function measureItemBox(menu: HTMLElement, item: HTMLElement): MeasuredBox | null {
  if (item.offsetWidth > 0 || item.offsetHeight > 0) {
    return { x: item.offsetLeft, y: item.offsetTop, width: item.offsetWidth, height: item.offsetHeight };
  }
  if (typeof item.getBoundingClientRect !== "function" || typeof menu.getBoundingClientRect !== "function") {
    return null;
  }
  const ir = item.getBoundingClientRect();
  if (ir.width <= 0 && ir.height <= 0) return null;
  const mr = menu.getBoundingClientRect();
  return {
    x: ir.left - mr.left - (menu.clientLeft || 0) + menu.scrollLeft,
    y: ir.top - mr.top - (menu.clientTop || 0) + menu.scrollTop,
    width: ir.width,
    height: ir.height
  };
}

export function createSuggestionMenuMotion(
  options: SuggestionMenuMotionOptions
): SuggestionMenuMotionController {
  const { menu, activeItemSelector } = options;

  let destroyed = false;
  let indicatorEl: HTMLDivElement | null = null;
  let indicatorVisible = false;
  let curX = 0;
  let curY = 0;
  let curW = 0;
  let curH = 0;
  let heightAnim: Animation | null = null;
  let heightFrom = 0;
  let heightTo = 0;
  let stopHostWatch: (() => void) | null = null;
  let pendingCloseSettled: (() => void) | null = null;

  const resolveTrigger = (): Element | null =>
    typeof options.trigger === "function" ? options.trigger() : (options.trigger ?? null);

  const resolveFallbackOrigin = (): string =>
    typeof options.fallbackOrigin === "function"
      ? options.fallbackOrigin()
      : (options.fallbackOrigin ?? "bottom center");

  const applyFrame = (): void => {
    if (!indicatorEl) return;
    indicatorEl.style.width = formatPx(curW);
    indicatorEl.style.height = formatPx(curH);
    indicatorEl.style.transform = `translate3d(${formatPx(curX)}, ${formatPx(curY)}, 0)`;
    indicatorEl.style.opacity = "1";
    menu.dataset.glideIndicator = "ready";
  };

  const onDriverComplete = (): void => {
    if (indicatorEl && !yDriver.isRunning() && !hDriver.isRunning()) {
      indicatorEl.dataset.glideState = "idle";
    }
  };

  const driverOpts = { element: menu, spring: GLIDE_SPRING, positionEpsilon: 0.2, velocityEpsilon: 0.5, onComplete: onDriverComplete };
  const yDriver: SpringDriver = createSpringDriver({
    ...driverOpts,
    onUpdate: (v) => {
      curY = v;
      applyFrame();
    }
  });
  const hDriver: SpringDriver = createSpringDriver({
    ...driverOpts,
    onUpdate: (v) => {
      curH = Math.max(0, v);
      applyFrame();
    }
  });

  const ensureIndicator = (): HTMLDivElement => {
    const doc = resolveNodeDocument(menu);
    if (!indicatorEl || indicatorEl.ownerDocument !== doc) {
      indicatorEl = doc.createElement("div");
      indicatorEl.className = SUGGESTION_GLIDE_INDICATOR_CLASS;
      indicatorEl.setAttribute("aria-hidden", "true");
    }
    if (indicatorEl.parentElement !== menu) {
      menu.insertBefore(indicatorEl, menu.firstChild);
    }
    return indicatorEl;
  };

  const hideIndicator = (): void => {
    yDriver.cancel();
    hDriver.cancel();
    indicatorVisible = false;
    delete menu.dataset.glideIndicator;
    if (indicatorEl) {
      indicatorEl.style.opacity = "0";
      indicatorEl.dataset.glideState = "idle";
    }
  };

  const cancelHeightAnim = (): void => {
    const anim = heightAnim;
    heightAnim = null;
    heightFrom = 0;
    heightTo = 0;
    menu.style.overflowY = "";
    menu.style.height = "";
    if (anim) {
      try {
        anim.cancel();
      } catch (error) {
        logWarn("[BILISCRIPT] suggestion-menu height cancel failed", error);
      }
    }
  };

  const readLiveHeight = (): number => {
    if (heightAnim) {
      try {
        const p = heightAnim.effect?.getComputedTiming?.().progress;
        if (typeof p === "number" && Number.isFinite(p)) {
          return heightFrom + (heightTo - heightFrom) * Math.max(0, Math.min(1, p));
        }
      } catch {
      }
    }
    return measureMenuHeight(menu);
  };

  const detachHostWatch = (): void => {
    const stop = stopHostWatch;
    stopHostWatch = null;
    stop?.();
  };

  const ensureHostWatch = (): void => {
    if (stopHostWatch || destroyed) return;
    stopHostWatch = onActiveHostChange(() => {
      const settled = pendingCloseSettled;
      pendingCloseSettled = null;
      cancelHeightAnim();
      hideIndicator();
      cancelTriggerAnimations(menu);
      cancelTriggerExit(menu);
      menu.hidden = true;
      detachHostWatch();
      settled?.();
    });
  };

  const syncActiveIndicator = (source: SuggestionNavSource, item?: HTMLElement): void => {
    if (destroyed) return;
    const activeItem = item ?? menu.querySelector<HTMLElement>(`${activeItemSelector}.is-active`);
    if (!activeItem) {
      hideIndicator();
      return;
    }
    const indicator = ensureIndicator();
    const box = measureItemBox(menu, activeItem);
    if (!box) {
      hideIndicator();
      return;
    }
    indicator.dataset.glideSource = source;
    const shouldGlide =
      source === "keyboard" &&
      indicatorVisible &&
      !prefersReducedMotion(menu) &&
      !isPanelResizing(menu);

    curX = box.x;
    curW = box.width;
    indicatorVisible = true;

    if (!shouldGlide) {
      curY = box.y;
      curH = box.height;
      yDriver.snap(box.y);
      hDriver.snap(box.height);
      indicator.dataset.glideState = "idle";
      applyFrame();
      return;
    }

    indicator.dataset.glideState =
      Math.abs(curY - box.y) > 0.2 || Math.abs(curH - box.height) > 0.2 ? "gliding" : "idle";
    yDriver.setTarget(box.y, { immediate: false });
    hDriver.setTarget(box.height, { immediate: false });
    if (!yDriver.isRunning() && !hDriver.isRunning()) {
      indicator.dataset.glideState = "idle";
      applyFrame();
    }
  };

  const startHeightTransition = (fromH: number, toH: number): void => {
    if (
      destroyed ||
      fromH <= 0 ||
      toH <= 0 ||
      Math.abs(toH - fromH) < 1 ||
      prefersReducedMotion(menu) ||
      isPanelResizing(menu) ||
      typeof menu.animate !== "function"
    ) {
      return;
    }
    menu.style.overflowY = "hidden";
    try {
      const anim = menu.animate([{ height: formatPx(fromH) }, { height: formatPx(toH) }], {
        duration: SUGGESTION_HEIGHT_DURATION_MS,
        easing: SUGGESTION_HEIGHT_EASING,
        fill: "none"
      });
      if (!anim) {
        menu.style.overflowY = "";
        return;
      }
      heightAnim = anim;
      heightFrom = fromH;
      heightTo = toH;
      const release = () => {
        if (heightAnim === anim) {
          heightAnim = null;
          heightFrom = 0;
          heightTo = 0;
          menu.style.overflowY = "";
        }
      };
      if (typeof anim.addEventListener === "function") {
        anim.addEventListener("finish", release, { once: true });
        anim.addEventListener("cancel", release, { once: true });
      }
    } catch (error) {
      menu.style.overflowY = "";
      logWarn("[BILISCRIPT] suggestion-menu height failed", error);
    }
  };

  const open = (renderContent: () => void): void => {
    if (destroyed) return;
    pendingCloseSettled = null;
    cancelHeightAnim();
    hideIndicator();
    ensureHostWatch();
    renderContent();
    ensureIndicator();
    menu.hidden = false;
    syncActiveIndicator("initial");
    animateTriggerEnter({ target: menu, trigger: resolveTrigger(), fallbackOrigin: resolveFallbackOrigin() });
  };

  const updateContent = (renderContent: () => void): void => {
    if (destroyed) return;
    const prevHeight =
      !menu.hidden && !menu.hasAttribute("data-biliscript-closing") ? readLiveHeight() : 0;
    cancelHeightAnim();
    yDriver.cancel();
    hDriver.cancel();
    renderContent();
    ensureIndicator();
    menu.hidden = false;
    syncActiveIndicator("initial");
    if (prevHeight > 0) {
      startHeightTransition(prevHeight, measureMenuHeight(menu));
    }
  };

  const close = (closeOptions: SuggestionMenuCloseOptions = {}): void => {
    const immediate = Boolean(closeOptions.immediate);
    const onSettled = closeOptions.onSettled;
    cancelHeightAnim();
    hideIndicator();

    if (immediate || destroyed) {
      pendingCloseSettled = null;
      cancelTriggerAnimations(menu);
      cancelTriggerExit(menu);
      menu.hidden = true;
      detachHostWatch();
      onSettled?.();
      return;
    }
    if (menu.hidden) {
      if (!menu.hasAttribute("data-biliscript-closing")) {
        pendingCloseSettled = null;
        detachHostWatch();
        onSettled?.();
      }
      return;
    }

    ensureHostWatch();
    pendingCloseSettled = onSettled ?? null;
    menu.hidden = true;
    animateTriggerExit({
      target: menu,
      trigger: resolveTrigger(),
      fallbackOrigin: resolveFallbackOrigin(),
      onFinish: () => {
        const cb = pendingCloseSettled;
        pendingCloseSettled = null;
        menu.hidden = true;
        hideIndicator();
        detachHostWatch();
        cb?.();
      }
    });
  };

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    pendingCloseSettled = null;
    detachHostWatch();
    cancelHeightAnim();
    yDriver.destroy();
    hDriver.destroy();
    indicatorVisible = false;
    delete menu.dataset.glideIndicator;
    cancelTriggerAnimations(menu);
    cancelTriggerExit(menu);
    indicatorEl = null;
  };

  return { open, updateContent, close, syncActiveIndicator, destroy };
}
